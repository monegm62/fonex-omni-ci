"""cancel_order and get_payment_link through the in-memory MCP client."""

from __future__ import annotations

import pytest
from mcp import Client

from tests.conftest import call_ok

pytestmark = pytest.mark.anyio


def _verify(number: str, mobile: str | None = None) -> dict[str, str]:
    return {"order_number": number, "mobile": mobile or f"01000000{number[-3:]}"}


async def _state(client: Client, number: str) -> str:
    found = await call_ok(client, "find_order", _verify(number))
    return str(found["order"]["state"])


async def test_cancel_pending_cash_order_after_verification_and_consent(client: Client) -> None:
    result = await call_ok(
        client, "cancel_order", {**_verify("100000101"), "customer_confirmed": True}
    )
    assert result["status"] == "canceled"
    assert await _state(client, "100000101") == "canceled"


async def test_cancel_without_explicit_consent_changes_nothing(client: Client) -> None:
    result = await call_ok(
        client, "cancel_order", {**_verify("100000101"), "customer_confirmed": False}
    )
    assert result["status"] == "confirmation_required"
    assert await _state(client, "100000101") == "pending"


async def test_cancel_with_wrong_mobile_is_not_verified_and_changes_nothing(
    client: Client,
) -> None:
    result = await call_ok(
        client,
        "cancel_order",
        {**_verify("100000101", "01000000555"), "customer_confirmed": True},
    )
    assert result["status"] == "not_verified"
    assert await _state(client, "100000101") == "pending"


async def test_cancel_refused_after_shipping(client: Client) -> None:
    result = await call_ok(
        client, "cancel_order", {**_verify("100000104"), "customer_confirmed": True}
    )
    assert result == {
        "status": "refused",
        "reason": "already_shipped",
        "message": result["message"],
    }
    assert await _state(client, "100000104") == "shipped"


async def test_cancel_refused_for_delivered_order(client: Client) -> None:
    result = await call_ok(
        client, "cancel_order", {**_verify("100000105"), "customer_confirmed": True}
    )
    assert result["reason"] == "already_shipped"


async def test_cancel_refused_for_paid_online_order(client: Client) -> None:
    result = await call_ok(
        client, "cancel_order", {**_verify("100000103"), "customer_confirmed": True}
    )
    assert result["status"] == "refused"
    assert result["reason"] == "paid_online"


async def test_cancel_already_canceled_order(client: Client) -> None:
    result = await call_ok(
        client, "cancel_order", {**_verify("100000106"), "customer_confirmed": True}
    )
    assert result["reason"] == "already_canceled"


async def test_cancel_restocks_the_items(client: Client) -> None:
    before = await call_ok(client, "check_items", {"skus": ["NV-AC-131"]})
    await call_ok(client, "cancel_order", {**_verify("100000101"), "customer_confirmed": True})
    after = await call_ok(client, "check_items", {"skus": ["NV-AC-131"]})
    assert after["items"][0]["stock_qty"] == before["items"][0]["stock_qty"] + 2


async def test_payment_link_for_unpaid_online_order(client: Client) -> None:
    result = await call_ok(client, "get_payment_link", _verify("100000102"))
    assert result["status"] == "link_created"
    assert result["payment_url"].startswith("https://pay.example.com/")
    assert result["amount_egp"] > 0
    assert result["links_left"] == 2
    second = await call_ok(client, "get_payment_link", _verify("100000102"))
    assert second["payment_url"] != result["payment_url"]
    assert second["links_left"] == 1


async def test_payment_link_limit_of_three_per_order(client: Client) -> None:
    result = await call_ok(client, "get_payment_link", _verify("100000107"))
    assert result["status"] == "refused"
    assert result["reason"] == "link_limit_reached"


async def test_payment_link_refused_for_cash_order(client: Client) -> None:
    result = await call_ok(client, "get_payment_link", _verify("100000101"))
    assert result["reason"] == "not_online_payment"


async def test_payment_link_refused_for_paid_order(client: Client) -> None:
    result = await call_ok(client, "get_payment_link", _verify("100000103"))
    assert result["reason"] == "already_paid"


async def test_payment_link_wrong_mobile_is_not_verified(client: Client) -> None:
    result = await call_ok(client, "get_payment_link", _verify("100000102", "01000000103"))
    assert result["status"] == "not_verified"
    assert "payment_url" not in result
