"""FastAPI entry point for Fonex Omni Agentic AI service."""

import asyncio
import contextlib
import logging
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from datetime import UTC, datetime
from typing import Annotated, Any

from fastapi import Depends, FastAPI, Request
from fastapi.encoders import jsonable_encoder
from fastapi.exception_handlers import http_exception_handler
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse, Response
from starlette.exceptions import HTTPException
from starlette.types import ASGIApp, Message, Receive, Scope, Send

from app import SERVICE_NAME, SERVICE_VERSION, access_invalidation, error_codes, worker_health
from app.auth import AuthenticatedActor, get_current_actor
from app.config import Settings, get_settings
from app.context_keys import jwks
from app.custom_tools import startup_check
from app.routers import (
    agents,
    ai_channels,
    analytics,
    assist,
    custom_tools,
    evals,
    evaluations,
    inbox_approvals,
    knowledge_base,
    llm_settings,
    mcps,
    runtime,
    simulations,
    test_console,
    transcription_settings,
    writing,
)
from app.workspace import get_access_client

# A 20 MB knowledge-base upload plus its multipart framing; every other body is far smaller.
MAX_BODY_BYTES = 21 * 1024 * 1024


class _BodyTooLarge(Exception):
    pass


def _too_large() -> JSONResponse:
    return JSONResponse(error_codes.body("The request body is larger than 20 MB"), status_code=413)


class BodyLimit:
    """Refuses a body over the limit: a declared length before any of it is read or spooled
    to disk; a body without a length (chunked) as soon as the bytes read pass the limit. The
    app's own answer to the cut body is dropped and 413 is sent instead."""

    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        for name, value in scope["headers"]:
            if name == b"content-length" and value.isdigit() and int(value) > MAX_BODY_BYTES:
                await _too_large()(scope, receive, send)
                return
        received = 0
        too_large = started = False

        async def counted_receive() -> Message:
            nonlocal received, too_large
            message = await receive()
            if message["type"] == "http.request":
                received += len(message.get("body", b""))
                if received > MAX_BODY_BYTES:
                    too_large = True
                    raise _BodyTooLarge
            return message

        async def guarded_send(message: Message) -> None:
            nonlocal started
            if too_large:
                return
            if message["type"] == "http.response.start":
                started = True
            await send(message)

        try:
            await self.app(scope, counted_receive, guarded_send)
        except Exception:
            if not too_large:
                raise
        if too_large and not started:
            await _too_large()(scope, receive, send)


# HTTP clients log every request's full URL at INFO; keep them at WARNING.
for _name in ("httpx", "httpx2", "httpcore", "httpcore2", "mcp"):
    logging.getLogger(_name).setLevel(logging.WARNING)


@asynccontextmanager
async def _lifespan(_app: FastAPI) -> AsyncIterator[None]:
    # Design §8: in production custom tools run only inside bubblewrap in a systemd scope,
    # and both must answer; otherwise the service stops before it takes a request.
    settings = get_settings()
    startup_check(settings)
    # One per process: each uvicorn worker has its own cache.
    listener = asyncio.create_task(
        access_invalidation.listen(settings.redis_url, get_access_client(settings))
    )
    try:
        yield
    finally:
        listener.cancel()
        # A slow close of a dead connection must not fail the shutdown.
        with contextlib.suppress(asyncio.CancelledError, TimeoutError):
            await asyncio.wait_for(listener, timeout=5)


# nginx publishes this service under /ai/: no page lists its addresses to a stranger.
app = FastAPI(
    title="Fonex Omni AI Service",
    version=SERVICE_VERSION,
    lifespan=_lifespan,
    docs_url=None,
    redoc_url=None,
    openapi_url=None,
)
app.add_middleware(BodyLimit)


@app.exception_handler(RequestValidationError)
async def _validation_error(_request: Request, exc: RequestValidationError) -> JSONResponse:
    """422 without the rejected input: a body may carry a header value, a key or a token."""
    errors = [
        {k: v for k, v in e.items() if k not in ("input", "ctx")}
        | {"code": error_codes.find(str(e.get("msg", "")).removeprefix("Value error, "))[0]}
        for e in exc.errors()
    ]
    return JSONResponse({"detail": jsonable_encoder(errors)}, status_code=422)


@app.exception_handler(HTTPException)
async def _refused(request: Request, exc: HTTPException) -> Response:
    """The sentence as always, and beside it the code that the web app reads."""
    if not isinstance(exc.detail, str):
        return await http_exception_handler(request, exc)
    return JSONResponse(error_codes.body(exc.detail), exc.status_code, headers=exc.headers)


CurrentActor = Annotated[AuthenticatedActor, Depends(get_current_actor)]
app.include_router(llm_settings.router)
app.include_router(transcription_settings.router)
app.include_router(agents.router)
app.include_router(test_console.router)
app.include_router(test_console.approvals)
app.include_router(knowledge_base.router)
app.include_router(mcps.router)
app.include_router(custom_tools.router)
app.include_router(ai_channels.router)
app.include_router(runtime.router)
app.include_router(analytics.router)
app.include_router(evals.router)
app.include_router(simulations.router)
app.include_router(evaluations.router)
app.include_router(assist.router)
app.include_router(writing.router)
app.include_router(inbox_approvals.router)


@app.get("/health")
async def health() -> dict[str, Any]:
    return {
        "status": "ok",
        "service": SERVICE_NAME,
        "version": SERVICE_VERSION,
        "timestamp": datetime.now(UTC).isoformat(),
    }


@app.get("/internal/worker-health")
def internal_worker_health(
    request: Request,
    settings: Annotated[Settings, Depends(get_settings)],
) -> JSONResponse:
    """Service-token protected worker heartbeat and queue-age report (Phase 11 G3–G4)."""
    from app.service_token import ServiceTokenError, verify

    auth_header = request.headers.get("authorization", "")
    token = auth_header[7:].strip() if auth_header.lower().startswith("bearer ") else ""
    try:
        verify(token, settings.omni_service_token_secret, audience="omni-ai", issuer="omni-core")
    except ServiceTokenError:
        return JSONResponse(error_codes.body("Unauthorized"), status_code=401)
    return JSONResponse(worker_health.check_worker_health())


@app.get("/.well-known/jwks.json")
def context_token_keys(settings: Annotated[Settings, Depends(get_settings)]) -> dict[str, Any]:
    """The public key of custom-tool context tokens (``OMNI_JWT``), for the tools' own
    backends. Public by design: no login, no workspace."""
    return jwks(production=settings.is_production)


@app.get("/v1/info")
def info(actor: CurrentActor) -> dict[str, str]:
    return {
        "service": SERVICE_NAME,
        "version": SERVICE_VERSION,
        "actor_email": actor.email,
    }
