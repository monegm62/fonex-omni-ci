"""The chat provider and model a workspace configured (llm_settings)."""

import logging
from collections.abc import Callable

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.models import EMBEDDING_DIMS, LlmSettings
from app.providers import build_chat_provider
from app.providers.base import ChatProvider, ProviderError
from app.providers.openai_compat import OpenAICompatChatProvider
from app.secret_box import SecretBoxError, decrypt_string, resolve_key

logger = logging.getLogger(__name__)
QUERY_EMBED_TIMEOUT = 10.0  # seconds; a search falls back to full text after that


def settings_row(db: Session, account_id: int) -> LlmSettings | None:
    return db.scalar(select(LlmSettings).where(LlmSettings.account_id == account_id))


def provider_for(db: Session, account_id: int, *, production: bool) -> tuple[ChatProvider, str]:
    """Raises ProviderError when the workspace has no usable provider."""
    row = settings_row(db, account_id)
    if row is None:
        if production:
            raise ProviderError("No AI provider is configured for this workspace")
        return build_chat_provider("fake"), "fake"
    api_key = ""
    if row.chat_api_key_enc:
        try:
            api_key = decrypt_string(row.chat_api_key_enc, resolve_key(production=production))
        except SecretBoxError as exc:
            raise ProviderError("The stored API key cannot be read; save it again") from exc
    provider = build_chat_provider(
        row.chat_provider, api_key=api_key, base_url=row.chat_base_url, production=production
    )
    return provider, row.chat_model or row.chat_provider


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
