"""The handover summary the team reads when an AI Agent hands a conversation over (Phase 7 S7,
owner idea 1).

``build`` returns ``{intent, ids, tried, language}`` without a model call:
- ``intent``: what the model wrote in the ``handover`` tool's ``intent`` argument, else the
  customer's latest message (first 200 characters); emails and the numbers that are never ids
  are masked (``MASK``) in either;
- ``ids``: order numbers and reference codes in the customer's messages, in order (Arabic-Indic
  digits read as digits). Never an id: a phone number (``+`` or ``00`` international, a local
  number with its trunk ``0``, or 11-12 digits that start with a country code) or a number of
  13 or more digits (cards, national ids). A Luhn check marks a card only at card length
  (13-19 digits, already refused by length): about one order number in ten passes it by
  chance, so shorter numbers are never refused for it;
- ``tried``: the tools (held for approval included) and Knowledge Base searches of the AI
  Agent's runs on this conversation
  since its last handover, by their own names;
- ``language``: the BCP 47 tag of ``app.runtime.language.detect``.

omni-core posts it as a private note before routing (``Omni::AiHandoverService``).
"""

import re
from collections.abc import Callable
from typing import Any

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.models import AiRun, AiRunStep
from app.privacy import masking
from app.runtime.language import detect

INTENT_CHARS = 200
MAX_IDS = 10
MAX_TRIED = 10
_DIGITS = str.maketrans("٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹", "01234567890123456789")
# A run of 6+ digits (with its "+", or a "+<country code> " written just before it) or a
# reference code such as TRK-DEMO-0104.
_ID = re.compile(
    r"(?<![\w+])(?P<num>(?:\+\d{1,4}[ .-])?\+?\d{6,})(?!\w)"
    r"|\b(?P<code>[A-Z][A-Z0-9]*(?:-[A-Z0-9]+)+)\b"
)
LONGEST_ID_DIGITS = 12  # 13+ digits: a card (13-19) or a national id
_INTERNATIONAL = re.compile(r"00[1-9]\d{6,13}")
_NATIONAL = re.compile(r"0[1-9]\d{7,10}")  # trunk 0 + 8-11 digits
_COUNTRY_CODE = re.compile(r"[1-9]\d{10,11}")  # E.164 written without the "+"
# Masking only: a phone number written in groups ("+20 100 000 0105", "02 2345 6789").
_GROUPED_PHONE = re.compile(r"(?<!\w)(?:\+|0)\d{1,4}(?:[ .()-]{1,2}\d{2,5}){2,5}(?!\w)")
_EMAIL = re.compile(r"[\w.+-]+@[\w-]+(?:\.[\w-]+)+")
MASK = "***"
_SKIPPED = frozenset({"handover", "grounding"})

Summary = dict[str, Any]
Summarize = Callable[[], Summary]


def private_number(number: str) -> bool:
    """A phone number, card or national id: never an id, masked in the intent."""
    if number.startswith("+"):
        return True
    return len(number) > LONGEST_ID_DIGITS or any(
        p.fullmatch(number) for p in (_INTERNATIONAL, _NATIONAL, _COUNTRY_CODE)
    )


def ids_in(texts: list[str]) -> list[str]:
    found: dict[str, None] = {}
    for text in texts:
        for match in _ID.finditer((text or "").translate(_DIGITS)):
            number, code = match.group("num"), match.group("code")
            if number is not None and private_number(number):
                continue
            if code is not None and not any(c.isdigit() for c in code):
                continue
            found.setdefault(number or code, None)
    return list(found)[:MAX_IDS]


def masked(text: str) -> str:
    """``text`` with emails, phone numbers, cards and national ids replaced by ``MASK``. Digits
    are matched as Western digits; the rest of the text keeps its own (the mapping is 1:1)."""
    plain = text.translate(_DIGITS)
    spans = [m.span() for m in _EMAIL.finditer(plain)]
    spans += [m.span() for m in _GROUPED_PHONE.finditer(plain)]
    spans += [
        m.span("num")
        for m in _ID.finditer(plain)
        if m.group("num") is not None and private_number(m.group("num"))
    ]
    out, end = [], 0
    for start, stop in sorted(spans):
        if start < end:  # inside a span already masked
            end = max(end, stop)
            continue
        out += [text[end:start], MASK]
        end = stop
    return "".join(out) + text[end:]


def _label(name: str) -> str:
    """An MCP tool's own name (``<server>__<tool>`` -> ``<tool>``)."""
    return name.split("__", 1)[1] if "__" in name else name


def _runs_since_handover(db: Session, session_id: int | None, run_id: int | None) -> list[int]:
    """The session's runs after its previous handover, up to ``run_id`` (the run that is
    handing over now, when it is known)."""
    if session_id is None:
        return [run_id] if run_id is not None else []
    query = select(AiRun.id, AiRun.status).where(AiRun.session_id == session_id)
    if run_id is not None:
        query = query.where(AiRun.id <= run_id)
    runs = db.execute(query.order_by(AiRun.id)).all()
    earlier = runs[:-1] if run_id is not None else runs
    start = max(
        (i + 1 for i, (_id, status) in enumerate(earlier) if status == "handover"), default=0
    )
    return [rid for rid, _status in runs[start:]]


def build(
    db: Session,
    *,
    session_id: int | None,
    customer_texts: list[str],
    run_id: int | None = None,
) -> Summary:
    run_ids = _runs_since_handover(db, session_id, run_id)
    steps = (
        db.scalars(
            select(AiRunStep)
            .where(
                AiRunStep.run_id.in_(run_ids),
                AiRunStep.kind.in_(("tool_call", "kb_search", "approval")),
            )
            .order_by(AiRunStep.run_id, AiRunStep.ordinal)
        ).all()
        if run_ids
        else []
    )
    tried: dict[str, None] = {}
    intent = ""
    for step in steps:
        name = step.tool_name or ""
        if name == "handover" and step.kind == "tool_call":
            given = (step.arguments or {}).get("intent")
            intent = given.strip() if isinstance(given, str) else intent
        if name and name not in _SKIPPED:
            tried.setdefault(_label(name), None)
    # Turns and tool arguments stored masked (Mask personal data, #28) read with their real
    # values, so the rules above apply to them as to any other text.
    restore = masking.stored_restorer(db, session_id)
    texts = [restore(t) for t in customer_texts if t and t.strip()]
    latest = texts[-1].strip() if texts else ""
    return {
        # ``masked`` first: the placeholders the model wrote in ``intent`` are then restored,
        # as staff read real values; raw numbers of the customer stay hidden.
        "intent": restore(masked(intent or latest))[:INTENT_CHARS],
        "ids": ids_in(texts),
        "tried": list(tried)[:MAX_TRIED],
        "language": detect(latest),
    }
