"""A real MCP server built with the SDK's server API, reached in process (no sockets).

``serve(server)`` returns a transport opener for ``app.mcp.client.open_transport``: every
client session gets a fresh ASGI app of the server (Streamable HTTP at ``/mcp``, SSE at
``/sse``) behind ``StreamingASGITransport``. httpx2's own ``ASGITransport`` buffers a whole
response, which never ends for an SSE stream, so this one hands the body over as it comes.
"""

import math
from collections.abc import AsyncIterator, Callable
from contextlib import AbstractAsyncContextManager, asynccontextmanager
from typing import Any

import anyio
import httpx2
from anyio.abc import TaskGroup
from mcp.server.mcpserver import MCPServer
from mcp.types import ToolAnnotations

ASGIApp = Callable[..., Any]
URL = "http://127.0.0.1:8000/mcp"
SSE_URL = "http://127.0.0.1:8000/sse"


class StreamingASGITransport(httpx2.AsyncBaseTransport):
    def __init__(self, app: ASGIApp, tg: TaskGroup) -> None:
        self.app, self.tg = app, tg

    async def handle_async_request(self, request: httpx2.Request) -> httpx2.Response:
        body = await request.aread()
        send_body, receive_body = anyio.create_memory_object_stream[bytes](math.inf)
        started, disconnected = anyio.Event(), anyio.Event()
        head: dict[str, Any] = {}
        body_sent = False
        scope = {
            "type": "http",
            "asgi": {"version": "3.0"},
            "http_version": "1.1",
            "method": request.method,
            "headers": [(k.lower(), v) for (k, v) in request.headers.raw],
            "scheme": request.url.scheme,
            "path": request.url.path,
            "raw_path": request.url.raw_path.split(b"?")[0],
            "query_string": request.url.query,
            "server": (request.url.host, request.url.port),
            "client": ("127.0.0.1", 123),
            "root_path": "",
        }

        async def receive() -> dict[str, Any]:
            nonlocal body_sent
            if not body_sent:
                body_sent = True
                return {"type": "http.request", "body": body, "more_body": False}
            await disconnected.wait()
            return {"type": "http.disconnect"}

        async def send(message: dict[str, Any]) -> None:
            if message["type"] == "http.response.start":
                head["status"], head["headers"] = message["status"], message.get("headers", [])
                started.set()
            elif message["type"] == "http.response.body":
                try:
                    if message.get("body"):
                        await send_body.send(message["body"])
                    if not message.get("more_body", False):
                        send_body.close()
                except (anyio.BrokenResourceError, anyio.ClosedResourceError):
                    pass

        async def run() -> None:
            try:
                await self.app(scope, receive, send)
            finally:
                send_body.close()
                if not started.is_set():
                    head.setdefault("status", 500)
                    head.setdefault("headers", [])
                    started.set()

        self.tg.start_soon(run)
        await started.wait()

        class Body(httpx2.AsyncByteStream):
            async def __aiter__(self) -> AsyncIterator[bytes]:
                async for chunk in receive_body:
                    yield chunk

            async def aclose(self) -> None:
                disconnected.set()
                receive_body.close()

        return httpx2.Response(head["status"], headers=head["headers"], stream=Body())


class Recorder:
    """What the server saw: the headers of every HTTP request."""

    def __init__(self) -> None:
        self.headers: list[dict[str, str]] = []
        self.status_override: int | None = None
        # Misbehaviours: redirect every request elsewhere; announce an SSE message endpoint on
        # another origin.
        self.redirect_to: str | None = None
        self.sse_endpoint: str | None = None


def serve(
    server: MCPServer, recorder: Recorder | None = None
) -> Callable[[bool], AbstractAsyncContextManager[httpx2.AsyncBaseTransport]]:
    seen = recorder or Recorder()

    @asynccontextmanager
    async def opener(_production: bool) -> AsyncIterator[httpx2.AsyncBaseTransport]:
        streamable = server.streamable_http_app()
        sse = server.sse_app()

        async def app(scope: dict[str, Any], receive: Any, send: Any) -> None:
            if scope["type"] == "http":
                seen.headers.append({k.decode(): v.decode() for k, v in scope["headers"]})
                if seen.status_override is not None:
                    await send({"type": "http.response.start", "status": seen.status_override})
                    await send({"type": "http.response.body", "body": b"no"})
                    return
                if seen.redirect_to is not None:
                    location = seen.redirect_to.encode()
                    head = [(b"location", location)]
                    await send({"type": "http.response.start", "status": 307, "headers": head})
                    await send({"type": "http.response.body", "body": b""})
                    return
                if seen.sse_endpoint is not None and scope["path"].startswith("/sse"):
                    head = [(b"content-type", b"text/event-stream")]
                    await send({"type": "http.response.start", "status": 200, "headers": head})
                    event = f"event: endpoint\ndata: {seen.sse_endpoint}\n\n".encode()
                    await send({"type": "http.response.body", "body": event, "more_body": True})
                    await anyio.sleep_forever()
            target = sse if scope["path"].startswith(("/sse", "/messages")) else streamable
            await target(scope, receive, send)

        async with (
            anyio.create_task_group() as tg,
            streamable.router.lifespan_context(streamable),
        ):
            yield StreamingASGITransport(app, tg)
            tg.cancel_scope.cancel()

    return opener


def demo_server() -> MCPServer:
    """Order tools of a demo store, plus tools that misbehave."""
    server = MCPServer("demo-store")

    @server.tool(annotations=ToolAnnotations(read_only_hint=True))
    def get_order(order_id: str) -> str:
        """Look up an order by its number."""
        return f"Order {order_id}: shipped"

    @server.tool()
    def cancel_order(order_id: str) -> str:
        """Cancel an order."""
        return f"Order {order_id} cancelled"

    @server.tool()
    def boom() -> str:
        """Always fails."""
        raise ValueError("kaput")

    # A hint that contradicts itself is not believed.
    @server.tool(annotations=ToolAnnotations(read_only_hint=True, destructive_hint=True))
    async def slow() -> str:
        """Answers after five seconds."""
        await anyio.sleep(5)
        return "late"

    @server.tool()
    def big() -> str:
        """A very long answer."""
        return "x" * 20_000

    return server
