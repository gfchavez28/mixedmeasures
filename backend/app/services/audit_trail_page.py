"""The audit-trail page's read (ROADMAP row 65; D423–D427, 2026-12-23b).

One project's log, newest first, as LINES: an act is a line, and three or more acts of one kind in a
row, by one person, in one place, on one day, are one line that opens (D423). What a line may say is
`services/audit_trail.py::TrailReader`'s, as on the Excel sheet (D424). This module decides the order,
the folding, and which things a line may NAME.

🔴 **A name is a claim that this entry is about THAT thing, and an entry holds a number only** (D425).
Two populations, two proofs, both in `_Sure`:

- **Codes, sources, datasets, variables, participants, quotes** never hand a number out twice — since
  migration `c3a7e1f9b5d8` (#1639). A number freed before it was issued once more, so an entry older
  than the thing's own *created* entry, or not younger than its last *deleted* one, names nothing.
  Nor does one older than the dataset its variable is in (`_first_own`).
- **A turn, paragraph or clip** (`segments`) does: the newest one's number goes to the next. An entry
  names the source of the one that holds it now only when nothing recorded can have freed the number
  in between. 🔴 `withdrawal_history.history_starts` gives the first half and is not enough: its bound
  is "never later than the truth", because a withdrawal must miss nothing, so where it does not know
  it lets an earlier holder's entry through. Here that would print another interview's name. What it
  does not know is a turn a merged project file brought in (its docstring's residual), so an entry
  older than a source deleted BEFORE a merge is not named either.

What cannot be proven is left out, and the page says *a passage*. **A line never carries a bare number**
(`_travels` drops each id and counts each list of them), so no client can link one.

**Read by `id`, which rises in the order written** (#1230): by time is a sort of the project (1.1 s on a
million entries). 🔴 The proof's reads look for a few rare entries, so each takes `audit.rarely_in`, or it
walks the project (0.6 s each on a million entries, encrypted, 2026-12-23c).
"""

from __future__ import annotations

import json
from bisect import bisect_left
from collections.abc import Callable, Iterable, Iterator
from dataclasses import dataclass, field
from datetime import date, datetime, time, timedelta, timezone

from sqlalchemy import and_, case, func, not_, or_
from sqlalchemy.orm import Session

from ..models.audit import AuditEntry
from ..models.code import Code
from ..models.conversation import Conversation
from ..models.dataset import Dataset, DatasetColumn
from ..models.document import Document
from ..models.excerpt import Excerpt
from ..models.observation import Observation
from ..models.participant import Participant
from ..models.segment import Segment
from ..models.user import User
from .audit import rarely_in
from .audit_trail import TrailReader
from .id_set import in_id_set
from .participant_memos import person_label
from .withdrawal_history import history_starts, segment_history

#: A run this long is folded. Two acts in a row stay two lines: opening a line to find two saves nobody.
FOLD_FROM = 3
#: Entries read for one page at most. A run longer than this goes on in the next page (D423).
MAX_READ = 5_000
_FIRST_READ = 250
#: An act on more passages than this is not looked up passage by passage; its place is left out.
_MAX_PASSAGES = 500
#: A list of words this long travels (a category merge's names). A longer one, and any other list,
#: travels as its length: a bulk coding holds thousands of ids, and the page says how many.
_MAX_WORDS = 20
#: Ids whose key does not say so.
_IDS_BY_ANOTHER_NAME = {"merged_from"}

# ── What kind of act (the page's *What* filter) ──────────────────────────────

CODING, CODEBOOK, SOURCES, DATASETS = "coding", "codebook", "sources", "datasets"
PEOPLE, WRITING, ANALYSIS, CANVAS, PROJECT = "participants", "writing", "analysis", "canvas", "project"

#: Every entity type an entry of a project can carry → its kind. `test_audit_trail_page.py` fails a type
#: the app writes that is not here.
KIND_OF_TYPE: dict[str, str] = {
    "code_application": CODING, "blind_mode": CODING,
    "code": CODEBOOK, "code_category": CODEBOOK, "code_equivalence_group": CODEBOOK,
    "code_set": CODEBOOK, "codebook": CODEBOOK,
    "conversation": SOURCES, "document": SOURCES, "observation": SOURCES, "segment": SOURCES,
    "segment_group": SOURCES, "speaker": SOURCES,
    "dataset": DATASETS, "dataset_column": DATASETS, "dataset_row": DATASETS,
    "dataset_value": DATASETS, "recode_definition": DATASETS,
    "participant": PEOPLE,
    "memo": WRITING, "note": WRITING, "excerpt": WRITING,
    "analysis_domain": ANALYSIS, "equivalence_group": ANALYSIS, "metric_definition": ANALYSIS,
    "statistical_test": ANALYSIS,
    "canvas": CANVAS, "canvas_theme": CANVAS, "canvas_theme_relationship": CANVAS,
    "project": PROJECT,
}
#: Acts filed by what they are, not by what they are about: marking a source fully coded is coding.
KIND_OF_ACTION: dict[str, str] = {
    "marked_fully_coded": CODING, "unmarked_fully_coded": CODING,
}
KINDS: tuple[str, ...] = (
    CODING, CODEBOOK, SOURCES, DATASETS, PEOPLE, WRITING, ANALYSIS, CANVAS, PROJECT)


def kind_of(entity_type: str, action: str) -> str | None:
    return KIND_OF_ACTION.get(action) or KIND_OF_TYPE.get(entity_type)


def _of_kind(kind: str):
    types = [t for t, k in KIND_OF_TYPE.items() if k == kind]
    actions = [a for a, k in KIND_OF_ACTION.items() if k == kind]
    elsewhere = [a for a, k in KIND_OF_ACTION.items() if k != kind]
    of_type = and_(AuditEntry.entity_type.in_(types), not_(AuditEntry.action.in_(elsewhere)))
    return or_(of_type, AuditEntry.action.in_(actions)) if actions else of_type


# ── Which things an entry is about ───────────────────────────────────────────

#: The types a line may name, and the actions that made one and ended one. Only these entries are read
#: for the proof. A type outside this map is never named: its numbers are reused, or it has no page.
_LIFE: dict[str, tuple[frozenset[str], frozenset[str]]] = {
    "conversation": (frozenset({"imported"}), frozenset({"deleted"})),
    "document": (frozenset({"imported"}), frozenset({"deleted"})),
    "observation": (frozenset({"observation_create"}), frozenset({"observation_delete"})),
    "dataset": (frozenset({"imported", "dataset_created", "participant_dataset_created"}),
                frozenset({"deleted"})),
    "dataset_column": (
        frozenset({"manual_column_created", "computed_column_created", "dataset_column_derived"}),
        frozenset({"manual_column_deleted", "computed_column_deleted"})),
    "code": (frozenset({"created"}), frozenset({"deleted"})),
    "participant": (frozenset({"created"}), frozenset({"deleted", "withdrawn"})),
    "excerpt": (frozenset({"created"}), frozenset({"deleted"})),
}
_SOURCES = ("conversation", "document", "observation")

#: Entries whose `entity_id` is not the number of an `entity_type`, or of only the first of several.
_NOT_ITS_SUBJECT = {
    ("dataset_column", "bulk_type_update"),     # the dataset's
    ("code", "bulk_moved"),                     # the first code of the list
}

#: Entries about one source whose passages are gone afterwards, so ANY passage of theirs will do; and
#: where the numbers are. Every other entry must have ALL its passages in one source.
_CUT_KEYS = ("merged_segment_ids", "restored_segment_ids", "original_segment_ids", "original_segment_id",
             "restored_segment_id", "new_segment_ids")

#: A clip's own history, which `withdrawal_history` leaves out (a clip has no speaker): action → where
#: the number it MADE or FREED is. None = the entry's own. (A clip merge's undo is `unmerged`, which it reads.)
_CLIP_MADE = {"clip_create": None, "clip_merge": None, "clip_split": "new_segment_ids"}
_CLIP_FREED = {"clip_delete": None, "clip_unsplit": "deleted_split_ids"}
#: Slicing a recording makes all its clips and writes one entry, about the observation. It is refused
#: while the observation shows a clip, so no clip there now is older.
_CLIPS_CUT = "segmentation_cut"

Ref = tuple[str, int]


@dataclass(frozen=True)
class Thing:
    """Something the entry is certainly about, and that still exists. A quote has no name to give:
    its words are a person's."""
    type: str
    id: int
    name: str | None


@dataclass
class Line:
    newest_id: int
    oldest_id: int
    at: datetime
    since: datetime
    count: int
    codings: int | None
    user_id: int | None
    kind: str | None
    entity_type: str
    action: str
    act: str | None
    things: dict[str, Thing]
    details: dict | None


@dataclass(frozen=True)
class Start:
    """Where the project's record begins, and why there: a project file carries no entries."""
    at: datetime
    how: str


@dataclass
class Page:
    lines: list[Line] = field(default_factory=list)
    next_before: int | None = None


def _ids(value) -> list[int]:
    """The ids in a details value: one, or a list. Anything else is none."""
    values = value if isinstance(value, list) else [value]
    return [v for v in values if isinstance(v, int) and not isinstance(v, bool) and v > 0]


def _parsed(raw: str | None) -> dict:
    try:
        parsed = json.loads(raw) if raw else {}
    except (TypeError, ValueError):
        return {}
    return parsed if isinstance(parsed, dict) else {}


# ── The proof ────────────────────────────────────────────────────────────────


class _Sure:
    """Which entries name which things that exist now. Reads on demand and keeps what it read, so a
    page read in several steps asks each question once."""

    def __init__(self, db: Session, project_id: int):
        self._db = db
        self._project_id = project_id
        self._names: dict[Ref, str | None] = {}         # exists now, in this project → its name
        self._dataset_of: dict[int, int] = {}           # column → its dataset
        self._floor: dict[Ref, int] = {}                # the first entry id that can be the thing's own
        self._asked: set[Ref] = set()
        self._source_of: dict[int, Ref] = {}            # passage → its source now
        self._passage_floor: dict[int, int] = {}
        self._asked_passages: set[int] = set()
        self._history = None
        self._clips: tuple[dict[int, int], dict[int, int], dict[int, int]] | None = None
        self._merge_floor: int | None = None

    # What a caller asks.

    def thing(self, ref: Ref | None, entry_id: int) -> Thing | None:
        if ref is None or ref not in self._names or entry_id < self._first_own(ref):
            return None
        return Thing(ref[0], ref[1], self._names[ref])

    def _first_own(self, ref: Ref) -> int:
        """The first entry that can be about the thing that holds this number now. 🔴 A variable
        is never older than its dataset (#2178): one an import brought has no *created* entry, and
        deleting a dataset logs nothing about its variables, so its own floor was 0 and an old
        edit of *Gender* read as one of *Salary*."""
        own = self._floor.get(ref, 0)
        holder = self._dataset_of.get(ref[1]) if ref[0] == "dataset_column" else None
        return own if holder is None else max(own, self._floor.get(("dataset", holder), 0))

    def dataset_of(self, column_id: int) -> int | None:
        return self._dataset_of.get(column_id)

    def source(self, passages: list[int], entry_id: int, *, any_of: bool) -> Ref | None:
        """The one source these passages are in, or None: unknown, or more than one."""
        found: set[Ref] = set()
        for pid in passages:
            ref = self._source_of.get(pid)
            if ref is None or entry_id < self._passage_floor.get(pid, 0):
                if any_of:
                    continue
                return None
            found.add(ref)
        return found.pop() if len(found) == 1 else None

    # What it reads.

    def load(self, things: Iterable[Ref], passages: Iterable[int]) -> None:
        self._load_passages(set(passages) - self._asked_passages)
        wanted = {r for r in things if r[0] in _LIFE} | set(self._source_of.values())
        self._load_things(wanted - self._asked)
        self._load_things({("dataset", d) for d in self._dataset_of.values()} - self._asked)

    def _load_things(self, wanted: set[Ref]) -> None:
        if not wanted:
            return
        self._asked |= wanted
        by_type: dict[str, list[int]] = {}
        for t, i in wanted:
            by_type.setdefault(t, []).append(i)
        for t, ids in by_type.items():
            for i, name in self._read(t, ids):
                self._names[(t, i)] = name
        self._load_floors(by_type)

    def _read(self, t: str, ids: list[int]) -> Iterator[tuple[int, str | None]]:
        """The ones of this type that exist in THIS project, each with what the app calls it."""
        db, pid = self._db, self._project_id
        if t == "dataset_column":
            for i, dataset_id, name, text in (
                db.query(DatasetColumn.id, DatasetColumn.dataset_id, DatasetColumn.column_name,
                         DatasetColumn.column_text)
                .join(Dataset, Dataset.id == DatasetColumn.dataset_id)
                .filter(in_id_set(DatasetColumn.id, ids), Dataset.project_id == pid)
            ):
                self._dataset_of[i] = dataset_id
                yield i, name or text
        elif t == "participant":
            for p in db.query(Participant).filter(
                in_id_set(Participant.id, ids), Participant.project_id == pid,
            ):
                yield p.id, person_label(p)
        elif t == "excerpt":
            for (i,) in db.query(Excerpt.id).filter(
                in_id_set(Excerpt.id, ids), Excerpt.project_id == pid,
            ):
                yield i, None
        else:
            model = {"conversation": Conversation, "document": Document, "observation": Observation,
                     "dataset": Dataset, "code": Code}[t]
            q = db.query(model.id, model.name).filter(in_id_set(model.id, ids), model.project_id == pid)
            if model is Code:
                q = q.filter(Code.is_active.is_(True))      # a merged-away code has no row to open
            yield from q

    def _load_floors(self, by_type: dict[str, list[int]]) -> None:
        made = sorted({a for t in by_type for a in _LIFE[t][0]})
        gone = sorted({a for t in by_type for a in _LIFE[t][1]})
        for t, i, first, last in (
            self._db.query(
                AuditEntry.entity_type, AuditEntry.entity_id,
                func.max(case((AuditEntry.action.in_(made), AuditEntry.id))),
                func.max(case((AuditEntry.action.in_(gone), AuditEntry.id))),
            )
            .filter(
                rarely_in(self._project_id),
                AuditEntry.entity_type.in_(sorted(by_type)),
                AuditEntry.action.in_(made + gone),
                in_id_set(AuditEntry.entity_id, {i for ids in by_type.values() for i in ids}),
            )
            .group_by(AuditEntry.entity_type, AuditEntry.entity_id)
        ):
            self._floor[(t, i)] = max(first or 0, (last or 0) + 1 if last else 0)
        if "code" in by_type:
            # A merge that deleted its source freed that number, and is filed under the target's.
            for entry_id, raw in self._db.query(AuditEntry.id, AuditEntry.details).filter(
                rarely_in(self._project_id),
                AuditEntry.entity_type == "code", AuditEntry.action == "merged",
            ):
                merged = _parsed(raw)
                if merged.get("source_action") == "deleted":
                    for i in _ids(merged.get("source_code_id")):
                        self._floor[("code", i)] = max(self._floor.get(("code", i), 0), entry_id + 1)

    def _load_passages(self, wanted: set[int]) -> None:
        if not wanted:
            return
        self._asked_passages |= wanted
        held: dict[int, Ref] = {}
        for i, *parents in self._db.query(
            Segment.id, Segment.conversation_id, Segment.document_id, Segment.observation_id,
        ).filter(in_id_set(Segment.id, wanted)):
            held[i] = next((t, p) for t, p in zip(_SOURCES, parents) if p is not None)
        if not held:
            return
        self._source_of |= held
        self._load_things(set(held.values()) - self._asked)

        if self._merge_floor is None:
            self._merge_floor = self._last_source_deleted_before_a_merge() + 1
        if self._history is None:
            self._history = segment_history(self._db, self._project_id)
        # Paragraphs and clips are merged and split too; 0 is no conversation, so no import of one.
        starts = history_starts(
            self._db, self._project_id,
            {i: ref[1] if ref[0] == "conversation" else 0 for i, ref in held.items()}, self._history)
        # Of every passage, not of clips only: a deleted clip's number can be a turn's now.
        made, freed, cut = self._clip_history()
        for i, (kind, source_id) in held.items():
            self._passage_floor[i] = max(
                starts[i], made.get(i, 0), freed.get(i, -1) + 1, self._merge_floor,
                cut.get(source_id, 0) if kind == "observation" else 0)
            # What was written before the SOURCE came is `thing`'s to refuse: it asks the source's floor.

    def _clip_history(self) -> tuple[dict[int, int], dict[int, int], dict[int, int]]:
        """Clip → the last entry that made its number, and the last that freed it; and observation →
        the last time its recording was sliced into clips."""
        if self._clips is None:
            made: dict[int, int] = {}
            freed: dict[int, int] = {}
            cut: dict[int, int] = {}
            for entry_id, action, entity_id, raw in self._db.query(
                AuditEntry.id, AuditEntry.action, AuditEntry.entity_id, AuditEntry.details,
            ).filter(
                rarely_in(self._project_id),
                AuditEntry.action.in_(sorted({*_CLIP_MADE, *_CLIP_FREED, _CLIPS_CUT})),
            ):
                if action == _CLIPS_CUT:
                    cut[entity_id] = max(cut.get(entity_id, 0), entry_id)
                for where, into in ((_CLIP_MADE, made), (_CLIP_FREED, freed)):
                    if action in where:
                        key = where[action]
                        for i in _ids(entity_id if key is None else _parsed(raw).get(key)):
                            into[i] = max(into.get(i, 0), entry_id)
            self._clips = made, freed, cut
        return self._clips

    def _last_source_deleted_before_a_merge(self) -> int:
        """0 when no project file was merged in after a source was deleted: nothing is in doubt."""
        merges: list[int] = []
        deletes: list[int] = []
        for entry_id, t, action, raw in self._db.query(
            AuditEntry.id, AuditEntry.entity_type, AuditEntry.action, AuditEntry.details,
        ).filter(
            rarely_in(self._project_id),
            AuditEntry.entity_type.in_(("project", *_SOURCES)),
            AuditEntry.action.in_(("project_import", "deleted", "observation_delete")),
        ).order_by(AuditEntry.id):
            if t in _SOURCES:
                deletes.append(entry_id)
            elif action == "project_import" and _parsed(raw).get("import_mode") == "merge":
                merges.append(entry_id)
        if not merges:
            return 0
        before = bisect_left(deletes, merges[-1])
        return deletes[before - 1] if before else 0


# ── One entry, before its names are read ─────────────────────────────────────


@dataclass(frozen=True)
class _Refs:
    """What an entry says it is about, unproven."""
    things: dict[str, Ref]
    passages: list[int]
    any_of: bool
    canvas_id: int | None


def _refs(row, details: dict) -> _Refs:
    t, action = row.entity_type, row.action
    things: dict[str, Ref] = {}

    def name(role: str, type_: str, value) -> None:
        ids = _ids(value) if not isinstance(value, list) else []
        if ids:
            things.setdefault(role, (type_, ids[0]))

    if t in _LIFE and (t, action) not in _NOT_ITS_SUBJECT:
        name("subject", t, row.entity_id)
    if (t, action) == ("dataset_column", "bulk_type_update"):
        name("dataset", "dataset", row.entity_id)
    for source in _SOURCES:
        name("source", source, details.get(f"{source}_id"))
    name("dataset", "dataset", details.get("dataset_id"))
    name("column", "dataset_column", details.get("column_id"))
    name("code", "code", details.get("code_id"))
    name("participant", "participant", details.get("participant_id"))
    if t == "memo" and details.get("entity_type") in _LIFE:
        name("about", details["entity_type"], details.get("entity_id"))

    passages: list[int] = []
    any_of = False
    if "source" not in things:
        if t == "segment":
            any_of = True
            passages = _ids(row.entity_id)
            for key in _CUT_KEYS:
                passages += _ids(details.get(key))
        else:
            any_of = t == "segment_group"
            passages = _ids(details.get("segment_id")) or _ids(details.get("segment_ids"))
    if len(passages) > _MAX_PASSAGES:
        passages = []
    canvas = _ids(details.get("canvas_id")) or (_ids(row.entity_id) if t == "canvas" else [])
    return _Refs(things, passages, any_of, canvas[0] if canvas else None)


def _codings(row, details: dict) -> int | None:
    """How many codings an apply or a remove wrote: a bulk one is one entry for many passages, or for
    many survey answers (#2106)."""
    if row.action not in ("code_applied", "code_removed"):
        return None
    if not details.get("bulk"):
        return 1
    return len(_ids(details.get("segment_ids"))) + len(_ids(details.get("dataset_value_ids")))


def _renamed(details: dict) -> str | None:
    return "renamed" if set(details) == {"name"} else None      # a form that sends one field


def _document_edit(details: dict) -> str | None:
    if set(details) == {"participant_id"}:
        return "unlinked" if details["participant_id"] is None else "linked"
    return _renamed(details)


def _turn_edit(details: dict) -> str | None:
    words = {"old_text", "new_text", "old_length", "new_length"} & set(details)
    return "speaker" if "new_speaker_id" in details and not words else None


def _missing_values(details: dict) -> str | None:
    if "rules" not in details:
        return None
    return "automatic" if details["rules"] is None else "none" if details["rules"] == 0 else None


def _group_move(details: dict) -> str | None:
    if not {"source_domain_id", "target_domain_id"} <= set(details):
        return None
    source, target = details["source_domain_id"], details["target_domain_id"]
    if source == target:
        return "matching"       # from one row to another of a group, or of none
    return "added" if source is None else "removed" if target is None else None


#: #2235 — one action can be several acts, and often only an id says which: a merge and an overwrite, a
#: document renamed and one linked to a person. What each was is a word here, so a line says the act that
#: was done, and only like acts are joined. None is the action's plain sentence.
#: 🔴 The words are the keys of `audit-trail-sentences.ts`, held equal by `test_audit_trail_sentences.py`.
ACTS: dict[str, tuple[frozenset[str], Callable[[dict], str | None]]] = {
    "code.updated": (frozenset({"renamed"}), _renamed),
    "code_category.updated": (frozenset({"renamed"}), _renamed),
    "conversation.updated": (frozenset({"renamed"}), _renamed),
    "document.updated": (frozenset({"renamed", "linked", "unlinked"}), _document_edit),
    "observation.observation_update": (frozenset({"renamed"}), _renamed),
    "segment.segment_updated": (frozenset({"speaker"}), _turn_edit),
    "speaker.speaker_role_updated": (
        frozenset({"facilitator", "participant"}),
        lambda d: {True: "facilitator", False: "participant"}.get(d.get("is_facilitator"))),
    "memo.updated": (frozenset({"restored"}), lambda d: "restored" if d.get("is_archived") is False else None),
    "metric_definition.computed": (frozenset({"every"}), lambda d: "every" if "computed" in d else None),
    "dataset_column.set_missing_values": (frozenset({"automatic", "none"}), _missing_values),
    "dataset.bulk_set_missing_values": (frozenset({"automatic", "none"}), _missing_values),
    "analysis_domain.moved_members": (frozenset({"added", "removed", "matching"}), _group_move),
    "project.project_import": (
        frozenset({"merged", "replaced"}),
        lambda d: {"merge": "merged", "overwrite": "replaced"}.get(d.get("import_mode"))),
}


def _act(row, details: dict) -> str | None:
    known = ACTS.get(f"{row.entity_type}.{row.action}")
    return known[1](details) if known else None


def _travels(details: dict) -> dict:
    """The details a line carries: what a reader may see, less every id. `segment_ids: [3, 9]` becomes
    `segment_count: 2`; `code_id: 7` goes, because `things` holds the code when it is certain."""
    out: dict = {}
    for key, value in details.items():
        if key.endswith("_id") or key in _IDS_BY_ANOTHER_NAME:
            continue
        by_id = isinstance(value, dict) and value and all(k.isdigit() for k in value)
        words = isinstance(value, list) and all(isinstance(v, str) for v in value)
        if by_id or key.endswith("_ids") or (isinstance(value, list) and not (words and len(value) <= _MAX_WORDS)):
            out[key.removesuffix("_ids") + "_count"] = len(value) if isinstance(value, (list, dict)) else 0
        else:
            out[key] = _travels(value) if isinstance(value, dict) else value
    return out


# ── The page ─────────────────────────────────────────────────────────────────


@dataclass
class _Run:
    key: tuple
    rows: list
    things: dict[str, Thing]
    codings: int | None
    act: str | None


def _local_day(at: datetime) -> date:
    """The reader's day. In the desktop app the server's zone is the reader's (`local_wall_time`)."""
    return at.replace(tzinfo=timezone.utc).astimezone().date()


def _utc(day: date) -> datetime:
    """The naive-UTC moment a local day begins, which is how the log stores time."""
    return datetime.combine(day, time.min).astimezone(timezone.utc).replace(tzinfo=None)


def _wanted(
    project_id: int, coder_ids: list[int] | None, kind: str | None,
    date_from: date | None, date_to: date | None, since_id: int | None,
) -> list:
    where = [AuditEntry.project_id == project_id]
    if coder_ids is not None:
        where.append(AuditEntry.user_id.in_(coder_ids))
    if kind is not None:
        where.append(_of_kind(kind))
    if date_from is not None:
        where.append(AuditEntry.timestamp >= _utc(date_from))
    if date_to is not None:
        where.append(AuditEntry.timestamp < _utc(date_to + timedelta(days=1)))
    if since_id is not None:
        where.append(AuditEntry.id >= since_id)
    return where


def read_page(
    db: Session,
    project_id: int,
    *,
    coder_ids: list[int] | None = None,
    kind: str | None = None,
    date_from: date | None = None,
    date_to: date | None = None,
    before: int | None = None,
    since_id: int | None = None,
    fold: bool = True,
    lines: int = 50,
    max_read: int = MAX_READ,
) -> Page:
    """The next ``lines`` lines older than entry ``before``.

    ``coder_ids`` None is everyone; a list is exactly those people, and an empty one is nobody (blind
    mode sends the viewer's own id, D424). To open a folded line, ask for its ids with ``fold`` off and
    the same filters: ``before`` = its newest + 1, ``since_id`` = its oldest.
    """
    query = db.query(
        AuditEntry.id, AuditEntry.timestamp, AuditEntry.user_id, AuditEntry.action,
        AuditEntry.entity_type, AuditEntry.entity_id, AuditEntry.details,
    ).filter(*_wanted(project_id, coder_ids, kind, date_from, date_to, since_id))
    reader = TrailReader(db, project_id)
    sure = _Sure(db, project_id)
    page = Page()
    run: _Run | None = None
    cursor, read, size = before, 0, _FIRST_READ

    while True:
        take = min(size, max_read - read)
        older = query.filter(AuditEntry.id < cursor) if cursor is not None else query
        rows = older.order_by(AuditEntry.id.desc()).limit(take + 1).all()
        more, rows = len(rows) > take, rows[:take]
        read += len(rows)

        parsed = [_parsed(r.details) for r in rows]
        refs = [_refs(r, d) for r, d in zip(rows, parsed)]
        sure.load((ref for x in refs for ref in x.things.values()), (p for x in refs for p in x.passages))

        for row, details, about in zip(rows, parsed, refs):
            things = _named(sure, about, row.id)
            act = _act(row, details)
            key = (*_key(row, about, things), act) if fold else (row.id,)
            codings = _codings(row, details)
            if run is not None and run.key == key:
                run.rows.append(row)
                run.things = {k: v for k, v in run.things.items() if things.get(k) == v}
                run.codings = None if codings is None else run.codings + codings
                continue
            if run is not None:
                page.lines += _lines_of(run, reader, sure)
                if len(page.lines) >= lines:
                    page.next_before = run.rows[-1].id
                    return page
            run = _Run(key, [row], things, codings, act)

        if not more or read >= max_read:
            if run is not None:
                page.lines += _lines_of(run, reader, sure)
                page.next_before = run.rows[-1].id if more else None
            return page
        cursor, size = rows[-1].id, size * 4


def _named(sure: _Sure, about: _Refs, entry_id: int) -> dict[str, Thing]:
    refs = dict(about.things)
    if about.passages:
        source = sure.source(about.passages, entry_id, any_of=about.any_of)
        if source is not None:
            refs["source"] = source
    for role in ("column", "subject"):
        ref = refs.get(role)
        if ref is not None and ref[0] == "dataset_column":
            holder = sure.dataset_of(ref[1])
            if holder is not None and refs.setdefault("dataset", ("dataset", holder)) != ("dataset", holder):
                del refs[role]          # the entry says another dataset: a previous holder's number
    return {role: thing for role, ref in refs.items()
            if (thing := sure.thing(ref, entry_id)) is not None}


def _key(row, about: _Refs, things: dict[str, Thing]) -> tuple:
    """What makes two neighbouring entries one line. A place that is not proven is no place: two
    unproven ones fold together, and the line names neither."""
    place = things.get("source") or things.get("dataset") or about.canvas_id
    return (row.user_id, row.entity_type, row.action, place, _local_day(row.timestamp))


def _lines_of(run: _Run, reader: TrailReader, sure: _Sure) -> Iterator[Line]:
    first = run.rows[0]
    if len(run.rows) >= FOLD_FROM:
        yield _line(run.rows[-1], first, len(run.rows), run.codings, run.act, run.things, None)
        return
    for row in run.rows:
        details = _parsed(row.details)
        shown = _parsed(reader.details(row))
        yield _line(row, row, 1, _codings(row, details), _act(row, details),
                    _named(sure, _refs(row, details), row.id), _travels(shown))


def _line(oldest, newest, count, codings, act, things, details) -> Line:
    return Line(
        newest_id=newest.id, oldest_id=oldest.id, at=newest.timestamp, since=oldest.timestamp,
        count=count, codings=codings, user_id=newest.user_id,
        kind=kind_of(newest.entity_type, newest.action),
        entity_type=newest.entity_type, action=newest.action, act=act, things=things, details=details,
    )


def record_start(db: Session, project_id: int) -> Start | None:
    """The project's first entry, whoever made it: the page says where the record begins under every
    filter, and while colleagues are hidden, because it is a fact about the project."""
    first = (
        db.query(AuditEntry.timestamp, AuditEntry.entity_type, AuditEntry.action)
        .filter(AuditEntry.project_id == project_id).order_by(AuditEntry.id).first()
    )
    if first is None:
        return None
    how = {"created": "created", "project_import": "imported", "project_duplicate": "duplicated"}
    return Start(first.timestamp, how.get(first.action, "unknown")
                 if first.entity_type == "project" else "unknown")


def user_names(db: Session, user_ids: Iterable[int | None]) -> dict[int, str]:
    ids = sorted({i for i in user_ids if i is not None})
    return dict(db.query(User.id, User.username).filter(User.id.in_(ids)).all()) if ids else {}


def people_with_entries(db: Session, project_id: int, coder_ids: list[int] | None) -> list[tuple[int, str]]:
    """Who has an entry here, by name: the *Who* menu's list. Never the install's roster, which holds
    people who have done nothing in this project (#444)."""
    q = db.query(AuditEntry.user_id).filter(
        AuditEntry.project_id == project_id, AuditEntry.user_id.isnot(None))
    if coder_ids is not None:
        q = q.filter(AuditEntry.user_id.in_(coder_ids))
    names = user_names(db, (i for (i,) in q.distinct()))
    return sorted(names.items(), key=lambda p: (p[1].casefold(), p[0]))
