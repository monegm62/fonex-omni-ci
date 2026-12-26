#!/usr/bin/env python3
"""Fails when something we ship has a publicly known security hole that nobody has looked at.

Asks the advisory databases of Ruby, npm, Python, Keycloak and nginx about the exact versions in this repository. It says
something about the outside world, not about the last commit: it can turn red on a day when nothing changed here.

A hole that cannot be reached, or that has no fix yet, goes into scripts/accepted-holes.json with the reason and a day to
look again; after that day it counts as new. Needs network, npm, bundle-audit and pip-audit.
"""

import datetime
import json
import os
import re
import subprocess
import sys
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
TODAY = datetime.date.today().isoformat()


def run(*command, cwd=ROOT):
    """The JSON a scanner prints. These tools end with 1 when they found something."""
    done = subprocess.run(command, cwd=cwd, capture_output=True, text=True)
    start = done.stdout.find("{")
    if start < 0:
        sys.exit(f"{command[0]} did not answer: {(done.stdout + done.stderr)[-600:]}")
    return json.loads(done.stdout[start:])


def ruby():
    subprocess.run(["bundle-audit", "update"], check=True, capture_output=True)
    for found in run("bundle-audit", "check", "--format", "json", cwd=ROOT / "chatwoot")["results"]:
        advisory = found.get("advisory", {})
        if found["type"] == "unpatched_gem":
            ids = [advisory["id"], *(f"CVE-{x}" for x in [advisory.get("cve")] if x), *(f"GHSA-{x}" for x in [advisory.get("ghsa")] if x)]
            yield found["gem"]["name"], found["gem"]["version"], ids, advisory.get("criticality"), ", ".join(advisory.get("patched_versions") or [])


def npm():
    for folder in ("omni-web", "widget", "omni-flows", "omni-voice"):
        lock = json.loads((ROOT / folder / "package-lock.json").read_text(encoding="utf-8"))["packages"]
        for name, found in run("npm", "audit", "--omit=dev", "--json", cwd=ROOT / folder)["vulnerabilities"].items():
            for why in found["via"]:
                if isinstance(why, dict):
                    version = lock.get(found["nodes"][0], {}).get("version", "?")
                    yield name, version, [why["url"].rsplit("/", 1)[-1]], why["severity"], f"not {why['range']}"


def python():
    for lock in ("requirements.lock", "requirements-voice.lock"):
        answer = run("pip-audit", "--no-deps", "--disable-pip", "-f", "json", "-r", lock, cwd=ROOT / "omni-ai")
        for package in answer["dependencies"]:
            for hole in package.get("vulns", []):
                yield package["name"], package["version"], [hole["id"], *hole["aliases"]], None, ", ".join(hole["fix_versions"])


def image_version(name):
    text = (ROOT / "dev/docker-compose.yml").read_text(encoding="utf-8")
    return re.search(rf"{name}:(\d+\.\d+\.\d+)", text)[1]


KEYCLOAK = """services core common server-spi server-spi-private model-jpa model-infinispan model-storage model-storage-private
model-storage-services ldap-federation kerberos-federation saml-core saml-core-public crypto-default authz-policy-common
quarkus-server quarkus-dist rest-admin-ui-ext admin-ui account-ui themes js-admin-client parent"""


def number(version):
    return [int(part) for part in re.findall(r"\d+", version)]


def keycloak():
    version = image_version("keycloak/keycloak")
    for part in KEYCLOAK.split():
        question = {"version": version, "package": {"ecosystem": "Maven", "name": f"org.keycloak:keycloak-{part}"}}
        request = urllib.request.Request("https://api.osv.dev/v1/query", json.dumps(question).encode(), {"Content-Type": "application/json"})
        with urllib.request.urlopen(request, timeout=60) as answer:
            for hole in json.load(answer).get("vulns", []):
                fixed = {e["fixed"] for a in hole["affected"] for r in a.get("ranges", []) for e in r["events"] if "fixed" in e}
                # Two old entries also hold a range without an end. When every fix is older than our version, we have it.
                if fixed and max(map(number, fixed)) <= number(version):
                    continue
                how_bad = hole.get("database_specific", {}).get("severity")
                yield "keycloak", version, [hole["id"], *hole.get("aliases", [])], how_bad, ", ".join(sorted(fixed))


def nginx():
    """nginx has no database: the notes of the later versions of its branch name what they fixed."""
    version = image_version("image: nginx")
    branch = version.rsplit(".", 1)[0]
    with urllib.request.urlopen(f"https://nginx.org/en/CHANGES-{branch}", timeout=60) as answer:
        notes = answer.read().decode()
    for block in re.split(r"\n(?=Changes with nginx )", notes):
        later = re.match(r"\s*Changes with nginx (\d+\.\d+\.(\d+))", block)
        if not later or int(later[2]) <= int(version.rsplit(".", 1)[1]):
            break
        for cve in sorted(set(re.findall(r"CVE-\d+-\d+", block))) or (["security"] if "Security:" in block else []):
            yield "nginx", version, [cve], None, later[1]


def main():
    accepted = json.loads((ROOT / "scripts/accepted-holes.json").read_text(encoding="utf-8"))
    new, known, used = [], [], set()
    for scan in (ruby, npm, python, keycloak, nginx):
        seen = set()
        for package, version, ids, how_bad, fixed in scan():
            if (package, ids[0]) in seen:
                continue
            seen.add((package, ids[0]))
            entry = next((i for i, a in enumerate(accepted) if a["package"] == package and set(a["ids"]) & set(ids)), None)
            line = f"{package} {version}: {ids[-1]} ({how_bad or 'no rating'}), fixed in {fixed or 'no version yet'}"
            if entry is None:
                new.append(line)
                continue
            used.add(entry)
            if accepted[entry]["look_again"] <= TODAY:
                new.append(f"{line}. It was accepted until {accepted[entry]['look_again']}: {accepted[entry]['reason']}")
            else:
                known.append(f"{line}. Accepted until {accepted[entry]['look_again']}: {accepted[entry]['reason']}")
    stale = [f"{a['package']} {', '.join(a['ids'])}" for i, a in enumerate(accepted) if i not in used]

    text = [f"## {len(new)} known security holes in what we ship need a look" if new else "## No new known security hole"]
    if new:
        text += ["", "This is about the outside world. The last commit did not have to do anything wrong: a hole may have been",
                 "published today. Update the package, or put it into scripts/accepted-holes.json with the reason.", ""]
    text += [f"- **{line}**" for line in new]
    text += ["", "Accepted:"] + [f"- {line}" for line in known] if known else []
    text += ["", "No longer found, take them out of accepted-holes.json:"] + [f"- {line}" for line in stale] if stale else []
    print("\n".join(text))
    if summary := os.environ.get("GITHUB_STEP_SUMMARY"):
        Path(summary).write_text("\n".join(text) + "\n", encoding="utf-8")
    if new:
        print(f"::error title=Known security holes, not a fault of this commit::{len(new)}, see the summary of this run")
    return 1 if new else 0


if __name__ == "__main__":
    sys.exit(main())
