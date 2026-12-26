"""Mask personal data (wayfinder #28): what is personal data and what is not.

Every value here is made up: phone numbers use unassigned 555-style digits, cards are the public
test numbers of the card schemes, national IDs are built from the published structure.
"""

import pytest

from app.privacy.masking import Masker, Policy, Vault

ALL = Policy(personal=True, cards=True)


def masked(text: str, policy: Policy = ALL) -> str:
    return Masker(policy, Vault()).mask(text)


# --- phones ------------------------------------------------------------------------------------


@pytest.mark.parametrize(
    "text",
    [
        "call me on 01255500011",
        "call me on +201255500011",
        "call me on 00201255500011",
        "call me on 201255500011",
        "call me on +20 125 550 0011",
        "call me on 012-5550-0011",
        "call me on ٠١٢٥٥٥٠٠٠١١",  # Arabic-Indic digits
        "call me on ۰۱۰۵۵۵۰۰۰۱۱",  # Persian digits
    ],
)
def test_an_egyptian_mobile_in_any_form_is_one_phone(text: str) -> None:
    assert masked(text) == "call me on <PHONE_1>"


def test_the_same_mobile_written_two_ways_gets_one_placeholder() -> None:
    masker = Masker(ALL, Vault())

    assert masker.mask("01255500011 or +20 12 5550 0011") == "<PHONE_1> or <PHONE_1>"
    assert masker.mask("and 01255500022") == "and <PHONE_2>"


@pytest.mark.parametrize(
    "text",
    ["+44 20 7946 0958", "+1 (555) 010-0199", "00971 4 555 0100", "+966555010101"],
)
def test_an_international_number_written_with_plus_or_00_is_a_phone(text: str) -> None:
    assert masked(f"my number {text} thanks") == "my number <PHONE_1> thanks"


@pytest.mark.parametrize(
    "text",
    [
        "order #100234567 is late",
        "order 1002345678 is late",
        "ref ORD-2024-0001 is late",
        "invoice 2024-0001 is late",
        "order 4111111111111112 is late",  # 16 digits, fails Luhn, not grouped like a card
        "I paid 1500 EGP on 12/10/2026",
        "tracking 12345678901234567890123",  # longer than any phone or card
    ],
)
def test_order_numbers_amounts_and_dates_are_not_personal_data(text: str) -> None:
    assert masked(text) == text


# --- emails ------------------------------------------------------------------------------------


def test_an_email_is_masked_and_the_same_address_in_any_case_is_one_placeholder() -> None:
    masker = Masker(ALL, Vault())

    assert masker.mask("mail Sara.Test@Example.com now") == "mail <EMAIL_1> now"
    assert masker.mask("again sara.test@example.com.") == "again <EMAIL_1>."
    assert masker.mask("or ops+x@mail.example.org") == "or <EMAIL_2>"


# --- national IDs ------------------------------------------------------------------------------


@pytest.mark.parametrize(
    "number",
    [
        "29001010100015",  # 1990-01-01, Cairo (01)
        "30512312101234",  # 2005-12-31, Giza (21)
        "٢٩٠٠١٠١٠١٠٠٠١٥",  # Arabic-Indic digits
    ],
)
def test_an_egyptian_national_id_is_masked(number: str) -> None:
    assert masked(f"my ID {number}") == "my ID <NATIONAL_ID_1>"


def test_a_national_id_with_an_unknown_governorate_is_still_masked() -> None:
    # Century and date are right; governorate 99 does not exist: unsure, so masked.
    assert masked("ID 29001019900015") == "ID <NATIONAL_ID_1>"


@pytest.mark.parametrize(
    "number",
    [
        "19001010100015",  # century digit 1
        "29013010100015",  # month 13
        "29002300100015",  # 30 February
    ],
)
def test_fourteen_digits_without_a_real_century_and_date_are_not_a_national_id(
    number: str,
) -> None:
    assert masked(f"order {number}") == f"order {number}"


# --- cards ---------------------------------------------------------------------------------------


@pytest.mark.parametrize(
    "number",
    [
        "4111111111111111",
        "4111 1111 1111 1111",
        "5555-5555-5555-4444",
        "378282246310005",  # 15 digits
        "٤١١١١١١١١١١١١١١١",  # Arabic-Indic digits
    ],
)
def test_a_card_number_that_passes_luhn_is_masked(number: str) -> None:
    assert masked(f"card {number} please") == "card <CARD_1> please"


def test_a_number_grouped_like_a_card_is_masked_even_when_luhn_fails() -> None:
    assert masked("card 4111 1111 1111 1112") == "card <CARD_1>"


def test_cards_only_policy_masks_cards_and_leaves_the_rest() -> None:
    text = "card 4111111111111111 phone 01255500011 mail a@example.com"

    assert masked(text, Policy(personal=False, cards=True)) == (
        "card <CARD_1> phone 01255500011 mail a@example.com"
    )


def test_both_switches_off_masks_nothing() -> None:
    text = "card 4111111111111111 phone 01255500011"

    assert masked(text, Policy(personal=False, cards=False)) == text


@pytest.mark.parametrize(
    "text",
    [
        "orders 10003 10004 10005 are late",  # joined, the digits pass Luhn
        "orders 100031, 000410, 005 are late",
    ],
)
def test_order_numbers_side_by_side_are_not_joined_into_a_card(text: str) -> None:
    assert masked(text) == text


@pytest.mark.parametrize("number", ["3782 822463 10005", "3056 930902 5904"])  # 4-6-5, 4-6-4
def test_a_card_written_in_its_scheme_groups_is_masked(number: str) -> None:
    assert masked(f"card {number}") == "card <CARD_1>"


@pytest.mark.parametrize(
    "number",
    [
        "010\u00a05550\u00a00011",  # non-breaking space
        "010\u20115550\u20110011",  # non-breaking hyphen
        "010\u202f5550\u20130011",  # narrow space, en dash
        "\u200e+20 105\u200e550 0011\u200f",  # direction marks around and inside
        "\u2066012 5550 0011\u2069",
    ],
)
def test_a_pasted_phone_with_typographic_separators_is_masked(number: str) -> None:
    out = masked(f"call {number} now")

    assert "<PHONE_1>" in out and "0011" not in out


@pytest.mark.parametrize(
    "text",
    [
        "orders 1001 1002 1003 1004",  # four-digit numbers in a row, Luhn fails
        "years 2021 2022 2023 2024",
    ],
)
def test_four_digit_numbers_listed_in_a_row_are_not_a_card(text: str) -> None:
    assert masked(text) == text


@pytest.mark.parametrize("number", ["4111 11111111 1111", "4111 1111 11111111"])
def test_a_card_that_passes_luhn_is_masked_when_two_groups_were_typed_together(
    number: str,
) -> None:
    assert masked(f"card {number}") == "card <CARD_1>"


@pytest.mark.parametrize(
    ("text", "out"),
    [
        (r'{"note": "Mobile:\n01255500011"}', r'{"note": "Mobile:\n<PHONE_1>"}'),
        (r"ID:\n29001010100015", r"ID:\n<NATIONAL_ID_1>"),
        (r"mail:\nhana.fake@example.com", r"mail:\n<EMAIL_1>"),
        ("لـhana.fake@example.com", "لـ<EMAIL_1>"),
        ("إيميليhana.fake@example.com", "إيميلي<EMAIL_1>"),
        ("call 0105\u200b5500011", "call <PHONE_1>"),
        ("+201255500011 2 pieces", "<PHONE_1> 2 pieces"),
        ("landline 0223456789 ok", "landline <PHONE_1> ok"),
        ("landline 02 23456789 ok", "landline <PHONE_1> ok"),
        ("landline 034567890 ok", "landline <PHONE_1> ok"),
    ],
)
def test_personal_data_next_to_escapes_arabic_text_or_other_numbers(text: str, out: str) -> None:
    assert masked(text) == out


def test_a_short_number_starting_with_00_is_an_order_number() -> None:
    assert masked("order 0012345678") == "order 0012345678"


@pytest.mark.parametrize("number", ["+201255500011", "201255500011", "00201255500011"])
def test_a_tool_and_the_customer_get_the_number_as_it_was_written(number: str) -> None:
    masker = Masker(ALL, Vault())

    assert masker.restore(masker.mask(number)) == number


def test_a_card_that_also_reads_as_a_national_id_is_masked_by_the_card_switch() -> None:
    cards_only = Policy(personal=False, cards=True)

    assert masked("card 30001011234566", cards_only) == "card <CARD_1>"
    assert masked("ID 30001011234566") == "ID <NATIONAL_ID_1>"


# --- forms the review found missing --------------------------------------------------------------


@pytest.mark.parametrize(
    ("text", "out"),
    [
        ("tel01255500011", "tel<PHONE_1>"),
        ("WhatsApp01255500011 now", "WhatsApp<PHONE_1> now"),
        # JSON-escaped Arabic, as a tool result carries it.
        (r'{"n":"\u064a01255500011"}', r'{"n":"\u064a<PHONE_1>"}'),
        (
            r'{"n":"\u0660\u0661\u0660\u0665\u0665\u0665\u0660\u0660\u0660\u0661\u0661"}',
            r'{"n":"<PHONE_1>"}',
        ),
        ("call 012, 5550, 0011", "call <PHONE_1>"),
        ("رقم 010، 5550، 0011", "رقم <PHONE_1>"),
        ("call 012/5550/0011", "call <PHONE_1>"),
        ("card 4111, 1111, 1111, 1111", "card <CARD_1>"),
        ("card 4111 1111\n1111 1111 ok", "card <CARD_1> ok"),
        ("my phone 1255500011", "my phone <PHONE_1>"),
        ("موبايلي 1255500011", "موبايلي <PHONE_1>"),
        ('{"mobile": 1255500011}', '{"mobile": <PHONE_1>}'),
        ("reach 966500000001 today", "reach <PHONE_1> today"),
    ],
)
def test_common_ways_of_writing_a_number_are_masked(text: str, out: str) -> None:
    assert masked(text) == out


@pytest.mark.parametrize(
    "text",
    [
        "delivery on 10/12/2026",
        "delivery 01/10/2026, 150 EGP",
        "from 01/10/2026 to 10/12/2026",
        "prices 100, 250, 1500 EGP",
        "sizes 38/40/42",
        "orders 1001, 1002, 1003, 1004",
        "orders 1001\n1002\n1003\n1004",
        "order 1255500011 is late",  # ten digits with no leading 0 and no phone word
        "SKU AB1255500011",  # a product code
        "code X01255500011Z",
        "batch 966100000001",  # 966 not followed by a mobile's 5
    ],
)
def test_the_new_forms_do_not_take_dates_prices_orders_or_codes(text: str) -> None:
    assert masked(text) == text


def test_one_number_written_in_the_new_ways_keeps_one_placeholder() -> None:
    masker = Masker(ALL, Vault())

    assert masker.mask("tel01255500011, phone 1255500011, 012/5550/0011") == (
        "tel<PHONE_1>, phone <PHONE_1>, <PHONE_1>"
    )
