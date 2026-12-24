"""OpenAI Chat Completions provider; also Azure OpenAI and OpenAI-compatible local servers."""

import json
import re
from typing import Any
from urllib.parse import quote

import httpx

from app.providers.base import (
    INVALID_ARGUMENTS,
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

OPENAI_BASE = "https://api.openai.com/v1"
AZURE_API_VERSION = "2024-10-21"
# Older models answer without thinking, and some refuse a limit this high.
_NO_THINKING = re.compile(r"^(ft:)?(gpt-[34]|chatgpt-4)")


class OpenAICompatChatProvider:
    """``azure=True``: ``base_url`` is the resource endpoint, ``model`` the deployment name."""

    def __init__(
        self,
        api_key: str,
        *,
        base_url: str | None = None,
        azure: bool = False,
        native_openai: bool = False,
        client: httpx.Client | None = None,
    ) -> None:
        if azure and not base_url:
            raise ProviderError("Azure OpenAI needs the resource endpoint")
        self._base = (base_url or OPENAI_BASE).rstrip("/")
        self._azure = azure
        # api.openai.com: current models take max_completion_tokens, not max_tokens.
        self._native_openai = native_openai
        self._api_key = api_key
        self._headers = {"content-type": "application/json"}
        if api_key:
            self._headers["api-key" if azure else "authorization"] = (
                api_key if azure else f"Bearer {api_key}"
            )
        self._client = client or shared_http_client()

    def _url(self, model: str, path: str) -> str:
        if self._azure:
            deployment = quote(model, safe="")
            return (
                f"{self._base}/openai/deployments/{deployment}/{path}"
                f"?api-version={AZURE_API_VERSION}"
            )
        return f"{self._base}/{path}"

    def chat(self, request: ChatRequest) -> ChatResult:
        if request.web_search_max_uses > 0:
            raise ProviderError("Web search is only supported with Anthropic")
        system = [{"role": "system", "content": request.system}] if request.system else []
        body: dict[str, Any] = {
            "model": request.model,
            "messages": system + [_message(m) for m in request.messages],
        }
        tokens_key = "max_completion_tokens" if self._native_openai else "max_tokens"
        thinks = self._native_openai and not _NO_THINKING.search(request.model)
        body[tokens_key] = request.max_tokens + (THINKING_TOKENS if thinks else 0)
        if request.tools:
            body["tools"] = [
                {
                    "type": "function",
                    "function": {
                        "name": t.name,
                        "description": t.description,
                        "parameters": t.input_schema,
                    },
                }
                for t in request.tools
            ]
        url = self._url(request.model, "chat/completions")
        return _result(self._post(url, body, timeout=request.timeout))

    def embed(
        self,
        texts: list[str],
        *,
        model: str,
        dims: int | None = None,
        timeout: float | None = None,
    ) -> list[list[float]]:
        body: dict[str, Any] = {"model": model, "input": texts}
        if dims:
            body["dimensions"] = dims
        payload = self._post(self._url(model, "embeddings"), body, timeout=timeout)
        data = sorted(payload.get("data") or [], key=lambda d: d.get("index", 0))
        return [list(map(float, d["embedding"])) for d in data]

    def _post(
        self, url: str, body: dict[str, Any], *, timeout: float | None = None
    ) -> dict[str, Any]:
        return post_json(
            self._client,
            url,
            headers=self._headers,
            body=body,
            secret=self._api_key,
            label="Provider",
            timeout=timeout,
        )


def _message(m: ChatMessage) -> dict[str, Any]:
    if m.role == "tool":
        return {"role": "tool", "tool_call_id": m.tool_call_id, "content": m.content}
    if m.role == "assistant":
        out: dict[str, Any] = {"role": "assistant", "content": m.content or None}
        if m.tool_calls:
            out["tool_calls"] = [
                {
                    "id": c.id,
                    "type": "function",
                    "function": {"name": c.name, "arguments": json.dumps(c.arguments)},
                }
                for c in m.tool_calls
            ]
        return out
    if m.image_urls:
        parts: list[dict[str, Any]] = [
            {"type": "image_url", "image_url": {"url": u}} for u in m.image_urls
        ]
        return {"role": "user", "content": [*parts, {"type": "text", "text": m.content}]}
    return {"role": "user", "content": m.content}


def _result(payload: dict[str, Any]) -> ChatResult:
    choices = payload.get("choices") or []
    if not choices:
        raise ProviderError("Provider returned no choices")
    message = choices[0].get("message") or {}
    calls: list[ToolCall] = []
    for raw in message.get("tool_calls") or []:
        fn = raw.get("function") or {}
        call_id, name = str(raw.get("id")), str(fn.get("name"))
        try:
            args = json.loads(fn.get("arguments") or "{}")
        except json.JSONDecodeError:
            calls.append(ToolCall(call_id, name, {}, arguments_error=INVALID_ARGUMENTS))
            continue
        if not isinstance(args, dict):
            calls.append(ToolCall(call_id, name, {}, arguments_error=NOT_AN_OBJECT))
            continue
        calls.append(ToolCall(id=call_id, name=name, arguments=args))
    usage = payload.get("usage") or {}
    return ChatResult(
        text=str(message.get("content") or ""),
        tool_calls=tuple(calls),
        usage=Usage(int(usage.get("prompt_tokens", 0)), int(usage.get("completion_tokens", 0))),
        stop_reason=str(choices[0].get("finish_reason") or "stop"),
    )
