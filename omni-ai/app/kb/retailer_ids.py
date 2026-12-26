"""WhatsApp catalogue: the workspace's product search, answered as retailer ids (SKUs).

Meta's catalogue matches a product by its retailer id, so only sources with such a column count.
"""

from itertools import zip_longest
from typing import Any

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.kb.search import Embed, is_product_source, search_rows_detailed
from app.models import KbSource

LIMIT = 30
MAX_SOURCES = 5
_ID_COLUMNS = ("sku", "retailer_id", "content_id")


def _id_column(source: KbSource) -> str | None:
    names = {str(c).strip().lower(): str(c) for c in source.columns or []}
    return next((names[n] for n in _ID_COLUMNS if n in names), None)


def retailer_ids(
    db: Session,
    account_id: int,
    query: str,
    agent_desktop_only: bool,
    embed: Embed | None = None,
) -> dict[str, Any]:
    wanted = select(KbSource).where(
        KbSource.account_id == account_id, KbSource.structured.is_(True)
    )
    if agent_desktop_only:
        wanted = wanted.where(KbSource.agent_desktop.is_(True))
    sources = [
        (source, column)
        for source in db.scalars(wanted.order_by(KbSource.id))
        if (column := _id_column(source)) and is_product_source(source)
    ][:MAX_SOURCES]
    found: list[list[str]] = []
    for source, column in sources:
        result = search_rows_detailed(db, source, query, embed=embed)
        found.append(
            [str(row.get(column) or "").strip() for row in [*result.exact, *result.similar]]
        )
    # The best of every source first.
    ids = dict.fromkeys(i for turn in zip_longest(*found) for i in turn if i)
    return {"has_source": bool(sources), "retailer_ids": list(ids)[:LIMIT]}
