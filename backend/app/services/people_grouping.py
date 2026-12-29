"""An analysis's groups read through participants (ROADMAP row 62, sessions 3a and 3c; D410).

A variable of the participant table answers for a PERSON, so it can group the records of any
dataset linked to participants: record → participant → that person's row of the table. Every
other grouping variable is read on the analysed records themselves, as before (#827).

🔴 **Asked by a group comparison and by a saved chart or test (`metrics._groups_of_metric`), never by
the shared loader.** `grouping.load_grouping_values` has readers that this would change without
their knowing. A SAVED result read this way moves when a record is linked or unlinked, so each door
that does either calls `staleness.mark_person_grouped_metrics_stale`
(`test_participant_table_doors.py` finds the doors by what they write).

🔴 **A record with no answer is left out, and counted.** Never a group of its own, whichever of two
grouping variables it lacks: for a code, a blank means the person's material is not finished.
"""
from __future__ import annotations

from collections.abc import Iterable, Mapping
from dataclasses import dataclass, field

from sqlalchemy.orm import Session

from ..models.dataset import Dataset, DatasetColumn, DatasetRow
from .grouping import load_grouping_values
from .id_set import in_id_set
from .managed_spec import CODE_SPEC_KINDS, parse_managed_spec
from .participant_dataset import MANAGED_KIND_PARTICIPANTS


@dataclass(frozen=True)
class PeopleRead:
    """Which of a comparison's grouping variables answer for a person, and whose each record is.

    ``column_ids`` is empty for an ordinary comparison, and everything below then behaves as it
    did before participants were read at all.
    """

    column_ids: frozenset[int] = frozenset()
    person_of: Mapping[int, int] = field(default_factory=dict)
    #: A code's answer is read (its own column, or one derived from it), so a blank can mean "not
    #: finished". Not *Fully coded*'s: that one is blank only for a person with no material.
    by_code: bool = False


NOT_BY_PERSON = PeopleRead()


def read_people(
    db: Session, project_id: int, column_ids: Iterable[int | None], row_ids: Iterable[int],
) -> PeopleRead:
    """Ask, for these grouping variables over these records, which ones answer for a person.

    A participant-table variable does when a record outside the table is analysed. Inside it, only
    a code's or *Fully coded* does, whose blank is never an answer: the table's own records hold
    the rest themselves, and the researcher's own variable keeps its "(Missing)" group there.
    """
    # Here, not at the top: it reaches the rating rollup, which reads `metrics`, which asks this.
    from .code_variables import codes_behind

    wanted = [c for c in column_ids if c is not None]
    columns = (
        db.query(DatasetColumn)
        .join(Dataset, DatasetColumn.dataset_id == Dataset.id)
        .filter(
            DatasetColumn.id.in_(wanted),
            Dataset.project_id == project_id,
            Dataset.managed_kind == MANAGED_KIND_PARTICIPANTS,
        )
        .all()
    ) if wanted else []
    if not columns:
        return NOT_BY_PERSON
    # The ids alone: joined to the project, a long list is planned from the project (#1021).
    records = db.query(DatasetRow.id, DatasetRow.participant_id, DatasetRow.dataset_id).filter(
        in_id_set(DatasetRow.id, row_ids)).all()
    table_id = columns[0].dataset_id          # one participant table per project
    outside = any(dataset_id != table_id for _, _, dataset_id in records)
    coded = {c.id for c in columns if codes_behind(db, project_id, [c])}
    never_a_group = coded | {
        c.id for c in columns
        if (parse_managed_spec(c.managed_spec) or {}).get("kind") in CODE_SPEC_KINDS}
    return PeopleRead(
        column_ids=frozenset(c.id for c in columns) if outside else frozenset(never_a_group),
        person_of={row: person for row, person, _ in records if person is not None},
        by_code=bool(coded),
    )


def load_values_by_person(
    db: Session, column_id: int, people: PeopleRead, project_id: int | None,
) -> dict[int, str]:
    """``{record: answer}`` for a variable that answers for a person.

    The table's answers come from the shared loader, so what counts as missing and which label an
    answer goes by are decided where they always are (#384, #1332).
    """
    own = load_grouping_values(db, column_id, None, project_id=project_id)
    owner = dict(
        db.query(DatasetRow.id, DatasetRow.participant_id)
        .join(DatasetColumn, DatasetColumn.dataset_id == DatasetRow.dataset_id)
        .filter(DatasetColumn.id == column_id, DatasetRow.participant_id.isnot(None))
        .all()
    )
    answer_of = {owner[row]: answer for row, answer in own.items() if row in owner}
    by_person = {
        row: answer_of[person] for row, person in people.person_of.items() if person in answer_of
    }
    return {**by_person, **own}


def values_by_record(
    db: Session, column_id: int, row_ids: Iterable[int], people: PeopleRead,
    project_id: int | None,
) -> dict[int, str]:
    """``{record: answer}`` for one grouping variable over these records: the participant's answer
    where the variable answers for a person, the record's own everywhere else."""
    rows = list(row_ids)
    if column_id not in people.column_ids:
        return load_grouping_values(db, column_id, rows, project_id=project_id)
    by_person = load_values_by_person(db, column_id, people, project_id)
    return {r: by_person[r] for r in rows if r in by_person}


def counted_twice(
    records_of: Mapping[int, Iterable[int]], compared: Mapping[int, str], people: PeopleRead,
) -> frozenset[int]:
    """The variables that would count one person more than once.

    🔴 A variable GROUP can span two surveys of the same people, and each survey's record then
    joins its person's group: 20 people tested as 40 (p .077 became .0097). One record per person
    per dataset is the database's rule, so a variable of one dataset cannot do it, and a group over
    surveys of different people is fine.
    """
    if not people.column_ids:
        return frozenset()
    repeated = set()
    for variable, records in records_of.items():
        persons = [people.person_of[r] for r in records if r in compared and r in people.person_of]
        if len(set(persons)) < len(persons):
            repeated.add(variable)
    return frozenset(repeated)


def records_left_out(
    row_ids: Iterable[int], group_of: Mapping[int, str], people: PeopleRead, names: list[str],
) -> dict | None:
    """How many of the analysed records are in no group, and why. ``None`` for an analysis that
    reads no one's answers through participants. A group the researcher excluded is a choice, not
    a record left out."""
    if not people.column_ids:
        return None
    rows = list(row_ids)
    out = [r for r in rows if not group_of.get(r)]
    not_linked = sum(r not in people.person_of for r in out)
    return {
        "records": len(out), "of": len(rows),
        "not_linked": not_linked, "no_value": len(out) - not_linked,
        "variables": names, "by_code": people.by_code,
    }


#: Said after the count when a code decides who is blank.
CODE_BLANK_NOTE = "A code has a value only for people whose material is all marked as fully coded."


def left_out_note(left_out: dict | None) -> str | None:
    """The files' sentence for ``records_left_out``, or ``None`` when nobody is."""
    if not left_out or not left_out["records"]:
        return None
    n, not_linked, no_value = (left_out[k] for k in ("records", "not_linked", "no_value"))
    why = []
    if not_linked:
        why.append(f"{not_linked:,} {'is' if not_linked == 1 else 'are'} not linked to a participant")
    if no_value:
        why.append(f"{no_value:,} {'has' if no_value == 1 else 'have'} no value for "
                   f"{' or '.join(left_out['variables'])}")
    note = (f"{n:,} of {left_out['of']:,} records {'is' if n == 1 else 'are'} in no group and left "
            f"out: {', and '.join(why)}.")
    return f"{note} {CODE_BLANK_NOTE}" if no_value and left_out["by_code"] else note
