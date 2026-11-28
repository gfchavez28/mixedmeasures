"""A backup is checked when it is made, and a failed check costs no good backup (#1738).

`create_backup` used to put its copy of the database into the archive unchecked, so a
database damaged outside SQLite's guarantees (a disk fault) was copied faithfully into
every automatic backup, and five of them — about 20 hours of use — replaced the last
good one. The restore side has always refused such an archive, so the researcher found
out only when every backup was refused. Decided 2026-11-21 (the developer): refuse the
backup, keep the older ones, and say so.

What is pinned here, and why each is here:

- **Every backup type is on one side**, derived from `VALID_BACKUP_TYPES`, and the one
  unchecked type is `pre_restore` — a restore is the way out, so its undo point is
  taken whatever the live file holds.
- **A damaged database writes no archive and rotates nothing out**, through the real
  automatic and on-quit doors, with a FULL rotation already on disk (so the old code
  would have deleted the oldest), and leaves the folder's record behind.
- **The record reaches the status**, an unreadable one still counts, no list counts it
  and the staging sweep leaves it; a backup that passes, or a restore, clears it.
- **The pre-restore backup and the restore itself still work on a damaged database.**
- **An encrypted install is refused too, and its page HMACs are checked.**
- **Every door says it in its own words** and ends on the way back.

The damage is planted, not mocked: a WAL-mode database like the app's, checkpointed and
closed, with one b-tree page overwritten. Each fixture asserts its damage is visible to
SQLite before it is used — a fixture SQLite reads as healthy would pass every refusal
test by refusing nothing.
"""

import os
os.environ["MM_DATABASE_PATH"] = ":memory:"

import asyncio
import json
import sqlite3
import time
from pathlib import Path
from types import SimpleNamespace

import pytest
from fastapi import HTTPException

from app import config, database
from app import main as app_main
from app.models.participant import Participant
from app.models.project import Project
from app.models.user import User
from app.routers import backup as backup_router
from app.routers import participants as participants_router
from app.services import backup as backup_service
from app.config import get_backup_dir
from app.services.backup import (
    BACKUP_CHECK_FAILURE_NAME,
    CHECKED_BACKUP_TYPES,
    UNCHECKED_BACKUP_TYPES,
    VALID_BACKUP_TYPES,
    DatabaseDamagedError,
    backup_files,
    check_snapshot,
    create_backup,
    damaged_database_way_back,
    get_backup_status,
    is_staging_name,
    read_check_failure,
    restore_from_backup,
    sweep_abandoned_staging,
)
from tests.backup_support import stamp_revision

KEY = "ab" * 32


def _build(conn) -> None:
    """The app's shape where a backup reads it, plus enough rows for several pages."""
    conn.execute("CREATE TABLE projects (id INTEGER PRIMARY KEY, name TEXT)")
    for t in ("conversations", "datasets", "documents", "observations"):
        conn.execute(f"CREATE TABLE {t} (id INTEGER PRIMARY KEY, project_id INTEGER)")
    conn.execute("CREATE TABLE filler (id INTEGER PRIMARY KEY, body TEXT)")
    conn.execute("CREATE INDEX ix_filler_body ON filler(body)")
    conn.execute("INSERT INTO projects (name) VALUES ('Alpha')")
    conn.executemany(
        "INSERT INTO filler (body) VALUES (?)",
        [(f"row {i} " + "x" * 200,) for i in range(400)],
    )


def _healthy_db(path: Path) -> Path:
    conn = sqlite3.connect(str(path))
    conn.execute("PRAGMA journal_mode=WAL")
    _build(conn)
    stamp_revision(conn)  # a restore refuses a database that records no revision (#1026)
    conn.commit()
    conn.execute("PRAGMA wal_checkpoint(TRUNCATE)")
    conn.close()
    return path


def _damage_last_page(path: Path) -> None:
    """Overwrite the cell area of the file's last page — a b-tree page here."""
    page_size, pages = 4096, path.stat().st_size // 4096
    with open(path, "r+b") as f:
        f.seek((pages - 1) * page_size + 8)
        f.write(b"\xff" * 64)


def _sqlite_sees_damage(path: Path, connect=sqlite3.connect) -> bool:
    conn = connect(str(path))
    try:
        return conn.execute("PRAGMA quick_check").fetchone()[0] != "ok"
    except Exception:  # noqa: BLE001 — "malformed" is raised as often as reported
        return True
    finally:
        conn.close()


@pytest.fixture
def site(tmp_path):
    db = _healthy_db(tmp_path / "live.db")
    docs = tmp_path / "documents"
    docs.mkdir()
    return SimpleNamespace(db=db, docs=docs, media=tmp_path / "media",
                           backups=tmp_path / "backups", tmp=tmp_path)


def _damage(site) -> None:
    _damage_last_page(site.db)
    assert _sqlite_sees_damage(site.db), "the planted damage must be visible to SQLite"


def _names(folder: Path) -> list[str]:
    return sorted(p.name for p in backup_files(folder))


def _take(site, backup_type: str, n: int) -> None:
    for _ in range(n):
        create_backup(site.db, site.docs, site.media, site.backups, backup_type, False)


# ── which types are checked ───────────────────────────────────────────────


def test_every_backup_type_is_checked_or_named_as_unchecked():
    assert CHECKED_BACKUP_TYPES | UNCHECKED_BACKUP_TYPES == VALID_BACKUP_TYPES
    assert not CHECKED_BACKUP_TYPES & UNCHECKED_BACKUP_TYPES
    # The way out of a damaged database must never be refused by the check.
    assert UNCHECKED_BACKUP_TYPES == {"pre_restore"}


# ── a damaged database writes nothing and rotates nothing out ─────────────


def test_a_damaged_database_writes_no_automatic_backup_and_keeps_all_five(site):
    """A FULL rotation is on disk, so the old code — write, then rotate — deleted the
    oldest good backup and added a damaged one. Through the real door."""
    _take(site, "auto", 5)
    before = _names(site.backups)
    assert len(before) == 5
    _damage(site)

    with pytest.raises(DatabaseDamagedError):
        app_main._run_auto_backup(site.db, site.docs, site.media, site.backups, 5)

    assert _names(site.backups) == before
    record = read_check_failure(site.backups)
    assert record is not None and record["backup_type"] == "auto"
    assert not list(site.backups.glob(".*.partial")), "staging must not be left behind"


def test_a_damaged_database_writes_no_shutdown_backup_and_keeps_both(site, monkeypatch):
    _take(site, "shutdown", 2)
    before = _names(site.backups)
    _damage(site)
    monkeypatch.setattr(app_main, "get_settings",
                        lambda: SimpleNamespace(mm_database_path=str(site.db)))
    monkeypatch.setattr(app_main, "get_documents_dir", lambda: site.docs)
    monkeypatch.setattr(app_main, "get_media_dir", lambda: site.media)
    monkeypatch.setattr(app_main, "get_backup_dir", lambda: site.backups)

    app_main._shutdown_backup()  # logs; never raises at quit

    assert _names(site.backups) == before
    assert read_check_failure(site.backups)["backup_type"] == "shutdown"


def test_a_refused_automatic_turn_waits_the_full_interval(site, monkeypatch):
    """Damage does not clear by waiting, and each check reads the whole database — so
    not the five-minute retry a busy database gets."""
    def damaged(*_a, **_k):
        raise DatabaseDamagedError("Tree 3 page 52 cell 0: Offset 65535 out of range")
    monkeypatch.setattr(app_main, "_run_auto_backup", damaged)
    settings = SimpleNamespace(
        mm_database_path=str(site.db), auto_backup_interval_hours=4, auto_backup_max_count=5,
    )
    assert asyncio.run(app_main._auto_backup_turn(settings)) == 4 * 3600


# ── the record ────────────────────────────────────────────────────────────


def test_index_damage_the_cheaper_check_passes_is_refused(site):
    """The restore runs `integrity_check`; the first build checked with `quick_check`,
    which passes an index that has lost a row — so that backup was written, rotated
    out a good one, and was then refused by its own preview (the 2026-11-21 review's
    probe). The fixture is checked to be exactly that case: `quick_check` says ok."""
    data = bytearray(site.db.read_bytes())
    needle = b"row 17 " + b"x" * 200
    pos = 0
    while (pos := data.find(needle, pos)) >= 0:
        page = pos // 4096
        if data[page * 4096 + (100 if page == 0 else 0)] == 0x0A:  # an index leaf
            data[pos + len(needle) - 1] = ord("y")
            break
        pos += 1
    else:
        pytest.fail("the index cell to damage was not found")
    site.db.write_bytes(bytes(data))
    conn = sqlite3.connect(str(site.db))
    assert conn.execute("PRAGMA quick_check").fetchone()[0] == "ok"
    assert conn.execute("PRAGMA integrity_check").fetchone()[0] != "ok"
    conn.close()

    with pytest.raises(DatabaseDamagedError) as exc:
        create_backup(site.db, site.docs, site.media, site.backups, "auto", False)
    assert "missing from index" in exc.value.detail
    assert _names(site.backups) == []


def test_a_copy_that_fails_for_another_reason_keeps_its_own_error(site, monkeypatch):
    """A failed copy is asked about the live file, and only damage the check finds is
    a refusal — a full disk on a healthy database stays a full disk."""
    def full_disk(*_a, **_k):
        raise OSError(28, "No space left on device")
    monkeypatch.setattr(backup_service, "snapshot_database_file", full_disk)
    with pytest.raises(OSError, match="No space left"):
        create_backup(site.db, site.docs, site.media, site.backups, "auto", False)
    assert read_check_failure(site.backups) is None


def test_a_check_that_raises_is_a_refusal_not_a_pass(site):
    """Damage to the schema page makes SQLite RAISE `database disk image is
    malformed` rather than list problems; the copy itself still succeeds. Without
    this fixture only the encrypted test reached the error arm, and it skips where
    the SQLCipher driver is absent — a skip reports green."""
    with open(site.db, "r+b") as f:
        f.seek(4096 - 600)
        f.write(b"\xff" * 600)
    conn = sqlite3.connect(str(site.db))
    with pytest.raises(sqlite3.DatabaseError):
        conn.execute("PRAGMA quick_check").fetchall()
    conn.close()

    with pytest.raises(DatabaseDamagedError) as exc:
        create_backup(site.db, site.docs, site.media, site.backups, "auto", False)
    assert "malformed" in exc.value.detail
    assert _names(site.backups) == []


def test_the_status_carries_the_failure_until_a_backup_passes(site):
    _take(site, "auto", 1)
    healthy = site.tmp / "healthy.db"
    healthy.write_bytes(site.db.read_bytes())
    _damage(site)
    with pytest.raises(DatabaseDamagedError):
        create_backup(site.db, site.docs, site.media, site.backups, "auto", False)

    failure = get_backup_status(site.backups, 4, 5).last_check_failure
    assert failure is not None and failure.backup_type == "auto"
    assert failure.failed_at is not None and failure.failed_at.tzinfo is not None

    # A failure recorded in the SAME second as a passing backup is kept on purpose
    # (which came first cannot be told — see the next test), so the passing backup
    # here answers one recorded a minute before it.
    from datetime import timedelta
    _plant_record(site.backups, (failure.failed_at - timedelta(minutes=1)).isoformat())
    create_backup(healthy, site.docs, site.media, site.backups, "manual", False)
    assert get_backup_status(site.backups, 4, 5).last_check_failure is None


def _plant_record(folder: Path, failed_at) -> None:
    folder.mkdir(exist_ok=True)
    (folder / BACKUP_CHECK_FAILURE_NAME).write_text(json.dumps({
        "failed_at": failed_at, "backup_type": "auto", "detail": "planted",
    }), encoding="utf-8")


def test_a_passing_backup_leaves_a_failure_recorded_after_its_copy(site):
    """A download with video zips for tens of seconds after its own check; a refusal
    recorded meanwhile checked a LATER state, so the passing backup must not erase it
    (the 2026-11-21 review). Planted ahead of this backup's taken time."""
    from datetime import datetime, timedelta, timezone
    later = (datetime.now(timezone.utc) + timedelta(minutes=10)).isoformat()
    _plant_record(site.backups, later)
    create_backup(site.db, site.docs, site.media, site.backups, "manual", False)
    assert read_check_failure(site.backups) is not None


def test_a_passing_backup_clears_an_unreadable_record(site):
    """With no time to compare, kept it could never be answered and would warn forever."""
    site.backups.mkdir()
    (site.backups / BACKUP_CHECK_FAILURE_NAME).write_text("{torn", encoding="utf-8")
    create_backup(site.db, site.docs, site.media, site.backups, "auto", False)
    assert read_check_failure(site.backups) is None


def test_the_way_back_names_a_backup_only_where_one_exists(site):
    assert damaged_database_way_back(site.backups) == "There is no earlier backup to restore it from."
    site.backups.mkdir()
    assert damaged_database_way_back(site.backups) == "There is no earlier backup to restore it from."
    _take(site, "auto", 1)
    assert damaged_database_way_back(site.backups).startswith("Your earlier backups are kept.")


def test_a_refusal_with_no_backups_at_all_is_still_said(site):
    _damage(site)
    with pytest.raises(DatabaseDamagedError):
        create_backup(site.db, site.docs, site.media, site.backups, "auto", False)
    status = get_backup_status(site.backups, 4, 5)
    assert status.backup_count == 0
    assert status.last_check_failure is not None


def test_an_unreadable_record_still_counts_as_a_failure(site):
    site.backups.mkdir()
    (site.backups / BACKUP_CHECK_FAILURE_NAME).write_text("{not json", encoding="utf-8")
    failure = get_backup_status(site.backups, 4, 5).last_check_failure
    assert failure is not None
    assert failure.failed_at is None and failure.backup_type is None


def test_the_record_is_no_backup_and_no_staging(site):
    _damage(site)
    with pytest.raises(DatabaseDamagedError):
        create_backup(site.db, site.docs, site.media, site.backups, "auto", False)
    record = site.backups / BACKUP_CHECK_FAILURE_NAME
    assert record.exists()
    assert record.name not in _names(site.backups)
    assert not is_staging_name(record.name)
    old = time.time() - 7 * 24 * 3600
    os.utime(record, (old, old))
    sweep_abandoned_staging(site.backups)
    assert record.exists(), "the staging sweep must leave the record"


# ── the way out is never blocked ──────────────────────────────────────────


def test_a_damaged_database_still_gets_its_before_a_restore_backup(site):
    _damage(site)
    info = create_backup(site.db, site.docs, site.media, site.backups, "pre_restore")
    assert (site.backups / info.filename).exists()
    assert read_check_failure(site.backups) is None


def test_a_damaged_database_restores_and_the_record_clears(site):
    good = site.backups / create_backup(
        site.db, site.docs, site.media, site.backups, "manual", False
    ).filename
    _damage(site)
    with pytest.raises(DatabaseDamagedError):
        create_backup(site.db, site.docs, site.media, site.backups, "auto", False)
    assert read_check_failure(site.backups) is not None

    restore_from_backup(good, site.db, site.docs, site.media, site.backups)

    assert not _sqlite_sees_damage(site.db)
    assert read_check_failure(site.backups) is None


# ── an encrypted install ──────────────────────────────────────────────────


@pytest.fixture
def encrypted(tmp_path, monkeypatch):
    pytest.importorskip("sqlcipher3", reason="sqlcipher3 driver not installed")
    db = tmp_path / "enc.db"
    monkeypatch.setenv("MM_ENCRYPTION_KEY", KEY)
    monkeypatch.setattr(database, "settings", config.Settings(
        mm_database_path=str(db), mm_encryption_enabled=True,
    ))
    conn = database.open_raw_connection(db)
    conn.execute("PRAGMA journal_mode=WAL")
    _build(conn)
    conn.commit()
    conn.execute("PRAGMA wal_checkpoint(TRUNCATE)")
    conn.close()
    assert not db.read_bytes().startswith(b"SQLite format 3\x00"), "must be encrypted"
    docs = tmp_path / "documents"
    docs.mkdir()
    return SimpleNamespace(db=db, docs=docs, media=tmp_path / "media",
                           backups=tmp_path / "backups", tmp=tmp_path)


def test_an_encrypted_database_with_a_damaged_page_is_refused(encrypted):
    _take(encrypted, "auto", 2)
    before = _names(encrypted.backups)
    _damage_last_page(encrypted.db)
    assert _sqlite_sees_damage(encrypted.db, database.open_raw_connection)

    with pytest.raises(DatabaseDamagedError):
        create_backup(encrypted.db, encrypted.docs, encrypted.media, encrypted.backups,
                      "auto", False)
    assert _names(encrypted.backups) == before


def test_every_damaged_page_of_an_encrypted_database_is_a_refusal(encrypted):
    """🔴 The shipping build is encrypted, and there a damaged page usually stops the
    COPY: the backup API raises `SQL logic error` on a page that fails its HMAC, before
    any check of the copy can run. The first build's test damaged only the LAST page —
    the one page of 47 that reached the check — and the 2026-11-21 review's sweep found
    the other 46 answered as a failed write (a full-disk sentence, no record). So: every
    page, each in a fresh copy of the healthy file, through the automatic door."""
    healthy = encrypted.db.read_bytes()
    pages = len(healthy) // 4096
    assert pages > 20, "the fixture must span many pages"
    misread = []
    for page in range(pages):
        damaged = bytearray(healthy)
        damaged[page * 4096 + 8: page * 4096 + 72] = b"\xff" * 64
        encrypted.db.write_bytes(bytes(damaged))
        try:
            app_main._run_auto_backup(encrypted.db, encrypted.docs, encrypted.media,
                                      encrypted.backups, 5)
            misread.append((page + 1, "written"))
        except DatabaseDamagedError:
            if read_check_failure(encrypted.backups) is None:
                misread.append((page + 1, "no record"))
        except Exception as e:  # noqa: BLE001 — the defect: any other answer
            misread.append((page + 1, f"{type(e).__name__}: {e}"))
        (encrypted.backups / BACKUP_CHECK_FAILURE_NAME).unlink(missing_ok=True)
    encrypted.db.write_bytes(healthy)
    assert misread == []
    assert _names(encrypted.backups) == [], "nothing may have been written"


def test_a_healthy_database_passes(site):
    assert check_snapshot(site.db) is None


def test_a_healthy_encrypted_database_passes(encrypted):
    assert check_snapshot(encrypted.db) is None


# ── every door says it ────────────────────────────────────────────────────


def _damaged(*_a, **_k):
    raise DatabaseDamagedError("Tree 3 page 52 cell 0: Offset 65535 out of range")


def _says_the_way_back(detail: str, backup_dir: Path) -> None:
    assert "failed its integrity check" in detail
    assert detail.endswith(damaged_database_way_back(backup_dir))
    assert "Tree 3" not in detail, "SQLite's own words go to the log, not the screen"
    assert "try again" not in detail, "a retry fails the same way"


def _folder_with_a_backup(tmp_path: Path) -> Path:
    """The door's own folder holds one backup, so the right answer is "kept" — a door
    asking about any other folder (the suite's, empty) would say there is none."""
    (tmp_path / "auto_20260101_000000.mmbackup").write_bytes(b"PK")
    return tmp_path


def test_backup_now_is_refused_and_says_the_way_back(db_session, tmp_path, monkeypatch):
    folder = _folder_with_a_backup(tmp_path)
    monkeypatch.setattr(backup_router, "create_backup", _damaged)
    monkeypatch.setattr(backup_router, "_get_paths",
                        lambda: (tmp_path / "x.db", tmp_path, tmp_path, folder))
    with pytest.raises(HTTPException) as exc:
        asyncio.run(backup_router.backup_now(user=db_session.get(User, 1), db=db_session))
    assert exc.value.status_code == 409
    _says_the_way_back(exc.value.detail, folder)
    assert "Your earlier backups are kept." in exc.value.detail
    assert "No older backup was replaced." in exc.value.detail


def test_download_backup_is_refused_and_says_the_way_back(db_session, tmp_path, monkeypatch):
    folder = _folder_with_a_backup(tmp_path)
    monkeypatch.setattr(backup_router, "create_backup", _damaged)
    monkeypatch.setattr(backup_router, "_get_paths",
                        lambda: (tmp_path / "x.db", tmp_path, tmp_path, folder))
    with pytest.raises(HTTPException) as exc:
        backup_router.backup_create(user=db_session.get(User, 1), db=db_session)
    assert exc.value.status_code == 409
    _says_the_way_back(exc.value.detail, folder)
    assert "Your earlier backups are kept." in exc.value.detail
    assert "Nothing was downloaded" in exc.value.detail


def test_a_damaged_database_refuses_a_withdrawal_and_changes_nothing(db_session, monkeypatch):
    project = Project(user_id=1, name="Study")
    db_session.add(project)
    db_session.flush()
    person = Participant(project_id=project.id, identifier="B-03")
    db_session.add(person)
    db_session.flush()
    monkeypatch.setattr(participants_router, "create_backup", _damaged)

    with pytest.raises(HTTPException) as exc:
        participants_router.withdraw_participant(
            project.id, person.id, user=db_session.get(User, 1), db=db_session,
        )
    assert exc.value.status_code == 409
    _says_the_way_back(exc.value.detail, get_backup_dir())
    assert "Nothing was changed." in exc.value.detail
    assert "disk space" not in exc.value.detail
    assert db_session.get(Participant, person.id) is not None


def test_the_record_holds_what_the_log_needs(site):
    _damage(site)
    with pytest.raises(DatabaseDamagedError) as exc:
        create_backup(site.db, site.docs, site.media, site.backups, "shutdown", False)
    raw = json.loads((site.backups / BACKUP_CHECK_FAILURE_NAME).read_text(encoding="utf-8"))
    assert raw["backup_type"] == "shutdown"
    assert raw["detail"] == exc.value.detail and raw["detail"]
