"""Search v2 (``app/kb/match.py``): six invented shops, written questions, and properties.

The gates of ``docs/search-v2-design.md``: no wrong product is ever called exact, a question
for something the shop does not sell gets nothing exact, and every row is found by its own name.
"""

from __future__ import annotations

import pytest
from fixtures.search_spec_questions import (
    WRITTEN_QUESTIONS_DEV,
    WrittenQuestion,
    expected_skus_for_question,
)
from fixtures.search_spec_questions_heldout import WRITTEN_QUESTIONS_HELDOUT
from fixtures.search_spec_shops import ShopFixture, all_six_shops

from app.kb.match import Item, Vocabulary, learn, read, search, sound, stems

ANSWERABLE = ("product", "budget")
NOTHING_EXACT = ("similar", "no_answer", "greeting")


def _items(shop: ShopFixture) -> list[Item]:
    return [
        Item(
            key=row["raw"]["sku"],
            name=row["raw"]["name"],
            category=row["raw"].get("category", ""),
            brand=row["raw"].get("brand", ""),
            address=row["raw"]["url_key"],
            details=" . ".join(f"{k}: {v}" for k, v in row["gt"]["details"].items()),
            price=float(row["raw"]["price"]),
        )
        for row in shop.rows
    ]


@pytest.fixture(scope="module")
def shops() -> dict[str, tuple[ShopFixture, Vocabulary]]:
    return {shop.slug: (shop, learn(_items(shop))) for shop in all_six_shops()}


def _score(
    shops: dict[str, tuple[ShopFixture, Vocabulary]], questions: list[WrittenQuestion]
) -> dict[str, int | list[str]]:
    total = right = wrong = 0
    false_exact: list[str] = []
    false_missing: list[str] = []
    for q in questions:
        if q.kind not in ANSWERABLE + NOTHING_EXACT:
            continue  # branch, policy and detail questions belong to later steps
        shop, vocab = shops[q.shop]
        answer = search(vocab, q.query, history=tuple(q.history))
        got = set(answer.exact)
        if q.kind in NOTHING_EXACT:
            if got:
                false_exact.append(q.query)
            continue
        expected = expected_skus_for_question(shop, q)
        total += 1
        right += got == expected
        wrong += len(got - expected)
        # The shop sells it: "not sold" would be the worst answer. Not exact is allowed only
        # as "not found", with the candidate rows handed over as not confirmed.
        if expected and not got and answer.case != "not_found":
            false_missing.append(q.query)
    return {
        "total": total,
        "right": right,
        "wrong": wrong,
        "false_exact": false_exact,
        "false_missing": false_missing,
    }


@pytest.mark.parametrize("questions", [WRITTEN_QUESTIONS_DEV, WRITTEN_QUESTIONS_HELDOUT])
def test_written_questions_hold_the_gates(
    shops: dict[str, tuple[ShopFixture, Vocabulary]], questions: list[WrittenQuestion]
) -> None:
    score = _score(shops, questions)
    assert score["wrong"] == 0  # no wrong product is ever called exact
    assert score["false_exact"] == []  # nothing exact for what the shop does not sell
    assert score["false_missing"] == []  # never "not sold" for what it does sell
    assert score["right"] / score["total"] >= 0.8, score  # type: ignore[operator]


def test_every_row_is_found_by_its_own_name(
    shops: dict[str, tuple[ShopFixture, Vocabulary]],
) -> None:
    missed = total = 0
    for shop, vocab in shops.values():
        for row in shop.rows:
            total += 1
            missed += row["raw"]["sku"] not in search(vocab, row["raw"]["name"]).exact
    assert missed / total < 0.01, f"{missed} of {total} rows are not found by their own name"


def test_a_removed_product_is_not_found(
    shops: dict[str, tuple[ShopFixture, Vocabulary]],
) -> None:
    shop, _ = shops["electronics"]
    kept = [
        i
        for i, row in zip(_items(shop), shop.rows, strict=True)
        if row["gt"]["exact_model"] != "Nova 17"
    ]
    answer = search(learn(kept), "موبايل زورفان Nova 17")
    assert answer.exact == []
    assert answer.case == "ask"  # only the Pro models are left: offered, never called exact
    assert answer.similar


def test_main_product_question_gets_no_accessory(
    shops: dict[str, tuple[ShopFixture, Vocabulary]],
) -> None:
    shop, vocab = shops["electronics"]
    accessory = {row["raw"]["sku"] for row in shop.rows if row["gt"]["is_accessory"]}
    for text in ("زورفان نوفا 17", "Zorvan Nova 17", "شاشة كيلتريكس", "لابتوب"):
        assert not set(search(vocab, text).exact) & accessory, text


def test_plain_model_is_exact_and_its_variants_are_offered(
    shops: dict[str, tuple[ShopFixture, Vocabulary]],
) -> None:
    shop, vocab = shops["electronics"]
    model = {row["raw"]["sku"]: row["gt"]["exact_model"] for row in shop.rows}
    answer = search(vocab, "موبايل زورفان Nova 17")
    assert {model[key] for key in answer.exact} == {"Nova 17"}
    assert {model[s.key] for s in answer.similar} <= {"Nova 17 Pro", "Nova 17 Pro Max"}
    assert answer.similar


def test_an_unknown_word_is_never_called_missing_or_exact(
    shops: dict[str, tuple[ShopFixture, Vocabulary]],
) -> None:
    _, vocab = shops["clothes"]
    answer = search(vocab, "فستان ميلارا أخضر")
    assert answer.case == "not_found"
    assert answer.exact == []
    assert answer.unconfirmed  # the dresses are handed over, marked as not confirmed
    assert "اخضر" in (answer.question.unknown if answer.question else [])


def test_budget_and_negation(shops: dict[str, tuple[ShopFixture, Vocabulary]]) -> None:
    shop, vocab = shops["food"]
    price = {row["raw"]["sku"]: float(row["raw"]["price"]) for row in shop.rows}
    under = search(vocab, "عايز مكرونة تحت 60 جنيه")
    assert under.exact and all(price[key] <= 60 for key in under.exact)
    brand = {row["raw"]["sku"]: row["gt"]["brand_en"] for row in shops["electronics"][0].rows}
    without = search(shops["electronics"][1], "شاحن مش زورفان")
    assert without.exact and all(brand[key] != "Zorvan" for key in without.exact)


def test_language_rules() -> None:
    assert sound("زورفان") == sound("Zorvan".lower())
    assert sound("كيلتريكس") == sound("keltrix")
    assert "سماعه" in stems("سماعات")
    words, quantities = read("شاشة 55 بوصة 256GB و8 رام")
    assert (55.0, "inch") in quantities and (256.0, "gb") in quantities
    assert (8.0, "gb_ram") in quantities
    assert words[0] == "شاشه"


def test_fifty_thousand_rows_answer_within_the_limit() -> None:
    import sys
    import time

    from fixtures.search_spec_shops import build_scale_50k_rows

    rows = build_scale_50k_rows()
    vocab = learn(
        [
            Item(
                key=row["sku"],
                name=row["name"],
                address=row["url"].rsplit("/", 1)[-1],
                details=row["description"],
                price=float(row["price"]),
            )
            for row in rows
        ]
    )
    questions = [
        rows[7]["name"],
        "Mavrix headphones",
        "شاحن 65 وات",
        "سماعة تحت 900 جنيه",
        "حاجة مش موجودة خالص",
        "zorvan phone m999999",
    ]
    for text in questions:
        best = float("inf")
        for _ in range(3):
            started = time.perf_counter()
            search(vocab, text)
            best = min(best, (time.perf_counter() - started) * 1000)
        if sys.gettrace() is None:  # coverage slows Python several times
            assert best < 300, f"{text!r} took {best:.0f} ms on 50,000 rows"
    assert rows[7]["sku"] in search(vocab, rows[7]["name"]).exact


def test_follow_up_questions_keep_the_product_and_change_what_they_say(
    shops: dict[str, tuple[ShopFixture, Vocabulary]],
) -> None:
    exact = 0
    for q in [*WRITTEN_QUESTIONS_DEV, *WRITTEN_QUESTIONS_HELDOUT]:
        if not q.history or q.kind not in ANSWERABLE:
            continue
        shop, vocab = shops[q.shop]
        answer = search(vocab, q.query, history=tuple(q.history))
        expected = expected_skus_for_question(shop, q)
        if answer.exact:
            assert set(answer.exact) == expected, q.query
            exact += 1
        else:  # a name the shop writes in other letters: handed over, never called missing
            assert answer.case == "not_found" and answer.unconfirmed, q.query
    assert exact >= 2
