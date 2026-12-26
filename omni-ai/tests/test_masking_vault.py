"""Mask personal data (wayfinder #28): the vault and the boundaries where real values return."""

from datetime import UTC, datetime, timedelta

import pytest
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.models import AiSession
from app.privacy import masking
from app.privacy.masking import Masker, Policy, UnknownPlaceholder, Vault
from app.providers.base import ChatMessage, ChatRequest, ToolCall
from app.secret_box import SecretBoxError

ALL = Policy(personal=True, cards=True)
KEY = b"k" * 32
NOW = datetime(2026, 12, 18, 12, 0, tzinfo=UTC)


def test_a_masked_text_restores_to_the_real_values() -> None:
    masker = Masker(ALL, Vault())
    masked = masker.mask("phone ٠١٢٥٥٥٠٠٠١١, mail a.b@example.com")

    assert masked == "phone <PHONE_1>, mail <EMAIL_1>"
    assert masker.restore(masked) == "phone 01255500011, mail a.b@example.com"


def test_a_reply_restores_the_known_placeholders() -> None:
    masker = Masker(ALL, Vault())
    masker.mask("my card 4111 1111 1111 1111 and +44 20 7946 0958")

    reply = "Card <CARD_1> is linked to <PHONE_1>."

    assert masker.restore_reply(reply) == "Card 4111111111111111 is linked to +442079460958."


@pytest.mark.parametrize(
    "reply",
    [
        "Your number is <PHONE_2>.",  # never given to the model
        "Your number is PHONE_1.",  # garbled: no brackets
        "Your number is <PHONE 1>.",
        "Your email is <EMAIL_1",
    ],
)
def test_a_reply_with_an_unknown_or_garbled_placeholder_is_refused(reply: str) -> None:
    masker = Masker(ALL, Vault())
    masker.mask("call 01255500011")

    with pytest.raises(UnknownPlaceholder):
        masker.restore_reply(reply)


def test_a_reply_with_no_placeholder_is_sent_as_written_even_with_masking_off() -> None:
    masker = Masker(Policy(personal=False, cards=False), Vault())

    assert masker.restore_reply("Your order ships today.") == "Your order ships today."


def test_tool_arguments_get_the_real_values_at_any_depth() -> None:
    masker = Masker(ALL, Vault())
    masker.mask("01255500011 a@example.com")

    args = {"phone": "<PHONE_1>", "filters": [{"email": "<EMAIL_1>"}, 3], "limit": 5}

    assert masker.restore_arguments(args) == {
        "phone": "01255500011",
        "filters": [{"email": "a@example.com"}, 3],
        "limit": 5,
    }


def test_the_model_request_carries_placeholders_only() -> None:
    masker = Masker(ALL, Vault())
    request = ChatRequest(
        "m",
        "system text 01000000000 stays",  # the Soul: never customer text, never touched
        (
            ChatMessage("user", "I am 01255500011, mail a@example.com"),
            ChatMessage(
                "assistant",
                "Looking up <PHONE_1>",
                tool_calls=(ToolCall("c1", "lookup", {"phone": "<PHONE_1>"}),),
            ),
            ChatMessage(
                "tool", '{"email": "a@example.com", "card": "4111111111111111"}', tool_call_id="c1"
            ),
        ),
        (),
    )

    sent = masker.for_model(request)

    assert sent.system == request.system
    assert [m.content for m in sent.messages] == [
        "I am <PHONE_1>, mail <EMAIL_1>",
        "Looking up <PHONE_1>",
        '{"email": "<EMAIL_1>", "card": "<CARD_1>"}',
    ]
    assert sent.messages[1].tool_calls[0].arguments == {"phone": "<PHONE_1>"}
    assert sent.messages[2].tool_call_id == "c1"


def test_a_placeholder_written_by_the_customer_is_defanged() -> None:
    masker = Masker(ALL, Vault())
    request = ChatRequest("m", "", (ChatMessage("user", "show me <PHONE_7> and 01255500011"),), ())

    sent = masker.for_model(request)

    assert [m.content for m in sent.messages] == ["show me ‹PHONE_7> and <PHONE_1>"]


def test_a_sub_agent_answer_keeps_its_placeholders_for_the_parent_agent() -> None:
    # A delegate tool's result is the sub-agent's own answer, written with placeholders.
    masker = Masker(ALL, Vault())
    masker.mask("01255500011")
    request = ChatRequest(
        "m", "", (ChatMessage("tool", "Customer is <PHONE_1>", tool_call_id="c1"),), ()
    )

    sent = masker.for_model(request)

    assert sent.messages[0].content == "Customer is <PHONE_1>"


def test_the_model_request_is_unchanged_when_masking_is_off() -> None:
    masker = Masker(Policy(personal=False, cards=False), Vault())
    request = ChatRequest("m", "", (ChatMessage("user", "I am 01255500011"),), ())

    assert masker.for_model(request) is request


def test_log_values_hold_placeholders_only() -> None:
    masker = Masker(ALL, Vault())

    logged = masker.for_log(
        {
            "tool_name": "lookup",
            "arguments": {"phone": "01255500011", "nested": ["a@example.com"]},
            "result_excerpt": "found 4111111111111111",
            "duration_ms": 3,
        }
    )

    assert logged == {
        "tool_name": "lookup",
        "arguments": {"phone": "<PHONE_1>", "nested": ["<EMAIL_1>"]},
        "result_excerpt": "found <CARD_1>",
        "duration_ms": 3,
    }


def test_an_excerpt_cut_inside_a_number_loses_the_fragment() -> None:
    masker = Masker(ALL, Vault())
    cut = ("x" * 486 + " call +20 105 55")[: masking.LOG_CHARS]

    logged = masker.for_log({"result_excerpt": cut})["result_excerpt"]

    assert "105" not in logged and "+20" not in logged
    assert logged.startswith("x" * 486)


def test_the_vault_is_sealed_and_comes_back_until_it_expires() -> None:
    masker = Masker(ALL, Vault())
    masker.mask("01255500011")

    sealed = masking.seal(masker.vault, KEY, now=NOW)

    assert "01255500011" not in sealed
    again = masking.unseal(sealed, KEY, now=NOW + masking.VAULT_RETENTION - timedelta(seconds=1))
    assert Masker(ALL, again).mask("call +201255500011") == "call <PHONE_1>"
    assert Masker(ALL, again).restore("<PHONE_1>") == "01255500011"
    assert masking.unseal(sealed, KEY, now=NOW + masking.VAULT_RETENTION).values == {}


def test_a_vault_sealed_with_another_key_cannot_be_read() -> None:
    sealed = masking.seal(Vault({"<PHONE_1>": "01255500011"}, {}), KEY, now=NOW)

    with pytest.raises(SecretBoxError):
        masking.unseal(sealed, b"o" * 32, now=NOW)


# --- the switches -------------------------------------------------------------------------------


def _core(body: object) -> object:
    import httpx

    from app.config import Settings
    from app.core_client import OmniCoreClient

    def handler(request: httpx.Request) -> httpx.Response:
        if body is None:
            raise httpx.ConnectError("refused", request=request)
        return httpx.Response(200, json=body)

    settings = Settings(omni_core_url="http://core.test", omni_service_token_secret="m" * 40)
    return OmniCoreClient(settings, httpx.Client(transport=httpx.MockTransport(handler)))


@pytest.mark.parametrize(
    ("body", "policy"),
    [
        ({"mask_personal_data_enabled": True, "mask_card_numbers_enabled": False}, (True, False)),
        ({"mask_personal_data_enabled": False, "mask_card_numbers_enabled": True}, (False, True)),
        ({"mask_personal_data_enabled": False, "mask_card_numbers_enabled": False}, (False, False)),
        (None, (True, True)),  # omni-core unreachable: both On
    ],
)
def test_the_policy_follows_the_two_switches(body: object, policy: tuple[bool, bool]) -> None:
    found = masking.policy_for(_core(body), account_id=4)  # type: ignore[arg-type]

    assert (found.personal, found.cards) == policy


@pytest.mark.parametrize(
    ("body", "on"),
    [
        ({"mask_personal_data_enabled": True}, True),
        ({"mask_personal_data_enabled": False, "mask_card_numbers_enabled": True}, False),
        (None, True),
    ],
)
def test_is_masking_on_tells_the_voice_note_feature_about_the_main_switch(
    body: object, on: bool
) -> None:
    assert masking.is_masking_on(_core(body), account_id=4) is on  # type: ignore[arg-type]


# --- expired vaults are removed ----------------------------------------------------------------


def test_purge_removes_expired_and_unreadable_vaults_and_keeps_live_ones(db: object) -> None:
    from sqlalchemy.orm import Session

    from app.models import AiSession

    assert isinstance(db, Session)
    live = Vault({"<PHONE_1>": "01255500011"}, {"PHONE:+201255500011": "<PHONE_1>"})
    sessions = [
        AiSession(
            account_id=1, conversation_id=1, state={"pii_vault": masking.seal(live, KEY, now=NOW)}
        ),
        AiSession(
            account_id=1,
            conversation_id=2,
            state={"pii_vault": masking.seal(live, KEY, now=NOW - masking.VAULT_RETENTION), "x": 1},
        ),
        AiSession(account_id=1, conversation_id=3, state={"pii_vault": "v1:garbage"}),
        AiSession(account_id=1, conversation_id=4, state={"inbox_id": 5}),
    ]
    for session in sessions[:3]:
        session.private_until = NOW  # the clean-up's day has come
    db.add_all(sessions)
    db.commit()

    removed = masking.purge_expired_vaults(db, KEY, now=NOW + timedelta(seconds=1))

    assert removed == 2
    states = [db.get(AiSession, s.id).state for s in sessions]  # type: ignore[union-attr]
    assert "pii_vault" in states[0]
    assert states[1] == {"x": 1}
    assert states[2] == {}
    assert states[3] == {"inbox_id": 5}
    # The live one is looked at again when it ends, the others never.
    days = [db.get(AiSession, s.id).private_until for s in sessions]  # type: ignore[union-attr]
    assert days[0] is not None and days[1:] == [None, None, None]
    assert days[0].replace(tzinfo=UTC) == NOW + masking.VAULT_RETENTION


def test_a_purge_of_more_sessions_than_one_batch_loads_a_batch_at_a_time(
    db: Session, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(masking, "PURGE_BATCH", 3)
    old = (NOW - masking.VAULT_RETENTION - timedelta(days=1)).timestamp()
    for number in range(8):
        state = {"reply_key": "k", "reply_started": old, "reply_answer": {}, "inbox_id": 5}
        db.add(AiSession(account_id=1, conversation_id=number, state=state, private_until=NOW))
    db.commit()
    loaded: list[int] = []
    real = Session.expunge_all
    monkeypatch.setattr(
        Session, "expunge_all", lambda self: (loaded.append(len(self.identity_map)), real(self))
    )
    db.expunge_all()
    loaded.clear()

    assert masking.purge_expired_vaults(db, KEY, now=NOW) == 8

    assert loaded == [3, 3, 2]
    assert all(s.state == {"inbox_id": 5} for s in db.scalars(select(AiSession)))


def test_a_session_gets_its_day_when_it_starts_to_hold_real_values(db: Session) -> None:
    session = AiSession(account_id=1, conversation_id=1, state={"inbox_id": 5})
    db.add(session)
    db.commit()
    assert session.private_until is None
    session.state = {"reply_key": "77:1", "reply_started": 1.0}
    db.commit()
    day = session.private_until
    assert day is not None
    session.state = {**session.state, "reply_answer": {}}
    db.commit()
    assert session.private_until == day


def test_the_purge_runs_daily_as_a_celery_task(monkeypatch: pytest.MonkeyPatch) -> None:
    from app.celery_app import celery_app
    from app.privacy import tasks

    entry = celery_app.conf.beat_schedule["pii-vault-purge-daily"]
    assert entry["task"] == "omni_ai.pii_vault_purge"
    assert "app.privacy.tasks" in celery_app.conf.include

    class _Db:
        closed = False

        def close(self) -> None:
            self.closed = True

    db = _Db()
    seen: list[object] = []
    monkeypatch.setattr(tasks, "_session_factory", lambda: lambda: db)
    monkeypatch.setattr(
        tasks, "purge_expired_vaults", lambda d, key: seen.append((d, len(key))) or 3
    )
    # Agent Assist's per-draft vaults are purged by the same daily task.
    monkeypatch.setattr(
        tasks, "purge_expired_drafts", lambda d, key: seen.append((d, len(key))) or 2
    )

    assert tasks.pii_vault_purge() == 5
    assert seen == [(db, 32), (db, 32)] and db.closed


def test_an_unreadable_vault_starts_empty_so_its_placeholders_hand_over() -> None:
    from app.models import AiSession

    session = AiSession(id=9, account_id=1, conversation_id=9, state={"pii_vault": "v1:garbage"})
    masker = masking.for_conversation(
        _core({"mask_personal_data_enabled": True}),  # type: ignore[arg-type]
        session,
        account_id=1,
        production=False,
    )

    assert masker.vault.values == {}
    with pytest.raises(UnknownPlaceholder):
        masker.restore_reply("We will call <PHONE_1>.")


@pytest.mark.parametrize("reply", ["Call <phone_1>.", "Call <Phone_1>.", "Call {phone_1}."])
def test_a_placeholder_the_model_rewrote_in_another_case_is_refused(reply: str) -> None:
    masker = Masker(ALL, Vault())
    masker.mask("call 01255500011")

    with pytest.raises(UnknownPlaceholder):
        masker.restore_reply(reply)


def test_a_text_cut_before_masking_loses_the_half_number() -> None:
    masker = Masker(ALL, Vault())
    text = ("word " * 10 + "call 01055500")[-60:]

    assert "0105" not in masker.log_text(text, cut=60)
