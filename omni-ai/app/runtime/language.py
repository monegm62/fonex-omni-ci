"""The script a customer writes in, and Franco-Arabic (Phase 7 S7, owner ideas 7 + 8).

``detect`` returns a BCP 47 tag: ``ar`` (Arabic script), ``ar-Latn`` (Franco-Arabic: Arabic in
Latin letters, with digits for ع ح ء خ ق), ``en`` (any other Latin text), ``und`` (no
letters); ``-EG`` is added when Egyptian Arabic words show. It is a heuristic with no network:
letter counts, digit-in-word patterns and short word lists.

``to_arabic`` spells a Franco word in Arabic letters so a Knowledge Base search finds the
Arabic text (``app.kb.text.query_terms``); ``reply_rule`` is the fixed sentence that tells the
model to answer in the customer's script (it never contains customer text).
"""

import re

from app.kb.text import normalize

_WORD = re.compile(r"[^\W_]+", re.UNICODE)
_ARABIC = re.compile(r"[\u0600-\u06ff]")
_LATIN = re.compile(r"[a-zA-Z]")
# A digit standing for an Arabic sound inside a word: 3ayez, t2oly, embare7, 7aga.
_FRANCO_DIGIT = re.compile(r"^(?:[2-9][a-z]+|[a-z]+[2-9][a-z]+|[a-z]{3,}[2-9])$")
_FRANCO_DIGITS = frozenset("235789")

# Common Franco-Arabic words without digits.
_FRANCO_WORDS = frozenset(
    [
        "el",
        "ana",
        "enta",
        "enty",
        "ezay",
        "ezzay",
        "fein",
        "fen",
        "feen",
        "bkam",
        "bekam",
        "kam",
        "msh",
        "mesh",
        "mish",
        "keda",
        "kda",
        "aho",
        "eh",
        "leh",
        "momken",
        "mawgood",
        "mawgoud",
        "shasha",
        "rakamy",
        "rakami",
        "law",
        "lw",
        "bas",
        "tamam",
        "aywa",
        "ayez",
        "ayza",
        "awez",
        "awza",
        "mafeesh",
        "mafish",
        "fe",
        "fi",
        "ya",
        "ely",
        "elly",
        "dah",
        "deh",
        "di",
        "da",
        "enaharda",
        "bokra",
        "emta",
        "3ayez",
        "3ayza",
        "3awez",
        "3andak",
        "3andoko",
        "el8y",
    ]
)
# Words that mark Egyptian Arabic, in Latin letters and in (normalised) Arabic script.
_EGYPTIAN_LATIN = frozenset(
    [
        "3ayez",
        "3ayza",
        "3awez",
        "ayez",
        "ayza",
        "awez",
        "awza",
        "mawgood",
        "mawgoud",
        "ezay",
        "ezzay",
        "fein",
        "feen",
        "fen",
        "bkam",
        "bekam",
        "msh",
        "mesh",
        "mish",
        "keda",
        "kda",
        "delwa2ty",
        "dlw2ty",
        "3andoko",
        "3andak",
        "mafeesh",
        "mafish",
        "el8y",
        "t2oly",
        "t2ole",
        "embare7",
        "aywa",
        "la2",
        "ma3rafsh",
        "3aref",
        "ely",
        "elly",
        "dah",
        "deh",
        "enaharda",
    ]
)
_EGYPTIAN_ARABIC = frozenset(
    normalize(w)
    for w in [
        "عايز",
        "عاوز",
        "عايزه",
        "بكام",
        "فين",
        "ازاي",
        "إزاي",
        "ايه",
        "إيه",
        "مش",
        "كده",
        "دلوقتي",
        "ده",
        "دي",
        "عشان",
        "ابعتلي",
        "أكلم",
        "اكلم",
        "معرفش",
        "فيه",
        "تاني",
        "أيوه",
        "ايوه",
        "هفكر",
        "أوردر",
        "اوردر",
        "الأوردر",
        "موبايلي",
    ]
)

_DIGRAPHS = (
    ("sh", "ش"),
    ("kh", "خ"),
    ("gh", "غ"),
    ("th", "ث"),
    ("oo", "و"),
    ("ou", "و"),
    ("ee", "ي"),
)
_LETTERS = {
    "b": "ب",
    "t": "ت",
    "g": "ج",
    "j": "ج",
    "h": "ه",
    "d": "د",
    "r": "ر",
    "z": "ز",
    "s": "س",
    "f": "ف",
    "q": "ق",
    "k": "ك",
    "l": "ل",
    "m": "م",
    "n": "ن",
    "w": "و",
    "y": "ي",
    "v": "ف",
    "p": "ب",
    "c": "ك",
    "x": "كس",
    "i": "ي",
    "o": "و",
    "u": "و",
    "2": "ء",
    "3": "ع",
    "5": "خ",
    "6": "ط",
    "7": "ح",
    "8": "ق",
    "9": "ص",
}


def _words(text: str) -> list[str]:
    return [w.lower() for w in _WORD.findall(text or "")]


def is_franco_word(word: str) -> bool:
    word = word.lower()
    if word in _FRANCO_WORDS:
        return True
    return sum(c in _FRANCO_DIGITS for c in word) <= 2 and bool(_FRANCO_DIGIT.match(word))


def detect(text: str) -> str:
    arabic = len(_ARABIC.findall(text or ""))
    latin = len(_LATIN.findall(text or ""))
    if arabic == 0 and latin == 0:
        return "und"
    words = _words(text)
    if arabic >= latin:
        egyptian = any(normalize(w) in _EGYPTIAN_ARABIC for w in words)
        return "ar-EG" if egyptian else "ar"
    digit_words = sum(1 for w in words if any(c.isdigit() for c in w) and is_franco_word(w))
    listed = sum(1 for w in words if w in _FRANCO_WORDS)
    if digit_words == 0 and listed < 2:
        return "en"
    return "ar-Latn-EG" if any(w in _EGYPTIAN_LATIN for w in words) else "ar-Latn"


def is_franco(tag: str) -> bool:
    return tag.startswith("ar-Latn")


def to_arabic(word: str) -> str:
    """One Arabic spelling of a Franco word: short vowels dropped inside the word, ``a``
    written as alef except before ``w`` (``mawgood``) and at the end (ta marbuta as ه)."""
    src = word.lower()
    out: list[str] = []
    i = 0
    while i < len(src):
        pair = src[i : i + 2]
        digraph = next((ar for latin, ar in _DIGRAPHS if pair == latin), None)
        if digraph is not None:
            out.append(digraph)
            i += 2
            continue
        ch = src[i]
        last = i == len(src) - 1
        if ch == "a":
            if i == 0:
                out.append("ا")
            elif last:
                out.append("ه")
            elif src[i + 1] != "w":
                out.append("ا")
        elif ch == "e":
            if i == 0:
                out.append("ا")
        elif ch in _LETTERS:
            letter = _LETTERS[ch]
            if not (out and out[-1] == letter and ch not in "iou"):  # doubled consonant
                out.append(letter)
        i += 1
    return "".join(out)


def reply_rule(tag: str) -> str:
    """The fixed instruction for the reply's script; empty when nothing was detected."""
    if is_franco(tag):
        return (
            "The customer writes Arabic in Latin letters and digits (Franco-Arabic): reply "
            "the same way, in Latin letters, not in Arabic script."
        )
    if tag.startswith("ar"):
        return "The customer writes in Arabic script: reply in Arabic script."
    if tag == "en":
        return "The customer writes in English: reply in English."
    return ""
