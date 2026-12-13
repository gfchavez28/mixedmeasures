"""*Restore the newest backup*, offered by the crash dialog (#1742, its second half).

A database that will not read stops the startup (`database.unreadable_at_startup`), so
the app never opens and Settings › Backup history — the restore's usual door — cannot be
reached. The shell offers the restore in its crash dialog instead, and runs it through
the engine in a short process of its own (`run_server.py`, `MM_STARTUP_RESTORE`), in two
steps, each printing ONE line (`startup_errors.STARTUP_RESTORE_PREFIX` + JSON):

- ``find`` — `find_restore_candidate`: the newest backup this door may restore that
  passes its own preview, described for the shell's confirmation;
- ``run``  — `run_startup_restore`: that backup restored through the restore machinery
  the running app uses (`restore_from_backup`: its staging, its lock, its "Before a
  restore" backup — of a damaged database, the FILE as it was, #1741).

No server, no lifespan: nothing else touches the data while it runs (the shell holds the
single-instance lock and the failed engine has exited). Then the shell starts the engine
as usual, and the lifespan's data repairs run on the restored database as on any other.

🔴 **Which backups this door restores — decided 2026-12-10:** `auto`, `shutdown` and
`manual` (*Automatic*, *On quit*, *Downloaded*), newest first by NAME (a stamp later
than now after every believable one, the rotation's order), the first whose preview
passes — it opens with this installation's key, passes `integrity_check`, and is a
version this build can bring forward. NEVER `pre_restore`: it holds a state a restore
replaced, so restoring it undoes a restore the researcher chose. NEVER `pre_withdrawal`:
it holds a person's data from before they were withdrawn. Both stay in Backup history.

⚠️ **A withdrawal made AFTER the chosen backup comes back with it** — any backup from
before a withdrawal holds that person's data. When a "Before a withdrawal" backup in the
folder is newer than the chosen one, `find` says so (`withdrawal_after`) and the
confirmation tells the researcher to withdraw again. One deleted by hand is not seen.
Backup history's preview asks the database's own record of withdrawals instead, naming
whom the backup holds (#1936, `validate_backup(withdrawals=)`); this door cannot — that
record is in the file that will not open — so it passes none, and the preview adds no
second sentence to the confirmation.
"""
import logging
import shutil
from collections.abc import Mapping
from datetime import datetime, timezone
from pathlib import Path

from .backup import (
    BackupDamaged,
    BackupNameError,
    DatabaseBusyError,
    RestoreError,
    RestoreNotStarted,
    _name_stamp,
    _taken_at,
    backup_files,
    find_backup,
    parse_backup_name,
    restore_from_backup,
    stamp_is_believable,
    validate_backup,
)
from .restore_gate import RestoreRefused
from .restore_record import record_restore_completed

logger = logging.getLogger(__name__)

#: The backup types the crash dialog's restore may choose (see the module docstring).
STARTUP_RESTORE_TYPES = ("auto", "shutdown", "manual")

#: The `source` the restore's `restore_completed` record names, beside the two doors of
#: the running app (`backup_folder`, `upload`).
STARTUP_RESTORE_SOURCE = "crash_dialog"


def _described(path: Path, match) -> dict:
    return {"filename": path.name, "backup_type": match["type"], "taken_at": _taken_at(match, path)}


def _why_not(e: BaseException) -> str:
    """Why a backup could not be used, in the preview's own words (one clause)."""
    if isinstance(e, BackupDamaged):
        return e.reason
    text = str(e).strip().rstrip(".")
    return text or type(e).__name__


def _free_bytes(media_dir: Path) -> int | None:
    """Free space where a restore unpacks — `routers/backup.py`'s
    `_free_bytes_where_a_restore_unpacks`, for the preview's warning."""
    try:
        return shutil.disk_usage(media_dir.parent).free
    except OSError:
        return None


def find_restore_candidate(
    backup_dir: Path, media_dir: Path, *, now: datetime | None = None,
    unusable: Mapping[str, str] | None = None,
) -> dict:
    """The newest backup this door may restore, or why there is none (`find`).

    🔴 `unusable` (#1958): the backups a `run` in this same dialog refused as
    unrestorable, by name, each with its reason (`MM_STARTUP_RESTORE_SKIP`). The
    preview reads no document or recording member and runs no upgrade, so a backup can
    pass it and still be refused by the restore — and `find` used to name it again on
    every try, each try writing a full "Before a restore" backup, while an older good
    one was never reached. Such a backup is listed in `skipped` with that reason, not
    chosen.
    """
    now = now or datetime.now(timezone.utc)
    unusable = unusable or {}
    believable, later_than_now, withdrawals = [], [], []
    for path in backup_files(backup_dir):
        match = parse_backup_name(path.name)
        if match["type"] == "pre_withdrawal":
            stamp = _name_stamp(match)
            if stamp is not None and stamp_is_believable(match, now):
                withdrawals.append(stamp)
            continue
        if match["type"] not in STARTUP_RESTORE_TYPES:
            continue
        (believable if stamp_is_believable(match, now) else later_than_now).append((path, match))
    newest_withdrawal = max(withdrawals, default=None)
    free_bytes = _free_bytes(media_dir)

    skipped = []
    for path, match in believable + later_than_now:
        if path.name in unusable:
            skipped.append({**_described(path, match), "reason": unusable[path.name]})
            continue
        try:
            preview = validate_backup(path, expansion_limit=None, free_bytes=free_bytes)
        except Exception as e:  # noqa: BLE001 — every refusal is a reason to try the next
            logger.warning("Backup %s cannot be restored: %s", path.name, e)
            skipped.append({**_described(path, match), "reason": _why_not(e)})
            continue
        stamp = _name_stamp(match)
        withdrawal_after = (
            newest_withdrawal.isoformat()
            if newest_withdrawal is not None and (stamp is None or newest_withdrawal > stamp)
            else None
        )
        manifest = preview.manifest
        return {
            "result": "found",
            "backup": _described(path, match),
            "projects": [p.name for p in manifest.project_summaries],
            "projects_unavailable": manifest.project_summaries_unavailable,
            "recording_count": preview.recording_count,
            "warnings": preview.warnings,
            "withdrawal_after": withdrawal_after,
            "skipped": skipped,
        }
    return {
        "result": "none",
        "reason": "none_usable" if skipped else "no_backups",
        "skipped": skipped,
    }


#: Where the copy of the current data a stopped restore wrote first is — said at THIS
#: door, where Backup history cannot be opened (#1958; the running app's doors say
#: `backup._SAVED_FIRST`).
_SAVED_FIRST_HERE = (
    " The copy of your data that the restore saved first is in the backups folder, as "
    "the latest “Before a restore” backup."
)


def _not_started_answer(e: RestoreNotStarted) -> dict:
    """A restore that stopped before replacing anything, in this door's words (#1958).

    The restore's own sentence was written for Backup history, which this door has not
    got: "restore a different backup" (there is no choice of backup here) and "in Backup
    history" (it cannot be opened). A stop that was THE BACKUP's (`unusable_reason`) is
    marked `backup_unusable`, so the shell passes the name back and `find` skips it.
    """
    saved = _SAVED_FIRST_HERE if e.pre_restore_filename else ""
    if e.unusable_reason is not None:
        return {
            "result": "not_started",
            "backup_unusable": True,
            "unusable_reason": e.unusable_reason,
            "message": (
                f"This backup could not be restored ({e.unusable_reason}). Nothing was "
                "changed. Choose Restore the newest backup again to restore the newest "
                "backup that is left." + saved
            ),
        }
    return {"result": "not_started", "message": e.stop_sentence + saved}


def run_startup_restore(
    filename: str,
    *,
    db_path: Path,
    docs_dir: Path,
    media_dir: Path,
    backup_dir: Path,
    session_factory,
) -> dict:
    """Restore `filename` (the backup `find` named and the researcher confirmed) — `run`.

    Every refusal before the swap is `not_started` with the restore's own sentence, which
    says nothing was changed; a failure after it is `partway`. The record goes into the
    restored database (`restore_record`), with `restore_started_recorded: false`: this
    door never writes `restore_started` into a database that would not open.
    """
    try:
        path = find_backup(backup_dir, filename)
    except (BackupNameError, FileNotFoundError):
        return {"result": "not_started", "message": (
            "The restore did not start: that backup is no longer in the backups folder. "
            "Nothing was changed."
        )}
    match = parse_backup_name(path.name)
    if match["type"] not in STARTUP_RESTORE_TYPES:
        return {"result": "not_started", "message": (
            "The restore did not start: from here, Mixed Measures restores only an "
            "Automatic, On quit or Downloaded backup. Nothing was changed."
        )}
    try:
        info = restore_from_backup(
            path, db_path, docs_dir, media_dir, backup_dir, expansion_limit=None,
        )
    except RestoreRefused as e:
        logger.error("Restore stopped before replacing anything: %s", e)
        return {"result": "not_started", "message": str(e)}
    except RestoreNotStarted as e:
        logger.error("Restore stopped before replacing anything: %s", e)
        return _not_started_answer(e)
    except DatabaseBusyError as e:
        return {"result": "not_started", "message": (
            f"The restore did not start: another program kept the database locked for "
            f"the {e.waited_seconds:.0f} seconds it waited, so the copy of your current "
            "data that a restore takes first could not be made. Nothing was changed. "
            "Close any other program that has the Mixed Measures database open, then try again."
        )}
    except FileNotFoundError:
        return {"result": "not_started", "message": (
            "The restore did not start: that backup is no longer in the backups folder. "
            "Nothing was changed."
        )}
    except RestoreError as e:
        logger.error("Restore failed partway: %s", e)
        if e.database_damaged:
            message = (
                "The restore failed partway. Your data before the restore could not be "
                "read, so the “Before a restore” backup holds it as it was and cannot be "
                "restored. Choose Restore the newest backup again to finish."
            )
        else:
            message = (
                "The restore failed partway. Your data as it was before the restore was "
                "saved first, as the latest “Before a restore” backup; once Mixed Measures "
                "opens, restore it from Backup history in Settings to return to it."
            )
        return {"result": "partway", "message": message}
    except Exception as e:  # noqa: BLE001 — said, never a traceback in a dialog
        logger.exception("Restore failed")
        return {"result": "failed", "message": (
            f"The restore failed ({type(e).__name__}: {e}). If it had begun replacing your "
            "data, a “Before a restore” backup of it is in the backups folder."
        )}
    record_restore_completed(
        session_factory, {"filename": path.name, "source": STARTUP_RESTORE_SOURCE}, info,
        started_recorded=False,
    )
    return {
        "result": "restored",
        "backup": _described(path, match),
        "pre_restore_backup": info.filename,
        "pre_restore_taken_at": info.created_at,
        "pre_restore_database_damaged": info.database_damaged,
        "pre_restore_database_unopened": info.database_unopened,
    }
