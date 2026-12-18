"""Phase 7 S7 (design §2 item 18; docs/phase-8-design.md §8.5): ``route-to-agent`` for the
Phase 8 Trigger Agent node.

``POST /v1/runtime/route-to-agent`` (service token) runs an AI Agent on a message with the
conversation's context and returns the reply **without posting it**: the flow sends it.
"""

import json
from collections.abc import Callable
from typing import Any

from fastapi.testclient import TestClient
from sqlalchemy import select
from sqlalchemy.orm import Session
from test_channel_runtime import (
    Core,
    _priced,
    builtin,
    make_agent,
    svc,
    tool_turn,
)

from app.models import AiRun, AiSession
from app.providers.base import ChatResult
from app.providers.fake import FakeChatProvider

URL = "/v1/runtime/route-to-agent"
SCHEMA = {
    "type": "object",
    "properties": {"price": {"type": "number"}},
    "required": ["price"],
}


def route(client: TestClient, agent_id: int, **kw: Any) -> Any:
    issuer = kw.pop("issuer", "omni-flows")
    account = kw.pop("token_account", 1)
    payload = {
        "account_id": 1,
        "agent_id": agent_id,
        "conversation_id": None,
        "message": "How much is the Nova Book 14?",
        "structured_output_schema": None,
        "flow_run_id": "run-flow-1",
        **kw,
    }
    return client.post(URL, json=payload, headers=svc(account, issuer=issuer))


def test_the_agent_answers_and_nothing_is_posted(
    client: TestClient, db: Session, core: Core, provider: Callable[..., FakeChatProvider]
) -> None:
    agent = make_agent(db)
    fake = provider(ChatResult("The Nova Book 14 is 28,999 EGP."))

    res = route(client, agent.id, conversation_id=77)

    assert res.status_code == 200, res.text
    out = res.json()
    assert out["status"] == "replied"
    assert out["response"] == "The Nova Book 14 is 28,999 EGP."
    assert out["structured"] is None and out["error"] is None
    run = db.get(AiRun, int(out["ai_run_id"]))
    assert run is not None and run.trigger == "flow" and run.agent_id == agent.id
    assert core.calls == []  # the flow sends the reply, never omni-ai
    assert fake.requests[0].messages[-1].content == "How much is the Nova Book 14?"


def test_omni_core_may_call_it_too_and_other_callers_may_not(
    client: TestClient, db: Session, provider: Callable[..., FakeChatProvider]
) -> None:
    agent = make_agent(db)
    provider(ChatResult("ok"), ChatResult("ok"))
    assert route(client, agent.id, issuer="omni-core").status_code == 200
    assert route(client, agent.id, issuer="omni-ai").status_code == 401
    bad = client.post(URL, json={"agent_id": agent.id, "message": "x"})
    assert bad.status_code == 401


def test_another_workspaces_agent_or_body_is_not_found_and_an_inactive_one_conflicts(
    client: TestClient, db: Session, provider: Callable[..., FakeChatProvider]
) -> None:
    mine = make_agent(db)
    theirs = make_agent(db, account_id=2)
    asleep = make_agent(db, name="Off", is_active=False)
    provider()
    assert route(client, theirs.id).status_code == 404
    assert route(client, mine.id, token_account=2).status_code == 404
    assert route(client, 99_999).status_code == 404
    off = route(client, asleep.id)
    assert off.status_code == 409


def test_a_conversation_keeps_the_earlier_trigger_agent_turns_as_context(
    client: TestClient, db: Session, provider: Callable[..., FakeChatProvider]
) -> None:
    agent = make_agent(db)
    fake = provider(ChatResult("Which model?"), ChatResult("28,999 EGP."))
    route(client, agent.id, conversation_id=77, message="price please")
    route(client, agent.id, conversation_id=77, message="Nova Book 14")

    second = fake.requests[1].messages
    assert [(m.role, m.content) for m in second] == [
        ("user", "price please"),
        ("assistant", "Which model?"),
        ("user", "Nova Book 14"),
    ]
    session = db.scalar(select(AiSession).where(AiSession.conversation_id == 77))
    assert session is not None and session.account_id == 1


def test_a_handover_on_a_conversation_goes_through_omni_core_with_the_summary(
    client: TestClient, db: Session, core: Core, provider: Callable[..., FakeChatProvider]
) -> None:
    agent = make_agent(db)
    builtin(db, agent, "handover")
    provider(tool_turn("handover", {"reason": "Refund", "intent": "Refund order 100000103"}))

    out = route(client, agent.id, conversation_id=77, message="refund 100000103").json()

    assert out["status"] == "handover" and out["response"] == ""
    path, sent, claims = core.calls[-1]
    assert path.endswith("/ai_tools/handover") and claims["account_id"] == 1
    assert sent["conversation_id"] == 77
    assert sent["summary"]["ids"] == ["100000103"]
    assert sent["summary"]["intent"] == "Refund order 100000103"


def test_without_a_conversation_the_built_ins_stay_dry(
    client: TestClient, db: Session, core: Core, provider: Callable[..., FakeChatProvider]
) -> None:
    agent = make_agent(db)
    builtin(db, agent, "handover")
    provider(tool_turn("handover", {"reason": "Refund"}))
    out = route(client, agent.id).json()
    assert out["status"] == "handover"
    assert core.calls == []


def test_structured_output_is_parsed_and_checked_against_the_schema(
    client: TestClient, db: Session, provider: Callable[..., FakeChatProvider]
) -> None:
    agent = make_agent(db)
    fake = provider(ChatResult('```json\n{"price": 28999}\n```'), ChatResult('{"cost": 1}'))

    good = route(client, agent.id, structured_output_schema=SCHEMA).json()
    assert good["status"] == "replied" and good["structured"] == {"price": 28999}
    system = fake.requests[0].system
    assert "JSON" in system and json.dumps(SCHEMA, sort_keys=True) in system
    assert "Nova Book" not in system

    bad = route(client, agent.id, structured_output_schema=SCHEMA).json()
    assert bad["status"] == "failed" and bad["structured"] is None
    assert "schema" in bad["error"]


def test_an_invalid_schema_or_message_is_refused(
    client: TestClient, db: Session, provider: Callable[..., FakeChatProvider]
) -> None:
    agent = make_agent(db)
    provider()
    assert route(client, agent.id, structured_output_schema={"type": 5}).status_code == 422
    assert route(client, agent.id, message="").status_code == 422
    assert route(client, agent.id, message="x" * 20_001).status_code == 422


def test_the_cost_cap_hands_over_before_any_model_call(
    client: TestClient, db: Session, provider: Callable[..., FakeChatProvider]
) -> None:
    agent = make_agent(db)
    _priced(db, per_conversation=50)
    db.add(AiSession(account_id=1, conversation_id=77, cost_microcents_total=50_000_000, state={}))
    db.commit()
    fake = provider()
    out = route(client, agent.id, conversation_id=77).json()
    assert out["status"] == "handover" and out["ai_run_id"] is None
    assert fake.requests == []
