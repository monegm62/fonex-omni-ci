"""Phase 7 S7 (owner ideas 7 + 8): which script a customer writes in, and Franco-Arabic.

Franco-Arabic is Arabic written in Latin letters with digits for the missing sounds
(3 = ع, 7 = ح, 2 = ء, 5 = خ). The tag is BCP 47: ``ar``, ``ar-Latn``, ``en``; ``-EG`` when
Egyptian Arabic words show.
"""

import pytest

from app.kb.text import query_terms
from app.runtime.language import detect, reply_rule, to_arabic


@pytest.mark.parametrize(
    ("text", "tag"),
    [
        ("بكام لابتوب نوفا بوك 14؟", "ar-EG"),
        ("ما هو سعر الحاسوب المحمول؟", "ar"),
        ("How much is the Orion Gamer 15 now?", "en"),
        ("el Vexa A30 mawgood?", "ar-Latn-EG"),
        ("3ayez shasha 27 inch 144Hz aw aktar", "ar-Latn-EG"),
        ("momken t2oly natiget el match embare7?", "ar-Latn-EG"),
        ("3andoko iPhone?", "ar-Latn-EG"),
        ("Order 100000104 please", "en"),
        ("", "und"),
        ("100000104", "und"),
    ],
)
def test_detect_names_the_script_and_dialect(text: str, tag: str) -> None:
    assert detect(text) == tag


def test_a_model_number_is_not_franco() -> None:
    assert detect("Is the RTX 4070 in stock?") == "en"


@pytest.mark.parametrize(
    ("word", "arabic"),
    [
        ("mawgood", "موجود"),
        ("shasha", "شاشه"),
        ("3ayez", "عايز"),
        ("7aga", "حاجه"),
        ("5edma", "خدمه"),
    ],
)
def test_franco_words_become_arabic_letters(word: str, arabic: str) -> None:
    assert to_arabic(word) == arabic


def test_query_terms_add_the_arabic_spelling_of_franco_words() -> None:
    terms = query_terms("el shasha mawgood?")
    assert "shasha" in terms and "شاشه" in terms
    assert "موجود" in terms


def test_query_terms_leave_english_queries_alone() -> None:
    assert query_terms("gaming laptop RTX") == ["gaming", "laptop", "rtx"]


def test_reply_rule_follows_the_customer_script() -> None:
    assert "Latin letters" in reply_rule("ar-Latn-EG")
    assert "Arabic script" in reply_rule("ar")
    assert "English" in reply_rule("en")
    assert reply_rule("und") == ""
