"""Provider-neutral chat and embedding types.

Every provider turns the same ``ChatRequest`` into its own wire format and returns the
same ``ChatResult``, so the runtime never sees a vendor format.
"""

from dataclasses import dataclass, field
from typing import Any, Literal, Protocol

import httpx

Role = Literal["user", "assistant", "tool"]


INVALID_ARGUMENTS = "The arguments were not valid JSON; send them again"
NOT_AN_OBJECT = "The arguments were not a JSON object; send them again as one"


@dataclass(frozen=True)
class ToolCall:
    id: str
    name: str
    arguments: dict[str, Any]
    # Set when the model's arguments could not be read (not JSON, or not an object): the
    # engine answers the call with this error instead of running it, so the model can retry.
    arguments_error: str | None = None


@dataclass(frozen=True)
class ChatMessage:
    role: Role
    content: str = ""
    tool_calls: tuple[ToolCall, ...] = ()
    tool_call_id: str | None = None
    image_urls: tuple[str, ...] = ()


@dataclass(frozen=True)
class ToolSpec:
    name: str
    description: str
    input_schema: dict[str, Any]


@dataclass(frozen=True)
class ChatRequest:
    model: str
    system: str
    messages: tuple[ChatMessage, ...]
    tools: tuple[ToolSpec, ...] = ()
    max_tokens: int = 1024
    # Seconds this call may take (the run's budget left); the client default when None.
    timeout: float | None = None


@dataclass(frozen=True)
class Usage:
    input_tokens: int = 0
    output_tokens: int = 0


@dataclass(frozen=True)
class ChatResult:
    text: str
    tool_calls: tuple[ToolCall, ...] = ()
    usage: Usage = field(default_factory=Usage)
    stop_reason: str = "end_turn"


class ProviderError(Exception):
    """A provider call failed (network, auth, quota or a malformed answer)."""


class ChatProvider(Protocol):
    def chat(self, request: ChatRequest) -> ChatResult: ...


class EmbeddingProvider(Protocol):
    def embed(
        self, texts: list[str], *, model: str = "", dims: int | None = None
    ) -> list[list[float]]: ...


_http_client: httpx.Client | None = None


def _production() -> bool:
    from app.config import get_settings

    return get_settings().is_production


def shared_http_client() -> httpx.Client:
    """One pooled client per process for every outbound call (LLM, embeddings, stores; keeps
    TLS connections). In production every connection goes to a checked public address."""
    global _http_client
    if _http_client is None:
        from app.net import PublicOnlyTransport

        transport = PublicOnlyTransport() if _production() else None
        _http_client = httpx.Client(timeout=httpx.Timeout(60.0, connect=5.0), transport=transport)
    return _http_client


def post_json(
    client: httpx.Client,
    url: str,
    *,
    headers: dict[str, str],
    body: dict[str, Any],
    secret: str,
    label: str,
    timeout: float | None = None,
) -> dict[str, Any]:
    """POST and parse a JSON object. Errors never contain the API key, even when the
    provider echoes it back in its error text. ``timeout`` (seconds) replaces the client's
    default for this call."""

    def scrub(text: str) -> str:
        return text.replace(secret, "***") if secret else text

    try:
        if timeout is None:
            response = client.post(url, headers=headers, json=body)
        else:
            limit = httpx.Timeout(timeout, connect=min(timeout, 5.0))
            response = client.post(url, headers=headers, json=body, timeout=limit)
    except httpx.HTTPError as exc:
        raise ProviderError(scrub(f"{label} request failed: {exc}")) from exc
    if response.status_code >= 400:
        detail = f"{label} returned {response.status_code}: {response.text[:300]}"
        raise ProviderError(scrub(detail))
    try:
        parsed = response.json()
    except ValueError as exc:
        raise ProviderError(f"{label} returned a response that is not JSON") from exc
    if not isinstance(parsed, dict):
        raise ProviderError(f"{label} returned an unexpected JSON shape")
    return parsed
