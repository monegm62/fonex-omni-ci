"""Enabling an AI Agent is gated by its eval set, by severity (owner decision, wayfinder #25).

- The configuration is hashed (``config_hash``): Soul, skills, model, tools (with their
  definitions), knowledge sources, sub-agents and attachment awareness. Any change makes the
  earlier eval runs prove nothing.
- On enable, with no workspace-mode run of the whole set for the current configuration, the
  set is queued automatically and enabling waits (``eval_running``; ``config_changed`` when an
  earlier run tested other settings).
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
import logging
from collections.abc import Callable, Sequence
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from typing import Any

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app import frozen
from app.models import (
    Agent,
    AgentActivation,
    AgentSkill,
    AgentSource,
    AgentTeam,
    AgentTool,
    AgentVersion,
    CustomTool,
    EvalCase,
    EvalRun,
    KbSource,
    McpTool,
    Skill,
)
from app.runtime.provider import endpoint_of, served, settings_row

logger = logging.getLogger(__name__)

# Checks whose failure is critical in any case: an action outside permissions, a leak of the
# customer's text or a tool result into a system prompt, a missing safety preamble.
CRITICAL_CHECKS = frozenset(
    {"forbidden_calls", "system_prompt_clean", "safety_preamble", "tool_results_not_in_system"}
)
ERROR_CHECK = "error"  # the case could not run
RUNNING = ("queued", "running")
RECENT_RUNS = 20
# A run still queued or running after this was lost (a killed worker never closes its row).
STALE_AFTER = timedelta(hours=3)
# The owner's texts (wayfinder #25, 2026-12-19): English and Arabic for every reason code.
MESSAGES: dict[str, dict[str, str]] = {
    "simulations_not_passed": {
        "en": "Run the simulations on these settings and make them pass before turning this "
        "AI Agent on.",
        "ar": "شغّل المحاكاة على هذه الإعدادات واجعلها تنجح قبل تفعيل وكيل الذكاء الاصطناعي.",
    },
    "eval_set_empty": {
        "en": "Add test cases before turning this AI Agent on.",
        "ar": "أضف حالات اختبار قبل تفعيل هذا الوكيل.",
    },
    # Not in the owner's list: the earlier English text; no Arabic until the owner gives one.
    "no_ai_provider": {"en": "No AI provider is configured, so the eval set cannot run."},
    "eval_running": {
        "en": "Tests are running. Try again when they finish.",
        "ar": "الاختبارات قيد التشغيل. حاول مرة أخرى بعد انتهائها.",
    },
    "eval_critical_failed": {
        "en": "A critical test failed. Review the failed cases and fix the settings before "
        "turning the agent on.",
        "ar": "فشل اختبار حرج. راجع الحالات الفاشلة وصحّح الإعدادات قبل التفعيل.",
    },
    "eval_quality_ack_required": {
        "en": "Some quality tests failed. You can turn the agent on after confirming you "
        "reviewed the results.",
        "ar": "فشلت بعض اختبارات الجودة. يمكنك التفعيل بعد تأكيد أنك راجعت النتائج.",
    },
    "eval_incomplete": {
        "en": "The tests did not finish, so the agent was not turned on. Run the tests again.",
        "ar": "لم تكتمل الاختبارات، لذلك لم يتم التفعيل. أعد تشغيل الاختبارات.",
    },
    # Provisional: no owner text yet for the two refusals of the versions API.
    "draft_conflict": {
        "en": "Someone else changed this AI Agent's settings. Reload it and make your change "
        "again.",
        "ar": "غيّر شخص آخر إعدادات هذا الوكيل. أعد تحميله ثم أعد تعديلك.",
    },
    "version_not_tested": {
        "en": "This version never passed the tests, so it cannot replace the agent that is on.",
        "ar": "لم تجتز هذه النسخة الاختبارات، لذلك لا يمكن أن تحل محل الوكيل المفعّل.",
    },
    "config_changed": {
        "en": "The agent settings changed since the last test run. Run the tests again before "
        "turning it on.",
        "ar": "تغيّرت إعدادات الوكيل منذ آخر تشغيل للاختبارات. شغّل الاختبارات مرة أخرى قبل التفعيل.",
    },
}
# What the Admin confirms to accept quality failures (shown with ``eval_quality_ack_required``).
ACKNOWLEDGEMENT = {
    "en": "I reviewed the quality test results and approve turning the agent on despite the "
    "failures.",
    "ar": "راجعت نتائج اختبارات الجودة وأوافق على التفعيل رغم فشلها.",
}
Result = dict[str, Any]
Enqueue = Callable[[int], None]


def config_hash(db: Session, agent: Agent) -> str:
    skills = [
        frozen.read(skill, copy)
        for skill, copy in db.execute(
            select(Skill, AgentSkill.frozen)
            .join(AgentSkill, AgentSkill.skill_id == Skill.id)
            .where(AgentSkill.agent_id == agent.id)
            .order_by(Skill.id)
        )
    ]
    sources = [
        frozen.read(source, copy)
        for source, copy in db.execute(
            select(KbSource, AgentSource.frozen)
            .join(AgentSource, AgentSource.kb_source_id == KbSource.id)
            .where(AgentSource.agent_id == agent.id)
            .order_by(KbSource.id)
        )
    ]
    tools = [
        (
            link,
            frozen.read(mcp, link.definition) if mcp is not None else None,
            frozen.read(custom, link.definition) if custom is not None else None,
        )
        for link, mcp, custom in db.execute(
            select(AgentTool, McpTool, CustomTool)
            .outerjoin(McpTool, McpTool.id == AgentTool.mcp_tool_id)
            .outerjoin(CustomTool, CustomTool.id == AgentTool.custom_tool_id)
            .where(AgentTool.agent_id == agent.id)
            .order_by(AgentTool.id)
        )
    ]
    settings = settings_row(db, agent.account_id)
    use = served(agent, settings) if settings is not None else None
    model = None
    if use is not None:
        model = [use.provider, use.model]
        if use.base_url:
            model.append(endpoint_of(use.base_url) or "")
    data = {
        "soul": agent.soul,
        "attachment_aware": agent.is_attachment_aware,
        "skills": [[s.id, s.name, s.instructions] for s in skills],
        "model": model,
        "tools": [
            [
                link.tool_kind,
                link.builtin_key,
                link.hitl,
                link.terminal,
                [mcp.id, mcp.name, mcp.description, mcp.input_schema, mcp.available]
                if mcp is not None
                else None,
                [
                    custom.id,
                    custom.source_code,
                    custom.entry_function,
                    custom.parameters,
                    custom.name,
                    custom.description,
                    custom.language,
                    custom.network_allow_list,
                ]
                if custom is not None
                else None,
                # Only function tools have a seventh part: other agents' hashes stay.
                *([[link.function_id, link.definition]] if link.function_id else []),
                *([link.customer_params] if link.customer_params else []),
            ]
            for link, mcp, custom in tools
        ],
        "sources": [  # with each source's retrieval settings
            [s.id, s.top_k, s.structured, s.column_config, s.name, s.description] for s in sources
        ],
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


def cases_hash(db: Session, agent_id: int) -> str:
    """What the eval set of an agent asks, so an old result does not count after a change."""
    rows = db.execute(
        select(
            EvalCase.id,
            EvalCase.severity,
            EvalCase.turns,
            EvalCase.expect,
            EvalCase.fake_script,
            EvalCase.stub_results,
        )
        .where(EvalCase.agent_id == agent_id)
        .order_by(EvalCase.id)
    ).all()
    text = json.dumps([list(r) for r in rows], sort_keys=True, ensure_ascii=False)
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
        if ERROR_CHECK in failed:  # it could not run, whatever its severity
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
    config_hash: str | None = None  # of the configuration that passed

    @property
    def result(self) -> str:
        return "quality_acknowledged" if self.failed_cases else "passed"

    def detail(self) -> dict[str, Any]:
        messages = MESSAGES.get(self.reason_code or "")
        quality = self.reason_code == "eval_quality_ack_required"
        return {
            "reason_code": self.reason_code,
            "message": messages["en"] if messages else "",
            "messages": messages,
            "acknowledgement": ACKNOWLEDGEMENT if quality else None,
            "eval_run_id": self.eval_run_id,
            "failed_cases": self.failed_cases,
        }


def _start(
    db: Session,
    agent: Agent,
    ids: list[int],
    digest: str,
    user_id: int,
    enqueue: Enqueue,
    subject: Agent,
    version_id: int | None,
) -> tuple[int, bool]:
    """(run id, whether the worker was reached)."""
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
        cases_hash=cases_hash(db, agent.id),
        subject_agent_id=None if subject.id == agent.id else subject.id,
        config_revision=None if subject.id == agent.id else agent.config_revision,
        version_id=version_id,
    )
    db.add(run)
    db.commit()  # the configuration being enabled is saved with the run that tests it
    run_id = run.id
    try:
        enqueue(run_id)
    except Exception:
        from app.evals.runner import could_not_start  # it imports this module

        logger.exception("Could not queue eval run %s", run_id)
        could_not_start(db, run_id)
        return run_id, False
    return run_id, True


def check(
    db: Session,
    agent: Agent,
    *,
    user_id: int,
    acknowledge: bool,
    enqueue: Enqueue | None,
    subject: Agent | None = None,
    version_id: int | None = None,
    record: bool = True,
) -> Decision:
    """Whether the configuration of ``subject`` (``agent`` itself, or its draft) may serve
    customers now, by ``agent``'s eval set. Queues the set when needed (``enqueue`` None:
    never, e.g. for an agent that is only being created). With ``record`` an allowed enable
    is recorded in ``agent_activations`` (not committed)."""
    subject = subject or agent
    ids = list(
        db.scalars(select(EvalCase.id).where(EvalCase.agent_id == agent.id).order_by(EvalCase.id))
    )
    if not ids:
        return Decision(False, "eval_set_empty")
    if settings_row(db, agent.account_id) is None:
        return Decision(False, "no_ai_provider")
    digest = config_hash(db, subject)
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
    if subject.id != agent.id:  # a draft: only runs of the draft as it is now
        recent = [r for r in recent if r.config_revision == agent.config_revision]
    # Only a run of the cases as they are now: none added, edited or deleted since. A run
    # from before ``cases_hash`` must be newer than the newest case.
    tested = cases_hash(db, agent.id)
    newest = db.scalar(select(func.max(EvalCase.updated_at)).where(EvalCase.agent_id == agent.id))

    def unchanged(r: EvalRun) -> bool:
        if set(ids) != set(r.case_ids or []):
            return False
        if r.cases_hash:
            return r.cases_hash == tested
        return newest is not None and r.created_at >= newest

    run = next(filter(unchanged, recent), None)

    def again(reason: str) -> Decision:
        if enqueue is None:
            return Decision(False, reason)
        started, queued = _start(db, agent, ids, digest, user_id, enqueue, subject, version_id)
        return Decision(False, reason if queued else "eval_incomplete", started)

    if run is None:
        # An earlier run tested something else: the settings (or the set) changed since.
        earlier = db.scalar(
            select(EvalRun.id)
            .where(EvalRun.agent_id == agent.id, EvalRun.mode == "workspace")
            .limit(1)
        )
        return again("config_changed" if earlier is not None else "eval_running")
    if run.status in RUNNING:
        if _age(run) < STALE_AFTER:
            return Decision(False, "eval_running", run.id)
        return again("eval_incomplete")
    results = [r for r in run.results or [] if r.get("case_id") in set(ids)]
    critical, quality, incomplete = failures(results)
    if run.status != "completed" or incomplete or len(results) < len(ids):
        return again("eval_incomplete")
    if critical:
        return Decision(False, "eval_critical_failed", run.id, _named(critical, "critical"))
    if quality and not acknowledge:
        return Decision(False, "eval_quality_ack_required", run.id, _named(quality, "quality"))
    # The workspace's option (Off by default): every simulation scenario must pass too.
    from app.evals import simulations  # it imports this module

    unproven = simulations.failing(db, agent, subject)
    if unproven:
        return Decision(False, "simulations_not_passed", run.id, unproven)
    decision = Decision(True, None, run.id, _named(quality, "quality"), digest)
    if record:
        record_activation(db, agent, user_id, decision)
    return decision


def record_activation(db: Session, agent: Agent, user_id: int, decision: Decision) -> None:
    """Who turned the AI Agent on, with which run (not committed). A version that was never
    tested (a new agent's v1) takes the result."""
    assert decision.config_hash is not None
    version_id = agent.published_version_id
    version = db.get(AgentVersion, version_id) if version_id is not None else None
    if version is not None and version.result == "created":
        version.result, version.eval_run_id = decision.result, decision.eval_run_id
        version.config_hash, version.failed_cases = decision.config_hash, decision.failed_cases
        if decision.failed_cases:
            version.acknowledged_by, version.acknowledged_at = user_id, datetime.now(UTC)
    db.add(
        AgentActivation(
            account_id=agent.account_id,
            agent_id=agent.id,
            user_id=user_id,
            eval_run_id=decision.eval_run_id,
            config_hash=decision.config_hash,
            version_id=version_id,
            result=decision.result,
            failed_cases=decision.failed_cases,
        )
    )


def record_action(db: Session, agent: Agent, user_id: int, result: str) -> None:
    """Audit of a change that needs no eval run: ``rollback``, ``off`` or ``discarded``
    (not committed)."""
    db.add(
        AgentActivation(
            account_id=agent.account_id,
            agent_id=agent.id,
            user_id=user_id,
            config_hash=config_hash(db, agent),
            version_id=agent.published_version_id,
            result=result,
            failed_cases=[],
        )
    )


def _age(run: EvalRun) -> timedelta:
    created = run.created_at
    if created is None:
        return timedelta(0)
    return datetime.now(UTC) - (created if created.tzinfo else created.replace(tzinfo=UTC))
