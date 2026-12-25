"""A product source as the matcher sees it (``app/kb/match.py``), learned once per sync.

``catalog_for`` reads the source's rows, learns its words and keeps the result in this
process until the source is synced again.
"""

from __future__ import annotations

from collections import Counter, OrderedDict
from dataclasses import dataclass, replace
from threading import Lock
from typing import Any
from urllib.parse import urlsplit

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.kb.columns import number
from app.kb.enrich import facts_for, item_hash, wanted
from app.kb.match import Item, Vocabulary, learn
from app.models import KbRow, KbSource

# Rows kept in memory across all cached sources; the least recently used source leaves first.
MAX_CACHED_ROWS = 200_000
_NAME = ("name", "title", "product_name", "product", "item")
_CATEGORY = ("category", "categories", "product_type", "product_category", "type")
_BRAND = ("vendor", "manufacturer", "brand_name")
_ADDRESS = ("url", "link", "product_url", "handle", "url_key")
_PRICE = ("price", "price_egp", "final_price")
_PROSE = ("description", "short_description", "body", "body_html", "content", "tags")
# Not about what the product is.
_NEVER = frozenset({"search_text", "image", "currency", "in_stock", "available", "id"})
# Columns the old electronics-only extractor adds to store sources.
_OLD_FACTS = frozenset(
    {"brand", "item_type", "model", "storage", "ram", "color", "size", "is_accessory",
     "accessory_for_model"}
)  # fmt: skip


@dataclass(frozen=True)
class Catalog:
    vocab: Vocabulary
    row_ids: tuple[int, ...]  # row_ids[i] is the kb_rows id of vocab.facts[i]
    position: dict[int, int]  # kb_rows id -> its place in vocab.facts


def _first(cols: dict[str, Any], names: tuple[str, ...]) -> str:
    return next((str(cols[n]) for n in names if cols.get(n) not in (None, "")), "")


def item_from_cols(key: str, cols: dict[str, Any], *, store: bool = False) -> Item:
    """The row in the matcher's terms, from whatever columns the source has. ``store``: a
    Magento or Shopify source, whose fact columns were made by the old extractor."""
    used = {*_NAME, *_CATEGORY, *_BRAND, *_ADDRESS, *_PRICE, *_PROSE, *_NEVER}
    if store:
        used |= _OLD_FACTS
    address = _first(cols, _ADDRESS)
    if "/" in address:  # the last part of a product link names the product
        address = urlsplit(address).path.rstrip("/").rsplit("/", 1)[-1].removesuffix(".html")
    details = " . ".join(
        f"{name}: {value}" for name, value in cols.items() if name not in used and value
    )
    return Item(
        key=key,
        name=_first(cols, _NAME),
        category=_first(cols, _CATEGORY),
        brand=_first(cols, _BRAND) or ("" if store else str(cols.get("brand") or "")),
        address=address,
        details=details,
        prose="\n".join(str(cols[n]) for n in _PROSE if cols.get(n)),
        price=number(_first(cols, _PRICE)),
    )


def _with_facts(
    items: list[Item], given: dict[str, dict[str, Any]]
) -> tuple[list[Item], list[tuple[str, str]]]:
    """The rows with what the model said about them, and the spellings it gave. A spelling
    counts when at least half of the products that got one for the word agree on it."""
    out: list[Item] = []
    votes: Counter[tuple[str, str]] = Counter()
    asked: Counter[str] = Counter()
    for item in items:
        facts = given.get(item_hash(item))
        if facts is None:
            out.append(item)
            continue
        out.append(
            replace(
                item,
                kind=", ".join(facts.get("kind") or []),
                made_for=", ".join(facts.get("for") or []),
            )
        )
        pairs = {(str(a), str(b)) for a, b in facts.get("same") or []}
        votes.update(pairs)
        asked.update({a for a, _ in pairs})
    return out, [(a, b) for (a, b), n in votes.items() if 2 * n >= asked[a]]


_cache: OrderedDict[tuple[int, str, int], Catalog] = OrderedDict()
_lock = Lock()
_learning: dict[int, Lock] = {}  # one per source: two questions at once learn it once


def catalog_for(db: Session, source: KbSource) -> Catalog:
    count, newest = db.execute(
        select(func.count(), func.max(KbRow.id)).where(KbRow.kb_source_id == source.id)
    ).one()
    # What the model said at sync time is read only when the workspace has the switch on;
    # ``facts_at`` is set when an enrichment run ends, so a run in progress relearns nothing.
    enriched = wanted(db, source)
    facts_at = (source.options or {}).get("facts_at", "") if enriched else "off"
    stamp = (
        source.id,
        f"{source.synced_at or ''}/{facts_at}",
        int(count or 0) * 1_000_003 + int(newest or 0),
    )
    with _lock:
        learning = _learning.setdefault(source.id, Lock())
    with learning:
        with _lock:
            if stamp in _cache:
                _cache.move_to_end(stamp)
                return _cache[stamp]
        rows = db.execute(
            select(KbRow.id, KbRow.cols).where(KbRow.kb_source_id == source.id).order_by(KbRow.id)
        ).all()
        # shortcut: learned on the first question after a sync (about 7 s for 50,000 rows,
        # well under a second for a few thousand); store the learned words at sync when that
        # hurts.
        store = source.kind in ("magento", "shopify")
        items = [
            item_from_cols(str(row_id), dict(cols or {}), store=store) for row_id, cols in rows
        ]
        given = facts_for(db, source) if enriched else {}
        vocab = learn(*_with_facts(items, given)) if given else learn(items)
        ids = tuple(row_id for row_id, _ in rows)
        catalog = Catalog(vocab, ids, {row_id: i for i, row_id in enumerate(ids)})
        with _lock:
            for old in [k for k in _cache if k[0] == source.id]:
                del _cache[old]
            _cache[stamp] = catalog
            while (
                sum(len(c.row_ids) for c in _cache.values()) > MAX_CACHED_ROWS and len(_cache) > 1
            ):
                _cache.popitem(last=False)
        return catalog


def forget(source_id: int | None = None) -> None:
    """Drop what was learned (tests, and a source that changed without a new sync stamp)."""
    with _lock:
        for key in [k for k in _cache if source_id is None or k[0] == source_id]:
            del _cache[key]
