"""Workspace and role of a browser caller, resolved by omni-core (Phase 7 design §3).

The browser sends its Keycloak token and ``X-Omni-Workspace-Id`` as it does to omni-core.
After the token is verified here, omni-core answers which user that subject is, which role they
hold in that workspace and the workspace's time zone, so membership rules live in one place.
"""

import os
import re
import threading
import time
from collections.abc import Callable
from dataclasses import dataclass, replace
from typing import Annotated
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

import httpx
from fastapi import Depends, Header, HTTPException, status

from app import service_token
from app.auth import ROLE_RANK, AuthenticatedActor, get_current_actor
from app.config import Settings, get_settings

WORKSPACE_ID_RE = re.compile(r"[0-9]{1,18}")
# Bounds the per-process cache; entries also expire after workspace_access_cache_seconds.
MAX_CACHE_ENTRIES = 10_000
DEFAULT_TIMEZONE = os.getenv("OMNI_DEFAULT_TIMEZONE", "Africa/Cairo")


@dataclass(frozen=True)
class WorkspaceActor:
    account_id: int
    user_id: int
    role: str
    email: str
    # Workspace IANA time zone (omni-core `workspace-access`; DEFAULT_TIMEZONE if unknown).
    # Reports count days in it (S7 review, wayfinder #23; Phase 11 G6).
    timezone: str = DEFAULT_TIMEZONE


def _zone(value: object) -> str:
    """A time zone this service can use, or DEFAULT_TIMEZONE."""
    default_tz = os.getenv("OMNI_DEFAULT_TIMEZONE", DEFAULT_TIMEZONE)
    if not isinstance(value, str) or not value.strip():
        return default_tz
    try:
        ZoneInfo(value.strip())
    except (ZoneInfoNotFoundError, ValueError):
        return default_tz
    return value.strip()


class WorkspaceAccessClient:
    """Caches only granted access, and a refused workspace is asked again on every request
    (design §3). omni-core announces role changes and removals (``app.access_invalidation``);
    the TTL covers a message that never arrives."""

    def __init__(self, settings: Settings, client: httpx.Client | None = None) -> None:
        self._settings = settings
        self._client = client or httpx.Client(timeout=httpx.Timeout(5.0, connect=2.0))
        self._cache: dict[tuple[str, int], tuple[float, WorkspaceActor]] = {}
        # The listener drops entries while request threads add them.
        self._lock = threading.Lock()
        self._generation = 0

    def invalidate(self, account_id: int, user_id: int) -> None:
        with self._lock:
            self._generation += 1
            self._cache = {
                k: v
                for k, v in self._cache.items()
                if (v[1].account_id, v[1].user_id) != (account_id, user_id)
            }

    def clear(self) -> None:
        with self._lock:
            self._generation += 1
            self._cache.clear()

    def resolve(self, actor: AuthenticatedActor, workspace_id: int) -> WorkspaceActor | None:
        key = (actor.subject, workspace_id)
        now = time.monotonic()
        cached = self._cache.get(key)
        if cached and cached[0] > now:
            return cached[1]
        generation = self._generation
        result = self._fetch(actor, workspace_id)
        with self._lock:
            if result is None:
                self._cache.pop(key, None)
                return None
            if generation != self._generation:
                return result  # asked before a change was announced: do not keep it
            if len(self._cache) >= MAX_CACHE_ENTRIES:
                self._cache = {k: v for k, v in self._cache.items() if v[0] > now}
                if len(self._cache) >= MAX_CACHE_ENTRIES:
                    self._cache.clear()
            self._cache[key] = (now + self._settings.workspace_access_cache_seconds, result)
        return result

    def _fetch(self, actor: AuthenticatedActor, workspace_id: int) -> WorkspaceActor | None:
        token = service_token.issue(
            self._settings.omni_service_token_secret,
            issuer="omni-ai",
            audience="omni-core",
            account_id=workspace_id,
        )
        try:
            response = self._client.get(
                f"{self._settings.omni_core_url.rstrip('/')}/api/omni/internal/v1/workspace-access",
                # A subject is unique only per issuer; this service trusts one issuer.
                params={"iss": self._settings.omni_oidc_issuer, "sub": actor.subject},
                headers={"Authorization": f"Bearer {token}"},
            )
        except httpx.HTTPError as exc:
            raise HTTPException(
                status.HTTP_503_SERVICE_UNAVAILABLE, "Workspace service unavailable"
            ) from exc
        if response.status_code == status.HTTP_404_NOT_FOUND:
            return None
        if response.status_code >= 400:
            raise HTTPException(
                status.HTTP_503_SERVICE_UNAVAILABLE, "Workspace service unavailable"
            )
        try:
            body = response.json()
            return WorkspaceActor(
                account_id=int(body["account_id"]),
                user_id=int(body["user_id"]),
                role=str(body["role"]),
                email=actor.email,
                timezone=_zone(body.get("timezone")),
            )
        except (ValueError, KeyError, TypeError) as exc:
            raise HTTPException(
                status.HTTP_503_SERVICE_UNAVAILABLE, "Workspace service unavailable"
            ) from exc


_access_client: WorkspaceAccessClient | None = None


def get_access_client(
    settings: Annotated[Settings, Depends(get_settings)],
) -> WorkspaceAccessClient:
    global _access_client
    if _access_client is None:
        _access_client = WorkspaceAccessClient(settings)
    return _access_client


def parse_workspace_id(raw: str | None) -> int:
    if not raw or not WORKSPACE_ID_RE.fullmatch(raw) or int(raw) <= 0:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "X-Omni-Workspace-Id header is required")
    return int(raw)


def get_workspace_actor(
    actor: Annotated[AuthenticatedActor, Depends(get_current_actor)],
    access: Annotated[WorkspaceAccessClient, Depends(get_access_client)],
    workspace_id: Annotated[str | None, Header(alias="X-Omni-Workspace-Id")] = None,
) -> WorkspaceActor:
    resolved = access.resolve(actor, parse_workspace_id(workspace_id))
    if resolved is None:
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Access to requested workspace denied")
    # ADR-0009: the identity provider's role is a ceiling on the workspace role, as in omni-core
    # and omni-flows. Applied after the cache, which is keyed by person and not by token.
    if ROLE_RANK.get(actor.role, 0) < ROLE_RANK.get(resolved.role, 0):
        return replace(resolved, role=actor.role)
    return resolved


def require_workspace_role(minimum_role: str) -> Callable[..., WorkspaceActor]:
    def _guard(actor: Annotated[WorkspaceActor, Depends(get_workspace_actor)]) -> WorkspaceActor:
        if ROLE_RANK.get(actor.role, 0) < ROLE_RANK.get(minimum_role, 999):
            raise HTTPException(
                status.HTTP_403_FORBIDDEN, f"Requires at least '{minimum_role}' role"
            )
        return actor

    return _guard
