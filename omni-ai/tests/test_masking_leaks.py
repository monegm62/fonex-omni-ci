"""Mask personal data (wayfinder #28): the paths where a real value could leave or be stored:
embeddings, the run's error, a held call's stored conversation, tool arguments and sub-agents.
"""

import json
from collections.abc import Callable
from datetime import UTC, datetime
from typing import Any

import pytest
from channel_support import Access, Core
from fastapi.testclient import TestClient
from sqlalchemy import select
from sqlalchemy.orm import Session
from test_channel_runtime import assign, body, builtin, make_agent, message, reply, tool_turn, ui
from test_masking_runtime import EMAIL, PHONE, contact_lookup, seen_by_model, switches

from app.kb.product_search import ProductSearchResult
from app.models import AgentSource, AgentTeam, AgentTool, AiRun, Approval, KbSource
from app.privacy.masking import Masker, Policy, Vault
from app.providers.base import ChatMessage, ChatRequest, ChatResult
from app.providers.fake import FakeChatProvider
from app.runtime import channel, engine
from app.runtime.provider import Embedder


def source(db: Session, agent_id: int, *, structured: bool) -> KbSource:
    row = KbSource(
        account_id=1,
        kind="file",
        name="Catalogue" if structured else "Policies",
        structured=structured,
        column_config={"embedding_columns": ["title"], "enum_columns": [], "range_columns": []},
        top_k=3,
        options={},
        sync_status="synced",
        synced_at=datetime.now(UTC),
    )
    db.add(row)
    db.flush()
    db.add(AgentSource(agent_id=agent_id, kb_source_id=row.id))
    db.commit()
    return row


def test_knowledge_base_embeddings_never_get_a_real_value(
    client: TestClient,
    db: Session,
    core: Core,
    provider: Callable[..., FakeChatProvider],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    switches(core, personal=True)
    agent = make_agent(db)
    assign(db, agent)
    source(db, agent.id, structured=False)
    table = source(db, agent.id, structured=True)
    embedded: list[str] = []
    filtered: list[str] = []

    def vectors(texts: list[str]) -> list[list[float]]:
        embedded.extend(texts)
        return [[0.0] for _ in texts]

    def chunks(_db: Any, _source: Any, query: str, embed: Any) -> list[str]:
        assert embed.model == "embed-test"  # search.py compares it with the stored vectors
        embed([query])
        return []

    def rows(_db: Any, _source: Any, arguments: dict[str, Any], embed: Any) -> ProductSearchResult:
        filtered.append(arguments["query"])
        embed([arguments["query"]])
        return ProductSearchResult()

    monkeypatch.setattr(
        channel, "safe_embedder_for", lambda *_a, **_k: Embedder("embed-test", vectors)
    )
    monkeypatch.setattr(engine, "search_chunks", chunks)
    monkeypatch.setattr(engine, "run_tool_detailed", rows)
    provider(
        tool_turn(f"search_catalogue_{table.id}", {"query": "orders of <PHONE_1>"}),
        ChatResult("Nothing found."),
    )

    reply(client, body([message("customer", f"Orders for {PHONE}?")]))

    assert embedded == ["Orders for <PHONE_1>?", "orders of <PHONE_1>"]
    assert filtered == [f"orders of {PHONE}"]  # the local table search keeps the real value


def test_a_handover_reason_is_stored_masked(
    client: TestClient, db: Session, core: Core, provider: Callable[..., FakeChatProvider]
) -> None:
    switches(core, personal=True)
    agent = make_agent(db)
    assign(db, agent)
    builtin(db, agent, "handover")
    provider(tool_turn("handover", {"reason": "Customer <PHONE_1> wants a refund"}))

    out = reply(client, body([message("customer", f"Refund, {PHONE}")])).json()

    assert out["handover"]["reason"] == f"Customer {PHONE} wants a refund"
    assert db.scalars(select(AiRun)).one().error == "Customer <PHONE_1> wants a refund"


def test_a_held_call_keeps_its_conversation_masked_and_the_resumed_run_restores_it(
    client: TestClient,
    db: Session,
    core: Core,
    access: Access,
    provider: Callable[..., FakeChatProvider],
) -> None:
    switches(core, personal=True)
    agent = make_agent(db)
    assign(db, agent)
    builtin(db, agent, "create_ticket", hitl=True)
    provider(tool_turn("create_ticket", {"subject": "Call <PHONE_1>", "description": "x"}))
    reply(client, body([message("customer", f"Call me on {PHONE}, {EMAIL}")]))
    approval = db.scalars(select(Approval)).one()
    stored = json.dumps([approval.messages, approval.arguments])
    assert PHONE not in stored and EMAIL not in stored and "<PHONE_1>" in stored

    core.answers["create_ticket"] = lambda _b: __import__("httpx").Response(
        200, json={"ok": True, "ticket": {"id": 4, "number": "T-4"}}
    )
    access.members[1] = "supervisor"
    worded: list[ChatRequest] = []

    def word(request: ChatRequest) -> ChatResult:
        worded.append(request)
        return ChatResult("We will call <PHONE_1>.")

    provider(word)
    res = client.post(
        f"/v1/runtime/approvals/{approval.id}", json={"decision": "approve"}, headers=ui()
    )

    assert res.json()["reply"]["content"] == f"We will call {PHONE}."
    # The model reads the stored turns with the same placeholders, not defanged ones.
    sent = json.dumps([m.content for r in worded for m in r.messages], ensure_ascii=False)
    assert "<PHONE_1>" in sent and "‹" not in sent and PHONE not in sent


def test_an_unknown_placeholder_in_a_tool_argument_hands_over_and_the_tool_does_not_run(
    client: TestClient, db: Session, core: Core, provider: Callable[..., FakeChatProvider]
) -> None:
    switches(core, personal=True)
    agent = make_agent(db)
    assign(db, agent)
    builtin(db, agent, "send_carousel")
    cards = [{"title": "Call <PHONE_7>"}]
    provider(tool_turn("send_carousel", {"text": "Pick one", "cards": cards}))

    out = reply(client, body([message("customer", f"I am {PHONE}")])).json()

    assert out["status"] == "handover" and out["reply"] is None
    assert db.scalars(select(AiRun)).one().reason_code == "unknown_placeholder"
    assert not [p for p in core.paths() if p.endswith("/send_carousel")]


def test_a_sub_agent_gets_the_task_with_values_its_tools_can_use(
    client: TestClient, db: Session, core: Core, provider: Callable[..., FakeChatProvider]
) -> None:
    switches(core, personal=True)
    agent = make_agent(db)
    child = make_agent(db, name="Lookup")
    db.add(AgentTeam(parent_agent_id=agent.id, child_agent_id=child.id))
    assign(db, agent)
    builtin(db, child, "lookup_contact")
    contact_lookup(core)
    fake = provider(
        tool_turn(f"delegate_to_lookup_{child.id}", {"task": "Find <PHONE_1>"}),
        tool_turn("lookup_contact", {"phone": "<PHONE_1>"}, "c2"),
        ChatResult("Found <PHONE_1>."),
        ChatResult("We found you, <PHONE_1>."),
    )

    out = reply(client, body([message("customer", f"I am {PHONE}")])).json()

    assert out["reply"]["content"] == f"We found you, {PHONE}."
    lookup = next(s for p, s, _ in core.calls if p.endswith("/lookup_contact"))
    assert lookup["arguments"] == {"phone": PHONE}
    assert fake.requests[1].messages[0].content == "Find <PHONE_1>"  # not defanged
    assert PHONE not in seen_by_model(fake)


def test_a_sub_agent_answer_is_not_defanged_when_the_reply_is_worded_without_tools(
    client: TestClient, db: Session, core: Core, provider: Callable[..., FakeChatProvider]
) -> None:
    switches(core, personal=True)
    agent = make_agent(db)
    child = make_agent(db, name="Lookup")
    db.add(AgentTeam(parent_agent_id=agent.id, child_agent_id=child.id))
    db.add(
        AgentTool(agent_id=agent.id, tool_kind="builtin", builtin_key="add_label", terminal=True)
    )
    assign(db, agent)
    fake = provider(
        tool_turn(f"delegate_to_lookup_{child.id}", {"task": "Check <PHONE_1>"}),
        ChatResult("The number is <PHONE_1>."),
        tool_turn("add_label", {"label": "VIP"}, "c2"),
        ChatResult("Done."),
    )

    reply(client, body([message("customer", f"I am {PHONE}")]))

    worded = json.dumps([m.content for m in fake.requests[-1].messages], ensure_ascii=False)
    assert "The number is <PHONE_1>." in worded and "‹" not in worded


def test_a_failed_run_logs_its_traceback_with_placeholders(
    client: TestClient,
    db: Session,
    core: Core,
    provider: Callable[..., FakeChatProvider],
    caplog: pytest.LogCaptureFixture,
) -> None:
    switches(core, personal=True)
    assign(db, make_agent(db))

    def broken(_request: ChatRequest) -> ChatResult:
        raise RuntimeError(f"bad row {PHONE}")

    provider(broken)

    reply(client, body([message("customer", "hello")]))

    assert "Traceback" in caplog.text and "bad row <PHONE_1>" in caplog.text
    assert PHONE not in caplog.text


def test_a_stored_placeholder_the_vault_lost_is_never_restored_to_another_value() -> None:
    masker = Masker(Policy(personal=True, cards=True), Vault())  # the old vault expired

    kept = masker.restore_messages([ChatMessage("assistant", "We will call <PHONE_1>.")])
    masker.mask(PHONE)  # a new <PHONE_1>

    assert masker.restore(kept[0].content) == "We will call ‹PHONE_1>."
