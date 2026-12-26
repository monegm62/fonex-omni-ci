"""Shapes found on a real catalogue (invented names here) where the matcher was wrong."""

from __future__ import annotations

from app.kb.match import Item, learn, search


def test_two_words_that_only_share_a_cut_stem_are_not_the_same_word() -> None:
    # "ايفون" without "ون" and "لايف" without "ل" are both "ايف".
    vocab = learn(
        [
            Item("1", "زورا ايفون 15 - 128 جيجا"),
            Item("2", "تيرا لايف غلاية كهربائية موديل 99"),
            Item("3", "بطاقة العاب لايف 15 دولار"),
        ]
    )
    assert search(vocab, "ايفون 99").exact == []
    assert search(vocab, "ايفون 15").exact == ["1"]


def test_an_attached_letter_still_finds_the_word() -> None:
    vocab = learn([Item("1", "جراب سيليكون لايفون 15"), Item("2", "زورا تلفزيون 50 بوصة")])
    assert search(vocab, "جراب للايفون 15").exact == ["1"]
    assert search(vocab, "للتلفزيون زورا").exact == ["2"]


def test_one_word_written_with_and_without_a_long_vowel_is_one_word() -> None:
    vocab = learn(
        [
            Item("1", "زورا تليفزيون 55 بوصة"),
            Item("2", "ميرا تلفزيون 55 بوصة"),
            Item("3", "زورا كمبيوتر مكتبي"),
            Item("4", "ميرا كومبيوتر مكتبي"),
        ]
    )
    assert search(vocab, "تلفزيون زورا 55 بوصة").exact == ["1"]
    assert search(vocab, "كومبيوتر زورا").exact == ["3"]


def test_a_word_known_only_from_descriptions_never_makes_not_available() -> None:
    vocab = learn(
        [
            Item("1", "زورا AirBeans برو 3"),
            Item("2", "جراب سماعة", prose="متوافق مع ايربينز"),
            Item("3", "زورا كابل شحن"),
        ]
    )
    answer = search(vocab, "ايربينز زورا")
    assert answer.case != "not_available"


def test_a_for_word_repeated_as_a_detail_label_does_not_open_the_accessory() -> None:
    vocab = learn(
        [
            Item("1", "زورا ايفون 15 - 128 جيجا"),
            Item("2", "بولو جراب مع حافظة لايفون 15 برو ماكس", details="لايفون: ازرق"),
            Item("3", "بولو جراب مع حافظة لايفون 14", details="لايفون: اخضر"),
        ]
    )
    assert search(vocab, "ايفون 15").exact == ["1"]
    # The cover is for another model of the family: offered as that, not as exact.
    answer = search(vocab, "جراب ايفون 15")
    assert answer.exact == [] and [s.key for s in answer.similar] == ["2"]
    assert search(vocab, "جراب ايفون 14").exact == ["3"]


def _shop_with_offers() -> list[Item]:
    """Kinds, a brand and three offer lists, as a shop's own categories mix them."""
    items: list[Item] = []
    offers = ["عروض", "خصم 20", "99"]

    def add(name: str, *categories: str) -> None:
        n = len(items)
        mixed = [*categories, offers[n % 3], *(["تقسيط 12 شهر"] if n % 2 else [])]
        items.append(Item(str(n), name, category=", ".join(mixed), brand=name.split()[0]))

    for size in (13, 14, 15, 16, 17):
        add(f"زورا لاب توب {size} بوصة رامات 16", "لابتوب", "زورا")
        add(f"ميرا لاب توب {size} بوصة رامات 8", "لابتوب")
        add(f"زورا شاحن لاب توب {size}0 وات", "شواحن", "زورا")
        add(f"تيرا فون {size} رامات 8 جيجا - 128 جيجا بايت", "موبايلات")
        add(f"تيرا فون {size} رامات 8 جيجا - 256 جيجا بايت", "موبايلات")
        add(f"بولو جراب تيرا فون {size} شفاف", "جرابات")
        add(f"سيلا غلاية ماء {size}00 وات", "غلايات")
    return items


def test_offer_lists_are_not_kinds_of_product() -> None:
    items = _shop_with_offers()
    vocab = learn(items)
    names = {i.key: i.name for i in items}
    # Two plain phones in different offers are still one kind: nothing to ask about.
    found = search(vocab, "تيرا فون 15 رامات 8 جيجا")
    assert found.case == "found" and len(found.exact) == 2
    # The number of an offer proves nothing about a model.
    assert search(vocab, "تيرا فون 99").exact == []
    assert search(vocab, "تيرا فون 20").exact == []
    # An offer can still be asked for.
    offered = search(vocab, "عروض لاب توب")
    assert offered.exact and all("لاب توب" in names[k] for k in offered.exact)


def test_a_named_kind_category_separates_a_product_from_its_accessory() -> None:
    items = _shop_with_offers()
    names = {i.key: i.name for i in items}
    answer = search(learn(items), "لابتوب زورا")
    assert len(answer.exact) == 5 and all("بوصة" in names[k] for k in answer.exact)
    assert {names[k].split()[1] for k in answer.unconfirmed} <= {"شاحن"}
    chargers = search(learn(items), "شاحن لابتوب زورا")
    assert len(chargers.exact) == 5 and all("شاحن" in names[k] for k in chargers.exact)


def _covers() -> list[Item]:
    def cover(key: str, model: str, address: str) -> Item:
        return Item(key, f"بولو جراب ظهر لهاتف {model} - شفاف", address=address)

    return [
        cover("plain", "تيرافون 15", "polo-back-case-terafon-15-clear"),
        cover("pro", "تيرافون 15 برو", "polo-back-case-terafon-15-pro-clear"),
        cover("max", "تيرافون 15 برو ماكس", "polo-back-case-terafon-15-pro-max-clear"),
        cover("air", "تيرافون 15 اير", "polo-back-case-terafon-15-air-clear"),
        cover("both", "تيرافون 15 / 15 برو", "polo-back-case-terafon-15-15-pro-clear"),
        cover("ultra", "نوفا S26 ألترا", "polo-back-case-for-nova-s26-ultra-clear"),
        cover("plus", "نوفا S27+", "polo-back-case-for-nova-s27-plus-clear"),
        cover("s27", "نوفا S27", "polo-back-case-for-nova-s27-clear"),
        cover(
            "typo", "تيرافون 16 برور ماكس موديل KL16X", "polo-back-case-terafon-16-pro-max-clear"
        ),
        cover("t16", "تيرافون 16", "polo-back-case-terafon-16-clear"),
        Item("desk", "سيلا هاتف ارضي", address="sela-desk-telephone"),
        Item("phone", "تيرافون 15 - 128 جيجا بايت", address="terafon-15-128gb"),
        Item("phone_pro", "تيرافون 15 برو - 128 جيجا بايت", address="terafon-15-pro-128gb"),
    ]


def test_a_cover_for_another_model_of_the_family_is_not_exact() -> None:
    vocab = learn(_covers())
    answer = search(vocab, "جراب تيرافون 15")
    assert set(answer.exact) == {"plain", "both"}
    assert {s.key for s in answer.similar} == {"pro", "max", "air"}
    assert set(search(vocab, "جراب تيرافون 15 برو").exact) == {"pro", "both"}
    assert search(vocab, "جراب تيرافون 15 برو ماكس").exact == ["max"]
    assert search(vocab, "تيرافون 15").exact == ["phone"]
    assert search(vocab, "جراب تيرافون 16").exact == ["t16"]  # also with the shop's own typo
    assert search(vocab, "جراب نوفا s27").exact == ["s27"]
    assert search(vocab, "جراب نوفا s27 بلس").exact == ["plus"]


def test_only_another_model_exists_so_the_customer_is_asked() -> None:
    answer = search(learn(_covers()), "جراب نوفا s26")
    assert (answer.case, answer.exact) == ("ask", [])
    assert [s.key for s in answer.similar] == ["ultra"]


def test_a_cover_is_found_by_the_english_word_of_its_address() -> None:
    vocab = learn(_covers())
    assert set(search(vocab, "terafon 15 case").exact) == {"plain", "both"}
    assert search(vocab, "terafon 15").exact == ["phone"]


def test_a_tier_that_is_also_an_everyday_word() -> None:
    items = [
        Item("fe", "نوفا V80 FE - 128 جيجا بايت", address="nova-v80-fe-128gb"),
        Item("v80", "نوفا V80 - 128 جيجا بايت", address="nova-v80-128gb"),
        Item("x15", "نوفا X15 - 128 جيجا بايت", address="nova-x15-128gb"),
    ]
    vocab = learn(items)
    assert search(vocab, "نوفا v80 fe").exact == ["fe"]
    assert search(vocab, "نوفا v80").exact == ["v80"]
    assert search(vocab, "nova x15 fe el cairo").case != "not_available"  # "in Cairo"


def test_the_address_after_for_does_not_name_the_accessory() -> None:
    items = [
        Item("disc", "لعبة سباق لسيلا ستيشن 5", address="disc-game-race-for-selastation-5"),
        Item("box", "نوفا سيلا ستيشن 5 ديجيتال", address="nova-selastation-5-digital"),
        Item("shelf", "رف سيلا خشب", address="sela-wood-shelf"),
    ]
    vocab = learn(items)
    assert search(vocab, "selastation 5").exact == ["box"]
    assert search(vocab, "selastation 5 game").exact == ["disc"]
