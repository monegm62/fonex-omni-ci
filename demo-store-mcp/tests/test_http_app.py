"""The ASGI app: bearer token, test-only endpoints, and a real Streamable HTTP round trip."""

from __future__ import annotations

import socket
import threading
import time
from collections.abc import Iterator

import httpx2
import pytest
import uvicorn
from mcp import Client
from mcp.client.streamable_http import streamable_http_client
from starlette.testclient import TestClient

from demo_store_mcp.app import create_app
from demo_store_mcp.store import Store

TOKEN = "demo-token-for-tests"


def _client(store: Store, token: str | None = TOKEN, test_endpoints: bool = True) -> TestClient:
    return TestClient(create_app(store, token=token, test_endpoints=test_endpoints))


def test_health_needs_no_token(store: Store) -> None:
    with _client(store) as http:
        response = http.get("/health")
    assert response.status_code == 200
    assert response.json()["status"] == "ok"


def test_mcp_endpoint_rejects_a_missing_or_wrong_token(store: Store) -> None:
    with _client(store) as http:
        assert http.post("/mcp", json={}).status_code == 401
        wrong = http.post("/mcp", json={}, headers={"Authorization": "Bearer nope"})
        assert wrong.status_code == 401
        assert wrong.headers["www-authenticate"].startswith("Bearer")


def test_mcp_endpoint_passes_the_right_token_through(store: Store) -> None:
    with _client(store) as http:
        response = http.post("/mcp", json={}, headers={"Authorization": f"Bearer {TOKEN}"})
    assert response.status_code != 401


def test_no_token_configured_means_open(store: Store) -> None:
    with _client(store, token=None) as http:
        assert http.get("/test/email-codes", params={"email": "a@example.com"}).status_code == 200


def test_email_codes_endpoint_shows_the_latest_code(store: Store) -> None:
    store.send_email_code("reader@example.com", "01000000401")
    expected = store.latest_code("reader@example.com")
    with _client(store) as http:
        response = http.get(
            "/test/email-codes",
            params={"email": "Reader@Example.com"},
            headers={"Authorization": f"Bearer {TOKEN}"},
        )
    assert response.status_code == 200
    assert response.json()["code"] == expected


def test_test_endpoints_need_the_token(store: Store) -> None:
    with _client(store) as http:
        assert http.get("/test/email-codes", params={"email": "x@example.com"}).status_code == 401
        assert http.post("/test/reset").status_code == 401


def test_reset_restores_the_seed(store: Store) -> None:
    store.products["NV-LT-101"].stock_qty = 0
    with _client(store) as http:
        response = http.post("/test/reset", headers={"Authorization": f"Bearer {TOKEN}"})
    assert response.status_code == 200
    assert store.products["NV-LT-101"].stock_qty > 0


def test_test_endpoints_can_be_switched_off(store: Store) -> None:
    with _client(store, test_endpoints=False) as http:
        headers = {"Authorization": f"Bearer {TOKEN}"}
        response = http.get("/test/email-codes", params={"email": "x@example.com"}, headers=headers)
        assert response.status_code == 404


def _free_port() -> int:
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        return int(sock.getsockname()[1])


@pytest.fixture
def live_url(store: Store) -> Iterator[str]:
    port = _free_port()
    config = uvicorn.Config(
        create_app(store, token=TOKEN, test_endpoints=True),
        host="127.0.0.1",
        port=port,
        log_level="warning",
    )
    server = uvicorn.Server(config)
    thread = threading.Thread(target=server.run, daemon=True)
    thread.start()
    deadline = time.monotonic() + 10
    while not server.started:
        if time.monotonic() > deadline:
            raise RuntimeError("uvicorn did not start")
        time.sleep(0.05)
    yield f"http://127.0.0.1:{port}/mcp"
    server.should_exit = True
    thread.join(timeout=10)


@pytest.mark.anyio
async def test_streamable_http_round_trip_with_bearer_header(live_url: str) -> None:
    headers = {"Authorization": f"Bearer {TOKEN}"}
    async with (
        httpx2.AsyncClient(headers=headers) as http,
        Client(streamable_http_client(live_url, http_client=http)) as client,
    ):
        tools = await client.list_tools()
        assert len(tools.tools) == 7
        result = await client.call_tool("check_items", {"skus": ["NV-LT-101"]})
    assert not result.is_error
    assert result.structured_content is not None
    assert result.structured_content["items"][0]["price_egp"] == 28999
