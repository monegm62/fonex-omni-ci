"""The conversation an agent asked Agent Assist about, as omni-core shows it to that agent.

``GET /api/omni/internal/v1/assist/conversations/{id}?user_id=`` (``Omni::Internal::V1::
AssistConversationsController``) applies the Unified Inbox's own visibility rules and returns
only public messages; 404 means the agent may not see the conversation.
"""

import re
from dataclasses import dataclass, replace

from fastapi import HTTPException, status

from app.core_client import CoreUnavailable, OmniCoreClient
from app.privacy import masking

ROLES = {
    "customer": "Customer",
    "assistant": "AI Agent",
    "agent": "Agent",
    "notice": "Automatic message",
}
TRANSCRIPT_CHARS = 8000
QUERY_CHARS = 500
# Where omni-core cuts a message (``AssistConversationsController::MAX_CONTENT``).
CONTENT_CHARS = 2000
# What omni-core sends for a message that is only a file.
ATTACHMENT = "[attachment]"
NOT_FOUND = "Conversation not found"
UNAVAILABLE = "The conversation service is unavailable"
# Only this service writes these tags around data: no message or excerpt may open or close
# one, however it spaces them ("< /conversation>").
_TAGS = re.compile(r"<\s*(/?)\s*(conversation|knowledge_base_excerpts)", re.IGNORECASE)


@dataclass(frozen=True)
class Message:
    id: int
    role: str
    content: str


@dataclass(frozen=True)
class Conversation:
    conversation_id: int
    inbox_id: int | None
    is_assignee: bool
    human_replied: bool
    last_customer_message_id: int | None
    messages: tuple[Message, ...]
    status: str = "open"
    # A voice note nobody answered is still being transcribed.
    transcript_pending: bool = False
    contact_name: str | None = None


def fetch(
    core: OmniCoreClient, *, account_id: int, conversation_id: int, user_id: int
) -> Conversation:
    """The conversation as ``user_id`` sees it; 404 when they may not, 503 when omni-core does
    not answer."""
    try:
        response = core.get(
            f"/assist/conversations/{conversation_id}",
            account_id=account_id,
            params={"user_id": user_id},
        )
    except CoreUnavailable as exc:
        raise HTTPException(status.HTTP_503_SERVICE_UNAVAILABLE, UNAVAILABLE) from exc
    if response.status_code == status.HTTP_404_NOT_FOUND:
        raise HTTPException(status.HTTP_404_NOT_FOUND, NOT_FOUND)
    try:
        if response.status_code != 200:
            raise ValueError(response.status_code)
        body = response.json()
        last = body.get("last_customer_message_id")
        return Conversation(
            conversation_id=int(body["conversation_id"]),
            inbox_id=int(body["inbox_id"]) if body.get("inbox_id") is not None else None,
            is_assignee=body.get("is_assignee") is True,
            human_replied=body.get("human_replied") is True,
            last_customer_message_id=int(last) if last is not None else None,
            messages=tuple(
                Message(int(m["id"]), str(m["role"]), str(m.get("content") or ""))
                for m in body.get("messages") or []
                if m.get("role") in ROLES
            ),
            status=str(body.get("status") or "open"),
            transcript_pending=body.get("transcript_pending") is True,
            contact_name=(str(body["contact_name"]).strip() or None)
            if isinstance(body.get("contact_name"), str)
            else None,
        )
    except (ValueError, KeyError, TypeError, AttributeError) as exc:
        raise HTTPException(status.HTTP_503_SERVICE_UNAVAILABLE, UNAVAILABLE) from exc


def defang(text: str) -> str:
    """``text`` with every opening or closing data tag made harmless."""
    return _TAGS.sub(lambda m: f"‹{m.group(1)}{m.group(2)}", text)


def mask_messages(messages: tuple[Message, ...], masker: masking.Masker) -> tuple[Message, ...]:
    """Every message as the model may see it. Done before anything is joined or cut; a message
    omni-core already cut loses its last fragment (half a number is still personal data).
    Placeholders somebody typed are defanged first, so they are never restored."""
    return tuple(replace(m, content=mask_message(m.content.strip(), masker)) for m in messages)


def mask_message(content: str, masker: masking.Masker) -> str:
    """One message of omni-core (Assist, Sales extraction) as the model may see it."""
    text = masking.defang(content)
    if len(content) < CONTENT_CHARS:
        return masker.mask(text)
    # omni-core ends a cut message with "...": without it the half number is the last word.
    text = text.removesuffix("...")
    return masker.log_text(text, cut=len(text))


def transcript(messages: tuple[Message, ...]) -> str:
    """``Role: text`` lines, the newest ``TRANSCRIPT_CHARS`` characters."""
    lines = [f"{ROLES[m.role]}: {defang(m.content.strip())}" for m in messages if m.content.strip()]
    return "\n".join(lines)[-TRANSCRIPT_CHARS:]


def latest_customer_text(messages: tuple[Message, ...]) -> str:
    """The customer's messages after the last AI Agent or agent message: what the reply
    answers, and the Knowledge Base query."""
    pending: list[str] = []
    for m in reversed(messages):
        if m.role == "notice":  # answers nothing
            continue
        if m.role != "customer":
            if pending:
                break
            continue
        pending.append(m.content.strip())
    text = "\n".join(t for t in reversed(pending) if t)
    return text[-QUERY_CHARS:]  # the newest question
