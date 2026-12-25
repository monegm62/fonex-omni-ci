"""Mask personal data (wayfinder #28): staff read real values; a product code is not a
placeholder; two runs of one conversation never give one placeholder two values.
"""

from collections.abc import Callable
from typing import Any

import pytest
from sqlalchemy import select
from sqlalchemy.engine import Engine
from sqlalchemy.orm import Session, sessionmaker
from test_channel_runtime import builtin, make_agent, tool_turn
from test_masking_runtime import PHONE, logged, seen_by_model
from test_sales_extraction import Core as SalesCore
from test_sales_extraction import configure, conv, insight, run

from app.models import AiRunStep, AiSession, Approval
from app.privacy import masking
from app.privacy.masking import Masker, Policy, UnknownPlaceholder, Vault
from app.providers.fake import FakeChatProvider
from app.runtime import channel
from app.runtime import engine as runtime

ALL = Policy(personal=True, cards=True)
OTHER_PHONE = "01255500022"


# --- staff read real values ----------------------------------------------------------------------


def test_the_approval_reviewer_sees_the_real_values_and_the_stored_call_does_not(
    db: Session,
) -> None:
    agent = make_agent(db)
    builtin(db, agent, "create_ticket", hitl=True)
    session = AiSession(account_id=1, conversation_id=5, state={})
    db.add(session)
    db.commit()
    masker = Masker(ALL, Vault())
    fake = FakeChatProvider(
        [tool_turn("create_ticket", {"subject": "Call <PHONE_1>", "description": "x"})]
    )

    events = list(
        runtime.run_turn(
            db,
            agent=agent,
            provider=fake,
            model="fake",
            history=[],
            user_text=f"Call me on {PHONE}",
            trigger="channel",
            session_id=session.id,
            masker=masker,
        )
    )

    asked = next(e for e in events if e.type == "approval_required")
    assert asked.data["arguments"]["subject"] == f"Call {PHONE}"
    assert db.scalars(select(Approval)).one().arguments["subject"] == "Call <PHONE_1>"
    assert PHONE not in logged(db) and PHONE not in seen_by_model(fake)


def test_staff_read_the_real_evidence_quote_and_nothing_else_gets_it(db: Session) -> None:
    configure(db)
    core = SalesCore([[conv(1, text=f"I am {PHONE}, another shop is cheaper.")]])
    core.switches = {"mask_personal_data_enabled": True}
    quote = "I am <PHONE_1>, another shop is cheaper."
    fake = FakeChatProvider([insight(root_cause="competitor", evidence=quote)])

    run(db, core, fake)

    assert core.puts[0][1]["evidence"] == f"I am {PHONE}, another shop is cheaper."
    assert PHONE not in seen_by_model(fake)
    assert PHONE not in (db.scalars(select(AiRunStep)).one().result_excerpt or "")


# --- product codes -------------------------------------------------------------------------------


@pytest.mark.parametrize("seen", ["", f"I am {PHONE}"])
def test_a_product_code_is_not_a_placeholder_when_the_vault_holds_no_such_kind(seen: str) -> None:
    masker = Masker(Policy(personal=bool(seen), cards=True), Vault())
    masker.mask(seen)

    reply = "Order code CARD_1 or card_2 is in stock."

    assert masker.restore_reply(reply) == reply
    assert masker.restore_arguments({"sku": "CARD_1"}) == {"sku": "CARD_1"}


@pytest.mark.parametrize("reply", ["Pay with <CARD_9>.", "Pay with <CARD_1"])
def test_a_bracketed_placeholder_the_vault_does_not_hold_is_still_refused(reply: str) -> None:
    with pytest.raises(UnknownPlaceholder):
        Masker(Policy(personal=False, cards=True), Vault()).restore_reply(reply)


def test_an_unwrapped_code_of_a_kind_the_vault_holds_is_refused() -> None:
    masker = Masker(ALL, Vault())
    masker.mask("card 4111111111111111")

    with pytest.raises(UnknownPlaceholder):
        masker.restore_reply("Card CARD_2 is linked.")


def test_a_number_left_free_by_a_merge_never_takes_a_later_value_away() -> None:
    masker = Masker(ALL, Vault())
    masker.mask(f"{OTHER_PHONE} {PHONE} 01155500033")  # rolled back: 1, 2 and 3
    stored = Vault()
    stored.placeholder("PHONE", "+201255500011", PHONE)  # another run's PHONE_1

    masker._merge(stored)  # keeps 1 (theirs) and 3; this run's 2 is now 1
    masker.mask("01555500044")

    assert sorted(masker.vault.values) == ["<PHONE_1>", "<PHONE_3>", "<PHONE_4>"]


# --- two runs of one conversation ----------------------------------------------------------------


@pytest.fixture()
def two_runs(db: Session, engine: Engine) -> Any:
    session = AiSession(account_id=1, conversation_id=5, state={})
    db.add(session)
    db.commit()
    other = sessionmaker(bind=engine, expire_on_commit=False)()
    theirs = other.get(AiSession, session.id)
    assert theirs is not None
    key = masking.resolve_key()
    first = Masker(ALL, Vault(), session=session, key=key)
    second = Masker(ALL, Vault(), session=theirs, key=key)
    yield db, first, other, second
    other.close()


def stored(db: Session, key: bytes) -> Vault:
    state = db.scalar(select(AiSession.state)) or {}
    return masking.unseal(state["pii_vault"], key)


def test_two_runs_of_one_conversation_keep_one_value_per_placeholder(two_runs: Any) -> None:
    db, first, other, second = two_runs

    assert first.mask(PHONE) == "<PHONE_1>"
    db.commit()
    assert second.mask(OTHER_PHONE) == "<PHONE_2>"
    other.commit()
    first.keep()  # the first run saves again after the second
    db.commit()

    assert stored(db, first.key).values == {"<PHONE_1>": PHONE, "<PHONE_2>": OTHER_PHONE}
    assert second.mask(PHONE) == "<PHONE_1>"  # the number the other run gave it


@pytest.mark.parametrize("writer", ["channel", "stored_reply"])
def test_a_run_saving_its_session_state_keeps_the_other_runs_vault(
    two_runs: Any, writer: str
) -> None:
    db, first, other, second = two_runs
    stale = second.session
    stale.state = {"reply_key": "k"}
    other.commit()
    first.mask(PHONE)
    db.commit()

    if writer == "channel":
        keep: Callable[..., None] = channel._keeper(stale, 5, make_agent(db))
        keep(runtime.TurnOutcome("replied"))
        other.commit()
    else:
        channel._store_reply(other, stale, "k", {"status": "reply"})

    assert stored(db, first.key).values == {"<PHONE_1>": PHONE}
