"""#2036 — whether a result was worked out from a participant table known to be out of date.

The participant table's tool columns (rating scores, and since ROADMAP row 62 the code variables)
are written only by its refresh, which can take a minute on a large project, so nothing reads them
fresh: a comparison, a correlation, a chart or a cross-tab reads the cells as the last refresh left
them. Coding one more passage marks the table (`Dataset.managed_stale`), and until #2036 only the
Data view said so. Every result that can read the table now carries
`participant_table_out_of_date`, asked here, so the page says it beside the result.

🔴 **A positive signal only, like the flag it reads.** `False` never means "up to date": the flag
is set by the doors that can be enumerated (`code-variables.md` §6), and its absence is no claim.

🔴 **Asked of what the result READ, never of the project.** A comparison of two survey questions
grouped by *Region* reads nothing of the table and says nothing, however out of date it is. The
caller passes every column the result was worked out from — the variables, the grouping columns —
and the variable groups, whose member columns count.

🔴 **Only what a refresh rewrites counts:** the tool's own columns (a `managed_spec`), and a
variable derived or computed from one, to any depth — the walk blind mode takes
(`participant_scores.withheld_rating_column_ids`). The researcher's own variable in the table
(*Role*, typed) is not out of date because a passage was coded, and a line beside a result that
cannot have moved teaches people to ignore it (#1149).
"""

from __future__ import annotations

from typing import Iterable

from sqlalchemy import select
from sqlalchemy.orm import Session

from ..models.analysis_domain import AnalysisDomainMember
from ..models.dataset import Dataset, DatasetColumn
from .managed_spec import parse_managed_spec
from .participant_scores import column_sources


def reads_out_of_date_table(
    db: Session,
    project_id: int,
    *,
    column_ids: Iterable[int | None] = (),
    domain_ids: Iterable[int | None] = (),
) -> bool:
    """Whether any of these columns, or any member of these variable groups, is one a refresh of
    this project's participant table would rewrite, while the table is marked out of date.
    ``None`` ids are skipped, so a caller can pass an optional grouping column as it holds it.

    One indexed read when nothing is out of date (`uq_datasets_project_managed_kind`: a project
    has at most one table); the table's columns, never its rows, only when it is marked.
    """
    table_id = db.execute(
        select(Dataset.id).where(
            Dataset.project_id == project_id,
            Dataset.managed_kind.isnot(None),
            Dataset.managed_stale == True,  # noqa: E712 — a nullable column
        )
    ).scalar()
    if table_id is None:
        return False
    ids = {int(c) for c in column_ids if c is not None}
    groups = sorted({int(d) for d in domain_ids if d is not None})
    if groups:
        ids.update(db.execute(
            select(AnalysisDomainMember.member_id).where(
                AnalysisDomainMember.domain_id.in_(groups),
                AnalysisDomainMember.member_type == "column",
            )
        ).scalars())
    if not ids:
        return False
    return bool(ids & refreshed_columns(db, table_id))


def refreshed_columns(db: Session, table_id: int) -> frozenset[int]:
    """The participant table's columns a refresh rewrites: its tool columns, and every column
    derived or computed from one, to any depth."""
    columns = db.execute(
        select(DatasetColumn.id, DatasetColumn.managed_spec,
               DatasetColumn.depends_on_column_ids, DatasetColumn.derived_from_column_id)
        .where(DatasetColumn.dataset_id == table_id)
    ).all()
    found = {cid for cid, spec, _, _ in columns if parse_managed_spec(spec)}
    grew = bool(found)
    while grew:
        grew = False
        for cid, _, deps_json, derived_from in columns:
            if cid not in found and column_sources(deps_json, derived_from) & found:
                found.add(cid)
                grew = True
    return frozenset(found)
