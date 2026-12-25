"""omni-core publishes role changes and removals; the cached workspace access is dropped."""

import asyncio
import json
import logging
import time
from collections.abc import Callable
from typing import Annotated, Any

import httpx
import pytest
from redis.exceptions import ConnectionError as RedisConnectionError

from app.access_invalidation import handle_message, listen
from app.auth import AuthenticatedActor
from app.config import Settings
from app.workspace import WorkspaceAccessClient, WorkspaceActor, require_workspace_role

ACTOR = AuthenticatedActor("sub-9", "sup@demo.local", "supervisor")
OTHER = AuthenticatedActor("sub-10", "other@demo.local", "supervisor")


def _access(
    calls: list[str], during_fetch: Callable[[WorkspaceAccessClient], None] | None = None
) -> WorkspaceAccessClient:
    """sub-9 is user 77 and sub-10 is user 78, in every workspace."""

    def handler(request: httpx.Request) -> httpx.Response:
        sub = request.url.params["sub"]
        calls.append(sub)
        if during_fetch and len(calls) == 1:
            during_fetch(access)
        user_id = 77 if sub == "sub-9" else 78
        return httpx.Response(200, json={"account_id": 5, "user_id": user_id, "role": "admin"})

    access = WorkspaceAccessClient(
        Settings(omni_core_url="http://core.test", omni_service_token_secret="ws-secret"),
        client=httpx.Client(transport=httpx.MockTransport(handler)),
    )
    return access


def _event(account_id: object = 5, user_id: object = 77) -> bytes:
    body = {"account_id": account_id, "user_id": user_id, "reason": "removed", "at": "x"}
    return json.dumps(body).encode()


def test_a_message_drops_that_member_only() -> None:
    calls: list[str] = []
    access = _access(calls)
    access.resolve(ACTOR, 5)
    access.resolve(OTHER, 5)
    handle_message(_event(), access)
    access.resolve(ACTOR, 5)
    access.resolve(OTHER, 5)
    assert calls == ["sub-9", "sub-10", "sub-9"]


def test_the_same_user_of_another_workspace_is_kept() -> None:
    calls: list[str] = []
    access = _access(calls)
    access.resolve(ACTOR, 5)
    handle_message(_event(account_id=6), access)
    access.resolve(ACTOR, 5)
    assert calls == ["sub-9"]


@pytest.mark.parametrize(
    "data",
    [
        b"not json",
        b"[1,2]",
        b'{"account_id":5}',
        b"\xff",
        _event(user_id="77"),
        _event(user_id=True),
        _event(user_id=0),
    ],
)
def test_a_malformed_message_is_logged_once_and_ignored(
    data: bytes, caplog: pytest.LogCaptureFixture
) -> None:
    calls: list[str] = []
    access = _access(calls)
    access.resolve(ACTOR, 5)
    with caplog.at_level(logging.WARNING):
        handle_message(data, access)
    access.resolve(ACTOR, 5)
    assert calls == ["sub-9"]
    assert [r.getMessage() for r in caplog.records] == [
        "Ignored a malformed access invalidation message"
    ]


@pytest.mark.parametrize("data", [_event(), _event(user_id=99)])
def test_a_lookup_in_flight_is_not_cached_after_a_message(data: bytes) -> None:
    calls: list[str] = []
    access = _access(calls, during_fetch=lambda a: handle_message(data, a))
    access.resolve(ACTOR, 5)
    access.resolve(ACTOR, 5)
    assert len(calls) == 2


class _FakeRedis:
    """One connection: the given pub/sub messages, then it is lost or stays quiet."""

    def __init__(self, messages: list[dict[str, Any]], lose: bool) -> None:
        self.messages, self.lose = messages, lose
        self.channels: tuple[str, ...] = ()

    async def __aenter__(self) -> "_FakeRedis":
        return self

    async def __aexit__(self, *_exc: object) -> None:
        return None

    def pubsub(self) -> "_FakeRedis":
        return self

    async def subscribe(self, *channels: str) -> None:
        self.channels = channels

    async def get_message(self, timeout: float) -> dict[str, Any] | None:
        if self.messages:
            return self.messages.pop(0)
        if self.lose:
            raise RedisConnectionError("lost")
        await asyncio.sleep(0.01)
        return None


SUBSCRIBED = {"type": "subscribe", "data": 1}


async def _until(done: Callable[[], bool]) -> None:
    deadline = time.monotonic() + 2
    while not done():
        assert time.monotonic() < deadline, "timed out"
        await asyncio.sleep(0.005)


def test_listens_reconnects_and_drops_everything_on_each_subscription() -> None:
    calls: list[str] = []
    access = _access(calls)
    first = _FakeRedis([SUBSCRIBED], lose=True)
    second = _FakeRedis([], lose=False)
    connections = [first, second]

    async def run() -> None:
        task = asyncio.create_task(
            listen("redis://x", access, connect=lambda _url: connections.pop(0), retry_delay=0.05)
        )
        await _until(lambda: not first.messages)
        access.resolve(ACTOR, 5)  # cached while the connection is about to drop
        await _until(lambda: not connections)
        second.messages.append(SUBSCRIBED)
        await _until(lambda: not second.messages)
        access.resolve(ACTOR, 5)
        assert len(calls) == 2
        second.messages.append({"type": "message", "data": _event()})
        await _until(lambda: not second.messages)
        access.resolve(ACTOR, 5)
        task.cancel()
        with pytest.raises(asyncio.CancelledError):
            await task

    asyncio.run(run())
    assert len(calls) == 3
    # redis-namespace in omni-core publishes under "alfred:".
    assert set(second.channels) == {"omni:access:invalidate", "alfred:omni:access:invalidate"}


def test_the_app_starts_answers_and_stops_without_redis(monkeypatch: pytest.MonkeyPatch) -> None:
    from fastapi.testclient import TestClient

    from app import main, workspace

    settings = Settings(redis_url="redis://127.0.0.1:1/0")
    monkeypatch.setattr(main, "get_settings", lambda: settings)
    monkeypatch.setattr(workspace, "_access_client", None)
    started = time.monotonic()
    with TestClient(main.app) as client:
        assert client.get("/health").status_code == 200
        assert workspace._access_client is not None
    assert time.monotonic() - started < 5


def test_a_removed_member_gets_403_within_a_second(monkeypatch: pytest.MonkeyPatch) -> None:
    """Design §9 S1: the whole app, from the published message to the refused request."""
    from fastapi import Depends
    from fastapi.testclient import TestClient

    from app import access_invalidation, main, workspace
    from app.auth import get_current_actor

    removed = False

    def core(_request: httpx.Request) -> httpx.Response:
        if removed:
            return httpx.Response(404)
        return httpx.Response(200, json={"account_id": 5, "user_id": 77, "role": "agent"})

    settings = Settings(omni_core_url="http://core.test", omni_service_token_secret="ws-secret")
    redis = _FakeRedis([SUBSCRIBED], lose=False)
    transport = httpx.MockTransport(core)
    access = WorkspaceAccessClient(settings, client=httpx.Client(transport=transport))
    monkeypatch.setattr(main, "get_settings", lambda: settings)
    monkeypatch.setattr(access_invalidation.Redis, "from_url", lambda *_a, **_k: redis)
    monkeypatch.setattr(workspace, "_access_client", access)
    monkeypatch.setitem(main.app.dependency_overrides, get_current_actor, lambda: ACTOR)
    monkeypatch.setattr(main.app.router, "routes", list(main.app.router.routes))

    def member(
        actor: Annotated[WorkspaceActor, Depends(require_workspace_role("agent"))],
    ) -> dict[str, int]:
        return {"user_id": actor.user_id}

    main.app.add_api_route("/test/member", member)
    headers = {"X-Omni-Workspace-Id": "5"}
    with TestClient(main.app) as client:
        deadline = time.monotonic() + 2
        while redis.messages:  # not yet subscribed
            assert time.monotonic() < deadline
            time.sleep(0.005)
        assert client.get("/test/member", headers=headers).status_code == 200
        removed = True
        assert client.get("/test/member", headers=headers).status_code == 200  # still cached
        published = time.monotonic()
        redis.messages.append({"type": "message", "data": _event()})
        while client.get("/test/member", headers=headers).status_code != 403:
            assert time.monotonic() - published < 1, "still allowed after a second"
            time.sleep(0.01)
