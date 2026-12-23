"""Anthropic Messages API provider."""

from typing import Any

import httpx

from app.providers.base import (
    NOT_AN_OBJECT,
    THINKING_TOKENS,
    ChatMessage,
    ChatRequest,
    ChatResult,
    ProviderError,
    ToolCall,
    Usage,
    post_json,
    shared_http_client,
)

API_URL = "https://api.anthropic.com/v1/messages"
API_VERSION = "2023-06-01"


class AnthropicChatProvider:
    def __init__(
        self, api_key: str, *, base_url: str | None = None, client: httpx.Client | None = None
    ) -> None:
        if not api_key:
            raise ProviderError("Anthropic API key is not configured")
        self._url = (base_url.rstrip("/") + "/v1/messages") if base_url else API_URL
        self._api_key = api_key
        self._headers = {
            "x-api-key": api_key,
            "anthropic-version": API_VERSION,
            "content-type": "application/json",
        }
        self._client = client or shared_http_client()

    def chat(self, request: ChatRequest) -> ChatResult:
        body: dict[str, Any] = {
            "model": request.model,
            "max_tokens": request.max_tokens + THINKING_TOKENS,
            "messages": [_message(m) for m in _merge_tool_results(request.messages)],
        }
        if request.system:
            body["system"] = request.system
        if request.tools:
            body["tools"] = [
                {"name": t.name, "description": t.description, "input_schema": t.input_schema}
                for t in request.tools
            ]
        payload = post_json(
            self._client,
            self._url,
            headers=self._headers,
            body=body,
            secret=self._api_key,
            label="Anthropic",
            timeout=request.timeout,
        )
        return _result(payload)


def _merge_tool_results(messages: tuple[ChatMessage, ...]) -> list[ChatMessage | list[ChatMessage]]:
    """Consecutive tool results become one user turn, as the Messages API requires."""
    merged: list[ChatMessage | list[ChatMessage]] = []
    for message in messages:
        if message.role == "tool" and merged and isinstance(merged[-1], list):
            merged[-1].append(message)
        elif message.role == "tool":
            merged.append([message])
        else:
            merged.append(message)
    return merged


def _message(item: ChatMessage | list[ChatMessage]) -> dict[str, Any]:
    if isinstance(item, list):
        return {
            "role": "user",
            "content": [
                {"type": "tool_result", "tool_use_id": m.tool_call_id, "content": m.content}
                for m in item
            ],
        }
    if item.role == "assistant":
        blocks: list[dict[str, Any]] = (
            [{"type": "text", "text": item.content}] if item.content else []
        )
        blocks += [
            {"type": "tool_use", "id": c.id, "name": c.name, "input": c.arguments}
            for c in item.tool_calls
        ]
        # The Messages API rejects an empty content list and empty text blocks.
        return {"role": "assistant", "content": blocks or [{"type": "text", "text": "(no reply)"}]}
    content: list[dict[str, Any]] = [
        {"type": "image", "source": {"type": "url", "url": url}} for url in item.image_urls
    ]
    if item.content or not content:
        content.append({"type": "text", "text": item.content or "(empty message)"})
    return {"role": "user", "content": content}


def _result(payload: dict[str, Any]) -> ChatResult:
    blocks = payload.get("content") or []
    text = "".join(b.get("text", "") for b in blocks if b.get("type") == "text")
    calls = tuple(_call(b) for b in blocks if b.get("type") == "tool_use")
    usage = payload.get("usage") or {}
    return ChatResult(
        text=text,
        tool_calls=calls,
        usage=Usage(int(usage.get("input_tokens", 0)), int(usage.get("output_tokens", 0))),
        stop_reason=str(payload.get("stop_reason") or "end_turn"),
    )


def _call(block: dict[str, Any]) -> ToolCall:
    """A tool_use block; arguments that are not an object come back marked, not raised, so
    the engine can ask the model to send them again."""
    call_id, name, raw = str(block["id"]), str(block["name"]), block.get("input")
    if raw is None:
        return ToolCall(call_id, name, {})
    if not isinstance(raw, dict):
        return ToolCall(call_id, name, {}, arguments_error=NOT_AN_OBJECT)
    return ToolCall(call_id, name, dict(raw))
