"""Tool listing, check_items and find_order through the in-memory MCP client."""

from __future__ import annotations

import pytest
from mcp import Client

from tests.conftest import call_error, call_ok

pytestmark = pytest.mark.anyio

EXPECTED_TOOLS = {
    "check_items",
    "find_order",
    "place_order",
    "send_email_code",
    "verify_email_code",
    "get_payment_link",
    "cancel_order",
}


async def test_lists_exactly_the_seven_store_tools_with_agent_facing_descriptions(
    client: Client,
) -> None:
    tools = (await client.list_tools()).tools
    assert {tool.name for tool in tools} == EXPECTED_TOOLS
    for tool in tools:
        assert tool.description is not None
        assert len(tool.description) > 120, tool.name


async def test_check_items_returns_live_price_and_stock(client: Client) -> None:
    result = await call_ok(client, "check_items", {"skus": ["NV-LT-101", "nv-sc-112"]})
    by_sku = {item["sku"]: item for item in result["items"]}
    assert set(by_sku) == {"NV-LT-101", "NV-SC-112"}
    assert by_sku["NV-LT-101"]["price_egp"] == 28999
    assert by_sku["NV-LT-101"]["in_stock"] is True
    assert by_sku["NV-SC-112"]["stock_qty"] == 2
    assert by_sku["NV-SC-112"]["low_stock"] is True
    assert result["not_found"] == []
    assert result["currency"] == "EGP"


async def test_check_items_live_values_override_the_knowledge_base_snapshot(
    client: Client,
) -> None:
    result = await call_ok(client, "check_items", {"skus": ["OR-LT-201", "VX-PH-323"]})
    by_sku = {item["sku"]: item for item in result["items"]}
    assert by_sku["OR-LT-201"]["price_egp"] == 59999  # KB still says 62,999
    assert by_sku["VX-PH-323"]["in_stock"] is False  # KB still says in stock


async def test_check_items_reports_unknown_skus_separately(client: Client) -> None:
    result = await call_ok(client, "check_items", {"skus": ["NV-PH-121", "NOPE-1"]})
    assert [item["sku"] for item in result["items"]] == ["NV-PH-121"]
    assert result["not_found"] == ["NOPE-1"]


async def test_check_items_refuses_more_than_five_skus(client: Client) -> None:
    skus = ["NV-LT-101", "NV-LT-102", "NV-LT-103", "OR-LT-201", "OR-LT-202", "OR-LT-203"]
    message = await call_error(client, "check_items", {"skus": skus})
    assert "1 to 5" in message


async def test_check_items_refuses_an_empty_list(client: Client) -> None:
    message = await call_error(client, "check_items", {"skus": []})
    assert "1 to 5" in message


async def test_find_order_returns_status_items_total_and_tracking(client: Client) -> None:
    result = await call_ok(
        client, "find_order", {"order_number": "100000104", "mobile": "01000000104"}
    )
    assert result["status"] == "found"
    order = result["order"]
    assert order["order_number"] == "100000104"
    assert order["state"] == "shipped"
    assert order["tracking_number"] == "TRK-DEMO-0104"
    assert (
        order["grand_total_egp"]
        == sum(line["line_total_egp"] for line in order["items"]) + (order["delivery_fee_egp"])
    )
    assert "full_name" not in order
    assert "address" not in order


@pytest.mark.parametrize(
    "mobile",
    ["+20 100 000 0104", "201000000104", "0100-000-0104", "٠١٠٠٠٠٠٠١٠٤"],
)
async def test_find_order_accepts_common_mobile_spellings(client: Client, mobile: str) -> None:
    result = await call_ok(client, "find_order", {"order_number": "#100000104", "mobile": mobile})
    assert result["status"] == "found"


async def test_find_order_wrong_mobile_and_unknown_order_look_identical(client: Client) -> None:
    wrong_mobile = await call_ok(
        client, "find_order", {"order_number": "100000104", "mobile": "01000000999"}
    )
    unknown_order = await call_ok(
        client, "find_order", {"order_number": "999999999", "mobile": "01000000104"}
    )
    assert wrong_mobile["status"] == "not_verified"
    assert wrong_mobile == unknown_order
    assert "order" not in wrong_mobile


async def test_no_tool_output_leaks_customer_name_or_address(client: Client) -> None:
    for number in ("100000101", "100000102", "100000103", "100000104", "100000105"):
        result = await call_ok(
            client, "find_order", {"order_number": number, "mobile": f"01000000{number[-3:]}"}
        )
        text = repr(result)
        assert "Demo Customer" not in text
        assert "Demo Street" not in text
