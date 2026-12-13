"""#1935 — `scripts/check_frozen_modes.py`, the release step that runs the packaged
engine's key check and startup restore inside the frozen bundle, on every leg.

The release workflow runs it against `dist/mm-backend/mm-backend[.exe]`; nothing else
would run it between releases, so the suite runs it here against the SOURCE engine
(`run_server.py`, the frozen bundle's entry) — and proves it FAILS, naming the check,
when an engine answers wrongly in each way it is there to catch. A check that cannot
fail is not one (`backend/tests/the internal design notes, guard the guard).

The wrong engines wrap the real one and change one thing in what it printed or did.
`electron/build-config.test.js` holds the workflow to running it on every leg, before
anything is packaged.
"""
import subprocess
import sys
from pathlib import Path

import pytest

BACKEND = Path(__file__).resolve().parent.parent
SCRIPT = BACKEND / "scripts" / "check_frozen_modes.py"
RUN_SERVER = BACKEND / "run_server.py"

pytest.importorskip("sqlcipher3", reason="sqlcipher3 driver not installed")

#: Runs the real engine, then changes ONE thing about its answer.
WRONG_ENGINE = r'''
import json, os, subprocess, sys
flaw, real = sys.argv[1], sys.argv[2]
r = subprocess.run([sys.executable, real], env=os.environ, capture_output=True)
out = r.stdout
key_check = os.environ.get("MM_KEY_CHECK") == "1"
step = os.environ.get("MM_STARTUP_RESTORE")
if flaw == "wrong_key_opens":
    out = out.replace(b"MM-KEY-CHECK: not_a_database", b"MM-KEY-CHECK: opens")
elif flaw == "wrong_key_writes" and key_check and b"not_a_database" in out:
    with open(os.environ["MM_DATABASE_PATH"], "ab") as f:
        f.write(b"\0")
elif flaw == "find_finds_nothing" and step == "find":
    out = out.replace(b'"result": "found"', b'"result": "none"')
elif flaw == "no_kept_backup" and step == "run":
    lines = []
    for line in out.decode("ascii").splitlines():
        if line.startswith("MM-RESTORE: "):
            answer = json.loads(line[len("MM-RESTORE: "):])
            answer["pre_restore_backup"] = "pre_restore_19700101_000000.mmbackup"
            line = "MM-RESTORE: " + json.dumps(answer)
        lines.append(line)
    out = ("\n".join(lines) + "\n").encode("ascii")
elif flaw == "not_ascii":
    out = out.replace(b"MM-KEY-CHECK: opens", "MM-KEY-CHECK: opens —".encode("utf-8"))
elif flaw == "two_lines":
    out = out + out
sys.stdout.buffer.write(out)
sys.stderr.buffer.write(r.stderr)
sys.exit(r.returncode)
'''


def _check(tmp_path, *engine: str) -> subprocess.CompletedProcess:
    return subprocess.run(
        [sys.executable, str(SCRIPT), "--work", str(tmp_path / "work"), *engine],
        capture_output=True, timeout=600,
    )


def test_the_source_engine_passes_every_check(tmp_path):
    r = _check(tmp_path, sys.executable, str(RUN_SERVER))
    out = r.stdout.decode("ascii")  # the script's own output is ASCII (#873)
    assert r.returncode == 0, out + r.stderr.decode("utf-8", "replace")
    assert "OK frozen modes: all 5 checks passed" in out
    for what in ("key check, the right key", "key check, another key", "startup restore, find",
                 "startup restore, run", "key check, the restored database"):
        assert f"  ok  {what}\n" in out


@pytest.mark.parametrize(("flaw", "named"), [
    ("wrong_key_opens", "FAIL key check, another key: expected 'not_a_database', got 'opens'"),
    ("wrong_key_writes", "FAIL key check, another key: the database changed"),
    ("find_finds_nothing", "FAIL startup restore, find: expected 'found'"),
    ("no_kept_backup", "FAIL startup restore, run: expected 'restored' with its Before-a-restore backup"),
    ("not_ascii", "FAIL key check, the right key: the engine's output is not ASCII (#873)"),
    ("two_lines", "FAIL key check, the right key: expected exactly one MM-KEY-CHECK: line, got 2"),
])
def test_an_engine_that_answers_wrongly_fails_the_check_by_name(tmp_path, flaw, named):
    wrong = tmp_path / "wrong_engine.py"
    wrong.write_text(WRONG_ENGINE, encoding="utf-8")
    r = _check(tmp_path, sys.executable, str(wrong), flaw, str(RUN_SERVER))
    out = r.stdout.decode("ascii")
    assert r.returncode == 1, out
    assert named in out, out
    assert "OK frozen modes" not in out


def test_an_engine_that_does_not_know_the_mode_is_a_failure_not_a_hang(tmp_path):
    """An older bundle runs its SERVER for an unknown mode and never exits: that is a
    named failure after `--timeout`, on a port of its own (never the default 8000)."""
    server = tmp_path / "server_engine.py"
    server.write_text("import os, socket, time\n"
                      "s = socket.socket(); s.bind(('127.0.0.1', int(os.environ['MM_PORT']))); s.listen()\n"
                      "time.sleep(600)\n", encoding="utf-8")
    r = subprocess.run(
        [sys.executable, str(SCRIPT), "--timeout", "5", "--work", str(tmp_path / "work"),
         sys.executable, str(server)],
        capture_output=True, timeout=600,
    )
    out = r.stdout.decode("ascii")
    assert r.returncode == 1, out
    assert "FAIL key check, the right key: no answer within 5 s" in out, out
