"""AI analytics (Phase 7 S7, owner idea 9): what the AI Agents did in a workspace between two
UTC days, from ``ai_runs`` and ``ai_run_steps``.

Definitions (each one goes into the screen's (i) popover when the dashboard is built):
- handled: conversations with at least one channel or Trigger Agent run in the range;
- handed over: handled conversations with a run that handed over or failed (a failed channel
  run hands the conversation to people); contained = handled - handed over;
- handover reasons: those runs counted by ``ai_runs.reason_code``;
- unanswered: runs whose question found no Knowledge Base hit (and no other tool helped) or
  whose reply said the AI Agent does not know (``ai_runs.unanswered``), the latest 100 listed;
- cost: every run in the range (Test Chat, evals and the nightly extraction included) by AI
  Agent, channel (omni-core inbox), trigger, and tool; a tool's cost is the cost of the runs
  that called it (a run calling two tools counts for both).
"""

from collections import Counter
from datetime import UTC, date, datetime, time, timedelta
from typing import Any

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.models import Agent, AiRun, AiRunStep, AiSession
from app.runtime.costs import to_cents

MAX_DAYS = 92
MAX_UNANSWERED_ITEMS = 100
CONVERSATION_TRIGGERS = ("channel", "flow")
HANDED_OVER = ("handover", "failed")


def _bounds(start: date, end: date) -> tuple[datetime, datetime]:
    return (
        datetime.combine(start, time(0), tzinfo=UTC),
        datetime.combine(end + timedelta(days=1), time(0), tzinfo=UTC),
    )


def _label(name: str) -> str:
    return name.split("__", 1)[1] if "__" in name else name


def report(
    db: Session, account_id: int, start: date, end: date, agent_id: int | None = None
) -> dict[str, Any]:
    low, high = _bounds(start, end)

    def runs(query: Any) -> Any:
        query = query.where(
            AiRun.account_id == account_id, AiRun.started_at >= low, AiRun.started_at < high
        )
        return query.where(AiRun.agent_id == agent_id) if agent_id is not None else query

    conversation_runs = runs(
        select(AiSession.conversation_id, AiRun.status)
        .join(AiSession, AiSession.id == AiRun.session_id)
        .where(
            AiRun.trigger.in_(CONVERSATION_TRIGGERS),
            AiSession.account_id == account_id,
            AiSession.conversation_id.is_not(None),
        )
    )
    handled: set[int] = set()
    handed: set[int] = set()
    for conversation_id, status in db.execute(conversation_runs):
        handled.add(conversation_id)
        if status in HANDED_OVER:
            handed.add(conversation_id)

    reasons = db.execute(
        runs(
            select(func.coalesce(AiRun.reason_code, "unknown"), func.count())
            .where(AiRun.trigger.in_(CONVERSATION_TRIGGERS), AiRun.status.in_(HANDED_OVER))
            .group_by(func.coalesce(AiRun.reason_code, "unknown"))
        )
    ).all()

    unanswered_rows = db.execute(
        runs(
            select(AiRun, AiSession.conversation_id)
            .outerjoin(AiSession, AiSession.id == AiRun.session_id)
            .where(AiRun.unanswered.is_not(None))
            .order_by(AiRun.started_at.desc(), AiRun.id.desc())
        )
    ).all()
    kinds = Counter(run.unanswered for run, _conv in unanswered_rows)

    return {
        "from": start.isoformat(),
        "to": end.isoformat(),
        "conversations": {
            "handled": len(handled),
            "contained": len(handled - handed),
            "handed_over": len(handed),
        },
        "handover_reasons": [
            {"code": code, "count": count}
            for code, count in sorted(reasons, key=lambda r: (-r[1], r[0]))
        ],
        "unanswered": {
            "total": len(unanswered_rows),
            "by_kind": dict(sorted(kinds.items())),
            "items": [
                {
                    "run_id": run.id,
                    "conversation_id": conversation_id,
                    "agent_id": run.agent_id,
                    "inbox_id": run.inbox_id,
                    "kind": run.unanswered,
                    "question": run.question,
                    "at": run.started_at.isoformat() if run.started_at else None,
                }
                for run, conversation_id in unanswered_rows[:MAX_UNANSWERED_ITEMS]
            ],
        },
        "cost": _cost(db, runs),
    }


def _money(row: dict[str, Any], microcents: int) -> dict[str, Any]:
    return {**row, "cost_microcents": microcents, "cost_cents": to_cents(microcents)}


def _cost(db: Session, runs: Any) -> dict[str, Any]:
    total = int(db.scalar(runs(select(func.coalesce(func.sum(AiRun.cost_microcents), 0)))) or 0)
    spent = func.coalesce(func.sum(AiRun.cost_microcents), 0)
    by_agent = db.execute(
        runs(
            select(AiRun.agent_id, Agent.name, func.count(), spent)
            .outerjoin(Agent, Agent.id == AiRun.agent_id)
            .group_by(AiRun.agent_id, Agent.name)
        )
    ).all()
    by_channel = db.execute(
        runs(
            select(AiRun.inbox_id, func.count(), spent)
            .where(AiRun.inbox_id.is_not(None))
            .group_by(AiRun.inbox_id)
        )
    ).all()
    by_trigger = db.execute(
        runs(select(AiRun.trigger, func.count(), spent).group_by(AiRun.trigger))
    ).all()
    steps = db.execute(
        runs(
            select(AiRun.id, AiRun.cost_microcents, AiRunStep.tool_name, AiRunStep.result_excerpt)
            .join(AiRunStep, AiRunStep.run_id == AiRun.id)
            .where(
                AiRunStep.kind.in_(("tool_result", "kb_search")),
                AiRunStep.tool_name.is_not(None),
                AiRunStep.tool_name != "grounding",
            )
        )
    ).all()
    tools: dict[str, dict[str, Any]] = {}
    tool_runs: dict[str, dict[int, int]] = {}
    for run_id, cost, name, excerpt in steps:
        tool = _label(name)
        row = tools.setdefault(tool, {"tool": tool, "calls": 0, "failures": 0})
        row["calls"] += 1
        row["failures"] += 1 if (excerpt or "").startswith('{"error"') else 0
        tool_runs.setdefault(tool, {})[run_id] = int(cost or 0)
    return {
        "total_microcents": total,
        "total_cents": to_cents(total),
        "by_agent": [
            _money({"agent_id": agent_id, "agent_name": name, "runs": count}, int(cost))
            for agent_id, name, count, cost in sorted(by_agent, key=lambda r: -int(r[3]))
        ],
        "by_channel": [
            _money({"inbox_id": inbox_id, "runs": count}, int(cost))
            for inbox_id, count, cost in sorted(by_channel, key=lambda r: -int(r[2]))
        ],
        "by_trigger": [
            _money({"trigger": trigger, "runs": count}, int(cost))
            for trigger, count, cost in sorted(by_trigger, key=lambda r: -int(r[2]))
        ],
        "by_tool": sorted(
            (
                {**row, "runs_cost_microcents": sum(tool_runs[name].values())}
                for name, row in tools.items()
            ),
            key=lambda r: (-r["runs_cost_microcents"], r["tool"]),
        ),
    }
