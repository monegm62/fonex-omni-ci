"""Read a store's catalogue into a Smart Search table (Shopify ``products.json``, Magento 2 REST).

Calls never follow redirects (a redirect names the host to use instead), time out after 30 s
(5 s to connect) and read at most 20 MB per answer; one sync reads for at most 10 minutes and
200 MB in all. Every error message is safe to show to the admin: it never carries the store's
answer, a header, a path or query of a redirect, or the Magento token.
"""

import json
import re
from collections.abc import Iterator
from dataclasses import dataclass, field
from html.parser import HTMLParser
from time import monotonic
from time import sleep as _sleep
from typing import Any
from urllib.parse import quote, urlsplit

import httpx

from app.kb.columns import ColumnConfig, EnumColumn, RangeColumn, number
from app.kb.parsing import Table
from app.providers.base import shared_http_client

STORE_KINDS = frozenset({"shopify", "magento"})
TIMEOUT = httpx.Timeout(30.0, connect=5.0)
MAX_RESPONSE_BYTES = 20 * 1024 * 1024
MAX_TOTAL_BYTES = 200 * 1024 * 1024  # one sync, every page
MAX_SYNC_SECONDS = 600.0  # one sync reads the store for at most 10 minutes
MAX_PAGES = 200  # Shopify: 250 products a page
MAX_MAGENTO_PAGES = 250  # Magento REST: 200 products a page
MAGENTO_GRAPHQL_PAGE_SIZE = 100
MAX_MAGENTO_GRAPHQL_PAGES = 500  # Magento GraphQL: 100 products a page (50,000 max)
MAGENTO_GRAPHQL_MIN_INTERVAL = 1.0  # at most 1 request per second
SHOPIFY_PAGE_SIZE = 250
MAGENTO_PAGE_SIZE = 200
MAX_PRODUCT_TYPES = 50
DESCRIPTION_CHARS = 2000
CELL_CHARS = 5000
UTM_QUERY = "utm_source=fonex&utm_medium=chat"
PRODUCTS_JSON_MESSAGE = (
    "URL must be a direct link to /products.json (e.g. https://store.com/products.json)"
)
PRODUCT_TYPES_MESSAGE = (
    "Stores with more than 50 product types should turn off product type filtering "
    "to avoid sync failures."
)
NO_PRODUCTS_MESSAGE = "The store returned no products"
TOKEN_REFUSED_MESSAGE = "The store refused the access token; enter a valid integration token"
PUBLIC_REFUSED_MESSAGE = (
    "The store refused public catalogue access; ask the store administrator to allow "
    "this server or provide an integration token"
)
CHALLENGE_RE = re.compile(
    r"cf-challenge|just a moment|attention required|captcha|access denied", re.IGNORECASE
)
MAGENTO_GRAPHQL_QUERY = """
query CatalogueSync($pageSize: Int!, $currentPage: Int!) {
  products(search: "", pageSize: $pageSize, currentPage: $currentPage) {
    total_count
    page_info { current_page page_size total_pages }
    items {
      sku
      name
      url_key
      url_suffix
      stock_status
      short_description { html }
      image { url }
      price_range {
        minimum_price {
          final_price { value currency }
        }
      }
    }
  }
}
""".strip()
TOO_SLOW_MESSAGE = "Reading the store took longer than 10 minutes; try again later"
TOO_LARGE_MESSAGE = "The store's catalogue is larger than Smart Search reads"
ALL_FILTERED_MESSAGE = (
    "Every product was left out by the source's filters (out of stock or disabled); "
    "the previous products are kept"
)
REDIRECT_STATUSES = frozenset({301, 302, 307, 308})
# The settings that decide what a sync reads (a change asks for a new sync).
STORE_OPTION_KEYS = (
    "url",
    "base_url",
    "store_view",
    "exclude_out_of_stock",
    "append_utm",
    "product_type_filter",
    "variant_price_filter",
)
SHOPIFY_COLUMNS = [
    "title",
    "description",
    "vendor",
    "tags",
    "product_type",
    "price",
    "available",
    "url",
    "image",
]
MAGENTO_COLUMNS = ["sku", "name", "price", "description", "url", "image", "in_stock"]


class StoreError(Exception):
    """The store could not be read; the message is safe to show to the admin."""


def store_client() -> httpx.Client:
    """The HTTP client for store calls (tests swap in a mock transport here)."""
    return shared_http_client()


def is_products_json_url(url: str) -> bool:
    parts = urlsplit(url)
    return (
        parts.scheme in ("http", "https")
        and bool(parts.hostname)
        and not parts.query
        and not parts.fragment
        and parts.path.endswith("/products.json")
    )


def shopify_config(options: dict[str, Any]) -> ColumnConfig:
    """Search: title, description, tags, vendor; Match: product type and Range: price when
    their filters are on; every other column is Readonly."""
    return ColumnConfig(
        embedding_columns=["title", "description", "tags", "vendor"],
        enum_columns=(
            [EnumColumn(column="product_type")] if options.get("product_type_filter") else []
        ),
        range_columns=[RangeColumn(column="price")] if options.get("variant_price_filter") else [],
    )


def magento_config() -> ColumnConfig:
    """Search: name, description; Match: sku; Range: price; Readonly: url, image, in_stock."""
    return ColumnConfig(
        embedding_columns=["name", "description"],
        enum_columns=[EnumColumn(column="sku")],
        range_columns=[RangeColumn(column="price")],
    )


def store_config(kind: str, options: dict[str, Any]) -> ColumnConfig:
    return shopify_config(options) if kind == "shopify" else magento_config()


def store_columns(kind: str) -> list[str]:
    return list(SHOPIFY_COLUMNS if kind == "shopify" else MAGENTO_COLUMNS)


class _PlainText(HTMLParser):
    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.parts: list[str] = []
        self._hidden = 0

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        if tag in ("script", "style"):
            self._hidden += 1
        self.parts.append(" ")

    def handle_endtag(self, tag: str) -> None:
        if tag in ("script", "style") and self._hidden:
            self._hidden -= 1
        self.parts.append(" ")

    def handle_data(self, data: str) -> None:
        if not self._hidden:
            self.parts.append(data)


def plain_text(value: object, limit: int = DESCRIPTION_CHARS) -> str:
    """HTML to one line of text: tags, scripts and styles dropped, entities decoded."""
    parser = _PlainText()
    parser.feed(str(value or ""))
    parser.close()
    return _cell("".join(parser.parts), limit)  # entities are decoded by the parser


def _cell(value: object, limit: int = CELL_CHARS) -> str:
    """PostgreSQL text and JSONB refuse NUL bytes; whitespace runs become one space."""
    text = "" if value is None else str(value)
    return re.sub(r"\s+", " ", text.replace("\x00", "")).strip()[:limit]


def _number_text(value: object) -> str:
    if isinstance(value, bool) or value is None:
        return ""
    if isinstance(value, float) and value.is_integer():
        return str(int(value))
    return _cell(value)


class StoreHttpError(StoreError):
    """A non-200 answer or a body that is not JSON (each store maps it to its own message)."""

    def __init__(self, status: int, *, not_json: bool = False, challenge: bool = False) -> None:
        super().__init__(f"HTTP {status}")
        self.status, self.not_json, self.challenge = status, not_json, challenge


@dataclass
class _Budget:
    """What one sync may still spend: a deadline and a byte count over every page."""

    deadline: float = field(default_factory=lambda: monotonic() + MAX_SYNC_SECONDS)
    bytes_left: int = field(default_factory=lambda: MAX_TOTAL_BYTES)

    def check_time(self) -> None:
        if monotonic() > self.deadline:
            raise StoreError(TOO_SLOW_MESSAGE)

    def spend(self, size: int) -> None:
        self.bytes_left -= size
        if self.bytes_left < 0:
            raise StoreError(TOO_LARGE_MESSAGE)
        self.check_time()


def _redirect_host(response: httpx.Response) -> str:
    """Only the host name of a redirect target (its path or query may carry a secret)."""
    location = response.headers.get("location", "")
    try:
        host = urlsplit(location).hostname
    except ValueError:
        host = None
    return host or response.request.url.host


def _request_json(
    method: str,
    url: str,
    *,
    budget: _Budget,
    headers: dict[str, str],
    params: dict[str, Any] | None = None,
    json_body: dict[str, Any] | None = None,
) -> Any:
    budget.check_time()
    try:
        with store_client().stream(
            method,
            url,
            params=params,
            json=json_body,
            headers=headers,
            timeout=TIMEOUT,
            follow_redirects=False,
        ) as response:
            if response.status_code in REDIRECT_STATUSES:
                host = _redirect_host(response)
                raise StoreError(f"The store redirects to {host}; use that address")
            if response.status_code != 200:
                raise StoreHttpError(response.status_code)
            body = bytearray()
            for chunk in response.iter_bytes():
                body += chunk
                budget.spend(len(chunk))
                if len(body) > MAX_RESPONSE_BYTES:
                    raise StoreError("The store's answer is larger than 20 MB")
    except httpx.HTTPError as exc:
        raise StoreError("The store could not be reached; try again later") from exc
    try:
        return json.loads(bytes(body))
    except ValueError as exc:
        snippet = bytes(body[:8192]).decode("utf-8", errors="ignore")
        is_challenge = bool(CHALLENGE_RE.search(snippet))
        raise StoreHttpError(200, not_json=True, challenge=is_challenge) from exc


def _get_json(url: str, *, params: dict[str, Any], headers: dict[str, str], budget: _Budget) -> Any:
    return _request_json("GET", url, params=params, headers=headers, budget=budget)


def _http_message(exc: StoreHttpError) -> str:
    return f"The store answered with an error (HTTP {exc.status}); try again later"


# --- Shopify ---------------------------------------------------------------------------------


def _shopify_page(url: str, page: int, budget: _Budget) -> list[Any]:
    try:
        answer = _get_json(
            url,
            params={"limit": SHOPIFY_PAGE_SIZE, "page": page},
            headers={"Accept": "application/json"},
            budget=budget,
        )
    except StoreHttpError as exc:
        moved = exc.not_json or exc.status == 404 or 300 <= exc.status < 400
        raise StoreError(PRODUCTS_JSON_MESSAGE if moved else _http_message(exc)) from exc
    products = answer.get("products") if isinstance(answer, dict) else None
    if not isinstance(products, list):
        raise StoreError(PRODUCTS_JSON_MESSAGE)
    return products


def _shopify_pages(url: str, budget: _Budget) -> Iterator[list[dict[str, Any]]]:
    seen: set[str] = set()
    for page in range(1, MAX_PAGES + 2):
        products = _shopify_page(url, page, budget)
        fresh = [p for p in products if isinstance(p, dict) and _key(p) not in seen]
        if not fresh:  # an empty page, or a server that ignores ?page= and repeats itself
            return
        if page > MAX_PAGES:  # the page after the ceiling still has products
            raise StoreError(
                f"The store has more than {MAX_PAGES} pages of products; Smart Search loads "
                f"up to {MAX_PAGES * SHOPIFY_PAGE_SIZE:,} products"
            )
        seen.update(_key(p) for p in fresh)
        yield fresh
        if len(products) < SHOPIFY_PAGE_SIZE:  # a short page is the last one
            return


def _key(product: dict[str, Any]) -> str:
    return str(product.get("id") or product.get("handle") or id(product))


def _lowest_price(variants: list[Any]) -> str:
    prices = [
        (value, str(v.get("price")))
        for v in variants
        if isinstance(v, dict) and (value := number(str(v.get("price") or ""))) is not None
    ]
    return _cell(min(prices)[1]) if prices else ""


def _first_image(product: dict[str, Any]) -> str:
    images = product.get("images")
    first = images[0] if isinstance(images, list) and images else product.get("image")
    return _cell(first.get("src")) if isinstance(first, dict) else ""


def _shopify_row(product: dict[str, Any], store_base: str, append_utm: bool) -> dict[str, str]:
    variants = product.get("variants")
    if not isinstance(variants, list):
        variants = []
    tags = product.get("tags")
    handle = _cell(product.get("handle"))
    link = f"{store_base}/products/{quote(handle)}" if handle else ""
    if link and append_utm:
        link = f"{link}?{UTM_QUERY}"
    return {
        "title": _cell(product.get("title")),
        "description": plain_text(product.get("body_html")),
        "vendor": _cell(product.get("vendor")),
        "tags": _cell(", ".join(str(t) for t in tags) if isinstance(tags, list) else tags),
        "product_type": _cell(product.get("product_type")),
        "price": _lowest_price(variants),
        "available": (
            "yes"
            if any(isinstance(v, dict) and v.get("available") is True for v in variants)
            else "no"
        ),
        "url": link,
        "image": _first_image(product),
    }


def fetch_shopify(options: dict[str, Any]) -> Table:
    url = str(options.get("url") or "")
    if not is_products_json_url(url):
        raise StoreError(PRODUCTS_JSON_MESSAGE)
    # Product pages live next to the feed: https://s.com/en/products.json -> /en/products/<h>.
    store_base = url[: -len("/products.json")]
    append_utm = bool(options.get("append_utm"))
    rows: list[dict[str, str]] = []
    fetched = 0
    for page in _shopify_pages(url, _Budget()):
        fetched += len(page)
        rows += [_shopify_row(p, store_base, append_utm) for p in page]
    if not fetched:
        raise StoreError(NO_PRODUCTS_MESSAGE)
    if options.get("exclude_out_of_stock"):
        rows = [r for r in rows if r["available"] == "yes"]
    if not rows:
        raise StoreError(ALL_FILTERED_MESSAGE)
    types = {r["product_type"] for r in rows if r["product_type"]}
    if options.get("product_type_filter") and len(types) > MAX_PRODUCT_TYPES:
        raise StoreError(PRODUCT_TYPES_MESSAGE)
    return Table(list(SHOPIFY_COLUMNS), rows)


# --- Magento ---------------------------------------------------------------------------------


def _magento_pages(base_url: str, token: str) -> Iterator[list[dict[str, Any]]]:
    seen: set[str] = set()
    fetched = 0
    budget = _Budget()
    for page in range(1, MAX_MAGENTO_PAGES + 1):
        try:
            answer = _get_json(
                f"{base_url}/rest/V1/products",
                params={
                    "searchCriteria[pageSize]": MAGENTO_PAGE_SIZE,
                    "searchCriteria[currentPage]": page,
                },
                headers={"Accept": "application/json", "Authorization": f"Bearer {token}"},
                budget=budget,
            )
        except StoreHttpError as exc:
            raise StoreError(_magento_message(exc)) from exc
        items = answer.get("items") if isinstance(answer, dict) else None
        if not isinstance(items, list):
            raise StoreError("The store's answer is not a Magento product list")
        fresh = [i for i in items if isinstance(i, dict) and _magento_key(i) not in seen]
        if not fresh:
            return
        seen.update(_magento_key(i) for i in fresh)
        fetched += len(items)
        yield fresh
        total = answer.get("total_count")
        # Magento answers the last page again past the end, so total_count decides.
        if len(items) < MAGENTO_PAGE_SIZE or (isinstance(total, int) and fetched >= total):
            return
    raise StoreError(
        f"The store has more than {MAX_MAGENTO_PAGES} pages of products; Smart Search loads "
        f"up to {MAX_MAGENTO_PAGES * MAGENTO_PAGE_SIZE:,} products"
    )


def _magento_message(exc: StoreHttpError) -> str:
    if exc.status in (401, 403):
        return TOKEN_REFUSED_MESSAGE
    if exc.not_json or exc.status == 404:
        return "The Magento REST API was not found at this address; check the store URL"
    return _http_message(exc)


def _magento_key(item: dict[str, Any]) -> str:
    return str(item.get("id") or item.get("sku") or id(item))


def _attributes(item: dict[str, Any]) -> dict[str, Any]:
    found = item.get("custom_attributes")
    if not isinstance(found, list):
        return {}
    return {
        str(a.get("attribute_code")): a.get("value")
        for a in found
        if isinstance(a, dict) and a.get("attribute_code")
    }


def _in_stock(item: dict[str, Any]) -> str:
    extension = item.get("extension_attributes")
    stock = extension.get("stock_item") if isinstance(extension, dict) else None
    if not isinstance(stock, dict) or "is_in_stock" not in stock:
        return ""  # unknown
    return "yes" if stock.get("is_in_stock") else "no"


def _magento_row(item: dict[str, Any], base_url: str) -> dict[str, str]:
    attributes = _attributes(item)
    url_key = _cell(attributes.get("url_key"))
    image = _cell(attributes.get("image"))
    if image and image != "no_selection":
        image = f"{base_url}/media/catalog/product/{image.lstrip('/')}"
    else:
        image = ""
    return {
        "sku": _cell(item.get("sku")),
        "name": _cell(item.get("name")),
        "price": _number_text(item.get("price")),
        "description": plain_text(
            attributes.get("description") or attributes.get("short_description")
        ),
        "url": f"{base_url}/{quote(url_key)}.html" if url_key else "",
        "image": image,
        "in_stock": _in_stock(item),
    }


def _sync_user_agent(product_name: str) -> str:
    clean = re.sub(r"[\r\n\x00-\x1f\x7f]+", " ", product_name).strip() or "Fonex Omni"
    return f"{clean} catalogue-sync"


def _public_price(item: dict[str, Any]) -> tuple[str, str]:
    """Final price and currency from a storefront GraphQL item; 0 or missing stays empty."""
    price_range = item.get("price_range")
    minimum = price_range.get("minimum_price") if isinstance(price_range, dict) else None
    final = minimum.get("final_price") if isinstance(minimum, dict) else None
    if not isinstance(final, dict):
        return "", ""
    currency = _cell(final.get("currency"), 12)
    raw = final.get("value")
    parsed = None if isinstance(raw, bool) or raw is None else number(str(raw))
    if parsed is None or parsed <= 0:
        return "", currency
    return _number_text(raw), currency


def _public_stock(item: dict[str, Any]) -> str:
    status = str(item.get("stock_status") or "").upper()
    if status == "IN_STOCK":
        return "yes"
    if status == "OUT_OF_STOCK":
        return "no"
    return ""


def _public_magento_row(item: dict[str, Any], base_url: str) -> dict[str, str]:
    price, currency = _public_price(item)
    short_desc = item.get("short_description")
    desc_html = short_desc.get("html") if isinstance(short_desc, dict) else ""
    description = plain_text(desc_html)
    # Keep MAGENTO_COLUMNS identical to REST and price numeric for RangeColumn.
    if currency and price:
        description = f"{description} ({currency})".strip() if description else currency
    url_key = _cell(item.get("url_key"))
    url_suffix = _cell(item.get("url_suffix")) or ".html"
    image_obj = item.get("image")
    image = _cell(image_obj.get("url")) if isinstance(image_obj, dict) else ""
    return {
        "sku": _cell(item.get("sku")),
        "name": _cell(item.get("name")),
        "price": price,
        "description": description[:DESCRIPTION_CHARS],
        "url": f"{base_url}/{quote(url_key)}{url_suffix}" if url_key else "",
        "image": image,
        "in_stock": _public_stock(item),
    }


def _public_magento_message(exc: StoreHttpError) -> str:
    if exc.status in (401, 403, 429) or exc.challenge:
        return PUBLIC_REFUSED_MESSAGE
    if exc.not_json or exc.status == 404:
        return "The Magento GraphQL API was not found at this address; check the store URL"
    return _http_message(exc)


def _public_magento_pages(
    base_url: str, store_view: str, product_name: str
) -> Iterator[list[dict[str, Any]]]:
    seen: set[str] = set()
    fetched = 0
    budget = _Budget()
    last_request_at: float | None = None
    headers = {
        "Accept": "application/json",
        "Content-Type": "application/json",
        "Store": store_view or "default",
        "User-Agent": _sync_user_agent(product_name),
    }
    page_size = MAGENTO_GRAPHQL_PAGE_SIZE
    for page in range(1, MAX_MAGENTO_GRAPHQL_PAGES + 1):
        if last_request_at is not None:
            wait = MAGENTO_GRAPHQL_MIN_INTERVAL - (monotonic() - last_request_at)
            if wait > 0:
                _sleep(wait)
        last_request_at = monotonic()
        try:
            answer = _request_json(
                "POST",
                f"{base_url}/graphql",
                headers=headers,
                json_body={
                    "query": MAGENTO_GRAPHQL_QUERY,
                    "variables": {"pageSize": page_size, "currentPage": page},
                },
                budget=budget,
            )
        except StoreHttpError as exc:
            raise StoreError(_public_magento_message(exc)) from exc
        data = answer.get("data") if isinstance(answer, dict) else None
        products = data.get("products") if isinstance(data, dict) else None
        items = products.get("items") if isinstance(products, dict) else None
        if not isinstance(items, list):
            raise StoreError("The store's GraphQL answer is not a Magento product list")
        fresh = [i for i in items if isinstance(i, dict) and _magento_key(i) not in seen]
        if not fresh:
            return
        seen.update(_magento_key(i) for i in fresh)
        fetched += len(items)
        yield fresh
        page_info = products.get("page_info") if isinstance(products, dict) else None
        total_pages = page_info.get("total_pages") if isinstance(page_info, dict) else None
        total_count = products.get("total_count") if isinstance(products, dict) else None
        if (
            len(items) < page_size
            or (isinstance(total_pages, int) and page >= total_pages)
            or (isinstance(total_count, int) and fetched >= total_count)
        ):
            return
    raise StoreError(
        f"The store has more than {MAX_MAGENTO_GRAPHQL_PAGES} pages of products; Smart Search "
        f"loads up to {MAX_MAGENTO_GRAPHQL_PAGES * page_size:,} products"
    )


def fetch_magento(
    options: dict[str, Any], token: str, *, product_name: str = "Fonex Omni"
) -> Table:
    base_url = str(options.get("base_url") or "").rstrip("/")
    rows: list[dict[str, str]] = []
    fetched = 0
    if token:
        for page in _magento_pages(base_url, token):
            fetched += len(page)
            rows += [
                _magento_row(item, base_url)
                for item in page
                if item.get("status") in (1, "1")  # 1 = enabled, 2 = disabled
            ]
    else:
        store_view = str(options.get("store_view") or "").strip()
        for page in _public_magento_pages(base_url, store_view, product_name):
            fetched += len(page)
            rows += [_public_magento_row(item, base_url) for item in page]
    if not fetched:
        raise StoreError(NO_PRODUCTS_MESSAGE)
    if options.get("exclude_out_of_stock"):
        rows = [r for r in rows if r["in_stock"] != "no"]
    if not rows:
        raise StoreError(ALL_FILTERED_MESSAGE)
    return Table(list(MAGENTO_COLUMNS), rows)
