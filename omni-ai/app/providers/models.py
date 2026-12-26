"""The models a provider offers right now, asked with the workspace's own key.

Nothing here names a current model: a new one appears in the list the day the provider
releases it. Only the choice of a sensible first model is a rule (a model family).
"""

import re
from dataclasses import dataclass
from typing import Any, Literal

import httpx

from app.providers.anthropic import API_VERSION
from app.providers.base import ProviderError, get_json, shared_http_client
from app.providers.openai_compat import OPENAI_BASE

Kind = Literal["chat", "embedding"]
ANTHROPIC_BASE = "https://api.anthropic.com"
LIST_TIMEOUT_SECONDS = 10.0
# Azure lists nothing useful: its "model" is a deployment name the customer chose.
LISTED_PROVIDERS = ("anthropic", "openai", "openai_compatible")
# OpenAI's list mixes in models that do not answer Chat Completions.
_OPENAI_CHAT = re.compile(r"^(ft:)?(gpt-\d|chatgpt-|o\d)")
_OPENAI_OTHER = re.compile(
    r"audio|realtime|transcribe|tts|image|search|instruct|codex|deep-research|-pro\b"
)
# The family preselected for a customer-service agent: good answers at a moderate price.
_FIRST: dict[tuple[str, Kind], re.Pattern[str]] = {
    ("anthropic", "chat"): re.compile(r"^claude-sonnet-"),
    ("openai", "chat"): re.compile(r"^gpt-[\d.]+-mini$"),
    ("openai", "embedding"): re.compile(r"-small$"),
}


@dataclass(frozen=True)
class ListedModel:
    id: str
    name: str


def list_models(
    provider: str,
    kind: Kind,
    *,
    api_key: str,
    base_url: str | None = None,
    client: httpx.Client | None = None,
) -> tuple[list[ListedModel], str | None]:
    """The models, newest first, and the one to preselect (None: the admin chooses)."""
    if provider not in LISTED_PROVIDERS:
        raise ProviderError(f"{provider} has no model list")
    headers: dict[str, str] = {}
    if provider == "anthropic":
        # 1000 is the API's largest page, far above the number of models that exist.
        url = f"{(base_url or ANTHROPIC_BASE).rstrip('/')}/v1/models?limit=1000"
        headers = {"x-api-key": api_key, "anthropic-version": API_VERSION}
    else:
        own = provider == "openai_compatible" or kind == "embedding"
        url = f"{((base_url if own else None) or OPENAI_BASE).rstrip('/')}/models"
        if api_key:
            headers = {"authorization": f"Bearer {api_key}"}
    payload = get_json(
        client or shared_http_client(),
        url,
        headers=headers,
        secret=api_key,
        label="Provider",
        timeout=LIST_TIMEOUT_SECONDS,
    )
    data = payload.get("data")
    rows = (
        [r for r in data if isinstance(r, dict) and r.get("id")] if isinstance(data, list) else []
    )
    models = [
        ListedModel(str(r["id"]), str(r.get("display_name") or r["id"]))
        for r in sorted(rows, key=_released, reverse=True)
        if _fits(provider, kind, str(r["id"]))
    ]
    first = _FIRST.get((provider, kind))
    default = next((m.id for m in models if first and first.search(m.id)), None)
    return models, default or (models[0].id if len(models) == 1 else None)


def _released(row: dict[str, Any]) -> str:
    """An ISO date (Anthropic) or Unix seconds (OpenAI), as text that sorts by time."""
    return str(row.get("created_at") or row.get("created") or "").zfill(20)


def _fits(provider: str, kind: Kind, model: str) -> bool:
    if provider == "openai":
        if kind == "embedding":
            return "embedding" in model
        return bool(_OPENAI_CHAT.search(model)) and not _OPENAI_OTHER.search(model)
    # A local server names its models freely: only a clear embedding model is left out of chat.
    return kind == "embedding" or "embed" not in model.lower()
