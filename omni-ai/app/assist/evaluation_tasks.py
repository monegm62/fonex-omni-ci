"""Celery nightly tasks for Q4 AI conversation evaluation (02:00 UTC on default queue)."""

from datetime import date

from app import company_state
from app.assist import ai_scoring
from app.assist.evaluations import evaluate_workspace_day, previous_day, workspaces_to_evaluate
from app.celery_app import celery_app
from app.config import get_settings
from app.core_client import OmniCoreClient
from app.db import _session_factory

SOFT_LIMIT_SECONDS = 3 * 3600
HARD_LIMIT_SECONDS = SOFT_LIMIT_SECONDS + 60
# One pass of ``ai_scoring.score_day`` ends by itself well before this.
SCORING_LIMIT_SECONDS = 1200


@celery_app.task(  # type: ignore[untyped-decorator]
    name="omni_ai.ai_evaluation_workspace",
    soft_time_limit=SOFT_LIMIT_SECONDS,
    time_limit=HARD_LIMIT_SECONDS,
)
def ai_evaluation_workspace(account_id: int, day: str) -> dict[str, int]:
    if not company_state.company_active(account_id):
        return {}
    settings = get_settings()
    db = _session_factory()()
    try:
        return evaluate_workspace_day(
            db,
            account_id,
            OmniCoreClient(settings),
            day=date.fromisoformat(day),
            production=settings.is_production,
        )
    finally:
        db.close()


@celery_app.task(name="omni_ai.ai_evaluation_nightly")  # type: ignore[untyped-decorator]
def ai_evaluation_nightly() -> int:
    """Every night (beat): one evaluation task per workspace with an AI provider."""
    db = _session_factory()()
    try:
        accounts = workspaces_to_evaluate(db)
    finally:
        db.close()
    day = previous_day().isoformat()
    for account_id in accounts:
        ai_evaluation_workspace.delay(account_id, day)
    return len(accounts)


@celery_app.task(  # type: ignore[untyped-decorator]
    name="omni_ai.ai_scoring_workspace",
    soft_time_limit=SCORING_LIMIT_SECONDS,
    time_limit=SCORING_LIMIT_SECONDS + 60,
)
def ai_scoring_workspace(account_id: int, day: str, start: int = 0) -> dict[str, int]:
    settings = get_settings()
    db = _session_factory()()
    try:
        result = ai_scoring.score_day(
            db,
            account_id,
            OmniCoreClient(settings),
            day=date.fromisoformat(day),
            production=settings.is_production,
            start=start,
        )
    finally:
        db.close()
    if "next" in result:  # behind the jobs that wait
        ai_scoring_workspace.delay(account_id, day, result["next"])
    return result


@celery_app.task(name="omni_ai.ai_scoring_nightly")  # type: ignore[untyped-decorator]
def ai_scoring_nightly() -> int:
    """Every night (beat): one scoring task per workspace that turned AI Agent scoring on."""
    db = _session_factory()()
    try:
        accounts = ai_scoring.workspaces_to_score(db)
    finally:
        db.close()
    day = previous_day().isoformat()
    for account_id in accounts:
        ai_scoring_workspace.delay(account_id, day)
    return len(accounts)
