"""V2b: Midad Egyptian Arabic local voice engine (pinned revision, SHA-256 check, >30 s split,
pure-NumPy features, fake ONNX/SentencePiece models — CI never downloads the real model)."""

from __future__ import annotations

import hashlib
import sys
import types
from pathlib import Path
from typing import Any

import httpx
import pytest

from app.voice.engines import (
    EngineRejected,
    EngineUnavailable,
    NoteTooLong,
)


class FakeOrtSession:
    instances: list[FakeOrtSession] = []
    outputs: list[list[int]] = [[1, 1, 1024, 2, 1024, 3]]

    def __init__(self, path: str, options: Any = None, providers: Any = None) -> None:
        self.path = path
        self.options = options
        self.providers = providers
        self.calls: list[dict[str, Any]] = []
        FakeOrtSession.instances.append(self)

    def run(self, _out: Any, feeds: dict[str, Any]) -> list[Any]:
        import numpy as np

        self.calls.append(feeds)
        idx = min(len(self.calls) - 1, len(FakeOrtSession.outputs) - 1)
        seq = FakeOrtSession.outputs[idx]
        vocab = 1025
        logits = np.full((1, len(seq), vocab), -10.0, dtype=np.float32)
        for t, tok in enumerate(seq):
            logits[0, t, tok] = 5.0
        return [logits]


class FakeSpProcessor:
    instances: list[FakeSpProcessor] = []
    vocab_map = {1: "ازيك", 2: "عامل", 3: "ايه", 4: "تمام", 5: "الحمد لله"}

    def __init__(self, model_file: str = "") -> None:
        self.model_file = model_file
        FakeSpProcessor.instances.append(self)

    def get_piece_size(self) -> int:
        return 1024

    def decode(self, ids: list[int]) -> str:
        return " ".join(self.vocab_map.get(i, "") for i in ids).strip()


def _fake_ort_module() -> Any:
    class SessionOptions:
        intra_op_num_threads: int = 0
        inter_op_num_threads: int = 1
        execution_mode: Any = None

    return types.SimpleNamespace(
        InferenceSession=FakeOrtSession,
        SessionOptions=SessionOptions,
        ExecutionMode=types.SimpleNamespace(ORT_SEQUENTIAL=0),
    )


def _fake_spm_module() -> Any:
    return types.SimpleNamespace(SentencePieceProcessor=FakeSpProcessor)


def _seed_cache(
    tmp_path: Path, onnx_bytes: bytes = b"fake-onnx", tok_bytes: bytes = b"fake-tok"
) -> tuple[str, str]:
    from app.voice.midad import MIDAD_REVISION

    folder = tmp_path / "midad" / MIDAD_REVISION
    folder.mkdir(parents=True, exist_ok=True)
    (folder / "midad.q4.onnx").write_bytes(onnx_bytes)
    (folder / "tokenizer.model").write_bytes(tok_bytes)
    return hashlib.sha256(onnx_bytes).hexdigest(), hashlib.sha256(tok_bytes).hexdigest()


@pytest.fixture()
def fake_midad_deps(monkeypatch: pytest.MonkeyPatch) -> None:
    FakeOrtSession.instances = []
    FakeOrtSession.outputs = [[1, 1, 1024, 2, 1024, 3]]
    FakeSpProcessor.instances = []
    monkeypatch.setitem(sys.modules, "onnxruntime", _fake_ort_module())
    monkeypatch.setitem(sys.modules, "sentencepiece", _fake_spm_module())


def test_midad_loads_cached_files_without_network_and_caches_session(
    tmp_path: Path, fake_midad_deps: None, monkeypatch: pytest.MonkeyPatch
) -> None:
    np = pytest.importorskip("numpy")
    from app.voice import midad

    midad.MidadEngine.clear_cache()
    onnx_sha, tok_sha = _seed_cache(tmp_path)
    monkeypatch.setattr(midad, "MIDAD_ONNX_SHA256", onnx_sha)
    monkeypatch.setattr(midad, "MIDAD_TOKENIZER_SHA256", tok_sha)
    monkeypatch.setattr(
        midad, "_decode_audio", lambda _b, _max: (np.ones(16000, dtype=np.float32), 1.0)
    )

    http_calls: list[str] = []

    def handler(req: httpx.Request) -> httpx.Response:
        http_calls.append(str(req.url))
        return httpx.Response(500)

    client = httpx.Client(transport=httpx.MockTransport(handler))
    engine = midad.MidadEngine(cache_dir=tmp_path, cpu_threads=2, client=client)
    t1 = engine.transcribe(b"ogg", filename="n.ogg", content_type="audio/ogg", max_seconds=300)
    t2 = engine.transcribe(b"ogg", filename="n.ogg", content_type="audio/ogg", max_seconds=300)

    assert t1.text == "ازيك عامل ايه"
    assert t1.language == "ar"
    assert t1.seconds == 1.0
    assert t2.text == t1.text
    assert http_calls == []
    assert len(FakeOrtSession.instances) == 1
    assert FakeOrtSession.instances[0].providers == ["CPUExecutionProvider"]


def test_midad_heals_damaged_cached_file_by_redownloading_once(
    tmp_path: Path, fake_midad_deps: None, monkeypatch: pytest.MonkeyPatch
) -> None:
    np = pytest.importorskip("numpy")
    from app.voice import midad

    midad.MidadEngine.clear_cache()
    good_onnx, good_tok = b"good-onnx-bytes", b"good-tok-bytes"
    _seed_cache(tmp_path, onnx_bytes=b"damaged-bytes", tok_bytes=good_tok)
    monkeypatch.setattr(midad, "MIDAD_ONNX_SHA256", hashlib.sha256(good_onnx).hexdigest())
    monkeypatch.setattr(midad, "MIDAD_TOKENIZER_SHA256", hashlib.sha256(good_tok).hexdigest())
    monkeypatch.setattr(
        midad, "_decode_audio", lambda _b, _max: (np.ones(16000, dtype=np.float32), 1.0)
    )

    urls: list[str] = []

    def handler(req: httpx.Request) -> httpx.Response:
        urls.append(str(req.url))
        if req.url.path.endswith("midad.q4.onnx"):
            return httpx.Response(200, content=good_onnx)
        return httpx.Response(404)

    client = httpx.Client(transport=httpx.MockTransport(handler))
    engine = midad.MidadEngine(cache_dir=tmp_path, cpu_threads=2, client=client)
    result = engine.transcribe(b"ogg", filename="n.ogg", content_type="audio/ogg", max_seconds=300)

    assert result.text == "ازيك عامل ايه"
    assert len(urls) == 1
    assert urls[0].endswith("/midad.q4.onnx")
    assert len(FakeOrtSession.instances) == 1


def test_midad_refuses_when_redownload_also_fails_checksum(
    tmp_path: Path, fake_midad_deps: None, monkeypatch: pytest.MonkeyPatch
) -> None:
    np = pytest.importorskip("numpy")
    from app.voice import midad

    midad.MidadEngine.clear_cache()
    good_tok = b"good-tok-bytes"
    _seed_cache(tmp_path, onnx_bytes=b"damaged-cached", tok_bytes=good_tok)
    monkeypatch.setattr(midad, "MIDAD_ONNX_SHA256", hashlib.sha256(b"expected-onnx").hexdigest())
    monkeypatch.setattr(midad, "MIDAD_TOKENIZER_SHA256", hashlib.sha256(good_tok).hexdigest())
    monkeypatch.setattr(
        midad, "_decode_audio", lambda _b, _max: (np.ones(16000, dtype=np.float32), 1.0)
    )

    urls: list[str] = []

    def handler(req: httpx.Request) -> httpx.Response:
        urls.append(str(req.url))
        return httpx.Response(200, content=b"still-bad-bytes")

    client = httpx.Client(transport=httpx.MockTransport(handler))
    engine = midad.MidadEngine(cache_dir=tmp_path, cpu_threads=2, client=client)
    with pytest.raises(EngineUnavailable, match="checksum"):
        engine.transcribe(b"ogg", filename="n.ogg", content_type="audio/ogg", max_seconds=300)
    assert len(urls) == 1
    assert FakeOrtSession.instances == []
    assert not (tmp_path / "midad" / midad.MIDAD_REVISION / "midad.q4.onnx").exists()


def test_midad_downloads_pinned_revision_and_verifies_sha256(
    tmp_path: Path, fake_midad_deps: None, monkeypatch: pytest.MonkeyPatch
) -> None:
    np = pytest.importorskip("numpy")
    from app.voice import midad

    midad.MidadEngine.clear_cache()
    onnx_bytes, tok_bytes = b"good-onnx", b"good-tok"
    monkeypatch.setattr(midad, "MIDAD_ONNX_SHA256", hashlib.sha256(onnx_bytes).hexdigest())
    monkeypatch.setattr(midad, "MIDAD_TOKENIZER_SHA256", hashlib.sha256(tok_bytes).hexdigest())
    monkeypatch.setattr(
        midad, "_decode_audio", lambda _b, _max: (np.ones(16000, dtype=np.float32), 1.0)
    )

    urls: list[str] = []

    def handler(req: httpx.Request) -> httpx.Response:
        urls.append(str(req.url))
        if str(req.url).endswith("/midad.q4.onnx"):
            return httpx.Response(200, content=onnx_bytes)
        if str(req.url).endswith("/tokenizer.model"):
            return httpx.Response(200, content=tok_bytes)
        return httpx.Response(404)

    client = httpx.Client(transport=httpx.MockTransport(handler))
    engine = midad.MidadEngine(cache_dir=tmp_path, cpu_threads=2, client=client)
    res = engine.transcribe(b"ogg", filename="n.ogg", content_type="audio/ogg", max_seconds=300)
    assert res.text == "ازيك عامل ايه"
    assert all(midad.MIDAD_REVISION in u for u in urls)


def test_midad_splits_audio_over_30_seconds_at_quiet_point(
    tmp_path: Path, fake_midad_deps: None, monkeypatch: pytest.MonkeyPatch
) -> None:
    np = pytest.importorskip("numpy")
    from app.voice import midad

    midad.MidadEngine.clear_cache()
    onnx_sha, tok_sha = _seed_cache(tmp_path)
    monkeypatch.setattr(midad, "MIDAD_ONNX_SHA256", onnx_sha)
    monkeypatch.setattr(midad, "MIDAD_TOKENIZER_SHA256", tok_sha)
    FakeOrtSession.outputs = [[1, 2], [4, 5]]

    # 42 seconds of speech with a quiet gap at 22.0-22.4 s: must split right in that quiet gap.
    sr = 16000
    wav = np.full(42 * sr, 0.5, dtype=np.float32)
    wav[22 * sr : int(22.4 * sr)] = 0.0
    monkeypatch.setattr(midad, "_decode_audio", lambda _b, _max: (wav, 42.0))

    engine = midad.MidadEngine(cache_dir=tmp_path, cpu_threads=2)
    res = engine.transcribe(b"ogg", filename="long.ogg", content_type="audio/ogg", max_seconds=300)

    assert res.text == "ازيك عامل تمام الحمد لله"
    assert res.seconds == 42.0
    assert len(FakeOrtSession.instances[0].calls) == 2
    first_frames = int(FakeOrtSession.instances[0].calls[0]["length"][0])
    # 22.0s - 22.4s at 100 frames/sec -> ~2200-2240 frames.
    assert 2190 <= first_frames <= 2250


def test_midad_rejects_note_over_max_seconds_and_missing_packages(
    tmp_path: Path, fake_midad_deps: None, monkeypatch: pytest.MonkeyPatch
) -> None:
    from app.voice import midad

    midad.MidadEngine.clear_cache()
    onnx_sha, tok_sha = _seed_cache(tmp_path)
    monkeypatch.setattr(midad, "MIDAD_ONNX_SHA256", onnx_sha)
    monkeypatch.setattr(midad, "MIDAD_TOKENIZER_SHA256", tok_sha)

    def too_long(_b: bytes, max_s: int) -> Any:
        raise NoteTooLong(f"over {max_s} s")

    monkeypatch.setattr(midad, "_decode_audio", too_long)
    engine = midad.MidadEngine(cache_dir=tmp_path, cpu_threads=2)
    with pytest.raises(NoteTooLong):
        engine.transcribe(b"ogg", filename="n.ogg", content_type="audio/ogg", max_seconds=60)

    monkeypatch.setitem(sys.modules, "onnxruntime", None)
    midad.MidadEngine.clear_cache()
    assert midad.midad_engine_available() is False
    with pytest.raises(EngineRejected):
        engine.transcribe(b"ogg", filename="n.ogg", content_type="audio/ogg", max_seconds=60)


def test_midad_english_note_empty_or_arabic_only_returns_ar_language(
    tmp_path: Path, fake_midad_deps: None, monkeypatch: pytest.MonkeyPatch
) -> None:
    np = pytest.importorskip("numpy")
    from app.voice import midad

    midad.MidadEngine.clear_cache()
    onnx_sha, tok_sha = _seed_cache(tmp_path)
    monkeypatch.setattr(midad, "MIDAD_ONNX_SHA256", onnx_sha)
    monkeypatch.setattr(midad, "MIDAD_TOKENIZER_SHA256", tok_sha)
    FakeOrtSession.outputs = [[1024, 1024]]  # only CTC blanks -> empty text -> no_speech in service
    monkeypatch.setattr(
        midad, "_decode_audio", lambda _b, _max: (np.ones(16000, dtype=np.float32), 1.0)
    )

    engine = midad.MidadEngine(cache_dir=tmp_path, cpu_threads=2)
    res = engine.transcribe(b"ogg", filename="en.ogg", content_type="audio/ogg", max_seconds=300)
    assert res.text == ""
    assert res.language == "ar"


def test_transcription_settings_api_accepts_midad_and_keeps_local_default(
    client: Any,
) -> None:
    headers = {"Authorization": "Bearer browser", "X-Omni-Workspace-Id": "1"}
    r0 = client.get("/v1/admin/transcription-settings", headers=headers)
    assert r0.status_code == 200
    assert r0.json()["engine"] == "cohere_nano"
    assert "midad_engine_installed" in r0.json()

    r1 = client.put(
        "/v1/admin/transcription-settings",
        json={"engine": "midad", "max_note_seconds": 300, "monthly_cloud_minutes_cap": 300},
        headers=headers,
    )
    assert r1.status_code == 200
    assert r1.json()["engine"] == "midad"
