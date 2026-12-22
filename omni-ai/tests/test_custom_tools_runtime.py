"""Custom tools at run time (Phase 7 S5): offered to the model, run in the sandbox, HITL.

The sandbox runs for real with the ``subprocess`` backend.
"""

import json
import time
from collections.abc import Generator
from typing import Any

import pytest
from sqlalchemy import select
from sqlalchemy.orm import Session

from app import custom_tools as ct
from app.models import Agent, AgentTool, AiRunStep, AiSession, Approval, CustomTool
from app.providers.base import ChatRequest, ChatResult, ToolCall, Usage
from app.providers.fake import FakeChatProvider
from app.runtime import engine
from app.runtime.engine import Limits, RunEvent, TurnOutcome, resume_turn, run_turn
from app.sandbox.runner import RunResult
from app.secret_box import encrypt_string, resolve_key

SECRET = "sk-runtime-secret-7777"
SOURCE = """
import os

def lookup(order_id: str, qty: int = 1):
    print("looking up", order_id, os.environ["API_KEY"])
    return {"order": order_id, "qty": qty, "status": "shipped", "key": os.environ["API_KEY"],
            "message": os.environ["OMNI_MESSAGE"]}

def boom(order_id: str):
    raise RuntimeError("no such order " + order_id)
"""


def _custom(
    db: Session,
    *,
    account_id: int = 1,
    name: str = "order-lookup",
    entry: str = "lookup",
    allow: list[str] | None = None,
) -> CustomTool:
    params = ct.detect(SOURCE, entry)
    tool = CustomTool(
        account_id=account_id,
        name=name,
        description="Finds an order.",
        language="python",
        source_code=SOURCE,
        entry_function=entry,
        parameters=[
            {**p, "description": "The order number" if p["name"] == "order_id" else ""}
            for p in params
        ],
        secrets_enc=[{"name": "API_KEY", "value_enc": encrypt_string(SECRET, resolve_key())}],
        env_prefix="OMNI",
        network_allow_list=allow or [],
    )
    db.add(tool)
    db.flush()
    return tool


def _agent(db: Session, account_id: int = 1) -> Agent:
    agent = Agent(account_id=account_id, name="Sales", soul="You sell.")
    db.add(agent)
    db.flush()
    return agent


def _give(
    db: Session, agent: Agent, tool: CustomTool, *, hitl: bool = False, terminal: bool = False
) -> None:
    db.add(
        AgentTool(
            agent_id=agent.id,
            tool_kind="custom",
            custom_tool_id=tool.id,
            hitl=hitl,
            terminal=terminal or hitl,
        )
    )
    db.flush()


def _drive(turn: Generator[RunEvent, None, TurnOutcome]) -> tuple[list[RunEvent], TurnOutcome]:
    events: list[RunEvent] = []
    while True:
        try:
            events.append(next(turn))
        except StopIteration as finished:
            return events, finished.value


def _run(
    db: Session,
    agent: Agent,
    provider: FakeChatProvider,
    *,
    session_id: int | None = None,
    limits: Limits | None = None,
) -> tuple[list[RunEvent], TurnOutcome]:
    return _drive(
        run_turn(
            db,
            agent=agent,
            provider=provider,
            model="m",
            history=[],
            user_text="Where is A7?",
            trigger="test",
            session_id=session_id,
            limits=limits,
        )
    )


def _call(name: str, args: dict[str, Any], call_id: str = "c1") -> ChatResult:
    return ChatResult("", tool_calls=(ToolCall(call_id, name, args),), usage=Usage(5, 2))


def _steps(db: Session) -> list[AiRunStep]:
    return list(db.scalars(select(AiRunStep).order_by(AiRunStep.run_id, AiRunStep.ordinal)))


def test_the_model_sees_the_tool_with_a_schema_from_its_parameters(db: Session) -> None:
    agent = _agent(db)
    _give(db, agent, _custom(db))
    _give(db, agent, _custom(db, account_id=2, name="foreign"))  # never offered
    provider = FakeChatProvider()
    _run(db, agent, provider)
    tools = {t.name: t for t in provider.requests[0].tools}
    assert set(tools) == {"order-lookup", "handover"}
    assert tools["order-lookup"].description == "Finds an order."
    assert tools["order-lookup"].input_schema == {
        "type": "object",
        "properties": {
            "order_id": {"type": "string", "description": "The order number"},
            "qty": {"type": "integer", "default": 1},
        },
        "required": ["order_id"],
        "additionalProperties": False,
    }


def test_a_call_runs_in_the_sandbox_and_secrets_never_reach_the_model_or_steps(
    db: Session,
) -> None:
    agent = _agent(db)
    _give(db, agent, _custom(db))

    def answer(request: ChatRequest) -> ChatResult:
        result = json.loads(request.messages[-1].content)
        assert result["order"] == "A7" and result["status"] == "shipped"
        assert result["key"] == "***" and result["message"] == "Where is A7?"
        return ChatResult("A7 has shipped.")

    provider = FakeChatProvider([_call("order-lookup", {"order_id": "A7"}), answer])
    events, outcome = _run(db, agent, provider)
    assert outcome.status == "replied" and outcome.reply == "A7 has shipped."
    assert [e.type for e in events] == ["run_started", "tool_call", "tool_result", "done"]
    assert SECRET not in json.dumps([m.content for m in provider.requests[1].messages])
    steps = _steps(db)
    assert all(SECRET not in json.dumps([s.arguments, s.result_excerpt]) for s in steps)
    call = next(s for s in steps if s.kind == "tool_call")
    assert call.tool_name == "order-lookup" and call.arguments == {"order_id": "A7"}


def test_a_failing_tool_goes_back_to_the_model_as_an_error(db: Session) -> None:
    agent = _agent(db)
    _give(db, agent, _custom(db, name="boom", entry="boom"))
    provider = FakeChatProvider(
        [_call("boom", {"order_id": "Z"}), ChatResult("Sorry, I cannot find it.")]
    )
    _, outcome = _run(db, agent, provider)
    assert outcome.reply == "Sorry, I cannot find it."
    assert json.loads(provider.requests[1].messages[-1].content) == {
        "error": "RuntimeError: no such order Z"
    }


def test_bad_arguments_are_refused_before_the_sandbox(
    db: Session, monkeypatch: pytest.MonkeyPatch
) -> None:
    ran: list[object] = []
    monkeypatch.setattr(ct, "run_tool", lambda *a, **k: ran.append(a))
    agent = _agent(db)
    _give(db, agent, _custom(db))
    provider = FakeChatProvider([_call("order-lookup", {"qty": "x"}), ChatResult("Which order?")])
    _, outcome = _run(db, agent, provider)
    assert outcome.reply == "Which order?" and ran == []
    assert json.loads(provider.requests[1].messages[-1].content) == {
        "error": "Check the parameters. A value is empty or invalid."
    }


def test_a_terminal_tool_replies_with_its_result(db: Session) -> None:
    agent = _agent(db)
    _give(db, agent, _custom(db), terminal=True)
    provider = FakeChatProvider([_call("order-lookup", {"order_id": "A7"})])
    _, outcome = _run(db, agent, provider)
    assert outcome.status == "replied" and json.loads(outcome.reply)["order"] == "A7"
    assert SECRET not in outcome.reply and len(provider.requests) == 1


def test_results_are_capped_like_mcp_results(db: Session, monkeypatch: pytest.MonkeyPatch) -> None:
    def big(*_a: object, **_k: object) -> RunResult:
        return RunResult(True, "x" * 20_000, None, None, "", False, 1)

    monkeypatch.setattr(ct, "run_tool", big)
    agent = _agent(db)
    _give(db, agent, _custom(db))
    provider = FakeChatProvider([_call("order-lookup", {"order_id": "A7"}), ChatResult("ok")])
    _run(db, agent, provider)
    sent = provider.requests[1].messages[-1].content
    assert len(sent) <= ct.RESULT_CHARS + len(ct.TRUNCATED) and sent.endswith("[truncated]")


def test_a_network_allow_list_is_refused_until_the_egress_proxy_exists(db: Session) -> None:
    agent = _agent(db)
    _give(db, agent, _custom(db, allow=["api.example.com"]))
    provider = FakeChatProvider([_call("order-lookup", {"order_id": "A7"}), ChatResult("Later.")])
    _run(db, agent, provider)
    assert json.loads(provider.requests[1].messages[-1].content) == {"error": ct.NETWORK_NOTICE}


def test_the_run_time_budget_bounds_the_sandbox(
    db: Session, monkeypatch: pytest.MonkeyPatch
) -> None:
    seen: list[float] = []

    def record(*_a: object, limits: Any = None, **_k: object) -> RunResult:
        seen.append(limits.wall_seconds)
        return RunResult(True, "done", None, None, "", False, 1)

    monkeypatch.setattr(ct, "run_tool", record)
    agent = _agent(db)
    _give(db, agent, _custom(db))
    provider = FakeChatProvider([_call("order-lookup", {"order_id": "A7"}), ChatResult("ok")])
    _run(db, agent, provider, limits=Limits(deadline=time.monotonic() + 3))
    assert seen and 0 < seen[0] <= 3
    monkeypatch.setattr(engine, "TOOL_BUDGET_SECONDS", 0.0)
    spent = FakeChatProvider([_call("order-lookup", {"order_id": "A7"}), ChatResult("ok")])
    _run(db, agent, spent)
    assert json.loads(spent.requests[1].messages[-1].content) == {"error": engine.BUDGET_MESSAGE}


def test_a_hitl_custom_tool_waits_for_approval_and_runs_once_approved(db: Session) -> None:
    agent = _agent(db)
    tool = _custom(db)
    _give(db, agent, tool, hitl=True)
    session = AiSession(account_id=1, agent_id=agent.id, test_key="key-12345678", state={})
    db.add(session)
    db.flush()
    provider = FakeChatProvider([_call("order-lookup", {"order_id": "A7"})])
    events, outcome = _run(db, agent, provider, session_id=session.id)
    assert outcome.status == "awaiting_approval"
    required = next(e for e in events if e.type == "approval_required").data
    assert required["tool"] == "order-lookup" and required["server"] is None
    approval = db.get_one(Approval, outcome.approval_id)
    assert approval.custom_tool_id == tool.id
    tool.name = "renamed"  # found by id, not by name
    db.commit()
    approval.status = "approved"
    db.commit()
    _, resumed = _drive(
        resume_turn(
            db,
            approval=approval,
            approve=True,
            agent=agent,
            provider=FakeChatProvider(),
            model="m",
            history=[],
            trigger="test",
        )
    )
    assert resumed.status == "replied" and json.loads(resumed.reply)["order"] == "A7"
    assert json.loads(resumed.reply)["message"] == "Where is A7?"


def test_a_deleted_tool_is_gone_when_the_approval_comes(db: Session) -> None:
    agent = _agent(db)
    tool = _custom(db)
    _give(db, agent, tool, hitl=True)
    session = AiSession(account_id=1, agent_id=agent.id, test_key="key-12345678", state={})
    db.add(session)
    db.flush()
    _, outcome = _run(
        db,
        agent,
        FakeChatProvider([_call("order-lookup", {"order_id": "A7"})]),
        session_id=session.id,
    )
    approval = db.get_one(Approval, outcome.approval_id)
    db.query(AgentTool).delete()
    db.delete(tool)
    db.commit()
    provider = FakeChatProvider([ChatResult("It is no longer possible.")])
    _, resumed = _drive(
        resume_turn(
            db,
            approval=approval,
            approve=True,
            agent=agent,
            provider=provider,
            model="m",
            history=[],
            trigger="test",
        )
    )
    assert resumed.reply == "It is no longer possible."
    assert json.loads(provider.requests[0].messages[-1].content) == {"error": engine.GONE_MESSAGE}


def test_a_name_taken_by_another_tool_gets_the_id(db: Session) -> None:
    agent = _agent(db)
    _give(db, agent, _custom(db, name="handover"))
    db.add(AgentTool(agent_id=agent.id, tool_kind="builtin", builtin_key="handover"))
    db.flush()
    provider = FakeChatProvider()
    _run(db, agent, provider)
    names = {t.name for t in provider.requests[0].tools}
    assert "handover" in names and any(n.startswith("handover_") for n in names)
