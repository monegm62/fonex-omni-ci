"""LLM and embedding providers behind one interface (``build_chat_provider``)."""

from app.providers.anthropic import AnthropicChatProvider
from app.providers.base import ChatProvider, ProviderError
from app.providers.fake import FakeChatProvider
from app.providers.openai_compat import OpenAICompatChatProvider

CHAT_PROVIDERS = ("anthropic", "openai", "azure_openai", "openai_compatible", "fake")


def build_chat_provider(
    kind: str, *, api_key: str = "", base_url: str | None = None, production: bool = False
) -> ChatProvider:
    if production and kind == "fake":
        raise ProviderError("The test provider cannot be used in production")
    if kind == "anthropic":
        return AnthropicChatProvider(api_key, base_url=base_url)
    if kind == "openai":
        return OpenAICompatChatProvider(api_key, native_openai=True)
    if kind == "azure_openai":
        return OpenAICompatChatProvider(api_key, base_url=base_url, azure=True)
    if kind == "openai_compatible":
        if not base_url:
            raise ProviderError("An OpenAI-compatible provider needs a base URL")
        return OpenAICompatChatProvider(api_key, base_url=base_url)
    if kind == "fake":
        return FakeChatProvider()
    raise ProviderError(f"Unknown chat provider: {kind}")
