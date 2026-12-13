"""A restore of a damaged database goes ahead, and keeps the damaged file (#1741).

On the shipping (encrypted) build a damaged page stops SQLite's backup API, so the
"Before a restore" copy could not be taken and the restore — the way out the app
itself names for a damaged database (#1738) — was refused with "Free some disk
space, then try again". MEASURED 2026-12-09 on a scratch encrypted install, through
the real restore door, one damaged page at a time: 172 of 199 pages refused that way,
5 reached the generic arm with SQL in the sentence (the `restore_started` write met
the damage), 21 broke every request (the session lookup — #1742's second half), and
the restore worked only on the last page. Decided by the developer (2026-12-09,
option (a)): keep the damaged file as the restore's backup, and go ahead.

What is pinned here:

- **Every damaged page of an encrypted database restores**, and the "Before a
  restore" backup holds the damaged file byte for byte — through `restore_from_backup`
  itself, over EVERY page (a test that damages one page proves one page: #1738).
- **That backup says what it is**, and the preview refuses it in its own words.
- **Only a restore's own backup may keep a damaged file**, and a full disk or any
  other failure is still a refusal — with the disk named only when it is the disk.
- **The kept file takes its `-wal` with it**, and a collection runs before it is read.
- **The router**: a damaged database that cannot record the restore's start is
  restored anyway, and the restored database's record says so; the response and a
  partway failure never call the damaged backup the way back.

The damage is planted, not mocked, and each fixture asserts SQLite can see it.
"""

import os
os.environ["MM_DATABASE_PATH"] = ":memory:"

import errno
import gc
import json
import sqlite3
import weakref
import zipfile
from pathlib import Path
from types import SimpleNamespace

import pytest
from fastapi import HTTPException
from sqlalchemy.exc import DatabaseError

from app import config, database
from app.routers import backup as backup_router
from app.schemas.backup import PreRestoreBackupInfo
from app.services import backup as backup_service
from app.services.backup import (
    KEPT_DAMAGED_DATABASE_PREVIEW,
    KEPT_DAMAGED_DATABASE_REASON,
    VALID_BACKUP_TYPES,
    BackupDamaged,
    RestoreError,
    RestoreNotStarted,
    check_snapshot,
    create_backup,
    restore_from_backup,
    validate_backup,
)
from tests.backup_support import stamp_revision

KEY = "cd" * 32
SIDES = ("-wal", "-shm", "-journal")


def _build(conn) -> None:
    """Enough of the app's shape for a backup to read, and enough rows for many pages."""
    conn.execute("CREATE TABLE projects (id INTEGER PRIMARY KEY, name TEXT)")
    for t in ("conversations", "datasets", "documents", "observations"):
        conn.execute(f"CREATE TABLE {t} (id INTEGER PRIMARY KEY, project_id INTEGER)")
    conn.execute("CREATE TABLE filler (id INTEGER PRIMARY KEY, body TEXT)")
    conn.execute("CREATE INDEX ix_filler_body ON filler(body)")
    conn.execute("INSERT INTO projects (name) VALUES ('Alpha')")
    conn.executemany(
        "INSERT INTO filler (body) VALUES (?)", [(f"row {i} " + "x" * 200,) for i in range(400)],
    )
    stamp_revision(conn)  # a restore refuses a database that records no revision (#1026)


def _drop_sides(db: Path) -> None:
    for side in SIDES:
        Path(f"{db}{side}").unlink(missing_ok=True)


def _site(tmp_path: Path, db: Path) -> SimpleNamespace:
    docs = tmp_path / "documents"
    (docs / "1").mkdir(parents=True)
    (docs / "1" / "notes.txt").write_text("a document the restore replaces")
    return SimpleNamespace(db=db, docs=docs, media=tmp_path / "media",
                           backups=tmp_path / "backups", tmp=tmp_path)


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
    _drop_sides(db)
    assert not db.read_bytes().startswith(b"SQLite format 3\x00"), "must be encrypted"
    return _site(tmp_path, db)


@pytest.fixture
def plain(tmp_path):
    db = tmp_path / "live.db"
    conn = sqlite3.connect(str(db))
    conn.execute("PRAGMA journal_mode=WAL")
    _build(conn)
    conn.commit()
    conn.execute("PRAGMA wal_checkpoint(TRUNCATE)")
    conn.close()
    return _site(tmp_path, db)


def _damage_page(healthy: bytes, page: int) -> bytes:
    damaged = bytearray(healthy)
    damaged[page * 4096 + 8: page * 4096 + 72] = b"\xff" * 64
    return bytes(damaged)


def _manifest(archive: Path) -> dict:
    with zipfile.ZipFile(archive) as zf:
        return json.loads(zf.read("manifest.json"))


# ── the restore, over every page ──────────────────────────────────────────


def test_every_damaged_page_of_an_encrypted_database_restores_and_is_kept(encrypted, monkeypatch):
    """🔴 The shipping build is encrypted; there a damaged page usually stops the COPY,
    so this walks every page, each in a fresh copy of the healthy file.

    Which arm kept the database is read from a spy on the file-keeping arm, never from
    the flag: since #1959 a copy that GOT THROUGH (the last page, here) is checked too,
    and is flagged when it carries the damage — a copy, not the file as it was."""
    good = encrypted.backups / create_backup(
        encrypted.db, encrypted.docs, encrypted.media, encrypted.backups, "manual", False,
    ).filename
    healthy = encrypted.db.read_bytes()
    pages = len(healthy) // 4096
    assert pages > 20, "the fixture must span many pages"
    kept_as_file = []
    real_keep = backup_service._copy_damaged_database_file
    monkeypatch.setattr(
        backup_service, "_copy_damaged_database_file",
        lambda *a, **k: (kept_as_file.append(True), real_keep(*a, **k)),
    )

    wrong, kept, copied = [], [], []
    for page in range(pages):
        _drop_sides(encrypted.db)
        damaged = _damage_page(healthy, page)
        encrypted.db.write_bytes(damaged)
        assert check_snapshot(encrypted.db) is not None, f"page {page + 1}: damage not visible"
        kept_as_file.clear()
        try:
            info = restore_from_backup(
                good, encrypted.db, encrypted.docs, encrypted.media, encrypted.backups,
            )
        except Exception as e:  # noqa: BLE001 — the defect: any refusal
            wrong.append((page + 1, f"{type(e).__name__}: {e}"))
        else:
            archive = encrypted.backups / info.filename
            manifest = _manifest(archive)
            with zipfile.ZipFile(archive) as zf:
                held = zf.read("database.db")
                carried_docs = [n for n in zf.namelist() if n.startswith("documents/")]
            if check_snapshot(encrypted.db) is not None:
                wrong.append((page + 1, "the restored database is not the backup's"))
            elif not carried_docs:
                wrong.append((page + 1, "the backup left the documents out"))
            elif kept_as_file:
                kept.append(page + 1)
                if held != damaged:
                    wrong.append((page + 1, "the kept file is not the damaged file as it was"))
                if manifest["database_damaged"] is not True or info.database_damaged is not True:
                    wrong.append((page + 1, "the kept file is not said to be damaged"))
            else:
                copied.append(page + 1)  # the copy got through, as on the last page
                # #1959: and is called the way back only when its own preview restores it.
                try:
                    validate_backup(archive, expansion_limit=None)
                    refused = False
                except BackupDamaged:
                    refused = True
                if info.database_damaged != refused or manifest["database_damaged"] != refused:
                    wrong.append((page + 1, f"a copy called damaged={info.database_damaged}, "
                                            f"its preview refused={refused}"))
        _drop_sides(encrypted.db)
        encrypted.db.write_bytes(healthy)

    assert wrong == []
    # Most pages stop the copy itself (172 of 199 on the measured install); the
    # population check keeps a fixture that no longer reaches the new arm from passing.
    assert len(kept) > pages // 2, (len(kept), len(copied))


def test_the_kept_backup_is_refused_by_the_preview_in_its_own_words(encrypted):
    good = encrypted.backups / create_backup(
        encrypted.db, encrypted.docs, encrypted.media, encrypted.backups, "manual", False,
    ).filename
    encrypted.db.write_bytes(_damage_page(encrypted.db.read_bytes(), 3))

    info = restore_from_backup(good, encrypted.db, encrypted.docs, encrypted.media, encrypted.backups)

    assert info.database_damaged is True
    with pytest.raises(BackupDamaged) as exc:
        validate_backup(encrypted.backups / info.filename, expansion_limit=None)
    assert str(exc.value) == KEPT_DAMAGED_DATABASE_PREVIEW
    assert exc.value.reason == KEPT_DAMAGED_DATABASE_REASON


def test_a_partway_failure_says_its_backup_holds_the_damaged_file(encrypted, monkeypatch):
    """After the swap the way back is normally the "Before a restore" backup — not when
    it holds the damaged file, so the failure must carry that to the router."""
    good = encrypted.backups / create_backup(
        encrypted.db, encrypted.docs, encrypted.media, encrypted.backups, "manual", False,
    ).filename
    encrypted.db.write_bytes(_damage_page(encrypted.db.read_bytes(), 3))

    def no_move(*a, **k):
        raise OSError("the documents folder could not be put in place")

    monkeypatch.setattr(backup_service.shutil, "move", no_move)  # after the swap

    with pytest.raises(RestoreError) as exc:
        restore_from_backup(good, encrypted.db, encrypted.docs, encrypted.media, encrypted.backups)

    assert exc.value.database_damaged is True


def test_a_healthy_restore_says_its_backup_is_the_way_back(encrypted):
    good = encrypted.backups / create_backup(
        encrypted.db, encrypted.docs, encrypted.media, encrypted.backups, "manual", False,
    ).filename

    info = restore_from_backup(good, encrypted.db, encrypted.docs, encrypted.media, encrypted.backups)

    assert isinstance(info, PreRestoreBackupInfo) and info.database_damaged is False
    validate_backup(encrypted.backups / info.filename, expansion_limit=None)  # restorable


# ── #1959: a PLAINTEXT damaged database, whose copy succeeds ──────────────


def test_a_plaintext_damaged_database_says_its_backup_is_no_way_back_whenever_its_preview_refuses_it(
    plain, monkeypatch,
):
    """#1959: on a plaintext install SQLite's backup API copies damaged pages as they are,
    so the "Before a restore" COPY succeeds and the #1741 flag (set only when the copy
    failed) stayed False — and three screens named as the way back a backup whose own
    preview then refused it as corrupted. The property, over every page whose damage the
    check can see: the backup is called "no way back" EXACTLY when its preview refuses it,
    and the restore goes ahead either way (never blocked by the check, §11)."""
    good = plain.backups / create_backup(
        plain.db, plain.docs, plain.media, plain.backups, "manual", False,
    ).filename
    healthy = plain.db.read_bytes()
    pages = len(healthy) // 4096
    assert pages > 20, "the fixture must span many pages"

    kept_as_file = []
    real_keep = backup_service._copy_damaged_database_file
    monkeypatch.setattr(
        backup_service, "_copy_damaged_database_file",
        lambda *a, **k: (kept_as_file.append(True), real_keep(*a, **k)),
    )

    wrong, flagged_copies = [], []
    for page in range(pages):
        _drop_sides(plain.db)
        plain.db.write_bytes(_damage_page(healthy, page))
        if check_snapshot(plain.db) is None:
            plain.db.write_bytes(healthy)
            continue  # damage inside a row's own bytes: not damage a check can see
        kept_as_file.clear()
        try:
            info = restore_from_backup(good, plain.db, plain.docs, plain.media, plain.backups)
        except Exception as e:  # noqa: BLE001 — a refusal is its own defect
            wrong.append((page + 1, f"refused: {type(e).__name__}: {e}"))
        else:
            try:
                validate_backup(plain.backups / info.filename, expansion_limit=None)
                refused = False
            except BackupDamaged:
                refused = True
            if info.database_damaged != refused:
                wrong.append((page + 1, f"called damaged={info.database_damaged}, preview refused={refused}"))
            if _manifest(plain.backups / info.filename)["database_damaged"] != info.database_damaged:
                wrong.append((page + 1, "the manifest and the restore's answer disagree"))
            if check_snapshot(plain.db) is not None:
                wrong.append((page + 1, "the restore did not go ahead"))
            if info.database_damaged and not kept_as_file:
                flagged_copies.append(page + 1)  # the copy succeeded: the arm #1959 adds
        _drop_sides(plain.db)
        plain.db.write_bytes(healthy)

    assert wrong == []
    # Population: on plaintext most visible damage is COPIED, not refused by the copy, so
    # the new arm must have decided at least one page — or this test proves only #1741's.
    assert flagged_copies, "no page reached the copy-succeeded arm"


def test_a_healthy_plaintext_restore_still_says_its_backup_is_the_way_back(plain):
    """#1959's control: the new check marks only what fails it."""
    good = plain.backups / create_backup(
        plain.db, plain.docs, plain.media, plain.backups, "manual", False,
    ).filename

    info = restore_from_backup(good, plain.db, plain.docs, plain.media, plain.backups)

    assert isinstance(info, PreRestoreBackupInfo)
    assert info.database_damaged is False and info.database_unopened is False
    validate_backup(plain.backups / info.filename, expansion_limit=None)  # restorable


# ── what is still a refusal ───────────────────────────────────────────────


def _copy_fails(monkeypatch, error: BaseException) -> list[Path]:
    asked: list[Path] = []
    real_check = backup_service.check_snapshot

    def failing_copy(*a, **k):
        raise error

    def spy_check(path):
        asked.append(Path(path))
        return real_check(path)

    monkeypatch.setattr(backup_service, "snapshot_database_file", failing_copy)
    monkeypatch.setattr(backup_service, "check_snapshot", spy_check)
    return asked


def test_a_copy_that_fails_on_a_healthy_database_is_refused_without_naming_the_disk(plain, monkeypatch):
    good = plain.backups / create_backup(
        plain.db, plain.docs, plain.media, plain.backups, "manual", False,
    ).filename
    before = plain.db.read_bytes()
    asked = _copy_fails(monkeypatch, PermissionError("the staging folder refused it"))

    with pytest.raises(RestoreNotStarted) as exc:
        restore_from_backup(good, plain.db, plain.docs, plain.media, plain.backups)

    assert asked == [plain.db], "the live file must be asked whether it is damaged"
    assert exc.value.status_code == 500
    assert "Nothing was changed" in str(exc.value)
    assert "disk space" not in str(exc.value), "the disk was never the problem here"
    assert plain.db.read_bytes() == before
    assert list(plain.backups.glob("pre_restore_*")) == []


def test_a_full_disk_is_still_told_to_free_space_and_is_not_checked(plain, monkeypatch):
    good = plain.backups / create_backup(
        plain.db, plain.docs, plain.media, plain.backups, "manual", False,
    ).filename
    asked = _copy_fails(monkeypatch, OSError(errno.ENOSPC, "No space left on device"))

    with pytest.raises(RestoreNotStarted) as exc:
        restore_from_backup(good, plain.db, plain.docs, plain.media, plain.backups)

    assert exc.value.status_code == 507
    assert "Free some disk space" in str(exc.value)
    assert asked == [], "a file copy would fail on a full disk too; the check would only cost time"


def test_a_damaged_file_that_cannot_be_kept_is_a_refusal(plain, monkeypatch):
    """Damage found, but the file copy fails as well: nothing goes ahead without it."""
    good = plain.backups / create_backup(
        plain.db, plain.docs, plain.media, plain.backups, "manual", False,
    ).filename
    _copy_fails(monkeypatch, sqlite3.OperationalError("SQL logic error"))
    monkeypatch.setattr(backup_service, "check_snapshot", lambda path: "planted damage")

    def no_room(*a, **k):
        raise OSError(errno.ENOSPC, "No space left on device")

    monkeypatch.setattr(backup_service, "_copy_damaged_database_file", no_room)
    before = plain.db.read_bytes()

    with pytest.raises(RestoreNotStarted) as exc:
        restore_from_backup(good, plain.db, plain.docs, plain.media, plain.backups)

    assert exc.value.status_code == 507
    assert plain.db.read_bytes() == before
    assert list(plain.backups.glob("pre_restore_*")) == []


@pytest.mark.parametrize("backup_type", sorted(VALID_BACKUP_TYPES - {"pre_restore"}))
def test_only_a_restores_own_backup_may_keep_a_damaged_file(plain, backup_type):
    with pytest.raises(ValueError, match="Only a restore"):
        create_backup(plain.db, plain.docs, plain.media, plain.backups, backup_type,
                      damaged_database="planted")
    assert not plain.backups.exists() or list(plain.backups.iterdir()) == []


# ── the kept file ─────────────────────────────────────────────────────────


def test_the_kept_file_takes_its_wal_and_says_what_it_is(plain):
    """#1025's half of §1b: a commit still in the `-wal` must not be lost."""
    conn = sqlite3.connect(str(plain.db))
    try:
        conn.execute("INSERT INTO projects (name) VALUES ('Only in the WAL')")
        conn.commit()  # the connection stays open, so nothing checkpoints it away
        wal = Path(f"{plain.db}-wal")
        assert wal.exists() and wal.stat().st_size > 0
        info = create_backup(plain.db, plain.docs, plain.media, plain.backups, "pre_restore",
                             damaged_database="planted")
        with zipfile.ZipFile(plain.backups / info.filename) as zf:
            assert zf.read("database.db") == plain.db.read_bytes()
            assert zf.read("database.db-wal") == wal.read_bytes()
            manifest = json.loads(zf.read("manifest.json"))
    finally:
        conn.close()
    assert manifest["database_damaged"] is True
    assert manifest["project_summaries_unavailable"] is True, "the kept file is never opened"


def test_a_connection_left_to_the_collector_is_closed_before_the_file_is_read(plain, tmp_path):
    """A request that failed with a 500 on the damaged file keeps its connection in a
    reference cycle the pool's dispose cannot reach (measured) — so the copy collects
    first, and no connection of this process is left on the file it reads."""
    class Cycle:
        pass

    gc.disable()  # only the copy's own collection may close it
    try:
        held = Cycle()
        held.me = held
        held.conn = sqlite3.connect(str(plain.db))
        held.conn.execute("SELECT count(*) FROM projects").fetchone()
        gone = weakref.ref(held)
        del held
        assert gone() is not None, "the cycle must outlive its last name"
        backup_service._copy_damaged_database_file(plain.db, tmp_path / "kept.db")
        assert gone() is None, "the copy read the file before collecting"
    finally:
        gc.enable()


# ── the router ────────────────────────────────────────────────────────────

NAME = "manual_20260101_000000.mmbackup"


class _Recorded:
    """`SessionLocal` for the router's own records: keeps what was added."""

    def __init__(self, entries: list):
        self.entries = entries

    def __call__(self):
        return self

    def __enter__(self):
        return self

    def __exit__(self, *exc):
        return False

    def add(self, entry):
        self.entries.append(entry)

    def commit(self):
        pass


@pytest.fixture
def router_site(tmp_path, monkeypatch):
    backups = tmp_path / "backups"
    backups.mkdir()
    (backups / NAME).write_bytes(b"read by a spy, never by the restore")
    monkeypatch.setattr(backup_router, "get_backup_dir", lambda: backups)
    monkeypatch.setattr(backup_router.engine, "dispose", lambda: None)
    monkeypatch.setattr(backup_router, "run_data_repairs", lambda factory: None)
    entries: list = []
    monkeypatch.setattr(backup_router, "SessionLocal", _Recorded(entries))
    return SimpleNamespace(backups=backups, entries=entries)


def _db_whose_commit_fails(error: BaseException) -> SimpleNamespace:
    def commit():
        raise error
    return SimpleNamespace(add=lambda _: None, commit=commit, rollback=lambda: None,
                           close=lambda: None)


def _malformed() -> DatabaseError:
    return DatabaseError("INSERT INTO audit_entries …", {}, Exception("database disk image is malformed"))


def test_a_damaged_database_that_cannot_record_the_start_is_restored_anyway(router_site, monkeypatch):
    monkeypatch.setattr(backup_router, "check_snapshot", lambda path: "planted damage")
    ran: list[int] = []

    def restore(*a, **k):
        ran.append(1)
        return PreRestoreBackupInfo(
            filename="pre_restore_20261209_120000.mmbackup",
            created_at="2026-12-09T12:00:00+00:00", size_bytes=1, backup_type="pre_restore",
            database_damaged=True,
        )

    monkeypatch.setattr(backup_router, "restore_from_backup", restore)

    result = backup_router.backup_restore_local(
        NAME, user=SimpleNamespace(id=1), db=_db_whose_commit_fails(_malformed()),
    )

    assert ran == [1]
    assert result["pre_restore_database_damaged"] is True
    [record] = router_site.entries
    assert record.action == "restore_completed"
    details = json.loads(record.details)
    assert details["restore_started_recorded"] is False
    assert details["pre_restore_database_damaged"] is True


def test_an_undamaged_database_that_cannot_record_the_start_is_still_refused(router_site, monkeypatch):
    monkeypatch.setattr(backup_router, "check_snapshot", lambda path: None)
    monkeypatch.setattr(backup_router, "restore_from_backup",
                        lambda *a, **k: pytest.fail("the restore ran without its record"))

    with pytest.raises(HTTPException) as exc:
        backup_router.backup_restore_local(
            NAME, user=SimpleNamespace(id=1), db=_db_whose_commit_fails(_malformed()),
        )

    assert "could not be recorded" in exc.value.detail
    assert "INSERT INTO" not in exc.value.detail, "the SQL is not a sentence"
    assert exc.value.headers[backup_router.RESTORE_OUTCOME_HEADER] == "not-started"


def test_a_stop_after_an_unrecorded_start_writes_no_not_started_row(router_site, monkeypatch):
    """With no `restore_started` there is nothing to pair — and no way to write."""
    monkeypatch.setattr(backup_router, "check_snapshot", lambda path: "planted damage")

    def stopped(*a, **k):
        raise RestoreNotStarted("The restore did not start (x). Nothing was changed.", status_code=400)

    monkeypatch.setattr(backup_router, "restore_from_backup", stopped)

    with pytest.raises(HTTPException):
        backup_router.backup_restore_local(
            NAME, user=SimpleNamespace(id=1), db=_db_whose_commit_fails(_malformed()),
        )

    assert router_site.entries == []


def test_a_healthy_restore_reports_its_backup_as_the_way_back(router_site, monkeypatch):
    monkeypatch.setattr(backup_router, "restore_from_backup", lambda *a, **k: PreRestoreBackupInfo(
        filename="pre_restore_20261209_120000.mmbackup",
        created_at="2026-12-09T12:00:00+00:00", size_bytes=1, backup_type="pre_restore",
    ))
    db = SimpleNamespace(add=lambda _: None, commit=lambda: None, close=lambda: None)

    result = backup_router.backup_restore_local(NAME, user=SimpleNamespace(id=1), db=db)

    assert result["pre_restore_database_damaged"] is False
    details = json.loads(router_site.entries[0].details)
    assert "pre_restore_database_damaged" not in details
    assert "restore_started_recorded" not in details


def test_a_partway_failure_never_sends_the_researcher_to_the_damaged_backup(router_site, monkeypatch):
    def partway(*a, **k):
        raise RestoreError(
            "Restore failed partway (x).", "pre_restore_20261209_120000.mmbackup",
            pre_restore_taken_at="2026-12-09T12:00:00+00:00", database_damaged=True,
        )

    monkeypatch.setattr(backup_router, "restore_from_backup", partway)
    db = SimpleNamespace(add=lambda _: None, commit=lambda: None, close=lambda: None)

    with pytest.raises(HTTPException) as exc:
        backup_router.backup_restore_local(NAME, user=SimpleNamespace(id=1), db=db)

    assert exc.value.headers[backup_router.RESTORE_OUTCOME_HEADER] == "partway"
    # The dialog words a partway failure WITH a time as "restore that backup".
    assert backup_router.PRE_RESTORE_TAKEN_AT_HEADER not in exc.value.headers
    assert "cannot be restored" in exc.value.detail
