"""Reaching a person (Meta's messaging policy: automation must offer a clear path to a human).

Every phrase list lives here. Two checks that do not depend on the model choosing to call
``handover``: the customer clearly asks for a person, or the model promises one.

Both match whole intent, not keywords: a want or request verb next to a person ("talk to a
human", "عايز اكلم موظف"), or a message that is nothing but the person ("موظف"). A complaint
about an employee, or an offer ("would you like me to transfer you?"), does not match.

Text is compared after ``app.kb.text.normalize``: hamza seats unified and a leading "ال"
removed from each word, so the patterns are written that way ("تحدث", "خدمه عملاء").
"""

import re

from app.kb.text import normalize

ASKED_REASON = "The customer asked for a person"
PROMISED_REASON = "The AI Agent promised a person"

_CLAUSE = re.compile(r"[.!?؟،,;\n\[\]]+")
_NEGATORS = frozenset(
    ["مش", "مو", "مب", "لا", "ما", "بدون", "msh", "mesh", "mish", "not", "don't", "dont", "no"]
)

# --- the whole message is the person ---------------------------------------------------------

_POLITE = r"(?:please|pls|plz|لو سمحت|من فضلك|ممكن)"
_PERSON_ALONE = (
    r"(?:human(?: agent)?|agent|representative|real person|live agent|customer service|"
    r"موظف|وكيل|احد (?:ال)?وكلاء|(?:حد من )?خدمه عملاء|"
    r"mowazaf|mowzaf|mwazaf|(?:5|kh)edmet (?:el ?)?3omala)"
)
_ALONE = re.compile(rf"(?:{_POLITE} )?{_PERSON_ALONE}(?: {_POLITE})?")

# --- a request for a person ------------------------------------------------------------------

_EN_PERSON = (
    r"(?:(?:a|an|the|your|some) )?(?:(?:real|live|actual) )?"
    r"(?:human(?: agent| being)?|person|agent|representative|someone|somebody|"
    r"customer (?:service|support)(?: agent)?|support (?:agent|team))\b"
)
# After "talk to" or "transfer me to". "لحد" also means "until", so a bare want takes no person
# this way.
_AR_PERSON = (
    r"(?:(?:ل|لل|مع |الي |علي )?"
    r"(?:حد|موظف|موظفه|احد موظفي|احد (?:ال)?موظفين|انسان|"
    r"بني ادم|شخص حقيقي|مسيول|مسوول|خدمه (?:ال)?عملاء))(?!\w)"
)
# What may follow a word that can also mean something else.
_AR_END = (
    r"(?=$| (?:لو سمحت|لو ممكن|من فضلك|من فضلكم|دلوقتي|الان|حالا|ضروري|خدمه (?:ال)?عملاء|"
    r"(?:ال)?دعم|يكلمني|يرد|يساعدني|يتواصل)(?:$| ))"
)
# "وكيل" is also a dealer ("وكيل معتمد", "وكيل سيارات").
_AR_LAST = rf"(?:(?:ل|لل|مع |الي |علي )?(?:وكيل|(?:ال)?وكلاء|احد (?:ال)?وكلاء|احد){_AR_END})"
# After a bare want: "محتاج حد يوصل الاوردر" and "عايز موظف استقبال" want something else.
_AR_DIRECT = (
    r"(?:(?:انسان|بني ادم|شخص حقيقي|(?:حد من )?خدمه (?:ال)?عملاء)(?!\w)|"
    r"(?:حد|ل?(?:موظف|موظفه|مسيول|مسوول|احد موظفي|احد (?:ال)?موظفين|وكيل|(?:ال)?وكلاء|"
    rf"احد (?:ال)?وكلاء|احد)){_AR_END})"
)
_AR_WANT = r"(?:عايز|عايزه|عاوز|عاوزه|محتاج|محتاجه|اريد|ابغي|ابي|حابب|حابه|نفسي|ممكن)"
_AR_TALK = r"(?:اكلم|اتكلم|تحدث|اتواصل|تواصل|كلم)"
_FR_WANT = r"(?:3ayez|3ayz|3ayza|3awez|3awz|3awza|me7tag|mehtag|m7tag|momken|nefsy)"
_FR_TALK = r"(?:akalem|akallem|atkalem|atkallem|a2alem|aklem)"
_FR_PERSON = (
    r"(?:(?:le |ma3 |m3 )?(?:7ad|had|mowazaf|mowzaf|mwazaf|insan|ensan|bani adam|"
    r"customer service|(?:5|kh)edmet (?:el ?)?3omala))(?!\w)"
)
_REQUESTS = tuple(
    re.compile(rf"(?<![\w']){pattern}")
    for pattern in (
        rf"(?:(?:i )?(?:want|need|wanna|would like)(?: to)? )?"
        rf"(?:talk|speak|chat) (?:to|with) {_EN_PERSON}",
        rf"(?:connect|transfer) me (?:to|with) {_EN_PERSON}",
        r"i (?:want|need) (?:(?:a|an) )?"
        r"(?:human(?: agent)?|real person|live agent|representative|agent)\b",
        # "ask for a person" is how our own notice says it.
        r"(?:(?:i )?(?:want|need|wanna|would like)(?: to)? )?(?:ask for |want |need )"
        r"(?:a|the) (?:real )?person(?=$| (?:please|now))",
        rf"{_AR_WANT} (?:{_AR_TALK} (?:مع )?(?:{_AR_PERSON}|{_AR_LAST})|(?:مع )?{_AR_DIRECT})",
        rf"(?:حولني|وصلني) (?:{_AR_PERSON}|{_AR_LAST})",
        # The leading want is part of the match, so "مش عايز حد يكلمني" reads as negated.
        rf"(?:{_AR_WANT} )?(?:خلي )?حد (?:يكلمني|يتواصل معايا|يرد عليا)",
        rf"{_FR_WANT} (?:{_FR_TALK} )?{_FR_PERSON}",
        rf"(?:7awelny|hawelny|kalemny) {_FR_PERSON}",
    )
)


def asks_for_person(text: str) -> bool:
    for clause in _CLAUSE.split(normalize(text).replace("’", "'")):
        words = " ".join(re.findall(r"[\w']+", clause))
        if _ALONE.fullmatch(words):
            return True
        for pattern in _REQUESTS:
            found = pattern.search(words)
            # "مش عايز اكلم موظف", "I don't want to talk to a human".
            if found and not _NEGATORS.intersection(words[: found.start()].split()[-1:]):
                return True
    return False


# --- a promise of a person in the model's own reply -------------------------------------------

_PROMISES = tuple(
    re.compile(pattern)
    for pattern in (
        r"\b(?:colleague|human|agent|team member|someone from our team)\b[^.!?\n]{0,30}?"
        r"\bwill\b[^.!?\n]{0,15}?\b(?:take over|contact you|reach out|get back to you|"
        r"be with you|reply|assist you)\b",
        r"\bi(?:'ll| will| am going to|'m going to) (?:transfer|connect|hand) you\b",
        r"(?:هحولك|هاحولك|ساحولك|هوصلك|ساقوم بتحويلك|سيتم تحويلك|هيتم تحويلك|جاري تحويلك)",
        r"(?:زميل|موظف)\w*(?: \w+){0,3}? "
        r"(?:هيرد|هيتابع|هيتواصل|هيكمل|هيتولي|سيرد|سيتابع|سيتواصل|سيتولي)",
        r"\bha7awelak\b",
    )
)


def promises_a_person(reply: str) -> bool:
    text = normalize(reply).replace("’", "'")
    return any(pattern.search(text) for pattern in _PROMISES)
