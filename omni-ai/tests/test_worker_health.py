"""Tests for Phase 11 F4 & G2–G4: Celery task stamping, Redis heartbeats, worker health."""

from __future__ import annotations

import json
import time

import pytest
from fastapi.testclient import TestClient

from app import worker_health
from app.celery_app import celery_app
from app.main import app
from app.service_token import issue

TEST_SECRET = "g4-service-token-secret-0123456789abcdef"


class _FakeRedis:
    def __init__(self) -> None:
        self.kv: dict[str, str] = {}
        self.lists: dict[str, list[bytes]] = {}

    def setex(self, key: str, _ttl: int, value: str) -> bool:
        self.kv[key] = value
        return True

    def scan_iter(self, match: str = "*", count: int = 50):  # noqa: ARG002
        prefix = match.rstrip("*")
        for k in list(self.kv.keys()):
            if k.startswith(prefix):
                yield k.encode("utf-8")

    def lindex(self, name: str, index: int) -> bytes | None:
        items = self.lists.get(name, [])
        if not items:
            return None
        try:
            return items[index]
        except IndexError:
            return None

    def close(self) -> None:
        return None


def _setup_env(monkeypatch: pytest.MonkeyPatch) -> tuple[_FakeRedis, dict[str, str]]:
    monkeypatch.setenv("OMNI_SERVICE_TOKEN_SECRET", TEST_SECRET)
    fake = _FakeRedis()
    monkeypatch.setattr(
        worker_health.redis.Redis,
        "from_url",
        classmethod(lambda cls, *_a, **_kw: fake),
    )
    token = issue(TEST_SECRET, issuer="omni-core", audience="omni-ai", account_id=1)
    return fake, {"Authorization": f"Bearer {token}"}


def test_g4_public_health_is_light_and_internal_worker_health_requires_service_token(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _fake, headers = _setup_env(monkeypatch)
    client = TestClient(app)

    pub = client.get("/health")
    assert pub.status_code == 200
    assert pub.json()["status"] == "ok"
    assert "worker" not in pub.json()

    assert client.get("/internal/worker-health").status_code == 401

    auth = client.get("/internal/worker-health", headers=headers)
    assert auth.status_code == 200
    body = auth.json()
    assert body["status"] == "down"
    assert set(body["missing_queues"]) == {"celery", "omni_ai_voice"}


def test_g3_dead_voice_worker_marks_status_down_and_names_missing_queue(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _fake, headers = _setup_env(monkeypatch)
    worker_health.write_worker_heartbeat("redis://unused", ["celery"], "worker-default")

    client = TestClient(app)
    resp = client.get("/internal/worker-health", headers=headers)
    assert resp.status_code == 200
    body = resp.json()
    assert body["status"] == "down"
    assert body["missing_queues"] == ["omni_ai_voice"]
    assert body["queues"]["celery"]["status"] == "ok"
    assert body["queues"]["omni_ai_voice"]["status"] == "down"

    monkeypatch.setenv("OMNI_AI_REQUIRED_QUEUES", "celery")
    resp_no_voice = client.get("/internal/worker-health", headers=headers)
    assert resp_no_voice.status_code == 200
    assert resp_no_voice.json()["status"] == "ok"
    assert resp_no_voice.json()["missing_queues"] == []


def test_g2_celery_built_message_carries_enqueued_at_and_measures_real_age(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    fake, headers = _setup_env(monkeypatch)
    worker_health.write_worker_heartbeat("redis://unused", ["celery"], "worker-default")
    worker_health.write_worker_heartbeat("redis://unused", ["omni_ai_voice"], "worker-voice")

    from celery.signals import before_task_publish

    msg = celery_app.amqp.as_task_v2(
        task_id="test-task-g2-1",
        name="omni_ai.ping",
        args=(),
        kwargs={},
    )
    msg_headers = dict(msg.headers)
    before_task_publish.send(sender="omni_ai.ping", headers=msg_headers, body=msg.body)
    assert "enqueued_at" in msg_headers
    msg_headers["enqueued_at"] = time.time() - 14.5
    envelope = json.dumps({"body": "", "headers": msg_headers, "properties": {}}).encode("utf-8")
    fake.lists["celery"] = [envelope]

    client = TestClient(app)
    resp = client.get("/internal/worker-health", headers=headers)
    assert resp.status_code == 200
    body = resp.json()
    assert body["status"] == "ok"
    assert body["queue_latency_sec"] is not None
    assert 13.5 <= body["queue_latency_sec"] <= 16.5
