import asyncio
import errno
import hashlib
import hmac
import logging
import os
import re
import secrets
from pathlib import Path
from fastapi import FastAPI, Request, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from fastapi.staticfiles import StaticFiles
from fastapi.responses import FileResponse
from starlette.middleware.base import BaseHTTPMiddleware
from contextlib import asynccontextmanager
from datetime import datetime, timedelta, timezone
from .config import get_settings, get_documents_dir, get_media_dir, get_backup_dir, dist_dir

def configure_app_logging() -> None:
    """Own the `app.*` logging configuration instead of inheriting Alembic's (#631).

    Two separate problems, both fixed here:

    1. **No handler of our own.** Nothing in `app/` or `electron/` configured
       logging at all, so the only configuration in effect was the one
       `alembic/env.py` installs via `fileConfig` when migrations run. That made
       our diagnostics a side effect of a migration tool's config file.
    2. **Root sits at WARN** (`alembic.ini` `[logger_root] level = WARN`), and
       `app.*` loggers have no level of their own, so they inherit it and every
       `logger.info` is dropped — including the #574 media-duration backfill
       summary, whose stated purpose is to make "why is my recording still
       lengthless?" answerable from the log.

    `basicConfig` is a no-op if root already has handlers, and a later
    `fileConfig` REPLACES root's handlers rather than appending, so this cannot
    double-emit in either ordering. The explicit level on the `app` namespace is
    what survives that replacement — root goes back to WARN, `app.*` stays INFO.

    Companion fix: `alembic/env.py` passes `disable_existing_loggers=False`.
    Without it this function's work is undone on the next boot, because
    `fileConfig` would disable all 31 already-created `app.*` loggers outright.
    """
    logging.basicConfig(
        level=logging.INFO,
        format="%(levelname)-5.5s [%(name)s] %(message)s",
    )
    logging.getLogger("app").setLevel(logging.INFO)


configure_app_logging()

logger = logging.getLogger(__name__)
from .database import run_migrations, SessionLocal
from .services.restore_gate import DatabaseGateMiddleware, db_gate
from .startup_errors import emit_fatal_startup
from .models.user import Session as SessionModel
from slowapi.errors import RateLimitExceeded
from starlette.responses import JSONResponse
from .routers import auth, projects, conversations, segments, codes, code_variables, coding, coding_marks, notes, memos, export, search, participants, dataset, recode, equivalence, code_equivalence, code_sets, coding_import, analysis_domains, crosswalk, metrics, materials, code_analysis, statistical_tests, text_coding, text_analysis, excerpts, all_notes, correlations, comparisons, joint_display, scratchpad, data_quality, quote_board, codebook, documents, backup, project_portability, canvas, media, observations, audit_trail


def cleanup_expired_sessions():
    """Delete expired sessions on startup to prevent accumulation."""
    db = SessionLocal()
    try:
        deleted = db.query(SessionModel).filter(
            SessionModel.expires_at <= datetime.now(timezone.utc).replace(tzinfo=None)
        ).delete(synchronize_session=False)
        db.commit()
        if deleted:
            logger.info("Cleaned up %d expired session(s)", deleted)
    except Exception:
        db.rollback()
    finally:
        db.close()


def _run_auto_backup(db_path: Path, docs_dir: Path, media_dir: Path, backup_dir: Path,
                     max_count: int) -> bool:
    """One scheduled backup, holding a database-gate slot (#1024).

    Returns False, having done nothing, while a restore is running: a snapshot taken
    across the swap is half one database and half the other, and the restore has just
    taken a full `pre_restore` backup of its own. The slot also makes a restore WAIT
    for a backup already under way, rather than swap the file under its copy.
    """
    from .services.backup import (
        AUTO_BACKUP_BUSY_WAIT_SECONDS,
        cleanup_old_backups,
        create_backup,
        sweep_abandoned_staging,
    )
    if not db_gate.try_enter():
        return False
    try:
        # #1080: what a backup or restore stopped partway left in the folder, swept
        # on every turn as well as at startup — an install that runs for weeks
        # would otherwise keep it until the next launch. Inside the slot, so never
        # during a restore. Never raises.
        sweep_abandoned_staging(backup_dir)
        # Auto rotation excludes video (slab 5 policy: 4h × 5-rotation would
        # multiply multi-GB recordings; restore preserves them).
        info = create_backup(
            db_path, docs_dir, media_dir, backup_dir, "auto", False,
            busy_wait_seconds=AUTO_BACKUP_BUSY_WAIT_SECONDS,
        )
        cleanup_old_backups(backup_dir, "auto", max_count, keep=info.filename)
        return True
    finally:
        db_gate.leave()


async def _auto_backup_turn(settings) -> float:
    """One turn of the automatic backup; returns the seconds until the next turn.

    #1025: a backup refused because the database stayed busy (an import, export or
    merge holding it) is tried again after `AUTO_BACKUP_BUSY_RETRY_SECONDS`, not a
    whole interval later. Refusing is what keeps an incomplete copy out of the
    rotation; it must not also cost four hours of cover.

    #1084 (b): a turn SKIPPED because a restore held the gate is retried on the same
    short delay, for the same reason. It returned the full interval — including when
    the restore it yielded to then gave up after its drain wait and changed nothing.
    """
    from .services.backup import (
        AUTO_BACKUP_BUSY_RETRY_SECONDS,
        DatabaseBusyError,
        DatabaseDamagedError,
    )
    interval = settings.auto_backup_interval_hours * 3600
    retry = min(interval, AUTO_BACKUP_BUSY_RETRY_SECONDS)
    try:
        db_path = Path(settings.mm_database_path)
        if db_path.exists() and db_path.stat().st_size > 0:
            ran = await asyncio.to_thread(
                _run_auto_backup, db_path, get_documents_dir(), get_media_dir(),
                get_backup_dir(), settings.auto_backup_max_count,
            )
            if ran:
                logger.info("Auto-backup completed")
            else:
                logger.info(
                    "Auto-backup skipped: a restore was running. It will be tried again "
                    "in %.0f minutes.", retry / 60,
                )
                return retry
    except DatabaseBusyError as e:
        logger.warning(
            "Auto-backup not taken: %s It will be tried again in %.0f minutes.",
            e, retry / 60,
        )
        return retry
    except DatabaseDamagedError as e:
        # #1738: nothing written, nothing rotated out, and the folder's record makes
        # Settings and the top bar say so. The FULL interval, not the busy retry:
        # damage does not clear by waiting, and each check reads the whole database.
        logger.error("Auto-backup not taken, and no older backup replaced: %s", e)
    except Exception as e:
        logger.warning("Auto-backup failed: %s", e)
    return interval


async def _auto_backup_loop(*, sleep=asyncio.sleep, clock=None):
    """The automatic backup, on a DUE schedule (#1186). A background task, started only
    when the interval is above zero (`0` turns automatic backups off, #1043).

    It used to sleep a full interval before its first turn, from every launch — so a
    session shorter than the interval took none, and on Windows (no on-quit backup)
    short sessions took none at all. Now: wait `AUTO_BACKUP_SETTLE_SECONDS`, then take
    one only when the newest automatic backup in the folder is an interval old; on
    every wake, read the folder again, so *Backup now* postpones the next.

    🔴 **After a turn it sleeps the turn's own delay BEFORE reading the folder again.**
    A failed backup writes nothing, so the folder still says "due": re-read at once,
    a full disk would back up in a tight loop — #1043's 640 backups, with failures.
    🔴 **A folder that cannot be read does not end the task** — it is treated as due,
    so the turn runs and logs why; an exception here would have ended automatic
    backups for the rest of the session, silently.

    `sleep` and `clock` are for the tests, which drive it without sleeping.
    """
    from .services.backup import (
        AUTO_BACKUP_SETTLE_SECONDS,
        next_automatic_backup_at,
        note_automatic_backup_wait,
    )
    clock = clock or (lambda: datetime.now(timezone.utc))
    settings = get_settings()
    hours = settings.auto_backup_interval_hours
    wait = min(AUTO_BACKUP_SETTLE_SECONDS, hours * 3600)
    try:
        while True:
            note_automatic_backup_wait(clock() + timedelta(seconds=wait))
            await sleep(wait)
            now = clock()
            try:
                due = next_automatic_backup_at(get_backup_dir(), hours, now=now)
                wait = (due - now).total_seconds()
            except Exception as e:
                logger.warning("Could not read the backup folder to schedule a backup: %s", e)
                wait = 0.0
            if wait > 0:
                continue
            wait = await _auto_backup_turn(settings)
    finally:
        note_automatic_backup_wait(None)


#: Stale markers whose recompute raised, carried from tick to tick so the next
#: batch leaves them out instead of failing on them again (#1017) — in the order
#: the drain retries them, a bounded slice per tick (#1039 g). Only the sweep's
#: worker thread touches it, one tick at a time.
_consensus_failed_markers: tuple[int, ...] = ()


def _drain_consensus() -> int:
    """Drain a batch of consensus staleness markers in its own session.

    Runs in a worker thread (its own ``SessionLocal``, never shared across
    threads). Caps the batch so a large backlog drains over several ticks instead
    of one long transaction. `drain_stale_consensus` commits, and isolates a
    target that raises so it cannot block the rest of the queue (#1017).
    """
    global _consensus_failed_markers
    from .services.consensus_staleness import drain_stale_consensus
    # #1024: this tick opens a connection on every install, so it was the likeliest
    # thing to reach the old database file during a restore. The markers persist,
    # so a skipped tick costs thirty seconds.
    if not db_gate.try_enter():
        return 0
    db = SessionLocal()
    try:
        result = drain_stale_consensus(db, limit=500, known_failed=_consensus_failed_markers)
        _consensus_failed_markers = result.failed_marker_ids
        return result.recomputed
    except Exception:
        db.rollback()
        raise
    finally:
        db.close()
        db_gate.leave()


async def _consensus_sweep_loop():
    """Periodic consensus-recompute sweep (Track J · J2-3, Slab 5b).

    Bulk / cascade mutations mark targets stale; this drains them off the request
    path (DEC-C / ADJ-3: write-side, never recompute-on-read). A no-op when there
    are no markers (the common single-coder case). Single background writer, so a
    transient SQLite "database is locked" from a concurrent request write just
    retries next tick — the markers persist until a sweep succeeds.
    """
    interval = 30  # seconds
    while True:
        await asyncio.sleep(interval)
        try:
            recomputed = await asyncio.to_thread(_drain_consensus)
            if recomputed:
                logger.info("Consensus sweep recomputed %d stale target(s)", recomputed)
        except Exception as e:
            logger.warning("Consensus sweep failed: %s", e)


def _shutdown_backup():
    """Create an end-of-session backup on graceful shutdown.

    🔴 **Type `shutdown`, with its own rotation — NOT `auto` (#920).** Both are
    automatic, so this hook used to write an `auto` backup and rotate the `auto`
    set, which meant every quit spent one of the five recovery points the 4-hourly
    loop is building. Five restarts emptied the window; measured twice, once in
    development and once by the very session that fixed it. Its own rotation makes
    a quit cost nothing but its own slots, and no snapshot has to be skipped or
    guessed at. Reasoning and both measurements: `services/backup.py`'s
    `VALID_BACKUP_TYPES`.
    """
    from .services.backup import (
        SHUTDOWN_BACKUP_BUSY_WAIT_SECONDS,
        SHUTDOWN_BACKUP_MAX_COUNT,
        DatabaseBusyError,
        DatabaseDamagedError,
        cleanup_old_backups,
        create_backup,
    )
    settings = get_settings()
    try:
        db_path = Path(settings.mm_database_path)
        docs_dir = get_documents_dir()
        media_dir = get_media_dir()
        backup_dir = get_backup_dir()

        if db_path.exists() and db_path.stat().st_size > 0:
            # #1024: uvicorn lets in-flight requests finish before this runs, so a
            # restore should be over — unless the grace period expired, in which
            # case a snapshot across the swap would rotate out a good one.
            if not db_gate.try_enter():
                logger.warning("Shutdown backup skipped: a restore was still running")
                return
            try:
                # #1025: a short wait — the quit waits on this backup, and a refused
                # copy is better than one that silently lacks the session's last
                # work. ⚠️ The shell's 5 s kill never fires on macOS or Linux
                # (#1142), so the backup is not cut short there; it holds the quit,
                # #1738's check included (`SHUTDOWN_BACKUP_BUSY_WAIT_SECONDS`'
                # comment, #1812 (c)).
                info = create_backup(
                    db_path, docs_dir, media_dir, backup_dir, "shutdown",
                    include_video=False,
                    busy_wait_seconds=SHUTDOWN_BACKUP_BUSY_WAIT_SECONDS,
                )
                cleanup_old_backups(
                    backup_dir, "shutdown", SHUTDOWN_BACKUP_MAX_COUNT, keep=info.filename,
                )
            finally:
                db_gate.leave()
            logger.info("Shutdown backup completed")
    except DatabaseBusyError as e:
        logger.warning("Shutdown backup not taken: %s", e)
    except DatabaseDamagedError as e:
        # #1738: the folder's record carries it to the next launch's screen.
        logger.error("Shutdown backup not taken, and no older backup replaced: %s", e)
    except Exception as e:
        logger.warning("Shutdown backup failed: %s", e)


def _check_production_safety():
    """Log warnings if settings look unsafe for a non-dev deployment."""
    settings = get_settings()
    db_path = settings.mm_database_path
    is_dev = db_path in ("dev.db", ":memory:") or db_path.startswith(":memory:")
    if is_dev:
        return

    # A packaged build running with at-rest encryption OFF is a security-relevant
    # state worth logging (e.g. the OS keychain was unavailable and the app fell
    # back to plaintext). This MUST be checked before the mm_packaged early-return
    # below, which otherwise suppresses every non-dev warning in the packaged app —
    # exactly the build where this warning matters.
    if settings.mm_packaged and not settings.mm_encryption_enabled:
        logger.warning(
            "SECURITY: packaged build is running with at-rest encryption DISABLED "
            "(database at %s is plaintext). Expected only when the OS keychain is "
            "unavailable; see the at-rest encryption note in SECURITY.md.", db_path,
        )

    # Packaged desktop app: loopback-only HTTP is correct (cookie_secure=False is
    # right for http://127.0.0.1, CORS is a no-op same-origin, docs are off via env).
    # The userData DB path is "non-dev", so without this exemption the three warnings
    # below would spam every launch and look alarming. See packaging plan §2.5.
    if settings.mm_packaged:
        return

    if not settings.cookie_secure:
        logger.warning(
            "SECURITY: cookie_secure=False with non-dev database (%s). "
            "Set MM_COOKIE_SECURE=true for production with HTTPS.", db_path,
        )
    if settings.enable_api_docs:
        logger.warning(
            "SECURITY: API docs enabled with non-dev database (%s). "
            "Set MM_ENABLE_API_DOCS=false for production.", db_path,
        )
    origins = settings.cors_origins.lower()
    if "localhost" in origins or "127.0.0.1" in origins:
        logger.warning(
            "SECURITY: CORS origins contain localhost with non-dev database (%s). "
            "Set MM_CORS_ORIGINS to your production domain.", db_path,
        )


@asynccontextmanager
async def lifespan(app: FastAPI):
    # Startup
    #
    # #716: every failure in THIS block is fatal — uvicorn logs a traceback, exits 3,
    # and the packaged app's only visible symptom is "the local engine exited
    # unexpectedly". `emit_fatal_startup` puts one marked line on stderr that Electron
    # lifts into the crash dialog, so a message like #692's "free up disk space and
    # relaunch" actually reaches the person who can act on it.
    #
    # `Exception`, not `BaseException`: a cancellation during startup is a shutdown,
    # not a fault, and must not be reported as one. Re-raised unchanged — this
    # REPORTS, it never handles, so uvicorn still refuses to serve.
    try:
        # #1043: a schedule value with no meaning is refused before anything runs.
        from .services.backup import (
            check_backup_settings,
            recover_interrupted_restore,
            sweep_abandoned_staging,
        )
        _settings_at_start = get_settings()
        check_backup_settings(
            _settings_at_start.auto_backup_interval_hours,
            _settings_at_start.auto_backup_max_count,
        )
        run_migrations()
        get_documents_dir().mkdir(parents=True, exist_ok=True)
        get_media_dir().mkdir(parents=True, exist_ok=True)
        get_backup_dir().mkdir(parents=True, exist_ok=True)
        # #1080: what a backup, a restore or a validation stopped partway left behind
        # — and the recordings a stopped restore had set aside, which until now came
        # back only at the next restore, unless a restore that outlived its app is
        # still running in another process (the restore lock, #1142). Neither raises.
        sweep_abandoned_staging(get_backup_dir())
        # #1225: what an import stopped before (or between) its commit and the move into
        # place left beside the data folders. Narrowed to the import's own prefix — that
        # folder also holds the restore's fixed-name staging, which is not ours to judge.
        from .services.project_portability import IMPORT_STAGING_PREFIX
        sweep_abandoned_staging(get_documents_dir().parent, prefix=IMPORT_STAGING_PREFIX)
        recover_interrupted_restore(
            Path(_settings_at_start.mm_database_path), get_media_dir()
        )
        cleanup_expired_sessions()
        # The data repairs every opened database gets — here and after a restore
        # (#1026). In a thread, off the event loop. Bounded: a settled install does a
        # few queries and opens nothing.
        from .services.data_repairs import run_data_repairs
        await asyncio.to_thread(run_data_repairs, SessionLocal)
        # #1742: the first request's reads, made here and rolled back. A database
        # damaged where they read started, then failed every request on every launch
        # (12 of 201 pages, measured) — no dialog, Settings unreachable. Refused now,
        # as an unreadable database, so the crash dialog can offer the newest backup.
        from .services.serving_check import check_the_first_request
        await asyncio.to_thread(
            check_the_first_request, SessionLocal, Path(_settings_at_start.mm_database_path)
        )
        _check_production_safety()
    except Exception as exc:
        emit_fatal_startup(exc)
        raise

    # Start the automatic backup (a DUE schedule, #1186) + consensus staleness sweep
    tasks = [asyncio.create_task(_consensus_sweep_loop())]
    if get_settings().auto_backup_interval_hours > 0:
        tasks.append(asyncio.create_task(_auto_backup_loop()))
    else:
        # #1043: 0 means OFF, as `MM_INACTIVITY_TIMEOUT_MINUTES=0` does. It used to
        # mean "sleep 0 seconds": 640 backups in a few seconds, measured.
        logger.warning(
            "Automatic backups are OFF (MM_AUTO_BACKUP_INTERVAL_HOURS=0). Backup now, "
            "Download Backup and the on-quit backup still work."
        )
    # #2195: the lengths of recordings that have none. It opens a file for each, so the
    # start never waits for it: 96 MB made to be slow cost 18 s, at every start.
    from .services.media_backfill import fill_beside_the_app
    stop_filling_lengths = await asyncio.to_thread(fill_beside_the_app, SessionLocal)

    yield

    # Shutdown: cancel loops, create final backup
    await asyncio.to_thread(stop_filling_lengths)
    for _task in tasks:
        _task.cancel()
    for _task in tasks:
        try:
            await _task
        except asyncio.CancelledError:
            pass
    _shutdown_backup()


_startup_settings = get_settings()
app = FastAPI(
    title="Mixed Measures",
    description="Mixed-methods research analysis platform",
    version="1.10.0",
    lifespan=lifespan,
    docs_url="/docs" if _startup_settings.enable_api_docs else None,
    redoc_url="/redoc" if _startup_settings.enable_api_docs else None,
    # openapi_url is independent of docs_url/redoc_url — leaving it at its default
    # serves the full schema at /openapi.json even with the UIs off. Disable it too
    # so packaged builds expose no API-introspection surface (P2 finding).
    openapi_url="/openapi.json" if _startup_settings.enable_api_docs else None,
)

# Rate limiting: return 429 with user-friendly message on limit exceeded
app.state.limiter = auth.limiter

async def _rate_limit_handler(request: Request, exc: RateLimitExceeded):
    return JSONResponse(
        status_code=429,
        content={"detail": "Too many attempts. Please wait a minute before trying again."},
    )

app.add_exception_handler(RateLimitExceeded, _rate_limit_handler)
if _startup_settings.mm_database_path.startswith(":memory:"):
    auth.limiter.enabled = False


async def _enospc_handler(request: Request, exc: OSError):
    """Disk-full anywhere in request handling → 507, not a generic 500 (#544).

    The media router's streaming copy already maps its own ENOSPC to 507, but
    Starlette spools a multipart body to the OS temp dir BEFORE any endpoint
    code runs — on a nearly-full disk that spool is the LIKELIER failure site,
    and it surfaces here as a raw OSError. Everything else re-raises so
    non-disk OSErrors keep their existing 500 path.
    """
    if exc.errno == errno.ENOSPC:
        return JSONResponse(
            status_code=507,
            content={"detail": "Not enough disk space to save the upload."},
        )
    raise exc

app.add_exception_handler(OSError, _enospc_handler)


#: What the sqlite3 C driver says when a bound int is outside SQLite's 64-bit
#: INTEGER range. SQLAlchemy does not wrap it, so it arrives bare. Pinned against the
#: driver by `test_oversized_id_is_a_refusal.py`'s canary.
SQLITE_INTEGER_OVERFLOW_MESSAGE = "Python int too large to convert to SQLite INTEGER"
OVERSIZED_ID_DETAIL = "A number in this request is too large to be an id."


async def _oversized_id_handler(request: Request, exc: OverflowError):
    """An id past SQLite's 64-bit range → 400, not a generic 500 (#1128).

    FastAPI's `int` is unbounded, so ``/api/projects/10000000000000000000000000000``
    reached the database and the driver raised. ONE handler rather than a bound per
    parameter, because the population is not only typed ints: 86 comma-separated
    ``*_ids`` query parameters, JSON-in-form fields and tagged tokens (``"conv:7"``)
    carry ids no annotation can bound, and the typed ones number ~790.

    🔴 **Keyed on the DRIVER's exact message, and everything else re-raised** (the
    `_enospc_handler` pattern above). An arithmetic overflow — ``int too large to
    convert to float``, ``math range error`` and the rest, none of which shares this
    text — is a bug, and must stay a 500 rather than read as "your request".
    ⚠️ It cannot name the field, and a route's own ``except Exception`` answers first.
    """
    if str(exc) == SQLITE_INTEGER_OVERFLOW_MESSAGE:
        return JSONResponse(status_code=400, content={"detail": OVERSIZED_ID_DETAIL})
    raise exc

app.add_exception_handler(OverflowError, _oversized_id_handler)


# #1024: every request that can reach the database holds a restore-gate slot, and
# is refused with a 503 while a restore replaces the file. Added FIRST, so it is the
# INNERMOST layer: a refusal still passes out through CORS and the security headers,
# and the Host and loopback-token checks turn a stranger away before it is counted.
app.add_middleware(DatabaseGateMiddleware, gate=db_gate)

# CORS configuration
_settings = get_settings()
app.add_middleware(
    CORSMiddleware,
    allow_origins=[o.strip() for o in _settings.cors_origins.split(",") if o.strip()],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


class HostValidationMiddleware(BaseHTTPMiddleware):
    """Reject requests whose Host header is not a loopback name (DNS-rebinding guard).

    A malicious web page can DNS-rebind its own domain to 127.0.0.1, making the
    victim's browser send requests that reach this server *as same-origin from the
    attacker page's perspective* — CORS never applies, responses are readable, and
    since /api/auth/status auto-provisions a session and returns the CSRF token in
    the body (J0), such a page would gain full API access. The browser preserves
    the ATTACKER'S hostname in the Host header, so refusing non-loopback Hosts
    closes the vector entirely. (Starlette's TrustedHostMiddleware can't wildcard
    ports — the packaged app binds a per-launch port — hence this custom check.)
    """

    def __init__(self, app, extra_allowed: frozenset[str] = frozenset()):
        super().__init__(app)
        self._allowed = frozenset({"127.0.0.1", "localhost", "[::1]"}) | extra_allowed

    async def dispatch(self, request: Request, call_next):
        host = request.headers.get("host", "")
        if host.startswith("["):  # bracketed IPv6 literal, e.g. [::1]:8000
            hostname = host.split("]", 1)[0] + "]"
        else:
            hostname = host.rsplit(":", 1)[0] if ":" in host else host
        if hostname.lower() not in self._allowed:
            return JSONResponse(status_code=400, content={"detail": "Invalid Host header"})
        return await call_next(request)


class SecurityHeadersMiddleware(BaseHTTPMiddleware):
    async def dispatch(self, request: Request, call_next):
        response = await call_next(request)
        response.headers["X-Content-Type-Options"] = "nosniff"
        # Allow framing for original document viewer (PDF iframe in DocumentCodingWorkbench)
        if "/original" in request.url.path:
            response.headers["X-Frame-Options"] = "SAMEORIGIN"
        else:
            response.headers["X-Frame-Options"] = "DENY"
        response.headers["Referrer-Policy"] = "strict-origin-when-cross-origin"
        response.headers["Permissions-Policy"] = "camera=(), microphone=(), geolocation=()"
        # CSP: restrict scripts/styles/fonts to same origin. Fonts are self-hosted
        # (src/assets/fonts via @font-face) — no Google CDN. 'unsafe-inline' in
        # style-src is for Tailwind/Radix inline styles (NOT fonts); it must stay.
        response.headers["Content-Security-Policy"] = (
            "default-src 'self'; "
            "script-src 'self'; "
            "style-src 'self' 'unsafe-inline'; "
            "img-src 'self' data: blob:; "
            "font-src 'self'; "
            "connect-src 'self'; "
            "media-src 'self' blob:; "
            "object-src 'none'; "
            "base-uri 'self'; "
            "form-action 'self'"
        )
        return response


class LoopbackTokenMiddleware(BaseHTTPMiddleware):
    """Require a per-launch shared secret on every /api request (loopback-trust guard).

    The packaged backend binds a loopback TCP port that ANY local process or OS
    account on the machine can reach (and, without the Host check below, a
    DNS-rebinding web page). Because the server returns DECRYPTED data, that
    silently voids the at-rest-encryption promise on shared/lab machines while the
    app runs (an internal audit). Electron mints a random token per launch, hands it to
    this process via MM_LOOPBACK_TOKEN, and injects it as a header on every renderer
    request; a caller that can't present the token gets 403.

    Gated on the token being set: dev `uvicorn` and the test suite pass no token, so
    this is inert there (same pattern as the encryption/Host gates). Only /api is
    guarded — /health is the Electron startup probe (a main-process request that
    carries no header) and exposes no project data, and the SPA shell + assets are
    public app code, not data. Constant-time compare avoids a timing oracle.
    """

    def __init__(self, app, token: str = ""):
        super().__init__(app)
        self._token = token

    async def dispatch(self, request: Request, call_next):
        if self._token and request.url.path.startswith("/api/"):
            supplied = request.headers.get("x-mm-loopback-token", "")
            if not secrets.compare_digest(supplied, self._token):
                return JSONResponse(status_code=403, content={"detail": "Forbidden"})
        return await call_next(request)


app.add_middleware(SecurityHeadersMiddleware)

# Per-launch loopback token (an internal audit): when Electron injects MM_LOOPBACK_TOKEN,
# every /api request must carry it as a header, so another local process or OS account
# on the machine can't reach the loopback port and pull the decrypted data the server
# returns (which would silently void at-rest encryption on shared machines). Inert when
# the env var is unset — dev `uvicorn` and the test suite set no token.
_LOOPBACK_TOKEN = os.environ.get("MM_LOOPBACK_TOKEN", "")
app.add_middleware(LoopbackTokenMiddleware, token=_LOOPBACK_TOKEN)


# #1743 — the engine PROVES it holds this launch's token before the shell opens its window.
#
# The shell checks the saved port is free, then lets it go, and this process binds it only
# after its whole startup (seconds; up to 30 minutes in a database update). Another program
# listening there in that gap used to pass the startup probe — any 200 from /health — and get
# the app window and the token. Now the shell sends a fresh random challenge with each probe
# and accepts only an answer carrying HMAC-SHA256(token, HEALTH_PROOF_PREFIX + challenge):
# a program without the token cannot compute it, and the token itself never travels.
#
# Hand-mirrored in `electron/backend-process.js` (HEALTH_PROOF_PREFIX, healthProof); both
# sides are pinned to one fixed vector computed by `openssl`, and
# `test_health_proof_1743.py` reads the shell's prefix so the two cannot drift.
HEALTH_PROOF_PREFIX = "mm-health-proof:"
# The shell sends 16 random bytes as hex. Anything else gets no proof: the engine must never
# sign words a caller chose freely.
_HEALTH_CHALLENGE = re.compile(r"[0-9a-f]{32}")


def health_proof(token: str, challenge: str) -> str:
    return hmac.new(
        token.encode("utf-8"),
        (HEALTH_PROOF_PREFIX + challenge).encode("utf-8"),
        hashlib.sha256,
    ).hexdigest()

# Outermost middleware (added last = runs first), so a bad Host is rejected before
# anything else executes. "testserver" is allowed only on a :memory: database —
# the same test-mode signal that disables the rate limiter above — so the
# TestClient suite passes while real deployments accept loopback names only.
app.add_middleware(
    HostValidationMiddleware,
    extra_allowed=(
        frozenset({"testserver"})
        if _startup_settings.mm_database_path.startswith(":memory:")
        else frozenset()
    ),
)

# Include routers
app.include_router(auth.router)
app.include_router(projects.router)
app.include_router(conversations.router)
app.include_router(observations.router)
app.include_router(segments.router)
app.include_router(codes.router)
app.include_router(codes.category_router)
app.include_router(coding.router)
app.include_router(notes.router)
app.include_router(memos.router)
app.include_router(export.router)
app.include_router(search.router)
app.include_router(participants.router)
app.include_router(dataset.router)
app.include_router(recode.router)
app.include_router(equivalence.router)
app.include_router(code_equivalence.router)
app.include_router(code_sets.router)
app.include_router(coding_marks.router)
app.include_router(code_variables.router)
app.include_router(coding_import.router)
app.include_router(analysis_domains.router)
app.include_router(crosswalk.router)
app.include_router(metrics.router)
app.include_router(materials.router)
app.include_router(code_analysis.router)
app.include_router(statistical_tests.router)
app.include_router(text_coding.router)
app.include_router(text_analysis.router)
app.include_router(excerpts.router)
app.include_router(all_notes.router)
app.include_router(correlations.router)
app.include_router(comparisons.router)
app.include_router(joint_display.router)
app.include_router(scratchpad.router)
app.include_router(data_quality.router)
app.include_router(quote_board.router)
app.include_router(codebook.router)
app.include_router(documents.router)
app.include_router(backup.router)
app.include_router(project_portability.router)
app.include_router(audit_trail.router)
app.include_router(canvas.router, prefix="/api/projects/{project_id}/canvases", tags=["canvases"])
app.include_router(canvas.image_router, prefix="/api/projects/{project_id}/canvas-images", tags=["canvas-images"])
app.include_router(media.router, prefix="/api/projects/{project_id}/conversations/{conversation_id}/media", tags=["media"])


@app.get("/health")
async def health_check(challenge: str | None = None):
    import shutil
    from sqlalchemy import text

    checks: dict[str, str] = {}
    # #1743: only with a launch token (the packaged app) and a well-formed challenge.
    if _LOOPBACK_TOKEN and challenge is not None and _HEALTH_CHALLENGE.fullmatch(challenge):
        checks["proof"] = health_proof(_LOOPBACK_TOKEN, challenge)

    # DB connectivity
    try:
        db = SessionLocal()
        db.execute(text("SELECT 1"))
        db.close()
        checks["database"] = "ok"
    except Exception as e:
        checks["database"] = f"error: {type(e).__name__}"

    # Disk space (warn below 100 MB free)
    try:
        settings = get_settings()
        usage = shutil.disk_usage(Path(settings.mm_data_dir))
        free_mb = usage.free / (1024 * 1024)
        checks["disk_free_mb"] = str(round(free_mb))
        if free_mb < 100:
            checks["disk"] = "low"
        else:
            checks["disk"] = "ok"
    except Exception as e:
        checks["disk"] = f"error: {type(e).__name__}"

    healthy = checks.get("database") == "ok" and checks.get("disk") != "low"
    status_code = 200 if healthy else 503
    from starlette.responses import JSONResponse
    return JSONResponse(
        {"status": "healthy" if healthy else "degraded", **checks},
        status_code=status_code,
    )


# ---------------------------------------------------------------------------
# Serve the built SPA same-origin (packaging plan §2.4).
#
# Registered LAST — after every router and /health — so it never shadows the
# API. Guarded by dist_dir().exists() so normal Vite dev (no build present) is
# untouched; only a packaged build or a local `npm run build` activates it.
# ---------------------------------------------------------------------------
_DIST_DIR = dist_dir()
if _DIST_DIR.exists():
    # Python's mimetypes consults the OS (the registry on Windows), where a
    # polluted .js Content Type (a well-documented PyInstaller-app failure class)
    # would have us serve the SPA bundle as text/plain — and Chromium's strict
    # module-MIME checking plus our X-Content-Type-Options: nosniff then refuse
    # to execute it, blanking the app. Register the types we ship explicitly so
    # serving never depends on host-machine state. (Delta-audit M9.)
    import mimetypes
    for _ext, _mime in {
        ".js": "text/javascript",
        ".mjs": "text/javascript",
        ".css": "text/css",
        ".html": "text/html",
        ".json": "application/json",
        ".svg": "image/svg+xml",
        ".woff2": "font/woff2",
        ".ico": "image/x-icon",
        ".wasm": "application/wasm",
    }.items():
        mimetypes.add_type(_mime, _ext)

    _assets_dir = _DIST_DIR / "assets"
    if _assets_dir.is_dir():
        app.mount("/assets", StaticFiles(directory=_assets_dir), name="assets")

    @app.get("/{full_path:path}")
    async def spa_fallback(full_path: str):
        # Unmatched /api/* paths must 404 as the API, NOT fall through to the SPA.
        # Starlette has no prefix reservation: without this guard a typo'd GET API
        # call returns index.html (HTTP 200 HTML), breaking the client's JSON error
        # handling. (Packaging plan review finding — the catch-all swallows API 404s.)
        if full_path == "api" or full_path.startswith("api/"):
            raise HTTPException(status_code=404, detail="Not Found")

        # Real root-level static files (favicon, fonts, etc.) served as-is.
        # Resolve and confirm containment so an encoded `..` can't escape the
        # bundle (StaticFiles guards /assets itself; this manual branch must too).
        if full_path:
            try:
                candidate = (_DIST_DIR / full_path).resolve()
            except (ValueError, OSError):
                # e.g. an embedded NUL byte (GET /%00x) raises ValueError from
                # Path.resolve(); treat it as a client-side route, not a 500.
                candidate = None
            dist_root = _DIST_DIR.resolve()
            if candidate and candidate.is_file() and candidate.is_relative_to(dist_root):
                return FileResponse(candidate)

        # Everything else is a client-side (BrowserRouter) route → serve the SPA.
        # no-cache (revalidate, not no-store): with the now-STABLE per-install
        # port (an internal audit), the renderer's HTTP cache persists across
        # launches — an auto-update must never serve a stale app shell. Hashed
        # /assets remain immutable-by-name, so revalidating only index.html
        # costs one conditional request.
        return FileResponse(
            _DIST_DIR / "index.html",
            headers={"Cache-Control": "no-cache"},
        )
