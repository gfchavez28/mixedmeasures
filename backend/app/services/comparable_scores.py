"""Which scores a grouping variable can compare, before any is chosen (ROADMAP row 62, session 4).

The comparison page's chooser: for every dataset holding a score, the groups its records fall in
and, where there is nothing to compare, why. It runs no test and reads no score, so nothing here
is a result a researcher could pick from (#1607).

The groups come from `comparisons._decide_groups`, which the comparison itself asks. They are over
all of a dataset's records: one score may have blanks of its own, and the comparison then says its
own numbers.
"""
from __future__ import annotations

from collections import Counter
from collections.abc import Iterable
from dataclasses import dataclass, field

from sqlalchemy import select
from sqlalchemy.orm import Session

from ..models.dataset import SCALE_SCORE_ELIGIBLE_TYPES, Dataset, DatasetColumn, DatasetRow
from .code_variables import codes_behind
from .comparisons import _decide_groups
from .grouping import order_value_labels
from .managed_spec import parse_managed_spec
from .participant_dataset import MANAGED_KIND_PARTICIPANTS
from .testable_groups import MIN_VALUES_PER_GROUP_PARAMETRIC, split_testable

#: The variable answers for the records of another dataset alone.
OTHER_DATASET = "other_dataset"
#: The variable answers for people, and no record here belongs to one.
NOT_LINKED = "not_linked"
#: Records are linked, and none of their people has an answer.
NO_ANSWER = "no_answer"
#: Everybody with an answer gave the same one.
ONE_GROUP = "one_group"
REASONS = (OTHER_DATASET, NOT_LINKED, NO_ANSWER, ONE_GROUP)

#: A variable can have thousands of answers; the chooser names a few and counts the rest.
GROUPS_NAMED = 4


@dataclass(frozen=True)
class ComparableDataset:
    dataset_id: int
    #: Its scores, in the dataset's order.
    score_ids: list[int]
    #: Why none of them can be compared, or None.
    reason: str | None
    #: (name, records), at most `GROUPS_NAMED`, in the app's order.
    groups: list[tuple[str, int]] = field(default_factory=list)
    group_count: int = 0
    #: With fewer than two groups big enough for a t-test: the ones holding a single record.
    single: list[str] = field(default_factory=list)


def comparable_datasets(
    db: Session, project_id: int, grouping_column_id: int, grouping_column_id_2: int | None,
    withheld: Iterable[int] = (),
) -> list[ComparableDataset] | None:
    """Every dataset with a score, or None when the variable is not this project's."""
    grouping = [g for g in (grouping_column_id, grouping_column_id_2) if g is not None]
    home = dict(db.execute(
        select(DatasetColumn.id, DatasetColumn.dataset_id)
        .join(Dataset, DatasetColumn.dataset_id == Dataset.id)
        .where(DatasetColumn.id.in_(grouping), Dataset.project_id == project_id)
    ).all())
    if len(home) < len(set(grouping)):
        return None
    table_id = db.execute(select(Dataset.id).where(
        Dataset.project_id == project_id, Dataset.managed_kind == MANAGED_KIND_PARTICIPANTS,
    )).scalar()
    left_out = {*grouping, *withheld}
    # A code's own rating exists only for the people it was applied to, so grouped by that code it
    # has one group at most (`codes_behind` leaves the code itself out of a comparison of codes).
    behind = codes_behind(
        db, project_id, db.query(DatasetColumn).filter(DatasetColumn.id.in_(home)).all())
    scores: dict[int, list[int]] = {}
    for dataset_id, column_id, spec in db.execute(
        select(DatasetColumn.dataset_id, DatasetColumn.id, DatasetColumn.managed_spec)
        .join(Dataset, DatasetColumn.dataset_id == Dataset.id)
        .where(Dataset.project_id == project_id,
               DatasetColumn.column_type.in_(SCALE_SCORE_ELIGIBLE_TYPES))
        .order_by(Dataset.id, DatasetColumn.display_order, DatasetColumn.id)
    ):
        if column_id not in left_out and (parse_managed_spec(spec) or {}).get("code_id") not in behind:
            scores.setdefault(dataset_id, []).append(column_id)
    return [
        _read(db, project_id, dataset_id, ids, grouping)
        # The participant table's own variables answer for every dataset linked to it.
        if all(of in (dataset_id, table_id) for of in home.values())
        else ComparableDataset(dataset_id, ids, OTHER_DATASET)
        for dataset_id, ids in scores.items()
    ]


def _read(
    db: Session, project_id: int, dataset_id: int, score_ids: list[int], grouping: list[int],
) -> ComparableDataset:
    rows = set(db.execute(
        select(DatasetRow.id).where(DatasetRow.dataset_id == dataset_id)).scalars())
    decided = _decide_groups(
        db, project_id, rows, grouping[0], grouping[1] if len(grouping) > 1 else None, None)
    sizes = Counter(g for g in decided.group_of.values() if g)
    names = order_value_labels(sizes)
    out = decided.left_out
    if not names:
        unlinked = out is not None and out["records"] == out["not_linked"]
        return ComparableDataset(dataset_id, score_ids, NOT_LINKED if unlinked else NO_ANSWER)
    testable, single = split_testable(
        {g: range(n) for g, n in sizes.items()}, names, MIN_VALUES_PER_GROUP_PARAMETRIC)
    return ComparableDataset(
        dataset_id, score_ids, ONE_GROUP if len(names) == 1 else None,
        groups=[(g, sizes[g]) for g in names[:GROUPS_NAMED]], group_count=len(names),
        single=single if len(names) > 1 and len(testable) < 2 else [],
    )
