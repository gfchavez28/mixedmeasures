"""#1936 — restoring a backup taken before a withdrawal brings that person back, and the
preview now says so, naming whom to withdraw again.

Every test enters at Backup history's real preview doors (`routers/backup.py::
backup_validate_local`, and `backup_validate` for a picked file) over a REAL database
file with the app's whole schema, and a withdrawal made the way the withdraw endpoint
makes it: its "Before a withdrawal" backup first, then `apply_withdrawal`, which writes
the record (`removal_tombstones`). REPRODUCED first (2026-12-10d): the preview of the
backup taken before the withdrawal had no warning while its database still held P07.

Why the backup's CONTENTS and not the folder's dates (decided 2026-12-10d): the crash
dialog's comparison with the folder's "Before a withdrawal" backups said nothing once
that backup was deleted by hand (reproduced), and it cannot tell a backup that holds the
person from one that does not. `test_still_said_when_*` pin the cases a date comparison
gets wrong; the crash dialog keeps its own (its database will not open).
"""

import asyncio
import shutil
import sqlite3
import zipfile
from pathlib import Path
from types import SimpleNamespace

import pytest
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

from app import models  # noqa: F401 — registers every table
from app.database import Base
from app.models.participant import Participant
from app.models.project import Project
from app.models.user import User
from app.routers import backup as backup_router
from app.services import tombstones
from app.services.backup import (
    MAX_WITHDRAWN_NAMED,
    WITHDRAWALS_UNREAD,
    WITHDRAWN_NOT_CHECKED_WARNING,
    create_backup,
    validate_backup,
    withdrawn_in_backup_warning,
)
from app.services.project_deletion import delete_project_tree
from app.services.startup_restore import find_restore_candidate
from app.services.withdrawal_redaction import apply_withdrawal
from tests.backup_support import stamp_revision

USER = SimpleNamespace(id=1)

P07_ALONE = (
    "This backup holds a participant who has since been withdrawn. In Alpha: P07. "
    "Restoring it brings their data back, so withdraw them again once the restore has "
    "finished."
)


class Site:
    def __init__(self, tmp: Path):
        self.tmp = tmp
        self.db = tmp / "live.db"
        self.engine = create_engine(f"sqlite:///{self.db}")
        Base.metadata.create_all(self.engine)
        conn = sqlite3.connect(str(self.db))
        stamp_revision(conn)  # a preview refuses a database that records no revision
        conn.commit()
        conn.close()
        self.factory = sessionmaker(bind=self.engine, autoflush=False)
        self.backups = tmp / "backups"
        self.backups.mkdir()
        with self.factory() as s:
            s.add(User(id=1, username="local", password_hash="x", is_admin=True))
            s.add(Project(id=1, user_id=1, name="Alpha"))
            s.add(Project(id=2, user_id=1, name="Beta"))
            s.flush()
            for project_id, ident in ((1, "P07"), (1, "P08"), (2, "B01")):
                s.add(Participant(project_id=project_id, identifier=ident, display_name=f"Name {ident}"))
            s.commit()

    def backup(self, kind: str = "auto") -> Path:
        info = create_backup(self.db, self.tmp / "docs", self.tmp / "media", self.backups, kind, False)
        return self.backups / info.filename

    def withdraw(self, project_id: int, identifier: str) -> Path:
        """The withdraw endpoint's order: its backup, then the act (which writes the record)."""
        before = self.backup("pre_withdrawal")
        with self.factory() as s:
            person = s.query(Participant).filter_by(
                project_id=project_id, identifier=identifier).one()
            apply_withdrawal(s, person)
            s.commit()
        return before

    def preview(self, archive: Path):
        with self.factory() as s:
            return backup_router.backup_validate_local(archive.name, user=USER, db=s)


@pytest.fixture
def site(tmp_path, monkeypatch):
    s = Site(tmp_path)
    monkeypatch.setattr(backup_router, "get_backup_dir", lambda: s.backups)
    yield s
    s.engine.dispose()


def _withdrawal_lines(warnings: list[str]) -> list[str]:
    return [w for w in warnings if "withdrawn" in w]


# ── Backup history's preview ────────────────────────────────────────────────


class TestThePreviewSaysWhoComesBack:
    def test_a_backup_from_before_the_withdrawal_names_them(self, site):
        before = site.backup()
        site.withdraw(1, "P07")
        assert site.preview(before).warnings == [P07_ALONE]

    def test_a_backup_from_after_the_withdrawal_says_nothing(self, site):
        site.withdraw(1, "P07")
        after = site.backup()
        assert _withdrawal_lines(site.preview(after).warnings) == []

    def test_no_one_withdrawn_says_nothing(self, site):
        assert site.preview(site.backup()).warnings == []

    def test_only_the_people_withdrawn_are_named_never_a_display_name(self, site):
        before = site.backup()
        site.withdraw(1, "P07")
        line = site.preview(before).warnings[0]
        assert "P07" in line and "P08" not in line and "B01" not in line
        assert "Name P07" not in line

    def test_people_in_two_projects_are_named_by_project(self, site):
        before = site.backup()
        site.withdraw(1, "P07")
        site.withdraw(2, "B01")
        assert site.preview(before).warnings[0].startswith(
            "This backup holds 2 participants who have since been withdrawn. "
            "In Alpha: P07. In Beta: B01. Restoring it brings their data back"
        )

    def test_it_is_said_first(self, site, monkeypatch):
        """Ahead of the preview's other warnings (here the disk-space one): it is about a
        real person's request."""
        before = site.backup()
        site.withdraw(1, "P07")
        monkeypatch.setattr(backup_router, "_free_bytes_where_a_restore_unpacks", lambda: 1)
        warnings = site.preview(before).warnings
        assert len(warnings) == 2
        assert warnings[0] == P07_ALONE and "free" in warnings[1]


class TestWhatADateComparisonGetsWrong:
    def test_still_said_when_the_before_a_withdrawal_backup_was_deleted(self, site):
        """Backup history lets the researcher delete it — likely the careful one, since it
        holds the withdrawn person's data. The folder then has no trace of the withdrawal;
        the record still has."""
        before = site.backup()
        site.withdraw(1, "P07").unlink()
        assert site.preview(before).warnings == [P07_ALONE]

    def test_still_said_when_the_project_was_deleted_since(self, site):
        """The record outlives its project (D8), and a restore brings the project back."""
        before = site.backup()
        site.withdraw(1, "P07")
        with site.factory() as s:
            delete_project_tree(s, s.get(Project, 1))
            s.commit()
        assert site.preview(before).warnings == [P07_ALONE]

    def test_someone_reinstated_under_the_id_is_not_named(self, site):
        """D12: a new participant confirmed under a withdrawn ID is not the person who
        withdrew — `withdrawn_participant`'s uuid rule, the merge's own."""
        before = site.backup()
        site.withdraw(1, "P07")
        with site.factory() as s:
            again = Participant(project_id=1, identifier="P07", display_name="Someone else")
            s.add(again)
            s.flush()
            assert tombstones.reinstate_if_withdrawn(s, 1, again)
            s.commit()
        reinstated = site.backup()
        assert _withdrawal_lines(site.preview(reinstated).warnings) == []
        assert site.preview(before).warnings == [P07_ALONE]


# ── the other door, and the doors that do not ask ──────────────────────────


def test_the_upload_door_says_it_too(site):
    before = site.backup()
    site.withdraw(1, "P07")
    payload = before.read_bytes()

    class _Upload:
        filename = "picked.mmbackup"
        _chunks = [payload, b""]

        async def read(self, n):
            return self._chunks.pop(0)

    with site.factory() as s:
        preview = asyncio.run(backup_router.backup_validate(file=_Upload(), user=USER, db=s))
    assert preview.warnings == [P07_ALONE]


def test_the_crash_dialogs_door_does_not_say_it_twice(site):
    """Its confirmation already says a newer "Before a withdrawal" backup exists
    (`withdrawal_after`) and lists the preview's warnings after it; it passes no record
    (its database will not open), so the preview adds nothing there."""
    site.backup()
    site.withdraw(1, "P07")
    for p in site.backups.iterdir():
        if p.name.startswith("auto_"):
            continue
        p.rename(site.tmp / p.name)
    found = find_restore_candidate(site.backups, site.tmp / "media")
    assert found["result"] == "found"
    assert _withdrawal_lines(found["warnings"]) == []


# ── what cannot be checked is said ─────────────────────────────────────────


def test_a_record_that_cannot_be_read_is_said(site):
    """A damaged database is the likeliest reason to be restoring at all: the preview
    still answers, and says what it could not check — never silence."""
    before = site.backup()
    site.withdraw(1, "P07")
    with site.engine.begin() as conn:
        conn.exec_driver_sql("DROP TABLE removal_tombstones")
    warnings = site.preview(before).warnings
    assert warnings[0] == WITHDRAWN_NOT_CHECKED_WARNING


def _rewrite_database(archive: Path, *statements: str) -> None:
    """The archive with its database changed by `statements` (the shape of a backup an
    older build wrote), every other member as it was."""
    work = archive.parent.parent / f"rewrite-{archive.stem}"
    work.mkdir()
    with zipfile.ZipFile(archive) as zf:
        zf.extractall(work)
        names = zf.namelist()
    conn = sqlite3.connect(str(work / "database.db"))
    for statement in statements:
        conn.execute(statement)
    conn.commit()
    conn.close()
    archive.unlink()
    with zipfile.ZipFile(archive, "w", zipfile.ZIP_DEFLATED) as zf:
        for name in names:
            zf.write(work / name, name)
    shutil.rmtree(work)


def test_a_backup_from_before_participants_had_a_uuid_is_asked_by_id(site):
    """Participants gained a uuid on 2026-06-24 (`d7a2f3b8c1e9`); an older backup is asked
    by the ID alone."""
    before = site.backup()
    site.withdraw(1, "P07")
    _rewrite_database(before, "DROP INDEX ix_participants_uuid",
                      "ALTER TABLE participants DROP COLUMN uuid")
    assert site.preview(before).warnings == [P07_ALONE]


def test_a_backup_with_no_project_identity_says_it_could_not_check(site):
    """Projects gained their identity with Track J1; a backup from before it cannot be
    matched to the record, project by project, so the preview says so."""
    before = site.backup()
    site.withdraw(1, "P07")
    _rewrite_database(before, "DROP INDEX ix_projects_project_uuid",
                      "ALTER TABLE projects DROP COLUMN project_uuid")
    assert site.preview(before).warnings == [WITHDRAWN_NOT_CHECKED_WARNING]


def test_a_backup_with_no_project_identity_says_nothing_when_no_one_was_withdrawn(site):
    before = site.backup()
    _rewrite_database(before, "DROP INDEX ix_projects_project_uuid",
                      "ALTER TABLE projects DROP COLUMN project_uuid")
    assert site.preview(before).warnings == []


def test_the_restores_own_recheck_asks_nothing(site, monkeypatch):
    """`restore_from_backup` re-validates with no record (nothing reads its warnings);
    `validate_backup` reads the backup's participants only when given one."""
    before = site.backup()
    site.withdraw(1, "P07")
    assert validate_backup(before, expansion_limit=None).warnings == []
    assert validate_backup(
        before, expansion_limit=None, withdrawals=WITHDRAWALS_UNREAD,
    ).warnings == [WITHDRAWN_NOT_CHECKED_WARNING]


# ── the sentence ───────────────────────────────────────────────────────────


def test_the_names_are_capped_and_the_rest_counted():
    held = [("Alpha", f"P{i:02d}") for i in range(1, MAX_WITHDRAWN_NAMED + 6)]
    line = withdrawn_in_backup_warning(held)
    assert line.startswith(
        f"This backup holds {MAX_WITHDRAWN_NAMED + 5} participants who have since been withdrawn. "
        "In Alpha: P01, P02,"
    )
    assert f"P{MAX_WITHDRAWN_NAMED:02d}." in line and f"P{MAX_WITHDRAWN_NAMED + 1:02d}" not in line
    assert "5 more are not listed here." in line
    one_more = withdrawn_in_backup_warning(held[:MAX_WITHDRAWN_NAMED + 1])
    assert "1 more is not listed here." in one_more
