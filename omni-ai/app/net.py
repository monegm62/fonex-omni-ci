"""Outbound addresses: only public ones in production (LLM base URLs, store URLs).

An admin-chosen URL is otherwise a way to make this service call inside the network and read
the answer back. Two checks use one rule (``is_public_ip``):

- when an address is saved, ``check_public_https`` resolves it and refuses https-less or
  non-public addresses ("127.1", "localhost.", a public name that points at 10.x);
- when a call connects, ``PublicOnlyTransport`` resolves the name once, refuses any non-public
  answer, and connects to the address it checked (the URL host becomes that IP; the Host
  header and the TLS server name stay the original name), so a name that changes its answer
  between the check and the connection cannot reach inside. Calls never follow redirects.
"""

import ipaddress
import socket
from urllib.parse import urlsplit

import httpx
from fastapi import HTTPException, status

from app import config

IpAddress = ipaddress.IPv4Address | ipaddress.IPv6Address
# Prefixes that carry an IPv4 address to a gateway we cannot see behind: never trusted.
_TUNNELS = (
    ipaddress.ip_network("64:ff9b::/96"),  # NAT64 (well-known prefix)
    ipaddress.ip_network("64:ff9b:1::/48"),  # NAT64 (local use)
    ipaddress.ip_network("2002::/16"),  # 6to4
)
UNRESOLVED_MESSAGE = "The address could not be resolved"


class AddressNotResolved(Exception):
    pass


def is_public_ip(address: IpAddress) -> bool:
    if isinstance(address, ipaddress.IPv6Address):
        if address.ipv4_mapped is not None:
            return is_public_ip(address.ipv4_mapped)
        if any(address in network for network in _TUNNELS):
            return False
    return address.is_global


def _literal(host: str) -> IpAddress | None:
    """An IP written as the host, including the short and hex IPv4 forms the resolver also
    accepts (127.1, 0x7f.1, 10.1)."""
    try:
        return ipaddress.ip_address(host.strip("[]"))
    except ValueError:
        pass
    try:
        return ipaddress.IPv4Address(socket.inet_aton(host))
    except OSError:
        return None


def _resolve(host: str, port: int) -> list[IpAddress]:
    try:
        infos = socket.getaddrinfo(host, port, proto=socket.IPPROTO_TCP)
    except (socket.gaierror, UnicodeError) as exc:
        raise AddressNotResolved(host) from exc
    found = [ipaddress.ip_address(str(info[4][0]).split("%")[0]) for info in infos]
    if not found:
        raise AddressNotResolved(host)
    return found


def _local_name(host: str) -> bool:
    name = host.rstrip(".")
    return (
        name == "localhost"
        or "." not in name
        or name.endswith((".local", ".internal", ".localhost"))
    )


def guard_on(production: bool) -> bool:
    """A caller's ``production`` flag, or this service's own setting: a server that runs as
    "development" is still checked (security review 2026-12-25)."""
    return production or config.get_settings().guarded


def allowed_internal(host: str | None) -> bool:
    return (host or "").rstrip(".").lower() in config.get_settings().allowed_internal_hosts


def guarded_transport(*, production: bool) -> "PublicOnlyTransport | None":
    return PublicOnlyTransport() if guard_on(production) else None


def check_public_https(url: str | None, *, production: bool, label: str = "Base URL") -> None:
    if not url or not guard_on(production):
        return
    parts = urlsplit(url)
    host = (parts.hostname or "").lower()
    if allowed_internal(host):
        return
    if parts.scheme != "https" or not host:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, f"{label} must use https")
    literal = _literal(host)
    if literal is not None:
        public = is_public_ip(literal)
    elif _local_name(host):
        public = False
    else:
        try:
            public = all(is_public_ip(ip) for ip in _resolve(host.rstrip("."), 443))
        except AddressNotResolved as exc:
            raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, UNRESOLVED_MESSAGE) from exc
    if not public:
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_ENTITY, f"{label} must be a public https address"
        )


class PublicOnlyTransport(httpx.BaseTransport):
    """Connects only to public addresses, and to exactly the address it checked."""

    def __init__(self, inner: httpx.BaseTransport | None = None) -> None:
        self._inner = inner or httpx.HTTPTransport()

    def handle_request(self, request: httpx.Request) -> httpx.Response:
        host = request.url.host
        if allowed_internal(host):
            return self._inner.handle_request(request)
        port = request.url.port or (443 if request.url.scheme == "https" else 80)
        literal = _literal(host)
        try:
            addresses = [literal] if literal is not None else _resolve(host, port)
        except AddressNotResolved as exc:
            raise httpx.ConnectError(UNRESOLVED_MESSAGE, request=request) from exc
        if not all(is_public_ip(ip) for ip in addresses):
            raise httpx.ConnectError("The address is not a public address", request=request)
        if literal is None:
            if request.url.scheme == "https":
                request.extensions = {**request.extensions, "sni_hostname": host}
            request.url = request.url.copy_with(host=str(addresses[0]))
        return self._inner.handle_request(request)

    def close(self) -> None:
        self._inner.close()
