"""Built-in tools: a virtual server every workspace has (design §13), never a table row.

``handover`` and ``send_carousel`` come from the reference; ``lookup_contact``,
``create_ticket`` and ``add_label`` from the plan. In Test Chat they run dry (``run_dry``):
they say what would happen and write nothing. On a channel conversation (S6) they run in
omni-core through ``POST /api/omni/internal/v1/ai_tools/{key}`` (``app.tools.live``); the
schemas and enums here follow what that endpoint accepts (``Omni::AiToolService``).
"""

import json
from dataclasses import dataclass
from typing import Any

from app.providers.base import ToolSpec


@dataclass(frozen=True)
class Builtin:
    key: str
    description: str
    input_schema: dict[str, Any]
    needs_approval: bool = True  # False only for a tool that changes no data

    def spec(self) -> ToolSpec:
        return ToolSpec(self.key, self.description, self.input_schema)


def _string(description: str, **extra: Any) -> dict[str, Any]:
    return {"type": "string", "description": description, **extra}


PRIORITIES = ("low", "medium", "high", "urgent")
# Omni::Ticket::TICKET_TYPES
TICKET_TYPES = (
    "question",
    "problem",
    "task",
    "inquiry",
    "complaint",
    "request",
    "incident",
    "order_issue",
    "technical",
)
_CARD = {
    "type": "object",
    "properties": {
        "title": _string("The card's title", maxLength=80),
        "subtitle": _string("One short line under the title", maxLength=200),
        "image_url": _string("An https image for the card"),
        "url": _string("Where the card's button leads"),
    },
    "required": ["title"],
}

BUILTINS: dict[str, Builtin] = {
    b.key: b
    for b in (
        Builtin(
            "handover",
            "Hand this conversation over to a human workgroup. Use it when the customer asks "
            "for a person, or when you cannot help with what they need.",
            {
                "type": "object",
                "properties": {
                    "reason": _string("Why a person should take over", maxLength=500),
                    "intent": _string(
                        "What the customer wants, in one short sentence", maxLength=200
                    ),
                    "workgroup": _string(
                        "The workgroup that should take over, when the need matches one",
                        maxLength=255,
                    ),
                },
                "required": ["reason"],
            },
            needs_approval=False,  # reaching a person is never held (engine, Meta rule)
        ),
        Builtin(
            "send_carousel",
            "Reply with a row of cards the customer can scroll, instead of plain text. Use it "
            "only to present two to ten options side by side; it ends your turn.",
            {
                "type": "object",
                "properties": {
                    "text": _string("A short line shown above the cards", maxLength=500),
                    "cards": {"type": "array", "items": _CARD, "minItems": 2, "maxItems": 10},
                },
                "required": ["cards"],
            },
            needs_approval=False,  # a message with cards, like any reply of the AI Agent
        ),
        Builtin(
            "lookup_contact",
            "Find the customer's contact record by phone number, email address or full name. "
            "Details come back only for the customer of this conversation.",
            {
                "type": "object",
                "properties": {
                    "phone": _string("Phone number in international format", maxLength=40),
                    "email": _string("Email address", maxLength=255),
                    "name": _string("The contact's full name", maxLength=255),
                },
            },
            needs_approval=False,
        ),
        Builtin(
            "create_ticket",
            "Open a ticket for work that a team must follow up after this conversation.",
            {
                "type": "object",
                "properties": {
                    "subject": _string("A one-line summary", maxLength=255),
                    "description": _string("What happened and what is needed", maxLength=4000),
                    "priority": {
                        "type": "string",
                        "enum": list(PRIORITIES),
                        "description": "How urgent the follow-up is",
                    },
                    "type": {
                        "type": "string",
                        "enum": list(TICKET_TYPES),
                        "description": "What kind of follow-up it is",
                    },
                },
                "required": ["subject", "description"],
            },
        ),
        Builtin(
            "add_label",
            "Add a label to this conversation, so the team can find and report on it.",
            {
                "type": "object",
                "properties": {"label": _string("The label's name", maxLength=100)},
                "required": ["label"],
            },
        ),
    )
}


class BuiltinError(ValueError):
    """The call's arguments are wrong; the model gets the message and may try again."""


@dataclass(frozen=True)
class BuiltinOutcome:
    """``result`` is what the model reads. ``handover_reason`` ends the turn as a handover
    (to ``workgroup`` when given); ``payload`` ends it with ``reply`` and the payload."""

    result: str
    handover_reason: str | None = None
    workgroup: str | None = None
    reply: str | None = None
    payload: dict[str, Any] | None = None
    # Why the turn handed over, for AI analytics (S7); None = the model asked for it.
    handover_code: str | None = None


def _text(args: dict[str, Any], name: str, *, required: bool = True, limit: int = 4000) -> str:
    value = args.get(name)
    if value is None and not required:
        return ""
    if not isinstance(value, str) or not value.strip():
        raise BuiltinError(f"The '{name}' argument is required")
    return value.strip()[:limit]


def _would(text: str) -> str:
    return json.dumps({"dry_run": True, "would": text}, ensure_ascii=False)


def _cards(args: dict[str, Any]) -> list[dict[str, Any]]:
    cards = args.get("cards")
    if not isinstance(cards, list) or not 2 <= len(cards) <= 10:
        raise BuiltinError("'cards' must list 2 to 10 cards")
    out = []
    for card in cards:
        if not isinstance(card, dict) or not isinstance(card.get("title"), str):
            raise BuiltinError("Every card needs a 'title'")
        out.append(
            {
                k: (str(card[k])[:500] if isinstance(card.get(k), str) else None)
                for k in ("title", "subtitle", "image_url", "url")
            }
        )
    return out


def run_dry(key: str, args: dict[str, Any]) -> BuiltinOutcome:
    """Test Chat (S4): what the tool would do; nothing is written anywhere."""
    if key == "handover":
        reason = _text(args, "reason", limit=500)
        workgroup = _text(args, "workgroup", required=False, limit=255) or None
        target = f"the workgroup '{workgroup}'" if workgroup else "the default workgroup"
        return BuiltinOutcome(
            _would(f"hand the conversation over to {target}"),
            handover_reason=reason,
            workgroup=workgroup,
        )
    if key == "send_carousel":
        cards = _cards(args)
        text = _text(args, "text", required=False, limit=500)
        return BuiltinOutcome(
            json.dumps({"dry_run": True, "sent": len(cards)}),
            reply=text,
            payload={"type": "carousel", "cards": cards},
        )
    if key == "lookup_contact":
        phone = _text(args, "phone", required=False, limit=40)
        email = _text(args, "email", required=False, limit=255)
        name = _text(args, "name", required=False, limit=255)
        if not phone and not email and not name:
            raise BuiltinError("Give a 'phone', an 'email' or a 'name'")
        found_by = f"email {email}" if email else (f"phone {phone}" if phone else f"name {name}")
        return BuiltinOutcome(_would(f"look up the contact with {found_by}"))
    if key == "create_ticket":
        subject = _text(args, "subject", limit=255)
        _text(args, "description")
        priority = args.get("priority") or "medium"
        if priority not in PRIORITIES:
            raise BuiltinError(f"'priority' must be one of {', '.join(PRIORITIES)}")
        kind = args.get("type")
        if kind is not None and kind not in TICKET_TYPES:
            raise BuiltinError(f"'type' must be one of {', '.join(TICKET_TYPES)}")
        return BuiltinOutcome(_would(f"create the ticket '{subject}' (priority {priority})"))
    if key == "add_label":
        label = _text(args, "label", limit=100)
        return BuiltinOutcome(_would(f"add the label '{label}' to this conversation"))
    raise BuiltinError(f"Unknown built-in tool: {key}")
