"""Celery side of eval runs (Phase 7 S7)."""

from app.celery_app import celery_app
from app.config import get_settings
from app.db import _session_factory
from app.evals.runner import execute

# 36 cases of up to a few turns, each turn bounded by the run budget.
SOFT_LIMIT_SECONDS = 3600
HARD_LIMIT_SECONDS = SOFT_LIMIT_SECONDS + 60


@celery_app.task(  # type: ignore[untyped-decorator]
    name="omni_ai.eval_run", soft_time_limit=SOFT_LIMIT_SECONDS, time_limit=HARD_LIMIT_SECONDS
)
def eval_run(run_id: int) -> None:
    db = _session_factory()()
    try:
        execute(db, run_id, production=get_settings().is_production)
    finally:
        db.close()
