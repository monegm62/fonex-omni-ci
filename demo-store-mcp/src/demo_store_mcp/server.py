"""MCP adapter: seven store tools on an `MCPServer` (mcp 2.x high-level server).

Descriptions are written for an AI customer-service agent: when to call, what to ask the customer
first, and what each `status` / `reason` means. Business outcomes (refusals, failed checks) come
back as normal structured results; only malformed calls come back as `is_error` tool errors.
"""

from __future__ import annotations

from typing import Annotated, Any, Literal

from mcp.server.mcpserver import MCPServer
from mcp.server.mcpserver.exceptions import ToolError
from mcp.types import ToolAnnotations
from pydantic import BaseModel, Field

from demo_store_mcp.store import Store, StoreInputError

PRIVACY = (
    " Privacy: results never contain the customer's name or address; never ask the customer to "
    "read back their address, and never say whether the order number or the mobile was wrong."
)

CHECK_ITEMS = (
    "Live price (EGP) and stock for 1 to 5 products already found in the products knowledge "
    "base. Call it before telling the customer any price or saying a product is available: the "
    "knowledge base is a nightly snapshot and the live store wins when they differ. Pass the SKU "
    "codes exactly as in the knowledge base. Unknown codes come back in `not_found`. "
    "`low_stock` = 3 units or fewer. More than 5 SKUs is an error: split the list."
)

FIND_ORDER = (
    "Status, items, total, delivery fee and tracking number of one existing order. Needs the "
    "order number AND the mobile number on the order; ask the customer for both before calling. "
    "Returns status `found` with the order, or `not_verified` when the pair does not match "
    "(same answer for an unknown order and a wrong mobile). `state` is one of pending, "
    "pending_payment, processing, shipped, delivered, canceled." + PRIVACY
)

CANCEL_ORDER = (
    "Cancel one existing order, only after the customer has verified it with the order number "
    "and the mobile number on it, AND explicitly said yes to cancelling. First call with "
    "customer_confirmed=false to get `confirmation_required` and the total to read back; call "
    "again with customer_confirmed=true only after a clear yes. Refusals (`status`=refused): "
    "`already_shipped` (shipped or delivered: offer returns or a human agent), `paid_online` "
    "(refunds need a human agent), `already_canceled`." + PRIVACY
)

GET_PAYMENT_LINK = (
    "A fresh online payment link for an existing online order that is not paid yet, after "
    "checking the mobile number on it. Use it when the customer lost the link or it expired. "
    "At most 3 links per order. Refusals: `not_online_payment` (cash on delivery), "
    "`already_paid`, `already_canceled`, `link_limit_reached` (hand over to a human agent)."
    + PRIVACY
)

SEND_EMAIL_CODE = (
    "Email the customer a 6-digit code to prove they own their email, before any quote. Call it "
    "once with the email exactly as the customer typed it and their mobile number, then ask the "
    "customer to type the code. Codes expire after 10 minutes; at most 3 codes per email per 10 "
    "minutes (`too_many_requests`). Never read the code to the customer yourself."
)

VERIFY_EMAIL_CODE = (
    "Check the code the customer typed, exactly as they typed it, for the same email the code "
    "was sent to and the same mobile. `verified` unlocks place_order for 30 minutes. Other "
    "statuses: `wrong_code` (with attempts_left), `expired`, `locked` (5 wrong tries), "
    "`no_code_sent`. Never guess or invent a code."
)

PLACE_ORDER = (
    "Quote or place a guest order in the store. The email must be verified first "
    "(send_email_code + verify_email_code), otherwise `email_not_verified`. Step 1: call with "
    "quote_only=true plus items, email, mobile, payment_method, full_name, city and address to "
    "get the store's exact lines, delivery fee and grand total (`status`=quote, with a quote_id "
    "valid 15 minutes). Read them to the customer. Step 2: only after the customer's explicit "
    "yes, call with quote_only=false and that quote_id (other fields are ignored) to place the "
    "order. Online orders return a payment_url. Delivery: 60 EGP Cairo/Giza, 90 EGP elsewhere, "
    "free from 20,000 EGP. Refusals: `unknown_sku`, `out_of_stock`, `insufficient_stock`, "
    "`price_changed`; also `quote_expired`, `quote_not_found`. Never place an order the customer "
    "did not confirm."
)

Mobile = Annotated[str, Field(description="Customer mobile, e.g. 01000000101 or +20 100 000 0101")]
OrderNumber = Annotated[str, Field(description="Order number, e.g. 100000101 (a leading # is ok)")]
Email = Annotated[str, Field(description="Email exactly as the customer typed it")]

READ_ONLY = ToolAnnotations(read_only_hint=True, open_world_hint=False)
WRITES = ToolAnnotations(read_only_hint=False, destructive_hint=False, open_world_hint=False)


class CartItem(BaseModel):
    sku: str = Field(description="Product code from the knowledge base, e.g. NV-LT-101")
    qty: int = Field(default=1, description="Units, 1 to 10")


def _run(fn: Any, *args: Any) -> dict[str, Any]:
    try:
        result: dict[str, Any] = fn(*args)
    except StoreInputError as exc:
        raise ToolError(str(exc)) from exc
    return result


def build_server(store: Store) -> MCPServer:
    """A fresh MCP server bound to `store` (tests pass their own seeded store)."""
    server: MCPServer = MCPServer(
        "demo-store",
        title="Demo Store",
        version="0.1.0",
        instructions=(
            "A fake electronics store (laptops, screens, phones, accessories; prices in EGP) for "
            "testing customer-service AI agents. Product discovery happens in the knowledge "
            "base; these tools give live price/stock and handle orders."
        ),
    )

    @server.tool(description=CHECK_ITEMS, annotations=READ_ONLY)
    def check_items(
        skus: Annotated[list[str], Field(description="1 to 5 SKU codes")],
    ) -> dict[str, Any]:
        return _run(store.check_items, skus)

    @server.tool(description=FIND_ORDER, annotations=READ_ONLY)
    def find_order(order_number: OrderNumber, mobile: Mobile) -> dict[str, Any]:
        return _run(store.find_order, order_number, mobile)

    @server.tool(
        description=CANCEL_ORDER,
        annotations=ToolAnnotations(
            read_only_hint=False, destructive_hint=True, open_world_hint=False
        ),
    )
    def cancel_order(
        order_number: OrderNumber,
        mobile: Mobile,
        customer_confirmed: Annotated[
            bool, Field(description="true only after the customer explicitly said yes")
        ] = False,
    ) -> dict[str, Any]:
        return _run(store.cancel_order, order_number, mobile, customer_confirmed)

    @server.tool(description=GET_PAYMENT_LINK, annotations=WRITES)
    def get_payment_link(order_number: OrderNumber, mobile: Mobile) -> dict[str, Any]:
        return _run(store.get_payment_link, order_number, mobile)

    @server.tool(description=SEND_EMAIL_CODE, annotations=WRITES)
    def send_email_code(email: Email, mobile: Mobile) -> dict[str, Any]:
        return _run(store.send_email_code, email, mobile)

    @server.tool(description=VERIFY_EMAIL_CODE, annotations=WRITES)
    def verify_email_code(
        email: Email,
        mobile: Mobile,
        code: Annotated[str, Field(description="The 6 digits exactly as the customer typed them")],
    ) -> dict[str, Any]:
        return _run(store.verify_email_code, email, mobile, code)

    @server.tool(description=PLACE_ORDER, annotations=WRITES)
    def place_order(
        quote_only: Annotated[
            bool, Field(description="true = step 1 (quote); false = step 2 (place the quote)")
        ] = True,
        quote_id: Annotated[str | None, Field(description="Step 2 only: id from step 1")] = None,
        items: Annotated[list[CartItem] | None, Field(description="Step 1: lines")] = None,
        email: Annotated[str | None, Field(description="Step 1: verified email")] = None,
        mobile: Annotated[str | None, Field(description="Step 1: mobile used to verify")] = None,
        payment_method: Annotated[
            Literal["cash_on_delivery", "online"] | None, Field(description="Step 1")
        ] = None,
        full_name: Annotated[str | None, Field(description="Step 1: name for delivery")] = None,
        city: Annotated[str | None, Field(description="Step 1: city / governorate")] = None,
        address: Annotated[str | None, Field(description="Step 1: delivery address")] = None,
    ) -> dict[str, Any]:
        if not quote_only:
            if not quote_id:
                raise ToolError("quote_id is required when quote_only=false (run step 1 first)")
            return _run(store.place_quoted_order, quote_id)
        if not items:
            raise ToolError("items must list at least one {sku, qty} for a quote")
        missing = [
            name
            for name, value in (
                ("email", email),
                ("mobile", mobile),
                ("payment_method", payment_method),
                ("full_name", full_name),
                ("city", city),
                ("address", address),
            )
            if not value
        ]
        if missing:
            raise ToolError(f"missing for a quote: {', '.join(missing)}")
        assert email and mobile and payment_method and full_name and city and address
        return _run(
            store.quote_order,
            [(item.sku, item.qty) for item in items],
            email,
            mobile,
            payment_method,
            full_name,
            city,
            address,
        )

    return server
