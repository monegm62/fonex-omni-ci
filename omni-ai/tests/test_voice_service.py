"""One voice note's transcription (Phase 7 voice add-on, wayfinder #27): the switch, the engine
choice (mask, cap, local availability), the length limit, retries and the report to omni-core."""

from datetime import UTC, datetime
from typing import Any

import httpx
import pytest
from channel_support import CORE, SECRET, Core
from sqlalchemy import select
from sqlalchemy.orm import Session
from voice_support import ogg_opus

from app.config import Settings
from app.core_client import OmniCoreClient
from app.models import TranscriptionSettings, VoiceTranscription
from app.voice.engines import EngineError, EngineRejected, NoteTooLong, Transcript
from app.voice.service import Retry, VoiceNote, transcribe_voice_note


class FakeEngine:
    def __init__(self, name: str, result: Any) -> None:
        self.name = name
        self.result = result
        self.calls: list[dict[str, Any]] = []

    def transcribe(
        self, audio: bytes, *, filename: str, content_type: str, max_seconds: int
    ) -> Transcript:
        self.calls.append({"audio": audio, "filename": filename, "max_seconds": max_seconds})
        if isinstance(self.result, Exception):
            raise self.result
        return self.result


class Kit:
    def __init__(self, *, local: bool = True, result: Any = None) -> None:
        self.local = local
        default = Transcript(text="عايز أرجّع الأوردر", seconds=12.0, language="ar")
        self.engines = {
            "local": FakeEngine("local", default if result is None else result),
            "openai": FakeEngine("openai", default if result is None else result),
        }

    def local_available(self) -> bool:
        return self.local

    def build(self, name: str, row: TranscriptionSettings) -> FakeEngine:
        return self.engines[name]


def switches(voice: bool = True, mask: bool = False, cards: bool = False) -> Any:
    return lambda body: httpx.Response(
        200,
        json={
            "agent_assist_enabled": False,
            "voice_note_transcription_enabled": voice,
            "mask_personal_data_enabled": mask,
            "mask_card_numbers_enabled": cards,
        },
    )


def audio(data: bytes, content_type: str = "audio/ogg") -> Any:
    return lambda body: httpx.Response(200, content=data, headers={"content-type": content_type})


@pytest.fixture()
def omni_core(core: Core) -> Core:
    core.answers["workspace-switches"] = switches()
    core.answers["audio"] = audio(ogg_opus(12.0))
    core.answers["transcript"] = lambda body: httpx.Response(200, json={"ok": True})
    return core


def client_for(core: Core) -> OmniCoreClient:
    settings = Settings(omni_service_token_secret=SECRET, omni_core_url=CORE)
    return OmniCoreClient(settings, httpx.Client(transport=httpx.MockTransport(core.handler)))


NOTE = VoiceNote(account_id=1, message_id=501, attachment_id=77)


def run(db: Session, core: Core, kit: Kit, *, final: bool = False) -> dict[str, Any]:
    return transcribe_voice_note(db, client_for(core), NOTE, kit=kit, final_attempt=final)


def reported(core: Core) -> dict[str, Any]:
    puts = [body for path, body, _ in core.calls if path.endswith("/transcript")]
    assert len(puts) == 1, core.paths()
    return puts[0]


def use_openai(db: Session, *, cap: int = 300, key: str | None = "v1:stored") -> None:
    db.add(
        TranscriptionSettings(
            account_id=1,
            engine="openai",
            cloud_model="gpt-4o-transcribe",
            cloud_api_key_enc=key,
            max_note_seconds=300,
            monthly_cloud_minutes_cap=cap,
        )
    )
    db.commit()


def records(db: Session) -> list[VoiceTranscription]:
    return list(db.scalars(select(VoiceTranscription)))


def test_local_transcript_is_reported_done(db: Session, omni_core: Core) -> None:
    kit = Kit()
    run(db, omni_core, kit)
    assert reported(omni_core) == {
        "status": "done",
        "transcript_text": "عايز أرجّع الأوردر",
        "reason": None,
        "engine": "local",
        "fallback": None,
        "duration_seconds": 12,
        "attachment_id": 77,
    }
    call = kit.engines["local"].calls[0]
    assert call["filename"] == "voice-note-501.ogg" and call["max_seconds"] == 300
    assert omni_core.switch_reads == 1
    assert omni_core.paths()[0] == "/api/omni/internal/v1/voice_notes/501/audio"
    row = records(db)[0]
    assert (row.engine, row.outcome, row.seconds, row.message_id) == ("local", "done", 12, 501)


def test_switch_off_transcribes_nothing(db: Session, omni_core: Core) -> None:
    omni_core.answers["workspace-switches"] = switches(voice=False)
    kit = Kit()
    run(db, omni_core, kit)
    assert reported(omni_core)["status"] == "failed"
    assert reported(omni_core)["reason"] == "disabled"
    assert kit.engines["local"].calls == []
    assert not any(p.endswith("/audio") for p in omni_core.paths())


def test_core_down_counts_as_off_and_retries_the_report(db: Session, omni_core: Core) -> None:
    omni_core.answers["workspace-switches"] = lambda body: httpx.Response(503)
    omni_core.answers["transcript"] = lambda body: httpx.Response(503)
    kit = Kit()
    with pytest.raises(Retry):
        run(db, omni_core, kit)
    assert kit.engines["local"].calls == []


def test_cloud_engine_used_when_chosen(db: Session, omni_core: Core) -> None:
    use_openai(db)
    kit = Kit()
    run(db, omni_core, kit)
    assert reported(omni_core)["engine"] == "openai"
    assert kit.engines["openai"].calls and not kit.engines["local"].calls
    assert records(db)[0].engine == "openai"


def test_mask_on_never_sends_audio_to_the_cloud(db: Session, omni_core: Core) -> None:
    use_openai(db)
    omni_core.answers["workspace-switches"] = switches(mask=True)
    kit = Kit()
    run(db, omni_core, kit)
    body = reported(omni_core)
    assert (body["status"], body["engine"], body["fallback"]) == (
        "done",
        "local",
        "mask_personal_data",
    )
    assert kit.engines["openai"].calls == []
    assert records(db)[0].fallback == "mask_personal_data"


def test_mask_on_without_a_local_engine_skips_with_a_reason(db: Session, omni_core: Core) -> None:
    use_openai(db)
    omni_core.answers["workspace-switches"] = switches(mask=True)
    kit = Kit(local=False)
    run(db, omni_core, kit)
    body = reported(omni_core)
    assert (body["status"], body["reason"], body["fallback"]) == (
        "failed",
        "privacy_blocked",
        "mask_personal_data",
    )
    assert kit.engines["openai"].calls == []


@pytest.mark.parametrize("local", [True, False])
def test_card_masking_alone_never_sends_audio_to_the_cloud(
    db: Session, omni_core: Core, local: bool
) -> None:
    """A customer can say a card number aloud, and audio cannot be masked."""
    use_openai(db)
    omni_core.answers["workspace-switches"] = switches(mask=False, cards=True)
    kit = Kit(local=local)
    run(db, omni_core, kit)
    body = reported(omni_core)
    assert body["fallback"] == "mask_card_numbers"
    if local:
        assert (body["status"], body["engine"]) == ("done", "local")
    else:
        assert (body["status"], body["reason"]) == ("failed", "privacy_blocked")
    assert kit.engines["openai"].calls == []


def test_monthly_cloud_cap_falls_back_to_local(db: Session, omni_core: Core) -> None:
    use_openai(db, cap=1)
    db.add(
        VoiceTranscription(
            account_id=1,
            message_id=1,
            engine="openai",
            outcome="done",
            seconds=55,
            created_at=datetime.now(UTC),
        )
    )
    db.commit()
    kit = Kit()
    run(db, omni_core, kit)
    assert (reported(omni_core)["engine"], reported(omni_core)["fallback"]) == (
        "local",
        "cloud_cap",
    )


def test_cloud_cap_without_local_fails_with_a_reason(db: Session, omni_core: Core) -> None:
    use_openai(db, cap=0 + 1)
    db.add(
        VoiceTranscription(account_id=1, message_id=1, engine="openai", outcome="done", seconds=60)
    )
    db.commit()
    run(db, omni_core, Kit(local=False))
    assert reported(omni_core)["reason"] == "cloud_cap_reached"


def test_cap_zero_means_no_cap(db: Session, omni_core: Core) -> None:
    use_openai(db, cap=0)
    db.add(
        VoiceTranscription(
            account_id=1, message_id=1, engine="openai", outcome="done", seconds=10**6
        )
    )
    db.commit()
    run(db, omni_core, Kit())
    assert reported(omni_core)["engine"] == "openai"


def test_other_workspaces_do_not_count_toward_the_cap(db: Session, omni_core: Core) -> None:
    use_openai(db, cap=1)
    db.add(
        VoiceTranscription(account_id=2, message_id=1, engine="openai", outcome="done", seconds=60)
    )
    db.commit()
    run(db, omni_core, Kit())
    assert reported(omni_core)["engine"] == "openai"


def test_cloud_without_a_key_falls_back_to_local(db: Session, omni_core: Core) -> None:
    use_openai(db, key=None)
    run(db, omni_core, Kit())
    assert (reported(omni_core)["engine"], reported(omni_core)["fallback"]) == (
        "local",
        "no_cloud_key",
    )


def test_unknown_length_never_goes_to_the_cloud(
    db: Session, omni_core: Core, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setitem(__import__("sys").modules, "av", None)
    use_openai(db)
    omni_core.answers["audio"] = audio(b"ID3 mp3 bytes", "audio/mpeg")
    kit = Kit(local=False)
    run(db, omni_core, kit)
    assert reported(omni_core)["reason"] == "unknown_length"
    assert kit.engines["openai"].calls == []


def test_no_engine_installed_fails_with_a_reason(db: Session, omni_core: Core) -> None:
    run(db, omni_core, Kit(local=False))
    assert reported(omni_core)["reason"] == "engine_unavailable"


def test_note_over_the_limit_is_refused_before_any_engine(db: Session, omni_core: Core) -> None:
    omni_core.answers["audio"] = audio(ogg_opus(301.0))
    kit = Kit()
    run(db, omni_core, kit)
    assert (reported(omni_core)["status"], reported(omni_core)["reason"]) == ("failed", "too_long")
    assert kit.engines["local"].calls == []


def test_engine_measured_length_over_the_limit(db: Session, omni_core: Core) -> None:
    omni_core.answers["audio"] = audio(b"\x00mp4 bytes", "audio/mp4")
    kit = Kit(result=NoteTooLong("too long"))
    run(db, omni_core, kit)
    assert reported(omni_core)["reason"] == "too_long"
    assert kit.engines["local"].calls[0]["filename"] == "voice-note-501.m4a"


def test_file_over_25_mb_is_refused(db: Session, omni_core: Core) -> None:
    omni_core.answers["audio"] = audio(b"\x00" * (25 * 1024 * 1024 + 1), "audio/mpeg")
    run(db, omni_core, Kit())
    assert reported(omni_core)["reason"] == "too_large"


def test_core_refusing_a_large_file_is_too_large(db: Session, omni_core: Core) -> None:
    omni_core.answers["audio"] = lambda body: httpx.Response(413)
    run(db, omni_core, Kit())
    assert reported(omni_core)["reason"] == "too_large"


def test_silence_is_reported_as_no_speech(db: Session, omni_core: Core) -> None:
    run(db, omni_core, Kit(result=Transcript(text="  ", seconds=3.0)))
    assert reported(omni_core)["reason"] == "no_speech"


def test_engine_refusal_is_final(db: Session, omni_core: Core) -> None:
    use_openai(db)
    run(db, omni_core, Kit(result=EngineRejected("401")))
    assert reported(omni_core)["reason"] == "engine_rejected"


def test_transient_engine_error_is_retried(db: Session, omni_core: Core) -> None:
    with pytest.raises(Retry):
        run(db, omni_core, Kit(result=EngineError("busy")))
    assert not any(p.endswith("/transcript") for p in omni_core.paths())


def test_last_attempt_reports_the_engine_error(db: Session, omni_core: Core) -> None:
    run(db, omni_core, Kit(result=EngineError("busy")), final=True)
    assert reported(omni_core)["reason"] == "engine_error"


@pytest.mark.parametrize("code", [404, 500])
def test_audio_not_ready_is_retried(db: Session, omni_core: Core, code: int) -> None:
    omni_core.answers["audio"] = lambda body: httpx.Response(code)
    with pytest.raises(Retry):
        run(db, omni_core, Kit())


def test_audio_missing_on_the_last_attempt_is_reported(db: Session, omni_core: Core) -> None:
    omni_core.answers["audio"] = lambda body: httpx.Response(404)
    run(db, omni_core, Kit(), final=True)
    assert reported(omni_core)["reason"] == "engine_error"


def test_report_failure_is_retried_but_not_on_the_last_attempt(
    db: Session, omni_core: Core
) -> None:
    omni_core.answers["transcript"] = lambda body: httpx.Response(500)
    with pytest.raises(Retry):
        run(db, omni_core, Kit())
    result = run(db, omni_core, Kit(), final=True)
    assert result["status"] == "done"


def test_message_gone_from_core_is_not_retried(db: Session, omni_core: Core) -> None:
    omni_core.answers["transcript"] = lambda body: httpx.Response(404)
    assert run(db, omni_core, Kit())["status"] == "done"


def test_long_text_is_cut_to_the_message_limit(db: Session, omni_core: Core) -> None:
    run(db, omni_core, Kit(result=Transcript(text="كلام " * 9000, seconds=290.0)))
    assert len(reported(omni_core)["transcript_text"]) == 20_000


def test_server_engines_build_openai_with_the_decrypted_key() -> None:
    from app.secret_box import encrypt_string, resolve_key
    from app.voice.engines import LocalWhisperEngine, OpenAITranscriptionEngine
    from app.voice.service import ServerEngines

    key = resolve_key()
    row = TranscriptionSettings(
        account_id=1,
        engine="openai",
        cloud_model="whisper-1",
        cloud_api_key_enc=encrypt_string("sk-abc-9999", key),
    )
    kit = ServerEngines(Settings(), key)
    engine = kit.build("openai", row)
    assert isinstance(engine, OpenAITranscriptionEngine)
    assert isinstance(kit.build("local", row), LocalWhisperEngine)
    assert kit.local_available() is False


def test_unreadable_stored_key_is_a_final_refusal(db: Session, omni_core: Core) -> None:
    from app.secret_box import resolve_key
    from app.voice.service import ServerEngines

    use_openai(db, key="v1:not-a-valid-ciphertext")
    kit = ServerEngines(Settings(), resolve_key())
    with pytest.raises(EngineRejected):
        kit.build("openai", db.scalars(select(TranscriptionSettings)).one())


def test_core_unreachable_for_audio_is_retried(db: Session, core: Core) -> None:
    core.answers["workspace-switches"] = switches()

    def broken(body: Any) -> httpx.Response:
        raise httpx.ConnectError("down")

    core.answers["audio"] = broken
    with pytest.raises(Retry):
        run(db, core, Kit())


def test_core_unreachable_for_the_report_on_the_last_attempt(db: Session, omni_core: Core) -> None:
    def broken(body: Any) -> httpx.Response:
        raise httpx.ConnectError("down")

    omni_core.answers["transcript"] = broken
    assert run(db, omni_core, Kit(), final=True)["status"] == "done"
