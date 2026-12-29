"""Codes as participant variables (ROADMAP row 62, D401–D409): every rule about them.

For each code a researcher chooses, the participant table gets a variable saying whether it
was **Applied** to the person's material or **Not applied**, beside one called **Fully
coded**. They are ordinary yes/no `DatasetColumn`s, so charts, comparisons and exports read
them; the tool writes them, as it writes the rating scores, at the same refresh.

## A person is blank until their material is finished — for every code

🔴 **Including the codes already found** (D402). Writing *Applied* as soon as a code turns up,
and *Not applied* only for finished people, reads a true 30% as 43% when half the people are
unfinished and 64% when four fifths are (simulated 2026-12-15; the same result is proved for
"any of these" outcomes by Pham et al. 2021). It will look tempting, because it seems to
throw findings away. *Fully coded* says why a person is blank.

A person's **material** is what the codes could have been applied to: each conversation they
speak in (not as its interviewer), each document linked to them, and their answer to each
open-text question the researcher ticked (D406). An observation links to no participant.

**Finished**, for one code: every piece of that material is covered by a "fully coded" mark
(`coding_marks.py` decides what a mark covers). Decided per code, because a code made after
the marks was looked for by nobody: its column is blank while the others stay filled.

⚠️ *Fully coded* waits only for the chosen codes somebody can still look for (#2174). One merged
into another, or retired, is in no list a mark makes from then on; its variable stays, blank or
as its last marks left it, until the researcher unticks it.

⚠️ **A person with no material is blank everywhere, *Fully coded* too.** "Nothing to look in"
is neither *Yes* nor *No*.

⚠️ **A code that stands only on a turn joined with somebody else's is blank for each of them**
(#2164): the turn is nobody's, so *Applied* is not known and *Not applied* could be false of
either. *Fully coded* is then *No*, as for every blank.

## Whose coding (D405)

*The team's decision* — agreed where two or more people coded a passage, else the one coder's,
exactly as the scores read it, in the same scan — or *one chosen coder's*, their codings and
their marks alone. Under the team's, a source is finished when at least ONE person marked it.
Never a machine's coding or mark, nor an archived coder's.

⚠️ A chosen coder who is gone (they did not come with a project file) leaves every cell blank.
Falling back to the team would change what the variable means without saying so.

## Blind (D409)

The refresh records whose codings AND marks the cells hold (`Dataset.managed_coder_ids`), and
`participant_scores.withheld_rating_column_ids` asks it. Every door that keeps a blind reader
from the scores keeps them from these. `Progress` is colleagues' progress, so nothing sends it
without asking first.

## The headings and the stored values

`{code} (code)`, the words *Applied / Not applied* (the developer's, 2026-12-15 — never
"used"). The answer is stored as its label with its number beside it, 1 and 0.
"""
from __future__ import annotations

import json
from collections import Counter
from dataclasses import dataclass, field, replace
from typing import Iterable, Iterator

from sqlalchemy import delete, exists, func, select
from sqlalchemy.orm import Session

from ..models.code import Code
from ..models.conversation import Conversation
from ..models.dataset import (
    TEXT_CODEABLE_TYPES, ColumnType, Dataset, DatasetColumn, DatasetRow, DatasetValue,
)
from ..models.document import Document
from ..models.participant import Participant
from ..models.segment import Segment
from ..models.speaker import Speaker
from ..routers.helpers import visible_segment_filter
from . import coding_marks as marks
from . import participant_scores
from .coding_layers import build_effective_code_map
from .coding_marks import CONVERSATION, DOCUMENT, QUESTION, Source, StandingMark
from .column_cleanup import delete_column_references, plan_column_removal
from .combined_speakers import people_joined_in
from .magnitude_rollup import CodeScope, MagnitudeRollup
from .managed_spec import (
    CODE_SPEC_KINDS, MANAGED_SPEC_KIND_CODE_APPLIED, MANAGED_SPEC_KIND_FULLY_CODED,
    build_managed_spec, code_column_heading, parse_managed_spec,
)
from .participant_dataset import MANAGED_COLUMN_SOURCE, get_participant_dataset
from .participant_scores import _CellPlan, _scaled_codes, mark_participant_scores_stale
from .text_analysis import substantive_text_clause, treat_as_empty_for_project

#: The stated basis (D405), on every code column's `managed_spec`.
CODE_BASIS_TEAM = "team_decision"
CODE_BASIS_ONE_CODER = "one_coder"
CODE_BASES = frozenset({CODE_BASIS_TEAM, CODE_BASIS_ONE_CODER})

APPLIED, NOT_APPLIED = "Applied", "Not applied"
YES, NO = "Yes", "No"
FULLY_CODED_HEADING = "Fully coded"

#: #2164 — a code stands on a turn joined with somebody else's, and on nothing of this person's
#: alone: nothing says whose it is. 🔴 Stored as a cell with NO answer in it, where a person who
#: is not finished has no cell. Every reader takes both for a blank (a hand-made variable's empty
#: cell is the same), and the Data view tells them apart to say why.
ON_A_JOINED_TURN = "on_a_joined_turn"

#: kind → its (0, 1) labels.
_LABELS = {
    MANAGED_SPEC_KIND_CODE_APPLIED: (NOT_APPLIED, APPLIED),
    MANAGED_SPEC_KIND_FULLY_CODED: (NO, YES),
}


class CodeNotFound(LookupError):
    """A code that is not in this project."""


class NotChoosable(ValueError):
    """A choice that cannot become a variable. The message is shown as it stands."""


class TooManyValues(ValueError):
    """The chosen codes would take the table, or the project's file, past its limit."""


# ── The stored choices ───────────────────────────────────────────────────────


@dataclass(frozen=True)
class Settings:
    """What the code columns were asked for. The codes themselves are the columns."""
    basis: str = CODE_BASIS_TEAM
    #: Under `one_coder`, whose. None there = that coder is not on this install.
    coder_id: int | None = None
    question_ids: frozenset[int] = frozenset()

    @property
    def can_vouch(self) -> bool:
        """Is there anybody whose marks could finish a source?"""
        return self.basis == CODE_BASIS_TEAM or self.coder_id is not None


def settings_text(settings: Settings) -> str:
    if settings.basis not in CODE_BASES:
        raise ValueError(f"unknown basis {settings.basis!r}; expected one of {sorted(CODE_BASES)}")
    return json.dumps({
        "basis": settings.basis,
        "coder_id": settings.coder_id if settings.basis == CODE_BASIS_ONE_CODER else None,
        "question_ids": sorted(settings.question_ids),
    })


def _is_id(value) -> bool:
    return isinstance(value, int) and not isinstance(value, bool)


def parse_settings(raw: str | None) -> Settings | None:
    """The stored choices, or None when there are none or they cannot be read.

    🔴 Code columns with no readable settings are written BLANK, never by the default: a
    guess at which questions count would decide who is finished.
    """
    try:
        value = json.loads(raw) if raw else None
    except (TypeError, ValueError):
        return None
    if not isinstance(value, dict) or value.get("basis") not in CODE_BASES:
        return None
    coder_id, questions = value.get("coder_id"), value.get("question_ids")
    if not (coder_id is None or _is_id(coder_id)):
        return None
    if not isinstance(questions, list) or not all(_is_id(q) for q in questions):
        return None
    return Settings(value["basis"], coder_id, frozenset(questions))


def remap_settings(raw: str | None, remap: dict) -> str | None:
    """A project file's settings in this project's ids.

    A question that did not come is dropped: its answers did not come either. 🔴 A chosen
    coder who did not come becomes nobody, and the columns go blank at the next refresh —
    never the team, which is a different variable.
    """
    settings = parse_settings(raw)
    if settings is None:
        return None
    return settings_text(Settings(
        basis=settings.basis,
        coder_id=remap.get("coders", {}).get(settings.coder_id),
        question_ids=frozenset(
            new for q in settings.question_ids
            if (new := remap.get("dataset_columns", {}).get(q)) is not None
        ),
    ))


def text_questions(db: Session, project_id: int) -> dict[int, tuple[str, str]]:
    """Every open-text question of the project: id → (its name, its dataset's name)."""
    return {
        cid: (name, dataset)
        for cid, name, dataset in db.execute(
            select(DatasetColumn.id,
                   func.coalesce(DatasetColumn.column_name, DatasetColumn.column_text),
                   Dataset.name)
            .join(Dataset, DatasetColumn.dataset_id == Dataset.id)
            .where(Dataset.project_id == project_id,
                   DatasetColumn.column_type.in_(sorted(TEXT_CODEABLE_TYPES, key=lambda t: t.value)))
            .order_by(Dataset.id, DatasetColumn.sequence_order)
        )
    }


# ── Each person's material ───────────────────────────────────────────────────


def read_material(
    db: Session, project_id: int, question_ids: Iterable[int],
) -> dict[int, frozenset[Source]]:
    """Person → the sources holding something a code could have been applied to.

    One row per person and source, never per passage. It must reach exactly the passages the
    rollup routes to a person (`participant_resolution`): visible ones, an interviewer's own
    turns left out, and an answer only where there is one to read ("N/A" is none).
    """
    found: dict[int, set[Source]] = {}

    def take(kind: str, rows) -> None:
        for person, source_id in rows:
            found.setdefault(person, set()).add(Source(kind, source_id))

    visible = visible_segment_filter(from_parent=True)
    take(CONVERSATION, db.execute(
        select(Speaker.participant_id, Segment.conversation_id).distinct()
        .select_from(Segment)
        .join(Conversation, Segment.conversation_id == Conversation.id)
        .join(Speaker, Segment.speaker_id == Speaker.id)
        .where(Conversation.project_id == project_id, Speaker.participant_id.isnot(None),
               func.coalesce(Speaker.is_facilitator, 0) == 0, *visible)
    ))
    take(DOCUMENT, db.execute(
        select(Document.participant_id, Document.id)
        .where(Document.project_id == project_id, Document.participant_id.isnot(None),
               exists().where(Segment.document_id == Document.id, *visible)
               .correlate(Document))
    ))
    # One question at a time: the ids are a handful, and each read follows the question's
    # own index whatever else the project holds (`sql-id-sets.md` §6).
    non_answers = treat_as_empty_for_project(db, project_id)
    for question in sorted(set(question_ids)):
        take(QUESTION, db.execute(
            select(DatasetRow.participant_id, DatasetValue.column_id)
            .select_from(DatasetValue)
            .join(DatasetRow, DatasetValue.row_id == DatasetRow.id)
            .where(DatasetValue.column_id == question, DatasetRow.participant_id.isnot(None),
                   substantive_text_clause(non_answers))
        ))
    shared: dict[frozenset[Source], frozenset[Source]] = {}
    return {
        person: shared.setdefault(key := frozenset(sources), key)
        for person, sources in found.items()
    }


# ── Who is finished, for which codes ─────────────────────────────────────────


@dataclass(frozen=True)
class Progress:
    """How far the project is, for the chosen codes. 🔴 Colleagues' progress under the
    team's basis: never sent to a blind viewer."""
    #: Every chosen code is filled in.
    fully_coded: int = 0
    #: Some chosen codes are: the rest were added to the codebook since the marks.
    partly: int = 0
    #: None is.
    unfinished: int = 0
    #: Nothing of theirs is in scope.
    no_material: int = 0
    #: Of all these, those with a code only on a joined turn (#2164). ⚠️ Known to a refresh
    #: alone: the window's own counts read the marks, never the codings.
    on_a_joined_turn: int = 0


@dataclass(frozen=True)
class CodeReading:
    """What was read BEFORE the scan (the refresh's comment says why the order matters)."""
    project_id: int
    settings: Settings | None
    #: The code a column names → the effective code it is read as.
    effective: dict[int, int]
    #: Effective code → what one mark must list to cover it.
    needed: dict[int, frozenset[int]]
    #: The chosen effective codes a coder can still look for: what *Fully coded* and every
    #: count of who is finished wait for (`coding_marks.codes_to_look_for`).
    awaited: frozenset[int]
    question_ids: frozenset[int]
    marks: dict[Source, list[StandingMark]]
    #: What to ask the scan, or None when nobody's marks could finish anything.
    scope: CodeScope | None


@dataclass(frozen=True)
class CodeCells:
    """Everything the code columns' cells are written from."""
    settings: Settings | None
    effective: dict[int, int]
    #: As `CodeReading.awaited`.
    awaited: frozenset[int]
    #: Person with material → the effective codes their cells may state.
    filled: dict[int, frozenset[int]]
    applied: dict[int, set[int]]
    #: Person → the effective codes that stand on a turn joined with somebody else's, and on
    #: nothing of theirs alone (#2164).
    on_a_joined_turn: dict[int, frozenset[int]]
    coder_ids: frozenset[int]
    progress: Progress

    def holds(self, spec: dict, person: int) -> bool | str | None:
        """One cell: True, False, `ON_A_JOINED_TURN`, or None for no cell."""
        mine = self.filled.get(person)
        joined = self.on_a_joined_turn.get(person, frozenset())
        if spec["kind"] == MANAGED_SPEC_KIND_FULLY_CODED:
            return mine - joined >= self.awaited if self.awaited and mine is not None else None
        code = self.effective.get(spec["code_id"])
        if code in joined:
            return ON_A_JOINED_TURN
        if code is None or mine is None or code not in mine:
            return None
        return person in self.applied.get(code, ())


def _code_columns(db: Session, dataset_id: int) -> list[tuple[int, dict]]:
    """The table's code columns as (column id, spec), in the order they were added."""
    return [
        (column_id, spec)
        for column_id, raw in db.execute(
            select(DatasetColumn.id, DatasetColumn.managed_spec)
            .where(DatasetColumn.dataset_id == dataset_id,
                   DatasetColumn.source == MANAGED_COLUMN_SOURCE)
            .order_by(DatasetColumn.sequence_order)
        )
        if (spec := parse_managed_spec(raw)) is not None and spec["kind"] in CODE_SPEC_KINDS
    ]


def chosen_code_ids(db: Session, dataset: Dataset | None) -> list[int]:
    """The codes that are variables now, by the id each column names."""
    if dataset is None:
        return []
    return [s["code_id"] for _c, s in _code_columns(db, dataset.id)
            if s["kind"] == MANAGED_SPEC_KIND_CODE_APPLIED]


def column_for_code(db: Session, project_id: int, code_id: int) -> int | None:
    """The variable that already answers for this code, or None.

    A synonym's is its group's, whichever member the column names: a column counts the whole
    group's coding, so a second one for another member would hold the same answers twice. Never an
    answer about another project's code, which no column here names (`check_choice` refuses it).
    """
    dataset = get_participant_dataset(db, project_id)
    if dataset is None:
        return None
    held = {s["code_id"]: c for c, s in _code_columns(db, dataset.id)
            if s["kind"] == MANAGED_SPEC_KIND_CODE_APPLIED}
    if code_id in held:
        return held[code_id]
    groups = build_effective_code_map(db, project_id)
    group = groups.get(code_id, code_id)
    return next((c for code, c in held.items() if groups.get(code, code) == group), None)


def codes_behind(db: Session, project_id: int, columns: Iterable[DatasetColumn]) -> frozenset[int]:
    """The codes whose coding decided these columns' answers (D411, #1607).

    Grouped by one of these, such a code reads 100% against 0% by construction, so a
    comparison of codes leaves it out. Three ways a column can hold a code's answer, and only
    the first says so itself:

    - it is the code's own variable (by its `managed_spec`; a heading can be changed);
    - 🔴 it was derived or computed from one, to any depth, under any name;
    - the code is a SYNONYM: the variable counts a whole group's coding (`build_effective_code_map`).

    A rating score's column is not one of them: it holds a number only for people who have the
    code, so nothing makes its groups differ on whether they do.
    """
    columns = list(columns)
    datasets = {c.dataset_id for c in columns}
    seen: set[int] = set()
    named: set[int] = set()
    level = [(c.id, c.managed_spec, c.depends_on_column_ids, c.derived_from_column_id)
             for c in columns]
    while level:
        sources: set[int] = set()
        for column_id, raw, depends_on, derived_from in level:
            seen.add(column_id)
            spec = parse_managed_spec(raw)
            if spec and spec["kind"] == MANAGED_SPEC_KIND_CODE_APPLIED:
                named.add(spec["code_id"])
            sources |= participant_scores.column_sources(depends_on, derived_from)
        sources -= seen
        # Within the same datasets: a formula reads its own dataset only, and an import keeps an
        # id it could not resolve, which may be some other project's column.
        level = db.query(
            DatasetColumn.id, DatasetColumn.managed_spec,
            DatasetColumn.depends_on_column_ids, DatasetColumn.derived_from_column_id,
        ).filter(
            DatasetColumn.id.in_(sources), DatasetColumn.dataset_id.in_(datasets),
        ).all() if sources else []
    if not named:
        return frozenset()
    groups = build_effective_code_map(db, project_id)
    stand_for = {groups.get(code, code) for code in named}
    return frozenset(named | {code for code, group in groups.items() if group in stand_for})


def begin_reading(db: Session, dataset: Dataset) -> CodeReading | None:
    """The first half of a refresh's read, or None when the table has no code column."""
    if not _code_columns(db, dataset.id):
        return None
    return read_choices(
        db, dataset.project_id, parse_settings(dataset.managed_settings),
        chosen_code_ids(db, dataset),
    )


def read_choices(
    db: Session, project_id: int, settings: Settings | None, code_ids: Iterable[int],
) -> CodeReading:
    """The marks, and what these codes need of them."""
    groups = build_effective_code_map(db, project_id)
    effective = {code: groups.get(code, code) for code in code_ids}
    needs = marks.codes_needed(db, project_id)
    wanted = frozenset(effective.values())
    # A question deleted or retyped since it was ticked holds nothing to code.
    questions = (
        settings.question_ids & text_questions(db, project_id).keys()
        if settings is not None else frozenset()
    )
    vouched = settings is not None and settings.can_vouch
    return CodeReading(
        project_id=project_id, settings=settings, effective=effective,
        needed={code: needs.get(code, frozenset()) for code in wanted},
        awaited=wanted & marks.codes_to_look_for(db, project_id),
        question_ids=questions,
        marks=marks.marks_that_count(db, project_id, settings.coder_id) if vouched else {},
        scope=(
            CodeScope(codes=wanted, question_ids=questions, coder_id=settings.coder_id)
            if vouched else None
        ),
    )


def finish_reading(db: Session, reading: CodeReading, rollup: MagnitudeRollup) -> CodeCells:
    """The second half: who is finished, and whose work that rests on."""
    filled = people_filled(db, reading)
    settings = reading.settings
    if reading.scope is None:
        coder_ids = frozenset()
    elif settings.basis == CODE_BASIS_ONE_CODER:
        coder_ids = frozenset({settings.coder_id})
    else:
        coder_ids = rollup.coder_ids | {m.user_id for ms in reading.marks.values() for m in ms}
    # Who is not finished is blank for that, as with a code already found (D402).
    joined = {
        person: codes
        for person, stand in _on_joined_turns(db, reading.project_id, rollup).items()
        if (codes := stand & filled.get(person, stand))
    }
    return CodeCells(
        settings=settings, effective=reading.effective, awaited=reading.awaited, filled=filled,
        applied=rollup.people_by_code, on_a_joined_turn=joined, coder_ids=coder_ids,
        progress=replace(
            progress_of(db, reading, {
                person: codes - joined.get(person, frozenset()) for person, codes in filled.items()}),
            on_a_joined_turn=len(joined)),
    )


def _on_joined_turns(
    db: Session, project_id: int, rollup: MagnitudeRollup,
) -> dict[int, frozenset[int]]:
    """Person → the codes of `CodeCells.on_a_joined_turn` (#2164).

    A joined turn is nobody's, here as for a rating and on a person's page. So a code on one is
    no *Applied* for either of them, and until 2026-12-25 it was *Not applied* for both: joining
    the interviewer's question to a coded answer took the answer's code off its own speaker.
    """
    turns = rollup.nobodys_turns_by_code
    people = people_joined_in(db, project_id, {t for held in turns.values() for t in held})
    out: dict[int, set[int]] = {}
    for code, held in turns.items():
        for person in frozenset().union(*(people.get(t, ()) for t in held)):
            if person not in rollup.people_by_code.get(code, ()):
                out.setdefault(person, set()).add(code)
    return {person: frozenset(codes) for person, codes in out.items()}


def _in_scope(
    material: dict[int, frozenset[Source]], question_ids: frozenset[int],
) -> dict[int, frozenset[Source]]:
    """``material`` read over more questions than count, cut to the ones that do."""
    cut: dict[frozenset[Source], frozenset[Source]] = {}
    for sources in material.values():
        if sources not in cut:
            cut[sources] = frozenset(
                s for s in sources if s.type != QUESTION or s.id in question_ids)
    return {person: cut[sources] for person, sources in material.items() if cut[sources]}


@dataclass(frozen=True)
class Holding:
    """The sources that keep somebody from being fully coded. 🔴 Colleagues' progress."""
    #: …with every chosen code blank.
    blank: set[Source] = field(default_factory=set)
    #: …with only some of them blank.
    partly: set[Source] = field(default_factory=set)


def people_filled(
    db: Session, reading: CodeReading, material: dict[int, frozenset[Source]] | None = None,
    holding: Holding | None = None,
) -> dict[int, frozenset[int]]:
    """Person with material → the effective codes every piece of it is finished for.
    ``material``: what a caller has already read, or None to read it here. ``holding``: filled
    with what keeps anybody from being fully coded."""
    if material is None:
        material = read_material(db, reading.project_id, reading.question_ids)
    late = _answered_after(db, reading)
    nothing: frozenset[int] = frozenset()
    wanted = reading.awaited

    def finished(parts: dict[Source, frozenset[int]]) -> frozenset[int]:
        filled = frozenset.intersection(*parts.values())
        if holding is not None:
            # Asked of the person, not the source: one whose mark misses a single new code
            # leaves the rest of their row filled in, and is not why anybody is blank.
            (holding.partly if filled & wanted else holding.blank).update(
                s for s, codes in parts.items() if not codes >= wanted)
        return filled

    def covered(standing: Iterable[StandingMark]) -> frozenset[int]:
        # One mark must list all of a synonym group: two coders who each looked for half of
        # it are nobody who looked for it.
        standing = list(standing)
        return frozenset(
            code for code, need in reading.needed.items()
            if any(marks.covers(m.listed, need) for m in standing)
        )

    by_source = {source: covered(standing) for source, standing in reading.marks.items()}
    by_set: dict[frozenset[Source], frozenset[int]] = {}
    out: dict[int, frozenset[int]] = {}
    for person, sources in material.items():
        if person in late:
            out[person] = finished({
                s: covered(m for i, m in enumerate(reading.marks.get(s, ()))
                           if (s, i) not in late[person])
                for s in sources
            })
            continue
        if sources not in by_set:
            by_set[sources] = finished({s: by_source.get(s, nothing) for s in sources})
        out[person] = by_set[sources]
    return out


def _answered_after(
    db: Session, reading: CodeReading,
) -> dict[int, set[tuple[Source, int]]]:
    """Person → the marks (source, its position) made before their answer was there (D404), or
    before it counted as one (#2175)."""
    questions = {s: standing for s, standing in reading.marks.items()
                 if s.type == QUESTION and s.id in reading.question_ids}
    late: dict[int, set[tuple[Source, int]]] = {}
    newest: dict[int, object] = {}
    non_answers = treat_as_empty_for_project(db, reading.project_id) if questions else []
    for source, standing in questions.items():
        for position, mark in enumerate(standing):
            if not marks.taken_off_the_list(mark.non_answers, non_answers):
                continue
            for person in db.execute(
                select(DatasetRow.participant_id)
                .join(DatasetValue, DatasetValue.row_id == DatasetRow.id)
                .where(DatasetValue.column_id == source.id, DatasetRow.participant_id.isnot(None),
                       marks.counted_since_clause(mark.non_answers, non_answers))
            ).scalars():
                late.setdefault(person, set()).add((source, position))
        dataset_id = db.execute(
            select(DatasetColumn.dataset_id).where(DatasetColumn.id == source.id)).scalar()
        if dataset_id not in newest:
            newest[dataset_id] = db.execute(
                select(func.max(DatasetRow.created_at)).where(DatasetRow.dataset_id == dataset_id)
            ).scalar()
        for position, mark in enumerate(standing):
            if newest[dataset_id] is None or newest[dataset_id] < mark.marked_at:
                continue  # nothing was added since: the common case, without a read per record
            for person in db.execute(
                select(DatasetRow.participant_id).where(
                    DatasetRow.dataset_id == dataset_id, DatasetRow.participant_id.isnot(None),
                    marks.answered_since_clause(mark.marked_at))
            ).scalars():
                late.setdefault(person, set()).add((source, position))
    return late


def progress_of(
    db: Session, reading: CodeReading, filled: dict[int, frozenset[int]],
) -> Progress:
    wanted = reading.awaited
    people = db.execute(select(func.count(Participant.id)).where(
        Participant.project_id == reading.project_id)).scalar() or 0
    full = sum(1 for codes in filled.values() if wanted and codes >= wanted)
    none = sum(1 for codes in filled.values() if not codes & wanted)
    return Progress(
        fully_coded=full, partly=len(filled) - full - none, unfinished=none,
        no_material=max(people - len(filled), 0),
    )


# ── The columns ──────────────────────────────────────────────────────────────


@dataclass(frozen=True)
class ColumnChanges:
    added: int = 0
    removed: int = 0
    metrics_removed: int = 0


def _add_column(db: Session, dataset: Dataset, kind: str, code: Code | None, basis: str) -> None:
    last = db.execute(select(func.max(DatasetColumn.sequence_order))
                      .where(DatasetColumn.dataset_id == dataset.id)).scalar()
    order = 0 if last is None else last + 1   # 0 is a real maximum: the identifier's
    db.add(DatasetColumn(
        dataset_id=dataset.id,
        column_text=code_column_heading(code.name, kind) if code is not None else FULLY_CODED_HEADING,
        column_type=ColumnType.BINARY,
        sequence_order=order, display_order=order, source=MANAGED_COLUMN_SOURCE,
        scale_labels=json.dumps(list(_LABELS[kind])), scale_values=json.dumps([0, 1]),
        scale_points=2,
        managed_spec=build_managed_spec(kind, code.id if code is not None else None, basis),
    ))
    db.flush()


def _remove_columns(
    db: Session, project_id: int, column_ids: list[int], *, validate_domains: bool,
) -> int:
    """Delete code columns with everything that names them. Returns the metrics removed."""
    if not column_ids:
        return 0
    removed = delete_column_references(
        db, project_id, column_ids, validate_domains=validate_domains).removed_metric_ids
    for column in db.query(DatasetColumn).filter(DatasetColumn.id.in_(column_ids)):
        db.delete(column)
    db.flush()
    return len(removed)


def sync_code_columns(db: Session, dataset: Dataset, settings: Settings | None) -> ColumnChanges:
    """The refresh's reconcile: never ADDS a code — those are chosen (D406).

    A column whose code is gone is reaped, as a score's is (`sync_score_columns` says why
    `validate_domains` is False here); *Fully coded* exists exactly while a code column does;
    and every column states the basis its cells are about to be written by.
    """
    live = set(db.execute(
        select(Code.id).where(Code.project_id == dataset.project_id)).scalars())
    columns = _code_columns(db, dataset.id)
    codes = [(c, s) for c, s in columns if s["kind"] == MANAGED_SPEC_KIND_CODE_APPLIED]
    gone = [c for c, s in codes if s["code_id"] not in live]
    flags = [c for c, s in columns if s["kind"] == MANAGED_SPEC_KIND_FULLY_CODED]
    if len(gone) == len(codes):
        gone += flags
    metrics = _remove_columns(db, dataset.project_id, gone, validate_domains=False)
    basis = settings.basis if settings is not None else CODE_BASIS_TEAM
    added = 0
    if len(gone) < len(columns) and not flags:
        _add_column(db, dataset, MANAGED_SPEC_KIND_FULLY_CODED, None, basis)
        added = 1
    for column_id, spec in columns:
        if column_id not in gone and spec.get("basis") != basis:
            db.get(DatasetColumn, column_id).managed_spec = build_managed_spec(
                spec["kind"], spec.get("code_id"), basis)
    db.flush()
    return ColumnChanges(added=added, removed=len(gone), metrics_removed=metrics)


def plan_cells(db: Session, dataset_id: int, cells: CodeCells) -> Iterator[_CellPlan]:
    """One column's changes at a time, each read with no write lock held (#1073 a): the
    caller writes and commits a plan before asking for the next."""
    rows = [(person, row_id) for person, row_id in db.execute(
        select(DatasetRow.participant_id, DatasetRow.id).where(
            DatasetRow.dataset_id == dataset_id, DatasetRow.participant_id.isnot(None)))]
    for column_id, spec in _code_columns(db, dataset_id):
        held = {
            row_id: (value_id, text, number)
            for value_id, row_id, text, number in db.execute(
                select(DatasetValue.id, DatasetValue.row_id, DatasetValue.value_text,
                       DatasetValue.value_numeric).where(DatasetValue.column_id == column_id))
        }
        labels = _LABELS[spec["kind"]]
        plan = _CellPlan()
        for person, row_id in rows:
            answer, cell = cells.holds(spec, person), held.get(row_id)
            if answer is None:
                # Blank is no cell, as for a score: the importer stores none for a blank.
                if cell is not None:
                    plan.deletes.append({"b_id": cell[0]})
                continue
            # …and an empty cell says which blank it is (`ON_A_JOINED_TURN`).
            text, number = (
                (None, None) if answer is ON_A_JOINED_TURN else (labels[answer], float(answer)))
            if cell is None:
                plan.inserts.append({"row_id": row_id, "column_id": column_id,
                                     "value_text": text, "value_numeric": number})
            elif cell[1] != text or cell[2] != number:
                plan.updates.append({"b_id": cell[0], "b_text": text, "b_number": number})
        if plan.inserts or plan.updates or plan.deletes:
            plan.columns.add(column_id)
        yield plan


# ── Choosing them ────────────────────────────────────────────────────────────


def room_for_codes(db: Session, project_id: int) -> int | None:
    """How many codes can be variables here before the table, or the project's file, would
    hold more values than it may. None = no limit applies (nobody to fill in).

    ⚠️ Counted as if every cell were filled, since finishing the coding fills them.
    """
    from .dataset_import import MAX_DATASET_CELLS
    from .project_portability import MAX_PROJECT_EXPORT_VALUES, project_export_value_count

    people = db.execute(select(func.count(Participant.id)).where(
        Participant.project_id == project_id)).scalar() or 0
    if not people:
        return None
    dataset = get_participant_dataset(db, project_id)
    values = project_export_value_count(db, project_id)
    if dataset is None:
        # The table this would create: an ID and two columns per rated code.
        others = 1 + 2 * len(_scaled_codes(db, project_id))
        values += people * others
    else:
        ours = [c for c, _s in _code_columns(db, dataset.id)]
        others = (db.execute(select(func.count(DatasetColumn.id)).where(
            DatasetColumn.dataset_id == dataset.id)).scalar() or 0) - len(ours)
        if ours:
            values -= db.execute(select(func.count(DatasetValue.id)).where(
                DatasetValue.column_id.in_(ours))).scalar() or 0
    columns = min(MAX_DATASET_CELLS // people - others,
                  (MAX_PROJECT_EXPORT_VALUES - values) // people)
    return max(columns - 1, 0)   # one of them is *Fully coded*


def check_choice(
    db: Session, project_id: int, code_ids: list[int], settings: Settings,
) -> list[int]:
    """The codes to make variables, or a refusal. Reads only.

    A synonym stands for its group, so it becomes the group's own code — unless a column
    already names it, which keeps its column (and whatever charts are built on that).
    """
    codes = {c.id: c for c in db.query(Code).filter(Code.project_id == project_id)}
    missing = [c for c in code_ids if c not in codes]
    if missing:
        raise CodeNotFound(missing[0])
    already = set(chosen_code_ids(db, get_participant_dataset(db, project_id)))
    groups = build_effective_code_map(db, project_id)
    chosen: list[int] = []
    for code_id in code_ids:
        code = codes[code_id]
        if code.is_universal:
            raise NotChoosable(
                f"“{code.name}” marks passages to set aside, so it says nothing about a "
                "participant and cannot be a variable."
            )
        if not code.is_active and code_id not in already:
            raise NotChoosable(f"“{code.name}” is inactive. Reactivate it to use it as a variable.")
        wanted = code_id if code_id in already else groups.get(code_id, code_id)
        if wanted not in chosen:
            chosen.append(wanted)

    unknown = settings.question_ids - text_questions(db, project_id).keys()
    if unknown:
        raise NotChoosable("One of the open-text questions is no longer in this project.")
    # Only what ADDS a variable is refused: a table already over its limit can still shrink.
    if set(chosen) - already:
        room = room_for_codes(db, project_id)
        if room is not None and len(chosen) > room:
            raise TooManyValues(
                f"That would add more values than this project can hold. It has room for "
                f"{room:,} {'code' if room == 1 else 'codes'} as variables, and "
                f"{len(chosen):,} are chosen."
            )
    return chosen


def _clear_cells(db: Session, project_id: int, column_ids: list[int]) -> None:
    """Empty columns that are about to go, in short COMMITTED batches.

    🔴 Deleting a column takes its cells with it in one statement, and every other writer
    waits: ten codes on 225,000 people held SQLite's lock for 23 s (30 s encrypted), past the
    5 s at which a colleague's coding fails (#1033). The table is marked out of date first,
    so a stop part-way leaves blanks in a table that says so.
    """
    mark_participant_scores_stale(db, project_id)
    for column_id in column_ids:
        while batch := db.execute(
            select(DatasetValue.id).where(DatasetValue.column_id == column_id)
            .limit(participant_scores.CELL_WRITE_BATCH)
        ).scalars().all():
            db.execute(delete(DatasetValue).where(DatasetValue.id.in_(batch)))
            db.commit()


def choose(
    db: Session, dataset: Dataset, code_ids: list[int], settings: Settings,
) -> ColumnChanges:
    """Make ``code_ids`` the table's code variables. The caller commits, then refreshes.
    ⚠️ Removing one COMMITS on the way (`_clear_cells`), once nothing can refuse it.

    Cells are the refresh's alone: a new column is empty until then, and a column whose basis
    changed keeps its old cells beside its old basis (`sync_code_columns` moves them together).
    Unticking a code is the researcher's own act, so a variable group it would leave broken
    refuses it (409), as deleting any variable does.
    """
    going, coming, flag_comes = _moves(db, dataset, code_ids)
    if going:
        refusal = plan_column_removal(db, dataset.project_id, going).refusal
        if refusal is not None:
            raise refusal
        _clear_cells(db, dataset.project_id, going)
    metrics = _remove_columns(db, dataset.project_id, going, validate_domains=True)
    dataset.managed_settings = settings_text(settings)
    if flag_comes:
        _add_column(db, dataset, MANAGED_SPEC_KIND_FULLY_CODED, None, settings.basis)
    codes = {c.id: c for c in db.query(Code).filter(Code.project_id == dataset.project_id)}
    for code_id in coming:
        _add_column(db, dataset, MANAGED_SPEC_KIND_CODE_APPLIED, codes[code_id], settings.basis)
    return ColumnChanges(
        added=len(coming) + flag_comes, removed=len(going), metrics_removed=metrics)


def _moves(
    db: Session, dataset: Dataset | None, code_ids: list[int],
) -> tuple[list[int], list[int], bool]:
    """What making exactly ``code_ids`` variables would change: the columns that go, the codes
    that gain one, and whether *Fully coded* is added. `choose` does it; `preview` says it."""
    columns = _code_columns(db, dataset.id) if dataset is not None else []
    held = {s["code_id"]: c for c, s in columns if s["kind"] == MANAGED_SPEC_KIND_CODE_APPLIED}
    flags = [c for c, s in columns if s["kind"] == MANAGED_SPEC_KIND_FULLY_CODED]
    going = [c for code, c in held.items() if code not in code_ids]
    if not code_ids:
        going += flags
    return going, [c for c in code_ids if c not in held], bool(code_ids) and not flags


# ── What a choice would do, before it is made ────────────────────────────────


@dataclass(frozen=True)
class Preview:
    added: int
    #: The columns that would go.
    going: list[int]
    #: None with no code chosen.
    progress: Progress | None = None
    holding: Holding = field(default_factory=Holding)


def preview(
    db: Session, project_id: int, user_id: int, code_ids: list[int], settings: Settings,
    *, mark: Iterable[Source], unmark: Iterable[Source], about: int | None = None,
) -> Preview:
    """What `choose` and then a refresh would do, with ``user_id``'s ticks as if already made.
    Reads only, and never the codings: who is filled in depends on the marks alone, where
    what they are filled WITH needs the refresh's whole scan.

    ``about``: who is filled in for this ONE code, and what holds them back for it. Over every
    chosen code, one made after the marks says nobody is fully coded while this one has an
    answer for everybody."""
    going, coming, flag_comes = _moves(db, get_participant_dataset(db, project_id), code_ids)
    added = len(coming) + flag_comes
    if not code_ids:
        return Preview(added=added, going=going)
    reading = read_choices(db, project_id, settings, code_ids if about is None else [about])
    reading = replace(reading, marks=marks.with_ticks(
        db, project_id, user_id, reading.marks, settings.coder_id, mark=mark, unmark=unmark))
    holding = Holding()
    filled = people_filled(db, reading, holding=holding)
    return Preview(added=added, going=going, progress=progress_of(db, reading, filled),
                   holding=holding)


# ── What the setup needs to know ─────────────────────────────────────────────


@dataclass(frozen=True)
class SourceState:
    source: Source
    name: str
    #: A question's dataset.
    dataset_name: str | None
    #: How many people have material in it.
    participants: int
    #: A question only: is it ticked, and does it hold coding the viewer may know of.
    counted: bool = True
    has_coding: bool | None = None


@dataclass(frozen=True)
class State:
    settings: Settings | None
    code_ids: list[int] = field(default_factory=list)
    sources: list[SourceState] = field(default_factory=list)
    room_for: int | None = None
    #: As the marks stand NOW, not as the table was last refreshed.
    progress: Progress | None = None


def read_state(db: Session, project_id: int, *, coder_ids: Iterable[int] | None) -> State:
    """What can be chosen and what is. ``coder_ids``: whose coding may decide "this question
    already holds coding" — None = anyone's; a blind viewer's caller passes theirs alone.

    Sources nobody in the project is linked to are left out: they finish no one.
    """
    dataset = get_participant_dataset(db, project_id)
    settings = parse_settings(dataset.managed_settings) if dataset is not None else None
    code_ids = chosen_code_ids(db, dataset)
    questions = text_questions(db, project_id)
    material = read_material(db, project_id, questions)
    people: Counter[Source] = Counter(
        source for sources in material.values() for source in sources)
    names = {
        CONVERSATION: dict(db.execute(select(Conversation.id, Conversation.name)
                                      .where(Conversation.project_id == project_id)).all()),
        DOCUMENT: dict(db.execute(select(Document.id, Document.name)
                                  .where(Document.project_id == project_id)).all()),
        QUESTION: {q: name for q, (name, _dataset) in questions.items()},
    }
    ticked = settings.question_ids if settings is not None else frozenset()
    sources = []
    for kind in marks.SOURCE_TYPES:
        for source_id, name in names[kind].items():
            source = Source(kind, source_id)
            if not people[source]:
                continue
            is_question = kind == QUESTION
            sources.append(SourceState(
                source=source, name=name, participants=people[source],
                dataset_name=questions[source_id][1] if is_question else None,
                counted=source_id in ticked if is_question else True,
                has_coding=_holds_coding(db, source_id, coder_ids) if is_question else None,
            ))
    progress = None
    if code_ids:
        reading = read_choices(db, project_id, settings, code_ids)
        progress = progress_of(db, reading, people_filled(
            db, reading, _in_scope(material, reading.question_ids)))
    return State(settings=settings, code_ids=code_ids, sources=sources,
                 room_for=room_for_codes(db, project_id), progress=progress)


def _holds_coding(db: Session, question_id: int, coder_ids: Iterable[int] | None) -> bool:
    """Has a PERSON coded an answer to it? A machine's coding is not a start anybody made."""
    from ..models.code_application import CodeApplication
    from .coding_layers import coder_scope_clause, layer_scope_filter

    query = (
        select(CodeApplication.id)
        .join(DatasetValue, CodeApplication.dataset_value_id == DatasetValue.id)
        .where(DatasetValue.column_id == question_id, layer_scope_filter())
    )
    if coder_ids is not None:
        query = query.where(coder_scope_clause(list(coder_ids)))
    return db.execute(query.limit(1)).first() is not None
