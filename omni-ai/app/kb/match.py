"""Search v2: proof-based product matching (``docs/search-v2-design.md``).

No shop word lives here. ``learn`` reads a source's own rows and keeps: its words, which
Arabic and Latin spellings mean the same thing, the kind of every row, and what an accessory
is made for. ``search`` turns a question into conditions and returns only rows that prove
every one of them; everything else is offered as similar, with the reason.
"""

from __future__ import annotations

import re
from collections import Counter, defaultdict
from collections.abc import Iterable
from dataclasses import dataclass, field
from itertools import combinations, takewhile, zip_longest

from app.kb.synonyms import FILLER_WORDS, SPOKEN_ARABIC_LETTERS
from app.kb.text import normalize

_TOKEN = re.compile(r"\d+(?:\.\d+)?|[^\W\d_]+", re.UNICODE)
_ARABIC = re.compile(r"[\u0600-\u06ff]")

# Units a number can carry, in the spellings customers and shops use.
UNITS: dict[str, str] = {
    **dict.fromkeys(("inch", "inches", "in", "بوصه", "بوصة", "انش"), "inch"),
    **dict.fromkeys(("w", "watt", "watts", "وات", "واط"), "w"),
    **dict.fromkeys(("g", "gm", "gram", "grams", "جم", "جرام"), "g"),
    **dict.fromkeys(("kg", "kilo", "كجم", "كيلو", "كيلوجرام"), "kg"),
    **dict.fromkeys(("mg", "مجم", "ملجم"), "mg"),
    **dict.fromkeys(("ml", "مل", "ملي"), "ml"),
    **dict.fromkeys(("l", "liter", "litre", "لتر"), "l"),
    **dict.fromkeys(("cm", "سم"), "cm"),
    **dict.fromkeys(("m", "meter", "metre", "متر"), "m"),
    **dict.fromkeys(("gb", "جيجا", "جيجابايت", "جيجه"), "gb"),
    **dict.fromkeys(("tb", "تيرا", "تيرابايت"), "tb"),
    **dict.fromkeys(("hp", "حصان"), "hp"),
    **dict.fromkeys(("mah",), "mah"),
}
# One base per family, so "1 kg" and "1000 g" are the same amount.
_BASE = {"kg": ("g", 1000.0), "l": ("ml", 1000.0), "tb": ("gb", 1024.0), "m": ("cm", 100.0)}
_RAM = frozenset({"ram", "رام", "رامات"})
MADE_FOR = frozenset({"for", "ل", "لـ", "متوافق", "مع", "compatible", "with", "خاص", "بـ"})
_BUDGET = frozenset({"تحت", "اقل", "ميزانيه", "ميزانيتي", "حدود", "under", "below", "budget"})
_NEGATION = frozenset({"مش", "غير", "بدون", "not", "without", "no", "except", "ماعدا"})


def _words(text: str) -> frozenset[str]:
    return frozenset(normalize(w) for w in text.split())


_MONEY = _words("جنيه ج egp le جنيها ريال درهم دولار usd sar aed")
_FILLERS = frozenset(normalize(w) for w in FILLER_WORDS) | _words(
    "من في عندكم عندكو عندك فيه لو سمحت معلش طب و ده دي منه بتاعه بتاعها هل ممكن انا the "
    "a an do you have i want need please is there price of how much"
)

# Everyday words that say nothing about a product; unknown to a shop, they change no answer.
_CHAT = _words(
    "كبير كبيره صغير صغيره كويس كويسه حلو حلوه جديد جديده رخيص رخيصه غالي خلص خلصت موجود "
    "موجوده متوفر متوفره متاح متاحه ولا بس اخويا اختي ابني بنتي مراتي جوزي ماما بابا هديه "
    "بدور ادور حاجه اوي جدا خالص النهارده بكره دلوقتي ضروري عندي عندنا جاي الجاي اسبوع "
    "شهر عايزين عاوزين محتاجين ayez ayz ayza bkam bekam kam يا ريت ياريت شكرا تمام اهلا "
    "سهلا مرحبا السلام عليكم صباح مساء الخير النور ازيك عامل ايه good nice big small "
    "cheap new available hello hi thanks stock موديل نوع model type"
)

_AR_SOUND = {
    "ب": "b",
    "پ": "b",
    "ت": "t",
    "ط": "t",
    "ث": "s",
    "ج": "j",
    "چ": "j",
    "خ": "k",
    "د": "d",
    "ض": "d",
    "ذ": "z",
    "ز": "z",
    "ظ": "z",
    "ر": "r",
    "س": "s",
    "ص": "s",
    "ش": "s",
    "غ": "j",
    "ف": "f",
    "ڤ": "f",
    "ق": "k",
    "ك": "k",
    "ل": "l",
    "م": "m",
    "ن": "n",
}
_LA_SOUND = {
    "b": "b",
    "p": "b",
    "t": "t",
    "s": "s",
    "j": "j",
    "g": "j",
    "k": "k",
    "c": "k",
    "q": "k",
    "d": "d",
    "z": "z",
    "r": "r",
    "f": "f",
    "v": "f",
    "l": "l",
    "m": "m",
    "n": "n",
    "x": "ks",
}


def is_arabic(word: str) -> bool:
    return bool(_ARABIC.search(word))


def sound(word: str) -> str:
    """Consonant skeleton shared by an Arabic and a Latin spelling of one name."""
    table = _AR_SOUND if is_arabic(word) else _LA_SOUND
    out: list[str] = []
    for ch in word:
        s = table.get(ch, "")
        if s and (not out or out[-1] != s):
            out.append(s)
    return "".join(out)


_ATTACHED = ("وال", "لل", "بال", "ال", "ل", "ب", "و")


def _bare(word: str) -> set[str]:
    """The word and what is left without a letter attached to its front."""
    return {word} | {
        word[len(p) :] for p in _ATTACHED if word.startswith(p) and len(word) - len(p) >= 3
    }


def stems(word: str) -> set[str]:
    """Light forms of one word: plural and attached-letter variants."""
    forms = {word}
    if is_arabic(word):
        if word.endswith("ات") and len(word) > 4:
            forms |= {word[:-2], word[:-2] + "ه"}
        if word.endswith(("ين", "ون")) and len(word) > 4:
            forms.add(word[:-2])
        if word.endswith("ه") and len(word) > 3:
            forms.add(word[:-1] + "ات")
        for prefix in ("وال", "لل", "بال", "ل", "ب", "و"):
            if word.startswith(prefix) and len(word) - len(prefix) >= 3:
                forms.add(word[len(prefix) :])
    elif word.endswith("s") and len(word) > 3:
        forms.add(word[:-1])
    elif len(word) > 2:
        forms.add(word + "s")
    return forms


Quantity = tuple[float, str]


def read(text: str) -> tuple[list[str], set[Quantity]]:
    """Words in order (numbers kept as words) and the (number, unit) pairs of a text."""
    text = re.sub(r"(?<=\d),(?=\d{3}(?!\d))", "", text or "")  # 10,000 -> 10000
    text = re.sub(r"(?<=\d)\+(?!\s*\d)", " plus ", text)  # "S26+", not "8+256"
    raw = _TOKEN.findall(normalize(text).replace("_", " "))
    words: list[str] = []
    quantities: set[Quantity] = set()
    i = 0
    while i < len(raw):
        tok = raw[i]
        if tok[0].isdigit():
            unit = UNITS.get(raw[i + 1]) if i + 1 < len(raw) else None
            if unit:
                if unit == "gb" and i + 2 < len(raw) and raw[i + 2] in _RAM:
                    unit = "gb_ram"
                base, times = _BASE.get(unit, (unit, 1.0))
                quantities.add((float(tok) * times, base))
            elif i + 1 < len(raw) and raw[i + 1] in _RAM:
                quantities.add((float(tok), "gb_ram"))
            words.append(tok.rstrip("0").rstrip(".") if "." in tok else tok)
        else:
            words.append(tok)
        i += 1
    return words, quantities


@dataclass(frozen=True)
class Item:
    key: str
    name: str
    category: str = ""
    brand: str = ""
    address: str = ""
    details: str = ""  # "label: value" pairs, joined by " . " or new lines
    prose: str = ""  # free text (a description): it proves only words no name ever uses
    price: float | None = None
    # Said about the row from outside (a model, ``app.kb.enrich``), in any number of
    # spellings. Never proof: they can only move a row to "not confirmed".
    kind: str = ""  # what the product is ("laptop charger, شاحن لابتوب")
    made_for: str = ""  # the product it goes with ("laptop, لابتوب"); empty for a main product


@dataclass
class Facts:
    item: Item
    name_words: list[str]
    words: frozenset[str]  # everything the row states about itself
    made_for: frozenset[str]  # what it is for, never what it is
    quantities: frozenset[Quantity]
    kind: str = ""
    accessory: bool = False
    head: str = ""  # the word that says what the row is: first in Arabic, last in English
    address_words: tuple[str, ...] = ()
    prose: frozenset[str] = frozenset()
    category: str = ""  # the store's own category, folded; the narrowest when it gives several
    categories: frozenset[str] = frozenset()  # without the shop's offer lists
    # From ``Item.kind`` and ``Item.made_for``: the words said to name the row itself
    # ("شاحن", "charger") and the product it is said to go with ("لابتوب", "laptop").
    named_by: frozenset[str] = frozenset()
    given_for: frozenset[str] = frozenset()


@dataclass
class Vocabulary:
    facts: list[Facts] = field(default_factory=list)
    words: Counter[str] = field(default_factory=Counter)
    same: dict[str, set[str]] = field(default_factory=dict)  # word -> other spellings
    kinds: set[str] = field(default_factory=set)
    # Words that only describe a kind ("بنطلون جينز"): every row of the kind proves them.
    describes: dict[str, set[str]] = field(default_factory=dict)
    by_sound: dict[str, set[str]] = field(default_factory=dict)
    by_stem: dict[str, set[str]] = field(default_factory=dict)  # "كحه" -> {"للكحه"}
    kind_names: dict[str, set[str]] = field(default_factory=dict)  # "dress" -> {"فستان"}
    index: dict[str, set[int]] = field(default_factory=dict)  # word -> rows that state it
    in_prose: dict[str, set[int]] = field(default_factory=dict)  # word -> rows whose text has it
    core: set[str] = field(default_factory=set)  # words of names, addresses, categories, brands
    given: dict[str, set[int]] = field(default_factory=dict)  # ``named_by`` word -> rows
    given_types: set[str] = field(default_factory=set)  # those of them that name a kind
    by_quantity: dict[Quantity, set[int]] = field(default_factory=dict)
    # Only categories that name a kind of product or a brand (``_true_categories``).
    of_category: dict[str, set[int]] = field(default_factory=dict)
    brand_categories: set[str] = field(default_factory=set)
    # Words that say what a product is: the one shared by the names of a category ("شاحن").
    type_words: set[str] = field(default_factory=set)
    # Words seen between a model number and its specs where the same model also exists without
    # them ("pro" in "nova 17 pro 512" beside "nova 17 256").
    qualifiers: set[str] = field(default_factory=set)

    def categories_named(self, words: list[str]) -> dict[str, set[str]]:
        """Categories whose every word the question says ("laptop" names "Laptops", not
        "Laptop Bags") -> the question's words that say it. "لاب توب" also says "لابتوب"."""
        said: dict[str, set[str]] = defaultdict(set)
        spoken = [(w, {w}) for w in words]
        spoken += [(a + b, {a, b}) for a, b in zip(words, words[1:], strict=False)]
        for word, parts in spoken:
            for form in self._sure(word):
                said[form] |= parts
        named: dict[str, set[str]] = {}
        for category in self.of_category.keys() - self.brand_categories:
            own = category.split()
            found = [set().union(*(said[f] for f in self._sure(w) if f in said)) for w in own]
            by = set().union(*found)
            if all(found) and len(by) >= len(set(own)):
                named[category] = by
        return named

    def _sure(self, word: str) -> set[str]:
        """The source's spellings of a word, without guesses by sound."""
        forms, guessed = self.resolve(word)
        return set() if guessed else forms

    of_kind: dict[str, set[int]] = field(default_factory=dict)

    def side_by_side(self, first: str, second: str) -> bool:
        """Whether some product's name or address has these two words one after the other."""
        for i in self.index.get(first, set()) & self.index.get(second, set()):
            for words in (self.facts[i].name_words, self.facts[i].address_words):
                if any(a == first and b == second for a, b in zip(words, words[1:], strict=False)):
                    return True
        return False

    def rows_proving(self, forms: set[str]) -> set[int]:
        """Rows that state one of these spellings, or whose kind is described by one."""
        rows: set[int] = set()
        for form in forms:
            rows |= self.index.get(form, set())
        if not forms & self.core:  # a word no name uses may be proved by free text
            for form in forms:
                rows |= self.in_prose.get(form, set())
        for kind, words in self.describes.items():
            if forms & words:
                rows |= self.of_kind.get(kind, set())
        return rows

    def known(self, word: str) -> set[str]:
        """The source's own words that are this word in another form. Two words are never
        joined only because each of them, cut in its own way, leaves the same letters
        ("ايفون" without "ون" and "لايف" without "ل")."""
        found: set[str] = set()
        bare = _bare(word)
        for form in stems(word):
            found |= {form} & self.words.keys()
            for other in self.by_stem.get(form, ()):
                if form == word or (form in bare and form in _bare(other)):
                    found.add(other)
        return found

    def kinds_of(self, word: str) -> set[str]:
        """The kinds this word names (never a brand or a model that merely goes with a kind)."""
        named = self.known(word) & self.kinds
        for form in stems(word):
            named |= self.kind_names.get(form, set())
        return named

    def resolve(self, word: str) -> tuple[set[str], bool]:
        """Every spelling in this source that means ``word``, and whether that is only a guess
        by sound (the source never writes the word itself)."""
        found: set[str] = set()
        for known in self.known(word):
            found.add(known)
            found |= self.same.get(known, set())
        if found or word.isdigit():
            return found, False
        # The same name by its sound. Another script needs the same consonants; a typo in the
        # same script also needs the same first letter.
        for form in stems(word):
            key = sound(form)
            if len(form) < 3 or len(key) < 2:
                continue
            for w in self.by_sound.get(key, ()):
                cross = is_arabic(w) != is_arabic(form)
                typo = len(key) >= 3 and w[0] == form[0] and abs(len(w) - len(form)) <= 1
                if (cross and abs(len(w) - len(form)) <= 3) or typo:
                    found |= {w} | self.same.get(w, set())
        return found, bool(found)

    def forms(self, word: str) -> set[str]:
        return self.resolve(word)[0]


# One model of a family told from the next, in the spellings every trade uses for them.
_TIER_SPELLINGS = (
    ("pro", "برو"),
    ("max", "ماكس"),
    ("plus", "بلس", "بلاس"),
    ("ultra", "الترا"),
    ("mini", "ميني"),
    ("lite", "لايت"),
    ("air", "اير"),
    ("slim", "سليم"),
    ("fe",),
    ("se",),
)
_TIER = {word: group[0] for group in _TIER_SPELLINGS for word in group}
_TIERS = frozenset(_TIER)
# Words that start "what it is for" inside a name. ("مع" and "with" do not: "laptop with bag".)
_FOR = frozenset({"for", "ل", "لـ", "متوافق", "compatible"})


def _split_made_for(
    name_words: list[str], heads: set[str], known: Counter[str], early: set[str]
) -> tuple[list[str], list[str]]:
    """(what the row is, what it is made for). ``heads``: the leading type words of a source
    whose names start with the type; empty when that is not known."""
    for i, w in enumerate(name_words):
        # "لهاتف": "for" written onto the next word, when that word stands alone elsewhere.
        attached = w.startswith("ل") and not w.startswith("لل") and len(w) > 3 and w[1:] in known
        # Later in a name "ل..." is often a detail ("ضمان لسنتين"); there it counts only when
        # the word names products elsewhere (it stands at the start of other names).
        if attached and i > 6 and w[1:] not in early:
            attached = False
        if i and (w in _FOR or attached):
            rest = [x for x in name_words[i:] if x not in MADE_FOR]
            if attached and w not in _FOR:
                rest[0] = w[1:]
            return name_words[:i], rest
    for i, w in enumerate(name_words[1:], start=1):
        if w in heads and is_arabic(w) and name_words[0] in heads and w != name_words[0]:
            j = i + 1
            while j < len(name_words) and not is_arabic(name_words[j]):
                j += 1
            return name_words[:i] + name_words[j:], name_words[i:j]
    return name_words, []


def _categories(text: str) -> list[str]:
    """A store may put a product in several categories ("Electronics, Phones")."""
    found = (" ".join(read(part)[0]) for part in re.split(r"[,>/|]+", text or ""))
    return [c for c in dict.fromkeys(found) if c]


def _true_categories(rows: list[tuple[list[str], list[str]]]) -> dict[str, set[str]]:
    """Categories that name a kind of product or a brand -> the words their products share.
    ``rows``: (name words, categories) of each product. Shops also list a product under offers
    ("20% off", "12 months instalments", "99"): the names in such a list share no word that is
    rare elsewhere, so it says nothing about what the product is."""
    everywhere: Counter[str] = Counter()
    members: dict[str, list[set[str]]] = defaultdict(list)
    pairs: set[str] = set()
    for name_words, categories in rows:
        joined = _joined(name_words) - set(name_words)
        pairs |= joined
        words = set(name_words) | joined
        everywhere.update(words)
        for category in categories:
            members[category].append(words)
    true: dict[str, set[str]] = {}
    for category, names in members.items():
        own = set(category.split())
        if not any(w.isalpha() and len(w) > 1 for w in own):
            continue
        inside = Counter(w for words in names for w in words)
        most = len(rows) / len(names)  # how much more common than elsewhere a word can be
        if len(names) < 3 and most > 1:
            true[category] = set()  # too few products to judge: taken at its word
        for word, count in inside.items():
            if not word.isalpha() or len(word) < 2 or word in UNITS:
                continue
            if word in pairs and word not in own:
                continue  # two neighbours read as one word: only when the category says it
            share = count / len(names)
            lift = share * len(rows) / everywhere[word]
            shared = share >= 0.5 and lift >= max(1.2, min(7.0, 0.9 * most))
            if shared or (share >= 0.9 and lift >= max(1.2, min(5.0, 0.5 * most))):
                true.setdefault(category, set()).add(word)
    return true


def _joined(words: list[str]) -> set[str]:
    """Neighbouring words of one script as one word: "لاب توب" also answers "لابتوب"."""
    return {
        a + b
        for a, b in zip(words, words[1:], strict=False)
        if a.isalpha() and b.isalpha() and is_arabic(a) == is_arabic(b) and len(a + b) <= 12
    }


def _head(is_words: list[str]) -> str:
    if is_words and is_arabic(is_words[0]):
        return is_words[0]
    return next((w for w in reversed(is_words) if w.isalpha() and len(w) > 1), "")


_SEGMENT = re.compile(r"\s+\.\s+|[\n\r•;|]+")
_FITS = frozenset(
    {"compatible", "compatibility", "fits", "fit", "supports", "متوافق", "يناسب", "توافق", "يدعم"}
)
_LABEL = re.compile(r"((?:\S+\s+){0,2}\S+)\s*:(?!\S*//)")


def _learn_labels(texts: list[str]) -> Counter[str]:
    """How often each run of one to three words stands right before a colon in this source."""
    seen: Counter[str] = Counter()
    for text in texts:
        for match in _LABEL.finditer(text):
            words = match.group(1).split()
            for n in range(1, len(words) + 1):
                seen[" ".join(words[-n:])] += 1
    return seen


def _pairs(text: str, labels: Counter[str]) -> tuple[list[tuple[str, str]], str]:
    """("label", "value") pairs of a text, and what is left. A label is the longest run of
    words before a colon that the source uses as a label about as often as its last word, so
    pairs written on one line with nothing between them come apart."""
    found: list[tuple[int, int, str]] = []  # label start, value start, label
    for match in _LABEL.finditer(text):
        words = match.group(1).split()
        label = words[-1]
        for n in range(2, len(words) + 1):
            longer = " ".join(words[-n:])
            if labels[longer] >= max(2, 0.8 * labels[words[-1]]):
                label = longer
        found.append((match.end(1) - len(label), match.end(), label))
    pairs = [
        (label, text[value : found[i + 1][0] if i + 1 < len(found) else len(text)].strip())
        for i, (_start, value, label) in enumerate(found)
    ]
    return [(lb, v) for lb, v in pairs if v], text[: found[0][0]] if found else text


def _details(item: Item, labels: Counter[str]) -> tuple[str, str, str]:
    """(labelled values, what it is made for, free text) of a row's details and description."""
    values: list[str] = []
    fits: list[str] = []
    prose: list[str] = []
    for text, labelled_only in ((item.details, True), (item.prose, False)):
        for segment in _SEGMENT.split(text or ""):
            pairs, rest = _pairs(segment, labels)
            for label, value in pairs:
                if set(read(label)[0]) & (_FITS | MADE_FOR):
                    fits.append(value)
                else:  # the label is a word of the row too: "المقاس: L" answers "مقاس L"
                    values.append(f"{label} {value}")
            if rest.strip():
                (values if labelled_only else prose).append(rest)
    return " ".join(values), " ".join(fits), " ".join(prose)


def _given(text: str) -> list[str]:
    return [w for w in read(text)[0] if not w.isdigit()]


def learn(items: list[Item], same: Iterable[tuple[str, str]] = ()) -> Vocabulary:
    """``same``: pairs of one-word spellings of the same name, given from outside."""
    vocab = Vocabulary()
    same = list(same)
    vocab.words.update({w for pair in same for w in pair})
    parsed = []
    extra: list[tuple[list[str], list[str]]] = []
    labels = _learn_labels([f"{item.details}\n{item.prose}" for item in items])
    names = [read(item.name) for item in items]
    listed = [_categories(item.category) for item in items]
    true = _true_categories([(nw, cats) for (nw, _), cats in zip(names, listed, strict=True)])
    for item, (name_words, q), cats in zip(items, names, listed, strict=True):
        values, fits, prose = _details(item, labels)
        # A number in a category ("under 999") proves nothing about the product.
        core_words = [w for c in cats if c in true for w in c.split() if not w.isdigit()]
        core_words += read(item.brand)[0]
        prose = " ".join([prose, *(c for c in cats if c not in true)])
        value_words, q2 = read(values)
        # A bare number in a detail proves nothing about the model; with a unit it is a quantity.
        other_words = core_words + [w for w in value_words if not w.isdigit()]
        vocab.words.update(_given(f"{item.kind} {item.made_for}"))  # a question may say them
        extra.append((read(fits)[0], [w for w in read(prose)[0] if not w.isdigit()]))
        vocab.core.update([*name_words, *core_words])
        address_words = [
            w for w in read(item.address)[0] if w.isalpha() and len(w) > 1 and w not in UNITS
        ]
        parsed.append((item, name_words, other_words, address_words, q | q2))
        vocab.core.update(address_words)
        vocab.words.update(set(name_words) | set(other_words) | set(address_words))
        vocab.words.update({*extra[-1][0], *extra[-1][1]} | _joined(name_words))
    for w in vocab.words:
        if is_arabic(w):
            for form in stems(w) - {w}:
                vocab.by_stem.setdefault(form, set()).add(w)
    heads = {nw[0] for _, nw, *_ in parsed if nw and is_arabic(nw[0])}
    # Names start with the type ("فستان ميلارا") in some shops and with the brand ("ال جي
    # تكييف") in others. The first word is taken as the kind only where the source's own brand
    # values show that names do not start with the brand.
    branded = [set(read(item.brand)[0]) for item, *_ in parsed if item.brand]
    brand_words = set().union(*branded) if branded else set()
    type_first = len(branded) >= 0.2 * len(parsed) and len(heads & brand_words) <= 0.1 * len(heads)
    leading = heads  # every first word: good for learning spellings, whatever it names
    if not type_first:
        heads = set()

    # Arabic and Latin spellings of one thing: same sound, or always seen on the same rows.
    for w in vocab.words:
        plain = w not in MADE_FOR and w not in _FILLERS and w not in UNITS
        if len(w) >= 3 and not w.isdigit() and len(sound(w)) >= 2 and plain:
            vocab.by_sound.setdefault(sound(w), set()).add(w)
    pair: Counter[tuple[str, str]] = Counter()
    head_pair: Counter[tuple[str, str]] = Counter()
    seen_ar: Counter[str] = Counter()
    seen_head: Counter[str] = Counter()
    seen_la: Counter[str] = Counter()
    for _item, nw, _ow, aw, _q in parsed:
        latin = set(aw)
        for e in latin:
            seen_la[e] += 1
        arabic = {w for w in nw if is_arabic(w) and w not in MADE_FOR}
        for a in arabic:
            seen_ar[a] += 1
            for e in latin:
                pair[a, e] += 1
        if nw and nw[0] in leading:
            seen_head[nw[0]] += 1
            for e in latin:
                head_pair[nw[0], e] += 1

    def link(a: str, b: str) -> None:
        vocab.same.setdefault(a, set()).add(b)
        vocab.same.setdefault(b, set()).add(a)

    # An Arabic word and the Latin address words that always come with it; of those, only the
    # most specific ones (the rarest) are kept as another spelling of the same thing.
    def partners(seen: Counter[str], pairs: Counter[tuple[str, str]], names_kind: bool) -> None:
        by_word: dict[str, list[tuple[float, str]]] = defaultdict(list)
        for (a, e), n in pairs.items():
            if seen[a] >= 2 and n / seen[a] >= 0.95:
                by_word[a].append((n / seen_la[e], e))
        for a, found in by_word.items():
            top = max(score for score, _ in found)
            for score, e in found:
                if top < 0.3 and not sound(e).startswith(sound(a) or "-"):
                    continue
                # also a shortened name: "توبي" for "Tobyx"
                short = len(sound(a)) >= 2 and sound(e).startswith(sound(a))
                if score >= 0.9 * top or short:
                    link(a, e)
                if names_kind and score == top and a in heads:
                    vocab.kind_names.setdefault(e, set()).add(a)

    partners(seen_ar, pair, False)
    partners(seen_head, head_pair, True)
    for a, b in same:
        link(a, b)
    for spellings in _TIER_SPELLINGS:
        if vocab.words.keys() & set(spellings):
            vocab.words.update(spellings)
            for a, b in combinations(spellings, 2):
                link(a, b)
    # One long word written with and without a long vowel ("تلفزيون", "تليفزيون").
    for w in [w for w in vocab.core if len(w) >= 7 and is_arabic(w)]:
        for i in range(1, len(w) - 1):
            shorter = w[:i] + w[i + 1 :]
            if w[i] in "اوي" and shorter in vocab.core:
                link(w, shorter)
    # The same name in two scripts ("زورفان", "Zorvan"): same sound, and seen on the same rows
    # (or the source gives no address to check against).
    for key, group in vocab.by_sound.items():
        if len(key) < 3:
            continue
        for a in (w for w in group if is_arabic(w)):
            for e in (w for w in group if not is_arabic(w)):
                if not seen_la[e] or pair[a, e] >= 0.95 * seen_ar[a]:
                    link(a, e)
                    if a in heads:
                        vocab.kind_names.setdefault(e, set()).add(a)

    # Kind of each row: its own leading word, else the kind its category or its words point to.
    by_category: dict[str, Counter[str]] = defaultdict(Counter)
    for item, nw, *_ in parsed:
        if nw and nw[0] in heads and item.category:
            by_category[normalize(item.category)][nw[0]] += 1
    early = {w for _, nw, *_ in parsed for w in nw[:3]}
    in_category: Counter[str] = Counter()
    for cats in listed:
        in_category.update(set(cats))
    kinds_of_category = {
        c for c in true if not all(vocab.forms(w) & brand_words for w in c.split())
    }
    given_kinds = {w for item in items for w in _given(item.kind)}
    if given_kinds:  # a model said what the products are: a name it never used is a brand
        kinds_of_category = {
            c for c in kinds_of_category if set().union(*map(stems, c.split())) & given_kinds
        }
    vocab.brand_categories = true.keys() - kinds_of_category
    vocab.type_words = heads.union(*(true[c] for c in kinds_of_category)) - brand_words
    for (item, nw, ow, aw, q), (fits_words, prose_words), all_cats in zip(
        parsed, extra, listed, strict=True
    ):
        cats = [c for c in all_cats if c in true]
        is_words, for_words = _split_made_for(nw, heads, vocab.words, early)
        for_words = for_words + fits_words
        given_for = frozenset(_given(item.made_for))
        kind = ""
        if nw and nw[0] in heads:
            kind = nw[0]
        else:
            votes = by_category.get(normalize(item.category))
            top, share = votes.most_common(1)[0] if votes else ("", 0)
            if votes and share >= 0.9 * sum(votes.values()):
                kind = top  # the store's own category holds one kind
            for w in reversed(is_words):
                linked = vocab.kind_names.get(w, set())
                if linked and not kind:
                    kind = sorted(linked)[0]
            if not kind and votes and share >= 0.6 * sum(votes.values()):
                kind = top
        # The address names the whole thing, also what an accessory is for: those of its words
        # that say what it is for ("iphone" beside "لهاتف ايفون") are not the row's own.
        goes_with = _of_the_other(aw, for_words, vocab) if for_words else set()
        for_words = for_words + sorted(goes_with - set(for_words))
        own = set(is_words) | set(ow) | (set(aw) - goes_with)
        # A name written as two words ("لاب توب") also answers its one-word spelling.
        own |= _joined(is_words)
        vocab.facts.append(
            Facts(
                item=item,
                name_words=nw,
                words=frozenset(own),
                made_for=frozenset(for_words),
                quantities=frozenset(q),
                kind=kind,
                accessory=bool(for_words),
                head=_head(is_words),
                address_words=tuple(read(item.address)[0]),
                prose=frozenset(prose_words),
                category=min(
                    (c for c in cats if c in kinds_of_category),
                    key=lambda c: (in_category[c], c),
                    default="",
                ),
                categories=frozenset(cats),
                named_by=frozenset(_given(item.kind)) - given_for,
                given_for=given_for,
            )
        )
        if kind:
            vocab.kinds.add(kind)
    named: Counter[str] = Counter()
    said: dict[str, Counter[str]] = defaultdict(Counter)
    for facts in vocab.facts:
        if facts.kind and facts.name_words and facts.name_words[0] == facts.kind:
            named[facts.kind] += 1
            said[facts.kind].update({w for w in facts.name_words if is_arabic(w)})
    for kind, counts in said.items():
        if named[kind] >= 2:
            vocab.describes[kind] = {w for w, n in counts.items() if n == named[kind]}
    without_extra: set[tuple[str, ...]] = set()
    extra_word: dict[tuple[str, ...], set[str]] = defaultdict(set)
    for facts in vocab.facts:
        tokens = list(facts.address_words) or facts.name_words
        for k in range(2, len(tokens)):
            if tokens[k - 1].isdigit():
                if tokens[k][:1].isdigit():
                    without_extra.add(tuple(tokens[:k]))
                elif tokens[k].isalpha() and len(tokens[k]) > 1 and tokens[k] not in UNITS:
                    extra_word[tuple(tokens[:k])].add(tokens[k])
    # Tier words used the same way in every trade, plus the ones this source shows.
    vocab.qualifiers |= _TIERS
    for prefix, words in extra_word.items():
        if prefix in without_extra:
            vocab.qualifiers |= words
    for i, facts in enumerate(vocab.facts):
        for w in facts.words | facts.made_for:
            vocab.index.setdefault(w, set()).add(i)
        for w in facts.prose:
            vocab.in_prose.setdefault(w, set()).add(i)
        for w in facts.named_by:
            vocab.given.setdefault(w, set()).add(i)
        for quantity in facts.quantities:
            vocab.by_quantity.setdefault(quantity, set()).add(i)
        vocab.of_kind.setdefault(facts.kind, set()).add(i)
        for category in facts.categories:
            vocab.of_category.setdefault(category, set()).add(i)
        # A kind written as two words ("لاب توب") is the same kind as its one-word spelling.
        for joined in _joined(facts.name_words[:2]) & vocab.kinds:
            vocab.of_kind.setdefault(joined, set()).add(i)
    # A word a model used for what products are counts as a type word when most products that
    # state it were given it ("charger"); a brand that slipped into one label does not.
    for w, rows in vocab.given.items():
        if 2 * len(rows) >= len(vocab.index.get(w, ())):
            vocab.given_types.add(w)
    if vocab.given_types:  # surer than the shared words of a category, which can be a brand
        vocab.type_words = heads | vocab.given_types
    return vocab


@dataclass
class Question:
    words: list[str] = field(default_factory=list)  # content words, in order
    unknown: list[str] = field(default_factory=list)  # words this source never says
    guessed: list[str] = field(default_factory=list)  # matched to a name only by its sound
    quantities: set[Quantity] = field(default_factory=set)
    max_price: float | None = None
    excluded: list[str] = field(default_factory=list)
    kind_words: set[str] = field(default_factory=set)


@dataclass
class Similar:
    key: str
    differs: str


@dataclass
class Answer:
    case: str  # found | ask | not_available | not_found | none
    exact: list[str] = field(default_factory=list)
    similar: list[Similar] = field(default_factory=list)
    # Rows that prove every word the source knows, while the question has a word it does not.
    unconfirmed: list[str] = field(default_factory=list)
    question: Question | None = None


_FRANCO = re.compile(r"\b([a-z]*)([2357])([a-z]{3,})\b")
_THOUSAND = frozenset({"k", "الف", "الاف", "thousand"})


def understand(vocab: Vocabulary, text: str) -> Question:
    from app.runtime.language import to_arabic

    text = text.lower()

    def franco(match: re.Match[str]) -> str:
        """ "3asal" -> "asal": in Arabic typed with Latin letters a digit is a throat sound,
        which the sound key drops anyway. A model code the shop writes ("v2com") and a unit
        ("7kg") are left alone."""
        before, _digit, after = match.groups()
        written = all(vocab.forms(part) for part in (before, after) if part)
        return match.group(0) if after in UNITS or written else before + after

    words, quantities = read(_FRANCO.sub(franco, text))
    q = Question(quantities=set(quantities))
    used_numbers = {
        i
        for i, w in enumerate(words)
        if w[0].isdigit() and i + 1 < len(words) and (words[i + 1] in UNITS or words[i + 1] in _RAM)
    }

    def everyday(word: str) -> bool:
        return word in MADE_FOR or any(f in _FILLERS or f in _CHAT for f in stems(word))

    skip: set[int] = set()
    for i, w in enumerate(words):
        if w in _BUDGET:
            for j in range(i + 1, min(i + 4, len(words))):
                if words[j][0].isdigit() and j not in used_numbers:
                    q.max_price = float(words[j])
                    if j + 1 < len(words) and words[j + 1] in _THOUSAND:
                        q.max_price *= 1000
                        skip.add(j + 1)
                    skip |= set(range(i, j + 1))
                    break
        elif w in _NEGATION and w not in vocab.core:
            # "not", then any everyday words ("مش عايز", "not from the"), then what is refused.
            j = i + 1
            while j < len(words) and everyday(words[j]) and not vocab.forms(words[j]):
                j += 1
            if j < len(words):
                q.excluded.append(words[j])
                # A name in two words whose first is two letters ("ال جي", "تي بي").
                if len(words[j]) <= 2 and j + 1 < len(words) and vocab.forms(words[j + 1]):
                    j += 1
                    q.excluded[-1] = words[j]
                skip |= set(range(i, j + 1))
    i = -1
    while i + 1 < len(words):
        i += 1
        w = words[i]
        after_number = i > 0 and words[i - 1][:1].isdigit()
        if (
            i in skip
            or w in _MONEY
            or w in MADE_FOR
            or ((w in UNITS or w in _RAM) and after_number)
        ):
            continue
        if i in used_numbers or (len(w) == 1 and is_arabic(w)):
            continue
        # "V80 FE" where the shop sells one; "iphone 15 fe cairo" is Arabic for "in".
        tier = after_number and w in _TIER and vocab.side_by_side(words[i - 1], w)
        if not tier and any(form in _FILLERS for form in stems(w)):
            continue
        forms, guessed = vocab.resolve(w)
        if any(form in _CHAT for form in stems(w)) and (not forms or guessed):
            continue  # an everyday word, unless this shop uses it for its products
        if not forms and q.words and w in SPOKEN_ARABIC_LETTERS:
            w = SPOKEN_ARABIC_LETTERS[w]  # a letter of a model name, said aloud
            forms, guessed = vocab.resolve(w)
        if not forms and not is_arabic(w) and w.isalpha() and len(w) >= 3:
            spelled = normalize(to_arabic(w))  # Arabic typed in Latin letters
            if vocab.forms(spelled):
                w = spelled
                forms, guessed = vocab.resolve(spelled)
        if not forms and i + 1 < len(words) and is_arabic(w) and is_arabic(words[i + 1]):
            joined, joined_guess = vocab.resolve(w + words[i + 1])  # one name in two words
            if joined and not vocab.forms(words[i + 1]):
                w, forms, guessed = w + words[i + 1], joined, joined_guess
                i += 1
        if not forms:
            if not w.startswith("لل"):
                q.unknown.append(w)  # wherever it stands: nothing is exact with it
            continue
        if w.startswith("لل") and not any(not is_arabic(f) for f in forms):
            continue  # a purpose ("for games"), not a condition
        if guessed:
            q.guessed.append(w)
        q.words.append(w)
        q.kind_words |= vocab.kinds_of(w)
    return q


def _unmet_rest(facts: Facts, q: Question) -> list[str]:
    """Quantity and price conditions this row does not prove."""
    missing: list[str] = []
    for v, u in q.quantities:
        if (v, u) in facts.quantities:
            continue
        bare = f"{v:g}" in facts.words and not any(unit == u for _, unit in facts.quantities)
        if not bare:
            missing.append(f"{v:g} {u}")
    price = facts.item.price  # a row with no stored price is handled as "not confirmed"
    if q.max_price is not None and price is not None and price > q.max_price:
        missing.append("price")
    return missing


def _run_next(facts: Facts, wanted: list[set[str]]) -> tuple[str, str, str] | None:
    """The two words after the question's words where they stand together in the name."""
    if len(wanted) < 2:
        return None
    name = list(facts.address_words) or facts.name_words
    last = -1
    for forms in wanted:
        hit = next((i for i, w in enumerate(name) if w in forms), None)
        if hit is None:
            return None
        last = max(last, hit)
    after = name[last + 1 : last + 3] + ["", ""]
    return after[0], after[1], name[last]


def _of_the_other(address: list[str], for_words: list[str], vocab: Vocabulary) -> set[str]:
    """The words of an accessory's address that name the product it is for."""
    other = set(for_words) | _joined(for_words)
    spelled = other.union(*(vocab.same.get(w, set()) for w in other))
    sounds = {sound(w) for w in other if len(sound(w)) >= 2}
    after_for = set(address[address.index("for") + 1 :]) if "for" in address else set()
    return {
        w for w in address if w in spelled or w in _TIERS or sound(w) in sounds or w in after_for
    }


def _tier(word: str) -> str:
    """The tier a word names, also with one letter too many at its end ("برور")."""
    return _TIER.get(word) or (_TIER.get(word[:-1], "") if len(word) >= 4 else "")


def _other_tier(facts: Facts, numbers: list[str], asked: set[str]) -> bool:
    """Whether the row is another model of the asked family: the asked model number stands in
    it only with a tier word the question does not say ("15 Pro" for "15"). A row that also
    lists the plain model ("15 / 15 Pro") is not."""
    said = {_tier(w) for w in asked}
    for words in (facts.name_words, list(facts.address_words)):
        if not any(n in words for n in numbers):
            continue  # the name decides; the address only when the name has no number
        for number in numbers:
            plain, tiered = False, False
            spots = [i for i, w in enumerate(words) if w == number]
            # The number of the model follows its name, or another model in a list; the same
            # number inside a product code does not count.
            named = [
                i
                for i in spots
                if i
                and (words[i - 1] in asked or words[i - 1][:1].isdigit() or _tier(words[i - 1]))
            ]
            for i in named or spots:
                run = takewhile(bool, map(_tier, words[i + 1 :]))
                # "Slim" is often the only version sold, or describes the cover itself.
                other = set(run) - said - {"slim"}
                plain, tiered = plain or not other, tiered or bool(other)
            if tiered and not plain:
                return True
        return False
    return False


def _different_things(rows: list[Facts], vocab: Vocabulary) -> bool:
    """Whether these rows are more than one kind of product."""
    said = [f.named_by for f in rows if f.named_by]
    if len(said) == len(rows):  # a model said what each is: most of them share a word, or not
        counts = Counter(w for words in said for w in words)
        return max(counts.values()) < 0.8 * len(rows)
    listed = [c for f in rows if (c := f.categories - vocab.brand_categories)]
    return bool(listed) and not frozenset.intersection(*listed)


NEAR_LIMIT = 200  # rows looked at for "similar" when nothing proves every condition


def _with_history(vocab: Vocabulary, q: Question, history: tuple[str, ...]) -> Question:
    """A follow-up ("and the 1000 g one?") names no product: it keeps the last one talked
    about and changes only what it says itself."""
    said_something = q.words or q.quantities or q.max_price is not None or q.excluded
    if q.kind_words or not history or len(q.words) > 2 or not said_something:
        return q
    before = understand(vocab, history[-1])
    if not before.words:
        return q
    units = {u for _, u in q.quantities}
    # A new word takes the place of an old one that no row states together with it
    # ("the white one" after "black", "2026" after "2025").
    said = [vocab.rows_proving(vocab.forms(w)) for w in q.words]
    kept = [
        w
        for w in before.words
        if vocab.kinds_of(w) or all(vocab.rows_proving(vocab.forms(w)) & rows for rows in said)
    ]
    return Question(
        words=kept + [w for w in q.words if w not in kept],
        unknown=q.unknown,
        guessed=before.guessed + q.guessed,
        quantities={x for x in before.quantities if x[1] not in units} | q.quantities,
        max_price=q.max_price if q.max_price is not None else before.max_price,
        excluded=q.excluded or before.excluded,
        kind_words=before.kind_words,
    )


def search(
    vocab: Vocabulary,
    text: str,
    *,
    limit: int = 5,
    history: tuple[str, ...] = (),
    only: set[int] | None = None,
) -> Answer:
    """``only``: row numbers (positions in ``vocab.facts``) a filter already allows."""
    q = _with_history(vocab, understand(vocab, text), history)
    if not q.words and not q.quantities and q.max_price is None:
        return Answer("none", question=q)
    if q.words and len(q.guessed) == len(q.words) and not q.quantities:
        return Answer("none", question=q)  # every word is a guess by sound: nothing to offer
    forms = {w: vocab.forms(w) for w in q.words}
    proving = {w: vocab.rows_proving(f) for w, f in forms.items()}
    allowed: set[int] | None = None
    categories = {} if q.kind_words else vocab.categories_named(q.words)
    if q.kind_words:
        allowed = set().union(*(vocab.of_kind.get(k, set()) for k in q.kind_words))
    banned: set[int] = set()
    for w in q.excluded:
        banned |= vocab.rows_proving(vocab.forms(w))
    asked = set().union(*forms.values()) if forms else set()
    in_named: set[int] = set()  # rows of the category the question names ("laptop")
    if categories:
        groups = [vocab.of_category[c] for c in categories]
        in_named = set.intersection(*groups) or set().union(*groups)
    category_words = {f for said in categories.values() for w in said for f in forms[w] | {w}}

    in_two = [(a + b, forms[a] | forms[b]) for a, b in zip(q.words, q.words[1:], strict=False)]

    def is_asked_kind(i: int) -> bool:
        """False when the question names a kind of product and nothing shows the row is one:
        it is outside the named category, or a model said it only goes with that product. A
        row whose own type word is in the question ("charger") is what is asked for."""
        facts = vocab.facts[i]
        own = asked & (facts.named_by | facts.words & vocab.type_words)
        if facts.given_for:
            # "لاب توب" in the question is the "لابتوب" the row is said to go with.
            halves = [f for joined, f in in_two if stems(joined) & facts.given_for]
            goes_with = set().union(*halves)
            if all(stems(w) & facts.given_for or w in goes_with for w in own):
                return False
        return not in_named or i in in_named or bool(own - category_words)

    def open_to(i: int) -> bool:
        facts = vocab.facts[i]
        if i in banned or (allowed is not None and i not in allowed):
            return False
        if only is not None and i not in only:
            return False
        # An accessory answers only a question that names what it is ("cover", "جراب").
        if not facts.accessory or q.kind_words:
            return True
        # Something made for another product answers only a question that says what it is
        # itself: one of the question's words (not a number) stands in its own part.
        # (A "for" word does not count, also when a detail label repeats it: "لايفون: ازرق".)
        own = {
            w
            for w in asked & (facts.words | facts.named_by)
            if w not in facts.made_for and not (_bare(w) - {w}) & facts.made_for
        }
        return any(not w.isdigit() and w not in _TIERS for w in own)

    if proving:
        candidates = set.intersection(*proving.values())
    else:  # only a quantity or a budget: every row is a candidate
        candidates = set(range(len(vocab.facts))) if allowed is None else set(allowed)
    # Only rows that state a asked quantity (or its bare number) can prove it: the rest are
    # not looked at one by one.
    able = candidates
    for value, unit in q.quantities:
        stating = vocab.by_quantity.get((value, unit), set())
        able = able & (stating | vocab.index.get(f"{value:g}", set()))
    proved = [i for i in sorted(able) if open_to(i) and not _unmet_rest(vocab.facts[i], q)]
    passed = [vocab.facts[i] for i in proved if is_asked_kind(i)]
    # A row that proves every word but is not the kind the question names is offered as not
    # confirmed. So is a row that meets the question only through the kind a model gave it:
    # what a model said is never proof.
    demoted = [vocab.facts[i] for i in proved if not is_asked_kind(i)]
    if proving and vocab.given:
        by_kind = [
            rows | set().union(*(vocab.given.get(form, set()) for form in forms[w]))
            for w, rows in proving.items()
        ]
        for i in sorted(set.intersection(*by_kind) - candidates):
            if open_to(i) and not _unmet_rest(vocab.facts[i], q):
                demoted.append(vocab.facts[i])
    maybe = [f.item.key for f in demoted]
    variants: list[Facts] = []
    if passed:
        wanted = [f for w, f in forms.items() if not vocab.kinds_of(w)]
        wanted = [f for f in wanted if any(not is_arabic(x) for x in f)]
        nexts = {id(f): _run_next(f, wanted) for f in passed}
        from_address = all(f.item.address for f in passed)
        firsts = {n[0] for n in nexts.values() if n}
        qualifiers: set[str] = set()
        grew = True
        while grew:  # "pro" before a plain start, then "max" before "pro", ...
            grew = False
            for n in nexts.values():
                if n and n[0].isalpha() and n[0] not in UNITS and n[0] not in qualifiers:
                    # "Nova 17" + "pro" + "512": an extra word between the model number
                    # and the specs, also when the plain model is not sold.
                    starts_spec = (
                        from_address
                        and n[0] in vocab.qualifiers
                        and n[2].isdigit()
                        and n[1][:1].isdigit()
                    )
                    if starts_spec or n[1] in firsts - {n[0]} or n[1] in qualifiers:
                        qualifiers.add(n[0])
                        grew = True

        def is_plain(facts: Facts) -> bool:
            n = nexts[id(facts)]
            return n is None or n[0] not in qualifiers

        variants = [f for f in passed if not is_plain(f)]
        passed = [f for f in passed if is_plain(f)]
        numbers = [w for w in q.words if w.isdigit()]
        if numbers:
            variants += [f for f in passed if _other_tier(f, numbers, asked)]
            passed = [f for f in passed if not _other_tier(f, numbers, asked)]
    similar = [Similar(f.item.key, "other model") for f in variants[:limit]]

    # Rows whose own name says the question's words first (not only their category), then the
    # plainest name.
    def in_name(facts: Facts) -> int:
        own = set(facts.name_words) | _joined(facts.name_words) | set(facts.address_words)
        return sum(1 for form in forms.values() if form & own)

    passed.sort(key=lambda f: (-in_name(f), len(f.name_words)))
    keys = [f.item.key for f in passed]
    unsure = q.unknown + q.guessed
    if q.max_price is not None and any(f.item.price is None for f in passed):
        unsure = [*unsure, "price"]  # a row with no stored price: the budget is not proved
    if variants and not passed and not unsure:
        # The plain model is not sold; its other models are offered and the customer chooses.
        return Answer("ask", [], similar, [], q)
    if passed and not unsure:
        named_kind = (
            q.kind_words or categories or any(f & vocab.given_types for f in forms.values())
        )
        if not named_kind and _different_things(passed + variants, vocab):
            # The question names no kind and fits different things (a phone and its cover):
            # nothing is called exact, the customer is asked. One of each comes first.
            by_thing: dict[object, list[Facts]] = defaultdict(list)
            for f in passed + variants:
                by_thing[f.category or f.named_by].append(f)
            mixed = [f for layer in zip_longest(*by_thing.values()) for f in layer if f]
            offered = [
                Similar(f.item.key, f"category: {f.category or ' '.join(sorted(f.named_by))}")
                for f in mixed[:limit]
            ]
            return Answer("ask", [], offered, maybe, q)
        kinds = {f.kind for f in passed}
        case = "ask" if (len(kinds) > 1 and not q.kind_words) else "found"
        return Answer(case, keys, similar, maybe, q)
    if unsure or maybe:
        # A word this shop never says, a name matched only by its sound, or a row known only
        # by what a model said: nothing is called exact and nothing is called missing.
        return Answer("not_found", [], similar[:limit], keys + maybe, q)
    # Nothing proves everything: the nearest rows, each with what it does not prove.
    hits: Counter[int] = Counter()
    for rows in proving.values():
        hits.update(rows)
    total = len(q.words) + len(q.quantities)
    near: list[tuple[int, Facts, list[str]]] = []
    for i, count in hits.most_common(NEAR_LIMIT):
        if len(q.words) - count > 2 or not open_to(i) or not is_asked_kind(i):
            continue
        facts = vocab.facts[i]
        missing = [w for w in q.words if i not in proving[w]] + _unmet_rest(facts, q)
        if 0 < len(missing) <= 2 and len(missing) < total:
            near.append((len(missing), facts, missing))
    if not proving:
        for i in sorted(candidates)[:NEAR_LIMIT]:
            if open_to(i):
                missing = _unmet_rest(vocab.facts[i], q)
                if 0 < len(missing) < max(total, 2):
                    near.append((len(missing), vocab.facts[i], missing))
    near.sort(key=lambda x: x[0])
    similar += [Similar(f.item.key, ", ".join(m)) for _, f, m in near[:limit]]
    if any(not f & vocab.core for f in forms.values()):
        # A word no name, category or brand of this shop uses (only a description does):
        # the shop may write the product another way, so nothing is called missing.
        return Answer("not_found", [], similar[:limit], [], q)
    return Answer("not_available" if similar else "none", [], similar[:limit], [], q)
