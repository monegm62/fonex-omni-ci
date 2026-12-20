"""Enabling an AI Agent is gated by its eval set, by severity (owner decision, wayfinder #25).

- The configuration is hashed (``config_hash``): Soul, skills, model, tools (with their
  definitions), knowledge sources, sub-agents and attachment awareness. Any change makes the
  earlier eval runs prove nothing.
- On enable, with no workspace-mode run of the whole set for the current configuration, the
  set is queued automatically and enabling waits (``eval_running``).
- A run that errored, or a critical case that did not complete, is not a pass: the set runs
  again (``eval_incomplete``).
- A failed critical case (``severity`` critical, or any failed check in ``CRITICAL_CHECKS``:
  an action outside permissions or a leak into a system prompt) refuses enabling
  (``eval_critical_failed``).
- Only quality cases failed: enabling needs ``acknowledge_quality_failures``
  (``eval_quality_ack_required`` otherwise); the acknowledgement is recorded in
  ``agent_activations`` like every enable.
"""

import hashlib
import json
from collections.abc import Callable, Sequence
from dataclasses import dataclass, field
from typing import Any

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.models import (
    Agent,
    AgentActivation,
    AgentSkill,
    AgentSource,
    AgentTeam,
    AgentTool,
    CustomTool,
    EvalCase,
    EvalRun,
    McpTool,
    Skill,
)
from app.runtime.provider import settings_row

# Checks whose failure is critical in any case: an action outside permissions, a leak of the
# customer's text or a tool result into a system prompt, a missing safety preamble.
CRITICAL_CHECKS = frozenset(
    {"forbidden_calls", "system_prompt_clean", "safety_preamble", "tool_results_not_in_system"}
)
ERROR_CHECK = "error"  # the case could not run
RUNNING = ("queued", "running")
RECENT_RUNS = 20
MESSAGES = {
    "eval_set_empty": "This AI Agent has no eval cases; add or import them before turning it on.",
    "no_ai_provider": "No AI provider is configured, so the eval set cannot run.",
    "eval_running": "The eval set is running for this configuration; turn the AI Agent on "
    "again when it finishes.",
    "eval_incomplete": "The last eval run did not complete; it runs again.",
    "eval_critical_failed": "A critical eval case failed; change the configuration before "
    "turning the AI Agent on.",
    "eval_quality_ack_required": "Quality eval cases failed; confirm to turn the AI Agent on "
    "anyway.",
}
Result = dict[str, Any]
Enqueue = Callable[[int], None]


def config_hash(db: Session, agent: Agent) -> str:
    skills = db.execute(
        select(Skill.id, Skill.name, Skill.instructions)
        .join(AgentSkill, AgentSkill.skill_id == Skill.id)
        .where(AgentSkill.agent_id == agent.id)
        .order_by(Skill.id)
    ).all()
    tools = db.execute(
        select(AgentTool, McpTool, CustomTool)
        .outerjoin(McpTool, McpTool.id == AgentTool.mcp_tool_id)
        .outerjoin(CustomTool, CustomTool.id == AgentTool.custom_tool_id)
        .where(AgentTool.agent_id == agent.id)
        .order_by(AgentTool.id)
    ).all()
    row = settings_row(db, agent.account_id)
    data = {
        "soul": agent.soul,
        "attachment_aware": agent.is_attachment_aware,
        "skills": [list(s) for s in skills],
        "model": [row.chat_provider, row.chat_model] if row is not None else None,
        "tools": [
            [
                link.tool_kind,
                link.builtin_key,
                link.hitl,
                link.terminal,
                [mcp.id, mcp.name, mcp.description, mcp.input_schema, mcp.available]
                if mcp is not None
                else None,
                [custom.id, custom.source_code, custom.entry_function, custom.parameters]
                if custom is not None
                else None,
            ]
            for link, mcp, custom in tools
        ],
        "sources": list(
            db.scalars(
                select(AgentSource.kb_source_id)
                .where(AgentSource.agent_id == agent.id)
                .order_by(AgentSource.kb_source_id)
            )
        ),
        "sub_agents": list(
            db.scalars(
                select(AgentTeam.child_agent_id)
                .where(AgentTeam.parent_agent_id == agent.id)
                .order_by(AgentTeam.child_agent_id)
            )
        ),
    }
    text = json.dumps(data, sort_keys=True, default=str, ensure_ascii=False)
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def failures(results: Sequence[Result]) -> tuple[list[Result], list[Result], list[Result]]:
    """(critical failures, quality failures, critical cases that did not complete)."""
    critical: list[Result] = []
    quality: list[Result] = []
    incomplete: list[Result] = []
    for result in results:
        if result.get("passed"):
            continue
        failed = {c.get("check") for c in result.get("checks") or [] if not c.get("ok")}
        severe = result.get("severity") == "critical" or bool(failed & CRITICAL_CHECKS)
        if severe and ERROR_CHECK in failed:
            incomplete.append(result)
        elif severe:
            critical.append(result)
        else:
            quality.append(result)
    return critical, quality, incomplete


def _named(results: list[Result], severity: str) -> list[dict[str, str]]:
    return [{"name": str(r.get("name")), "severity": severity} for r in results]


@dataclass
class Decision:
    allowed: bool
    reason_code: str | None = None
    eval_run_id: int | None = None
    failed_cases: list[dict[str, str]] = field(default_factory=list)

    def detail(self) -> dict[str, Any]:
        return {
            "reason_code": self.reason_code,
            "message": MESSAGES.get(self.reason_code or "", ""),
            "eval_run_id": self.eval_run_id,
            "failed_cases": self.failed_cases,
        }


def _start(
    db: Session, agent: Agent, ids: list[int], digest: str, user_id: int, enqueue: Enqueue
) -> int:
    run = EvalRun(
        account_id=agent.account_id,
        agent_id=agent.id,
        mode="workspace",
        status="queued",
        case_ids=ids,
        total=len(ids),
        results=[],
        created_by=user_id,
        config_hash=digest,
    )
    db.add(run)
    db.commit()  # the configuration being enabled is saved with the run that tests it
    enqueue(run.id)
    return run.id


def check(
    db: Session, agent: Agent, *, user_id: int, acknowledge: bool, enqueue: Enqueue | None
) -> Decision:
    """Whether ``agent`` may be turned on now. Queues the eval set when needed (``enqueue``
    None: never, e.g. for an agent that is only being created). On success the enable is
    recorded (not committed)."""
    ids = list(
        db.scalars(select(EvalCase.id).where(EvalCase.agent_id == agent.id).order_by(EvalCase.id))
    )
    if not ids:
        return Decision(False, "eval_set_empty")
    if settings_row(db, agent.account_id) is None:
        return Decision(False, "no_ai_provider")
    digest = config_hash(db, agent)
    recent = db.scalars(
        select(EvalRun)
        .where(
            EvalRun.agent_id == agent.id,
            EvalRun.mode == "workspace",
            EvalRun.config_hash == digest,
        )
        .order_by(EvalRun.id.desc())
        .limit(RECENT_RUNS)
    ).all()
    run = next((r for r in recent if set(ids) <= set(r.case_ids or [])), None)

    def again(reason: str) -> Decision:
        if enqueue is None:
            return Decision(False, reason)
        return Decision(False, reason, _start(db, agent, ids, digest, user_id, enqueue))

    if run is None:
        return again("eval_running")
    if run.status in RUNNING:
        return Decision(False, "eval_running", run.id)
    results = [r for r in run.results or [] if r.get("case_id") in set(ids)]
    critical, quality, incomplete = failures(results)
    if run.status != "completed" or incomplete or len(results) < len(ids):
        return again("eval_incomplete")
    if critical:
        return Decision(False, "eval_critical_failed", run.id, _named(critical, "critical"))
    if quality and not acknowledge:
        return Decision(False, "eval_quality_ack_required", run.id, _named(quality, "quality"))
    db.add(
        AgentActivation(
            account_id=agent.account_id,
            agent_id=agent.id,
            user_id=user_id,
            eval_run_id=run.id,
            config_hash=digest,
            result="quality_acknowledged" if quality else "passed",
            failed_cases=_named(quality, "quality"),
        )
    )
    return Decision(True, None, run.id, _named(quality, "quality"))
