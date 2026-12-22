"""Phase 7 S7 review: the handover summary never carries a card number, a national id, a phone
number or an email address the customer wrote (``app.runtime.summary``)."""

import pytest
from sqlalchemy.orm import Session

from app.runtime import summary


@pytest.mark.parametrize(
    "number",
    [
        "4111111111111111",  # a test card number (16 digits, Luhn)
        "29801011234567",  # an Egyptian national id (14 digits)
        "0551234567",  # a Saudi mobile, written locally
        "0223456789",  # a Cairo landline, written locally
        "+15550001050",  # an international number
        "+1 5550001050",  # an international number with a space after the country code
        "00201000000105",  # the 00 international prefix
        "201000000105",  # a country code without the + (12 digits)
        "٠٥٥١٢٣٤٥٦٧",  # a local mobile in Arabic-Indic digits
        "4222222222222",  # a 13-digit test card number (Luhn)
        "6011000000000000004",  # a 19-digit card number (Luhn)
    ],
)
def test_cards_national_ids_and_phone_numbers_are_not_ids(number: str) -> None:
    assert summary.ids_in([f"my number {number} order 100000103"]) == ["100000103"]


def test_order_numbers_and_reference_codes_stay_ids() -> None:
    text = "orders 100000103 and ٠٠٠٠٠٠١٢٣, tracking TRK-DEMO-0104"
    assert summary.ids_in([text]) == ["100000103", "000000123", "TRK-DEMO-0104"]


@pytest.mark.parametrize("number", ["100000108", "4111111111", "1234567897"])
def test_order_numbers_that_pass_a_luhn_check_stay_ids(number: str) -> None:
    """Luhn marks a card only at card length (13-19 digits): about one order number in ten
    passes it by chance (coordinator decision 2026-12-19)."""
    assert summary.ids_in([f"order {number}"]) == [number]
    assert number in summary.masked(f"order {number}")


def test_the_fallback_intent_masks_phone_numbers_cards_and_emails(db: Session) -> None:
    words = (
        "Call +15550001050 or 0551234567, card 4111111111111111, "
        "mail hana.fake@example.com about order 100000103"
    )

    built = summary.build(db, session_id=None, customer_texts=[words])

    intent = built["intent"]
    for private in ("+15550001050", "0551234567", "4111111111111111", "hana.fake@example.com"):
        assert private not in intent
    assert "order 100000103" in intent and intent.startswith("Call ")
    assert built["ids"] == ["100000103"]
