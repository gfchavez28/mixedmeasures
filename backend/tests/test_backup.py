import os
os.environ["MM_DATABASE_PATH"] = ":memory:"

import json
import sqlite3
import time
import zipfile
from datetime import datetime, timezone, timedelta
from pathlib import Path

import pytest

from app.services.backup import (
    create_backup,
    restore_from_backup,
    validate_backup,
    list_backups,
    get_backup_status,
    cleanup_old_backups,
    STALE_HOURS,
    RestoreNotStarted,
)
from tests.backup_support import stamp_revision


def _create_test_db(path: Path):
    """Create a minimal SQLite DB that passes integrity check.

    Includes all tables that _read_project_summaries queries, and claims this
    build's schema revision — a restore refuses a database that records none
    (#1026).
    """
    conn = sqlite3.connect(str(path))
    conn.execute("CREATE TABLE projects (id INTEGER PRIMARY KEY, name TEXT)")
    conn.execute("CREATE TABLE conversations (id INTEGER PRIMARY KEY, project_id INTEGER)")
    conn.execute("CREATE TABLE datasets (id INTEGER PRIMARY KEY, project_id INTEGER)")
    conn.execute("CREATE TABLE documents (id INTEGER PRIMARY KEY, project_id INTEGER)")
    conn.execute("CREATE TABLE observations (id INTEGER PRIMARY KEY, project_id INTEGER)")
    conn.execute("INSERT INTO projects VALUES (1, 'Test Project')")
    stamp_revision(conn)
    conn.commit()
    conn.close()


def _create_fake_backup(backup_dir: Path, backup_type: str, suffix: str) -> str:
    """Create a minimal .mmbackup file with a unique name for rotation tests."""
    backup_dir.mkdir(parents=True, exist_ok=True)
    filename = f"{backup_type}_{suffix}.mmbackup"
    path = backup_dir / filename
    manifest = {
        "format_version": 1, "app_version": "1.0.0",
        "created_at": "2026-01-01T00:00:00+00:00",
        "backup_type": backup_type, "db_size_bytes": 100,
        "document_count": 0, "project_summaries": [],
    }
    with zipfile.ZipFile(str(path), "w") as zf:
        zf.writestr("manifest.json", json.dumps(manifest))
        zf.writestr("database.db", "fake")
    return filename


# ── create_backup ─────────────────────────────────────────────────────────


def test_create_backup_basic(tmp_path):
    db_path = tmp_path / "test.db"
    _create_test_db(db_path)
    docs_dir = tmp_path / "documents"
    docs_dir.mkdir()
    backup_dir = tmp_path / "backups"

    info = create_backup(db_path, docs_dir, tmp_path / "media", backup_dir, "manual")

    assert info.filename.endswith(".mmbackup")
    assert info.backup_type == "manual"
    assert info.size_bytes > 0

    backup_path = backup_dir / info.filename
    assert backup_path.exists()

    with zipfile.ZipFile(str(backup_path), "r") as zf:
        names = zf.namelist()
        assert "manifest.json" in names
        assert "database.db" in names


def test_create_backup_includes_documents(tmp_path):
    db_path = tmp_path / "test.db"
    _create_test_db(db_path)
    docs_dir = tmp_path / "documents"
    docs_dir.mkdir()
    (docs_dir / "report.pdf").write_text("fake pdf content")
    sub = docs_dir / "subdir"
    sub.mkdir()
    (sub / "notes.txt").write_text("some notes")
    backup_dir = tmp_path / "backups"

    info = create_backup(db_path, docs_dir, tmp_path / "media", backup_dir, "manual")
    backup_path = backup_dir / info.filename

    with zipfile.ZipFile(str(backup_path), "r") as zf:
        names = zf.namelist()
        assert "documents/report.pdf" in names
        assert "documents/subdir/notes.txt" in names


def test_create_backup_manifest_fields(tmp_path):
    db_path = tmp_path / "test.db"
    _create_test_db(db_path)
    docs_dir = tmp_path / "documents"
    docs_dir.mkdir()
    (docs_dir / "a.txt").write_text("x")
    backup_dir = tmp_path / "backups"

    info = create_backup(db_path, docs_dir, tmp_path / "media", backup_dir, "auto")
    backup_path = backup_dir / info.filename

    with zipfile.ZipFile(str(backup_path), "r") as zf:
        manifest = json.loads(zf.read("manifest.json"))

    assert manifest["format_version"] == 1
    assert manifest["app_version"] == "1.10.0"
    assert "created_at" in manifest
    assert manifest["backup_type"] == "auto"
    assert manifest["db_size_bytes"] > 0
    assert manifest["document_count"] == 1
    assert len(manifest["project_summaries"]) == 1
    assert manifest["project_summaries"][0]["name"] == "Test Project"


def test_manifest_summary_counts_observations(tmp_path):
    """An observation-only project must not read as empty in the restore preview.

    The fixture is deliberately DEGENERATE-PROOF: this project has observations
    and ZERO conversations/datasets/documents, so under the pre-v1.3.0 summary
    (which queried only those three) it reported "0 conv, 0 ds, 0 doc" — a
    researcher previewing the restore of their whole study saw nothing at all
    and could reasonably conclude the backup was empty and abort. A fixture
    carrying a conversation as well would pass either way.
    """
    db_path = tmp_path / "test.db"
    _create_test_db(db_path)
    conn = sqlite3.connect(str(db_path))
    conn.execute("INSERT INTO projects VALUES (2, 'Observation Only')")
    conn.execute("INSERT INTO observations VALUES (1, 2)")
    conn.execute("INSERT INTO observations VALUES (2, 2)")
    conn.commit()
    conn.close()

    docs_dir = tmp_path / "documents"
    docs_dir.mkdir()
    backup_dir = tmp_path / "backups"

    info = create_backup(db_path, docs_dir, tmp_path / "media", backup_dir, "manual")
    preview = validate_backup(backup_dir / info.filename)

    summary = next(
        p for p in preview.manifest.project_summaries if p.name == "Observation Only"
    )
    assert summary.observation_count == 2
    # The other three stay zero — this project genuinely has none, and the point
    # is that the row is no longer all-zero.
    assert (summary.conversation_count, summary.dataset_count, summary.document_count) == (0, 0, 0)


def test_validate_accepts_pre_v130_manifest_without_observation_count(tmp_path):
    """A backup written before v1.3.0 carries no `observation_count` key.

    `validate_backup` parses the STORED manifest.json straight into the model,
    so making the field required would raise ValidationError here — i.e. every
    backup a researcher made before upgrading would become unrestorable. This
    pins the default that prevents that.
    """
    db_path = tmp_path / "test.db"
    _create_test_db(db_path)
    docs_dir = tmp_path / "documents"
    docs_dir.mkdir()
    backup_dir = tmp_path / "backups"

    info = create_backup(db_path, docs_dir, tmp_path / "media", backup_dir, "manual")
    backup_path = backup_dir / info.filename

    # Rewrite the archive with the key stripped from every project summary,
    # reproducing a genuine pre-v1.3.0 backup while keeping the DB intact.
    with zipfile.ZipFile(str(backup_path), "r") as zf:
        entries = {name: zf.read(name) for name in zf.namelist()}
    manifest = json.loads(entries["manifest.json"])
    for summary in manifest["project_summaries"]:
        del summary["observation_count"]
    entries["manifest.json"] = json.dumps(manifest).encode()
    with zipfile.ZipFile(str(backup_path), "w") as zf:
        for name, payload in entries.items():
            zf.writestr(name, payload)

    preview = validate_backup(backup_path)
    assert preview.manifest.project_summaries[0].observation_count == 0


def test_a_project_list_that_cannot_be_read_is_SAID_not_recorded_as_empty(tmp_path):
    """#1039 (k): the summary read caught every exception and returned `[]`, so a
    backup whose project list could not be read previewed with no Projects
    section at all — "this backup holds nothing" — and the warning sign was lost.

    The trigger here is the one the 2026-09-24 session saw: a database missing a
    table the summary queries (a damaged or partly migrated snapshot).
    """
    db_path = tmp_path / "test.db"
    _create_test_db(db_path)
    conn = sqlite3.connect(str(db_path))
    conn.execute("DROP TABLE observations")
    conn.commit()
    conn.close()
    docs_dir = tmp_path / "documents"
    docs_dir.mkdir()
    backup_dir = tmp_path / "backups"

    info = create_backup(db_path, docs_dir, tmp_path / "media", backup_dir, "manual")
    with zipfile.ZipFile(str(backup_dir / info.filename), "r") as zf:
        manifest = json.loads(zf.read("manifest.json"))
    assert manifest["project_summaries"] == []
    assert manifest["project_summaries_unavailable"] is True


def test_a_readable_project_list_is_not_flagged(tmp_path):
    """The positive control: the flag must not be set whenever the list is read."""
    db_path = tmp_path / "test.db"
    _create_test_db(db_path)
    docs_dir = tmp_path / "documents"
    docs_dir.mkdir()
    backup_dir = tmp_path / "backups"

    info = create_backup(db_path, docs_dir, tmp_path / "media", backup_dir, "manual")
    with zipfile.ZipFile(str(backup_dir / info.filename), "r") as zf:
        manifest = json.loads(zf.read("manifest.json"))
    assert manifest["project_summaries_unavailable"] is False
    assert [p["name"] for p in manifest["project_summaries"]] == ["Test Project"]


def test_a_manifest_written_before_the_flag_still_previews(tmp_path):
    """Every backup taken before #1039 (k) lacks the key; it must parse, as False."""
    db_path = tmp_path / "test.db"
    _create_test_db(db_path)
    docs_dir = tmp_path / "documents"
    docs_dir.mkdir()
    backup_dir = tmp_path / "backups"
    info = create_backup(db_path, docs_dir, tmp_path / "media", backup_dir, "manual")
    backup_path = backup_dir / info.filename
    with zipfile.ZipFile(str(backup_path), "r") as zf:
        entries = {name: zf.read(name) for name in zf.namelist()}
    manifest = json.loads(entries["manifest.json"])
    del manifest["project_summaries_unavailable"]
    entries["manifest.json"] = json.dumps(manifest).encode()
    with zipfile.ZipFile(str(backup_path), "w") as zf:
        for name, payload in entries.items():
            zf.writestr(name, payload)

    preview = validate_backup(backup_path)
    assert preview.manifest.project_summaries_unavailable is False
    assert not any("version" in w.lower() for w in preview.warnings)


def test_create_backup_no_db_raises(tmp_path):
    db_path = tmp_path / "nonexistent.db"
    docs_dir = tmp_path / "documents"
    docs_dir.mkdir()
    backup_dir = tmp_path / "backups"

    with pytest.raises(FileNotFoundError):
        create_backup(db_path, docs_dir, tmp_path / "media", backup_dir, "manual")


def test_create_backup_invalid_type_raises(tmp_path):
    db_path = tmp_path / "test.db"
    _create_test_db(db_path)
    docs_dir = tmp_path / "documents"
    docs_dir.mkdir()
    backup_dir = tmp_path / "backups"

    with pytest.raises(ValueError, match="Invalid backup type"):
        create_backup(db_path, docs_dir, tmp_path / "media", backup_dir, "bogus")


# ── validate_backup ───────────────────────────────────────────────────────


def test_validate_backup_valid(tmp_path):
    db_path = tmp_path / "test.db"
    _create_test_db(db_path)
    docs_dir = tmp_path / "documents"
    docs_dir.mkdir()
    backup_dir = tmp_path / "backups"

    info = create_backup(db_path, docs_dir, tmp_path / "media", backup_dir, "manual")
    backup_path = backup_dir / info.filename

    preview = validate_backup(backup_path)
    assert preview.manifest.format_version == 1
    assert preview.manifest.backup_type == "manual"
    assert preview.warnings == []


def test_validate_backup_invalid_zip(tmp_path):
    bad_file = tmp_path / "bad.mmbackup"
    bad_file.write_text("this is not a zip file")

    with pytest.raises(ValueError, match="not a valid ZIP file"):
        validate_backup(bad_file)


def test_validate_backup_missing_manifest(tmp_path):
    zip_path = tmp_path / "no_manifest.mmbackup"
    with zipfile.ZipFile(str(zip_path), "w") as zf:
        zf.writestr("database.db", "fake")

    with pytest.raises(ValueError, match="missing manifest.json"):
        validate_backup(zip_path)


def test_validate_backup_missing_db(tmp_path):
    zip_path = tmp_path / "no_db.mmbackup"
    manifest = {"format_version": 1, "app_version": "1.0.0", "created_at": "2026-01-01",
                "backup_type": "manual", "db_size_bytes": 0, "document_count": 0,
                "project_summaries": []}
    with zipfile.ZipFile(str(zip_path), "w") as zf:
        zf.writestr("manifest.json", json.dumps(manifest))

    with pytest.raises(ValueError, match="missing database.db"):
        validate_backup(zip_path)


def test_validate_backup_not_found(tmp_path):
    with pytest.raises(ValueError, match="not found"):
        validate_backup(tmp_path / "ghost.mmbackup")


def _make_backup_with_db_bytes(path: Path, db_bytes: bytes):
    """Write a .mmbackup ZIP with a valid manifest and arbitrary database.db
    bytes — so the DB decrypt/integrity probe (not the manifest checks) is the
    thing under test."""
    manifest = {
        "format_version": 1, "app_version": "1.0.0",
        "created_at": "2026-01-01T00:00:00+00:00",
        "backup_type": "manual", "db_size_bytes": len(db_bytes),
        "document_count": 0, "media_file_count": 0, "project_summaries": [],
    }
    with zipfile.ZipFile(str(path), "w") as zf:
        zf.writestr("manifest.json", json.dumps(manifest))
        zf.writestr("database.db", db_bytes)


def test_validate_backup_rejects_unreadable_db(tmp_path):
    """A backup whose database.db is not a readable SQLite/SQLCipher file is
    rejected with the distinct "could not be opened" message (the wrong-key /
    foreign-backup / unencrypted-build / non-DB path) — not the corruption path."""
    zip_path = tmp_path / "garbage_db.mmbackup"
    _make_backup_with_db_bytes(zip_path, b"this is not a database" * 64)

    with pytest.raises(ValueError, match="could not be opened"):
        validate_backup(zip_path)


# ── list_backups ──────────────────────────────────────────────────────────


def test_list_backups_empty(tmp_path):
    backup_dir = tmp_path / "backups"
    backup_dir.mkdir()
    result = list_backups(backup_dir)
    assert result == []


def test_list_backups_sorted(tmp_path):
    """Backups are returned newest-first by mtime."""
    backup_dir = tmp_path / "backups"
    backup_dir.mkdir()

    fn1 = _create_fake_backup(backup_dir, "manual", "20260101_000001")
    time.sleep(0.05)
    fn2 = _create_fake_backup(backup_dir, "auto", "20260101_000002")

    result = list_backups(backup_dir)
    assert len(result) == 2
    # Newest first
    assert result[0].filename == fn2
    assert result[1].filename == fn1


def test_list_backups_nonexistent_dir(tmp_path):
    result = list_backups(tmp_path / "no_such_dir")
    assert result == []


# ── get_backup_status ─────────────────────────────────────────────────────


def test_get_backup_status_no_backups(tmp_path):
    backup_dir = tmp_path / "backups"
    backup_dir.mkdir()
    status = get_backup_status(backup_dir)
    assert status.is_stale is True
    assert status.backup_count == 0
    assert status.last_backup_at is None


def test_get_backup_status_recent(tmp_path):
    db_path = tmp_path / "test.db"
    _create_test_db(db_path)
    docs_dir = tmp_path / "documents"
    docs_dir.mkdir()
    backup_dir = tmp_path / "backups"

    create_backup(db_path, docs_dir, tmp_path / "media", backup_dir, "manual")

    status = get_backup_status(backup_dir)
    assert status.is_stale is False
    assert status.backup_count == 1
    assert status.last_backup_at is not None
    assert status.total_size_bytes > 0
    # #357: no interval_hours passed → no next_backup_at projection
    assert status.next_backup_at is None


# ── #357 next_backup_at computation ────────────────────────────────────────


def _named(folder, kind: str, taken: datetime):
    folder.mkdir(parents=True, exist_ok=True)
    path = folder / f"{kind}_{taken.strftime('%Y%m%d_%H%M%S')}.mmbackup"
    path.write_bytes(b"PK")
    return path


def test_get_backup_status_next_backup_at_computed_with_interval(tmp_path):
    """#1186: next = the newest AUTOMATIC backup's taken time (its name) + interval —
    the time the loop will actually take one. It was the newest backup of ANY type,
    by mtime, so a manual download postponed a schedule it does not touch."""
    backup_dir = tmp_path / "backups"
    taken = (datetime.now(timezone.utc) - timedelta(hours=1)).replace(microsecond=0)
    _named(backup_dir, "auto", taken)
    _named(backup_dir, "manual", taken + timedelta(minutes=30))

    status = get_backup_status(backup_dir, interval_hours=4)
    nxt = datetime.fromisoformat(status.next_backup_at)
    assert nxt == taken + timedelta(hours=4)


def test_get_backup_status_next_backup_at_is_now_when_no_backups(tmp_path):
    """No automatic backup yet → one is due now: the loop WILL take one after its
    settle (#1186). It said None, and Settings then promised nothing at all."""
    backup_dir = tmp_path / "backups"
    backup_dir.mkdir()
    before = datetime.now(timezone.utc)
    status = get_backup_status(backup_dir, interval_hours=4)
    assert status.last_backup_at is None
    nxt = datetime.fromisoformat(status.next_backup_at)
    assert before - timedelta(seconds=1) <= nxt <= datetime.now(timezone.utc) + timedelta(seconds=1)
    # Off is still off.
    assert get_backup_status(backup_dir, interval_hours=0).next_backup_at is None


def test_get_backup_status_advances_after_new_backup(tmp_path):
    """Backup now writes an `auto`, so the next automatic backup moves to an interval
    after it — the folder is re-read, no state to refresh (#357, #1186)."""
    db_path = tmp_path / "test.db"
    _create_test_db(db_path)
    docs_dir = tmp_path / "documents"
    docs_dir.mkdir()
    backup_dir = tmp_path / "backups"
    _named(backup_dir, "auto", (datetime.now(timezone.utc) - timedelta(hours=3)).replace(microsecond=0))
    first_next = datetime.fromisoformat(get_backup_status(backup_dir, interval_hours=4).next_backup_at)

    create_backup(db_path, docs_dir, tmp_path / "media", backup_dir, "auto")
    second_next = datetime.fromisoformat(get_backup_status(backup_dir, interval_hours=4).next_backup_at)

    assert second_next - first_next >= timedelta(hours=3) - timedelta(seconds=2), (
        "next_backup_at should move to an interval after the fresh backup"
    )


# ── cleanup_old_backups (rotate) ──────────────────────────────────────────


def test_rotate_backups_under_limit(tmp_path):
    backup_dir = tmp_path / "backups"

    _create_fake_backup(backup_dir, "manual", "20260101_000001")
    time.sleep(0.05)
    _create_fake_backup(backup_dir, "manual", "20260101_000002")

    deleted = cleanup_old_backups(backup_dir, "manual", max_count=5, keep=None)
    assert deleted == 0
    assert len(list(backup_dir.glob("manual_*.mmbackup"))) == 2


def test_rotate_backups_over_limit(tmp_path):
    backup_dir = tmp_path / "backups"

    filenames = []
    for i in range(4):
        fn = _create_fake_backup(backup_dir, "manual", f"20260101_{i:06d}")
        filenames.append(fn)
        time.sleep(0.05)  # ensure distinct mtimes

    deleted = cleanup_old_backups(backup_dir, "manual", max_count=2, keep=None)
    assert deleted == 2
    remaining = list(backup_dir.glob("manual_*.mmbackup"))
    assert len(remaining) == 2
    # The two newest should survive
    remaining_names = {p.name for p in remaining}
    assert filenames[-1] in remaining_names
    assert filenames[-2] in remaining_names


def test_rotate_backups_respects_type(tmp_path):
    backup_dir = tmp_path / "backups"

    for i in range(3):
        _create_fake_backup(backup_dir, "manual", f"20260101_{i:06d}")
        time.sleep(0.05)
    for i in range(3):
        _create_fake_backup(backup_dir, "auto", f"20260102_{i:06d}")
        time.sleep(0.05)

    deleted = cleanup_old_backups(backup_dir, "manual", max_count=1, keep=None)
    assert deleted == 2
    assert len(list(backup_dir.glob("manual_*.mmbackup"))) == 1
    # Auto backups untouched
    assert len(list(backup_dir.glob("auto_*.mmbackup"))) == 3


# ── restore_from_backup ──────────────────────────────────────────────


def test_restore_basic(tmp_path):
    """Restore replaces DB with backup contents."""
    live_db = tmp_path / "live.db"
    _create_test_db(live_db)
    docs_dir = tmp_path / "documents"
    docs_dir.mkdir()
    backup_dir = tmp_path / "backups"

    # Create a backup of the original state
    info = create_backup(live_db, docs_dir, tmp_path / "media", backup_dir, "manual")
    backup_path = backup_dir / info.filename

    # Modify the live DB (add a row the backup doesn't have)
    conn = sqlite3.connect(str(live_db))
    conn.execute("INSERT INTO projects VALUES (99, 'Should Disappear')")
    conn.commit()
    conn.close()

    # Restore from backup
    pre_restore = restore_from_backup(backup_path, live_db, docs_dir, tmp_path / "media", backup_dir)

    # Verify: the extra row is gone (restored to backup state)
    conn = sqlite3.connect(str(live_db))
    rows = conn.execute("SELECT id, name FROM projects").fetchall()
    conn.close()
    assert len(rows) == 1
    assert rows[0] == (1, "Test Project")

    # Pre-restore backup was created
    assert pre_restore.backup_type == "pre_restore"
    assert pre_restore.filename.startswith("pre_restore_")


def test_restore_preserves_documents(tmp_path):
    """Restore replaces docs directory with backup's documents."""
    live_db = tmp_path / "live.db"
    _create_test_db(live_db)
    docs_dir = tmp_path / "documents"
    docs_dir.mkdir()
    (docs_dir / "original.pdf").write_text("original content")
    backup_dir = tmp_path / "backups"

    # Create backup (contains original.pdf)
    info = create_backup(live_db, docs_dir, tmp_path / "media", backup_dir, "manual")
    backup_path = backup_dir / info.filename

    # Modify live docs (delete old, add new)
    (docs_dir / "original.pdf").unlink()
    (docs_dir / "new_file.txt").write_text("new content")

    # Restore
    restore_from_backup(backup_path, live_db, docs_dir, tmp_path / "media", backup_dir)

    # Verify: original.pdf is back, new_file.txt is gone
    assert (docs_dir / "original.pdf").exists()
    assert not (docs_dir / "new_file.txt").exists()
    assert (docs_dir / "original.pdf").read_text() == "original content"


def test_restore_creates_pre_restore_backup(tmp_path):
    """Restore creates a pre_restore backup before overwriting."""
    live_db = tmp_path / "live.db"
    _create_test_db(live_db)
    docs_dir = tmp_path / "documents"
    docs_dir.mkdir()
    backup_dir = tmp_path / "backups"

    info = create_backup(live_db, docs_dir, tmp_path / "media", backup_dir, "manual")
    backup_path = backup_dir / info.filename

    pre_restore = restore_from_backup(backup_path, live_db, docs_dir, tmp_path / "media", backup_dir)

    # The pre-restore backup file should exist on disk
    pre_restore_path = backup_dir / pre_restore.filename
    assert pre_restore_path.exists()
    assert pre_restore.backup_type == "pre_restore"

    # Validate it's a proper backup
    preview = validate_backup(pre_restore_path)
    assert preview.manifest.backup_type == "pre_restore"


def test_restore_removes_wal_shm(tmp_path):
    """Restore removes stale WAL/SHM files from the old database."""
    live_db = tmp_path / "live.db"
    _create_test_db(live_db)
    docs_dir = tmp_path / "documents"
    docs_dir.mkdir()
    backup_dir = tmp_path / "backups"

    info = create_backup(live_db, docs_dir, tmp_path / "media", backup_dir, "manual")
    backup_path = backup_dir / info.filename

    # Create fake WAL/SHM files
    wal_path = live_db.with_suffix(".db-wal")
    shm_path = live_db.with_suffix(".db-shm")
    wal_path.write_text("fake wal")
    shm_path.write_text("fake shm")

    restore_from_backup(backup_path, live_db, docs_dir, tmp_path / "media", backup_dir)

    assert not wal_path.exists()
    assert not shm_path.exists()


def test_restore_invalid_backup_raises(tmp_path):
    """Restore with an invalid backup stops before anything, and says so (#1140: it
    said only "Invalid backup: not a valid ZIP file", never that nothing changed)."""
    live_db = tmp_path / "live.db"
    _create_test_db(live_db)
    docs_dir = tmp_path / "documents"
    docs_dir.mkdir()
    backup_dir = tmp_path / "backups"

    bad_zip = tmp_path / "bad.mmbackup"
    bad_zip.write_text("not a zip")

    with pytest.raises(RestoreNotStarted, match="not a valid ZIP file") as exc:
        restore_from_backup(bad_zip, live_db, docs_dir, tmp_path / "media", backup_dir)
    assert "did not start" in str(exc.value) and "Nothing was changed" in str(exc.value)
    assert exc.value.status_code == 400


def test_restore_unreadable_db_fails_before_pre_restore_backup(tmp_path):
    """A backup with an unreadable database.db is rejected by the validate_backup
    preflight BEFORE the pre-restore safety backup is created and before the live
    DB is touched (the corrected Phase 4 fail-fast contract)."""
    live_db = tmp_path / "live.db"
    _create_test_db(live_db)
    original_bytes = live_db.read_bytes()
    docs_dir = tmp_path / "documents"
    docs_dir.mkdir()
    backup_dir = tmp_path / "backups"

    bad_backup = tmp_path / "garbage_db.mmbackup"
    _make_backup_with_db_bytes(bad_backup, b"not a database" * 64)

    with pytest.raises(RestoreNotStarted, match="could not be opened") as exc:
        restore_from_backup(bad_backup, live_db, docs_dir, tmp_path / "media", backup_dir)
    assert "Nothing was changed" in str(exc.value) and exc.value.status_code == 400
    # No pre-restore backup, so no clause pointing at one.
    assert "Before a restore" not in str(exc.value)

    # Fail-fast: no pre-restore safety backup was wasted on the doomed restore,
    # and the live DB is untouched.
    assert list(backup_dir.glob("pre_restore_*.mmbackup")) == []
    assert live_db.read_bytes() == original_bytes


# ── #550/#551: restore failure-safety + video-excluded surfacing ──────────

import shutil
import tempfile

from app.services.backup import RestoreError


def _setup_restore_with_video(tmp_path):
    """Live install with an mp3 + mp4 under data/media, and a VIDEO-EXCLUDED
    backup of it — the shape where restore must preserve local video."""
    live_db = tmp_path / "live.db"
    _create_test_db(live_db)
    docs_dir = tmp_path / "documents"
    docs_dir.mkdir()
    media_dir = tmp_path / "data" / "media"
    conv_media = media_dir / "1" / "1"
    conv_media.mkdir(parents=True)
    (conv_media / "original.mp3").write_bytes(b"ID3-fake-audio-bytes")
    (conv_media / "original.mp4").write_bytes(b"fake-video-bytes-the-only-copy")
    backup_dir = tmp_path / "backups"
    info = create_backup(live_db, docs_dir, media_dir, backup_dir, "auto", include_video=False)
    return live_db, docs_dir, media_dir, backup_dir, backup_dir / info.filename


def test_failed_restore_reseats_preserved_video_and_names_safety_backup(tmp_path, monkeypatch):
    """#550(a): a failure AFTER video moved to the keep-dir must put the video
    back and raise RestoreError naming the safety backup; a retry must then
    succeed with the video intact. (The old entry-guard rmtree'd the keep-dir
    on retry — destroying the only copy.)"""
    import app.services.backup as backup_service

    live_db, docs_dir, media_dir, backup_dir, backup_path = _setup_restore_with_video(tmp_path)
    video_path = media_dir / "1" / "1" / "original.mp4"
    video_bytes = video_path.read_bytes()

    real_rmtree = shutil.rmtree
    state = {"failed": False}

    def failing_rmtree(path, *args, **kwargs):
        # Fail the media_dir teardown once — the Windows open-handle shape.
        if Path(str(path)) == media_dir and not state["failed"]:
            state["failed"] = True
            raise OSError("simulated open playback handle")
        return real_rmtree(path, *args, **kwargs)

    monkeypatch.setattr(backup_service.shutil, "rmtree", failing_rmtree)

    with pytest.raises(RestoreError) as excinfo:
        restore_from_backup(backup_path, live_db, docs_dir, media_dir, backup_dir)
    assert excinfo.value.pre_restore_filename.startswith("pre_restore_")
    assert "pre_restore_" in str(excinfo.value)

    # The ONLY copy of the video is back at its original path, not stranded
    # in (or destroyed with) the keep-dir.
    assert video_path.read_bytes() == video_bytes
    assert not (media_dir.parent / ".video_keep_restore_tmp").exists()

    # Retry with no staged failure: succeeds, video still intact.
    restore_from_backup(backup_path, live_db, docs_dir, media_dir, backup_dir)
    assert video_path.read_bytes() == video_bytes
    assert (media_dir / "1" / "1" / "original.mp3").exists()


def test_leftover_keep_dir_from_crashed_restore_is_reseated_not_deleted(tmp_path):
    """#550(a), hard-crash flavor: a keep-dir left behind by a KILLED restore
    (no except/finally ever ran) holds the only copy of preserved video — the
    next restore must re-seat it, never delete it."""
    live_db, docs_dir, media_dir, backup_dir, backup_path = _setup_restore_with_video(tmp_path)
    video_path = media_dir / "1" / "1" / "original.mp4"
    video_bytes = video_path.read_bytes()

    keep = media_dir.parent / ".video_keep_restore_tmp"
    (keep / "1" / "1").mkdir(parents=True)
    shutil.move(str(video_path), str(keep / "1" / "1" / "original.mp4"))
    assert not video_path.exists()

    restore_from_backup(backup_path, live_db, docs_dir, media_dir, backup_dir)
    assert video_path.read_bytes() == video_bytes
    assert not keep.exists()


def test_media_extraction_stages_next_to_media_dir(tmp_path, monkeypatch):
    """#550(b): the media payload stages in a SIBLING of media_dir (same
    filesystem → the install is a rename), never in OS temp — multi-GB
    payloads in tmpfs plus a cross-device copy were the ENOSPC vector."""
    import app.services.backup as backup_service

    live_db, docs_dir, media_dir, backup_dir, _ = _setup_restore_with_video(tmp_path)
    info = create_backup(live_db, docs_dir, media_dir, backup_dir, "manual")  # video INCLUDED

    moves: list[tuple[str, str]] = []
    real_move = shutil.move

    def recording_move(src, dst, *args, **kwargs):
        moves.append((str(src), str(dst)))
        return real_move(src, dst, *args, **kwargs)

    monkeypatch.setattr(backup_service.shutil, "move", recording_move)
    restore_from_backup(backup_dir / info.filename, live_db, docs_dir, media_dir, backup_dir)

    media_installs = [s for s, d in moves if d == str(media_dir)]
    assert media_installs, "expected a media install move"
    assert all(s.startswith(str(media_dir.parent) + os.sep) for s in media_installs), (
        f"media must stage under {media_dir.parent}, got {media_installs}"
    )


def test_restore_cleans_staging_on_failure(tmp_path, monkeypatch):
    """A failed restore must not leak the extracted payload — the historical
    code had no finally, so a multi-GB extraction survived in OS temp.

    #1080/#1036 (b): and nothing stages in OS temp at all any more. OS temp is
    pointed at a folder of its own here, so a writer that reverts to a bare
    `mkdtemp()` lands there and fails the last assertion."""
    import app.services.backup as backup_service

    live_db, docs_dir, media_dir, backup_dir, backup_path = _setup_restore_with_video(tmp_path)

    tmp_root = tmp_path / "ostemp"
    tmp_root.mkdir()
    monkeypatch.setattr(tempfile, "tempdir", str(tmp_root))

    real_rmtree = shutil.rmtree
    state = {"failed": False}

    def failing_rmtree(path, *args, **kwargs):
        if Path(str(path)) == media_dir and not state["failed"]:
            state["failed"] = True
            raise OSError("simulated failure mid-destructive-phase")
        return real_rmtree(path, *args, **kwargs)

    monkeypatch.setattr(backup_service.shutil, "rmtree", failing_rmtree)

    with pytest.raises(RestoreError):
        restore_from_backup(backup_path, live_db, docs_dir, media_dir, backup_dir)

    assert not (media_dir.parent / ".media_restore_stage_tmp").exists()
    assert not (docs_dir.parent / ".documents_restore_stage_tmp").exists()
    for folder in (live_db.parent, backup_dir):
        left = [p.name for p in folder.iterdir() if backup_service.is_staging_name(p.name)]
        assert left == [], f"staging left in {folder.name}: {left}"
    assert list(tmp_root.iterdir()) == [], "something staged in OS temp"


def test_validate_warns_on_video_excluded_backup(tmp_path):
    """#551: the restore preview must SAY a backup carries no video — the
    manifest flag had zero consumers, so a cross-machine restore read as a
    codec failure at the worst possible moment."""
    live_db, docs_dir, media_dir, backup_dir, backup_path = _setup_restore_with_video(tmp_path)

    preview = validate_backup(backup_path)
    assert preview.manifest.video_excluded is True
    assert preview.manifest.video_files_excluded == 1
    assert any("does not include video" in w for w in preview.warnings)
    assert any("re-attach" in w.lower() for w in preview.warnings)

    # A full (video-included) backup must NOT carry the warning.
    info = create_backup(live_db, docs_dir, media_dir, backup_dir, "manual")
    preview_full = validate_backup(backup_dir / info.filename)
    assert preview_full.manifest.video_excluded is False
    assert not any("does not include video" in w for w in preview_full.warnings)


def test_a_backup_that_left_no_video_out_does_not_warn_about_video(tmp_path):
    """Every automatic backup sets `video_excluded`, so an install with no video
    was warned before every restore that "0 video recordings were excluded" and
    told to re-attach recordings that never existed."""
    live_db = tmp_path / "live.db"
    _create_test_db(live_db)
    info = create_backup(
        live_db, tmp_path / "docs", tmp_path / "media", tmp_path / "b", "auto", include_video=False
    )
    preview = validate_backup(tmp_path / "b" / info.filename)
    assert preview.manifest.video_excluded is True
    assert preview.manifest.video_files_excluded == 0
    assert not any("video" in w for w in preview.warnings)
