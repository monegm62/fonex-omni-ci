"""Celery side of eval runs (Phase 7 S7)."""

from app import company_state
from app.celery_app import celery_app
from app.config import get_settings
from app.core_client import OmniCoreClient
from app.db import _session_factory
from app.evals import simulations
from app.evals.runner import SOFT_LIMIT_SECONDS, close_stale_runs, could_not_start, execute
from app.models import EvalRun

HARD_LIMIT_SECONDS = SOFT_LIMIT_SECONDS + 60


@celery_app.task(  # type: ignore[untyped-decorator]
    name="omni_ai.eval_run", soft_time_limit=SOFT_LIMIT_SECONDS, time_limit=HARD_LIMIT_SECONDS
)
def eval_run(run_id: int) -> None:
    db = _session_factory()()
    try:
        run = db.get(EvalRun, run_id)
        if run is not None and not company_state.company_active(run.account_id):
            could_not_start(db, run_id)
            return
        execute(db, run_id, production=get_settings().is_production)
    finally:
        db.close()


@celery_app.task(name="omni_ai.eval_close_stale")  # type: ignore[untyped-decorator]
def eval_close_stale() -> int:
    db = _session_factory()()
    try:
        return close_stale_runs(db) + simulations.close_stale(db)
    finally:
        db.close()


@celery_app.task(  # type: ignore[untyped-decorator]
    name="omni_ai.sim_run", soft_time_limit=SOFT_LIMIT_SECONDS, time_limit=HARD_LIMIT_SECONDS
)
def sim_run(run_id: int) -> None:
    settings = get_settings()
    db = _session_factory()()
    try:
        simulations.execute(
            db, run_id, production=settings.is_production, core=OmniCoreClient(settings)
        )
    finally:
        db.close()
