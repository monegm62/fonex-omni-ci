"""Smart Search column roles (reference ``column_config``).

- Search (``embedding_columns``): ranked by full-text (and vectors when embeddings are on);
  at least one is required.
- Match (``enum_columns``): exact filters the model picks from real values; whitespace mode
  ``preserve`` / ``trim`` / ``remove``.
- Range (``range_columns``): numeric min / max filters.
- Ignore (``skip_columns``): not stored.
- Every other column is Readonly: returned with results, never searched.
"""

import math
import re
from typing import Any, Literal

from pydantic import BaseModel, Field, model_validator

from app.kb.text import normalize

MAX_MATCH_VALUES = 50
_NUMBER = re.compile(r"-?\d+(?:\.\d+)?")


class EnumColumn(BaseModel):
    column: str = Field(min_length=1, max_length=255)
    whitespace_mode: Literal["preserve", "trim", "remove"] = "trim"


class RangeColumn(BaseModel):
    column: str = Field(min_length=1, max_length=255)


class ColumnConfig(BaseModel):
    embedding_columns: list[str] = Field(default_factory=list, max_length=100)
    enum_columns: list[EnumColumn] = Field(default_factory=list, max_length=100)
    range_columns: list[RangeColumn] = Field(default_factory=list, max_length=100)
    skip_columns: list[str] = Field(default_factory=list, max_length=100)

    @model_validator(mode="after")
    def _one_role_each(self) -> "ColumnConfig":
        if not self.embedding_columns:
            raise ValueError("At least one column should be marked as Search")
        named = [
            *self.embedding_columns,
            *(c.column for c in self.enum_columns),
            *(c.column for c in self.range_columns),
            *self.skip_columns,
        ]
        if len(named) != len(set(named)):
            raise ValueError("A column can have only one role")
        return self

    def check_against(self, columns: list[str]) -> None:
        unknown = [c for c in self.named() if c not in columns]
        if unknown:
            raise ValueError(f"Unknown columns: {', '.join(unknown)}")

    def named(self) -> list[str]:
        return [
            *self.embedding_columns,
            *(c.column for c in self.enum_columns),
            *(c.column for c in self.range_columns),
            *self.skip_columns,
        ]

    def match_modes(self) -> dict[str, str]:
        return {c.column: c.whitespace_mode for c in self.enum_columns}

    def range_names(self) -> list[str]:
        return [c.column for c in self.range_columns]


def match_value(value: str, mode: str) -> str:
    if mode == "trim":
        return value.strip()
    if mode == "remove":
        return re.sub(r"\s+", "", value)
    return value


def number(value: str) -> float | None:
    """ "EGP 1,250.50" -> 1250.5; no number -> None."""
    found = _NUMBER.search((value or "").replace(",", ""))
    if not found:
        return None
    result = float(found.group())
    return result if math.isfinite(result) else None


def prepare_row(config: ColumnConfig, row: dict[str, str]) -> tuple[dict[str, Any], str]:
    """The stored columns (Ignore dropped, Match normalised, Range numeric) and search text."""
    skip = set(config.skip_columns)
    modes = config.match_modes()
    ranges = set(config.range_names())
    cols: dict[str, Any] = {}
    for name, value in row.items():
        if name in skip:
            continue
        if name in modes:
            cols[name] = match_value(value, modes[name])
        elif name in ranges:
            cols[name] = number(value)
        else:
            cols[name] = value
    search_text = normalize(" ".join(row.get(c, "") for c in config.embedding_columns))
    return cols, search_text


def match_values(config: ColumnConfig, rows: list[dict[str, Any]]) -> dict[str, list[str]]:
    """Distinct values per Match column, offered to the model as an enum. A column with more
    than 50 values gets no enum (a cut list would hide the rest from the model)."""
    values: dict[str, dict[str, None]] = {c: {} for c in config.match_modes()}
    for cols in rows:
        for name, seen in values.items():
            value = cols.get(name)
            if value and len(seen) <= MAX_MATCH_VALUES:
                seen.setdefault(str(value), None)
    return {name: list(seen) for name, seen in values.items() if len(seen) <= MAX_MATCH_VALUES}
