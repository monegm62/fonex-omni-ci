"""The outbound-address checks and the custom-tool sandbox stay on unless a developer
turns them off (security review 2026-12-25, findings 1 and 2)."""

import sys

import httpx
import pytest
from fastapi import HTTPException

from app import config, custom_tools, net
from app.config import Settings
from app.sandbox import runner
from app.sandbox.runner import SandboxBackend, SandboxRefused, ToolRun, run_tool


def _use(monkeypatch: pytest.MonkeyPatch, **values: object) -> Settings:
    settings = Settings(**values)  # type: ignore[arg-type]
    monkeypatch.setattr(config, "get_settings", lambda: settings)
    monkeypatch.setattr(runner, "get_settings", lambda: settings)
    return settings


def test_a_server_that_only_says_development_is_guarded(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("OMNI_AI_DEV_UNSAFE", raising=False)
    assert Settings().guarded is True
    assert Settings(omni_ai_dev_unsafe=True).guarded is False
    assert Settings(app_env="test").guarded is False
    # Production ignores the developer switch.
    assert Settings.guarded.fget(
        Settings.model_construct(app_env="production", omni_ai_dev_unsafe=True)
    )


def test_internal_address_is_refused_when_guarded(monkeypatch: pytest.MonkeyPatch) -> None:
    _use(monkeypatch, omni_ai_dev_unsafe=False)
    with pytest.raises(HTTPException):
        net.check_public_https("http://omni-core:3000/x", production=False)
    with pytest.raises(httpx.ConnectError):
        net.guarded_transport(production=False).handle_request(
            httpx.Request("GET", "http://127.0.0.1:9/x")
        )


def test_developer_switch_keeps_local_addresses_usable(monkeypatch: pytest.MonkeyPatch) -> None:
    _use(monkeypatch, omni_ai_dev_unsafe=True)
    net.check_public_https("http://localhost:8080/x", production=False)
    assert net.guarded_transport(production=False) is None


def test_operator_can_allow_one_internal_host(monkeypatch: pytest.MonkeyPatch) -> None:
    _use(
        monkeypatch,
        omni_ai_dev_unsafe=False,
        omni_ai_allowed_internal_hosts="store-adapter, other.internal",
    )
    net.check_public_https("http://store-adapter:8000/mcp", production=False)
    with pytest.raises(HTTPException):
        net.check_public_https("http://omni-core:3000/x", production=False)
    seen: list[str] = []

    def inner(request: httpx.Request) -> httpx.Response:
        seen.append(request.url.host)
        return httpx.Response(200)

    transport = net.PublicOnlyTransport(httpx.MockTransport(inner))
    assert (
        transport.handle_request(httpx.Request("GET", "http://store-adapter:8000/")).status_code
        == 200
    )
    assert seen == ["store-adapter"]


def test_guarded_server_never_runs_a_tool_outside_bubblewrap(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    settings = _use(monkeypatch, omni_ai_dev_unsafe=False)
    assert custom_tools.sandbox_options(settings)[0] is SandboxBackend.BUBBLEWRAP
    # A development server without bubblewrap still starts; its custom tools are refused.
    monkeypatch.setattr(custom_tools, "binary_works", lambda _path: False)
    assert custom_tools.startup_check(settings) is SandboxBackend.BUBBLEWRAP
    run = ToolRun(source="def main():\n    return 1\n", entry_function="main", arguments={})
    with pytest.raises(SandboxRefused):
        run_tool(run, backend=SandboxBackend.SUBPROCESS)
    with pytest.raises(SandboxRefused, match="bubblewrap"):
        run_tool(run, backend=SandboxBackend.BUBBLEWRAP, bwrap="/nonexistent/bwrap")


def test_a_guarded_server_without_limits_runs_no_tool(monkeypatch: pytest.MonkeyPatch) -> None:
    """B51: the scope holds the memory and the processes of a tool, whatever APP_ENV says."""
    settings = _use(monkeypatch, omni_ai_dev_unsafe=False)
    assert custom_tools.sandbox_options(settings) == (SandboxBackend.BUBBLEWRAP, True)
    monkeypatch.setattr(custom_tools, "binary_works", lambda path: "bwrap" in path)
    assert custom_tools.startup_check(settings) is SandboxBackend.BUBBLEWRAP  # it starts
    run = ToolRun(source="def main():\n    return 1\n", entry_function="main", arguments={})
    with pytest.raises(SandboxRefused, match="limits"):
        run_tool(run, backend=SandboxBackend.BUBBLEWRAP, bwrap=sys.executable)


def test_every_outbound_caller_keeps_the_guard(monkeypatch: pytest.MonkeyPatch) -> None:
    """Each caller must build the public-only transport on a guarded development server."""
    import asyncio

    from app.kb import website
    from app.mcp import client as mcp_client
    from app.providers import base

    _use(monkeypatch, omni_ai_dev_unsafe=False)
    monkeypatch.setattr(base, "_http_client", None)
    shared = base.shared_http_client()
    assert isinstance(shared._transport, net.PublicOnlyTransport)
    monkeypatch.setattr(base, "_http_client", None)

    async def mcp_transport() -> object:
        async with mcp_client._default_transport(False) as transport:
            return transport

    assert isinstance(asyncio.run(mcp_transport()), mcp_client.PublicOnlyAsyncTransport)

    built: list[object] = []
    real = website.guarded_transport

    def spy(*, production: bool) -> object:
        built.append(real(production=production))
        raise RuntimeError("stop before any request")

    monkeypatch.setattr(website, "guarded_transport", spy)
    with pytest.raises(RuntimeError):
        website.crawl_website("https://example.test", production=False)
    assert isinstance(built[0], net.PublicOnlyTransport)


def test_mcp_address_check_follows_the_guard(monkeypatch: pytest.MonkeyPatch) -> None:
    from app.mcp import client as mcp_client
    from app.models import McpConnection

    _use(monkeypatch, omni_ai_dev_unsafe=False, omni_ai_allowed_internal_hosts="store-adapter")
    allowed = McpConnection(url="http://store-adapter:8000/mcp")
    assert mcp_client._check_address(allowed, False) == "http://store-adapter:8000/mcp"
    with pytest.raises(mcp_client.McpCallError):
        mcp_client._check_address(McpConnection(url="http://mcp.example.test/mcp"), False)


def test_an_outside_site_cannot_redirect_into_an_allowed_internal_host(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from app.kb import website
    from app.kb.stores import StoreError

    _use(monkeypatch, omni_ai_dev_unsafe=False, omni_ai_allowed_internal_hosts="store-adapter")
    monkeypatch.setattr(net, "_resolve", lambda _h, _p: [net.ipaddress.ip_address("93.184.216.34")])

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.host == "store-adapter":
            return httpx.Response(200, text="internal orders")
        return httpx.Response(302, headers={"location": "http://store-adapter:8000/orders"})

    client = httpx.Client(transport=httpx.MockTransport(handler))
    with pytest.raises(StoreError):
        website._safe_get(
            client, "https://outside.example.test/", headers={}, production=False, max_bytes=1000
        )
