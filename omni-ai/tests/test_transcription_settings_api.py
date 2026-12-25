"""Admin API for a workspace's voice-note transcription engine (Phase 7 voice add-on)."""

from collections.abc import Iterator

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.auth import AuthenticatedActor, get_current_actor
from app.db import get_session
from app.main import app
from app.models import TranscriptionSettings
from app.secret_box import decrypt_string, resolve_key
from app.workspace import WorkspaceActor, get_access_client

PATH = "/v1/admin/transcription-settings"


class _Access:
    def resolve(self, actor: AuthenticatedActor, workspace_id: int) -> WorkspaceActor | None:
        role = {1: "admin", 2: "supervisor", 3: "admin"}.get(workspace_id)
        return WorkspaceActor(workspace_id, 42, role, actor.email) if role else None


@pytest.fixture()
def api(db: Session) -> Iterator[TestClient]:
    app.dependency_overrides[get_current_actor] = lambda: AuthenticatedActor(
        "sub-1", "admin@demo.test", "admin"
    )
    app.dependency_overrides[get_access_client] = lambda: _Access()
    app.dependency_overrides[get_session] = lambda: db
    yield TestClient(app)
    app.dependency_overrides.clear()


def ws(workspace: int) -> dict[str, str]:
    return {"X-Omni-Workspace-Id": str(workspace)}


def test_a_new_workspace_uses_the_local_engine(api: TestClient) -> None:
    body = api.get(PATH, headers=ws(1)).json()
    assert body == {
        "engine": "cohere_nano",
        "cloud_model": "gpt-4o-transcribe",
        "cloud_base_url": None,
        "cloud_api_key": {"configured": False, "last4": None},
        "max_note_seconds": 300,
        "monthly_cloud_minutes_cap": 300,
        "cloud_minutes_this_month": 0,
        "local_engine_installed": False,
        "midad_engine_installed": False,
        "cohere_nano_engine_installed": False,
    }


def test_admin_chooses_openai_with_a_masked_encrypted_key(api: TestClient, db: Session) -> None:
    saved = api.put(
        PATH,
        headers=ws(1),
        json={
            "engine": "openai",
            "cloud_model": "whisper-1",
            "cloud_api_key": "sk-voice-secret-4321",
            "max_note_seconds": 120,
            "monthly_cloud_minutes_cap": 50,
        },
    )
    assert saved.status_code == 200
    assert saved.json()["cloud_api_key"] == {"configured": True, "last4": "4321"}
    assert "sk-voice-secret-4321" not in saved.text
    row = db.scalar(select(TranscriptionSettings).where(TranscriptionSettings.account_id == 1))
    assert row is not None and row.cloud_api_key_enc
    assert decrypt_string(row.cloud_api_key_enc, resolve_key()) == "sk-voice-secret-4321"
    assert (row.engine, row.cloud_model, row.max_note_seconds) == ("openai", "whisper-1", 120)


def test_a_blank_key_keeps_the_stored_one(api: TestClient) -> None:
    api.put(PATH, headers=ws(1), json={"engine": "openai", "cloud_api_key": "sk-first-1111"})
    again = api.put(PATH, headers=ws(1), json={"engine": "openai", "cloud_api_key": ""})
    assert again.json()["cloud_api_key"]["last4"] == "1111"


def test_settings_belong_to_one_workspace(api: TestClient) -> None:
    api.put(PATH, headers=ws(1), json={"engine": "openai", "cloud_api_key": "sk-first-1111"})
    assert api.get(PATH, headers=ws(3)).json()["engine"] == "cohere_nano"


def test_only_an_admin_reads_or_changes_them(api: TestClient) -> None:
    assert api.get(PATH, headers=ws(2)).status_code == 403
    assert api.put(PATH, headers=ws(2), json={"engine": "local"}).status_code == 403


@pytest.mark.parametrize(
    "body",
    [
        {"engine": "azure"},
        {"engine": "local", "max_note_seconds": 5},
        {"engine": "local", "max_note_seconds": 3600},
        {"engine": "local", "monthly_cloud_minutes_cap": -1},
    ],
)
def test_invalid_values_are_refused(api: TestClient, body: dict[str, object]) -> None:
    assert api.put(PATH, headers=ws(1), json=body).status_code == 422


def test_a_key_stored_with_another_secret_is_shown_as_set(api: TestClient, db: Session) -> None:
    db.add(TranscriptionSettings(account_id=1, engine="openai", cloud_api_key_enc="v1:AAAA"))
    db.commit()
    assert api.get(PATH, headers=ws(1)).json()["cloud_api_key"] == {
        "configured": True,
        "last4": None,
    }


def test_a_stored_key_does_not_follow_to_another_engine(api: TestClient, db: Session) -> None:
    api.put(PATH, headers=ws(1), json={"engine": "openai", "cloud_api_key": "sk-first-1111"})

    switched = api.put(PATH, headers=ws(1), json={"engine": "local"}).json()
    back = api.put(PATH, headers=ws(1), json={"engine": "openai"}).json()

    assert (
        switched["cloud_api_key"] == back["cloud_api_key"] == {"configured": False, "last4": None}
    )
