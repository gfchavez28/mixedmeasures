"""The "fully coded" mark — every rule about it (ROADMAP row 62, #1629, D403/D404).

A coder marks a source they have finished: a conversation, a document, or an open-text
question. The mark is what will let a participant variable say *Not applied* rather than
leave a person blank, so it must never claim more than somebody did.

## What a mark covers

🔴 **Only the codes it LISTS.** A code made later was looked for by nobody; a code that was
inactive at the time, and one brought in by a merge, the same. Never decided by
`Code.created_at`: a merge keeps the date a code had in the other copy.

🔴 **For a question, only the answers that were there.** A record added afterwards holds an
answer nobody read (`answered_since_clause`). Nor did anybody read one the project counted as
no answer at the time ("None"), and counts now that its list is shorter: a mark keeps the
list it was made under (`counted_since_clause`, #2175). Conversations and documents cannot
gain passages after import, so they have no such arm.

Nothing else ends a mark: a merge or split of passages, a typo fixed and a coding removed
leave the same words read. ⚠️ Three residuals, stated rather than solved: a code whose
DEFINITION was widened; an answer typed or changed by hand in a record that already
existed (a cell carries no date); and a turn changed from interviewer to participant, whose
words may never have been read for codes.

## When two codes become one

Merging code S into code T makes T mean both, so T stays on a list only if S was on it too
(`apply_code_merge`). A project merge that COLLAPSES a colleague's code onto one of yours is
the same act by another door — insert it, then merge it — and gets the same answer
(`forget_code`): nobody here had looked for it. A code merged away HERE that an older copy
still has apart is `codes_merged_here.py`'s (#2176).

## When two copies of a project meet (`import_marks`)

The same coder's two marks on one source become one. A question is kept only where both
copies hold the same answers: each copy's marks were made over its own, and the dates cannot
say which, because a record keeps the date it had in the copy it came from.

Every reader of `CodingMark.code_ids` goes through this module.
"""
from __future__ import annotations

import json
import logging
from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone
from typing import Iterable, NamedTuple

from sqlalchemy import and_, delete, false, func, not_, or_, select, update
from sqlalchemy.dialects.sqlite import insert as sqlite_insert
from sqlalchemy.orm import Session

from ..auth import reliability_coder_clause
from ..models.code import Code
from ..models.coding_mark import CodingMark
from ..models.conversation import Conversation
from ..models.dataset import (
    TEXT_CODEABLE_TYPES, Dataset, DatasetColumn, DatasetRow, DatasetValue,
)
from ..models.document import Document
from ..models.text_coding_config import is_empty_text, parse_treat_as_empty
from ..models.user import User
from .codes_merged_here import MergedHere
from .coding_layers import build_effective_code_map
from .participant_scores import mark_participant_scores_stale
from .text_analysis import substantive_text_clause, treat_as_empty_for_project

logger = logging.getLogger(__name__)

CONVERSATION = "conversation"
DOCUMENT = "document"
QUESTION = "dataset_column"

#: source type → the mark's column, and the import's remap table. A fourth kind of source
#: is a column on the model, a CHECK arm, a partial unique index and a row here.
_SOURCES = {
    CONVERSATION: (CodingMark.conversation_id, "conversations"),
    DOCUMENT: (CodingMark.document_id, "documents"),
    QUESTION: (CodingMark.dataset_column_id, "dataset_columns"),
}
SOURCE_TYPES = tuple(_SOURCES)


class Source(NamedTuple):
    """One thing a coder can finish."""
    type: str
    id: int


class SourceNotFound(LookupError):
    """A source that is not in this project."""


class NotAQuestion(ValueError):
    """A variable that holds no open-text answers, so there is nothing in it to code."""


# ── What a mark covers ───────────────────────────────────────────────────────


def parse_code_ids(raw: str | None) -> frozenset[int]:
    """The codes a stored mark lists.

    Anything unreadable is an EMPTY list, which covers nothing: a damaged mark then asks
    for every code to be checked again, and never claims one was.
    """
    try:
        value = json.loads(raw) if raw else []
    except (TypeError, ValueError):
        return frozenset()
    if not isinstance(value, list) or not all(
        isinstance(v, int) and not isinstance(v, bool) for v in value
    ):
        return frozenset()
    return frozenset(value)


def _code_ids_text(code_ids: Iterable[int]) -> str:
    return json.dumps(sorted(code_ids))


def covers(listed: frozenset[int], needed: Iterable[int]) -> bool:
    """Whether a mark listing ``listed`` covers a code made of ``needed`` (one id, or a
    synonym group's — `codes_needed`). EVERY one must be listed, and an empty question is
    not covered: "nothing to look for" must not read as "looked for"."""
    needed = set(needed)
    return bool(needed) and needed <= listed


def codes_needed(db: Session, project_id: int) -> dict[int, frozenset[int]]:
    """Effective code → the codes a mark must list to cover it.

    An ungrouped code needs itself; a synonym group needs every ACTIVE member, because a
    passage coded with any of them counts as the group's code. ⚠️ Active, or a group holding
    one deactivated synonym could never be covered again: a mark lists active codes only, so
    marking once more would not help. A code that is itself inactive needs itself — covered
    by a mark made before it was deactivated, and by no other.
    """
    return {
        eff: frozenset(c for c, a in rows if a) or frozenset(c for c, _ in rows)
        for eff, rows in _effective_members(db, project_id).items()
    }


def codes_to_look_for(db: Session, project_id: int) -> frozenset[int]:
    """The effective codes a coder can still look for: those with a member in use.

    🔴 The others can be covered by no mark made from now on, so nothing may WAIT for them
    (#2174): after an ordinary merge of two chosen codes, *Fully coded* said *No* for everybody
    and marking again changed nothing.
    """
    return frozenset(
        eff for eff, rows in _effective_members(db, project_id).items() if any(a for _, a in rows))


def codes_counted_as_one(db: Session, project_id: int) -> list[list[int]]:
    """The synonym groups a mark can cover half of: each with two members in use, or more."""
    groups = ([c for c, active in rows if active] for rows in _effective_members(db, project_id).values())
    return sorted(sorted(group) for group in groups if len(group) > 1)


def _effective_members(db: Session, project_id: int) -> dict[int, list[tuple[int, bool]]]:
    """Effective code → its codes, each with whether it is in use. No universal code."""
    effective = build_effective_code_map(db, project_id)
    members: dict[int, list[tuple[int, bool]]] = {}
    for code_id, active in db.execute(
        select(Code.id, Code.is_active).where(
            Code.project_id == project_id, Code.is_universal.is_(False))
    ):
        members.setdefault(effective.get(code_id, code_id), []).append((code_id, active))
    return members


def answered_since_clause(marked_at: datetime):
    """Records a question's mark does NOT cover: added at or after it.

    🔴 **A tie is not covered, and the obvious `created_at >= marked_at` covers it.** SQLite
    compares these as TEXT: a record's default date is `CURRENT_TIMESTAMP`, stored without a
    fraction, and a bound `datetime` is written with one, so `'10:00:00' < '10:00:00.000000'`
    and a record added in the mark's own second would count as read. One microsecond earlier
    sorts below both spellings of that second.
    """
    return DatasetRow.created_at >= marked_at - timedelta(microseconds=1)


def taken_off_the_list(then: Iterable[str], now: Iterable[str]) -> bool:
    """Whether the project's no-response list has lost a word since: only then can an answer
    have begun to count. A word put back undoes it, and a longer list brings nothing in."""
    return bool(set(then) - set(now))


def counted_since_clause(then: list[str], now: list[str]):
    """Answers a question's mark does NOT cover although they were there: no answer by the list
    the mark was made under (``then``), and one by the project's list ``now`` (#2175)."""
    return and_(substantive_text_clause(now), not_(substantive_text_clause(then)))


def _whole_second(moment: datetime) -> datetime:
    """Naive UTC, truncated: a record's `created_at` is known to the second, no finer."""
    if moment.tzinfo is not None:
        moment = moment.astimezone(timezone.utc).replace(tzinfo=None)
    return moment.replace(microsecond=0)


def _answers_since(
    db: Session, column_id: int, marked_at: datetime, then: list[str], now: list[str],
    newest_record: dict[int, datetime | None],
) -> int:
    """How many answers to this question the mark does not cover: added since it was made, or
    counted as answers since. By the project's own list of non-answers (``now``; ``then`` is
    the mark's), since an "N/A" is nothing to read.

    ``newest_record`` (dataset → its newest record's date) is filled as it goes, so a survey
    with thirty marked questions walks its records once; it also decides the common case,
    where nothing was added, without reading an answer."""
    dataset_id = db.execute(
        select(DatasetColumn.dataset_id).where(DatasetColumn.id == column_id)).scalar()
    if dataset_id not in newest_record:
        newest_record[dataset_id] = db.execute(
            select(func.max(DatasetRow.created_at)).where(DatasetRow.dataset_id == dataset_id)
        ).scalar()
    newest = newest_record[dataset_id]
    unread = []
    if newest is not None and newest >= marked_at:
        unread.append(and_(answered_since_clause(marked_at), substantive_text_clause(now)))
    if taken_off_the_list(then, now):
        unread.append(counted_since_clause(then, now))
    if not unread:
        return 0
    return db.execute(
        select(func.count(DatasetValue.id))
        .join(DatasetRow, DatasetValue.row_id == DatasetRow.id)
        .where(DatasetValue.column_id == column_id, or_(*unread))
    ).scalar() or 0


# ── Reading ──────────────────────────────────────────────────────────────────


@dataclass(frozen=True)
class MarkView:
    """One coder's mark, with what has changed since."""
    source: Source
    marked_at: datetime
    #: How many codes the mark lists.
    code_count: int
    #: Active codes it does not cover, in codebook order.
    codes_to_check: list[Code] = field(default_factory=list)
    #: A question's answers added, or counted as answers, since. Always 0 for a conversation or
    #: a document.
    new_answers: int = 0


def _source_of(conversation_id, document_id, dataset_column_id) -> Source:
    if conversation_id is not None:
        return Source(CONVERSATION, conversation_id)
    if document_id is not None:
        return Source(DOCUMENT, document_id)
    return Source(QUESTION, dataset_column_id)


def _narrow(query, sources: list[Source] | None):
    if sources is None:
        return query
    arms = [
        _SOURCES[kind][0].in_([s.id for s in sources if s.type == kind])
        for kind in SOURCE_TYPES if any(s.type == kind for s in sources)
    ]
    return query.where(or_(*arms) if arms else false())


def marks_of_coder(
    db: Session, project_id: int, user_id: int, sources: list[Source] | None = None,
) -> list[MarkView]:
    """``user_id``'s own marks — on ``sources``, or (None) in the whole project."""
    rows = db.execute(_narrow(
        select(CodingMark.conversation_id, CodingMark.document_id, CodingMark.dataset_column_id,
               CodingMark.marked_at, CodingMark.code_ids, CodingMark.non_answers)
        .where(CodingMark.project_id == project_id, CodingMark.user_id == user_id),
        sources,
    ).order_by(CodingMark.id)).all()
    if not rows:
        return []
    active = _active_codes(db, project_id)
    non_answers = treat_as_empty_for_project(db, project_id)
    newest_record: dict[int, datetime | None] = {}
    views = []
    for conv, doc, col, marked_at, raw, then in rows:
        listed = parse_code_ids(raw)
        views.append(MarkView(
            source=_source_of(conv, doc, col),
            marked_at=marked_at,
            code_count=len(listed),
            codes_to_check=[c for c in active if not covers(listed, (c.id,))],
            new_answers=(
                _answers_since(db, col, marked_at, parse_treat_as_empty(then), non_answers,
                               newest_record)
                if col is not None else 0
            ),
        ))
    return views


class StandingMark(NamedTuple):
    """One mark, as the participant table's refresh reads it."""
    user_id: int
    marked_at: datetime
    listed: frozenset[int]
    #: What counted as no answer when it was made (`counted_since_clause`). Read for a question.
    non_answers: list[str]


def marks_that_count(
    db: Session, project_id: int, coder_id: int | None = None,
) -> dict[Source, list[StandingMark]]:
    """Every mark the participant table may rest on (D405): each coder's, or ``coder_id``'s.

    🔴 People who still code here, the rollup's own voters: a machine coder's mark and an
    archived coder's never count. The button does not take an archived coder's mark off, so
    the READER must leave it out — their codings are out of the scan too, and a mark counted
    without them would read as "looked, and found nothing".
    """
    query = (
        select(CodingMark.conversation_id, CodingMark.document_id, CodingMark.dataset_column_id,
               CodingMark.user_id, CodingMark.marked_at, CodingMark.code_ids,
               CodingMark.non_answers)
        .join(User, User.id == CodingMark.user_id)
        .where(CodingMark.project_id == project_id, reliability_coder_clause(),
               User.archived.is_(False))
        .order_by(CodingMark.id)
    )
    if coder_id is not None:
        query = query.where(CodingMark.user_id == coder_id)
    out: dict[Source, list[StandingMark]] = {}
    for conv, doc, col, user_id, marked_at, raw, then in db.execute(query):
        out.setdefault(_source_of(conv, doc, col), []).append(
            StandingMark(user_id, marked_at, parse_code_ids(raw), parse_treat_as_empty(then)))
    return out


def with_ticks(
    db: Session, project_id: int, user_id: int, standing: dict[Source, list[StandingMark]],
    coder_id: int | None, *, mark: Iterable[Source], unmark: Iterable[Source],
) -> dict[Source, list[StandingMark]]:
    """``standing`` (`marks_that_count`) as it would be once ``user_id`` had made these ticks:
    the setup window's answer before anything is saved. The same refusals as `set_marks`."""
    mark, unmark = list(mark), list(unmark)
    check_sources(db, project_id, mark, marking=True)
    check_sources(db, project_id, unmark, marking=False)
    theirs_count = coder_id in (None, user_id) and db.query(User.id).filter(
        User.id == user_id, User.archived.is_(False), reliability_coder_clause(),
    ).first() is not None
    if not theirs_count or not (mark or unmark):
        return standing
    now = _whole_second(datetime.now(timezone.utc))
    listed = frozenset(c.id for c in _active_codes(db, project_id))
    non_answers = treat_as_empty_for_project(db, project_id)
    out = dict(standing)
    for source in {*mark, *unmark}:
        out[source] = [m for m in standing.get(source, ()) if m.user_id != user_id]
    for source in set(mark) - set(unmark):
        out[source].append(StandingMark(user_id, now, listed, non_answers))
    return out


def other_coders_marks(
    db: Session, project_id: int, user_id: int, sources: list[Source] | None = None,
) -> dict[Source, int]:
    """Source → how many OTHER coders have marked it.

    🔴 A colleague's progress: the caller asks for this only when the request says the viewer
    is not blind (`routers/coding_marks.py`). A count, never a name.
    """
    counts: dict[Source, int] = {}
    for conv, doc, col in db.execute(_narrow(
        select(CodingMark.conversation_id, CodingMark.document_id, CodingMark.dataset_column_id)
        .where(CodingMark.project_id == project_id, CodingMark.user_id != user_id),
        sources,
    )):
        source = _source_of(conv, doc, col)
        counts[source] = counts.get(source, 0) + 1
    return counts


def _active_codes(db: Session, project_id: int) -> list[Code]:
    """The codes a mark lists, in codebook order: active and not universal (the 0/1 row
    marks artifacts and is no finding about a person)."""
    return (
        db.query(Code)
        .filter(Code.project_id == project_id, Code.is_active.is_(True),
                Code.is_universal.is_(False))
        .order_by(Code.numeric_id)
        .all()
    )


# ── Marking ──────────────────────────────────────────────────────────────────


def check_sources(db: Session, project_id: int, sources: list[Source], *, marking: bool) -> None:
    """Every source is this project's own (#782: the project gate says nothing about the ids
    beside it), and — when marking — a variable holds open-text answers. Taking a mark OFF a
    variable since retyped stays possible."""
    owned = {
        CONVERSATION: select(Conversation.id).where(Conversation.project_id == project_id),
        DOCUMENT: select(Document.id).where(Document.project_id == project_id),
        QUESTION: select(DatasetColumn.id).join(Dataset, DatasetColumn.dataset_id == Dataset.id)
        .where(Dataset.project_id == project_id),
    }
    for kind in SOURCE_TYPES:
        wanted = {s.id for s in sources if s.type == kind}
        if not wanted:
            continue
        # Read the project's whole list rather than bind a request's ids beside `project_id`
        # (`sql-id-sets.md` §6): sources are counted in tens or hundreds.
        if wanted - set(db.execute(owned[kind]).scalars()):
            raise SourceNotFound(kind)
    questions = {s.id for s in sources if s.type == QUESTION}
    if marking and questions:
        for label, ctype in db.execute(
            select(func.coalesce(DatasetColumn.column_name, DatasetColumn.column_text),
                   DatasetColumn.column_type).where(DatasetColumn.id.in_(sorted(questions)))
        ):
            if ctype not in TEXT_CODEABLE_TYPES:
                raise NotAQuestion(
                    f"“{label}” is not an open-text variable, so it holds nothing to code."
                )


def _write(
    db: Session, project_id: int, user_id: int, source: Source,
    marked_at: datetime, code_ids: Iterable[int], non_answers: list[str] | None = None,
) -> None:
    """Insert or replace one mark. One statement against the partial unique index, so two
    presses that race leave one mark instead of a 500.

    ``non_answers`` is a question's, and None there is the standard list."""
    fk = _SOURCES[source.type][0]
    values = {
        "marked_at": marked_at, "code_ids": _code_ids_text(code_ids),
        "non_answers": (json.dumps(non_answers)
                        if source.type == QUESTION and non_answers is not None else None),
    }
    db.execute(
        sqlite_insert(CodingMark)
        .values({fk.key: source.id, "project_id": project_id, "user_id": user_id, **values})
        .on_conflict_do_update(
            index_elements=[fk.key, "user_id"], index_where=fk.isnot(None), set_=values,
        )
    )


def set_marks(
    db: Session, project_id: int, user_id: int, sources: list[Source], *, marked: bool,
) -> int:
    """Mark (or unmark) ``sources`` as fully coded by ``user_id``. Returns how many codes a
    mark lists (0 when unmarking). Flushes nothing it did not write; the caller commits.

    Marking again REPLACES the list and the date: "I have checked for everything that is in
    the codebook now, in everything that is here now."
    """
    check_sources(db, project_id, sources, marking=marked)
    listed = [c.id for c in _active_codes(db, project_id)] if marked else []
    if marked:
        now = _whole_second(datetime.now(timezone.utc))
        non_answers = treat_as_empty_for_project(db, project_id)
        for source in dict.fromkeys(sources):
            _write(db, project_id, user_id, source, now, listed, non_answers)
    else:
        for source in dict.fromkeys(sources):
            db.execute(delete(CodingMark).where(
                _SOURCES[source.type][0] == source.id,
                CodingMark.project_id == project_id, CodingMark.user_id == user_id,
            ))
    # D408: whether a person is finished is an input to the participant table.
    mark_participant_scores_stale(db, project_id)
    return len(listed)


# ── When the codebook changes ────────────────────────────────────────────────


def _rewrite_lists(db: Session, project_id: int, rule) -> int:
    """Apply ``rule(listed) -> listed`` to every mark in the project, every coder's. Returns
    how many changed."""
    changed = 0
    for mark_id, raw in db.execute(
        select(CodingMark.id, CodingMark.code_ids).where(CodingMark.project_id == project_id)
    ).all():
        before = parse_code_ids(raw)
        after = rule(before)
        if after != before:
            db.execute(update(CodingMark).where(CodingMark.id == mark_id)
                       .values(code_ids=_code_ids_text(after)))
            changed += 1
    return changed


def apply_code_merge(db: Session, project_id: int, source_code_id: int, target_code_id: int) -> int:
    """Code ``source_code_id`` was merged into ``target_code_id``: the target now means both,
    so a mark keeps it only if it listed BOTH. The source leaves every list — its codings are
    the target's now, and if it is ever reactivated it is a code to look for again."""
    def rule(listed: frozenset[int]) -> frozenset[int]:
        kept = listed - {source_code_id}
        return kept if source_code_id in listed else kept - {target_code_id}
    return _rewrite_lists(db, project_id, rule)


def forget_code(db: Session, project_id: int, code_id: int) -> int:
    """``code_id`` has come to mean something nobody here looked for (a project merge
    collapsed a colleague's code onto it), so no existing mark covers it."""
    return _rewrite_lists(db, project_id, lambda listed: listed - {code_id})


# ── Two copies of a project ──────────────────────────────────────────────────


@dataclass
class MarkedAnswers:
    """What `import_project`'s value loop learns about marked questions as it goes by."""
    #: This project's own list of non-answers ("N/A"): nothing to read, so nothing to miss.
    non_answers: list[str] = field(default_factory=list)
    #: Questions this project had marked before the import.
    local_questions: frozenset[int] = frozenset()
    #: Questions the FILE marks, as this project's column ids.
    file_questions: frozenset[int] = frozenset()
    #: `local_questions` the import put an answer into.
    gained: set[int] = field(default_factory=set)
    #: `file_questions` → the records the file holds an answer for.
    in_file: dict[int, set[int]] = field(default_factory=dict)

    def see(self, column_id: int | None, row_id: int | None, text: str | None, *, inserted: bool) -> None:
        """One cell of the file. A blank is no answer: every record has one for a hand-made
        variable (#897)."""
        if column_id not in self.local_questions and column_id not in self.file_questions:
            return
        if is_empty_text(text, self.non_answers):
            return
        if column_id in self.file_questions:
            self.in_file.setdefault(column_id, set()).add(row_id)
        if inserted and column_id in self.local_questions:
            self.gained.add(column_id)


def marked_answers(db: Session, project_id: int, items: list[dict], remap: dict) -> MarkedAnswers:
    """Which questions the value loop must watch: read once, before it."""
    return MarkedAnswers(
        non_answers=treat_as_empty_for_project(db, project_id),
        local_questions=frozenset(db.execute(
            select(CodingMark.dataset_column_id).where(
                CodingMark.project_id == project_id, CodingMark.dataset_column_id.isnot(None))
        ).scalars()),
        file_questions=frozenset(
            new for new in (
                remap["dataset_columns"].get(i.get("dataset_column_id")) for i in items
            ) if new is not None
        ),
    )


@dataclass(frozen=True)
class ImportedMarks:
    """What the merge report says of marks (#2038: each mark the file holds is counted once, by
    what it did here). A file's two marks that land on one person's one source (two of its coders
    became one) are one mark here, so they count once."""
    #: Marks this project did not have: a person's first mark on that source.
    added: int = 0
    #: Marks joined to the one the same person already had here, which then said more: a later
    #: date, or more codes.
    updated: int = 0
    #: Marks identical to, or already said by, the one here (an earlier date, codes it listed).
    #: Nothing is written, as with a duplicate coding.
    duplicates: int = 0
    #: Marks on open-text questions not kept because the two copies hold different answers: one
    #: PERSON's on one question, once, and only where neither copy's stands at the end (#2236).
    questions_dropped: int = 0


def import_marks(
    db: Session, project_id: int, items: list[dict], *, remap: dict, merging: bool,
    answers: MarkedAnswers, collapsed_onto: Iterable[int] = (), merged_here: MergedHere = MergedHere(),
) -> ImportedMarks:
    """Bring a file's marks in (every import mode), after its sources, codes, coders and
    answers. ``collapsed_onto``: this project's codes a colleague's code was collapsed onto
    (J3-2b). ``merged_here``: what each code others were merged into asks of a mark (#2176).

    A mark is left out when its source or its coder did not come: an unresolved id here would
    name someone else's row. Since #2017 the file names everyone who made a mark
    (`project_portability._people_the_file_names`), so that is a file written before it, or a
    hand edit (a merge refuses the second: `merge_takes_coder`).
    """
    #: (coder, question) of every mark, here or in the file, that the answers took off.
    taken_off: set[tuple[int, Source]] = set()
    if merging:
        for code_id in sorted(set(collapsed_onto)):
            forget_code(db, project_id, code_id)
        if answers.gained:
            taken_off |= _question_marks(db, project_id, answers.gained)
            db.execute(delete(CodingMark).where(
                CodingMark.project_id == project_id,
                CodingMark.dataset_column_id.in_(sorted(answers.gained)),
            ))

    # 🔴 Not `_remap_json_id_array`: it KEEPS an id it cannot resolve, and a kept one could
    # name another code here and claim it was looked for. Built the other way round — this
    # project's code → every file code that became it — so a collapse needs all of them.
    became: dict[int, set[int]] = {}
    for old, new in remap["codes"].items():
        became.setdefault(new, set()).add(old)
    for code, asked in merged_here.asks.items():
        if asked is None:
            became.pop(code, None)
        else:
            became[code] = set(asked)

    #: What happened to each (coder, source) — once, however many of the file's marks reached it.
    outcome: dict[tuple[int, Source], str] = {}
    for item in items:
        source = None
        for kind, (fk, table) in _SOURCES.items():
            old = item.get(fk.key)
            if old is not None:
                new = remap[table].get(old)
                source = Source(kind, new) if new is not None else None
                break
        coder = remap["coders"].get(item.get("user_id"))
        moment = _file_moment(item.get("marked_at"))
        if source is None or coder is None or moment is None:
            logger.warning(
                "Coding mark %s not imported: its source, coder or date did not come",
                item.get("_original_id"),
            )
            continue
        if merging and source.type == QUESTION and _has_answer_outside(
            db, source.id, answers.in_file.get(source.id, set()), answers.non_answers
        ):
            taken_off.add((coder, source))
            continue
        listed = parse_code_ids(item.get("code_ids"))
        did = _combine(db, project_id, coder, source, moment,
                       frozenset(new for new, olds in became.items() if olds <= listed),
                       answers.non_answers, parse_treat_as_empty(item.get("non_answers")))
        key = (coder, source)
        outcome[key] = min(did, outcome.get(key, SAME), key=_SAYS_MORE.index)
    # Any mark the file holds, as before #2038: what flags the table is unchanged.
    if merging and (outcome or taken_off):
        mark_participant_scores_stale(db, project_id)
    # #2236: this project's mark goes and the file's own takes its place, or the file's is refused and this
    # project's stands. Either way the person's question is marked, and "mark it again" would be wrong.
    not_kept = taken_off - _question_marks(db, project_id, {source.id for _, source in taken_off})
    said = list(outcome.values())
    return ImportedMarks(added=said.count(NEW), updated=said.count(JOINED),
                         duplicates=said.count(SAME), questions_dropped=len(not_kept))


def _question_marks(db: Session, project_id: int, column_ids: Iterable[int]) -> set[tuple[int, Source]]:
    """Who has marked which of these questions here."""
    return {(user_id, Source(QUESTION, column_id)) for user_id, column_id in db.execute(
        select(CodingMark.user_id, CodingMark.dataset_column_id).where(
            CodingMark.project_id == project_id, CodingMark.dataset_column_id.in_(sorted(column_ids))))}


def _file_moment(raw) -> datetime | None:
    try:
        return _whole_second(datetime.fromisoformat(raw))
    except (TypeError, ValueError):
        return None


def _has_answer_outside(
    db: Session, column_id: int, rows: set[int], non_answers: list[str],
) -> bool:
    """Whether this project holds an answer to the question that the file did not."""
    return any(row_id not in rows for row_id in db.execute(
        select(DatasetValue.row_id).where(
            DatasetValue.column_id == column_id, substantive_text_clause(non_answers))
    ).scalars())


#: What `_combine` did with one mark of a file (#2038), the most first: a person's mark that two
#: of the file's marks reached is NEW if the first made it, else JOINED if either added to it.
NEW, JOINED, SAME = "new", "joined", "same"
_SAYS_MORE = (NEW, JOINED, SAME)


def _combine(
    db: Session, project_id: int, user_id: int, source: Source,
    marked_at: datetime, code_ids: frozenset[int], non_answers: list[str], then: list[str],
) -> str:
    """Add a mark, or join it to the one the same coder already has on this source. Returns
    `NEW`, `JOINED` (the mark here now says more) or `SAME` (it already said all of it; nothing
    is written). ``then``: what counted as no answer when the file's mark was made.

    The later date stands, and the lists are joined: both statements are true. 🔴 Except for a
    question that gained an answer BETWEEN them — the earlier mark's codes were not looked for
    in it, and one date cannot say so, so the later statement stands alone. An answer that
    began to count between them is one too (#2175).
    """
    fk = _SOURCES[source.type][0]
    held = db.execute(select(CodingMark.marked_at, CodingMark.code_ids, CodingMark.non_answers).where(
        fk == source.id, CodingMark.user_id == user_id)).first()
    if held is None:
        _write(db, project_id, user_id, source, marked_at, code_ids, then)
        return NEW
    here = (held[0], parse_code_ids(held[1]), parse_treat_as_empty(held[2]))
    (early, early_codes, early_then), (marked_at, code_ids, then) = sorted(
        (here, (marked_at, code_ids, then)), key=lambda m: m[0])
    if not (source.type == QUESTION and (
            taken_off_the_list(early_then, then)
            or (early != marked_at
                and _answered_between(db, source.id, early, marked_at, non_answers)))):
        code_ids = code_ids | early_codes
    if (marked_at, code_ids) == here[:2]:
        return SAME
    _write(db, project_id, user_id, source, marked_at, code_ids, then)
    return JOINED


def _answered_between(
    db: Session, column_id: int, early: datetime, late: datetime, non_answers: list[str],
) -> bool:
    return db.execute(
        select(DatasetValue.id)
        .join(DatasetRow, DatasetValue.row_id == DatasetRow.id)
        .where(and_(
            DatasetValue.column_id == column_id, substantive_text_clause(non_answers),
            answered_since_clause(early), ~answered_since_clause(late),
        )).limit(1)
    ).first() is not None
