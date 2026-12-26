"""Tool sync of an MCP server, run by the worker as a ``tasks`` row (kind ``mcp_sync``).

Same rules as Knowledge Base syncs (``app.kb.sync``): the newest task of a server wins, "Sync
Tools" waits 10 minutes after the last sync, and a sync still marked as running 30 minutes
after it started is taken as dead. The server is read first with nothing locked; the tools are
then upserted by name in one transaction, and tools the server no longer lists are marked
unavailable (agents keep their link; the runtime skips them). Servers with "Sync
automatically" sync once a day, or an hour after a failure.
"""

import json
import logging
from collections.abc import Callable
from datetime import UTC, datetime, timedelta

from celery.exceptions import SoftTimeLimitExceeded
from sqlalchemy import or_, select, update
from sqlalchemy.orm import Session

from app import company_state
from app.kb.ingest import (
    GENERIC_FAILURE_MESSAGE,
    OPEN_STATUSES,
    TIME_LIMIT_MESSAGE,
    claim_task,
    commit_outcome,
)
from app.kb.sync import QUEUE_FAILED_MESSAGE, STALE_SYNC
from app.mcp import client
from app.models import AiTask, McpConnection, McpTool

logger = logging.getLogger(__name__)
KIND = "mcp_sync"
SYNC_COOLDOWN = timedelta(minutes=10)
AUTO_SYNC_INTERVAL = timedelta(days=1)
RETRY_AFTER_FAILURE = timedelta(hours=1)
DUE_BATCH = 100
MAX_NAME = 255
# Every description goes into each model request: a server cannot inflate them.
MAX_DESCRIPTION = 2000
# Schemas go into each request too; a tool with a bigger one is left out (as if unlisted).
MAX_SCHEMA_BYTES = 8192
SERVER_DELETED_MESSAGE = "The server was deleted"
SETTINGS_CHANGED_MESSAGE = "The server settings changed during the sync; sync again"
NOTICE = "Tools on this server do not run until it is fixed in MCP settings."
Lister = Callable[..., list[client.ToolInfo]]


def _aware(value: datetime) -> datetime:
    return value if value.tzinfo else value.replace(tzinfo=UTC)


def sync_running(conn: McpConnection, now: datetime) -> bool:
    if conn.sync_status != "syncing":
        return False
    started = conn.sync_started_at
    return started is None or now - _aware(started) < STALE_SYNC


def next_sync_allowed(conn: McpConnection) -> datetime | None:
    started = conn.sync_started_at
    return _aware(started) + SYNC_COOLDOWN if started else None


def tools_ready(conn: McpConnection) -> bool:
    """The runtime calls a server's tools only after a good sync of its current settings."""
    return conn.synced_at is not None and conn.sync_status in ("synced", "syncing")


def settings_fingerprint(conn: McpConnection) -> tuple[object, ...]:
    """What a sync reads: when it changes, the tools must be synced again."""
    return (conn.transport, conn.url, conn.command, conn.headers_enc)


def new_sync_task(db: Session, conn: McpConnection, now: datetime) -> AiTask:
    """Older open tasks of the server end failed; the caller commits."""
    db.execute(
        update(AiTask)
        .where(
            AiTask.kind == KIND,
            AiTask.account_id == conn.account_id,
            AiTask.target_id == conn.id,
            AiTask.status.in_(OPEN_STATUSES),
        )
        .values(status="failed", progress=100, error="Stopped: a newer sync started")
    )
    task = AiTask(account_id=conn.account_id, kind=KIND, target_id=conn.id, status="queued")
    db.add(task)
    conn.sync_status, conn.sync_error, conn.sync_started_at = "syncing", None, now
    db.flush()
    return task


def _connection_of(db: Session, task: AiTask, *, lock: bool = False) -> McpConnection | None:
    query = (
        select(McpConnection)
        .where(McpConnection.id == task.target_id, McpConnection.account_id == task.account_id)
        .execution_options(populate_existing=True)
    )
    return db.scalar(query.with_for_update() if lock else query)


def _store(db: Session, conn: McpConnection, found: list[client.ToolInfo]) -> None:
    existing = {
        t.name: t for t in db.scalars(select(McpTool).where(McpTool.connection_id == conn.id))
    }
    listed: set[str] = set()
    for info in found:
        if info.name in listed or not info.name or len(info.name) > MAX_NAME:
            continue
        if len(json.dumps(info.input_schema, default=str)) > MAX_SCHEMA_BYTES:
            continue
        listed.add(info.name)
        tool = existing.get(info.name)
        if tool is None:
            tool = McpTool(connection_id=conn.id, account_id=conn.account_id, name=info.name)
            db.add(tool)
        tool.description = info.description[:MAX_DESCRIPTION]
        tool.input_schema = info.input_schema
        tool.read_only = info.read_only
        tool.available = True
    for name, tool in existing.items():
        if name not in listed:
            tool.available = False


def _finish(task: AiTask, error: str | None) -> None:
    task.status = "failed" if error else "completed"
    task.progress, task.error = 100, error


def _record_failure(db: Session, task: AiTask, message: str) -> None:
    """After a rollback: the server is read again (it may have been deleted meanwhile)."""
    conn = _connection_of(db, task)
    _finish(task, message if conn else SERVER_DELETED_MESSAGE)
    if conn is not None:
        conn.sync_status, conn.sync_error = "failed", message
        conn.next_sync_at = datetime.now(UTC) + RETRY_AFTER_FAILURE


def run_mcp_sync(
    db: Session, task_id: int, *, production: bool, lister: Lister = client.list_tools
) -> None:
    task = claim_task(db, task_id)
    if task is None:
        return
    conn = _connection_of(db, task)
    try:
        if conn is None:
            raise client.McpCallError(SERVER_DELETED_MESSAGE)
        task.status, task.progress = "progress", 10
        db.commit()
        read_with = settings_fingerprint(conn)
        found = lister(conn, production=production)  # no transaction is open meanwhile
        conn = _connection_of(db, task, lock=True)
        if conn is None:
            raise client.McpCallError(SERVER_DELETED_MESSAGE)
        if settings_fingerprint(conn) != read_with:
            _finish(task, SETTINGS_CHANGED_MESSAGE)
            conn.sync_status = "requires_sync"
        else:
            _store(db, conn, found)
            _finish(task, None)
            now = datetime.now(UTC)
            conn.sync_status, conn.sync_error, conn.synced_at = "synced", None, now
            conn.next_sync_at = now + AUTO_SYNC_INTERVAL
    except client.McpCallError as exc:
        db.rollback()
        _record_failure(db, task, str(exc))
    except SoftTimeLimitExceeded:
        db.rollback()
        _record_failure(db, task, TIME_LIMIT_MESSAGE)
    except Exception:
        logger.exception("MCP tool sync %s failed", task_id)
        db.rollback()
        _record_failure(db, task, GENERIC_FAILURE_MESSAGE)
    commit_outcome(db, task_id, SERVER_DELETED_MESSAGE)


def queue_due_syncs(
    db: Session, run: Callable[[int], None], now: datetime | None = None
) -> list[int]:
    """The beat: one task per server whose daily sync is due, across workspaces. On
    PostgreSQL the rows are locked with SKIP LOCKED, so overlapping beats never claim the same
    server twice."""
    moment = now or datetime.now(UTC)
    query = (
        select(McpConnection)
        .where(
            McpConnection.auto_sync,
            McpConnection.next_sync_at <= moment,
            or_(
                McpConnection.sync_status != "syncing",
                McpConnection.sync_started_at < moment - STALE_SYNC,
            ),
        )
        .order_by(McpConnection.next_sync_at, McpConnection.id)
        .limit(DUE_BATCH)
    )
    if db.get_bind().dialect.name == "postgresql":
        query = query.with_for_update(skip_locked=True)
    tasks = []
    for server in db.scalars(query).all():
        if company_state.company_active(server.account_id):
            tasks.append(new_sync_task(db, server, moment))
        else:  # later, so that it does not stay at the head of the due queue
            server.next_sync_at = moment + timedelta(hours=1)
    db.commit()
    for task in tasks:
        try:
            run(task.id)
        except Exception:
            logger.exception("Could not queue MCP tool sync %s", task.id)
            _record_failure(db, task, QUEUE_FAILED_MESSAGE)
            conn = _connection_of(db, task)
            if conn is not None:
                conn.sync_started_at = None  # an admin may retry at once
            db.commit()
    return [task.id for task in tasks]
