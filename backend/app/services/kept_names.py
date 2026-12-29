"""Copies of a source's name that the researcher cannot correct (#2183, #2185).

Through 1.9.0 two places kept a name after it was replaced with an ID, and the project file held both:

- **a document's file name** (`documents.source_filename`). No screen shows it, the exported file held it,
  and *Download Original* gave the file that name again. It is the document's own name and its format now,
  so there is nothing of its own to keep.
- **where a jotting was made** (`scratchpad_entries.context_hint`), the page's trail: *Conversations › Exit
  interview*. It is shown beside the jotting, and only the jotting's text can be edited. It says a name
  while a source here is called that, and else only the page.

And a jotting made into a memo was kept, unseen, with its words. It goes with the conversion now
(`routers/scratchpad.py`): the memo holds them.

**Three doors:** a rename (`follow_rename`, called by `canvas_quote_sources.follow_rename`, which every
rename of a source calls, and by a Canvas's), a project file (`import_project`), and every start and restore
(`settle`), which reads two small tables. Never logs a name.
"""

from __future__ import annotations

from collections.abc import Collection
from dataclasses import dataclass

from sqlalchemy import or_
from sqlalchemy.orm import Session

from ..models.canvas import Canvas
from ..models.conversation import Conversation
from ..models.dataset import Dataset
from ..models.document import Document
from ..models.observation import Observation
from ..models.scratchpad import ScratchpadEntry

#: How the page writes a place (`frontend/src/lib/scratchpad-context.ts`), and how it did before #1002: the
#: words before a name, and what is said where the name is left out.
_PLACES: dict[type, tuple[tuple[str, str], ...]] = {
    Conversation: (("Conversations › ", "Conversations"), ("Conversation: ", "Conversation")),
    Document: (("Documents › ", "Documents"),),
    Observation: (("Observations › ", "Observations"),),
    Dataset: (("Datasets › ", "Datasets"), ("Dataset: ", "Dataset")),
    Canvas: (("Analysis › Canvas › ", "Analysis › Canvas"), ("Canvas: ", "Canvas")),
}
#: What can follow a dataset's name.
_VIEWS = ("", " › Variables", " › Append")
#: Pages of a list, which are no source's name (`layouts/breadcrumbs.ts`).
_PAGES = frozenset({"Conversations › Import", "Documents › Import", "Observations › Import",
                    "Datasets › Import", "Datasets › Variable Groups", "Datasets › Code Text"})
#: `CONTEXT_HINT_MAX`: a longer trail was cut there and ends in "…".
_LONGEST = 255


def file_name_of(name: str, source_format: str) -> str:
    """What a document's stored original is called."""
    return f"{name}.{source_format}"


def _written(kind: type, name: str) -> list[tuple[str, str]]:
    """Every way a jotting can say this source, each with what it says without the name."""
    ways = []
    for before, page in _PLACES[kind]:
        for view in _VIEWS if kind is Dataset else ("",):
            place = f"{before}{name}{view}"
            ways.append((place if len(place) <= _LONGEST else place[:_LONGEST - 1] + "…", page))
    return ways


def _jottings_on(db: Session, project_id: int, kind: type) -> list[ScratchpadEntry]:
    """The project's jottings whose place starts as this kind's do, less the pages of its list."""
    return [j for j in db.query(ScratchpadEntry).filter(
        ScratchpadEntry.project_id == project_id,
        or_(*(ScratchpadEntry.context_hint.startswith(before, autoescape=True)
              for before, _ in _PLACES[kind])),
    ) if j.context_hint not in _PAGES]


def follow_rename(db: Session, project_id: int, source, was: str) -> None:
    """A source has a new name. ``was``: the old one. Call it after the flush and before the commit."""
    kind = type(source)
    if kind not in _PLACES or source.name == was:
        return
    if kind is Document:
        source.source_filename = file_name_of(source.name, source.source_format)
    if not (jottings := _jottings_on(db, project_id, kind)):
        return
    # Another is still called that: nothing says which of the two a jotting was made on.
    another = db.query(kind.id).filter(kind.project_id == project_id, kind.name == was).first()
    becomes = {old: page if another else new for (old, page), (new, _) in zip(
        _written(kind, was), _written(kind, source.name))}
    for jotting in jottings:
        jotting.context_hint = becomes.get(jotting.context_hint, jotting.context_hint)


@dataclass
class Kept:
    """What one run cleared. Counts only."""

    file_names: int = 0
    places: int = 0
    converted: int = 0


def settle(db: Session) -> Kept:
    """What an older version left, in every project. The caller commits."""
    right = Document.name + "." + Document.source_format
    done = Kept(
        converted=db.query(ScratchpadEntry).filter(
            ScratchpadEntry.resolved_into_type == "memo").delete(synchronize_session=False),
        # ⚠️ The time of its last edit is written as it is, or each document would be edited today.
        file_names=db.query(Document).filter(Document.source_filename != right).update(
            {Document.source_filename: right, Document.updated_at: Document.updated_at},
            synchronize_session=False))
    for (project_id,) in db.query(ScratchpadEntry.project_id).filter(
            ScratchpadEntry.context_hint.isnot(None)).distinct().all():
        done.places += settle_places(db, project_id)
    return done


def settle_places(db: Session, project_id: int, only: Collection[int] | None = None) -> int:
    """A jotting names its place while a source here is called that. ``only``: these jottings, the ones a
    project file brought. Returns how many changed."""
    changed = 0
    for kind in _PLACES:
        jottings = [j for j in _jottings_on(db, project_id, kind) if only is None or j.id in only]
        if not jottings:
            continue
        said = {place for (name,) in db.query(kind.name).filter(kind.project_id == project_id)
                for place, _ in _written(kind, name)}
        for jotting in jottings:
            if jotting.context_hint not in said:
                jotting.context_hint = next(page for before, page in _PLACES[kind]
                                            if jotting.context_hint.startswith(before))
                changed += 1
    db.flush()
    return changed
