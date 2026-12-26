"""Custom-tool sandbox core: parameter detection (AST) and the runner (Phase 7 slice S5)."""

import os
import sys
import time
from pathlib import Path

import pytest

from app.sandbox import runner
from app.sandbox.names import (
    ENV_NAME_RULE,
    TOOL_NAME_RULE,
    is_valid_env_name,
    is_valid_tool_name,
)
from app.sandbox.parameters import (
    MAX_SOURCE_BYTES,
    UNSUPPORTED_TYPE,
    ToolParameter,
    detect_parameters,
    list_functions,
)
from app.sandbox.runner import (
    RESERVED_NAME,
    SCRIPT_FAILED,
    RunResult,
    SandboxBackend,
    SandboxInputError,
    SandboxLimits,
    SandboxRefused,
    ToolRun,
    build_bwrap_argv,
    build_environment,
    build_systemd_scope_prefix,
    is_cpu_limit_exit,
    redact,
    run_tool,
    select_backend,
    set_max_concurrent_runs,
)

# ---------------------------------------------------------------- names


@pytest.mark.parametrize("name", ["API_KEY", "_X", "A1", "TOKEN_2"])
def test_valid_env_names(name: str) -> None:
    assert is_valid_env_name(name)


@pytest.mark.parametrize("name", ["", "1ABC", "api_key", "A-B", "A B", "ÄB"])
def test_invalid_env_names(name: str) -> None:
    assert not is_valid_env_name(name)


def test_tool_name_rule() -> None:
    assert is_valid_tool_name("get-order_status2")
    assert not is_valid_tool_name("get order")
    assert not is_valid_tool_name("a" * 65)
    assert not is_valid_tool_name("")
    assert (
        ENV_NAME_RULE == "Use uppercase letters, digits and underscores; can't start with a digit"
    )
    assert TOOL_NAME_RULE == "Use up to 64 letters, numbers, hyphens or underscores, no spaces."


# ---------------------------------------------------------------- parameters

TYPED = """
import json

def helper():
    return 1

def lookup(order_id: str, qty: int, price: float = 1.5, gift: bool = False,
           tags: list[str] = [], meta: dict = {}, note="hi", *, limit: int = 10):
    return order_id

async def fetch(url: "str"):
    return url

class Thing:
    def method(self, x: int):
        return x
"""


def test_list_functions_is_top_level_only() -> None:
    assert list_functions(TYPED) == ("helper", "lookup", "fetch")


def test_detects_types_defaults_and_required() -> None:
    result = detect_parameters(TYPED, "lookup")
    assert result.entry_found
    assert result.syntax_error is None
    assert result.functions == ("helper", "lookup", "fetch")
    by_name = {p.name: p for p in result.parameters}
    assert [p.name for p in result.parameters] == [
        "order_id",
        "qty",
        "price",
        "gift",
        "tags",
        "meta",
        "note",
        "limit",
    ]
    assert by_name["order_id"] == ToolParameter("order_id", "str", True, None, None)
    assert by_name["qty"].type == "int" and by_name["qty"].required
    assert by_name["price"] == ToolParameter("price", "float", False, 1.5, None)
    assert by_name["gift"] == ToolParameter("gift", "bool", False, False, None)
    assert by_name["tags"].type == "list" and by_name["tags"].default == []
    assert by_name["meta"].type == "dict"
    # no annotation = str
    assert by_name["note"] == ToolParameter("note", "str", False, "hi", None)
    # keyword-only with a default
    assert by_name["limit"] == ToolParameter("limit", "int", False, 10, None)


def test_string_annotation_and_async_entry() -> None:
    result = detect_parameters(TYPED, "fetch")
    assert result.parameters == (ToolParameter("url", "str", True, None, None),)


def test_unsupported_types_and_signatures() -> None:
    source = (
        "import datetime\n"
        "def f(p: int, /, a: datetime.date, b: int | None, c: set, d: 'Foo', e: 'in t' = 1,"
        " *args, g: str = len('x'), **kwargs):\n"
        "    pass\n"
    )
    result = detect_parameters(source, "f")
    errors = {p.name: p.error for p in result.parameters}
    assert list(errors) == ["p", "a", "b", "c", "d", "e", "args", "g", "kwargs"]
    # positional-only cannot be passed by name
    assert errors["p"] == UNSUPPORTED_TYPE
    assert errors["a"] == UNSUPPORTED_TYPE
    assert errors["b"] == UNSUPPORTED_TYPE
    assert errors["c"] == UNSUPPORTED_TYPE
    assert errors["d"] == UNSUPPORTED_TYPE
    # *args and **kwargs cannot be described as named JSON arguments
    assert errors["args"] == UNSUPPORTED_TYPE
    assert errors["kwargs"] == UNSUPPORTED_TYPE
    # a string annotation that is not valid Python
    assert errors["e"] == UNSUPPORTED_TYPE
    # non-literal default
    assert errors["g"] == UNSUPPORTED_TYPE
    assert all(p.type is None for p in result.parameters)


def test_no_parameters() -> None:
    result = detect_parameters("def ping():\n    return 'pong'\n", "ping")
    assert result.entry_found
    assert result.parameters == ()


def test_missing_entry_function() -> None:
    result = detect_parameters("def ping():\n    return 1\n", "pong")
    assert not result.entry_found
    assert result.parameters == ()
    assert result.functions == ("ping",)


def test_syntax_error_keeps_last_good_list() -> None:
    good = detect_parameters("def f(a: int):\n    return a\n", "f")
    broken = detect_parameters("def f(a: int\n    return a\n", "f", last_good=good)
    assert broken.syntax_error is not None
    assert "line" in broken.syntax_error
    assert broken.from_last_good
    assert broken.parameters == good.parameters
    assert broken.functions == ("f",)


def test_syntax_error_without_last_good() -> None:
    broken = detect_parameters("def f(:\n", "f")
    assert broken.syntax_error is not None
    assert not broken.from_last_good
    assert broken.parameters == () and broken.functions == ()


def test_non_json_literal_defaults_are_unsupported() -> None:
    source = (
        "def f(a=b'x', b=(1, 2), c={1, 2}, d=1e999, e={1: 'a'}, f=None, g=[1, {'k': 'v'}]):\n"
        "    pass\n"
    )
    by_name = {p.name: p for p in detect_parameters(source, "f").parameters}
    for name in "abcde":
        assert by_name[name].error == UNSUPPORTED_TYPE, name
    assert by_name["f"].error is None and by_name["f"].default is None
    assert by_name["g"].default == [1, {"k": "v"}]


def test_source_too_large_for_detection() -> None:
    big = "def f(a: int):\n    pass\n" + "#" * MAX_SOURCE_BYTES
    good = detect_parameters("def f(a: int):\n    pass\n", "f")
    result = detect_parameters(big, "f", last_good=good)
    assert result.syntax_error is not None and "too large" in result.syntax_error
    assert result.from_last_good and result.parameters == good.parameters
    assert list_functions(big) == ()


def test_detection_never_executes_code(tmp_path: Path) -> None:
    marker = tmp_path / "ran"
    source = f"open({str(marker)!r}, 'w').write('x')\ndef f(a: int):\n    pass\n"
    detect_parameters(source, "f")
    assert not marker.exists()


# ---------------------------------------------------------------- runner (subprocess backend)

FAST = SandboxLimits(wall_seconds=10.0)


def _run(
    source: str,
    entry: str = "main",
    *,
    arguments: dict[str, object] | None = None,
    env_prefix: str = "OMNI",
    context: dict[str, str] | None = None,
    secrets: dict[str, str] | None = None,
    limits: SandboxLimits = FAST,
) -> RunResult:
    run = ToolRun(
        source=source,
        entry_function=entry,
        arguments=arguments or {},
        env_prefix=env_prefix,
        context=context or {},
        secrets=secrets or {},
    )
    return run_tool(run, backend=SandboxBackend.SUBPROCESS, limits=limits)


class _Settings:
    def __init__(self, production: bool) -> None:
        self.is_production = production
        self.guarded = production


@pytest.fixture()
def production(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(runner, "get_settings", lambda: _Settings(True))


def test_success_returns_value_and_terminal_output() -> None:
    src = "def main(a: int, b: int = 2):\n    print('adding')\n    return {'sum': a + b}\n"
    result = _run(src, arguments={"a": 3})
    assert result.ok, result
    assert result.value == {"sum": 5}
    assert "adding" in result.output
    assert result.error is None


def test_printed_text_cannot_replace_the_result() -> None:
    src = (
        "import sys\n"
        "def main():\n"
        '    print(\'{"ok": true, "value": 999}\')\n'
        '    sys.__stdout__.write(\'{"ok": true, "value": 998}\')\n'
        "    print('مرحبا')\n"
        "    return 1\n"
    )
    result = _run(src)
    assert result.ok and result.value == 1
    assert "999" in result.output and "998" in result.output
    assert "مرحبا" in result.output


def test_result_too_large() -> None:
    src = "def main():\n    return 'x' * 5000\n"
    result = _run(src, limits=SandboxLimits(result_bytes=1000))
    assert not result.ok
    assert result.error_code == "result_too_large"


@pytest.mark.skipif(sys.platform == "win32", reason="resource limits are POSIX only")
def test_cpu_limit() -> None:
    src = "def main():\n    while True:\n        pass\n"
    result = _run(src, limits=SandboxLimits(wall_seconds=10.0, cpu_seconds=1))
    assert not result.ok
    assert result.error_code == "cpu_limit"
    assert result.duration_ms < 9_000


@pytest.mark.skipif(sys.platform == "win32", reason="resource limits are POSIX only")
def test_memory_limit() -> None:
    src = "def main():\n    return len(bytearray(512 * 1024 * 1024))\n"
    result = _run(src, limits=SandboxLimits(memory_bytes=256 * 1024 * 1024))
    assert not result.ok
    assert result.error is not None and result.error.startswith("MemoryError")


@pytest.mark.skipif(sys.platform == "win32", reason="process groups are POSIX only")
def test_background_children_are_killed(tmp_path: Path) -> None:
    marker = tmp_path / "late"
    child = f"import time; time.sleep(2); open({str(marker)!r}, 'w').close()"
    src = (
        "import subprocess, sys\n"
        "def main():\n"
        f"    subprocess.Popen([sys.executable, '-c', {child!r}])\n"
        "    return 1\n"
    )
    result = _run(src)
    assert result.ok
    time.sleep(3)
    assert not marker.exists()


def test_async_entry_function() -> None:
    src = "async def main(x: str):\n    return x.upper()\n"
    result = _run(src, arguments={"x": "ok"})
    assert result.ok and result.value == "OK"


def test_exception_reports_type_and_message_without_host_paths() -> None:
    src = "def main():\n    raise ValueError('order not found')\n"
    result = _run(src)
    assert not result.ok
    assert result.error_code == "exception"
    assert result.error == "ValueError: order not found"
    host_paths = [str(Path(__file__).parent), os.path.expanduser("~"), sys.prefix]
    for text in (result.error, result.output):
        for path in host_paths:
            assert path not in text
    assert 'File "tool.py"' in result.output


def test_syntax_error_at_run_time() -> None:
    result = _run("def main(:\n    pass\n")
    assert not result.ok
    assert result.error.startswith("SyntaxError")


def test_exit_without_result() -> None:
    result = _run("import sys\ndef main():\n    sys.exit(3)\n")
    assert not result.ok
    assert result.error_code == "no_result"
    assert result.error == SCRIPT_FAILED


def test_os_exit_without_result() -> None:
    result = _run("import os\ndef main():\n    print('bye')\n    os._exit(0)\n")
    assert result.error_code == "no_result"
    assert "bye" in result.output


def test_non_json_return_value() -> None:
    result = _run("def main():\n    return {1, 2}\n")
    assert not result.ok
    assert result.error_code == "not_serializable"
    assert "set" in result.error


def test_timeout() -> None:
    src = "import time\ndef main():\n    time.sleep(30)\n"
    result = _run(src, limits=SandboxLimits(wall_seconds=1.0))
    assert not result.ok
    assert result.error_code == "timeout"
    assert "1 second" in result.error
    assert result.duration_ms < 10_000


def test_stdout_is_captured_and_capped() -> None:
    src = "def main():\n    print('x' * 200_000)\n    return 1\n"
    result = _run(src, limits=SandboxLimits(wall_seconds=10.0, output_bytes=64 * 1024))
    assert result.ok and result.value == 1
    assert result.output_truncated
    assert len(result.output.encode()) <= 64 * 1024


def test_environment_isolation(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("OMNI_HOST_CANARY", "leaked")
    src = (
        "import os\n"
        "def main():\n"
        "    return {k: os.environ.get(k) for k in"
        " ('OMNI_HOST_CANARY', 'SHOP_JWT', 'SHOP_MESSAGE', 'API_KEY')}\n"
    )
    result = _run(
        src,
        env_prefix="SHOP",
        context={"JWT": "jwt-value", "MESSAGE": "where is my order"},
        secrets={"API_KEY": "s3cret"},
    )
    assert result.ok, result
    assert result.value == {
        "OMNI_HOST_CANARY": None,
        "SHOP_JWT": "jwt-value",
        "SHOP_MESSAGE": "where is my order",
        "API_KEY": "s3cret",
    }


def test_build_environment_rejects_bad_names() -> None:
    def run(**kw: object) -> ToolRun:
        base: dict[str, object] = {
            "source": "def main():\n    pass\n",
            "entry_function": "main",
            "arguments": {},
            "env_prefix": "OMNI",
            "context": {},
            "secrets": {},
        }
        base.update(kw)
        return ToolRun(**base)  # type: ignore[arg-type]

    with pytest.raises(SandboxInputError, match="uppercase"):
        build_environment(run(secrets={"api_key": "x"}), Path("."))
    with pytest.raises(SandboxInputError, match="uppercase"):
        build_environment(run(env_prefix="1X"), Path("."))
    for bad in (
        {"secrets": {"PATH": "x"}},
        {"secrets": {"LD_PRELOAD": "x"}},
        {"secrets": {"OMNI_JWT": "x"}, "context": {"JWT": "y"}},
        {"env_prefix": "PYTHON"},
    ):
        with pytest.raises(SandboxInputError) as caught:
            build_environment(run(**bad), Path("."))
        assert str(caught.value) == RESERVED_NAME == "This name is reserved"


def test_build_environment_rejects_bad_values() -> None:
    def env(value: str) -> dict[str, str]:
        run = ToolRun("", "main", {}, secrets={"API_KEY": value})
        return build_environment(run, Path("."))

    assert env("é" * 16 * 1024)["API_KEY"]  # 32 KB exactly
    with pytest.raises(SandboxInputError, match="32 KB"):
        env("x" * (32 * 1024 + 1))
    with pytest.raises(SandboxInputError, match="UTF-8"):
        env("bad \ud800 surrogate")
    with pytest.raises(SandboxInputError, match="NUL"):
        env("a\0b")
    with pytest.raises(SandboxInputError, match="32 KB"):
        build_environment(ToolRun("", "main", {}, context={"MESSAGE": "m" * 40_000}), ".")


def test_runner_rejects_bad_input() -> None:
    with pytest.raises(SandboxInputError):
        _run("def main():\n    pass\n", entry="not valid")
    with pytest.raises(SandboxInputError):
        _run("def main(x):\n    pass\n", arguments={"x": object()})
    deep: list[object] = []
    for _ in range(100_000):
        deep = [deep]
    with pytest.raises(SandboxInputError):
        _run("def main(x):\n    pass\n", arguments={"x": deep})
    with pytest.raises(SandboxInputError, match="too large"):
        _run("def main():\n    pass\n" + "#" * MAX_SOURCE_BYTES)


def test_network_allow_list_fails_closed() -> None:
    run = ToolRun("def main():\n    return 1\n", "main", {}, network_allow_list=("api.example",))
    with pytest.raises(SandboxInputError, match="egress proxy"):
        run_tool(run, backend=SandboxBackend.SUBPROCESS)
    with pytest.raises(SandboxInputError, match="egress proxy"):
        run_tool(run, backend=SandboxBackend.BUBBLEWRAP)


def test_secrets_and_context_are_redacted() -> None:
    src = (
        "import os\n"
        "def main():\n"
        "    print('key', os.environ['API_KEY'], 'jwt', os.environ['OMNI_JWT'])\n"
        "    print('short', os.environ['PIN'])\n"
        "    raise RuntimeError('bad key ' + os.environ['API_KEY'])\n"
    )
    result = _run(
        src,
        secrets={"API_KEY": "s3cret-value-123", "PIN": "12345"},
        context={"JWT": "eyJhbGciOi.token"},
    )
    assert result.error == "RuntimeError: bad key ***"
    assert "s3cret" not in result.output and "eyJhbGciOi" not in result.output
    assert "key *** jwt ***" in result.output
    # values shorter than 6 characters are left alone
    assert "short 12345" in result.output


def test_secret_cut_by_the_output_cap_is_redacted() -> None:
    secret = "ABCDEFGHIJKLMNOPQRSTUVWXYZ"
    src = "import os\ndef main():\n    print('x' * 990 + os.environ['API_KEY'])\n    return 1\n"
    result = _run(src, secrets={"API_KEY": secret}, limits=SandboxLimits(output_bytes=1000))
    assert result.output_truncated
    assert "ABCDEFGHIJ" not in result.output
    assert result.output.endswith("***")


def test_redact_helper() -> None:
    assert redact("a token123 b token123", ["token123", "abc"]) == "a *** b ***"
    assert redact("tail tok", ["token123"], truncated=True) == "tail ***"
    assert redact("tail tok", ["token123"]) == "tail tok"


def test_error_type_and_message_are_cut() -> None:
    src = "def main():\n    E = type('E' * 300, (Exception,), {})\n    raise E('m' * 5000)\n"
    result = _run(src)
    assert result.error is not None
    error_type, message = result.error.split(": ", 1)
    assert len(error_type) == 100
    assert len(message) == 2000


def test_spawn_failure_is_sandbox_unavailable() -> None:
    run = ToolRun("def main():\n    return 1\n", "main", {})
    missing = str(Path(__file__).parent / "no-such-python")
    result = run_tool(run, backend=SandboxBackend.SUBPROCESS, python=missing)
    assert not result.ok
    assert result.error_code == "sandbox_unavailable"


def test_concurrency_cap() -> None:
    set_max_concurrent_runs(1)
    try:
        assert runner._SLOTS.acquire(timeout=1)
        try:
            result = _run("def main():\n    return 1\n", limits=SandboxLimits(wall_seconds=0.3))
        finally:
            runner._SLOTS.release()
        assert result.error_code == "sandbox_busy"
        assert _run("def main():\n    return 1\n").ok
    finally:
        set_max_concurrent_runs(8)
    with pytest.raises(ValueError):
        set_max_concurrent_runs(0)


def test_cpu_limit_exit_codes() -> None:
    assert is_cpu_limit_exit(-24)  # killed by SIGXCPU
    assert is_cpu_limit_exit(128 + 24)  # bubblewrap reports the signal as 128 + n
    assert not is_cpu_limit_exit(0)
    assert not is_cpu_limit_exit(1)
    assert not is_cpu_limit_exit(-9)


# ---------------------------------------------------------------- backends


def test_production_refuses_subprocess_backend(production: None) -> None:
    run = ToolRun(source="def main():\n    return 1\n", entry_function="main", arguments={})
    with pytest.raises(SandboxRefused):
        run_tool(run, backend=SandboxBackend.SUBPROCESS)


def test_development_allows_subprocess_backend(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(runner, "get_settings", lambda: _Settings(False))
    assert _run("def main():\n    return 1\n").ok


def test_select_backend() -> None:
    assert select_backend("bubblewrap", production=True) is SandboxBackend.BUBBLEWRAP
    assert select_backend("bwrap", production=True) is SandboxBackend.BUBBLEWRAP
    assert select_backend(None, production=True) is SandboxBackend.BUBBLEWRAP
    assert select_backend(None, production=False) is SandboxBackend.SUBPROCESS
    assert select_backend("subprocess", production=False) is SandboxBackend.SUBPROCESS
    with pytest.raises(SandboxRefused):
        select_backend("subprocess", production=True)
    with pytest.raises(SandboxInputError):
        select_backend("docker", production=False)


def _argv() -> list[str]:
    return build_bwrap_argv(
        python="/opt/omni-ai/.venv/bin/python",
        code_dir="/var/tmp/omni-tool-x",
        extra_ro_binds=("/opt/omni-ai/.venv",),
    )


def _pairs(argv: list[str]) -> list[tuple[str, str]]:
    return [(argv[i], argv[i + 1]) for i in range(len(argv) - 1)]


def test_bwrap_never_shares_the_network() -> None:
    argv = _argv()
    assert argv[0] == "/usr/bin/bwrap"  # the default path
    for flag in ("--unshare-all", "--die-with-parent", "--new-session"):
        assert flag in argv
    assert "--share-net" not in argv
    assert "/etc/resolv.conf" not in argv
    # the command runs python in isolated mode on the wrapper inside the sandbox
    sep = argv.index("--")
    assert argv[sep + 1 :] == ["/opt/omni-ai/.venv/bin/python", "-I", "/sandbox/wrapper.py"]


def test_bwrap_user_namespace_and_capabilities() -> None:
    argv = _argv()
    sep = argv.index("--")
    options = argv[:sep]
    for flag in ("--unshare-user", "--disable-userns"):
        assert flag in options
    assert ("--cap-drop", "ALL") in _pairs(options)


def test_bwrap_tmpfs_has_a_size() -> None:
    argv = _argv()
    for i, arg in enumerate(argv):
        if arg == "--tmpfs":
            assert argv[i - 2 : i] == ["--size", str(64 * 1024 * 1024)], argv[i + 1]
    assert ("--tmpfs", "/tmp") in _pairs(argv)


def test_systemd_scope_prefix() -> None:
    limits = SandboxLimits(memory_bytes=256 * 1024 * 1024, max_processes=32, cpu_quota_percent=100)
    prefix = build_systemd_scope_prefix(limits)
    assert prefix[:2] == ["/usr/bin/systemd-run", "--scope"]
    pairs = _pairs(prefix)
    assert ("-p", "TasksMax=32") in pairs
    assert ("-p", "MemoryMax=256M") in pairs
    assert ("-p", "MemorySwapMax=0") in pairs
    assert ("-p", "CPUQuota=100%") in pairs
    assert prefix[-1] == "--"


def test_bubblewrap_run_uses_systemd_scope(monkeypatch: pytest.MonkeyPatch) -> None:
    seen: list[list[str]] = []

    def fake_execute(argv: list[str], *args: object, **kwargs: object) -> RunResult:
        seen.append(argv)
        return RunResult(True, 1, None, None, "", False, 0)

    real_argv = runner.build_bwrap_argv

    def posix_code_dir(**kwargs: object) -> list[str]:
        kwargs["code_dir"] = "/var/tmp/omni-tool-x"  # the host temp dir is not POSIX on Windows
        return real_argv(**kwargs)  # type: ignore[arg-type]

    monkeypatch.setattr(runner, "_execute", fake_execute)
    monkeypatch.setattr(runner, "build_bwrap_argv", posix_code_dir)
    run = ToolRun("def main():\n    return 1\n", "main", {})
    binds = ("/opt/omni-ai/.venv",)
    run_tool(run, backend=SandboxBackend.BUBBLEWRAP, use_systemd_scope=True, extra_ro_binds=binds)
    run_tool(run, backend=SandboxBackend.BUBBLEWRAP, extra_ro_binds=binds)
    assert seen[0][:2] == ["/usr/bin/systemd-run", "--scope"]
    assert seen[0][seen[0].index("--") + 1] == "/usr/bin/bwrap"
    assert seen[1][0] == "/usr/bin/bwrap"


@pytest.mark.skipif(sys.platform == "win32", reason="symlinks to /etc are POSIX only")
def test_bwrap_bind_checks_resolve_symlinks(tmp_path: Path) -> None:
    link = tmp_path / "innocent"
    link.symlink_to("/etc")
    with pytest.raises(SandboxInputError):
        build_bwrap_argv(
            python="/usr/bin/python3", code_dir="/var/tmp/x", extra_ro_binds=(str(link),)
        )


def test_bwrap_binds_are_read_only_and_skip_home() -> None:
    argv = _argv()
    # every host path is bound read-only
    assert "--bind" not in argv
    pairs = _pairs(argv)
    assert ("--tmpfs", "/tmp") in pairs
    assert ("--ro-bind", "/var/tmp/omni-tool-x") in pairs
    assert ("--ro-bind", "/opt/omni-ai/.venv") in pairs
    for forbidden in ("/home", "/root", "/etc/passwd", os.path.expanduser("~")):
        assert forbidden not in argv
    # secrets never travel on the command line
    assert not any("=" in a for a in argv)


def test_bwrap_refuses_home_bind() -> None:
    with pytest.raises(SandboxInputError):
        build_bwrap_argv(
            python="/usr/bin/python3",
            code_dir="/var/tmp/x",
            extra_ro_binds=("/home/omni",),
        )
