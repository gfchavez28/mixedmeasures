from sqlalchemy import create_engine, event
from sqlalchemy.exc import DisconnectionError
from sqlalchemy.orm import sessionmaker, DeclarativeBase
from sqlalchemy.pool import StaticPool
from contextlib import contextmanager
from pathlib import Path
import logging
import os
import re
import time
from datetime import datetime, timezone
from .config import get_settings, get_backup_dir, resource_base
from .startup_errors import FatalStartupError, emit_startup_phase

logger = logging.getLogger(__name__)

settings = get_settings()


# --- SQLCipher key management (packaging P4, Phase 1) -----------------------
# A 256-bit key is 64 hex characters. The raw-key PRAGMA form `PRAGMA key =
# "x'<64 hex>'"` skips PBKDF2 (correct for a random key, not a passphrase) and
# is injection-safe precisely because the value is validated to be hex-only.
_HEX256_RE = re.compile(r"\A[0-9a-fA-F]{64}\Z")


class KeyProvider:
    """Source of the raw SQLCipher database key (64 hex chars = 256 bits).

    The cipher-key *source* lives behind this interface so it is swappable
    without touching get_engine or the raw-connect sites. Phase 1 ships only
    the env-var stub below; Phase 3 adds the Model-A OS-keychain provider
    (macOS Keychain / Windows DPAPI / Linux libsecret) behind the same shape.
    """

    def get_key_hex(self) -> str:  # pragma: no cover - interface
        raise NotImplementedError


class EnvKeyProvider(KeyProvider):
    """Reads the key from MM_ENCRYPTION_KEY (64 hex chars). Test/dev stub.

    Raises a clear error rather than booting an encrypted engine with a missing
    or malformed key — failing loud here beats an opaque "file is not a
    database" later.
    """

    def get_key_hex(self) -> str:
        key = os.environ.get("MM_ENCRYPTION_KEY", "").strip()
        if not _HEX256_RE.match(key):
            raise RuntimeError(
                "Encryption is enabled but MM_ENCRYPTION_KEY is missing or not a "
                "64-hex-char (256-bit) key. Phase 1 sources the key from this env "
                "var; the OS-keychain provider lands in Phase 3."
            )
        return key.lower()


_key_provider: KeyProvider = EnvKeyProvider()


def set_key_provider(provider: KeyProvider) -> None:
    """Swap the key source (Phase 3 keychain provider; tests).

    Rebuild the engine after calling — get_engine reads the provider only at
    engine-build time, so an already-built engine keeps its original key.
    """
    global _key_provider
    _key_provider = provider


class PreMigrationBackupError(FatalStartupError):
    """The pre-migration backup was ATTEMPTED and failed (#692).

    Sibling of ``DatabaseUnreadableError`` and raised for the same reason: the
    startup migration is the only destructive path in the app, and this backup is
    its only guard. It used to be best-effort — every exception was swallowed to a
    ``logger.warning`` and ``command.upgrade()`` ran on the very next line — so the
    guard was absent precisely in the disk-full scenario it exists for. In a
    packaged Electron app a warning is not a user-visible event, so the failure was
    invisible as well as unhandled.

    ⚠️ This is NOT raised when there is simply nothing to back up. A new or empty
    database returns ``None`` from ``_backup_database`` and the migration proceeds
    normally — that distinction is the whole fix, because the old code collapsed
    "skipped, nothing at risk" and "attempted, failed, data at risk" into the same
    ``None`` and left the caller unable to tell them apart.

    ⚠️ Its message is USER-FACING (#716): it is shown verbatim in the packaged app's
    crash dialog, which is what `FatalStartupError` membership means. Keep it written
    as guidance a researcher can act on, not as a diagnostic.
    """


class DatabaseUnreadableError(FatalStartupError):
    """The database file exists and is non-empty but could not be opened.

    Raised instead of silently treating the file as "fresh." Under encryption
    (SQLCipher) this is the wrong/missing-key case; without encryption it means
    corruption. Either way the startup migration MUST NOT proceed — baselining
    over an unreadable-but-real database would destroy data (packaging plan
    Phase 0.5). This is a latent data-loss guard independent of encryption.

    ⚠️ Two messages ride this type (#953). `_get_current_revision` raises a
    DIAGNOSTIC, because the restore reads backups through it and puts its text in
    a restore's own sentence (`services/backup.py::_bring_to_this_version`); the
    startup callers re-raise with `unreadable_database_guidance`, which is what the
    crash dialog shows.
    """


class MigrationFailedError(FatalStartupError):
    """A PENDING startup migration failed, and was rolled back (#1312).

    The message can say "nothing has been changed" only because `alembic/env.py` runs
    the whole chain, DDL and the foreign-key check included, in ONE transaction:
    before #1312 a failure kept its DDL and the next launch failed on "duplicate
    column". Composed by `migration_failed_guidance`. Raised only when a migration was
    pending — at head nothing is being updated, so that failure keeps the generic
    framing rather than claim an update was undone.
    """


class NewerDatabaseError(FatalStartupError):
    """The database records a revision these scripts do not contain (#1476).

    A NEWER build wrote it: an older version reinstalled, or an old AppImage or `.app`
    still on disk, started on data a later one had updated. It is refused before the
    phase line and before the pre-migration copy, because nothing here can update it —
    `command.upgrade` fails on *Can't locate revision*. Until #1476 the case read as
    pending, so every such launch announced an update, wrote a full copy (rotating out
    the older ones, the only way back to the older schema) and then showed
    `migration_failed_guidance`, which says the opposite of what is true. Composed by
    `newer_database_guidance`; classified by `classify_revision`, the restore's own
    classifier (#1026).
    """


#: The driver's own words for the four causes behind an unreadable database —
#: MEASURED 2026-10-12 with `sqlite3` and `sqlcipher3` on scratch files (#953). The
#: startup guidance keys on them, so `test_unreadable_database_guidance.py` binds
#: each one for real: a driver that rewords one fails there, not in a dialog.
UNREADABLE_LOCKED = "database is locked"  # another program holds it (after 5 s)
UNREADABLE_NO_ACCESS = "unable to open database file"  # permissions; a folder at the path
UNREADABLE_DAMAGED = "database disk image is malformed"  # damage, key correct
#: Wrong key, a database from another installation, an encrypted file in a plaintext
#: install (or the reverse), garbage — the driver cannot tell these apart.
UNREADABLE_NOT_A_DATABASE = "file is not a database"

#: Where the crash dialog sends a researcher whose database will not open (#953). A
#: private address, because the message carries a path — and the website's privacy
#: page already names it beside GitHub Issues.
HELP_CONTACT = "contact@mixedmeasures.com"


def driver_message(err: BaseException) -> str:
    """The database driver's own words: SQLAlchemy wraps them in `.orig`."""
    return str(getattr(err, "orig", None) or err).strip()


def unreadable_database_guidance(
    db_path: Path, driver_text: str, *, known_damaged: bool = False,
) -> str:
    """What the crash dialog says when the database will not open (#953).

    ONE line, at most `startup_errors.MAX_FATAL_MESSAGE_CHARS`, cut from the END —
    so the file, its size and the driver's words go LAST, and the guidance leaves
    room for a long path (`test_unreadable_database_guidance.py` holds it to that).

    🔴 **No do-it-yourself restore, by decision (2026-10-12).** Renaming the file
    and restoring a backup from Settings works, but a `-wal` left beside the renamed
    file is replayed into the new one, the old projects' files sit under the numbers
    a new project takes until the restore runs (#1185), and a Windows install may
    have no backup at all (#1186). The crash dialog offers *Restore the newest backup*
    instead (#1742's second half, 2026-12-10) on the two kinds `unreadable_database_kind`
    names, which `unreadable_at_startup` marks; the shell adds its own sentence about
    the button, so these words stay true where no button is offered.
    Unlike the shell's key messages
    (`electron/key-manager.js::startFreshAdvice`), this one does NOT say to rename
    the folder: the key here is fine, so the backups in the folder are the way
    back, and a fresh folder would mint a key that cannot open them.

    `known_damaged` (#1742): the damage was established another way — the startup
    check asked `integrity_check` after a read failed in words that are not the
    driver's for damage (SQLCipher's `MemoryError`) — so the damaged sentence is
    right whatever `driver_text` says. `driver_text` is then that check's problem.
    """
    if known_damaged:
        driver_text = " ".join(str(driver_text).split())[:200]
    if UNREADABLE_LOCKED in driver_text and not known_damaged:
        lead = (
            "Another program has the Mixed Measures database open, so it could not be "
            "read. Nothing has been changed. Close the other program (a backup, sync or "
            "security tool, or another copy of Mixed Measures) and open Mixed Measures again."
        )
    elif UNREADABLE_NO_ACCESS in driver_text and not known_damaged:
        lead = (
            "Mixed Measures is not allowed to open its database file. Nothing has been "
            "changed. Check that your account can read and change the file and that "
            "security software is not blocking it, then open Mixed Measures again."
        )
    else:
        if known_damaged or UNREADABLE_DAMAGED in driver_text:
            what = "The Mixed Measures database is damaged and could not be read."
        elif UNREADABLE_NOT_A_DATABASE in driver_text:
            what = (
                "The Mixed Measures database could not be read: it may be damaged, or "
                "copied from another computer or installation (it opens only with the "
                "key it was made with)."
            )
        else:
            what = "The Mixed Measures database could not be read."
        backup_dir = get_backup_dir()
        backups = (
            "the “backups” folder beside it"
            if Path(backup_dir).resolve().parent == Path(db_path).resolve().parent
            else str(backup_dir)
        )
        lead = (
            f"{what} Nothing has been changed or deleted; keep the file, and {backups}. "
            f"For help, email {HELP_CONTACT} with this message (Copy details copies it), "
            "but never your recovery key or your database."
        )
    try:
        size = f"{Path(db_path).stat().st_size} bytes"
    except OSError:
        size = "size unknown"
    return f"{lead} The file is: {db_path} ({size}; {driver_text})."


def unreadable_database_kind(driver_text: str) -> str | None:
    """Which way out the crash dialog can offer for an unreadable database (#1742).

    One of `startup_errors.FATAL_KINDS`, or None when restoring a backup is not the
    answer — another program holding the file, no permission (the restore would meet
    the same wall), or words the driver never gave us for damage. Keyed on the
    driver's own words, like `unreadable_database_guidance` (#953), and bound for real
    by `test_unreadable_database_guidance.py`'s canary.

    - ``database_damaged`` — "database disk image is malformed": the key is right
      (or there is none) and a page is damaged. The way out is the newest backup.
    - ``database_not_opened`` — "file is not a database": damage at the file's start,
      a database another installation made (its recovery key would open it), or not
      a database at all. SQLCipher cannot tell these apart (measured 2026-12-10:
      page 1 damaged, another installation's database and random bytes all read so),
      so the shell offers the backup AND, on an encrypted install, the import.
    """
    if UNREADABLE_DAMAGED in driver_text:
        return "database_damaged"
    if UNREADABLE_NOT_A_DATABASE in driver_text:
        return "database_not_opened"
    return None


def unreadable_at_startup(db_path: Path, driver_text: str) -> DatabaseUnreadableError:
    """The startup error for a database that will not read: its guidance for the
    dialog (#953) and, as `fatal_kind`, the way out the shell may offer (#1742) — which
    `startup_errors.emit_fatal_startup` writes on its own marked line. Every startup
    site that refuses an unreadable database raises what this returns."""
    err = DatabaseUnreadableError(unreadable_database_guidance(db_path, driver_text))
    err.fatal_kind = unreadable_database_kind(driver_text)
    return err


def damaged_at_startup(db_path: Path, problem: str) -> DatabaseUnreadableError:
    """The startup error for a database `integrity_check` found damaged after a read
    failed in other words (#1742's startup check: SQLCipher reports a failed page check
    to Python as `MemoryError`). The damaged guidance and kind, with the check's problem
    as the diagnostic."""
    err = DatabaseUnreadableError(
        unreadable_database_guidance(db_path, problem, known_damaged=True)
    )
    err.fatal_kind = "database_damaged"
    return err


#: SQLite's own words for SQLITE_FULL — a full disk, or `max_page_count` reached. The
#: one migration failure a researcher can fix alone (#1312); bound for real in
#: `test_migration_atomicity.py`.
MIGRATION_DISK_FULL = "database or disk is full"


def migration_failed_guidance(
    db_path: Path, backup_path: Path | None, driver_text: str
) -> str:
    """What the crash dialog says when a pending migration failed (#1312).

    True only because the chain is one transaction (`alembic/env.py`): the database
    is exactly as the previous version left it, so that version can still open it.
    Like `unreadable_database_guidance`, the paths and the driver's words go LAST —
    the line is cut at 800 characters from the end.
    """
    if MIGRATION_DISK_FULL in driver_text:
        lead = (
            "There was not enough free disk space to update the Mixed Measures database "
            "to this version. The update was undone, so nothing has been changed. Free "
            "up disk space and open Mixed Measures again."
        )
    else:
        lead = (
            "Mixed Measures could not update its database to this version, so it stopped "
            "before opening it. The update was undone: nothing has been changed, and the "
            "version you updated from can still open this database. For help, email "
            f"{HELP_CONTACT} with this message (Copy details copies it), but never your "
            "recovery key or your database."
        )
    copy = f" A copy taken before the update is at: {backup_path}." if backup_path else ""
    return f"{lead}{copy} The database is: {db_path} ({driver_text})."


def newer_database_guidance(db_path: Path, revision: str) -> str:
    """What the crash dialog says when a newer version wrote the database (#1476).

    The database records no app version, so the sentence names THIS one, and says to
    install the newest: the in-app updater starts only once the app is open
    (`electron/main.js::startup` calls `setupUpdater` after `/health`), so it cannot
    offer the way out. Every shipped install postdates the 2026-06-06 squash (1.0.0
    is 2026-06-19), so a pre-squash revision — the other "unknown" — is a developer's
    database. Like the other startup sentences, the path and the revision go LAST:
    the line is cut at 800 characters from the end.
    """
    # Lazy: `services/backup.py` imports this module (the version lives there, and
    # `test_version_agreement.py` reads it there).
    from .services.backup import APP_VERSION

    return (
        "Your Mixed Measures data was last opened by a newer version of Mixed Measures, "
        f"which updated it to a form this version ({APP_VERSION}) cannot read. Nothing "
        "has been changed. Install the newest version of Mixed Measures and open it "
        f"again. For help, email {HELP_CONTACT} with this message (Copy details copies "
        "it), but never your recovery key or your database. "
        f"The database is: {db_path} (database version {revision})."
    )


class Base(DeclarativeBase):
    pass


#: The key, in a pooled connection's own `info`, recording that a statement on it raised
#: an error from the driver (#1937). Read at the connection's next checkout.
MET_A_DATABASE_ERROR = "mm_met_a_database_error"


def discard_connections_after_errors(engine):
    """A pooled connection on which the driver raised an error is never lent to another
    request: it is discarded at its next checkout and a fresh one opened (#1937).

    MEASURED 2026-12-10 (the internal design notes): once a
    statement meets a page that fails its check, SQLCipher keeps the failure as the
    CONNECTION's error, and every later statement on it that reads a page raises
    `MemoryError` (SQLite's out-of-memory code), whatever table it reads — so the pool
    handed a poisoned connection to the next request, and Settings' backup list and
    status failed after the project list met the damage, until the app was restarted.
    The way out of such damage is Backup history's restore (#1741), which those very
    requests lead to. Plaintext SQLite does not do this (same measurement); the rule
    applies to both anyway, because a fresh connection is cheap and the alternative is
    a list of which driver errors poison a connection.

    🔴 **Marked at the error, discarded at the NEXT checkout — never invalidated at
    once.** An immediate invalidation ends the transaction the failing request is still
    in: `routers/codes.py` catches an `IntegrityError`, rolls back and retries, and a
    caller that recovers inside a SAVEPOINT would lose its outer work. So the request
    that met the error goes on exactly as before; the next borrower gets a fresh
    connection (`DisconnectionError` from a checkout listener is SQLAlchemy's way to say
    so: the pool invalidates that one connection, never the pool, and reconnects — the
    connect listener keys it again; the record's `info` starts empty).

    What marks: an error raised by the DRIVER (`loaded_dbapi.Error`) or `MemoryError`.
    An error in SQLAlchemy's own handling (a parameter it cannot bind) says nothing about
    the connection. Errors when CONNECTING never reach a pooled connection.

    ⚠️ **The `handle_error` listener must never raise:** an exception from it REPLACES the
    error being reported. It only reads attributes and sets a dict key.

    ⚠️ **Never on a `:memory:` database** (the caller decides): its one connection
    (`StaticPool`) IS the database, so a discard would empty it.

    Returns the engine.
    """

    @event.listens_for(engine, "handle_error")
    def _remember_the_error(context):
        if not isinstance(
            context.original_exception, (context.dialect.loaded_dbapi.Error, MemoryError)
        ):
            return
        conn = context.connection
        if conn is None or conn.closed or conn.invalidated:
            return
        conn.info[MET_A_DATABASE_ERROR] = True

    @event.listens_for(engine, "checkout")
    def _discard_a_connection_that_met_one(dbapi_connection, connection_record, connection_proxy):
        if connection_record.info.get(MET_A_DATABASE_ERROR):
            raise DisconnectionError(
                "this connection met a database error; a fresh one is opened (#1937)"
            )

    return engine


def get_engine():
    # StaticPool for :memory: databases ensures all connections share the same DB
    pool_kwargs = {}
    if settings.mm_database_path == ":memory:":
        pool_kwargs["poolclass"] = StaticPool

    # Encryption is force-disabled on :memory: — the test suite (and any in-memory
    # use) stays plaintext, with zero SQLCipher overhead. Only a real file path
    # with the flag ON takes the encrypted branch.
    if settings.mm_encryption_enabled and settings.mm_database_path != ":memory:":
        return discard_connections_after_errors(_get_encrypted_engine(pool_kwargs))

    # --- Plaintext path (default; unchanged) ---
    engine = create_engine(
        f"sqlite:///{settings.mm_database_path}",
        echo=False,
        connect_args={"check_same_thread": False},
        **pool_kwargs,
    )

    @event.listens_for(engine, "connect")
    def set_sqlite_pragma(dbapi_connection, connection_record):
        cursor = dbapi_connection.cursor()
        cursor.execute("PRAGMA foreign_keys=ON")
        cursor.execute("PRAGMA journal_mode=WAL")
        cursor.close()

    if settings.mm_database_path == ":memory:":
        return engine  # its one connection IS the database: never discarded (#1937)
    return discard_connections_after_errors(engine)


def _get_encrypted_engine(pool_kwargs):
    """SQLCipher-backed engine. Uses the plain sqlite dialect with the sqlcipher3
    DBAPI module (NOT the sqlite+pysqlcipher dialect, which would put the key in
    the engine URL). The connect listener issues `PRAGMA key` FIRST, before any
    statement touches the database, then the same PRAGMAs as the plaintext path.
    """
    import sqlcipher3.dbapi2 as sqlcipher_dbapi

    key_hex = _key_provider.get_key_hex()  # validated 64-hex; raises if missing

    engine = create_engine(
        f"sqlite:///{settings.mm_database_path}",
        echo=False,
        module=sqlcipher_dbapi,
        connect_args={"check_same_thread": False},
        **pool_kwargs,
    )

    @event.listens_for(engine, "connect")
    def set_sqlcipher_pragma(dbapi_connection, connection_record):
        cursor = dbapi_connection.cursor()
        # PRAGMA key MUST be the first statement on the connection. Raw-key hex
        # form (x'...') = no PBKDF2; hex-only value is injection-safe.
        cursor.execute(f"PRAGMA key = \"x'{key_hex}'\"")
        cursor.execute("PRAGMA foreign_keys=ON")
        cursor.execute("PRAGMA journal_mode=WAL")
        cursor.close()

    return engine


def open_raw_connection(db_path):
    """Open a raw DBAPI connection to a SQLite/SQLCipher DB file — keyed when
    encryption is enabled. This is the SINGLE place raw-connect key logic lives;
    every stdlib-``sqlite3`` site (the revision check, `snapshot_database_file`
    — which both the pre-migration copy and the backup service copy through —
    and the backup service's project-summary / restore-integrity reads) must
    route through here so ``PRAGMA key`` is issued before any other
    statement.

    Returns a DBAPI connection (stdlib ``sqlite3`` or ``sqlcipher3.dbapi2``);
    the caller owns closing it. Mirrors get_engine's gating: encryption is
    force-disabled on ``:memory:``.
    """
    if settings.mm_encryption_enabled and str(db_path) != ":memory:":
        import sqlcipher3.dbapi2 as sqlcipher_dbapi
        key_hex = _key_provider.get_key_hex()  # validated 64-hex; raises if missing
        conn = sqlcipher_dbapi.connect(str(db_path))
        # Raw-key hex form first (no PBKDF2); hex-only value is injection-safe.
        conn.execute(f"PRAGMA key = \"x'{key_hex}'\"")
        return conn
    import sqlite3
    return sqlite3.connect(str(db_path))


class DatabaseBusyError(RuntimeError):
    """No copy of the database could be taken: another connection held it LOCKED for
    the whole wait (#1025, #1044). Nothing was written.

    Since #1044 the copy reads a snapshot through SQLite's backup API, so nothing this
    app does — an export, an import, a merge, a long write — can cause this. What can
    is a lock taken EXCLUSIVELY, which this app never takes: in practice another
    program holding the database file. ⚠️ And only while this process has NO
    connection open — measured: with one idle connection open, another program cannot
    take that lock at all. So it is reachable at startup (the pre-migration copy) and
    during a restore (the pool is disposed first), not while the app is serving.

    Callers turn this into their own sentence — what was NOT done differs per act
    (a backup not saved, a withdrawal not started, a migration not run).
    """

    def __init__(self, waited_seconds: float):
        super().__init__(
            f"The database was locked for the {waited_seconds:.0f} seconds this waited, "
            "so no copy of it could be taken."
        )
        self.waited_seconds = waited_seconds


#: How long ONE step of the copy waits for a lock before the budget is checked again,
#: and the pause between steps. Waiting for a READ lock holds nothing back from anyone.
SNAPSHOT_ATTEMPT_WAIT_MS = 1000
SNAPSHOT_RETRY_PAUSE_SECONDS = 1.0

#: What a backup step returns while it cannot get its lock (SQLITE_BUSY, SQLITE_LOCKED).
#: Numbers, not `sqlite3.SQLITE_BUSY`: the SQLCipher driver does not export the names.
_STEP_STILL_WAITING = frozenset({5, 6})


def _remove_database_file(path: Path) -> None:
    for suffix in ("", "-journal", "-wal", "-shm"):
        Path(f"{path}{suffix}").unlink(missing_ok=True)


def snapshot_database_file(db_path: Path, dest: Path, *, busy_wait_seconds: float) -> None:
    """Copy the database at `db_path` to a NEW file `dest` as one consistent snapshot of
    everything committed, or raise having left nothing at `dest` (#1025, #1044).

    🔴 **Through SQLite's online backup API, never a file copy.** Two file-copy designs
    failed, each measured:

    - **#1025 — the WAL.** A committed change lives in the `-wal` file until a
      checkpoint moves it into the main file; copying the main file lost whatever a
      busy checkpoint left behind, and the copy still passed every integrity check
      (the audit: live 2 projects, backup 0). The backup API reads through SQLite's
      pager, so the WAL's committed pages are part of the snapshot — no checkpoint is
      needed, and none is run.
    - **#1044 — the process's locks.** A POSIX lock belongs to the PROCESS, and closing
      ANY descriptor on a file releases every lock the process holds on it. The file
      copy opened and closed the live database with an ordinary descriptor, so the
      server kept running with no locks while its connections believed they held
      them; another process could then decide it was the last connection and delete
      the `-wal` and `-shm` under the server (reproduced: `disk I/O error`). The backup
      API reads through the source connection's own descriptor, which SQLite manages.

    ``pages=-1`` copies every page in ONE step, inside one read transaction on the
    source: the snapshot is consistent, a writer is never held back (in WAL mode a
    reader blocks no one), and nothing is restarted by commits made meanwhile.

    ⚠️ **`dest` is opened through `open_raw_connection`, so it is KEYED when encryption
    is on** — the copy is ciphertext under the same key. SQLCipher refuses to back up
    into an unkeyed file (measured), so a plaintext copy cannot happen by accident.

    **The only wait left** is for a lock another connection holds EXCLUSIVELY, which
    blocks even a reader. Each step waits `SNAPSHOT_ATTEMPT_WAIT_MS`, then the driver
    pauses and retries; `DatabaseBusyError` ends it once `busy_wait_seconds` is spent.
    Any failure — that one, a wrong key, a full disk — removes the partial `dest` and
    propagates.
    """
    started = time.monotonic()

    def give_up_when_late(status: int, _remaining: int, _total: int) -> None:
        # Called after every step; raising here aborts the backup and propagates.
        waited = time.monotonic() - started
        if status in _STEP_STILL_WAITING and waited + SNAPSHOT_RETRY_PAUSE_SECONDS >= busy_wait_seconds:
            raise DatabaseBusyError(waited)

    try:
        src = open_raw_connection(db_path)
        try:
            src.execute(f"PRAGMA busy_timeout = {SNAPSHOT_ATTEMPT_WAIT_MS}")
            dst = open_raw_connection(dest)
            try:
                src.backup(
                    dst, pages=-1, progress=give_up_when_late,
                    sleep=SNAPSHOT_RETRY_PAUSE_SECONDS,
                )
            finally:
                dst.close()
        finally:
            src.close()
    except BaseException:
        _remove_database_file(dest)
        raise


def current_database_key_hex() -> str | None:
    """The active raw key hex, or None when encryption is off (or :memory:).

    For alembic/env.py, which builds its own migration engine and must issue
    ``PRAGMA key`` in its connect listener. Mirrors the gating in get_engine /
    open_raw_connection so the three paths never disagree on whether the file
    is encrypted.
    """
    if not settings.mm_encryption_enabled or settings.mm_database_path == ":memory:":
        return None
    return _key_provider.get_key_hex()


engine = get_engine()
SessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=engine)


def get_db():
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()


@contextmanager
def get_db_context():
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()


def init_db():
    """Initialize database tables using create_all (legacy, prefer run_migrations)."""
    from . import models  # noqa: F401
    Base.metadata.create_all(bind=engine)


def _get_current_revision(db_path: Path) -> str | None:
    """Read the current Alembic revision from the database.

    Returns None ONLY when the database is legitimately fresh: the file is
    absent, zero bytes, or readable-but-has-no-`alembic_version` table (a new
    or pre-Alembic DB). A present, non-empty file that cannot be read as SQLite
    raises DatabaseUnreadableError — it is NOT treated as fresh, because
    baselining over it would migrate-over-real-data (Phase 0.5). This matters
    most under encryption, where a wrong key makes a real DB look like garbage.
    """
    if not db_path.exists() or db_path.stat().st_size == 0:
        return None
    try:
        conn = open_raw_connection(db_path)
        try:
            cursor = conn.execute(
                "SELECT name FROM sqlite_master WHERE type='table' AND name='alembic_version'"
            )
            if not cursor.fetchone():
                return None  # readable, but no alembic_version → fresh / pre-Alembic
            row = conn.execute("SELECT version_num FROM alembic_version").fetchone()
            return row[0] if row else None
        finally:
            conn.close()
    except Exception as e:
        # The file exists and is non-empty but we could not read it as a SQLite
        # database (corruption, a lock, or under encryption a wrong/missing key).
        # Never fall through to None here — that would baseline over real data.
        raise DatabaseUnreadableError(
            f"Database at {db_path} exists ({db_path.stat().st_size} bytes) but "
            f"could not be opened: {e}"
        ) from e


#: `{stem}_{YYYYMMDD}_{HHMMSS}.db` — the shape `_backup_database` writes below.
#: Anchored, so nothing else in the backup folder can match: not a `.mmbackup`,
#: not a `.mmproject` safety copy, not a live database anyone parked there.
#: ASCII digits and `\Z` (#1039 f), as `services/backup._BACKUP_NAME_RE`.
_PRE_MIGRATION_RE = re.compile(
    r"^(?P<stem>.+)_(?P<date>\d{8})_(?P<time>\d{6})\.db\Z", re.ASCII
)


def is_pre_migration_copy_of(name: str, stem: str) -> bool:
    """Whether a backup-folder file NAME is one of THIS database's pre-migration copies:
    `_PRE_MIGRATION_RE` and an EXACT stem (#1039 e — a prefix glob took `dev_bes_…`'s
    copies for `dev`'s). The one answer, read by the rotation below and by the
    withdrawal report's count of these copies (#1606, D235), so the two never disagree
    about which files are this database's."""
    m = _PRE_MIGRATION_RE.match(name)
    return m is not None and m["stem"] == stem

#: SQLite's companion files beside a pre-migration copy. The app never opens one,
#: but anyone inspecting a copy with a SQLite tool leaves them — MEASURED on the
#: developer's folder: `vl_20260714_235953.db-wal`/`-shm` outliving their database,
#: which #982's prune had removed. Without the database they are meaningless.
_PRE_MIGRATION_SIDE_FILES = ("-wal", "-shm", "-journal")


def _remove_side_files_of(copy: Path) -> None:
    for side in _PRE_MIGRATION_SIDE_FILES:
        Path(f"{copy}{side}").unlink(missing_ok=True)


def prune_orphaned_pre_migration_backups(db_path: Path, backup_dir: Path) -> int:
    """Delete pre-migration copies belonging to databases that no longer exist (#982).

    Returns how many were deleted. Best-effort and never raises.

    These copies rotate 5 deep **per database stem**, and the rotation only ever
    looks at the stem it is currently backing up — so every database that has ever
    run against this backup folder leaves up to five full, uncompressed copies
    behind forever. MEASURED on the developer's machine 2026-09-20: **3.77 GB of a
    4.60 GB folder, of which 1.42 GB belonged to six databases that were gone**
    (`scratch`, `verify`, `vl`, `grid`, `drive`, `reverse` — throwaway corpora from
    earlier sessions).

    🔴 **THIS DELETES RECOVERY POINTS, so every uncertainty resolves toward
    KEEPING them:**

    - A file is a candidate only if it matches `_PRE_MIGRATION_RE` exactly.
    - A stem is orphaned only if `{stem}.db` is **absent from the live database's
      own directory**. ⚠️ If that directory cannot be listed, NOTHING is pruned —
      an unreadable parent would otherwise make every stem look orphaned, which is
      the fail-closed-scan trap pointing at real files.
    - The live database's own stem is excluded explicitly, not merely by existing.
    - Every deletion is logged by name. ⚠️ This is only safe advice because #631
      is fixed; before it, all 31 `app.*` loggers were disabled at startup and this
      would have been a silent deletion.

    ⚠️ **In the packaged app this is a no-op by construction** — a researcher has
    exactly one database path, so there is only ever one stem and it is never
    orphaned. It reclaims space on a machine that has run several databases against
    one backup folder, which is the developer's.
    """
    try:
        if not backup_dir.is_dir():
            return 0
        db_dir = db_path.parent if str(db_path.parent) else Path(".")
        live_stems = {p.stem for p in db_dir.glob("*.db")}
        if not live_stems:
            # 🔴 THE FAIL-CLOSED CASE, and it covers BOTH ways of seeing nothing.
            # An `except OSError` around the glob above was written, and a mutant
            # proved it DEAD: measured on 3.12, `Path.glob` on an unreadable
            # directory returns `[]` and does NOT raise (unlike `os.listdir`), and
            # on a missing one it does the same. So "cannot read" and "nothing
            # there" arrive identically, and this single check is what stops an
            # empty answer being read as "every stem is orphaned".
            # Refusing costs disk; pruning would delete the copies of a database
            # that is merely detached right now.
            why = "could not be read" if not os.access(db_dir, os.R_OK) else "holds no database"
            logger.warning(
                "%s %s; keeping every pre-migration backup.", db_dir, why
            )
            return 0
        live_stems.add(db_path.stem)

        deleted = 0
        for path in backup_dir.iterdir():
            # A companion file whose copy is gone, whatever its stem (see
            # `_PRE_MIGRATION_SIDE_FILES`): never part of the count below.
            for side in _PRE_MIGRATION_SIDE_FILES:
                if path.name.endswith(side):
                    base = backup_dir / path.name[: -len(side)]
                    if _PRE_MIGRATION_RE.match(base.name) and not base.exists():
                        try:
                            path.unlink(missing_ok=True)
                            logger.info("Removed %s: the copy it belonged to is gone", path.name)
                        except OSError as e:
                            logger.warning("Could not remove %s: %s", path.name, e)
                    break
            match = _PRE_MIGRATION_RE.match(path.name)
            if match is None or match["stem"] in live_stems:
                continue
            try:
                if not path.is_file():
                    continue
                size = path.stat().st_size
                path.unlink()
                _remove_side_files_of(path)
            except OSError as e:
                logger.warning("Could not remove orphaned backup %s: %s", path.name, e)
                continue
            deleted += 1
            logger.info(
                "Removed pre-migration backup %s (%.1f MB): no database named '%s' remains",
                path.name, size / 1e6, match["stem"],
            )
        return deleted
    except Exception as e:  # never let housekeeping break startup
        logger.warning("Could not prune orphaned pre-migration backups: %s", e)
        return 0


#: At startup nothing in this process holds the database, so a busy one is held by
#: another program and waiting longer rarely helps. The copy runs inside the update's
#: own startup deadline, not the shell's 60 s (#1362, `electron/backend-process.js`).
PRE_MIGRATION_BUSY_WAIT_SECONDS = 10.0


def _backup_database(db_path: Path) -> Path | None:
    """Create a timestamped backup of the database before migration.

    Copies through `snapshot_database_file`, so the copy holds everything committed
    or the migration is refused (#1025). Keeps up to 5 most recent backups to limit
    disk usage.

    Returns the backup path, or ``None`` when there was nothing to back up (a new
    or empty database). **Raises ``PreMigrationBackupError`` when a backup was
    attempted and failed** — the caller must not migrate in that case (#692).
    """
    if not db_path.exists() or db_path.stat().st_size == 0:
        return None

    backup_dir = get_backup_dir()
    timestamp = datetime.now(timezone.utc).strftime("%Y%m%d_%H%M%S")
    backup_path = backup_dir / f"{db_path.stem}_{timestamp}.db"

    try:
        # CREATING the directory is part of making the backup, so it belongs INSIDE
        # the guard. It used to sit above the try, where an unwritable parent (a
        # locked-down profile, a read-only volume, a synced folder mid-reconcile)
        # raised a bare PermissionError that the lifespan framed as "Mixed Measures
        # could not start. PermissionError: …" — the generic wording, for the exact
        # situation #692 wrote actionable guidance for. Same failure, same user, and
        # the message that names the folder and the fix was one line away.
        backup_dir.mkdir(parents=True, exist_ok=True)
        # #1025/#1044: a consistent snapshot through SQLite's backup API. Written under
        # a staging name and renamed into place, so a file carrying a pre-migration
        # copy's name is always a complete one (§2 of the backup rules, for .mmbackup):
        # the rotation below counts files by that name, and a half-written one would
        # push out a good copy. The name cannot match `_PRE_MIGRATION_RE`.
        staging = backup_dir / f".{backup_path.name}.partial"
        snapshot_database_file(
            db_path, staging, busy_wait_seconds=PRE_MIGRATION_BUSY_WAIT_SECONDS
        )
        os.replace(staging, backup_path)
        logger.info("Database backed up to %s", backup_path)
    except DatabaseBusyError as e:
        # Nothing in THIS process has the database open yet, so what holds it is
        # another program — and "free up disk space" would send the researcher the
        # wrong way.
        logger.error("Pre-migration backup FAILED (%s): refusing to migrate.", e)
        raise PreMigrationBackupError(
            f"Mixed Measures could not back up your database before updating it, "
            f"because another program is using {db_path}. No update was applied and "
            f"your data is untouched. Close any other copy of Mixed Measures, and any "
            f"program that may have that file open, then relaunch."
        ) from e
    except Exception as e:
        # #692: the backup is the only guard on the only destructive path. Refuse
        # rather than warn — a swallowed ENOSPC here is exactly how irreplaceable
        # coding work gets migrated over with no copy behind it.
        logger.error("Pre-migration backup FAILED (%s): refusing to migrate.", e)
        raise PreMigrationBackupError(
            f"Could not create the pre-migration backup at {backup_path}: {e}. "
            f"No migration was applied and your data is untouched. Free up disk "
            f"space (or fix permissions on {backup_dir}) and relaunch."
        ) from e

    # Pruning is deliberately OUTSIDE the critical section and stays best-effort:
    # the backup already exists on disk by this point, so a failure to delete an
    # OLD file is no reason to refuse the migration. Folding this into the try
    # above would turn a full-but-writable backup dir into a startup failure.
    #
    # 🔴 **This database's copies only, by the NAME PATTERN and an exact stem (#1039 e).**
    # It globbed `f"{stem}_*.db"`, which for the stem `dev` also matched another
    # database's copies (`dev_bes_20260101_000000.db`) — and sorted by name, those
    # read as NEWER (`b` > `2`), so the rotation could delete the copy just written.
    #
    # 🔴 **And never the copy just written (#1199)** — it is the one guard on the
    # migration about to run. Ordered by name, five copies stamped later than now (a
    # clock set back: a reset, a manual change) outranked it, so it was deleted here
    # and `command.upgrade` ran with no copy behind it (executed). A stamp later than
    # now orders older than every believable one, as in `services/backup.py`'s rotation.
    try:
        now = datetime.now(timezone.utc)

        def believable(p: Path) -> bool:
            m = _PRE_MIGRATION_RE.match(p.name)
            try:
                stamp = datetime.strptime(m["date"] + m["time"], "%Y%m%d%H%M%S")
            except ValueError:
                return False
            return stamp.replace(tzinfo=timezone.utc) <= now

        own = sorted(
            (p for p in backup_dir.iterdir()
             if is_pre_migration_copy_of(p.name, db_path.stem)
             and p.name != backup_path.name),
            key=lambda p: p.name,
            reverse=True,
        )
        own.sort(key=lambda p: not believable(p))  # stable: each group keeps name order
        for old in own[4:]:  # four older copies beside the one just written
            old.unlink(missing_ok=True)
            _remove_side_files_of(old)
    except OSError as e:
        logger.warning("Could not prune old pre-migration backups: %s", e)

    return backup_path


def _probe_engine_readable():
    """Defense-in-depth (encryption only): confirm the application's own ORM
    engine can actually read the DB. SQLCipher's ``PRAGMA key`` always succeeds;
    a wrong key only throws on the first real page-1 read. Translate that opaque
    error into DatabaseUnreadableError at startup so the app fails loudly+clearly
    instead of on the first ORM query mid-request. No-op when encryption is off
    (keeps the default path byte-for-byte unchanged)."""
    if not settings.mm_encryption_enabled or settings.mm_database_path == ":memory:":
        return
    from sqlalchemy import text as _text
    from sqlalchemy.exc import DatabaseError, OperationalError
    try:
        with engine.connect() as conn:
            conn.execute(_text("SELECT count(*) FROM sqlite_master"))
    except (DatabaseError, OperationalError) as e:
        # #953: the same guidance as `run_migrations`' — reached only after the raw
        # read AND the migration engine read the file with this key, so it guards the
        # app's own engine diverging from them, and the researcher's options are the
        # same. The diagnostic stays in the log.
        logger.error(
            "Database at %s opened but could not be read by the application engine "
            "(corruption, or a wrong/missing encryption key): %s",
            settings.mm_database_path, e,
        )
        raise unreadable_at_startup(Path(settings.mm_database_path), driver_message(e)) from e


def _script_only_alembic_config():
    """An Alembic config that knows where the scripts are and nothing else.

    ⚠️ **Deliberately built WITHOUT `alembic.ini`.** `env.py` runs `fileConfig` on
    the ini whenever it has one, which resets root logging; at startup that is
    harmless (it happens once, before serving), but these helpers run INSIDE a
    request, where it would reconfigure a live server's logging mid-flight.
    Nothing else in the ini matters to reading or applying revisions.
    """
    from alembic.config import Config

    cfg = Config()
    cfg.set_main_option("script_location", str(resource_base() / "alembic"))
    return cfg


def classify_revision(revision: str | None) -> str:
    """Can THIS build open a database at `revision`? (#1026)

    - ``"current"`` — it is this build's head: nothing to do.
    - ``"older"`` — an ancestor these scripts contain: it can be brought forward.
    - ``"unknown"`` — no revision at all, or one these scripts do not contain. That
      is a database written by a NEWER build (the common case), or one from before
      the 2026-06-06 squash; either way this build cannot read it. Two callers: the
      restore refuses such a backup at preview, and startup refuses such a database
      with `NewerDatabaseError` before the phase line and the copy (#1476).
      🔴 **`None` is "unknown" here for the restore's sake** (a backup with no
      revision is refused). At startup `None` is a FRESH database, which is
      baselined, so `run_migrations` asks this only when a revision exists — calling
      it with `None` there would refuse every first launch.
    """
    from alembic.script import ScriptDirectory

    if revision is None:
        return "unknown"
    script = ScriptDirectory.from_config(_script_only_alembic_config())
    if revision in set(script.get_heads()):
        return "current"
    known = {s.revision for s in script.walk_revisions()}
    return "older" if revision in known else "unknown"


def check_database_key(db_path: Path) -> str:
    """Does the configured key open the database at `db_path`? (#1742)

    One of `startup_errors.KEY_CHECK_RESULTS`. The shell asks it of a RECOVERY KEY
    before it stores that key: `run_server.py` runs this in a short process of its own
    (`MM_KEY_CHECK=1`, the candidate as `MM_ENCRYPTION_KEY`), so a wrong key is refused
    before anything is stored and no startup runs on it — no migration, no copy, no
    sweep, no repair.

    It is `_get_current_revision`'s read: the same first read `run_migrations` makes,
    through `open_raw_connection`. ⚠️ With the RIGHT key it is an ordinary open, so a
    `-wal` a crash left is replayed into the file as any open replays it (the startup
    that follows would do the same). With a WRONG key SQLCipher cannot read page 1, and
    the file, its size and its side files are left as they were —
    `test_key_check_1742.py` measures the bytes, because the 2026-10-12 review (#1120
    F7) could only read it.
    """
    if not db_path.exists() or db_path.stat().st_size == 0:
        return "absent"
    try:
        _get_current_revision(db_path)
    except DatabaseUnreadableError as exc:
        words = driver_message(exc.__cause__ or exc)
        return "not_a_database" if UNREADABLE_NOT_A_DATABASE in words else "unreadable"
    return "opens"


def database_file_revision(db_path: Path) -> str | None:
    """The Alembic revision recorded in a database file — one that is NOT the
    running database, such as a backup extracted for a restore. None when the
    file has no `alembic_version` table. Raises `DatabaseUnreadableError` when
    the file cannot be read at all."""
    return _get_current_revision(db_path)


def upgrade_database_file(db_path: Path) -> str | None:
    """Bring a database file that is NOT the running one to this build's head (#1026).

    For a restore: the backup's database is migrated in STAGING, before it
    replaces anything, so a migration that fails changes nothing and the file
    swapped in is one this build's models can already read. No pre-migration copy
    is taken — the backup archive it came from IS that copy.

    Returns the revision the file ends at. Raises whatever the migration raised.
    """
    from alembic import command

    cfg = _script_only_alembic_config()
    cfg.attributes["mm_database_path"] = str(db_path)
    command.upgrade(cfg, "head")
    return _get_current_revision(db_path)


def run_migrations():
    """Run any pending Alembic migrations with automatic backup."""
    from alembic.config import Config
    from alembic import command
    from alembic.script import ScriptDirectory

    # Resolve the alembic tree: the bundle's _MEIPASS when frozen, else backend/.
    base_dir = resource_base()
    alembic_cfg = Config(str(base_dir / "alembic.ini"))

    # Script location must be absolute (CWD is unpredictable when packaged).
    alembic_cfg.set_main_option("script_location", str(base_dir / "alembic"))

    # Where the DB currently sits — the first half of the pendency check below.
    db_path = Path(settings.mm_database_path)
    try:
        current_rev = _get_current_revision(db_path)
    except DatabaseUnreadableError as exc:
        # Refuse to migrate over a real-but-unreadable DB (corruption / wrong
        # encryption key). Surfacing this loudly at startup is the correct
        # outcome — far better than baselining and destroying the data.
        logger.error(
            "Refusing to run migrations: %s No migration was applied; existing data "
            "is untouched.", exc,
        )
        # #953: the reader's message is a diagnostic (the restore shares the reader
        # and quotes it); the crash dialog gets guidance, composed here.
        raise unreadable_at_startup(db_path, driver_message(exc.__cause__ or exc)) from exc

    # #1476: a revision these scripts do not contain was written by a NEWER build, and
    # nothing here can update it. Refused BEFORE the phase line and the copy below: it
    # used to read as pending, so each launch announced an update, wrote a full copy
    # (rotating out the older ones) and then said the update "was undone".
    # 🔴 `current_rev is None` is a FRESH database (no file, an empty one, or no
    # `alembic_version`), which is baselined below. `classify_revision(None)` answers
    # "unknown" for the restore's sake (a backup with no revision is refused), so the
    # None arm must never reach this check — it would refuse every first launch.
    if current_rev is not None and classify_revision(current_rev) == "unknown":
        logger.error(
            "Refusing to start: the database is at revision %s, which this build's "
            "migrations do not contain (a newer version wrote it). Nothing was changed.",
            current_rev,
        )
        raise NewerDatabaseError(newer_database_guidance(db_path, current_rev))

    # Is a migration ACTUALLY pending? (#920)
    #
    # 🔴 This block used to be commented "Check if migrations are actually pending"
    # while doing no such check: it backed up whenever `current_rev is not None`,
    # i.e. on EVERY startup of any non-empty database. `run_migrations()` is in the
    # lifespan's startup path, so every launch of the packaged app wrote a full copy
    # of the researcher's database — 468.8 MB per launch on the dev corpus, and five
    # ordinary launches after a bad migration rotated away (5-deep) the pre-migration
    # copy of the good state. That is precisely the recovery this backup exists to
    # provide, destroyed by normal use. In dev under `uvicorn --reload` the same
    # write happened on every file save.
    #
    # `not in heads`, never `!= head`: if the head set cannot be resolved, or the chain
    # has branched, the predicate is True and we back up. Every unknown resolves toward
    # taking the backup — the only safe direction for the guard on the one destructive
    # path. (A revision the scripts do not contain no longer reaches here: #1476 refuses
    # it above, because no update can run on it, so there is nothing to protect.)
    try:
        heads = set(ScriptDirectory.from_config(alembic_cfg).get_heads())
    except Exception as e:  # pragma: no cover - defensive; fails toward backing up
        logger.warning(
            "Could not resolve migration heads (%s); backing up as if pending.", e
        )
        heads = set()

    # Backup before migrating (skipped when the DB is empty/new — nothing at risk —
    # and, since #920, when it is already at head — nothing about to happen).
    # #692: a FAILED backup raises PreMigrationBackupError, which propagates past
    # command.upgrade() so the destructive step never runs; previously it was a
    # logger.warning that nobody saw and the migration proceeded anyway.
    #
    # ⚠️ This comment used to end "the packaged app turns this into a startup error
    # dialog" — which was NOT true and is the whole of #716: the message went to
    # stderr, and the spawned-child dialog said only "the local engine exited
    # unexpectedly". It is true as of #716 because the error subclasses
    # FatalStartupError and the lifespan emits it with the MM-FATAL marker.
    pending = current_rev is not None and current_rev not in heads
    backup_path = None
    if pending:
        # #1362: before the copy, because the copy is part of the update's cost. The
        # shell stops counting its 60 s startup deadline and waits for `migrated` under
        # its own, longer one. ONLY here: a restore's `upgrade_database_file` runs while
        # serving, where no shell is waiting.
        emit_startup_phase("migrating")
        backup_path = _backup_database(db_path)
        if backup_path:
            logger.info(
                "Pre-migration backup created (rev %s): %s",
                current_rev, backup_path,
            )

    # #982: every database that has ever run against this backup folder leaves up
    # to five full copies behind, because the rotation above only ever looks at the
    # stem it is backing up. Runs on EVERY startup, not only when a migration is
    # pending — the copies it removes belong to databases that are gone, so waiting
    # for the next migration would just hold the disk longer. Best-effort, never
    # raises, and refuses to prune anything it is not certain about.
    prune_orphaned_pre_migration_backups(db_path, get_backup_dir())

    try:
        command.upgrade(alembic_cfg, "head")
    except Exception as exc:
        # #1312: the chain is one transaction, so a failed update has been undone —
        # which is what lets the dialog say so. At head nothing was being updated
        # (only `env.py`'s foreign-key check ran), so that failure keeps the
        # lifespan's generic framing — UNLESS the driver says the database is
        # damaged (#1742): the foreign-key check reads every table, and MEASURED
        # 2026-12-10 it is where 44 of 201 single damaged pages first surface, as
        # "could not start. DatabaseError: … [SQL: PRAGMA foreign_key_check]
        # (Background on this error at: https://sqlalche.me/…)". That is the
        # unreadable-database case, and it gets its guidance and its way out.
        if not pending:
            words = driver_message(exc)
            if unreadable_database_kind(words) is not None:
                logger.error(
                    "Refusing to start: the database could not be read at its update "
                    "check: %s", exc,
                )
                raise unreadable_at_startup(db_path, words) from exc
            raise
        logger.exception("Migration from %s failed and was rolled back", current_rev)
        raise MigrationFailedError(
            migration_failed_guidance(db_path, backup_path, driver_message(exc))
        ) from exc
    if pending:
        emit_startup_phase("migrated")

    # Confirm the app's ORM engine can read the (possibly encrypted) DB before
    # we start serving — see _probe_engine_readable. No-op when encryption is off.
    _probe_engine_readable()
