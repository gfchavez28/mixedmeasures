"""#1958 — the crash dialog's *Restore the newest backup* in a SECOND round.

`find` judges a backup by its preview alone (the database member and its revision); it
reads no document or recording member and runs no staging upgrade. So a backup with a
damaged document passed `find`, was refused by `run` (*not_started*, nothing changed),
and the shell went back to its offer — where `find`, asked again with no memory, named
the SAME file. Each `run` first writes a full "Before a restore" backup, so the way out on
the day nothing else opens became a loop that filled the disk, while an older good backup
in the folder was never reached. Every test of #1742 was one round; the loop shows only
on the second `find` (the audit's lesson: a recovery path's fixture needs a second round).

What is pinned here:

- **The engine marks a stop that was THE BACKUP's** (`backup_unusable`, with its reason)
  — and only that: a full disk, another program or a failed copy of the current data are
  not the backup's, and the newest backup is still the one to restore after them.
- **`find` skips what `run` refused** (`unusable=`, from `MM_STARTUP_RESTORE_SKIP`), listing
  it in `skipped` with that reason — through the real restore, two rounds, the older backup
  restored, one "Before a restore" backup per refused try (never one per loop).
- **The words at this door name no Backup history** (it cannot be opened there) and never
  "restore a different backup" (there is no choice of backup there) — over every shape
  `_not_started` words.
- **The frozen entry** reads the skip list from the environment (#747: at the mouth).

The damage is planted in a real archive, not mocked.
"""
import errno
import json
import os
import shutil
import struct
import subprocess
import sys
import zipfile
import zlib

import pytest

from app.services import backup as backup_service
from app.services.backup import (
    BackupDamaged,
    BackupGone,
    BackupUpgradeFailed,
    BackupVersionRefused,
    _not_started,
    _pre_restore_backup_not_made,
    create_backup,
)
from app.services.startup_restore import (
    _not_started_answer,
    find_restore_candidate,
    run_startup_restore,
)
from tests.test_restore_damaged_database_1741 import _damage_page, plain  # noqa: F401 — fixture
from tests.test_startup_restore_1742 import BACKEND, _answers


def _restore(site, filename):
    return run_startup_restore(
        filename, db_path=site.db, docs_dir=site.docs, media_dir=site.media,
        backup_dir=site.backups,
        session_factory=lambda: (_ for _ in ()).throw(RuntimeError("no record")),
    )


def _corrupt_member(archive, member):
    """Flip the first bytes of one member's DATA — the central directory still names it,
    so the preview (which reads no document member) passes; unpacking it fails."""
    with zipfile.ZipFile(archive) as zf:
        info = zf.getinfo(member)
    raw = bytearray(archive.read_bytes())
    off = info.header_offset
    name_len, extra_len = struct.unpack("<HH", raw[off + 26: off + 30])
    data = off + 30 + name_len + extra_len
    for i in range(min(info.compress_size, 8)):
        raw[data + i] ^= 0x5A
    archive.write_bytes(bytes(raw))


@pytest.fixture
def two_backups(plain):
    """An older good backup, a newer one whose document member is damaged, and a damaged
    live database — the state the audit measured."""
    made = create_backup(plain.db, plain.docs, plain.media, plain.backups, "auto", False)
    src = plain.backups / made.filename
    plain.older = plain.backups / "auto_20261201_100000.mmbackup"
    plain.newer = plain.backups / "shutdown_20261203_100000.mmbackup"
    shutil.copyfile(src, plain.older)
    shutil.copyfile(src, plain.newer)
    src.rename(plain.tmp / "aside.mmbackup")
    _corrupt_member(plain.newer, "documents/1/notes.txt")
    plain.db.write_bytes(_damage_page(plain.db.read_bytes(), 3))
    return plain


class TestTheSecondRound:
    def test_the_refused_backup_is_skipped_and_the_older_one_restored(self, two_backups):
        site = two_backups
        before = site.db.read_bytes()

        first = find_restore_candidate(site.backups, site.media)
        assert first["result"] == "found"
        assert first["backup"]["filename"] == site.newer.name, "the preview passes the damaged member"

        refused = _restore(site, site.newer.name)
        assert refused["result"] == "not_started", refused
        assert refused["backup_unusable"] is True
        assert refused["unusable_reason"] == "part of it is damaged"
        assert site.db.read_bytes() == before, "nothing was changed"

        # The second round — what the shell now passes back.
        second = find_restore_candidate(
            site.backups, site.media, unusable={site.newer.name: refused["unusable_reason"]},
        )
        assert second["result"] == "found"
        assert second["backup"]["filename"] == site.older.name
        assert [(s["filename"], s["reason"]) for s in second["skipped"]] == [
            (site.newer.name, "part of it is damaged"),
        ]

        restored = _restore(site, site.older.name)
        assert restored["result"] == "restored", restored
        assert backup_service.check_snapshot(site.db) is None, "the restored database reads"
        # One "Before a restore" backup per try — never one per loop.
        assert len(list(site.backups.glob("pre_restore_*"))) == 2

    def test_when_every_backup_was_refused_find_says_none_with_each_reason(self, two_backups):
        site = two_backups
        site.older.rename(site.tmp / "older-aside.mmbackup")
        found = find_restore_candidate(
            site.backups, site.media, unusable={site.newer.name: "part of it is damaged"},
        )
        assert found == {
            "result": "none", "reason": "none_usable",
            "skipped": [{**found["skipped"][0], "reason": "part of it is damaged"}],
        }
        assert found["skipped"][0]["filename"] == site.newer.name

    def test_a_stop_that_is_not_the_backups_does_not_mark_it(self, plain, monkeypatch):
        """A full disk while the current data is copied: the newest backup is still the
        one to restore once space is freed, so the shell must not skip it."""
        good = create_backup(plain.db, plain.docs, plain.media, plain.backups, "auto", False)

        def no_room(*a, **k):
            raise OSError(errno.ENOSPC, "No space left on device")

        monkeypatch.setattr(backup_service, "snapshot_database_file", no_room)
        answer = _restore(plain, good.filename)
        assert answer["result"] == "not_started"
        assert "backup_unusable" not in answer
        assert "Free some disk space" in answer["message"]


# ── the words at this door, over every shape `_not_started` words ──────────────

_PRE = "pre_restore_20261212_100000.mmbackup"

#: (the exception, the phase, whether the stop is THE BACKUP's)
_SHAPES = [
    (BackupGone("gone"), "check", False),
    (BackupVersionRefused("This backup was made by a newer version. Nothing has been changed."), "check", True),
    (BackupUpgradeFailed("could not upgrade", "no such table"), "unpack", True),
    (BackupDamaged("Invalid backup.", "part of it is damaged"), "check", True),
    (BackupDamaged("Invalid backup.", "part of it is damaged"), "unpack", True),
    (zlib.error("invalid stored block lengths"), "unpack", True),
    (zipfile.BadZipFile("Bad CRC-32"), "unpack", True),
    (OSError(errno.ENOSPC, "No space left on device"), "check", False),
    (OSError(errno.ENOSPC, "No space left on device"), "unpack", False),
    (PermissionError("in use"), "swap", False),
    (OSError("rename failed"), "swap", False),
    (ValueError("an unsafe member path"), "check", True),
    (ValueError("an unsafe member path"), "unpack", True),
    (RuntimeError("something else"), "check", False),
    (RuntimeError("something else"), "unpack", False),
]


@pytest.mark.parametrize("error, phase, theirs", _SHAPES, ids=lambda v: str(v)[:30])
def test_every_stop_at_this_door_names_no_backup_history_and_marks_only_the_backups_own(error, phase, theirs):
    stop = _not_started(error, phase=phase, pre_restore_filename=_PRE)
    # The running app's doors keep their words: Backup history is open there.
    assert "Backup history" in str(stop), "the Settings door's sentence is unchanged"
    answer = _not_started_answer(stop)
    assert answer["result"] == "not_started"
    assert "Backup history" not in answer["message"]
    assert "restore a different backup" not in answer["message"]
    assert "Nothing was changed" in answer["message"]
    assert "backups folder" in answer["message"], "where the copy of the current data is"
    assert answer.get("backup_unusable", False) is theirs
    if theirs:
        assert answer["unusable_reason"] and "Restore the newest backup again" in answer["message"]


def test_a_copy_of_the_current_data_that_could_not_be_made_is_not_the_backups():
    for error in (OSError(errno.ENOSPC, "full"), RuntimeError("staging refused")):
        answer = _not_started_answer(_pre_restore_backup_not_made(error))
        assert "backup_unusable" not in answer
        assert "backups folder" not in answer["message"], "no copy was written, so none is named"


# ── the frozen entry, at the mouth (#747) ──────────────────────────────────────


def _find(site, skip: str):
    """`run_server.py` as the shell runs it for `find` — `_run`'s environment (every
    inherited `MM_` variable dropped) plus the skip list, as `backend-process.js` sets it."""
    env = {k: v for k, v in os.environ.items() if not k.upper().startswith("MM_")}
    env.update(
        MM_STARTUP_RESTORE="find",
        MM_STARTUP_RESTORE_SKIP=skip,
        MM_DATABASE_PATH=str(site.db),
        MM_DATA_DIR=str(site.media.parent),
        MM_BACKUP_DIR=str(site.backups),
        MM_PORT="8089",
    )
    return subprocess.run([sys.executable, "run_server.py"], cwd=BACKEND, env=env,
                          capture_output=True, timeout=180)


class TestTheFrozenEntry:
    def test_find_reads_the_skip_list_from_the_environment(self, two_backups):
        site = two_backups
        ran = _find(site, json.dumps({site.newer.name: "part of it is damaged"}))
        assert ran.returncode == 0, ran.stderr.decode("utf-8", "replace")[-2000:]
        [answer] = _answers(ran.stdout)
        assert answer["backup"]["filename"] == site.older.name
        assert answer["skipped"][0]["reason"] == "part of it is damaged"

    def test_a_skip_list_that_is_not_json_is_ignored_and_find_still_answers(self, two_backups):
        site = two_backups
        ran = _find(site, "not json")
        assert ran.returncode == 0, ran.stderr.decode("utf-8", "replace")[-2000:]
        [answer] = _answers(ran.stdout)
        assert answer["result"] == "found"
        assert answer["backup"]["filename"] == site.newer.name, "nothing skipped"
