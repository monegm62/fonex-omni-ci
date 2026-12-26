"""Workspace Functions as AI Agent tools (docs/phase-8-design.md §8.6): the Function lives and
runs in omni-flows; omni-ai keeps what it takes and calls it with checked arguments."""

import json
from typing import Any

import httpx
import pytest
from channel_support import FLOWS_SECRET
from fastapi import HTTPException
from sqlalchemy import select
from sqlalchemy.orm import Session
from test_custom_tools_runtime import _agent, _drive

from app import agent_versions, agents_service, flows_client, service_token
from app.config import Settings
from app.models import AgentTool, AiRunStep, AiSession, Approval
from app.providers.base import ChatRequest, ChatResult, ToolCall, Usage
from app.providers.fake import FakeChatProvider
from app.runtime.engine import resume_turn, run_turn

SCHEMA = {"type": "object", "properties": {"n": {"type": "number"}}, "required": ["n"]}
FUNCTION = {"id": 4, "name": "double", "description": "Twice a number", "params_schema": SCHEMA}


class Flows:
    """omni-flows' internal function routes for workspace 1."""

    def __init__(self) -> None:
        self.invoked: list[dict[str, Any]] = []
        self.answer = httpx.Response(200, json={"result": 8, "logs": []})
        self.down = False

    def handler(self, request: httpx.Request) -> httpx.Response:
        if self.down:
            raise httpx.ConnectError("refused")
        token = request.headers["authorization"].removeprefix("Bearer ")
        claims = service_token.verify(token, FLOWS_SECRET, audience="omni-flows", issuer="omni-ai")
        if request.method == "GET":
            assert request.url.params["account_id"] == str(claims["account_id"])
            found = claims["account_id"] == 1 and request.url.path.endswith("/functions/4")
            return httpx.Response(200, json=FUNCTION) if found else httpx.Response(404, json={})
        assert request.url.path == "/internal/v1/functions/4/invoke"
        self.invoked.append(json.loads(request.content))
        return self.answer


@pytest.fixture()
def flows(monkeypatch: pytest.MonkeyPatch) -> Flows:
    fake = Flows()
    settings = Settings(
        omni_flows_url="http://flows.test", omni_flows_service_token_secret=FLOWS_SECRET
    )
    client = httpx.Client(transport=httpx.MockTransport(fake.handler))
    monkeypatch.setattr(
        flows_client, "get_client", lambda: flows_client.FlowsClient(settings, client)
    )
    return fake


def give(db: Session, account_id: int = 1, *, hitl: bool = False) -> Any:
    agent = _agent(db, account_id)
    choice = agents_service.ToolChoice("function", function_id=4, hitl=hitl)
    agents_service.set_tools(db, account_id, agent.id, [choice])
    db.commit()
    return agent


def turn(db: Session, agent: Any, *steps: Any, **kw: Any) -> tuple[FakeChatProvider, Any]:
    fake = FakeChatProvider(list(steps))
    _events, outcome = _drive(
        run_turn(
            db,
            agent=agent,
            provider=fake,
            model="fake",
            history=[],
            user_text="double 4",
            trigger="test",
            **kw,
        )
    )
    return fake, outcome


def calls(arguments: dict[str, Any]) -> ChatResult:
    return ChatResult("", (ToolCall("c1", "double", arguments),), Usage(10, 5), "tool_use")


def told(request: ChatRequest) -> str:
    return request.messages[-1].content


def test_attaching_keeps_what_the_function_takes(db: Session, flows: Flows) -> None:
    agent = give(db)
    link = db.scalars(select(AgentTool)).one()
    assert link.tool_kind == "function" and link.function_id == 4
    assert link.definition == {k: v for k, v in FUNCTION.items() if k != "id"}
    [listed] = agents_service.tools_by_agent(db, [agent.id])[agent.id]
    assert listed["name"] == "double" and listed["function_id"] == 4 and listed["available"]


def test_another_workspaces_function_cannot_be_attached(db: Session, flows: Flows) -> None:
    with pytest.raises(HTTPException) as refused:
        give(db, account_id=2)
    assert refused.value.status_code == 422
    flows.down = True
    with pytest.raises(HTTPException) as refused:
        give(db)
    assert refused.value.status_code == 503


def test_the_agent_calls_it_for_its_own_workspace(db: Session, flows: Flows) -> None:
    fake, outcome = turn(db, give(db), calls({"n": 4}), ChatResult("It is 8."))
    assert outcome.reply == "It is 8."
    assert flows.invoked == [{"account_id": 1, "args": {"n": 4}, "context": {}}]
    assert fake.requests[0].tools[0].input_schema == SCHEMA
    assert told(fake.requests[1]) == "8"


@pytest.mark.parametrize(
    ("arguments", "answer", "expected", "runs"),
    [
        ({"n": "four"}, None, "Invalid arguments", 0),
        ({"n": 4}, (503, {"error": "code_unavailable"}), "cannot run code", 1),
        (
            {"n": 4},
            (422, {"error": "code_error", "message": "sk-live-1 boom"}),
            "The function failed",
            1,
        ),
        ({"n": 4}, (404, {}), "no longer exists", 1),
        ({"n": 4}, (500, {}), "did not answer", 1),
    ],
)
def test_a_failure_is_a_tool_error_the_agent_reads(
    db: Session,
    flows: Flows,
    arguments: dict[str, Any],
    answer: tuple[int, dict[str, Any]] | None,
    expected: str,
    runs: int,
) -> None:
    agent = give(db)
    if answer:
        flows.answer = httpx.Response(answer[0], json=answer[1])
    fake, outcome = turn(db, agent, calls(arguments), ChatResult("Sorry."))
    assert outcome.status == "replied"
    error = json.loads(told(fake.requests[1]))["error"]
    assert expected in error and "boom" not in error and "four" not in error
    assert len(flows.invoked) == runs


def test_a_long_result_is_cut(db: Session, flows: Flows) -> None:
    flows.answer = httpx.Response(200, json={"result": "x" * 100_000, "logs": []})
    fake, _ = turn(db, give(db), calls({"n": 4}), ChatResult("ok"))
    assert len(told(fake.requests[1])) < 25_000


def test_a_held_function_runs_once_approved(db: Session, flows: Flows) -> None:
    agent = give(db, hitl=True)
    session = AiSession(account_id=1, agent_id=agent.id)
    db.add(session)
    db.commit()
    _, outcome = turn(db, agent, calls({"n": 4}), session_id=session.id)
    assert outcome.status == "awaiting_approval" and flows.invoked == []
    approval = db.scalars(select(Approval)).one()
    assert approval.function_id == 4
    _events, done = _drive(
        resume_turn(
            db,
            approval=approval,
            approve=True,
            agent=agent,
            provider=FakeChatProvider([]),
            model="fake",
            history=[],
            trigger="test",
        )
    )
    assert done.reply == "8" and len(flows.invoked) == 1


def test_a_version_keeps_the_function_tool(db: Session, flows: Flows) -> None:
    agent = give(db)
    kept = agent_versions.snapshot(db, agent)
    assert kept["tools"][0]["function_id"] == 4
    assert {"kind": "function", "id": 4}.items() <= kept["definitions"][0].items()
    agents_service.set_tools(db, 1, agent.id, [])
    flows.down = True  # a restore needs nothing from omni-flows
    assert agent_versions.apply_config(db, agent, kept, agent) == []
    db.commit()
    assert agent_versions.snapshot(db, agent) == kept


def test_undeclared_arguments_are_not_passed_on(db: Session, flows: Flows) -> None:
    turn(db, give(db), calls({"n": 4, "admin": True}), ChatResult("ok"))
    assert flows.invoked == [{"account_id": 1, "args": {"n": 4}, "context": {}}]


def test_secret_arguments_are_masked_wherever_they_are_kept(
    db: Session, flows: Flows, monkeypatch: pytest.MonkeyPatch
) -> None:
    properties = {name: {"type": "string"} for name in ("api_key", "note")}
    monkeypatch.setitem(FUNCTION, "params_schema", {"type": "object", "properties": properties})
    agent = give(db, hitl=True)
    session = AiSession(account_id=1, agent_id=agent.id)
    db.add(session)
    db.commit()
    args = {"api_key": "s3cret-value", "note": "Bearer abcdefgh12345678"}
    fake = FakeChatProvider([calls(args)])
    events, outcome = _drive(
        run_turn(
            db,
            agent=agent,
            provider=fake,
            model="fake",
            history=[],
            user_text="go",
            trigger="test",
            session_id=session.id,
        )
    )
    approval = db.scalars(select(Approval)).one()
    done_events, _ = _drive(
        resume_turn(
            db,
            approval=approval,
            approve=True,
            agent=agent,
            provider=FakeChatProvider([]),
            model="fake",
            history=[],
            trigger="test",
        )
    )

    assert outcome.status == "awaiting_approval"
    # The function itself gets the real values.
    assert flows.invoked == [{"account_id": 1, "args": args, "context": {}}]
    shown = [e.data for e in (*events, *done_events) if "arguments" in e.data]
    shown += [{"arguments": s.arguments} for s in db.scalars(select(AiRunStep))]
    assert len(shown) >= 4
    text = json.dumps(shown)
    assert "s3cret-value" not in text and "abcdefgh12345678" not in text


def test_secrets_in_a_result_are_masked(db: Session, flows: Flows) -> None:
    body = {"access_token": "tok-123456", "items": [{"password": "pw-123456"}], "n": 8}
    flows.answer = httpx.Response(200, json={"result": body, "logs": []})
    fake, _ = turn(db, give(db), calls({"n": 4}), ChatResult("ok"))

    kept = told(fake.requests[1]) + "".join(
        s.result_excerpt or "" for s in db.scalars(select(AiRunStep))
    )
    assert "tok-123456" not in kept and "pw-123456" not in kept
    assert json.loads(told(fake.requests[1]))["access_token"] == "\u2022" * 8
    assert json.loads(told(fake.requests[1]))["n"] == 8
