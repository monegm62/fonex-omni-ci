"""Which amounts of money a reply may name (Phase 11 C0.6, review finding B62).

A reply that names a product's price must name the price the store gave. Everything else a good
answer says about money ("two cost 1000, delivery is 50, 1050 in all") has to be explained by
something, each in its own way:

- a price of a product that was looked up;
- a few of them, when the same part of the sentence says how many;
- an amount the company itself wrote (its instructions, documents or tools), when the reply uses it
  for the same thing: both name the delivery, and neither part names a product;
- a budget the customer named, when the reply speaks of a budget;
- a total of amounts that are explained.

Anything else is refused, and a person takes over: a wrong price costs more than a wait.
"""

import re
from collections.abc import Iterable, Sequence
from itertools import combinations

from app.kb.columns import number
from app.kb.text import normalize

_MONEY = r"EGP|SAR|AED|USD|\$|ج\.م|جنيه|ريال|درهم"
AMOUNT = re.compile(
    rf"(?:(?P<pre>{_MONEY})\s*(?P<num1>\d[\d,]*(?:\.\d{{1,2}})?))"
    rf"|(?:(?P<num2>\d[\d,]*(?:\.\d{{1,2}})?)\s*(?P<post>{_MONEY}))",
    re.IGNORECASE,
)
_ANY_NUMBER = re.compile(r"\d[\d,]*(?:\.\d{1,2})?")
# A point or comma between digits belongs to the number.
_CLAUSE_END = re.compile(r"[!?؟\n;؛]|[.,،](?!\d)")
_WORDS = re.compile(r"[^\W\d_]+")
# One word for what is said in two languages, or with an Arabic prefix.
_SAME = {
    "delivery": ("deliver", "shipping", "توصيل", "شحن", "دليفري"),
    "tax": ("taxes", "vat", "ضريبه", "ضرايب"),
    "fee": ("fees", "charge", "charges", "رسوم", "مصاريف"),
    "installation": ("install", "تركيب"),
    "deposit": ("عربون", "مقدم"),
    "installment": ("installments", "instalment", "قسط", "تقسيط", "اقساط"),
    "discount": ("خصم",),
    "minimum": ("ادني",),
}
_CANON = {other: word for word, others in _SAME.items() for other in others}
_PREFIXES = ("وال", "بال", "فال", "كال", "لل", "و", "ب", "ل")
# Words that say nothing about what an amount is for.
_EMPTY = frozenset(
    normalize(
        "egp sar aed usd price prices cost costs pound pounds only this that with from your have "
        "will about just "
        "each every item items piece pieces product products order orders more than less over "
        "under above below them they which when here there also "
        "سعر سعره سعرها اسعار بسعر جنيه جنيها ريال درهم تكلف يكلف تكلفه ثمن فقط هذا هذه علي الي "
        "حضرتك عندنا متاح متوفر منتج منتجات قطعه طلب طلبات اكثر اقل فوق تحت"
    ).split()
)
_QUANTITY = {
    **dict.fromkeys(("two", "both", "pair", "couple", "اتنين", "اثنين", "قطعتين", "حبتين"), 2),
    **dict.fromkeys(("three", "تلاته", "ثلاثه", "تلات", "ثلاث"), 3),
    **dict.fromkeys(("four", "اربعه", "اربع"), 4),
    **dict.fromkeys(("five", "خمسه", "خمس"), 5),
}
# "2 years" and "2 GB" are not two pieces.
_COUNT = re.compile(
    r"(?<![\d.,])(\d{1,2})(?![\d.,]*\d)\s*(?!\s*(?:%|gb|tb|mb|kg|cm|mm|ml|inch|year|month|week|day|hour"
    r"|minute|watt|egp|sar|aed|usd|\$|سنه|سنوات|سنين|شهر|شهور|يوم|ايام|ساعه|ساعات|اسبوع|جيجا|بوصه"
    r"|لتر|كيلو|سم|وات|جنيه|ريال|درهم|ج\.م))(?![a-z])"
)
_TOTAL = frozenset(
    ("total", "altogether", "sum", "including", "included", "plus", "اجمالي", "مجموع", "شامل",
     "حساب", "كله")
)  # fmt: skip
_BUDGET = frozenset(("budget", "ميزانيه", "ميزانيتك", "معاك", "حدود"))
MAX_PARTS = 8


def _word(word: str) -> str:
    for prefix in _PREFIXES:
        rest = word[len(prefix) :]
        if word.startswith(prefix) and (rest in _CANON or rest in _TOTAL or rest in _BUDGET):
            word = rest
            break
    return _CANON.get(word, word)


def _words(text: str) -> set[str]:
    return {_word(w) for w in _WORDS.findall(normalize(text))}


def _telling(text: str) -> set[str]:
    """The words that say what an amount is for."""
    return {w for w in _words(text) if len(w) >= 3 and w not in _EMPTY and w not in _CANON}


def _clauses(text: str) -> list[tuple[int, str]]:
    """(where it starts, clause)."""
    out, start = [], 0
    for end in _CLAUSE_END.finditer(text):
        out.append((start, text[start : end.start()]))
        start = end.end()
    return [*out, (start, text[start:])]


def _counts(text: str) -> set[int]:
    plain = normalize(text)
    said = {int(m.group(1)) for m in _COUNT.finditer(plain)}
    said |= {_QUANTITY[w] for w in _WORDS.findall(plain) if w in _QUANTITY}
    return {n for n in said if 2 <= n <= 99}


def _close(value: float, allowed: Iterable[float]) -> bool:
    return any(abs(value - a) < 0.01 for a in allowed)


def amounts_explained(
    reply: str,
    prices: set[float],
    product_names: Sequence[str],
    *,
    company: Iterable[str] = (),
    customer: str = "",
) -> bool:
    """Whether every amount of money in ``reply`` is explained. ``prices`` are those of the
    products that were looked up; ``company`` is what the company wrote."""
    named = {w for name in product_names for w in _telling(name)}
    written: list[tuple[float, set[str]]] = []
    for text in company:
        for _start, clause in _clauses(text):
            about = _telling(clause) - named
            if about and not _telling(clause) & named:
                found = (number(m.group()) for m in _ANY_NUMBER.finditer(clause))
                written += [(value, about) for value in found if value]
    # A fee counts in a total only when the reply names it.
    said = _telling(reply or "") & set(_SAME)
    fees = {value for value, about in written if about & said}
    budgets = {number(m.group()) or 0.0 for m in _ANY_NUMBER.finditer(customer)}
    wanted = _counts(customer)

    explained: list[float] = []
    totals: list[float] = []
    for _start, clause in _clauses(reply or ""):
        words, telling = _words(clause), _telling(clause)
        for match in AMOUNT.finditer(clause):
            value = number((match.group("num1") or match.group("num2") or "").replace(",", ""))
            if value is None or value <= 0:
                continue
            many = {price * count for price in prices for count in _counts(clause)}
            same_thing = not telling & named and any(
                abs(value - amount) < 0.01 and about & telling for amount, about in written
            )
            budget = bool(words & _BUDGET) and _close(value, budgets)
            if _close(value, prices) or _close(value, many) or same_thing or budget:
                explained.append(value)
            elif words & _TOTAL:
                totals.append(value)
            else:
                return False
    parts = explained[:MAX_PARTS]
    sums = {
        sum(some) for size in range(2, len(parts) + 1) for some in combinations(parts, size)
    } | {
        price * count + fee
        for price in prices
        for count in {1, *wanted, *_counts(reply or "")}
        for fee in {0.0, *fees}
        if count > 1 or fee
    }
    return all(_close(value, sums) for value in totals)
