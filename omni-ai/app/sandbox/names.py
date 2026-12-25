"""Name rules for custom tools and the environment variables they receive."""

import re

ENV_NAME_RULE = "Use uppercase letters, digits and underscores; can't start with a digit"
TOOL_NAME_RULE = "Use up to 64 letters, numbers, hyphens or underscores, no spaces."

_ENV_NAME = re.compile(r"[A-Z_][A-Z0-9_]*")
_TOOL_NAME = re.compile(r"[A-Za-z0-9_-]{1,64}")


def is_valid_env_name(name: str) -> bool:
    return _ENV_NAME.fullmatch(name) is not None


def is_valid_tool_name(name: str) -> bool:
    return _TOOL_NAME.fullmatch(name) is not None
