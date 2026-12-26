"""The only place omni-ai talks to MCP servers (official ``mcp`` SDK 2.x, client side).

- One session per call: no connection outlives the call, so a web or worker thread never
  keeps a server's stream open. Every call is bounded by ``CALL_TIMEOUT_SECONDS``.
- Transports: Streamable HTTP and SSE; stdio only when ``OMNI_AI_ALLOW_STDIO_MCP=true``.
- Production: the URL must pass ``check_public_https``, and every connection goes through
  ``PublicOnlyAsyncTransport`` (resolve once, refuse non-public answers, connect to the address
  that was checked). The SDK follows a redirect only within the endpoint's origin.
- Header values are decrypted here only, and never come back: results and error messages
  are scrubbed of them, and only exception type names are logged.
"""

import json
import logging
import shlex
from collections.abc import AsyncIterator, Awaitable, Callable
from contextlib import AbstractAsyncContextManager, AsyncExitStack, asynccontextmanager
from dataclasses import dataclass
from typing import Any, cast
from urllib.parse import urlsplit

import anyio
import anyio.to_thread
import httpx2
from mcp import Client, StdioServerParameters
from mcp.client.sse import sse_client
from mcp.client.stdio import stdio_client
from mcp.client.streamable_http import streamable_http_client
from mcp.shared.exceptions import MCPError
from mcp_types import CallToolResult, RequestParamsMeta, TextContent, ToolAnnotations

from app import net
from app.config import get_settings
from app.models import McpConnection
from app.secret_box import SecretBoxError, decrypt_string, encrypt_string, resolve_key

logger = logging.getLogger(__name__)
CALL_TIMEOUT_SECONDS = 30.0
CONNECT_TIMEOUT_SECONDS = 5.0
RESULT_CHARS = 8000
TRUNCATED = "\n[truncated]"
MAX_TOOLS = 200
MAX_PAGES = 20
HTTP_TRANSPORTS = frozenset({"streamable_http", "sse"})
UNREACHABLE_MESSAGE = "The MCP server could not be reached"
TIMEOUT_MESSAGE = "The MCP server did not answer in time"
STDIO_OFF_MESSAGE = "stdio MCP servers are turned off on this installation"
HEADERS_UNREADABLE_MESSAGE = "The saved header values cannot be read; enter them again"
TOOL_ERROR_MESSAGE = "The tool returned an error"
REFUSED_MESSAGE = "The MCP server refused the request; check the URL and the headers"
SDK_HTTP_ERROR = "Server returned an error response"
TransportOpener = Callable[[bool], AbstractAsyncContextManager[httpx2.AsyncBaseTransport]]


class McpCallError(Exception):
    """A list or call failed. The message is safe to show and to store in a step row."""


@dataclass(frozen=True)
class ToolInfo:
    name: str
    description: str
    input_schema: dict[str, Any]
    read_only: bool = False  # a missing hint means "may change something"


def _read_only(annotations: ToolAnnotations | None) -> bool:
    if annotations is None:
        return False
    return annotations.read_only_hint is True and annotations.destructive_hint is not True


class PublicOnlyAsyncTransport(httpx2.AsyncBaseTransport):
    """``app.net.PublicOnlyTransport`` for the SDK's async httpx2 client. The caller's request
    is left as it is; a copy addressed to the checked IP goes to the inner transport."""

    def __init__(self, inner: httpx2.AsyncBaseTransport | None = None) -> None:
        self._inner = inner or httpx2.AsyncHTTPTransport()

    async def handle_async_request(self, request: httpx2.Request) -> httpx2.Response:
        host = request.url.host
        if net.allowed_internal(host):
            return await self._inner.handle_async_request(request)
        port = request.url.port or (443 if request.url.scheme == "https" else 80)
        literal = net._literal(host)
        try:
            addresses = (
                [literal]
                if literal is not None
                else await anyio.to_thread.run_sync(net._resolve, host, port)
            )
        except net.AddressNotResolved as exc:
            raise httpx2.ConnectError(net.UNRESOLVED_MESSAGE, request=request) from exc
        if not all(net.is_public_ip(ip) for ip in addresses):
            raise httpx2.ConnectError("The address is not a public address", request=request)
        if literal is not None:
            return await self._inner.handle_async_request(request)
        extensions = dict(request.extensions)
        if request.url.scheme == "https":
            extensions["sni_hostname"] = host
        pinned = httpx2.Request(
            request.method,
            request.url.copy_with(host=str(addresses[0])),
            headers=request.headers,
            stream=request.stream,
            extensions=extensions,
        )
        return await self._inner.handle_async_request(pinned)

    async def aclose(self) -> None:
        await self._inner.aclose()


@asynccontextmanager
async def _default_transport(production: bool) -> AsyncIterator[httpx2.AsyncBaseTransport]:
    inner = httpx2.AsyncHTTPTransport()
    yield PublicOnlyAsyncTransport(inner) if net.guard_on(production) else inner


# Replaced in tests by an in-process server; the client that uses it closes it.
open_transport: TransportOpener = _default_transport


def seal_header(name: str, value: str, *, production: bool) -> dict[str, str]:
    """One saved header: the name in the clear, the value in its own envelope."""
    return {"name": name, "value_enc": encrypt_string(value, resolve_key(production=production))}


def _headers(conn: McpConnection, production: bool) -> dict[str, str]:
    saved = conn.headers_enc or []
    if not saved:
        return {}
    key = resolve_key(production=production)
    try:
        return {str(h["name"]): decrypt_string(str(h["value_enc"]), key) for h in saved}
    except (SecretBoxError, KeyError) as exc:
        raise McpCallError(HEADERS_UNREADABLE_MESSAGE) from exc


def _secrets(headers: dict[str, str]) -> list[str]:
    """Header values and their last word (the token of "Bearer <token>"), longest first."""
    found = set()
    for value in headers.values():
        if len(value) >= 4:
            found.add(value)
        last = value.split()[-1] if value.split() else ""
        if len(last) >= 8:
            found.add(last)
    return sorted(found, key=len, reverse=True)


def _scrub(text: str, secrets: list[str]) -> str:
    for secret in secrets:
        text = text.replace(secret, "***")
    return text


def _check_address(conn: McpConnection, production: bool) -> str:
    """https and no private literal or local name, without a DNS lookup here: the connection's
    transport resolves the name and refuses a non-public answer (one lookup, at connect)."""
    url = conn.url or ""
    parts = urlsplit(url)
    host = (parts.hostname or "").lower()
    if not net.guard_on(production) or net.allowed_internal(host):
        return url
    if parts.scheme != "https" or not host:
        raise McpCallError("Server URL must use https")
    literal = net._literal(host)
    public = net.is_public_ip(literal) if literal is not None else not net._local_name(host)
    if not public:
        raise McpCallError("Server URL must be a public https address")
    return url


@asynccontextmanager
async def _session(
    conn: McpConnection, headers: dict[str, str], production: bool, limit: float
) -> AsyncIterator[Client]:
    async with AsyncExitStack() as stack:
        if conn.transport == "stdio":
            if not get_settings().omni_ai_allow_stdio_mcp:
                raise McpCallError(STDIO_OFF_MESSAGE)
            argv = shlex.split(conn.command or "")
            if not argv:
                raise McpCallError("The server has no command")
            target: Any = stdio_client(StdioServerParameters(command=argv[0], args=argv[1:]))
        elif conn.transport in HTTP_TRANSPORTS:
            url = _check_address(conn, production)
            transport = await stack.enter_async_context(open_transport(production))
            timeout = httpx2.Timeout(limit, connect=min(limit, CONNECT_TIMEOUT_SECONDS))
            if conn.transport == "sse":

                def factory(
                    headers: dict[str, str] | None = None,
                    timeout: httpx2.Timeout | None = None,
                    auth: httpx2.Auth | None = None,
                ) -> httpx2.AsyncClient:
                    return httpx2.AsyncClient(
                        headers=headers, timeout=timeout, auth=auth, transport=transport
                    )

                target = sse_client(
                    url,
                    headers=headers,
                    timeout=limit,
                    sse_read_timeout=limit,
                    httpx_client_factory=factory,
                )
            else:
                http = await stack.enter_async_context(
                    httpx2.AsyncClient(headers=headers, timeout=timeout, transport=transport)
                )
                target = streamable_http_client(url, http_client=http)
        else:
            raise McpCallError(f"Unknown transport: {conn.transport}")
        client = await stack.enter_async_context(
            Client(target, cache=None, read_timeout_seconds=limit)
        )
        yield client


def _leaves(exc: BaseException) -> list[BaseException]:
    if isinstance(exc, BaseExceptionGroup):
        return [leaf for inner in exc.exceptions for leaf in _leaves(inner)]
    return [exc]


def _describe(exc: BaseException) -> str:
    leaves = _leaves(exc)
    for leaf in leaves:
        if isinstance(leaf, McpCallError):
            return str(leaf)
    for leaf in leaves:
        if isinstance(leaf, TimeoutError):
            return TIMEOUT_MESSAGE
        if isinstance(leaf, httpx2.HTTPStatusError):
            return f"The MCP server answered with HTTP {leaf.response.status_code}"
        if isinstance(leaf, MCPError):
            if leaf.message == SDK_HTTP_ERROR:  # the SDK's text for any non-2xx answer
                return REFUSED_MESSAGE
            return f"The MCP server returned an error: {leaf.message}"[:500]
    return UNREACHABLE_MESSAGE


def _limit(timeout: float | None) -> float:
    return CALL_TIMEOUT_SECONDS if timeout is None else max(0.0, min(timeout, CALL_TIMEOUT_SECONDS))


def _run[T](
    conn: McpConnection,
    headers: dict[str, str],
    production: bool,
    limit: float,
    work: Callable[[Client], Awaitable[T]],
) -> T:
    """Opens a session, runs ``work`` in it and closes it, all within ``limit`` seconds."""

    async def bounded() -> T:
        with anyio.fail_after(limit):
            async with _session(conn, headers, production, limit) as client:
                return await work(client)

    try:
        return anyio.run(bounded)
    except Exception as exc:
        kinds = sorted({type(leaf).__name__ for leaf in _leaves(exc)})
        logger.warning("MCP call to server %s failed (%s)", conn.id, ", ".join(kinds))
        raise McpCallError(_scrub(_describe(exc), _secrets(headers))) from None


def list_tools(
    conn: McpConnection, *, production: bool, timeout: float | None = None
) -> list[ToolInfo]:
    """Every tool the server offers (all pages, at most ``MAX_TOOLS``)."""

    async def work(client: Client) -> list[ToolInfo]:
        found: list[ToolInfo] = []
        cursor: str | None = None
        for _ in range(MAX_PAGES):
            page = await client.list_tools(cursor=cursor)
            found += [
                ToolInfo(
                    t.name,
                    t.description or "",
                    dict(t.input_schema),
                    _read_only(t.annotations),
                )
                for t in page.tools
            ]
            cursor = page.next_cursor
            if not cursor or len(found) >= MAX_TOOLS:
                break
        return found[:MAX_TOOLS]

    return _run(conn, _headers(conn, production), production, _limit(timeout), work)


def _text(result: CallToolResult, secrets: list[str]) -> str:
    """The result's text, read only up to the cap (plus room to scrub a secret cut at the
    edge), scrubbed of header values, then capped."""
    room = RESULT_CHARS + max((len(s) for s in secrets), default=0)
    parts: list[str] = []
    size = 0
    for block in result.content:
        part = block.text if isinstance(block, TextContent) else f"[{block.type} content]"
        parts.append(part[: room - size])
        size += len(parts[-1]) + 1
        if size >= room:
            break
    if not parts and result.structured_content is not None:
        parts.append(json.dumps(result.structured_content, ensure_ascii=False, default=str)[:room])
    text = _scrub("\n".join(parts), secrets)
    return text if len(text) <= RESULT_CHARS else text[:RESULT_CHARS] + TRUNCATED


def call_tool(
    conn: McpConnection,
    name: str,
    arguments: dict[str, Any],
    *,
    production: bool,
    timeout: float | None = None,
    meta: dict[str, Any] | None = None,
) -> str:
    """The tool's text result, capped at ``RESULT_CHARS``. ``timeout`` (seconds, at most the
    call limit) bounds the whole call. Raises ``McpCallError``, also when the tool itself
    reports an error."""

    async def work(client: Client) -> CallToolResult:
        # ``meta`` goes in the request's ``_meta``: apart from what the model wrote.
        return await client.call_tool(name, arguments, meta=cast(RequestParamsMeta | None, meta))

    headers = _headers(conn, production)
    result = _run(conn, headers, production, _limit(timeout), work)
    text = _text(result, _secrets(headers))
    if result.is_error:
        raise McpCallError(text[:500] or TOOL_ERROR_MESSAGE)
    return text
