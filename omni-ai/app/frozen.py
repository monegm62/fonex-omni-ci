"""What a version freezes of the items AI Agents share (owner decision, wayfinder #25: prompt,
tools and retrieval settings are frozen per version).

Each link of an agent row (``agent_skills``, ``agent_sources``, ``agent_tools``) keeps a copy;
the runtime reads the shared item with the copy over it. NULL (a row linked without one) reads
the live item. Not frozen: custom tool secrets, whether an MCP tool is still listed, and the
content of Knowledge Base sources.
"""

from typing import Any

from sqlalchemy import inspect

from app.models import CustomTool, KbSource, McpTool, Skill

FIELDS: dict[type, tuple[str, ...]] = {
    Skill: ("name", "instructions"),
    KbSource: ("name", "description", "top_k", "column_config"),
    McpTool: ("name", "description", "input_schema"),
    CustomTool: (
        "name",
        "description",
        "language",
        "source_code",
        "entry_function",
        "parameters",
        "env_prefix",
        "network_allow_list",
    ),
}


def copy_of(item: Skill | KbSource | McpTool | CustomTool) -> dict[str, Any]:
    return {name: getattr(item, name) for name in FIELDS[type(item)]}


def read[Item: (Skill, KbSource, McpTool, CustomTool)](
    item: Item, copy: dict[str, Any] | None
) -> Item:
    """``item`` as a version holds it: a detached object, never saved, so the shared row is
    never written through it."""
    if copy is None:
        return item
    values = {a.key: getattr(item, a.key) for a in inspect(type(item)).column_attrs}
    return type(item)(**{**values, **copy})


def read_source(source: KbSource, copy: dict[str, Any] | None) -> KbSource:
    """``read`` for serving a source. A store sync rewrites the rows with today's column roles,
    so a frozen Match or Range filter today's rows no longer support is left out."""
    held = read(source, copy)
    config, live = held.column_config, source.column_config or {}
    if held is source or not config:
        return held
    narrowed: dict[str, Any] = {
        key: [c for c in config[key] if c["column"] in {x["column"] for x in live.get(key, [])}]
        for key in ("enum_columns", "range_columns")
        if key in config
    }
    held.column_config = {**config, **narrowed}
    return held
