"""The products.csv export for Knowledge Base Smart Search."""

from __future__ import annotations

import csv
import io
import re
from pathlib import Path

from demo_store_mcp.catalogue import seed_products
from demo_store_mcp.kb_csv import COLUMNS, render_csv

CSV_PATH = Path(__file__).resolve().parent.parent / "products.csv"


def _rows(text: str) -> list[dict[str, str]]:
    return list(csv.DictReader(io.StringIO(text)))


def test_checked_in_csv_matches_the_seeded_catalogue() -> None:
    assert CSV_PATH.read_text(encoding="utf-8") == render_csv(seed_products())


def test_catalogue_covers_four_categories_with_about_forty_products() -> None:
    rows = _rows(render_csv(seed_products()))
    assert len(rows) == 40
    assert {row["category"] for row in rows} == {"laptops", "screens", "phones", "accessories"}
    assert len({row["sku"] for row in rows}) == 40


def test_columns_support_search_match_range_and_readonly_roles() -> None:
    rows = _rows(render_csv(seed_products()))
    assert list(rows[0].keys()) == list(COLUMNS)
    for row in rows:
        assert row["search_text"]
        assert re.search(r"[؀-ۿ]", row["name_ar"]), row["sku"]
        assert int(row["price_egp"]) > 0
        assert row["in_stock"] in {"yes", "no"}
        assert row["product_url"].startswith("https://store.example.com/")


def test_search_text_carries_both_languages() -> None:
    for row in _rows(render_csv(seed_products())):
        assert row["name_en"] in row["search_text"]
        assert row["name_ar"] in row["search_text"]
