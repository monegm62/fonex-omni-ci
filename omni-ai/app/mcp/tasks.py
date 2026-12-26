"""Celery side of MCP tool syncs: one sync, and the daily auto-sync in the beat."""

from sqlalchemy import select

from app import agent_versions as versions
from app import company_state
from app.celery_app import celery_app
from app.config import get_settings
from app.db import _session_factory
from app.mcp.sync import queue_due_syncs, run_mcp_sync
from app.models import AiTask, McpTool
from app.routers import evals as evals_router

# Listing tools is one short call (bounded by the client's timeout); the limits only stop a
# worker that hangs. Both stay far under the 30 minutes after which a sync is taken as dead.
SYNC_SOFT_LIMIT_SECONDS = 120
SYNC_HARD_LIMIT_SECONDS = 150


@celery_app.task(  # type: ignore[untyped-decorator]
    name="omni_ai.mcp_sync",
    soft_time_limit=SYNC_SOFT_LIMIT_SECONDS,
    time_limit=SYNC_HARD_LIMIT_SECONDS,
)
def mcp_sync(task_id: int) -> None:
    db = _session_factory()()
    try:
        queued = db.get(AiTask, task_id)
        if queued is not None and not company_state.company_active(queued.account_id):
            return
        run_mcp_sync(db, task_id, production=get_settings().is_production)
        task = db.get(AiTask, task_id)
        if task is not None and task.target_id is not None:
            tools = select(McpTool.id).where(McpTool.connection_id == task.target_id)
            versions.shared_changed(
                db,
                task.account_id,
                "mcp_tool",
                list(db.scalars(tools)),
                0,  # nobody: the sync changed it
                evals_router.enqueue_eval_run,
            )
    finally:
        db.close()


def enqueue_mcp_sync(task_id: int) -> None:
    mcp_sync.delay(task_id)


@celery_app.task(name="omni_ai.mcp_sync_due")  # type: ignore[untyped-decorator]
def mcp_sync_due() -> int:
    """Every 5 minutes (beat): queue the servers whose daily sync is due."""
    db = _session_factory()()
    try:
        return len(queue_due_syncs(db, enqueue_mcp_sync))
    finally:
        db.close()
