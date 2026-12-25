"""ASGI app: Streamable HTTP MCP endpoint at /mcp, optional bearer token, test-only helpers.

Environment:
  DEMO_STORE_HOST            bind address (default 127.0.0.1)
  DEMO_STORE_PORT            port (default 8765)
  DEMO_STORE_TOKEN           if set, every path except /health needs "Authorization: Bearer <token>"
  DEMO_STORE_TEST_ENDPOINTS  "0" hides /test/* (default on: this store is fake by design)
  DEMO_STORE_ALLOWED_HOSTS   comma list of Host values (e.g. "host.docker.internal:*") to turn on
                             DNS-rebinding protection when binding to a non-local address
"""

from __future__ import annotations

import hmac
import logging
import os
from typing import Any

from mcp.server.transport_security import TransportSecuritySettings
from starlette.requests import Request
from starlette.responses import JSONResponse, Response
from starlette.types import ASGIApp, Receive, Scope, Send

from demo_store_mcp.server import build_server
from demo_store_mcp.store import Store

log = logging.getLogger("demo_store_mcp")

PUBLIC_PATHS = frozenset({"/health"})


class BearerTokenMiddleware:
    """Reject HTTP requests without the configured bearer token (constant-time compare)."""

    def __init__(self, app: ASGIApp, token: str) -> None:
        self.app = app
        self.expected = f"Bearer {token}".encode()

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http" or scope["path"] in PUBLIC_PATHS:
            await self.app(scope, receive, send)
            return
        headers = dict(scope.get("headers") or [])
        supplied = headers.get(b"authorization", b"")
        if hmac.compare_digest(supplied, self.expected):
            await self.app(scope, receive, send)
            return
        response = JSONResponse(
            {"error": "unauthorized"},
            status_code=401,
            headers={"WWW-Authenticate": 'Bearer realm="demo-store"'},
        )
        await response(scope, receive, send)


def _transport_security(host: str, allowed_hosts: list[str]) -> TransportSecuritySettings | None:
    if allowed_hosts:
        return TransportSecuritySettings(allowed_hosts=allowed_hosts, allowed_origins=[])
    if host in ("127.0.0.1", "localhost", "::1"):
        return None  # SDK default: localhost-only DNS-rebinding protection
    # Bound to a LAN/docker address: Host headers vary, the bearer token is the guard.
    return TransportSecuritySettings(enable_dns_rebinding_protection=False)


def create_app(
    store: Store,
    *,
    token: str | None,
    test_endpoints: bool,
    host: str = "127.0.0.1",
    allowed_hosts: list[str] | None = None,
) -> Any:
    server = build_server(store)

    async def health(_: Request) -> Response:
        return JSONResponse({"status": "ok", "products": len(store.products)})

    # custom_route() is an untyped decorator factory; registering by call keeps mypy strict.
    server.custom_route("/health", methods=["GET"])(health)

    if test_endpoints:

        async def email_codes(request: Request) -> Response:
            email = request.query_params.get("email", "")
            return JSONResponse({"email": email.lower(), "code": store.latest_code(email)})

        async def reset(_: Request) -> Response:
            store.reset()
            return JSONResponse({"status": "reset"})

        server.custom_route("/test/email-codes", methods=["GET"])(email_codes)
        server.custom_route("/test/reset", methods=["POST"])(reset)

    app: Any = server.streamable_http_app(
        host=host, transport_security=_transport_security(host, allowed_hosts or [])
    )
    if token:
        app = BearerTokenMiddleware(app, token)
    return app


def main() -> None:
    import uvicorn

    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(name)s %(message)s")
    host = os.environ.get("DEMO_STORE_HOST", "127.0.0.1")
    port = int(os.environ.get("DEMO_STORE_PORT", "8765"))
    token = os.environ.get("DEMO_STORE_TOKEN") or None
    test_endpoints = os.environ.get("DEMO_STORE_TEST_ENDPOINTS", "1") != "0"
    allowed = [h for h in os.environ.get("DEMO_STORE_ALLOWED_HOSTS", "").split(",") if h]
    store = Store.seeded()
    if not token:
        log.warning("DEMO_STORE_TOKEN is not set: the MCP endpoint is open")
    log.info("demo store on http://%s:%d/mcp (test endpoints: %s)", host, port, test_endpoints)
    uvicorn.run(
        create_app(
            store, token=token, test_endpoints=test_endpoints, host=host, allowed_hosts=allowed
        ),
        host=host,
        port=port,
    )


if __name__ == "__main__":
    main()
