"""Cases from the independent review of search v2 (2026-12-25): each one was a wrong answer.

Small invented catalogues in the shapes real shops have: no clean web address, long
descriptions, English-only names, product words that are also everyday words.
"""

from __future__ import annotations

from app.kb.match import Item, learn, search


def _shop(*rows: tuple[str, float] | tuple[str, float, str] | tuple[str, float, str, str]):
    items = []
    for i, row in enumerate(rows, start=1):
        name, price, *rest = row
        details = rest[0] if rest else ""
        prose = rest[1] if len(rest) > 1 else ""
        items.append(Item(key=str(i), name=name, price=price, details=details, prose=prose))
    return learn(items)


def _exact(vocab, text: str, history: tuple[str, ...] = ()) -> list[str]:
    return search(vocab, text, history=history).exact


PHONES = (
    ("iPhone 15 128GB Black", 40000.0),
    ("Samsung Galaxy A15 128GB", 9000.0),
    ("Zorvan Nova 17 256GB", 12000.0),
    ("Fast Charger 20W", 400.0),
)


def test_an_unknown_product_word_anywhere_stops_exact() -> None:
    vocab = _shop(*PHONES)
    for text in ("case for iphone 15", "جراب لـ iphone 15", "تلاجة تحت 10000", "مروحة 20 وات"):
        answer = search(vocab, text)
        assert answer.exact == [], text
        assert answer.case in ("not_found", "none"), text


def test_not_skips_everyday_words_to_the_real_one() -> None:
    vocab = _shop(*PHONES)
    for text in ("موبايل مش عايز سامسونج", "phone not from samsung", "128gb except the samsung"):
        answer = search(vocab, text)
        assert "2" not in answer.exact + answer.unconfirmed, text


def test_a_digit_before_a_unit_or_size_is_kept() -> None:
    vocab = _shop(
        ("Washing Machine 7kg", 9000.0),
        ("Washing Machine 9kg", 11000.0),
        ("Hoodie XL", 500.0),
        ("Hoodie 2XL", 500.0),
    )
    assert _exact(vocab, "washing machine 7kg") == ["1"]
    assert _exact(vocab, "hoodie 2xl") == ["4"]


def test_a_description_does_not_prove_the_model() -> None:
    vocab = _shop(
        ("iPhone 14 128GB", 30000.0, "", "Wireless charging 15W. Fits every pocket."),
        ("iPhone 15 128GB", 40000.0),
        ("Clear Case", 300.0, "", "Fits iPhone 15 and iPhone 14."),
    )
    assert _exact(vocab, "iphone 15") == ["2"]


def test_a_colour_written_only_in_the_details_is_found() -> None:
    vocab = _shop(
        ("T-Shirt Classic", 200.0, "Color: red . Size: M"),
        ("T-Shirt Classic", 200.0, "", "اللون: أزرق\nالمقاس: L"),
        ("Cap", 90.0, "Color: red"),
    )
    assert _exact(vocab, "classic t-shirt red") == ["1"]
    assert _exact(vocab, "t-shirt classic ازرق") == ["2"]


def test_a_name_matched_only_by_its_sound_is_not_exact() -> None:
    vocab = _shop(("Bose Speaker", 3000.0), ("Nike Shoes 42", 1500.0), ("Cotton Shirt", 200.0))
    for text in ("بوش", "nokia shoes", "shirt كتان"):
        answer = search(vocab, text)
        assert answer.exact == [], text


def test_an_everyday_word_the_shop_uses_is_a_condition() -> None:
    vocab = _shop(("سرير صغير خشب", 3000.0), ("سرير كبير خشب", 5000.0), ("سرير اطفال", 2000.0))
    assert _exact(vocab, "سرير صغير") == ["1"]
    assert _exact(vocab, "عايز سرير كبير كويس") == ["2"]


def test_a_follow_up_keeps_the_budget_and_does_nothing_for_thanks() -> None:
    vocab = _shop(("قميص ابيض قطن", 150.0), ("قميص اسود قطن", 300.0), ("قميص اسود كتان", 180.0))
    first = "قميص ابيض تحت 200"
    assert _exact(vocab, first) == ["1"]
    assert _exact(vocab, "طب والاسود", (first,)) == ["3"]
    assert search(vocab, "شكرا", history=(first,)).case == "none"


def test_budget_words_do_not_eat_a_size_or_a_brand() -> None:
    vocab = _shop(("Smart TV 43 inch", 9000.0), ("Smart TV 65 inch", 30000.0))
    assert _exact(vocab, "tv under 55 inch") == []
    assert search(vocab, "tv under 55 inch").question.max_price is None  # type: ignore[union-attr]
    assert _exact(vocab, "tv under 10000") == ["1"]


def test_the_same_amount_in_another_unit_is_the_same() -> None:
    vocab = _shop(
        ("Rice 1kg", 60.0),
        ("Rice 5kg", 280.0),
        ("Olive Oil 500ml", 200.0),
        ("SSD Drive 1TB", 3000.0),
    )
    assert _exact(vocab, "rice 1000g") == ["1"]
    assert _exact(vocab, "olive oil 0.5 liter") == ["3"]
    assert _exact(vocab, "ssd drive 1024gb") == ["4"]


def test_a_row_without_a_price_is_not_called_too_expensive() -> None:
    vocab = learn([Item(key="1", name="Smart TV 43 inch"), Item(key="2", name="Smart TV 50 inch")])
    answer = search(vocab, "tv under 10000")
    assert answer.exact == []
    assert answer.case == "not_found" and answer.unconfirmed == ["1", "2"]


def test_a_word_most_rows_of_a_kind_share_is_not_given_to_all() -> None:
    jeans = [(f"بنطلون جينز ازرق مقاس {n}", 400.0) for n in range(30, 39)]
    vocab = _shop(*jeans, ("بنطلون قماش اسود", 350.0), ("بنطلون جينز اسود", 420.0))
    assert _exact(vocab, "بنطلون جينز اسود") == ["11"]


def _categorised(*rows: tuple[str, str, float]):
    return learn(
        [
            Item(key=str(i), name=name, category=category, price=price)
            for i, (name, category, price) in enumerate(rows, start=1)
        ]
    )


def test_the_stores_category_keeps_an_accessory_out() -> None:
    vocab = _categorised(
        ("Laptop Pro 15", "Laptops", 30000.0),
        ("Laptop Bag 15", "Bags", 400.0),
        ("iPhone 15 128GB Black", "Phones", 40000.0),
        ("iPhone 15 Leather Case", "Cases", 500.0),
    )
    assert _exact(vocab, "laptop") == ["1"]  # the question names the category "Laptops"
    assert _exact(vocab, "laptop bag") == ["2"]
    assert _exact(vocab, "iphone 15 case") == ["4"]
    # "iphone 15" names no kind and fits two categories: the customer is asked, nothing is
    # called exact, and both are offered.
    answer = search(vocab, "iphone 15")
    assert answer.case == "ask" and answer.exact == []
    assert {s.key for s in answer.similar} == {"3", "4"}


def test_a_shared_parent_category_does_not_hide_the_difference() -> None:
    vocab = _categorised(
        ("iPhone 15 128GB Black", "Electronics, Phones", 40000.0),
        ("iPhone 15 Leather Case", "Electronics, Cases", 500.0),
        ("Galaxy A15 128GB", "Electronics, Phones", 9000.0),
    )
    assert search(vocab, "iphone 15").case == "ask"
    assert _exact(vocab, "iphone 15 phones") == ["1"]
    assert _exact(vocab, "galaxy a15") == ["3"]


BRAND_FIRST = (
    ("لينوفو لابتوب ايديا باد 3 رامات 8 جيجا", 25000.0),
    ("لينوفو شاحن لابتوب 65 وات", 1600.0),
    ("اتش بي لابتوب بافيليون 15", 28000.0),
    ("اتش بي شنطة لابتوب ظهر", 1300.0),
    ("ديل شاحن لابتوب 90 وات", 1900.0),
    ("ال جي DUALCOOL تكييف 3 حصان", 57000.0),
    ("ال جي ثلاجة 400 لتر", 30000.0),
    ("شارب ثلاجة 450 لتر", 28000.0),
    ("سوني بلاي ستيشن 5 سليم", 30000.0),
    ("فلاش فاير ذراع تحكم لاسلكي بلاي ستيشن 5", 3000.0),
    ("سوني ذراع تحكم بلاي ستيشن 5", 4500.0),
    ("ديل شنطة لابتوب كتف", 900.0),
)


def test_names_that_start_with_the_brand() -> None:
    """Real catalogues often write the brand first; the product noun comes after it."""
    vocab = _shop(*BRAND_FIRST)
    assert _exact(vocab, "تكييف ال جي 3 حصان") == ["6"]  # a series name before the noun is fine
    assert _exact(vocab, "شاحن لابتوب لينوفو") == ["2"]
    assert sorted(_exact(vocab, "ذراع تحكم بلاي ستيشن 5")) == ["10", "11"]
    # Known limit (docs/search-v2-review-2026-12-25.md, item 5): with no category from the
    # store and no "for" in the name, a charger for a laptop still answers "laptop". The
    # real laptop is always among the rows.
    assert "1" in _exact(vocab, "لابتوب لينوفو")
    assert "9" in _exact(vocab, "بلايستيشن 5")


def test_a_refused_brand_of_two_words() -> None:
    vocab = _shop(*BRAND_FIRST)
    assert _exact(vocab, "ثلاجة مش ال جي") == ["8"]


def test_a_question_matched_only_by_sound_gives_nothing() -> None:
    vocab = _shop(("Free Fire Card 100", 50.0), ("Media Kettle 1.7L", 900.0))
    answer = search(vocab, "عندكم فروع في المعادي؟")
    assert answer.case == "none" and answer.exact == [] and answer.unconfirmed == []


def test_labels_run_together_on_one_line_are_told_apart() -> None:
    """A real store's description: several "label: value" pairs with nothing between them."""
    line = "النوع: لاسلكي متوافق مع: أيفون و ساعه أبل السعة: 15 وات اللون: {colour} (EGP)"
    chargers = [
        (f"أنكر شاحن لاسلكي MagGo موديل B{i}", 5999.0, "", line.format(colour=colour))
        for i, colour in enumerate(("أسود", "أبيض", "أزرق", "أسود", "أبيض"), start=1)
    ]
    vocab = _shop(
        *chargers,
        ("ابل ايفون 15 - 128 جيجا بايت - أزرق", 63000.0),
        ("جراب ظهر لهاتف أيفون 15 - شفاف", 159.0),
        ("سامسونج هاتف جلاكسي A15", 9000.0),  # "هاتف" stands alone here, so "لهاتف" is "for"
    )
    assert _exact(vocab, "ايفون 15") == ["6"]  # not what is made for it
    assert sorted(_exact(vocab, "شاحن لاسلكي ازرق")) == ["3"]  # the colour of the last label
    assert sorted(_exact(vocab, "شاحن لاسلكي ايفون")) == ["1", "2", "3", "4", "5"]
    assert _exact(vocab, "جراب ايفون 15") == ["7"]
