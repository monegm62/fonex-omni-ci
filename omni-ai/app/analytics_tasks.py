"""Celery side of AI analytics (Phase 7 S7 review): the daily purge of old question text."""

from app.analytics import purge_questions
from app.celery_app import celery_app
from app.config import get_settings
from app.db import _session_factory


@celery_app.task(name="omni_ai.ai_question_purge")  # type: ignore[untyped-decorator]
def ai_question_purge() -> int:
    """Clears ``ai_runs.question`` older than ``OMNI_AI_QUESTION_RETENTION_DAYS``."""
    db = _session_factory()()
    try:
        return purge_questions(db, days=get_settings().omni_ai_question_retention_days)
    finally:
        db.close()
