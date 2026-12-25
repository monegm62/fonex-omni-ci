"""A workspace's transcription settings and its cloud minutes this month."""

import math
from datetime import UTC, datetime

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.models import TranscriptionSettings, VoiceTranscription
from app.voice.engines import DEFAULT_CLOUD_MODEL

ENGINES = ("cohere_nano", "local", "midad", "openai")
DEFAULT_ENGINE = "cohere_nano"
CLOUD_ENGINES = frozenset({"openai"})
DEFAULT_MAX_NOTE_SECONDS = 300
DEFAULT_MONTHLY_CLOUD_MINUTES_CAP = 300


def settings_for(db: Session, account_id: int) -> TranscriptionSettings:
    """The stored row, or an unsaved one with the defaults (cohere_nano, 5 min, 300 min)."""
    row = db.scalar(
        select(TranscriptionSettings).where(TranscriptionSettings.account_id == account_id)
    )
    if row is not None:
        return row
    return TranscriptionSettings(
        account_id=account_id,
        engine=DEFAULT_ENGINE,
        cloud_model=DEFAULT_CLOUD_MODEL,
        max_note_seconds=DEFAULT_MAX_NOTE_SECONDS,
        monthly_cloud_minutes_cap=DEFAULT_MONTHLY_CLOUD_MINUTES_CAP,
    )


def month_start(now: datetime | None = None) -> datetime:
    current = now or datetime.now(UTC)
    return current.replace(day=1, hour=0, minute=0, second=0, microsecond=0)


def cloud_seconds_this_month(db: Session, account_id: int, now: datetime | None = None) -> int:
    total = db.scalar(
        select(func.coalesce(func.sum(VoiceTranscription.seconds), 0)).where(
            VoiceTranscription.account_id == account_id,
            VoiceTranscription.engine.in_(CLOUD_ENGINES),
            VoiceTranscription.created_at >= month_start(now),
        )
    )
    return int(total or 0)


def cloud_minutes_this_month(db: Session, account_id: int) -> int:
    return math.ceil(cloud_seconds_this_month(db, account_id) / 60)
