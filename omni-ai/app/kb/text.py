"""Text rules shared by indexing and querying.

``normalize`` strips tashkeel and tatweel, unifies alef / ya / ta-marbuta / hamza seats,
lower-cases, and drops a leading "ال" from each word, so "الفَاتُورَة" and "فاتوره" match.

It is close to omni-core's ``analytics.normalize_arabic_text`` (reports) but not the same: it keeps
the "ال" of a word of four letters or fewer ("الله", "البن") and of ``NON_ARTICLE_AL_WORDS``
("ألوان"), writes Arabic digits as 0-9, and finds a word after a sign too ("(الفاتورة"). Every
difference has an example in ``dev/shared-tests/customer-words.json``, which all services test.
"""

import re

from app.kb.synonyms import NON_ARTICLE_AL_WORDS, SPOKEN_ARABIC_LETTERS

_TASHKEEL = re.compile(r"[ً-ٰٟـ]")
_LETTERS = str.maketrans("أإآٱىةؤئ٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹", "اااايهوي01234567890123456789")
_WORD = re.compile(r"\w+", re.UNICODE)
MAX_QUERY_TERMS = 12
# Longer tokens (a pasted blob) are not words; to_tsquery also refuses very long ones.
MAX_TERM_CHARS = 64
# Shorter terms match exactly: a 1–2 letter prefix would match most rows.
MIN_PREFIX_CHARS = 3
CHUNK_CHARS = 3200  # ≈ 800 tokens
CHUNK_OVERLAP = 400  # ≈ 100 tokens


def _strip_article_word(word: str) -> str:
    if word.startswith("ال") and len(word) > 4 and word not in NON_ARTICLE_AL_WORDS:
        return word[2:]
    return word


def normalize(text: str) -> str:
    plain = _TASHKEEL.sub("", text or "").translate(_LETTERS).lower()
    return re.sub(r"[^\W\d_]+", lambda m: _strip_article_word(m.group(0)), plain)


def query_terms(text: str) -> list[str]:
    """Distinct normalised words of a customer query (single letters dropped). Joins spoken
    Arabic letters + digits ('اس ٢٦' -> 's26') and adds Arabic spellings for Franco queries."""
    from app.runtime.language import detect, is_franco, is_franco_word, to_arabic

    raw_words = _WORD.findall(normalize(text))
    seen: dict[str, None] = {}
    i = 0
    while i < len(raw_words):
        word = raw_words[i]
        if len(word) > MAX_TERM_CHARS:
            i += 1
            continue
        if word in SPOKEN_ARABIC_LETTERS and i + 1 < len(raw_words) and raw_words[i + 1].isdigit():
            seen.setdefault(f"{SPOKEN_ARABIC_LETTERS[word]}{raw_words[i + 1]}", None)
            i += 2
            continue
        if word == "ال":
            i += 1
            continue
        if len(word) > 1 or word.isdigit():
            seen.setdefault(word, None)
        i += 1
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
