"""Comprehensive Phase 11 C0 test suite (C0.1–C0.7).

Verifies:
- 1,050-row synthetic catalogue with 80 dev + 40 held-out questions (limits enforced on both!).
- Exact parity across all 3 store ways: Public Magento GraphQL, Magento REST, and File + MCP tool.
- C0.5 final price via `/V1/products-render-info`, visibility/status filtering, no "0" prices.
- C0.6 live price check, 403/429 refusal cooldown + stored price with timestamp, stale price drop,
  and price-in-text guard.
- C0.7 50,000-row speed test (< 300 ms).
"""

from __future__ import annotations

import json
import sys
import time
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

import httpx
import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent))
from fixtures.c0_catalogue import (
    DEV_QUESTIONS,
    HELD_OUT_QUESTIONS,
    BenchmarkQuestion,
    build_synthetic_catalogue,
)

from app.kb import live_price, stores
from app.kb.product_search import ProductIndex
from app.models import KbSource


def _evaluate(idx: ProductIndex, questions: list[BenchmarkQuestion]) -> dict[str, Any]:
    answerable = [q for q in questions if q.expected_skus]
    no_answer = [q for q in questions if not q.expected_skus]
    top1 = 0
    top3 = 0
    wrong = 0
    abstained = 0
    failures: list[str] = []

    for q in answerable:
        res = idx.search(q.query, history=q.history, top_k=5)
        skus = [r["sku"] for r in res.exact]
        if skus and skus[0] in q.expected_skus:
            top1 += 1
            top3 += 1
        elif any(s in q.expected_skus for s in skus[:3]):
            top3 += 1
            wrong += 1
            failures.append(
                f"{q.qid} top1-miss: got={skus[:3]} expected={sorted(q.expected_skus)[:2]}"
            )
        else:
            if skus:
                wrong += 1
            failures.append(f"{q.qid} miss: got={skus[:3]} expected={sorted(q.expected_skus)[:2]}")

    for q in no_answer:
        res = idx.search(q.query, history=q.history, top_k=5)
        if not res.exact:
            abstained += 1
        else:
            wrong += 1
            failures.append(f"{q.qid} false-positive: got={[r['sku'] for r in res.exact[:3]]}")

    return {
        "answerable": len(answerable),
        "no_answer": len(no_answer),
        "top1": top1,
        "top3": top3,
        "top1_pct": 100.0 * top1 / max(len(answerable), 1),
        "top3_pct": 100.0 * top3 / max(len(answerable), 1),
        "abstained": abstained,
        "wrong": wrong,
        "failures": failures,
    }


def test_c0_dev_and_held_out_accuracy_limits() -> None:
    cat = build_synthetic_catalogue()
    assert len(cat) >= 1000
    idx = ProductIndex(cat)

    dev = _evaluate(idx, DEV_QUESTIONS)
    assert dev["wrong"] == 0, f"DEV wrong products: {dev['failures']}"
    assert dev["top1_pct"] >= 95.0, f"DEV top1 {dev['top1_pct']}%: {dev['failures']}"
    assert dev["top3_pct"] >= 98.0, f"DEV top3 {dev['top3_pct']}%: {dev['failures']}"
    assert dev["abstained"] == dev["no_answer"], f"DEV abstention failed: {dev['failures']}"

    held = _evaluate(idx, HELD_OUT_QUESTIONS)
    assert held["wrong"] == 0, f"HELD-OUT wrong products: {held['failures']}"
    assert held["top1_pct"] >= 95.0, f"HELD-OUT top1 {held['top1_pct']}%: {held['failures']}"
    assert held["top3_pct"] >= 98.0, f"HELD-OUT top3 {held['top3_pct']}%: {held['failures']}"
    assert held["abstained"] == held["no_answer"], f"HELD-OUT abstention failed: {held['failures']}"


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

    # All 3 ways return the EXACT SAME product for both phone & cover queries
    for q in ("عايز اس ٢٦ الترا ٥١٢ اسود بكام", "جراب اس 26 الترا", "فروعكم فين؟"):
        r1 = [r["sku"] for r in ProductIndex(tbl_public.rows).search(q).exact]
        r2 = [r["sku"] for r in ProductIndex(tbl_rest.rows).search(q).exact]
        r3 = [r["sku"] for r in ProductIndex(file_rows).search(q).exact]
        assert r1 == r2 == r3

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

    match_row = ProductIndex(tbl_public.rows).search("عايز اس ٢٦ الترا ٥١٢ اسود بكام").exact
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


def test_c0_speed_under_300ms_on_50000_rows() -> None:
    base = build_synthetic_catalogue()
    # Scale deterministically to 50,000 rows
    big: list[dict[str, Any]] = []
    for rep in range(48):
        for item in base:
            if len(big) >= 50_000:
                break
            big.append({**item, "sku": f"{item['sku']}-R{rep}"})
    assert len(big) == 50_000

    idx = ProductIndex(big)
    t0 = time.perf_counter()
    res = idx.search("عايز اس ٢٦ الترا ٥١٢ اسود بكام", top_k=5)
    elapsed_ms = (time.perf_counter() - t0) * 1000
    assert res.exact and res.exact[0]["sku"].startswith("SAM-S26U-512-BLK")
    assert elapsed_ms < 300.0, f"50k-row search took {elapsed_ms:.1f} ms (limit 300 ms)"
