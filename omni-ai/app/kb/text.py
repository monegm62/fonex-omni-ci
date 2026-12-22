"""Text rules shared by indexing and querying.

``normalize`` is the same rule as omni-core's ``analytics.normalize_arabic_text`` (Phase 6):
strip tashkeel and tatweel, unify alef / ya / ta-marbuta / hamza seats, lower-case, and drop a
leading "ال" from each word, so "الفَاتُورَة" and "فاتوره" match.
"""

import re

_TASHKEEL = re.compile(r"[ً-ٰٟـ]")
_LETTERS = str.maketrans("أإآٱىةؤئ", "اااايهوي")
_LEADING_AL = re.compile(r"(^|\s)ال")
_WORD = re.compile(r"\w+", re.UNICODE)
MAX_QUERY_TERMS = 12
# Longer tokens (a pasted blob) are not words; to_tsquery also refuses very long ones.
MAX_TERM_CHARS = 64
# Shorter terms match exactly: a 1–2 letter prefix would match most rows.
MIN_PREFIX_CHARS = 3
CHUNK_CHARS = 3200  # ≈ 800 tokens
CHUNK_OVERLAP = 400  # ≈ 100 tokens


def normalize(text: str) -> str:
    plain = _TASHKEEL.sub("", text or "").translate(_LETTERS).lower()
    return _LEADING_AL.sub(r"\1", plain)


def query_terms(text: str) -> list[str]:
    """Distinct normalised words of a customer query (single letters dropped). A Franco-Arabic
    query (S7) also gets the Arabic spelling of its Franco words, after the originals."""
    from app.runtime.language import detect, is_franco, is_franco_word, to_arabic

    seen: dict[str, None] = {}
    for word in _WORD.findall(normalize(text)):
        if len(word) > MAX_TERM_CHARS:
            continue
        if len(word) > 1 or word.isdigit():
            seen.setdefault(word, None)
    terms = list(seen)[:MAX_QUERY_TERMS]
    if not is_franco(detect(text)):
        return terms
    extra: dict[str, None] = {}
    for word in terms:
        letters = sum(c.isalpha() for c in word)
        if letters >= 3 and word.isascii() and (is_franco_word(word) or word.isalpha()):
            spelled = normalize(to_arabic(word))
            if len(spelled) > 1 and spelled not in seen:
                extra.setdefault(spelled, None)
    return terms + list(extra)[:MAX_QUERY_TERMS]


def tsquery(terms: list[str]) -> str:
    """OR of terms for to_tsquery('simple', …): prefix match from 3 characters, exact below.
    Terms are \\w+ only, so no tsquery operator can appear."""
    return " | ".join(f"{t}:*" if len(t) >= MIN_PREFIX_CHARS else t for t in terms)


def chunk_text(text: str, size: int = CHUNK_CHARS, overlap: int = CHUNK_OVERLAP) -> list[str]:
    """Split on paragraph/space boundaries into overlapping chunks."""
    clean = re.sub(r"[ \t]+", " ", text or "").strip()
    chunks: list[str] = []
    start = 0
    while start < len(clean):
        end = min(start + size, len(clean))
        if end < len(clean):
            cut = max(clean.rfind("\n", start, end), clean.rfind(" ", start, end))
            if cut > start + size // 2:
                end = cut
        piece = clean[start:end].strip()
        if piece:
            chunks.append(piece)
        if end >= len(clean):
            break
        start = max(end - overlap, start + 1)
    return chunks
