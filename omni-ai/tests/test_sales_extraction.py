"""Phase 7 S7 (design §2 item 17, docs/questions.md Q-SALES-AI): the nightly Sales extraction.

Every night at 01:00 UTC each workspace with an AI provider reads its conversations resolved in
the last 3 days from omni-core (``GET /api/omni/internal/v1/ai_extraction/conversations``), asks the
model for the sales insight of each, and writes it through omni-core
(``PUT /api/omni/internal/v1/conversation_insights/{id}``), which owns
``omni.conversation_insights``. A conversation is read by the model once per change; the night's
spend is capped.
"""

import json
from dataclasses import replace
from datetime import date
from typing import Any

import httpx
import pytest
from sqlalchemy import select
from sqlalchemy.orm import Session

from app import service_token
from app.config import Settings
from app.core_client import OmniCoreClient
from app.models import AiRun, AiRunStep, ConversationExtraction, LlmSettings
from app.privacy import person
from app.providers.base import ChatResult, Usage
from app.providers.fake import FakeChatProvider
from app.sales_extraction import NIGHTLY_HOUR_UTC, extract_workspace, workspaces_to_extract

SECRET = "s7-extraction-secret-for-tests-0123456789"
DAY = date(2026, 12, 17)


def conv(cid: int, stamp: str = "2026-12-17T10:00:00Z", text: str = "") -> dict[str, Any]:
    return {
        "conversation_id": cid,
        "last_activity_at": stamp,
        "messages": [
            {"role": "customer", "content": text or f"Do you have the Nova Book 14? ({cid})"},
            {"role": "assistant", "content": "Yes, 28,999 EGP."},
            {"role": "customer", "content": "Too expensive, maybe later."},
        ],
    }


class Core:
    def __init__(self, pages: list[list[dict[str, Any]]]) -> None:
        self.pages = pages
        self.switches: dict[str, bool] = {}
        self.gets: list[dict[str, str]] = []
        self.puts: list[tuple[int, dict[str, Any]]] = []
        self.gone: set[int] = set()

    def handler(self, request: httpx.Request) -> httpx.Response:
        token = request.headers["authorization"].removeprefix("Bearer ")
        claims = service_token.verify(token, SECRET, audience="omni-core", issuer="omni-ai")
        assert claims["account_id"] == 1
        if request.url.path.endswith("/workspace-switches"):  # Mask personal data (#28)
            return httpx.Response(200, json=self.switches)
        if "/sentiment/conversations/" in request.url.path:  # still there?
            gone = int(request.url.path.rsplit("/", 1)[-1]) in self.gone
            return httpx.Response(404 if gone else 200, json={})
        if request.method == "GET":
            assert request.url.path.endswith("/ai_extraction/conversations")
            params = dict(request.url.params)
            self.gets.append(params)
            index = int(params.get("after_id") or 0)
            items = self.pages[index] if index < len(self.pages) else []
            next_id = index + 1 if index + 1 < len(self.pages) else None
            return httpx.Response(200, json={"items": items, "next_after_id": next_id})
        assert request.method == "PUT"
        cid = int(request.url.path.rsplit("/", 1)[-1])
        self.puts.append((cid, json.loads(request.content)))
        return httpx.Response(200, json={"ok": True})


def client_for(core: Core) -> OmniCoreClient:
    settings = Settings(omni_service_token_secret=SECRET, omni_core_url="http://core.test")
    return OmniCoreClient(settings, httpx.Client(transport=httpx.MockTransport(core.handler)))


def configure(db: Session, account_id: int = 1, **kw: Any) -> None:
    kw.setdefault("sales_analysis", True)
    db.add(LlmSettings(account_id=account_id, chat_provider="fake", chat_model="fake", **kw))
    db.commit()


def insight(**kw: Any) -> ChatResult:
    value = {
        "classification": "abandoned_order",
        "root_cause": "price",
        "lead_score": 70,
        "sales_value": 28999,
        "currency": "EGP",
        "confidence": 0.8,
        "evidence": "Too expensive, maybe later.",
        **kw,
    }
    return ChatResult(json.dumps(value), usage=Usage(1000, 50))


def run(db: Session, core: Core, provider: FakeChatProvider, **kw: Any) -> dict[str, int]:
    return extract_workspace(
        db, 1, client_for(core), production=False, day=DAY, provider=(provider, "fake"), **kw
    )


def test_the_days_resolved_conversations_become_insights(db: Session) -> None:
    configure(db)
    core = Core([[conv(11)]])
    provider = FakeChatProvider([insight()])

    counts = run(db, core, provider)

    # The last 3 days (S7 review): a conversation that failed or was resolved late is read again
    # on the next nights; the per-conversation stamp stops repeats of unchanged ones.
    assert core.gets[0]["from"] == "2026-12-15T00:00:00Z"
    assert core.gets[0]["to"] == "2026-12-18T00:00:00Z"
    assert core.puts == [
        (
            11,
            {
                "classification": "abandoned_order",
                "root_cause": "price",
                "lead_score": 70,
                "sales_value_cents": 2_899_900,
                "currency": "EGP",
                "confidence": 0.8,
                "evidence": "Too expensive, maybe later.",
            },
        )
    ]
    assert counts["written"] == 1
    request = provider.requests[0]
    assert "Nova Book 14" not in request.system  # the conversation is data, in the user turn
    assert "Nova Book 14" in request.messages[0].content and request.tools == ()
    run_row = db.scalars(select(AiRun)).one()
    assert run_row.trigger == "extraction" and run_row.status == "replied"
    assert run_row.agent_id is None and run_row.account_id == 1


def test_an_unchanged_conversation_is_not_read_twice_and_a_changed_one_is(db: Session) -> None:
    configure(db)
    provider = FakeChatProvider([insight(), insight(lead_score=90)])
    run(db, Core([[conv(11)]]), provider)
    again = Core([[conv(11)]])
    counts = run(db, again, provider)
    assert counts["skipped"] == 1 and again.puts == [] and len(provider.requests) == 1

    changed = Core([[conv(11, stamp="2026-12-17T18:00:00Z")]])
    run(db, changed, provider)
    assert changed.puts[0][1]["lead_score"] == 90
    mark = db.scalars(select(ConversationExtraction)).one()
    assert mark.stamp == "2026-12-17T18:00:00Z" and mark.outcome == "written"


def test_every_conversation_gets_exactly_one_of_the_five_outcomes(db: Session) -> None:
    # Owner decision (wayfinder #22): a row for every extracted conversation, so the
    # classification donut shows the whole denominator.
    configure(db)
    outcomes = ["confirmed_sale", "inquiry_only", "not_sales", "still_open", "abandoned_order"]
    core = Core([[conv(100 + i) for i in range(len(outcomes))]])
    provider = FakeChatProvider(
        [insight(classification=c, root_cause="price", evidence=None) for c in outcomes]
    )

    counts = run(db, core, provider)

    assert counts == {"written": 5}
    assert [(body["classification"], body["root_cause"]) for _cid, body in core.puts] == [
        ("confirmed_sale", None),  # a root cause only for an abandoned order
        ("inquiry_only", None),
        ("not_sales", None),
        ("still_open", None),
        ("abandoned_order", "price"),
    ]
    assert {m.outcome for m in db.scalars(select(ConversationExtraction))} == {"written"}


def test_values_outside_the_taxonomy_fail_the_conversation_or_are_dropped(db: Session) -> None:
    configure(db)
    core = Core([[conv(13), conv(14), conv(15)]])
    provider = FakeChatProvider(
        [
            insight(
                classification="confirmed_sale",
                root_cause="rude agent",
                lead_score=150,
                sales_value=-5,
                currency="egp",
                confidence=3,
                evidence="I never said this",
            ),
            insight(classification="vip_customer"),  # not an outcome: failed, tried again
            insight(root_cause="rude agent"),  # an abandoned order needs one of the 8 causes
        ]
    )
    counts = run(db, core, provider)
    assert counts == {"written": 1, "failed": 2}
    assert core.puts == [
        (
            13,
            {
                "classification": "confirmed_sale",
                "root_cause": None,
                "lead_score": None,
                "sales_value_cents": None,
                "currency": None,
                "confidence": None,
                "evidence": None,  # not a sentence the customer wrote
            },
        )
    ]


@pytest.mark.parametrize("cause", ["other", "competitor"])
def test_other_and_competitor_need_a_sentence_quoted_from_the_customer(
    db: Session, cause: str
) -> None:
    configure(db)
    said = "I already bought it from another shop."
    core = Core([[conv(71, text=said), conv(72), conv(73)]])
    provider = FakeChatProvider(
        [
            insight(root_cause=cause, evidence=said),
            insight(root_cause=cause, evidence="Yes, 28,999 EGP."),  # the AI's words, not theirs
            insight(root_cause=cause, evidence=None),
        ]
    )
    counts = run(db, core, provider)
    assert counts == {"written": 1, "failed": 2}
    assert [(cid, body["root_cause"], body["evidence"]) for cid, body in core.puts] == [
        (71, cause, said)
    ]


def test_the_prompt_states_the_taxonomy_and_its_rules(db: Session) -> None:
    configure(db)
    provider = FakeChatProvider([insight()])
    run(db, Core([[conv(81)]]), provider)
    system = provider.requests[0].system
    for value in (
        "confirmed_sale",
        "abandoned_order",
        "inquiry_only",
        "not_sales",
        "still_open",
        "price",
        "out_of_stock",
        "payment_issue",
        "delivery_cost",
        "delivery_time",
        "competitor",
        "no_response",
        "other",
    ):
        assert f'"{value}"' in system, value
    assert "bought or will buy elsewhere" in system
    assert "a reason the customer gave wins" in system
    assert "never force" in system and "confidence" in system and "evidence" in system


def test_an_unreadable_answer_fails_that_conversation_only_and_it_is_tried_again(
    db: Session,
) -> None:
    configure(db)
    core = Core([[conv(15), conv(16)]])
    counts = run(db, core, FakeChatProvider([ChatResult("not json"), insight()]))
    assert counts["failed"] == 1 and counts["written"] == 1
    assert [cid for cid, _ in core.puts] == [16]
    # A failed conversation is never marked, so the next night asks again.
    marks = {m.conversation_id: m.outcome for m in db.scalars(select(ConversationExtraction))}
    assert marks == {16: "written"}
    retry = Core([[conv(15), conv(16)]])
    again = run(db, retry, FakeChatProvider([insight()]))
    assert again["written"] == 1 and again["skipped"] == 1
    assert [cid for cid, _ in retry.puts] == [15]


def test_a_cut_answer_is_not_recorded_as_an_insight(db: Session) -> None:
    configure(db)
    core = Core([[conv(15)]])
    cut = replace(insight(), stop_reason="max_tokens")
    assert run(db, core, FakeChatProvider([cut]))["failed"] == 1
    assert core.puts == []


def test_a_failed_write_to_omni_core_is_not_marked(db: Session) -> None:
    configure(db)

    class Refusing(Core):
        def handler(self, request: httpx.Request) -> httpx.Response:
            if request.method == "PUT":
                return httpx.Response(422, json={"ok": False, "error": "invalid_insight"})
            return super().handler(request)

    counts = run(db, Refusing([[conv(17)]]), FakeChatProvider([insight()]))
    assert counts["failed"] == 1
    assert db.scalars(select(ConversationExtraction)).all() == []


def test_pages_are_followed(db: Session) -> None:
    configure(db)
    core = Core([[conv(21)], [conv(22)]])
    run(db, core, FakeChatProvider([insight(), insight()]))
    assert [g.get("after_id") for g in core.gets] == [None, "1"]
    assert [cid for cid, _ in core.puts] == [21, 22]


def test_no_ai_provider_means_no_extraction(db: Session) -> None:
    core = Core([[conv(31)]])
    counts = extract_workspace(db, 1, client_for(core), production=False, day=DAY)
    assert counts == {"skipped_workspace": 1}
    assert core.gets == []


def test_the_nightly_cost_cap_stops_the_run(db: Session) -> None:
    configure(db)
    db.scalars(select(LlmSettings)).one().chat_provider = "anthropic"
    db.scalars(select(LlmSettings)).one().chat_model = "claude-opus-5-5"
    db.commit()
    core = Core([[conv(41), conv(42), conv(43)]])
    expensive = ChatResult(insight().text, usage=Usage(1_000_000, 0))  # 400 cents
    provider = FakeChatProvider([expensive, expensive, expensive])
    counts = run(db, core, provider, cost_cap_cents=500)
    assert len(provider.requests) == 2  # 400 c, then 800 c >= 500: stop
    assert counts["written"] == 2 and counts["capped"] == 1


def test_the_monthly_cap_also_stops_it(db: Session) -> None:
    configure(db, monthly_cost_cap_cents=1)
    db.add(AiRun(account_id=1, trigger="channel", status="replied", cost_microcents=2_000_000))
    db.commit()
    core = Core([[conv(51)]])
    provider = FakeChatProvider([insight()])
    counts = run(db, core, provider)
    assert provider.requests == [] and counts["capped"] == 1


def test_the_conversation_count_is_capped(db: Session) -> None:
    configure(db)
    core = Core([[conv(61), conv(62), conv(63)]])
    provider = FakeChatProvider([insight(), insight(), insight()])
    counts = run(db, core, provider, max_conversations=2)
    assert len(provider.requests) == 2 and counts["capped"] == 1


def test_only_workspaces_that_turned_it_on_are_queued(db: Session) -> None:
    configure(db, account_id=3)
    configure(db, account_id=1)
    configure(db, account_id=2, sales_analysis=False)
    assert workspaces_to_extract(db) == [1, 3]


def test_a_company_from_before_the_switch_keeps_what_it_uses(db: Session) -> None:
    configure(db, account_id=1, sales_analysis=None)
    configure(db, account_id=2, sales_analysis=None)
    configure(db, account_id=3, sales_analysis=False)
    for account in (1, 3):
        db.add(
            ConversationExtraction(
                account_id=account, conversation_id=9, stamp="s", outcome="written"
            )
        )
    db.commit()
    assert workspaces_to_extract(db) == [1]


def test_an_analysis_turned_off_after_it_was_queued_asks_nobody(db: Session) -> None:
    configure(db, sales_analysis=False)
    core, provider = Core([[conv(71)]]), FakeChatProvider([insight()])
    assert run(db, core, provider) == {"skipped_workspace": 1} and provider.requests == []


def test_the_beat_runs_the_extraction_every_night_at_one_utc() -> None:
    from app.celery_app import celery_app

    entry = celery_app.conf.beat_schedule["sales-extraction-nightly"]
    assert entry["task"] == "omni_ai.sales_extraction_nightly"
    schedule = entry["schedule"]
    assert schedule.hour == {NIGHTLY_HOUR_UTC} and schedule.minute == {0}
    assert NIGHTLY_HOUR_UTC == 1


@pytest.mark.parametrize("missing", ["items", "garbage"])
def test_a_broken_page_from_omni_core_ends_the_workspace_quietly(db: Session, missing: str) -> None:
    configure(db)

    def handler(request: httpx.Request) -> httpx.Response:
        if missing == "items":
            return httpx.Response(200, json={"next_after_id": None})
        return httpx.Response(500, text="boom")

    settings = Settings(omni_service_token_secret=SECRET, omni_core_url="http://core.test")
    core = OmniCoreClient(settings, httpx.Client(transport=httpx.MockTransport(handler)))
    counts = extract_workspace(
        db, 1, core, production=False, day=DAY, provider=(FakeChatProvider(), "fake")
    )
    assert counts.get("written", 0) == 0


def test_the_nightly_task_queues_yesterday_for_each_workspace(
    db: Session, monkeypatch: pytest.MonkeyPatch
) -> None:
    from app import sales_extraction_tasks as tasks

    configure(db, account_id=1)
    configure(db, account_id=4)
    monkeypatch.setattr(tasks, "_session_factory", lambda: lambda: db)
    monkeypatch.setattr(tasks, "previous_day", lambda: DAY)
    queued: list[tuple[int, str]] = []
    monkeypatch.setattr(
        tasks.sales_extraction_workspace, "delay", lambda a, d: queued.append((a, d))
    )
    assert tasks.sales_extraction_nightly() == 2
    assert queued == [(1, "2026-12-17"), (4, "2026-12-17")]

    seen: dict[str, Any] = {}

    def fake_extract(_db: Session, account_id: int, _core: Any, **kw: Any) -> dict[str, int]:
        seen.update(kw, account_id=account_id)
        return {"written": 0}

    monkeypatch.setattr(tasks, "extract_workspace", fake_extract)
    assert tasks.sales_extraction_workspace(4, "2026-12-17") == {"written": 0}
    assert seen["account_id"] == 4 and seen["day"] == DAY
    assert seen["cost_cap_cents"] == 500 and seen["max_conversations"] == 500


def test_a_number_omni_core_cut_in_half_never_reaches_the_model(db: Session) -> None:
    configure(db)
    number = "01012345678"  # fake
    # ``String#truncate(2000)``: 1997 characters and "...", the cut inside the number.
    tail = f"call me on {number[:-1]}"
    text = ("a " * 1000)[: 1996 - len(tail)] + " " + tail + "..."
    assert len(text) == 2000
    core = Core([[conv(11, text=text)]])
    core.switches = {"mask_personal_data": True}
    provider = FakeChatProvider([insight()])

    run(db, core, provider)

    assert number[:-1] not in provider.requests[0].messages[0].content


def test_every_nights_answer_is_found_when_the_customer_is_erased(db: Session) -> None:
    configure(db)
    provider = FakeChatProvider([insight(), insight(lead_score=90), ChatResult("Too expensive")])
    run(db, Core([[conv(11)]]), provider)
    run(db, Core([[conv(11, stamp="2026-12-17T11:00:00Z")]]), provider)
    run(db, Core([[conv(11, stamp="2026-12-17T12:00:00Z")]]), provider)  # unreadable: no mark
    assert len([s for s in db.scalars(select(AiRunStep)) if "expensive" in s.result_excerpt]) == 3

    assert person.purge(db, 1, conversation_ids=[11])

    db.expire_all()
    assert [s.result_excerpt for s in db.scalars(select(AiRunStep))] == [None] * 3
    assert all(r.cost_microcents is not None for r in db.scalars(select(AiRun)))


def test_nothing_is_kept_of_a_customer_erased_while_the_model_answered(db: Session) -> None:
    configure(db)
    core = Core([[conv(11), conv(12)]])
    core.gone = {11}

    counts = run(db, core, FakeChatProvider([insight(), insight()]))

    assert counts == {"failed": 1, "written": 1} and [cid for cid, _ in core.puts] == [12]
    kept = {
        r.conversation_id: s.result_excerpt
        for r, s in db.execute(
            select(AiRun, AiRunStep).join(AiRunStep, AiRunStep.run_id == AiRun.id)
        )
    }
    assert "expensive" not in (kept[11] or "") and "expensive" in kept[12]
