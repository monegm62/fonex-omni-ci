"""In-memory store logic. Pure Python, no MCP: the server module only adapts these methods.

Results are plain dicts with a machine-readable `status` (and `reason` on refusals) plus a short
English `message` the AI agent can paraphrase. Privacy rules shared by every method:
  * never return a customer's name or address;
  * never reveal whether the order number or the mobile was the wrong half of a failed check.
"""

from __future__ import annotations

import logging
import re
import secrets
import threading
from collections.abc import Callable
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from typing import Any

from demo_store_mcp.catalogue import (
    Order,
    OrderLine,
    PaymentMethod,
    Product,
    delivery_fee,
    seed_orders,
    seed_products,
)

log = logging.getLogger("demo_store_mcp.outbox")

Clock = Callable[[], datetime]
Result = dict[str, Any]

MAX_SKUS_PER_CHECK = 5
LOW_STOCK_AT = 3
CODE_TTL = timedelta(minutes=10)
CODE_MAX_ATTEMPTS = 5
CODE_SENDS_PER_WINDOW = 3
VERIFIED_TTL = timedelta(minutes=30)
QUOTE_TTL = timedelta(minutes=15)
MAX_PAYMENT_LINKS = 3
MAX_QTY_PER_LINE = 10
SHIPPED_STATES = frozenset({"shipped", "delivered"})

_EMAIL_RE = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")
_ARABIC_DIGITS = str.maketrans("٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹", "01234567890123456789")

NOT_VERIFIED: Result = {
    "status": "not_verified",
    "message": (
        "The order number and mobile number do not match any order. Ask the customer to check "
        "both and try again. Do not say which one was wrong."
    ),
}


class StoreInputError(ValueError):
    """The call itself is malformed (the agent must fix its arguments, not tell the customer)."""


def normalize_mobile(raw: str) -> str:
    """Accept 010..., +20 10..., 0020..., spaces, dashes and Arabic-Indic digits."""
    digits = re.sub(r"\D", "", raw.translate(_ARABIC_DIGITS))
    if digits.startswith("0020"):
        digits = digits[4:]
    elif digits.startswith("20") and len(digits) == 12:
        digits = digits[2:]
    if len(digits) == 10 and digits.startswith("1"):
        digits = "0" + digits
    return digits


def normalize_order_number(raw: str) -> str:
    return re.sub(r"\D", "", raw.translate(_ARABIC_DIGITS))


def normalize_email(raw: str) -> str:
    email = raw.strip().lower()
    if not _EMAIL_RE.match(email):
        raise StoreInputError("email must look like name@domain.tld")
    return email


@dataclass
class SentCode:
    email: str
    mobile: str
    code: str
    sent_at: datetime
    attempts: int = 0


@dataclass
class Quote:
    quote_id: str
    email: str
    mobile: str
    full_name: str
    city: str
    address: str
    payment_method: PaymentMethod
    lines: list[OrderLine]
    delivery_fee_egp: int
    created_at: datetime

    @property
    def subtotal_egp(self) -> int:
        return sum(line.line_total_egp for line in self.lines)


@dataclass
class Store:
    now: Clock
    products: dict[str, Product] = field(default_factory=dict)
    orders: dict[str, Order] = field(default_factory=dict)
    outbox: list[SentCode] = field(default_factory=list)
    verified: dict[tuple[str, str], datetime] = field(default_factory=dict)
    quotes: dict[str, Quote] = field(default_factory=dict)
    next_order_number: int = 100000201
    _lock: threading.Lock = field(default_factory=threading.Lock, repr=False)

    @classmethod
    def seeded(cls, now: Clock | None = None) -> Store:
        store = cls(now=now or (lambda: datetime.now(UTC)))
        store.reset()
        return store

    def reset(self) -> None:
        """Back to the seed: same catalogue, same seven orders, no codes, no quotes."""
        with self._lock:
            self.products = {product.sku: product for product in seed_products()}
            self.orders = {o.number: o for o in seed_orders(self.products, self.now())}
            self.outbox.clear()
            self.verified.clear()
            self.quotes.clear()
            self.next_order_number = 100000201

    # ------------------------------------------------------------------ catalogue
    def check_items(self, skus: list[str]) -> Result:
        wanted = list(dict.fromkeys(sku.strip().upper() for sku in skus if sku.strip()))
        if not 1 <= len(wanted) <= MAX_SKUS_PER_CHECK:
            raise StoreInputError(
                f"skus must contain 1 to {MAX_SKUS_PER_CHECK} product codes; split bigger lists"
            )
        items = []
        not_found = []
        for sku in wanted:
            product = self.products.get(sku)
            if product is None:
                not_found.append(sku)
                continue
            items.append(
                {
                    "sku": product.sku,
                    "name_en": product.name_en,
                    "name_ar": product.name_ar,
                    "price_egp": product.price_egp,
                    "in_stock": product.stock_qty > 0,
                    "stock_qty": product.stock_qty,
                    "low_stock": 0 < product.stock_qty <= LOW_STOCK_AT,
                }
            )
        return {"items": items, "not_found": not_found, "currency": "EGP"}

    # ------------------------------------------------------------------ orders
    def _verified_order(self, order_number: str, mobile: str) -> Order | None:
        order = self.orders.get(normalize_order_number(order_number))
        if order is None or order.mobile != normalize_mobile(mobile):
            return None
        return order

    def find_order(self, order_number: str, mobile: str) -> Result:
        order = self._verified_order(order_number, mobile)
        if order is None:
            return dict(NOT_VERIFIED)
        return {"status": "found", "order": _public_order(order)}

    def cancel_order(self, order_number: str, mobile: str, customer_confirmed: bool) -> Result:
        with self._lock:
            order = self._verified_order(order_number, mobile)
            if order is None:
                return dict(NOT_VERIFIED)
            if order.state == "canceled":
                return _refused("already_canceled", "This order is already canceled.")
            if order.state in SHIPPED_STATES:
                return _refused(
                    "already_shipped",
                    "The order has already shipped and can no longer be canceled. Offer the "
                    "returns policy or a human agent.",
                )
            if order.paid:
                return _refused(
                    "paid_online",
                    "Paid online orders cannot be canceled here; hand the customer over to a "
                    "human agent for a refund.",
                )
            if not customer_confirmed:
                return {
                    "status": "confirmation_required",
                    "order_number": order.number,
                    "grand_total_egp": order.grand_total_egp,
                    "message": (
                        "Ask the customer to confirm the cancellation explicitly, then call "
                        "again with customer_confirmed=true."
                    ),
                }
            order.state = "canceled"
            for line in order.lines:
                product = self.products.get(line.sku)
                if product is not None:
                    product.stock_qty += line.qty
            return {
                "status": "canceled",
                "order_number": order.number,
                "message": "The order is canceled.",
            }

    def get_payment_link(self, order_number: str, mobile: str) -> Result:
        with self._lock:
            order = self._verified_order(order_number, mobile)
            if order is None:
                return dict(NOT_VERIFIED)
            if order.payment_method != "online":
                return _refused("not_online_payment", "This order is paid cash on delivery.")
            if order.paid:
                return _refused("already_paid", "This order is already paid.")
            if order.state == "canceled":
                return _refused("already_canceled", "This order is canceled.")
            if order.payment_links_issued >= MAX_PAYMENT_LINKS:
                return _refused(
                    "link_limit_reached",
                    f"This order already had {MAX_PAYMENT_LINKS} payment links; hand over to a "
                    "human agent.",
                )
            return self._issue_link(order)

    def _issue_link(self, order: Order) -> Result:
        order.payment_links_issued += 1
        return {
            "status": "link_created",
            "order_number": order.number,
            "payment_url": f"https://pay.example.com/demo/{order.number}/{secrets.token_urlsafe(8)}",
            "amount_egp": order.grand_total_egp,
            "links_left": MAX_PAYMENT_LINKS - order.payment_links_issued,
            "message": "Send this link to the customer; it is valid for 30 minutes.",
        }

    # ------------------------------------------------------------------ email ownership
    def send_email_code(self, email: str, mobile: str) -> Result:
        address = normalize_email(email)
        phone = normalize_mobile(mobile)
        now = self.now()
        with self._lock:
            recent = [s for s in self.outbox if s.email == address and now - s.sent_at < CODE_TTL]
            if len(recent) >= CODE_SENDS_PER_WINDOW:
                return {
                    "status": "too_many_requests",
                    "message": "Too many codes were sent to this email; wait 10 minutes.",
                }
            code = f"{secrets.randbelow(1_000_000):06d}"
            self.outbox.append(SentCode(address, phone, code, now))
        # The fake mail server: acceptance testers read codes here or from /test/email-codes.
        log.info("email code for %s: %s", address, code)
        return {
            "status": "sent",
            "expires_in_minutes": int(CODE_TTL.total_seconds() // 60),
            "message": "A 6-digit code was emailed. Ask the customer to type it exactly.",
        }

    def latest_code(self, email: str) -> str | None:
        """Test-only peek at the last code sent to an email (the fake 'inbox')."""
        address = email.strip().lower()
        for sent in reversed(self.outbox):
            if sent.email == address:
                return sent.code
        return None

    def verify_email_code(self, email: str, mobile: str, code: str) -> Result:
        address = normalize_email(email)
        phone = normalize_mobile(mobile)
        typed = code.translate(_ARABIC_DIGITS).strip()
        now = self.now()
        with self._lock:
            sent = next((s for s in reversed(self.outbox) if s.email == address), None)
            if sent is None:
                return {"status": "no_code_sent", "message": "Send a code first."}
            if sent.attempts >= CODE_MAX_ATTEMPTS:
                return {
                    "status": "locked",
                    "message": "Too many wrong tries. Send a new code later.",
                }
            if now - sent.sent_at > CODE_TTL:
                return {"status": "expired", "message": "The code expired. Send a new one."}
            if sent.mobile == phone and secrets.compare_digest(sent.code, typed):
                self.verified[(address, phone)] = now
                sent.attempts = CODE_MAX_ATTEMPTS  # one-time use
                return {"status": "verified", "message": "Email ownership confirmed."}
            sent.attempts += 1
            if sent.attempts >= CODE_MAX_ATTEMPTS:
                return {
                    "status": "locked",
                    "message": "Too many wrong tries. Send a new code later.",
                }
            return {
                "status": "wrong_code",
                "attempts_left": CODE_MAX_ATTEMPTS - sent.attempts,
                "message": "That code is not right. Ask the customer to re-type it.",
            }

    def _is_verified(self, email: str, mobile: str) -> bool:
        at = self.verified.get((email, mobile))
        return at is not None and self.now() - at <= VERIFIED_TTL

    # ------------------------------------------------------------------ ordering
    def quote_order(
        self,
        items: list[tuple[str, int]],
        email: str,
        mobile: str,
        payment_method: PaymentMethod,
        full_name: str,
        city: str,
        address: str,
    ) -> Result:
        if not items:
            raise StoreInputError("items must list at least one {sku, qty}")
        for field_name, value in (("full_name", full_name), ("city", city), ("address", address)):
            if not value.strip():
                raise StoreInputError(f"{field_name} is required for a quote")
        email_addr = normalize_email(email)
        phone = normalize_mobile(mobile)
        if not self._is_verified(email_addr, phone):
            return {
                "status": "email_not_verified",
                "message": "Verify the email first with send_email_code then verify_email_code.",
            }
        merged: dict[str, int] = {}
        for sku, qty in items:
            if not 1 <= qty <= MAX_QTY_PER_LINE:
                raise StoreInputError(f"qty must be between 1 and {MAX_QTY_PER_LINE}")
            key = sku.strip().upper()
            merged[key] = merged.get(key, 0) + qty
        problem = self._stock_problem(merged)
        if problem is not None:
            return problem
        lines = [
            OrderLine(
                sku,
                self.products[sku].name_en,
                self.products[sku].name_ar,
                qty,
                self.products[sku].price_egp,
            )
            for sku, qty in merged.items()
        ]
        subtotal = sum(line.line_total_egp for line in lines)
        quote = Quote(
            quote_id=f"Q-{secrets.token_hex(4).upper()}",
            email=email_addr,
            mobile=phone,
            full_name=full_name.strip(),
            city=city.strip(),
            address=address.strip(),
            payment_method=payment_method,
            lines=lines,
            delivery_fee_egp=delivery_fee(city, subtotal),
            created_at=self.now(),
        )
        with self._lock:
            self.quotes[quote.quote_id] = quote
        return {
            "status": "quote",
            "quote_id": quote.quote_id,
            "lines": [_public_line(line) for line in lines],
            "subtotal_egp": subtotal,
            "delivery_fee_egp": quote.delivery_fee_egp,
            "grand_total_egp": subtotal + quote.delivery_fee_egp,
            "payment_method": payment_method,
            "expires_in_minutes": int(QUOTE_TTL.total_seconds() // 60),
            "message": (
                "Read these exact lines and the grand total to the customer. Place the order only "
                "after an explicit yes, with quote_only=false and this quote_id."
            ),
        }

    def _stock_problem(self, wanted: dict[str, int]) -> Result | None:
        unknown = [sku for sku in wanted if sku not in self.products]
        if unknown:
            return {**_refused("unknown_sku", "These product codes do not exist."), "skus": unknown}
        out = [sku for sku in wanted if self.products[sku].stock_qty == 0]
        if out:
            return {**_refused("out_of_stock", "These items are out of stock."), "skus": out}
        short = [sku for sku, qty in wanted.items() if self.products[sku].stock_qty < qty]
        if short:
            return {
                **_refused("insufficient_stock", "Not enough units in stock for these items."),
                "skus": short,
                "available": {sku: self.products[sku].stock_qty for sku in short},
            }
        return None

    def place_quoted_order(self, quote_id: str) -> Result:
        with self._lock:
            quote = self.quotes.get(quote_id.strip())
            if quote is None:
                return {
                    "status": "quote_not_found",
                    "message": "Unknown or already used quote_id. Make a new quote.",
                }
            if self.now() - quote.created_at > QUOTE_TTL:
                del self.quotes[quote.quote_id]
                return {"status": "quote_expired", "message": "The quote expired. Quote again."}
            if not self._is_verified(quote.email, quote.mobile):
                return {
                    "status": "email_not_verified",
                    "message": "Email verification expired. Verify again, then quote again.",
                }
            wanted = {line.sku: line.qty for line in quote.lines}
            changed = [
                line.sku
                for line in quote.lines
                if self.products[line.sku].price_egp != line.unit_price_egp
            ]
            problem = self._stock_problem(wanted)
            if problem is not None:
                return problem
            if changed:
                return {
                    **_refused("price_changed", "Prices changed since the quote. Quote again."),
                    "skus": changed,
                }
            del self.quotes[quote.quote_id]
            for line in quote.lines:
                self.products[line.sku].stock_qty -= line.qty
            online = quote.payment_method == "online"
            order = Order(
                number=str(self.next_order_number),
                mobile=quote.mobile,
                email=quote.email,
                full_name=quote.full_name,
                city=quote.city,
                address=quote.address,
                payment_method=quote.payment_method,
                state="pending_payment" if online else "pending",
                lines=quote.lines,
                delivery_fee_egp=quote.delivery_fee_egp,
                created_at=self.now(),
            )
            self.next_order_number += 1
            self.orders[order.number] = order
            result: Result = {
                "status": "placed",
                "order_number": order.number,
                "state": order.state,
                "grand_total_egp": order.grand_total_egp,
                "payment_method": order.payment_method,
                "message": "Order placed. Give the customer the order number.",
            }
            if online:
                link = self._issue_link(order)
                result["payment_url"] = link["payment_url"]
                result["message"] = "Order placed. Send the payment link; unpaid orders expire."
            return result


def _refused(reason: str, message: str) -> Result:
    return {"status": "refused", "reason": reason, "message": message}


def _public_line(line: OrderLine) -> Result:
    return {
        "sku": line.sku,
        "name_en": line.name_en,
        "name_ar": line.name_ar,
        "qty": line.qty,
        "unit_price_egp": line.unit_price_egp,
        "line_total_egp": line.line_total_egp,
    }


def _public_order(order: Order) -> Result:
    """Everything the customer may hear about an order — no name, no address, no email."""
    return {
        "order_number": order.number,
        "state": order.state,
        "created_at": order.created_at.date().isoformat(),
        "payment_method": order.payment_method,
        "paid": order.paid,
        "items": [_public_line(line) for line in order.lines],
        "delivery_fee_egp": order.delivery_fee_egp,
        "grand_total_egp": order.grand_total_egp,
        "tracking_number": order.tracking_number,
        "can_cancel": order.state not in SHIPPED_STATES | {"canceled"} and not order.paid,
    }
