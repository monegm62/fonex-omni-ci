"""omni-ai's calls to omni-flows' internal API (docs/phase-8-wire-contract.md): the workspace
Functions an AI Agent may use (design 8.6), whether a flow run still waits for a held call and
the news that an approval is decided (8.5).

Each call carries a service token signed with omni-flows' own secret (issuer omni-ai,
audience omni-flows, the workspace)."""

import json
from typing import Any
from urllib.parse import quote

import httpx

from app import service_token
from app.config import Settings, get_settings
from app.mcp.client import RESULT_CHARS, TRUNCATED
from app.privacy.secrets_mask import mask_secrets

# omni-flows gives a function 30 seconds.
TIMEOUT_SECONDS = 35.0
READ_TIMEOUT_SECONDS = 10.0


class FlowsUnavailable(Exception):
    """omni-flows could not be reached, or did not answer as it should."""


class FunctionError(Exception):
    """A function call that failed; the message is for the model."""


class FlowsClient:
    def __init__(self, settings: Settings, client: httpx.Client | None = None) -> None:
        self._settings = settings
        self._client = client or httpx.Client()

    def request(
        self, method: str, path: str, *, account_id: int, timeout: float, **kwargs: Any
    ) -> httpx.Response:
        """Any HTTP status comes back; no answer raises ``FlowsUnavailable``."""
        try:
            token = service_token.issue(
                self._settings.omni_flows_service_token_secret,
                issuer="omni-ai",
                audience="omni-flows",
                account_id=account_id,
            )
            return self._client.request(
                method,
                self._settings.omni_flows_url.rstrip("/") + path,
                headers={"Authorization": f"Bearer {token}"},
                timeout=timeout,
                **kwargs,
            )
        except (httpx.HTTPError, service_token.ServiceTokenError) as exc:
            raise FlowsUnavailable(type(exc).__name__) from exc

    def function(self, account_id: int, function_id: int) -> dict[str, Any] | None:
        """What the workspace's function takes; None when the workspace has no such one."""
        response = self.request(
            "GET",
            f"/internal/v1/functions/{function_id}",
            account_id=account_id,
            timeout=READ_TIMEOUT_SECONDS,
            params={"account_id": account_id},
        )
        if response.status_code == 404:
            return None
        try:
            response.raise_for_status()
            found = response.json()
            return {
                "name": str(found["name"]),
                "description": str(found["description"] or ""),
                "params_schema": dict(found["params_schema"]),
            }
        except (httpx.HTTPError, ValueError, KeyError, TypeError) as exc:
            raise FlowsUnavailable(type(exc).__name__) from exc

    def run_waiting(self, account_id: int, run_id: str, step: int) -> bool:
        """Whether the workspace's flow run is still on this agent step."""
        response = self.request(
            "GET",
            f"/internal/v1/runs/{quote(run_id, safe='')}/agent-wait",
            account_id=account_id,
            timeout=READ_TIMEOUT_SECONDS,
            params={"account_id": account_id, "step": step},
        )
        # Anything but a clear answer (also the 404 of an older omni-flows) is no answer.
        try:
            waiting = response.json()["waiting"] if response.status_code == 200 else None
        except (ValueError, KeyError, TypeError) as exc:
            raise FlowsUnavailable(type(exc).__name__) from exc
        if not isinstance(waiting, bool):
            raise FlowsUnavailable(f"HTTP {response.status_code}")
        return waiting

    def invoke(
        self,
        account_id: int,
        function_id: int,
        args: dict[str, Any],
        *,
        timeout: float,
        context: dict[str, Any] | None = None,
    ) -> str:
        """The function's result as JSON text, cut to what a model reads. ``context`` is what the
        code reads as ``$``: who the customer is."""
        try:
            response = self.request(
                "POST",
                f"/internal/v1/functions/{function_id}/invoke",
                account_id=account_id,
                timeout=timeout,
                json={"account_id": account_id, "args": args, "context": context or {}},
            )
            body = response.json()
        except (FlowsUnavailable, ValueError) as exc:
            raise FunctionError("The function service did not answer") from exc
        if response.status_code == 200:
            # Masked here: a result is kept in steps, paused conversations and replies.
            text = json.dumps(mask_secrets(body.get("result")), ensure_ascii=False)
            return text if len(text) <= RESULT_CHARS else text[:RESULT_CHARS] + TRUNCATED
        if response.status_code == 404:
            raise FunctionError("This function no longer exists")
        if body.get("error") == "code_unavailable":
            raise FunctionError("This server cannot run code")
        if response.status_code == 422:
            # What the code threw may carry its secrets; omni-flows keeps it for the Admin.
            raise FunctionError("The function failed")
        raise FunctionError("The function service did not answer")


def get_client() -> FlowsClient:
    return FlowsClient(get_settings())
