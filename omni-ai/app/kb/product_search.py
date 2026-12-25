"""What a product search gives back (``app.kb.search`` fills it from ``app.kb.match``)."""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any


@dataclass
class ProductSearchResult:
    exact: list[dict[str, Any]] = field(default_factory=list)
    similar: list[dict[str, Any]] = field(default_factory=list)
    multiple_variants: bool = False
    # found | ask | not_available | not_found | none
    case: str = ""
    total: int = 0  # rows that proved every condition, before the cut to top_k
    unconfirmed: list[dict[str, Any]] = field(default_factory=list)
    unknown_words: list[str] = field(default_factory=list)
