"""omni-ai's calls to omni-core's internal API for a channel conversation (Phase 7 S6).

Each call carries a service token (issuer omni-ai, audience omni-core, the conversation's
workspace). Used for the built-in tools (``/ai_tools/{key}``), for posting a reply after a
reviewer decided a held tool call (``/ai_messages``), in S7, by the nightly Sales
extraction (``GET /ai_extraction/conversations``, ``PUT /conversation_insights/{id}``), and for
reading the workspace's On/Off switches (``/workspace-switches``).
"""

from typing import Annotated, Any

import httpx
from fastapi import Depends

from app import service_token
from app.config import Settings, get_settings

INTERNAL = "/api/omni/internal/v1"
DEFAULT_TIMEOUT_SECONDS = 10.0


class CoreUnavailable(Exception):
    """omni-core could not be reached, or no service token could be made."""


class OmniCoreClient:
    def __init__(self, settings: Settings, client: httpx.Client | None = None) -> None:
        self._settings = settings
        self._client = client or httpx.Client(timeout=httpx.Timeout(DEFAULT_TIMEOUT_SECONDS))

    def post(
        self, path: str, *, account_id: int, body: dict[str, Any], timeout: float | None = None
    ) -> httpx.Response:
        """POST ``body`` to ``{INTERNAL}{path}`` for the workspace; any HTTP status comes back,
        a network failure raises ``CoreUnavailable``."""
        return self.request("POST", path, account_id=account_id, body=body, timeout=timeout)

    def get(
        self,
        path: str,
        *,
        account_id: int,
        params: dict[str, Any] | None = None,
        timeout: float | None = None,
    ) -> httpx.Response:
        return self.request("GET", path, account_id=account_id, params=params, timeout=timeout)

    def put(
        self, path: str, *, account_id: int, body: dict[str, Any], timeout: float | None = None
    ) -> httpx.Response:
        return self.request("PUT", path, account_id=account_id, body=body, timeout=timeout)

    def conversation_exists(self, account_id: int, conversation_id: int) -> bool:
        """Asked right before saving by a job that read the conversation long before: its customer
        may have been erased or deleted since. Raises ``CoreUnavailable`` when nobody can say."""
        path = f"/sentiment/conversations/{conversation_id}"
        response = self.get(path, account_id=account_id)
        if response.status_code not in (200, 404):
            raise CoreUnavailable(f"omni-core answered {response.status_code}")
        return response.status_code == 200

    def request(
        self,
        method: str,
        path: str,
        *,
        account_id: int,
        body: dict[str, Any] | None = None,
        params: dict[str, Any] | None = None,
        timeout: float | None = None,
    ) -> httpx.Response:
        try:
            token = service_token.issue(
                self._settings.omni_service_token_secret,
                issuer="omni-ai",
                audience="omni-core",
                account_id=account_id,
            )
        except service_token.ServiceTokenError as exc:
            raise CoreUnavailable(str(exc)) from exc
        limit = DEFAULT_TIMEOUT_SECONDS if timeout is None else max(0.1, min(timeout, 30.0))
        try:
            return self._client.request(
                method,
                f"{self._settings.omni_core_url.rstrip('/')}{INTERNAL}{path}",
                json=body,
                params={k: v for k, v in (params or {}).items() if v is not None},
                headers={"Authorization": f"Bearer {token}", "Accept": "application/json"},
                timeout=httpx.Timeout(limit, connect=min(limit, 2.0)),
            )
        except httpx.HTTPError as exc:
            raise CoreUnavailable(f"omni-core unreachable: {type(exc).__name__}") from exc


_core_client: OmniCoreClient | None = None


def get_core_client(settings: Annotated[Settings, Depends(get_settings)]) -> OmniCoreClient:
    global _core_client
    if _core_client is None:
        _core_client = OmniCoreClient(settings)
    return _core_client
