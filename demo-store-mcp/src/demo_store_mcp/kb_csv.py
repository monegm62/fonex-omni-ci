"""Export the seeded catalogue as products.csv for a Knowledge Base Smart Search file source.

Suggested column roles (see README): Search = search_text; Match = brand, category, cpu,
ram_gb, storage_type, in_stock; Range = price_egp, screen_inches; Readonly = the rest.
Prices and stock here are the "nightly snapshot"; the live values come from check_items.
"""

from __future__ import annotations

import csv
import io
import sys
from collections.abc import Iterable
from pathlib import Path

from demo_store_mcp.catalogue import Product, seed_products

COLUMNS = (
    "sku",
    "name_en",
    "name_ar",
    "brand",
    "category",
    "cpu",
    "ram_gb",
    "storage_gb",
    "storage_type",
    "gpu",
    "screen_inches",
    "refresh_hz",
    "price_egp",
    "in_stock",
    "warranty_months",
    "product_url",
    "search_text",
)

_CATEGORY_AR = {
    "laptops": "لابتوب",
    "screens": "شاشة",
    "phones": "موبايل",
    "accessories": "اكسسوارات",
}


def _blank_zero(value: float) -> str:
    if not value:
        return ""
    return f"{value:g}"


def _search_text(product: Product) -> str:
    specs = [
        product.cpu,
        f"{product.ram_gb}GB RAM" if product.ram_gb else "",
        f"{product.storage_gb}GB {product.storage_type}".strip() if product.storage_gb else "",
        product.gpu if product.gpu and product.gpu != "Integrated" else "",
        f'{product.screen_inches:g}"' if product.screen_inches else "",
        f"{product.refresh_hz}Hz" if product.refresh_hz else "",
    ]
    parts = [
        product.name_en,
        product.name_ar,
        product.brand,
        product.category,
        _CATEGORY_AR[product.category],
        *[spec for spec in specs if spec],
    ]
    return " | ".join(parts)


def _row(product: Product) -> dict[str, str]:
    return {
        "sku": product.sku,
        "name_en": product.name_en,
        "name_ar": product.name_ar,
        "brand": product.brand,
        "category": product.category,
        "cpu": product.cpu,
        "ram_gb": _blank_zero(product.ram_gb),
        "storage_gb": _blank_zero(product.storage_gb),
        "storage_type": product.storage_type,
        "gpu": product.gpu,
        "screen_inches": _blank_zero(product.screen_inches),
        "refresh_hz": _blank_zero(product.refresh_hz),
        "price_egp": str(product.snapshot_price),
        "in_stock": "yes" if product.snapshot_in_stock else "no",
        "warranty_months": str(product.warranty_months),
        "product_url": f"https://store.example.com/p/{product.sku.lower()}",
        "search_text": _search_text(product),
    }


def render_csv(products: Iterable[Product]) -> str:
    buffer = io.StringIO()
    writer = csv.DictWriter(buffer, fieldnames=COLUMNS, lineterminator="\n")
    writer.writeheader()
    for product in products:
        writer.writerow(_row(product))
    return buffer.getvalue()


def main() -> None:
    """Write products.csv (default: next to pyproject.toml) or the path given as argv[1]."""
    target = Path(sys.argv[1]) if len(sys.argv) > 1 else Path.cwd() / "products.csv"
    target.write_text(render_csv(seed_products()), encoding="utf-8", newline="")
    print(f"wrote {target}")


if __name__ == "__main__":
    main()
