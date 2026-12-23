"""Runs INSIDE the sandbox. Stdlib only: the runner copies this file next to the tool's code.

Protocol: the request ``{"entry": name, "args": {...}, "limits": {...}}`` arrives on stdin.
The limits are applied before the tool's code is loaded. Everything the tool prints (stdout
and stderr, merged in order) goes to stderr and becomes the "Terminal output".
The result envelope is the only thing written to the original stdout: ``{"ok": true, "value": ...}``
or ``{"ok": false, "error_code": ..., "error_type": ..., "message": ...}``.
Exiting without an envelope (``sys.exit``, ``os._exit``, a signal) is reported by the runner.
"""

import io
import json
import os
import sys
import types
from collections.abc import Awaitable
from pathlib import Path

TOOL_FILE = "tool.py"


def _user_traceback(exc: BaseException) -> str:
    """The traceback limited to frames in the tool's own code (no wrapper or host paths)."""
    import traceback  # only on failure: keeps start-up fast

    frames = [f for f in traceback.extract_tb(exc.__traceback__) if f.filename == TOOL_FILE]
    lines = ["Traceback (most recent call last):\n"] if frames else []
    lines += traceback.format_list(frames)
    lines += traceback.format_exception_only(exc)
    return "".join(lines)


async def _await(awaitable: Awaitable[object]) -> object:
    return await awaitable


def _call(entry: str, args: dict[str, object]) -> dict[str, object]:
    source = (Path(__file__).parent / TOOL_FILE).read_text(encoding="utf-8")
    module = types.ModuleType("tool")
    module.__file__ = TOOL_FILE
    sys.modules["tool"] = module
    try:
        exec(compile(source, TOOL_FILE, "exec"), module.__dict__)
        fn = module.__dict__.get(entry)
        if not callable(fn):
            raise LookupError(f"The function {entry!r} is not defined.")
        value = fn(**args)
        if isinstance(value, Awaitable):
            import asyncio  # only for async tools: the import alone costs up to a second

            value = asyncio.run(_await(value))
    except Exception as exc:
        sys.stderr.write(_user_traceback(exc))
        return {
            "ok": False,
            "error_code": "exception",
            "error_type": type(exc).__name__,
            "message": str(exc),
        }
    try:
        json.dumps(value, allow_nan=False)
    except (TypeError, ValueError, RecursionError) as exc:
        return {
            "ok": False,
            "error_code": "not_serializable",
            "error_type": type(value).__name__,
            "message": str(exc),
        }
    return {"ok": True, "value": value}


def _apply_limits(limits: dict[str, int]) -> None:
    """CPU seconds, address space, file size and core dumps. POSIX only; Windows has none."""
    if sys.platform != "win32":
        import resource

        cpu = limits["cpu_seconds"]
        memory = limits["memory_bytes"]
        files = limits["file_bytes"]
        resource.setrlimit(resource.RLIMIT_CPU, (cpu, cpu + 1))
        resource.setrlimit(resource.RLIMIT_AS, (memory, memory))
        resource.setrlimit(resource.RLIMIT_FSIZE, (files, files))
        resource.setrlimit(resource.RLIMIT_CORE, (0, 0))


def main() -> None:
    # The limits come first: nothing of the tool has been loaded yet.
    request = json.loads(sys.stdin.buffer.read().decode("utf-8"))
    _apply_limits(dict(request["limits"]))
    result_fd = os.dup(1)
    os.dup2(2, 1)  # the tool's stdout joins stderr: one ordered terminal stream
    if isinstance(sys.stderr, io.TextIOWrapper):
        sys.stderr.reconfigure(encoding="utf-8", errors="backslashreplace", line_buffering=True)
    sys.stdout = sys.stderr
    envelope = _call(str(request["entry"]), dict(request["args"]))
    sys.stderr.flush()
    with os.fdopen(result_fd, "w", encoding="utf-8") as out:
        out.write(json.dumps(envelope, allow_nan=False))


if __name__ == "__main__":
    main()
