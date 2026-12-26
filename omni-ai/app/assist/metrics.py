"""Agent Assist metrics (owner decision, wayfinder #26): shown, inserted (accepted), the edit
size between the suggestion and what the agent sent, and thumbs feedback. The cost of each
suggestion is on ``assist_suggestions`` and its ``ai_runs`` row; first-response time is already
in the reports. Stored for later reports; nothing reads them yet.

The edit size is the word-level Levenshtein distance (a changed, added or removed word counts
1; spacing is ignored). The sent text itself is never stored.
"""

from typing import Literal

from fastapi import HTTPException, status
from pydantic import BaseModel, Field, model_validator
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.assist.drafts import draft_text
from app.models import AssistEvent, AssistSuggestion
from app.privacy.masking import UnknownPlaceholder
from app.workspace import WorkspaceActor

# Bounds the O(n·m) distance; a reply is far shorter.
MAX_WORDS = 800
NOT_FOUND = "Suggestion not found"


class AssistEventIn(BaseModel):
    type: Literal["shown", "inserted", "sent", "feedback"]
    text: str | None = Field(default=None, max_length=8000)
    value: Literal["up", "down"] | None = None

    @model_validator(mode="after")
    def _fields_of_the_type(self) -> "AssistEventIn":
        if self.type == "sent" and self.text is None:
            raise ValueError("text is required for a sent event")
        # ``"value": null`` clears the agent's thumb (a second click on it); it must be sent.
        if self.type == "feedback" and "value" not in self.model_fields_set:
            raise ValueError("value is required for a feedback event")
        return self


def word_edit_distance(a: str, b: str) -> int:
    left, right = a.split()[:MAX_WORDS], b.split()[:MAX_WORDS]
    previous = list(range(len(right) + 1))
    for i, word in enumerate(left, start=1):
        current = [i]
        for j, other in enumerate(right, start=1):
            current.append(
                min(previous[j] + 1, current[j - 1] + 1, previous[j - 1] + (word != other))
            )
        previous = current
    return previous[-1]


def record(db: Session, actor: WorkspaceActor, suggestion_id: int, body: AssistEventIn) -> None:
    """Only the agent the suggestion was written for records events (another agent's are 404).
    shown / inserted / feedback count once per agent: a second tab adds nothing and a new
    thumb replaces the old one; every ``sent`` is its own row."""
    suggestion = db.scalar(
        select(AssistSuggestion).where(
            AssistSuggestion.id == suggestion_id,
            AssistSuggestion.account_id == actor.account_id,
            AssistSuggestion.status == "ready",
            AssistSuggestion.requested_by == actor.user_id,
        )
    )
    if suggestion is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, NOT_FOUND)
    feedback = body.value if body.type == "feedback" else None
    if body.type != "sent":
        existing = _existing(db, suggestion.id, actor.user_id, body.type)
        if existing is not None:
            existing.feedback = feedback
            db.commit()
            return
    event = AssistEvent(
        account_id=actor.account_id,
        suggestion_id=suggestion.id,
        user_id=actor.user_id,
        kind=body.type,
        feedback=feedback,
    )
    if body.type == "sent":
        try:
            text = draft_text(suggestion)
        except UnknownPlaceholder:  # its vault expired: compare what is stored
            text = suggestion.text or ""
        event.edit_distance = word_edit_distance(text, body.text or "")
        event.suggestion_words = len(text.split())
        event.sent_words = len((body.text or "").split())
    db.add(event)
    try:
        db.commit()
    except IntegrityError:  # the other tab's request stored it first
        db.rollback()
        existing = _existing(db, suggestion.id, actor.user_id, body.type)
        if existing is not None:
            existing.feedback = feedback
            db.commit()


def _existing(db: Session, suggestion_id: int, user_id: int, kind: str) -> AssistEvent | None:
    return db.scalar(
        select(AssistEvent).where(
            AssistEvent.suggestion_id == suggestion_id,
            AssistEvent.user_id == user_id,
            AssistEvent.kind == kind,
        )
    )
