"""Phase 11 H5: Magento storeId/currency resolution, uncertain price flag, MCP live price,
AI Agent price guard, and timezone/language formatting for stored-price timestamps."""

from __future__ import annotations

from datetime import UTC, datetime
from typing import Any

import httpx
import pytest
from sqlalchemy.orm import Session

from app.kb import live_price, stores
from app.kb.columns import ColumnConfig
from app.kb.ingest import load_table, options_summary
from app.kb.live_price import (
    CheckedProduct,
    _format_as_of_label,
    reset_live_price_cache,
)
from app.kb.parsing import Table
from app.kb.product_search import ProductSearchResult
from app.models import Agent, AgentSource, KbSource
from app.providers.base import ChatRequest, ChatResult, ToolCall, Usage
from app.runtime.engine import run_turn


def test_h5_1_magento_resolves_real_store_id_and_currency_for_offer_price(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """H5.1: REST must resolve real storeId and currencyCode from storeViews + storeConfigs
    instead of hardcoded storeId=0 and empty currency."""
    stores.reset_store_view_cache()
    reset_live_price_cache()
    seen_render_params: list[dict[str, str]] = []

    def handler(req: httpx.Request) -> httpx.Response:
        path = req.url.path
        if path.endswith("/V1/store/storeViews"):
            return httpx.Response(
                200,
                json=[
                    {"id": 0, "code": "admin"},
                    {"id": 1, "code": "en"},
                    {"id": 2, "code": "ar"},
                ],
            )
        if path.endswith("/V1/store/storeConfigs"):
            return httpx.Response(
                200,
                json=[
                    {"id": 1, "code": "en", "base_currency_code": "USD"},
                    {
                        "id": 2,
                        "code": "ar",
                        "base_currency_code": "EGP",
                        "default_display_currency_code": "EGP",
                    },
                ],
            )
        if path.endswith("/V1/products"):
            return httpx.Response(
                200,
                json={
                    "items": [
                        {
                            "id": 10,
                            "sku": "ZOR-17",
                            "name": "Zorvan Nova 17",
                            "price": 30000,
                            "status": 1,
                            "visibility": 4,
                            "custom_attributes": [
                                {"attribute_code": "url_key", "value": "nova-17"}
                            ],
                        }
                    ],
                    "total_count": 1,
                },
            )
        if path.endswith("/V1/products-render-info"):
            params = dict(req.url.params)
            seen_render_params.append(params)
            # Store view 2 has the offer price (24999 EGP); admin storeId=0 has base price (30000)
            final = 24999 if params.get("storeId") == "2" else 30000
            return httpx.Response(
                200,
                json={
                    "items": [
                        {
                            "sku": "ZOR-17",
                            "currency_code": params.get("currencyCode") or "",
                            "is_salable": True,
                            "price_info": {"final_price": final},
                        }
                    ]
                },
            )
        return httpx.Response(404)

    client = httpx.Client(transport=httpx.MockTransport(handler))
    monkeypatch.setattr(stores, "store_client", lambda: client)
    monkeypatch.setattr(live_price, "store_client", lambda: client)

    opts: dict[str, Any] = {"base_url": "https://shop.example.test", "store_view": "ar"}
    table = stores.fetch_magento(opts, token="tok-secret")
    assert len(table.rows) == 1
    assert table.rows[0]["price"] == "24999"
    assert table.rows[0]["currency"] == "EGP"
    assert "price_uncertain" not in opts
    assert seen_render_params[0]["storeId"] == "2"
    assert seen_render_params[0]["currencyCode"] == "EGP"


def test_h5_2_render_info_failure_marks_price_uncertain(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """H5.2: When /V1/products-render-info fails, base price fallback is flagged uncertain."""
    stores.reset_store_view_cache()

    def handler(req: httpx.Request) -> httpx.Response:
        path = req.url.path
        if path.endswith("/V1/store/storeViews"):
            return httpx.Response(200, json=[{"id": 2, "code": "ar"}])
        if path.endswith("/V1/store/storeConfigs"):
            return httpx.Response(200, json=[{"id": 2, "code": "ar", "base_currency_code": "EGP"}])
        if path.endswith("/V1/products"):
            return httpx.Response(
                200,
                json={
                    "items": [
                        {
                            "id": 11,
                            "sku": "ZOR-18",
                            "name": "Zorvan Nova 18",
                            "price": 28000,
                            "status": 1,
                            "visibility": 4,
                            "custom_attributes": [],
                        }
                    ],
                    "total_count": 1,
                },
            )
        if path.endswith("/V1/products-render-info"):
            return httpx.Response(500)
        return httpx.Response(404)

    client = httpx.Client(transport=httpx.MockTransport(handler))
    monkeypatch.setattr(stores, "store_client", lambda: client)

    opts: dict[str, Any] = {"base_url": "https://shop.example.test", "store_view": "ar"}
    table = stores.fetch_magento(opts, token="tok-secret")
    assert table.rows[0]["price"] == "28000"
    assert opts.get("price_uncertain") is True
    dummy_src = KbSource(account_id=1, kind="magento", name="S", options=opts)
    assert options_summary(dummy_src).get("price_uncertain") is True


def test_h5_5_as_of_label_uses_workspace_timezone_language_and_date() -> None:
    """H5.5: Saved-price timestamp respects workspace timezone, language, and shows date
    whenever synced_at is on a previous local day."""
    # 2026-12-23 23:30 UTC is 2026-12-24 01:30 in Africa/Cairo (same day as 2026-12-24 10:00 Cairo)
    synced = datetime(2026, 12, 23, 23, 30, tzinfo=UTC)
    now = datetime(2026, 12, 24, 8, 0, tzinfo=UTC)  # 10:00 Cairo

    lbl_cairo_ar = _format_as_of_label(synced, now, timezone_name="Africa/Cairo", language="ar")
    assert lbl_cairo_ar == "السعر حسب آخر تحديث 01:30"

    lbl_cairo_en = _format_as_of_label(synced, now, timezone_name="Africa/Cairo", language="en")
    assert lbl_cairo_en == "Price as of 01:30"

    # In America/New_York (UTC-5): synced is 2026-12-23 18:30, now is 2026-12-24 03:00 -> prev day!
    lbl_ny_en = _format_as_of_label(synced, now, timezone_name="America/New_York", language="en")
    assert lbl_ny_en == "Price as of 2026-12-23 18:30"

    lbl_ny_ar = _format_as_of_label(synced, now, timezone_name="America/New_York", language="ar")
    assert lbl_ny_ar == "السعر حسب آخر تحديث 2026-12-23 18:30"


def test_h5_4_ai_agent_checks_live_price_and_blocks_wrong_price_in_reply(
    db: Session, monkeypatch: pytest.MonkeyPatch
) -> None:
    """H5.4: AI Agent must run live price check on product search tool results and hand over
    if the model quotes a price that does not match the checked store price."""
    reset_live_price_cache()
    cfg = ColumnConfig(embedding_columns=["name"])
    source = KbSource(
        account_id=8901,
        kind="magento",
        name="Store",
        structured=True,
        columns=["sku", "name", "price", "currency", "in_stock"],
        column_config=cfg.model_dump(),
        options={"base_url": "https://shop.example.test"},
        sync_status="synced",
        synced_at=datetime.now(UTC),
    )
    db.add(source)
    db.flush()
    load_table(
        db,
        source,
        Table(
            columns=["sku", "name", "price", "currency", "in_stock"],
            rows=[
                {
                    "sku": "ZOR-17",
                    "name": "Zorvan Nova 17",
                    "price": "25000",
                    "currency": "EGP",
                    "in_stock": "yes",
                }
            ],
        ),
        config=cfg,
    )
    agent = Agent(account_id=8901, name="Sales Bot", soul="Answer product questions.")
    db.add(agent)
    db.flush()
    db.add(AgentSource(agent_id=agent.id, kb_source_id=source.id))
    db.commit()

    # Stub run_tool to return the product row without needing Postgres FTS on SQLite
    monkeypatch.setattr(
        "app.runtime.engine.run_tool_detailed",
        lambda _db, _src, _args, _emb: ProductSearchResult(
            exact=[
                {
                    "sku": "ZOR-17",
                    "name": "Zorvan Nova 17",
                    "price": "25000",
                    "currency": "EGP",
                    "in_stock": "yes",
                }
            ]
        ),
    )
    monkeypatch.setattr(
        "app.runtime.engine.check_live_prices",
        lambda _src, _rows, **_kw: live_price.LivePriceReport(
            products=[
                CheckedProduct(
                    sku="ZOR-17",
                    name="Zorvan Nova 17",
                    price="24999",
                    currency="EGP",
                    in_stock="yes",
                    url="",
                    live_checked=True,
                    checked_at=datetime.now(UTC).isoformat(),
                )
            ],
            live_checked=True,
        ),
    )

    class _FakeProvider:
        def __init__(self, quoted_price: str) -> None:
            self._quoted = quoted_price
            self._step = 0

        def chat(self, request: ChatRequest) -> ChatResult:
            self._step += 1
            if self._step == 1:
                tool_n = request.tools[0].name
                return ChatResult(
                    text="",
                    tool_calls=[ToolCall(id="c1", name=tool_n, arguments={"query": "Nova 17"})],
                    usage=Usage(10, 5),
                    stop_reason="tool_use",
                )
            return ChatResult(
                text=f"سعر زورفان نوفا 17 هو {self._quoted} جنيه.",
                tool_calls=[],
                usage=Usage(10, 10),
                stop_reason="end_turn",
            )

    # 1. Model hallucinates wrong price (19999 instead of checked 24999) -> handover!
    gen_bad = run_turn(
        db,
        agent=agent,
        provider=_FakeProvider("19999"),  # type: ignore[arg-type]
        model="test-model",
        history=[],
        user_text="بكام نوفا 17؟",
        trigger="channel",
    )
    outcome_bad = None
    try:
        while True:
            next(gen_bad)
    except StopIteration as stop:
        outcome_bad = stop.value
    assert outcome_bad is not None
    assert outcome_bad.status == "handover"
    assert outcome_bad.reason_code == "price_mismatch"

    # 2. Model quotes the exact checked price (24999) -> replied!
    gen_ok = run_turn(
        db,
        agent=agent,
        provider=_FakeProvider("24999"),  # type: ignore[arg-type]
        model="test-model",
        history=[],
        user_text="بكام نوفا 17؟",
        trigger="channel",
    )
    outcome_ok = None
    try:
        while True:
            next(gen_ok)
    except StopIteration as stop:
        outcome_ok = stop.value
    assert outcome_ok is not None
    assert outcome_ok.status == "replied"
    assert "24999" in (outcome_ok.reply or "")


def _configs_client(monkeypatch: pytest.MonkeyPatch, answers: list[httpx.Response]) -> list[str]:
    """A store that answers ``storeConfigs`` with the given responses, in order."""
    stores.reset_store_view_cache()
    asked: list[str] = []

    def handler(req: httpx.Request) -> httpx.Response:
        asked.append(str(req.url.params.get("storeCodes[]", "")))
        return answers[min(len(asked), len(answers)) - 1]

    client = httpx.Client(transport=httpx.MockTransport(handler))
    monkeypatch.setattr(stores, "store_client", lambda: client)
    return asked


def test_an_unknown_store_view_is_never_guessed(monkeypatch: pytest.MonkeyPatch) -> None:
    _configs_client(monkeypatch, [httpx.Response(200, json=[{"id": 1, "code": "en"}])])
    assert stores.resolve_magento_store_view("https://shop.example.test", "ar", "tok") is None


def test_no_chosen_view_is_certain_only_when_the_store_has_one(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    admin = {"id": 0, "code": "admin", "base_currency_code": "USD"}
    one = {"id": 3, "code": "default", "base_currency_code": "EGP"}
    _configs_client(monkeypatch, [httpx.Response(200, json=[admin, one])])
    assert stores.resolve_magento_store_view("https://shop.example.test", "", "tok") == (3, "EGP")
    _configs_client(monkeypatch, [httpx.Response(200, json=[admin, one, {"id": 4, "code": "ar"}])])
    assert stores.resolve_magento_store_view("https://shop.example.test", "", "tok") is None


def test_a_failed_lookup_is_not_remembered_and_a_good_one_is(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    good = httpx.Response(200, json=[{"id": 2, "code": "ar", "base_currency_code": "EGP"}])
    asked = _configs_client(monkeypatch, [httpx.Response(503), good])
    assert stores.resolve_magento_store_view("https://shop.example.test", "ar", "tok") is None
    assert stores.resolve_magento_store_view("https://shop.example.test", "ar", "tok") == (2, "EGP")
    assert stores.resolve_magento_store_view("https://shop.example.test", "AR", "tok") == (2, "EGP")
    assert asked == ["ar", "ar"]  # the third answer came from memory


def test_an_unconfirmed_store_view_marks_the_prices_uncertain(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    stores.reset_store_view_cache()
    render_calls: list[str] = []

    def handler(req: httpx.Request) -> httpx.Response:
        if req.url.path.endswith("/V1/products-render-info"):
            render_calls.append(req.url.path)
            return httpx.Response(200, json={"items": []})
        if req.url.path.endswith("/V1/products"):
            item = {
                "id": 1,
                "sku": "A-1",
                "name": "Lamp",
                "price": 100,
                "status": 1,
                "visibility": 4,
                "custom_attributes": [],
            }
            return httpx.Response(200, json={"items": [item], "total_count": 1})
        return httpx.Response(404)

    client = httpx.Client(transport=httpx.MockTransport(handler))
    monkeypatch.setattr(stores, "store_client", lambda: client)
    opts: dict[str, Any] = {"base_url": "https://shop.example.test", "store_view": "ar"}
    table = stores.fetch_magento(opts, token="tok")
    assert table.rows[0]["price"] == "100"
    assert opts.get("price_uncertain") is True
    assert render_calls == []  # no price is asked for a store view nobody confirmed
