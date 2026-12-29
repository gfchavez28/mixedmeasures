"""The words a list prints beside a note (#2184), and the passage on the screen that says them (#2242).

A note is on a turn, a passage or a clip. A join or a split hides that turn, and the note stays on it, so
that an undo brings both back (`backend-invariants.md` §2). Through 1.9.0 every list of notes printed the
hidden turn's own text: a name edited out of the joined turn was still beside the note, on the page, in
Search and in the workbook.

`NotePassages.words` answers with what that turn's part of the SHOWN passage says now. Where nothing was
edited since, that is the turn's own words, as before, and never those of the others it was joined with.
⚠️ Where the words on BOTH sides of a join were edited, nothing says which side a new word is on, and the
few that stand there are shown with either (`plan_text_edit_rebase` widens over them). Never an old word.

`NotePassages.shown` answers with the id of that passage, for a link or a jump. The note's own `segment_id`
is the hidden turn: through 1.9.0 every way from a note to its words went there, landed on nothing, and
advised an undo, which would bring back a name taken out since. Every list sends both ids.

Every reader that prints `note.segment.text` asks here: `test_note_passage_2184.py` scans for one that does
not. What the project FILE carries of a hidden turn is another matter (#1370): an Unmerge needs its words.
"""

from __future__ import annotations

from collections.abc import Iterable

from sqlalchemy.engine import Row
from sqlalchemy.orm import Session

from ..models.note import Note
from ..models.segment import Segment
from .id_set import in_id_set
from .segment_operations import plan_text_edit_rebase
from .split_parts import parts_by_first

_ROW = (Segment.id, Segment.text, Segment.merged_into_id, Segment.split_into_id,
        Segment.observation_id)


def _hidden(line: Segment | Row) -> bool:
    return line.merged_into_id is not None or line.split_into_id is not None


def _stands(words: str, text: str) -> bool:
    """Whether the text says exactly these words. *Zelenka* does not stand in *Zelenkas*."""
    at = text.find(words)
    while at >= 0:
        end = at + len(words)
        if (at == 0 or text[at - 1].isspace()) and (end == len(text) or text[end].isspace()):
            return True
        at = text.find(words, at + 1)
    return False


def _laid_out(texts: list[str], between: str) -> tuple[str, list[tuple[int, int]]]:
    """The texts joined as a join joins them, and where each one stands in it."""
    spans, at = [], 0
    for text in texts:
        spans.append((at, at + len(text)))
        at += len(text) + len(between)
    return between.join(texts), spans


class NotePassages:
    """For one list of notes. Costs nothing where no note is on a hidden turn, and one query where
    the joined turns still hold the words."""

    def __init__(self, db: Session, notes: Iterable[Note]):
        self._db = db
        self._said: dict[int, tuple[int | None, str]] = {}
        joined = {n.segment.merged_into_id for n in notes if n.segment is not None} - {None}
        self._rows: dict[int, Row] = {}
        if joined:
            self._read(joined)

    def words(self, note: Note, limit: int | None = None) -> str | None:
        """The passage's words, cut to ``limit`` characters and *...*. None: the note is on no passage."""
        if note.segment is None:
            return None
        _, words = self._answer(note.segment)
        return words if limit is None or len(words) <= limit else words[:limit] + "..."

    def shown(self, note: Note) -> int | None:
        """The passage on the screen that says those words, the first of them after a split. Where none
        are left, or a clip has no label, the one that took the line's place. None: there is none."""
        return None if note.segment is None else self._answer(note.segment)[0]

    def _answer(self, line: Segment) -> tuple[int | None, str]:
        if line.id not in self._said:
            shown, words = self._now(line, 0, len(line.text or ""))
            self._said[line.id] = (self._in_its_place(line) if shown is None else shown), words
        return self._said[line.id]

    def _in_its_place(self, line: Segment | Row) -> int | None:
        """The first shown line where a hidden one was. A project file can name a line that is not in
        it, or go round in a circle: then there is none."""
        met = set()
        while line is not None and _hidden(line) and line.id not in met:
            met.add(line.id)
            line = next(iter(self._after(line)), None)
        return None if line is None or _hidden(line) else line.id

    def _now(self, line: Segment | Row, start: int, end: int) -> tuple[int | None, str]:
        """What this stretch of a line reads now, and the first shown line that says it."""
        text = line.text or ""
        if not _hidden(line):
            return line.id, text[start:end]
        if start >= end:
            return None, ""
        # The ordinary case first: the turn it was joined into still says exactly this.
        into = self._rows.get(line.merged_into_id)
        if into is not None and not _hidden(into) and _stands(text[start:end], into.text or ""):
            return into.id, text[start:end]
        before, after = self._before(line), self._after(line)
        # A clip's label is all its text, and a join writes them with a slash.
        between = " / " if line.observation_id is not None else " "
        was, stood = _laid_out([r.text or "" for r in before], between)
        now, stands = _laid_out([r.text or "" for r in after], between)
        at = next(span[0] for r, span in zip(before, stood) if r.id == line.id)
        (moved,) = plan_text_edit_rebase(was, now, [(0, at + start, at + end)]).quotes
        if moved.new_start is None:
            return None, ""       # none of its words are left
        parts = [
            (shown, words.strip()) for shown, words in (
                self._now(r, max(moved.new_start, a) - a, min(moved.new_end, b) - a)
                for r, (a, b) in zip(after, stands) if a < moved.new_end and moved.new_start < b)
            if words.strip()]
        return (parts[0][0] if parts else None), between.join(words for _, words in parts)

    def _before(self, line: Segment | Row) -> list[Row]:
        """The lines that one join or split hid together, in order."""
        same = (Segment.merged_into_id == line.merged_into_id if line.merged_into_id is not None
                else Segment.split_into_id == line.split_into_id)
        return self._db.query(*_ROW).filter(same).order_by(Segment.sequence_order, Segment.id).all()

    def _after(self, line: Segment | Row) -> list[Row]:
        """What took their place: the joined turn, or the parts of the split."""
        if line.merged_into_id is not None:
            ids = [line.merged_into_id]
        elif line.observation_id is not None:
            ids = [line.split_into_id]      # both halves have the whole label; its notes go to the first
        else:
            ids = [p.id for p in parts_by_first(self._db, [line.split_into_id]).get(
                line.split_into_id, [])]
        self._read(set(ids) - self._rows.keys())
        return [self._rows[i] for i in ids if i in self._rows]

    def _read(self, ids: set[int]) -> None:
        if ids:
            self._rows.update({
                r.id: r for r in self._db.query(*_ROW).filter(in_id_set(Segment.id, ids))})
