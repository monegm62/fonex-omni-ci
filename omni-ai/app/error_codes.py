"""A code beside every sentence this service refuses with (``error_codes.json``: code -> sentences).

The web app shows its own words for the code; the English sentence stays for API clients. So a
sentence may get better: change it where it is raised and in the file, the code stays
(``tests/test_error_codes.py`` finds a sentence that the file does not know)."""

import json
import re
from pathlib import Path
from typing import Any

CATALOGUE: dict[str, list[str]] = json.loads(
    Path(__file__).with_name("error_codes.json").read_text(encoding="utf-8")
)
_NAME = re.compile(r"{(\w+)}")
_EXACT = {text: code for code, texts in CATALOGUE.items() for text in texts if "{" not in text}


def _pattern(template: str) -> re.Pattern[str]:
    parts = _NAME.split(template)  # text, name, text, name, ... text
    return re.compile(
        "".join(f"(?P<{p}>.+?)" if i % 2 else re.escape(p) for i, p in enumerate(parts)), re.DOTALL
    )


_TEMPLATES = [(_pattern(t), code) for code, texts in CATALOGUE.items() for t in texts if "{" in t]


def find(text: str | None) -> tuple[str | None, dict[str, str]]:
    """(code, the values in the sentence). No code: the words are not ours (a provider's answer)."""
    if not text:
        return None, {}
    if text in _EXACT:
        return _EXACT[text], {}
    for pattern, code in _TEMPLATES:
        if match := pattern.fullmatch(text):
            return code, match.groupdict()
    return None, {}


def body(text: str) -> dict[str, Any]:
    code, values = find(text)
    return {"detail": text, "code": code, "values": values}


def field(name: str, text: str | None) -> dict[str, Any]:
    """A sentence inside an answer: ``sync_error``, ``sync_error_code``, ``sync_error_values``."""
    code, values = find(text)
    return {name: text, f"{name}_code": code, f"{name}_values": values}
