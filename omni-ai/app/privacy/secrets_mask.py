"""Credentials never reach a screen, a tool result or a log: the one rule of omni-ai. It hides
every name omni-flows' ``src/observe/mask.ts`` hides, and also such a name after a prefix
(``stripe_api_key``). ``token`` counts alone or after a credential's word (``session_token``,
``sessionToken``), so a queue or page token is shown."""

import re
from typing import Any

MASK = "\u2022" * 8
# The whole name, or its end after a separator: ``params.api_key``, ``db_password``.
_SECRET_NAME = re.compile(
    r"(^|[-_.])((proxy-)?authorization|(x[-_]?)?api[-_]?key|(set-)?cookie|"
    r"((client|x)[-_]?)?secret([-_]?key)?|(private|access)[-_]?key|password|"
    r"(access|refresh|bearer|auth|x[-_]?auth|session|user|id|api|csrf|client)[-_]?token)$"
    r"|(^|\.)token$",
    re.IGNORECASE,
)
# ``userPassword`` reads as ``user_Password``.
_CAMEL = re.compile(r"(?<=[a-z0-9])(?=[A-Z])")
# A bearer token or one of our API keys inside any text.
_IN_TEXT = re.compile(r"\b(Bearer)\s+[A-Za-z0-9._~+/=-]{8,}|\bfxk_[A-Za-z0-9_-]{20,}")


def _secret(name: Any) -> bool:
    return isinstance(name, str) and _SECRET_NAME.search(_CAMEL.sub("_", name.strip())) is not None


def scrub(text: str) -> str:
    return _IN_TEXT.sub(lambda m: f"Bearer {MASK}" if m.group(1) else MASK, text)


def mask_secrets(value: Any) -> Any:
    if isinstance(value, str):
        return scrub(value)
    if isinstance(value, list):
        return [mask_secrets(v) for v in value]
    if not isinstance(value, dict):
        return value
    # A header written as {key, value} or {name, value}.
    pair = _secret(value.get("key")) or _secret(value.get("name"))
    return {
        k: MASK if _secret(k) or (pair and k == "value") else mask_secrets(v)
        for k, v in value.items()
    }
