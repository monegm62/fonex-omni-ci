"""Replies are plain text: no channel, nor the Inbox, should show a model's Markdown."""

import re
from typing import Any

# Bold stands between spaces, punctuation or Arabic letters (a prefix may touch it: "و**الشحن**").
# Anything else is content: arithmetic, a file pattern, a code.
_BOLD = re.compile(
    r"(?<![^\s(\"'«\u0600-\u06FF])\*\*(?=[^\s*/])([^*\n]*[^\s*/])\*\*"
    r"(?![^\s.,:;!?)\"'»\u0600-\u06FF])"
)


def plain_text(reply: str) -> str:
    return _BOLD.sub(r"\1", reply)


def plain_carousel(args: dict[str, Any]) -> dict[str, Any]:
    """The ``send_carousel`` arguments with their visible texts in plain text."""

    def plain(row: dict[str, Any], keys: tuple[str, ...]) -> dict[str, Any]:
        return row | {k: plain_text(row[k]) for k in keys if isinstance(row.get(k), str)}

    cards = args.get("cards")
    if isinstance(cards, list):
        shown = [plain(c, ("title", "subtitle")) if isinstance(c, dict) else c for c in cards]
        args = args | {"cards": shown}
    return plain(args, ("text",))
