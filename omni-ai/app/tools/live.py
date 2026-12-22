"""Built-in tools on a real conversation (Phase 7 S6): run in omni-core as the AI Agent.

The arguments are checked here first with the same rules as the dry run, then
``POST /api/omni/internal/v1/ai_tools/{key}`` gets ``{conversation_id, agent_id, agent_name,
run_id, arguments}`` (``Omni::Internal::V1::AiToolsController``). Its JSON answer is what the
model reads. ``handover`` ends the turn as a handover (omni-core already routed it);
``send_carousel`` ends it with an empty reply (omni-core already posted the cards and their
text); omni-core refusing because a person holds the conversation ends it as a handover.
"""

import json
from collections.abc import Callable
from typing import Any

import httpx

from app.core_client import CoreUnavailable, OmniCoreClient
from app.models import AiRun
from app.runtime.engine import BuiltinRunner
from app.tools.builtins import BuiltinError, BuiltinOutcome, run_dry

HUMAN_HOLDS_REASON = "A person is handling this conversation"
UNAVAILABLE_MESSAGE = "The tool is unavailable right now (omni-core did not answer)"


def _json(response: httpx.Response) -> dict[str, Any]:
    try:
        parsed = response.json()
    except ValueError:
        return {}
    return parsed if isinstance(parsed, dict) else {}


def _refused(answer: dict[str, Any]) -> str:
    """omni-core's refusal as the model reads it: its message plus any detail it offers
    (``available`` labels, ``allowed`` values)."""
    text = str(answer.get("message") or answer.get("error") or "The tool call was refused")
    for key in ("available", "allowed"):
        values = answer.get(key)
        if isinstance(values, list) and values:
            text += f" ({key}: {', '.join(str(v) for v in values[:50])})"
    return text


def live_runner(
    core: OmniCoreClient,
    *,
    account_id: int,
    conversation_id: int,
    agent_id: int,
    agent_name: str,
    summary: Callable[[], dict[str, Any]] | None = None,
) -> BuiltinRunner:
    """``summary`` builds the handover summary (S7) sent with ``handover`` as ``summary``."""

    def run(key: str, args: dict[str, Any], ai_run: AiRun, left: float | None) -> BuiltinOutcome:
        run_dry(key, args)  # the same argument checks; raises BuiltinError
        body = {
            "conversation_id": conversation_id,
            "agent_id": agent_id,
            "agent_name": agent_name,
            "run_id": str(ai_run.id),
            "arguments": args,
        }
        if key == "handover" and summary is not None:
            body["summary"] = summary()
        try:
            response = core.post(f"/ai_tools/{key}", account_id=account_id, body=body, timeout=left)
        except CoreUnavailable as exc:
            raise BuiltinError(UNAVAILABLE_MESSAGE) from exc
        answer = _json(response)
        result = json.dumps(answer, ensure_ascii=False)
        if response.status_code == 409 and answer.get("error") == "human_holds":
            return BuiltinOutcome(
                result, handover_reason=HUMAN_HOLDS_REASON, handover_code="human_holds"
            )
        if response.status_code >= 500 or not answer:
            raise BuiltinError(UNAVAILABLE_MESSAGE)
        if response.status_code >= 400:
            raise BuiltinError(_refused(answer))
        if key == "handover":
            workgroup = answer.get("workgroup")
            name = workgroup.get("name") if isinstance(workgroup, dict) else None
            return BuiltinOutcome(
                result,
                handover_reason=str(args.get("reason") or "").strip()[:500] or "Handover",
                workgroup=str(name) if name else (str(args.get("workgroup") or "") or None),
            )
        if key == "send_carousel":
            payload = {"type": "carousel", "delivered_as": answer.get("delivered_as")}
            return BuiltinOutcome(result, reply="", payload=payload)
        return BuiltinOutcome(result)

    return run
