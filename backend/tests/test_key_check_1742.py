"""#1742 — the key check the shell runs before it stores a recovery key.

The shell offers a researcher whose stored key is lost or damaged the chance to import
the recovery key they saved. It must refuse a WRONG key before storing it, so it asks
the engine first: `run_server.py` with `MM_KEY_CHECK=1` opens the database with the
candidate key (`database.check_database_key`), prints `MM-KEY-CHECK: <result>` and
exits — no server, no lifespan.

What these pin:
- each result, on a REAL SQLCipher file (right key, wrong key, absent, empty, a folder);
- that a wrong key WRITES NOTHING — the file's bytes and its side files, measured (the
  2026-10-12 review, #1120 F7, could only read it);
- the frozen entry, entered at the mouth (#747): one ASCII line on stdout, exit 0, and
  no lifespan side effect (no backup folder, no data folder made);
- the line's two constants against the shell's copy (`electron/backend-process.js`).
"""
import os
import re
import subprocess
import sys
from pathlib import Path

import pytest

from app import config, database
from app.startup_errors import KEY_CHECK_PREFIX, KEY_CHECK_RESULTS

pytest.importorskip("sqlcipher3", reason="sqlcipher3 driver not installed")

BACKEND = Path(__file__).resolve().parent.parent
REPO = BACKEND.parent
KEY = "ab" * 32
WRONG = "cd" * 32


def _settings(db_path, *, encrypted=True):
    return config.Settings(mm_encryption_enabled=encrypted, mm_database_path=str(db_path))


@pytest.fixture
def enc(tmp_path, monkeypatch):
    """Encryption on, the RIGHT key in env, settings patched onto a temp path."""
    db_path = tmp_path / "mixedmeasures.db"
    monkeypatch.setenv("MM_ENCRYPTION_KEY", KEY)
    monkeypatch.setattr(database, "settings", _settings(db_path))
    return db_path


def _make_encrypted_db(db_path, *, wal=True):
    """A real SQLCipher database under KEY, closed cleanly (no side files left)."""
    conn = database.open_raw_connection(db_path)
    if wal:
        conn.execute("PRAGMA journal_mode=WAL")
    conn.execute("CREATE TABLE alembic_version (version_num VARCHAR(32) NOT NULL)")
    conn.execute("INSERT INTO alembic_version VALUES ('94edc0f39eba')")
    conn.execute("CREATE TABLE notes (body TEXT)")
    conn.execute("INSERT INTO notes VALUES ('kept')")
    conn.commit()
    conn.close()
    assert db_path.read_bytes()[:16] != b"SQLite format 3\x00", "not encrypted"


def _side_files(db_path):
    return sorted(p.name for p in db_path.parent.iterdir() if p.name != db_path.name)


# --- check_database_key ------------------------------------------------------

def test_the_right_key_opens(enc):
    _make_encrypted_db(enc)
    assert database.check_database_key(enc) == "opens"


def test_a_wrong_key_is_not_a_database(enc, monkeypatch):
    _make_encrypted_db(enc)
    monkeypatch.setenv("MM_ENCRYPTION_KEY", WRONG)
    assert database.check_database_key(enc) == "not_a_database"


def test_no_database_and_an_empty_one_are_absent(enc):
    assert database.check_database_key(enc) == "absent"
    enc.touch()
    assert database.check_database_key(enc) == "absent"


def test_garbage_reads_as_not_a_database(enc):
    enc.write_bytes(os.urandom(8192))
    assert database.check_database_key(enc) == "not_a_database"


def test_any_other_driver_answer_is_unreadable(enc):
    """A folder where the file should be: the driver says "unable to open database
    file" — not a wrong key, so the shell must not say it is one."""
    enc.mkdir()
    (enc / "inside").write_text("x")  # non-empty, so not "absent"
    assert database.check_database_key(enc) == "unreadable"


@pytest.mark.parametrize("wal", [True, False], ids=["wal", "rollback-journal"])
def test_a_wrong_key_writes_nothing(enc, monkeypatch, wal):
    """MEASURED, not read: the file's bytes, its modification time and the folder's
    other files are exactly as they were after a wrong-key check. The shell's
    "Nothing was changed" rests on this."""
    _make_encrypted_db(enc, wal=wal)
    before_bytes = enc.read_bytes()
    before_mtime = enc.stat().st_mtime_ns
    before_side = _side_files(enc)
    assert before_side == [], before_side  # a clean close leaves no -wal / -shm

    monkeypatch.setenv("MM_ENCRYPTION_KEY", WRONG)
    assert database.check_database_key(enc) == "not_a_database"

    assert enc.read_bytes() == before_bytes
    assert enc.stat().st_mtime_ns == before_mtime
    assert _side_files(enc) == before_side


def test_the_right_key_reads_the_real_data_afterwards(enc):
    """The check is a read: what it opened still holds what was written."""
    _make_encrypted_db(enc)
    assert database.check_database_key(enc) == "opens"
    conn = database.open_raw_connection(enc)
    try:
        assert conn.execute("SELECT body FROM notes").fetchall() == [("kept",)]
    finally:
        conn.close()


# --- the frozen entry, at the mouth (#747) -------------------------------------

def _run_check(tmp_path, db_path, key, *, encrypted=True):
    env = {k: v for k, v in os.environ.items() if not k.upper().startswith("MM_")}
    env.update(
        MM_KEY_CHECK="1",
        MM_DATABASE_PATH=str(db_path),
        MM_DATA_DIR=str(tmp_path / "data"),
        MM_BACKUP_DIR=str(tmp_path / "backups"),
        MM_PORT="8087",
    )
    if encrypted:
        env.update(MM_ENCRYPTION_ENABLED="1", MM_ENCRYPTION_KEY=key)
    return subprocess.run([sys.executable, "run_server.py"], cwd=BACKEND, env=env,
                          capture_output=True, timeout=120)


def _results(stdout: bytes):
    return [line[len(KEY_CHECK_PREFIX):] for line in stdout.decode("ascii").splitlines()
            if line.startswith(KEY_CHECK_PREFIX)]


@pytest.mark.parametrize("key, expected", [(KEY, "opens"), (WRONG, "not_a_database")],
                         ids=["right key", "wrong key"])
def test_the_frozen_entry_prints_one_line_and_starts_nothing(tmp_path, monkeypatch, key, expected):
    db_path = tmp_path / "mixedmeasures.db"
    monkeypatch.setenv("MM_ENCRYPTION_KEY", KEY)
    monkeypatch.setattr(database, "settings", _settings(db_path))
    _make_encrypted_db(db_path)
    before = db_path.read_bytes()

    r = _run_check(tmp_path, db_path, key)

    assert r.returncode == 0, r.stderr.decode("utf-8", "replace")[-2000:]
    assert _results(r.stdout) == [expected], r.stdout
    r.stdout.decode("ascii")  # ASCII on stdout (#873): raises otherwise
    # No lifespan ran: it would have made the backup folder and the data folder.
    assert not (tmp_path / "backups").exists()
    assert not (tmp_path / "data").exists()
    assert b"MM-FATAL" not in r.stderr and b"MM-PHASE" not in r.stderr
    if expected == "not_a_database":
        assert db_path.read_bytes() == before


def test_the_frozen_entry_on_no_database_says_absent(tmp_path):
    r = _run_check(tmp_path, tmp_path / "mixedmeasures.db", KEY)
    assert r.returncode == 0, r.stderr.decode("utf-8", "replace")[-2000:]
    assert _results(r.stdout) == ["absent"]
    assert not (tmp_path / "mixedmeasures.db").exists(), "the check must not create the file"


def test_without_encryption_there_is_no_answer(tmp_path):
    """The shell always sends a key. Without one the check has nothing to say, and must
    not print a result the shell would read as the key's."""
    r = _run_check(tmp_path, tmp_path / "mixedmeasures.db", KEY, encrypted=False)
    assert r.returncode == 2
    assert _results(r.stdout) == []


def test_a_key_that_is_not_hex_gets_no_answer(tmp_path):
    """The shell validates the key first; if one slips through, the check must not
    claim anything about it."""
    r = _run_check(tmp_path, tmp_path / "mixedmeasures.db", "not-a-key")
    assert r.returncode != 0
    assert _results(r.stdout) == []


# --- the line is hand-mirrored in the shell ------------------------------------

class TestCrossLanguageContract:
    """`electron/backend-process.js` holds the shell's copy, like the fatal and phase
    prefixes in `fatal-error.js` (`test_startup_fatal.py`, `test_startup_phase.py`)."""

    def _js(self) -> str:
        return (REPO / "electron" / "backend-process.js").read_text(encoding="utf-8")

    def test_the_shell_reads_the_same_prefix(self):
        found = re.search(r"^const KEY_CHECK_PREFIX = '([^']*)'", self._js(), re.M)
        assert found and found.group(1) == KEY_CHECK_PREFIX

    def test_the_shell_knows_the_same_results(self):
        found = re.search(r"^const KEY_CHECK_RESULTS = \[([^\]]*)\]", self._js(), re.M)
        assert found
        assert tuple(re.findall(r"'([^']*)'", found.group(1))) == KEY_CHECK_RESULTS
