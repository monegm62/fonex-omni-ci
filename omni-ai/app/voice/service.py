"""One voice note's transcription (Phase 7 voice add-on, wayfinder #27).

Order: the workspace switch (nothing is downloaded unless omni-core says it is On) → a claim on
the note (one job per note) → the audio from omni-core → its length → the engine choice → the
engine → the report back to omni-core (``PUT /voice_notes/{message_id}/transcript``). A ``Retry``
is raised only for errors that may pass (omni-core or the engine unreachable or busy); the Celery
task retries it twice and the last attempt reports ``failed`` instead. A retry after a failed
report resends the stored (encrypted) result and does not transcribe again.

Engine choice (owner rules):
- Mask personal data On + a cloud engine: the audio never leaves the server (audio cannot be
  masked); the local engine runs instead when installed, otherwise ``privacy_blocked``.
- The cloud also falls back to local when it has no key, when the note's length is unknown
  (the minutes cannot be counted) or when the note would pass the monthly cloud-minutes cap.
- Every fallback is recorded (``voice_transcriptions.fallback`` and in the report).
"""

import json
import logging
import math
from dataclasses import dataclass
from typing import Any, Protocol
from urllib.parse import urlsplit

from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app import net
from app.config import Settings, get_settings
from app.core_client import CoreUnavailable, OmniCoreClient
from app.models import OwnerCostLimit, TranscriptionSettings, VoiceTranscription
from app.runtime.channel import month_spent_microcents
from app.runtime.costs import to_cents
from app.secret_box import SecretBoxError, decrypt_string, encrypt_string, resolve_key
from app.voice.cohere_nano import CohereNanoEngine, cohere_nano_engine_available
from app.voice.duration import probe_seconds
from app.voice.engines import (
    EngineError,
    EngineRejected,
    EngineTimedOut,
    EngineUnavailable,
    LocalWhisperEngine,
    NoteTooLong,
    OpenAITranscriptionEngine,
    TranscriptionEngine,
    local_engine_available,
)
from app.voice.midad import MidadEngine, midad_engine_available
from app.voice.settings import CLOUD_ENGINES, cloud_seconds_this_month, settings_for
from app.workspace_switches import fetch_workspace_switches

log = logging.getLogger(__name__)

# OpenAI's upload limit; also bounds what a worker holds in memory.
MAX_AUDIO_BYTES = 25 * 1024 * 1024
# omni-core and the AI runtime cap a message at this many characters.
MAX_TEXT_CHARS = 20_000
EXTENSIONS = {
    "audio/ogg": "ogg",
    "audio/opus": "ogg",
    "audio/mpeg": "mp3",
    "audio/mp3": "mp3",
    "audio/mp4": "m4a",
    "audio/aac": "m4a",
    "audio/x-m4a": "m4a",
    "audio/amr": "amr",
    "audio/wav": "wav",
    "audio/x-wav": "wav",
    "audio/webm": "webm",
}


class Retry(Exception):
    """A step failed in a way that may pass; the task tries again later."""


class DeliveryRetry(Retry):
    """The transcript is ready and omni-core did not take it; delivery has its own attempts."""


@dataclass(frozen=True)
class VoiceNote:
    account_id: int
    message_id: int
    attachment_id: int | None


@dataclass(frozen=True)
class EngineChoice:
    engine: str | None
    fallback: str | None = None
    reason: str | None = None


class EngineKit(Protocol):
    def local_available(self) -> bool: ...

    def build(self, name: str, row: TranscriptionSettings) -> TranscriptionEngine: ...


class ServerEngines:
    """The real engines: local faster-whisper with the server's model settings, OpenAI with the
    workspace's decrypted key."""

    def __init__(self, settings: Settings, key: bytes) -> None:
        self._settings = settings
        self._key = key

    def local_available(self) -> bool:
        return local_engine_available()

    def midad_available(self) -> bool:
        return midad_engine_available()

    def cohere_nano_available(self) -> bool:
        return cohere_nano_engine_available()

    def build(self, name: str, row: TranscriptionSettings) -> TranscriptionEngine:
        if name == "openai":
            api_key = ""
            if row.cloud_api_key_enc:
                try:
                    api_key = decrypt_string(row.cloud_api_key_enc, self._key)
                except SecretBoxError as exc:
                    raise EngineRejected("the stored transcription key cannot be read") from exc
            return OpenAITranscriptionEngine(
                api_key,
                model=row.cloud_model,
                base_url=row.cloud_base_url,
                production=self._settings.is_production,
            )
        s = self._settings
        if name == "cohere_nano":
            return CohereNanoEngine(cpu_threads=s.omni_ai_whisper_cpu_threads)
        if name == "midad":
            return MidadEngine(cpu_threads=s.omni_ai_whisper_cpu_threads)
        return LocalWhisperEngine(
            model_name=s.omni_ai_whisper_model,
            compute_type=s.omni_ai_whisper_compute_type,
            device=s.omni_ai_whisper_device,
            cpu_threads=s.omni_ai_whisper_cpu_threads,
        )


def choose_engine(
    row: TranscriptionSettings,
    *,
    mask_on: bool,
    mask_cards: bool,
    seconds: float | None,
    cloud_seconds_used: int,
    local_available: bool,
    midad_available: bool = False,
    cohere_nano_available: bool = False,
    owner_cap_reached: bool = False,
) -> EngineChoice:
    if row.engine in CLOUD_ENGINES:
        blocked = _cloud_blocked(row, mask_on, mask_cards, seconds, cloud_seconds_used)
        if blocked is None and owner_cap_reached:
            blocked = ("cloud_cap", "cloud_cap_reached")
        if blocked is None:
            return EngineChoice(row.engine)
        fallback, reason = blocked
        if cohere_nano_available:
            return EngineChoice("cohere_nano", fallback)
        if local_available:
            return EngineChoice("local", fallback)
        if midad_available:
            return EngineChoice("midad", fallback)
        return EngineChoice(None, fallback, reason)
    if row.engine == "cohere_nano":
        if cohere_nano_available:
            return EngineChoice("cohere_nano")
        if row.id is None and local_available:
            return EngineChoice("local")
        return EngineChoice(None, None, "engine_unavailable")
    if row.engine == "midad":
        return (
            EngineChoice("midad")
            if midad_available
            else EngineChoice(None, None, "engine_unavailable")
        )
    return (
        EngineChoice("local") if local_available else EngineChoice(None, None, "engine_unavailable")
    )


def _owner_cap_reached(db: Session, account_id: int) -> bool:
    """The installation owner's monthly AI cost limit is spent: no cloud engine then."""
    cap = db.scalar(
        select(OwnerCostLimit.monthly_cost_cap_cents).where(OwnerCostLimit.account_id == account_id)
    )
    return cap is not None and cap > 0 and to_cents(month_spent_microcents(db, account_id)) >= cap


def _cloud_blocked(
    row: TranscriptionSettings, mask_on: bool, mask_cards: bool, seconds: float | None, used: int
) -> tuple[str, str] | None:
    # A server of our own network, listed by the server's owner: the audio does not leave.
    if row.cloud_base_url and net.allowed_internal(urlsplit(row.cloud_base_url).hostname):
        return None
    if mask_on:
        return ("mask_personal_data", "privacy_blocked")
    if mask_cards:  # a card number can be spoken, and audio cannot be masked (owner, 2026-12-22)
        return ("mask_card_numbers", "privacy_blocked")
    if not row.cloud_api_key_enc and not (row.cloud_base_url or "").strip():
        return ("no_cloud_key", "engine_unavailable")
    if seconds is None:
        return ("unknown_length", "unknown_length")
    cap = row.monthly_cloud_minutes_cap * 60
    if cap > 0 and used + math.ceil(seconds) > cap:
        return ("cloud_cap", "cloud_cap_reached")
    return None


def transcribe_voice_note(
    db: Session,
    core: OmniCoreClient,
    note: VoiceNote,
    *,
    kit: EngineKit,
    final_attempt: bool,
    task_id: str = "",
    final_delivery: bool | None = None,
) -> dict[str, Any]:
    """Transcribes ``note`` and reports the result to omni-core; returns the report
    (``{"status": "duplicate"}`` when another job has, or had, the note)."""
    final_delivery = final_attempt if final_delivery is None else final_delivery
    record = _record(db, note)
    if record is not None:
        if record.task_id != task_id or (record.outcome != "pending" and not record.result_enc):
            return {"status": "duplicate"}
        if record.result_enc:
            return _deliver(db, core, note, record, final_delivery)
    try:
        switches = fetch_workspace_switches(core, account_id=note.account_id)
    except CoreUnavailable as exc:
        # Unknown counts as Off: ask again, and download nothing meanwhile.
        if not final_attempt:
            raise Retry(str(exc)) from exc
        return _report(core, note, _failed("engine_error"), final_attempt)
    if not switches.voice_note_transcription:
        return _report(core, note, _failed("disabled"), final_attempt)
    if record is None and not _claim(db, note, task_id):
        return {"status": "duplicate"}
    row = settings_for(db, note.account_id)
    try:
        audio, content_type = _download(core, note)
    except _Final as final:
        return _finish(db, core, note, _failed(final.reason), final_delivery, engine=None)
    except Retry:
        if not final_attempt:
            raise
        return _finish(db, core, note, _failed("engine_error"), final_delivery, engine=None)

    seconds = probe_seconds(audio)
    if seconds is not None and seconds > row.max_note_seconds:
        return _finish(db, core, note, _failed("too_long"), final_delivery, engine=None)
    midad_avail_fn = getattr(kit, "midad_available", None)
    cohere_avail_fn = getattr(kit, "cohere_nano_available", None)
    choice = choose_engine(
        row,
        mask_on=switches.mask_personal_data,
        mask_cards=switches.mask_card_numbers,
        seconds=seconds,
        cloud_seconds_used=cloud_seconds_this_month(db, note.account_id),
        local_available=kit.local_available(),
        midad_available=bool(midad_avail_fn()) if callable(midad_avail_fn) else False,
        cohere_nano_available=bool(cohere_avail_fn()) if callable(cohere_avail_fn) else False,
        owner_cap_reached=_owner_cap_reached(db, note.account_id),
    )
    db.commit()  # no database transaction stays open while the engine runs
    if choice.engine is None:
        result = _failed(choice.reason or "engine_unavailable", fallback=choice.fallback)
        return _finish(db, core, note, result, final_delivery, engine=None)
    return _run_engine(
        db,
        core,
        note,
        row,
        kit,
        choice,
        audio,
        content_type,
        seconds,
        final_attempt,
        final_delivery,
    )


def _run_engine(
    db: Session,
    core: OmniCoreClient,
    note: VoiceNote,
    row: TranscriptionSettings,
    kit: EngineKit,
    choice: EngineChoice,
    audio: bytes,
    content_type: str,
    seconds: float | None,
    final_attempt: bool,
    final_delivery: bool,
) -> dict[str, Any]:
    name = choice.engine or "local"
    extension = EXTENSIONS.get(content_type, "ogg")
    try:
        engine = kit.build(name, row)
        transcript = engine.transcribe(
            audio,
            filename=f"voice-note-{note.message_id}.{extension}",
            content_type=content_type,
            max_seconds=row.max_note_seconds,
        )
    except NoteTooLong:
        result = _failed("too_long", fallback=choice.fallback)
        return _finish(db, core, note, result, final_delivery, engine=name)
    except EngineTimedOut as exc:
        log.warning("voice note %s: engine %s timed out: %s", note.message_id, name, exc)
        result = _failed("timed_out", fallback=choice.fallback)
        return _finish(db, core, note, result, final_delivery, engine=name)
    except EngineRejected as exc:
        log.warning("voice note %s: engine %s refused it: %s", note.message_id, name, exc)
        result = _failed("engine_rejected", fallback=choice.fallback)
        return _finish(db, core, note, result, final_delivery, engine=name)
    except EngineUnavailable as exc:
        log.warning("voice note %s: engine %s unavailable: %s", note.message_id, name, exc)
        # H1: If Cohere Nano is installed but fails to start for a workspace that never chose
        # an engine (row.id is None), fall back to Whisper instead of failing the voice note.
        if name == "cohere_nano" and row.id is None and kit.local_available():
            fallback_choice = EngineChoice("local", choice.fallback or "cohere_nano_unavailable")
            return _run_engine(
                db,
                core,
                note,
                row,
                kit,
                fallback_choice,
                audio,
                content_type,
                seconds,
                final_attempt,
                final_delivery,
            )
        if not final_attempt:
            raise Retry(str(exc)) from exc
        result = _failed("engine_unavailable", fallback=choice.fallback)
        return _finish(db, core, note, result, final_delivery, engine=name)
    except EngineError as exc:
        log.warning("voice note %s: engine %s failed: %s", note.message_id, name, exc)
        if not final_attempt:
            raise Retry(str(exc)) from exc
        result = _failed("engine_error", fallback=choice.fallback)
        return _finish(db, core, note, result, final_delivery, engine=name)

    measured = transcript.seconds if transcript.seconds is not None else seconds
    duration = math.ceil(measured) if measured is not None else None
    text = transcript.text.strip()[:MAX_TEXT_CHARS]
    if not text:
        result = _failed("no_speech", fallback=choice.fallback, duration=duration)
    else:
        result = {
            "status": "done",
            "text": text,
            "reason": None,
            "fallback": choice.fallback,
            "duration_seconds": duration,
        }
    return _finish(db, core, note, result, final_delivery, engine=name)


class _Final(Exception):
    def __init__(self, reason: str) -> None:
        super().__init__(reason)
        self.reason = reason


def _download(core: OmniCoreClient, note: VoiceNote) -> tuple[bytes, str]:
    try:
        response = core.get(
            f"/voice_notes/{note.message_id}/audio", account_id=note.account_id, timeout=30.0
        )
    except CoreUnavailable as exc:
        raise Retry(str(exc)) from exc
    if response.status_code == 413:
        raise _Final("too_large")
    if response.status_code != 200:
        # 404 also while the blob is still being uploaded after the message was saved.
        raise Retry(f"omni-core answered {response.status_code} for the audio")
    if len(response.content) > MAX_AUDIO_BYTES:
        raise _Final("too_large")
    content_type = response.headers.get("content-type", "audio/ogg").split(";")[0].strip()
    return response.content, content_type.lower()


def _failed(
    reason: str, *, fallback: str | None = None, duration: int | None = None
) -> dict[str, Any]:
    return {
        "status": "failed",
        "text": None,
        "reason": reason,
        "fallback": fallback,
        "duration_seconds": duration,
    }


def _finish(
    db: Session,
    core: OmniCoreClient,
    note: VoiceNote,
    result: dict[str, Any],
    final_delivery: bool,
    *,
    engine: str | None,
) -> dict[str, Any]:
    record = _record(db, note)
    assert record is not None  # claimed before the download
    record.engine = engine
    record.fallback = result["fallback"]
    record.outcome = result["status"]
    record.reason = result["reason"]
    record.seconds = result["duration_seconds"] or 0
    body = _body(note, {**result, "engine": engine})
    record.result_enc = encrypt_string(json.dumps(body), _secret_key())
    db.commit()
    return _deliver(db, core, note, record, final_delivery)


def give_up(db: Session, core: OmniCoreClient, note: VoiceNote, reason: str) -> None:
    """Last resort after an unexpected error: the note is reported failed, not left pending."""
    record = _record(db, note)
    if record is not None:
        if record.outcome != "pending":
            return
        record.outcome, record.reason = "failed", reason
        db.commit()
    _report(core, note, _failed(reason), final_attempt=True)


def _record(db: Session, note: VoiceNote) -> VoiceTranscription | None:
    return db.scalar(
        select(VoiceTranscription).where(
            VoiceTranscription.account_id == note.account_id,
            VoiceTranscription.message_id == note.message_id,
        )
    )


def _claim(db: Session, note: VoiceNote, task_id: str) -> bool:
    """Takes the note for this job; False when another job took it first."""
    db.add(
        VoiceTranscription(
            account_id=note.account_id,
            message_id=note.message_id,
            task_id=task_id,
            outcome="pending",
        )
    )
    try:
        db.commit()
    except IntegrityError:
        db.rollback()
        return False
    return True


def _secret_key() -> bytes:
    return resolve_key(production=get_settings().is_production)


def _deliver(
    db: Session,
    core: OmniCoreClient,
    note: VoiceNote,
    record: VoiceTranscription,
    final_attempt: bool,
) -> dict[str, Any]:
    body: dict[str, Any] = json.loads(decrypt_string(record.result_enc or "", _secret_key()))
    try:
        _send(core, note, body, final_attempt)
    except Retry as exc:
        raise DeliveryRetry(str(exc)) from exc
    record.result_enc = None
    db.commit()
    return body


def _report(
    core: OmniCoreClient, note: VoiceNote, result: dict[str, Any], final_attempt: bool
) -> dict[str, Any]:
    body = _body(note, result)
    _send(core, note, body, final_attempt)
    return body


def _body(note: VoiceNote, result: dict[str, Any]) -> dict[str, Any]:
    # ``transcript_text``: omni-core filters this parameter name out of its request log.
    return {
        "status": result["status"],
        "transcript_text": result.get("text"),
        "reason": result.get("reason"),
        "engine": result.get("engine"),
        "fallback": result.get("fallback"),
        "duration_seconds": result.get("duration_seconds"),
        "attachment_id": note.attachment_id,
    }


def _send(core: OmniCoreClient, note: VoiceNote, body: dict[str, Any], final_attempt: bool) -> None:
    try:
        response = core.put(
            f"/voice_notes/{note.message_id}/transcript", account_id=note.account_id, body=body
        )
        status = response.status_code
    except CoreUnavailable:
        status = 503
    # 404 / 409 / 422: the message is gone or no longer waits for a transcript; nothing to retry.
    if status >= 500 and not final_attempt:
        raise Retry(f"omni-core answered {status} for the transcript")
    if status >= 300:
        log.warning("voice note %s: omni-core answered %s to the report", note.message_id, status)
