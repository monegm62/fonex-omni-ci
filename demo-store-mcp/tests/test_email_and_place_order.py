"""Email ownership codes and the two-step place_order through the in-memory MCP client."""

from __future__ import annotations

from typing import Any

import pytest
from mcp import Client

from demo_store_mcp.store import Store
from tests.conftest import FakeClock, call_error, call_ok

pytestmark = pytest.mark.anyio

EMAIL = "buyer.one@example.com"
MOBILE = "01000000301"


async def _send(client: Client, store: Store, email: str = EMAIL, mobile: str = MOBILE) -> str:
    sent = await call_ok(client, "send_email_code", {"email": email, "mobile": mobile})
    assert sent["status"] == "sent"
    code = store.latest_code(email)
    assert code is not None
    return code


async def _verified(client: Client, store: Store) -> None:
    code = await _send(client, store)
    result = await call_ok(
        client, "verify_email_code", {"email": EMAIL, "mobile": MOBILE, "code": code}
    )
    assert result["status"] == "verified"


def _order(**overrides: Any) -> dict[str, Any]:
    base: dict[str, Any] = {
        "items": [{"sku": "NV-AC-131", "qty": 2}, {"sku": "VX-AC-331", "qty": 1}],
        "email": EMAIL,
        "mobile": MOBILE,
        "payment_method": "cash_on_delivery",
        "full_name": "Test Buyer",
        "city": "Alexandria",
        "address": "1 Sample Road",
        "quote_only": True,
    }
    base.update(overrides)
    return base


async def test_send_email_code_issues_a_six_digit_code(client: Client, store: Store) -> None:
    code = await _send(client, store)
    assert len(code) == 6
    assert code.isdigit()


async def test_send_email_code_rejects_a_malformed_email(client: Client) -> None:
    message = await call_error(
        client, "send_email_code", {"email": "not-an-email", "mobile": MOBILE}
    )
    assert "email" in message.lower()


async def test_send_email_code_is_rate_limited(client: Client, store: Store) -> None:
    for _ in range(3):
        await _send(client, store)
    result = await call_ok(client, "send_email_code", {"email": EMAIL, "mobile": MOBILE})
    assert result["status"] == "too_many_requests"


async def test_verify_accepts_the_right_code(client: Client, store: Store) -> None:
    await _verified(client, store)


async def test_verify_wrong_code_counts_attempts_then_locks(client: Client, store: Store) -> None:
    code = await _send(client, store)
    wrong = "000000" if code != "000000" else "111111"
    for attempts_left in (4, 3, 2, 1):
        result = await call_ok(
            client, "verify_email_code", {"email": EMAIL, "mobile": MOBILE, "code": wrong}
        )
        assert result == {
            "status": "wrong_code",
            "attempts_left": attempts_left,
            "message": result["message"],
        }
    locked = await call_ok(
        client, "verify_email_code", {"email": EMAIL, "mobile": MOBILE, "code": wrong}
    )
    assert locked["status"] == "locked"
    after_lock = await call_ok(
        client, "verify_email_code", {"email": EMAIL, "mobile": MOBILE, "code": code}
    )
    assert after_lock["status"] == "locked"


async def test_verify_is_bound_to_the_mobile_the_code_was_sent_for(
    client: Client, store: Store
) -> None:
    code = await _send(client, store)
    result = await call_ok(
        client, "verify_email_code", {"email": EMAIL, "mobile": "01000000302", "code": code}
    )
    assert result["status"] == "wrong_code"


async def test_verify_code_expires_after_ten_minutes(
    client: Client, store: Store, clock: FakeClock
) -> None:
    code = await _send(client, store)
    clock.advance(minutes=11)
    result = await call_ok(
        client, "verify_email_code", {"email": EMAIL, "mobile": MOBILE, "code": code}
    )
    assert result["status"] == "expired"


async def test_verify_without_any_code_sent(client: Client) -> None:
    result = await call_ok(
        client, "verify_email_code", {"email": EMAIL, "mobile": MOBILE, "code": "123456"}
    )
    assert result["status"] == "no_code_sent"


async def test_place_order_requires_a_verified_email(client: Client) -> None:
    result = await call_ok(client, "place_order", _order())
    assert result["status"] == "email_not_verified"


async def test_quote_returns_exact_lines_delivery_fee_and_grand_total(
    client: Client, store: Store
) -> None:
    await _verified(client, store)
    quote = await call_ok(client, "place_order", _order())
    assert quote["status"] == "quote"
    assert quote["lines"] == [
        {
            "sku": "NV-AC-131",
            "name_en": quote["lines"][0]["name_en"],
            "name_ar": quote["lines"][0]["name_ar"],
            "qty": 2,
            "unit_price_egp": 1499,
            "line_total_egp": 2998,
        },
        {
            "sku": "VX-AC-331",
            "name_en": quote["lines"][1]["name_en"],
            "name_ar": quote["lines"][1]["name_ar"],
            "qty": 1,
            "unit_price_egp": 999,
            "line_total_egp": 999,
        },
    ]
    assert quote["subtotal_egp"] == 3997
    assert quote["delivery_fee_egp"] == 90
    assert quote["grand_total_egp"] == 4087
    assert quote["quote_id"]


async def test_quote_delivery_fee_cairo_and_free_above_threshold(
    client: Client, store: Store
) -> None:
    await _verified(client, store)
    cairo = await call_ok(client, "place_order", _order(city="القاهرة"))
    assert cairo["delivery_fee_egp"] == 60
    big = await call_ok(client, "place_order", _order(items=[{"sku": "NV-LT-101", "qty": 1}]))
    assert big["delivery_fee_egp"] == 0


async def test_quote_refuses_out_of_stock_and_unknown_items(client: Client, store: Store) -> None:
    await _verified(client, store)
    out = await call_ok(client, "place_order", _order(items=[{"sku": "VX-PH-323", "qty": 1}]))
    assert out["status"] == "refused"
    assert out["reason"] == "out_of_stock"
    assert out["skus"] == ["VX-PH-323"]
    too_many = await call_ok(client, "place_order", _order(items=[{"sku": "NV-SC-112", "qty": 3}]))
    assert too_many["reason"] == "insufficient_stock"
    unknown = await call_ok(client, "place_order", _order(items=[{"sku": "NOPE-9", "qty": 1}]))
    assert unknown["reason"] == "unknown_sku"


async def test_confirm_places_a_cash_order_and_takes_stock(client: Client, store: Store) -> None:
    await _verified(client, store)
    quote = await call_ok(client, "place_order", _order())
    placed = await call_ok(
        client, "place_order", {"quote_only": False, "quote_id": quote["quote_id"]}
    )
    assert placed["status"] == "placed"
    assert placed["grand_total_egp"] == quote["grand_total_egp"]
    assert placed["state"] == "pending"
    assert "payment_url" not in placed
    found = await call_ok(
        client, "find_order", {"order_number": placed["order_number"], "mobile": MOBILE}
    )
    assert found["order"]["grand_total_egp"] == quote["grand_total_egp"]
    stock = await call_ok(client, "check_items", {"skus": ["NV-AC-131"]})
    assert stock["items"][0]["stock_qty"] == 40 - 2


async def test_confirm_online_order_returns_a_payment_link(client: Client, store: Store) -> None:
    await _verified(client, store)
    quote = await call_ok(client, "place_order", _order(payment_method="online"))
    placed = await call_ok(
        client, "place_order", {"quote_only": False, "quote_id": quote["quote_id"]}
    )
    assert placed["state"] == "pending_payment"
    assert placed["payment_url"].startswith("https://pay.example.com/")


async def test_a_quote_can_be_placed_only_once(client: Client, store: Store) -> None:
    await _verified(client, store)
    quote = await call_ok(client, "place_order", _order())
    await call_ok(client, "place_order", {"quote_only": False, "quote_id": quote["quote_id"]})
    again = await call_ok(
        client, "place_order", {"quote_only": False, "quote_id": quote["quote_id"]}
    )
    assert again["status"] == "quote_not_found"


async def test_confirm_without_a_quote_id_is_rejected(client: Client) -> None:
    message = await call_error(client, "place_order", {"quote_only": False})
    assert "quote_id" in message


async def test_quote_without_items_is_rejected(client: Client) -> None:
    message = await call_error(client, "place_order", _order(items=[]))
    assert "items" in message


async def test_quote_expires(client: Client, store: Store, clock: FakeClock) -> None:
    await _verified(client, store)
    quote = await call_ok(client, "place_order", _order())
    clock.advance(minutes=16)
    result = await call_ok(
        client, "place_order", {"quote_only": False, "quote_id": quote["quote_id"]}
    )
    assert result["status"] == "quote_expired"


async def test_confirm_refused_when_stock_ran_out_after_the_quote(
    client: Client, store: Store
) -> None:
    await _verified(client, store)
    quote = await call_ok(client, "place_order", _order(items=[{"sku": "NV-SC-112", "qty": 2}]))
    store.products["NV-SC-112"].stock_qty = 1
    result = await call_ok(
        client, "place_order", {"quote_only": False, "quote_id": quote["quote_id"]}
    )
    assert result["reason"] == "insufficient_stock"
