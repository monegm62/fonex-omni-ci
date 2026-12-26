"""Run one custom-tool call in a child process and turn what happened into a ``RunResult``.

Backends:
- ``bubblewrap`` (Linux production, alias ``bwrap``): read-only system binds, a size-capped
  tmpfs ``/tmp``, every namespace unshared (no nested user namespaces, no capabilities) and
  NO network. A tool with a network allow-list is refused until the egress proxy exists:
  bubblewrap alone can only share all of the host's network or none of it. There is no
  seccomp filter yet: the tool can make any system call the unshared namespaces allow.
- ``subprocess`` (a developer's machine / CI): the same wrapper in a plain child process.
  Refused on every guarded service (``get_settings().guarded``), also one that runs as
  "development" on a server.

Limits: a wall-clock timeout and output caps everywhere. CPU time, address space, file size
and core dumps are set by the wrapper itself (``resource``) before the tool loads, on POSIX
only; on Windows only the timeout and the caps apply. A process cap and a cgroup memory cap
need the systemd scope (``use_systemd_scope=True``, see ``build_systemd_scope_prefix``); the
production install must use it, because rlimits are per process (``RLIMIT_NPROC`` counts the
whole service user, so it is not used).

At most ``set_max_concurrent_runs`` calls (default 8, env ``OMNI_AI_SANDBOX_MAX_RUNS``) run at
once in this process; a call that cannot get a slot within its timeout is ``sandbox_busy``.

The child gets no inherited environment: only a fixed allow-list, the context values as
``<PREFIX>_<KEY>`` and the decrypted secrets under the names the admin chose. Secrets and
arguments never travel on the command line or to disk, and every secret or context value of
6 characters or more (except the keys in ``ToolRun.shown_context``) is replaced by ``***`` in
the terminal output and error messages. Redaction only stops accidental display: the tool's
own code can always read its secrets and send them out in another form.
"""

import codecs
import contextlib
import json
import keyword
import os
import signal
import subprocess
import sys
import tempfile
import threading
import time
from collections.abc import Iterable, Mapping
from dataclasses import dataclass, field
from enum import StrEnum
from pathlib import Path, PurePosixPath
from typing import IO

from app.config import get_settings
from app.sandbox.names import ENV_NAME_RULE, is_valid_env_name
from app.sandbox.parameters import MAX_SOURCE_BYTES

SCRIPT_FAILED = "The script failed without reporting an error."
RESERVED_NAME = "This name is reserved"
NETWORK_NOT_AVAILABLE = "host allow-lists need the egress proxy"
SANDBOX_ROOT = "/sandbox"  # where the code directory appears inside bubblewrap
DEFAULT_BWRAP = "/usr/bin/bwrap"
DEFAULT_SYSTEMD_RUN = "/usr/bin/systemd-run"
TMPFS_BYTES = 64 * 1024 * 1024
MAX_VALUE_BYTES = 32 * 1024  # one secret or context value
REDACT_MIN_CHARS = 6
MAX_MESSAGE_CHARS = 2000
MAX_ERROR_TYPE_CHARS = 100
_SIGXCPU = 24  # Linux and macOS; ``signal.SIGXCPU`` does not exist on Windows
_WRAPPER_SOURCE = Path(__file__).with_name("wrapper.py")

# Variables the sandbox sets itself; secrets and context keys may not use them.
_RESERVED_NAMES = frozenset(
    {
        "PATH",
        "HOME",
        "TMPDIR",
        "TEMP",
        "TMP",
        "LANG",
        "LC_ALL",
        "SYSTEMROOT",
        "USERPROFILE",
        "OPENBLAS_NUM_THREADS",
        "OMP_NUM_THREADS",
        "HTTP_PROXY",
        "HTTPS_PROXY",
        "NO_PROXY",
    }
)
# Prefixes that change how the loader or interpreter behaves.
_RESERVED_PREFIXES = ("LD_", "PYTHON", "DYLD_")
# Host paths that must never be visible inside the sandbox.
_FORBIDDEN_BIND_ROOTS = tuple(
    PurePosixPath(p) for p in ("/home", "/root", "/etc", "/run", "/var/lib", "/proc", "/sys")
)


class SandboxBackend(StrEnum):
    BUBBLEWRAP = "bubblewrap"
    SUBPROCESS = "subprocess"
    OFF = "off"  # no custom tool runs


_BACKEND_ALIASES = {"bwrap": SandboxBackend.BUBBLEWRAP}


class SandboxRefused(RuntimeError):
    """The requested backend is not allowed here (e.g. ``subprocess`` in production)."""


class SandboxInputError(ValueError):
    """The run request itself is invalid; nothing was started."""


@dataclass(frozen=True)
class SandboxLimits:
    wall_seconds: float = 10.0
    cpu_seconds: int = 5  # POSIX only (rlimit in the wrapper)
    memory_bytes: int = 256 * 1024 * 1024  # POSIX rlimit; also MemoryMax of the systemd scope
    file_bytes: int = 16 * 1024 * 1024  # POSIX only (largest file the tool may write)
    max_processes: int = 32  # systemd scope only (TasksMax)
    cpu_quota_percent: int = 100  # systemd scope only (CPUQuota)
    output_bytes: int = 64 * 1024  # "Terminal output" kept
    result_bytes: int = 1024 * 1024  # largest JSON result accepted
    # The limit a timeout message names when ``wall_seconds`` is only what was left of it (a
    # test run that waited for its slot): users see the configured limit, never the leftover.
    stated_wall_seconds: float | None = None


@dataclass(frozen=True)
class ToolRun:
    source: str
    entry_function: str
    arguments: Mapping[str, object]
    env_prefix: str = "OMNI"
    context: Mapping[str, str] = field(default_factory=dict)  # e.g. {"JWT": ..., "MESSAGE": ...}
    secrets: Mapping[str, str] = field(default_factory=dict)  # decrypted, name -> value
    network_allow_list: tuple[str, ...] = ()  # refused until the egress proxy exists
    # Context keys whose values are not secret (e.g. the customer's message) and stay readable
    # in the terminal output.
    shown_context: tuple[str, ...] = ()


@dataclass(frozen=True)
class RunResult:
    ok: bool
    value: object
    error: str | None
    # exception | not_serializable | no_result | timeout | cpu_limit | result_too_large
    # | sandbox_busy | sandbox_unavailable
    error_code: str | None
    output: str  # "Terminal output"
    output_truncated: bool
    duration_ms: int


# ---------------------------------------------------------------- concurrency

_SLOTS = threading.BoundedSemaphore(int(os.environ.get("OMNI_AI_SANDBOX_MAX_RUNS", "8")))


def set_max_concurrent_runs(count: int) -> None:
    """How many tool calls may run at once in this process (calls already running keep theirs)."""
    global _SLOTS
    if count < 1:
        raise ValueError("At least one sandbox run must be allowed.")
    _SLOTS = threading.BoundedSemaphore(count)


# ---------------------------------------------------------------- backend choice


def select_backend(configured: str | None, *, production: bool) -> SandboxBackend:
    """Backend for start-up: production means ``bubblewrap``, and takes only that or ``off``."""
    if configured is None:
        return SandboxBackend.BUBBLEWRAP if production else SandboxBackend.SUBPROCESS
    configured = configured.strip().lower()
    backend = _BACKEND_ALIASES.get(configured)
    if backend is None:
        try:
            backend = SandboxBackend(configured)
        except ValueError as exc:
            raise SandboxInputError("OMNI_AI_SANDBOX must be bubblewrap or off.") from exc
    if production and backend is SandboxBackend.SUBPROCESS:
        raise SandboxRefused("Custom tools run only inside bubblewrap in production.")
    return backend


# ---------------------------------------------------------------- environment


def _base_environment(home: str) -> dict[str, str]:
    env = {
        "HOME": home,
        "TMPDIR": home,
        "LANG": "C.UTF-8",
        "LC_ALL": "C.UTF-8",
        "OPENBLAS_NUM_THREADS": "1",
        "OMP_NUM_THREADS": "1",
    }
    if sys.platform == "win32":
        system_root = os.environ.get("SYSTEMROOT", r"C:\Windows")
        env |= {
            "SYSTEMROOT": system_root,  # the interpreter does not start without it
            "PATH": os.path.join(system_root, "System32"),
            "TEMP": home,
            "TMP": home,
            "USERPROFILE": home,
        }
    else:
        env["PATH"] = "/usr/local/bin:/usr/bin:/bin"
    return env


def _check_value(name: str, value: str) -> None:
    try:
        size = len(value.encode("utf-8"))
    except UnicodeEncodeError as exc:
        raise SandboxInputError(f"{name}: the value is not valid UTF-8.") from exc
    if size > MAX_VALUE_BYTES:
        raise SandboxInputError(f"{name}: the value is larger than 32 KB.")
    if "\0" in value:
        raise SandboxInputError(f"{name}: the value contains a NUL character.")


def _reserved(name: str) -> bool:
    return name in _RESERVED_NAMES or name.startswith(_RESERVED_PREFIXES)


def build_environment(run: ToolRun, home: Path | str) -> dict[str, str]:
    """The child's complete environment. Nothing is inherited from the host."""
    env = _base_environment(str(home))
    prefix = run.env_prefix
    if not is_valid_env_name(prefix):
        raise SandboxInputError(f"{prefix!r}: {ENV_NAME_RULE}")
    if _reserved(prefix):
        raise SandboxInputError(RESERVED_NAME)
    for key, value in run.context.items():
        name = f"{prefix}_{key}"
        if not is_valid_env_name(key):
            raise SandboxInputError(f"{key!r}: {ENV_NAME_RULE}")
        _check_value(name, value)
        env[name] = value
    for name, value in run.secrets.items():
        if not is_valid_env_name(name):
            raise SandboxInputError(f"{name!r}: {ENV_NAME_RULE}")
        if _reserved(name) or name.startswith(f"{prefix}_"):
            raise SandboxInputError(RESERVED_NAME)
        _check_value(name, value)
        env[name] = value
    return env


# ---------------------------------------------------------------- redaction


def redact(text: str, values: Iterable[str], *, truncated: bool = False) -> str:
    """Replace every value of ``REDACT_MIN_CHARS`` or more with ``***``.

    With ``truncated`` the text was cut by a cap, so a value may survive only as its first
    characters at the very end: that tail is replaced too.
    """
    hidden = sorted({v for v in values if len(v) >= REDACT_MIN_CHARS}, key=len, reverse=True)
    for value in hidden:
        text = text.replace(value, "***")
    if truncated:
        for value in hidden:
            tail = text[-(len(value) - 1) :]
            for i, char in enumerate(tail):
                if char == value[0] and len(tail) - i >= 3 and value.startswith(tail[i:]):
                    text = text[: len(text) - len(tail) + i] + "***"
                    break
    return text


def _cut(text: str, limit: int) -> str:
    return text if len(text) <= limit else text[:limit]


# ---------------------------------------------------------------- command lines


def _check_bind(path: str) -> str:
    """The resolved bind source, refused when it is not a safe read-only host path."""
    if os.name == "posix":
        path = os.path.realpath(path)  # a symlink must not lead around the checks
    p = PurePosixPath(path)
    if not p.is_absolute() or ".." in p.parts or p == PurePosixPath("/"):
        raise SandboxInputError(f"{path}: not allowed as a sandbox bind.")
    for root in _FORBIDDEN_BIND_ROOTS:
        if p == root or root in p.parents:
            raise SandboxInputError(f"{path}: not allowed as a sandbox bind.")
    return path


def build_bwrap_argv(
    *,
    python: str,
    code_dir: str,
    extra_ro_binds: tuple[str, ...] = (),
    bwrap: str = DEFAULT_BWRAP,
) -> list[str]:
    """The bubblewrap command line (no I/O beyond resolving symlinks; testable on any OS).

    Nothing from the host is writable: ``/usr`` and the interpreter's prefix are read-only,
    ``/tmp`` is a fresh 64 MB tmpfs (the tool's HOME), the code directory is read-only at
    ``/sandbox``. The network is never shared. The environment is passed by the caller
    (never as ``--setenv`` arguments, which would show secrets in the process list).
    """
    code_dir = _check_bind(code_dir)
    binds = [_check_bind(path) for path in extra_ro_binds]
    argv = [
        bwrap,
        "--die-with-parent",
        "--new-session",
        "--unshare-all",
        "--unshare-user",
        "--disable-userns",
        "--cap-drop",
        "ALL",
        "--ro-bind",
        "/usr",
        "/usr",
    ]
    for link, target in (
        ("usr/bin", "/bin"),
        ("usr/sbin", "/sbin"),
        ("usr/lib", "/lib"),
        ("usr/lib64", "/lib64"),
    ):
        argv += ["--symlink", link, target]
    for path in binds:
        argv += ["--ro-bind", path, path]
    argv += [
        "--proc",
        "/proc",
        "--dev",
        "/dev",
        "--size",
        str(TMPFS_BYTES),
        "--tmpfs",
        "/tmp",
        "--ro-bind",
        code_dir,
        SANDBOX_ROOT,
        "--hostname",
        "sandbox",
        "--chdir",
        "/tmp",
        "--",
        python,
        "-I",
        f"{SANDBOX_ROOT}/wrapper.py",
    ]
    return argv


def build_systemd_scope_prefix(
    limits: SandboxLimits, *, systemd_run: str = DEFAULT_SYSTEMD_RUN
) -> list[str]:
    """``systemd-run --scope`` prefix: a cgroup with a process cap, memory cap and CPU quota.

    Run as root, or add ``--user`` for a service user with a lingering user manager.
    """
    return [
        systemd_run,
        "--scope",
        "--quiet",
        "--collect",
        "-p",
        f"TasksMax={limits.max_processes}",
        "-p",
        f"MemoryMax={limits.memory_bytes // (1024 * 1024)}M",
        "-p",
        "MemorySwapMax=0",
        "-p",
        f"CPUQuota={limits.cpu_quota_percent}%",
        "--",
    ]


# ---------------------------------------------------------------- process handling


class _CappedReader(threading.Thread):
    """Drains a pipe to the end, keeping only the first ``limit`` bytes."""

    def __init__(self, stream: IO[bytes], limit: int) -> None:
        super().__init__(daemon=True)
        self._stream = stream
        self._limit = limit
        self.data = bytearray()
        self.truncated = False

    def run(self) -> None:
        with contextlib.suppress(OSError, ValueError):
            while chunk := self._stream.read(65536):
                room = self._limit - len(self.data)
                if len(chunk) > room:
                    self.truncated = True
                self.data += chunk[: max(room, 0)]

    def text(self) -> str:
        # drop an incomplete trailing UTF-8 sequence instead of adding replacement bytes
        return codecs.getincrementaldecoder("utf-8")("replace").decode(bytes(self.data))


def _feed(stream: IO[bytes], payload: bytes) -> None:
    with contextlib.suppress(OSError, ValueError):
        stream.write(payload)
        stream.close()


def is_cpu_limit_exit(returncode: int) -> bool:
    """Killed by SIGXCPU: directly (``-24``) or as reported by bubblewrap (``128 + 24``)."""
    return returncode in (-_SIGXCPU, 128 + _SIGXCPU)


if sys.platform != "win32":

    def _spawn(argv: list[str], env: dict[str, str], cwd: str | None) -> subprocess.Popen[bytes]:
        return subprocess.Popen(  # argv is a list built here: no shell
            argv,
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            env=env,
            cwd=cwd,
            start_new_session=True,  # its own process group, killed as a whole
        )

    def _kill_tree(proc: subprocess.Popen[bytes]) -> None:
        with contextlib.suppress(ProcessLookupError, PermissionError):
            os.killpg(proc.pid, signal.SIGKILL)

    def _cpu_killed(returncode: int) -> bool:
        return is_cpu_limit_exit(returncode)

else:

    def _spawn(argv: list[str], env: dict[str, str], cwd: str | None) -> subprocess.Popen[bytes]:
        return subprocess.Popen(  # argv is a list built here: no shell
            argv,
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            env=env,
            cwd=cwd,
            creationflags=subprocess.CREATE_NEW_PROCESS_GROUP,
        )

    def _kill_tree(proc: subprocess.Popen[bytes]) -> None:
        # the venv launcher starts the real interpreter as a child: kill the whole tree.
        # Only while it still runs: taskkill costs about a second, and without job objects
        # Windows cannot find what an exited process left behind anyway.
        if proc.poll() is not None:
            return
        subprocess.run(
            ["taskkill", "/F", "/T", "/PID", str(proc.pid)],
            capture_output=True,
            check=False,
        )
        with contextlib.suppress(OSError):
            proc.kill()

    def _cpu_killed(returncode: int) -> bool:
        return False  # no CPU limit on Windows


def _seconds(value: float) -> str:
    return f"{value:g} second" + ("" if value == 1 else "s")


def _validate(run: ToolRun, limits: SandboxLimits) -> bytes:
    if run.network_allow_list:
        raise SandboxInputError(NETWORK_NOT_AVAILABLE)
    if len(run.source.encode("utf-8", "replace")) > MAX_SOURCE_BYTES:
        raise SandboxInputError(f"The code is too large (over {MAX_SOURCE_BYTES // 1024} KB).")
    entry = run.entry_function
    if not entry.isidentifier() or keyword.iskeyword(entry):
        raise SandboxInputError(f"{entry!r} is not a valid function name.")
    rlimits = {
        "cpu_seconds": limits.cpu_seconds,
        "memory_bytes": limits.memory_bytes,
        "file_bytes": limits.file_bytes,
    }
    try:
        request = {"entry": entry, "args": dict(run.arguments), "limits": rlimits}
        return json.dumps(request, allow_nan=False).encode("utf-8")
    except (TypeError, ValueError, RecursionError) as exc:
        raise SandboxInputError(f"The arguments are not valid JSON: {exc}") from exc


def run_tool(
    run: ToolRun,
    *,
    backend: SandboxBackend,
    limits: SandboxLimits | None = None,
    python: str | None = None,
    bwrap: str = DEFAULT_BWRAP,
    extra_ro_binds: tuple[str, ...] | None = None,
    use_systemd_scope: bool = False,
    slots: threading.BoundedSemaphore | None = None,
) -> RunResult:
    """Run one call of the tool's entry function with ``run.arguments`` and report the result.

    In production (``get_settings().is_production``) only ``bubblewrap`` is accepted.
    ``use_systemd_scope`` wraps bubblewrap in ``systemd-run --scope`` (process / memory / CPU
    cgroup limits); the production install must turn it on. ``slots`` is the pool the call
    waits in (default: the live-run pool, ``set_max_concurrent_runs``); the time spent waiting
    comes off ``limits.wall_seconds``.
    """
    if backend is SandboxBackend.OFF:
        raise SandboxRefused("Custom tools are off on this server.")
    guarded = get_settings().guarded
    if guarded and backend is not SandboxBackend.BUBBLEWRAP:
        raise SandboxRefused("Custom tools run only inside bubblewrap on a server.")
    if guarded and not os.path.exists(bwrap):
        raise SandboxRefused("Custom tools are off on this server: bubblewrap is not installed.")
    if guarded and not (use_systemd_scope and os.path.exists(DEFAULT_SYSTEMD_RUN)):
        raise SandboxRefused("Custom tools are off on this server: their limits cannot be set.")
    limits = limits or SandboxLimits()
    request = _validate(run, limits)
    python = python or sys.executable
    shown = set(run.shown_context)
    hidden = [
        *run.secrets.values(),
        *(value for key, value in run.context.items() if key not in shown),
    ]
    with tempfile.TemporaryDirectory(prefix="omni-tool-") as tmp:
        code_dir = Path(tmp) / "code"
        home = Path(tmp) / "home"
        code_dir.mkdir()
        home.mkdir()
        (code_dir / "tool.py").write_text(run.source, encoding="utf-8")
        (code_dir / "wrapper.py").write_text(
            _WRAPPER_SOURCE.read_text(encoding="utf-8"), encoding="utf-8"
        )
        if backend is SandboxBackend.BUBBLEWRAP:
            binds = extra_ro_binds
            if binds is None:
                prefix = PurePosixPath(os.path.realpath(sys.prefix))
                binds = () if prefix.is_relative_to("/usr") else (str(prefix),)
            argv = build_bwrap_argv(
                python=python, code_dir=str(code_dir), extra_ro_binds=binds, bwrap=bwrap
            )
            if use_systemd_scope:
                argv = build_systemd_scope_prefix(limits) + argv
            env = build_environment(run, "/tmp")
            cwd = None
        else:
            argv = [python, "-I", str(code_dir / "wrapper.py")]
            env = build_environment(run, home)
            cwd = str(home)
        return _execute(
            argv,
            env,
            cwd,
            request,
            limits,
            scrub=(tmp, os.path.realpath(tmp)),
            hidden=hidden,
            slots=slots,
        )


def _execute(
    argv: list[str],
    env: dict[str, str],
    cwd: str | None,
    request: bytes,
    limits: SandboxLimits,
    *,
    scrub: tuple[str, ...],
    hidden: list[str],
    slots: threading.BoundedSemaphore | None = None,
) -> RunResult:
    started = time.monotonic()
    slots = slots or _SLOTS
    if not slots.acquire(timeout=limits.wall_seconds):
        return RunResult(
            False,
            None,
            "Too many tools are running. Try again in a moment.",
            "sandbox_busy",
            "",
            False,
            int((time.monotonic() - started) * 1000),
        )
    try:
        # The wait was part of the call's time: only what is left may be spent running.
        left = limits.wall_seconds - (time.monotonic() - started)
        return _execute_in_slot(
            argv, env, cwd, request, limits, scrub=scrub, hidden=hidden, wall_left=left
        )
    finally:
        slots.release()


def _execute_in_slot(
    argv: list[str],
    env: dict[str, str],
    cwd: str | None,
    request: bytes,
    limits: SandboxLimits,
    *,
    scrub: tuple[str, ...],
    hidden: list[str],
    wall_left: float,
) -> RunResult:
    started = time.monotonic()
    try:
        proc = _spawn(argv, env, cwd)
    except OSError as exc:
        return RunResult(
            False,
            None,
            f"The sandbox could not start ({type(exc).__name__}).",
            "sandbox_unavailable",
            "",
            False,
            int((time.monotonic() - started) * 1000),
        )
    assert proc.stdin is not None and proc.stdout is not None and proc.stderr is not None
    result_reader = _CappedReader(proc.stdout, limits.result_bytes)
    output_reader = _CappedReader(proc.stderr, limits.output_bytes)
    writer = threading.Thread(target=_feed, args=(proc.stdin, request), daemon=True)
    for thread in (result_reader, output_reader, writer):
        thread.start()
    timed_out = False
    try:
        proc.wait(timeout=max(wall_left, 0.01))
    except subprocess.TimeoutExpired:
        timed_out = True
    finally:
        _kill_tree(proc)  # also ends anything the tool left running in the background
        proc.wait()
    for thread in (result_reader, output_reader, writer):
        thread.join(timeout=2)
    duration_ms = int((time.monotonic() - started) * 1000)

    def clean(text: str, *, truncated: bool = False) -> str:
        for path in scrub:
            text = text.replace(path, SANDBOX_ROOT)
        return redact(text, hidden, truncated=truncated)

    output = clean(output_reader.text(), truncated=output_reader.truncated)

    def result(
        ok: bool, value: object = None, error: str | None = None, code: str | None = None
    ) -> RunResult:
        return RunResult(ok, value, error, code, output, output_reader.truncated, duration_ms)

    if timed_out:
        limit = limits.stated_wall_seconds or limits.wall_seconds
        return result(
            False,
            error=f"The tool did not finish within {_seconds(limit)}.",
            code="timeout",
        )
    if result_reader.truncated:
        return result(
            False,
            error=f"The result is larger than {limits.result_bytes} bytes.",
            code="result_too_large",
        )
    try:
        envelope = json.loads(bytes(result_reader.data).decode("utf-8"))
    except ValueError:
        envelope = None
    if not isinstance(envelope, dict) or not isinstance(envelope.get("ok"), bool):
        if _cpu_killed(proc.returncode):
            return result(
                False,
                error=f"The tool used more than {_seconds(limits.cpu_seconds)} of CPU time.",
                code="cpu_limit",
            )
        return result(False, error=SCRIPT_FAILED, code="no_result")
    if envelope["ok"]:
        return result(True, value=envelope.get("value"))
    raw_type = str(envelope.get("error_type") or "Error")
    error_type = clean(
        _cut(raw_type, MAX_ERROR_TYPE_CHARS), truncated=len(raw_type) > MAX_ERROR_TYPE_CHARS
    )
    raw_message = clean(str(envelope.get("message") or ""))
    message = _cut(raw_message, MAX_MESSAGE_CHARS)
    if len(raw_message) > MAX_MESSAGE_CHARS:
        message = redact(message, hidden, truncated=True)
    if envelope.get("error_code") == "not_serializable":
        return result(
            False,
            error=f"The tool returned a value that is not JSON ({error_type}).",
            code="not_serializable",
        )
    return result(
        False,
        error=f"{error_type}: {message}" if message else error_type,
        code="exception",
    )
