"""The Ratings page's lists — what THIS coder applied on a rating scale, rated or not
(#35 variant B, queue row 45 (ii); the three views, #1949).

Variant A rates at the moment of applying. Variant B is the second pass: the
same `MagnitudeStrip` on its own surface, over this coder's applications that
carry a declared scale. The two share one control and one instrument renderer,
which is why A was built standalone from day one.

Three VIEWS of one population: *unrated* (the walk — worked down, never paged),
*rated*, and *all* (lists, a page at a time).

## 🔴 One query decides unrated or rated (#2112, D431)

`_segment_entries` and `_value_entries` fold every application into its ENTRY and
say how many of the entry's members hold a rating (`n_rated`). The counts, the
walk and both lists read those two and nothing else, through `_view_clause`. An
entry is RATED WHEN ANY OF ITS MEMBERS HOLDS A RATING, as scores and agreement
read a group (`segment_groups.merge_unit_rating`), so every entry is in exactly
one of the two and they add up to *all*.

⚠️ **Never filter on `magnitude` before the fold.** That was #2112: a rated member
left the query first, so a half-rated group was offered as unrated, showing the
unrated member alone, and rating it wrote over the rating already there.

## What is IN the population, and every clause is a refusal the server would issue

Five filters, mirroring `lib/rating-targets.ts::ratableCodes` (three of them)
plus the two scoping chokepoints every application aggregate owes:

1. 🔴 **This coder's OWN applications.** `set_code_magnitude` filters
   `user_id == user.id` because a rating is one coder's judgement and
   overwriting a colleague's would fabricate agreement. **This also settles the
   blind question** (developer, 2026-09-12): the page is own-only and shows no
   colleague's rating, because seeing one before giving yours destroys the
   independence a reliability coefficient needs — the rule already recorded for
   negotiated agreement, reached from the rating side.
   ⚠️ **`user_id` is NULLABLE** — merged legacy data carries an "Unattributed"
   bucket that no coder can rate through any door. `== user_id` excludes it,
   where a naive "unrated applications" query would list rows whose every
   commit 403s (the #806 shape).
2. **A declared scale**, both bounds (`magnitude.has_scale`'s rule inlined as a
   clause). No instrument, no rating.
3. **Active codes only** — `validate_value` refuses `inactive`.
4. **Non-universal** — `scale_refusal` refuses a scale on the 0/1 artifact row,
   so one cannot legitimately exist; the clause keeps a hand-edited database
   from putting an unratable row in a work list.
5. **Visible segments** (`visible_segment_filter`) and **non-consensus rows**
   (`non_consensus_filter`), never hand-rolled. A merged-away original is
   UI-unreachable (#500) and a consensus row's median is derived, not given.

A rating whose code fails 2 or 3 is still stored. It is COUNTED by code
(`not_ratable`, D433) and not listed: a number without its scale cannot be read.

## 🔴 The grain is the RATING ACT, not the application row

`routers/coding.py::_fan_out_rating` writes a rating across every visible
sibling of a segment GROUP for that coder and code, because a group is coded as
one unit and therefore rated as one. Grouped siblings hold their own
`CodeApplication` rows, so a per-application list would show one judgement
several times and drop its remaining count by more than one per act. **Entries
are keyed `(code_id, group_id)` for a grouped segment and `(code_id,
segment_id)` for a lone one**, collapsed in SQL so the COUNT is right at any
size. `n_targets` is how many segments the rating reaches: every visible member
THIS coder holds the code on, rated or not.

⚠️ **The two bucket keys are separate GROUP BY columns, never one concatenated
key.** `group_id` and `segment_id` are different id spaces; a `COALESCE` over
them silently merges group 7 with segment 7.

**A group is SHOWN whole:** the words of all its visible segments, in transcript
order, whether or not this coder's code reached each one, and the search looks
through the same words. It is NAMED by the lowest segment of the whole group, so
its identity does not move when one of its members is rated. Any member works as
the commit's address (#1334 unit 3, D36).

## 🔴 There is no OFFSET, and *unrated* has no next page at all

Entries LEAVE *unrated* as they are rated, so an offset skips the ones that
shifted up: the walk returns its FIRST `limit` entries plus a `total`, and working
it down and asking again is what advances it.

*Rated* and *all* are lists, and the next page starts FROM THE LAST ENTRY SEEN
(`after`, a place in the stated order that the previous answer handed out as
`next_after`), so an entry rated, cleared or added meanwhile shifts nothing.

⚠️ **Two arms, concatenated in a stated order** — segments (transcripts,
documents, clips) then dataset cells — because they commit through DIFFERENT
endpoints and a researcher reads them as different material. The order within
each arm is by source then position, so a coder works through one source at a
time, which is what makes successive ratings comparable.

⚠️ **Labels and text are batched for the RETURNED page only** (`source_labels`),
never per row and never project-wide.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any

from sqlalchemy import and_, case, exists, func, literal, or_, true, tuple_
from sqlalchemy.orm import Session, aliased

from ..models.code import Code
from ..models.code_application import CodeApplication
from ..models.dataset import DatasetRow, DatasetValue
from ..models.segment import Segment
from ..routers.helpers import visible_segment_filter
from .coding_layers import non_consensus_filter
from .magnitude import has_scale, read_scale
from .segment_groups import GROUP_RATING_CONFLICT, merge_unit_rating
from .source_labels import label_sources
from .text_search import text_contains

#: How many entries one request returns. It bounds the payload; `after` is what
#: addresses into the two lists.
DEFAULT_QUEUE_LIMIT = 50
MAX_QUEUE_LIMIT = 200

VIEW_UNRATED = "unrated"
VIEW_RATED = "rated"
VIEW_ALL = "all"
RATING_VIEWS = (VIEW_UNRATED, VIEW_RATED, VIEW_ALL)
#: Built from the tuple, never restated at the route (`LAYER_SCOPE_PATTERN`'s rule).
RATING_VIEW_PATTERN = f"^({'|'.join(RATING_VIEWS)})$"

_SOURCE_TAG_FOR_TYPE = {
    "conversation": "conv", "document": "doc",
    "observation": "obs", "column": "col",
}

def _segment_parent_columns():
    """The three segment parents, as `((tag, column), …)`.

    🔴 ONE declaration feeds the sort rank, the tag lookup and the id coalesce,
    so a fourth `Segment` parent cannot acquire a rank without a tag or a tag
    without an id — the arity lesson (#515 → #676) in a three-member set. The
    order is the order sources are PRESENTED to the coder.
    """
    return (
        ("conv", Segment.conversation_id),
        ("doc", Segment.document_id),
        ("obs", Segment.observation_id),
    )


_TAG_BY_RANK = {i: tag for i, (tag, _c) in enumerate(_segment_parent_columns())}

#: 0 for a conversation, 1 for a document, 2 for an observation. A row that
#: matched none would rank past the end and raise in `_segment_source_key`;
#: `ck_segment_exactly_one_parent` makes that unreachable.
_SEGMENT_SOURCE_RANK = case(
    *[(col.isnot(None), i) for i, (_t, col) in enumerate(_segment_parent_columns())],
    else_=len(_TAG_BY_RANK),
)

#: The parent's own id. Coalescing three id spaces is safe HERE and only here:
#: it is read inside a single rank, where exactly one of the three is non-null.
_SEGMENT_SOURCE_ID = func.coalesce(
    *[col for _t, col in _segment_parent_columns()]
)


class RatingQueueError(ValueError):
    """A request this module refuses; the message is written for the reader."""


@dataclass(frozen=True)
class RatingQueueEntry:
    """One rating act: waiting to be made, or made."""

    code_id: int
    code_name: str
    code_color: str | None
    scale: dict
    #: "segment" | "dataset_value" — which endpoint commits it.
    target_kind: str
    #: The commit target. For a grouped segment, ANY member works: the fan-out
    #: writes the rating across the whole group. The LOWEST segment of the whole
    #: group, so the entry keeps its identity when a member is rated.
    segment_id: int | None
    dataset_value_id: int | None
    source_type: str
    source_id: int
    source_label: str
    #: A group's is every visible segment's words, one per line, in order.
    #: 🔴 ALL of them (#2116): a coder judges what they are shown, and nothing on
    #: the page could say that the server had cut it. The page cuts, where the cut
    #: shows.
    text: str
    start_time: float | None
    end_time: float | None
    record_identifier: str | None
    #: How many segments this ONE rating reaches (>1 only for a group).
    n_targets: int
    #: Whether any member holds a rating. ⚠️ Read this, never `rating is None`:
    #: a group holding two different numbers is rated and has no ONE rating.
    rated: bool
    #: The coder's one rating of the entry; None when unrated OR when two differ.
    rating: float | None
    #: D432, the first second look: the different numbers of the coder's a group
    #: holds, ascending. Empty unless there are two or more.
    group_ratings: tuple[float, ...]
    #: D432, the second: what a merged copy of the coder's own coding said
    #: (`CodeApplication.magnitude_conflict`), ascending. An unrated entry can
    #: carry one too.
    other_copy_ratings: tuple[float, ...]

    def as_dict(self) -> dict[str, Any]:
        return {
            "code_id": self.code_id,
            "code_name": self.code_name,
            "code_color": self.code_color,
            "scale": self.scale,
            "target_kind": self.target_kind,
            "segment_id": self.segment_id,
            "dataset_value_id": self.dataset_value_id,
            "source_type": self.source_type,
            "source_id": self.source_id,
            "source_label": self.source_label,
            "text": self.text,
            "start_time": self.start_time,
            "end_time": self.end_time,
            "record_identifier": self.record_identifier,
            "n_targets": self.n_targets,
            "rated": self.rated,
            "rating": self.rating,
            "group_ratings": list(self.group_ratings),
            "other_copy_ratings": list(self.other_copy_ratings),
        }


@dataclass(frozen=True)
class RatingQueueCodeCount:
    """One code's counts, NAMED.

    🔴 **The name rides the count and is not looked up from `entries`.** The
    counts span every code while `entries` is one batch, so a code with
    nothing in the current window has no entry to take a name from — a client
    deriving names that way labels those codes with a bare id, and does so
    exactly when the list is long enough for the filter to matter.
    """

    code_id: int
    code_name: str
    #: Entries waiting for a rating.
    outstanding: int
    #: Entries that hold one.
    rated: int


@dataclass(frozen=True)
class RatingQueueViewCounts:
    """How many entries each view holds."""

    unrated: int = 0
    rated: int = 0
    all: int = 0


@dataclass(frozen=True)
class NotRatableCodeCount:
    """D433 — ratings that are stored and cannot be read or changed now, by code."""

    code_id: int
    code_name: str
    #: Rating acts, at the entry grain (a group counts once).
    ratings: int
    is_active: bool
    has_scale: bool


@dataclass(frozen=True)
class RatingQueue:
    entries: tuple[RatingQueueEntry, ...] = ()
    #: What `entries` is a window onto: this view, code, search and second look.
    total: int = 0
    #: True when more entries follow the ones returned.
    truncated: bool = False
    #: Where the next page of a LIST starts; always None for *unrated*.
    next_after: str | None = None
    #: Every code this coder has used that can be rated, one with nothing
    #: waiting included, most-outstanding first.
    #:
    #: 🔴 **Spans every code even when `code_id` narrows `entries` and `total`
    #: (#979).** It is the picker: narrowed to its own selection it offers no
    #: other code to switch to. So **`sum(outstanding)` is the all-codes total**.
    #: ⚠️ The numbers follow the SEARCH; which codes are listed does not, or the
    #: menu would lose its codes as a word is typed.
    per_code: tuple[RatingQueueCodeCount, ...] = ()
    #: Each view's size under this code and search, whatever `view` is.
    counts: RatingQueueViewCounts = RatingQueueViewCounts()
    #: Of those, the entries that need a second look (D432).
    second_looks: RatingQueueViewCounts = RatingQueueViewCounts()
    #: D433. Every such code of the coder's, whatever the code or the search.
    not_ratable: tuple[NotRatableCodeCount, ...] = ()


# ───────────────────────── the one query, in its two arms ──────────────────────


def _scaled_code_clauses():
    """Filters 2–4: the code may carry, and still carries, an instrument.

    Kept together because they are one question — *is this code ratable?* — and
    splitting them across call sites is how a fourth door forgets one.
    """
    return (
        Code.magnitude_min.isnot(None),
        Code.magnitude_max.isnot(None),
        Code.is_active == True,  # noqa: E712
        Code.is_universal == False,  # noqa: E712
    )


def _unratable_code_clauses():
    """The other side of filters 2 and 3, for D433's count; 4 stands."""
    return (
        or_(
            Code.magnitude_min.is_(None),
            Code.magnitude_max.is_(None),
            Code.is_active == False,  # noqa: E712
        ),
        Code.is_universal == False,  # noqa: E712
    )


def _own_clauses(user_id: int):
    """Filters 1 and 5, minus the segment-only visibility clause.

    ⚠️ No clause on `magnitude` belongs here (#2112, the module docstring).
    """
    return (
        CodeApplication.user_id == user_id,
        non_consensus_filter(),
    )


def _segment_hit(db: Session, search: str | None):
    """Whether the words of a member's UNIT hold the search; None = no search.

    A group's words are all its visible segments' — one this coder did not code
    included — so a grouped member that does not hold the term asks its siblings.
    ⚠️ `coalesce(…)` is `visible_segment_filter(from_parent=True)`'s form on the
    alias: written as two `IS NULL`s, SQLite may seek `ix_segments_split_into_id`,
    every visible segment on the install, once per member (#1463).
    """
    own = text_contains(db, Segment.text, search or "")
    if own is None:
        return None
    sibling = aliased(Segment)
    return or_(own, and_(
        Segment.group_id.isnot(None),
        exists().where(
            sibling.group_id == Segment.group_id,
            func.coalesce(sibling.merged_into_id, sibling.split_into_id).is_(None),
            text_contains(db, sibling.text, search or ""),
        ),
    ))


def _segment_entries(
    db: Session, project_id: int, user_id: int, code_clauses, *,
    code_id: int | None = None, search: str | None = None,
):
    """One row per rating act over the three segment parents, as a subquery.

    ⚠️ `group_id` and the ungrouped `segment_id` are SEPARATE grouping columns
    (see the module docstring) — exactly one is non-null per bucket.
    """
    solo_id = case((Segment.group_id.is_(None), Segment.id), else_=None)
    hit = _segment_hit(db, search)
    query = (
        db.query(
            CodeApplication.code_id.label("code_id"),
            Segment.group_id.label("group_id"),
            solo_id.label("solo_id"),
            # 🔴 The parent is a GROUPING column, not `func.min` over one.
            # Ordering by `MIN(conversation_id)` sorts NULL-parent rows FIRST
            # in SQLite, so documents and clips would come before
            # conversations while the ordering read as source-major. Grouping
            # by them is free: a segment has exactly one parent
            # (`ck_segment_exactly_one_parent`) and a group is
            # conversation-scoped, so neither column can vary inside a bucket.
            _SEGMENT_SOURCE_RANK.label("source_rank"),
            _SEGMENT_SOURCE_ID.label("source_id"),
            func.min(Segment.sequence_order).label("position"),
            # The lowest CODED member: the order's tie-break, never the name.
            func.min(Segment.id).label("segment_id"),
            func.count(func.distinct(Segment.id)).label("n_targets"),
            func.count(CodeApplication.magnitude).label("n_rated"),
            func.min(CodeApplication.magnitude).label("lowest"),
            func.max(CodeApplication.magnitude).label("highest"),
            func.count(CodeApplication.magnitude_conflict).label("n_conflicts"),
            (literal(1) if hit is None else func.max(case((hit, 1), else_=0))).label("hit"),
        )
        .join(Segment, CodeApplication.segment_id == Segment.id)
        .join(Code, CodeApplication.code_id == Code.id)
        .filter(
            Code.project_id == project_id,
            *_own_clauses(user_id),
            *code_clauses,
            *visible_segment_filter(),
        )
        .group_by(
            CodeApplication.code_id, Segment.group_id, solo_id,
            _SEGMENT_SOURCE_RANK, _SEGMENT_SOURCE_ID,
        )
    )
    if code_id is not None:
        query = query.filter(CodeApplication.code_id == code_id)
    return query.subquery()


def _value_entries(
    db: Session, project_id: int, user_id: int, code_clauses, *,
    code_id: int | None = None, search: str | None = None, placed: bool = False,
):
    """The dataset-cell arm, in the segment arm's terms. No groups exist here —
    nothing merges a cell — so an application IS its entry.

    🔴 Scoped through the CODE, as the segment arm is, never through the dataset:
    from the dataset SQLite walks every answer in the project and every coder's
    codings of it. ⚠️ The cell is joined only for its words (a search) or its
    place in the order (`placed`, which the page passes): a count that joined it
    read 600,000 cells to use none of them.
    """
    hit = text_contains(db, DatasetValue.value_text, search or "")
    columns = [
        CodeApplication.code_id.label("code_id"),
        CodeApplication.dataset_value_id.label("dataset_value_id"),
        case((CodeApplication.magnitude.isnot(None), 1), else_=0).label("n_rated"),
        CodeApplication.magnitude.label("lowest"),
        CodeApplication.magnitude.label("highest"),
        case((CodeApplication.magnitude_conflict.isnot(None), 1), else_=0).label("n_conflicts"),
        (literal(1) if hit is None else case((hit, 1), else_=0)).label("hit"),
    ]
    if placed:
        columns += [DatasetValue.column_id.label("column_id"), DatasetValue.row_id.label("row_id")]
    query = db.query(*columns).join(Code, CodeApplication.code_id == Code.id).filter(
        CodeApplication.dataset_value_id.isnot(None),
        Code.project_id == project_id,
        *_own_clauses(user_id),
        *code_clauses,
    )
    if placed or hit is not None:
        query = query.join(DatasetValue, CodeApplication.dataset_value_id == DatasetValue.id)
    if code_id is not None:
        query = query.filter(CodeApplication.code_id == code_id)
    return query.subquery()


def _is_rated(entries):
    """🔴 THE rule (D431): any member holds a rating."""
    return entries.c.n_rated > 0


def _view_clause(entries, view: str):
    if view == VIEW_UNRATED:
        return ~_is_rated(entries)
    if view == VIEW_RATED:
        return _is_rated(entries)
    return true()


def _second_look_clause(entries):
    """D432 — two different numbers of the coder's in one group, or a merged
    copy's other number. `lowest != highest` is `merge_unit_rating`'s conflict
    as SQL: both skip an unrated member, and both call equal numbers one."""
    return or_(entries.c.lowest != entries.c.highest, entries.c.n_conflicts > 0)


# ───────────────────────── the counts ──────────────────────────────────────────


@dataclass
class _Tally:
    """One code's counts over both arms."""

    unrated: int = 0
    rated: int = 0
    unrated_second: int = 0
    rated_second: int = 0

    def add(self, unrated, rated, unrated_second, rated_second) -> None:
        self.unrated += unrated
        self.rated += rated
        self.unrated_second += unrated_second
        self.rated_second += rated_second


def _tally_codes(db: Session, arms) -> dict[int, _Tally]:
    """`{code_id: counts}` over every arm, one round trip per arm.

    A code whose entries all miss the search keeps its key, at zero.
    """
    out: dict[int, _Tally] = {}
    for entries in arms:
        found = entries.c.hit == 1
        second = and_(found, _second_look_clause(entries))
        rows = db.query(
            entries.c.code_id,
            *[
                func.sum(case((clause, 1), else_=0))
                for clause in (
                    and_(found, ~_is_rated(entries)), and_(found, _is_rated(entries)),
                    and_(second, ~_is_rated(entries)), and_(second, _is_rated(entries)),
                )
            ],
        ).group_by(entries.c.code_id).all()
        for cid, *numbers in rows:
            out.setdefault(cid, _Tally()).add(*numbers)
    return out


def _codes_by_id(db: Session, code_ids) -> dict[int, Code]:
    """⚠️ Bounded by the CODEBOOK, never by rows — the `.in_()` bind ceiling #842
    documents applies to row-scaled lists, and a project's codes are not one."""
    if not code_ids:
        return {}
    return {c.id: c for c in db.query(Code).filter(Code.id.in_(list(code_ids))).all()}


def _name_code_counts(db: Session, tallies: dict[int, _Tally]) -> tuple[RatingQueueCodeCount, ...]:
    """Attach each code's name, most-outstanding first.

    ⚠️ Ties break on NAME so the order is stable between two requests that
    return the same numbers; dict order would otherwise leak query order into
    the interface.
    """
    codes = _codes_by_id(db, tallies)
    out = [
        RatingQueueCodeCount(
            code_id=cid, code_name=codes[cid].name, outstanding=t.unrated, rated=t.rated,
        )
        for cid, t in tallies.items()
    ]
    out.sort(key=lambda c: (-c.outstanding, c.code_name, c.code_id))
    return tuple(out)


def _count_not_ratable(db: Session, project_id: int, user_id: int) -> tuple[NotRatableCodeCount, ...]:
    """D433 — how many ratings sit on a code that is inactive or has no scale.

    ⚠️ The clause on `magnitude` is safe HERE and only here: this counts entries
    holding at least one rating, and dropping a group's unrated members changes
    no such count. It spares a project with no such rating from reading every
    coding of every code without a scale.
    """
    clauses = (*_unratable_code_clauses(), CodeApplication.magnitude.isnot(None))
    counts: dict[int, int] = {}
    for arm in (_segment_entries, _value_entries):
        entries = arm(db, project_id, user_id, clauses)
        for cid, n in db.query(entries.c.code_id, func.count()).group_by(entries.c.code_id).all():
            counts[cid] = counts.get(cid, 0) + n
    codes = _codes_by_id(db, counts)
    out = [
        NotRatableCodeCount(
            code_id=cid, code_name=codes[cid].name, ratings=n,
            is_active=codes[cid].is_active, has_scale=has_scale(codes[cid]),
        )
        for cid, n in counts.items()
    ]
    out.sort(key=lambda c: (c.code_name, c.code_id))
    return tuple(out)


# ───────────────────────── the order, and a place in it ────────────────────────

_SEGMENT_ARM = "s"
_VALUE_ARM = "v"

#: Arm → the columns it is ordered by. A segment: by source, then position; the
#: two ids after it make the order TOTAL, which is what lets a page start after an
#: entry without skipping its equal. A cell's is total as it stands: a record has
#: one cell per variable.
_ORDER_FIELDS = {
    _SEGMENT_ARM: ("source_rank", "source_id", "position", "segment_id", "code_id"),
    _VALUE_ARM: ("column_id", "row_id", "code_id"),
}


def _place(arm: str, row) -> str:
    """A row's place in the order, as the token the next request sends back.

    The PLACE and not the entry's id: an entry that has since been cleared,
    regrouped or deleted still says where the list had got to.
    """
    return ".".join([arm, *(str(getattr(row, f)) for f in _ORDER_FIELDS[arm])])


def _parse_place(token: str) -> tuple[str, tuple[int, ...]]:
    arm, *rest = token.split(".")
    fields = _ORDER_FIELDS.get(arm)
    if fields is None or len(rest) != len(fields) or not all(r.isdecimal() for r in rest):
        raise RatingQueueError("That is not a place in the list. Open the list again.")
    return arm, tuple(int(r) for r in rest)


def _page(db: Session, entries, arm: str, *, view: str, second_look: bool, after, limit: int):
    order = [entries.c[f] for f in _ORDER_FIELDS[arm]]
    query = db.query(entries).filter(entries.c.hit == 1, _view_clause(entries, view))
    if second_look:
        query = query.filter(_second_look_clause(entries))
    if after is not None:
        query = query.filter(tuple_(*order) > tuple_(*after))
    return query.order_by(*order).limit(limit).all()


def build_rating_queue(
    db: Session,
    project_id: int,
    user_id: int,
    *,
    code_id: int | None = None,
    limit: int = DEFAULT_QUEUE_LIMIT,
    view: str = VIEW_UNRATED,
    search: str | None = None,
    second_look: bool = False,
    after: str | None = None,
) -> RatingQueue:
    """One view of this coder's rating acts, `limit` of them.

    See the module docstring for the five filters, the group collapse, what
    makes an entry rated, and why there is no offset.
    """
    if view not in RATING_VIEWS:
        raise RatingQueueError(f"Unknown view: {view}")
    if after is not None and view == VIEW_UNRATED:
        raise RatingQueueError("The unrated view has no next page. Ask for it again instead.")
    place = _parse_place(after) if after is not None else None
    limit = max(1, min(limit, MAX_QUEUE_LIMIT))

    # 🔴 Counted over EVERY code, whatever `code_id` says — `per_code` IS the
    # picker, and a picker narrowed to its own selection cannot be used to leave
    # one (#979). The selected code's numbers are one row of the same answer.
    tallies = _tally_codes(db, [
        arm(db, project_id, user_id, _scaled_code_clauses(), search=search)
        for arm in (_segment_entries, _value_entries)
    ])
    scope = _Tally()
    for cid, t in tallies.items():
        if code_id is None or cid == code_id:
            scope.add(t.unrated, t.rated, t.unrated_second, t.rated_second)
    counts = RatingQueueViewCounts(scope.unrated, scope.rated, scope.unrated + scope.rated)
    second_looks = RatingQueueViewCounts(
        scope.unrated_second, scope.rated_second, scope.unrated_second + scope.rated_second,
    )
    total = getattr(second_looks if second_look else counts, view)

    # Segments first, then cells — a stated order, not an accident of query
    # sequence. The two arms commit through different endpoints and read as
    # different material. One row past the page says whether another follows.
    seg_rows, val_rows = [], []
    wanted = limit + 1
    if total:
        narrowed = {"code_id": code_id, "search": search}
        page = {"view": view, "second_look": second_look}
        if place is None or place[0] == _SEGMENT_ARM:
            entries = _segment_entries(db, project_id, user_id, _scaled_code_clauses(), **narrowed)
            seg_rows = _page(
                db, entries, _SEGMENT_ARM, **page,
                after=place[1] if place else None, limit=wanted,
            )
        if len(seg_rows) < wanted:
            entries = _value_entries(
                db, project_id, user_id, _scaled_code_clauses(), **narrowed, placed=True,
            )
            val_rows = _page(
                db, entries, _VALUE_ARM, **page,
                after=place[1] if place and place[0] == _VALUE_ARM else None,
                limit=wanted - len(seg_rows),
            )

    truncated = len(seg_rows) + len(val_rows) > limit
    if truncated:
        # The extra row is the last of whichever arm the page ends in.
        (val_rows or seg_rows).pop()
    next_after = None
    if truncated and view != VIEW_UNRATED:
        next_after = (
            _place(_VALUE_ARM, val_rows[-1]) if val_rows else _place(_SEGMENT_ARM, seg_rows[-1])
        )

    return RatingQueue(
        entries=_hydrate(db, user_id, seg_rows, val_rows),
        total=total,
        truncated=truncated,
        next_after=next_after,
        per_code=_name_code_counts(db, tallies),
        counts=counts,
        second_looks=second_looks,
        not_ratable=_count_not_ratable(db, project_id, user_id),
    )


# ───────────────────────── one page's words, names and ratings ─────────────────


def _bucket(row) -> tuple[str, int]:
    return ("group", row.group_id) if row.group_id is not None else ("segment", row.solo_id)


def _segments_of(db: Session, rows) -> dict[tuple[str, int], list]:
    """Each bucket's VISIBLE segments in transcript order.

    A group's are ALL of them, one this coder did not code included: a group is
    one passage and is shown as one. ⚠️ `from_parent=True` for the reason
    `_segment_hit` gives.
    """
    out: dict[tuple[str, int], list] = {}
    buckets = {_bucket(r) for r in rows}
    for kind, column in (("group", Segment.group_id), ("segment", Segment.id)):
        ids = [i for k, i in buckets if k == kind]
        if not ids:
            continue
        for key, *segment in db.query(
            column, Segment.id, Segment.text, Segment.start_time, Segment.end_time,
        ).filter(
            column.in_(ids), *visible_segment_filter(from_parent=True),
        ).order_by(Segment.sequence_order, Segment.id).all():
            out.setdefault((kind, key), []).append(segment)
    return out


def _own_ratings(db: Session, user_id: int, target, target_ids, code_ids) -> dict[tuple[int, int], tuple]:
    """`{(target, code): (rating, the merged copy's rating)}`, this coder's only."""
    if not target_ids:
        return {}
    return {
        (tid, cid): (rating, conflict)
        for tid, cid, rating, conflict in db.query(
            target, CodeApplication.code_id,
            CodeApplication.magnitude, CodeApplication.magnitude_conflict,
        ).filter(
            target.in_(target_ids), CodeApplication.code_id.in_(code_ids),
            *_own_clauses(user_id),
        ).all()
    }


def _rating_facts(held) -> dict[str, Any]:
    """What an entry says about its rating, from its members' `(rating, conflict)`."""
    unit = None
    for rating, _conflict in held:
        unit = merge_unit_rating(unit, rating)
    differ = unit is GROUP_RATING_CONFLICT
    return {
        "rating": None if differ else unit,
        "group_ratings": tuple(sorted({r for r, _c in held if r is not None})) if differ else (),
        "other_copy_ratings": tuple(sorted({c for _r, c in held if c is not None})),
    }


def _hydrate(db: Session, user_id: int, seg_rows, val_rows) -> tuple[RatingQueueEntry, ...]:
    """Attach code, words, ratings and source label to the page's buckets.

    Batched per page: a bounded number of queries, whatever the page holds.
    """
    if not seg_rows and not val_rows:
        return ()

    code_ids = {r.code_id for r in seg_rows} | {r.code_id for r in val_rows}
    codes = _codes_by_id(db, code_ids)
    # ⚠️ `read_scale` re-checks the stored SHAPE, so a hand-edited row cannot
    # reach the renderers as a half-declared instrument. Cached per code
    # because a page is many entries over few codes.
    scales = {cid: read_scale(c) for cid, c in codes.items()}

    segments = _segments_of(db, seg_rows)
    seg_held = _own_ratings(
        db, user_id, CodeApplication.segment_id,
        {sid for members in segments.values() for sid, *_ in members}, code_ids,
    )

    val_ids = [r.dataset_value_id for r in val_rows]
    val_held = _own_ratings(db, user_id, CodeApplication.dataset_value_id, val_ids, code_ids)
    val_info: dict[int, tuple[str, str | None]] = {}
    if val_ids:
        for vid, text, identifier in (
            db.query(DatasetValue.id, DatasetValue.value_text, DatasetRow.row_identifier)
            .join(DatasetRow, DatasetValue.row_id == DatasetRow.id)
            .filter(DatasetValue.id.in_(val_ids))
            .all()
        ):
            val_info[vid] = (text or "", identifier)

    keys: set[tuple[str, int]] = set()
    for r in seg_rows:
        keys.add(_segment_source_key(r))
    for r in val_rows:
        keys.add(("col", r.column_id))
    labels = label_sources(db, keys)

    out: list[RatingQueueEntry] = []
    for r in seg_rows:
        tag, source_id = _segment_source_key(r)
        code = codes.get(r.code_id)
        if code is None or scales.get(r.code_id) is None:
            continue
        ids, texts, starts, ends = zip(*segments[_bucket(r)])
        out.append(RatingQueueEntry(
            code_id=r.code_id,
            code_name=code.name,
            code_color=code.color,
            scale=scales[r.code_id],
            target_kind="segment",
            segment_id=min(ids),
            dataset_value_id=None,
            source_type=_TYPE_FOR_TAG[tag],
            source_id=source_id,
            source_label=labels.get((tag, source_id), ""),
            text="\n".join(t for t in texts if t),
            start_time=min((t for t in starts if t is not None), default=None),
            end_time=max((t for t in ends if t is not None), default=None),
            record_identifier=None,
            n_targets=r.n_targets,
            rated=r.n_rated > 0,
            **_rating_facts([seg_held[(i, r.code_id)] for i in ids if (i, r.code_id) in seg_held]),
        ))
    for r in val_rows:
        text, identifier = val_info.get(r.dataset_value_id, ("", None))
        code = codes.get(r.code_id)
        if code is None or scales.get(r.code_id) is None:
            continue
        out.append(RatingQueueEntry(
            code_id=r.code_id,
            code_name=code.name,
            code_color=code.color,
            scale=scales[r.code_id],
            target_kind="dataset_value",
            segment_id=None,
            dataset_value_id=r.dataset_value_id,
            source_type="column",
            source_id=r.column_id,
            source_label=labels.get(("col", r.column_id), ""),
            text=text,
            start_time=None,
            end_time=None,
            record_identifier=identifier,
            n_targets=1,
            rated=r.n_rated > 0,
            **_rating_facts([val_held[(r.dataset_value_id, r.code_id)]]),
        ))
    return tuple(out)


_TYPE_FOR_TAG = {v: k for k, v in _SOURCE_TAG_FOR_TYPE.items()}


def _segment_source_key(row) -> tuple[str, int]:
    """Which source a segment bucket belongs to, from its computed rank.

    🔴 An unranked row RAISES rather than defaulting. `ck_segment_exactly_one_parent`
    makes an unparented segment impossible, so reaching this means the CHECK is
    gone — worth a 500 rather than a silently blank source name, which is the
    fall-through defect `source_labels.py` records from the other side.
    """
    tag = _TAG_BY_RANK.get(row.source_rank)
    if tag is None or row.source_id is None:
        raise ValueError(f"segment bucket {row.segment_id} has no parent")
    return (tag, row.source_id)
