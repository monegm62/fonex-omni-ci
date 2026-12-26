"""Phase 7 S7 (owner idea 9): AI analytics per workspace and date range.

``GET /v1/analytics/ai?from&to[&agent_id]`` (Supervisor and above): conversations the AI handled,
contained vs handed over, handover reasons, unanswered questions and cost per AI Agent, channel
and tool. Days are in the workspace's time zone (UTC unless omni-core names another).
"""

from datetime import UTC, datetime
from typing import Any

from fastapi.testclient import TestClient
from sqlalchemy import event
from sqlalchemy.engine import Engine
from sqlalchemy.orm import Session
from test_channel_runtime import Access, make_agent, ui

from app.models import AiRun, AiRunStep, AiSession

URL = "/v1/analytics/ai"
DAY = datetime(2026, 12, 17, 12, tzinfo=UTC)


def session(db: Session, conversation_id: int, account_id: int = 1) -> AiSession:
    row = AiSession(account_id=account_id, conversation_id=conversation_id, state={})
    db.add(row)
    db.commit()
    return row


def ai_run(db: Session, **kw: Any) -> AiRun:
    row = AiRun(
        account_id=kw.pop("account_id", 1),
        trigger=kw.pop("trigger", "channel"),
        status=kw.pop("status", "replied"),
        started_at=kw.pop("started_at", DAY),
        **kw,
    )
    db.add(row)
    db.commit()
    return row


def step(db: Session, run: AiRun, ordinal: int, kind: str, name: str, excerpt: str = "") -> None:
    db.add(
        AiRunStep(run_id=run.id, ordinal=ordinal, kind=kind, tool_name=name, result_excerpt=excerpt)
    )
    db.commit()


def get(client: TestClient, **params: Any) -> Any:
    return client.get(
        URL, params={"from": "2026-12-17", "to": "2026-12-17", **params}, headers=ui()
    )


def seed(db: Session) -> dict[str, Any]:
    sales = make_agent(db, name="Sales")
    support = make_agent(db, name="Support")
    a, b, c = session(db, 101), session(db, 102), session(db, 103)
    r1 = ai_run(
        db,
        agent_id=sales.id,
        session_id=a.id,
        inbox_id=5,
        cost_microcents=3_000_000,
        question="price of Nova Book?",
    )
    step(db, r1, 1, "tool_call", "demo_store__check_items")
    step(db, r1, 2, "tool_result", "demo_store__check_items", '{"status": "ok"}')
    ai_run(
        db,
        agent_id=sales.id,
        session_id=a.id,
        inbox_id=5,
        cost_microcents=1_000_000,
        unanswered="no_kb_hit",
        question="Do you sell fridges?",
    )
    r3 = ai_run(
        db,
        agent_id=sales.id,
        session_id=b.id,
        inbox_id=6,
        status="handover",
        reason_code="agent_handover",
        cost_microcents=2_000_000,
    )
    step(db, r3, 1, "tool_result", "demo_store__cancel_order", '{"error": "refused"}')
    step(db, r3, 2, "tool_result", "handover", '{"ok": true}')
    ai_run(
        db,
        agent_id=support.id,
        session_id=c.id,
        inbox_id=6,
        status="failed",
        reason_code="provider_error",
        unanswered=None,
    )
    ai_run(
        db,
        agent_id=support.id,
        session_id=c.id,
        inbox_id=6,
        status="replied",
        unanswered="model_unsure",
        question="Who is the CEO?",
        cost_microcents=500_000,
    )
    # Not counted as conversations: Test Chat, the extraction, another day, another workspace.
    ai_run(db, agent_id=sales.id, trigger="test", cost_microcents=100_000)
    ai_run(db, trigger="extraction", cost_microcents=200_000)
    ai_run(db, agent_id=sales.id, session_id=a.id, started_at=datetime(2026, 12, 18, 1, tzinfo=UTC))
    ai_run(db, account_id=2, agent_id=sales.id, cost_microcents=9_000_000)
    return {"sales": sales, "support": support}


def test_containment_handover_reasons_unanswered_and_cost(client: TestClient, db: Session) -> None:
    agents = seed(db)
    res = get(client)
    assert res.status_code == 200, res.text
    out = res.json()

    assert out["from"] == "2026-12-17" and out["to"] == "2026-12-17"
    assert out["conversations"] == {"handled": 3, "contained": 1, "handed_over": 2}
    assert out["handover_reasons"] == [
        {"code": "agent_handover", "count": 1},
        {"code": "provider_error", "count": 1},
    ]
    unanswered = out["unanswered"]
    assert unanswered["total"] == 2
    assert unanswered["by_kind"] == {"model_unsure": 1, "no_kb_hit": 1}
    assert {i["question"] for i in unanswered["items"]} == {
        "Do you sell fridges?",
        "Who is the CEO?",
    }
    assert {i["conversation_id"] for i in unanswered["items"]} == {101, 103}

    cost = out["cost"]
    assert cost["total_microcents"] == 6_800_000 and cost["total_cents"] == 7
    by_agent = {r["agent_name"]: r for r in cost["by_agent"]}
    assert by_agent["Sales"]["cost_microcents"] == 6_100_000 and by_agent["Sales"]["runs"] == 4
    assert by_agent["Support"]["cost_microcents"] == 500_000
    assert by_agent[None]["cost_microcents"] == 200_000  # the nightly extraction
    assert by_agent["Sales"]["agent_id"] == agents["sales"].id
    by_channel = {r["inbox_id"]: r for r in cost["by_channel"]}
    assert by_channel[5]["cost_microcents"] == 4_000_000 and by_channel[6]["runs"] == 3
    # Owner decision (wayfinder #24): per tool only call and failure counts, no cost; cost is
    # per AI Agent and per channel, so the numbers add up.
    by_tool = {r["tool"]: r for r in cost["by_tool"]}
    assert by_tool["check_items"] == {"tool": "check_items", "calls": 1, "failures": 0}
    assert by_tool["cancel_order"]["failures"] == 1
    assert by_tool["handover"]["calls"] == 1
    by_trigger = {r["trigger"]: r["cost_microcents"] for r in cost["by_trigger"]}
    assert by_trigger == {"channel": 6_500_000, "test": 100_000, "extraction": 200_000}


def test_one_agent_can_be_picked(client: TestClient, db: Session) -> None:
    agents = seed(db)
    out = get(client, agent_id=agents["support"].id).json()
    assert out["conversations"] == {"handled": 1, "contained": 0, "handed_over": 1}
    assert out["cost"]["total_microcents"] == 500_000


def test_supervisors_read_agents_do_not_and_ranges_are_checked(
    client: TestClient, db: Session, access: Access
) -> None:
    access.members[1] = "supervisor"
    assert get(client).status_code == 200
    access.members[1] = "agent"
    assert get(client).status_code == 403
    access.members[1] = "admin"
    assert get(client, to="2026-12-16").status_code == 422
    assert get(client, **{"from": "2026-01-01", "to": "2026-12-31"}).status_code == 422
    assert client.get(URL, headers=ui()).status_code == 422


def test_an_empty_range_is_all_zero(client: TestClient, db: Session) -> None:
    out = get(client).json()
    assert out["conversations"] == {"handled": 0, "contained": 0, "handed_over": 0}
    assert out["unanswered"] == {"total": 0, "by_kind": {}, "items": []}
    assert out["cost"]["total_microcents"] == 0 and out["cost"]["by_tool"] == []


def test_a_failed_flow_run_is_not_a_handover(client: TestClient, db: Session) -> None:
    # A failed channel run hands the conversation to people; a failed Trigger Agent run only
    # tells the flow, which decides what happens next (S7 review).
    agent = make_agent(db)
    flow = session(db, 201)
    ai_run(db, agent_id=agent.id, session_id=flow.id, trigger="flow", status="failed")
    ai_run(db, agent_id=agent.id, session_id=flow.id, trigger="flow", status="replied")
    handed = session(db, 202)
    ai_run(db, agent_id=agent.id, session_id=handed.id, trigger="flow", status="handover")

    out = get(client).json()

    assert out["conversations"] == {"handled": 2, "contained": 1, "handed_over": 1}
    assert out["handover_reasons"] == [{"code": "unknown", "count": 1}]


def test_the_report_counts_in_sql_and_never_reads_every_row(
    client: TestClient, db: Session, engine: Engine
) -> None:
    seed(db)
    agent = make_agent(db, name="Busy")
    for index in range(150):
        db.add(
            AiRun(
                account_id=1,
                agent_id=agent.id,
                trigger="channel",
                status="replied",
                started_at=DAY,
                unanswered="no_kb_hit",
                question=f"question {index}",
            )
        )
    db.commit()
    statements: list[str] = []

    def record(_conn: Any, _cursor: Any, statement: str, *_args: Any) -> None:
        statements.append(statement)

    event.listen(engine, "before_cursor_execute", record)
    try:
        out = get(client).json()
    finally:
        event.remove(engine, "before_cursor_execute", record)

    assert out["unanswered"]["total"] == 152 and len(out["unanswered"]["items"]) == 100
    assert out["unanswered"]["by_kind"] == {"model_unsure": 1, "no_kb_hit": 151}
    reads = [s for s in statements if s.lstrip().upper().startswith("SELECT")]
    unbounded = [
        s for s in reads if not any(word in s.lower() for word in ("count(", "sum(", "limit "))
    ]
    assert reads and unbounded == []


def test_days_follow_the_workspace_time_zone(
    client: TestClient, db: Session, access: Access
) -> None:
    # Owner decision (wayfinder #23): like every other report. Cairo is UTC+2 in December.
    access.timezones[1] = "Africa/Cairo"
    agent = make_agent(db)
    for hour, cost in ((datetime(2026, 12, 16, 21, 30), 1), (datetime(2026, 12, 16, 22, 30), 10)):
        ai_run(db, agent_id=agent.id, started_at=hour.replace(tzinfo=UTC), cost_microcents=cost)
    ai_run(
        db,
        agent_id=agent.id,
        started_at=datetime(2026, 12, 17, 22, 30, tzinfo=UTC),
        cost_microcents=100,
    )

    out = get(client).json()

    # 2026-12-17 in Cairo = 16 Dec 22:00 UTC to 17 Dec 22:00 UTC.
    assert out["timezone"] == "Africa/Cairo"
    assert out["cost"]["total_microcents"] == 10
