"""Anthropic Messages API provider."""

from typing import Any
from urllib.parse import urlsplit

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
    WebSource,
    post_json,
    shared_http_client,
)

API_URL = "https://api.anthropic.com/v1/messages"
API_VERSION = "2023-06-01"
# Basic server-side web search (broad model compatibility; no code execution).
WEB_SEARCH_TOOL_TYPE = "web_search_20250305"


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
        if request.web_search_max_uses > 0:
            if request.tools:
                raise ProviderError("Web search cannot be combined with other tools")
            search_tool: dict[str, Any] = {
                "type": WEB_SEARCH_TOOL_TYPE,
                "name": "web_search",
                "max_uses": request.web_search_max_uses,
            }
            if request.web_search_allowed_domains:
                search_tool["allowed_domains"] = list(request.web_search_allowed_domains)
            body["tools"] = [search_tool]
        elif request.tools:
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


def _web_sources(blocks: list[dict[str, Any]]) -> tuple[WebSource, ...]:
    page_ages: dict[str, str] = {}
    for block in blocks:
        if block.get("type") != "web_search_tool_result":
            continue
        for item in block.get("content") or []:
            if isinstance(item, dict) and item.get("url") and item.get("page_age"):
                page_ages[str(item["url"])] = str(item["page_age"])
    sources: dict[str, WebSource] = {}
    for block in blocks:
        if block.get("type") != "text":
            continue
        for cite in block.get("citations") or []:
            if not isinstance(cite, dict) or cite.get("type") != "web_search_result_location":
                continue
            url = str(cite.get("url") or "").strip()
            parts = urlsplit(url)
            if parts.scheme not in ("http", "https") or not parts.hostname or url in sources:
                continue
            sources[url] = WebSource(
                url=url,
                title=str(cite.get("title") or parts.hostname)[:200],
                domain=parts.hostname.lower(),
                cited_text=str(cite.get("cited_text") or "")[:300],
                page_age=page_ages.get(url),
            )
    return tuple(sources.values())


def _result(payload: dict[str, Any]) -> ChatResult:
    blocks = payload.get("content") or []
    text = "".join(b.get("text", "") for b in blocks if b.get("type") == "text")
    calls = tuple(_call(b) for b in blocks if b.get("type") == "tool_use")
    usage = payload.get("usage") or {}
    server_usage = usage.get("server_tool_use") or {}
    searches = (
        int(server_usage.get("web_search_requests", 0)) if isinstance(server_usage, dict) else 0
    )
    return ChatResult(
        text=text,
        tool_calls=calls,
        usage=Usage(int(usage.get("input_tokens", 0)), int(usage.get("output_tokens", 0))),
        stop_reason=str(payload.get("stop_reason") or "end_turn"),
        web_sources=_web_sources(blocks),
        web_search_requests=max(0, searches),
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
