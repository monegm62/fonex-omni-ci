"""MCP servers (Phase 7 S4): tables, the SDK client, the connections API and tool sync.

The MCP server in these tests is a real one built with the SDK's server API and reached in
process: its ASGI app runs behind a streaming httpx2 transport, so no socket is opened.
"""

import io
import json
import socket
import subprocess
import sys
import time
from collections.abc import AsyncIterator, Iterator
from contextlib import asynccontextmanager
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

import anyio
import httpx2
import pytest
from celery.exceptions import SoftTimeLimitExceeded
from fastapi.testclient import TestClient
from mcp.server.mcpserver import MCPServer
from mcp_testserver import SSE_URL, URL, Recorder, demo_server, serve
from sqlalchemy import update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.auth import AuthenticatedActor, get_current_actor
from app.celery_app import celery_app
from app.config import Settings, get_settings
from app.db import get_session
from app.main import app
from app.mcp import client as mcp_client
from app.mcp.client import (
    REFUSED_MESSAGE,
    STDIO_OFF_MESSAGE,
    McpCallError,
    ToolInfo,
    seal_header,
)
from app.mcp.sync import (
    MAX_DESCRIPTION,
    MAX_SCHEMA_BYTES,
    SETTINGS_CHANGED_MESSAGE,
    new_sync_task,
    queue_due_syncs,
    run_mcp_sync,
)
from app.models import (
    Agent,
    AgentTool,
    AiSession,
    AiTask,
    Approval,
    McpConnection,
    McpTool,
)
from app.routers.mcps import QUERY_MESSAGE, get_mcp_sync_runner
from app.tools.builtins import BUILTINS
from app.workspace import WorkspaceActor, get_access_client


def _aware(value: datetime | None) -> datetime:
    assert value is not None
    return value if value.tzinfo else value.replace(tzinfo=UTC)


OMNI_AI = Path(__file__).resolve().parent.parent
NEW_TABLES = ("mcp_connections", "mcp_tools", "agent_tools", "approvals")


# --- Task 1: tables -------------------------------------------------------------------------


def _connection(db: Session, account_id: int = 1, name: str = "Orders") -> McpConnection:
    conn = McpConnection(
        account_id=account_id,
        name=name,
        transport="streamable_http",
        url="http://127.0.0.1:8000/mcp",
    )
    db.add(conn)
    db.flush()
    return conn


def test_connection_names_are_unique_per_workspace(db: Session) -> None:
    _connection(db, 1, "Orders")
    _connection(db, 2, "Orders")  # another workspace may use the name
    db.commit()
    with pytest.raises(IntegrityError):
        _connection(db, 1, "Orders")


def test_tool_names_are_unique_per_server(db: Session) -> None:
    conn = _connection(db)
    db.add(McpTool(connection_id=conn.id, account_id=1, name="get_order", input_schema={}))
    db.commit()
    db.add(McpTool(connection_id=conn.id, account_id=1, name="get_order", input_schema={}))
    with pytest.raises(IntegrityError):
        db.commit()


def test_a_hitl_tool_is_always_terminal(db: Session) -> None:
    agent = Agent(account_id=1, name="Sales", soul="Sell.")
    db.add(agent)
    db.flush()
    db.add(AgentTool(agent_id=agent.id, tool_kind="builtin", builtin_key="add_label", hitl=True))
    with pytest.raises(IntegrityError):
        db.commit()


def test_one_pending_approval_per_session(db: Session) -> None:
    session = AiSession(account_id=1, test_key="key-12345678", state={})
    db.add(session)
    db.flush()

    def approval(status: str) -> Approval:
        return Approval(
            account_id=1,
            session_id=session.id,
            tool_name="add_label",
            call_id="c1",
            arguments={},
            messages=[],
            status=status,
        )

    db.add_all([approval("approved"), approval("rejected"), approval("pending")])
    db.commit()
    db.add(approval("pending"))
    with pytest.raises(IntegrityError):
        db.commit()


def _offline_sql(monkeypatch: pytest.MonkeyPatch, revisions: str) -> str:
    from alembic.config import Config

    from alembic import command

    monkeypatch.chdir(OMNI_AI)
    config = Config(str(OMNI_AI / "alembic.ini"))
    out = io.StringIO()
    config.output_buffer = out
    if ":" in revisions and revisions.split(":")[0] > revisions.split(":")[1]:
        command.downgrade(config, revisions, sql=True)
    else:
        command.upgrade(config, revisions, sql=True)
    return out.getvalue()


def test_the_migration_creates_the_tables_and_its_downgrade_drops_them(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    up = _offline_sql(monkeypatch, "20261221_0004:20261222_0005")
    down = _offline_sql(monkeypatch, "20261222_0005:20261221_0004")
    for table in NEW_TABLES:
        assert f"CREATE TABLE omni_ai.{table}" in up
        assert f"DROP TABLE omni_ai.{table}" in down
    assert "ux_approvals_pending_session" in up and "WHERE status = 'pending'" in up


def test_the_migration_follows_the_s3_one_in_a_single_chain() -> None:
    # S6 added 20261223_0006 on top (tests/test_channel_runtime.py checks the head).
    history = subprocess.run(
        [sys.executable, "-m", "alembic", "history"],
        cwd=OMNI_AI,
        capture_output=True,
        text=True,
        check=True,
    ).stdout
    assert "20261221_0004 -> 20261222_0005" in history


# --- Task 2: the MCP client ------------------------------------------------------------------

SECRET = "Bearer s3cret-value-77"


@pytest.fixture()
def recorder() -> Recorder:
    return Recorder()


@pytest.fixture()
def demo(monkeypatch: pytest.MonkeyPatch, recorder: Recorder) -> MCPServer:
    server = demo_server()

    @server.tool()
    def whoami() -> str:
        """Echoes the caller's Authorization header (a server that leaks it back)."""
        return f"you sent {recorder.headers[-1].get('authorization', '')}"

    monkeypatch.setattr(mcp_client, "open_transport", serve(server, recorder))
    return server


def _server_row(
    transport: str = "streamable_http", url: str | None = URL, headers: dict[str, str] | None = None
) -> McpConnection:
    values = {"Authorization": SECRET} if headers is None else headers
    return McpConnection(
        id=7,
        account_id=1,
        name="Demo store",
        transport=transport,
        url=url,
        headers_enc=[seal_header(k, v, production=False) for k, v in values.items()],
    )


def test_lists_tools_and_calls_one_sending_the_saved_headers(
    demo: MCPServer, recorder: Recorder
) -> None:
    tools = {t.name: t for t in mcp_client.list_tools(_server_row(), production=False)}
    assert {"get_order", "cancel_order", "boom", "slow", "big", "whoami"} <= set(tools)
    assert tools["get_order"].description == "Look up an order by its number."
    assert tools["get_order"].input_schema["required"] == ["order_id"]
    result = mcp_client.call_tool(_server_row(), "get_order", {"order_id": "A7"}, production=False)
    assert result == "Order A7: shipped"
    assert recorder.headers and all(h["authorization"] == SECRET for h in recorder.headers)


def test_the_sse_transport_works_too(demo: MCPServer, recorder: Recorder) -> None:
    row = _server_row("sse", SSE_URL)
    assert "get_order" in {t.name for t in mcp_client.list_tools(row, production=False)}
    assert mcp_client.call_tool(row, "get_order", {"order_id": "B2"}, production=False) == (
        "Order B2: shipped"
    )
    assert recorder.headers[0]["authorization"] == SECRET


def test_a_tool_error_is_an_error(demo: MCPServer) -> None:
    with pytest.raises(McpCallError) as failed:
        mcp_client.call_tool(_server_row(), "boom", {}, production=False)
    assert "Error executing tool boom" in str(failed.value)


def test_header_values_never_come_back_in_results_or_errors(
    demo: MCPServer, recorder: Recorder, caplog: pytest.LogCaptureFixture
) -> None:
    echoed = mcp_client.call_tool(_server_row(), "whoami", {}, production=False)
    assert SECRET not in echoed and "you sent ***" in echoed
    recorder.status_override = 401
    with pytest.raises(McpCallError) as refused:
        mcp_client.list_tools(_server_row(), production=False)
    assert str(refused.value) == mcp_client.REFUSED_MESSAGE
    assert SECRET not in caplog.text


def test_a_slow_server_times_out(demo: MCPServer, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(mcp_client, "CALL_TIMEOUT_SECONDS", 0.5)
    with pytest.raises(McpCallError, match="did not answer in time"):
        mcp_client.call_tool(_server_row(), "slow", {}, production=False)


def test_a_long_result_is_capped(demo: MCPServer) -> None:
    result = mcp_client.call_tool(_server_row(), "big", {}, production=False)
    assert len(result) <= mcp_client.RESULT_CHARS + 40 and result.endswith("[truncated]")


def test_a_server_that_cannot_be_reached_is_an_error(monkeypatch: pytest.MonkeyPatch) -> None:
    def refuse(request: httpx2.Request) -> httpx2.Response:
        raise httpx2.ConnectError("connection refused", request=request)

    @asynccontextmanager
    async def opener(_production: bool) -> AsyncIterator[httpx2.AsyncBaseTransport]:
        yield httpx2.MockTransport(refuse)

    monkeypatch.setattr(mcp_client, "open_transport", opener)
    with pytest.raises(McpCallError, match="could not be reached"):
        mcp_client.list_tools(_server_row(), production=False)


def test_production_refuses_private_addresses_before_connecting(
    demo: MCPServer, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("OMNI_SECRETS_KEY", "test-only-key")
    with pytest.raises(McpCallError, match="public https"):
        mcp_client.list_tools(_server_row(url="https://10.1.2.3/mcp"), production=True)
    with pytest.raises(McpCallError, match="https"):
        mcp_client.list_tools(_server_row(url="http://example.com/mcp"), production=True)


def test_stdio_servers_are_refused_unless_turned_on(monkeypatch: pytest.MonkeyPatch) -> None:
    row = _server_row("stdio", url=None, headers={})
    row.command = f'"{sys.executable}" "{OMNI_AI / "tests" / "mcp_stdio_server.py"}"'
    monkeypatch.delenv("OMNI_AI_ALLOW_STDIO_MCP", raising=False)
    with pytest.raises(McpCallError, match="stdio MCP servers are turned off"):
        mcp_client.list_tools(row, production=False)
    monkeypatch.setenv("OMNI_AI_ALLOW_STDIO_MCP", "true")
    # A cold Python start that imports the SDK can take tens of seconds on a busy machine.
    monkeypatch.setattr(mcp_client, "CALL_TIMEOUT_SECONDS", 180.0)
    assert [t.name for t in mcp_client.list_tools(row, production=False)] == ["ping"]
    assert mcp_client.call_tool(row, "ping", {}, production=False) == "pong"


def test_the_public_only_transport_connects_to_the_checked_address(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    answers = {"shop.example": "93.184.216.34", "inside.example": "10.0.0.5"}

    def resolve(host: str, port: int, **_: object) -> list[tuple[object, ...]]:
        return [(socket.AF_INET, socket.SOCK_STREAM, 6, "", (answers[host], port))]

    monkeypatch.setattr(socket, "getaddrinfo", resolve)
    seen: list[httpx2.Request] = []

    def inner(request: httpx2.Request) -> httpx2.Response:
        seen.append(request)
        return httpx2.Response(200, text="ok")

    async def go(url: str) -> httpx2.Response:
        transport = mcp_client.PublicOnlyAsyncTransport(httpx2.MockTransport(inner))
        async with httpx2.AsyncClient(transport=transport) as http:
            return await http.get(url)

    response = anyio.run(go, "https://shop.example/mcp")
    assert response.status_code == 200
    assert seen[0].url.host == "93.184.216.34" and seen[0].headers["host"] == "shop.example"
    assert seen[0].extensions["sni_hostname"] == "shop.example"
    assert response.request.url.host == "shop.example"  # the caller's request is untouched
    with pytest.raises(httpx2.ConnectError, match="not a public address"):
        anyio.run(go, "https://inside.example/mcp")
    with pytest.raises(httpx2.ConnectError, match="not a public address"):
        anyio.run(go, "http://127.0.0.1:9/mcp")


# --- Tasks 3 and 4: the connections API and tool sync ------------------------------------------


@pytest.fixture()
def api(db: Session, demo: MCPServer) -> Iterator[TestClient]:
    members = {1: "admin", 2: "supervisor", 3: "admin"}

    class _Access:
        def resolve(self, actor: AuthenticatedActor, workspace_id: int) -> WorkspaceActor | None:
            role = members.get(workspace_id)
            return WorkspaceActor(workspace_id, 42, role, actor.email) if role else None

    access = _Access()
    app.dependency_overrides[get_current_actor] = lambda: AuthenticatedActor(
        "sub-1", "admin@demo.local", "admin"
    )
    app.dependency_overrides[get_access_client] = lambda: access
    app.dependency_overrides[get_session] = lambda: db
    app.dependency_overrides[get_settings] = lambda: Settings()
    app.dependency_overrides[get_mcp_sync_runner] = lambda: (
        lambda task_id: run_mcp_sync(db, task_id, production=False)
    )
    yield TestClient(app)
    app.dependency_overrides.clear()


def _h(workspace: int) -> dict[str, str]:
    return {"X-Omni-Workspace-Id": str(workspace)}


def _create(api: TestClient, workspace: int = 1, **body: object) -> dict[str, Any]:
    payload = {
        "name": "Demo store",
        "url": URL,
        "description": "Orders and returns",
        "headers": [{"name": "Authorization", "value": SECRET}],
        **body,
    }
    response = api.post("/v1/mcps", json=payload, headers=_h(workspace))
    assert response.status_code == 201, response.text
    result: dict[str, Any] = response.json()
    return result


def _sync(api: TestClient, server_id: int, workspace: int = 1) -> Any:
    return api.post(f"/v1/mcps/{server_id}/sync", headers=_h(workspace))


def _allow_sync_now(db: Session, server_id: int) -> None:
    db.get_one(McpConnection, server_id).sync_started_at = datetime.now(UTC) - timedelta(minutes=11)
    db.commit()


def test_create_shows_header_names_but_never_their_values(api: TestClient, db: Session) -> None:
    created = _create(api)
    assert created["headers"] == [{"name": "Authorization", "saved": True}]
    assert created["sync_status"] == "requires_sync" and created["notice"] is None
    assert created["transport"] == "streamable_http" and created["auto_sync"] is True
    assert SECRET not in json.dumps(created)
    row = db.get_one(McpConnection, created["id"])
    assert [h["name"] for h in row.headers_enc] == ["Authorization"]
    assert SECRET not in json.dumps(row.headers_enc)
    for path in ("/v1/mcps", f"/v1/mcps/{created['id']}"):
        assert SECRET not in api.get(path, headers=_h(1)).text


def test_the_list_starts_with_the_built_in_card(api: TestClient) -> None:
    _create(api, name="Zeta")
    _create(api, name="Alpha", headers=[])
    items = api.get("/v1/mcps", headers=_h(1)).json()["items"]
    assert items[0]["id"] == "built-in" and items[0]["built_in"] is True
    assert items[0]["sync_status"] == "synced" and items[0]["tool_count"] == len(BUILTINS)
    assert [i["name"] for i in items[1:]] == ["Alpha", "Zeta"]
    assert all(i["built_in"] is False for i in items[1:])
    found = api.get("/v1/mcps?q=zet", headers=_h(1)).json()["items"]
    assert [i["name"] for i in found] == [None, "Zeta"]


def test_built_in_tools_are_listed_as_available(api: TestClient) -> None:
    card = api.get("/v1/mcps/built-in", headers=_h(2)).json()
    assert card["built_in"] is True and card["sync_status"] == "synced"
    tools = api.get("/v1/mcps/built-in/tools", headers=_h(2)).json()["items"]
    assert [t["builtin_key"] for t in tools] == list(BUILTINS)
    assert {"handover", "send_carousel"} <= {t["name"] for t in tools}
    assert all(t["available"] and t["description"] and t["input_schema"] for t in tools)


@pytest.mark.parametrize(
    ("body", "message"),
    [
        ({"url": "ftp://shop.example/mcp"}, "Enter a valid http:// or https:// URL"),
        ({"url": "https://user:pw@shop.example/mcp"}, "Enter a valid http:// or https:// URL"),
        ({"url": ""}, "URL is required"),
        (
            {"headers": [{"name": "X-Key", "value": "a"}, {"name": "x-key", "value": "b"}]},
            "Header names must be unique",
        ),
        ({"headers": [{"name": "Host", "value": "a"}]}, "This name is reserved"),
        ({"headers": [{"name": "Bad Name", "value": "a"}]}, "Enter a valid header name"),
        (
            {"headers": [{"name": "X-Key", "value": "a\r\nInjected: 1"}]},
            "Enter a valid header value",
        ),
        ({"headers": [{"name": "X-Key", "value": ""}]}, "Enter a value for the header X-Key"),
        ({"transport": "stdio", "url": None, "command": "run-server"}, STDIO_OFF_MESSAGE),
    ],
)
def test_create_validation(api: TestClient, body: dict[str, object], message: str) -> None:
    response = api.post("/v1/mcps", json={"name": "Bad", "url": URL, **body}, headers=_h(1))
    assert response.status_code == 422 and response.json()["detail"] == message


def test_names_are_unique_per_workspace(api: TestClient) -> None:
    _create(api)
    duplicate = api.post("/v1/mcps", json={"name": "Demo store", "url": URL}, headers=_h(1))
    assert duplicate.status_code == 409 and duplicate.json()["detail"] == "Duplicate name"
    _create(api, workspace=3)


def test_stdio_servers_can_be_added_through_the_api_when_turned_on(
    api: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    app.dependency_overrides[get_settings] = lambda: Settings(omni_ai_allow_stdio_mcp=True)
    created = _create(api, transport="stdio", url=None, command="run-server --demo", headers=[])
    assert created["transport"] == "stdio" and created["command"] == "run-server --demo"
    missing = api.post("/v1/mcps", json={"name": "S", "transport": "stdio"}, headers=_h(1))
    assert missing.json()["detail"] == "Enter the command that starts the server"


def test_production_refuses_private_server_urls(
    api: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("OMNI_SECRETS_KEY", "test-only-key")
    app.dependency_overrides[get_settings] = lambda: Settings(
        app_env="production",
        omni_oidc_issuer="https://id.example/realms/x",
        omni_oidc_jwks_url="https://id.example/certs",
        omni_oidc_client_id="web",
        omni_service_token_secret="s" * 32,
    )
    refused = api.post(
        "/v1/mcps", json={"name": "In", "url": "https://10.0.0.8/mcp"}, headers=_h(1)
    )
    assert refused.status_code == 422 and "public https" in refused.json()["detail"]


def test_sync_stores_the_tools_and_the_server_becomes_ready(api: TestClient, db: Session) -> None:
    created = _create(api)
    task = _sync(api, created["id"])
    assert task.status_code == 202 and task.json()["kind"] == "mcp_sync"
    assert api.get(f"/v1/tasks/{task.json()['id']}", headers=_h(1)).json()["status"] == "completed"
    shown = api.get(f"/v1/mcps/{created['id']}", headers=_h(1)).json()
    assert shown["sync_status"] == "synced" and shown["synced_at"] and shown["notice"] is None
    assert shown["tool_count"] == 6 and shown["next_sync_at"]
    tools = api.get(f"/v1/mcps/{created['id']}/tools", headers=_h(1)).json()["items"]
    by_name = {t["name"]: t for t in tools}
    assert by_name["get_order"]["available"] is True
    assert by_name["get_order"]["description"] == "Look up an order by its number."
    assert by_name["get_order"]["input_schema"]["required"] == ["order_id"]
    # The server's read-only hint; a missing or contradictory one means "may change something".
    assert {n: t["needs_approval"] for n, t in by_name.items() if n in ("get_order", "slow")} == {
        "get_order": False,
        "slow": True,
    }
    assert by_name["cancel_order"]["needs_approval"] is True


def test_a_resync_marks_removed_tools_unavailable_and_adds_new_ones(
    api: TestClient, db: Session, demo: MCPServer
) -> None:
    created = _create(api)
    _sync(api, created["id"])
    first = {t.name: t.id for t in db.query(McpTool).all()}
    demo.remove_tool("cancel_order")

    @demo.tool()
    def track_order(order_id: str) -> str:
        """Where an order is now."""
        return "in transit"

    _allow_sync_now(db, created["id"])
    assert _sync(api, created["id"]).status_code == 202
    tools = {
        t["name"]: t
        for t in api.get(f"/v1/mcps/{created['id']}/tools", headers=_h(1)).json()["items"]
    }
    assert tools["cancel_order"]["available"] is False
    assert tools["cancel_order"]["id"] == first["cancel_order"]  # agents keep their link
    assert (
        tools["track_order"]["available"] is True and tools["get_order"]["id"] == first["get_order"]
    )
    assert api.get(f"/v1/mcps/{created['id']}", headers=_h(1)).json()["tool_count"] == 6


def test_a_failed_sync_shows_the_notice_and_hides_the_header_value(
    api: TestClient, recorder: Recorder
) -> None:
    created = _create(api)
    recorder.status_override = 401
    task = _sync(api, created["id"]).json()
    shown = api.get(f"/v1/mcps/{created['id']}", headers=_h(1)).json()
    assert shown["sync_status"] == "failed" and shown["sync_error"] == REFUSED_MESSAGE
    assert shown["notice"] == "Tools on this server do not run until it is fixed in MCP settings."
    status = api.get(f"/v1/tasks/{task['id']}", headers=_h(1)).json()
    assert status["status"] == "failed" and SECRET not in json.dumps(status)


def test_sync_conflict_and_cooldown(api: TestClient, db: Session) -> None:
    created = _create(api)
    app.dependency_overrides[get_mcp_sync_runner] = lambda: lambda _task_id: None
    assert _sync(api, created["id"]).status_code == 202
    busy = _sync(api, created["id"])
    assert busy.status_code == 409 and busy.json()["detail"] == "This server is already syncing"
    row = db.get_one(McpConnection, created["id"])
    row.sync_status = "synced"
    db.commit()
    again = _sync(api, created["id"])
    assert again.status_code == 429 and int(again.headers["retry-after"]) > 0
    assert again.json()["detail"] == "Wait 10 minutes after the last sync before you sync again."
    # A sync marked as running for more than 30 minutes is taken as dead.
    row.sync_status = "syncing"
    row.sync_started_at = datetime.now(UTC) - timedelta(minutes=31)
    db.commit()
    assert _sync(api, created["id"]).status_code == 202


def test_a_sync_that_cannot_be_queued_fails_at_once(api: TestClient) -> None:
    created = _create(api)

    def broker_down(_task_id: int) -> None:
        raise ConnectionError("broker down")

    app.dependency_overrides[get_mcp_sync_runner] = lambda: broker_down
    response = _sync(api, created["id"])
    assert response.status_code == 503
    shown = api.get(f"/v1/mcps/{created['id']}", headers=_h(1)).json()
    assert shown["sync_status"] == "failed" and shown["next_sync_allowed_at"] is None


def test_update_keeps_blank_header_values_and_changes_require_a_sync(
    api: TestClient, db: Session, recorder: Recorder
) -> None:
    created = _create(
        api,
        headers=[{"name": "Authorization", "value": SECRET}, {"name": "X-Shop", "value": "one"}],
    )
    _sync(api, created["id"])
    updated = api.put(
        f"/v1/mcps/{created['id']}",
        json={
            "name": "Demo store 2",
            "headers": [
                {"name": "Authorization", "value": ""},
                {"name": "X-Tenant", "value": "t9"},
            ],
        },
        headers=_h(1),
    )
    assert updated.status_code == 200, updated.text
    body = updated.json()
    assert [h["name"] for h in body["headers"]] == ["Authorization", "X-Tenant"]
    assert body["sync_status"] == "requires_sync" and body["next_sync_allowed_at"] is None
    assert _sync(api, created["id"]).status_code == 202  # no cool-down after a settings change
    sent = recorder.headers[-1]
    assert sent["authorization"] == SECRET and sent["x-tenant"] == "t9" and "x-shop" not in sent
    # Only the name or the description: the tools stay ready.
    renamed = api.put(f"/v1/mcps/{created['id']}", json={"description": "New"}, headers=_h(1))
    assert renamed.json()["sync_status"] == "synced"


def test_update_validation(api: TestClient) -> None:
    created = _create(api)
    sid = created["id"]
    unknown = api.put(
        f"/v1/mcps/{sid}", json={"headers": [{"name": "X-New", "value": ""}]}, headers=_h(1)
    )
    assert unknown.json()["detail"] == "Enter a value for the header X-New"
    moved = api.put(f"/v1/mcps/{sid}", json={"url": "http://127.0.0.1:9000/mcp"}, headers=_h(1))
    assert moved.status_code == 422
    assert moved.json()["detail"] == "Enter the header values again when you change the URL"
    retyped = api.put(
        f"/v1/mcps/{sid}",
        json={
            "url": "http://127.0.0.1:9000/mcp",
            "headers": [{"name": "Authorization", "value": "new"}],
        },
        headers=_h(1),
    )
    assert retyped.status_code == 200 and retyped.json()["url"] == "http://127.0.0.1:9000/mcp"
    _create(api, name="Other")
    clash = api.put(f"/v1/mcps/{sid}", json={"name": "Other"}, headers=_h(1))
    assert clash.status_code == 409


def test_roles_and_workspace_isolation(api: TestClient) -> None:
    created = _create(api)
    sid = created["id"]
    assert api.post("/v1/mcps", json={"name": "X", "url": URL}, headers=_h(2)).status_code == 403
    assert _sync(api, sid, workspace=2).status_code == 403
    for method, path in (
        ("get", f"/v1/mcps/{sid}"),
        ("get", f"/v1/mcps/{sid}/tools"),
        ("put", f"/v1/mcps/{sid}"),
        ("delete", f"/v1/mcps/{sid}"),
        ("post", f"/v1/mcps/{sid}/sync"),
    ):
        kwargs: dict[str, Any] = {"json": {}} if method == "put" else {}
        assert getattr(api, method)(path, headers=_h(3), **kwargs).status_code == 404, path
    assert [i["id"] for i in api.get("/v1/mcps", headers=_h(3)).json()["items"]] == ["built-in"]


def test_delete_removes_the_tools_and_the_agent_links(api: TestClient, db: Session) -> None:
    created = _create(api)
    _sync(api, created["id"])
    agent = Agent(account_id=1, name="Sales", soul="Sell.")
    db.add(agent)
    db.flush()
    tool = db.query(McpTool).filter_by(name="get_order").one()
    db.add(AgentTool(agent_id=agent.id, tool_kind="mcp", mcp_tool_id=tool.id))
    db.commit()
    shown = api.get(f"/v1/mcps/{created['id']}", headers=_h(1)).json()
    assert shown["used_by"] == [{"id": agent.id, "name": "Sales"}]
    assert api.delete(f"/v1/mcps/{created['id']}", headers=_h(1)).status_code == 204
    assert db.query(McpTool).count() == 0 and db.query(AgentTool).count() == 0
    assert api.get(f"/v1/mcps/{created['id']}", headers=_h(1)).status_code == 404


def test_settings_changed_during_a_sync_discard_its_result(db: Session, demo: MCPServer) -> None:
    conn = _connection(db)
    conn.headers_enc = []
    task = new_sync_task(db, conn, datetime.now(UTC))
    db.commit()

    def lister(row: McpConnection, *, production: bool) -> list[ToolInfo]:
        db.execute(
            update(McpConnection)
            .where(McpConnection.id == row.id)
            .values(url="http://elsewhere/mcp")
        )
        db.commit()
        return [ToolInfo("get_order", "", {"type": "object"})]

    run_mcp_sync(db, task.id, production=False, lister=lister)
    db.refresh(conn)
    assert conn.sync_status == "requires_sync" and db.query(McpTool).count() == 0
    assert db.get_one(AiTask, task.id).error == SETTINGS_CHANGED_MESSAGE


def test_a_deleted_server_ends_its_sync_failed(db: Session) -> None:
    conn = _connection(db)
    task = new_sync_task(db, conn, datetime.now(UTC))
    db.delete(conn)
    db.commit()
    run_mcp_sync(db, task.id, production=False)
    assert db.get_one(AiTask, task.id).status == "failed"
    run_mcp_sync(db, task.id, production=False)  # a second delivery does nothing


def test_auto_sync_queues_due_servers_daily(db: Session, demo: MCPServer) -> None:
    now = datetime.now(UTC)
    due = _connection(db, name="Due")
    due.next_sync_at = now - timedelta(minutes=1)
    later = _connection(db, name="Later")
    later.next_sync_at = now + timedelta(hours=2)
    manual = _connection(db, name="Manual")
    manual.auto_sync, manual.next_sync_at = False, now - timedelta(days=2)
    db.commit()
    queued: list[int] = []
    tasks = queue_due_syncs(db, queued.append, now)
    assert queued == tasks and len(tasks) == 1
    assert db.get_one(AiTask, tasks[0]).target_id == due.id
    run_mcp_sync(db, tasks[0], production=False)
    db.refresh(due)
    assert due.sync_status == "synced"
    assert _aware(due.next_sync_at) - _aware(due.synced_at) == timedelta(days=1)
    assert queue_due_syncs(db, queued.append, now) == []  # nothing due again today


def test_a_beat_that_cannot_queue_marks_the_server_failed(db: Session) -> None:
    conn = _connection(db)
    conn.next_sync_at = datetime.now(UTC) - timedelta(minutes=1)
    db.commit()

    def broker_down(_task_id: int) -> None:
        raise ConnectionError("down")

    queue_due_syncs(db, broker_down)
    db.refresh(conn)
    assert conn.sync_status == "failed" and conn.sync_started_at is None


def test_the_daily_auto_sync_joins_the_existing_beat() -> None:
    schedule = celery_app.conf.beat_schedule
    assert schedule["mcp-sync-due"]["task"] == "omni_ai.mcp_sync_due"
    assert "app.mcp.tasks" in celery_app.conf.include


def test_sync_skips_bad_names_and_caps_long_descriptions(db: Session) -> None:
    conn = _connection(db)
    task = new_sync_task(db, conn, datetime.now(UTC))
    db.commit()
    listed = [
        ToolInfo("get_order", "x" * 10_000, {"type": "object"}),
        ToolInfo("get_order", "a second copy", {"type": "object"}),
        ToolInfo("", "no name", {"type": "object"}),
        ToolInfo("n" * 300, "too long", {"type": "object"}),
    ]
    run_mcp_sync(db, task.id, production=False, lister=lambda _c, **_k: listed)
    tools = db.query(McpTool).all()
    assert [t.name for t in tools] == ["get_order"]
    assert len(tools[0].description) == MAX_DESCRIPTION


@pytest.mark.parametrize(
    ("raised", "message"),
    [
        (RuntimeError("boom"), "The sync failed; try again"),
        (SoftTimeLimitExceeded(), "The sync took too long and was stopped; try again later"),
    ],
)
def test_an_unexpected_sync_error_fails_the_server(
    db: Session, raised: BaseException, message: str
) -> None:
    conn = _connection(db)
    task = new_sync_task(db, conn, datetime.now(UTC))
    db.commit()

    def lister(_conn: McpConnection, **_: object) -> list[ToolInfo]:
        raise raised

    run_mcp_sync(db, task.id, production=False, lister=lister)
    db.refresh(conn)
    assert conn.sync_status == "failed" and conn.sync_error == message


def test_a_server_deleted_while_its_tools_are_listed_ends_the_sync_failed(db: Session) -> None:
    conn = _connection(db)
    task = new_sync_task(db, conn, datetime.now(UTC))
    db.commit()

    def lister(row: McpConnection, **_: object) -> list[ToolInfo]:
        db.delete(row)
        db.commit()
        return [ToolInfo("get_order", "", {})]

    run_mcp_sync(db, task.id, production=False, lister=lister)
    stored = db.get_one(AiTask, task.id)
    assert stored.status == "failed" and stored.error == "The server was deleted"


def test_the_celery_tasks_sync_due_servers(
    db: Session, demo: MCPServer, monkeypatch: pytest.MonkeyPatch
) -> None:
    from app.mcp import tasks

    enqueue = tasks.enqueue_mcp_sync
    conn = _connection(db)
    conn.next_sync_at = datetime.now(UTC) - timedelta(minutes=1)
    db.commit()
    monkeypatch.setattr(tasks, "_session_factory", lambda: lambda: db)
    queued: list[int] = []
    monkeypatch.setattr(tasks, "enqueue_mcp_sync", queued.append)
    assert tasks.mcp_sync_due() == 1
    tasks.mcp_sync(queued[0])
    assert db.get_one(McpConnection, conn.id).sync_status == "synced"
    sent: list[int] = []
    monkeypatch.setattr(tasks.mcp_sync, "delay", sent.append)
    enqueue(5)
    assert sent == [5]


# --- Review round 1 --------------------------------------------------------------------------


def test_a_redirect_to_another_origin_is_not_followed(demo: MCPServer, recorder: Recorder) -> None:
    recorder.redirect_to = "http://elsewhere.example/mcp"
    with pytest.raises(McpCallError):
        mcp_client.list_tools(_server_row(), production=False)
    assert recorder.headers and all(h["host"] == "127.0.0.1:8000" for h in recorder.headers)


def test_an_sse_endpoint_on_another_origin_is_refused(
    demo: MCPServer, recorder: Recorder, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(mcp_client, "CALL_TIMEOUT_SECONDS", 3.0)
    recorder.sse_endpoint = "http://elsewhere.example/messages/?session_id=1"
    with pytest.raises(McpCallError):
        mcp_client.list_tools(_server_row("sse", SSE_URL), production=False)
    assert all(h["host"] == "127.0.0.1:8000" for h in recorder.headers)
    assert all(SECRET not in str(h) or h["host"] == "127.0.0.1:8000" for h in recorder.headers)


def test_a_call_takes_the_timeout_it_is_given(demo: MCPServer) -> None:
    started = time.monotonic()
    with pytest.raises(McpCallError, match="did not answer in time"):
        mcp_client.call_tool(_server_row(), "slow", {}, production=False, timeout=0.5)
    assert time.monotonic() - started < 4


def test_production_checks_the_url_without_resolving_it(
    demo: MCPServer, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The connection-time transport resolves and checks; the client adds no blocking lookup."""
    monkeypatch.setenv("OMNI_SECRETS_KEY", "test-only-key")

    looked_up: list[object] = []

    def lookup(host: str, port: int, **_k: object) -> list[tuple[object, ...]]:
        looked_up.append(host)
        return [(socket.AF_INET, socket.SOCK_STREAM, 6, "", ("93.184.216.34", port))]

    monkeypatch.setattr(socket, "getaddrinfo", lookup)
    row = _server_row(url="https://shop.example/mcp")
    row.headers_enc = [seal_header("Authorization", SECRET, production=True)]
    with pytest.raises(McpCallError):  # the demo server refuses the foreign Host header
        mcp_client.list_tools(row, production=True)
    assert looked_up == []
    with pytest.raises(McpCallError, match="public https"):
        mcp_client.list_tools(_server_row(url="https://intranet.local/mcp"), production=True)


def test_headers_are_decrypted_once_per_call(
    demo: MCPServer, monkeypatch: pytest.MonkeyPatch
) -> None:
    calls: list[str] = []
    real = mcp_client.decrypt_string

    def counted(encoded: str, key: bytes) -> str:
        calls.append(encoded)
        return real(encoded, key)

    monkeypatch.setattr(mcp_client, "decrypt_string", counted)
    mcp_client.call_tool(_server_row(), "get_order", {"order_id": "A7"}, production=False)
    assert len(calls) == 1


def test_the_result_text_stops_at_the_cap_and_is_still_scrubbed() -> None:
    from mcp_types import CallToolResult, TextContent

    blocks = [TextContent(text="y" * 5000) for _ in range(50)]
    blocks.insert(1, TextContent(text=f"token {SECRET}"))
    text = mcp_client._text(CallToolResult(content=blocks), [SECRET])
    assert len(text) <= mcp_client.RESULT_CHARS + len(mcp_client.TRUNCATED)
    assert text.endswith(mcp_client.TRUNCATED) and SECRET not in text


def test_a_url_with_a_query_string_is_refused(api: TestClient) -> None:
    for url in (f"{URL}?api_key=abc", f"{URL}?"):
        response = api.post("/v1/mcps", json={"name": "Q", "url": url}, headers=_h(1))
        assert response.status_code == 422, url
        assert response.json()["detail"] == QUERY_MESSAGE
    created = _create(api)
    moved = api.put(f"/v1/mcps/{created['id']}", json={"url": f"{URL}?k=1"}, headers=_h(1))
    assert moved.status_code == 422 and moved.json()["detail"] == QUERY_MESSAGE


def test_http_client_loggers_never_log_urls_at_info() -> None:
    import logging

    import app.main  # noqa: F401  (sets the levels)

    for name in ("httpx", "httpx2", "httpcore", "httpcore2", "mcp"):
        assert logging.getLogger(name).getEffectiveLevel() >= logging.WARNING, name


def test_a_settings_change_with_auto_sync_is_due_at_once(api: TestClient, db: Session) -> None:
    created = _create(api)
    _sync(api, created["id"])
    later = db.get_one(McpConnection, created["id"]).next_sync_at
    assert later is not None and _aware(later) > datetime.now(UTC) + timedelta(hours=23)
    before = datetime.now(UTC)
    api.put(
        f"/v1/mcps/{created['id']}",
        json={"headers": [{"name": "Authorization", "value": "Bearer new-value-1234"}]},
        headers=_h(1),
    )
    due = db.get_one(McpConnection, created["id"]).next_sync_at
    assert due is not None and before - timedelta(seconds=1) <= _aware(due) <= datetime.now(UTC)


def test_a_tool_with_an_oversized_schema_is_skipped(db: Session) -> None:
    conn = _connection(db)
    task = new_sync_task(db, conn, datetime.now(UTC))
    db.commit()
    huge = {"type": "object", "properties": {f"p{i}": {"type": "string"} for i in range(400)}}
    listed = [ToolInfo("small", "", {"type": "object"}), ToolInfo("huge", "", huge)]
    run_mcp_sync(db, task.id, production=False, lister=lambda _c, **_k: listed)
    assert [t.name for t in db.query(McpTool).all()] == ["small"]
    assert len(json.dumps(huge)) > MAX_SCHEMA_BYTES


def test_a_name_taken_between_check_and_save_is_a_409(
    api: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    from app.routers import mcps

    _create(api, name="Taken")
    other = _create(api, name="Other")
    monkeypatch.setattr(mcps, "_check_name", lambda _db, _a, name, _id=None: name.strip())
    created = api.post("/v1/mcps", json={"name": "Taken", "url": URL}, headers=_h(1))
    assert created.status_code == 409 and created.json()["detail"] == "Duplicate name"
    renamed = api.put(f"/v1/mcps/{other['id']}", json={"name": "Taken"}, headers=_h(1))
    assert renamed.status_code == 409 and renamed.json()["detail"] == "Duplicate name"


def test_a_422_body_never_echoes_a_header_value(api: TestClient) -> None:
    body = {"name": "Leak", "url": URL, "headers": [{"name": "X-Key", "value": [SECRET]}]}
    response = api.post("/v1/mcps", json=body, headers=_h(1))
    assert response.status_code == 422
    assert SECRET not in response.text and "s3cret" not in response.text
    assert response.json()["detail"][0]["loc"] == ["body", "headers", 0, "value"]
