"""The server installs the packages of the lock files, so they must fit pyproject.toml.

Write them again after a change of the packages, and now and then for security fixes. With uv, here:
    for extra in "" voice dev; do
      uv pip compile pyproject.toml --upgrade --generate-hashes --no-header --no-annotate \
        --python-version 3.12 --python-platform x86_64-manylinux_2_28 \
        ${extra:+--extra $extra} -o "requirements${extra:+-$extra}.lock"
    done
"""

import re
import tomllib
from pathlib import Path

import pytest
from packaging.requirements import Requirement
from packaging.utils import canonicalize_name

ROOT = Path(__file__).resolve().parents[1]
PROJECT = tomllib.loads((ROOT / "pyproject.toml").read_text(encoding="utf-8"))["project"]
FILES = {
    "requirements.lock": None,
    "requirements-voice.lock": "voice",
    "requirements-dev.lock": "dev",
}


def _pins(name: str) -> dict[str, str]:
    pins = {}
    for block in re.split(r"\n(?=\S)", (ROOT / name).read_text(encoding="utf-8")):
        line = re.match(r"([A-Za-z0-9._-]+)(?:\[[^]]*\])?==([^\s;]+)", block)
        assert line, f"{name}: not one exact version: {block[:80]}"
        assert "--hash=sha256:" in block, f"{name}: {line[1]} has no checksum"
        pins[canonicalize_name(line[1])] = line[2]
    return pins


@pytest.mark.parametrize(("name", "extra"), FILES.items())
def test_every_package_of_the_project_is_locked(name: str, extra: str | None) -> None:
    pins = _pins(name)
    wanted = PROJECT["dependencies"] + (PROJECT["optional-dependencies"][extra] if extra else [])
    for requirement in map(Requirement, wanted):
        version = pins.get(canonicalize_name(requirement.name))
        assert version, f"{name} does not have {requirement.name}"
        assert requirement.specifier.contains(version), f"{name}: {requirement} but {version}"


def test_the_tests_run_with_the_versions_of_the_server() -> None:
    tested = _pins("requirements-dev.lock")
    for name in ("requirements.lock", "requirements-voice.lock"):
        others = {p: v for p, v in _pins(name).items() if p in tested and tested[p] != v}
        assert not others, f"{name} has other versions than the tests: {others}"
    assert _pins("requirements.lock").items() <= tested.items()


def test_no_image_takes_packages_that_nobody_locked() -> None:
    files = [ROOT / "Dockerfile"]
    files += [ROOT.parent / s / "Dockerfile" for s in ("omni-flows", "omni-voice")]
    files += (ROOT.parent / "dev" / "docker").glob("*.Dockerfile")
    files += (ROOT.parent / "deploy" / "docker").glob("*.Dockerfile")
    for file in files:
        for line in file.read_text(encoding="utf-8").splitlines():
            assert "npm install" not in line, file
            assert "pip install" not in line or "--require-hashes" in line, file
