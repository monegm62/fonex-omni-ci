"""Phase 11 C0: the three store ways and the live price (matching: ``tests/test_kb_match*``)."""

from __future__ import annotations

import json
from datetime import UTC, datetime, timedelta
from typing import Any

import httpx
import pytest
from sqlalchemy.orm import Session

from app.kb import live_price, stores
from app.kb.columns import ColumnConfig
from app.kb.ingest import load_table
from app.kb.parsing import Table
from app.models import AiRun, KbSource
from app.providers.fake import FakeChatProvider


def test_c0_three_store_ways_return_identical_products_and_final_prices(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """C0.1 + C0.5: Public GraphQL, Magento REST (with products-render-info), and File+MCP
    must find the exact same products and the exact same final discounted price."""
    live_price.reset_live_price_cache()
    sample = [
        {
            "sku": "SAM-S26U-512-BLK",
            "name": "سامسونج جلاكسي S26 الترا 512GB - أسود",
            "base_price": 72000,
            "final_price": 68000,  # active catalog price rule / special price!
            "currency": "EGP",
            "category": "Smartphones",
            "in_stock": True,
        },
        {
            "sku": "COV-S26U-1",
            "name": "جراب حماية أسود لهاتف سامسونج جلاكسي S26 الترا",
            "base_price": 350,
            "final_price": 310,
            "currency": "EGP",
            "category": "Mobile Covers",
            "in_stock": True,
        },
        {
            "sku": "HIDDEN-VAR-1",
            "name": "سامسونج جلاكسي S26 الترا 512GB مخفي",
            "base_price": 68000,
            "final_price": 68000,
            "currency": "EGP",
            "category": "Smartphones",
            "in_stock": True,
            "visibility": 1,  # Not Visible Individually -> MUST be excluded!
        },
        {
            "sku": "DISABLED-1",
            "name": "سامسونج جلاكسي S26 الترا معطل",
            "base_price": 68000,
            "final_price": 68000,
            "currency": "EGP",
            "category": "Smartphones",
            "in_stock": True,
            "status": 2,  # Disabled -> MUST be excluded!
        },
        {
            "sku": "ZERO-PRICE-1",
            "name": "سماعة سامسونج بادز 3 برو",
            "base_price": 0,
            "final_price": 0,
            "currency": "EGP",
            "category": "Headphones",
            "in_stock": True,
        },
    ]

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path.endswith("/graphql"):
            body = json.loads(request.content.decode("utf-8"))
            vars_ = body.get("variables") or {}
            if "skus" in vars_:
                wanted = set(vars_["skus"])
                items = [
                    {
                        "sku": p["sku"],
                        "stock_status": "IN_STOCK" if p["in_stock"] else "OUT_OF_STOCK",
                        "price_range": {
                            "minimum_price": {
                                "final_price": {
                                    "value": p["final_price"],
                                    "currency": p["currency"],
                                }
                            }
                        },
                    }
                    for p in sample
                    if p["sku"] in wanted
                ]
            else:
                items = [
                    {
                        "sku": p["sku"],
                        "name": p["name"],
                        "url_key": p["sku"].lower(),
                        "url_suffix": ".html",
                        "stock_status": "IN_STOCK" if p["in_stock"] else "OUT_OF_STOCK",
                        "categories": [{"name": p["category"]}],
                        "short_description": {"html": ""},
                        "image": {"url": f"https://shop.test/{p['sku']}.jpg"},
                        "price_range": {
                            "minimum_price": {
                                "final_price": {
                                    "value": p["final_price"],
                                    "currency": p["currency"],
                                }
                            }
                        },
                    }
                    for p in sample
                    if p.get("status", 1) == 1 and p.get("visibility", 4) != 1
                ]
            return httpx.Response(
                200,
                json={
                    "data": {
                        "products": {
                            "total_count": len(items),
                            "page_info": {"current_page": 1, "page_size": 100, "total_pages": 1},
                            "items": items,
                        }
                    }
                },
            )

        if "products-render-info" in request.url.path:
            skus_param = request.url.params.get(
                "searchCriteria[filter_groups][0][filters][0][value]", ""
            )
            wanted = set(skus_param.split(",")) if skus_param else set()
            items = [
                {
                    "sku": p["sku"],
                    "currency_code": p["currency"],
                    "is_salable": p["in_stock"],
                    "price_info": {
                        "final_price": p["final_price"],
                        "regular_price": p["base_price"],
                    },
                }
                for p in sample
                if not wanted or p["sku"] in wanted
            ]
            return httpx.Response(200, json={"items": items})

        if request.url.path.endswith("/V1/store/storeConfigs"):
            return httpx.Response(200, json=[{"id": 2, "code": "ar", "base_currency_code": "EGP"}])

        if request.url.path.endswith("/V1/products"):
            items = [
                {
                    "id": i + 1,
                    "sku": p["sku"],
                    "name": p["name"],
                    "price": p["base_price"],
                    "status": p.get("status", 1),
                    "visibility": p.get("visibility", 4),
                    "custom_attributes": [
                        {"attribute_code": "category_name", "value": p["category"]}
                    ],
                    "extension_attributes": {"stock_item": {"is_in_stock": p["in_stock"]}},
                }
                for i, p in enumerate(sample)
            ]
            return httpx.Response(200, json={"items": items, "total_count": len(items)})

        return httpx.Response(404)

    mock_client = httpx.Client(transport=httpx.MockTransport(handler))
    monkeypatch.setattr(stores, "store_client", lambda: mock_client)
    monkeypatch.setattr(live_price, "store_client", lambda: mock_client)

    # Way 1: Public GraphQL (no token)
    tbl_public = stores.fetch_magento({"base_url": "https://shop.test", "store_view": "ar"}, "")
    # Way 2: Magento REST (with token)
    tbl_rest = stores.fetch_magento(
        {"base_url": "https://shop.test", "store_view": "ar"}, "rest-tok"
    )
    # Way 3: File + MCP tool
    file_rows = [
        {
            "sku": p["sku"],
            "name": p["name"],
            "category": p["category"],
            "price": str(p["base_price"]),
            "in_stock": "yes",
        }
        for p in sample
        if p.get("status", 1) == 1 and p.get("visibility", 4) != 1
    ]

    # Disabled & visibility=1 excluded; price 0 stays empty (never "0")
    assert {r["sku"] for r in tbl_rest.rows} == {"SAM-S26U-512-BLK", "COV-S26U-1", "ZERO-PRICE-1"}
    zero_rest = next(r for r in tbl_rest.rows if r["sku"] == "ZERO-PRICE-1")
    zero_pub = next(r for r in tbl_public.rows if r["sku"] == "ZERO-PRICE-1")
    assert zero_rest["price"] == ""
    assert zero_pub["price"] == ""

    # All 3 ways hold the same products under the same names.
    named = [{(r["sku"], r["name"]) for r in rows} for rows in (tbl_public.rows, tbl_rest.rows)]
    assert named[0] == named[1] == {(r["sku"], r["name"]) for r in file_rows}

    # Live price check across all 3 ways returns the final discounted price 68000!
    now = datetime.now(UTC)
    src_pub = KbSource(
        id=101,
        account_id=1,
        name="Pub",
        kind="magento",
        options={"base_url": "https://shop.test", "store_view": "ar"},
        synced_at=now,
    )
    src_rest = KbSource(
        id=102,
        account_id=1,
        name="Rest",
        kind="magento",
        options={"base_url": "https://shop.test", "store_view": "ar"},
        synced_at=now,
    )
    src_file = KbSource(
        id=103,
        account_id=1,
        name="File",
        kind="file",
        options={"live_price_mcp_tool": "store_check_items", "live_price_sku_column": "sku"},
        synced_at=now,
    )

    match_row = [r for r in tbl_public.rows if r["sku"] == "SAM-S26U-512-BLK"]
    lp1 = live_price.check_live_prices(src_pub, match_row)
    lp2 = live_price.check_live_prices(src_rest, match_row, token="rest-tok")
    lp3 = live_price.check_live_prices(
        src_file,
        match_row,
        mcp_caller=lambda _tool, skus: {
            s: {"price": "68000", "currency": "EGP", "in_stock": "yes"} for s in skus
        },
    )
    assert lp1.live_checked and lp1.products[0].price == "68000"
    assert lp2.live_checked and lp2.products[0].price == "68000"
    assert lp3.live_checked and lp3.products[0].price == "68000"


def test_c0_live_price_refusal_cooldown_stale_drop_and_price_guard(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    live_price.reset_live_price_cache()
    calls = 0

    def refusing_handler(_request: httpx.Request) -> httpx.Response:
        nonlocal calls
        calls += 1
        return httpx.Response(403, text="Forbidden")

    mock_client = httpx.Client(transport=httpx.MockTransport(refusing_handler))
    monkeypatch.setattr(live_price, "store_client", lambda: mock_client)

    now = datetime(2026, 12, 24, 12, 0, tzinfo=UTC)
    src = KbSource(
        id=201,
        account_id=1,
        name="Protected Store",
        kind="magento",
        options={"base_url": "https://protected.test", "max_price_age_hours": 12},
        synced_at=now - timedelta(hours=2),
    )
    rows = [
        {
            "sku": "SAM-S26U-512-BLK",
            "name": "S26 Ultra",
            "price": "68000",
            "currency": "EGP",
            "in_stock": "yes",
        }
    ]

    first = live_price.check_live_prices(src, rows, now=now, timezone_name="UTC")
    assert first.store_refused is True
    assert first.live_checked is False
    assert first.products[0].price == "68000"
    assert "10:00" in first.products[0].as_of_label
    assert calls == 1

    # Second call within cooldown does NOT hit the refusing store again!
    second = live_price.check_live_prices(src, rows, now=now)
    assert second.store_refused is True
    assert calls == 1

    # Stale sync older than max_price_age_hours drops the stored price completely.
    stale_src = KbSource(
        id=202,
        account_id=1,
        name="Stale Store",
        kind="magento",
        options={"base_url": "https://protected.test", "max_price_age_hours": 12},
        synced_at=now - timedelta(hours=36),
    )
    stale_res = live_price.check_live_prices(stale_src, rows, now=now)
    assert stale_res.products[0].price == ""
    assert stale_res.products[0].price_stale is True

    # Price-in-text guard: matches 68,000 EGP, rejects wrong/hallucinated 59,000 EGP!
    assert (
        live_price.verify_prices_in_text("السعر هو 68,000 جنيه ومتوفر حالياً.", first.products)
        is True
    )
    assert live_price.verify_prices_in_text("السعر هو 59,000 جنيه.", first.products) is False


def test_an_uploaded_price_list_keeps_its_prices_and_its_own_column_names() -> None:
    now = datetime(2026, 12, 24, 12, 0, tzinfo=UTC)
    rows = [{"sku": "K-1", "name": "Kettle", "Old price": "500", "سعر البيع": "450 جنيه"}]

    def check(kind: str, days: int, row: dict[str, Any]) -> live_price.CheckedProduct:
        source = KbSource(
            id=301,
            account_id=1,
            name="S",
            kind=kind,
            options={},
            synced_at=now - timedelta(days=days),
        )
        return live_price.check_live_prices(source, [row], now=now).products[0]

    listed = check("file", 40, rows[0])
    # Which of its columns is today's price only the file's own words say: none is put first.
    assert (listed.price, listed.price_stale) == ("", False) and listed.as_of_label
    assert live_price.verify_prices_in_text("السعر 450 جنيه بدل 500 جنيه", [listed])
    assert not live_price.verify_prices_in_text("السعر 300 جنيه", [listed])
    assert check("file", 40, {"sku": "K-1", "price": "450", "Price old": "500"}).price == "450"
    # A store is read every night: a price that old is wrong.
    assert check("shopify", 1, {"sku": "K-1", "price": "450"}).price == "450"
    assert check("shopify", 3, {"sku": "K-1", "price": "450"}).price == ""


def test_the_search_result_keeps_what_the_row_says(db: Session) -> None:
    from app.providers.base import ToolCall
    from app.runtime.engine import _Run

    source = KbSource(
        account_id=1,
        kind="file",
        name="List",
        structured=True,
        columns=["sku", "name", "Price", "in_stock"],
        options={},
        synced_at=datetime.now(UTC) - timedelta(days=9),
    )
    db.add(source)
    db.flush()
    rows = [{"sku": "K-1", "name": "Blue kettle", "Price": "450", "in_stock": "yes"}]
    config = ColumnConfig(embedding_columns=["name"])
    load_table(db, source, Table(list(source.columns or []), rows), embed=None, config=config)
    run = AiRun(account_id=1, trigger="test", status="running")
    db.add(run)
    db.commit()
    worker = _Run(db, FakeChatProvider([]), "fake", run)
    steps = worker._search(ToolCall("1", "kb", {"query": "kettle"}), source)
    while True:
        try:
            next(steps)
        except StopIteration as done:
            output, ok = done.value
            break
    assert ok and '"Price": "450"' in output and '"price": ""' not in output
