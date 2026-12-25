"""A workspace's On/Off switches, read from omni-core (Phase 7, wayfinder #18).

The switches are set by a workspace Admin on Setup > Livechat settings and stored only in
omni-core; omni-ai reads them here and never writes them. Every switch is Off unless omni-core
answers ``true`` for it, except Mask card numbers (wayfinder #28), which is On unless omni-core
answers ``false``: an unknown state never sends a card number out. What each switch turns on is
built elsewhere: this module only tells the caller whether it is On.
"""

from dataclasses import dataclass

from app.core_client import CoreUnavailable, OmniCoreClient

SWITCHES_PATH = "/workspace-switches"


@dataclass(frozen=True)
class WorkspaceSwitches:
    agent_assist: bool
    voice_note_transcription: bool
    mask_personal_data: bool
    # A sub-switch of Mask personal data, independent of it (wayfinder #28).
    mask_card_numbers: bool = True
    # Q2 web search, C5 auto web search, Q3 sentiment, Q4 evaluation: Off unless true.
    web_search: bool = False
    auto_web_search: bool = False
    customer_sentiment: bool = False
    ai_evaluation: bool = False
    web_search_allowed_domains: tuple[str, ...] = ()
    writing_assistant: bool = False


def fetch_workspace_switches(core: OmniCoreClient, *, account_id: int) -> WorkspaceSwitches:
    """The switches of ``account_id``; raises ``CoreUnavailable`` when omni-core cannot answer,
    so the caller decides what an unknown state means for its feature."""
    response = core.get(SWITCHES_PATH, account_id=account_id)
    if response.status_code != 200:
        raise CoreUnavailable(f"omni-core answered {response.status_code} for workspace switches")
    try:
        body = response.json()
    except ValueError as exc:
        raise CoreUnavailable("omni-core sent an unreadable workspace switches body") from exc
    if not isinstance(body, dict):
        raise CoreUnavailable("omni-core sent an unreadable workspace switches body")
    raw_domains = body.get("web_search_allowed_domains")
    domains = (
        tuple(d.strip().lower() for d in raw_domains if isinstance(d, str) and d.strip())
        if isinstance(raw_domains, list)
        else ()
    )
    return WorkspaceSwitches(
        agent_assist=body.get("agent_assist_enabled") is True,
        voice_note_transcription=body.get("voice_note_transcription_enabled") is True,
        mask_personal_data=body.get("mask_personal_data_enabled") is True,
        mask_card_numbers=body.get("mask_card_numbers_enabled") is not False,
        web_search=body.get("web_search_enabled") is True,
        auto_web_search=body.get("auto_web_search_enabled") is True,
        customer_sentiment=body.get("customer_sentiment_enabled") is True,
        ai_evaluation=body.get("ai_evaluation_enabled") is True,
        web_search_allowed_domains=domains,
        writing_assistant=body.get("writing_assistant_enabled") is True,
    )


SAFE_DEFAULT_SWITCHES = WorkspaceSwitches(
    agent_assist=False,
    voice_note_transcription=False,
    mask_personal_data=True,
    mask_card_numbers=True,
)


def fetch_or_safe_default(core: OmniCoreClient, *, account_id: int) -> WorkspaceSwitches:
    """The switches of ``account_id``, or ``SAFE_DEFAULT_SWITCHES`` when omni-core cannot answer.

    Rule (wayfinder #18): an unknown state must never send more data out than the Admin allowed.
    So when omni-core is unavailable, Mask personal data and Mask card numbers are treated as On
    and Agent Assist and Voice-note transcription as Off, whatever the workspace stored. Use
    this wherever a feature must keep working without omni-core; use
    ``fetch_workspace_switches`` to handle the failure yourself.
    """
    try:
        return fetch_workspace_switches(core, account_id=account_id)
    except CoreUnavailable:
        return SAFE_DEFAULT_SWITCHES
