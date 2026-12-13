"""Backup and restore API endpoints."""

import errno
import logging
import os
import shutil
import tempfile
from pathlib import Path

from fastapi import APIRouter, Depends, HTTPException, UploadFile
from fastapi.responses import FileResponse
from sqlalchemy.exc import DatabaseError, OperationalError
from sqlalchemy.orm import Session

from ..auth import get_current_user
from ..config import get_settings, get_documents_dir, get_media_dir, get_backup_dir
from ..database import SessionLocal, engine, get_db
from ..models.user import User
from ..models.audit import AuditEntry
from ..models.project import Project
from ..schemas.backup import (
    BackupInfo,
    BackupStatus,
    RestorePreview,
    SafetyCopyInfo,
    SafetyCopyPageResponse,
)
from ..services.backup import (
    MANUAL_BACKUP_MAX_COUNT,
    WITHDRAWALS_UNREAD,
    BackupNameError,
    DatabaseBusyError,
    DatabaseDamagedError,
    RestoreError,
    RestoreNotStarted,
    check_snapshot,
    create_backup,
    cleanup_old_backups,
    damaged_database_way_back,
    find_backup,
    get_backup_status,
    list_backups,
    restore_from_backup,
    validate_backup,
)
from ..services.archive_safety import MAX_ARCHIVE_EXPANDED_BYTES
from ..services.data_repairs import run_data_repairs
from ..services.restore_gate import RestoreRefused, db_gate
from ..services.restore_record import record_restore_completed
from ..services.safety_copies import (
    SafetyCopyNameError,
    find_safety_copy,
    list_safety_copies,
)
from ..services.tombstones import load_every_project

import asyncio

import json

logger = logging.getLogger(__name__)
router = APIRouter(prefix="/api/backup", tags=["backup"])

#: The ceiling on an UPLOADED backup only. A backup this app made is restored in
#: place (`/archives/{filename}/restore`) and is not bounded by it — which is the
#: whole of #971: `create_backup` has no size limit, so before that endpoint
#: existed an instance could write archives it could not read back through its own
#: UI. The limit stays for a file arriving from another machine, where the bytes
#: genuinely have to cross the wire, and it is NAMED on the Settings screen rather
#: than discovered from a 413 after the transfer.
MAX_UPLOAD_SIZE = 500 * 1024 * 1024  # 500MB


def _get_paths() -> tuple[Path, Path, Path, Path]:
    """Return (db_path, docs_dir, media_dir, backup_dir)."""
    db_path = Path(get_settings().mm_database_path)
    return db_path, get_documents_dir(), get_media_dir(), get_backup_dir()


def _free_bytes_where_a_restore_unpacks() -> int | None:
    """Free space on the disk a restore unpacks onto — the data folder, which holds
    the recordings that dominate a large backup. None when it cannot be read: the
    preview then simply says nothing about space."""
    try:
        _, _, media_dir, _ = _get_paths()
        return shutil.disk_usage(media_dir.parent).free
    except OSError:
        return None


def _withdrawal_record(db: Session):
    """#1936 — this installation's record of withdrawals, for the preview to ask of every
    participant a backup holds; `WITHDRAWALS_UNREAD` when it cannot be read. A damaged
    database is the likeliest reason to be restoring at all, so the preview still
    answers, and says what it could not check."""
    try:
        return load_every_project(db)
    except Exception:  # noqa: BLE001 — said on the preview, never a refusal
        logger.warning("Could not read the record of withdrawals for a restore preview",
                       exc_info=True)
        return WITHDRAWALS_UNREAD


#: What a researcher is told when a backup could not be written for a reason other
#: than a busy database. It used to end "Check server logs for details." — there is
#: no server log a desktop user can reach, and a full disk is the likeliest cause.
BACKUP_WRITE_FAILED = (
    "The backup could not be written. The most common cause is a full disk: check "
    "that there is free space, then try again."
)


#: Which side of the swap a refused or failed restore is on (#1140), for the dialog:
#: `not-started` — nothing was changed, so trying again is safe and the page need not
#: be held · `partway` — the data was replaced in part, so the way back is the
#: "Before a restore" backup and a second press of Restore must not be offered. A
#: failure whose side is not known carries no header, and the dialog treats it as
#: `partway`. A header rather than a structured body so `detail` stays the sentence.
RESTORE_OUTCOME_HEADER = "X-MM-Restore-Outcome"
#: The pre-restore backup's `created_at`, on a `partway` failure.
PRE_RESTORE_TAKEN_AT_HEADER = "X-MM-Pre-Restore-Taken-At"
NOT_STARTED = {RESTORE_OUTCOME_HEADER: "not-started"}

#: The restore door's own 404 (#1140): between the preview and the confirm, the
#: 4-hourly rotation or Backup now can delete the oldest automatic backup.
RESTORE_BACKUP_GONE = (
    "The restore did not start: this backup is no longer in the backups folder — it may "
    "have been deleted, or replaced by a newer automatic backup, since it was previewed. "
    "Nothing was changed."
)

#: A preview that ran out of disk while extracting the database to check it.
CHECK_NO_SPACE = (
    "There is not enough free disk space to check this backup. Nothing was changed. "
    "Free some disk space, then try again."
)


def _busy_backup_refusal(e: DatabaseBusyError, *, nothing: str) -> HTTPException:
    """#1025: a backup that cannot be complete is refused, not written.

    409, not 500: nothing is broken, and the same request succeeds once the lock is
    released. ⚠️ **Since #1044 the cause is another PROGRAM, never this app's own
    work** — the backup API reads past an export, import or merge, and this app never
    locks the database exclusively. The sentence said "most likely an import, an
    export or a merge" for one day, when it was true.
    """
    return HTTPException(409, (
        f"The backup was not taken: another program kept the database locked for the "
        f"{e.waited_seconds:.0f} seconds it waited. {nothing} If another program has "
        f"the Mixed Measures database open, close it, then try again."
    ))


def _damaged_backup_refusal(backup_dir: Path, *, nothing: str) -> HTTPException:
    """#1738: the copy of the database failed its check, so nothing was written and
    no older backup was rotated out. 409, as a busy database is: the request is
    sound and the database's state refuses it. A retry fails the same way until the
    database is replaced, so the sentence ends on the way back, not on "try again"."""
    return HTTPException(409, (
        f"The database failed its integrity check, so the backup was not saved. "
        f"{nothing} {damaged_database_way_back(backup_dir)}"
    ))


async def _stream_upload_to_temp(file: UploadFile, max_size: int = MAX_UPLOAD_SIZE) -> Path:
    """Stream an uploaded backup to a staging file with a size limit.

    Returns the staging path. Caller is responsible for cleanup.

    🔴 **Staged in the BACKUP FOLDER, not OS temp.** `restore_from_backup` already
    refuses to put its media payload in OS temp — *"commonly size-capped tmpfs"* —
    and then this function streamed the entire uploaded archive there, which on a
    typical Linux desktop means half a gigabyte of RAM. The backup folder is also
    the filesystem the restore writes into, so staging there is the same disk the
    operation needs anyway. The name cannot match `_BACKUP_NAME_RE` (leading dot,
    `.partial` suffix), so a crash mid-upload cannot leave something the backup
    list will offer to restore — the failure that left an unreadable
    `tmpouivnp8v.mmbackup` on the developer's own machine.
    """
    _, _, _, backup_dir = _get_paths()
    backup_dir.mkdir(parents=True, exist_ok=True)
    tmp_fd, tmp_path = tempfile.mkstemp(prefix=".upload_", suffix=".partial", dir=str(backup_dir))
    try:
        total = 0
        with os.fdopen(tmp_fd, "wb") as f:
            while True:
                chunk = await file.read(1024 * 1024)  # 1MB chunks
                if not chunk:
                    break
                total += len(chunk)
                if total > max_size:
                    raise HTTPException(413, (
                        f"This file is larger than {max_size // (1024*1024)} MB, which is the "
                        "limit for a backup sent from another computer. A backup this copy of "
                        "Mixed Measures made itself can be restored from Backup history with "
                        "no size limit."
                    ))
                f.write(chunk)
        return Path(tmp_path)
    except BaseException:
        # One arm, not two identical ones: every exit that is not a return must
        # remove the staging file, and a cancelled request raises BaseException.
        os.unlink(tmp_path)
        raise


@router.get("/status", response_model=BackupStatus)
async def backup_status(user: User = Depends(get_current_user)):
    """Get backup status summary. #357: includes `next_backup_at` — since #1186 the
    time the automatic loop will actually take its next backup — so the UI can render
    a freshness label instead of a stale-only amber dot."""
    _, _, _, backup_dir = _get_paths()
    settings = get_settings()
    return get_backup_status(
        backup_dir,
        interval_hours=settings.auto_backup_interval_hours,
        max_count=settings.auto_backup_max_count,
    )


@router.post("/now", response_model=BackupStatus)
async def backup_now(
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """#357: trigger an auto-prefix backup synchronously without download.

    Distinct from `POST /create` (which creates + streams a file response
    for the share-with-someone-else flow). This endpoint creates a snapshot
    that counts toward the same automatic rotation (`MM_AUTO_BACKUP_MAX_COUNT`), so
    once that is full it replaces the oldest automatic backup — and, since #1186,
    postpones the next automatic one by an interval (the loop re-reads the folder).

    Returns the updated `BackupStatus` so the frontend can immediately
    re-render the freshness label without waiting for the next polling
    tick.
    """
    db_path, docs_dir, media_dir, backup_dir = _get_paths()
    settings = get_settings()

    try:
        # Run the synchronous backup machinery in a worker thread so we
        # don't block the event loop — matches the lifespan loop's pattern.
        # Counts toward the auto rotation → same policy: video excluded.
        info = await asyncio.to_thread(
            create_backup, db_path, docs_dir, media_dir, backup_dir, "auto",
            False,  # include_video
        )
        await asyncio.to_thread(
            cleanup_old_backups, backup_dir, "auto", settings.auto_backup_max_count,
            keep=info.filename,
        )
    except FileNotFoundError as e:
        raise HTTPException(404, str(e))
    except DatabaseBusyError as e:
        raise _busy_backup_refusal(e, nothing="Nothing was saved.")
    except DatabaseDamagedError:
        raise _damaged_backup_refusal(backup_dir, nothing="No older backup was replaced.")
    except Exception as e:
        logger.error("Manual backup failed: %s", e)
        raise HTTPException(500, BACKUP_WRITE_FAILED)

    # Audit log so manual snapshots are distinguishable in the trail
    # from auto-scheduled ones.
    audit = AuditEntry(
        user_id=user.id,
        action="backup_now",
        entity_type="system",
        details=json.dumps({"filename": info.filename, "size_bytes": info.size_bytes}),
    )
    db.add(audit)
    db.commit()

    return get_backup_status(
        backup_dir,
        interval_hours=settings.auto_backup_interval_hours,
        max_count=settings.auto_backup_max_count,
    )


@router.get("/list", response_model=list[BackupInfo])
async def backup_list(user: User = Depends(get_current_user)):
    """List all backups."""
    _, _, _, backup_dir = _get_paths()
    return list_backups(backup_dir)


def _backup_or_error(
    backup_dir: Path, filename: str, *, gone: str = "That backup no longer exists.",
    headers: dict | None = None,
) -> Path:
    try:
        return find_backup(backup_dir, filename)
    except BackupNameError:
        raise HTTPException(400, "That is not a backup file.", headers=headers)
    except FileNotFoundError:
        raise HTTPException(404, gone, headers=headers)


@router.get("/archives/{filename}")
def backup_download(
    filename: str,
    user: User = Depends(get_current_user),
):
    """Download a backup already in the backup folder (#971).

    The folder is not reachable from the app, and on the desktop build it sits
    under the OS's per-user application data — so without this the only way to get
    a copy of an existing backup onto another machine is to find the folder in a
    file manager. The name is ASCII by construction (`_BACKUP_NAME_RE`), so it is
    safe in Content-Disposition as it stands.
    """
    _, _, _, backup_dir = _get_paths()
    path = _backup_or_error(backup_dir, filename)
    return FileResponse(
        path=str(path),
        media_type="application/octet-stream",
        filename=path.name,
    )


@router.post("/archives/{filename}/validate", response_model=RestorePreview)
def backup_validate_local(
    filename: str,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Preview a backup already in the backup folder, without uploading it (#971).

    ⚠️ **This door is required, not a convenience.** A restore is confirmed from
    the preview — what it contains, when it was taken, whether video was excluded
    — so a restore path whose preview still had to go through a 500 MB upload
    would hit the same wall one step earlier.

    `def`, not `async def`: `validate_backup` opens the archive, extracts the
    database and runs an integrity check, all blocking (#837).
    """
    _, _, _, backup_dir = _get_paths()
    path = _backup_or_error(backup_dir, filename)
    try:
        # A backup in this app's own folder is not held to the 20 GB unpacking cap
        # that guards a file from outside (#1036 a).
        return validate_backup(
            path, expansion_limit=None, free_bytes=_free_bytes_where_a_restore_unpacks(),
            withdrawals=_withdrawal_record(db),
        )
    except ValueError as e:
        raise HTTPException(400, str(e))
    except OSError as e:
        if e.errno == errno.ENOSPC:
            raise HTTPException(507, CHECK_NO_SPACE)
        raise


@router.post("/archives/{filename}/restore")
def backup_restore_local(
    filename: str,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Restore from a backup already in the backup folder (#971).

    🔴 **The defect this closes is that the app could write backups it could not
    read back.** `create_backup` has no size cap; restore accepted only an
    UPLOAD, capped at 500 MB — and the complete backup, the one a careful
    researcher takes by hand before something risky, is the likeliest to exceed
    it, because the automatic ones exclude video to stay small. Restoring in place
    has no ceiling: nothing crosses the wire, nothing is copied, and — since
    #1036 (a) — the 20 GB unpacking cap that guards a file from outside does not
    apply either. Free disk space is the only limit, and the preview states it.

    🔴 **It also makes the app's own disaster-recovery instruction followable.**
    When a restore fails partway, `RestoreError` tells the researcher their data
    was saved to a named backup and to *"restore that file from the backups
    folder"* — an instruction for which, until this endpoint, there was no
    mechanism. That sentence fires at the single worst moment there is.

    `def`, not `async def`: the whole restore is blocking file I/O (#837).
    """
    _, _, _, backup_dir = _get_paths()
    # Refused BEFORE the gate: "that is not a backup" must not first stop every
    # other request and tear down the connection pool.
    path = _backup_or_error(backup_dir, filename, gone=RESTORE_BACKUP_GONE, headers=NOT_STARTED)
    return _restore_in_place(
        path, db=db, user_id=user.id,
        audit_details={"filename": path.name, "source": "backup_folder"},
        # This app wrote it: not held to the 20 GB cap that guards a file from
        # outside (#1036 a). That cap refused the full backups — the ones carrying
        # recordings — including the "Before a restore" copy a failed restore says
        # to restore from here.
        expansion_limit=None,
    )


def _restore_in_place(
    zip_path: Path,
    *,
    db: Session,
    user_id: int,
    audit_details: dict,
    expansion_limit: int | None = MAX_ARCHIVE_EXPANDED_BYTES,
) -> dict:
    """The restore both doors run, inside the database gate (#1024).

    🔴 **The order is the fix.** Take the gate (no new request is admitted, and every
    one already running finishes) → write the audit row → close this request's
    session → dispose the pool → swap the files → dispose AGAIN. The gate is what
    keeps a connection from being opened against the old file during the restore;
    the second dispose is for a door the gate does not know about, because after a
    swap a connection opened before it answers with the replaced database — silently,
    on POSIX, and for as long as it stays pooled.

    ⚠️ **Nothing may open the ENGINE between the first dispose and the swap.**
    `restore_from_backup` reads through raw connections of its own
    (`open_raw_connection`), each closed before it returns — including the
    migration that brings an older backup to this version (#1026), which runs on
    the STAGED file before the swap, so what is swapped in is already current.

    After the swap, still inside the gate, the restored database gets the same
    data repairs startup gives every database it opens (#1026) — otherwise a backup
    from before a repair shipped would stay unrepaired until the next relaunch —
    and a `restore_completed` record of where it came from (#1084 c).

    A synchronous function: the local door is a `def` endpoint and the upload door
    hands this to a worker thread, so the wait for the gate never blocks the event
    loop — which is what lets the requests it refuses be answered at all.
    """
    db_path, docs_dir, media_dir, backup_dir = _get_paths()
    try:
        with db_gate.exclusive():
            # Audited before the restore, into the database about to be replaced.
            # `source` tells the two doors apart in a trail that would otherwise
            # show the same action twice.
            db.add(AuditEntry(
                user_id=user_id,
                action="restore_started",
                entity_type="system",
                details=json.dumps(audit_details),
            ))
            started_recorded = True
            try:
                db.commit()
            except DatabaseError as e:  # `OperationalError` is one
                # Before anything: another program holds the write lock (#1140). It
                # reached the generic arm as SQLAlchemy's own text and a URL.
                db.rollback()
                if isinstance(e, OperationalError) and "locked" in str(e).lower():
                    raise RestoreNotStarted(
                        "The restore did not start: another program is writing to the "
                        "Mixed Measures database. Nothing was changed. Close any other "
                        "program that has the database open, then restore again.",
                        status_code=409,
                    ) from e
                # 🔴 #1741: a page this write needed is DAMAGED (5 of 199 measured,
                # `database disk image is malformed`, which reached the generic arm
                # with the SQL in its sentence). The restore is the way out of that,
                # so it goes ahead without the started row — the restored database's
                # `restore_completed` says so. Anything else keeps its refusal.
                damage = check_snapshot(db_path)
                if damage is None:
                    raise RestoreNotStarted(
                        f"The restore did not start: it could not be recorded ({e.orig}). "
                        "Nothing was changed."
                    ) from e
                logger.error(
                    "The restore could not be recorded in the damaged database (%s); "
                    "restoring without that record", damage,
                )
                started_recorded = False
            db.close()
            engine.dispose()
            try:
                pre_restore_info = restore_from_backup(
                    zip_path, db_path, docs_dir, media_dir, backup_dir,
                    expansion_limit=expansion_limit,
                )
            except _STOPPED_BEFORE_THE_SWAP as e:
                # #1202: the database that holds `restore_started` is still the live
                # one, so the stop is recorded beside it — before the dispose below,
                # still inside the gate. Never raises. With no started row (#1741, a
                # damaged database) there is nothing to pair, and no way to write.
                if started_recorded:
                    _record_a_restore_that_did_not_start(audit_details, user_id, e)
                raise
            finally:
                # Whether the swap finished or failed partway, the file may have
                # changed under the pool.
                engine.dispose()
            # On the NEW file (the pool was just emptied), before anyone else is let
            # in. Neither raises: the files are already swapped, and the restore must
            # still report that it succeeded.
            run_data_repairs(SessionLocal)
            _record_the_restore_in_the_restored_database(
                audit_details, pre_restore_info, started_recorded=started_recorded,
            )
        return {
            "status": "restored",
            "pre_restore_backup": pre_restore_info.filename,
            # So the finished screen can say WHEN the undo point was taken, in the
            # words Backup history uses for it, rather than print a filename.
            "pre_restore_taken_at": pre_restore_info.created_at,
            # #1741: that backup holds a database that had already failed its check —
            # kept, but no way back, so the screen must not call it one.
            "pre_restore_database_damaged": pre_restore_info.database_damaged,
        }
    except RestoreRefused as e:
        # Nothing was changed: another restore holds the gate, or other work did
        # not finish in time. 409, not 503 — the request was understood and it is
        # the state of THIS install that refuses it.
        raise HTTPException(409, str(e), headers=NOT_STARTED)
    except DatabaseBusyError as e:
        # #1025: the pre-restore backup is taken before anything is staged or
        # swapped, and it is complete or refused — only another program's lock
        # can refuse it (#1044).
        raise HTTPException(409, (
            f"The restore did not start: another program kept the database locked for "
            f"the {e.waited_seconds:.0f} seconds it waited, so the backup of your current "
            f"data that a restore takes first could not be made. Nothing was changed. "
            f"If another program has the Mixed Measures database open, close it, then "
            f"try again."
        ), headers=NOT_STARTED)
    except ValueError as e:
        raise HTTPException(400, str(e), headers=NOT_STARTED)
    except FileNotFoundError as e:
        raise HTTPException(404, str(e), headers=NOT_STARTED)
    except RestoreNotStarted as e:
        # #1036 d: stopped BEFORE the swap — said as such, never as "failed partway".
        # #1140: with its own status (400 unreadable · 404 gone · 409 another program ·
        # 507 a full disk) and the header saying a second try is safe.
        logger.error("Restore stopped before replacing anything: %s", e)
        raise HTTPException(e.status_code, str(e), headers=NOT_STARTED)
    except RestoreError as e:
        # #550: name the escape hatch rather than pointing at server logs — and
        # since #971 that instruction is one a researcher can actually follow,
        # from the same Backup history list they started in.
        # #1140: by what Backup history SHOWS, never the filename — its digits are
        # UTC and disagreed with every row by the zone offset. The time rides a
        # header, for the dialog to say in the list's own words.
        logger.error("Restore failed: %s", e)
        headers = {RESTORE_OUTCOME_HEADER: "partway"}
        if e.database_damaged:
            # #1741: the "Before a restore" backup holds the damaged database, which
            # cannot be restored — so no time rides the header (the dialog would word
            # it as the way back) and the sentence names the way that works.
            raise HTTPException(500, (
                "Restore failed partway. Your data before the restore was already damaged, "
                "so the “Before a restore” backup holds it as it was and cannot be restored. "
                "Restore the same backup again from Backup history to finish."
            ), headers=headers)
        if e.pre_restore_taken_at:
            headers[PRE_RESTORE_TAKEN_AT_HEADER] = e.pre_restore_taken_at
        raise HTTPException(500, (
            "Restore failed partway. Your data as it was before the restore was saved "
            "first, as the latest “Before a restore” backup in Backup history — restore "
            "that backup to return to the prior state."
        ), headers=headers)
    except Exception as e:
        # Every known failure has its own arm above, so which side of the swap this
        # is on is not known here — and "check the server logs" sent a desktop user
        # to a log they cannot reach. Say what IS known: where the way back would be.
        logger.error("Restore failed: %s", e)
        raise HTTPException(500, (
            f"The restore failed ({type(e).__name__}: {e}). If it had begun replacing "
            "your data, a “Before a restore” backup of it is in Backup history."
        ))


#: What `restore_from_backup` raises when it stopped before replacing anything — the
#: exceptions the router answers with `not-started` (the arms above). `RestoreError`
#: (partway) is not among them: the database holding `restore_started` may no longer
#: be the live one.
_STOPPED_BEFORE_THE_SWAP = (
    RestoreNotStarted, RestoreRefused, DatabaseBusyError, ValueError, FileNotFoundError,
)


def _record_a_restore_that_did_not_start(audit_details: dict, user_id: int, error: BaseException) -> None:
    """Pair `restore_started` with `restore_not_started` when the restore stopped
    before the swap (#1202).

    The started row is committed before `restore_from_backup` runs its own checks, so
    a refused restore — a backup gone or damaged, a full disk, another program holding
    the file, a restore running in another process — left a trail that read exactly
    like a restore that died partway. Nothing was swapped, so the live database is the
    one holding the started row, and `user_id` still names the same person in it.

    Never raises, and never replaces the refusal being reported: when the refusal was
    another program's lock, this write waits out SQLite's busy timeout and fails too,
    and that is logged, not raised.
    """
    try:
        with SessionLocal() as session:
            session.add(AuditEntry(
                user_id=user_id,
                action="restore_not_started",
                entity_type="system",
                details=json.dumps({
                    **audit_details,
                    "error": type(error).__name__,
                    "reason": str(error)[:500],
                }),
            ))
            session.commit()
    except Exception as e:
        logger.warning("A restore did not start, and that could not be recorded: %s", e)


def _record_the_restore_in_the_restored_database(
    audit_details: dict, pre_restore_info, *, started_recorded: bool = True,
) -> None:
    """Write `restore_completed` into the database that was just swapped in (#1084 c),
    after the second dispose, still inside the gate. The writer is shared with the
    crash dialog's restore (#1742): `services/restore_record.py::record_restore_completed`
    says what the record holds and why. Never raises."""
    record_restore_completed(
        SessionLocal, audit_details, pre_restore_info, started_recorded=started_recorded,
    )


@router.delete("/archives/{filename}", status_code=204)
def backup_delete(
    filename: str,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Permanently delete one backup.

    Only the `auto` rotation deletes anything on its own — `manual` and
    `pre_restore` accumulate for the life of the install, and `pre_withdrawal` is
    kept deliberately (it is the only recovery point for an irreversible removal
    of a real person's data). Without this the folder can only ever grow, and it
    is not reachable from the app to prune by hand.
    """
    _, _, _, backup_dir = _get_paths()
    path = _backup_or_error(backup_dir, filename)
    try:
        size = path.stat().st_size
        path.unlink()
    except FileNotFoundError:
        raise HTTPException(404, "That backup no longer exists.")
    except OSError as e:
        # Windows refuses to delete a file another program has open.
        logger.warning("Could not delete backup %s: %s", path.name, e)
        raise HTTPException(
            409,
            "The backup could not be deleted. If it is open in another program, "
            "close it and try again.",
        )

    db.add(AuditEntry(
        user_id=user.id,
        action="backup_deleted",
        entity_type="system",
        details=json.dumps({"filename": path.name, "size_bytes": size}),
    ))
    db.commit()


#: How many safety copies one request returns by default (#978). It bounds the
#: ARCHIVES OPENED as well as the rows rendered — a manifest read is a zip open,
#: and the developer's own folder holds 1,954 copies, measured at 1.37 s and
#: ~3,900 tab stops when every row was returned. Generous enough that a real
#: working folder is never truncated; the totals beside the page stay true either
#: way, and the client can ask for all of them.
SAFETY_COPY_PAGE_SIZE = 50


@router.get("/safety-copies", response_model=SafetyCopyPageResponse)
def safety_copy_list(
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
    # Appended LAST + bare default (direct-call positional safety, per the
    # backend test conventions): a `Query(...)` default leaks its sentinel object
    # into direct-call endpoint tests.
    limit: int | None = SAFETY_COPY_PAGE_SIZE,
):
    """List the copies of projects taken before a merge or an overwrite (#919).

    Returns the newest `limit` copies with the TRUE totals beside them (#978);
    `limit=0` or a negative value means every copy.

    `def`, not `async def`: it opens each returned copy's archive to read its
    manifest, which is blocking file I/O (#837).
    """
    _, _, _, backup_dir = _get_paths()
    page = list_safety_copies(backup_dir, limit=limit if limit and limit > 0 else None)
    # Every project's identity, not only this user's: the question is whether the
    # project still exists here at all, which is what makes a copy the only one.
    # Bounded by the number of projects, so no id list reaches `.in_()`.
    present = {u for (u,) in db.query(Project.project_uuid) if u}
    return SafetyCopyPageResponse(
        copies=[
            SafetyCopyInfo(
                filename=c.filename,
                act=c.act,
                taken_at=c.taken_at,
                size_bytes=c.size_bytes,
                project_name=c.project_name,
                project_in_app=(c.project_uuid in present) if c.project_uuid else None,
                readable=c.readable,
            )
            for c in page.copies
        ],
        total_count=page.total_count,
        total_bytes=page.total_bytes,
        truncated=page.truncated,
    )


def _safety_copy_or_error(backup_dir: Path, filename: str) -> Path:
    try:
        return find_safety_copy(backup_dir, filename)
    except SafetyCopyNameError:
        raise HTTPException(400, "That is not a safety copy.")
    except FileNotFoundError:
        raise HTTPException(404, "That safety copy no longer exists.")


@router.get("/safety-copies/{filename}")
def safety_copy_download(
    filename: str,
    user: User = Depends(get_current_user),
):
    """Download a safety copy, so it can be brought back through Import.

    The backup folder is not shown anywhere in the app, and on the desktop build
    it is under the OS's per-user application data — without this the recovery
    instruction names a file nobody can reach. The name is ASCII by construction
    (`_NAME_RE`), so it is safe in Content-Disposition as it stands.
    """
    _, _, _, backup_dir = _get_paths()
    path = _safety_copy_or_error(backup_dir, filename)
    return FileResponse(
        path=str(path),
        media_type="application/octet-stream",
        filename=path.name,
    )


@router.delete("/safety-copies/{filename}", status_code=204)
def safety_copy_delete(
    filename: str,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Permanently delete one safety copy. Nothing deletes them automatically."""
    _, _, _, backup_dir = _get_paths()
    path = _safety_copy_or_error(backup_dir, filename)
    try:
        size = path.stat().st_size
        path.unlink()
    except FileNotFoundError:
        raise HTTPException(404, "That safety copy no longer exists.")
    except OSError as e:
        # Windows refuses to delete a file another program has open.
        logger.warning("Could not delete safety copy %s: %s", path.name, e)
        raise HTTPException(
            409,
            "The safety copy could not be deleted. If it is open in another "
            "program, close it and try again.",
        )

    db.add(AuditEntry(
        user_id=user.id,
        action="safety_copy_deleted",
        entity_type="system",
        details=json.dumps({"filename": path.name, "size_bytes": size}),
    ))
    db.commit()


@router.post("/create")
def backup_create(
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
    # Appended LAST + bare default (direct-call positional safety).
    include_video: bool = True,
):
    """Create a manual backup and stream it as a download.

    Manual downloads default to a FULL backup including video; pass
    include_video=false for a lighter archive (the auto rotation is always
    video-less — slab 5 policy).

    `def`, not `async def` (#1025): the body awaits nothing, so as `async` it ran
    the whole backup — and, since #1025, its wait for a busy database — ON the event
    loop, and no other request was answered until it finished.
    """
    db_path, docs_dir, media_dir, backup_dir = _get_paths()

    try:
        info = create_backup(
            db_path, docs_dir, media_dir, backup_dir, "manual", include_video=include_video
        )
    except FileNotFoundError as e:
        raise HTTPException(404, str(e))
    except DatabaseBusyError as e:
        raise _busy_backup_refusal(e, nothing="Nothing was saved or downloaded.")
    except DatabaseDamagedError:
        raise _damaged_backup_refusal(
            backup_dir, nothing="Nothing was downloaded, and no older backup was replaced.",
        )
    except Exception as e:
        logger.error("Backup creation failed: %s", e)
        raise HTTPException(500, BACKUP_WRITE_FAILED)

    # #982: this type never rotated, and its server copy is a DUPLICATE — the file
    # is streamed to the researcher's downloads below, and this is the one type
    # that includes video by default. Rotating AFTER the create is safe because the
    # rotation is TOLD which archive this response is about to stream (#1199): "the
    # newest N always includes it" was false under a clock set back, and the response
    # then streamed a deleted file (a 500 after the audit row said it was created).
    try:
        cleanup_old_backups(backup_dir, "manual", MANUAL_BACKUP_MAX_COUNT, keep=info.filename)
    except Exception as e:
        # Never fail a backup over failing to delete an older one.
        logger.warning("Could not rotate old manual backups: %s", e)

    # Audit log
    audit = AuditEntry(
        user_id=user.id,
        action="backup_created",
        entity_type="system",
        details=json.dumps({"filename": info.filename, "size_bytes": info.size_bytes}),
    )
    db.add(audit)
    db.commit()

    backup_path = backup_dir / info.filename
    timestamp = info.created_at.replace(":", "").replace("-", "")[:15]
    download_name = f"mixedmeasures_backup_{timestamp}.mmbackup"

    return FileResponse(
        path=str(backup_path),
        media_type="application/octet-stream",
        filename=download_name,
    )


@router.post("/validate", response_model=RestorePreview)
async def backup_validate(
    file: UploadFile,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Validate an uploaded .mmbackup file and return a restore preview.

    `async` only for the upload. The validation — extracting the database and
    running an integrity check — runs in a worker thread: it ran ON the event loop,
    freezing every other request (the packaged app's `/health` probe included) for
    as long as it took, the #1022 class the in-folder door's `def` already avoided.
    The record of withdrawals (#1936) is read in that thread too.
    """
    tmp_path = await _stream_upload_to_temp(file)

    def preview():
        return validate_backup(
            tmp_path, free_bytes=_free_bytes_where_a_restore_unpacks(),
            withdrawals=_withdrawal_record(db),
        )

    try:
        return await asyncio.to_thread(preview)
    except ValueError as e:
        raise HTTPException(400, str(e))
    except OSError as e:
        if e.errno == errno.ENOSPC:
            raise HTTPException(507, CHECK_NO_SPACE)
        raise
    finally:
        os.unlink(tmp_path)


@router.post("/restore")
async def backup_restore(
    file: UploadFile,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Restore from an uploaded .mmbackup file.

    Creates a pre-restore safety backup, then replaces the database, documents and
    media — through `_restore_in_place`, the same gated routine as the local door.

    `async` only for the upload: the restore itself runs in a worker thread. It used
    to run ON the event loop, which froze every other request for the whole restore
    and protected nothing — sync endpoints already in the threadpool, and the
    consensus sweep's thread, kept their connections to the old file (#1024).
    """
    # The upload's own refusals come before anything too, and say so to the dialog
    # (#1140) — a 5xx without the header is read there as "may have begun".
    try:
        tmp_path = await _stream_upload_to_temp(file)
    except HTTPException as e:
        raise HTTPException(e.status_code, e.detail, headers=NOT_STARTED) from e
    except OSError as e:
        if e.errno == errno.ENOSPC:
            raise HTTPException(507, (
                "The restore did not start: there is not enough free disk space to receive "
                "the backup. Nothing was changed. Free some disk space, then try again."
            ), headers=NOT_STARTED) from e
        raise
    try:
        return await asyncio.to_thread(
            _restore_in_place, tmp_path, db=db, user_id=user.id,
            audit_details={"filename": file.filename, "source": "upload"},
        )
    finally:
        if tmp_path.exists():
            os.unlink(tmp_path)
