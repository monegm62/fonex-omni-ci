"""Deterministic provider for tests and for running without an LLM key."""

from collections.abc import Callable, Sequence

from app.providers.base import ChatRequest, ChatResult, Usage

Script = Callable[[ChatRequest], ChatResult]


class FakeChatProvider:
    """Answers from scripted steps; when the script runs out it echoes the last user text."""

    def __init__(self, steps: Sequence[ChatResult | Script] = ()) -> None:
        self._steps = list(steps)
        self.requests: list[ChatRequest] = []

    def chat(self, request: ChatRequest) -> ChatResult:
        self.requests.append(request)
        if self._steps:
            step = self._steps.pop(0)
            return step(request) if callable(step) else step
        last_user = next((m.content for m in reversed(request.messages) if m.role == "user"), "")
        return ChatResult(text=f"echo: {last_user}", usage=Usage(len(last_user.split()), 2))


class FakeEmbeddingProvider:
    """Bag-of-characters vectors: similar strings get similar vectors, with no network."""

    def __init__(self, dims: int = 1536) -> None:
        self.dims = dims

    def embed(
        self, texts: list[str], *, model: str = "", dims: int | None = None
    ) -> list[list[float]]:
        vectors: list[list[float]] = []
        for text in texts:
            vec = [0.0] * self.dims
            for ch in text.lower():
                vec[ord(ch) % self.dims] += 1.0
            norm = sum(v * v for v in vec) ** 0.5 or 1.0
            vectors.append([v / norm for v in vec])
        return vectors
