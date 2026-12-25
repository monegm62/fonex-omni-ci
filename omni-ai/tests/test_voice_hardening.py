"""Voice-note transcription under duplicates, retries and failures: a note is transcribed once,
its text never leaves the report to omni-core, and every failure ends in a reported state."""

import logging
import sys
import types
from typing import Any

import httpx
import pytest
from celery.exceptions import SoftTimeLimitExceeded
from channel_support import Core
from sqlalchemy.orm import Session
from test_voice_service import (
    NOTE,
    Kit,
    client_for,
    omni_core,  # noqa: F401 - fixture
    records,
    reported,
    switches,
)

from app.voice import engines, tasks
from app.voice.engines import EngineError
from app.voice.service import Retry, transcribe_voice_note

TEXT = "عايز أرجّع الأوردر"


def run(db: Session, core: Core, kit: Kit, *, task_id: str, final: bool = False) -> Any:
    return transcribe_voice_note(
        db, client_for(core), NOTE, kit=kit, final_attempt=final, task_id=task_id
    )


def engine_calls(kit: Kit) -> int:
    return len(kit.engines["local"].calls) + len(kit.engines["openai"].calls)


def puts(core: Core) -> list[dict[str, Any]]:
    return [body for path, body, _ in core.calls if path.endswith("/transcript")]


def test_a_retry_after_a_failed_report_resends_without_transcribing_again(
    db: Session,
    omni_core: Core,  # noqa: F811
) -> None:
    omni_core.answers["transcript"] = lambda body: httpx.Response(500)
    kit = Kit()
    with pytest.raises(Retry):
        run(db, omni_core, kit, task_id="t1")
    # Waiting for delivery, the text is stored encrypted, never in the clear.
    stored = records(db)[0].result_enc
    assert stored and TEXT not in stored

    omni_core.answers["transcript"] = lambda body: httpx.Response(200, json={"ok": True})
    run(db, omni_core, kit, task_id="t1")

    assert engine_calls(kit) == 1
    assert puts(omni_core)[-1] == puts(omni_core)[0]
    assert puts(omni_core)[-1]["transcript_text"] == TEXT
    assert [r.result_enc for r in records(db)] == [None]


def test_a_second_job_for_the_same_note_does_nothing(
    db: Session,
    omni_core: Core,  # noqa: F811
) -> None:
    kit = Kit()
    run(db, omni_core, kit, task_id="t1")
    before = len(omni_core.calls)
    run(db, omni_core, kit, task_id="t2")
    run(db, omni_core, kit, task_id="t1")  # the same job redelivered by the broker
    assert engine_calls(kit) == 1
    assert len(omni_core.calls) == before
    assert len(records(db)) == 1


def test_a_job_retried_before_it_finished_resumes(
    db: Session,
    omni_core: Core,  # noqa: F811
) -> None:
    omni_core.answers["audio"] = lambda body: httpx.Response(404)
    kit = Kit()
    with pytest.raises(Retry):
        run(db, omni_core, kit, task_id="t1")
    omni_core.answers["audio"] = lambda body: httpx.Response(200, content=b"x")
    run(db, omni_core, kit, task_id="t1")
    assert engine_calls(kit) == 1
    assert reported(omni_core)["status"] == "done"


def test_an_unknown_switch_downloads_nothing_and_is_asked_again(
    db: Session,
    omni_core: Core,  # noqa: F811
) -> None:
    omni_core.answers["workspace-switches"] = lambda body: httpx.Response(503)
    kit = Kit()
    with pytest.raises(Retry):
        run(db, omni_core, kit, task_id="t1")
    assert puts(omni_core) == []
    run(db, omni_core, kit, task_id="t1", final=True)
    assert reported(omni_core)["reason"] == "engine_error"
    assert not any(p.endswith("/audio") for p in omni_core.paths())
    assert engine_calls(kit) == 0


def test_switch_turned_off_reports_disabled(db: Session, omni_core: Core) -> None:  # noqa: F811
    omni_core.answers["workspace-switches"] = switches(voice=False)
    run(db, omni_core, Kit(), task_id="t1")
    assert reported(omni_core)["reason"] == "disabled"


@pytest.fixture()
def task_env(db: Session, omni_core: Core, monkeypatch: pytest.MonkeyPatch) -> Kit:  # noqa: F811
    kit = Kit()
    monkeypatch.setattr(tasks, "_session_factory", lambda: lambda: db)
    monkeypatch.setattr(tasks, "OmniCoreClient", lambda settings: client_for(omni_core))
    monkeypatch.setattr(tasks, "ServerEngines", lambda settings, key: kit)
    return kit


def test_the_task_result_never_holds_the_transcript(task_env: Kit) -> None:
    result = tasks.transcribe_voice_note_task.apply(args=[1, 501, 77])
    assert result.get() == {"status": "done"}
    assert tasks.transcribe_voice_note_task.ignore_result is True


@pytest.mark.parametrize(
    ("error", "reason"),
    [(RuntimeError(TEXT), "engine_error"), (SoftTimeLimitExceeded(), "timed_out")],
)
def test_an_unexpected_error_is_reported_and_not_repeated(
    task_env: Kit,
    omni_core: Core,  # noqa: F811
    caplog: pytest.LogCaptureFixture,
    error: Exception,
    reason: str,
) -> None:
    task_env.engines["local"].result = error
    tasks.transcribe_voice_note_task.apply(args=[1, 501, 77])
    assert engine_calls(task_env) == 1
    assert (reported(omni_core)["status"], reported(omni_core)["reason"]) == ("failed", reason)
    assert TEXT not in caplog.text


class _NoModel:
    def __init__(self, name: str, **kwargs: Any) -> None:
        raise OSError("cannot download the model")


def test_a_missing_model_is_logged_and_reported_as_no_engine(
    db: Session,
    omni_core: Core,  # noqa: F811
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    monkeypatch.setitem(sys.modules, "faster_whisper", types.SimpleNamespace(WhisperModel=_NoModel))
    engines.LocalWhisperEngine.clear_cache()
    kit = Kit()
    kit.engines["local"] = engines.LocalWhisperEngine(  # type: ignore[assignment]
        model_name="large-v3", compute_type="int8", device="cpu", cpu_threads=0
    )
    with pytest.raises(Retry):
        run(db, omni_core, kit, task_id="t1")
    run(db, omni_core, kit, task_id="t1", final=True)
    assert reported(omni_core)["reason"] == "engine_unavailable"
    errors = [r for r in caplog.records if r.levelno == logging.ERROR]
    assert errors and "large-v3" in errors[0].getMessage()


def test_asking_whether_the_engine_is_installed_does_not_import_it(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.delitem(sys.modules, "faster_whisper", raising=False)
    monkeypatch.setattr(engines.importlib.util, "find_spec", lambda name: object())

    def no_import(name: str) -> Any:
        raise AssertionError(f"imported {name}")

    monkeypatch.setattr(engines.importlib, "import_module", no_import)
    assert engines.local_engine_available() is True


def test_http_logs_never_show_the_audio_address(
    omni_core: Core,  # noqa: F811
    caplog: pytest.LogCaptureFixture,
) -> None:
    with caplog.at_level(logging.INFO, logger="httpx"):
        client_for(omni_core).get("/voice_notes/501/audio", account_id=1)
        client_for(omni_core).get("/workspace-switches", account_id=1)
    assert "workspace-switches" in caplog.text
    assert "voice_notes" not in caplog.text


def test_a_transcript_from_the_last_engine_attempt_still_gets_delivery_retries(
    task_env: Kit,
    omni_core: Core,  # noqa: F811
) -> None:
    engine = task_env.engines["local"]
    good, answers = engine.transcribe, iter([EngineError("busy"), EngineError("busy")])

    def flaky(audio: bytes, **kwargs: Any) -> Any:
        if (error := next(answers, None)) is not None:
            raise error
        return good(audio, **kwargs)

    engine.transcribe = flaky  # type: ignore[method-assign]
    codes = iter([502, 502])
    omni_core.answers["transcript"] = lambda body: httpx.Response(next(codes, 200))
    tasks.transcribe_voice_note_task.apply(args=[1, 501, 77])
    assert len(puts(omni_core)) == 3
    assert puts(omni_core)[-1]["status"] == "done"
    assert engine_calls(task_env) == 1
