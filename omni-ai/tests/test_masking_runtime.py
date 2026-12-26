"""Mask personal data on a real channel run (wayfinder #28).

The model (a scripted fake provider) must only ever see placeholders; the tool gets the real
phone; the customer gets the real values back; the logs hold placeholders only; a placeholder
the vault does not know hands the conversation over instead of being sent.
"""

import json
from collections.abc import Callable

import httpx
import pytest
from channel_support import Access, Core
from fastapi.testclient import TestClient
from sqlalchemy import select
from sqlalchemy.orm import Session
from test_channel_runtime import assign, body, builtin, make_agent, message, reply, tool_turn, ui

from app.models import AiRun, AiRunStep, AiSession, Approval
from app.privacy import masking
from app.providers.base import ChatRequest, ChatResult
from app.providers.fake import FakeChatProvider

PHONE = "01255500011"
EMAIL = "hana.fake@example.com"
CARD = "4111111111111111"


def switches(core: Core, *, personal: bool, cards: bool = True) -> None:
    core.answers["workspace-switches"] = lambda _b: httpx.Response(
        200,
        json={"mask_personal_data_enabled": personal, "mask_card_numbers_enabled": cards},
    )


def seen_by_model(fake: FakeChatProvider) -> str:
    """Everything the model was sent, as one text."""
    return json.dumps(
        [
            [m.content, [c.arguments for c in m.tool_calls]]
            for request in fake.requests
            for m in request.messages
        ],
        ensure_ascii=False,
    )


def logged(db: Session) -> str:
    steps = db.scalars(select(AiRunStep)).all()
    runs = db.scalars(select(AiRun)).all()
    return json.dumps(
        [[s.arguments, s.result_excerpt] for s in steps] + [r.question for r in runs],
        ensure_ascii=False,
    )


def contact_lookup(core: Core) -> None:
    core.answers["lookup_contact"] = lambda _b: httpx.Response(
        200, json={"ok": True, "contact": {"name": "Hana Fake", "phone": PHONE, "email": EMAIL}}
    )


def test_the_model_sees_placeholders_the_tool_gets_the_real_phone_the_customer_the_real_values(
    client: TestClient, db: Session, core: Core, provider: Callable[..., FakeChatProvider]
) -> None:
    switches(core, personal=True)
    agent = make_agent(db)
    assign(db, agent)
    builtin(db, agent, "lookup_contact")
    contact_lookup(core)
    fake = provider(
        tool_turn("lookup_contact", {"phone": "<PHONE_1>"}),
        ChatResult("Found you: we will call <PHONE_1> and write to <EMAIL_1>."),
    )

    out = reply(
        client, body([message("customer", f"My number is {PHONE}, where is my order?")])
    ).json()

    assert out["status"] == "reply"
    assert out["reply"]["content"] == f"Found you: we will call {PHONE} and write to {EMAIL}."
    # The tool ran in omni-core with the real phone.
    lookups = [sent for path, sent, _ in core.calls if path.endswith("/lookup_contact")]
    assert lookups and lookups[0]["arguments"] == {"phone": PHONE}
    # The model never saw a real value: not in the customer text, not in the tool result.
    sent = seen_by_model(fake)
    assert PHONE not in sent and EMAIL not in sent
    assert "My number is <PHONE_1>" in sent and "<EMAIL_1>" in sent
    # The logs hold placeholders only.
    logs = logged(db)
    assert PHONE not in logs and EMAIL not in logs and "<PHONE_1>" in logs
    # The vault is kept on the conversation's session, sealed.
    session = db.scalars(select(AiSession)).one()
    sealed = session.state["pii_vault"]
    assert isinstance(sealed, str) and PHONE not in sealed


def test_a_reply_with_a_placeholder_the_vault_does_not_know_is_handed_over(
    client: TestClient, db: Session, core: Core, provider: Callable[..., FakeChatProvider]
) -> None:
    switches(core, personal=True)
    assign(db, make_agent(db))
    provider(ChatResult("Your other number is <PHONE_2>."))

    out = reply(client, body([message("customer", f"I am {PHONE}")])).json()

    assert out["status"] == "handover" and out["reply"] is None
    assert out["handover"]["reason"] == masking.UNKNOWN_PLACEHOLDER_REASON
    assert db.scalars(select(AiRun)).one().reason_code == "unknown_placeholder"
    assert not [p for p in core.paths() if p.endswith("/ai_messages")]


def test_card_numbers_are_masked_with_mask_personal_data_off(
    client: TestClient, db: Session, core: Core, provider: Callable[..., FakeChatProvider]
) -> None:
    switches(core, personal=False, cards=True)
    assign(db, make_agent(db))
    fake = provider()  # echoes the customer's text

    out = reply(client, body([message("customer", f"card 4111 1111 1111 1111 phone {PHONE}")]))

    sent = seen_by_model(fake)
    assert "<CARD_1>" in sent and "4111" not in sent
    assert PHONE in sent  # only cards: the phone goes as written
    assert out.json()["reply"]["content"] == f"echo: card {CARD} phone {PHONE}"


def test_nothing_is_masked_or_kept_with_both_switches_off(
    client: TestClient, db: Session, core: Core, provider: Callable[..., FakeChatProvider]
) -> None:
    switches(core, personal=False, cards=False)
    assign(db, make_agent(db))
    fake = provider()

    reply(client, body([message("customer", f"card {CARD} phone {PHONE}")]))

    sent = seen_by_model(fake)
    assert CARD in sent and PHONE in sent
    assert "pii_vault" not in db.scalars(select(AiSession)).one().state


@pytest.mark.parametrize("personal", [True, False])
def test_a_photo_goes_to_the_model_only_while_personal_data_is_not_masked(
    client: TestClient,
    db: Session,
    core: Core,
    provider: Callable[..., FakeChatProvider],
    personal: bool,
) -> None:
    switches(core, personal=personal, cards=True)
    assign(db, make_agent(db, is_attachment_aware=True))
    fake = provider(ChatResult("ok"))
    photo = {"id": 1, "file_type": "image", "url": "https://core.test/rails/blobs/id-card.jpg"}

    reply(client, body([message("customer", "Here is my ID", attachments=[photo])]))

    last = fake.requests[0].messages[-1]
    assert last.image_urls == (() if personal else (photo["url"],))
    assert (masking.IMAGE_NOT_SEEN in last.content) is personal
    assert "Here is my ID" in last.content


def test_an_unreachable_omni_core_masks_everything(
    client: TestClient, db: Session, core: Core, provider: Callable[..., FakeChatProvider]
) -> None:
    core.answers["workspace-switches"] = lambda _b: httpx.Response(503, json={})
    assign(db, make_agent(db))
    fake = provider()

    reply(client, body([message("customer", f"mail {EMAIL}")]))

    assert EMAIL not in seen_by_model(fake)


def test_a_placeholder_from_an_earlier_turn_is_restored_from_the_kept_vault(
    client: TestClient, db: Session, core: Core, provider: Callable[..., FakeChatProvider]
) -> None:
    switches(core, personal=True)
    assign(db, make_agent(db))
    provider(ChatResult("Noted."))
    reply(client, body([message("customer", f"I am {PHONE}", 1)]))

    # The next turn's window no longer holds the phone; the model still refers to it.
    provider(ChatResult("We will call <PHONE_1> today."))
    out = reply(client, body([message("customer", "When will you call?", 3)])).json()

    assert out["reply"]["content"] == f"We will call {PHONE} today."


def test_the_handover_summary_and_reason_carry_the_real_values(
    client: TestClient, db: Session, core: Core, provider: Callable[..., FakeChatProvider]
) -> None:
    switches(core, personal=True)
    agent = make_agent(db)
    assign(db, agent)
    builtin(db, agent, "handover")
    provider(
        tool_turn(
            "handover",
            {"reason": "Customer <PHONE_1> wants a refund", "intent": "Refund to <EMAIL_1>"},
        )
    )

    reply(client, body([message("customer", f"Refund please, {PHONE}, {EMAIL}")])).json()

    sent = next(s for p, s, _ in core.calls if p.endswith("/ai_tools/handover"))
    assert sent["arguments"]["reason"] == f"Customer {PHONE} wants a refund"
    assert sent["summary"]["intent"] == f"Refund to {EMAIL}"
    assert PHONE not in logged(db) and EMAIL not in logged(db)


def test_a_held_call_is_stored_with_placeholders_and_runs_with_the_real_values(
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
    provider(tool_turn("create_ticket", {"subject": "Call <PHONE_1>", "description": "Refund"}))
    reply(client, body([message("customer", f"Call me on {PHONE}")]))
    approval = db.scalars(select(Approval)).one()
    assert approval.arguments == {"subject": "Call <PHONE_1>", "description": "Refund"}

    core.answers["create_ticket"] = lambda _b: httpx.Response(
        200, json={"ok": True, "ticket": {"id": 4, "number": "T-4"}}
    )
    access.members[1] = "supervisor"
    worded: list[ChatRequest] = []

    def word(request: ChatRequest) -> ChatResult:
        worded.append(request)
        return ChatResult("Ticket T-4 is open; we will call <PHONE_1>.")

    provider(word)
    res = client.post(
        f"/v1/runtime/approvals/{approval.id}", json={"decision": "approve"}, headers=ui()
    )

    assert res.status_code == 200, res.text
    ticket = next(s for p, s, _ in core.calls if p.endswith("/ai_tools/create_ticket"))
    assert ticket["arguments"]["subject"] == f"Call {PHONE}"
    assert res.json()["reply"]["content"] == f"Ticket T-4 is open; we will call {PHONE}."
    assert PHONE not in json.dumps([m.content for r in worded for m in r.messages])


@pytest.mark.parametrize("personal", [True, False])
def test_switch_reads_are_not_mixed_with_the_tool_calls(
    client: TestClient,
    db: Session,
    core: Core,
    provider: Callable[..., FakeChatProvider],
    personal: bool,
) -> None:
    switches(core, personal=personal)
    assign(db, make_agent(db))
    provider(ChatResult("Hello."))

    reply(client, body())

    assert core.switch_reads == 1
    assert core.paths() == []  # omni-core posts the reply itself
