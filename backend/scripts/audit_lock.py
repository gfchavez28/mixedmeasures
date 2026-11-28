"""Audit EVERY package a hashed lock pins, whatever platform runs the audit (#1345).

`pip-audit -r <lock>` evaluates each entry's environment marker on the machine running it
and silently skips the false ones. On the Linux runner that dropped the Windows- and
macOS-only packages of `requirements-build-lock.txt` — `colorama` (bundled on Windows
through click), `pefile`, `pywin32-ctypes`, `macholib` — so the gate audited 57 of 61 (the
batch-4 review, 2026-11-22). This copies the lock with the markers removed (an advisory is
about a name and a version, not a platform), audits that, and fails unless every pinned
package was audited.

    python scripts/audit_lock.py requirements-build-lock.txt

Exit 0: every package audited, no known vulnerability. 1: a vulnerability, or fewer packages
audited than the lock pins. 2: the lock could not be read.

⚠️ The build lock holds the BUILD tools too (PyInstaller, setuptools, packaging, altgraph,
pyinstaller-hooks-contrib), on purpose: they run in the job that holds the signing secrets.
A build-tool advisory that cannot reach this build is waived with pip-audit's
`--ignore-vuln <ID>`, written here with its reason, never by dropping the tool.
"""
import json
import re
import subprocess
import sys
import tempfile
from pathlib import Path

_ENTRY = re.compile(r"^([A-Za-z0-9][A-Za-z0-9._-]*==\S+?)(?:\s*;\s*[^\\]*?)?(\s*\\)?\s*$")
IGNORED_VULNS: dict[str, str] = {}  # id -> why it cannot reach this build


def without_markers(text: str) -> tuple[str, int]:
    lines, entries = [], 0
    for line in text.splitlines():
        found = None if line[:1] in (" ", "#", "") else _ENTRY.match(line)
        if found:
            entries += 1
            lines.append(found.group(1) + (found.group(2) or ""))
        else:
            lines.append(line)
    return "\n".join(lines) + "\n", entries


def main(argv: list[str]) -> int:
    if len(argv) != 2:
        print(__doc__)
        return 2
    lock = Path(argv[1])
    flat, expected = without_markers(lock.read_text(encoding="utf-8"))
    if expected == 0:
        print(f"refusing: read no pinned package from {lock}")
        return 2
    with tempfile.TemporaryDirectory() as scratch:
        copy = Path(scratch) / lock.name
        copy.write_text(flat, encoding="utf-8")
        cmd = [sys.executable, "-m", "pip_audit", "-r", str(copy), "--require-hashes",
               "--disable-pip", "--format", "json", "--progress-spinner", "off"]
        for vuln in IGNORED_VULNS:
            cmd += ["--ignore-vuln", vuln]
        run = subprocess.run(cmd, capture_output=True, text=True)
    try:
        deps = json.loads(run.stdout)["dependencies"]
    except (ValueError, KeyError):
        print(run.stdout[-2000:], run.stderr[-2000:], sep="\n")
        print("refusing: pip-audit gave no report")
        return 1
    audited = [d for d in deps if "skip_reason" not in d]
    found = [d for d in audited if d.get("vulns")]
    for dep in found:
        ids = ", ".join(v["id"] for v in dep["vulns"])
        print(f"VULNERABLE  {dep['name']} {dep['version']}: {ids}")
    for dep in deps:
        if "skip_reason" in dep:
            print(f"NOT AUDITED {dep['name']}: {dep['skip_reason']}")
    print(f"audited {len(audited)} of the {expected} packages {lock.name} pins")
    if len(audited) != expected:
        print("refusing: every pinned package must be audited")
        return 1
    if found or run.returncode != 0:
        if not found:
            print(run.stderr[-2000:])
        return 1
    print("No known vulnerabilities found")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
