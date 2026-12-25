"""Structured product fact extraction and unified search text builder (Phase 11 C0.1–C0.3).

Used identically for ALL three store connection ways (public Magento GraphQL, Magento REST,
file + live MCP tool) and Shopify, AND for understanding customer questions.
"""

from __future__ import annotations

import re
from dataclasses import dataclass, field
from typing import Any

from app.kb.synonyms import (
    ACCESSORY_FOR_MARKERS,
    ACCESSORY_TYPES,
    BRAND_SYNONYMS,
    COLOR_SYNONYMS,
    FILLER_WORDS,
    MODEL_WORD_MAP,
    NON_ARTICLE_AL_WORDS,
    NON_PRODUCT_INTENT_WORDS,
    PRODUCT_TYPE_SYNONYMS,
    SPOKEN_ARABIC_LETTERS,
)

_TASHKEEL = re.compile(r"[ً-ٰٟـ]")
_AR_LETTERS = str.maketrans("أإآٱىةؤئ", "اااايهوي")
_AR_DIGITS = str.maketrans("٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹", "01234567890123456789")
_NON_WORD = re.compile(r"[^\w.+]+", re.UNICODE)
_STORAGE_RE = re.compile(
    r"\b(64|128|256|512|1024)\s*(?:gb|g|جيجا)?\b|\b([12])\s*(?:tb|تيرا)\b", re.IGNORECASE
)
_RAM_RE = re.compile(
    r"\b(4|6|8|12|16|24|32|64)\s*(?:gb|جيجا)?\s*(?:ram|رام)\b|\b(?:ram|رام)\s*(4|6|8|12|16|24|32|64)\b",
    re.IGNORECASE,
)
_SIZE_RE = re.compile(
    r"\b(\d+(?:\.\d+)?)\s*(?:inch|بوصه|بوصة|ft|قدم|kg|كيلو|hp|حصان|l|لتر|w|وات|mm|مم)\b",
    re.IGNORECASE,
)
_POWER_RE = re.compile(
    r"\b(\d{4,5})\s*(?:mah|مللي|ملي)?\b|\b(\d{2,3})\s*(?:w|وات)\b", re.IGNORECASE
)
_MODEL_TOKEN_RE = re.compile(
    r"^(?:[a-z]{1,4}\d{1,4}[a-z0-9]*|\d{1,3}[a-z]{1,3}|m\d|i[3579]|rtx\d{3,4}|\d{3,4})$"
)


def normalize_product_text(text: str) -> str:
    """Normalizes Arabic/Latin text for product search:
    - Converts Eastern Arabic / Persian digits to ASCII 0-9.
    - Strips tashkeel/tatweel, unifies alef/ya/ta-marbuta/hamza.
    - Does NOT strip 'ال' from non-article words like 'الترا' -> stays 'الترا'.
    - Joins spoken Arabic letter + digits ('اس 26' -> 's26', 'ايه 55' -> 'a55', 'زد فولد 8' -> 'z
    fold 8').
    """
    s = _TASHKEEL.sub("", text or "").translate(_AR_DIGITS).translate(_AR_LETTERS).lower()
    # Keep "ال جي" together before splitting
    s = s.replace("ال جي", "lg").replace("جي بي ال", "jbl").replace("في جي ار", "vgr")
    s = s.replace("اتش بي", "hp").replace("ماك بوك", "macbook").replace("ايديا باد", "ideapad")
    s = (
        s.replace("وان بلس", "oneplus")
        .replace("باور بانك", "powerbank")
        .replace("ديسك توب", "desktop")
    )
    s = s.replace("واقي شاشه", "screen_protector").replace("ماكينه حلاقه", "clipper")
    s = s.replace("سخان مياه", "water_heater").replace("الـ", " ")
    # Split attached Arabic conjunction "و" before definite article ("وال 512" -> "ال 512",
    # "والابيض" -> "الابيض")
    s = re.sub(r"(?:^|\s)وال(?=\S)", " ال", s)
    # Split standalone "ل" preposition before brand/product ("لسامسونج" -> "ل سامسونج", "لايفون"
    # -> "ل ايفون")
    s = re.sub(
        r"(?:^|\s)ل(سامسونج|ايفون|شاومي|اوبو|ريلمي|اونر|هواوي|سوني|انكر|هاتف|موبايل)\b", r" ل \1", s
    )
    # Split numeric unit suffixes ("45w" -> "45 w", "16gb" -> "16 gb", "1tb" -> "1 tb") so Arabic
    # & English match
    s = re.sub(r"\b(\d+(?:\.\d+)?)(gb|tb|w|mah|mm|kg|ft|hp|hz)\b", r"\1 \2", s)

    raw_tokens = [tok for tok in _NON_WORD.split(s) if tok]
    # Join spoken Arabic letter + number (e.g. "اس" + "26" -> "s26", "ايه" + "55" -> "a55")
    joined: list[str] = []
    i = 0
    while i < len(raw_tokens):
        tok = raw_tokens[i]
        # Strip leading Arabic definite article "ال" ONLY when NOT a loanword/non-article stem
        if tok.startswith("ال") and len(tok) > 4 and tok not in NON_ARTICLE_AL_WORDS:
            tok_stripped = tok[2:]
        else:
            tok_stripped = tok

        if tok in SPOKEN_ARABIC_LETTERS and i + 1 < len(raw_tokens) and raw_tokens[i + 1].isdigit():
            joined.append(f"{SPOKEN_ARABIC_LETTERS[tok]}{raw_tokens[i + 1]}")
            i += 2
            continue
        if (
            tok in SPOKEN_ARABIC_LETTERS
            and i + 1 < len(raw_tokens)
            and raw_tokens[i + 1] in ("فولد", "فليب", "fold", "flip")
        ):
            joined.append(SPOKEN_ARABIC_LETTERS[tok])
            i += 1
            continue
        # Join single Latin letter + digits ("s" + "26" -> "s26", "a" + "55" -> "a55", "v" + "105"
        # -> "v105")
        if (
            len(tok) == 1
            and tok.isascii()
            and tok.isalpha()
            and i + 1 < len(raw_tokens)
            and raw_tokens[i + 1].isdigit()
        ):
            joined.append(f"{tok}{raw_tokens[i + 1]}")
            i += 2
            continue
        # Join "fold" + "8" -> "fold8" as well as keeping both
        mapped = MODEL_WORD_MAP.get(tok, MODEL_WORD_MAP.get(tok_stripped, tok_stripped))
        joined.append(mapped)
        i += 1
    return " ".join(joined)


def _match_synonym(norm_text: str, raw_lower: str, table: dict[str, tuple[str, ...]]) -> str:
    tokens = set(norm_text.split())
    for canonical, aliases in table.items():
        if canonical in tokens:
            return canonical
        for alias in aliases:
            a_norm = _TASHKEEL.sub("", alias).translate(_AR_LETTERS).lower()
            if " " in a_norm:
                if a_norm in raw_lower or a_norm in norm_text:
                    return canonical
            elif a_norm in tokens:
                return canonical
    return ""


def _extract_storage(text: str) -> str:
    norm = text.translate(_AR_DIGITS)
    m = _STORAGE_RE.search(norm)
    if not m:
        return ""
    if m.group(1):
        return f"{m.group(1)}gb"
    if m.group(2):
        return f"{m.group(2)}tb"
    return ""


def _extract_ram(text: str) -> str:
    norm = text.translate(_AR_DIGITS)
    m = _RAM_RE.search(norm)
    if not m:
        return ""
    val = m.group(1) or m.group(2)
    return f"{val}gb" if val else ""


def _extract_size(text: str) -> str:
    norm = text.translate(_AR_DIGITS)
    m = _SIZE_RE.search(norm)
    if not m:
        return ""
    return m.group(1)


def _detect_accessory(raw_text: str, product_type: str) -> bool:
    if product_type in ACCESSORY_TYPES:
        return True
    low = _TASHKEEL.sub("", raw_text or "").translate(_AR_LETTERS).lower()
    return any(marker in low for marker in ACCESSORY_FOR_MARKERS)


def _extract_model_tokens(
    norm_text: str, *, brand: str, color: str, storage: str, ram: str
) -> list[str]:
    """Extracts high-signal model tokens (e.g. 's26', 'ultra', '16', 'pro', 'max', 'fold8', 'xm5',
    'r50i', 'a55')."""
    tokens = norm_text.split()
    storage_num = re.sub(r"[^0-9]", "", storage)
    ram_num = re.sub(r"[^0-9]", "", ram)
    ignore = set(FILLER_WORDS) | {
        brand,
        color,
        "gb",
        "tb",
        "ram",
        "5g",
        "4g",
        "4k",
        "uhd",
        "ssd",
        "bt",
        "9d",
    }
    if storage_num:
        ignore.add(storage_num)
        ignore.add(storage)
    if ram_num:
        ignore.add(ram_num)
        ignore.add(ram)
    # Remove brand & product-type canonical words so model tokens stay focused on model identifiers
    for aliases in PRODUCT_TYPE_SYNONYMS.values():
        for a in aliases:
            if " " not in a:
                ignore.add(_TASHKEEL.sub("", a).translate(_AR_LETTERS).lower())
    for k in PRODUCT_TYPE_SYNONYMS:
        ignore.add(k)
    for aliases in COLOR_SYNONYMS.values():
        for a in aliases:
            if " " not in a:
                ignore.add(_TASHKEEL.sub("", a).translate(_AR_LETTERS).lower())

    model_toks: list[str] = []
    # Keep distinctive model qualifiers & alphanumeric model numbers
    qualifiers = frozenset(
        {
            "ultra",
            "pro",
            "max",
            "plus",
            "fold",
            "flip",
            "note",
            "fe",
            "mini",
            "air",
            "series",
            "buds",
            "airpods",
            "iphone",
            "galaxy",
            "redmi",
            "reno",
            "victus",
            "ideapad",
            "inspiron",
            "loq",
            "optiplex",
            "macbook",
            "ipad",
            "qled",
            "oled",
            "tune",
            "soundcore",
            "pixel",
            "playstation",
            "mate",
            "ultramarine",
            "watch",
            "wh",
            "vgr",
            "vinda",
        }
    )
    i = 0
    while i < len(tokens):
        tok = tokens[i]
        # Combine "fold" + "8" -> "fold8", "wh" + "1000xm5" -> "1000xm5", "series" + "10" ->
        # "series10"
        if tok in ("fold", "flip") and i + 1 < len(tokens) and tokens[i + 1].isdigit():
            model_toks.append(f"{tok}{tokens[i + 1]}")
            i += 2
            continue
        if tok == "iphone" and i + 1 < len(tokens) and tokens[i + 1].isdigit():
            model_toks.append("iphone")
            model_toks.append(tokens[i + 1])
            i += 2
            continue
        if tok in ignore:
            i += 1
            continue
        if (
            tok in qualifiers
            or _MODEL_TOKEN_RE.match(tok)
            or (any(c.isdigit() for c in tok) and len(tok) <= 10)
        ):
            model_toks.append(tok)
        i += 1
    # Deduplicate preserving order
    return list(dict.fromkeys(model_toks))


@dataclass
class ProductFacts:
    brand: str = ""
    product_type: str = ""
    model: str = ""
    model_tokens: list[str] = field(default_factory=list)
    storage: str = ""
    ram: str = ""
    color: str = ""
    size: str = ""
    is_accessory: bool = False
    accessory_for_model: str = ""
    search_text: str = ""


def extract_product_facts(
    name: str,
    *,
    brand: str = "",
    category: str = "",
    color: str = "",
    storage: str = "",
    ram: str = "",
    size: str = "",
    description: str = "",
) -> ProductFacts:
    """Extracts facts from store attributes first, filling only missing facts from name."""
    raw_combined = f"{name} {category} {brand} {description}".strip()
    raw_lower = _TASHKEEL.sub("", raw_combined).translate(_AR_LETTERS).lower()
    norm_name = normalize_product_text(name)
    norm_cat = normalize_product_text(f"{category} {name}")

    # 1. Brand: prefer explicit store attribute, fallback to name
    resolved_brand = (
        _match_synonym(normalize_product_text(brand), brand.lower(), BRAND_SYNONYMS)
        if brand
        else ""
    )
    if not resolved_brand:
        resolved_brand = _match_synonym(norm_name, raw_lower, BRAND_SYNONYMS)

    # 2. Product type: check accessory types first so "جراب لهاتف سامسونج" is cover, not phone!
    resolved_type = ""
    if _detect_accessory(f"{category} {name}", ""):
        for acc_type in ("cover", "screen_protector"):
            if _match_synonym(norm_cat, raw_lower, {acc_type: PRODUCT_TYPE_SYNONYMS[acc_type]}):
                resolved_type = acc_type
                break
    if not resolved_type:
        resolved_type = _match_synonym(norm_cat, raw_lower, PRODUCT_TYPE_SYNONYMS)

    is_acc = _detect_accessory(f"{category} {name}", resolved_type)

    # 3. Color, storage, RAM, size: explicit attribute first, then name
    resolved_color = (
        _match_synonym(normalize_product_text(color), color.lower(), COLOR_SYNONYMS)
        if color
        else ""
    )
    if not resolved_color:
        resolved_color = _match_synonym(norm_name, raw_lower, COLOR_SYNONYMS)

    resolved_storage = _extract_storage(storage) if storage else _extract_storage(name)
    resolved_ram = _extract_ram(ram) if ram else _extract_ram(name)
    resolved_size = _extract_size(size) if size else _extract_size(f"{name} {description}")

    # 4. Model tokens
    m_tokens = _extract_model_tokens(
        norm_name,
        brand=resolved_brand,
        color=resolved_color,
        storage=resolved_storage,
        ram=resolved_ram,
    )
    model_str = " ".join(m_tokens)

    # If accessory (e.g. cover for S26 Ultra), store target model in accessory_for_model and clear
    # model
    acc_for = model_str if is_acc else ""
    own_model = "" if is_acc else model_str

    # 5. Unified search text with canonical spellings
    parts = [
        norm_name,
        resolved_brand,
        resolved_type,
        own_model or acc_for,
        resolved_storage,
        resolved_ram,
        resolved_color,
        resolved_size,
    ]
    search_text = " ".join(dict.fromkeys(tok for p in parts if p for tok in p.split()))

    return ProductFacts(
        brand=resolved_brand,
        product_type=resolved_type,
        model=own_model,
        model_tokens=m_tokens,
        storage=resolved_storage,
        ram=resolved_ram,
        color=resolved_color,
        size=resolved_size,
        is_accessory=is_acc,
        accessory_for_model=acc_for,
        search_text=search_text,
    )


def extract_row_facts(row: dict[str, Any]) -> ProductFacts:
    """Extracts facts uniformly from any KB row (Magento GraphQL, Magento REST, Shopify, or CSV
    file)."""
    name = str(row.get("name") or row.get("title") or row.get("product_name") or "")
    return extract_product_facts(
        name,
        brand=str(row.get("brand") or row.get("vendor") or ""),
        category=str(row.get("category") or row.get("product_type") or ""),
        color=str(row.get("color") or ""),
        storage=str(row.get("storage") or ""),
        ram=str(row.get("ram") or ""),
        size=str(row.get("size") or ""),
        description=str(row.get("description") or ""),
    )


@dataclass
class ParsedProductQuery:
    raw: str
    normalized: str
    brand: str = ""
    product_type: str = ""
    model_tokens: list[str] = field(default_factory=list)
    storage: str = ""
    ram: str = ""
    color: str = ""
    size: str = ""
    wants_accessory: bool = False
    meaningful_terms: list[str] = field(default_factory=list)
    is_non_product: bool = False


def parse_product_query(
    query: str, history: tuple[str, ...] | list[str] = ()
) -> ParsedProductQuery:
    """C0.3: deterministic rule-based query parser with same-conversation follow-up inheritance."""
    norm = normalize_product_text(query)
    raw_tokens = norm.split()
    meaningful = [t for t in raw_tokens if t not in FILLER_WORDS and (len(t) > 1 or t.isdigit())]

    facts = extract_product_facts(query)

    # Check if this is a short follow-up ("طب والـ 512؟", "والأبيض منه بكام؟", "طب ال 65 بوصة؟")
    has_only_modifier = (
        not facts.brand
        and not facts.model_tokens
        and (bool(facts.storage) or bool(facts.color) or bool(facts.ram) or bool(facts.size))
    )
    if has_only_modifier and history:
        for prev in reversed(history):
            prev_facts = extract_product_facts(prev)
            if prev_facts.brand or prev_facts.model_tokens or prev_facts.product_type:
                facts = ProductFacts(
                    brand=facts.brand or prev_facts.brand,
                    product_type=facts.product_type or prev_facts.product_type,
                    model=facts.model or prev_facts.model,
                    model_tokens=facts.model_tokens or prev_facts.model_tokens,
                    storage=facts.storage or prev_facts.storage,
                    ram=facts.ram or prev_facts.ram,
                    color=facts.color or prev_facts.color,
                    size=facts.size or prev_facts.size,
                    is_accessory=facts.is_accessory or prev_facts.is_accessory,
                    accessory_for_model=facts.accessory_for_model or prev_facts.accessory_for_model,
                    search_text=f"{prev_facts.search_text} {norm}".strip(),
                )
                meaningful = list(dict.fromkeys([*prev_facts.model_tokens, *meaningful]))
                break

    # Non-product check: no brand, no product_type, no model tokens, no specs -> or pure support
    # intent
    non_prod_hits = sum(1 for t in raw_tokens if t in NON_PRODUCT_INTENT_WORDS)
    has_product_signal = bool(
        facts.brand or facts.product_type or facts.model_tokens or facts.storage or facts.size
    )
    is_non_product = (
        (not meaningful)
        or (not has_product_signal)
        or (non_prod_hits > 0 and not facts.brand and not facts.model_tokens)
    )

    return ParsedProductQuery(
        raw=query,
        normalized=norm,
        brand=facts.brand,
        product_type=facts.product_type,
        model_tokens=facts.model_tokens,
        storage=facts.storage,
        ram=facts.ram,
        color=facts.color,
        size=facts.size,
        wants_accessory=facts.is_accessory,
        meaningful_terms=meaningful,
        is_non_product=is_non_product,
    )
