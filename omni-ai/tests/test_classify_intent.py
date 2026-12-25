"""Intent of a message for omni-flows (docs/phase-8-design.md §8.4): the workspace's model,
its monthly cap and personal-data masking; "not available" lets omni-flows match phrases."""

from collections.abc import Callable
from typing import Any

import httpx
from channel_support import FLOWS_SECRET
from fastapi.testclient import TestClient
from sqlalchemy import select
from sqlalchemy.orm import Session
from test_channel_runtime import Core, _priced, token

from app.models import AiRun
from app.providers.base import ChatRequest, ChatResult, ProviderError, Usage
from app.providers.fake import FakeChatProvider

URL = "/v1/runtime/classify-intent"
LABELS = ["order status", "returns"]


def classify(client: TestClient, text: str = "I want my money back", **kw: Any) -> Any:
    issuer = kw.pop("issuer", "omni-flows")
    secret = kw.pop("secret", FLOWS_SECRET)
    headers = {"Authorization": f"Bearer {token(1, issuer=issuer, secret=secret)}"}
    payload = {"account_id": 1, "text": text, "labels": LABELS, **kw}
    return client.post(URL, json=payload, headers=headers)


def answer(text: str) -> ChatResult:
    return ChatResult(text, (), Usage(100, 10))


def test_the_model_names_the_intent_and_the_spend_is_counted(
    client: TestClient, db: Session, core: Core, provider: Callable[..., FakeChatProvider]
) -> None:
    _priced(db)
    core.answers["workspace-switches"] = lambda _b: httpx.Response(
        200, json={"mask_personal_data_enabled": True}
    )
    fake = provider(answer('```json\n{"label": "returns", "confidence": 87}\n```'))

    res = classify(client, "Refund to me please, I am sam@example.com")

    assert res.status_code == 200, res.text
    assert res.json() == {"available": True, "label": "returns", "confidence": 87}
    request = fake.requests[0]
    assert "returns" in request.system and request.tools == () and request.timeout
    assert "sam@example.com" not in request.messages[0].content
    run = db.scalars(select(AiRun)).one()
    assert run.trigger == "intent" and run.account_id == 1 and run.cost_microcents > 0
    assert core.calls == []


def test_only_an_offered_label_counts(
    client: TestClient, provider: Callable[..., FakeChatProvider]
) -> None:
    provider(
        answer('{"label": "complaints", "confidence": 99}'),
        answer('{"label": "returns", "confidence": 400}'),
        answer('{"label": null, "confidence": 0}'),
    )
    assert classify(client).json() == {"available": True, "label": None, "confidence": 0}
    assert classify(client).json() == {"available": True, "label": "returns", "confidence": 100}
    assert classify(client).json() == {"available": True, "label": None, "confidence": 0}


def test_it_says_so_when_the_model_cannot_answer(
    client: TestClient, db: Session, provider: Callable[..., FakeChatProvider]
) -> None:
    unavailable = {"available": False, "label": None, "confidence": 0}

    def boom(_request: ChatRequest) -> ChatResult:
        raise ProviderError("boom")

    fake = provider(answer("no idea"), boom)
    assert classify(client).json() == unavailable
    assert classify(client).json() == unavailable
    _priced(db, monthly=1)
    db.add(AiRun(account_id=1, trigger="flow", status="replied", cost_microcents=10**9))
    db.commit()
    assert classify(client).json() == unavailable
    assert len(fake.requests) == 2  # over the cap: the model is not asked


def test_only_omni_flows_or_omni_core_may_ask(client: TestClient) -> None:
    assert classify(client, issuer="omni-ai").status_code == 401
    assert classify(client, account_id=2).status_code == 404


def test_a_call_that_timed_out_still_counts_against_the_cap(
    client: TestClient, db: Session, provider: Callable[..., FakeChatProvider]
) -> None:
    _priced(db)

    def slow(_request: ChatRequest) -> ChatResult:
        try:
            raise httpx.ReadTimeout("slow")
        except httpx.ReadTimeout as exc:
            raise ProviderError("request failed") from exc

    provider(slow)

    assert classify(client).json()["available"] is False
    run = db.scalars(select(AiRun)).one()
    assert run.input_tokens > 0 and run.output_tokens == 0 and run.cost_microcents > 0
