"""Phase 11 C2: Custom OpenAI-compatible transcription server.

Tests:
- Optional cloud_base_url + optional API key (empty base URL = OpenAI as before)
- Private/internal URL refused in production via check_public_https
- Changing cloud_base_url clears stored API key so key is never sent to a new host
- Redirects (3xx) refused (never followed to another host)
- Mask personal data On treats custom URL as cloud engine (falls back to local / privacy_blocked),
  except a server of our own network (``OMNI_AI_ALLOWED_INTERNAL_HOSTS``)
- POST /v1/admin/transcription-settings/test sends bundled WAV clip and returns ok/error
"""

from __future__ import annotations

from collections.abc import Iterator
from typing import Any

import httpx
import pytest
from fastapi.testclient import TestClient
from sqlalchemy.orm import Session

from app import config
from app.auth import AuthenticatedActor, get_current_actor
from app.config import get_settings
from app.db import get_session
from app.main import app
from app.models import TranscriptionSettings
from app.voice.engines import EngineRejected, OpenAITranscriptionEngine
from app.voice.service import EngineChoice, choose_engine
from app.workspace import WorkspaceActor, get_access_client

PATH = "/v1/admin/transcription-settings"


class _Access:
    def resolve(self, actor: AuthenticatedActor, workspace_id: int) -> WorkspaceActor | None:
        role = {1: "admin", 2: "supervisor"}.get(workspace_id)
        return WorkspaceActor(workspace_id, 42, role, actor.email) if role else None


@pytest.fixture()
def api(db: Session) -> Iterator[TestClient]:
    app.dependency_overrides[get_current_actor] = lambda: AuthenticatedActor(
        "sub-1", "admin@demo.test"
    )
    app.dependency_overrides[get_access_client] = lambda: _Access()
    app.dependency_overrides[get_session] = lambda: db
    yield TestClient(app)
    app.dependency_overrides.clear()


def ws(workspace: int) -> dict[str, str]:
    return {"X-Omni-Workspace-Id": str(workspace)}


def test_changing_base_url_clears_saved_api_key(api: TestClient) -> None:
    r1 = api.put(
        PATH,
        headers=ws(1),
        json={
            "engine": "openai",
            "cloud_base_url": "https://stt-a.example.test/v1",
            "cloud_model": "whisper-large-v3",
            "cloud_api_key": "sk-secret-9999",
        },
    )
    assert r1.status_code == 200
    assert r1.json()["cloud_api_key"] == {"configured": True, "last4": "9999"}
    assert r1.json()["cloud_base_url"] == "https://stt-a.example.test/v1"

    # Switching host without a new key MUST clear the stored key
    r2 = api.put(
        PATH,
        headers=ws(1),
        json={
            "engine": "openai",
            "cloud_base_url": "https://stt-b.example.test/v1",
            "cloud_model": "whisper-large-v3",
        },
    )
    assert r2.status_code == 200
    assert r2.json()["cloud_api_key"] == {"configured": False, "last4": None}


def test_private_base_url_rejected_in_production(api: TestClient) -> None:
    app.dependency_overrides[get_settings] = lambda: type("S", (), {"is_production": True})()
    resp = api.put(
        PATH,
        headers=ws(1),
        json={
            "engine": "openai",
            "cloud_base_url": "http://127.0.0.1:8080/v1",
            "cloud_model": "whisper-1",
        },
    )
    assert resp.status_code == 422


def test_custom_server_allows_no_key_and_refuses_redirects() -> None:
    seen_headers: list[dict[str, str]] = []
    seen_urls: list[str] = []

    def ok_handler(req: httpx.Request) -> httpx.Response:
        seen_urls.append(str(req.url))
        seen_headers.append(dict(req.headers))
        return httpx.Response(200, json={"text": "مرحبا"})

    engine = OpenAITranscriptionEngine(
        "",
        model="local-gpu-whisper",
        base_url="https://gpu.example.test/v1/",
        client=httpx.Client(transport=httpx.MockTransport(ok_handler)),
    )
    out = engine.transcribe(b"wav", filename="clip.wav", content_type="audio/wav", max_seconds=60)
    assert out.text == "مرحبا"
    assert seen_urls == ["https://gpu.example.test/v1/audio/transcriptions"]
    assert "authorization" not in {k.lower() for k in seen_headers[0]}

    # Redirect must be rejected, never followed
    redir_engine = OpenAITranscriptionEngine(
        "sk-key",
        model="whisper-1",
        base_url="https://gpu.example.test/v1",
        client=httpx.Client(
            transport=httpx.MockTransport(
                lambda _req: httpx.Response(302, headers={"location": "http://169.254.169.254/"})
            )
        ),
    )
    with pytest.raises(EngineRejected, match="redirected"):
        redir_engine.transcribe(
            b"wav", filename="clip.wav", content_type="audio/wav", max_seconds=60
        )


def test_mask_personal_data_treats_custom_url_as_cloud() -> None:
    row = TranscriptionSettings(
        account_id=1,
        engine="openai",
        cloud_base_url="https://gpu.example.test/v1",
        cloud_api_key_enc=None,
        monthly_cloud_minutes_cap=300,
    )
    # Without masking: custom URL runs even with no API key
    assert choose_engine(
        row,
        mask_on=False,
        mask_cards=False,
        seconds=5.0,
        cloud_seconds_used=0,
        local_available=True,
        cohere_nano_available=True,
    ) == EngineChoice("openai")

    # With masking On: custom URL counts as cloud -> falls back to cohere_nano
    assert choose_engine(
        row,
        mask_on=True,
        mask_cards=False,
        seconds=5.0,
        cloud_seconds_used=0,
        local_available=True,
        cohere_nano_available=True,
    ) == EngineChoice("cohere_nano", "mask_personal_data")


def test_a_server_of_our_own_network_is_not_a_cloud(monkeypatch: pytest.MonkeyPatch) -> None:
    """The server's owner listed it: audio stays inside, so masking and the paid minutes of a
    cloud do not stop it. Another host with the same settings is still a cloud."""
    ours = get_settings().model_copy(update={"omni_ai_allowed_internal_hosts": "gpu-1.internal"})
    monkeypatch.setattr(config, "get_settings", lambda: ours)

    def chosen(url: str) -> EngineChoice:
        row = TranscriptionSettings(
            account_id=1, engine="openai", cloud_base_url=url, monthly_cloud_minutes_cap=1
        )
        return choose_engine(
            row,
            mask_on=True,
            mask_cards=True,
            seconds=None,
            cloud_seconds_used=600,
            local_available=True,
        )

    assert chosen("http://gpu-1.internal:8000/v1") == EngineChoice("openai")
    assert chosen("https://stt.example.test/v1") == EngineChoice("local", "mask_personal_data")


def test_test_endpoint_sends_bundled_wav_and_reports_result(
    api: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    seen: list[dict[str, Any]] = []

    class _FakeEngine:
        def __init__(self, api_key: str, *, model: str, base_url: str | None, **kw: Any) -> None:
            seen.append({"api_key": api_key, "model": model, "base_url": base_url})

        def transcribe(
            self, audio: bytes, *, filename: str, content_type: str, max_seconds: int
        ) -> Any:
            assert audio[:4] == b"RIFF"
            assert content_type == "audio/wav"
            return type("T", (), {"text": "test ok"})()

    monkeypatch.setattr("app.routers.transcription_settings.OpenAITranscriptionEngine", _FakeEngine)

    r = api.post(
        f"{PATH}/test",
        headers=ws(1),
        json={
            "cloud_base_url": "https://gpu.example.test/v1",
            "cloud_model": "rawi-whisper",
        },
    )
    assert r.status_code == 200
    assert r.json() == {"ok": True, "text": "test ok", "error": None}
    assert seen == [
        {"api_key": "", "model": "rawi-whisper", "base_url": "https://gpu.example.test/v1"}
    ]
    # Non-admin refused
    assert api.post(f"{PATH}/test", headers=ws(2), json={}).status_code == 403
