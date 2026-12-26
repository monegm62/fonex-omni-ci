"""A customer who asks for a person gets one (Meta's handover rule), even if the model does
not call ``handover``."""

from collections.abc import Callable, Generator

import pytest
from channel_support import Core
from fastapi.testclient import TestClient
from sqlalchemy import select
from sqlalchemy.orm import Session
from test_channel_runtime import assign, body, builtin, make_agent, message, reply, tool_turn

from app.models import AiRun, Approval
from app.providers.base import ChatResult
from app.providers.fake import FakeChatProvider
from app.runtime.engine import RunEvent, TurnOutcome, run_turn
from app.runtime.human_request import (
    ASKED_REASON,
    PROMISED_REASON,
    asks_for_person,
    promises_a_person,
)
from app.runtime.plain_text import plain_text

ASKS = [
    "human",
    "Agent please",
    "customer service",
    "I want to talk to a human",
    "can I speak with a real person?",
    "please connect me to an agent",
    "transfer me to someone",
    "I need a human agent",
    "موظف",
    "خدمة العملاء",
    "عايز اكلم موظف",
    "عاوز أتكلم مع حد",
    "ممكن اكلم خدمة العملاء؟",
    "أريد التحدث مع موظف",
    "حولني لموظف",
    "خلي حد يكلمني",
    "مش فاهم حاجة، عايز موظف",
    "محتاجة أكلم إنسان",
    "3ayez akalem 7ad",
    "3ayza akalem mowazaf",
    "momken akalem 5edmet el 3omala",
    "mowazaf",
    # A voice note reaches the AI Agent as a marked transcript.
    "[Voice note, automatic transcript] موظف",
    "7awelny le mowazaf",
    # The words of our own notice and menus.
    "عايز اكلم حد",
    "حولني لحد",
    "وصلني لموظف",
    "عايز موظف",
    "محتاج حد يساعدني",
    "عايز حد من خدمة العملاء يكلمني",
    "أريد التحدث إلى أحد الوكلاء",
    "عايز اكلم وكيل",
    "عايز أكلم حد من خدمة العملاء",
    "اريد التحدث إلى خدمة العملاء",
    "حولني لوكيل",
    "حولني لأحد الوكلاء لو سمحت",
    "ممكن اكلم الوكلاء",
    "أريد التحدث مع أحد موظفي خدمة العملاء",
    "عاوز وكيل من فضلك",
    "I want to ask for a person",
    "can I ask for a person?",
    "I need a person please",
    "وكيل",
    "أحد الوكلاء",
    "حد من خدمة العملاء",
]

DOES_NOT_ASK = [
    # "لحد" is "until"; somebody to carry or to hire is not somebody to talk to.
    "عايزه لحد البيت",
    "ممكن لحد البيت؟",
    "محتاجه لحد يوم الخميس",
    "ممكن لحد امتى التوصيل",
    "محتاج حد يوصلي الاوردر",
    "عايز موظف استقبال اوظفه",
    "عايز أحد الموديلات",
    # A dealer, a power of attorney, one of the products.
    "عايز اكلم وكيل معتمد",
    "عايز وكيل سيارات",
    "اريد التحدث إلى وكيل سيارات في القاهرة",
    "محتاج وكيل معتمد لقطع الغيار",
    "هل عندكم وكيل معتمد في طنطا؟",
    "عايز توكيل",
    "محتاج أعمل توكيل",
    "اريد التوكيل الرسمي",
    "أريد أحد المنتجات",
    "I want an authorised dealer",
    "I want to talk to an authorised dealer",
    "where is your authorised dealer",
    "I need a person to carry the box",
    "مش عايز اكلم وكيل",
    "Where is my order?",
    "مش عايز اكلم موظف",
    "مش محتاج موظف",
    "مش عايز حد يكلمني",
    "مش محتاج حد يتواصل معايا",
    "I don't want to talk to a human",
    "no need to speak to an agent",
    "msh 3ayez akalem 7ad",
    "الموظف بتاع التوصيل كان مش محترم",
    "عايز اشتكي من موظف التوصيل",
    "the delivery agent was rude",
    "I want a travel agent bag",
    "هكلم حد في البيت وارد عليك",
    "عايز اعرف مواعيد خدمة التوصيل",
    "عايز اشتري موبايل",
    "",
]


@pytest.mark.parametrize("text", ASKS)
def test_a_request_for_a_person_is_recognised(text: str) -> None:
    assert asks_for_person(text)


@pytest.mark.parametrize("text", DOES_NOT_ASK)
def test_other_messages_are_not_a_request_for_a_person(text: str) -> None:
    assert not asks_for_person(text)


@pytest.mark.parametrize(
    "text",
    [
        "A human colleague will take over.",
        "I'll transfer you to our team.",
        "I am going to connect you with an agent.",
        "هحولك لموظف دلوقتي",
        "سيتم تحويلك إلى أحد الزملاء",
        "زميلي هيرد عليك حالا",
        "أحد موظفينا سيتواصل معك",
    ],
)
def test_a_promise_of_a_person_is_recognised(text: str) -> None:
    assert promises_a_person(text)


@pytest.mark.parametrize(
    "text",
    [
        "Your order ships tomorrow.",
        "Would you like me to transfer you?",
        "I can transfer you if you like.",
        "الموظف في الفرع هيساعدك لما تروح",
        "تحب أحولك لموظف؟",
    ],
)
def test_an_offer_or_plain_answer_is_not_a_promise(text: str) -> None:
    assert not promises_a_person(text)


def test_asking_for_a_person_hands_over_without_calling_the_model(
    client: TestClient, db: Session, core: Core, provider: Callable[..., FakeChatProvider]
) -> None:
    assign(db, make_agent(db))
    fake = provider(ChatResult("Hello"))

    out = reply(client, body([message("customer", "عايز اكلم موظف")])).json()

    assert out["status"] == "handover"
    assert out["handover"]["reason"] == "The customer asked for a person"
    assert fake.requests == []


def test_a_request_the_ai_already_answered_does_not_hand_over_again(
    client: TestClient, db: Session, core: Core, provider: Callable[..., FakeChatProvider]
) -> None:
    assign(db, make_agent(db))
    provider(ChatResult("It is in stock."))
    turns = [
        message("customer", "human"),
        message("assistant", "A person will help."),
        message("customer", "Is the blue shirt in stock?"),
    ]

    assert reply(client, body(turns)).json()["status"] == "reply"


def test_a_pending_approval_does_not_keep_the_customer_from_a_person(
    client: TestClient, db: Session, core: Core, provider: Callable[..., FakeChatProvider]
) -> None:
    agent = make_agent(db)
    assign(db, agent)
    builtin(db, agent, "add_label", hitl=True)
    provider(tool_turn("add_label", {"label": "VIP"}))
    assert reply(client, body()).json()["status"] == "awaiting_approval"

    turns = [message("customer", "Hi"), message("customer", "I want to talk to a human")]
    out = reply(client, body(turns)).json()

    assert out["status"] == "handover"
    approval = db.scalars(select(Approval)).one()
    db.refresh(approval)
    assert approval.status == "expired"


def test_every_channel_agent_has_the_handover_tool_even_when_not_attached_or_held(
    client: TestClient, db: Session, core: Core, provider: Callable[..., FakeChatProvider]
) -> None:
    agent = make_agent(db)
    assign(db, agent)
    fake = provider(tool_turn("handover", {"reason": "Refund request"}))

    out = reply(client, body()).json()

    assert [t.name for t in fake.requests[0].tools] == ["handover"]
    assert out["status"] == "handover"

    builtin(db, agent, "handover", hitl=True)
    provider(tool_turn("handover", {"reason": "Again"}))
    turns = [message("customer", "Hi"), message("assistant", "Ok"), message("customer", "More")]
    assert reply(client, body(turns, conversation_id=102), 102).json()["status"] == "handover"


def test_a_promise_without_the_tool_is_posted_and_handed_over(
    client: TestClient, db: Session, core: Core, provider: Callable[..., FakeChatProvider]
) -> None:
    assign(db, make_agent(db))
    provider(ChatResult("I'll transfer you to a colleague."))

    out = reply(client, body()).json()

    assert out["status"] == "handover"
    assert out["reply"] == {"content": "I'll transfer you to a colleague."}
    assert db.scalars(select(AiRun)).one().status == "handover"


def _finish(turn: Generator[RunEvent, None, TurnOutcome]) -> TurnOutcome:
    while True:
        try:
            next(turn)
        except StopIteration as finished:
            return finished.value


def _turn(db: Session, trigger: str, *script: ChatResult) -> tuple[FakeChatProvider, TurnOutcome]:
    fake = FakeChatProvider(list(script))
    agent = make_agent(db, name=f"Agent {trigger} {len(script)} {id(fake)}")
    turn = run_turn(
        db, agent=agent, provider=fake, model="m", history=[], user_text="Hi", trigger=trigger
    )
    return fake, _finish(turn)


@pytest.mark.parametrize("trigger", ["test", "eval"])
def test_a_test_shows_the_handover_a_customer_would_get(db: Session, trigger: str) -> None:
    fake, outcome = _turn(db, trigger, tool_turn("handover", {"reason": "Refund"}))
    assert [t.name for t in fake.requests[0].tools] == ["handover"]
    assert outcome.status == "handover"

    promise = ChatResult("زميل من الفريق هيتولى المحادثة.")
    _, outcome = _turn(db, trigger, promise)
    assert (outcome.status, outcome.reply) == ("handover", promise.text)


@pytest.mark.parametrize(
    ("raw", "shown"),
    [
        ("Order **AC-4012** is **on its way**.", "Order AC-4012 is on its way."),
        ("طلب رقم **AC-4012** و**الشحن** مجاني", "طلب رقم AC-4012 والشحن مجاني"),
        ("2**3 and 4**5", "2**3 and 4**5"),
        ("(x)**2 + (y)**2", "(x)**2 + (y)**2"),
        ("src/**/a.ts and lib/**/b.ts", "src/**/a.ts and lib/**/b.ts"),
        ("code ab-**Xy9**", "code ab-**Xy9**"),
        ("(**Total**: 5), **نعم**؟", "(Total: 5), نعم؟"),
        ("Code ****1234, a * b, **\nnot bold**", "Code ****1234, a * b, **\nnot bold**"),
    ],
)
def test_bold_markers_never_reach_the_customer(db: Session, raw: str, shown: str) -> None:
    assert plain_text(raw) == shown
    _, outcome = _turn(db, "channel", ChatResult(raw))
    assert outcome.reply == shown and outcome.history[-1].content == shown


def test_a_flow_gets_the_reply_untouched(db: Session) -> None:
    raw = '{"note": "**", "text": "**"} **as is**'
    assert _turn(db, "flow", ChatResult(raw))[1].reply == raw


def test_a_carousel_has_no_bold_markers(db: Session) -> None:
    agent = make_agent(db)
    builtin(db, agent, "send_carousel")
    cards = [{"title": "**Red**", "subtitle": "**New**"}, {"title": "Blue"}]
    fake = FakeChatProvider(
        [tool_turn("send_carousel", {"text": "Our **best** offers", "cards": cards})]
    )
    outcome = _finish(
        run_turn(
            db, agent=agent, provider=fake, model="m", history=[], user_text="Hi", trigger="test"
        )
    )
    assert outcome.reply == "Our best offers"
    assert outcome.payload is not None
    assert [(c["title"], c["subtitle"]) for c in outcome.payload["cards"]] == [
        ("Red", "New"),
        ("Blue", None),
    ]


def test_asking_for_a_person_in_test_chat_hands_over_without_the_model(db: Session) -> None:
    fake = FakeChatProvider([ChatResult("Sure, how can I help?")])
    outcome = _finish(
        run_turn(
            db,
            agent=make_agent(db),
            provider=fake,
            model="m",
            history=[],
            user_text="I want to talk to a human",
            trigger="test",
        )
    )
    assert (outcome.status, outcome.error) == ("handover", ASKED_REASON)
    assert not fake.requests


def test_a_promised_person_is_named_as_the_reason(db: Session) -> None:
    _, outcome = _turn(db, "test", ChatResult("A human colleague will take over."))
    assert outcome.error == PROMISED_REASON
