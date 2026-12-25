"""Admin-typed URLs must point at public https addresses in production, checked when they are
saved and again when every call connects (so a name that changes its answer later is caught)."""

import ipaddress
import socket

import httpx
import pytest
from fastapi import HTTPException

from app.net import PublicOnlyTransport, check_public_https, is_public_ip

TABLE = {
    "shop.example.com": ["93.184.216.34"],
    "inside.example.com": ["10.1.2.3"],
    "mixed.example.com": ["93.184.216.34", "192.168.1.5"],
    "v6.example.com": ["2606:2800:220:1:248:1893:25c8:1946"],
    "nat64.example.com": ["64:ff9b::a00:1"],
}


@pytest.fixture(autouse=True)
def fake_dns(monkeypatch: pytest.MonkeyPatch) -> list[str]:
    asked: list[str] = []

    def resolve(host, port=None, *args, **kwargs):  # type: ignore[no-untyped-def]
        asked.append(host)
        if host not in TABLE:
            raise socket.gaierror("unknown")
        return [
            (
                socket.AF_INET6 if ":" in ip else socket.AF_INET,
                socket.SOCK_STREAM,
                6,
                "",
                (ip, port or 443),
            )
            for ip in TABLE[host]
        ]

    monkeypatch.setattr(socket, "getaddrinfo", resolve)
    return asked


@pytest.mark.parametrize(
    "url",
    [
        "http://shop.example.com",
        "https://127.0.0.1",
        "https://127.1",
        "https://0x7f.1",
        "https://localhost.",
        "https://inside.example.com",
        "https://mixed.example.com",
        "https://nat64.example.com",
        "https://intranet",
        "https://[::1]/",
        "https://[::ffff:10.0.0.1]/",
        "https://[64:ff9b::a00:1]/",
        "https://[2002:a00:1::1]/",
    ],
)
def test_production_refuses_internal_or_plain_http(url: str) -> None:
    with pytest.raises(HTTPException) as err:
        check_public_https(url, production=True)
    assert err.value.status_code == 422


def test_a_name_that_does_not_resolve_says_so() -> None:
    with pytest.raises(HTTPException) as err:
        check_public_https("https://unknown.example.com", production=True)
    assert err.value.detail == "The address could not be resolved"


def test_production_accepts_a_public_name_and_dev_accepts_anything() -> None:
    check_public_https("https://shop.example.com/products.json", production=True)
    check_public_https("https://v6.example.com/", production=True)
    check_public_https("http://localhost:11434", production=False)
    check_public_https(None, production=True)


@pytest.mark.parametrize(
    ("address", "public"),
    [
        ("93.184.216.34", True),
        ("2606:2800:220:1:248:1893:25c8:1946", True),
        ("10.0.0.1", False),
        ("169.254.169.254", False),
        ("::ffff:10.0.0.1", False),
        ("::ffff:93.184.216.34", True),
        ("64:ff9b::808:808", False),  # NAT64 reaches IPv4 through a gateway: never trusted
        ("64:ff9b:1::a00:1", False),
        ("2002:5db8:d822::1", False),  # 6to4
        ("fd00::1", False),
    ],
)
def test_one_rule_decides_what_is_public(address: str, public: bool) -> None:
    assert is_public_ip(ipaddress.ip_address(address)) is public


def _transport() -> tuple[PublicOnlyTransport, list[httpx.Request]]:
    seen: list[httpx.Request] = []

    def answer(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        return httpx.Response(200, json={"ok": True})

    return PublicOnlyTransport(inner=httpx.MockTransport(answer)), seen


def test_calls_connect_to_the_checked_address_and_keep_the_name(fake_dns: list[str]) -> None:
    transport, seen = _transport()
    with httpx.Client(transport=transport) as client:
        assert client.get("https://shop.example.com/products.json?page=2").json() == {"ok": True}
        client.get("http://shop.example.com:8080/x")
    secure, plain = seen
    assert secure.url.host == "93.184.216.34" and secure.url.path == "/products.json"
    assert secure.url.params["page"] == "2"
    assert secure.headers["host"] == "shop.example.com"
    assert secure.extensions["sni_hostname"] == "shop.example.com"
    assert plain.url.host == "93.184.216.34" and plain.url.port == 8080
    assert "sni_hostname" not in plain.extensions
    assert fake_dns == ["shop.example.com", "shop.example.com"]  # once per call


@pytest.mark.parametrize(
    "url",
    [
        "https://inside.example.com/",
        "https://mixed.example.com/",
        "https://unknown.example.com/",
        "https://10.0.0.1/",
        "https://[::ffff:127.0.0.1]/",
    ],
)
def test_calls_to_an_internal_address_are_refused_when_they_connect(url: str) -> None:
    transport, seen = _transport()
    with httpx.Client(transport=transport) as client, pytest.raises(httpx.ConnectError):
        client.get(url)
    assert seen == []


def test_production_clients_use_the_checked_transport(monkeypatch: pytest.MonkeyPatch) -> None:
    from app.kb import stores
    from app.providers import base

    monkeypatch.setattr(base, "_http_client", None)
    monkeypatch.setattr(base, "_production", lambda: True)
    production_client = base.shared_http_client()
    assert isinstance(production_client._transport, PublicOnlyTransport)
    assert stores.store_client() is production_client

    monkeypatch.setattr(base, "_http_client", None)
    monkeypatch.setattr(base, "_production", lambda: False)
    assert not isinstance(base.shared_http_client()._transport, PublicOnlyTransport)
