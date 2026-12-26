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


def test_h9b_extract_worker_queues_reads_consumer_directly_and_never_defaults_to_celery(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """H9b: Celery worker_ready passes Consumer directly (sender.task_consumer); unknown
    senders must return [] and write NO heartbeat rather than faking 'celery'."""
    from types import SimpleNamespace

    fake, _headers = _setup_env(monkeypatch)
    # Real Celery Consumer shape: has task_consumer directly, NO .consumer attribute
    voice_consumer = SimpleNamespace(
        hostname="voice@host1",
        task_consumer=SimpleNamespace(queues=[SimpleNamespace(name="omni_ai_voice")]),
    )
    assert worker_health._extract_worker_queues(voice_consumer) == ["omni_ai_voice"]

    # Unknown / broken sender must return [] and write NO heartbeat
    broken_sender = SimpleNamespace(hostname="broken@host1")
    assert worker_health._extract_worker_queues(broken_sender) == []
    worker_health.stop_heartbeat_loop()
    monkeypatch.setattr(worker_health, "_hb_thread", None)
    worker_health.start_heartbeat_loop(broken_sender)
    assert fake.kv == {}


def test_h9b_real_celery_voice_worker_writes_omni_ai_voice_heartbeat_only() -> None:
    """H9b: Start a real Celery worker with -Q omni_ai_voice against Redis and verify
    the heartbeat key is written under omni_ai_voice and NOT under celery."""
    import os
    import subprocess
    import sys

    import redis

    redis_url = os.getenv("OMNI_AI_TEST_REDIS_URL", "")
    if not redis_url:
        pytest.skip("needs OMNI_AI_TEST_REDIS_URL (Redis)")

    r = redis.Redis.from_url(redis_url)
    for k in r.scan_iter(match="omni_ai:worker_hb:*"):
        r.delete(k)

    env = {**os.environ, "REDIS_URL": redis_url}
    proc = subprocess.Popen(
        [
            sys.executable,
            "-m",
            "celery",
            "-A",
            "app.celery_app",
            "worker",
            "-Q",
            "omni_ai_voice",
            "--pool=solo",
            "--concurrency=1",
            "-n",
            "h9b-voice@test",
            "--loglevel=warning",
        ],
        env=env,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
    )
    try:
        deadline = time.monotonic() + 20.0
        voice_keys: list[bytes] = []
        while time.monotonic() < deadline:
            voice_keys = list(r.scan_iter(match="omni_ai:worker_hb:omni_ai_voice:*"))
            if voice_keys:
                break
            time.sleep(0.3)
        celery_keys = list(r.scan_iter(match="omni_ai:worker_hb:celery:*"))
        assert voice_keys, "Real Celery -Q omni_ai_voice worker did not write omni_ai_voice hb"
        assert celery_keys == [], f"Voice worker must NOT write celery heartbeat: {celery_keys}"
    finally:
        proc.terminate()
        try:
            proc.wait(timeout=5)
        except subprocess.TimeoutExpired:
            proc.kill()
        for k in r.scan_iter(match="omni_ai:worker_hb:*"):
            r.delete(k)
        r.close()


def test_the_queue_age_counts_the_notes_that_wait_further_back() -> None:
    fake = _FakeRedis()
    now = time.time()
    late = json.dumps({"headers": {"enqueued_at": now - 90}}).encode()
    fake.lists["omni_ai_voice\x06\x169"] = [late]
    state = worker_health._read_queue_state(fake, "omni_ai_voice", now)  # type: ignore[arg-type]
    assert state["queue_latency_sec"] == 90
