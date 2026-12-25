"""AI analytics (Phase 7 S7, owner idea 9): what the AI Agents did in a workspace between two
days in the workspace's time zone (owner decision, wayfinder #23), from ``ai_runs`` and
``ai_run_steps``.

Definitions (each one goes into the screen's (i) popover when the dashboard is built):
- handled: conversations with at least one channel or Trigger Agent run in the range;
- handed over: handled conversations with a run that handed over, or a channel run that
  failed (a failed channel run hands the conversation to people; a failed Trigger Agent run
  only tells its flow); contained = handled - handed over;
- handover reasons: those runs counted by ``ai_runs.reason_code``;
- unanswered: runs whose question found no Knowledge Base hit (and no other tool helped) or
  whose reply said the AI Agent does not know (``ai_runs.unanswered``), and Agent Assist
  drafts withheld for want of a source (trigger ``assist``), the latest 100 listed;
  only those runs keep the question text, cleared after OMNI_AI_QUESTION_RETENTION_DAYS
  (``purge_questions``);
- cost: every run in the range (Test Chat, evals and the nightly extraction included) by AI
  Agent, channel (omni-core inbox) and trigger;
- tools: per tool, its calls and failed calls only, no cost (owner decision, wayfinder #24:
  cost stays per AI Agent and per channel so the numbers add up).
"""

from datetime import UTC, date, datetime, time, timedelta
from typing import Any
from zoneinfo import ZoneInfo

from sqlalchemy import and_, case, func, or_, select, update
from sqlalchemy.orm import Session

from app.models import Agent, AiRun, AiRunStep, AiSession, AssistSuggestion
from app.runtime.costs import to_cents

MAX_DAYS = 92
MAX_UNANSWERED_ITEMS = 100
CONVERSATION_TRIGGERS = ("channel", "flow")


def _handed_over() -> Any:
    """A run that handed the conversation to people: a handover, or a failed channel run."""
    return or_(
        AiRun.status == "handover", and_(AiRun.status == "failed", AiRun.trigger == "channel")
    )


def _bounds(start: date, end: date, zone: str) -> tuple[datetime, datetime]:
    """The range's first and after-last instants in UTC, days counted in ``zone``."""
    local = ZoneInfo(zone)
    return (
        datetime.combine(start, time(0), tzinfo=local).astimezone(UTC),
        datetime.combine(end + timedelta(days=1), time(0), tzinfo=local).astimezone(UTC),
    )


def _label(name: str) -> str:
    return name.split("__", 1)[1] if "__" in name else name


def report(
    db: Session,
    account_id: int,
    start: date,
    end: date,
    agent_id: int | None = None,
    zone: str = "UTC",
) -> dict[str, Any]:
    """``zone``: the workspace's time zone; ``from`` and ``to`` are days in it."""
    low, high = _bounds(start, end, zone)

    def runs(query: Any) -> Any:
        query = query.where(
            AiRun.account_id == account_id, AiRun.started_at >= low, AiRun.started_at < high
        )
        return query.where(AiRun.agent_id == agent_id) if agent_id is not None else query

    # Every figure is counted in SQL; only the latest MAX_UNANSWERED_ITEMS rows are read.
    conversation = AiSession.conversation_id
    handled, handed = db.execute(
        runs(
            select(
                func.count(func.distinct(conversation)),
                func.count(func.distinct(case((_handed_over(), conversation)))),
            )
            .select_from(AiRun)
            .join(AiSession, AiSession.id == AiRun.session_id)
            .where(
                AiRun.trigger.in_(CONVERSATION_TRIGGERS),
                AiSession.account_id == account_id,
                conversation.is_not(None),
            )
        )
    ).one()

    # Grouped by the plain column: PostgreSQL rejects a grouped expression that holds a bind value.
    reasons = db.execute(
        runs(
            select(AiRun.reason_code, func.count())
            .where(AiRun.trigger.in_(CONVERSATION_TRIGGERS), _handed_over())
            .group_by(AiRun.reason_code)
        )
    ).all()

    kinds = db.execute(
        runs(
            select(AiRun.unanswered, func.count())
            .where(AiRun.unanswered.is_not(None))
            .group_by(AiRun.unanswered)
        )
    ).all()
    # An Agent Assist knowledge gap has no AI session: its conversation is the suggestion's.
    asked_in = func.coalesce(conversation, AssistSuggestion.conversation_id)
    latest = db.execute(
        runs(
            select(AiRun, asked_in)
            .outerjoin(AiSession, AiSession.id == AiRun.session_id)
            .outerjoin(AssistSuggestion, AssistSuggestion.run_id == AiRun.id)
            .where(AiRun.unanswered.is_not(None))
            .order_by(AiRun.started_at.desc(), AiRun.id.desc())
            .limit(MAX_UNANSWERED_ITEMS)
        )
    ).all()

    return {
        "from": start.isoformat(),
        "to": end.isoformat(),
        "timezone": zone,
        "conversations": {
            "handled": int(handled),
            "contained": int(handled) - int(handed),
            "handed_over": int(handed),
        },
        "handover_reasons": [
            {"code": code, "count": count}
            for code, count in sorted(
                ((code or "unknown", count) for code, count in reasons), key=lambda r: (-r[1], r[0])
            )
        ],
        "unanswered": {
            "total": sum(int(count) for _kind, count in kinds),
            "by_kind": {kind: int(count) for kind, count in sorted(kinds)},
            "items": [
                {
                    "run_id": run.id,
                    "conversation_id": conversation_id,
                    "agent_id": run.agent_id,
                    "inbox_id": run.inbox_id,
                    "kind": run.unanswered,
                    "trigger": run.trigger,
                    "question": run.question,
                    "at": run.started_at.isoformat() if run.started_at else None,
                }
                for run, conversation_id in latest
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
    failed = case((AiRunStep.result_excerpt.like('{"error"%'), 1), else_=0)
    steps = db.execute(
        runs(
            select(AiRunStep.tool_name, func.count(), func.coalesce(func.sum(failed), 0))
            .select_from(AiRun)
            .join(AiRunStep, AiRunStep.run_id == AiRun.id)
            .where(
                AiRunStep.kind.in_(("tool_result", "kb_search")),
                AiRunStep.tool_name.is_not(None),
                AiRunStep.tool_name != "grounding",
            )
            .group_by(AiRunStep.tool_name)
        )
    ).all()
    # One row per tool name the model saw; two servers' tools of one name are one tool here.
    tools: dict[str, dict[str, Any]] = {}
    for name, calls, failures in steps:
        tool = _label(name)
        row = tools.setdefault(tool, {"tool": tool, "calls": 0, "failures": 0})
        row["calls"] += int(calls)
        row["failures"] += int(failures)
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
        "by_tool": sorted(tools.values(), key=lambda r: (-r["calls"], r["tool"])),
    }


def purge_questions(db: Session, *, days: int, now: datetime | None = None) -> int:
    """Clears the question text of runs that started more than ``days`` ago (the run, its
    ``unanswered`` kind and its cost stay). Returns how many runs were cleared."""
    cutoff = (now or datetime.now(UTC)) - timedelta(days=days)
    result = db.execute(
        update(AiRun)
        .where(AiRun.question.is_not(None), AiRun.started_at < cutoff)
        .values(question=None)
        .execution_options(synchronize_session=False)
    )
    db.commit()
    return int(getattr(result, "rowcount", 0) or 0)
