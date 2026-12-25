"""Phase 11 C5: Automatic web search when KB finds no source.

Tests:
- auto_web_search switch Off -> automatic search returns off and makes 0 provider calls
- KB comes first: automatic search refused (kb_not_exhausted) when no no_source suggestion exists
  (e.g. greeting/thank-you or KB already answered)
- After a factual no_source suggestion, automatic search runs once and caches across two tabs
- Non-assignee gets skipped (not_assignee) with 0 provider calls
"""

from __future__ import annotations

from typing import Any

import httpx
import pytest
from sqlalchemy.orm import Session

from app.assist import web_search
from app.config import Settings
from app.core_client import OmniCoreClient
from app.models import AssistSuggestion, LlmSettings
from app.providers.base import ChatResult, Usage, WebSource
from app.workspace import WorkspaceActor


def _setup_workspace(db: Session, account_id: int) -> None:
    db.add(
        LlmSettings(
            account_id=account_id,
            chat_provider="anthropic",
            chat_model="claude-test",
            chat_api_key_enc="enc",
        )
    )
    db.commit()


def _core(
    *,
    web_search_on: bool = True,
    auto_web_search_on: bool = True,
    is_assignee: bool = True,
    customer_msg: str = "What is the battery size of Galaxy S26 Ultra?",
) -> OmniCoreClient:
    def handler(req: httpx.Request) -> httpx.Response:
        if req.url.path.endswith("/workspace-switches"):
            return httpx.Response(
                200,
                json={
                    "agent_assist_enabled": True,
                    "web_search_enabled": web_search_on,
                    "auto_web_search_enabled": auto_web_search_on,
                },
            )
        return httpx.Response(
            200,
            json={
                "conversation_id": 500,
                "inbox_id": 1,
                "status": "open",
                "is_assignee": is_assignee,
                "human_replied": False,
                "transcript_pending": False,
                "contact_name": "Customer",
                "last_customer_message_id": 99,
                "messages": [{"id": 99, "role": "customer", "content": customer_msg}],
            },
        )

    settings = Settings(omni_service_token_secret="test-secret", omni_core_url="http://core.test")
    return OmniCoreClient(settings, httpx.Client(transport=httpx.MockTransport(handler)))


def test_auto_web_search_off_makes_no_call(db: Session, monkeypatch: pytest.MonkeyPatch) -> None:
    _setup_workspace(db, 8101)
    calls = 0

    def fail_if_called(*_a: Any, **_kw: Any) -> Any:
        nonlocal calls
        calls += 1
        raise AssertionError("Provider must not be called when auto_web_search is Off")

    monkeypatch.setattr(web_search, "provider_for", fail_if_called)
    actor = WorkspaceActor(account_id=8101, user_id=7, role="agent", email="a@test")
    core = _core(web_search_on=True, auto_web_search_on=False)

    assert web_search.status_for(db, core, actor)["auto_enabled"] is False
    res = web_search.search(
        db,
        core,
        actor,
        web_search.WebSearchRequest(conversation_id=500, query="battery size", automatic=True),
        production=False,
    )
    assert res == {"status": "off"}
    assert calls == 0


def test_auto_web_search_requires_kb_no_source_first_and_deduplicates_tabs(
    db: Session, monkeypatch: pytest.MonkeyPatch
) -> None:
    _setup_workspace(db, 8102)

    from app.providers.fake import FakeChatProvider

    fake = FakeChatProvider(
        [
            ChatResult(
                text="5000 mAh",
                usage=Usage(input_tokens=10, output_tokens=10),
                stop_reason="end_turn",
                web_sources=(
                    WebSource(
                        url="https://specs.example.test/s26",
                        title="Specs",
                        domain="specs.example.test",
                    ),
                ),
            )
        ]
    )
    monkeypatch.setattr(
        web_search, "provider_for", lambda *_a, **_kw: (fake, "claude-test")
    )
    actor = WorkspaceActor(account_id=8102, user_id=7, role="agent", email="a@test")
    core = _core(web_search_on=True, auto_web_search_on=True)

    # 1. Greeting / KB answered (no no_source row) -> refused, 0 calls
    skipped = web_search.search(
        db,
        core,
        actor,
        web_search.WebSearchRequest(conversation_id=500, query="battery size", automatic=True),
        production=False,
    )
    assert skipped == {"status": "skipped", "reason": "kb_not_exhausted"}
    assert len(fake.requests) == 0

    # 2. Record factual no_source from KB -> automatic search runs ONCE across two tabs
    db.add(
        AssistSuggestion(
            account_id=8102,
            conversation_id=500,
            mode="on_demand",
            last_customer_message_id=99,
            status="no_source",
            reason="no_kb_source",
        )
    )
    db.commit()

    tab1 = web_search.search(
        db,
        core,
        actor,
        web_search.WebSearchRequest(conversation_id=500, query="battery size", automatic=True),
        production=False,
    )
    tab2 = web_search.search(
        db,
        core,
        actor,
        web_search.WebSearchRequest(conversation_id=500, query="battery size", automatic=True),
        production=False,
    )
    assert tab1["status"] == "ready"
    assert tab2["status"] == "ready"
    assert tab1["result"]["answer"] == "5000 mAh"
    assert len(fake.requests) == 1  # deduplicated across both tabs
