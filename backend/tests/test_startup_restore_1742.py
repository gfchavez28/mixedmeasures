"""#1742's second half — *Restore the newest backup* from the crash dialog (2026-12-10).

A database that will not read stops the startup, so the app never opens and Settings ›
Backup history cannot be reached. MEASURED 2026-12-10 on a scratch encrypted install, every
page damaged in turn and the real engine started on each (the kit
the internal design notes): 63 of 201 pages refused to start (44 with a
diagnostic — SQL and a URL — from the update check at head), 12 started and then could do
nothing, on every relaunch, and 126 opened and worked. What is pinned here:

- **The signal.** A refusal the dialog can offer a way out of carries its KIND
  (`MM-FATAL-KIND:` after the `MM-FATAL:` line, in the same write) — decided from the
  driver's own words (`unreadable_database_kind`), at every startup site that refuses an
  unreadable database: the first read, the engine probe, and now the update check at head.
- **The startup check** (`services/serving_check.py`): the first screen's reads, made at
  startup and rolled back — damage there is a refusal with its kind; a lock is not; a read
  that fails in other words (SQLCipher's `MemoryError`) asks the file.
- **The restore mode** (`run_server.py`, `MM_STARTUP_RESTORE=find|run`): which backup —
  the newest Automatic, On quit or Downloaded one that passes its preview, never a "Before
  a restore" or "Before a withdrawal" one, and a withdrawal made after it is said — and the
  restore itself, through the running app's machinery, recorded in the restored database.
- **The kept backup's words** for a database that could not be opened at all.
- **The constants the shell mirrors** (`electron/fatal-error.js`, `electron/backend-process.js`).

The damage is planted, not mocked, wherever the claim is about damage.
"""
import json
import os
import re
import shutil
import sqlite3
import subprocess
import sys
import zipfile
from pathlib import Path

import pytest
from sqlalchemy import create_engine
from sqlalchemy.exc import DatabaseError, OperationalError
from sqlalchemy.orm import sessionmaker

from app import config, database, models  # noqa: F401 — models registers every table
from app.database import (
    UNREADABLE_DAMAGED,
    UNREADABLE_LOCKED,
    UNREADABLE_NO_ACCESS,
    UNREADABLE_NOT_A_DATABASE,
    Base,
    DatabaseUnreadableError,
    damaged_at_startup,
    run_migrations,
    unreadable_at_startup,
    unreadable_database_kind,
)
from app.models.audit import AuditEntry
from app.models.user import Session as SessionModel, User
from app.services import serving_check
from app.services.backup import (
    KEPT_DAMAGED_DATABASE_PREVIEW,
    KEPT_UNOPENED_DATABASE_PREVIEW,
    KEPT_UNOPENED_DATABASE_REASON,
    BackupDamaged,
    check_snapshot,
    create_backup,
    validate_backup,
)
from app.services.startup_restore import (
    STARTUP_RESTORE_SOURCE,
    STARTUP_RESTORE_TYPES,
    find_restore_candidate,
    run_startup_restore,
)
from app.startup_errors import (
    FATAL_KINDS,
    MM_FATAL_KIND_PREFIX,
    MM_FATAL_PREFIX,
    STARTUP_RESTORE_PREFIX,
    STARTUP_RESTORE_RESULTS,
    emit_fatal_startup,
)
from tests.backup_support import stamp_revision
from tests.test_migration_atomicity import _head_db
from tests.test_restore_damaged_database_1741 import (  # noqa: F401 — fixtures
    KEY,
    _build,
    _damage_page,
    _drop_sides,
    _manifest,
    encrypted,
    plain,
)

BACKEND = Path(__file__).resolve().parent.parent
REPO = BACKEND.parent


# ── the signal ──────────────────────────────────────────────────────────────


class TestTheKind:
    @pytest.mark.parametrize("words, kind", [
        (UNREADABLE_DAMAGED, "database_damaged"),
        (UNREADABLE_NOT_A_DATABASE, "database_not_opened"),
        (UNREADABLE_LOCKED, None),
        (UNREADABLE_NO_ACCESS, None),
        ("disk I/O error", None),
    ])
    def test_the_kind_follows_the_drivers_words(self, words, kind):
        """A lock or a permission is not something a restore fixes (it would meet the
        same wall), and words the driver never gave for damage name no way out."""
        assert unreadable_database_kind(f"x {words} y") == kind

    def test_the_real_driver_says_them(self, tmp_path):
        """Bound for real, as #953's canary binds the guidance's words."""
        garbage = tmp_path / "garbage.db"
        garbage.write_bytes(os.urandom(8192))
        with pytest.raises(sqlite3.DatabaseError) as not_db:
            sqlite3.connect(str(garbage)).execute("SELECT 1 FROM sqlite_master")
        assert unreadable_database_kind(str(not_db.value)) == "database_not_opened"

        damaged = tmp_path / "damaged.db"
        conn = sqlite3.connect(str(damaged))
        conn.execute("CREATE TABLE t (x TEXT)")
        conn.executemany("INSERT INTO t VALUES (?)", [("y" * 300,) for _ in range(200)])
        conn.commit()
        root = conn.execute("SELECT rootpage FROM sqlite_master WHERE name='t'").fetchone()[0]
        conn.close()
        data = bytearray(damaged.read_bytes())
        data[(root - 1) * 4096:(root - 1) * 4096 + 8] = b"\x00" * 8  # an impossible page type
        damaged.write_bytes(bytes(data))
        with pytest.raises(sqlite3.DatabaseError) as malformed:
            sqlite3.connect(str(damaged)).execute("SELECT count(*) FROM t").fetchone()
        assert unreadable_database_kind(str(malformed.value)) == "database_damaged"

    def test_the_startup_error_carries_its_guidance_and_kind(self, tmp_path):
        err = unreadable_at_startup(tmp_path / "live.db", UNREADABLE_DAMAGED)
        assert isinstance(err, DatabaseUnreadableError)
        assert err.fatal_kind == "database_damaged"
        assert str(err).startswith("The Mixed Measures database is damaged and could not be read.")
        assert unreadable_at_startup(tmp_path / "x.db", UNREADABLE_LOCKED).fatal_kind is None

    def test_damage_found_by_the_check_is_said_as_damage_whatever_the_words(self, tmp_path):
        err = damaged_at_startup(tmp_path / "live.db", "MemoryError: \n*** in database main ***\nPage 4: x")
        assert err.fatal_kind == "database_damaged"
        assert str(err).startswith("The Mixed Measures database is damaged and could not be read.")
        assert "\n" not in str(err)

    def test_the_kind_line_follows_the_message_in_the_same_write(self):
        class Stream:
            def __init__(self):
                self.writes = []

            def write(self, text):
                self.writes.append(text)

            def flush(self):
                pass

        out = Stream()
        emit_fatal_startup(unreadable_at_startup(Path("/u/live.db"), UNREADABLE_NOT_A_DATABASE), out)
        assert len(out.writes) == 1, "one write: a kind never arrives without its message"
        lines = out.writes[0].splitlines()
        assert lines[-2].startswith(MM_FATAL_PREFIX)
        assert lines[-1] == f"{MM_FATAL_KIND_PREFIX}database_not_opened"

    @pytest.mark.parametrize("kind", [None, "database_on_fire"])
    def test_no_kind_and_an_unknown_kind_write_no_kind_line(self, kind):
        import io

        exc = DatabaseUnreadableError("x")
        exc.fatal_kind = kind
        out = io.StringIO()
        emit_fatal_startup(exc, out)
        assert MM_FATAL_KIND_PREFIX not in out.getvalue()
        assert out.getvalue().count(MM_FATAL_PREFIX) == 1


class TestTheUpdateCheckAtHead:
    """44 of 201 single damaged pages first surfaced at `command.upgrade` at head —
    `env.py`'s foreign-key check reads every table — and reached the dialog as "could not
    start. DatabaseError: … [SQL: PRAGMA foreign_key_check] (Background on this error at:
    https://sqlalche.me/…)". Planted for real here: a damaged page of a table the first
    read never touches."""

    def _damaged_head_db(self, tmp_path, monkeypatch):
        db = _head_db(tmp_path, None)
        conn = sqlite3.connect(str(db))
        root = conn.execute("SELECT rootpage FROM sqlite_master WHERE name='projects'").fetchone()[0]
        page = conn.execute("PRAGMA page_size").fetchone()[0]
        conn.close()
        data = bytearray(db.read_bytes())
        data[(root - 1) * page:(root - 1) * page + 8] = b"\x00" * 8
        db.write_bytes(bytes(data))
        monkeypatch.setattr(database.settings, "mm_database_path", str(db), raising=False)
        monkeypatch.setattr(database, "get_backup_dir", lambda: tmp_path / "backups")
        return db

    def test_damage_met_by_the_update_check_is_the_unreadable_database_refusal(self, tmp_path, monkeypatch):
        db = self._damaged_head_db(tmp_path, monkeypatch)
        assert database._get_current_revision(db) is not None, "the first read does not meet it"
        with pytest.raises(DatabaseUnreadableError) as exc:
            run_migrations()
        assert exc.value.fatal_kind == "database_damaged"
        assert str(exc.value).startswith("The Mixed Measures database is damaged")
        assert "sqlalche.me" not in str(exc.value) and "[SQL" not in str(exc.value)

    def test_any_other_failure_at_head_keeps_its_own_framing(self, tmp_path, monkeypatch):
        import alembic.command

        db = _head_db(tmp_path, None)
        monkeypatch.setattr(database.settings, "mm_database_path", str(db), raising=False)
        monkeypatch.setattr(database, "get_backup_dir", lambda: tmp_path / "backups")

        def locked(*a, **k):
            raise OperationalError("PRAGMA foreign_key_check", {}, sqlite3.OperationalError(UNREADABLE_LOCKED))

        monkeypatch.setattr(alembic.command, "upgrade", locked)
        with pytest.raises(OperationalError):
            run_migrations()


# ── the startup check ────────────────────────────────────────────────────────


@pytest.fixture
def full_db(tmp_path):
    """The app's whole schema on a scratch file, and a session factory bound to it."""
    path = tmp_path / "live.db"
    engine = create_engine(f"sqlite:///{path}")
    Base.metadata.create_all(engine)
    factory = sessionmaker(bind=engine, autoflush=False)
    yield path, factory, engine
    engine.dispose()


def _rows(factory, model):
    with factory() as s:
        return s.query(model).count()


def _break_table(db: Path, name: str) -> None:
    """Plaintext damage SQLite always sees: the table's root page gets an impossible
    page type (64 bytes inside a plaintext page can land in its unused space)."""
    conn = sqlite3.connect(str(db))
    root = conn.execute("SELECT rootpage FROM sqlite_master WHERE name=?", (name,)).fetchone()[0]
    page = conn.execute("PRAGMA page_size").fetchone()[0]
    conn.close()
    data = bytearray(db.read_bytes())
    data[(root - 1) * page:(root - 1) * page + 8] = b"\x00" * 8
    db.write_bytes(bytes(data))


class TestTheStartupCheck:
    def test_a_healthy_fresh_database_passes_and_keeps_nothing(self, full_db):
        path, factory, _ = full_db
        serving_check.check_the_first_request(factory, path)
        assert _rows(factory, User) == 0, "the fresh coder was made inside the rolled-back check"
        assert _rows(factory, SessionModel) == 0

    def test_a_healthy_database_with_a_coder_passes_and_keeps_no_session(self, full_db):
        path, factory, _ = full_db
        with factory() as s:
            s.add(User(username="Researcher", password_hash="-", is_admin=True))
            s.commit()
        serving_check.check_the_first_request(factory, path)
        assert _rows(factory, User) == 1
        assert _rows(factory, SessionModel) == 0

    def test_damage_where_the_session_is_written_is_refused_with_its_kind(self, full_db):
        """Planted for real: the sessions table's root page — the page the first
        request's insert reads (`create_session`, 2 of the 12 measured pages)."""
        path, factory, engine = full_db
        with factory() as s:
            s.add(User(username="Researcher", password_hash="-", is_admin=True))
            s.commit()
        engine.dispose()
        conn = sqlite3.connect(str(path))
        root = conn.execute("SELECT rootpage FROM sqlite_master WHERE name='sessions'").fetchone()[0]
        page = conn.execute("PRAGMA page_size").fetchone()[0]
        conn.close()
        data = bytearray(path.read_bytes())
        data[(root - 1) * page:(root - 1) * page + 8] = b"\x00" * 8
        path.write_bytes(bytes(data))

        with pytest.raises(DatabaseUnreadableError) as exc:
            serving_check.check_the_first_request(factory, path)
        assert exc.value.fatal_kind == "database_damaged"

    def test_the_check_makes_the_requests_own_reads(self, monkeypatch, full_db):
        """The four functions the first screen's requests use — so the check cannot drift
        from them. Each is replaced by a spy that fails, and each must reach the refusal."""
        from app.routers import projects as projects_router

        path, factory, _ = full_db
        malformed = DatabaseError("x", {}, sqlite3.DatabaseError(UNREADABLE_DAMAGED))
        for module, name in [(serving_check, "default_user_query"),
                             (serving_check, "new_session_row"),
                             (serving_check, "session_by_id_query"),
                             (projects_router, "project_list_response")]:
            real = getattr(module, name)

            def boom(*a, **k):
                raise malformed

            monkeypatch.setattr(module, name, boom)
            with pytest.raises(DatabaseUnreadableError):
                serving_check.check_the_first_request(factory, path)
            monkeypatch.setattr(module, name, real)

    def test_the_requests_use_the_same_functions(self):
        """…and the requests still read through them (a source pin, both halves)."""
        auth_src = (BACKEND / "app" / "auth.py").read_text(encoding="utf-8")
        assert "user = default_user_query(db).first()" in auth_src
        assert "session = new_session_row(user_id)" in auth_src
        assert "session = session_by_id_query(db, session_id).first()" in auth_src
        projects_src = (BACKEND / "app" / "routers" / "projects.py").read_text(encoding="utf-8")
        start = projects_src.index("async def list_projects(")
        body = projects_src[start:projects_src.index("\ndef project_list_response(", start)]
        assert body.rstrip().endswith("return project_list_response(db, user)"), body

    def test_a_lock_is_not_a_refusal(self, monkeypatch, full_db):
        """…and the file is not asked: the integrity check would meet the same lock and
        answer "database is locked", which reads as a problem."""
        from app.services import backup as backup_service

        path, factory, _ = full_db
        asked = []
        monkeypatch.setattr(backup_service, "check_snapshot", lambda p: asked.append(p) or "locked")
        monkeypatch.setattr(serving_check, "default_user_query", lambda db: (_ for _ in ()).throw(
            OperationalError("x", {}, sqlite3.OperationalError(UNREADABLE_LOCKED))))
        serving_check.check_the_first_request(factory, path)  # no raise: the start goes on
        assert asked == []

    def test_a_memory_error_on_a_damaged_file_is_damage(self, monkeypatch, plain):
        """SQLCipher keeps a failed page check as the connection's error, reported as
        `MemoryError` (measured on 4 of the 12 pages). The FILE is asked."""
        _break_table(plain.db, "filler")
        assert check_snapshot(plain.db) is not None
        engine = create_engine(f"sqlite:///{plain.db}")
        factory = sessionmaker(bind=engine)
        monkeypatch.setattr(serving_check, "_first_requests", lambda db: (_ for _ in ()).throw(MemoryError()))
        with pytest.raises(DatabaseUnreadableError) as exc:
            serving_check.check_the_first_request(factory, plain.db)
        assert exc.value.fatal_kind == "database_damaged"
        engine.dispose()

    def test_a_memory_error_on_a_healthy_file_lets_the_start_go_on(self, monkeypatch, plain):
        engine = create_engine(f"sqlite:///{plain.db}")
        factory = sessionmaker(bind=engine)
        monkeypatch.setattr(serving_check, "_first_requests", lambda db: (_ for _ in ()).throw(MemoryError()))
        serving_check.check_the_first_request(factory, plain.db)
        engine.dispose()

    def test_any_other_exception_keeps_its_own_framing(self, monkeypatch, full_db):
        path, factory, _ = full_db
        monkeypatch.setattr(serving_check, "_first_requests", lambda db: (_ for _ in ()).throw(ValueError("a bug")))
        with pytest.raises(ValueError, match="a bug"):
            serving_check.check_the_first_request(factory, path)

    def test_the_connection_that_met_the_failure_is_discarded(self, monkeypatch, full_db):
        path, factory, _ = full_db
        calls = []

        class Spy:
            def __init__(self):
                self.inner = factory()

            def __getattr__(self, name):
                return getattr(self.inner, name)

            def invalidate(self):
                calls.append("invalidate")
                self.inner.invalidate()

        monkeypatch.setattr(serving_check, "_first_requests", lambda db: (_ for _ in ()).throw(
            OperationalError("x", {}, sqlite3.OperationalError(UNREADABLE_LOCKED))))
        serving_check.check_the_first_request(Spy, path)
        assert calls == ["invalidate"]

    def test_the_lifespan_runs_it_and_reports_its_refusal_with_the_kind(self, monkeypatch, capsys):
        """Entered at the mouth (#747): the lifespan reaches the check, and its refusal
        reaches stderr marked, with the kind, and propagates."""
        import asyncio

        import app.main as app_main

        def refused(session_factory, db_path):
            raise unreadable_at_startup(Path("/u/live.db"), UNREADABLE_DAMAGED)

        monkeypatch.setattr(app_main, "run_migrations", lambda: None)
        monkeypatch.setattr(serving_check, "check_the_first_request", refused)

        async def drive():
            async with app_main.lifespan(app_main.app):
                pass  # pragma: no cover

        with pytest.raises(DatabaseUnreadableError):
            asyncio.run(drive())
        err = capsys.readouterr().err
        assert f"{MM_FATAL_PREFIX}The Mixed Measures database is damaged" in err
        assert f"{MM_FATAL_KIND_PREFIX}database_damaged" in err


# ── which backup ─────────────────────────────────────────────────────────────


@pytest.fixture
def folder(plain):
    """`plain`'s install, with one good Automatic backup to copy under other names."""
    info = create_backup(plain.db, plain.docs, plain.media, plain.backups, "auto", False)
    plain.good = plain.backups / info.filename
    plain.taken = []
    return plain


def _as(site, name: str, *, broken: bool = False) -> Path:
    """A backup named `name` — the good archive, or garbage."""
    path = site.backups / name
    if broken:
        path.write_bytes(b"not a zip")
    else:
        shutil.copyfile(site.good, path)
    return path


def _only(site, *names):
    for p in list(site.backups.iterdir()):
        if p.name not in names and p.suffix == ".mmbackup":
            p.rename(site.tmp / f"set-aside-{p.name}")


class TestWhichBackup:
    def test_the_types_this_door_restores(self):
        assert STARTUP_RESTORE_TYPES == ("auto", "shutdown", "manual")

    def test_the_newest_restorable_backup_is_chosen(self, folder):
        _as(folder, "auto_20261201_100000.mmbackup")
        _as(folder, "manual_20261202_100000.mmbackup")
        _as(folder, "shutdown_20261203_100000.mmbackup")
        _only(folder, "auto_20261201_100000.mmbackup", "manual_20261202_100000.mmbackup",
              "shutdown_20261203_100000.mmbackup")
        found = find_restore_candidate(folder.backups, folder.media)
        assert found["result"] == "found"
        assert found["backup"]["filename"] == "shutdown_20261203_100000.mmbackup"
        assert found["backup"]["backup_type"] == "shutdown"
        assert found["projects"] == ["Alpha"]
        assert found["skipped"] == [] and found["withdrawal_after"] is None

    @pytest.mark.parametrize("never", ["pre_restore", "pre_withdrawal"])
    def test_a_newer_before_a_restore_or_withdrawal_backup_is_never_chosen(self, folder, never):
        _as(folder, "auto_20261201_100000.mmbackup")
        _as(folder, f"{never}_20261205_100000.mmbackup")
        _only(folder, "auto_20261201_100000.mmbackup", f"{never}_20261205_100000.mmbackup")
        found = find_restore_candidate(folder.backups, folder.media)
        assert found["backup"]["filename"] == "auto_20261201_100000.mmbackup"

    def test_a_newer_backup_that_will_not_preview_is_skipped_and_said(self, folder):
        _as(folder, "auto_20261201_100000.mmbackup")
        _as(folder, "shutdown_20261204_100000.mmbackup", broken=True)
        _only(folder, "auto_20261201_100000.mmbackup", "shutdown_20261204_100000.mmbackup")
        found = find_restore_candidate(folder.backups, folder.media)
        assert found["backup"]["filename"] == "auto_20261201_100000.mmbackup"
        assert [s["filename"] for s in found["skipped"]] == ["shutdown_20261204_100000.mmbackup"]
        assert found["skipped"][0]["reason"] == "it is not a valid ZIP file"

    def test_a_withdrawal_after_the_chosen_backup_is_said(self, folder):
        _as(folder, "auto_20261201_100000.mmbackup")
        _as(folder, "pre_withdrawal_20261202_090000.mmbackup")
        _only(folder, "auto_20261201_100000.mmbackup", "pre_withdrawal_20261202_090000.mmbackup")
        found = find_restore_candidate(folder.backups, folder.media)
        assert found["withdrawal_after"] == "2026-12-02T09:00:00+00:00"

    def test_a_withdrawal_before_the_chosen_backup_is_not(self, folder):
        _as(folder, "auto_20261203_100000.mmbackup")
        _as(folder, "pre_withdrawal_20261202_090000.mmbackup")
        _only(folder, "auto_20261203_100000.mmbackup", "pre_withdrawal_20261202_090000.mmbackup")
        found = find_restore_candidate(folder.backups, folder.media)
        assert found["withdrawal_after"] is None

    def test_a_stamp_later_than_now_comes_after_every_believable_one(self, folder):
        _as(folder, "auto_20261201_100000.mmbackup")
        _as(folder, "manual_20991231_000000.mmbackup")
        _only(folder, "auto_20261201_100000.mmbackup", "manual_20991231_000000.mmbackup")
        found = find_restore_candidate(folder.backups, folder.media)
        assert found["backup"]["filename"] == "auto_20261201_100000.mmbackup"

    def test_no_backup_of_these_types_is_no_backups(self, folder):
        _as(folder, "pre_restore_20261205_100000.mmbackup")
        _only(folder, "pre_restore_20261205_100000.mmbackup")
        assert find_restore_candidate(folder.backups, folder.media) == {
            "result": "none", "reason": "no_backups", "skipped": [],
        }

    def test_only_unusable_ones_is_none_usable_with_each_reason(self, folder):
        _as(folder, "auto_20261205_100000.mmbackup", broken=True)
        _only(folder, "auto_20261205_100000.mmbackup")
        found = find_restore_candidate(folder.backups, folder.media)
        assert found["result"] == "none" and found["reason"] == "none_usable"
        assert found["skipped"][0]["reason"] == "it is not a valid ZIP file"


# ── the restore ──────────────────────────────────────────────────────────────


def _restore(site, filename, factory=None):
    return run_startup_restore(
        filename, db_path=site.db, docs_dir=site.docs, media_dir=site.media,
        backup_dir=site.backups, session_factory=factory or (lambda: (_ for _ in ()).throw(RuntimeError("no record"))),
    )


class TestTheRestore:
    def test_a_damaged_encrypted_database_is_restored_and_kept(self, encrypted):
        good = create_backup(encrypted.db, encrypted.docs, encrypted.media, encrypted.backups, "auto", False)
        encrypted.db.write_bytes(_damage_page(encrypted.db.read_bytes(), 3))
        answer = _restore(encrypted, good.filename)
        assert answer["result"] == "restored", answer
        assert answer["pre_restore_database_damaged"] is True
        assert answer["pre_restore_database_unopened"] is False
        assert check_snapshot(encrypted.db) is None, "the restored database reads"
        with pytest.raises(BackupDamaged) as exc:
            validate_backup(encrypted.backups / answer["pre_restore_backup"], expansion_limit=None)
        assert str(exc.value) == KEPT_DAMAGED_DATABASE_PREVIEW

    def test_another_installations_database_is_kept_and_not_called_damaged(self, encrypted, monkeypatch):
        """Decision 4: SQLite's "file is not a database" — the kept backup says it could
        not be read: damaged, or made by another installation."""
        good = create_backup(encrypted.db, encrypted.docs, encrypted.media, encrypted.backups, "auto", False)
        theirs = encrypted.tmp / "theirs.db"
        monkeypatch.setenv("MM_ENCRYPTION_KEY", "ef" * 32)
        conn = database.open_raw_connection(theirs)
        _build(conn)
        conn.commit()
        conn.close()
        monkeypatch.setenv("MM_ENCRYPTION_KEY", KEY)
        _drop_sides(encrypted.db)
        shutil.copyfile(theirs, encrypted.db)
        assert "file is not a database" in (check_snapshot(encrypted.db) or "")

        answer = _restore(encrypted, good.filename)
        assert answer["result"] == "restored", answer
        assert answer["pre_restore_database_unopened"] is True
        kept = encrypted.backups / answer["pre_restore_backup"]
        assert _manifest(kept)["database_unopened"] is True
        with zipfile.ZipFile(kept) as zf:
            assert zf.read("database.db") == theirs.read_bytes(), "kept byte for byte"
        with pytest.raises(BackupDamaged) as exc:
            validate_backup(kept, expansion_limit=None)
        assert str(exc.value) == KEPT_UNOPENED_DATABASE_PREVIEW
        assert exc.value.reason == KEPT_UNOPENED_DATABASE_REASON

    def test_the_restored_database_records_where_it_came_from(self, plain):
        conn = sqlite3.connect(str(plain.db))
        conn.execute("DROP TABLE IF EXISTS audit_entries")
        conn.commit()
        conn.close()
        engine = create_engine(f"sqlite:///{plain.db}")
        AuditEntry.__table__.create(engine)
        engine.dispose()
        good = create_backup(plain.db, plain.docs, plain.media, plain.backups, "auto", False)

        engine = create_engine(f"sqlite:///{plain.db}")
        answer = _restore(plain, good.filename, sessionmaker(bind=engine))
        assert answer["result"] == "restored"
        with sessionmaker(bind=engine)() as s:
            entries = s.query(AuditEntry).filter(AuditEntry.action == "restore_completed").all()
        engine.dispose()
        assert len(entries) == 1
        details = json.loads(entries[0].details)
        assert details["source"] == STARTUP_RESTORE_SOURCE
        assert details["filename"] == good.filename
        assert details["restore_started_recorded"] is False, "this door writes no start into a file that will not open"
        assert entries[0].user_id is None

    def test_a_record_that_cannot_be_written_never_undoes_the_answer(self, plain):
        good = create_backup(plain.db, plain.docs, plain.media, plain.backups, "auto", False)
        assert _restore(plain, good.filename)["result"] == "restored"

    @pytest.mark.parametrize("name", ["auto_20991231_000000.mmbackup", "../x.mmbackup", "notes.txt"])
    def test_a_backup_that_is_not_there_is_not_started(self, plain, name):
        answer = _restore(plain, name)
        assert answer["result"] == "not_started"
        assert answer["message"].endswith("Nothing was changed.")

    def test_a_before_a_restore_backup_is_refused_here(self, plain):
        good = create_backup(plain.db, plain.docs, plain.media, plain.backups, "pre_restore", False)
        before = plain.db.read_bytes()
        answer = _restore(plain, good.filename)
        assert answer["result"] == "not_started"
        assert "only an Automatic, On quit or Downloaded backup" in answer["message"]
        assert plain.db.read_bytes() == before

    def test_a_backup_broken_since_it_was_found_is_not_started_in_the_restores_words(self, plain):
        good = create_backup(plain.db, plain.docs, plain.media, plain.backups, "auto", False)
        (plain.backups / good.filename).write_bytes(b"not a zip")
        before = plain.db.read_bytes()
        answer = _restore(plain, good.filename)
        assert answer["result"] == "not_started"
        assert "Nothing was changed" in answer["message"]
        assert plain.db.read_bytes() == before


class TestTheKeptBackupsWords:
    def test_a_database_that_could_not_be_opened_is_not_called_damaged(self, plain):
        info = create_backup(
            plain.db, plain.docs, plain.media, plain.backups, "pre_restore", False,
            damaged_database=f"DatabaseError: {UNREADABLE_NOT_A_DATABASE}",
        )
        archive = plain.backups / info.filename
        assert _manifest(archive)["database_unopened"] is True
        with pytest.raises(BackupDamaged) as exc:
            validate_backup(archive, expansion_limit=None)
        assert str(exc.value) == KEPT_UNOPENED_DATABASE_PREVIEW

    def test_a_damaged_one_keeps_its_own_words(self, plain):
        info = create_backup(
            plain.db, plain.docs, plain.media, plain.backups, "pre_restore", False,
            damaged_database=f"DatabaseError: {UNREADABLE_DAMAGED}",
        )
        archive = plain.backups / info.filename
        assert _manifest(archive)["database_unopened"] is False
        with pytest.raises(BackupDamaged) as exc:
            validate_backup(archive, expansion_limit=None)
        assert str(exc.value) == KEPT_DAMAGED_DATABASE_PREVIEW


# ── the frozen entry, at the mouth (#747) ──────────────────────────────────────


def _run(site, step, backup=None):
    env = {k: v for k, v in os.environ.items() if not k.upper().startswith("MM_")}
    env.update(
        MM_STARTUP_RESTORE=step,
        MM_DATABASE_PATH=str(site.db),
        MM_DATA_DIR=str(site.media.parent),
        MM_BACKUP_DIR=str(site.backups),
        MM_PORT="8089",
    )
    if backup is not None:
        env["MM_STARTUP_RESTORE_BACKUP"] = backup
    return subprocess.run([sys.executable, "run_server.py"], cwd=BACKEND, env=env,
                          capture_output=True, timeout=180)


def _answers(stdout: bytes):
    return [json.loads(line[len(STARTUP_RESTORE_PREFIX):])
            for line in stdout.decode("ascii").splitlines() if line.startswith(STARTUP_RESTORE_PREFIX)]


class TestTheFrozenEntry:
    def test_find_then_run_each_print_one_ascii_line_and_start_no_server(self, plain):
        conn = sqlite3.connect(str(plain.db))
        conn.execute("UPDATE projects SET name = 'Études — 李明'")  # non-ASCII rides as \\u escapes
        conn.commit()
        conn.close()
        create_backup(plain.db, plain.docs, plain.media, plain.backups, "auto", False)

        found = _run(plain, "find")
        assert found.returncode == 0, found.stderr.decode("utf-8", "replace")[-2000:]
        found.stdout.decode("ascii")  # raises unless ASCII (#873)
        [answer] = _answers(found.stdout)
        assert answer["result"] == "found"
        assert answer["projects"] == ["Études — 李明"]
        for stream in (found.stdout, found.stderr):
            assert b"MM-FATAL" not in stream and b"MM-PHASE" not in stream, "no lifespan ran"

        ran = _run(plain, "run", answer["backup"]["filename"])
        assert ran.returncode == 0, ran.stderr.decode("utf-8", "replace")[-2000:]
        [result] = _answers(ran.stdout)
        assert result["result"] == "restored"
        assert (plain.backups / result["pre_restore_backup"]).exists()

    def test_an_unknown_step_prints_no_answer(self, plain):
        r = _run(plain, "guess")
        assert r.returncode == 2
        assert _answers(r.stdout) == []


# ── the constants the shell mirrors ─────────────────────────────────────────────


class TestCrossLanguageContract:
    """`electron/fatal-error.js` and `electron/backend-process.js` hold the shell's copies,
    like the fatal and phase prefixes (`test_startup_fatal.py`, `test_startup_phase.py`)."""

    # Each file named in full: `ci-areas.py check` reads a folder joined with a variable as a
    # read of the whole folder, which the backend area's `electron/*.js` does not cover.
    FATAL_ERROR_JS = REPO / "electron" / "fatal-error.js"
    BACKEND_PROCESS_JS = REPO / "electron" / "backend-process.js"

    def _list(self, src, const):
        found = re.search(rf"^const {const} = \[([^\]]*)\]", src, re.M)
        assert found, const
        return tuple(re.findall(r"'([^']*)'", found.group(1)))

    def test_the_kind_line(self):
        src = self.FATAL_ERROR_JS.read_text(encoding="utf-8")
        found = re.search(r"^const MM_FATAL_KIND_PREFIX = '([^']*)'", src, re.M)
        assert found and found.group(1) == MM_FATAL_KIND_PREFIX
        assert self._list(src, "FATAL_KINDS") == FATAL_KINDS

    def test_the_restore_line(self):
        src = self.BACKEND_PROCESS_JS.read_text(encoding="utf-8")
        found = re.search(r"^const STARTUP_RESTORE_PREFIX = '([^']*)'", src, re.M)
        assert found and found.group(1) == STARTUP_RESTORE_PREFIX
        assert self._list(src, "STARTUP_RESTORE_RESULTS") == STARTUP_RESTORE_RESULTS
