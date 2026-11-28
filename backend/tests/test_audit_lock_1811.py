"""#1811 (a) — `scripts/audit_lock.py`'s refusals, run against a stand-in `pip_audit`.

The gate (#1345) copies a hashed lock with its environment markers removed, audits the copy,
and fails unless EVERY pinned package was audited — `pip-audit -r` silently skips a package
whose marker is false on the machine running it, which on the Linux runner dropped the Windows-
and macOS-only build packages (57 of 61). Until this file nothing committed exercised the
refusals: with the count refusal disabled, `electron/build-config.test.js` (it checks only the
command string) and `test_requirements_locks_1345.py` all passed (the 2026-11-26b
`/codebase-audit`, R2, which drove it both ways by hand with this same stand-in).

The stand-in is a package named `pip_audit` written to a temporary folder put FIRST on
`PYTHONPATH`, so the script's own `python -m pip_audit …` subprocess reaches it rather than the
real one. It reports each name it finds in the copy it was handed, shaped by `FAKE_MODE`.
"""
import os
import subprocess
import sys
import textwrap
from pathlib import Path

import pytest

SCRIPT = Path(__file__).resolve().parent.parent / "scripts" / "audit_lock.py"

FAKE_PIP_AUDIT = textwrap.dedent('''
    import json, os, sys
    req = sys.argv[sys.argv.index("-r") + 1]
    lines = [l for l in open(req, encoding="utf-8") if l[:1].isalnum() and "==" in l]
    names = [l.split("==")[0] for l in lines]
    mode = os.environ.get("FAKE_MODE", "good")
    deps = [{"name": n, "version": "1", "vulns": []} for n in names]
    rc = 0
    if mode == "skip":                      # one package the audit could not resolve
        deps[-1] = {"name": names[-1], "skip_reason": "Dependency not found on PyPI"}
    elif mode == "vuln":                    # a known vulnerability
        deps[0]["vulns"] = [{"id": "GHSA-test-0001"}]
        rc = 1
    elif mode == "extra":                   # a package the lock does not pin
        deps.append({"name": "phantom", "version": "1", "vulns": []})
    elif mode == "markers":                 # as a marker-honouring audit would: drop a markered line
        deps = [d for d, l in zip(deps, lines) if ";" not in l]
    elif mode == "garbage":                 # no JSON report at all
        print("pip-audit crashed")
        sys.exit(1)
    print(json.dumps({"dependencies": deps}))
    sys.exit(rc)
''')

# Three pins, one with a Windows-only marker (the shape that went unaudited), hash lines kept.
LOCK = textwrap.dedent('''\
    # a hashed lock
    alpha==1.0 \\
        --hash=sha256:aaaa
    colorama==0.4.6 ; sys_platform == 'win32' \\
        --hash=sha256:bbbb
    gamma==2.1 \\
        --hash=sha256:cccc
''')


@pytest.fixture
def run_gate(tmp_path):
    fake = tmp_path / "fake"
    (fake / "pip_audit").mkdir(parents=True)
    (fake / "pip_audit" / "__init__.py").write_text("")
    (fake / "pip_audit" / "__main__.py").write_text(FAKE_PIP_AUDIT)
    lock = tmp_path / "requirements-test-lock.txt"
    lock.write_text(LOCK, encoding="utf-8")

    def _run(mode: str, lock_text: str | None = None) -> subprocess.CompletedProcess:
        if lock_text is not None:
            lock.write_text(lock_text, encoding="utf-8")
        env = {**os.environ, "FAKE_MODE": mode,
               "PYTHONPATH": os.pathsep.join([str(fake), os.environ.get("PYTHONPATH", "")])}
        return subprocess.run([sys.executable, str(SCRIPT), str(lock)],
                              capture_output=True, text=True, env=env, timeout=60)
    return _run


def test_every_package_audited_and_clean_passes(run_gate):
    run = run_gate("good")
    assert run.returncode == 0, run.stdout + run.stderr
    assert "audited 3 of the 3 packages" in run.stdout
    assert "No known vulnerabilities found" in run.stdout


def test_a_package_the_audit_skipped_is_refused(run_gate):
    run = run_gate("skip")
    assert run.returncode == 1, run.stdout
    assert "NOT AUDITED gamma: Dependency not found on PyPI" in run.stdout
    assert "refusing: every pinned package must be audited" in run.stdout


def test_a_vulnerability_fails(run_gate):
    run = run_gate("vuln")
    assert run.returncode == 1, run.stdout
    assert "VULNERABLE  alpha 1: GHSA-test-0001" in run.stdout


def test_more_packages_audited_than_pinned_is_refused(run_gate):
    """A count that does not EQUAL the lock's is refused either way (`!=`, not `<`)."""
    run = run_gate("extra")
    assert run.returncode == 1, run.stdout
    assert "audited 4 of the 3 packages" in run.stdout
    assert "refusing: every pinned package must be audited" in run.stdout


def test_the_markers_are_removed_before_the_audit(run_gate):
    """The point of the script: the copy the audit reads carries no marker, so a marker-honouring
    audit still reaches `colorama`. The control below proves this mode can fail."""
    run = run_gate("markers")
    assert run.returncode == 0, run.stdout + run.stderr
    assert "audited 3 of the 3 packages" in run.stdout


def test_CONTROL_a_marker_that_survived_would_be_refused(run_gate, tmp_path, monkeypatch):
    """Hand the stand-in a copy that KEEPS its marker (the script's strip bypassed): the
    markered package goes unaudited and the count refusal fires — so the test above can fail."""
    sys.path.insert(0, str(SCRIPT.parent))
    try:
        import audit_lock
        monkeypatch.setattr(audit_lock, "without_markers", lambda text: (text, 3))
        lock = tmp_path / "requirements-test-lock.txt"
        lock.write_text(LOCK, encoding="utf-8")
        fake = tmp_path / "fake"
        monkeypatch.setenv("FAKE_MODE", "markers")
        monkeypatch.setenv("PYTHONPATH", os.pathsep.join([str(fake), os.environ.get("PYTHONPATH", "")]))
        assert audit_lock.main(["audit_lock.py", str(lock)]) == 1
    finally:
        sys.path.remove(str(SCRIPT.parent))
        sys.modules.pop("audit_lock", None)


def test_no_report_is_refused(run_gate):
    run = run_gate("garbage")
    assert run.returncode == 1, run.stdout
    assert "refusing: pip-audit gave no report" in run.stdout


def test_a_lock_with_no_pin_is_refused_as_unreadable(run_gate):
    run = run_gate("good", lock_text="# nothing pinned here\n")
    assert run.returncode == 2, run.stdout
    assert "refusing: read no pinned package" in run.stdout
