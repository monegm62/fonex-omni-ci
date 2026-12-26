"""The voice-note Celery task and the endpoint omni-core calls to start it (Phase 7 voice
add-on): own queue, two retries, never blocking omni-core."""

import os
import uuid
from typing import Any

import pytest
import redis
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
    assert enqueued == [{"args": [1, 501, 77], "queue": "omni_ai_voice", "priority": 0}]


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


class _Counts:
    """The few Redis calls the queue's fairness makes."""

    def __init__(self) -> None:
        self.kept: dict[str, int] = {}

    def incr(self, key: str) -> int:
        self.kept[key] = self.kept.get(key, 0) + 1
        return self.kept[key]

    def decr(self, key: str) -> int:
        self.kept[key] = self.kept.get(key, 0) - 1
        return self.kept[key]

    def expire(self, *_a: Any, nx: bool) -> None:
        assert nx  # a later note does not move the end of the count

    def delete(self, key: str) -> None:
        self.kept.pop(key, None)

    def close(self) -> None: ...


def test_a_company_with_many_waiting_notes_goes_further_back(
    enqueued: list[dict[str, Any]], monkeypatch: pytest.MonkeyPatch, wired: dict[str, Any]
) -> None:
    counts = _Counts()
    monkeypatch.setattr(tasks, "_redis", lambda: counts)
    for number in range(12):
        tasks.enqueue(1, number, None)
    tasks.enqueue(2, 100, None)
    assert [call["priority"] for call in enqueued] == [0, 3, 3, *[6] * 9, 0]

    wired["fail"] = 1  # tried twice, counted once
    for number in range(12):
        tasks.transcribe_voice_note_task.apply(args=[1, number, None])
    assert counts.kept == {f"{tasks.WAITING_KEY}:2": 1}


def test_a_note_is_queued_while_the_counts_cannot_be_read(
    enqueued: list[dict[str, Any]], monkeypatch: pytest.MonkeyPatch
) -> None:
    def down() -> Any:
        raise redis.ConnectionError("refused")

    monkeypatch.setattr(tasks, "_redis", down)
    tasks.enqueue(1, 1, None)
    assert enqueued[0]["priority"] == 0


@pytest.mark.skipif(not os.getenv("OMNI_AI_TEST_REDIS_URL"), reason="needs a Redis of its own")
def test_another_companys_note_is_taken_before_a_backlog(monkeypatch: pytest.MonkeyPatch) -> None:
    from kombu import Connection

    url = os.environ["OMNI_AI_TEST_REDIS_URL"]
    monkeypatch.setattr(tasks, "_redis", lambda: redis.Redis.from_url(url))
    # Names of its own: CI runs this test twice on one Redis.
    run = uuid.uuid4().hex
    monkeypatch.setattr(tasks, "QUEUE", f"voice_test_{run}")
    monkeypatch.setattr(tasks, "WAITING_KEY", f"voice_test_waiting_{run}")
    with Connection(url) as connection:
        for number in range(20):
            tasks.transcribe_voice_note_task.apply_async(
                args=[1, number, None],
                queue=tasks.QUEUE,
                priority=tasks._join_queue(1),
                connection=connection,
            )
        tasks.transcribe_voice_note_task.apply_async(
            args=[2, 100, None],
            queue=tasks.QUEUE,
            priority=tasks._join_queue(2),
            connection=connection,
        )
        queue = connection.SimpleQueue(tasks.QUEUE, no_ack=True)
        taken = [queue.get(timeout=5).payload[0] for _ in range(3)]
        queue.clear()
        queue.close()
    assert [(account, note) for account, note, _ in taken] == [(1, 0), (2, 100), (1, 1)]
