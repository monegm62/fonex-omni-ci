"""Smart Search (design §5) on PostgreSQL.

Rows: Match columns filter exactly (case-insensitive), Range columns filter min / max, Search
columns rank by full-text (OR of prefix terms over the normalised text) and, when the source
has embeddings, by cosine distance too; both rankings merge by reciprocal-rank fusion.
Documents: chunks rank the same way. Everything is scoped by source and workspace.
"""

import json
import logging
import re
from collections.abc import Callable, Sequence
from typing import Any

from sqlalchemy import select, text
from sqlalchemy.orm import Session

from app.kb import match
from app.kb.columns import ColumnConfig, match_value
from app.kb.product_search import ProductSearchResult
from app.kb.text import query_terms, tsquery
from app.models import KbRow, KbSource
from app.providers.base import ProviderError, ToolSpec

_PRODUCT_COLUMN_HINTS = frozenset({"sku", "price", "price_egp", "search_text", "product_type"})

logger = logging.getLogger(__name__)
CANDIDATES = 50
RRF_K = 60
CHUNK_RESULTS = 4
EMBED_QUERY_CHARS = 2000
RESULT_CELL_CHARS = 1000  # bounds what one search hands to the model
Embed = Callable[[list[str]], list[list[float]]]


def _vector_literal(vector: Sequence[float]) -> str:
    return "[" + ",".join(f"{v:.7f}" for v in vector) + "]"


def _vector_ids(
    db: Session,
    source: KbSource,
    table: str,
    alias: str,
    filters: str,
    params: dict[str, Any],
    query: str,
    embed: Embed | None,
) -> list[int] | None:
    """Nearest rows by cosine distance (``alias`` is the table alias ``filters`` use), or None
    when this source has no comparable vectors: no embedder, nothing embedded, vectors made by
    another (or an unknown) model than the current one, or the query could not be embedded
    now (the search uses full text)."""
    if not query.strip() or embed is None or not source.options.get("embedded"):
        return None
    current_model = getattr(embed, "model", None)
    if current_model is not None and source.options.get("embedding_model") != current_model:
        return None
    try:
        vector = _vector_literal(embed([query[:EMBED_QUERY_CHARS]])[0])
    except ProviderError as exc:
        logger.warning("Query embedding for source %s failed; full text only: %s", source.id, exc)
        return None
    # Filtered HNSW scans keep looking until enough rows of THIS source are found
    # (pgvector >= 0.8; an unknown setting is a harmless placeholder on older versions).
    db.execute(text("SELECT set_config('hnsw.iterative_scan', 'relaxed_order', true)"))
    return list(
        db.scalars(
            text(
                f"SELECT {alias}.id FROM omni_ai.{table} {alias} WHERE {filters} "
                f"AND {alias}.embedding IS NOT NULL "
                f"ORDER BY {alias}.embedding <=> CAST(:qv AS vector) LIMIT :n"
            ),
            {**params, "qv": vector},
        )
    )


def _rank(ids_by_method: list[list[int]], limit: int) -> list[int]:
    scores: dict[int, float] = {}
    for ids in ids_by_method:
        for position, item in enumerate(ids):
            scores[item] = scores.get(item, 0.0) + 1.0 / (RRF_K + position + 1)
    return [i for i, _ in sorted(scores.items(), key=lambda kv: (-kv[1], kv[0]))][:limit]


def is_product_source(source: KbSource, sample_row: dict[str, Any] | None = None) -> bool:
    if source.kind in ("magento", "shopify"):
        return True
    cols = set(source.columns or [])
    if sample_row:
        cols |= set(sample_row.keys())
    return bool(cols & _PRODUCT_COLUMN_HINTS)


def search_rows_detailed(
    db: Session,
    source: KbSource,
    query: str = "",
    match: dict[str, str] | None = None,
    ranges: dict[str, tuple[float | None, float | None]] | None = None,
    embed: Embed | None = None,
    history: tuple[str, ...] | list[str] = (),
) -> ProductSearchResult:
    """Runs unified exact product search on store/product sources, or standard search_rows."""
    config = ColumnConfig.model_validate(source.column_config or {})
    allowed_match = set(config.match_modes())
    allowed_range = set(config.range_names())
    is_prod = is_product_source(source)
    where = ["r.kb_source_id = :source", "r.account_id = :account"]
    params: dict[str, Any] = {
        "source": source.id,
        "account": source.account_id,
        "n": CANDIDATES,
    }
    modes = config.match_modes()
    for i, (column, value) in enumerate((match or {}).items()):
        wanted = match_value(str(value), modes.get(column, "trim")).strip()
        if column in allowed_match and wanted:
            where.append(f"lower(r.cols ->> :mc{i}) = lower(:mv{i})")
            params[f"mc{i}"], params[f"mv{i}"] = column, wanted
    for i, (column, (low, high)) in enumerate((ranges or {}).items()):
        if column not in allowed_range:
            continue
        number = f"(r.cols ->> :rc{i})::numeric"
        params[f"rc{i}"] = column
        if low is not None:
            where.append(f"{number} >= :rmin{i}")
            params[f"rmin{i}"] = low
        if high is not None:
            where.append(f"{number} <= :rmax{i}")
            params[f"rmax{i}"] = high
    has_filter = len(where) > 2
    filters = " AND ".join(where)
    rankings: list[list[int]] = []

    # A question of single letters only says nothing: the filters alone decide, as before.
    if is_prod and re.search(r"\w{2,}", query):
        only: set[int] | None = None
        if has_filter:
            only = set(
                db.scalars(text(f"SELECT r.id FROM omni_ai.kb_rows r WHERE {filters}"), params)
            )
        result = _product_answer(db, source, query, tuple(history), only)
        if not (result.exact or result.similar or result.unconfirmed):
            # Nothing by its words: rows near in meaning, when this source has vectors, are
            # handed over as not confirmed (never as exact).
            near = _vector_ids(db, source, "kb_rows", "r", filters, params, query, embed)
            if near:
                kept = near[: source.top_k]
                found = dict(
                    db.execute(
                        select(KbRow.id, KbRow.cols).where(
                            KbRow.kb_source_id == source.id, KbRow.id.in_(kept)
                        )
                    ).all()
                )
                result.case = "not_found"
                result.unconfirmed = [_cols(found[i]) for i in kept if i in found]
        return result
    terms = query_terms(query)

    if terms:
        params["q"] = tsquery(terms)
        rankings.append(
            list(
                db.scalars(
                    text(
                        "SELECT r.id FROM omni_ai.kb_rows r, to_tsquery('simple', :q) tsq "
                        f"WHERE {filters} AND r.search_tsv @@ tsq "
                        "ORDER BY ts_rank_cd(r.search_tsv, tsq) DESC, r.id LIMIT :n"
                    ),
                    params,
                )
            )
        )
    vector_ids = _vector_ids(db, source, "kb_rows", "r", filters, params, query, embed)
    if vector_ids is not None:
        rankings.append(vector_ids)
    if not terms and vector_ids is None and has_filter:
        rankings.append(
            list(
                db.scalars(
                    text(
                        f"SELECT r.id FROM omni_ai.kb_rows r WHERE {filters} ORDER BY r.id LIMIT :n"
                    ),
                    params,
                )
            )
        )
    ids = _rank(rankings, source.top_k)
    if not ids:
        return ProductSearchResult()
    rows_map: dict[int, Any] = dict(
        db.execute(
            text("SELECT r.id, r.cols FROM omni_ai.kb_rows r WHERE r.id = ANY(:ids)"),
            {"ids": ids},
        ).all()
    )
    return ProductSearchResult(exact=[_cols(rows_map[i]) for i in ids if i in rows_map])


def _product_answer(
    db: Session, source: KbSource, query: str, history: tuple[str, ...], only: set[int] | None
) -> ProductSearchResult:
    """Search v2 for a product source: rows that prove every condition of the question, and
    beside them the similar and the not-confirmed ones, each kind told apart."""
    from app.kb.catalog import catalog_for

    catalog = catalog_for(db, source)
    position = catalog.position
    allowed = None if only is None else {position[i] for i in only if i in position}
    answer = match.search(catalog.vocab, query, limit=source.top_k, history=history, only=allowed)
    exact_ids = [int(key) for key in answer.exact[: source.top_k]]
    similar_ids = [int(s.key) for s in answer.similar[: source.top_k]]
    unconfirmed_ids = [int(key) for key in answer.unconfirmed[: source.top_k]]
    wanted = [*exact_ids, *similar_ids, *unconfirmed_ids]
    rows = (
        {
            row_id: _cols(cols)
            for row_id, cols in db.execute(
                select(KbRow.id, KbRow.cols).where(
                    KbRow.kb_source_id == source.id, KbRow.id.in_(wanted)
                )
            )
        }
        if wanted
        else {}
    )
    differs = {int(s.key): s.differs for s in answer.similar}
    return ProductSearchResult(
        exact=[rows[i] for i in exact_ids if i in rows],
        similar=[{**rows[i], "differs": differs[i]} for i in similar_ids if i in rows],
        multiple_variants=answer.case == "ask" or len(answer.exact) > source.top_k,
        case=answer.case,
        total=len(answer.exact),
        unconfirmed=[rows[i] for i in unconfirmed_ids if i in rows],
        unknown_words=(
            [*answer.question.unknown, *answer.question.guessed] if answer.question else []
        ),
    )


def search_rows(
    db: Session,
    source: KbSource,
    query: str = "",
    match: dict[str, str] | None = None,
    ranges: dict[str, tuple[float | None, float | None]] | None = None,
    embed: Embed | None = None,
    history: tuple[str, ...] | list[str] = (),
) -> list[dict[str, Any]]:
    return search_rows_detailed(
        db, source, query=query, match=match, ranges=ranges, embed=embed, history=history
    ).exact


def _cols(value: Any) -> dict[str, Any]:
    cols = dict(json.loads(value)) if isinstance(value, str) else dict(value)
    return {k: v[:RESULT_CELL_CHARS] if isinstance(v, str) else v for k, v in cols.items()}


def search_chunks(
    db: Session, source: KbSource, query: str, embed: Embed | None = None
) -> list[str]:
    params: dict[str, Any] = {"source": source.id, "account": source.account_id, "n": CANDIDATES}
    filters = "c.kb_source_id = :source AND c.account_id = :account"
    rankings: list[list[int]] = []
    terms = query_terms(query)
    if terms:
        params["q"] = tsquery(terms)
        rankings.append(
            list(
                db.scalars(
                    text(
                        "SELECT c.id FROM omni_ai.kb_chunks c, to_tsquery('simple', :q) tsq "
                        f"WHERE {filters} AND c.search_tsv @@ tsq "
                        "ORDER BY ts_rank_cd(c.search_tsv, tsq) DESC, c.id LIMIT :n"
                    ),
                    params,
                )
            )
        )
    vector_ids = _vector_ids(db, source, "kb_chunks", "c", filters, params, query, embed)
    if vector_ids is not None:
        rankings.append(vector_ids)
    ids = _rank(rankings, CHUNK_RESULTS)
    if not ids:
        return []
    texts: dict[int, str] = dict(
        db.execute(
            text("SELECT c.id, c.text FROM omni_ai.kb_chunks c WHERE c.id = ANY(:ids)"),
            {"ids": ids},
        ).all()
    )
    return [texts[i] for i in ids if i in texts]


def tool_name(source: KbSource) -> str:
    base = re.sub(r"[^a-z0-9]+", "_", source.name.lower()).strip("_")[:40] or "source"
    return f"search_{base}_{source.id}"


def tool_spec(source: KbSource) -> ToolSpec:
    """One tool per structured source. Column names become safe keys (m1…, r1…) because
    providers restrict property names; descriptions carry the real column names."""
    config = ColumnConfig.model_validate(source.column_config or {})
    values: dict[str, list[str]] = source.options.get("match_values", {})
    properties: dict[str, Any] = {
        "query": {"type": "string", "description": "Words to look for in the searchable columns"}
    }
    for i, column in enumerate(config.match_modes(), start=1):
        spec: dict[str, Any] = {"type": "string", "description": f"Exact value of '{column}'"}
        if values.get(column):
            spec["enum"] = values[column]
        properties[f"m{i}"] = spec
    for i, column in enumerate(config.range_names(), start=1):
        properties[f"r{i}"] = {
            "type": "object",
            "description": f"Numeric range of '{column}'",
            "properties": {"min": {"type": "number"}, "max": {"type": "number"}},
        }
    description = source.description or source.name
    return ToolSpec(
        name=tool_name(source),
        description=f"Search '{source.name}': {description}. Returns up to {source.top_k} rows.",
        input_schema={"type": "object", "properties": properties},
    )


def run_tool_detailed(
    db: Session, source: KbSource, arguments: dict[str, Any], embed: Embed | None = None
) -> ProductSearchResult:
    config = ColumnConfig.model_validate(source.column_config or {})
    match_filters = {
        column: str(arguments[f"m{i}"])
        for i, column in enumerate(config.match_modes(), start=1)
        if arguments.get(f"m{i}") not in (None, "")
    }
    ranges: dict[str, tuple[float | None, float | None]] = {}
    for i, column in enumerate(config.range_names(), start=1):
        bounds = arguments.get(f"r{i}")
        if isinstance(bounds, dict):
            ranges[column] = (_float(bounds.get("min")), _float(bounds.get("max")))
    return search_rows_detailed(
        db, source, str(arguments.get("query") or ""), match_filters, ranges, embed
    )


def run_tool(
    db: Session, source: KbSource, arguments: dict[str, Any], embed: Embed | None = None
) -> list[dict[str, Any]]:
    return run_tool_detailed(db, source, arguments, embed).exact


_CASE_NOTES = {
    "ask": "More than one product fits. Ask the customer which one they mean before giving a "
    "price. Rows under similar are other models of the same product.",
    "not_available": "No product in this source meets every condition of the question. Rows "
    "under similar are the nearest ones, and 'differs' names what each one does not meet. Say "
    "what is not available and offer them as alternatives, never as the product asked for.",
    "not_found": "This source does not write the words listed in unknown_words this way. Rows "
    "under "
    "not_confirmed match the rest of the question: compare them with what the customer asked "
    "and offer one only if it truly fits. Never say the product is unavailable because of this "
    "search; say you could not find it, or ask the customer to say it another way.",
    "none": "Nothing in this source matches the question.",
}


_BRIEF = ("name", "title", "sku", "url", "link", "category", "product_type", "differs")


def _brief(rows: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Rows that are not what was asked reach the model as a name and a link only: no stored
    price, stock or description can be told from them."""
    return [{k: row[k] for k in _BRIEF if row.get(k) not in (None, "")} for row in rows]


def extra_excerpts(result: ProductSearchResult) -> list[str]:
    """Similar and not-confirmed rows as text for a suggested reply, each marked as such."""

    def line(row: dict[str, Any]) -> str:
        return "; ".join(f"{k}: {v}" for k, v in row.items() if v != "" and k != "differs")

    lines = [
        f"(similar, not what was asked: differs in {row['differs']}) {line(row)}"
        for row in _brief(result.similar)
    ]
    words = ", ".join(result.unknown_words)
    lines += [
        f"(not confirmed: the source never says {words}) {line(row)}"
        for row in _brief(result.unconfirmed)
    ]
    return lines


def tool_payload(result: ProductSearchResult, rows: list[dict[str, Any]]) -> dict[str, Any]:
    """What the model reads: the exact rows (``rows``, already price-checked by the caller) and,
    told apart from them, the similar and the not-confirmed ones with a note on how to use them."""
    payload: dict[str, Any] = {"results": rows}
    if result.similar:
        payload["similar"] = _brief(result.similar)
    if result.unconfirmed:
        payload["not_confirmed"] = _brief(result.unconfirmed)
        payload["unknown_words"] = result.unknown_words
    note = _CASE_NOTES.get(result.case if result.case != "found" else "")
    if result.total > len(rows) and rows:
        payload["total_matches"] = result.total
        note = (
            f"{result.total} products fit and only the first {len(rows)} are listed. Do not "
            "present them as all there is: ask the customer what narrows it down."
        )
    if note:
        payload["search_note"] = note
    return payload


def _float(value: Any) -> float | None:
    try:
        return None if value is None else float(value)
    except (TypeError, ValueError):
        return None
