"""Provider adapters translate one neutral request into each vendor's wire format."""

import json
from typing import Any

import httpx
import pytest

from app.providers import build_chat_provider
from app.providers.anthropic import AnthropicChatProvider
from app.providers.base import (
    ChatMessage,
    ChatRequest,
    ChatResult,
    ProviderError,
    ToolCall,
    ToolSpec,
)
from app.providers.fake import FakeChatProvider, FakeEmbeddingProvider
from app.providers.openai_compat import OpenAICompatChatProvider

TOOL = ToolSpec(
    "lookup_order", "Find an order", {"type": "object", "properties": {"id": {"type": "string"}}}
)
CALL = ToolCall("call_1", "lookup_order", {"id": "A7"})
REQUEST = ChatRequest(
    model="m1",
    system="You are helpful.",
    messages=(
        ChatMessage("user", "Where is my order?", image_urls=("https://cdn.example.test/p.jpg",)),
        ChatMessage("assistant", "", tool_calls=(CALL,)),
        ChatMessage("tool", '{"status":"shipped"}', tool_call_id="call_1"),
    ),
    tools=(TOOL,),
)


def _client(handler: Any) -> tuple[httpx.Client, list[httpx.Request]]:
    seen: list[httpx.Request] = []

    def _wrapped(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        result: httpx.Response = handler(request)
        return result

    return httpx.Client(transport=httpx.MockTransport(_wrapped)), seen


def test_anthropic_request_shape_and_result() -> None:
    client, seen = _client(
        lambda _r: httpx.Response(
            200,
            json={
                "content": [
                    {"type": "text", "text": "Checking."},
                    {"type": "tool_use", "id": "t2", "name": "lookup_order", "input": {"id": "B1"}},
                ],
                "usage": {"input_tokens": 11, "output_tokens": 5},
                "stop_reason": "tool_use",
            },
        )
    )
    result = AnthropicChatProvider("sk-ant", client=client).chat(REQUEST)

    body = json.loads(seen[0].content)
    assert seen[0].headers["x-api-key"] == "sk-ant"
    assert body["system"] == "You are helpful."
    assert body["tools"][0]["input_schema"]["properties"]["id"]["type"] == "string"
    assert body["messages"][0]["content"][0] == {
        "type": "image",
        "source": {"type": "url", "url": "https://cdn.example.test/p.jpg"},
    }
    assert body["messages"][1]["content"][0]["type"] == "tool_use"
    assert body["messages"][2] == {
        "role": "user",
        "content": [
            {"type": "tool_result", "tool_use_id": "call_1", "content": '{"status":"shipped"}'}
        ],
    }
    assert result.text == "Checking."
    assert result.tool_calls == (ToolCall("t2", "lookup_order", {"id": "B1"}),)
    assert (result.usage.input_tokens, result.usage.output_tokens, result.stop_reason) == (
        11,
        5,
        "tool_use",
    )


def test_openai_and_azure_request_shape_and_result() -> None:
    answer = {
        "choices": [
            {
                "message": {
                    "content": None,
                    "tool_calls": [
                        {
                            "id": "c9",
                            "type": "function",
                            "function": {"name": "lookup_order", "arguments": '{"id":"C3"}'},
                        }
                    ],
                },
                "finish_reason": "tool_calls",
            }
        ],
        "usage": {"prompt_tokens": 20, "completion_tokens": 4},
    }
    client, seen = _client(lambda _r: httpx.Response(200, json=answer))
    result = OpenAICompatChatProvider("sk-oa", client=client).chat(REQUEST)
    body = json.loads(seen[0].content)
    assert str(seen[0].url) == "https://api.openai.com/v1/chat/completions"
    assert seen[0].headers["authorization"] == "Bearer sk-oa"
    assert body["messages"][0] == {"role": "system", "content": "You are helpful."}
    assert body["messages"][1]["content"][0]["type"] == "image_url"
    assert body["messages"][2]["tool_calls"][0]["function"]["arguments"] == '{"id": "A7"}'
    assert body["messages"][3] == {
        "role": "tool",
        "tool_call_id": "call_1",
        "content": '{"status":"shipped"}',
    }
    assert result.tool_calls == (ToolCall("c9", "lookup_order", {"id": "C3"}),)
    assert result.usage.input_tokens == 20

    client, seen = _client(lambda _r: httpx.Response(200, json=answer))
    OpenAICompatChatProvider(
        "az-key", base_url="https://res.example.test", azure=True, client=client
    ).chat(REQUEST)
    assert str(seen[0].url).startswith(
        "https://res.example.test/openai/deployments/m1/chat/completions?api-version="
    )
    assert seen[0].headers["api-key"] == "az-key"


def test_embeddings_keep_input_order() -> None:
    payload = {"data": [{"index": 1, "embedding": [0.2]}, {"index": 0, "embedding": [0.1]}]}
    client, seen = _client(lambda _r: httpx.Response(200, json=payload))
    vectors = OpenAICompatChatProvider("k", client=client).embed(["a", "b"], model="e1", dims=1536)
    assert vectors == [[0.1], [0.2]]
    assert json.loads(seen[0].content)["dimensions"] == 1536


def test_provider_errors_are_wrapped() -> None:
    client, _ = _client(lambda _r: httpx.Response(401, text="bad key"))
    with pytest.raises(ProviderError, match="401"):
        AnthropicChatProvider("k", client=client).chat(REQUEST)
    client, _ = _client(lambda _r: httpx.Response(200, json={"choices": []}))
    with pytest.raises(ProviderError, match="no choices"):
        OpenAICompatChatProvider("k", client=client).chat(REQUEST)
    bad_args = {
        "choices": [
            {"message": {"tool_calls": [{"id": "x", "function": {"name": "f", "arguments": "{"}}]}}
        ]
    }
    # S6: malformed arguments no longer fail the call; the engine answers that call with an
    # error the model can correct (tests/test_channel_runtime.py).
    client, _ = _client(lambda _r: httpx.Response(200, json=bad_args))
    (call,) = OpenAICompatChatProvider("k", client=client).chat(REQUEST).tool_calls
    assert call.arguments == {} and call.arguments_error is not None
    assert "not valid JSON" in call.arguments_error

    def _boom(_r: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError("down")

    client, _ = _client(_boom)
    with pytest.raises(ProviderError, match="failed"):
        AnthropicChatProvider("k", client=client).chat(REQUEST)
    with pytest.raises(ProviderError):
        AnthropicChatProvider("")


def test_factory_and_fakes() -> None:
    assert isinstance(build_chat_provider("anthropic", api_key="k"), AnthropicChatProvider)
    assert isinstance(build_chat_provider("openai", api_key="k"), OpenAICompatChatProvider)
    assert isinstance(
        build_chat_provider("azure_openai", api_key="k", base_url="https://r.example.test"),
        OpenAICompatChatProvider,
    )
    assert isinstance(
        build_chat_provider("openai_compatible", base_url="http://llm.local:8000/v1"),
        OpenAICompatChatProvider,
    )
    with pytest.raises(ProviderError):
        build_chat_provider("openai_compatible")
    with pytest.raises(ProviderError):
        build_chat_provider("azure_openai", api_key="k")
    with pytest.raises(ProviderError):
        build_chat_provider("nope")

    fake = FakeChatProvider([ChatResult(text="scripted"), lambda req: ChatResult(text=req.system)])
    assert fake.chat(REQUEST).text == "scripted"
    assert fake.chat(REQUEST).text == "You are helpful."
    assert (
        fake.chat(ChatRequest(model="m", system="", messages=(ChatMessage("user", "hi"),))).text
        == "echo: hi"
    )
    assert isinstance(build_chat_provider("fake"), FakeChatProvider)

    a, b, c = FakeEmbeddingProvider(dims=64).embed(["laptop", "laptops", "zzzz"])
    cosine = lambda x, y: sum(p * q for p, q in zip(x, y, strict=True))  # noqa: E731
    assert cosine(a, b) > cosine(a, c)


def test_errors_never_carry_the_api_key_and_non_json_is_a_provider_error() -> None:
    key = "sk-secret-abcd1234"
    client, _ = _client(lambda _r: httpx.Response(401, text=f"Incorrect API key provided: {key}"))
    with pytest.raises(ProviderError) as err:
        OpenAICompatChatProvider(key, client=client).chat(REQUEST)
    assert key not in str(err.value)
    client, _ = _client(lambda _r: httpx.Response(400, text=f"bad x-api-key {key}"))
    with pytest.raises(ProviderError) as err:
        AnthropicChatProvider(key, client=client).chat(REQUEST)
    assert key not in str(err.value)
    client, _ = _client(lambda _r: httpx.Response(200, text="<html>proxy login</html>"))
    with pytest.raises(ProviderError, match="not JSON"):
        AnthropicChatProvider("k", client=client).chat(REQUEST)
    odd_args = {
        "choices": [
            {
                "message": {
                    "tool_calls": [{"id": "x", "function": {"name": "f", "arguments": "[1]"}}]
                }
            }
        ]
    }
    client, _ = _client(lambda _r: httpx.Response(200, json=odd_args))
    (call,) = OpenAICompatChatProvider("k", client=client).chat(REQUEST).tool_calls
    assert call.arguments == {} and "not a JSON object" in (call.arguments_error or "")
    anthropic_odd = {
        "content": [{"type": "tool_use", "id": "t1", "name": "f", "input": [1, 2]}],
        "usage": {"input_tokens": 1, "output_tokens": 1},
    }
    client, _ = _client(lambda _r: httpx.Response(200, json=anthropic_odd))
    (call,) = AnthropicChatProvider("k", client=client).chat(REQUEST).tool_calls
    assert call.id == "t1" and call.arguments == {}
    assert "not a JSON object" in (call.arguments_error or "")


def test_token_limit_field_and_azure_deployment_quoting() -> None:
    answer = {"choices": [{"message": {"content": "ok"}, "finish_reason": "stop"}]}
    client, seen = _client(lambda _r: httpx.Response(200, json=answer))
    OpenAICompatChatProvider("k", native_openai=True, client=client).chat(REQUEST)
    OpenAICompatChatProvider("k", base_url="http://local.test/v1", client=client).chat(REQUEST)
    native, compatible = (json.loads(r.content) for r in seen)
    assert "max_completion_tokens" in native and "max_tokens" not in native
    assert "max_tokens" in compatible and "max_completion_tokens" not in compatible

    OpenAICompatChatProvider(
        "k", base_url="https://res.example.test", azure=True, client=client
    ).chat(ChatRequest(model="gpt/../x", system="", messages=(ChatMessage("user", "hi"),)))
    assert "/openai/deployments/gpt%2F..%2Fx/chat/completions" in str(seen[-1].url)
    assert json.loads(seen[-1].content)["messages"] == [{"role": "user", "content": "hi"}]


def test_anthropic_sends_no_empty_text_or_system() -> None:
    answer = {"content": [{"type": "text", "text": "seen"}], "usage": {}}
    client, seen = _client(lambda _r: httpx.Response(200, json=answer))
    image_only = ChatRequest(
        model="m",
        system="",
        messages=(
            ChatMessage("user", "", image_urls=("https://cdn.example.test/a.jpg",)),
            ChatMessage("assistant", ""),
            ChatMessage("user", ""),
        ),
    )
    AnthropicChatProvider("k", client=client).chat(image_only)
    body = json.loads(seen[0].content)
    assert "system" not in body
    for message in body["messages"]:
        assert message["content"], message
        for block in message["content"]:
            assert block.get("type") != "text" or block["text"], block
    assert body["messages"][0]["content"] == [
        {"type": "image", "source": {"type": "url", "url": "https://cdn.example.test/a.jpg"}}
    ]


def test_fake_provider_is_refused_in_production() -> None:
    with pytest.raises(ProviderError, match="production"):
        build_chat_provider("fake", production=True)
    assert isinstance(build_chat_provider("fake"), FakeChatProvider)
