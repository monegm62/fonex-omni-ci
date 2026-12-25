"""Celery side of Mask personal data (wayfinder #28): the daily removal of expired vaults."""

from app.assist.drafts import purge_expired_drafts
from app.celery_app import celery_app
from app.config import get_settings
from app.db import _session_factory
from app.privacy.masking import purge_expired_vaults
from app.privacy.retention import purge_expired_answers
from app.secret_box import resolve_key


@celery_app.task(name="omni_ai.pii_vault_purge")  # type: ignore[untyped-decorator]
def pii_vault_purge() -> int:
    db = _session_factory()()
    try:
        key = resolve_key(production=get_settings().is_production)
        return purge_expired_vaults(db, key) + purge_expired_drafts(db, key)
    finally:
        db.close()


@celery_app.task(name="omni_ai.pii_answer_purge")  # type: ignore[untyped-decorator]
def pii_answer_purge() -> int:
    db = _session_factory()()
    try:
        return purge_expired_answers(db)
    finally:
        db.close()
