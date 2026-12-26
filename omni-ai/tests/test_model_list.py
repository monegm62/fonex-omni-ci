"""The live model list, and replies that were cut off or refused."""

import json

import httpx
import pytest
from test_llm_settings_api import _put, client  # noqa: F401

from app.providers import models as listing
from app.providers.anthropic import AnthropicChatProvider
from app.providers.base import THINKING_TOKENS, ChatMessage, ChatRequest, ProviderError
from app.providers.models import list_models
from app.providers.openai_compat import OpenAICompatChatProvider
from app.routers import llm_settings

URL = "/v1/admin/llm-settings/models"
ADMIN = {"X-Omni-Workspace-Id": "1"}


def _http(payload: object, status: int = 200, seen: list[httpx.Request] | None = None):  # type: ignore[no-untyped-def]
    def answer(request: httpx.Request) -> httpx.Response:
        if seen is not None:
            seen.append(request)
        return httpx.Response(status, json=payload)

    return httpx.Client(transport=httpx.MockTransport(answer))


def _anthropic(*rows: tuple[str, str]) -> dict[str, object]:
    return {"data": [{"id": i, "display_name": i.title(), "created_at": d} for i, d in rows]}


def test_a_model_released_later_is_listed_first_and_preselected() -> None:
    seen: list[httpx.Request] = []
    rows = _anthropic(
        ("claude-sonnet-8", "2030-01-01T00:00:00Z"),
        ("claude-opus-9", "2031-01-01T00:00:00Z"),
        ("claude-sonnet-9", "2030-06-01T00:00:00Z"),
    )
    found, default = list_models("anthropic", "chat", api_key="k-1", client=_http(rows, seen=seen))
    assert [m.id for m in found] == ["claude-opus-9", "claude-sonnet-9", "claude-sonnet-8"]
    assert default == "claude-sonnet-9"
    assert seen[0].method == "GET" and seen[0].headers["x-api-key"] == "k-1"
    assert seen[0].url.host == "api.anthropic.com" and seen[0].url.path == "/v1/models"


def test_openai_lists_only_models_that_can_do_the_job() -> None:
    names = [
        "gpt-9",
        "gpt-9-mini",
        "ft:gpt-9:acme",
        "gpt-9-realtime",
        "gpt-9-pro",
        "whisper-1",
        "o7",
    ]
    names += ["text-embedding-9-small", "text-embedding-9-large"]
    client_ = _http({"data": [{"id": n, "created": 100 - i} for i, n in enumerate(names)]})
    chat, first = list_models("openai", "chat", api_key="k", client=client_)
    assert [m.id for m in chat] == [
        "gpt-9",
        "gpt-9-mini",
        "ft:gpt-9:acme",
        "o7",
    ] and first == "gpt-9-mini"
    vectors, first = list_models("openai", "embedding", api_key="k", client=client_)
    assert len(vectors) == 2 and first == "text-embedding-9-small"


def test_a_local_server_with_one_model_needs_no_choice_and_azure_has_no_list() -> None:
    local = _http({"data": [{"id": "my-model"}]})
    found, default = list_models(
        "openai_compatible", "chat", api_key="", base_url="http://llm.test/v1/", client=local
    )
    assert [m.id for m in found] == ["my-model"] and default == "my-model"
    with pytest.raises(ProviderError):
        list_models("azure_openai", "chat", api_key="k", base_url="https://x.test")


def test_the_saved_key_goes_only_to_the_address_it_was_saved_for(
    client,  # type: ignore[no-untyped-def]  # noqa: F811
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _put(client, 1, chat_provider="anthropic", chat_model="m", chat_api_key="saved-key-1")
    used: list[tuple[str, str]] = []

    def fake(provider: str, kind: str, *, api_key: str, base_url: str | None = None):  # type: ignore[no-untyped-def]
        used.append((provider, api_key))
        return [listing.ListedModel("m", "M")], "m"

    monkeypatch.setattr(llm_settings, "list_models", fake)
    ask = lambda **body: client.post(URL, json=body, headers=ADMIN)  # noqa: E731
    assert ask(provider="anthropic").json() == {
        "items": [{"id": "m", "name": "M"}],
        "default": "m",
        "error": None,
    }
    ask(provider="anthropic", base_url="https://elsewhere.test")
    ask(provider="openai")
    ask(provider="openai", kind="embedding")
    ask(provider="openai", api_key="typed")
    assert [key for _, key in used] == ["saved-key-1", "", "", "", "typed"]
    assert (
        client.post(
            URL, json={"provider": "openai"}, headers={"X-Omni-Workspace-Id": "2"}
        ).status_code
        == 403
    )


@pytest.mark.parametrize(
    ("status", "code"), [(401, "invalid_key"), (403, "unavailable"), (500, "unavailable")]
)
def test_a_refused_key_is_told_apart_from_an_outage(
    client,  # type: ignore[no-untyped-def]  # noqa: F811
    monkeypatch: pytest.MonkeyPatch,
    status: int,
    code: str,
) -> None:
    monkeypatch.setattr(
        listing, "shared_http_client", lambda: _http({"error": "typed-key"}, status)
    )
    answer = client.post(URL, json={"provider": "openai", "api_key": "typed-key"}, headers=ADMIN)
    assert answer.json() == {"items": [], "default": None, "error": code}


@pytest.mark.parametrize(
    ("key", "address"), [("مفتاح", "https://llm.test/v1"), ("k", "https://llm.test:abc/v1")]
)
def test_a_key_or_address_that_cannot_be_sent_is_a_provider_error(key: str, address: str) -> None:
    with pytest.raises(ProviderError):
        list_models(
            "openai_compatible", "chat", api_key=key, base_url=address, client=_http({"data": []})
        )


@pytest.mark.parametrize("reason", ["stop", "eos", "eos_token", "tool_calls"])
def test_every_normal_ending_is_whole(reason: str) -> None:
    client_ = _http({"choices": [{"message": {"content": "ok"}, "finish_reason": reason}]})
    provider = OpenAICompatChatProvider("", base_url="http://llm.test/v1", client=client_)
    assert provider.chat(_ask("local")).whole


def _ask(model: str) -> ChatRequest:
    return ChatRequest(model, "", (ChatMessage("user", "hi"),), max_tokens=100)


def test_a_thinking_model_gets_room_to_think_and_a_cut_answer_is_not_whole() -> None:
    seen: list[httpx.Request] = []
    payload = {"content": [{"type": "text", "text": "Half an ans"}], "stop_reason": "max_tokens"}
    provider = AnthropicChatProvider("k", client=_http(payload, seen=seen))
    assert not provider.chat(_ask("claude-sonnet-9")).whole
    assert json.loads(seen[0].content)["max_tokens"] == 100 + THINKING_TOKENS

    choice = {"message": {"content": "ok"}, "finish_reason": "stop"}
    openai = OpenAICompatChatProvider(
        "k", native_openai=True, client=_http({"choices": [choice]}, seen=seen)
    )
    assert openai.chat(_ask("gpt-9")).whole
    openai.chat(_ask("gpt-4o"))
    limits = [json.loads(r.content)["max_completion_tokens"] for r in seen[1:]]
    assert limits == [100 + THINKING_TOKENS, 100]
