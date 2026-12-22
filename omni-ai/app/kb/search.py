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

from sqlalchemy import text
from sqlalchemy.orm import Session

from app.kb.columns import ColumnConfig, match_value
from app.kb.text import query_terms, tsquery
from app.models import KbSource
from app.providers.base import ProviderError, ToolSpec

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


def search_rows(
    db: Session,
    source: KbSource,
    query: str = "",
    match: dict[str, str] | None = None,
    ranges: dict[str, tuple[float | None, float | None]] | None = None,
    embed: Embed | None = None,
) -> list[dict[str, Any]]:
    config = ColumnConfig.model_validate(source.column_config or {})
    allowed_match = set(config.match_modes())
    allowed_range = set(config.range_names())
    where = ["r.kb_source_id = :source", "r.account_id = :account"]
    params: dict[str, Any] = {"source": source.id, "account": source.account_id, "n": CANDIDATES}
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
        # No usable words (empty, or only 1-letter tokens): the filters alone decide. Without
        # a filter there is nothing to decide by, so nothing is found.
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
        return []
    rows: dict[int, Any] = dict(
        db.execute(
            text("SELECT r.id, r.cols FROM omni_ai.kb_rows r WHERE r.id = ANY(:ids)"),
            {"ids": ids},
        ).all()
    )
    return [_cols(rows[i]) for i in ids if i in rows]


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


def run_tool(
    db: Session, source: KbSource, arguments: dict[str, Any], embed: Embed | None = None
) -> list[dict[str, Any]]:
    config = ColumnConfig.model_validate(source.column_config or {})
    match = {
        column: str(arguments[f"m{i}"])
        for i, column in enumerate(config.match_modes(), start=1)
        if arguments.get(f"m{i}") not in (None, "")
    }
    ranges: dict[str, tuple[float | None, float | None]] = {}
    for i, column in enumerate(config.range_names(), start=1):
        bounds = arguments.get(f"r{i}")
        if isinstance(bounds, dict):
            ranges[column] = (_float(bounds.get("min")), _float(bounds.get("max")))
    return search_rows(db, source, str(arguments.get("query") or ""), match, ranges, embed)


def _float(value: Any) -> float | None:
    try:
        return None if value is None else float(value)
    except (TypeError, ValueError):
        return None
