"""Mask personal data (Phase 7 add-on, wayfinder #28): reversible placeholders.

Before text of a conversation reaches the AI model, personal data becomes a placeholder such
as ``<PHONE_1>``, ``<EMAIL_1>``, ``<NATIONAL_ID_1>`` or ``<CARD_1>``; the real values stay in
the conversation's ``Vault``. They come back at three boundaries only: a tool call's arguments
before the tool runs, the reply before it is sent to the customer, and the handover summary
staff read. Logs keep placeholders only.

Detection (when unsure, mask):
- phones: Egyptian mobiles (``01[0125]`` + 8 digits, with ``+20``, ``0020`` or ``20``) and any
  number written with ``+`` or ``00`` (E.164, 8-15 digits); spaces, dashes, dots and brackets
  inside are allowed. Also Saudi mobiles written ``9665`` + 8 digits. A bare digit run that is
  not one of these is not a phone (order numbers stay readable).
- an Egyptian mobile glued to a word (``tel010...``); one without its leading 0
  (``10...``) only after a phone word, or order numbers would be taken for it.
- across commas, slashes and line breaks (they also separate lists, dates and prices): only a
  whole Egyptian mobile starting with its own prefix, or a card in card groups passing Luhn.
- emails.
- Egyptian national IDs: 14 digits, century digit 2 or 3 and a real date of birth. The two
  governorate digits are not required to be a known code: an ID with a real century and date
  is masked whatever its governorate (unsure, so masked).
- card numbers: 13-19 digits. Unbroken, or with groups typed together (4-8-4), they must pass
  Luhn. Written in card groups (4-4-4-4 ...) they are masked even when Luhn fails, if they start
  like a card (3-6): a list of order numbers or years is left alone.
Arabic-Indic and Persian digits are read as digits, and so are JSON ``\\uXXXX`` escapes.

The engine and the channel runtime call this module at a few hook points only; every rule
lives here.
"""

import logging
import re
from collections.abc import Callable, Iterable, Iterator
from dataclasses import dataclass, field, replace
from datetime import UTC, date, datetime, timedelta
from typing import Any, cast

from sqlalchemy import event, select
from sqlalchemy.orm import Session, object_session
from sqlalchemy.orm.attributes import flag_modified

from app.core_client import OmniCoreClient
from app.models import AiSession
from app.providers.base import ChatMessage, ChatRequest
from app.secret_box import SecretBoxError, decrypt_json, encrypt_json, resolve_key
from app.workspace_switches import fetch_or_safe_default

logger = logging.getLogger(__name__)

PHONE, EMAIL, NATIONAL_ID, CARD = "PHONE", "EMAIL", "NATIONAL_ID", "CARD"
KINDS = (PHONE, EMAIL, NATIONAL_ID, CARD)
VAULT_STATE_KEY = "pii_vault"  # on ``omni_ai.sessions.state``
# The longest text the engine logs in one field (``EXCERPT_CHARS``, ``QUESTION_CHARS``): a text
# this long was probably cut, maybe inside a number.
LOG_CHARS = 500
# A vault lives this long after the conversation's last AI turn (provisional, owner question 2).
VAULT_RETENTION = timedelta(days=30)
UNKNOWN_PLACEHOLDER_REASON = (
    "The AI reply referred to personal data it was not given; a person takes over."
)
IMAGE_NOT_SEEN = "[The customer sent an image the AI Agent cannot see]"
_KIND = "|".join(KINDS)
_PLACEHOLDER = re.compile(rf"<(?:{_KIND})_\d+>")
# A placeholder the vault cannot restore: unknown, or garbled by the model. In brackets it is
# always one; unwrapped (``PHONE_1``, ``{phone_1}``) only when the vault holds that kind, as a
# product code may read the same.
_BRACKETED = re.compile(rf"<\s*(?:{_KIND})")
_BRACKETED_ANY_CASE = re.compile(_BRACKETED.pattern, re.IGNORECASE)
_UNWRAPPED = re.compile(rf"\b({_KIND})_\d", re.IGNORECASE)
_LAST_WORD = re.compile(r"\s*(\S+)\s*$")


class UnknownPlaceholder(Exception):
    """A reply holds a placeholder the conversation's vault does not know."""

    def __init__(self) -> None:
        super().__init__(UNKNOWN_PLACEHOLDER_REASON)


# One character for one character, so a match in the normalised text is the same span in the
# original text.
# Arabic-Indic and Persian digits, and what a pasted number carries: non-breaking and narrow
# spaces and direction marks read as a space, the typographic hyphens and dashes as "-".
_SPACES = (
    "\u200b\u200c\u200d\ufeff\u00a0\u2007\u2009\u202f"
    "\u200e\u200f\u202a\u202b\u202c\u202d\u202e\u2066\u2067\u2068\u2069"
)
_DASHES = "\u2010\u2011\u2012\u2013\u2014\u2212"
_DIGITS = str.maketrans(
    "٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹" + _SPACES + _DASHES,
    "01234567890123456789" + " " * len(_SPACES) + "-" * len(_DASHES),
)
# Escapes inside a JSON string (tool results): a line break or tab is two characters that are
# not text; ``\\uXXXX`` is the one character it stands for.
_ESCAPE = re.compile(r"\\(?:[nrtfb]|u([0-9a-fA-F]{4}))")
# Only an ASCII address character before it continues an address: Arabic text may touch it.
_EMAIL = re.compile(
    r"(?<![A-Za-z0-9._%+-])[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}"
)
# A run of digits, possibly with one leading "+" and separators between digits. Never starts
# right after a letter, digit or "_" (codes such as ``ORD2024`` or a placeholder's number).
_NUMBER = re.compile(r"(?<![0-9A-Za-z_+])\+?\(?\d(?:[ .()\-]{0,3}\d)*")
_GROUP = re.compile(r"\+?\d+")
_LOOSE = re.compile(r"(?<![0-9A-Za-z_+])\+?\d+(?:[ .()\-,/\r\n\t\u060c]{1,3}\d+)+")
_LOOSE_SEPARATOR = re.compile(r"[,/\r\n\t\u060c]")
# How an Egyptian mobile written in pieces starts: "010...", or its country code alone. Not
# "01/10/2026, 150", which joins into eleven digits too.
_LOOSE_MOBILE_START = re.compile(r"\+?(?:0020|20)|(?:\+?20|0020)?01[0125]\d*")
_ATTACHED_MOBILE = re.compile(r"(?<=[A-Za-z])(?:01[0125]\d{8}|\+?201[0125]\d{8})(?![0-9A-Za-z_])")
_BARE_MOBILE = re.compile(r"(?<![0-9A-Za-z_+])1[0125]\d{8}(?![0-9A-Za-z_])")
_PHONE_WORD = re.compile(
    r"(?:phone|mobile|\bmob\b|\btel\b|\bcall\b|whats|contact|موبايل|محمول|هاتف|تليفون|تلفون"
    r"|رقمي|واتس|كلمني|اتصل)[^0-9\n]{0,20}$",
    re.IGNORECASE,
)
_SAUDI_MOBILE = re.compile(r"9665\d{8}")
_EGYPT_INTL = re.compile(r"200?1[0125]\d{8}")  # after "+" or "00"
_EGYPT_LOCAL = re.compile(r"(?:20)?01[0125]\d{8}|201[0125]\d{8}")
# Egyptian landlines with their trunk 0: Cairo and Giza, Alexandria, the governorates.
_EGYPT_LANDLINE = re.compile(
    r"0(?:2\d{8}|3\d{7}|(?:4[05-8]|5[057]|6[245689]|8[2468]|9[23567])\d{7})"
)
MAX_DIGITS = 19  # the longest card; longer runs are tried in shorter windows


@dataclass(frozen=True)
class Policy:
    """What is masked: ``personal`` (Mask personal data) masks every kind; ``cards`` (Mask
    card numbers) masks cards whatever ``personal`` says."""

    personal: bool
    cards: bool

    def masks(self, kind: str) -> bool:
        return self.personal or (self.cards and kind == CARD)

    @property
    def active(self) -> bool:
        return self.personal or self.cards


def policy_for(core: OmniCoreClient, *, account_id: int) -> Policy:
    """The workspace's two switches; both On when omni-core cannot answer."""
    switches = fetch_or_safe_default(core, account_id=account_id)
    return Policy(personal=switches.mask_personal_data, cards=switches.mask_card_numbers)


def is_masking_on(core: OmniCoreClient, *, account_id: int) -> bool:
    """Whether Mask personal data is On for ``account_id`` (On when omni-core cannot answer).
    For features that cannot mask what they send (a voice note's audio) and decide what to do
    when it is On."""
    return policy_for(core, account_id=account_id).personal


@dataclass
class Vault:
    """One conversation's placeholders: placeholder -> real value, and (kind, normalised
    value) -> placeholder so one value always gets one placeholder."""

    values: dict[str, str] = field(default_factory=dict)
    keys: dict[str, str] = field(default_factory=dict)

    def placeholder(self, kind: str, key: str, value: str) -> str:
        found = self.keys.get(f"{kind}:{key}")
        if found is not None:
            return found
        # Highest + 1, not the count: a merge can leave a gap.
        taken = (int(p[len(kind) + 2 : -1]) for p in self.values if p.startswith(f"<{kind}_"))
        number = max(taken, default=0) + 1
        placeholder = f"<{kind}_{number}>"
        self.keys[f"{kind}:{key}"] = placeholder
        self.values[placeholder] = value
        return placeholder


@dataclass(frozen=True)
class _Found:
    start: int
    end: int
    kind: str
    key: str  # normalised: one key, one placeholder
    value: str  # what a tool and the customer get back


def _luhn(digits: str) -> bool:
    total = 0
    for index, char in enumerate(reversed(digits)):
        value = int(char)
        if index % 2 == 1:
            value = value * 2 - 9 if value > 4 else value * 2
        total += value
    return total % 10 == 0


def _real_birth_date(digits: str) -> bool:
    century = {"2": 1900, "3": 2000}.get(digits[0])
    if century is None:
        return False
    try:
        date(century + int(digits[1:3]), int(digits[3:5]), int(digits[5:7]))
    except ValueError:
        return False
    return True


def _card_groups(groups: list[str]) -> bool:
    """Written like a card: at least three groups of four digits, the last one 1-4 digits
    (``4111 1111 1111 1111``), or the 4-6-5 and 4-6-4 of Amex and Diners."""
    sizes = [len(g) for g in groups]
    if sizes in ([4, 6, 5], [4, 6, 4]):
        return True
    return len(sizes) >= 3 and all(s == 4 for s in sizes[:-1]) and 1 <= sizes[-1] <= 4


def _card(digits: str, groups: list[str]) -> bool:
    """Whether 13-19 ``digits`` written as ``groups`` are a card. Several groups must look like
    one: order numbers side by side can pass Luhn when joined."""
    if _card_groups(groups):
        return digits[0] in "3456" or _luhn(digits)
    # shortcut: 8-8 is left alone, it cannot be told from two order numbers
    together = all(len(g) % 4 == 0 for g in groups) and any(len(g) == 4 for g in groups)
    return (len(groups) == 1 or together) and _luhn(digits)


def _phone(text: str) -> str | None:
    """The phone's normalised form (``+`` and digits), or None."""
    plus = text.startswith("+")
    digits = text.lstrip("+")
    shortest = 8
    if not plus and digits.startswith("00"):
        # "00" and only 8 or 9 digits is more likely an order number with leading zeros.
        plus, digits, shortest = True, digits[2:], 10
    if plus:
        if _EGYPT_INTL.fullmatch(digits):
            return "+20" + digits[-10:]
        if re.match(r"201[0125]", digits) and len(digits) > 12:
            return None  # an Egyptian mobile with the next number joined to it
        return "+" + digits if shortest <= len(digits) <= 15 and digits[0] != "0" else None
    if _SAUDI_MOBILE.fullmatch(digits):
        return "+" + digits
    if _EGYPT_LANDLINE.fullmatch(digits):
        return "+20" + digits[1:]
    return "+20" + digits[-10:] if _EGYPT_LOCAL.fullmatch(digits) else None


def _classify(text: str, groups: list[str]) -> tuple[str, str, str] | None:
    """(kind, key, value) of one number written as ``groups``, or None when it is not
    personal data."""
    phone = _phone(text)
    if phone is not None:
        # It comes back as it was written (Western digits, no separators): a contact may be
        # stored either way, and a link such as wa.me/20... must stay whole.
        return PHONE, phone, text
    digits = text.lstrip("+")
    if text.startswith("+"):
        return None
    if len(digits) == 14 and _real_birth_date(digits):
        return NATIONAL_ID, digits, digits
    if 13 <= len(digits) <= 19 and _card(digits, groups):
        return CARD, digits, digits
    return None


def _numbers(normalised: str) -> Iterator[_Found]:
    """Numbers in ``normalised``: each run is cut at its separators into groups, and the
    longest window of groups (at most MAX_DIGITS digits) that is personal data wins."""
    for run in _NUMBER.finditer(normalised):
        groups = [
            (run.start() + m.start(), run.start() + m.end(), m.group())
            for m in _GROUP.finditer(run.group())
        ]
        index = 0
        while index < len(groups):
            stop, digits = index, 0
            while stop < len(groups) and digits + len(groups[stop][2]) <= MAX_DIGITS + 1:
                digits += len(groups[stop][2])
                stop += 1
            for end in range(stop, index, -1):
                part = groups[index:end]
                found = _classify("".join(g[2] for g in part), [g[2].lstrip("+") for g in part])
                if found is not None:
                    yield _Found(part[0][0], part[-1][1], *found)
                    index = end
                    break
            else:
                index += 1


def _loose(digits: str, groups: list[str]) -> tuple[str, str, str] | None:
    """(kind, key, value) of ``groups`` written across commas, slashes or lines."""
    if _LOOSE_MOBILE_START.fullmatch(groups[0]):
        value = "+" + digits if groups[0].startswith("+") else digits
        phone = _phone(value)
        if phone is not None and re.fullmatch(r"\+201[0125]\d{8}", phone):
            return PHONE, phone, value
    sizes = [len(g.lstrip("+")) for g in groups]
    if (
        13 <= len(digits) <= 19
        and _card_groups([g.lstrip("+") for g in groups])
        and sizes[0] == 4
        and digits[0] in "3456"
        and _luhn(digits)
    ):
        return CARD, digits, digits
    return None


def _loose_numbers(normalised: str) -> Iterator[_Found]:
    for run in _LOOSE.finditer(normalised):
        groups = list(_GROUP.finditer(run.group()))
        index = 0
        while index < len(groups):
            # 8 groups: more than any mobile or card is written in.
            for end in range(min(len(groups), index + 8), index + 1, -1):
                part = groups[index:end]
                first, last = run.start() + part[0].start(), run.start() + part[-1].end()
                if not _LOOSE_SEPARATOR.search(normalised, first, last):
                    continue
                written = [g.group() for g in part]
                found = _loose("".join(g.lstrip("+") for g in written), written)
                if found is not None:
                    yield _Found(first, last, *found)
                    index = end
                    break
            else:
                index += 1


def _glued_mobiles(normalised: str) -> Iterator[_Found]:
    """Mobiles the number runs cannot see: glued to a Latin word, or written without the
    leading 0 after a phone word."""
    for m in _ATTACHED_MOBILE.finditer(normalised):
        key = "+20" + m.group()[-10:]
        yield _Found(m.start(), m.end(), PHONE, key, m.group())
    for m in _BARE_MOBILE.finditer(normalised):
        if _PHONE_WORD.search(normalised, max(0, m.start() - 30), m.start()):
            yield _Found(m.start(), m.end(), PHONE, "+20" + m.group(), m.group())


def _normalise(text: str) -> tuple[str, list[int]]:
    """``text`` as it is matched, and where each of its characters (and its end) starts in
    ``text``."""
    out: list[str] = []
    starts: list[int] = []
    at = 0
    for m in _ESCAPE.finditer(text):
        out.append(text[at : m.start()])
        starts.extend(range(at, m.start()))
        if m.group(1):
            out.append(chr(int(m.group(1), 16)))
            starts.append(m.start())
        else:
            out.append("  ")
            starts.extend((m.start(), m.start() + 1))
        at = m.end()
    out.append(text[at:])
    starts.extend(range(at, len(text) + 1))
    return "".join(out).translate(_DIGITS), starts


def detect(text: str) -> list[_Found]:
    """Every piece of personal data in ``text``, in order, not overlapping."""
    normalised, starts = _normalise(text)
    found = [
        _Found(m.start(), m.end(), EMAIL, m.group().lower(), m.group())
        for m in _EMAIL.finditer(normalised)
    ]
    # In this order: a number in pieces is longer than anything found inside it.
    for numbers in (_loose_numbers, _numbers, _glued_mobiles):
        for number in numbers(normalised):
            if not any(number.start < f.end and f.start < number.end for f in found):
                found.append(number)
    return [
        replace(f, start=starts[f.start], end=starts[f.end])
        for f in sorted(found, key=lambda f: f.start)
    ]


class Masker:
    """Masks text for the model and logs with ``policy``, remembering values in ``vault``.
    With a ``session`` and ``key`` (a channel conversation), the vault is kept on the session,
    sealed, each time a request for the model is built: a placeholder the model can see can
    always be restored, in this run (a handover summary) and in later ones."""

    def __init__(
        self,
        policy: Policy,
        vault: Vault,
        *,
        session: AiSession | None = None,
        key: bytes | None = None,
        as_written: bool = False,
    ) -> None:
        self.policy, self.vault = policy, vault
        # A value comes back as typed, not tidied: the agent's own draft must not change.
        self.as_written = as_written
        self.session, self.key = session, key

    def keep(self) -> None:
        """Seals the vault onto the session, valid VAULT_RETENTION from now: merged with what
        another run of the conversation stored meanwhile, under the session row lock (held
        until the next commit, which the caller makes before it calls a provider)."""
        if self.session is None or self.key is None:
            return
        self._merge(_vault_in(locked_state(self.session), self.key, self.session.id))
        if self.vault.values:
            write_state(self.session, {VAULT_STATE_KEY: seal(self.vault, self.key)})

    def _merge(self, stored: "Vault") -> None:
        """``stored`` wins: its numbers may already be in another run's request. Only a value of
        this run that was rolled back, so never sent, can clash, and it is dropped."""
        values, keys = dict(stored.values), dict(stored.keys)
        for key, placeholder in self.vault.keys.items():
            if key not in keys and placeholder not in values:
                keys[key], values[placeholder] = placeholder, self.vault.values[placeholder]
        self.vault = Vault(values, keys)

    def _placeholder(self, kind: str, key: str, value: str) -> str:
        """A new value takes its number under the row lock and is saved at once, so two runs
        of one conversation never give one number to two values."""
        if f"{kind}:{key}" in self.vault.keys:
            return self.vault.placeholder(kind, key, value)
        self.keep()
        placeholder = self.vault.placeholder(kind, key, value)
        self.keep()
        return placeholder

    def detached(self) -> "Masker":
        """A copy that never touches the database, for a failure log."""
        return Masker(self.policy, Vault(dict(self.vault.values), dict(self.vault.keys)))

    @property
    def active(self) -> bool:
        return self.policy.active

    def mask(self, text: str) -> str:
        if not self.policy.active or not text:
            return text
        out: list[str] = []
        at = 0
        for found in detect(text):
            kind = found.kind
            # Some card numbers also read as a national ID: the card switch still covers them.
            if kind == NATIONAL_ID and not self.policy.personal and _luhn(found.value):
                kind = CARD
            if not self.policy.masks(kind):
                continue
            written = text[found.start : found.end]
            key, value = (written, written) if self.as_written else (found.key, found.value)
            out.append(text[at : found.start])
            out.append(self._placeholder(kind, key, value))
            at = found.end
        out.append(text[at:])
        return "".join(out)

    # --- towards the model and the logs -----------------------------------------------------

    def for_model(self, request: ChatRequest) -> ChatRequest:
        """``request`` with every message masked (the system prompt is the Soul, never customer
        text). Placeholders the customer typed are defanged first, so they are never restored."""
        if not self.policy.active:
            return request
        masked = replace(request, messages=tuple(self._message(m) for m in request.messages))
        self.keep()
        return masked

    def for_store(self, messages: Iterable[ChatMessage]) -> list[ChatMessage]:
        """``messages`` as they may be kept (a held call's conversation, a flow's turns):
        masked like a model request. ``restore_messages`` reads them back."""
        if not self.policy.active:
            return list(messages)
        return [self._message(m) for m in messages]

    def restore_messages(self, messages: Iterable[ChatMessage]) -> list[ChatMessage]:
        """Stored messages with their real values again, so ``for_model`` does not take this
        conversation's own placeholders for typed ones. A placeholder the vault no longer
        holds is defanged: a new value may get the same number."""

        def back(text: str) -> str:
            return defang(self.restore(text))

        return [
            replace(
                m,
                content=back(m.content),
                tool_calls=tuple(
                    replace(c, arguments=_walk(c.arguments, back)) for c in m.tool_calls
                ),
            )
            for m in messages
        ]

    def _message(self, message: ChatMessage) -> ChatMessage:
        # Customer text (with the Knowledge Base excerpts of the turn) is defanged; tool results
        # are not: a sub-agent's answer is written with placeholders of this vault.
        text = defang(message.content) if message.role == "user" else message.content
        calls = tuple(
            replace(c, arguments=_walk(c.arguments, self.mask)) for c in message.tool_calls
        )
        masked = replace(message, content=self.mask(text), tool_calls=calls)
        if self.policy.personal and message.image_urls:
            # A photo cannot be masked: it stays here, like a voice note's audio.
            said = "\n\n".join(t for t in (masked.content, IMAGE_NOT_SEEN) if t)
            masked = replace(masked, content=said, image_urls=())
        return masked

    def log_text(self, text: str, *, cut: int = LOG_CHARS) -> str:
        """``text`` as a log may keep it; a text cut at ``cut`` loses its trailing fragment
        if that holds digits or ``@`` (half a phone number is still personal data)."""
        masked = self.mask(text)
        if self.policy.active and len(text) >= cut:
            masked = _drop_cut_tail(masked)
        return masked

    def for_log(self, values: dict[str, Any]) -> dict[str, Any]:
        """An ``ai_run_steps`` row's values with placeholders only."""
        if not self.policy.active:
            return values
        out = dict(values)
        if isinstance(out.get("arguments"), dict):
            out["arguments"] = _walk(out["arguments"], self.log_text)
        if isinstance(out.get("result_excerpt"), str):
            out["result_excerpt"] = self.log_text(out["result_excerpt"])
        return out

    # --- back to real values -----------------------------------------------------------------

    def restore(self, text: str) -> str:
        """Every known placeholder in ``text`` replaced with its real value."""
        if not self.vault.values or not text:
            return text
        return _PLACEHOLDER.sub(lambda m: self.vault.values.get(m.group(), m.group()), text)

    def restore_for_staff(self, arguments: dict[str, Any]) -> dict[str, Any]:
        """Arguments as staff read them (a held call's reviewer): never to a model or a log."""
        restored: dict[str, Any] = _walk(arguments, self.restore)
        return restored

    def restore_arguments(self, arguments: dict[str, Any]) -> dict[str, Any]:
        """A tool call's arguments with the real values, just before the tool runs; raises
        ``UnknownPlaceholder`` so a tool never gets (or shows the customer) a placeholder."""
        restored: dict[str, Any] = _walk(arguments, self.restore_reply)
        return restored

    def restore_reply(self, reply: str) -> str:
        """The reply the customer gets; raises ``UnknownPlaceholder`` when a placeholder is
        left that the vault does not know (or the model garbled one)."""
        restored = self.restore(reply)
        if (self.policy.active or self.vault.values) and self._leftover(restored):
            raise UnknownPlaceholder()
        return restored

    def _leftover(self, text: str) -> bool:
        # With values to lose, a placeholder rewritten in another case counts too.
        bracketed = _BRACKETED_ANY_CASE if self.vault.values else _BRACKETED
        held = {p[1:].rsplit("_", 1)[0] for p in self.vault.values}
        return bool(bracketed.search(text)) or any(
            m.group(1).upper() in held for m in _UNWRAPPED.finditer(text)
        )


def _drop_cut_tail(text: str) -> str:
    """Drops trailing words that hold a digit or ``@`` (not a placeholder): the end of a cut
    text may be half a phone number or address."""
    while True:
        last = _LAST_WORD.search(text)
        if last is None or _PLACEHOLDER.search(last.group(1)):
            break
        if not any(c.isdigit() or c == "@" for c in last.group(1)):
            break
        text = text[: last.start()]
    return text + " …"


def _walk(value: Any, apply: Callable[[str], str]) -> Any:
    """``value`` (JSON-like) with ``apply`` on every string in it."""
    if isinstance(value, str):
        return apply(value)
    if isinstance(value, dict):
        return {k: _walk(v, apply) for k, v in value.items()}
    if isinstance(value, list):
        return [_walk(v, apply) for v in value]
    return value


def defang(text: str) -> str:
    """``<PHONE_1>`` written by a customer or a tool becomes ``‹PHONE_1>``: it can never be
    restored to a real value."""
    return _PLACEHOLDER.sub(lambda m: "‹" + m.group()[1:], text) if text else text


# --- the sealed vault ----------------------------------------------------------------------------


def seal(vault: Vault, key: bytes, *, now: datetime | None = None) -> str:
    """The vault as one SecretBox envelope, valid VAULT_RETENTION from ``now``."""
    expires = (now or datetime.now(UTC)) + VAULT_RETENTION
    return encrypt_json(
        {"values": vault.values, "keys": vault.keys, "expires_at": expires.isoformat()}, key
    )


def unseal(sealed: str, key: bytes, *, now: datetime | None = None) -> Vault:
    """The vault in ``sealed``; an empty one once it expired. Raises ``SecretBoxError`` when
    the envelope cannot be read."""
    data = decrypt_json(sealed, key)
    expires = datetime.fromisoformat(str(data.get("expires_at") or "1970-01-01T00:00:00+00:00"))
    if (now or datetime.now(UTC)) >= expires:
        return Vault()
    return Vault(dict(data.get("values") or {}), dict(data.get("keys") or {}))


def locked_state(session: AiSession) -> dict[str, Any]:
    """The session's state as the database has it now, its row locked until the next commit.
    Sessions here do not expire on commit, so ``session.state`` may be another run's past."""
    db = cast(Session, object_session(session))  # every caller's session row is persistent
    query = select(AiSession.state).where(AiSession.id == session.id).with_for_update()
    return dict(db.scalar(query) or {})


def write_state(session: AiSession, changes: dict[str, Any]) -> None:
    """``changes`` over the stored state, so no other run's keys (its vault) are lost."""
    session.state = {**locked_state(session), **changes}
    flag_modified(session, "state")


def _vault_of(session: AiSession | None, key: bytes) -> Vault:
    if session is None:
        return Vault()
    return _vault_in(session.state or {}, key, session.id)


def _vault_in(state: dict[str, Any], key: bytes, session_id: int) -> Vault:
    sealed = state.get(VAULT_STATE_KEY)
    if not isinstance(sealed, str):
        return Vault()
    try:
        return unseal(sealed, key)
    except (SecretBoxError, ValueError):
        # A vault that cannot be read starts empty: a placeholder it held is unknown now, so a
        # reply that uses one is handed over, never sent.
        logger.warning("The personal data vault of session %s cannot be read", session_id)
        return Vault()


def for_conversation(
    core: OmniCoreClient, session: AiSession, *, account_id: int, production: bool
) -> Masker:
    """The masker of a channel conversation's turn: the workspace's switches and the vault
    kept on its session."""
    key = resolve_key(production=production)
    return Masker(
        policy_for(core, account_id=account_id), _vault_of(session, key), session=session, key=key
    )


OFF = Masker(Policy(personal=False, cards=False), Vault())


def stored_restorer(db: Session, session_id: int | None) -> Callable[[str], str]:
    """``restore`` with the vault kept on a session: what was stored masked (a held call's
    turns, a logged tool argument) reads with its real values again."""
    session = db.get(AiSession, session_id) if session_id is not None else None
    return Masker(OFF.policy, _vault_of(session, resolve_key())).restore


# --- the daily clean-up of the sessions -----------------------------------------------------------

REPLY_KEYS = ("reply_key", "reply_started", "reply_answer")
PURGE_BATCH = 500


@event.listens_for(AiSession, "before_insert")
@event.listens_for(AiSession, "before_update")
def _look_again(_mapper: object, _connection: object, session: AiSession) -> None:
    """A session that starts to hold real values gets a day for the clean-up. A later write does
    not move it: the clean-up reads what is there then, and gives a new day if it must."""
    state = session.state or {}
    if session.private_until is None and (state.get(VAULT_STATE_KEY) or state.get("reply_started")):
        session.private_until = datetime.now(UTC) + VAULT_RETENTION


def _expiry(sealed: object, key: bytes) -> datetime | None:
    """When a sealed vault ends; None when it is empty or cannot be read."""
    if not isinstance(sealed, str):
        return None
    try:
        data = decrypt_json(sealed, key)
        return datetime.fromisoformat(str(data["expires_at"])) if data.get("values") else None
    except (SecretBoxError, KeyError, ValueError):
        return None


def purge_expired_vaults(db: Session, key: bytes, *, now: datetime | None = None) -> int:
    """Removes the vaults that expired (or cannot be read) and the answers as old as a vault from
    the sessions whose day has come; the number of sessions cleared. Run daily
    (``app.privacy.tasks``). A batch at a time: a company may have millions of sessions."""
    now = now or datetime.now(UTC)
    removed = 0
    due = (
        select(AiSession)
        .where(AiSession.private_until <= now)
        .order_by(AiSession.private_until)
        .limit(PURGE_BATCH)
        # A conversation that is being answered right now has its turn tomorrow.
        .with_for_update(skip_locked=True)
        .execution_options(populate_existing=True)
    )
    while sessions := db.scalars(due).all():
        for session in sessions:
            state, days = dict(session.state or {}), []
            ends = _expiry(state.get(VAULT_STATE_KEY), key)
            if ends is not None and ends > now:
                days.append(ends)
            else:
                state.pop(VAULT_STATE_KEY, None)
            started = float(state.get("reply_started") or 0)
            answered = datetime.fromtimestamp(started, UTC) + VAULT_RETENTION
            if answered > now:
                days.append(answered)
            else:
                state = {k: v for k, v in state.items() if k not in REPLY_KEYS}
            if state != session.state:
                session.state = state
                removed += 1
            session.private_until = min(days, default=None)
        db.commit()
        db.expunge_all()
    return removed
