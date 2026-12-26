"""Real Celery worker liveness and queue age probe for omni-ai (Phase 11 F4, G2–G4).

Workers write a Redis heartbeat key per queue (``omni_ai:worker_hb:<queue>:<host>``) with a
60 s TTL. ``check_worker_health()`` only reads those keys and the oldest queued task's
``enqueued_at`` header (stamped by ``before_task_publish`` in ``celery_app.py``): no RPC
ping, no waiting on busy workers, and every required queue must have a live worker.
"""

from __future__ import annotations

import json
import logging
import os
import threading
import time
from datetime import datetime
from typing import Any

import redis
from kombu.transport.redis import PRIORITY_STEPS, Channel

from app.config import get_settings

log = logging.getLogger(__name__)

DEFAULT_REQUIRED_QUEUES: tuple[str, ...] = ("celery", "omni_ai_voice")
HEARTBEAT_KEY_PREFIX = "omni_ai:worker_hb"
HEARTBEAT_TTL_SECONDS = 60
HEARTBEAT_INTERVAL_SECONDS = 20.0
REDIS_TIMEOUT_SECONDS = 0.5

_hb_stop = threading.Event()
_hb_thread: threading.Thread | None = None


def required_queues() -> list[str]:
    raw = os.getenv("OMNI_AI_REQUIRED_QUEUES")
    if raw is None:
        return list(DEFAULT_REQUIRED_QUEUES)
    parsed = [q.strip() for q in raw.split(",") if q.strip()]
    return parsed if parsed else list(DEFAULT_REQUIRED_QUEUES)


def write_worker_heartbeat(
    redis_url: str, queues: list[str], hostname: str, now_ts: float | None = None
) -> None:
    """Writes one TTL heartbeat key per queue consumed by this worker process."""
    ts = str(round(now_ts if now_ts is not None else time.time(), 3))
    client = redis.Redis.from_url(
        redis_url,
        socket_connect_timeout=REDIS_TIMEOUT_SECONDS,
        socket_timeout=REDIS_TIMEOUT_SECONDS,
    )
    try:
        for queue in queues:
            client.setex(f"{HEARTBEAT_KEY_PREFIX}:{queue}:{hostname}", HEARTBEAT_TTL_SECONDS, ts)
    except Exception:
        pass
    finally:
        client.close()


def _extract_worker_queues(sender: Any) -> list[str]:
    """Extract the real queue names from a Celery worker_ready sender (Consumer).

    Celery's ``worker_ready`` signal passes the ``Consumer`` directly (``sender.task_consumer``),
    not a wrapper with ``sender.consumer``. Never fall back to ``["celery"]``: if queues cannot
    be read, return ``[]`` so no misleading heartbeat is written.
    """
    queues: list[str] = []
    try:
        task_consumer = getattr(sender, "task_consumer", None)
        if task_consumer is None:
            consumer = getattr(sender, "consumer", None)
            task_consumer = getattr(consumer, "task_consumer", None)
        if task_consumer is not None and getattr(task_consumer, "queues", None):
            queues = [q.name for q in task_consumer.queues if getattr(q, "name", None)]
    except Exception:
        queues = []
    return queues


def start_heartbeat_loop(sender: Any) -> None:
    """Starts a single daemon thread refreshing this worker's Redis heartbeat keys every 20 s."""
    global _hb_thread
    if _hb_thread is not None and _hb_thread.is_alive():
        return
    _hb_stop.clear()
    hostname = str(getattr(sender, "hostname", None) or os.getenv("HOSTNAME", "worker"))
    queues = _extract_worker_queues(sender)
    if not queues:
        log.error("Could not determine Celery worker queues for %s; skipping heartbeat", hostname)
        return
    redis_url = get_settings().redis_url
    write_worker_heartbeat(redis_url, queues, hostname)

    def _loop() -> None:
        while not _hb_stop.wait(HEARTBEAT_INTERVAL_SECONDS):
            write_worker_heartbeat(redis_url, queues, hostname)

    _hb_thread = threading.Thread(target=_loop, name="omni-ai-worker-hb", daemon=True)
    _hb_thread.start()


def stop_heartbeat_loop() -> None:
    _hb_stop.set()


def _parse_task_age_seconds(raw_item: bytes | str, now_ts: float) -> float | None:
    try:
        payload = json.loads(raw_item.decode("utf-8") if isinstance(raw_item, bytes) else raw_item)
    except (ValueError, UnicodeDecodeError):
        return None
    if not isinstance(payload, dict):
        return None

    headers = payload.get("headers")
    if not isinstance(headers, dict):
        props = payload.get("properties")
        headers = props.get("headers") if isinstance(props, dict) else None
    if not isinstance(headers, dict):
        return None

    for key in ("enqueued_at", "eta"):
        val = headers.get(key)
        if isinstance(val, (int, float)):
            return max(0.0, round(now_ts - float(val), 2))
        if isinstance(val, str) and val.strip():
            try:
                dt = datetime.fromisoformat(val.replace("Z", "+00:00"))
                return max(0.0, round(now_ts - dt.timestamp(), 2))
            except ValueError:
                continue
    return None


def _read_queue_state(client: redis.Redis, queue: str, now_ts: float) -> dict[str, Any]:
    pattern = f"{HEARTBEAT_KEY_PREFIX}:{queue}:*"
    alive = sum(1 for _ in client.scan_iter(match=pattern, count=50))
    # Redis keeps one list for each priority (``app.voice.tasks``); 0 has the plain name.
    names = [f"{queue}{Channel.sep}{step}" if step else queue for step in PRIORITY_STEPS]
    waiting = [item for item in (client.lindex(name, -1) for name in names) if item is not None]
    ages = [_parse_task_age_seconds(item, now_ts) for item in waiting]
    known = [age for age in ages if age is not None]
    latency = max(known) if known else (None if ages else 0.0)
    return {
        "status": "ok" if alive > 0 else "down",
        "alive_workers": alive,
        "queue_latency_sec": latency,
    }


def check_worker_health() -> dict[str, Any]:
    """Reads per-queue worker heartbeats and real oldest-task age from Redis (no RPC ping)."""
    settings = get_settings()
    req = required_queues()
    now_ts = time.time()
    client = redis.Redis.from_url(
        settings.redis_url,
        socket_connect_timeout=REDIS_TIMEOUT_SECONDS,
        socket_timeout=REDIS_TIMEOUT_SECONDS,
    )
    try:
        queues_map: dict[str, dict[str, Any]] = {}
        missing: list[str] = []
        total_alive = 0
        max_latency: float | None = None
        unknown_latency = False

        for queue in req:
            state = _read_queue_state(client, queue, now_ts)
            queues_map[queue] = state
            total_alive += int(state["alive_workers"])
            if state["status"] != "ok":
                missing.append(queue)
            lat = state["queue_latency_sec"]
            if lat is None:
                unknown_latency = True
            else:
                max_latency = lat if max_latency is None else max(max_latency, float(lat))

        overall_latency = None if (unknown_latency and max_latency is None) else max_latency
        try:
            voice_err = client.get("omni_ai:voice_engine_error:cohere_nano")
        except Exception:
            voice_err = None
        voice_engine_issue = "cohere_nano_unavailable" if voice_err else None
        return {
            "status": "ok" if not missing else "down",
            "required_queues": req,
            "missing_queues": missing,
            "alive_workers": total_alive,
            "queues": queues_map,
            "queue_latency_sec": overall_latency,
            "voice_engine_issue": voice_engine_issue,
        }
    except Exception:
        return {
            "status": "down",
            "required_queues": req,
            "missing_queues": list(req),
            "alive_workers": 0,
            "queues": {
                q: {"status": "down", "alive_workers": 0, "queue_latency_sec": None} for q in req
            },
            "queue_latency_sec": None,
            "voice_engine_issue": None,
        }
    finally:
        client.close()
