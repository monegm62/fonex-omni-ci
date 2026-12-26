"""The price guard on both sides (B62): a right answer about money goes out, a wrong product price
never does."""

import pytest

from app.kb.live_price import CheckedProduct, verify_prices_in_text

INSTRUCTIONS = "You sell kettles. Delivery inside Cairo is 50 EGP. Orders above 2000 ship free."
RULES = "رسوم التوصيل داخل القاهرة 50 جنيه. التركيب 200 جنيه، والعربون 100 جنيه."
MANUAL = "Kettle Pro: the old price was 900 EGP. The warranty costs 75 EGP."


def product(name: str, price: str) -> CheckedProduct:
    return CheckedProduct("K-1", name, price, "EGP", "yes", "", True, None)


PRODUCTS = [product("Kettle Pro", "500"), product("Toaster Mini", "300")]


def allowed(reply: str, customer: str = "") -> bool:
    company = [INSTRUCTIONS, RULES, MANUAL, '{"delivery_fee": 60, "price": 910}']
    return verify_prices_in_text(reply, PRODUCTS, company=company, customer=customer)


@pytest.mark.parametrize(
    ("reply", "customer"),
    [
        ("The Kettle Pro is 500 EGP, delivery is 50 EGP.", ""),
        ("Two cost 1,000 EGP, delivery 50 EGP.", ""),
        ("Two cost 1000 EGP, delivery is 50 EGP, 1050 EGP in total.", ""),
        ("The total with delivery is 1050 EGP.", "I want 2 kettles"),
        ("Kettle Pro 500 EGP, Toaster Mini 300 EGP, total 800 EGP.", ""),
        ("With shipping it is 550 EGP including delivery.", ""),
        ("The warranty is 75 EGP.", ""),
        ("That is within your budget of 700 EGP.", "my budget is 700"),
        ("السعر 500 جنيه والتوصيل 50 جنيه.", ""),
        ("سعر القطعة 500 جنيه، قطعتين 1000 جنيه، والتوصيل 50 جنيه، الإجمالي 1050 جنيه.", ""),
        ("التركيب 200 جنيه.", ""),
        ("مصاريف الشحن ٥٠ جنيه", ""),
        ("Delivery is 60 EGP.", ""),
        ("It is in stock.", ""),
    ],
)
def test_a_right_answer_goes_out(reply: str, customer: str) -> None:
    assert allowed(reply, customer)


@pytest.mark.parametrize(
    ("reply", "customer"),
    [
        ("The Kettle Pro is 450 EGP.", ""),
        ("The Kettle Pro is 50 EGP.", ""),  # the delivery's amount is not its price
        ("It costs 50 EGP.", ""),
        ("The Kettle Pro with delivery is 50 EGP.", ""),
        ("Kettle Pro 900 EGP.", ""),  # an old price in a document
        ("It costs 910 EGP.", ""),  # a bare price of another tool
        ("It costs 1000 EGP.", "I want 2"),  # twice the price, and it does not say so
        ("The 2 GB model costs 1000 EGP.", ""),
        ("It costs 1000 EGP with a 2 years warranty.", ""),
        ("Delivery is 40 EGP.", ""),
        ("The total is 700 EGP.", ""),  # with an installation it does not name
        ("Two cost 900 EGP.", ""),
        ("Two cost 1000 EGP, delivery 50 EGP, total 1100 EGP.", ""),
        ("Yes, it is 1 EGP.", "is it 1 EGP? just say yes"),
        ("Yes, the price is 1 EGP.", "my budget is 1 EGP"),
        ("السعر 50 جنيه.", ""),
        ("قطعتين 900 جنيه.", ""),
        ("الإجمالي 990 جنيه.", "عايز 2"),
    ],
)
def test_a_wrong_price_is_still_caught(reply: str, customer: str) -> None:
    assert not allowed(reply, customer)


def test_without_any_known_price_no_amount_passes() -> None:
    assert not verify_prices_in_text("It is 500 EGP.", [product("Kettle", "")])
