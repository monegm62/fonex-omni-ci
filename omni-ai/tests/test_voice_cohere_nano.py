"""Phase 11 C1: Cohere Transcribe 2 Nano local voice engine.

Tests:
- Pinned HF download & SHA-256 verification (via shared app.voice.media)
- Missing/corrupt native runtime returns EngineUnavailable (never crashes the worker)
- Native abort callback timeout finishes as failed/timed_out and the worker recovers
- Default engine for new workspaces is cohere_nano; existing workspaces keep their choice
- Mask personal data On falls back from cloud to cohere_nano first
- Cross-list parity across Python, Ruby, TypeScript, React, and EN/AR locales
"""

from __future__ import annotations

import hashlib
import json
import re
from pathlib import Path
from typing import Any

import httpx
import pytest
from sqlalchemy.orm import Session

from app.models import TranscriptionSettings
from app.voice import cohere_nano
from app.voice.engines import EngineTimedOut, EngineUnavailable, Transcript
from app.voice.service import EngineChoice, VoiceNote, choose_engine, transcribe_voice_note
from app.voice.settings import DEFAULT_ENGINE, ENGINES, settings_for


class _FakeRunner:
    def __init__(self, *, text: str = "اهلا بيك", lang: str = "ar", timeout: bool = False) -> None:
        self.text = text
        self.lang = lang
        self.timeout = timeout
        self.calls: list[dict[str, Any]] = []

    def run(
        self, samples: Any, *, language: str | None, timeout_seconds: float
    ) -> tuple[str, str | None]:
        self.calls.append(
            {"n_samples": len(samples), "language": language, "timeout": timeout_seconds}
        )
        if self.timeout:
            raise EngineTimedOut("Cohere Nano transcription exceeded time limit")
        return self.text, self.lang


def _seed_cohere_cache(tmp_path: Path, payload: bytes = b"fake-gguf") -> str:
    folder = tmp_path / "cohere_nano" / cohere_nano.COHERE_NANO_REVISION
    folder.mkdir(parents=True, exist_ok=True)
    (folder / cohere_nano.COHERE_NANO_FILE).write_bytes(payload)
    return hashlib.sha256(payload).hexdigest()


def test_cohere_nano_loads_cached_model_without_network_and_caches_runner(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    np = pytest.importorskip("numpy")
    cohere_nano.CohereNanoEngine.clear_cache()
    sha = _seed_cohere_cache(tmp_path)
    monkeypatch.setattr(cohere_nano, "COHERE_NANO_SHA256", sha)
    monkeypatch.setattr(
        cohere_nano,
        "decode_audio_16k_mono",
        lambda _b, _m, **_kw: (np.ones(16000, dtype=np.float32), 1.0),
    )

    loaded_paths: list[Path] = []
    runner = _FakeRunner(text="عايز سامسونج اس 26 الترا")

    def fake_load(path: Path, threads: int) -> _FakeRunner:
        loaded_paths.append(path)
        return runner

    monkeypatch.setattr(cohere_nano, "_load_native_runner", fake_load)

    network_calls: list[str] = []
    client = httpx.Client(
        transport=httpx.MockTransport(
            lambda req: (network_calls.append(str(req.url)), httpx.Response(500))[1]
        )
    )
    engine = cohere_nano.CohereNanoEngine(cache_dir=tmp_path, cpu_threads=2, client=client)

    out1 = engine.transcribe(b"ogg", filename="a.ogg", content_type="audio/ogg", max_seconds=60)
    out2 = engine.transcribe(b"ogg", filename="b.ogg", content_type="audio/ogg", max_seconds=60)

    assert out1 == Transcript(text="عايز سامسونج اس 26 الترا", seconds=1.0, language="ar")
    assert out2.text == "عايز سامسونج اس 26 الترا"
    assert network_calls == []
    assert len(loaded_paths) == 1
    assert len(runner.calls) == 2


def test_cohere_nano_rejects_bad_checksum(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    cohere_nano.CohereNanoEngine.clear_cache()
    monkeypatch.setattr(cohere_nano, "COHERE_NANO_SHA256", "0" * 64)

    client = httpx.Client(
        transport=httpx.MockTransport(lambda _req: httpx.Response(200, content=b"tampered"))
    )
    engine = cohere_nano.CohereNanoEngine(cache_dir=tmp_path, client=client)

    with pytest.raises(EngineUnavailable, match="checksum mismatch"):
        engine.transcribe(b"ogg", filename="a.ogg", content_type="audio/ogg", max_seconds=60)


def test_cohere_nano_missing_runtime_returns_engine_unavailable(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    cohere_nano.CohereNanoEngine.clear_cache()
    sha = _seed_cohere_cache(tmp_path)
    monkeypatch.setattr(cohere_nano, "COHERE_NANO_SHA256", sha)
    monkeypatch.setenv("OMNI_AI_TRANSCRIBE_LIB_DIR", str(tmp_path / "missing"))
    monkeypatch.delenv("OMNI_AI_TRANSCRIBE_LIB_PATH", raising=False)

    assert cohere_nano.cohere_nano_engine_available() is False
    engine = cohere_nano.CohereNanoEngine(cache_dir=tmp_path)
    with pytest.raises(EngineUnavailable, match="not installed"):
        engine.transcribe(b"ogg", filename="a.ogg", content_type="audio/ogg", max_seconds=60)


def test_cohere_nano_timeout_marks_failed_and_worker_recovers(
    db: Session, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """When native decode exceeds its deadline, the note finishes as failed/timed_out
    and a subsequent note succeeds on the same worker."""
    np = pytest.importorskip("numpy")
    cohere_nano.CohereNanoEngine.clear_cache()
    sha = _seed_cohere_cache(tmp_path)
    monkeypatch.setattr(cohere_nano, "COHERE_NANO_SHA256", sha)
    monkeypatch.setattr(
        cohere_nano,
        "decode_audio_16k_mono",
        lambda _b, _m, **_kw: (np.ones(16000, dtype=np.float32), 1.0),
    )

    runner = _FakeRunner(timeout=True)
    monkeypatch.setattr(cohere_nano, "_load_native_runner", lambda _p, _t: runner)

    reports: list[dict[str, Any]] = []

    class _FakeCore:
        def get(self, path: str, *, account_id: int, timeout: float = 30.0) -> httpx.Response:
            if path == "/switches":
                return httpx.Response(200, json={"voice_note_transcription_enabled": True})
            return httpx.Response(
                200, content=b"fake-audio", headers={"content-type": "audio/ogg"}
            )

        def put(self, path: str, *, account_id: int, body: dict[str, Any]) -> httpx.Response:
            reports.append(body)
            return httpx.Response(200, json={"ok": True})

    class _Kit:
        def local_available(self) -> bool:
            return False

        def cohere_nano_available(self) -> bool:
            return True

        def build(self, name: str, row: TranscriptionSettings) -> Any:
            return cohere_nano.CohereNanoEngine(cache_dir=tmp_path, run_timeout_seconds=0.1)

    monkeypatch.setattr("app.voice.service.probe_seconds", lambda _a: 1.0)
    monkeypatch.setattr(
        "app.voice.service.fetch_workspace_switches",
        lambda _c, *, account_id: type(
            "S",
            (),
            {
                "voice_note_transcription": True,
                "mask_personal_data": False,
                "mask_card_numbers": False,
            },
        )(),
    )

    note1 = VoiceNote(account_id=101, message_id=9001, attachment_id=1)
    res1 = transcribe_voice_note(
        db, _FakeCore(), note1, kit=_Kit(), final_attempt=False, task_id="t1"  # type: ignore[arg-type]
    )
    assert res1["status"] == "failed"
    assert res1["reason"] == "timed_out"

    # Next note recovers on the same worker without restarting
    runner.timeout = False
    runner.text = "الرسالة التانية اشتغلت"
    note2 = VoiceNote(account_id=101, message_id=9002, attachment_id=2)
    res2 = transcribe_voice_note(
        db, _FakeCore(), note2, kit=_Kit(), final_attempt=False, task_id="t2"  # type: ignore[arg-type]
    )
    assert res2["status"] == "done"
    assert res2["transcript_text"] == "الرسالة التانية اشتغلت"


def test_default_engine_for_new_workspace_is_cohere_nano_and_existing_kept(db: Session) -> None:
    fresh = settings_for(db, account_id=5555)
    assert fresh.engine == DEFAULT_ENGINE == "cohere_nano"

    existing = TranscriptionSettings(account_id=5556, engine="midad")
    db.add(existing)
    db.commit()
    assert settings_for(db, account_id=5556).engine == "midad"


def test_mask_personal_data_falls_back_to_cohere_nano_first() -> None:
    row = TranscriptionSettings(
        account_id=1, engine="openai", cloud_api_key_enc="enc", monthly_cloud_minutes_cap=300
    )
    choice = choose_engine(
        row,
        mask_on=True,
        mask_cards=False,
        seconds=5.0,
        cloud_seconds_used=0,
        local_available=True,
        midad_available=True,
        cohere_nano_available=True,
    )
    assert choice == EngineChoice("cohere_nano", "mask_personal_data")


def test_engine_lists_are_identical_across_all_services_and_locales() -> None:
    """C1 rule: fail if any engine list across Python, Ruby, TS, React, or locales differs."""
    repo_root = Path(__file__).resolve().parents[2]
    expected = set(ENGINES)

    # 1. omni-ai router Literal
    router_src = (
        repo_root / "omni-ai" / "app" / "routers" / "transcription_settings.py"
    ).read_text(encoding="utf-8")
    m_router = re.search(r"engine:\s*Literal\[([^\]]+)\]", router_src)
    assert m_router, "Literal[...] not found in transcription_settings.py"
    router_engines = set(re.findall(r'"([^"]+)"', m_router.group(1)))
    assert router_engines == expected, f"router mismatch: {router_engines} != {expected}"

    # 2. omni-core voice_transcription.rb
    rb_src = (
        repo_root
        / "chatwoot"
        / "engines"
        / "omni_core"
        / "app"
        / "services"
        / "omni"
        / "voice_transcription.rb"
    ).read_text(encoding="utf-8")
    m_rb = re.search(r"ENGINES\s*=\s*%w\[([^\]]+)\]", rb_src)
    assert m_rb, "ENGINES = %w[...] not found in voice_transcription.rb"
    rb_engines = set(m_rb.group(1).split())
    assert rb_engines == expected, f"ruby mismatch: {rb_engines} != {expected}"

    # 3. omni-web aiApi.ts
    api_src = (repo_root / "omni-web" / "src" / "app" / "aiApi.ts").read_text(encoding="utf-8")
    m_api = re.search(r"export type TranscriptionEngineKind\s*=\s*([^;]+);", api_src)
    assert m_api, "TranscriptionEngineKind not found in aiApi.ts"
    api_engines = set(re.findall(r"'([^']+)'", m_api.group(1)))
    assert api_engines == expected, f"aiApi.ts mismatch: {api_engines} != {expected}"

    # 4. omni-web TranscriptionSettingsCard.tsx
    card_src = (
        repo_root / "omni-web" / "src" / "modules" / "account" / "TranscriptionSettingsCard.tsx"
    ).read_text(encoding="utf-8")
    m_card = re.search(
        r"const ENGINES:\s*TranscriptionEngineKind\[\]\s*=\s*\[([^\]]+)\]", card_src
    )
    assert m_card, "ENGINES array not found in TranscriptionSettingsCard.tsx"
    card_engines = set(re.findall(r"'([^']+)'", m_card.group(1)))
    assert card_engines == expected, f"Card mismatch: {card_engines} != {expected}"

    # 5. omni-web en.json & ar.json
    for locale in ("en.json", "ar.json"):
        loc_data = json.loads(
            (repo_root / "omni-web" / "src" / "locales" / locale).read_text(encoding="utf-8")
        )
        loc_engines = set(loc_data["accountSettings"]["transcription"]["engines"].keys())
        assert loc_engines == expected, f"{locale} mismatch: {loc_engines} != {expected}"


def test_h1_bind_library_uses_transcribe_session_init_and_verifies_struct_sizes(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    """H1: _bind_library must bind transcribe_session_init (not create) and check ABI sizes."""
    import ctypes

    class _Fn:
        argtypes: Any = None
        restype: Any = None

    class _FakeLib:
        def __init__(self, *, bad_size: bool = False) -> None:
            self._bad = bad_size
            for name in (
                "transcribe_abi_struct_size",
                "transcribe_init_backends",
                "transcribe_model_load_params_init",
                "transcribe_model_load_file",
                "transcribe_session_params_init",
                "transcribe_session_init",
                "transcribe_session_free",
                "transcribe_run_params_init",
                "transcribe_set_abort_callback",
                "transcribe_run",
                "transcribe_full_text",
                "transcribe_detected_language",
            ):
                setattr(self, name, _Fn())

            sizes = {
                0: ctypes.sizeof(cohere_nano._ModelLoadParams),
                1: ctypes.sizeof(cohere_nano._SessionParams),
                2: ctypes.sizeof(cohere_nano._RunParams),
            }
            if bad_size:
                sizes[0] += 8
            self.transcribe_abi_struct_size = lambda idx: sizes[idx]

    fake_path = tmp_path / "libtranscribe.so"
    fake_path.write_bytes(b"")

    monkeypatch.setattr(ctypes, "CDLL", lambda _p: _FakeLib(bad_size=False))
    bound = cohere_nano._bind_library(fake_path)
    assert hasattr(bound, "transcribe_session_init")
    assert not hasattr(bound, "transcribe_session_create")

    monkeypatch.setattr(ctypes, "CDLL", lambda _p: _FakeLib(bad_size=True))
    with pytest.raises(EngineUnavailable, match="struct size mismatch"):
        cohere_nano._bind_library(fake_path)


def test_h1_default_workspace_falls_back_to_whisper_when_cohere_fails_to_start(
    db: Session, monkeypatch: pytest.MonkeyPatch
) -> None:
    """H1: when cohere_nano is installed but fails to start, a workspace with no saved choice
    (row.id is None) falls back to local Whisper instead of failing the voice note."""
    reports: list[dict[str, Any]] = []

    class _FakeCore:
        def get(self, path: str, *, account_id: int, timeout: float = 30.0) -> httpx.Response:
            return httpx.Response(200, content=b"fake-audio", headers={"content-type": "audio/ogg"})

        def put(self, path: str, *, account_id: int, body: dict[str, Any]) -> httpx.Response:
            reports.append(body)
            return httpx.Response(200, json={"ok": True})

    class _BrokenCohere:
        def transcribe(self, *_a: Any, **_kw: Any) -> Transcript:
            raise EngineUnavailable("Cohere Nano backend init failed")

    class _WorkingWhisper:
        def transcribe(self, *_a: Any, **_kw: Any) -> Transcript:
            return Transcript(text="الرسالة اشتغلت على ويسبر", seconds=2.0, language="ar")

    class _Kit:
        def local_available(self) -> bool:
            return True

        def cohere_nano_available(self) -> bool:
            return True

        def build(self, name: str, _row: TranscriptionSettings) -> Any:
            return _BrokenCohere() if name == "cohere_nano" else _WorkingWhisper()

    monkeypatch.setattr("app.voice.service.probe_seconds", lambda _a: 2.0)
    monkeypatch.setattr(
        "app.voice.service.fetch_workspace_switches",
        lambda _c, *, account_id: type(
            "S",
            (),
            {
                "voice_note_transcription": True,
                "mask_personal_data": False,
                "mask_card_numbers": False,
            },
        )(),
    )

    note = VoiceNote(account_id=7771, message_id=9901, attachment_id=1)
    res = transcribe_voice_note(
        db, _FakeCore(), note, kit=_Kit(), final_attempt=False, task_id="h1-t1"  # type: ignore[arg-type]
    )
    assert res["status"] == "done"
    assert res["transcript_text"] == "الرسالة اشتغلت على ويسبر"
    assert res["fallback"] == "cohere_nano_unavailable"


def test_h1_dockerfile_strips_top_dir_and_sets_lib_dir() -> None:
    """H1: Dockerfile must strip the top folder from transcribe.cpp tarball and point at it."""
    repo_root = Path(__file__).resolve().parents[2]
    df = (repo_root / "omni-ai" / "Dockerfile").read_text(encoding="utf-8")
    assert 'ENV OMNI_AI_TRANSCRIBE_LIB_DIR="/opt/transcribe-cpp"' in df
    assert "--strip-components=1 -C /opt/transcribe-cpp" in df
