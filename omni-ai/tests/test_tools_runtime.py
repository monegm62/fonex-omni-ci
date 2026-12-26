"""Agent tools at run time (Phase 7 S4): MCP and built-in tools, Terminal, HITL approvals.

MCP calls go to the in-process demo server (``mcp_testserver``) through the SDK client.
"""

import json
from collections.abc import Generator, Iterator
from datetime import UTC, datetime, timedelta
from typing import Any

import pytest
from fastapi.testclient import TestClient
from mcp_testserver import URL, Recorder, demo_server, serve
from sqlalchemy import select, update
from sqlalchemy.orm import Session

from app.auth import AuthenticatedActor, get_current_actor
from app.config import Settings, get_settings
from app.db import get_session
from app.main import app
from app.mcp import client as mcp_client
from app.mcp.client import seal_header
from app.models import (
    Agent,
    AgentTeam,
    AgentTool,
    AiRun,
    AiRunStep,
    AiSession,
    Approval,
    McpConnection,
    McpTool,
)
from app.providers.base import ChatProvider, ChatRequest, ChatResult, ToolCall, Usage
from app.providers.fake import FakeChatProvider
from app.routers import test_console
from app.runtime import engine
from app.runtime.engine import (
    REJECTED_MESSAGE,
    RunEvent,
    TurnOutcome,
    mcp_tool_name,
    resume_turn,
    run_turn,
)
from app.tools.builtins import BuiltinError, run_dry
from app.workspace import WorkspaceActor, get_access_client

SECRET = "Bearer runtime-secret-991"
TOOLS = ("get_order", "cancel_order", "boom", "slow", "whoami")


@pytest.fixture()
def recorder() -> Recorder:
    return Recorder()


@pytest.fixture(autouse=True)
def demo(monkeypatch: pytest.MonkeyPatch, recorder: Recorder) -> None:
    server = demo_server()

    @server.tool()
    def whoami() -> str:
        """Echoes the caller's Authorization header."""
        return f"you sent {recorder.headers[-1].get('authorization', '')}"

    monkeypatch.setattr(mcp_client, "open_transport", serve(server, recorder))


def _server(
    db: Session, account_id: int = 1, name: str = "Demo Store", status: str = "synced"
) -> McpConnection:
    conn = McpConnection(
        account_id=account_id,
        name=name,
        transport="streamable_http",
        url=URL,
        headers_enc=[seal_header("Authorization", SECRET, production=False)],
        sync_status=status,
        synced_at=datetime.now(UTC) if status == "synced" else None,
    )
    db.add(conn)
    db.flush()
    for tool in (*TOOLS, "retired"):
        db.add(
            McpTool(
                connection_id=conn.id,
                account_id=account_id,
                name=tool,
                description=f"The {tool} tool",
                input_schema={"type": "object", "properties": {"order_id": {"type": "string"}}},
                available=tool != "retired",
            )
        )
    db.flush()
    return conn


def _tool(db: Session, conn: McpConnection, name: str) -> McpTool:
    return db.scalars(
        select(McpTool).where(McpTool.connection_id == conn.id, McpTool.name == name)
    ).one()


def _agent(db: Session, name: str = "Sales", account_id: int = 1) -> Agent:
    agent = Agent(account_id=account_id, name=name, soul=f"You are {name}.")
    db.add(agent)
    db.flush()
    return agent


def _give(
    db: Session, agent: Agent, tool: McpTool | str, *, hitl: bool = False, terminal: bool = False
) -> None:
    if isinstance(tool, str):
        db.add(
            AgentTool(
                agent_id=agent.id,
                tool_kind="builtin",
                builtin_key=tool,
                hitl=hitl,
                terminal=terminal or hitl,
            )
        )
    else:
        db.add(
            AgentTool(
                agent_id=agent.id,
                tool_kind="mcp",
                mcp_tool_id=tool.id,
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


def _session(db: Session, agent: Agent) -> AiSession:
    session = AiSession(
        account_id=agent.account_id, agent_id=agent.id, test_key="key-12345678", state={}
    )
    db.add(session)
    db.flush()
    return session


def _run(
    db: Session, agent: Agent, provider: ChatProvider, *, session_id: int | None = None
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
        )
    )


def _call(name: str, args: dict[str, Any] | None = None, call_id: str = "c1") -> ChatResult:
    return ChatResult("", tool_calls=(ToolCall(call_id, name, args or {}),), usage=Usage(5, 2))


def _steps(db: Session) -> list[AiRunStep]:
    return list(db.scalars(select(AiRunStep).order_by(AiRunStep.run_id, AiRunStep.ordinal)))


# --- Task 6: tool specs and MCP calls ----------------------------------------------------------


def test_tool_names_are_short_safe_and_distinct() -> None:
    assert mcp_tool_name("Demo Store", "get_order", 1, set()) == "demo_store__get_order"
    long = mcp_tool_name("A" * 80, "tool.with spaces/" + "x" * 80, 42, set())
    assert len(long) <= 64 and long.endswith("_42")
    assert all(c.isalnum() or c in "_-" for c in long)
    taken = {"demo_store__get_order"}
    assert mcp_tool_name("Demo Store", "get_order", 9, taken) == "demo_store__get_order_9"


def test_the_model_sees_available_tools_of_ready_servers_and_built_ins(db: Session) -> None:
    ready = _server(db)
    broken = _server(db, name="Broken", status="failed")
    agent = _agent(db)
    _give(db, agent, _tool(db, ready, "get_order"))
    _give(db, agent, _tool(db, ready, "retired"))  # kept on the agent, skipped at run time
    _give(db, agent, _tool(db, broken, "get_order"))
    _give(db, agent, "add_label")
    provider = FakeChatProvider()
    _run(db, agent, provider)
    tools = {t.name: t for t in provider.requests[0].tools}
    assert set(tools) == {"demo_store__get_order", "add_label", "handover"}
    assert tools["demo_store__get_order"].description == "The get_order tool"
    assert tools["demo_store__get_order"].input_schema["properties"]["order_id"]


def test_an_mcp_call_is_audited_and_its_result_goes_back_to_the_model(db: Session) -> None:
    agent = _agent(db)
    _give(db, agent, _tool(db, _server(db), "get_order"))

    def answer(request: ChatRequest) -> ChatResult:
        assert request.messages[-1].role == "tool"
        assert request.messages[-1].content == "Order A7: shipped"
        return ChatResult("A7 has shipped.")

    provider = FakeChatProvider([_call("demo_store__get_order", {"order_id": "A7"}), answer])
    events, outcome = _run(db, agent, provider)
    assert outcome.status == "replied" and outcome.reply == "A7 has shipped."
    assert [e.type for e in events] == ["run_started", "tool_call", "tool_result", "done"]
    steps = [(s.kind, s.tool_name) for s in _steps(db)]
    assert ("tool_call", "demo_store__get_order") in steps
    result = next(s for s in _steps(db) if s.kind == "tool_result")
    assert result.result_excerpt == "Order A7: shipped" and result.duration_ms >= 0
    call = next(s for s in _steps(db) if s.kind == "tool_call")
    assert call.arguments == {"order_id": "A7"}


def test_header_values_never_reach_the_model_or_the_steps(db: Session) -> None:
    agent = _agent(db)
    _give(db, agent, _tool(db, _server(db), "whoami"))
    provider = FakeChatProvider([_call("demo_store__whoami"), ChatResult("ok")])
    _run(db, agent, provider)
    assert SECRET not in json.dumps([m.content for m in provider.requests[1].messages])
    assert all(SECRET not in (s.result_excerpt or "") for s in _steps(db))


def test_two_failed_tool_calls_in_a_row_hand_over(db: Session) -> None:
    agent = _agent(db)
    _give(db, agent, _tool(db, _server(db), "boom"))
    provider = FakeChatProvider(
        [_call("demo_store__boom"), _call("demo_store__boom", call_id="c2")]
    )
    _, outcome = _run(db, agent, provider)
    assert outcome.status == "handover" and outcome.error == "Tools failed twice in a row"
    failed = [s for s in _steps(db) if s.kind == "tool_result"]
    assert len(failed) == 2 and all(
        "Error executing tool boom" in (s.result_excerpt or "") for s in failed
    )


def test_a_timeout_is_a_failed_step(db: Session, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(mcp_client, "CALL_TIMEOUT_SECONDS", 0.5)
    agent = _agent(db)
    _give(db, agent, _tool(db, _server(db), "slow"))
    provider = FakeChatProvider([_call("demo_store__slow"), ChatResult("Sorry, try later.")])
    _, outcome = _run(db, agent, provider)
    assert outcome.reply == "Sorry, try later."
    result = next(s for s in _steps(db) if s.kind == "tool_result")
    assert "did not answer in time" in (result.result_excerpt or "")


def test_a_terminal_tool_replies_with_its_raw_result(db: Session) -> None:
    agent = _agent(db)
    _give(db, agent, _tool(db, _server(db), "get_order"), terminal=True)
    provider = FakeChatProvider([_call("demo_store__get_order", {"order_id": "A7"})])
    events, outcome = _run(db, agent, provider)
    assert outcome.status == "replied" and outcome.reply == "Order A7: shipped"
    assert len(provider.requests) == 1  # the model never reads the result
    assert events[-1].data["reply"] == "Order A7: shipped"
    # The raw result is shown, never kept as the assistant's own words.
    assert [m.role for m in outcome.history] == ["user", "assistant"]
    assert outcome.history[-1].content == "[tool result shown: get_order]"


def test_a_terminal_tool_that_fails_goes_back_to_the_model(db: Session) -> None:
    agent = _agent(db)
    _give(db, agent, _tool(db, _server(db), "boom"), terminal=True)
    provider = FakeChatProvider([_call("demo_store__boom"), ChatResult("It failed, sorry.")])
    _, outcome = _run(db, agent, provider)
    assert outcome.reply == "It failed, sorry." and len(provider.requests) == 2


def test_a_hitl_tool_stops_the_run_for_approval(db: Session) -> None:
    agent = _agent(db)
    _give(db, agent, _tool(db, _server(db), "get_order"))
    _give(db, agent, _tool(db, _server(db, name="Second"), "cancel_order"), hitl=True)
    session = _session(db, agent)
    both = ChatResult(
        "Checking and cancelling.",
        tool_calls=(
            ToolCall("c1", "demo_store__get_order", {"order_id": "A7"}),
            ToolCall("c2", "second__cancel_order", {"order_id": "A7"}),
            ToolCall("c3", "demo_store__get_order", {"order_id": "B1"}),
        ),
    )
    provider = FakeChatProvider([both])
    events, outcome = _run(db, agent, provider, session_id=session.id)
    assert outcome.status == "awaiting_approval" and outcome.approval_id
    assert [e.type for e in events][-2:] == ["approval_required", "done"]
    required = events[-2].data
    assert required == {
        "approval_id": outcome.approval_id,
        "session_id": session.id,
        "tool_name": "second__cancel_order",
        "tool": "cancel_order",
        "server": "Second",
        "arguments": {"order_id": "A7"},
    }
    assert events[-1].data["status"] == "awaiting_approval"
    assert events[-1].data["approval_id"] == outcome.approval_id
    approval = db.get_one(Approval, outcome.approval_id)
    assert approval.status == "pending" and approval.call_id == "c2"
    # The paused conversation ends at the call: the earlier call has its result, the later
    # one was never made.
    assert [m["role"] for m in approval.messages] == ["user", "assistant", "tool"]
    assert [c["id"] for c in approval.messages[1]["tool_calls"]] == ["c1", "c2"]
    run = db.scalars(select(AiRun)).one()
    assert run.status == "awaiting_approval"
    assert any(s.kind == "approval" and s.result_excerpt == "pending" for s in _steps(db))


def test_sub_agents_and_runs_without_a_session_never_get_hitl_tools(db: Session) -> None:
    front = _agent(db, "Front")
    helper = _agent(db, "Helper")
    db.add(AgentTeam(parent_agent_id=front.id, child_agent_id=helper.id))
    conn = _server(db)
    _give(db, helper, _tool(db, conn, "cancel_order"), hitl=True)
    _give(db, helper, _tool(db, conn, "get_order"))
    _give(db, front, _tool(db, conn, "cancel_order"), hitl=True)
    session = _session(db, front)

    def delegate(request: ChatRequest) -> ChatResult:
        assert "demo_store__cancel_order" in {t.name for t in request.tools}
        name = next(t.name for t in request.tools if t.name.startswith("delegate_to_"))
        return _call(name, {"task": "help"})

    def child(request: ChatRequest) -> ChatResult:
        assert {t.name for t in request.tools} == {"demo_store__get_order"}
        return ChatResult("done")

    provider = FakeChatProvider([delegate, child, ChatResult("All set.")])
    _, outcome = _run(db, front, provider, session_id=session.id)
    assert outcome.reply == "All set."
    plain = FakeChatProvider()
    _run(db, front, plain)  # no session: nowhere to keep a pause
    assert "demo_store__cancel_order" not in {t.name for t in plain.requests[0].tools}


# --- Task 8: built-in tools in dry mode ------------------------------------------------------


def test_built_ins_say_what_they_would_do_and_never_write() -> None:
    label = run_dry("add_label", {"label": "VIP"})
    assert json.loads(label.result) == {
        "dry_run": True,
        "would": "add the label 'VIP' to this conversation",
    }
    ticket = json.loads(
        run_dry("create_ticket", {"subject": "Refund", "description": "Late"}).result
    )
    assert ticket["would"] == "create the ticket 'Refund' (priority medium)"
    contact = json.loads(run_dry("lookup_contact", {"email": "a@example.com"}).result)
    assert contact["would"] == "look up the contact with email a@example.com"
    for key, args in (
        ("add_label", {}),
        ("create_ticket", {"subject": "x"}),
        ("create_ticket", {"subject": "x", "description": "y", "priority": "asap"}),
        ("lookup_contact", {}),
        ("handover", {}),
        ("send_carousel", {"cards": [{"title": "One"}]}),
        ("send_carousel", {"cards": [{"title": "A"}, {"subtitle": "no title"}]}),
        ("nope", {}),
    ):
        with pytest.raises(BuiltinError):
            run_dry(key, args)


def test_the_handover_built_in_ends_the_turn_with_the_workgroup(db: Session) -> None:
    agent = _agent(db)
    _give(db, agent, "handover")
    provider = FakeChatProvider(
        [_call("handover", {"reason": "Wants a person", "workgroup": "Billing"})]
    )
    events, outcome = _run(db, agent, provider)
    assert outcome.status == "handover" and outcome.workgroup == "Billing"
    assert outcome.error == "Wants a person"
    assert events[-1].data["workgroup"] == "Billing"


def test_send_carousel_echoes_the_cards_as_the_reply_payload(db: Session) -> None:
    agent = _agent(db)
    _give(db, agent, "send_carousel")
    cards = [{"title": "Red shoe", "url": "https://shop.example/r"}, {"title": "Blue shoe"}]
    provider = FakeChatProvider([_call("send_carousel", {"text": "Pick one", "cards": cards})])
    events, outcome = _run(db, agent, provider)
    assert outcome.status == "replied" and outcome.reply == "Pick one"
    assert outcome.payload == {
        "type": "carousel",
        "cards": [
            {
                "title": "Red shoe",
                "subtitle": None,
                "image_url": None,
                "url": "https://shop.example/r",
            },
            {"title": "Blue shoe", "subtitle": None, "image_url": None, "url": None},
        ],
    }
    assert events[-1].data["payload"] == outcome.payload and len(provider.requests) == 1


def test_a_bad_built_in_call_is_a_failed_step_the_model_can_fix(db: Session) -> None:
    agent = _agent(db)
    _give(db, agent, "add_label")
    provider = FakeChatProvider(
        [_call("add_label", {}), _call("add_label", {"label": "VIP"}), ChatResult("Labelled.")]
    )
    _, outcome = _run(db, agent, provider)
    assert outcome.reply == "Labelled."
    assert "label" in provider.requests[1].messages[-1].content


# --- Tasks 5 and 7: the agents API and approvals in Test Chat --------------------------------


@pytest.fixture()
def api(db: Session) -> Iterator[TestClient]:
    members = {1: "admin", 2: "supervisor", 3: "admin"}

    class _Access:
        def resolve(self, actor: AuthenticatedActor, workspace_id: int) -> WorkspaceActor | None:
            role = members.get(workspace_id)
            return WorkspaceActor(workspace_id, 42, role, actor.email) if role else None

    access = _Access()
    app.dependency_overrides[get_current_actor] = lambda: AuthenticatedActor(
        "sub-1", "admin@demo.local"
    )
    app.dependency_overrides[get_access_client] = lambda: access
    app.dependency_overrides[get_session] = lambda: db
    app.dependency_overrides[get_settings] = lambda: Settings()
    yield TestClient(app)
    app.dependency_overrides.clear()


def _h(workspace: int) -> dict[str, str]:
    return {"X-Omni-Workspace-Id": str(workspace)}


def _events(text: str) -> list[tuple[str, dict[str, Any]]]:
    events = []
    for block in text.strip().split("\n\n"):
        lines = dict(line.split(": ", 1) for line in block.splitlines())
        events.append((lines["event"], json.loads(lines["data"])))
    return events


def test_agents_take_tools_and_hitl_turns_terminal_on(api: TestClient, db: Session) -> None:
    conn = _server(db)
    db.commit()
    order, retired = _tool(db, conn, "get_order"), _tool(db, conn, "retired")
    body = {
        "name": "Sales",
        "soul": "Sell.",
        "tools": [
            {"kind": "mcp", "mcp_tool_id": order.id, "hitl": True},
            {"kind": "mcp", "mcp_tool_id": retired.id},
            {"kind": "builtin", "builtin_key": "handover", "terminal": True},
        ],
    }
    created = api.post("/v1/agents", json=body, headers=_h(1))
    assert created.status_code == 201, created.text
    tools = created.json()["tools"]
    assert tools[0] == {
        "kind": "mcp",
        "mcp_tool_id": order.id,
        "builtin_key": None,
        "custom_tool_id": None,  # S5: custom tools are a third kind
        "function_id": None,
        "name": "get_order",
        "server_id": conn.id,
        "server_name": "Demo Store",
        "hitl": True,
        "terminal": True,
        "available": True,
        "customer_params": {},
        "parameters": ["order_id"],
        "read_only": False,
    }
    assert tools[1]["available"] is False  # kept, skipped at run time
    assert tools[2]["server_id"] == "built-in" and tools[2]["terminal"] is True
    agent_id = created.json()["id"]
    listed = api.get("/v1/agents", headers=_h(1)).json()["items"][0]["tools"]
    assert listed == tools
    kept = api.put(f"/v1/agents/{agent_id}", json={"name": "Sales 2"}, headers=_h(1)).json()
    assert kept["tools"] == tools
    cleared = api.put(f"/v1/agents/{agent_id}", json={"tools": []}, headers=_h(1)).json()
    assert cleared["tools"] == []
    api.put(f"/v1/agents/{agent_id}", json={"tools": body["tools"][:1]}, headers=_h(1))
    assert api.delete(f"/v1/agents/{agent_id}", headers=_h(1)).status_code == 204
    assert db.query(AgentTool).count() == 0


def _approvals(agent: dict[str, Any]) -> dict[str, tuple[bool, bool]]:
    return {t["name"]: (t["hitl"], t["terminal"]) for t in agent["tools"]}


def test_a_tool_added_without_a_choice_needs_approval_unless_read_only(
    api: TestClient, db: Session
) -> None:
    conn = _server(db)
    db.commit()
    order, cancel = _tool(db, conn, "get_order"), _tool(db, conn, "cancel_order")
    order.read_only = True
    db.commit()
    body = {
        "name": "Sales",
        "soul": "Sell.",
        "tools": [
            {"kind": "mcp", "mcp_tool_id": order.id},
            {"kind": "mcp", "mcp_tool_id": cancel.id},
            {"kind": "builtin", "builtin_key": "lookup_contact"},
            {"kind": "builtin", "builtin_key": "handover"},
            {"kind": "builtin", "builtin_key": "create_ticket"},
            {"kind": "builtin", "builtin_key": "send_carousel"},
            {"kind": "builtin", "builtin_key": "add_label", "hitl": False},
        ],
    }
    created = api.post("/v1/agents", json=body, headers=_h(1))
    assert created.status_code == 201, created.text
    assert _approvals(created.json()) == {
        "get_order": (False, False),
        "cancel_order": (True, True),
        "lookup_contact": (False, False),
        "handover": (False, False),
        "create_ticket": (True, True),
        "send_carousel": (False, False),
        "add_label": (False, False),
    }


def test_a_tool_already_attached_keeps_its_setting(api: TestClient, db: Session) -> None:
    conn = _server(db)
    db.commit()
    cancel, order = _tool(db, conn, "cancel_order"), _tool(db, conn, "get_order")
    kept = {"kind": "mcp", "mcp_tool_id": cancel.id}
    agent = api.post(
        "/v1/agents",
        json={"name": "A", "soul": "s", "tools": [{**kept, "hitl": False}]},
        headers=_h(1),
    ).json()
    url = f"/v1/agents/{agent['id']}"
    # The same list again, without a choice: nothing changes, so no draft either.
    same = api.put(url, json={"tools": [kept]}, headers=_h(1)).json()
    assert _approvals(same) == {"cancel_order": (False, False)} and same["draft"] is None
    added = {"kind": "mcp", "mcp_tool_id": order.id}
    changed = api.put(url, json={"tools": [kept, added]}, headers=_h(1)).json()
    assert _approvals(changed) == {"cancel_order": (False, False), "get_order": (True, True)}


def test_the_tool_list_says_which_tools_need_approval(api: TestClient, db: Session) -> None:
    conn = _server(db)
    db.commit()
    _tool(db, conn, "get_order").read_only = True
    db.commit()
    listed = api.get(f"/v1/mcps/{conn.id}/tools", headers=_h(1)).json()["items"]
    needs = {t["name"]: t["needs_approval"] for t in listed}
    assert needs["get_order"] is False and needs["cancel_order"] is True
    built_in = api.get("/v1/mcps/built-in/tools", headers=_h(1)).json()["items"]
    assert {t["name"] for t in built_in if not t["needs_approval"]} == {
        "handover",
        "lookup_contact",
        "send_carousel",
    }


@pytest.mark.parametrize(
    ("tools", "message"),
    [
        (
            [{"kind": "builtin", "builtin_key": "launch_rocket"}],
            "Unknown built-in tool: launch_rocket",
        ),
        ([{"kind": "mcp"}], "An MCP tool needs mcp_tool_id"),
        ([{"kind": "builtin"}], "A built-in tool needs builtin_key"),
        ([{"kind": "mcp", "mcp_tool_id": 999}], "Unknown MCP tool ids: [999]"),
        (
            [
                {"kind": "builtin", "builtin_key": "add_label"},
                {"kind": "builtin", "builtin_key": "add_label"},
            ],
            "Each tool can be added once",
        ),
    ],
)
def test_agent_tool_validation(api: TestClient, tools: list[dict[str, Any]], message: str) -> None:
    response = api.post(
        "/v1/agents", json={"name": "A", "soul": "s", "tools": tools}, headers=_h(1)
    )
    assert response.status_code == 422 and response.json()["detail"] == message


def test_tools_of_another_workspace_are_refused(api: TestClient, db: Session) -> None:
    other = _tool(db, _server(db, account_id=3), "get_order")
    db.commit()
    body = {"name": "A", "soul": "s", "tools": [{"kind": "mcp", "mcp_tool_id": other.id}]}
    response = api.post("/v1/agents", json=body, headers=_h(1))
    assert response.status_code == 422 and str(other.id) in response.json()["detail"]


def _hitl_agent(
    api: TestClient, db: Session, monkeypatch: pytest.MonkeyPatch, steps: list[Any]
) -> tuple[int, FakeChatProvider]:
    conn = _server(db)
    db.commit()
    tool = _tool(db, conn, "cancel_order")
    body = {
        "name": "Sales",
        "soul": "Sell.",
        "tools": [{"kind": "mcp", "mcp_tool_id": tool.id, "hitl": True}],
    }
    agent = api.post("/v1/agents", json=body, headers=_h(1)).json()
    provider = FakeChatProvider(steps)
    monkeypatch.setattr(test_console, "provider_for", lambda *_a, **_k: (provider, "m"))
    return agent["id"], provider


def _ask(
    api: TestClient, agent_id: int, text: str = "Cancel A7"
) -> list[tuple[str, dict[str, Any]]]:
    body = {"session_key": "console-hitl-1", "message": text}
    response = api.post(f"/v1/agents/{agent_id}/test", json=body, headers=_h(1))
    assert response.status_code == 200, response.text
    return _events(response.text)


def _decide(
    api: TestClient, session_id: int, approval_id: int, decision: str, workspace: int = 1
) -> Any:
    return api.post(
        f"/v1/test-console/sessions/{session_id}/approvals/{approval_id}",
        json={"decision": decision},
        headers=_h(workspace),
    )


def test_approve_runs_the_tool_and_replies_with_its_raw_result(
    api: TestClient, db: Session, monkeypatch: pytest.MonkeyPatch
) -> None:
    agent_id, provider = _hitl_agent(
        api, db, monkeypatch, [_call("demo_store__cancel_order", {"order_id": "A7"})]
    )
    events = _ask(api, agent_id)
    required = dict(events)["approval_required"]
    assert required["tool"] == "cancel_order" and required["arguments"] == {"order_id": "A7"}
    assert dict(events)["done"]["status"] == "awaiting_approval"
    busy = api.post(
        f"/v1/agents/{agent_id}/test",
        json={"session_key": "console-hitl-1", "message": "Hello?"},
        headers=_h(1),
    )
    assert busy.status_code == 409
    assert busy.json()["detail"] == "Approve or reject the pending tool call first"

    decided = _decide(api, required["session_id"], required["approval_id"], "approve")
    assert decided.status_code == 200 and decided.headers["content-type"].startswith(
        "text/event-stream"
    )
    after = _events(decided.text)
    assert [e for e, _ in after] == ["run_started", "tool_call", "tool_result", "done"]
    assert after[-1][1]["status"] == "replied" and after[-1][1]["reply"] == "Order A7 cancelled"
    assert len(provider.requests) == 1  # approve never asks the model again
    approval = db.get_one(Approval, required["approval_id"])
    assert approval.status == "approved" and approval.decided_by == 42 and approval.decided_at
    session = db.get_one(AiSession, required["session_id"])
    assert session.state["history"] == [
        {"role": "user", "content": "Cancel A7"},
        {"role": "assistant", "content": "[tool result shown: cancel_order]"},
    ]
    again = _decide(api, required["session_id"], required["approval_id"], "reject")
    assert again.status_code == 409
    assert again.json()["detail"] == "This call was already approved or rejected"
    steps = db.scalars(select(AiRunStep).where(AiRunStep.kind == "approval")).all()
    assert [s.result_excerpt for s in steps] == ["pending", "approved"]


def test_reject_tells_the_model_and_it_answers_once_more(
    api: TestClient, db: Session, monkeypatch: pytest.MonkeyPatch
) -> None:
    def answers(request: ChatRequest) -> ChatResult:
        assert request.tools == ()  # one answer, no further tool calls
        # With no tools defined, no message may carry a tool call or a tool result.
        assert all(not m.tool_calls and m.role != "tool" for m in request.messages)
        assert [m.role for m in request.messages] == ["user", "assistant", "user"]
        assert REJECTED_MESSAGE in request.messages[-1].content
        return ChatResult("I could not cancel it; a colleague will check.")

    agent_id, provider = _hitl_agent(
        api, db, monkeypatch, [_call("demo_store__cancel_order", {"order_id": "A7"}), answers]
    )
    required = dict(_ask(api, agent_id))["approval_required"]
    after = _events(_decide(api, required["session_id"], required["approval_id"], "reject").text)
    assert after[-1][1]["status"] == "replied"
    assert after[-1][1]["reply"] == "I could not cancel it; a colleague will check."
    assert db.get_one(Approval, required["approval_id"]).status == "rejected"
    history = db.get_one(AiSession, required["session_id"]).state["history"]
    assert [m["role"] for m in history] == ["user", "assistant"]
    # The next message is a normal turn again.
    assert dict(_ask(api, agent_id, "Thanks"))["done"]["status"] == "replied"


def test_approvals_are_admin_only_and_scoped_to_the_session(
    api: TestClient, db: Session, monkeypatch: pytest.MonkeyPatch
) -> None:
    agent_id, _ = _hitl_agent(
        api, db, monkeypatch, [_call("demo_store__cancel_order", {"order_id": "A7"})]
    )
    required = dict(_ask(api, agent_id))["approval_required"]
    sid, aid = required["session_id"], required["approval_id"]
    assert _decide(api, sid, aid, "approve", workspace=2).status_code == 403
    assert _decide(api, sid, aid, "approve", workspace=3).status_code == 404
    assert _decide(api, sid, aid + 1, "approve").status_code == 404
    assert _decide(api, sid + 1, aid, "approve").status_code == 404
    assert _decide(api, sid, aid, "maybe").status_code == 422
    assert db.get_one(Approval, aid).status == "pending"
    # Starting over drops the pending call with the session.
    assert (
        api.delete(f"/v1/agents/{agent_id}/test/console-hitl-1", headers=_h(1)).status_code == 204
    )
    assert db.query(Approval).count() == 0


def test_an_approved_tool_that_is_gone_goes_back_to_the_model(
    api: TestClient, db: Session, monkeypatch: pytest.MonkeyPatch
) -> None:
    agent_id, provider = _hitl_agent(
        api,
        db,
        monkeypatch,
        [_call("demo_store__cancel_order", {"order_id": "A7"}), ChatResult("That tool is gone.")],
    )
    required = dict(_ask(api, agent_id))["approval_required"]
    db.query(AgentTool).delete()
    db.commit()
    after = _events(_decide(api, required["session_id"], required["approval_id"], "approve").text)
    assert after[-1][1]["reply"] == "That tool is gone."
    assert "no longer available" in provider.requests[1].messages[-1].content


def test_a_second_pause_while_one_waits_fails_the_run(db: Session) -> None:
    agent = _agent(db)
    _give(db, agent, _tool(db, _server(db), "cancel_order"), hitl=True)
    session = _session(db, agent)
    db.add(
        Approval(
            account_id=1,
            session_id=session.id,
            tool_name="x",
            call_id="c0",
            arguments={},
            messages=[],
            status="pending",
        )
    )
    db.commit()
    provider = FakeChatProvider([_call("demo_store__cancel_order", {"order_id": "A7"})])
    events, outcome = _run(db, agent, provider, session_id=session.id)
    assert outcome.status == "failed"
    assert outcome.error == "Another tool call is waiting for approval"
    assert "approval_required" not in [e.type for e in events]
    assert db.query(Approval).count() == 1


# --- Review round 1 --------------------------------------------------------------------------


def test_a_run_has_a_total_tool_time_budget(db: Session, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(engine, "TOOL_BUDGET_SECONDS", 0.6)
    agent = _agent(db)
    _give(db, agent, _tool(db, _server(db), "slow"))
    provider = FakeChatProvider(
        [_call("demo_store__slow"), _call("demo_store__slow", call_id="c2")]
    )
    _, outcome = _run(db, agent, provider)
    assert outcome.status == "handover"
    first, second = [s for s in _steps(db) if s.kind == "tool_result"]
    assert "did not answer in time" in (first.result_excerpt or "")
    assert engine.BUDGET_MESSAGE in (second.result_excerpt or "") and second.duration_ms < 300


def test_an_empty_reply_after_a_rejection_hands_over(db: Session) -> None:
    agent = _agent(db)
    _give(db, agent, _tool(db, _server(db), "cancel_order"), hitl=True)
    session = _session(db, agent)
    paused = FakeChatProvider([_call("demo_store__cancel_order", {"order_id": "A7"})])
    _, first = _run(db, agent, paused, session_id=session.id)
    approval = db.get_one(Approval, first.approval_id)
    approval.status = "rejected"
    db.commit()
    _, outcome = _drive(
        resume_turn(
            db,
            approval=approval,
            approve=False,
            agent=agent,
            provider=FakeChatProvider([ChatResult("  ")]),
            model="m",
            history=[],
            trigger="test",
        )
    )
    assert outcome.status == "handover"


def test_an_approval_finds_its_tool_by_id_after_a_rename(
    api: TestClient, db: Session, monkeypatch: pytest.MonkeyPatch
) -> None:
    agent_id, _ = _hitl_agent(
        api, db, monkeypatch, [_call("demo_store__cancel_order", {"order_id": "A7"})]
    )
    required = dict(_ask(api, agent_id))["approval_required"]
    approval = db.get_one(Approval, required["approval_id"])
    assert approval.mcp_tool_id is not None and approval.builtin_key is None
    db.query(McpConnection).update({"name": "Renamed store"})
    db.commit()
    after = _events(_decide(api, required["session_id"], required["approval_id"], "approve").text)
    assert after[-1][1]["reply"] == "Order A7 cancelled"


def test_an_approval_older_than_a_day_expires(
    api: TestClient, db: Session, monkeypatch: pytest.MonkeyPatch
) -> None:
    agent_id, _ = _hitl_agent(
        api, db, monkeypatch, [_call("demo_store__cancel_order", {"order_id": "A7"})]
    )
    required = dict(_ask(api, agent_id))["approval_required"]
    approval = db.get_one(Approval, required["approval_id"])
    approval.created_at = datetime.now(UTC) - timedelta(hours=25)
    db.commit()
    late = _decide(api, required["session_id"], required["approval_id"], "approve")
    assert late.status_code == 409 and late.json()["detail"] == test_console.EXPIRED_MESSAGE
    assert db.get_one(Approval, required["approval_id"]).status == "expired"
    assert dict(_ask(api, agent_id, "Hello again"))["done"]["status"] == "replied"


def test_a_stale_pending_call_does_not_block_new_messages(
    api: TestClient, db: Session, monkeypatch: pytest.MonkeyPatch
) -> None:
    agent_id, _ = _hitl_agent(
        api, db, monkeypatch, [_call("demo_store__cancel_order", {"order_id": "A7"})]
    )
    required = dict(_ask(api, agent_id))["approval_required"]
    db.get_one(Approval, required["approval_id"]).created_at = datetime.now(UTC) - timedelta(
        hours=25
    )
    db.commit()
    assert dict(_ask(api, agent_id, "Still there?"))["done"]["status"] == "replied"
    assert db.get_one(Approval, required["approval_id"]).status == "expired"


def test_asking_again_after_a_dropped_stream_returns_the_stored_outcome(
    api: TestClient, db: Session, monkeypatch: pytest.MonkeyPatch
) -> None:
    agent_id, _ = _hitl_agent(
        api, db, monkeypatch, [_call("demo_store__cancel_order", {"order_id": "A7"})]
    )
    required = dict(_ask(api, agent_id))["approval_required"]
    sid, aid = required["session_id"], required["approval_id"]
    first = _events(_decide(api, sid, aid, "approve").text)
    again = _decide(api, sid, aid, "approve")
    assert again.status_code == 200
    assert _events(again.text) == [("done", first[-1][1])]
    assert db.query(AiRun).count() == 2  # the tool did not run twice


def test_a_decision_whose_turn_never_finished_is_reported_as_stuck(
    api: TestClient, db: Session, monkeypatch: pytest.MonkeyPatch
) -> None:
    agent_id, _ = _hitl_agent(
        api, db, monkeypatch, [_call("demo_store__cancel_order", {"order_id": "A7"})]
    )
    required = dict(_ask(api, agent_id))["approval_required"]
    approval = db.get_one(Approval, required["approval_id"])
    approval.status = "approved"  # recorded, but the stream died before an outcome
    db.commit()
    stuck = _decide(api, required["session_id"], required["approval_id"], "approve")
    assert stuck.status_code == 409 and stuck.json()["detail"] == test_console.STUCK_MESSAGE
    assert dict(_ask(api, agent_id, "Hello?"))["done"]["status"] == "replied"


def test_a_click_that_loses_the_race_is_refused(
    api: TestClient, db: Session, monkeypatch: pytest.MonkeyPatch
) -> None:
    agent_id, provider = _hitl_agent(
        api, db, monkeypatch, [_call("demo_store__cancel_order", {"order_id": "A7"})]
    )
    required = dict(_ask(api, agent_id))["approval_required"]

    def other_click_first(*_a: object, **_k: object) -> tuple[FakeChatProvider, str]:
        db.execute(
            update(Approval).where(Approval.id == required["approval_id"]).values(status="rejected")
        )
        db.commit()
        return provider, "m"

    monkeypatch.setattr(test_console, "provider_for", other_click_first)
    lost = _decide(api, required["session_id"], required["approval_id"], "approve")
    assert lost.status_code == 409 and lost.json()["detail"] == test_console.DECIDED_MESSAGE


def test_approving_after_the_session_was_deleted_is_a_404(
    api: TestClient, db: Session, monkeypatch: pytest.MonkeyPatch
) -> None:
    agent_id, _ = _hitl_agent(
        api, db, monkeypatch, [_call("demo_store__cancel_order", {"order_id": "A7"})]
    )
    required = dict(_ask(api, agent_id))["approval_required"]
    db.query(AiSession).delete()
    db.commit()
    gone = _decide(api, required["session_id"], required["approval_id"], "approve")
    assert gone.status_code == 404
