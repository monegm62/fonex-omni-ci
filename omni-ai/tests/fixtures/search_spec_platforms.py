"""Real platform wire-format builders for the 6 invented shops (Search Spec A5).

Each shop enters the sync through its real platform parser with only HTTP mocked:
- electronics: Public Magento 2 GraphQL
  Docs: https://developer.adobe.com/commerce/webapi/graphql/schema/products/queries/products/
- clothes: Shopify storefront ``/products.json`` (no categories)
  Docs: https://shopify.dev/docs/api/ajax/reference/product
- medicine: Magento 2 REST (brand & colour as attribute option numbers)
  Docs: https://developer.adobe.com/commerce/webapi/rest/quick-reference/
- food: CSV file (no categories)
- car_parts & furniture: Website pages with ``schema.org`` Product / BreadcrumbList / Store JSON-LD
  Docs: https://schema.org/Product
"""

from __future__ import annotations

import csv
import io
import json
from typing import Any

import httpx


def _details_html(details: dict[str, str], *, long_prefix: str = "") -> str:
    items = "".join(f"<li>{k}: {v}</li>" for k, v in details.items() if v)
    prefix = f"<p>{long_prefix}</p>" if long_prefix else ""
    return f"{prefix}<ul>{items}</ul>"


def build_magento_graphql_transport(
    rows: list[dict[str, Any]],
    *,
    base_url: str = "https://electronics.example.test",
) -> httpx.MockTransport:
    """Public Magento 2 GraphQL transport serving paginated ``products`` queries."""
    items: list[dict[str, Any]] = []
    for idx, row in enumerate(rows):
        gt = row["gt"]
        raw = row["raw"]
        desc_html = _details_html(
            gt["details"],
            long_prefix=row.get("long_prefix", ""),
        )
        cats = (
            [{"uid": f"cat-{idx % 12}", "name": raw["category"], "level": 2, "path": f"1/2/{idx}"}]
            if raw.get("category")
            else []
        )
        items.append(
            {
                "sku": gt["sku"],
                "name": raw["name"],
                "url_key": gt["url_key"],
                "url_suffix": ".html",
                "stock_status": "IN_STOCK"
                if raw.get("in_stock", "yes") == "yes"
                else "OUT_OF_STOCK",
                "categories": cats,
                "short_description": {"html": f"<p>{raw.get('short_description', '')}</p>"},
                "description": {"html": desc_html},
                "image": {"url": f"{base_url}/media/{gt['sku'].lower()}.jpg"},
                "price_range": {
                    "minimum_price": {
                        "final_price": {"value": gt["price"], "currency": "EGP"},
                    }
                },
            }
        )

    def handler(req: httpx.Request) -> httpx.Response:
        if req.url.path.endswith("/graphql"):
            body = json.loads(req.content.decode("utf-8"))
            variables = body.get("variables") or {}
            page_size = int(variables.get("pageSize") or 100)
            current_page = int(variables.get("currentPage") or 1)
            start = (current_page - 1) * page_size
            chunk = items[start : start + page_size]
            total_pages = max(1, (len(items) + page_size - 1) // page_size)
            return httpx.Response(
                200,
                json={
                    "data": {
                        "products": {
                            "total_count": len(items),
                            "page_info": {
                                "current_page": current_page,
                                "page_size": page_size,
                                "total_pages": total_pages,
                            },
                            "items": chunk,
                        }
                    }
                },
            )
        return httpx.Response(404)

    return httpx.MockTransport(handler)


def build_shopify_transport(
    rows: list[dict[str, Any]],
    *,
    base_url: str = "https://clothes.example.test",
) -> httpx.MockTransport:
    """Shopify ``/products.json`` transport (empty ``product_type``: no categories)."""
    products: list[dict[str, Any]] = []
    for idx, row in enumerate(rows, start=1):
        gt = row["gt"]
        raw = row["raw"]
        desc_html = _details_html(gt["details"], long_prefix=row.get("long_prefix", ""))
        products.append(
            {
                "id": 10000 + idx,
                "title": raw["name"],
                "handle": gt["url_key"],
                "body_html": f"<p>{raw.get('short_description', '')}</p>{desc_html}",
                "vendor": raw.get("brand", ""),
                "product_type": "",  # clothes shop has NO categories
                "tags": [],
                "variants": [
                    {
                        "id": 20000 + idx,
                        "sku": gt["sku"],
                        "price": str(gt["price"]),
                        "available": raw.get("in_stock", "yes") == "yes",
                    }
                ],
                "images": [{"src": f"{base_url}/cdn/{gt['sku'].lower()}.jpg"}],
            }
        )

    def handler(req: httpx.Request) -> httpx.Response:
        if req.url.path.endswith("/products.json"):
            page = int(req.url.params.get("page") or 1)
            limit = int(req.url.params.get("limit") or 250)
            start = (page - 1) * limit
            return httpx.Response(200, json={"products": products[start : start + limit]})
        return httpx.Response(404)

    return httpx.MockTransport(handler)


def build_magento_rest_transport(
    rows: list[dict[str, Any]],
    *,
    base_url: str = "https://medicine.example.test",
) -> httpx.MockTransport:
    """Magento 2 REST transport with brand and colour encoded as numeric option IDs."""
    brand_to_id: dict[str, str] = {}
    cat_to_id: dict[str, int] = {}
    items: list[dict[str, Any]] = []
    render_by_sku: dict[str, dict[str, Any]] = {}

    for idx, row in enumerate(rows, start=1):
        gt = row["gt"]
        raw = row["raw"]
        brand_val = raw.get("brand", "")
        brand_opt = ""
        if brand_val:
            if brand_val not in brand_to_id:
                brand_to_id[brand_val] = str(400 + len(brand_to_id) + 1)
            brand_opt = brand_to_id[brand_val]
        cat_val = raw.get("category", "")
        cat_links: list[dict[str, Any]] = []
        if cat_val:
            if cat_val not in cat_to_id:
                cat_to_id[cat_val] = 20 + len(cat_to_id) + 1
            cat_links.append({"position": 0, "category_id": str(cat_to_id[cat_val])})

        desc_html = _details_html(gt["details"], long_prefix=row.get("long_prefix", ""))
        custom_attrs: list[dict[str, Any]] = [
            {"attribute_code": "url_key", "value": gt["url_key"]},
            {"attribute_code": "description", "value": desc_html},
            {"attribute_code": "short_description", "value": raw.get("short_description", "")},
        ]
        if brand_opt:
            custom_attrs.append({"attribute_code": "brand", "value": brand_opt})

        items.append(
            {
                "id": idx,
                "sku": gt["sku"],
                "name": raw["name"],
                "price": gt["price"],
                "status": 1,
                "visibility": 4,
                "extension_attributes": {
                    "category_links": cat_links,
                    "stock_item": {"is_in_stock": raw.get("in_stock", "yes") == "yes"},
                },
                "custom_attributes": custom_attrs,
            }
        )
        render_by_sku[gt["sku"]] = {
            "sku": gt["sku"],
            "currency_code": "EGP",
            "is_salable": raw.get("in_stock", "yes") == "yes",
            "price_info": {"final_price": gt["price"]},
        }

    brand_options = [{"label": lbl, "value": opt} for lbl, opt in brand_to_id.items()]
    category_items = [{"id": cid, "name": cname} for cname, cid in cat_to_id.items()]

    def handler(req: httpx.Request) -> httpx.Response:
        path = req.url.path
        if path.endswith("/V1/store/storeViews"):
            return httpx.Response(200, json=[{"id": 0, "code": "admin"}, {"id": 2, "code": "ar"}])
        if path.endswith("/V1/store/storeConfigs"):
            return httpx.Response(
                200,
                json=[
                    {
                        "id": 2,
                        "code": "ar",
                        "base_currency_code": "EGP",
                        "default_display_currency_code": "EGP",
                    }
                ],
            )
        if path.endswith("/V1/products/attributes/brand/options"):
            return httpx.Response(200, json=brand_options)
        if path.endswith("/V1/categories/list"):
            return httpx.Response(200, json={"items": category_items})
        if path.endswith("/V1/products-render-info"):
            skus_raw = req.url.params.get("searchCriteria[filter_groups][0][filters][0][value]", "")
            wanted = [s.strip() for s in skus_raw.split(",") if s.strip()]
            return httpx.Response(
                200,
                json={"items": [render_by_sku[s] for s in wanted if s in render_by_sku]},
            )
        if path.endswith("/V1/products"):
            page = int(req.url.params.get("searchCriteria[currentPage]") or 1)
            size = int(req.url.params.get("searchCriteria[pageSize]") or 100)
            start = (page - 1) * size
            return httpx.Response(
                200,
                json={"items": items[start : start + size], "total_count": len(items)},
            )
        return httpx.Response(404)

    return httpx.MockTransport(handler)


def build_csv_bytes(rows: list[dict[str, Any]]) -> bytes:
    """CSV bytes for the food shop (no categories column)."""
    buf = io.StringIO()
    cols = ["sku", "name", "price", "currency", "in_stock", "brand", "url_key", "description"]
    writer = csv.DictWriter(buf, fieldnames=cols)
    writer.writeheader()
    for row in rows:
        gt = row["gt"]
        raw = row["raw"]
        details_lines = "\n".join(f"{k}: {v}" for k, v in gt["details"].items() if v)
        desc = f"{raw.get('short_description', '')}\n{details_lines}".strip()
        writer.writerow(
            {
                "sku": gt["sku"],
                "name": raw["name"],
                "price": str(gt["price"]),
                "currency": "EGP",
                "in_stock": raw.get("in_stock", "yes"),
                "brand": raw.get("brand", ""),
                "url_key": gt["url_key"],
                "description": desc,
            }
        )
    return buf.getvalue().encode("utf-8")


def build_schema_org_transport(
    rows: list[dict[str, Any]],
    branches: list[dict[str, str]],
    *,
    base_url: str,
) -> httpx.MockTransport:
    """Website transport serving robots.txt, sitemap.xml, and HTML pages with schema.org JSON-LD."""
    pages: dict[str, str] = {}
    urls: list[str] = []

    for row in rows:
        gt = row["gt"]
        raw = row["raw"]
        path = f"/p/{gt['url_key']}"
        full_url = f"{base_url}{path}"
        urls.append(full_url)
        details_html = _details_html(gt["details"], long_prefix=row.get("long_prefix", ""))
        ld_product: dict[str, Any] = {
            "@context": "https://schema.org",
            "@type": "Product",
            "sku": gt["sku"],
            "name": raw["name"],
            "description": raw.get("short_description", ""),
            "category": raw.get("category", ""),
            "offers": {
                "@type": "Offer",
                "price": gt["price"],
                "priceCurrency": "EGP",
                "availability": (
                    "https://schema.org/InStock"
                    if raw.get("in_stock", "yes") == "yes"
                    else "https://schema.org/OutOfStock"
                ),
            },
        }
        if raw.get("brand"):
            ld_product["brand"] = {"@type": "Brand", "name": raw["brand"]}
        pages[path] = (
            "<!doctype html><html><head>"
            f"<title>{raw['name']}</title>"
            f'<script type="application/ld+json">{json.dumps(ld_product, ensure_ascii=False)}'
            "</script></head><body>"
            f"<h1>{raw['name']}</h1>{details_html}</body></html>"
        )

    # Branch page with schema.org Store records
    branch_ld = [
        {
            "@context": "https://schema.org",
            "@type": "Store",
            "name": b["name"],
            "address": f"{b['area']}, {b['city']} - {b['address']}",
            "telephone": b["phone"],
            "openingHours": b["hours"],
        }
        for b in branches
    ]
    pages["/branches"] = (
        "<!doctype html><html><head><title>Branches</title>"
        f'<script type="application/ld+json">{json.dumps(branch_ld, ensure_ascii=False)}'
        "</script></head><body><h1>Branches</h1></body></html>"
    )
    urls.append(f"{base_url}/branches")

    sitemap = (
        '<?xml version="1.0" encoding="UTF-8"?>'
        '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">'
        + "".join(f"<url><loc>{u}</loc></url>" for u in urls)
        + "</urlset>"
    )

    def handler(req: httpx.Request) -> httpx.Response:
        p = req.url.path
        if p == "/robots.txt":
            return httpx.Response(
                200, text=f"User-agent: *\nAllow: /\nSitemap: {base_url}/sitemap.xml"
            )
        if p == "/sitemap.xml":
            return httpx.Response(200, text=sitemap, headers={"content-type": "application/xml"})
        if p in pages:
            return httpx.Response(200, text=pages[p], headers={"content-type": "text/html"})
        return httpx.Response(404)

    return httpx.MockTransport(handler)
