"""The marks a Windows text document lost at import, put back (#2104, D446).

Through 1.9.0 a `.txt` that is not UTF-8 was read as latin-1, where Windows' quotation marks,
dashes, ellipsis and € are invisible control characters: “It’s fine” was stored as
`\\x93It\\x92s fine\\x94`. The reader was corrected in #1233. This corrects what it stored.

**One rule, two doors.** `repair_text_documents` is the database's (`data_repairs`: every start,
and after a restore). `repair_project_file` is a `.mmproject`'s, on the parsed file: a merge
compares words, so an older copy has to be repaired before it is compared, or every merge of one
is refused; and repairing the file never touches a row that was already here (#714).

**Each character becomes exactly one,** so no quote, coding or note moves.

🔴 **Which documents, decided per document and never per passage:**
- its format is `txt`;
- none of its passages holds a character Windows text has no letter for (`_NO_LETTER`): it was
  probably another alphabet, and half a repair would hide that;
- the kept original, where there is one, is not UTF-8. 1.9.0 read a UTF-8 file as it stands, so
  such a character in one was in the file (U+0085 is a line end on some systems), and would come
  out as an ellipsis nobody wrote.

🔴 **A quote on a Canvas is a COPY of the words** (`canvas_embed_scrub.py`), in a section, in each
saved version and in a joint display's pins, and it does not say which document it is from. It is
repaired when its quote is on a repaired document, or, its quote deleted, when its words are in
one. Never a survey answer's: answers are not repaired (#2117), and a withdrawal finds an answer's
quote by its exact words.

Not reached: a memo or a note somebody pasted from such a document, and an ellipsis that stood at
a paragraph's end (latin-1's `\\x85` counts as a space, so the import trimmed it).
"""

from __future__ import annotations

import json
import logging
import re
from collections.abc import Callable, Iterable, Iterator
from dataclasses import dataclass, field

from sqlalchemy import LargeBinary, bindparam, cast, func, select, update
from sqlalchemy.orm import Session

from ..config import get_documents_dir
from ..models.canvas import Canvas, CanvasSnapshot, CanvasTheme
from ..models.document import Document
from ..models.excerpt import Excerpt
from ..models.segment import Segment
from .canvas import extract_theme_searchable_text, update_theme_content
from .canvas_embed_scrub import ACT_REPORT, _as_int, _embed_attrs
from .uploaded_text import WINDOWS_TEXT

logger = logging.getLogger(__name__)

TEXT_FORMAT = "txt"
#: What a document upload may weigh (`routers/helpers.py::MAX_UPLOAD_SIZE`).
MAX_TEXT_ORIGINAL_BYTES = 50 * 1024 * 1024
_LOST = re.compile("[\x80-\x9f]")
#: The five Windows text has no letter for.
_NO_LETTER = re.compile("[\x81\x8d\x8f\x90\x9d]")
_MARKS = {code: bytes([code]).decode(WINDOWS_TEXT)
          for code in range(0x80, 0xA0) if not _NO_LETTER.match(chr(code))}


def with_marks(text: str) -> str:
    """The text as its author wrote it, the same length."""
    return text.translate(_MARKS)


def _words(text: str) -> int:
    """`document_import.segment_document`'s count. The old ellipsis counted as a space, so
    *wait…then* was two words and is one."""
    return len(text.split())


def _was_read_as_latin_1(original: bytes | None) -> bool:
    """Whether 1.9.0 read this file as latin-1. A file that was not kept cannot say it did not."""
    if original is None:
        return True
    try:
        original.decode("utf-8-sig")
    except UnicodeDecodeError:
        return True
    return False


def _documents_to_repair(
    lost: dict[int, list[str]], original_of: Callable[[int], bytes | None],
) -> set[int]:
    """The rule. ``lost``: each text document's passages that hold a lost mark.

    ⚠️ Not named ``passages``: that is a route's name (`routers/joint_display.py`), and the guards
    that follow calls by name then take an import for one that asks the blind rule (#1615)."""
    return {
        doc_id for doc_id, texts in lost.items()
        if not any(_NO_LETTER.search(t) for t in texts) and _was_read_as_latin_1(original_of(doc_id))
    }


@dataclass
class _Quotes:
    """Whose words a Canvas quote holds, in one project."""

    #: Every live quote's id: is it on a repaired document?
    live: dict[int, bool]
    #: The repaired passages as they read before.
    before: list[str]

    def _ours(self, attrs: dict, text: str) -> bool:
        if attrs.get("conversationId") is not None or attrs.get("observationId") is not None:
            return False
        on_repaired = self.live.get(_as_int(attrs.get("excerptId")))
        return on_repaired if on_repaired is not None else any(text in t for t in self.before)

    def repair(self, content: dict) -> bool:
        """Put the marks back in one section's quotes, in place. True if any changed."""
        changed = False
        for attrs in _embed_attrs(content, where="a canvas section", act=ACT_REPORT):
            text = attrs.get("displayText")
            if isinstance(text, str) and _LOST.search(text) and self._ours(attrs, text):
                attrs["displayText"] = with_marks(text)
                changed = True
        return changed


def _repaired_copy(item: dict, quotes: _Quotes) -> bool:
    """One section as a saved version or a project file holds it, its search text with it."""
    raw = item.get("content")
    content = json.loads(raw) if isinstance(raw, str) and raw else raw
    if not isinstance(content, dict) or not quotes.repair(content):
        return False
    item["content"] = json.dumps(content) if isinstance(raw, str) else content
    item["searchable_text"] = extract_theme_searchable_text(content)
    return True


# ── The database ────────────────────────────────────────────────────────────


@dataclass
class TextRepair:
    """What one run changed. Counts only."""

    documents: int = 0
    passages: int = 0
    sections: int = 0
    versions: int = 0
    #: Canvas copies left as they were because they could not be read.
    unread: int = 0


def _held():
    """Every text document's passages that hold a lost mark, hidden ones too (undoing a merge or
    a split brings them back). The gate and the work list in one, so a settled install pays this.

    ⚠️ The byte test is there for the time: these characters are 0xC2 and one more in UTF-8, and
    GLOB reads letter by letter. 100,000 passages, encrypted: 0.45 s with GLOB alone, 0.2 s so.
    """
    return (
        select(Segment.id, Segment.document_id, Document.project_id, Segment.text)
        .join(Document, Segment.document_id == Document.id)
        .where(
            Document.source_format == TEXT_FORMAT,
            func.instr(cast(Segment.text, LargeBinary), b"\xc2") > 0,
            Segment.text.op("GLOB")("*[\x80-\x9f]*"),
        )
    )


def _kept_original(project_id: int, document_id: int) -> bytes | None:
    path = get_documents_dir() / str(project_id) / str(document_id) / f"original.{TEXT_FORMAT}"
    try:
        return path.read_bytes()
    except OSError:
        return None


def repair_text_documents(db: Session) -> TextRepair:
    """The database's door. The caller commits, so the words and their quotes change together."""
    report = TextRepair()
    rows = db.execute(_held()).all()
    if not rows:
        return report
    lost: dict[int, list[str]] = {}
    project_of: dict[int, int] = {}
    for _, doc_id, project_id, text in rows:
        lost.setdefault(doc_id, []).append(text)
        project_of[doc_id] = project_id
    repaired = _documents_to_repair(lost,lambda d: _kept_original(project_of[d], d))
    changes = [
        {"b_id": seg_id, "b_text": with_marks(text), "b_words": _words(with_marks(text))}
        for seg_id, doc_id, _, text in rows if doc_id in repaired
    ]
    if not changes:
        return report
    table = Segment.__table__
    db.flush()
    db.connection().execute(
        update(table).where(table.c.id == bindparam("b_id"))
        .values(text=bindparam("b_text"), word_count=bindparam("b_words")),
        changes,
    )
    db.expire_all()
    report.documents, report.passages = len(repaired), len(changes)
    for project_id in sorted({project_of[d] for d in repaired}):
        in_project = {d for d in repaired if project_of[d] == project_id}
        _repair_canvases(db, project_id, _Quotes(
            live={
                quote_id: doc_id in in_project for quote_id, doc_id in db.execute(
                    select(Excerpt.id, Segment.document_id)
                    .outerjoin(Segment, Excerpt.segment_id == Segment.id)
                    .where(Excerpt.project_id == project_id))
            },
            before=[t for d in in_project for t in lost[d]],
        ), report)
    return report


def _repair_canvases(db: Session, project_id: int, quotes: _Quotes, report: TextRepair) -> None:
    """Every section and every saved version of the project's Canvases. One that cannot be read
    is left as it is and logged: this must not stop the app from starting."""
    canvas_ids = select(Canvas.id).where(Canvas.project_id == project_id)
    for theme in db.query(CanvasTheme).filter(
        CanvasTheme.canvas_id.in_(canvas_ids), CanvasTheme.content.isnot(None),
    ):
        try:
            content = json.loads(theme.content)
            if isinstance(content, dict) and quotes.repair(content):
                update_theme_content(db, theme, content)
                report.sections += 1
        except Exception:
            report.unread += 1
            logger.exception("Text repair (#2104): canvas section %s left as it was", theme.id)
    for version in db.query(CanvasSnapshot).filter(CanvasSnapshot.canvas_id.in_(canvas_ids)):
        try:
            data = json.loads(version.snapshot_data)
            themes = data.get("themes") if isinstance(data, dict) else None
            if any([_repaired_copy(t, quotes) for t in themes or [] if isinstance(t, dict)]):
                version.snapshot_data = json.dumps(data)
                report.versions += 1
        except Exception:
            report.unread += 1
            logger.exception("Text repair (#2104): saved canvas version %s left as it was", version.id)


# ── A project file ──────────────────────────────────────────────────────────


@dataclass
class _RepairedRows:
    """A file's segments with the marks back, as re-iterable as what it wraps
    (`project_portability._ArchiveRows`: the import passes over them four times)."""

    rows: Iterable[dict]
    documents: set[int] = field(default_factory=set)

    def __iter__(self) -> Iterator[dict]:
        for item in self.rows:
            text = item.get("text")
            if item.get("document_id") in self.documents and isinstance(text, str) and _LOST.search(text):
                text = with_marks(text)
                item = {**item, "text": text, "word_count": _words(text)}
            yield item

    def __bool__(self) -> bool:
        return bool(self.rows)


def repair_project_file(data: dict, original_of: Callable[[int], bytes | None]) -> None:
    """A `.mmproject`'s door, on the parsed file and in place, every id still the FILE's.

    A file with no text document pays nothing; one with some pays a pass over its segments.
    Saved versions of a Canvas do not travel in a file.
    """
    text_documents = {d.get("_original_id") for d in data.get("documents") or []
                      if d.get("source_format") == TEXT_FORMAT}
    if not text_documents:
        return
    lost: dict[int, list[str]] = {}
    document_of: dict[int, int] = {}
    for item in data.get("segments") or []:
        doc_id = item.get("document_id")
        if doc_id not in text_documents:
            continue
        document_of[item.get("_original_id")] = doc_id
        text = item.get("text")
        if isinstance(text, str) and _LOST.search(text):
            lost.setdefault(doc_id, []).append(text)
    repaired = _documents_to_repair(lost,original_of)
    if not repaired:
        return
    data["segments"] = _RepairedRows(data["segments"], repaired)
    quotes = _Quotes(
        live={e.get("_original_id"): document_of.get(e.get("segment_id")) in repaired
              for e in data.get("excerpts") or []},
        before=[t for d in repaired for t in lost[d]],
    )
    for theme in data.get("canvas_themes") or []:
        try:
            _repaired_copy(theme, quotes)
        except Exception:
            logger.exception("Text repair (#2104): a canvas section in the file left as it was")
