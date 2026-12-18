"""Celery side of MCP tool syncs: one sync, and the daily auto-sync in the beat."""

from app.celery_app import celery_app
from app.config import get_settings
from app.db import _session_factory
from app.mcp.sync import queue_due_syncs, run_mcp_sync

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
        run_mcp_sync(db, task_id, production=get_settings().is_production)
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
