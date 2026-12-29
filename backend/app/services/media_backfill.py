"""One-shot backfill of `media_duration_seconds` for recordings that have none (#574).

Duration extraction runs at ATTACH time only, so the `4f61ac0` fix (`.mov`/`.mp4`
via `moov/mvhd`) and #573's WebM probe help NEW uploads and nothing else. Every
`.mov` and `.webm` attached since video V1 kept `media_duration_seconds = NULL`
forever. That is cosmetic for a Conversation — the transcript drives the timeline
and the browser reports the element's own duration — but an Observation's
timeline IS the recording: `cut_clips` refuses fixed-interval slicing without a
length, and the coverage denominator silently falls back to the farthest clip end.

**Runs on every boot, not once.** Two paths keep MINTING NULL durations after the
fix, so a done-flag would be wrong: `copy_recording` propagates the source's value
verbatim across the D17 recording-reuse hatch, and `.mmproject` import both
restores serialized NULLs and nulls all six media columns when the archive's file
is absent on disk (an `include_media=False` export). The `IS NULL` filter is what
makes repetition cheap — once everything readable is filled, the pass is one
query and no file IO.

Deliberately NOT a migration (it needs file IO and the media dir, neither of
which belongs in Alembic) and deliberately not a `scripts/` command: `scripts/`
is absent from the PyInstaller `datas`, so it does not exist inside the packaged
desktop app — where every affected user is.

🔴 **The start does not wait for it (#2195).** It opens a file for each recording with no
length, and a project file can bring any number of them, made to be slow: past
Electron's 60 s the app could not be opened, nor the project reached to delete it. So
`main.py` starts `fill_beside_the_app` once the app answers, and `run_data_repairs`
does the pass itself only for a restore, when nobody else is in the database.
"""

import logging
import threading
from collections import Counter
from collections.abc import Callable
from pathlib import Path
from typing import NamedTuple

from sqlalchemy.orm import Session

from ..models.conversation import Conversation
from ..models.observation import Observation
from . import media_storage
from .media_duration import _extract_duration
from .restore_gate import db_gate

logger = logging.getLogger(__name__)

# The two recording owners. Their media blocks are column-identical, so one loop
# covers both — the same (kind, model) shape `project_portability` already uses.
_OWNERS = (("conversation", Conversation), ("observation", Observation))

#: How long a quit waits for the recording being read. One takes a quarter of a second at most
#: (`media_duration.MAX_READS`), and the next start does what is left.
STOP_WAIT_SECONDS = 2


class _Recording(NamedTuple):
    kind: str
    model: type
    id: int
    project_id: int
    format: str


def _without_length(db: Session) -> list[_Recording]:
    return [
        _Recording(kind, model, *row) for kind, model in _OWNERS
        for row in db.query(model.id, model.project_id, model.media_format).filter(
            model.media_filename.isnot(None), model.media_duration_seconds.is_(None))]


def _as_it_is(path: Path) -> tuple[int, int] | None:
    """Which file this is, or None where there is none."""
    try:
        stat = path.stat()
    except OSError:
        return None
    return stat.st_mtime_ns, stat.st_size


def _fill(db: Session, recording: _Recording) -> str:
    """One recording's length, and what came of it. The file is read before anything is written, so
    nobody who saves meanwhile waits for it."""
    model = recording.model
    # #1723: a format we never store has no path (the builder refuses it), so it
    # counts as unreadable — this runs at every startup, on every row.
    path = media_storage.original_media_path(
        recording.project_id, recording.kind, recording.id, recording.format,
    )
    if path is None:
        return "unreadable"
    # A row whose file is gone is a normal state, not an error (#551):
    # media-excluded backups and manual cleanups both produce it.
    if (read := _as_it_is(path)) is None:
        return "missing_file"
    duration = _extract_duration(path, recording.format)
    if duration is None:
        # Formats whose container carries no answer — a live-muxed WebM
        # most often. These are re-probed on every boot by design; the
        # cost is a bounded header walk, never a full read.
        return "unreadable"
    # Only TRUE NULLs are touched. There is no provenance marker on this
    # column, so a client-measured value and a container probe are
    # indistinguishable once stored — and the browser's number is often
    # the better one. Overwriting would silently replace a measurement
    # with a declaration.
    filled = db.query(model).filter(
        model.id == recording.id, model.media_format == recording.format,
        model.media_filename.isnot(None), model.media_duration_seconds.is_(None),
    ).update({model.media_duration_seconds: duration})
    if not filled or _as_it_is(path) != read:
        db.rollback()       # somebody replaced it, removed it or measured it meanwhile
        return "changed"
    db.commit()
    return "filled"


def backfill_media_durations(db: Session) -> Counter:
    """Fill `media_duration_seconds` wherever it is NULL and the file can answer.

    Returns a count breakdown for logging. Never raises: a probe that fails is a
    row we skip, not a startup that dies.
    """
    counts = Counter(filled=0, missing_file=0, unreadable=0)
    counts.update(_fill(db, recording) for recording in _without_length(db))
    return counts


def _say(counts: Counter) -> None:
    """The log names the skip reasons, so "why is my recording still lengthless?" is answerable
    from it instead of by re-deriving the format matrix."""
    if counts.total():
        logger.info(
            "Media duration backfill: filled %d, skipped %d (file absent), "
            "skipped %d (container carries no duration), left %d (changed meanwhile)",
            counts["filled"], counts["missing_file"], counts["unreadable"], counts["changed"],
        )


def run_media_duration_backfill(session_factory) -> None:
    """The pass for a restore, via `data_repairs.run_data_repairs` (#1026): own session, never
    fails its caller. At a start it does nothing: see the module."""
    if not db_gate.restoring:
        return
    db = session_factory()
    try:
        _say(backfill_media_durations(db))
    except Exception:
        db.rollback()
        logger.exception("Media duration backfill failed; the restore goes on")
    finally:
        db.close()


def fill_beside_the_app(session_factory) -> Callable[[], None]:
    """Start the pass in a thread of its own, where some recording has no length. Returns what stops
    it. `main.py` calls this once the app can answer; it never raises.

    A daemon thread, not `asyncio.to_thread`: the loop waits for those at a quit. Each recording is
    a turn of its own at the restore gate (#1024), so a restore waits for one file and not for the
    pass, which then ends: a restore fills in the lengths of what it brings."""
    try:
        db = session_factory()
        try:
            recordings = _without_length(db)
        finally:
            db.close()
    except Exception:
        logger.exception("Media duration backfill failed; the start goes on")
        return lambda: None
    if not recordings:
        return lambda: None
    stopped = threading.Event()

    def fill() -> None:
        counts: Counter = Counter()
        for recording in recordings:
            if stopped.is_set() or not db_gate.try_enter():
                break
            try:
                db = session_factory()
                try:
                    counts[_fill(db, recording)] += 1
                except Exception:
                    db.rollback()
                    logger.exception("Media duration backfill: one recording was left out")
                finally:
                    db.close()
            finally:
                db_gate.leave()
        _say(counts)

    thread = threading.Thread(target=fill, name="media-lengths", daemon=True)
    thread.start()

    def stop() -> None:
        stopped.set()
        thread.join(STOP_WAIT_SECONDS)
    return stop
