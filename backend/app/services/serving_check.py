"""Can this database answer the app's first requests? Asked once, at the end of startup
(#1742, its second half, 2026-12-10).

MEASURED 2026-12-10 (a scratch encrypted install, every one of its 201 pages damaged in
turn, the real engine started twice on each — the internal design notes):
on 12 pages the startup SUCCEEDED — the startup repairs that met the damage log it and go
on, by design — and the app could then do nothing, on every relaunch. On 6 the first
request failed (`/api/auth/status`, at `ensure_default_user` or `create_session`); on 6
the Dashboard's project list did, and every request after it on that connection failed
too, Settings included: once a page fails its check, SQLCipher keeps the failure as the
connection's error, which reaches Python as `MemoryError` (SQLite's out-of-memory code).
The window opened onto an app in which nothing worked and no dialog said why — so the
crash dialog's *Restore the newest backup* could never be reached.

So the startup makes those reads itself, inside ONE transaction it rolls back, through
the very functions the requests use, so they cannot drift apart: the default coder
(`auth.default_user_query`), a new session (`auth.new_session_row`, inserted and flushed),
that session read back (`auth.session_by_id_query`), and the Dashboard's list
(`routers/projects.py::project_list_response`). A fresh database's default coder is made
inside the same rolled-back transaction, as the first request would make it.

What a failure there means:
- the driver's words for damage (#953's, `database.unreadable_database_kind`) — the
  unreadable-database startup failure, with its kind, so the dialog offers the restore;
- "database is locked" — another program: the start goes on (it never stopped a start
  before, and the insert takes the write lock, so this must not start doing so);
- anything else a database read can raise, `MemoryError` included — the FILE is asked,
  through the restore's own check (`backup.check_snapshot`, on a connection of its own):
  damage it finds is the unreadable-database failure; none, and the start goes on;
- any other exception keeps its own framing.

⚠️ It checks what the first SCREEN needs, never the whole file: a database damaged
elsewhere opens and works, and its damage is reported where it is met — since #1738 its
backups are refused and Settings says so, and #1741 made the restore from there work.
"""
import logging
from pathlib import Path

from sqlalchemy.exc import DatabaseError, OperationalError

from ..auth import DEFAULT_CODER_NAME, default_user_query, new_session_row, session_by_id_query
from ..database import (
    UNREADABLE_LOCKED,
    damaged_at_startup,
    driver_message,
    unreadable_at_startup,
    unreadable_database_kind,
)
from ..models.user import User

logger = logging.getLogger(__name__)


def _first_requests(db) -> None:
    """The reads the app's first screen makes — through the requests' own functions."""
    from ..routers.projects import project_list_response

    user = default_user_query(db).first()
    if user is None:
        # A fresh database: the first request makes the default coder.
        user = User(username=DEFAULT_CODER_NAME, password_hash="-", is_admin=True)
        db.add(user)
        db.flush()
    row = new_session_row(user.id)
    db.add(row)
    db.flush()
    session_by_id_query(db, row.id).first()
    project_list_response(db, user)


def _quietly(*steps) -> None:
    """A damaged database can refuse these too; none may mask the cause being reported."""
    for step in steps:
        try:
            step()
        except Exception:  # noqa: BLE001
            pass


def check_the_first_request(session_factory, db_path: Path) -> None:
    """Make the first screen's reads; refuse a database they find damaged."""
    db = session_factory()
    try:
        _first_requests(db)
    except (DatabaseError, MemoryError) as exc:
        # The connection that met the failure is DISCARDED, never pooled: SQLCipher keeps a
        # failed page check as that connection's error, and the next request to borrow it
        # would fail whatever it read. Released before the file is asked.
        _quietly(db.invalidate)
        words = driver_message(exc) if isinstance(exc, DatabaseError) else ""
        if unreadable_database_kind(words) is not None:
            raise unreadable_at_startup(db_path, words) from exc
        if isinstance(exc, OperationalError) and UNREADABLE_LOCKED in words:
            logger.warning("The startup check of the first requests could not run: %s", exc)
            return
        # Not the driver's words for damage (SQLCipher's MemoryError among them): ask the
        # file, on a connection of its own, as a restore would.
        from .backup import check_snapshot

        problem = check_snapshot(db_path)
        if problem is None:
            logger.warning("The startup check of the first requests failed (%r), and the "
                           "database passed its integrity check: starting anyway", exc)
            return
        raise damaged_at_startup(db_path, problem) from exc
    finally:
        _quietly(db.rollback, db.close)
