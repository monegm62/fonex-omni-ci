"""An uploaded file is opened in a process of its own (review finding B28): the API answers the
customers of every company, so a large or bad file may cost it neither its memory nor its time.

``check_table`` and ``check_document`` say what the upload form needs, or raise ``ParseError``.
It reads no more than the form shows (the worker reads the whole file when it loads it), and ends
before nginx gives up on the request (60 s, its default for ``/ai/``).
"""

import json
import os
import subprocess
import sys
from dataclasses import dataclass
from importlib import import_module
from pathlib import Path
from threading import BoundedSemaphore
from typing import Any

from app.kb.parsing import ParseError, check_unpacked, extension, parse_document, peek_table

MEMORY_BYTES = 1024**3
SECONDS = 45
PREVIEW_ROWS = 5
READERS = {".xlsx": "openpyxl", ".xls": "xlrd", ".pdf": "pypdf", ".docx": "docx"}
WAIT_SECONDS = 5
BUSY_MESSAGE = "The sync could not be started; try again"
TOO_HEAVY_MESSAGE = "The file is too large to read"
# Files that are checked at the same moment. Several web processes check one each: together they
# stay under the container's memory (OMNI_AI_MEM_LIMIT, deploy/README.md).
_slots = BoundedSemaphore(2 if os.environ.get("WEB_CONCURRENCY", "1") in ("", "1") else 1)
_ROOT = str(Path(__file__).resolve().parents[2])


@dataclass(frozen=True)
class TableCheck:
    columns: list[str]
    rows: list[dict[str, str]]  # the first ones
    row_count: int


def check_table(name: str, data: bytes) -> TableCheck:
    found = _in_child("table", name, data)
    return TableCheck(found["columns"], found["rows"], found["row_count"])


def check_document(name: str, data: bytes) -> None:
    _in_child("document", name, data)


def _in_child(kind: str, name: str, data: bytes) -> dict[str, Any]:
    check_unpacked(name, data)  # cheap: a packed file that is far too large starts no process
    # Every waiting upload holds one of the 40 threads that all screens share.
    if not _slots.acquire(timeout=WAIT_SECONDS):
        from fastapi import HTTPException  # not needed in the process below

        raise HTTPException(503, BUSY_MESSAGE)
    try:
        return _read_apart(kind, name, data)
    finally:
        _slots.release()


def _read_apart(kind: str, name: str, data: bytes) -> dict[str, Any]:
    path = os.pathsep.join(p for p in (_ROOT, os.environ.get("PYTHONPATH", "")) if p)
    try:
        done = subprocess.run(
            [sys.executable, "-m", "app.kb.upload_check", kind, name],
            input=data,
            capture_output=True,
            timeout=SECONDS,
            # Only what Python needs: the child reads a stranger's file, so it gets no secret.
            env={
                "PYTHONPATH": path,
                "PYTHONIOENCODING": "utf-8",
                "OPENBLAS_NUM_THREADS": "1",  # numpy, which openpyxl loads: no pool for each core
                **{k: os.environ[k] for k in ("PATH", "SYSTEMROOT") if k in os.environ},
            },
        )
        answer = json.loads(done.stdout)
    except (subprocess.TimeoutExpired, ValueError):  # stopped, or out of memory
        raise ParseError(TOO_HEAVY_MESSAGE) from None
    if "error" in answer:
        raise ParseError(str(answer["error"]))
    return dict(answer)


def _limit_memory(name: str) -> None:
    if sys.platform == "win32":  # a developer's machine
        return
    import resource

    # The reader is loaded first: its libraries reserve much more address space than they use,
    # the more the machine has cores. The limit is for the file.
    if reader := READERS.get(extension(name)):
        import_module(reader)
    pages = int(Path("/proc/self/statm").read_text(encoding="ascii").split()[0])
    limit = pages * resource.getpagesize() + MEMORY_BYTES
    resource.setrlimit(resource.RLIMIT_AS, (limit, limit))


def main(kind: str, name: str) -> None:
    data = sys.stdin.buffer.read()
    answer: dict[str, object] = {}
    try:
        _limit_memory(name)
        if kind == "table":
            table, count = peek_table(name, data, PREVIEW_ROWS)
            answer = {"columns": table.columns, "rows": table.rows, "row_count": count}
        else:
            parse_document(name, data, peek=True)
    except ParseError as exc:
        answer = {"error": str(exc)}
    except MemoryError:
        answer = {"error": TOO_HEAVY_MESSAGE}
    print(json.dumps(answer))


if __name__ == "__main__":
    main(sys.argv[1], sys.argv[2])
