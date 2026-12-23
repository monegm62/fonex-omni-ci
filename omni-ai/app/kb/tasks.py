"""Celery side of Knowledge Base syncs: one sync, and the periodic beat for store sources."""

from app import agent_versions as versions
from app.celery_app import celery_app
from app.config import get_settings
from app.db import _session_factory
from app.kb.ingest import Embed
from app.kb.sync import queue_due_syncs, run_kb_sync
from app.models import AiTask
from app.routers import evals as evals_router
from app.runtime.provider import embedder_for

# A sync that runs past the soft limit ends failed (SoftTimeLimitExceeded is handled by the
# sync); the hard limit stops a worker that ignores it. Both stay under the 30 minutes after
# which a still-"syncing" source is taken as dead.
SYNC_SOFT_LIMIT_SECONDS = 1200
SYNC_HARD_LIMIT_SECONDS = 1260


@celery_app.task(  # type: ignore[untyped-decorator]
    name="omni_ai.kb_sync",
    soft_time_limit=SYNC_SOFT_LIMIT_SECONDS,
    time_limit=SYNC_HARD_LIMIT_SECONDS,
)
def kb_sync(task_id: int) -> None:
    settings = get_settings()
    db = _session_factory()()
    try:

        def embed_for(account_id: int) -> Embed | None:
            return embedder_for(db, account_id, production=settings.is_production)

        run_kb_sync(
            db,
            task_id,
            settings.omni_ai_data_dir,
            embed_for,
            production=settings.is_production,
            product_name=settings.omni_ai_product_name,
        )
        task = db.get(AiTask, task_id)
        if task is not None and task.target_id is not None:  # a store sync may change columns
            versions.shared_changed(
                db, task.account_id, "source", [task.target_id], 0, evals_router.enqueue_eval_run
            )
    finally:
        db.close()


def enqueue_kb_sync(task_id: int) -> None:
    kb_sync.delay(task_id)


@celery_app.task(name="omni_ai.kb_sync_due")  # type: ignore[untyped-decorator]
def kb_sync_due() -> int:
    """Every 5 minutes (beat): queue the store sources whose scheduled sync is due."""
    db = _session_factory()()
    try:
        return len(queue_due_syncs(db, enqueue_kb_sync))
    finally:
        db.close()
