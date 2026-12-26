"""Website Knowledge Base crawler (Phase 11 C6).

Crawls a single public website (sitemap first, otherwise same-host links) with strict safety
limits:
- Honest User-Agent naming the product + ``website-sync``.
- Respects ``robots.txt`` (standard ``RobotFileParser``).
- Stops cleanly on 403, 429, or challenge pages (never bypasses protections).
- Re-checks public HTTPS address on every redirect hop and at connection time via
  ``PublicOnlyTransport`` (DNS-rebinding safe).
- Extracts readable text (stripping nav, header, footer, script, style, aside) and
  ``schema.org`` ``Product`` JSON-LD facts (name, price, currency, availability, read timestamp).
"""

from __future__ import annotations

import json
import logging
import re
import time
import urllib.robotparser
import xml.etree.ElementTree as ET
from collections import deque
from dataclasses import dataclass
from datetime import UTC, datetime
from html.parser import HTMLParser
from typing import Any
from urllib.parse import urljoin, urlsplit, urlunsplit

import httpx
from fastapi import HTTPException

from app.kb.stores import StoreError
from app.net import allowed_internal, check_public_https, guarded_transport

logger = logging.getLogger(__name__)

DEFAULT_MAX_PAGES = 50
MAX_ALLOWED_PAGES = 200
DEFAULT_MAX_PAGE_BYTES = 512 * 1024
DEFAULT_MAX_DEPTH = 2
DEFAULT_MAX_TOTAL_SECONDS = 60.0
DEFAULT_PAUSE_SECONDS = 0.25
MAX_REDIRECTS = 3
REQUEST_TIMEOUT_SECONDS = 15.0
# One page in all: the timeout above starts again with every piece that arrives.
PAGE_SECONDS = 30.0
REFUSED = (403, 429)

_SKIP_TAGS = frozenset({"script", "style", "nav", "header", "footer", "aside", "noscript", "svg"})
_CHALLENGE_MARKERS = (
    "just a moment...",
    "attention required! | cloudflare",
    "cf-browser-verification",
    "checking your browser before accessing",
    "please enable cookies",
)


class WebsiteRefusedError(StoreError):
    """The website refused access (403, 429, or bot challenge); keep old content intact."""


@dataclass(frozen=True)
class CrawledPage:
    url: str
    title: str
    text: str
    products: tuple[dict[str, str], ...]
    read_at: str


class _HtmlExtractor(HTMLParser):
    """Extracts readable text (skipping menus/footers/scripts), same-host links, and JSON-LD."""

    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self._skip_depth = 0
        self._in_title = False
        self._in_jsonld = False
        self._jsonld_buf: list[str] = []
        self.title_parts: list[str] = []
        self.text_parts: list[str] = []
        self.links: list[str] = []
        self.jsonld_blocks: list[str] = []

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        t = tag.lower()
        attr_map = {k.lower(): (v or "") for k, v in attrs}
        if t == "script" and attr_map.get("type", "").lower().startswith("application/ld+json"):
            self._in_jsonld = True
            self._jsonld_buf = []
            self._skip_depth += 1
            return
        if t == "title" and self._skip_depth == 0:
            self._in_title = True
        if t in _SKIP_TAGS:
            self._skip_depth += 1
            return
        if t == "a":
            href = attr_map.get("href", "").strip()
            if href and not href.startswith(("#", "mailto:", "tel:", "javascript:")):
                self.links.append(href)

    def handle_endtag(self, tag: str) -> None:
        t = tag.lower()
        if t == "script" and self._in_jsonld:
            self._in_jsonld = False
            self.jsonld_blocks.append("".join(self._jsonld_buf))
            self._jsonld_buf = []
            self._skip_depth = max(0, self._skip_depth - 1)
            return
        if t == "title":
            self._in_title = False
        if t in _SKIP_TAGS:
            self._skip_depth = max(0, self._skip_depth - 1)

    def handle_data(self, data: str) -> None:
        if self._in_jsonld:
            self._jsonld_buf.append(data)
            return
        if self._in_title:
            self.title_parts.append(data)
            return
        if self._skip_depth == 0:
            cleaned = data.strip()
            if cleaned:
                self.text_parts.append(cleaned)


def _extract_schema_products(blocks: list[str], read_at: str) -> tuple[dict[str, str], ...]:
    found: list[dict[str, str]] = []

    def _walk(node: Any) -> None:
        if isinstance(node, list):
            for item in node:
                _walk(item)
            return
        if not isinstance(node, dict):
            return
        if "@graph" in node:
            _walk(node["@graph"])
        raw_type = node.get("@type")
        types = raw_type if isinstance(raw_type, list) else [raw_type]
        if any(isinstance(t, str) and t.lower().endswith("product") for t in types):
            name = str(node.get("name") or "").strip()
            sku = str(node.get("sku") or "").strip()
            offers = node.get("offers")
            if isinstance(offers, list) and offers:
                offers = offers[0]
            price = ""
            currency = ""
            availability = ""
            if isinstance(offers, dict):
                raw_price = offers.get("price") or offers.get("lowPrice")
                if raw_price not in (None, "", 0, "0", "0.0", "0.00"):
                    price = str(raw_price).strip()
                currency = str(offers.get("priceCurrency") or "").strip()
                avail = str(offers.get("availability") or "").strip()
                if "/" in avail:
                    avail = avail.rsplit("/", 1)[-1]
                availability = avail
            if name or price:
                rec = {
                    "name": name,
                    "sku": sku,
                    "price": price,
                    "currency": currency,
                    "availability": availability,
                    "read_at": read_at,
                }
                found.append({k: v for k, v in rec.items() if v})

    for raw in blocks:
        try:
            _walk(json.loads(raw))
        except ValueError:
            continue
    return tuple(found)


def _normalize_url(url: str) -> str:
    parts = urlsplit(url.strip())
    path = parts.path or "/"
    return urlunsplit((parts.scheme.lower(), parts.netloc.lower(), path, parts.query, ""))


def _is_challenge_page(response: httpx.Response) -> bool:
    if response.headers.get("cf-mitigated", "").lower() == "challenge":
        return True
    sample = response.text[:4000].lower()
    return any(marker in sample for marker in _CHALLENGE_MARKERS)


def _build_user_agent(product_name: str | None) -> str:
    slug = re.sub(r"[^A-Za-z0-9_-]+", "-", (product_name or "FonexOmni").strip()).strip("-")
    return f"{slug or 'FonexOmni'}-website-sync/1.0"


def _read_page(
    client: httpx.Client, url: str, *, headers: dict[str, str], max_bytes: int
) -> httpx.Response:
    """GET one address, read piece by piece: it stops at ``max_bytes`` (unpacked) or
    ``PAGE_SECONDS``, whatever the site goes on sending."""
    until = time.monotonic() + PAGE_SECONDS
    body = bytearray()
    timeout = httpx.Timeout(REQUEST_TIMEOUT_SECONDS, connect=10.0)
    with client.stream(
        "GET", url, headers=headers, follow_redirects=False, timeout=timeout
    ) as answer:
        if not answer.is_redirect and answer.status_code not in REFUSED:
            for piece in answer.iter_bytes():
                body += piece
                if len(body) > max_bytes:
                    raise StoreError("Page exceeds maximum size limit")
                if time.monotonic() > until:
                    raise StoreError("Website request failed: the page took too long")
        # The body is unpacked already.
        packed = ("content-encoding", "content-length", "transfer-encoding")
        kept = [(k, v) for k, v in answer.headers.multi_items() if k.lower() not in packed]
        return httpx.Response(
            answer.status_code, headers=kept, content=bytes(body), request=answer.request
        )


def _safe_get(
    client: httpx.Client,
    url: str,
    *,
    headers: dict[str, str],
    production: bool,
    max_bytes: int,
) -> httpx.Response:
    """GET with manual redirect checking (re-validating public HTTPS on every hop)."""
    current = url
    for _ in range(MAX_REDIRECTS + 1):
        try:
            check_public_https(current, production=production, label="Website URL")
        except HTTPException as exc:
            raise StoreError(str(exc.detail)) from exc
        try:
            resp = _read_page(client, current, headers=headers, max_bytes=max_bytes)
        except httpx.HTTPError as exc:
            raise StoreError(f"Website request failed: {type(exc).__name__}") from exc
        if 300 <= resp.status_code < 400 and resp.headers.get("location"):
            current = _normalize_url(urljoin(current, resp.headers["location"]))
            # An outside site must not choose which allowed internal page is read.
            target = urlsplit(current).hostname
            if allowed_internal(target) and target != urlsplit(url).hostname:
                raise StoreError("Website URL must be a public https address")
            continue
        if resp.status_code in REFUSED or _is_challenge_page(resp):
            raise WebsiteRefusedError(
                "The website refused access; ask the site administrator to allow this server."
            )
        return resp
    raise StoreError("Too many redirects while reading website")


def _parse_robots(
    client: httpx.Client,
    origin: str,
    *,
    headers: dict[str, str],
    production: bool,
) -> tuple[urllib.robotparser.RobotFileParser, list[str]]:
    rp = urllib.robotparser.RobotFileParser()
    sitemaps: list[str] = []
    robots_url = f"{origin}/robots.txt"
    try:
        resp = _safe_get(
            client, robots_url, headers=headers, production=production, max_bytes=131072
        )
    except WebsiteRefusedError:
        raise
    except StoreError:
        rp.parse([])
        return rp, sitemaps
    if resp.status_code == 200:
        lines = resp.text.splitlines()
        rp.parse(lines)
        for line in lines:
            if line.lower().startswith("sitemap:"):
                sm = line.split(":", 1)[1].strip()
                if sm.startswith(("http://", "https://")):
                    sitemaps.append(_normalize_url(sm))
    else:
        rp.parse([])
    return rp, sitemaps


def _discover_sitemap_urls(
    client: httpx.Client,
    sitemap_urls: list[str],
    *,
    host: str,
    headers: dict[str, str],
    production: bool,
    max_pages: int,
) -> list[str]:
    found: list[str] = []
    seen: set[str] = set()
    for sm_url in sitemap_urls:
        if len(found) >= max_pages:
            break
        if urlsplit(sm_url).netloc.lower() != host:
            continue
        try:
            resp = _safe_get(
                client, sm_url, headers=headers, production=production, max_bytes=1024 * 1024
            )
        except WebsiteRefusedError:
            raise
        except StoreError:
            continue
        if resp.status_code != 200:
            continue
        try:
            root = ET.fromstring(resp.text)
        except ET.ParseError:
            continue
        for loc in root.iter():
            if loc.tag.endswith("loc") and loc.text:
                u = _normalize_url(loc.text)
                if urlsplit(u).netloc.lower() == host and u not in seen:
                    seen.add(u)
                    found.append(u)
                    if len(found) >= max_pages:
                        break
    return found


def crawl_website(
    start_url: str,
    *,
    max_pages: int = DEFAULT_MAX_PAGES,
    max_page_bytes: int = DEFAULT_MAX_PAGE_BYTES,
    max_depth: int = DEFAULT_MAX_DEPTH,
    max_total_seconds: float = DEFAULT_MAX_TOTAL_SECONDS,
    pause_seconds: float = DEFAULT_PAUSE_SECONDS,
    production: bool = False,
    product_name: str | None = None,
    client: httpx.Client | None = None,
) -> list[CrawledPage]:
    """Crawl ``start_url`` within safety limits and return extracted pages."""
    root_url = _normalize_url(start_url)
    parts = urlsplit(root_url)
    if parts.scheme not in ("http", "https") or not parts.netloc:
        raise StoreError("Website URL must start with http:// or https://")
    host = parts.netloc.lower()
    origin = f"{parts.scheme}://{host}"
    limit_pages = max(1, min(max_pages, MAX_ALLOWED_PAGES))
    ua = _build_user_agent(product_name)
    headers = {"User-Agent": ua, "Accept": "text/html,application/xhtml+xml,text/plain;q=0.8"}

    owns_client = client is None
    if client is None:
        transport = guarded_transport(production=production)
        http = httpx.Client(transport=transport, follow_redirects=False)
    else:
        http = client

    started = time.monotonic()
    pages: list[CrawledPage] = []
    visited: set[str] = set()
    try:
        rp, robots_sitemaps = _parse_robots(http, origin, headers=headers, production=production)
        sitemap_candidates = robots_sitemaps or [f"{origin}/sitemap.xml"]
        seed_urls = _discover_sitemap_urls(
            http,
            sitemap_candidates,
            host=host,
            headers=headers,
            production=production,
            max_pages=limit_pages,
        )
        queue: deque[tuple[str, int]] = deque()
        if seed_urls:
            for u in seed_urls:
                queue.append((u, 0))
        else:
            queue.append((root_url, 0))

        while queue and len(pages) < limit_pages:
            if time.monotonic() - started >= max_total_seconds:
                break
            url, depth = queue.popleft()
            if url in visited:
                continue
            visited.add(url)
            if not rp.can_fetch(ua, url) or not rp.can_fetch("*", url):
                continue
            if pages and pause_seconds > 0:
                time.sleep(pause_seconds)
            try:
                resp = _safe_get(
                    http, url, headers=headers, production=production, max_bytes=max_page_bytes
                )
            except WebsiteRefusedError:
                raise
            except StoreError:
                continue
            if resp.status_code != 200:
                continue
            ctype = resp.headers.get("content-type", "").lower()
            if "html" not in ctype and "text/plain" not in ctype:
                continue
            read_at = datetime.now(UTC).strftime("%Y-%m-%d %H:%M UTC")
            extractor = _HtmlExtractor()
            extractor.feed(resp.text)
            title = " ".join(" ".join(extractor.title_parts).split())
            body_text = "\n".join(extractor.text_parts)
            products = _extract_schema_products(extractor.jsonld_blocks, read_at)
            if body_text or products:
                pages.append(
                    CrawledPage(
                        url=url,
                        title=title or url,
                        text=body_text,
                        products=products,
                        read_at=read_at,
                    )
                )
            if not seed_urls and depth < max_depth:
                for href in extractor.links:
                    nxt = _normalize_url(urljoin(url, href))
                    nparts = urlsplit(nxt)
                    if (
                        nparts.scheme in ("http", "https")
                        and nparts.netloc.lower() == host
                        and nxt not in visited
                    ):
                        queue.append((nxt, depth + 1))
    finally:
        if owns_client:
            http.close()

    if not pages:
        raise StoreError("No readable pages were found at this website address.")
    return pages


def pages_to_document_text(pages: list[CrawledPage]) -> str:
    """Format crawled pages (including schema.org Product facts and source URL) for chunking."""
    sections: list[str] = []
    for page in pages:
        lines = [f"Page: {page.title}", f"Source URL: {page.url}", f"Read at: {page.read_at}"]
        for prod in page.products:
            facts = ", ".join(f"{k}: {v}" for k, v in prod.items())
            lines.append(f"Product: {facts}")
        if page.text:
            lines.append(page.text)
        sections.append("\n".join(lines))
    return "\n\n---\n\n".join(sections)
