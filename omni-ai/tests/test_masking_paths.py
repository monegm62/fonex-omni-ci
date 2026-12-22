"""Mask personal data (wayfinder #28) outside the channel reply: the handover summary of a held
call, the Trigger Agent (route-to-agent) and the nightly Sales extraction; and that placeholders
never cross conversations or workspaces.
"""

import json
from collections.abc import Callable
from typing import Any

from channel_support import Core
from fastapi.testclient import TestClient
from sqlalchemy import select
from sqlalchemy.orm import Session
from test_channel_runtime import assign, body, make_agent, message, reply
from test_masking_runtime import EMAIL, PHONE, logged, seen_by_model, switches
from test_route_to_agent import route
from test_sales_extraction import Core as SalesCore
from test_sales_extraction import configure, conv, insight, run

from app.models import AiRunStep, AiSession
from app.privacy import masking
from app.providers.base import ChatResult
from app.providers.fake import FakeChatProvider
from app.runtime import summary

OTHER_PHONE = "01255500022"


def test_the_summary_of_stored_turns_still_hides_the_customers_own_number(
    db: Session,
) -> None:
    masker = masking.Masker(masking.Policy(True, True), masking.Vault())
    text = masker.mask(f"Call {PHONE} about order 100000103")
    session = AiSession(account_id=1, conversation_id=5, state={})
    session.state = {"pii_vault": masking.seal(masker.vault, masking.resolve_key())}
    db.add(session)
    db.commit()

    built = summary.build(db, session_id=session.id, customer_texts=[text])

    assert built["intent"] == "Call *** about order 100000103"
    assert built["ids"] == ["100000103"]


def test_a_trigger_agent_run_is_masked_and_its_kept_turns_hold_placeholders(
    client: TestClient, db: Session, core: Core, provider: Callable[..., FakeChatProvider]
) -> None:
    switches(core, personal=True)
    agent = make_agent(db)
    fake = provider(ChatResult("We will call <PHONE_1>."))

    out = route(client, agent.id, conversation_id=77, message=f"I am {PHONE}, <PHONE_1>").json()

    assert out["response"] == f"We will call {PHONE}."
    assert seen_by_model(fake).count(PHONE) == 0
    assert "I am <PHONE_1>, ‹PHONE_1>" in fake.requests[0].messages[-1].content
    session = db.scalars(select(AiSession)).one()
    assert PHONE not in json.dumps(session.state) and PHONE not in logged(db)

    later = provider(ChatResult("Still <PHONE_1>."))
    out = route(client, agent.id, conversation_id=77, message="Which number?").json()

    assert out["response"] == f"Still {PHONE}."
    history = later.requests[0].messages
    assert history[0].content.startswith("I am <PHONE_1>")
    assert history[1].content == "We will call <PHONE_1>."


def test_a_trigger_agent_run_without_a_conversation_is_masked_too(
    client: TestClient, db: Session, core: Core, provider: Callable[..., FakeChatProvider]
) -> None:
    switches(core, personal=True)
    agent = make_agent(db)
    fake = provider(ChatResult("Noted <EMAIL_1>."))

    out = route(client, agent.id, message=f"mail {EMAIL}").json()

    assert out["response"] == f"Noted {EMAIL}."
    assert EMAIL not in seen_by_model(fake)


def test_the_sales_extraction_sends_and_logs_placeholders_only(db: Session) -> None:
    configure(db)
    core = SalesCore([[conv(1, text=f"I am {PHONE}, another shop is cheaper.")]])
    core.switches = {"mask_personal_data_enabled": True}
    quote = "I am <PHONE_1>, another shop is cheaper."
    fake = FakeChatProvider([insight(root_cause="competitor", evidence=quote)])

    counts = run(db, core, fake)

    assert counts == {"written": 1}
    assert PHONE not in seen_by_model(fake) and "<PHONE_1>" in seen_by_model(fake)
    assert core.puts[0][1]["evidence"] == f"I am {PHONE}, another shop is cheaper."
    step = db.scalars(select(AiRunStep)).one()
    assert PHONE not in (step.result_excerpt or "")


def test_the_sales_extraction_vault_is_new_for_each_conversation(db: Session) -> None:
    configure(db)
    core = SalesCore([[conv(1, text=f"I am {PHONE}"), conv(2, text=f"I am {OTHER_PHONE}")]])
    core.switches = {"mask_personal_data_enabled": True}
    fake = FakeChatProvider([insight(evidence=None), insight(evidence=None)])

    run(db, core, fake)

    sent = [r.messages[0].content for r in fake.requests]
    assert all("I am <PHONE_1>" in s and "<PHONE_2>" not in s for s in sent)


def test_placeholders_never_cross_conversations_or_workspaces(
    client: TestClient, db: Session, core: Core, provider: Callable[..., FakeChatProvider]
) -> None:
    switches(core, personal=True)
    assign(db, make_agent(db))
    assign(db, make_agent(db, account_id=2))
    provider(ChatResult("Noted."))
    reply(client, body([message("customer", f"I am {PHONE}", 1)]))

    def ask(conversation_id: int, account: int, **kw: Any) -> Any:
        payload = body(
            [message("customer", "Which number?", 9)],
            conversation_id=conversation_id,
            account_id=account,
        )
        return reply(client, payload, conversation_id, account_id=account).json()

    # Another conversation, and the same conversation id of another workspace: no vault.
    for conversation_id, account in ((78, 1), (77, 2)):
        provider(ChatResult("It is <PHONE_1>."))
        out = ask(conversation_id, account)
        assert out["status"] == "handover" and PHONE not in json.dumps(out)
