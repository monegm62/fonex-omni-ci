#!/usr/bin/env python3
"""Writes the lists of packages in THIRD_PARTY_NOTICES.md; the text above them is written by hand.

  third-party-notices.py --check   the file names every package that we ship (CI; reads only the lock files)
  third-party-notices.py           writes the lists again. Needs the installed packages, to read their licences:
                                   `bundle` in chatwoot/, and a Python with omni-ai/requirements-voice.lock in $PYTHON.
"""

import json
import os
import re
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
FILE = ROOT / "THIRD_PARTY_NOTICES.md"
MARK = "<!-- Below: written by scripts/third-party-notices.py -->"
NODE = ("omni-web", "widget", "omni-flows", "omni-voice")

GEMS = """
require 'bundler'
# What the image of a server has: no development and test groups.
wanted = Bundler.definition.specs_for(Bundler.definition.groups - %i[development test])
wanted.reject { |s| s.name == 'omni_core' }.sort_by(&:name).uniq(&:name).each { |s| puts [s.name, s.version, s.licenses.join(' or '), s.homepage].join("\\t") }
"""
WHEELS = """
import importlib.metadata as m, sys
for name in sys.stdin.read().split():
    d = m.metadata(name)
    kinds = [c.split(' :: ')[-1] for c in d.get_all('Classifier') or [] if c.startswith('License ::')]
    text = d.get('License-Expression') or ', '.join(kinds) or (d.get('License') or '').split('\\n')[0]
    print(name, d['Version'], text, (d.get('Home-page') or f'https://pypi.org/project/{name}/'), sep='\\t')
"""


def node_packages():
    """name -> (version, licence); only what runs in production or goes into the pages."""
    found = {}
    for folder in NODE:
        lock = json.loads((ROOT / folder / "package-lock.json").read_text(encoding="utf-8"))["packages"]
        for path, package in lock.items():
            if path and not (package.get("dev") or package.get("devOptional") or package.get("link")):
                found[path.split("node_modules/")[-1]] = (package["version"], package.get("license", ""))
    return found


def wheel_names():
    text = (ROOT / "omni-ai/requirements-voice.lock").read_text(encoding="utf-8")
    return re.findall(r"^([A-Za-z0-9._-]+)(?:\[[^]]*\])?==", text, re.M)


def direct_gems():
    """Those that the Gemfile names outside the groups for development and tests."""
    text = (ROOT / "chatwoot/Gemfile").read_text(encoding="utf-8")
    text = re.sub(r"^group[^\n]*(development|test)[^\n]*do\n.*?^end$", "", text, flags=re.M | re.S)
    return [g for g in re.findall(r"^\s*gem '([^']+)'", text, re.M) if g != "omni_core"]


def rows(lines):
    out = ["| Package | Version | Licence |", "|---|---|---|"]
    for name, version, licence, link in lines:
        out.append(f"| {f'[{name}]({link})' if link else name} | {version} | {licence or 'see the package'} |")
    return out


def write():
    gems = subprocess.run(["bundle", "exec", "ruby", "-e", GEMS], cwd=ROOT / "chatwoot", capture_output=True, text=True, check=True).stdout
    python = os.environ.get("PYTHON", sys.executable)
    wheels = subprocess.run([python, "-c", WHEELS], input="\n".join(wheel_names()), capture_output=True, text=True, check=True).stdout
    split = [[line.split("\t") for line in text.splitlines() if line.count("\t") == 3] for text in (gems, wheels)]
    text = FILE.read_text(encoding="utf-8").split(MARK)[0]
    parts = [text + MARK, "", "## Ruby gems (omni-core)", "", *rows(split[0]), "", "## Python packages (omni-ai)", "", *rows(split[1]), "",
             "## npm packages (web app, web chat, omni-flows, omni-voice)", "",
             *rows((n, v, l, f"https://www.npmjs.com/package/{n}") for n, (v, l) in sorted(node_packages().items())), ""]
    FILE.write_text("\n".join(parts), encoding="utf-8", newline="\n")


def check():
    text = FILE.read_text(encoding="utf-8")
    named = set(re.findall(r"^\| \[?([^\]|]+?)\]?(?:\([^)]*\))? \|", text, re.M))
    missing = [n for n in [*node_packages(), *wheel_names(), *direct_gems()] if n not in named]
    if missing:
        sys.exit(f"THIRD_PARTY_NOTICES.md does not name: {', '.join(missing)}. Run scripts/third-party-notices.py")
    print("THIRD_PARTY_NOTICES.md names every package that we ship")


check() if "--check" in sys.argv else write()
