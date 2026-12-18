"""The handover summary the team reads when an AI Agent hands a conversation over (Phase 7 S7,
owner idea 1).

``build`` returns ``{intent, ids, tried, language}`` without a model call:
- ``intent``: what the model wrote in the ``handover`` tool's ``intent`` argument, else the
  customer's latest message (first 200 characters);
- ``ids``: order numbers and reference codes in the customer's messages, in order (Arabic-Indic
  digits read as digits; mobile numbers are not ids);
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
from app.runtime.language import detect

INTENT_CHARS = 200
MAX_IDS = 10
MAX_TRIED = 10
_DIGITS = str.maketrans("٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹", "01234567890123456789")
_ID = re.compile(
    r"(?<![\w+])(?P<num>\+?\d{6,})(?!\w)"
    r"|\b(?P<code>[A-Z][A-Z0-9]*(?:-[A-Z0-9]+)+)\b"
)
# Egyptian mobiles: 01xxxxxxxxx, 201xxxxxxxxx, 00201xxxxxxxxx, or anything written with "+".
_MOBILE = re.compile(r"^(?:\+.*|0?01\d{9}|201\d{9}|00201\d{9})$")
_SKIPPED = frozenset({"handover", "grounding"})

Summary = dict[str, Any]
Summarize = Callable[[], Summary]


def ids_in(texts: list[str]) -> list[str]:
    found: dict[str, None] = {}
    for text in texts:
        for match in _ID.finditer((text or "").translate(_DIGITS)):
            number, code = match.group("num"), match.group("code")
            if number is not None and _MOBILE.match(number):
                continue
            if code is not None and not any(c.isdigit() for c in code):
                continue
            found.setdefault(number or code, None)
    return list(found)[:MAX_IDS]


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
            intent = given.strip()[:INTENT_CHARS] if isinstance(given, str) else intent
        if name and name not in _SKIPPED:
            tried.setdefault(_label(name), None)
    texts = [t for t in customer_texts if t and t.strip()]
    latest = texts[-1].strip() if texts else ""
    return {
        "intent": intent or latest[:INTENT_CHARS],
        "ids": ids_in(texts),
        "tried": list(tried)[:MAX_TRIED],
        "language": detect(latest),
    }
