"""Approvals in Trigger Agent runs (docs/phase-8-design.md §8.5): the flow's run waits for a
supervisor, omni-ai keeps the final answer under the run's id and tells omni-flows to go on."""

import json
import logging
from collections.abc import Callable
from datetime import timedelta
from typing import Any

import httpx
import pytest
from channel_support import FLOWS_SECRET
from fastapi.testclient import TestClient
from sqlalchemy import select
from sqlalchemy.orm import Session
from test_channel_runtime import Core, make_agent, tool_turn, ui
from test_custom_tools_runtime import _custom, _give
from test_route_to_agent import SCHEMA, route

from app import service_token
from app.config import Settings
from app.models import AiRun, Approval
from app.providers.base import ChatRequest, ChatResult
from app.providers.fake import FakeChatProvider
from app.runtime import approval_tasks

ORDER = {"order_id": "1001"}


@pytest.fixture()
def told(monkeypatch: pytest.MonkeyPatch) -> list[tuple[int, int, bool]]:
    calls: list[tuple[int, int, bool]] = []
    monkeypatch.setattr(approval_tasks, "enqueue", lambda *args: calls.append(args))
    return calls


def paused(client: TestClient, db: Session, **kw: Any) -> tuple[Any, dict[str, Any]]:
    agent = make_agent(db)
    _give(db, agent, _custom(db), hitl=True)
    db.commit()
    out = route(client, agent.id, conversation_id=77, flow_run_id="run-a:2", **kw).json()
    return agent, out


def decide(client: TestClient, approval_id: int, decision: str = "approve") -> Any:
    return client.post(
        f"/v1/runtime/approvals/{approval_id}", json={"decision": decision}, headers=ui()
    )


def test_the_flow_waits_and_the_team_is_told(
    client: TestClient, db: Session, core: Core, provider: Callable[..., FakeChatProvider]
) -> None:
    provider(tool_turn("order-lookup", ORDER))
    agent, out = paused(client, db)

    assert out["status"] == "awaiting_approval" and out["approval_id"]
    approval = db.get(Approval, out["approval_id"])
    assert approval is not None and approval.flow == {"flow_run_id": "run-a:2", "schema": None}
    [(path, note, _claims)] = core.calls
    # A path of its own: an older omni-core answers 404 instead of posting it to the customer.
    assert path.endswith("/ai_notes") and "private" not in note
    assert "order-lookup" in note["content"] and note["conversation_id"] == 77
    # Asked again while it waits: the same answer, no second run.
    again = route(client, agent.id, conversation_id=77, flow_run_id="run-a:2").json()
    assert again == out


@pytest.mark.parametrize("decision", ["approve", "reject"])
def test_a_decision_gives_the_flow_its_answer_and_posts_nothing(
    client: TestClient,
    db: Session,
    core: Core,
    access: Any,
    provider: Callable[..., FakeChatProvider],
    told: list[tuple[int, int, bool]],
    decision: str,
) -> None:
    provider(tool_turn("order-lookup", ORDER))
    agent, out = paused(client, db, structured_output_schema=SCHEMA)
    access.members[1] = "supervisor"
    final = provider(ChatResult('{"price": 5}'))

    res = decide(client, out["approval_id"], decision)

    assert res.status_code == 200, res.text
    answer = res.json()
    assert answer["status"] == "replied" and answer["structured"] == {"price": 5}
    # An approved call is the reply itself only for channels; a flow needs its format.
    assert "JSON" in final.requests[0].system
    assert len(core.calls) == 1  # the note asking for the decision; the flow sends the reply
    assert told == [(1, 77, True)]
    kept = route(
        client,
        agent.id,
        conversation_id=77,
        flow_run_id="run-a:2",
        structured_output_schema=SCHEMA,
    ).json()
    assert kept == answer
    # The same decision again: the same answer, nothing runs, the flow is told again.
    assert decide(client, out["approval_id"], decision).json() == answer
    assert told == [(1, 77, True)] * 2


def test_a_channel_decision_also_wakes_a_flow_waiting_behind_it(
    client: TestClient,
    db: Session,
    core: Core,
    access: Any,
    provider: Callable[..., FakeChatProvider],
    told: list[tuple[int, int, bool]],
) -> None:
    from test_channel_runtime import _pending

    _agent, approval = _pending(client, db, provider)
    access.members[1] = "supervisor"
    provider(ChatResult("Sorry, no."))
    assert decide(client, approval.id, "reject").status_code == 200
    assert told == [(1, 77, False)]


def test_omni_flows_is_told_with_its_own_secret_until_the_run_waits() -> None:
    seen: list[dict[str, Any]] = []
    answers = iter([0, 1])

    def handler(request: httpx.Request) -> httpx.Response:
        assert str(request.url) == "http://flows.test/internal/v1/agent-approvals/decided"
        token = request.headers["authorization"].removeprefix("Bearer ")
        claims = service_token.verify(token, FLOWS_SECRET, audience="omni-flows", issuer="omni-ai")
        assert claims["account_id"] == 3
        seen.append(json.loads(request.content))
        return httpx.Response(200, json={"resumed": next(answers)})

    settings = Settings(
        omni_flows_url="http://flows.test/", omni_flows_service_token_secret=FLOWS_SECRET
    )
    client = httpx.Client(transport=httpx.MockTransport(handler))
    # The flow has not saved that it waits yet: not done, so the task tries again.
    assert approval_tasks.tell_flows(settings, 3, 9, expect_waiting=True, client=client) is False
    assert approval_tasks.tell_flows(settings, 3, 9, expect_waiting=True, client=client) is True
    assert seen == [{"account_id": 3, "conversation_id": 9}] * 2


def test_a_refused_note_is_logged_and_nothing_else_is_posted(
    client: TestClient,
    db: Session,
    core: Core,
    provider: Callable[..., FakeChatProvider],
    caplog: pytest.LogCaptureFixture,
) -> None:
    core.answers["ai_notes"] = lambda _body: httpx.Response(404, json={})
    provider(tool_turn("order-lookup", ORDER))

    with caplog.at_level(logging.WARNING):
        _agent, out = paused(client, db)

    assert out["status"] == "awaiting_approval"
    assert [path.rsplit("/", 1)[-1] for path in core.paths()] == ["ai_notes"]
    assert "404" in caplog.text and "order-lookup" not in caplog.text


def test_a_later_run_is_not_held_by_an_earlier_runs_approval(
    client: TestClient, db: Session, access: Any, provider: Callable[..., FakeChatProvider]
) -> None:
    provider(tool_turn("order-lookup", ORDER), ChatResult("Hello again"))
    agent, first = paused(client, db)

    second = route(client, agent.id, conversation_id=77, flow_run_id="run-b:2").json()

    assert second["status"] == "replied" and second["response"] == "Hello again"
    access.members[1] = "supervisor"
    assert decide(client, first["approval_id"]).status_code == 409  # its tool never runs


def test_asking_for_a_person_during_the_wait_hands_over_at_once(
    client: TestClient, db: Session, access: Any, provider: Callable[..., FakeChatProvider]
) -> None:
    fake = provider(tool_turn("order-lookup", ORDER))
    agent, out = paused(client, db)

    def again(text: str) -> Any:
        return route(
            client, agent.id, conversation_id=77, flow_run_id="run-a:2", customer_message=text
        ).json()

    assert again("are you there?") == out
    handed = again("I want to talk to a human")
    assert handed["status"] == "handover" and handed["error"]
    assert len(fake.requests) == 1  # no model call is needed for it
    access.members[1] = "supervisor"
    assert decide(client, out["approval_id"]).status_code == 409
    assert again("thanks") == handed


def test_a_flows_call_cannot_be_decided_after_five_minutes(
    client: TestClient, db: Session, access: Any, provider: Callable[..., FakeChatProvider]
) -> None:
    provider(tool_turn("order-lookup", ORDER))
    _agent, out = paused(client, db)
    approval = db.get(Approval, out["approval_id"])
    assert approval is not None
    approval.created_at = approval.created_at - timedelta(minutes=5, seconds=1)
    db.commit()
    access.members[1] = "supervisor"

    res = decide(client, out["approval_id"])

    assert res.status_code == 409 and "expired" in res.json()["detail"]


def test_a_second_held_call_is_the_flows_too(
    client: TestClient, db: Session, access: Any, provider: Callable[..., FakeChatProvider]
) -> None:
    # The first call fails when it runs (no order number), so the agent goes on and asks again.
    provider(tool_turn("order-lookup", {}), tool_turn("order-lookup", ORDER, call_id="c2"))
    _agent, out = paused(client, db)
    access.members[1] = "supervisor"
    early = db.get(Approval, out["approval_id"])
    assert early is not None
    early.created_at = early.created_at - timedelta(minutes=3)
    db.commit()

    answer = decide(client, out["approval_id"]).json()

    assert answer["status"] == "awaiting_approval"
    held, first = db.get(Approval, answer["approval_id"]), db.get(Approval, out["approval_id"])
    assert held is not None and held.flow == {"flow_run_id": "run-a:2", "schema": None}
    # The flow waits from the first call: so does this one.
    assert first is not None and held.created_at == first.created_at


def test_nothing_new_is_held_once_the_flow_was_told_to_hand_over(
    client: TestClient, db: Session, access: Any, provider: Callable[..., FakeChatProvider]
) -> None:
    handed = {"status": "handover", "response": "", "approval_id": None}

    def meanwhile(_request: ChatRequest) -> ChatResult:
        # The customer asked for a person while the approved call was running.
        run = db.scalars(select(AiRun).where(AiRun.flow_run_id == "run-a:2")).one()
        run.flow_answer = handed
        db.commit()
        return tool_turn("order-lookup", ORDER, call_id="c2")

    provider(tool_turn("order-lookup", {}), meanwhile)
    _agent, out = paused(client, db)
    access.members[1] = "supervisor"

    answer = decide(client, out["approval_id"]).json()

    assert answer == handed
    assert db.scalars(select(Approval).where(Approval.status == "pending")).all() == []
    run = db.scalars(select(AiRun).where(AiRun.flow_run_id == "run-a:2")).one()
    db.refresh(run)
    assert run.flow_answer == handed


def test_a_person_asked_for_after_the_decision_is_still_heard(
    client: TestClient, db: Session, access: Any, provider: Callable[..., FakeChatProvider]
) -> None:
    provider(tool_turn("order-lookup", ORDER))
    agent, out = paused(client, db)
    access.members[1] = "supervisor"
    assert decide(client, out["approval_id"]).json()["status"] == "replied"

    def again(**kw: Any) -> Any:
        return route(client, agent.id, conversation_id=77, flow_run_id="run-a:2", **kw).json()

    assert again(customer_message="I want to talk to a human")["status"] == "handover"
    assert again()["status"] == "handover"


def test_a_call_of_a_run_that_is_still_live_is_not_expired(
    client: TestClient, db: Session, provider: Callable[..., FakeChatProvider]
) -> None:
    provider(tool_turn("order-lookup", ORDER))
    agent, first = paused(client, db)

    second = route(
        client, agent.id, conversation_id=77, flow_run_id="run-b:2", live_runs=["run-a"]
    ).json()

    assert second["status"] == "awaiting_approval"
    assert second["approval_id"] == first["approval_id"]
    held = db.get(Approval, first["approval_id"])
    assert held is not None and held.status == "pending"


def test_a_second_call_past_the_first_deadline_hands_over_instead(
    client: TestClient,
    db: Session,
    core: Core,
    access: Any,
    provider: Callable[..., FakeChatProvider],
) -> None:
    def later(_request: ChatRequest) -> ChatResult:
        # The approved tool was slow: the five minutes of the first call are over now.
        first = db.get(Approval, out["approval_id"])
        assert first is not None
        first.created_at = first.created_at - timedelta(minutes=6)
        db.commit()
        return tool_turn("order-lookup", ORDER, call_id="c2")

    provider(tool_turn("order-lookup", {}), later)
    _agent, out = paused(client, db)
    access.members[1] = "supervisor"

    answer = decide(client, out["approval_id"]).json()

    assert answer["status"] == "handover" and answer["error"]
    assert db.scalars(select(Approval).where(Approval.status == "pending")).all() == []
    assert len(core.calls) == 1  # no second note to the team


def test_the_held_call_keeps_the_event_that_started_its_run(
    client: TestClient, db: Session, access: Any, provider: Callable[..., FakeChatProvider]
) -> None:
    provider(tool_turn("order-lookup", {}), tool_turn("order-lookup", ORDER, call_id="c2"))
    _agent, out = paused(client, db, system_event="bot_handover")
    access.members[1] = "supervisor"
    first = db.get(Approval, out["approval_id"])
    assert first is not None and (first.flow or {}).get("system_event") == "bot_handover"

    answer = decide(client, out["approval_id"]).json()

    second = db.get(Approval, answer["approval_id"])
    assert second is not None and (second.flow or {}).get("system_event") == "bot_handover"
