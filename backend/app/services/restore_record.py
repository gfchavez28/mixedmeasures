"""The `restore_completed` record a restore writes into the database it swapped in.

One writer for both kinds of restore: the two doors of the running app
(`routers/backup.py::_restore_in_place`, #1084 c) and the crash dialog's *Restore the
newest backup* (`services/startup_restore.py`, #1742) — so the record cannot say one
thing for one door and something else for the other.
"""
import json
import logging

from ..models.audit import AuditEntry

logger = logging.getLogger(__name__)


def record_restore_completed(
    session_factory, audit_details: dict, pre_restore_info, *, started_recorded: bool = True,
) -> None:
    """Write `restore_completed` into the database that was just swapped in (#1084 c).

    `restore_started` is written BEFORE the swap, into the database being replaced —
    which is right for the pre-restore backup, whose own trail then says why it was
    taken. But it left the restored install's trail silent: its history ended wherever
    the backup was taken, with nothing saying the data had been brought back, from
    which backup, or where the replaced state went. That is a provenance gap
    (question 3), closed here after the swap.

    ⚠️ `user_id` is None: the restoring user's id belongs to the REPLACED database, and
    in the restored one the same number may be someone else. Never raises — the files
    are already swapped, and the restore succeeded. `session_factory` is the caller's
    (the router's module-level `SessionLocal`, which its tests replace), opened AFTER
    the swap, so it reaches the new file.

    #1741: when the replaced database was damaged, the record says so — that the
    "Before a restore" backup holds it as it was, and, when the damage stopped it, that
    no `restore_started` row could be written there. #1742: and when it could not be
    opened at all (damaged at its start, or another installation's). Each key appears
    only when true, so every earlier record reads as before.
    """
    try:
        details = {**audit_details, "pre_restore_backup": pre_restore_info.filename}
        if pre_restore_info.database_damaged:
            details["pre_restore_database_damaged"] = True
        if getattr(pre_restore_info, "database_unopened", False):
            details["pre_restore_database_unopened"] = True
        if not started_recorded:
            details["restore_started_recorded"] = False
        with session_factory() as session:
            session.add(AuditEntry(
                user_id=None,
                action="restore_completed",
                entity_type="system",
                details=json.dumps(details),
            ))
            session.commit()
    except Exception as e:  # noqa: BLE001 — see the docstring: the restore succeeded
        logger.warning(
            "The restore succeeded, but its record could not be written into the "
            "restored database: %s", e,
        )
