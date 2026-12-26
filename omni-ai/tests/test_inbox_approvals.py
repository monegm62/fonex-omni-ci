"""The Unified Inbox's side of a held tool call: what waits, who may see it, and when it may
no longer run; plus the agents that use a flow function."""

from collections.abc import Callable
from datetime import UTC, datetime, timedelta
from typing import Any

import httpx
import pytest
from channel_support import Access, Core, FlowRuns
from fastapi.testclient import TestClient
from sqlalchemy.orm import Session
from test_channel_runtime import _pending, ui

from app.models import Agent, AgentTool, AiRun, Approval
from app.privacy import masking
from app.privacy.secrets_mask import MASK, mask_secrets
from app.providers.fake import FakeChatProvider
from app.runtime.approvals import FLOW_EXPIRED_MESSAGE, RUNNING_MESSAGE, STUCK_MESSAGE

Provider = Callable[..., FakeChatProvider]
URL = "/v1/runtime/conversations/77/approval"


def held(client: TestClient) -> dict[str, object] | None:
    res = client.get(URL, headers=ui())
    assert res.status_code == 200, res.text
    found: dict[str, object] | None = res.json()["approval"]
    return found


def test_a_supervisor_sees_what_waits_as_a_readable_list(
    client: TestClient, db: Session, core: Core, access: Access, provider: Provider
) -> None:
    agent, approval = _pending(client, db, provider)
    approval.arguments = {
        "subject": "Refund 1001",
        "api_key": "sk-123456789",
        "items": [{"id": 4}],
    }
    db.commit()
    access.members[1] = "supervisor"

    found = held(client)

    assert found is not None
    assert found["id"] == approval.id and found["tool_name"] == "create_ticket"
    assert found["agent_name"] == agent.name and found["can_decide"] is True
    assert found["arguments"] == [
        {"name": "subject", "value": "Refund 1001"},
        {"name": "api_key", "value": MASK},
        {"name": "items.1.id", "value": "4"},
    ]
    assert core.conversation_reads == [{"user_id": "42"}]


def test_an_agent_sees_that_it_waits_and_nothing_of_what(
    client: TestClient, db: Session, access: Access, provider: Provider
) -> None:
    _agent, approval = _pending(client, db, provider)
    access.members[1] = "agent"

    found = held(client)

    assert found is not None
    assert found["can_decide"] is False and found["arguments"] is None
    decide = f"/v1/runtime/approvals/{approval.id}"
    assert client.post(decide, json={"decision": "approve"}, headers=ui()).status_code == 403


def test_a_reader_without_access_to_the_conversation_learns_nothing(
    client: TestClient, db: Session, core: Core, provider: Provider
) -> None:
    _agent, approval = _pending(client, db, provider)
    core.answers["77"] = lambda _b: httpx.Response(404, json={})

    assert client.get(URL, headers=ui()).status_code == 404
    res = client.post(
        f"/v1/runtime/approvals/{approval.id}", json={"decision": "approve"}, headers=ui()
    )
    assert res.status_code == 404
    db.refresh(approval)
    assert approval.status == "pending"


def test_another_workspaces_conversation_shows_nothing(
    client: TestClient, db: Session, provider: Provider
) -> None:
    _pending(client, db, provider)

    res = client.get(URL, headers=ui(2))

    assert res.status_code == 200 and res.json() == {"approval": None}


def test_a_closed_or_handed_over_conversation_runs_nothing(
    client: TestClient, db: Session, core: Core, provider: Provider
) -> None:
    _agent, approval = _pending(client, db, provider)

    def tool_calls() -> list[str]:
        return [p for p in core.paths() if "/assist/" not in p]

    before = tool_calls()
    for state in (
        {"status": "resolved", "ai_available": True},
        {"status": "open", "ai_available": False},
    ):
        core.answers["77"] = lambda _b, state=state: httpx.Response(200, json=state)

        assert held(client) is None
        res = client.post(
            f"/v1/runtime/approvals/{approval.id}", json={"decision": "approve"}, headers=ui()
        )

        assert res.status_code == 409 and "handed over" in res.json()["detail"]
    db.refresh(approval)
    assert approval.status == "pending" and tool_calls() == before


def test_an_unreachable_omni_core_decides_nothing(
    client: TestClient, db: Session, core: Core, provider: Provider
) -> None:
    _agent, approval = _pending(client, db, provider)
    core.answers["77"] = lambda _b: httpx.Response(500, json={})

    res = client.post(
        f"/v1/runtime/approvals/{approval.id}", json={"decision": "approve"}, headers=ui()
    )

    assert res.status_code == 503
    db.refresh(approval)
    assert approval.status == "pending"


def test_a_decided_or_expired_call_no_longer_shows(
    client: TestClient, db: Session, provider: Provider
) -> None:
    _agent, approval = _pending(client, db, provider)
    approval.created_at = datetime.now(UTC) - timedelta(hours=25)
    db.commit()
    assert held(client) is None
    approval.created_at = datetime.now(UTC)
    approval.status = "rejected"
    db.commit()
    assert held(client) is None


def test_a_flows_call_is_gone_after_its_five_minutes_and_says_it_expired(
    client: TestClient, db: Session, provider: Provider
) -> None:
    _agent, approval = _pending(client, db, provider)
    approval.flow = {"flow_run_id": "r1:3"}
    approval.created_at = datetime.now(UTC) - timedelta(minutes=6)
    db.commit()
    assert held(client) is None

    res = client.post(
        f"/v1/runtime/approvals/{approval.id}", json={"decision": "approve"}, headers=ui()
    )

    assert res.status_code == 409 and res.json()["detail"] == FLOW_EXPIRED_MESSAGE


def test_a_call_the_runtime_expired_is_not_called_decided(
    client: TestClient, db: Session, provider: Provider
) -> None:
    # The customer asked for a person, or the channel's time limit passed.
    _agent, approval = _pending(client, db, provider)
    approval.status = "expired"
    db.commit()

    res = client.post(
        f"/v1/runtime/approvals/{approval.id}", json={"decision": "approve"}, headers=ui()
    )

    assert res.status_code == 409 and "expired" in res.json()["detail"]


def test_credentials_inside_values_are_hidden(
    client: TestClient, db: Session, provider: Provider
) -> None:
    _agent, approval = _pending(client, db, provider)
    approval.arguments = {
        "note": "use Bearer abcdefgh12345678 and fxk_abcdefghijklmnopqrstuvwxyz",
        "headers": [{"key": "Authorization", "value": "Basic dXNlcjpwYXNz"}],
    }
    db.commit()

    found = held(client)

    assert found is not None
    assert found["arguments"] == [
        {"name": "note", "value": f"use Bearer {MASK} and {MASK}"},
        {"name": "headers.1.key", "value": "Authorization"},
        {"name": "headers.1.value", "value": MASK},
    ]


@pytest.mark.parametrize("may_act", [True, False])
def test_a_flows_call_follows_omni_cores_rule_for_its_run(
    client: TestClient, db: Session, core: Core, provider: Provider, may_act: bool
) -> None:
    _agent, approval = _pending(client, db, provider)
    approval.flow = {"flow_run_id": "r1:3", "system_event": "bot_handover"}
    db.commit()
    # Only omni-core's answer counts: a resolved conversation alone lets nothing run.
    state = {"status": "resolved", "ai_available": False, "flow_may_act": may_act}
    core.answers["77"] = lambda _b: httpx.Response(200, json=state)

    assert (held(client) is not None) is may_act
    assert core.conversation_reads[-1] == {"user_id": "42", "system_event": "bot_handover"}
    res = client.post(
        f"/v1/runtime/approvals/{approval.id}", json={"decision": "reject"}, headers=ui()
    )
    assert res.status_code == (200 if may_act else 409)


@pytest.mark.parametrize("flow", [None, {"flow_run_id": "r1:3"}])
def test_an_omni_core_without_the_field_is_unavailable_not_closed(
    client: TestClient, db: Session, core: Core, provider: Provider, flow: dict[str, str] | None
) -> None:
    _agent, approval = _pending(client, db, provider)
    approval.flow = flow
    db.commit()
    core.answers["77"] = lambda _b: httpx.Response(200, json={"status": "open"})

    assert client.get(URL, headers=ui()).status_code == 503
    res = client.post(
        f"/v1/runtime/approvals/{approval.id}", json={"decision": "approve"}, headers=ui()
    )
    assert res.status_code == 503


def test_every_shape_of_a_credential_is_hidden(
    client: TestClient, db: Session, provider: Provider
) -> None:
    _agent, approval = _pending(client, db, provider)
    approval.arguments = {
        "clientSecret": "s1",
        "access_key": "s2",
        "header": {"name": "Authorization", "value": "s3"},
        "name": "Cookie",
        "value": "s4",
    }
    db.commit()

    found = held(client)

    assert found is not None
    shown = {row["name"]: row["value"] for row in found["arguments"]}
    assert shown == {
        "clientSecret": MASK,
        "access_key": MASK,
        "header.name": "Authorization",
        "header.value": MASK,
        "name": "Cookie",
        "value": MASK,
    }


@pytest.mark.parametrize(
    ("ago", "message"),
    [(timedelta(seconds=5), RUNNING_MESSAGE), (timedelta(minutes=5), STUCK_MESSAGE)],
)
def test_a_second_approval_mid_run_says_it_is_still_running(
    client: TestClient, db: Session, provider: Provider, ago: timedelta, message: str
) -> None:
    _agent, approval = _pending(client, db, provider)
    approval.status = "approved"  # claimed; its turn has stored no outcome
    approval.decided_at = datetime.now(UTC) - ago
    db.commit()

    res = client.post(
        f"/v1/runtime/approvals/{approval.id}", json={"decision": "approve"}, headers=ui()
    )

    assert res.status_code == 409 and res.json()["detail"] == message


def test_the_agents_that_use_a_function_are_named(
    client: TestClient, db: Session, access: Access, provider: Provider
) -> None:
    agent, _approval = _pending(client, db, provider)
    draft = Agent(account_id=1, name="draft row", soul="x", draft_of_id=agent.id)
    db.add(draft)
    db.flush()
    # Only the draft has it: the agent is named under its own name, once.
    db.add(AgentTool(agent_id=draft.id, tool_kind="function", function_id=9))
    db.commit()
    access.members[1] = "supervisor"

    res = client.get("/v1/function-agents/9", headers=ui())

    assert res.json() == {"items": [{"id": agent.id, "name": agent.name}]}
    assert client.get("/v1/function-agents/9", headers=ui(2)).json() == {"items": []}
    assert client.get("/v1/function-agents/8", headers=ui()).json() == {"items": []}


def test_a_function_result_keeps_its_page_tokens() -> None:
    result = {"next_page_token": "p2", "page_token": "p1", "next_token": "n", "sync_token": "s"}

    assert mask_secrets(result) == result
    assert mask_secrets({"api_token": "a", "params.token": "t"}) == {
        "api_token": MASK,
        "params.token": MASK,
    }


def _held_by_flow(client: TestClient, db: Session, provider: Provider) -> Approval:
    _agent, approval = _pending(client, db, provider)
    approval.flow = {"flow_run_id": "r1:3", "schema": None}
    db.commit()
    return approval


def _approve(client: TestClient, approval: Approval) -> httpx.Response:
    return client.post(
        f"/v1/runtime/approvals/{approval.id}", json={"decision": "approve"}, headers=ui()
    )


def test_a_call_whose_flow_run_no_longer_waits_expires_and_runs_nothing(
    client: TestClient, db: Session, core: Core, flow_runs: FlowRuns, provider: Provider
) -> None:
    # Resolved then reopened: omni-core would still let a flow act here.
    approval = _held_by_flow(client, db, provider)
    flow_runs.answer = httpx.Response(200, json={"waiting": False})
    before = [p for p in core.paths() if "/assist/" not in p]

    assert held(client) is None
    db.refresh(approval)
    assert approval.status == "pending"  # reading changes nothing
    for _ in range(2):
        res = _approve(client, approval)
        assert res.status_code == 409 and res.json()["detail"] == FLOW_EXPIRED_MESSAGE

    db.refresh(approval)
    assert approval.status == "expired" and approval.outcome is None
    assert [p for p in core.paths() if "/assist/" not in p] == before
    assert flow_runs.asked == [(1, "r1", 3)] * 2


@pytest.mark.parametrize(
    "answer",
    [
        None,
        httpx.Response(404, json={}),
        httpx.Response(500, json={}),
        httpx.Response(200, json={"waiting": "yes"}),
        httpx.Response(200, json={}),
    ],
)
def test_an_omni_flows_that_cannot_say_decides_nothing(
    client: TestClient,
    db: Session,
    flow_runs: FlowRuns,
    provider: Provider,
    answer: httpx.Response | None,
) -> None:
    approval = _held_by_flow(client, db, provider)
    if answer is None:
        flow_runs.down = True
    else:
        flow_runs.answer = answer

    assert client.get(URL, headers=ui()).status_code == 503
    assert _approve(client, approval).status_code == 503
    db.refresh(approval)
    assert approval.status == "pending"


def test_a_waiting_runs_call_is_approved_once(
    client: TestClient, db: Session, flow_runs: FlowRuns, provider: Provider
) -> None:
    approval = _held_by_flow(client, db, provider)

    first = _approve(client, approval)
    # The run has moved on since: the stored answer comes back, nothing is asked or run again.
    flow_runs.answer = httpx.Response(200, json={"waiting": False})
    again = _approve(client, approval)

    assert first.status_code == again.status_code == 200 and again.json() == first.json()
    assert flow_runs.asked == [(1, "r1", 3)]
    assert db.query(AiRun).count() == 2  # the held turn and one resumed turn


def test_another_workspace_cannot_reach_the_run_and_a_channel_call_asks_nothing(
    client: TestClient, db: Session, flow_runs: FlowRuns, provider: Provider
) -> None:
    approval = _held_by_flow(client, db, provider)
    res = client.post(
        f"/v1/runtime/approvals/{approval.id}", json={"decision": "approve"}, headers=ui(2)
    )
    assert res.status_code == 404
    assert client.get(URL, headers=ui(2)).json() == {"approval": None}
    approval.flow = None
    db.commit()

    assert held(client) is not None
    assert _approve(client, approval).status_code == 200
    assert flow_runs.asked == []


def test_omni_flows_is_asked_after_every_other_call_just_before_the_claim(
    client: TestClient,
    db: Session,
    flow_runs: FlowRuns,
    provider: Provider,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    approval = _held_by_flow(client, db, provider)
    real = masking.for_conversation

    def cancelled_meanwhile(*args: Any, **kwargs: Any) -> masking.Masker:
        # The decision's own setup asks omni-core; the run is cancelled during it.
        flow_runs.answer = httpx.Response(200, json={"waiting": False})
        return real(*args, **kwargs)

    monkeypatch.setattr(masking, "for_conversation", cancelled_meanwhile)

    res = _approve(client, approval)

    assert res.status_code == 409 and res.json()["detail"] == FLOW_EXPIRED_MESSAGE
    db.refresh(approval)
    assert approval.status == "expired" and db.query(AiRun).count() == 1


def test_a_queue_number_is_shown_and_camel_case_credentials_are_not() -> None:
    shown = {"queue_token": "A18", "queueToken": "A19", "max_tokens": 5}
    hidden = [
        "userPassword",
        "sessionToken",
        "userToken",
        "accessToken",
        "idToken",
        "session_token",
        "id_token",
        "api_token",
        "csrf_token",
        "client_token",
        "x-csrf-token",
        "token",
        "params.token",
        "apiKey",
        "userAPIKey",
        "oAuthToken",
    ]

    assert mask_secrets(shown) == shown
    assert mask_secrets(dict.fromkeys(hidden, "v")) == dict.fromkeys(hidden, MASK)
