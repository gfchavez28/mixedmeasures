"""A linked variable that joins a variable group without the variables it is linked with (#2129).

A link (`DatasetColumn.equivalence_group_id`) outlives its variable group: deleting the group
keeps it, because results read it (`metrics._resolve_grouping_siblings`, the pairing of items).
So a variable in no group may still be linked, and *Variable Groups* offers it again.

Variables that join together keep their link and become one row. One that joins ALONE has to
leave the partners that stay behind: a row draws every variable of its link, so the partner
would be shown inside a group it is not a member of, and again in *Unassigned* — two draggables
of one id (#334) — and could later join another group, one link across two groups.
"""

from sqlalchemy.orm import Session

from ..models.analysis_domain import AnalysisDomainMember
from ..models.dataset import DatasetColumn
from ..models.equivalence_group import EquivalenceGroup
from .staleness import grouping_sets, mark_pairing_stale


def links_held_only_by(db: Session, cols: list[DatasetColumn]) -> set[int]:
    """The links of `cols` that hold no variable but these: re-pairing them parts nobody.

    A link of ONE variable is one of them. *Add…* made one for every variable until #2146, so
    older projects are full of links that link nothing.
    """
    link_ids = {c.equivalence_group_id for c in cols if c.equivalence_group_id is not None}
    if not link_ids:
        return set()
    own_ids = {c.id for c in cols}
    held_with_others = {
        link_id for col_id, link_id in
        db.query(DatasetColumn.id, DatasetColumn.equivalence_group_id)
        .filter(DatasetColumn.equivalence_group_id.in_(link_ids))
        .all()
        if col_id not in own_ids
    }
    return link_ids - held_with_others


def part_from_partners_left_behind(
    db: Session, project_id: int, joining_ids: list[int],
) -> list[int]:
    """Before `joining_ids` become members of ONE group: part each from the linked variables
    that are in no group and are not joining with it. Returns the variables that were parted.

    Those that stay keep the link they had. A link with any variable already in a group is left
    alone: that is a row on the page, and re-pairing it is `move_members`' business.
    """
    joining = set(joining_ids)
    if not joining:
        return []
    link_ids = {
        row[0] for row in
        db.query(DatasetColumn.equivalence_group_id)
        .filter(
            DatasetColumn.id.in_(joining),
            DatasetColumn.equivalence_group_id.isnot(None),
        )
        .all()
    }
    if not link_ids:
        return []

    linked: dict[int, list[DatasetColumn]] = {}
    for col in (
        db.query(DatasetColumn)
        .filter(DatasetColumn.equivalence_group_id.in_(link_ids))
        .order_by(DatasetColumn.id)
        .all()
    ):
        linked.setdefault(col.equivalence_group_id, []).append(col)
    grouped = {
        row[0] for row in
        db.query(AnalysisDomainMember.member_id)
        .filter(
            AnalysisDomainMember.member_type == "column",
            AnalysisDomainMember.member_id.in_([c.id for cols in linked.values() for c in cols]),
        )
        .all()
    }

    to_part = [
        (link_id, [c for c in cols if c.id in joining])
        for link_id, cols in linked.items()
        if any(c.id not in joining for c in cols) and not any(c.id in grouped for c in cols)
    ]
    if not to_part:
        return []

    before = grouping_sets(db, project_id)
    touched: list[int] = []
    parted: list[int] = []
    for link_id, coming in to_part:
        own_link = None
        if len(coming) > 1:  # two of a link of three: they stay linked with each other
            own_link = EquivalenceGroup(
                project_id=project_id,
                label=coming[0].equivalence_group.label,
                origin="human",
            )
            db.add(own_link)
            db.flush()
        for col in coming:
            col.equivalence_group = own_link
        touched.extend(c.id for c in linked[link_id])
        parted.extend(c.id for c in coming)
    db.flush()
    mark_pairing_stale(db, project_id, touched, before)
    return parted
