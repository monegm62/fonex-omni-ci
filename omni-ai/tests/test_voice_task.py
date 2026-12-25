"""The voice-note Celery task and the endpoint omni-core calls to start it (Phase 7 voice
add-on): own queue, two retries, never blocking omni-core."""

from typing import Any

import pytest
from channel_support import SECRET
from fastapi.testclient import TestClient

from app import service_token
from app.celery_app import celery_app
from app.voice import tasks
from app.voice.service import Retry, ServerEngines, VoiceNote

URL = "/v1/runtime/voice-notes"


def svc(account_id: int = 1, issuer: str = "omni-core") -> dict[str, str]:
    token = service_token.issue(SECRET, issuer=issuer, audience="omni-ai", account_id=account_id)
    return {"Authorization": f"Bearer {token}"}


@pytest.fixture()
def enqueued(monkeypatch: pytest.MonkeyPatch) -> list[dict[str, Any]]:
    calls: list[dict[str, Any]] = []
    monkeypatch.setattr(
        tasks.transcribe_voice_note_task,
        "apply_async",
        lambda **kw: calls.append(kw),
    )
    return calls


def test_omni_core_starts_a_transcription_on_the_voice_queue(
    client: TestClient, enqueued: list[dict[str, Any]]
) -> None:
    response = client.post(
        URL, json={"message_id": 501, "attachment_id": 77, "conversation_id": 9}, headers=svc()
    )
    assert response.status_code == 202
    assert response.json() == {"status": "pending"}
    assert enqueued == [{"args": [1, 501, 77], "queue": "omni_ai_voice"}]


def test_the_workspace_comes_from_the_token(
    client: TestClient, enqueued: list[dict[str, Any]]
) -> None:
    client.post(URL, json={"message_id": 8, "attachment_id": None}, headers=svc(account_id=2))
    assert enqueued[0]["args"] == [2, 8, None]


def test_only_omni_core_may_start_one(client: TestClient, enqueued: list[dict[str, Any]]) -> None:
    body = {"message_id": 501, "attachment_id": 77}
    assert client.post(URL, json=body).status_code == 401
    assert client.post(URL, json=body, headers=svc(issuer="omni-flows")).status_code == 401
    assert client.post(URL, json={"message_id": "x"}, headers=svc()).status_code == 422
    assert enqueued == []


def test_the_task_is_routed_to_its_own_queue() -> None:
    routes = celery_app.conf.task_routes
    assert routes["omni_ai.transcribe_voice_note"] == {"queue": "omni_ai_voice"}
    assert "app.voice.tasks" in celery_app.conf.include


class _Db:
    closed = False

    def close(self) -> None:
        self.closed = True


@pytest.fixture()
def wired(monkeypatch: pytest.MonkeyPatch) -> dict[str, Any]:
    state: dict[str, Any] = {"calls": [], "db": _Db(), "fail": 0}
    monkeypatch.setattr(tasks, "_session_factory", lambda: lambda: state["db"])

    def fake(
        db: Any, core: Any, note: VoiceNote, *, kit: Any, final_attempt: bool, **_: Any
    ) -> Any:
        state["calls"].append((note, final_attempt, kit))
        if state["fail"] > 0:
            state["fail"] -= 1
            raise Retry("busy")
        return {"status": "done"}

    monkeypatch.setattr(tasks, "transcribe_voice_note", fake)
    return state


def test_the_task_transcribes_with_the_server_engines(wired: dict[str, Any]) -> None:
    result = tasks.transcribe_voice_note_task.apply(args=[1, 501, 77])
    assert result.get() == {"status": "done"}
    note, final, kit = wired["calls"][0]
    assert note == VoiceNote(account_id=1, message_id=501, attachment_id=77)
    assert final is False
    assert isinstance(kit, ServerEngines)
    assert wired["db"].closed


def test_two_retries_then_the_last_attempt_reports(wired: dict[str, Any]) -> None:
    wired["fail"] = 2
    tasks.transcribe_voice_note_task.apply(args=[1, 501, 77])
    finals = [final for _, final, _ in wired["calls"]]
    assert finals == [False, False, True]


def test_retry_waits_grow() -> None:
    assert tasks.RETRY_COUNTDOWNS == (30, 120)
    assert tasks.transcribe_voice_note_task.max_retries == 2
    assert tasks.transcribe_voice_note_task.acks_late is True
