"""What a run costs, and which models see images (Phase 7 S6 guardrails).

Prices are the providers' list prices in US cents per million tokens. Anthropic's come from
its published price table (2026-11); a model this table does not know is priced at the
``DEFAULT_PRICING`` rate (the dearest common rate), so an unknown model reaches a cost cap
early rather than late. The fake provider is free.
"""

import math
from dataclasses import dataclass

MICROCENTS_PER_CENT = 1_000_000


@dataclass(frozen=True)
class Pricing:
    """Cents per million tokens, which is exactly micro-cents per token."""

    input_cents_per_mtok: int
    output_cents_per_mtok: int

    def cost_microcents(self, input_tokens: int, output_tokens: int) -> int:
        """Exact: runs and caps are summed in micro-cents, never rounded per run."""
        return input_tokens * self.input_cents_per_mtok + output_tokens * self.output_cents_per_mtok


def to_cents(microcents: int) -> int:
    """Whole cents for display, rounded up once."""
    return math.ceil(microcents / MICROCENTS_PER_CENT) if microcents > 0 else 0


FREE = Pricing(0, 0)
DEFAULT_PRICING = Pricing(1000, 5000)
# Longest prefix first wins.
_PRICES: tuple[tuple[str, Pricing], ...] = (
    ("claude-fable-5-2", Pricing(800, 4000)),
    ("claude-mythos-5-2", Pricing(800, 4000)),
    ("claude-fable", Pricing(1000, 5000)),
    ("claude-mythos", Pricing(1000, 5000)),
    ("claude-opus-5-5", Pricing(400, 2000)),
    ("claude-opus-5-6", Pricing(400, 2000)),
    ("claude-opus", Pricing(500, 2500)),
    ("claude-sonnet-5", Pricing(200, 1000)),
    ("claude-sonnet", Pricing(300, 1500)),
    ("claude-haiku-5-5", Pricing(10, 50)),
    ("claude-haiku", Pricing(100, 500)),
    # The OpenAI models that cost more than the default.
    ("gpt-4o", DEFAULT_PRICING),
    ("gpt-4.", DEFAULT_PRICING),
    ("gpt-4", Pricing(3000, 6000)),
    ("o1", Pricing(1500, 6000)),
)
# Model names (OpenAI, or the deployment name on Azure) that accept image input.
_OPENAI_VISION = ("gpt-4o", "gpt-4.1", "gpt-4-turbo", "gpt-5", "o1", "o3", "o4")


def pricing_for(provider: str, model: str) -> Pricing:
    if provider == "fake":
        return FREE
    name = model.strip().lower()
    for prefix, pricing in _PRICES:
        if name.startswith(prefix):
            return pricing
    return DEFAULT_PRICING


def supports_vision(provider: str, model: str) -> bool:
    """Image input is sent only to models known to read it; an OpenAI-compatible local model
    is assumed not to."""
    name = model.strip().lower()
    if provider in ("fake", "anthropic"):
        return provider == "fake" or name.startswith("claude")
    if provider in ("openai", "azure_openai"):
        return name.startswith(_OPENAI_VISION)
    return False
