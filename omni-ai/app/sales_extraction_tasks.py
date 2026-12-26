"""Celery side of the nightly Sales extraction (Phase 7 S7): the 01:00 UTC fan-out and one task
per workspace (``app.sales_extraction``)."""

from datetime import date

from app import company_state
from app.celery_app import celery_app
from app.config import get_settings
from app.core_client import OmniCoreClient
from app.db import _session_factory
from app.sales_extraction import extract_workspace, previous_day, workspaces_to_extract

# One workspace's night: up to the conversation cap, each model call bounded to 30 s.
SOFT_LIMIT_SECONDS = 3 * 3600
HARD_LIMIT_SECONDS = SOFT_LIMIT_SECONDS + 60


@celery_app.task(  # type: ignore[untyped-decorator]
    name="omni_ai.sales_extraction_workspace",
    soft_time_limit=SOFT_LIMIT_SECONDS,
    time_limit=HARD_LIMIT_SECONDS,
)
def sales_extraction_workspace(account_id: int, day: str) -> dict[str, int]:
    if not company_state.company_active(account_id):
        return {}
    settings = get_settings()
    db = _session_factory()()
    try:
        return extract_workspace(
            db,
            account_id,
            OmniCoreClient(settings),
            production=settings.is_production,
            day=date.fromisoformat(day),
            cost_cap_cents=settings.omni_ai_extraction_cost_cap_cents,
            max_conversations=settings.omni_ai_extraction_max_conversations,
        )
    finally:
        db.close()


@celery_app.task(name="omni_ai.sales_extraction_nightly")  # type: ignore[untyped-decorator]
def sales_extraction_nightly() -> int:
    """Every night (beat): one extraction task per workspace with an AI provider."""
    db = _session_factory()()
    try:
        accounts = workspaces_to_extract(db)
    finally:
        db.close()
    day = previous_day().isoformat()
    for account_id in accounts:
        sales_extraction_workspace.delay(account_id, day)
    return len(accounts)
