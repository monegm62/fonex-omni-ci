"""The chat provider and model a workspace configured (llm_settings)."""

import hashlib
import logging
from collections.abc import Callable
from dataclasses import dataclass, field

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.models import EMBEDDING_DIMS, Agent, LlmSettings, OwnerCostLimit
from app.providers import build_chat_provider
from app.providers.base import ChatProvider, ProviderError
from app.providers.openai_compat import OpenAICompatChatProvider
from app.secret_box import SecretBoxError, decrypt_string, resolve_key

logger = logging.getLogger(__name__)
QUERY_EMBED_TIMEOUT = 10.0  # seconds; a search falls back to full text after that


def settings_row(db: Session, account_id: int) -> LlmSettings | None:
    return db.scalar(select(LlmSettings).where(LlmSettings.account_id == account_id))


def monthly_cap_cents(db: Session, row: LlmSettings) -> int:
    """The workspace's monthly cap, never above the installation owner's. 0: no cap."""
    owner = db.scalar(
        select(OwnerCostLimit.monthly_cost_cap_cents).where(
            OwnerCostLimit.account_id == row.account_id
        )
    )
    caps = [cap for cap in (row.monthly_cost_cap_cents, owner) if cap and cap > 0]
    return min(caps, default=0)


@dataclass(frozen=True)
class Served:
    """What an AI Agent's version is served from."""

    provider: str
    model: str
    base_url: str | None
    api_key_enc: str | None = field(repr=False)


def served(agent: Agent | None, row: LlmSettings) -> Served:
    """The workspace's provider and address, with the version's own model while the provider is
    the same. An agent that ``keeps_connection`` (the workspace moved on and its draft has not
    passed yet) is served from its own provider, address and key; with the address back in the
    workspace, the workspace's key is used."""
    if agent is not None and agent.keeps_connection and agent.chat_provider is not None:
        here = (row.chat_provider, row.chat_base_url)
        if (agent.chat_provider, agent.chat_base_url) != here or not row.chat_api_key_enc:
            return Served(
                agent.chat_provider,
                agent.chat_model or "",
                agent.chat_base_url,
                agent.chat_api_key_enc,
            )
    own = agent is not None and agent.chat_provider == row.chat_provider
    model = agent.chat_model if agent is not None and own else None
    return Served(
        row.chat_provider,
        row.chat_model if model is None else model,
        row.chat_base_url,
        row.chat_api_key_enc,
    )


def endpoint_of(base_url: str | None) -> str | None:
    """A provider address as snapshots and hashes keep it: comparable, never readable."""
    return hashlib.sha256(base_url.encode()).hexdigest()[:16] if base_url else None


def provider_for(
    db: Session, account_id: int, *, production: bool, agent: Agent | None = None
) -> tuple[ChatProvider, str]:
    """Raises ProviderError when the workspace has no usable provider."""
    row = settings_row(db, account_id)
    if row is None:
        if production:
            raise ProviderError("No AI provider is configured for this workspace")
        return build_chat_provider("fake"), "fake"
    use = served(agent, row)
    api_key = ""
    if use.api_key_enc:
        try:
            api_key = decrypt_string(use.api_key_enc, resolve_key(production=production))
        except SecretBoxError as exc:
            raise ProviderError("The stored API key cannot be read; save it again") from exc
    provider = build_chat_provider(
        use.provider, api_key=api_key, base_url=use.base_url, production=production
    )
    return provider, use.model or use.provider


Embed = Callable[[list[str]], list[list[float]]]


TimedEmbed = Callable[[list[str], float | None], list[list[float]]]


class Embedder:
    """A workspace's embedding function; ``model`` is stored with the vectors it made, so a
    later model change never mixes two vector spaces in one search. ``timed`` (texts,
    seconds) lets a run give it what is left of its budget (``bounded``)."""

    def __init__(self, model: str, fn: Embed, timed: TimedEmbed | None = None) -> None:
        self.model, self._fn, self._timed = model, fn, timed

    def __call__(self, texts: list[str]) -> list[list[float]]:
        return self._fn(texts)

    def bounded(self, seconds: float) -> "Embedder":
        timed = self._timed
        if timed is None:
            return self
        return Embedder(self.model, lambda texts: timed(texts, seconds), timed)


def embedder_for(
    db: Session, account_id: int, *, production: bool, timeout: float | None = None
) -> Embedder | None:
    """The workspace's embedding function, or None (Smart Search then uses full-text only).
    ``timeout`` bounds each embedding call (seconds; the client default otherwise)."""
    row = db.scalar(select(LlmSettings).where(LlmSettings.account_id == account_id))
    if row is None or not row.embedding_provider or not row.embedding_model:
        return None
    api_key = ""
    if row.embedding_api_key_enc:
        try:
            api_key = decrypt_string(row.embedding_api_key_enc, resolve_key(production=production))
        except SecretBoxError as exc:
            raise ProviderError("The stored embedding key cannot be read; save it again") from exc
    client = OpenAICompatChatProvider(
        api_key,
        base_url=row.embedding_base_url,
        azure=row.embedding_provider == "azure_openai",
    )
    model, dims = row.embedding_model, EMBEDDING_DIMS

    def embed(texts: list[str]) -> list[list[float]]:
        return client.embed(texts, model=model, dims=dims, timeout=timeout)

    def timed(texts: list[str], seconds: float | None) -> list[list[float]]:
        limit = seconds if timeout is None or seconds is None else min(seconds, timeout)
        return client.embed(texts, model=model, dims=dims, timeout=limit)

    return Embedder(model, embed, timed)


def safe_embedder_for(db: Session, account_id: int, *, production: bool) -> Embedder | None:
    """For searches: an unreadable key or missing settings mean full-text only, not an error.
    A query is one short text, so its embedding gets a short timeout."""
    try:
        embedder = embedder_for(db, account_id, production=production, timeout=QUERY_EMBED_TIMEOUT)
    except ProviderError as exc:
        logger.warning("Workspace %s: Smart Search uses full text only: %s", account_id, exc)
        return None
    if embedder is None:
        logger.debug("Workspace %s has no embedding model; full text only", account_id)
    return embedder
