"""Read a custom tool's parameters from its source with ``ast``. The code is never imported or run.

A parameter's type comes from its annotation (``str``, ``int``, ``float``, ``bool``, ``list``,
``dict``; no annotation means ``str``). Anything the runner cannot fill from named JSON arguments
is listed with ``UNSUPPORTED_TYPE`` so the editor can ask the author to fix it.
"""

import ast
import math
from dataclasses import dataclass

UNSUPPORTED_TYPE = "This parameter type is not supported."
MAX_SOURCE_BYTES = 200 * 1024  # larger code is not parsed (ast cost grows with size)
SUPPORTED_TYPES = frozenset({"str", "int", "float", "bool", "list", "dict"})

_FunctionNode = ast.FunctionDef | ast.AsyncFunctionDef


@dataclass(frozen=True)
class ToolParameter:
    name: str
    type: str | None  # None when the parameter is unsupported
    required: bool
    default: object  # a literal; meaningful only when ``required`` is False
    error: str | None = None


@dataclass(frozen=True)
class ParameterDetection:
    parameters: tuple[ToolParameter, ...]
    functions: tuple[str, ...]  # top-level functions, for the "Select a function" picker
    entry_found: bool
    syntax_error: str | None = None  # "line N: message"
    from_last_good: bool = False  # parameters/functions come from the last version that parsed


def _parse(source: str) -> ast.Module | str:
    if len(source) > MAX_SOURCE_BYTES or len(source.encode("utf-8", "replace")) > MAX_SOURCE_BYTES:
        return f"The code is too large (over {MAX_SOURCE_BYTES // 1024} KB)."
    try:
        return ast.parse(source, filename="tool.py", mode="exec")
    except SyntaxError as exc:
        return f"line {exc.lineno}: {exc.msg}" if exc.lineno else exc.msg
    except (ValueError, RecursionError, MemoryError) as exc:
        return str(exc) or type(exc).__name__


def _top_level_functions(module: ast.Module) -> dict[str, _FunctionNode]:
    found: dict[str, _FunctionNode] = {}
    for node in module.body:
        if isinstance(node, _FunctionNode):
            found.pop(node.name, None)  # a later definition wins, as at import time
            found[node.name] = node
    return found


def list_functions(source: str) -> tuple[str, ...]:
    module = _parse(source)
    if isinstance(module, str):
        return ()
    return tuple(_top_level_functions(module))


def _annotation_type(node: ast.expr | None) -> str | None:
    if node is None:
        return "str"
    if isinstance(node, ast.Constant) and isinstance(node.value, str):
        try:
            inner = ast.parse(node.value, mode="eval").body
        except SyntaxError:
            return None
        return None if isinstance(inner, ast.Constant) else _annotation_type(inner)
    if isinstance(node, ast.Name) and node.id in SUPPORTED_TYPES:
        return node.id
    if (
        isinstance(node, ast.Subscript)
        and isinstance(node.value, ast.Name)
        and node.value.id in {"list", "dict"}
    ):
        return node.value.id
    return None


_NO_DEFAULT = object()


def _is_json(value: object) -> bool:
    """True for values that survive a JSON round trip unchanged (no tuples, sets, bytes, inf)."""
    if value is None or isinstance(value, str | bool | int):
        return True
    if isinstance(value, float):
        return math.isfinite(value)
    if isinstance(value, list):
        return all(_is_json(v) for v in value)
    if isinstance(value, dict):
        return all(isinstance(k, str) and _is_json(v) for k, v in value.items())
    return False


def _literal(node: ast.expr) -> object:
    try:
        value = ast.literal_eval(node)
        return value if _is_json(value) else _NO_DEFAULT
    except (ValueError, TypeError, SyntaxError, MemoryError, RecursionError):
        return _NO_DEFAULT


def _parameter(arg: ast.arg, default: ast.expr | None, *, by_name: bool = True) -> ToolParameter:
    kind = _annotation_type(arg.annotation)
    value = _NO_DEFAULT if default is None else _literal(default)
    bad_default = default is not None and value is _NO_DEFAULT
    if kind is None or bad_default or not by_name:
        return ToolParameter(arg.arg, None, default is None, None, UNSUPPORTED_TYPE)
    if default is None:
        return ToolParameter(arg.arg, kind, True, None)
    return ToolParameter(arg.arg, kind, False, value)


def _signature(fn: _FunctionNode) -> tuple[ToolParameter, ...]:
    a = fn.args
    positional = [*a.posonlyargs, *a.args]
    pos_defaults: list[ast.expr | None] = [None] * (len(positional) - len(a.defaults))
    pos_defaults += a.defaults
    params: list[ToolParameter] = []
    for i, (arg, default) in enumerate(zip(positional, pos_defaults, strict=True)):
        params.append(_parameter(arg, default, by_name=i >= len(a.posonlyargs)))
    if a.vararg is not None:
        params.append(ToolParameter(a.vararg.arg, None, False, None, UNSUPPORTED_TYPE))
    for arg, kw_default in zip(a.kwonlyargs, a.kw_defaults, strict=True):
        params.append(_parameter(arg, kw_default))
    if a.kwarg is not None:
        params.append(ToolParameter(a.kwarg.arg, None, False, None, UNSUPPORTED_TYPE))
    return tuple(params)


def detect_parameters(
    source: str, entry_function: str, last_good: ParameterDetection | None = None
) -> ParameterDetection:
    """Detect the entry function's parameters.

    On a syntax error the result carries the error and, when ``last_good`` is given, that
    version's parameters and function list (``from_last_good``) so the editor keeps showing them.
    """
    module = _parse(source)
    if isinstance(module, str):
        if last_good is not None and (last_good.syntax_error is None or last_good.from_last_good):
            return ParameterDetection(
                parameters=last_good.parameters,
                functions=last_good.functions,
                entry_found=last_good.entry_found,
                syntax_error=module,
                from_last_good=True,
            )
        return ParameterDetection((), (), False, syntax_error=module)
    functions = _top_level_functions(module)
    fn = functions.get(entry_function)
    if fn is None:
        return ParameterDetection((), tuple(functions), False)
    return ParameterDetection(_signature(fn), tuple(functions), True)
