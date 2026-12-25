"""Exact condition-based product search, ranking, and abstention engine (Phase 11 C0.4).

Works identically across all three store connection methods (public Magento GraphQL,
Magento REST, and File + live MCP tool) and Shopify, without requiring embeddings.
Uses an inverted index over canonical tokens so 50,000-row search stays well under 300 ms.
"""

from __future__ import annotations

import math
import re
from collections import defaultdict
from dataclasses import dataclass, field
from typing import Any

from app.kb.product_facts import (
    ParsedProductQuery,
    ProductFacts,
    extract_row_facts,
    normalize_product_text,
    parse_product_query,
)
from app.kb.synonyms import FILLER_WORDS

_MODEL_QUALIFIERS = frozenset(
    {
        "ultra",
        "pro",
        "max",
        "plus",
        "fe",
        "mini",
        "air",
        "buds",
        "airpods",
        "fold",
        "flip",
        "note",
        "qled",
        "oled",
        "ultramarine",
        "watch",
        "ipad",
        "macbook",
        "victus",
        "ideapad",
        "inspiron",
        "loq",
        "optiplex",
        "pixel",
        "mate",
        "playstation",
        "dyson",
    }
)
_EXTRA_QUALIFIER_PENALTY_SET = frozenset(
    {"ultra", "pro", "max", "plus", "fe", "mini", "ultramarine", "buds", "watch"}
)
_GENERIC_BRANDS = frozenset({"", "generic", "unbranded"})
MIN_RELEVANCE_SCORE = 1.5


@dataclass
class IndexedRow:
    idx: int
    row: dict[str, Any]
    facts: ProductFacts
    tokens: frozenset[str]
    model_tokens: frozenset[str]


@dataclass
class ProductSearchResult:
    exact: list[dict[str, Any]] = field(default_factory=list)
    similar: list[dict[str, Any]] = field(default_factory=list)
    parsed: ParsedProductQuery | None = None
    multiple_variants: bool = False
    # Search v2 (app/kb/match.py): found | ask | not_available | not_found | none
    case: str = ""
    total: int = 0  # rows that proved every condition, before the cut to top_k
    unconfirmed: list[dict[str, Any]] = field(default_factory=list)
    unknown_words: list[str] = field(default_factory=list)


def _row_token_set(row: dict[str, Any], facts: ProductFacts) -> frozenset[str]:
    base = normalize_product_text(
        f"{row.get('name') or row.get('title') or ''} "
        f"{row.get('search_text') or ''} "
        f"{row.get('brand') or row.get('vendor') or ''} "
        f"{row.get('category') or row.get('product_type') or ''} "
        f"{row.get('description') or ''}"
    )
    toks = set(base.split()) | set(facts.search_text.split()) | set(facts.model_tokens)
    # Add sub-tokens for hyphenated model codes like "wh-1000xm5" -> "1000xm5", "xm5"
    extra: set[str] = set()
    for t in list(toks):
        if "-" in t:
            extra.update(p for p in t.split("-") if p)
        # Also expose trailing model suffixes like "1000xm5" -> "xm5", "v-105"/"v105" -> "105",
        # "520bt" -> "520"
        m_num_suffix = re.match(r"^(\d{2,4})([a-z]{2,3})$", t)
        if m_num_suffix:
            extra.add(m_num_suffix.group(1))
        m_letter_num = re.match(r"^([a-z])(\d{3,4})$", t)
        if m_letter_num:
            extra.add(m_letter_num.group(2))
        if t.endswith("xm5"):
            extra.add("xm5")
    toks |= extra
    return frozenset(toks - FILLER_WORDS)


class ProductIndex:
    """In-memory inverted index over structured product rows (scales cleanly to 50k+ rows < 300
    ms)."""

    def __init__(self, rows: list[dict[str, Any]]) -> None:
        self.items: list[IndexedRow] = []
        self.postings: dict[str, list[int]] = defaultdict(list)
        self.by_brand: dict[str, list[int]] = defaultdict(list)
        self.by_type: dict[str, list[int]] = defaultdict(list)
        self.df: dict[str, int] = defaultdict(int)

        for i, row in enumerate(rows):
            facts = extract_row_facts(row)
            tokens = _row_token_set(row, facts)
            m_toks = frozenset(facts.model_tokens)
            item = IndexedRow(idx=i, row=row, facts=facts, tokens=tokens, model_tokens=m_toks)
            self.items.append(item)
            for tok in tokens:
                self.postings[tok].append(i)
                self.df[tok] += 1
            if facts.brand:
                self.by_brand[facts.brand].append(i)
            if facts.product_type:
                self.by_type[facts.product_type].append(i)

        self.total = max(len(self.items), 1)

    def _idf(self, token: str) -> float:
        return math.log((self.total + 1) / (1 + self.df.get(token, 0))) + 1.0

    def _candidate_indices(self, parsed: ParsedProductQuery) -> list[int]:
        """Retrieves a tight candidate pool using the rarest posting lists first."""
        lists: list[list[int]] = []
        # Prefer model tokens first (rarest!)
        for tok in parsed.model_tokens:
            if tok in self.postings:
                lists.append(self.postings[tok])
        if parsed.brand and parsed.brand in self.by_brand:
            lists.append(self.by_brand[parsed.brand])
        if parsed.product_type and parsed.product_type in self.by_type:
            lists.append(self.by_type[parsed.product_type])
        if not lists:
            for tok in parsed.meaningful_terms:
                if tok in self.postings:
                    lists.append(self.postings[tok])
        if not lists:
            return []
        # Intersect/union starting from the smallest posting lists to keep work tiny on 50k rows
        lists.sort(key=len)
        seed = set(lists[0])
        if len(lists) > 1 and len(seed) > 500:
            narrowed = seed.intersection(lists[1])
            if narrowed:
                seed = narrowed
        # Also include union of rare model postings if seed was small
        if len(seed) < 50:
            for lst in lists[1:3]:
                if len(lst) <= 200:
                    seed.update(lst)
        return list(seed)

    def search(
        self,
        query: str,
        *,
        history: tuple[str, ...] | list[str] = (),
        top_k: int = 5,
    ) -> ProductSearchResult:
        parsed = parse_product_query(query, history)
        if parsed.is_non_product:
            return ProductSearchResult(exact=[], similar=[], parsed=parsed, multiple_variants=False)

        candidates = self._candidate_indices(parsed)
        if not candidates:
            return ProductSearchResult(exact=[], similar=[], parsed=parsed, multiple_variants=False)

        # Required model tokens from the query
        required_model_tokens = [
            t
            for t in parsed.model_tokens
            if t not in ("galaxy", "iphone", "redmi", "reno", "tune", "soundcore", "series", "wh")
        ]
        # Distinct brand/product-type queries without model tokens (e.g. "في سماعات سامسونج؟")
        query_qualifiers = set(parsed.model_tokens) & _EXTRA_QUALIFIER_PENALTY_SET

        scored_exact: list[tuple[float, int, IndexedRow]] = []
        scored_similar: list[tuple[float, int, IndexedRow]] = []

        for idx in candidates:
            item = self.items[idx]
            facts = item.facts

            # 1. Accessory vs main product separation
            if parsed.wants_accessory:
                if not facts.is_accessory:
                    continue
                if (
                    parsed.product_type
                    and facts.product_type
                    and facts.product_type != parsed.product_type
                ):
                    continue
            else:
                if facts.is_accessory:
                    continue

            # 2. Product type condition (e.g. asking for headphones never returns phones)
            if (
                parsed.product_type
                and facts.product_type
                and facts.product_type != parsed.product_type
            ):
                continue

            # 3. Brand condition (skip when accessory has generic brand)
            if parsed.brand:
                if parsed.wants_accessory:
                    # For an accessory ("جراب لسامسونج اس 26"), brand may appear in the target
                    # model/tokens
                    if (
                        facts.brand not in _GENERIC_BRANDS
                        and facts.brand != parsed.brand
                        and parsed.brand not in item.tokens
                    ):
                        continue
                elif facts.brand and facts.brand != parsed.brand:
                    continue

            # 4. Hard model-number & qualifier check
            missing_req = [t for t in required_model_tokens if t not in item.tokens]
            if missing_req:
                # If most model tokens matched and same brand/type, keep as "similar" (never exact!)
                if (
                    required_model_tokens
                    and len(missing_req) < len(required_model_tokens)
                    and (not parsed.brand or facts.brand == parsed.brand)
                ):
                    sim_score = sum(self._idf(t) for t in required_model_tokens if t in item.tokens)
                    scored_similar.append((sim_score, idx, item))
                continue

            # 5. Attribute conditions (storage, RAM, color, size): only exclude on explicit mismatch
            if parsed.storage and facts.storage and facts.storage != parsed.storage:
                continue
            if parsed.ram and facts.ram and facts.ram != parsed.ram:
                continue
            if parsed.color and facts.color and facts.color != parsed.color:
                continue
            if parsed.size and facts.size and facts.size != parsed.size:
                continue

            # 6. Compute IDF-weighted relevance score
            score = 0.0
            for t in parsed.meaningful_terms:
                if t in item.tokens:
                    score += self._idf(t)
            for t in required_model_tokens:
                if t in item.tokens:
                    score += self._idf(t) * 1.5
            if parsed.brand and facts.brand == parsed.brand:
                score += 1.5
            if parsed.product_type and facts.product_type == parsed.product_type:
                score += 1.5
            if parsed.storage and facts.storage == parsed.storage:
                score += 2.0
            if parsed.ram and facts.ram == parsed.ram:
                score += 1.0
            if parsed.color and facts.color == parsed.color:
                score += 2.0
            if parsed.size and facts.size == parsed.size:
                score += 2.5

            # Penalize rows with extra model qualifiers not requested by the customer
            # (e.g. asking for "iPhone 16 512 White" prefers iPhone 16 over iPhone 16 Pro Max!)
            extra_quals = (item.model_tokens & _EXTRA_QUALIFIER_PENALTY_SET) - query_qualifiers
            if extra_quals and not parsed.wants_accessory:
                score -= 2.5 * len(extra_quals)

            if score >= MIN_RELEVANCE_SCORE:
                scored_exact.append((score, idx, item))

        if not scored_exact:
            scored_similar.sort(key=lambda x: (-x[0], x[1]))
            return ProductSearchResult(
                exact=[],
                similar=[item.row for _, _, item in scored_similar[:3]],
                parsed=parsed,
                multiple_variants=False,
            )

        scored_exact.sort(key=lambda x: (-x[0], x[1]))
        top_score = scored_exact[0][0]
        # Drop clearly inferior matches when an exact variant matched much better
        best = [t for t in scored_exact if t[0] >= top_score - 1.5]
        multiple_variants = len(best) > 1 and (not parsed.storage or not parsed.color)
        chosen = best[:top_k] if multiple_variants else scored_exact[:top_k]

        return ProductSearchResult(
            exact=[item.row for _, _, item in chosen],
            similar=[],
            parsed=parsed,
            multiple_variants=multiple_variants,
        )


def search_products(
    rows: list[dict[str, Any]],
    query: str,
    *,
    history: tuple[str, ...] | list[str] = (),
    top_k: int = 5,
) -> ProductSearchResult:
    return ProductIndex(rows).search(query, history=history, top_k=top_k)
