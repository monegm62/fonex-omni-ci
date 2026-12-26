"""Celery side of voice-note transcription (Phase 7 voice add-on): one task per note on its
own queue ``omni_ai_voice``, so a slow local model never holds up the other omni-ai jobs.
Run its worker with ``celery -A app.celery_app worker -Q omni_ai_voice --concurrency 1``
(one note at a time: the local model uses every core it is given; ``OMNI_VOICE_NOTE_WORKERS``
starts more).

Every company gets its turn (review finding B37): the more notes of a company already wait, the
further back its next one goes, so 20 notes of one sender never hold up another company's first."""

import contextlib
import logging
from typing import Any

import redis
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

# The broker's steps: 0 is taken first. (notes of the company that already wait, priority)
STEPS = ((3, 6), (1, 3), (0, 0))
WAITING_KEY = "omni_ai:voice_waiting"
WAITING_SECONDS = 3600  # a count that a lost worker left behind ends by itself

log = logging.getLogger(__name__)


class _HideVoiceUrls(logging.Filter):
    """httpx logs every request's URL at INFO; the voice-note ones stay out of the logs."""

    def filter(self, record: logging.LogRecord) -> bool:
        return "/voice_notes/" not in record.getMessage()


logging.getLogger("httpx").addFilter(_HideVoiceUrls())


def _redis() -> redis.Redis:
    return redis.Redis.from_url(
        get_settings().redis_url, socket_connect_timeout=0.5, socket_timeout=0.5
    )


def _join_queue(account_id: int) -> int:
    """Counts one more waiting note of the company; the priority it gets."""
    key = f"{WAITING_KEY}:{account_id}"
    try:
        with contextlib.closing(_redis()) as client:
            ahead = int(client.incr(key)) - 1
            # Only a new count gets an end: a busy company may not keep an old one alive for ever.
            client.expire(key, WAITING_SECONDS, nx=True)
    except redis.RedisError:
        return 0
    return next(priority for least, priority in STEPS if ahead >= least)


def _leave_queue(account_id: int) -> None:
    key = f"{WAITING_KEY}:{account_id}"
    with contextlib.suppress(redis.RedisError), contextlib.closing(_redis()) as client:
        if int(client.decr(key)) <= 0:
            client.delete(key)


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
        if retries == 0:  # a note that is tried again no longer counts as waiting
            _leave_queue(account_id)


def enqueue(account_id: int, message_id: int, attachment_id: int | None) -> None:
    transcribe_voice_note_task.apply_async(
        args=[account_id, message_id, attachment_id],
        queue=QUEUE,
        priority=_join_queue(account_id),
    )
