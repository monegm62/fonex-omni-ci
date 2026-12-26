"""A customer's voice note is never silently ignored (wayfinder #27): a note the AI cannot
read (failed, timed out, transcription Off) sends the conversation to a person."""

from collections.abc import Callable
from typing import Any

from fastapi.testclient import TestClient
from sqlalchemy.orm import Session
from test_channel_runtime import assign, body, make_agent, message, reply

from app.providers.base import ChatResult
from app.providers.fake import FakeChatProvider

AUDIO = {"id": 9, "file_type": "audio", "url": "https://core.test/rails/blobs/note.ogg"}


def note(mid: int, text: str = "") -> dict[str, Any]:
    return {**message("customer", text, mid), "attachments": [AUDIO]}


def test_a_note_without_a_transcript_goes_to_a_person_even_with_text_after_it(
    client: TestClient, db: Session, provider: Callable[..., FakeChatProvider]
) -> None:
    assign(db, make_agent(db))
    fake = provider()
    for payload in (body([note(1)]), body([note(2), message("customer", "please hurry", 3)])):
        out = reply(client, payload).json()
        assert out["status"] == "handover" and out["reply"] is None
        assert "voice note" in out["handover"]["reason"].lower()
    assert fake.requests == []
    assert reply(client, payload).json()["handover"] == out["handover"]  # a retry: the same


def test_a_transcribed_or_already_answered_note_is_answered_as_usual(
    client: TestClient, db: Session, provider: Callable[..., FakeChatProvider]
) -> None:
    assign(db, make_agent(db))
    fake = provider(ChatResult("Done."), ChatResult("Yes."))
    out = reply(client, body([note(1, "[Voice note, automatic transcript] cancel it")])).json()
    assert out["status"] == "reply"
    history = [note(2), message("assistant", "Hello", 3), message("customer", "Open today?", 4)]
    assert reply(client, body(history)).json()["status"] == "reply"
    assert len(fake.requests) == 2
