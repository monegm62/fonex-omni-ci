"""Checks a value against a JSON schema that a user wrote. ``jsonschema`` alone opens every
address or local file a ``$ref`` names, and runs a ``pattern`` that may never end."""

from collections.abc import Iterator
from typing import Any

import jsonschema
from jsonschema import validators
from jsonschema.exceptions import best_match
from referencing import Registry
from referencing.exceptions import Unresolvable

# References that point at each other can double at every step.
MAX_REFERENCES = 10_000
# Their keys are names the user chose, not keywords; the others hold plain values.
_NAMED = frozenset({"properties", "$defs", "definitions", "dependentSchemas"})
_VALUES = frozenset({"const", "enum", "default", "examples"})


def check_schema(schema: Any) -> None:
    """Raises ValueError for a schema that is invalid or that this service must not run."""
    try:
        validators.validator_for(schema, default=jsonschema.Draft202012Validator).check_schema(
            schema
        )
        _refuse(schema)
    except jsonschema.SchemaError as exc:
        raise ValueError(f"Invalid schema: {exc.message}") from exc
    except RecursionError as exc:
        raise ValueError("Invalid schema: it is nested too deeply") from exc


def _refuse(schema: Any) -> None:
    if isinstance(schema, list):
        for item in schema:
            _refuse(item)
    if not isinstance(schema, dict):
        return
    for key, value in schema.items():
        if key == "$ref" and not str(value).startswith("#"):
            raise ValueError("Invalid schema: $ref may only point inside the schema")
        if key in ("$dynamicRef", "$recursiveRef", "pattern", "patternProperties"):
            raise ValueError(f"Invalid schema: {key} is not supported")
        if key in _NAMED and isinstance(value, dict):
            _refuse(list(value.values()))
        elif key not in _VALUES:
            _refuse(value)


def validate(value: Any, schema: dict[str, Any]) -> None:
    """Raises ``jsonschema.ValidationError`` when ``value`` does not fit, and ValueError when the
    schema cannot be used."""
    check_schema(schema)
    base = validators.validator_for(schema, default=jsonschema.Draft202012Validator)
    follow, used = base.VALIDATORS["$ref"], 0

    def ref(validator: Any, target: Any, instance: Any, inside: Any) -> Iterator[Any]:
        nonlocal used
        used += 1
        if used > MAX_REFERENCES:
            raise ValueError("The schema follows too many references")
        yield from follow(validator, target, instance, inside) or ()

    limited = validators.extend(base, {"$ref": ref})
    try:
        error = best_match(limited(schema, registry=Registry()).iter_errors(value))
    except (Unresolvable, RecursionError) as exc:
        raise ValueError("The schema has a reference that cannot be followed") from exc
    if error is not None:
        raise error
