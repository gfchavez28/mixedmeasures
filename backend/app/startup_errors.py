"""Fatal startup failures, and the one channel that carries them to the user (#716).

## The problem this solves

The startup migration is the only destructive path in the app, and #692 correctly
made a failed pre-migration backup REFUSE to migrate, raising a message written for
a human: *"Could not create the pre-migration backup at ⟨path⟩: ⟨reason⟩. No
migration was applied and your data is untouched. Free up disk space (or fix
permissions on ⟨dir⟩) and relaunch."*

That text went to stderr. In the packaged app the backend is a spawned child, so the
researcher saw only *"The local engine exited unexpectedly."* Every natural response
to that — reinstall, delete the data folder, restore an old copy — is worse than the
actual situation, which is that their data is fine and they need to free some disk.

## Why a prefix rather than the alternatives

Measured, not assumed: a lifespan failure exits **3** (not 1), and uvicorn logs the
exception as a multi-line traceback with absolute source paths through its own
`ERROR:` formatter. So:

- **Dumping raw stderr** into the dialog would show that traceback. Wrong for a user.
- **An exit-code table** invents a contract for two toolchains to drift apart on —
  this repo already has a documented case of each side validating its own half while
  both stayed green (arch-debt Seam B).
- A **marker prefix** carries exactly the text we authored, and nothing else.

## Membership is structural, not a list

`FatalStartupError` is the registry. A new member joins by SUBCLASSING, so it cannot
be added without the reporter noticing it — the #515/#676 lesson (pin the
relationship, never enumerate the variants you happen to know about).
"""
import sys
from typing import TextIO

#: The marker Electron scans stderr for. Deliberately unlike anything a library logs.
MM_FATAL_PREFIX = "MM-FATAL: "

#: Beyond this the dialog stops being readable. A pathological ``str(exc)`` (a driver
#: echoing a query, say) must not produce a wall of text the user cannot dismiss past.
MAX_FATAL_MESSAGE_CHARS = 800

#: Characters that would break the line-oriented channel (or render as garbage in a
#: dialog), mapped to a plain space. Deliberately NARROW — see `fatal_startup_message`.
_LINE_SAFE = str.maketrans(
    {
        **{c: " " for c in range(0x20)},  # C0 controls: \t \n \r \v \f and friends
        0x7F: " ",  # DEL
        0x85: " ",  # NEL — a line break to `str.split()`, invisible to a human
        0x2028: " ",  # LINE SEPARATOR
        0x2029: " ",  # PARAGRAPH SEPARATOR
    }
)


class FatalStartupError(Exception):
    """Startup cannot continue, and this exception's message is written FOR the user.

    Subclass this when the failure has a recovery step a researcher can actually take
    — the packaged app shows `str(exc)` **verbatim** in its crash dialog, so the
    message must read as guidance ("free up disk space and relaunch"), not as a
    diagnostic ("sqlite3.OperationalError: disk I/O error").

    Anything NOT deriving from this still gets a marker line, but framed honestly as
    an unexpected failure rather than as advice — see `fatal_startup_message`.

    `fatal_kind` (#1742): when the shell can offer a way out of this failure, which
    one — a word from `FATAL_KINDS`, written on its own marked line after the message
    (`emit_fatal_startup`). None for every failure whose way out is the message itself.
    """

    fatal_kind: str | None = None


class PortInUseError(FatalStartupError):
    """#1743 — another program holds the port the shell chose for this launch.

    The shell checks the port is free, then lets it go, and the engine binds it only after
    its whole startup. A program that started listening there in between answers the shell's
    probe without the token's proof (the shell then says so itself), or answers something
    else, or nothing — and then uvicorn cannot bind and exits 1 with only a log line, which
    reached the dialog as "the local engine exited unexpectedly". `run_server.py` reports it
    with this message instead. Words kept in step with `backend-process.js::foreignPortMessage`.
    """


def port_in_use_message(port: int) -> str:
    return (
        f"Another program on this computer is using the address Mixed Measures needs "
        f"(port {port}), so Mixed Measures could not start. Quit, then start Mixed Measures "
        f"again: it will choose a different port."
    )


def fatal_startup_message(exc: BaseException) -> str:
    """The single line of user-facing text for a startup failure.

    ONE line by construction: the Electron side is line-oriented, so an embedded
    newline would truncate the message at the split.

    ⚠️ This used to be `" ".join(text.split())`, and a bare `str.split()` collapses
    **29 Unicode whitespace characters**, not the handful that break the channel —
    including **U+00A0 NO-BREAK SPACE** and the U+2000–U+200A spaces, which are legal
    in a Windows folder name and arrive here inside a real path. A researcher whose
    project folder contains one saw it silently become a plain space, so the path in
    the dialog named a directory that does not exist. The reader splits on `\\r?\\n`,
    so the requirement is only "no line breaks"; `_LINE_SAFE` maps exactly the
    control/separator characters and leaves every printable space alone. Runs of
    ASCII space are then collapsed by splitting on `" "` **explicitly** — the
    argument-less form is the bug.

    A `FatalStartupError` speaks for itself. Anything else is framed as unexpected and
    keeps its type name and message: a bare "Mixed Measures could not start" helps
    nobody, and a one-line `str(exc)` is a diagnostic, not a stack trace — the thing
    worth keeping out of the dialog is the traceback, and that never reaches here.
    """
    if isinstance(exc, FatalStartupError):
        text = str(exc)
    else:
        detail = str(exc).strip()
        text = f"Mixed Measures could not start. {type(exc).__name__}"
        text = f"{text}: {detail}" if detail else f"{text}."

    text = " ".join(part for part in text.translate(_LINE_SAFE).split(" ") if part)
    if len(text) > MAX_FATAL_MESSAGE_CHARS:
        text = text[: MAX_FATAL_MESSAGE_CHARS - 1].rstrip() + "…"
    return text


def _write_marker_line(out: TextIO, line: str) -> None:
    """Put `line` on `out` as **UTF-8**, whatever `out`'s own text encoding is.

    ## Why this cannot be left to the interpreter (#762)

    `electron/backend-process.js` sets `PYTHONIOENCODING=utf-8` on the spawn env and
    a unit test proves the dict contains it. **The frozen backend ignores it.**
    Measured against the shipped v1.3.1 `mm-backend.exe` on Windows, and reproduced
    in a minimal PyInstaller build, with the variable confirmed present in the
    child's own `os.environ`::

        env_PYTHONIOENCODING = 'utf-8'   →   sys.stderr.encoding = 'cp1252'

    `PYTHONUTF8=1` and `PYTHONLEGACYWINDOWSSTDIO=1` are ignored too, and
    `sys.flags.utf8_mode` stays 0 — PyInstaller configures the interpreter's stdio
    itself, so no environment variable can fix this from the outside. The env pin is
    kept (it is still correct for an unfrozen backend) but it is NOT what makes the
    channel safe; this function is.

    ## Why the failure was invisible

    `sys.stderr` defaults to ``errors='backslashreplace'``, so the existing guard
    covers a character cp1252 **cannot** encode (`李明` → a literal ``\\u674e\\u660e``,
    ugly but obviously wrong). A Latin-1 character it **can** encode is worse: `É`
    goes out as the single byte ``0xC9``, which is not valid UTF-8, so the reader's
    `StringDecoder` yields U+FFFD and the path silently names nowhere. Both halves
    stayed green because each side validated its own encoding.

    We own both ends of this channel, so we encode it ourselves and hand bytes to the
    byte layer. `errors="backslashreplace"` covers the one string UTF-8 cannot encode:
    a lone surrogate, which Windows paths can carry via `surrogatepass`.

    ⚠️ `out.flush()` FIRST — the text layer may hold buffered output, and bytes
    written underneath it would otherwise land ahead of text queued before them.
    ⚠️ A stream with no `.buffer` (a `StringIO` under test) has no byte layer to use,
    so the text write is the honest fallback rather than a silent no-op.
    """
    buffer = getattr(out, "buffer", None)
    if buffer is None:
        out.write(line)
        out.flush()
        return
    out.flush()
    buffer.write(line.encode("utf-8", "backslashreplace"))
    buffer.flush()


#: The marker for a startup PHASE the shell should know about (#1362). Mirrored in
#: `electron/fatal-error.js`, like `MM_FATAL_PREFIX`. Not a failure: the dialog never
#: shows these lines.
MM_PHASE_PREFIX = "MM-PHASE: "

#: The phases this backend announces. `migrating` goes out when an update of the
#: database is about to start (before its pre-migration copy); `migrated` when it has
#: committed. The shell waits for the update with its own, longer deadline in between.
STARTUP_PHASES = ("migrating", "migrated")

#: The one line `run_server.py`'s key check prints (#1742): the shell's answer to "does
#: this recovery key open the database?", asked BEFORE it stores the key. Mirrored in
#: `electron/backend-process.js` (`KEY_CHECK_PREFIX`, `KEY_CHECK_RESULTS`) and pinned by
#: `test_key_check_1742.py::TestCrossLanguageContract`, like the two prefixes above. It
#: goes to STDOUT and is never a failure: the check is not a startup, and no dialog
#: shows its output. ASCII only (#873): the payload is a word from the tuple below.
KEY_CHECK_PREFIX = "MM-KEY-CHECK: "

#: `opens` — the key reads the database · `absent` — no database there, or an empty file ·
#: `not_a_database` — the driver's "file is not a database", which is what a WRONG key
#: gets (and garbage) · `unreadable` — anything else the driver said (damage, a lock,
#: permissions). Only `opens` lets the shell store the key.
KEY_CHECK_RESULTS = ("opens", "absent", "not_a_database", "unreadable")

#: The one line `run_server.py`'s startup restore prints (#1742, its second half): the
#: crash dialog's *Restore the newest backup*, run in a short process of its own
#: (`MM_STARTUP_RESTORE=find|run`) after a startup refused an unreadable database.
#: The payload is one JSON object (`json.dumps`, so ASCII, #873) whose `result` is a
#: word from the tuple below. Mirrored in `electron/backend-process.js`
#: (`STARTUP_RESTORE_PREFIX`, `STARTUP_RESTORE_RESULTS`) and pinned by
#: `test_startup_restore_1742.py::TestCrossLanguageContract`. STDOUT, never a failure.
STARTUP_RESTORE_PREFIX = "MM-RESTORE: "

#: `find` answers `found` (the newest backup it may restore, described) or `none`;
#: `run` answers `restored`, `not_started` (nothing was changed), `partway` (the swap
#: happened and something after it failed) or `failed` (an error no arm names).
STARTUP_RESTORE_RESULTS = ("found", "none", "restored", "not_started", "partway", "failed")


#: The marker for WHICH KIND of fatal startup failure this is, when the shell can offer
#: a way out of it (#1742, its second half): a word from `FATAL_KINDS`, on its own line
#: right after the `MM-FATAL:` line and in the same write. Mirrored in
#: `electron/fatal-error.js` (`MM_FATAL_KIND_PREFIX`, `FATAL_KINDS`) and pinned by
#: `test_startup_restore_1742.py::TestCrossLanguageContract`. ASCII only (#873). The
#: message stays the guidance; the kind only tells the shell which buttons to add.
MM_FATAL_KIND_PREFIX = "MM-FATAL-KIND: "

#: `database_damaged` — SQLite says the database is damaged: the crash dialog offers
#: *Restore the newest backup*. `database_not_opened` — SQLite says "file is not a
#: database" (damaged at its start, another installation's, or not a database): the
#: restore, and on an encrypted install the recovery-key import as well. Decided by
#: `database.unreadable_database_kind`.
FATAL_KINDS = ("database_damaged", "database_not_opened")


def emit_startup_phase(phase: str, stream: TextIO | None = None) -> None:
    """Tell the shell which startup phase this is (#1362). Never raises.

    The lifespan migrates BEFORE uvicorn serves, so `/health` cannot say "updating";
    stderr is the channel the shell already reads and buffers across chunks for
    `MM-FATAL:`. The same writer as the fatal line (bytes, never `logging`), and the
    payload is ASCII from `STARTUP_PHASES`, never user data.
    """
    if phase not in STARTUP_PHASES:
        raise ValueError(f"unknown startup phase {phase!r}")
    out = stream if stream is not None else sys.stderr
    if out is None:
        return
    try:
        _write_marker_line(out, f"\n{MM_PHASE_PREFIX}{phase}\n")
    except Exception:  # noqa: BLE001 — a report must never stop the startup it reports
        pass


def emit_fatal_startup(exc: BaseException, stream: TextIO | None = None) -> None:
    """Write the marker line to stderr. Never raises, never masks `exc`.

    Deliberately NOT routed through `logging`. A fatal message must not depend on the
    logging configuration being correct, and #631 is the reason that is not paranoia:
    alembic's `fileConfig` disabled all 31 `app.*` loggers on every boot for months,
    silencing exactly this class of caught-and-reported failure. A direct write also
    guarantees the marker reaches the line unprefixed by a formatter.

    The leading newline is for the human reading a terminal — it separates the fatal
    from whatever partial line preceded it. It is NOT what makes parsing correct; the
    reader searches for the marker anywhere in a line, so glued output still resolves.

    `stream` is an injection point for tests. When it is None we re-read `sys.stderr`
    at call time rather than binding it as a default, because **a PyInstaller windowed
    build has `sys.stderr = None`** — the spec still says `console=True` today, and
    its own comment says "flip to False later", so this guard is a live concern rather
    than a hypothetical one.

    #1742: a failure the shell can offer a way out of carries its KIND on a second
    marked line, in the SAME write — so the two arrive together, and a kind can never
    reach the shell without the message it belongs to. An unknown kind is not written.
    """
    out = stream if stream is not None else sys.stderr
    if out is None:
        return
    try:
        kind = getattr(exc, "fatal_kind", None)
        tail = f"{MM_FATAL_KIND_PREFIX}{kind}\n" if kind in FATAL_KINDS else ""
        _write_marker_line(out, f"\n{MM_FATAL_PREFIX}{fatal_startup_message(exc)}\n{tail}")
    except Exception:  # noqa: BLE001
        # This runs while `exc` is propagating. A failure to REPORT must never
        # replace the failure being reported — the user would lose the real cause
        # and gain a meaningless one.
        pass
