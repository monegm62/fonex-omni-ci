"""Provider-neutral chat and embedding types.

Every provider turns the same ``ChatRequest`` into its own wire format and returns the
same ``ChatResult``, so the runtime never sees a vendor format.
"""

from dataclasses import dataclass, field
from typing import Any, Literal, Protocol

import httpx

Role = Literal["user", "assistant", "tool"]


# Models that think before they answer count that thinking in the output limit, and the newest
# cannot turn it off: without room for it a reply comes back empty or cut.
THINKING_TOKENS = 8_000
# Only these mean a whole answer; "max_tokens", "length", "refusal", "content_filter" do not.
# "eos" and "eos_token" are how some OpenAI-compatible servers say "stop".
_WHOLE = frozenset(
    {"end_turn", "tool_use", "stop_sequence", "stop", "tool_calls", "function_call"}
    | {"eos", "eos_token"}
)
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
class WebSource:
    url: str
    title: str
    domain: str
    cited_text: str = ""
    page_age: str | None = None


@dataclass(frozen=True)
class ChatRequest:
    model: str
    system: str
    messages: tuple[ChatMessage, ...]
    tools: tuple[ToolSpec, ...] = ()
    # The visible answer; a provider adds THINKING_TOKENS for a model that thinks first.
    max_tokens: int = 1024
    # Seconds this call may take (the run's budget left); the client default when None.
    timeout: float | None = None
    # Server-side web search (Anthropic only): 0 disables it; > 0 allows no other tools.
    web_search_max_uses: int = 0
    web_search_allowed_domains: tuple[str, ...] = ()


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
    web_sources: tuple[WebSource, ...] = ()
    web_search_requests: int = 0

    @property
    def whole(self) -> bool:
        """False for an answer that was cut off or refused: never sent, never run."""
        return self.stop_reason in _WHOLE


class ProviderError(Exception):
    """A provider call failed (network, auth, quota or a malformed answer)."""

    def __init__(self, message: str, *, status: int | None = None) -> None:
        super().__init__(message)
        self.status = status  # the provider's HTTP status, when it answered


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
    """POST and parse a JSON object. ``timeout`` (seconds) replaces the client's default."""
    return _exchange(
        client, "POST", url, headers=headers, secret=secret, label=label, timeout=timeout, json=body
    )


def get_json(
    client: httpx.Client,
    url: str,
    *,
    headers: dict[str, str],
    secret: str,
    label: str,
    timeout: float,
) -> dict[str, Any]:
    return _exchange(
        client, "GET", url, headers=headers, secret=secret, label=label, timeout=timeout
    )


def _exchange(
    client: httpx.Client,
    method: str,
    url: str,
    *,
    headers: dict[str, str],
    secret: str,
    label: str,
    timeout: float | None,
    json: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Errors never contain the API key, even when the provider echoes it back."""

    def scrub(text: str) -> str:
        return text.replace(secret, "***") if secret else text

    try:
        if timeout is None:
            response = client.request(method, url, headers=headers, json=json)
        else:
            limit = httpx.Timeout(timeout, connect=min(timeout, 5.0))
            response = client.request(method, url, headers=headers, json=json, timeout=limit)
    except (httpx.HTTPError, httpx.InvalidURL, UnicodeError) as exc:
        # The last two: an address or a key that cannot be sent as typed.
        raise ProviderError(scrub(f"{label} request failed: {exc}")) from exc
    if response.status_code >= 400:
        detail = f"{label} returned {response.status_code}: {response.text[:300]}"
        raise ProviderError(scrub(detail), status=response.status_code)
    try:
        parsed = response.json()
    except ValueError as exc:
        raise ProviderError(f"{label} returned a response that is not JSON") from exc
    if not isinstance(parsed, dict):
        raise ProviderError(f"{label} returned an unexpected JSON shape")
    return parsed
