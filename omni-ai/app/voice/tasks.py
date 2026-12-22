"""Celery side of voice-note transcription (Phase 7 voice add-on): one task per note on its
own queue ``omni_ai_voice``, so a slow local model never holds up the other omni-ai jobs.
Run its worker with ``celery -A app.celery_app worker -Q omni_ai_voice --concurrency 1``
(one note at a time: the local model uses every core it is given)."""

import logging
from typing import Any

from celery.exceptions import SoftTimeLimitExceeded

from app.celery_app import celery_app
from app.config import get_settings
from app.core_client import OmniCoreClient
from app.db import _session_factory
from app.secret_box import resolve_key
from app.voice.service import (
    DeliveryRetry,
    Retry,
    ServerEngines,
    VoiceNote,
    give_up,
    transcribe_voice_note,
)

QUEUE = "omni_ai_voice"
# Two retries (owner decision): 30 s, then 2 min.
RETRY_COUNTDOWNS = (30, 120)
# A finished transcript omni-core did not take is offered again, up to this many retries in all.
DELIVERY_RETRIES = 5
# A 30-minute note on a slow CPU is the worst case the limits allow.
SOFT_LIMIT_SECONDS = 30 * 60
HARD_LIMIT_SECONDS = SOFT_LIMIT_SECONDS + 60

log = logging.getLogger(__name__)


class _HideVoiceUrls(logging.Filter):
    """httpx logs every request's URL at INFO; the voice-note ones stay out of the logs."""

    def filter(self, record: logging.LogRecord) -> bool:
        return "/voice_notes/" not in record.getMessage()


logging.getLogger("httpx").addFilter(_HideVoiceUrls())


@celery_app.task(  # type: ignore[untyped-decorator]
    bind=True,
    name="omni_ai.transcribe_voice_note",
    max_retries=len(RETRY_COUNTDOWNS),
    acks_late=True,
    ignore_result=True,
    soft_time_limit=SOFT_LIMIT_SECONDS,
    time_limit=HARD_LIMIT_SECONDS,
)
def transcribe_voice_note_task(
    self: Any, account_id: int, message_id: int, attachment_id: int | None
) -> dict[str, Any]:
    """Returns the status only: Celery logs what a task returns, and the text is private."""
    settings = get_settings()
    db = _session_factory()()
    retries = int(self.request.retries or 0)
    core = OmniCoreClient(settings)
    note = VoiceNote(account_id=account_id, message_id=message_id, attachment_id=attachment_id)
    try:
        report = transcribe_voice_note(
            db,
            core,
            note,
            kit=ServerEngines(settings, resolve_key(production=settings.is_production)),
            final_attempt=retries >= self.max_retries,
            task_id=self.request.id or "",
            final_delivery=retries >= DELIVERY_RETRIES,
        )
        return {"status": report["status"]}
    except Retry as exc:
        countdown = RETRY_COUNTDOWNS[min(retries, len(RETRY_COUNTDOWNS) - 1)]
        limit = DELIVERY_RETRIES if isinstance(exc, DeliveryRetry) else self.max_retries
        raise self.retry(exc=exc, countdown=countdown, max_retries=limit) from exc
    except Exception as exc:  # noqa: BLE001 - no traceback: a message could quote the note
        reason = "timed_out" if isinstance(exc, SoftTimeLimitExceeded) else "engine_error"
        log.error("voice note %s: transcription stopped: %s", message_id, type(exc).__name__)
        db.rollback()
        give_up(db, core, note, reason)
        return {"status": "failed"}
    finally:
        db.close()


def enqueue(account_id: int, message_id: int, attachment_id: int | None) -> None:
    transcribe_voice_note_task.apply_async(
        args=[account_id, message_id, attachment_id], queue=QUEUE
    )
