"""Live price & stock verification before quoting a product (Phase 11 C0.6).

Supports all three store connection methods:
1. Public Magento GraphQL by SKU (respects 400/403/429 with per-source cooldown).
2. Magento REST `/rest/<store_view>/V1/products-render-info` by SKU.
3. File source + Admin-configured MCP tool (`live_price_mcp_tool` & `live_price_sku_column`).

Total timeout is bounded to ~3 s; results are cached for 60 s per `(source_id, sku)`.
When the store refuses or times out, falls back to the stored price WITH its sync timestamp
(unless older than the source's `max_price_age_hours`, in which case no price is returned). An
uploaded file is as new as its owner made it, so its prices have no age limit of their own.
"""

from __future__ import annotations

import logging
import re
import threading
from collections.abc import Callable
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from time import monotonic
from typing import Any
from urllib.parse import quote
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

import httpx
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.kb.columns import number
from app.kb.stores import (
    _public_price,
    _public_stock,
    _sync_user_agent,
    resolve_magento_store_view,
    store_client,
)
from app.models import KbSource, McpConnection, McpTool
from app.workspace import DEFAULT_TIMEZONE

logger = logging.getLogger(__name__)

LIVE_TIMEOUT = httpx.Timeout(3.0, connect=1.5)
CACHE_TTL_SEC = 60.0
REFUSAL_COOLDOWN_SEC = 300.0
# Stores are read every night; an uploaded file is not.
MAX_PRICE_AGE_HOURS = {"magento": 24, "shopify": 48}
# A file's own names for its price: "Price", "سعر البيع".
_PRICE_NAME_RE = re.compile(r"price|سعر", re.IGNORECASE)
MAX_LIVE_SKUS = 5

SKU_GRAPHQL_QUERY = """
query LiveCheck($skus: [String!]!) {
  products(filter: { sku: { in: $skus } }, pageSize: 5) {
    items {
      sku
      stock_status
      price_range {
        minimum_price {
          final_price { value currency }
        }
      }
    }
  }
}
""".strip()

_CURRENCY_NUMBER_RE = re.compile(
    r"(?:(?P<pre>EGP|SAR|AED|USD|\$|ج\.م|جنيه|ريال|درهم)\s*(?P<num1>\d[\d,]*(?:\.\d{1,2})?))"
    r"|(?:(?P<num2>\d[\d,]*(?:\.\d{1,2})?)\s*(?P<post>EGP|SAR|AED|USD|\$|ج\.م|جنيه|ريال|درهم))",
    re.IGNORECASE,
)

_lock = threading.Lock()
_price_cache: dict[tuple[int, str], tuple[float, dict[str, Any]]] = {}
_refusal_until: dict[int, float] = {}


def reset_live_price_cache() -> None:
    with _lock:
        _price_cache.clear()
        _refusal_until.clear()


@dataclass
class CheckedProduct:
    sku: str
    name: str
    price: str
    currency: str
    in_stock: str
    url: str
    live_checked: bool
    checked_at: str | None
    price_stale: bool = False
    as_of_label: str = ""
    # Every price the stored row shows ("Price", "Old price"): the answer may name them.
    row_prices: tuple[str, ...] = ()


@dataclass
class LivePriceReport:
    products: list[CheckedProduct] = field(default_factory=list)
    live_checked: bool = False
    store_refused: bool = False
    checked_at: str | None = None


def _is_in_cooldown(source_id: int) -> bool:
    with _lock:
        until = _refusal_until.get(source_id, 0.0)
        return monotonic() < until


def _mark_refused(source_id: int) -> None:
    with _lock:
        _refusal_until[source_id] = monotonic() + REFUSAL_COOLDOWN_SEC


def _get_cached(source_id: int, sku: str) -> dict[str, Any] | None:
    now = monotonic()
    with _lock:
        entry = _price_cache.get((source_id, sku))
        if entry and entry[0] > now:
            return dict(entry[1])
    return None


def _put_cached(source_id: int, sku: str, data: dict[str, Any]) -> None:
    with _lock:
        _price_cache[(source_id, sku)] = (monotonic() + CACHE_TTL_SEC, dict(data))


def _fetch_graphql_skus(
    base_url: str, store_view: str, skus: list[str], product_name: str
) -> tuple[dict[str, dict[str, Any]], bool]:
    headers = {
        "Accept": "application/json",
        "Content-Type": "application/json",
        "Store": store_view or "default",
        "User-Agent": _sync_user_agent(product_name),
    }
    try:
        res = store_client().post(
            f"{base_url}/graphql",
            json={"query": SKU_GRAPHQL_QUERY, "variables": {"skus": skus}},
            headers=headers,
            timeout=LIVE_TIMEOUT,
            follow_redirects=False,
        )
    except httpx.HTTPError:
        return {}, False
    if res.status_code in (400, 401, 403, 429):
        return {}, True
    if res.status_code != 200:
        return {}, False
    try:
        body = res.json()
    except ValueError:
        return {}, True
    items = (((body or {}).get("data") or {}).get("products") or {}).get("items")
    if not isinstance(items, list):
        return {}, False
    out: dict[str, dict[str, Any]] = {}
    for item in items:
        if not isinstance(item, dict):
            continue
        sku = str(item.get("sku") or "").strip()
        if not sku:
            continue
        price, currency = _public_price(item)
        out[sku] = {"price": price, "currency": currency, "in_stock": _public_stock(item)}
    return out, False


def _fetch_rest_skus(
    base_url: str, store_view: str, token: str, skus: list[str]
) -> tuple[dict[str, dict[str, Any]], bool]:
    resolved = resolve_magento_store_view(base_url, store_view, token)
    if resolved is None:  # the store view is not confirmed: no live price, never a guessed one
        return {}, False
    store_id, currency_code = resolved
    prefix = f"{base_url}/rest/{quote(store_view)}" if store_view else f"{base_url}/rest"
    try:
        res = store_client().get(
            f"{prefix}/V1/products-render-info",
            params={
                "searchCriteria[filter_groups][0][filters][0][field]": "sku",
                "searchCriteria[filter_groups][0][filters][0][value]": ",".join(skus),
                "searchCriteria[filter_groups][0][filters][0][condition_type]": "in",
                "storeId": store_id,
                "currencyCode": currency_code,
            },
            headers={"Accept": "application/json", "Authorization": f"Bearer {token}"},
            timeout=LIVE_TIMEOUT,
            follow_redirects=False,
        )
    except httpx.HTTPError:
        return {}, False
    if res.status_code in (400, 401, 403, 429):
        return {}, True
    if res.status_code != 200:
        return {}, False
    try:
        body = res.json()
    except ValueError:
        return {}, False
    items = (body or {}).get("items")
    if not isinstance(items, list):
        return {}, False
    out: dict[str, dict[str, Any]] = {}
    for item in items:
        if not isinstance(item, dict):
            continue
        sku = str(item.get("sku") or "").strip()
        raw_pinfo = item.get("price_info")
        pinfo = raw_pinfo if isinstance(raw_pinfo, dict) else {}
        final = pinfo.get("final_price")
        parsed = None if isinstance(final, bool) or final is None else number(str(final))
        price = (
            str(int(parsed))
            if (parsed is not None and parsed > 0 and parsed.is_integer())
            else (str(parsed) if (parsed is not None and parsed > 0) else "")
        )
        stock_raw = item.get("is_salable")
        in_stock = (
            "yes"
            if stock_raw in (True, "1", 1, "yes")
            else ("no" if stock_raw in (False, "0", 0, "no") else "")
        )
        out[sku] = {
            "price": price,
            "currency": str(item.get("currency_code") or currency_code or ""),
            "in_stock": in_stock,
        }
    return out, False


McpPriceCaller = Callable[[str, list[str]], dict[str, dict[str, Any]]]


def _format_as_of_label(
    synced_at: datetime | None,
    current: datetime,
    *,
    timezone_name: str | None = None,
    language: str = "ar",
) -> str:
    """H5.5: Format stored-price timestamp in the workspace's timezone & language,
    including the date whenever synced_at is not on the same local day as current."""
    if synced_at is None:
        return ""
    tz_key = (timezone_name or "").strip() or DEFAULT_TIMEZONE
    try:
        tz = ZoneInfo(tz_key)
    except ZoneInfoNotFoundError:
        tz = ZoneInfo(DEFAULT_TIMEZONE)
    local_sync = synced_at.astimezone(tz)
    local_now = current.astimezone(tz)
    stamp = (
        local_sync.strftime("%H:%M")
        if local_sync.date() == local_now.date()
        else local_sync.strftime("%Y-%m-%d %H:%M")
    )
    if (language or "ar").lower().startswith("en"):
        return f"Price as of {stamp}"
    return f"السعر حسب آخر تحديث {stamp}"


def build_mcp_price_caller(
    db: Session, account_id: int, *, production: bool = False
) -> McpPriceCaller | None:
    """H5.3: Returns a live-price caller backed by the workspace's connected MCP servers."""
    from app.mcp import client as mcp_client

    connections = list(
        db.scalars(select(McpConnection).where(McpConnection.account_id == account_id)).all()
    )
    if not connections:
        return None
    tools = list(db.scalars(select(McpTool).where(McpTool.account_id == account_id)).all())
    conn_by_id = {c.id: c for c in connections}

    def _call(tool_ref: str, skus: list[str]) -> dict[str, dict[str, Any]]:
        if not tool_ref or not skus:
            return {}
        target_conn: McpConnection | None = None
        tool_name = tool_ref
        if ":" in tool_ref:
            prefix, maybe_tool = tool_ref.split(":", 1)
            for c in connections:
                if str(c.id) == prefix or c.name == prefix:
                    target_conn = c
                    tool_name = maybe_tool
                    break
        if target_conn is None:
            for t in tools:
                if t.name == tool_name and t.connection_id in conn_by_id:
                    target_conn = conn_by_id[t.connection_id]
                    break
        if target_conn is None:
            return {}
        raw = mcp_client.call_tool(
            target_conn,
            tool_name,
            {"skus": skus},
            production=production,
            timeout=3.0,
        )
        return _parse_mcp_price_response(raw)

    return _call


def _parse_mcp_price_response(raw: Any) -> dict[str, dict[str, Any]]:
    import json

    data = raw
    if isinstance(raw, str):
        try:
            data = json.loads(raw)
        except ValueError:
            return {}
    if isinstance(data, dict):
        items = data.get("items")
    elif isinstance(data, list):
        items = data
    else:
        items = []
    if not isinstance(items, list):
        return {}
    out: dict[str, dict[str, Any]] = {}
    for item in items:
        if not isinstance(item, dict):
            continue
        sku = str(item.get("sku") or "").strip()
        if not sku:
            continue
        val = item.get("price") or item.get("final_price")
        parsed = None if isinstance(val, bool) or val is None else number(str(val))
        price = (
            str(int(parsed))
            if (parsed is not None and parsed > 0 and parsed.is_integer())
            else (str(parsed) if (parsed is not None and parsed > 0) else "")
        )
        stock_raw = item.get("in_stock") if "in_stock" in item else item.get("is_salable")
        in_stock = (
            "yes"
            if stock_raw in (True, "1", 1, "yes", "IN_STOCK")
            else ("no" if stock_raw in (False, "0", 0, "no", "OUT_OF_STOCK") else "")
        )
        out[sku] = {
            "price": price,
            "currency": str(item.get("currency") or item.get("currency_code") or ""),
            "in_stock": in_stock,
        }
    return out


def _row_prices(row: dict[str, Any]) -> tuple[str, ...]:
    values = [str(v) for n, v in row.items() if _PRICE_NAME_RE.search(n) and v not in (None, "")]
    return tuple(v for v in values if (number(v) or 0) > 0)


def check_live_prices(
    source: KbSource,
    rows: list[dict[str, Any]],
    *,
    token: str = "",
    product_name: str = "Fonex Omni",
    mcp_caller: McpPriceCaller | None = None,
    now: datetime | None = None,
    timezone_name: str | None = None,
    language: str = "ar",
) -> LivePriceReport:
    """Checks live price & stock for up to 5 matched rows using the source's connection way."""
    current = now or datetime.now(UTC)
    options = source.options or {}
    sku_col = str(options.get("live_price_sku_column") or "sku")
    max_age_h = options.get("max_price_age_hours") or MAX_PRICE_AGE_HOURS.get(source.kind)
    target_rows = rows[:MAX_LIVE_SKUS]
    skus = [str(r.get(sku_col) or r.get("sku") or "").strip() for r in target_rows]
    skus = [s for s in skus if s]

    live_map: dict[str, dict[str, Any]] = {}
    missing_skus: list[str] = []
    for sku in skus:
        cached = _get_cached(source.id, sku)
        if cached is not None:
            live_map[sku] = cached
        else:
            missing_skus.append(sku)

    refused = False
    if missing_skus and not _is_in_cooldown(source.id):
        fetched: dict[str, dict[str, Any]] = {}
        if source.kind == "magento":
            base_url = str(options.get("base_url") or "").rstrip("/")
            store_view = str(options.get("store_view") or "").strip()
            if base_url:
                if token:
                    fetched, refused = _fetch_rest_skus(base_url, store_view, token, missing_skus)
                else:
                    fetched, refused = _fetch_graphql_skus(
                        base_url, store_view, missing_skus, product_name
                    )
        elif source.kind in ("file", "smart_search") and mcp_caller is not None:
            tool_ref = str(options.get("live_price_mcp_tool") or "").strip()
            if tool_ref:
                try:
                    fetched = mcp_caller(tool_ref, missing_skus) or {}
                except Exception:
                    logger.warning("MCP live price check failed for source %s", source.id)
        if refused:
            _mark_refused(source.id)
        for sku, data in fetched.items():
            _put_cached(source.id, sku, data)
            live_map[sku] = data
    elif missing_skus and _is_in_cooldown(source.id):
        refused = True

    synced_at = source.synced_at
    if synced_at is not None and synced_at.tzinfo is None:
        synced_at = synced_at.replace(tzinfo=UTC)
    is_too_old = (
        max_age_h is not None
        and synced_at is not None
        and (current - synced_at) > timedelta(hours=int(max_age_h))
    )
    as_of_label_text = _format_as_of_label(
        synced_at, current, timezone_name=timezone_name, language=language
    )

    checked_products: list[CheckedProduct] = []
    any_live = False
    for row in target_rows:
        sku = str(row.get(sku_col) or row.get("sku") or "").strip()
        name = str(row.get("name") or row.get("title") or "").strip()
        url = str(row.get("url") or "").strip()
        if sku and sku in live_map:
            any_live = True
            info = live_map[sku]
            checked_products.append(
                CheckedProduct(
                    sku=sku,
                    name=name,
                    price=str(info.get("price") or ""),
                    currency=str(info.get("currency") or row.get("currency") or ""),
                    in_stock=str(info.get("in_stock") or row.get("in_stock") or ""),
                    url=url,
                    live_checked=True,
                    checked_at=current.isoformat(),
                )
            )
        else:
            stored_price = "" if is_too_old else str(row.get("price") or row.get("price_egp") or "")
            row_prices = () if is_too_old else _row_prices(row)
            checked_products.append(
                CheckedProduct(
                    sku=sku,
                    name=name,
                    price=stored_price,
                    currency=str(row.get("currency") or ""),
                    in_stock=str(row.get("in_stock") or row.get("available") or ""),
                    url=url,
                    live_checked=False,
                    checked_at=synced_at.isoformat() if synced_at else None,
                    price_stale=is_too_old,
                    as_of_label=as_of_label_text if row_prices else "",
                    row_prices=row_prices,
                )
            )

    return LivePriceReport(
        products=checked_products,
        live_checked=any_live,
        store_refused=refused,
        checked_at=current.isoformat()
        if any_live
        else (synced_at.isoformat() if synced_at else None),
    )


def verify_prices_in_text(text: str, checked_products: list[CheckedProduct]) -> bool:
    """C0.6 price guard: every currency-tagged number in `text` MUST match one of
    `checked_products`.
    If a price in the generated text does not match any checked product, returns False."""
    allowed_prices: set[float] = set()
    for prod in checked_products:
        for shown in (prod.price, *prod.row_prices):
            val = number(shown) if shown else None
            if val is not None and val > 0:
                allowed_prices.add(round(val, 2))

    for match in _CURRENCY_NUMBER_RE.finditer(text or ""):
        raw_num = (match.group("num1") or match.group("num2") or "").replace(",", "")
        val = number(raw_num)
        if val is None or val <= 0:
            continue
        if not allowed_prices:
            return False
        if not any(abs(val - p) < 0.01 for p in allowed_prices):
            return False
    return True
