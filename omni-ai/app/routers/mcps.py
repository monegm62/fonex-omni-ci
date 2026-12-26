"""MCP servers API (Phase 7 S4). Supervisors read; admins change.

The list starts with the built-in server (virtual: its name is the product's brand, which the
browser knows). Installed servers are reached over Streamable HTTP or SSE; stdio servers
(a local command) only when the operator sets ``OMNI_AI_ALLOW_STDIO_MCP=true``. Header values
are stored encrypted and never returned: the form shows each saved header as "Saved — leave
blank to keep". A change to what a sync reads (transport, URL, command, headers) makes the
server "Requires Sync" again; "Sync Tools" otherwise waits 10 minutes after the last sync.
"""

import logging
import re
import shlex
from collections.abc import Callable
from datetime import UTC, datetime
from typing import Annotated, Any, Literal
from urllib.parse import urlsplit

from fastapi import APIRouter, Depends, HTTPException, Query, Response, status
from pydantic import BaseModel, Field
from sqlalchemy import delete, func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session, aliased

from app import audit, error_codes
from app.config import Settings, get_settings
from app.db import get_session
from app.kb.ingest import OPEN_STATUSES
from app.mcp.client import STDIO_OFF_MESSAGE, seal_header
from app.mcp.sync import (
    KIND,
    NOTICE,
    new_sync_task,
    next_sync_allowed,
    settings_fingerprint,
    sync_running,
)
from app.models import Agent, AgentTool, AiTask, McpConnection, McpTool
from app.net import check_public_https
from app.routers.knowledge_base import COOLDOWN_MESSAGE, QUEUE_FAILED_MESSAGE
from app.tools.builtins import BUILTINS
from app.workspace import WorkspaceActor, require_workspace_role

router = APIRouter(prefix="/v1", tags=["mcps"])
Reader = Annotated[WorkspaceActor, Depends(require_workspace_role("supervisor"))]
Admin = Annotated[WorkspaceActor, Depends(require_workspace_role("admin"))]
DbSession = Annotated[Session, Depends(get_session)]
AppSettings = Annotated[Settings, Depends(get_settings)]
BUILT_IN_ID = "built-in"
MAX_URL_CHARS = 2083
MAX_HEADERS = 20
MAX_HEADER_VALUE_CHARS = 4000
HEADER_NAME = re.compile(r"^[!#$%&'*+\-.^_`|~0-9A-Za-z]{1,100}$")
# Set by the HTTP client or the MCP transport itself.
RESERVED_HEADERS = frozenset(
    {
        "host",
        "content-length",
        "content-type",
        "connection",
        "transfer-encoding",
        "accept",
        "upgrade",
        "te",
        "trailer",
        "keep-alive",
        "proxy-connection",
        "mcp-session-id",
        "mcp-protocol-version",
        "last-event-id",
    }
)
URL_MESSAGE = "Enter a valid http:// or https:// URL"
URL_REQUIRED_MESSAGE = "URL is required"
COMMAND_MESSAGE = "Enter the command that starts the server"
DUPLICATE_MESSAGE = "Duplicate name"
URL_CHANGED_MESSAGE = "Enter the header values again when you change the URL"
# A query string often carries a key, and URLs are shown and logged: keys go in headers.
QUERY_MESSAGE = "Put keys in a header, not in the URL"
logger = logging.getLogger(__name__)


def get_mcp_sync_runner() -> Callable[[int], None]:
    from app.mcp.tasks import enqueue_mcp_sync

    return enqueue_mcp_sync


SyncRunner = Annotated[Callable[[int], None], Depends(get_mcp_sync_runner)]


class HeaderIn(BaseModel):
    name: str = Field(max_length=200)
    # Blank keeps the saved value. Checked by hand: a validation error never echoes it.
    value: str | None = None


class ServerCreate(BaseModel):
    name: str = Field(min_length=1, max_length=255)
    description: str = Field(default="", max_length=1000)
    transport: Literal["streamable_http", "sse", "stdio"] = "streamable_http"
    url: str | None = Field(default=None, max_length=MAX_URL_CHARS)
    command: str | None = Field(default=None, max_length=2000)
    headers: list[HeaderIn] = Field(default_factory=list, max_length=MAX_HEADERS)
    auto_sync: bool = True


class ServerUpdate(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=255)
    description: str | None = Field(default=None, max_length=1000)
    transport: Literal["streamable_http", "sse", "stdio"] | None = None
    url: str | None = Field(default=None, max_length=MAX_URL_CHARS)
    command: str | None = Field(default=None, max_length=2000)
    headers: list[HeaderIn] | None = Field(default=None, max_length=MAX_HEADERS)
    auto_sync: bool | None = None


def _invalid(message: str) -> HTTPException:
    return HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, message)


def _iso(value: datetime | None) -> str | None:
    if value is None:
        return None
    return (value if value.tzinfo else value.replace(tzinfo=UTC)).isoformat()


def _builtin_card() -> dict[str, Any]:
    return {
        "id": BUILT_IN_ID,
        "built_in": True,
        "name": None,  # the product's brand name, shown by the browser
        "description": None,
        "transport": None,
        "url": None,
        "headers": [],
        "auto_sync": False,
        "sync_status": "synced",
        **error_codes.field("sync_error", None),
        "notice": None,
        "synced_at": None,
        "tool_count": len(BUILTINS),
        "task": None,
    }


def _open_tasks(db: Session, account_id: int, ids: list[int]) -> dict[int, AiTask]:
    if not ids:
        return {}
    newest = (
        select(func.max(AiTask.id))
        .where(
            AiTask.account_id == account_id,
            AiTask.kind == KIND,
            AiTask.target_id.in_(ids),
            AiTask.status.in_(OPEN_STATUSES),
        )
        .group_by(AiTask.target_id)
    )
    return {
        int(t.target_id or 0): t for t in db.scalars(select(AiTask).where(AiTask.id.in_(newest)))
    }


def _tool_counts(db: Session, ids: list[int]) -> dict[int, int]:
    if not ids:
        return {}
    rows = db.execute(
        select(McpTool.connection_id, func.count())
        .where(McpTool.connection_id.in_(ids), McpTool.available.is_(True))
        .group_by(McpTool.connection_id)
    )
    return {int(conn_id): int(count) for conn_id, count in rows}


def _out(conn: McpConnection, tool_count: int, task: AiTask | None) -> dict[str, Any]:
    return {
        "id": conn.id,
        "built_in": False,
        "name": conn.name,
        "description": conn.description,
        "transport": conn.transport,
        "url": conn.url,
        "command": conn.command,
        "headers": [{"name": h["name"], "saved": True} for h in conn.headers_enc or []],
        "auto_sync": conn.auto_sync,
        "sync_status": conn.sync_status,
        **error_codes.field("sync_error", conn.sync_error),
        "notice": NOTICE if conn.sync_status == "failed" else None,
        "synced_at": _iso(conn.synced_at),
        "next_sync_allowed_at": _iso(next_sync_allowed(conn)),
        "next_sync_at": _iso(conn.next_sync_at) if conn.auto_sync else None,
        "tool_count": tool_count,
        "task": {"id": task.id, "status": task.status, "progress": task.progress} if task else None,
        "updated_at": _iso(conn.updated_at),
    }


def _outs(db: Session, account_id: int, conns: list[McpConnection]) -> list[dict[str, Any]]:
    ids = [c.id for c in conns]
    counts, tasks = _tool_counts(db, ids), _open_tasks(db, account_id, ids)
    return [_out(c, counts.get(c.id, 0), tasks.get(c.id)) for c in conns]


def _task_out(task: AiTask) -> dict[str, Any]:
    return {
        "id": task.id,
        "kind": task.kind,
        "status": task.status,
        "progress": task.progress,
        **error_codes.field("error", task.error),
    }


def _get(db: Session, account_id: int, server_id: int, *, lock: bool = False) -> McpConnection:
    query = select(McpConnection).where(
        McpConnection.account_id == account_id, McpConnection.id == server_id
    )
    conn = db.scalar(query.with_for_update() if lock else query)
    if conn is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "MCP server not found")
    return conn


def _check_name(db: Session, account_id: int, name: str, server_id: int | None = None) -> str:
    clean = name.strip()
    query = select(McpConnection.id).where(
        McpConnection.account_id == account_id, McpConnection.name == clean
    )
    if server_id is not None:
        query = query.where(McpConnection.id != server_id)
    if db.scalar(query) is not None:
        raise HTTPException(status.HTTP_409_CONFLICT, DUPLICATE_MESSAGE)
    return clean


def _commit_named(db: Session) -> None:
    """The unique index decides when two saves race for one name."""
    try:
        db.commit()
    except IntegrityError as exc:
        db.rollback()
        raise HTTPException(status.HTTP_409_CONFLICT, DUPLICATE_MESSAGE) from exc


def _url(value: str | None, settings: Settings) -> str:
    url = (value or "").strip()
    if not url:
        raise _invalid(URL_REQUIRED_MESSAGE)
    parts = urlsplit(url)
    if (
        parts.scheme not in ("http", "https")
        or not parts.hostname
        or parts.username is not None
        or parts.password is not None
        or parts.fragment
    ):
        raise _invalid(URL_MESSAGE)
    if parts.query or "?" in url:
        raise _invalid(QUERY_MESSAGE)
    check_public_https(url, production=settings.is_production, label="Server URL")
    return url


def _command(value: str | None, settings: Settings) -> str:
    if not settings.omni_ai_allow_stdio_mcp:
        raise _invalid(STDIO_OFF_MESSAGE)
    command = (value or "").strip()
    try:
        if not command or not shlex.split(command):
            raise _invalid(COMMAND_MESSAGE)
    except ValueError as exc:  # unbalanced quotes
        raise _invalid(COMMAND_MESSAGE) from exc
    return command


def _headers(
    sent: list[HeaderIn], saved: list[dict[str, str]], settings: Settings, *, url_changed: bool
) -> list[dict[str, str]]:
    """The new header list: typed values are sealed, blank ones keep their saved envelope
    (never across a URL change: a value only goes to the address it was entered for)."""
    kept = {h["name"].lower(): h for h in saved}
    seen: set[str] = set()
    result: list[dict[str, str]] = []
    for header in sent:
        name = header.name.strip()
        if not HEADER_NAME.match(name):
            raise _invalid("Enter a valid header name")
        if name.lower() in RESERVED_HEADERS:
            raise _invalid("This name is reserved")
        if name.lower() in seen:
            raise _invalid("Header names must be unique")
        seen.add(name.lower())
        value = header.value or ""
        if not value.strip():
            previous = kept.get(name.lower())
            if previous is None:
                raise _invalid(f"Enter a value for the header {name}")
            if url_changed:
                raise _invalid(URL_CHANGED_MESSAGE)
            result.append({"name": name, "value_enc": previous["value_enc"]})
            continue
        if len(value) > MAX_HEADER_VALUE_CHARS or any(c in value for c in "\r\n\0"):
            raise _invalid("Enter a valid header value")
        result.append(seal_header(name, value.strip(), production=settings.is_production))
    return result


def _used_by(db: Session, account_id: int, server_id: int) -> list[dict[str, Any]]:
    owner = aliased(Agent)  # a draft's tools are listed under its agent
    agents = db.execute(
        select(owner.id, owner.name)
        .join(Agent, func.coalesce(Agent.draft_of_id, Agent.id) == owner.id)
        .join(AgentTool, AgentTool.agent_id == Agent.id)
        .join(McpTool, McpTool.id == AgentTool.mcp_tool_id)
        .where(McpTool.connection_id == server_id, Agent.account_id == account_id)
        .distinct()
        .order_by(owner.name, owner.id)
    )
    return [{"id": agent_id, "name": name} for agent_id, name in agents]


@router.get("/mcps")
def list_servers(
    actor: Reader, db: DbSession, q: Annotated[str, Query(max_length=100)] = ""
) -> dict[str, Any]:
    """The built-in server first, then the installed ones by name (``q`` filters those)."""
    query = select(McpConnection).where(McpConnection.account_id == actor.account_id)
    if q.strip():
        pattern = q.strip().replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
        query = query.where(McpConnection.name.ilike(f"%{pattern}%", escape="\\"))
    conns = list(db.scalars(query.order_by(McpConnection.name, McpConnection.id)))
    return {"items": [_builtin_card(), *_outs(db, actor.account_id, conns)]}


@router.get("/mcps/built-in")
def show_builtin(actor: Reader) -> dict[str, Any]:
    return _builtin_card()


@router.get("/mcps/built-in/tools")
def builtin_tools(actor: Reader) -> dict[str, Any]:
    return {
        "items": [
            {
                "id": None,
                "builtin_key": b.key,
                "name": b.key,
                "description": b.description,
                "input_schema": b.input_schema,
                "needs_approval": b.needs_approval,
                "available": True,
            }
            for b in BUILTINS.values()
        ],
        "notice": None,
    }


@router.get("/mcps/{server_id}")
def show_server(server_id: int, actor: Reader, db: DbSession) -> dict[str, Any]:
    conn = _get(db, actor.account_id, server_id)
    return {
        **_outs(db, actor.account_id, [conn])[0],
        "used_by": _used_by(db, actor.account_id, conn.id),
    }


@router.get("/mcps/{server_id}/tools")
def server_tools(server_id: int, actor: Reader, db: DbSession) -> dict[str, Any]:
    conn = _get(db, actor.account_id, server_id)
    tools = db.scalars(
        select(McpTool)
        .where(McpTool.connection_id == conn.id, McpTool.account_id == actor.account_id)
        .order_by(McpTool.name)
    )
    return {
        "items": [
            {
                "id": t.id,
                "builtin_key": None,
                "name": t.name,
                "description": t.description,
                "input_schema": t.input_schema,
                "needs_approval": not t.read_only,
                "available": t.available,
            }
            for t in tools
        ],
        "notice": NOTICE if conn.sync_status == "failed" else None,
    }


def _audited(conn: McpConnection) -> dict[str, Any]:
    fields = ("name", "description", "transport", "url", "command", "auto_sync")
    return {**{f: getattr(conn, f) for f in fields}, "headers": list(conn.headers_enc or [])}


@router.post("/mcps", status_code=status.HTTP_201_CREATED)
def create_server(
    body: ServerCreate, actor: Admin, db: DbSession, settings: AppSettings
) -> dict[str, Any]:
    name = _check_name(db, actor.account_id, body.name)
    stdio = body.transport == "stdio"
    conn = McpConnection(
        account_id=actor.account_id,
        name=name,
        description=body.description.strip(),
        transport=body.transport,
        url=None if stdio else _url(body.url, settings),
        command=_command(body.command, settings) if stdio else None,
        headers_enc=[] if stdio else _headers(body.headers, [], settings, url_changed=False),
        sync_status="requires_sync",
        auto_sync=body.auto_sync,
        next_sync_at=datetime.now(UTC) if body.auto_sync else None,
    )
    db.add(conn)
    _commit_named(db)
    audit.record(actor, "ai.mcp_server.created", conn.id, name=conn.name)
    return _outs(db, actor.account_id, [conn])[0]


@router.put("/mcps/{server_id}")
def update_server(
    server_id: int, body: ServerUpdate, actor: Admin, db: DbSession, settings: AppSettings
) -> dict[str, Any]:
    conn = _get(db, actor.account_id, server_id, lock=True)
    before = settings_fingerprint(conn)
    was = _audited(conn)
    if body.name is not None:
        conn.name = _check_name(db, actor.account_id, body.name, conn.id)
    if body.description is not None:
        conn.description = body.description.strip()
    transport = body.transport or conn.transport
    if transport == "stdio":
        if body.transport is not None or body.command is not None:
            conn.command = _command(body.command or conn.command, settings)
        conn.url, conn.headers_enc = None, []
    else:
        url = _url(body.url, settings) if body.url is not None else conn.url
        if not url:  # a stdio server moved to HTTP
            raise _invalid(URL_REQUIRED_MESSAGE)
        url_changed = url != conn.url
        if body.headers is not None:
            saved = conn.headers_enc or []
            conn.headers_enc = _headers(body.headers, saved, settings, url_changed=url_changed)
        elif url_changed and conn.headers_enc:
            raise _invalid(URL_CHANGED_MESSAGE)
        conn.url, conn.command = url, None
    conn.transport = transport
    if body.auto_sync is not None:
        if body.auto_sync and not conn.auto_sync and conn.next_sync_at is None:
            conn.next_sync_at = datetime.now(UTC)
        conn.auto_sync = body.auto_sync
    if settings_fingerprint(conn) != before:
        # The old tools no longer describe this server; a sync may start at once.
        conn.sync_status, conn.sync_error = "requires_sync", None
        conn.synced_at = conn.sync_started_at = None
        if conn.auto_sync:
            conn.next_sync_at = datetime.now(UTC)
    conn.updated_at = datetime.now(UTC)
    _commit_named(db)
    if fields := audit.changed(was, _audited(conn)):
        audit.record(actor, "ai.mcp_server.updated", conn.id, name=conn.name, fields=fields)
    return _outs(db, actor.account_id, [conn])[0]


@router.delete("/mcps/{server_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_server(server_id: int, actor: Admin, db: DbSession) -> Response:
    """The tools and the agents' links to them go with the server (also where the database
    does not enforce the cascade)."""
    conn = _get(db, actor.account_id, server_id)
    tool_ids = select(McpTool.id).where(McpTool.connection_id == conn.id)
    db.execute(delete(AgentTool).where(AgentTool.mcp_tool_id.in_(tool_ids)))
    db.execute(delete(McpTool).where(McpTool.connection_id == conn.id))
    name = conn.name
    db.delete(conn)
    db.commit()
    audit.record(actor, "ai.mcp_server.deleted", server_id, name=name)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.post("/mcps/{server_id}/sync", status_code=status.HTTP_202_ACCEPTED)
def sync_server(server_id: int, actor: Admin, db: DbSession, run: SyncRunner) -> dict[str, Any]:
    """Sync Tools: the worker lists the server's tools. Locked, so two clicks at once cannot
    both pass the checks."""
    conn = _get(db, actor.account_id, server_id, lock=True)
    now = datetime.now(UTC)
    if sync_running(conn, now):
        raise HTTPException(status.HTTP_409_CONFLICT, "This server is already syncing")
    allowed_at = next_sync_allowed(conn)
    if allowed_at and allowed_at > now:
        raise HTTPException(
            status.HTTP_429_TOO_MANY_REQUESTS,
            COOLDOWN_MESSAGE,
            headers={"Retry-After": str(int((allowed_at - now).total_seconds()) + 1)},
        )
    task = new_sync_task(db, conn, now)
    db.commit()
    try:
        run(task.id)
    except Exception as exc:
        logger.exception("Could not queue MCP tool sync %s", task.id)
        task.status, task.progress, task.error = "failed", 100, QUEUE_FAILED_MESSAGE
        conn.sync_status, conn.sync_error = "failed", QUEUE_FAILED_MESSAGE
        conn.sync_started_at = None
        db.commit()
        raise HTTPException(status.HTTP_503_SERVICE_UNAVAILABLE, QUEUE_FAILED_MESSAGE) from exc
    db.refresh(task)
    return _task_out(task)
