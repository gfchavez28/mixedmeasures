"""Which passages one split made (#2086).

A split hides its turn, or its several turns, and points each at the FIRST part only
(`Segment.split_into_id`). The other parts point at nothing, so every reader that needs them
has to find them, and this is the ONE place that does: Rejoin and Ctrl+Z
(`segment_operations.unsplit_segment`), the withdrawal's walk
(`withdrawal_report._split_children`) and the speakers a joined name stands for
(`combined_speakers.history_speakers`).

**The rule.** One split inserts its parts one after another and nothing else into `segments`
in between (one transaction, one writer), so they are consecutive ids from the first one. The
run ends at the next id that is not a split part of the same source, or that is the first part
of ANOTHER split. A project file lists segments in id order, so it holds in an imported copy.

⚠️ **Never by position.** An unbroken run of shown parts is what two neighbouring turns, each
split, look like too: up to and including 1.9.0 Rejoin read them as one split, undid both, and put the first
turn's code and note on the second turn. A part that was split again or merged since is not
shown at all, and a run by position misses it.

A clip's two halves are named by the caller instead (`segment_operations.unsplit_clip`), and a
split whose parts are DELETED is known only from its audit entry (`withdrawal_history`).
"""

from __future__ import annotations

from collections.abc import Collection

from sqlalchemy.engine import Row
from sqlalchemy.orm import Session

from ..models.segment import Segment

#: A split makes at most a before, a selected and an after part (`segment_operations`).
MAX_SPLIT_PARTS = 3


def parts_by_first(db: Session, first_ids: Collection[int]) -> dict[int, list[Row]]:
    """`{first part's id: its split's parts, in order}`, each part a row with `id` and `text`.

    Hidden parts are included: one merged or split again since is still a part of this split,
    and what that means is the caller's to decide. An id in `first_ids` that is no segment is
    left out.
    """
    window = sorted({f + k for f in first_ids for k in range(MAX_SPLIT_PARTS)})
    rows = {
        r.id: r for r in db.query(
            Segment.id, Segment.text, Segment.is_split_result,
            Segment.conversation_id, Segment.document_id, Segment.observation_id,
        ).filter(Segment.id.in_(window))
    }
    firsts = {
        t for (t,) in db.query(Segment.split_into_id).filter(Segment.split_into_id.in_(window))
    }

    def source(r: Row) -> tuple:
        return r.conversation_id, r.document_id, r.observation_id

    out: dict[int, list[Row]] = {}
    for first in sorted(first_ids):
        head = rows.get(first)
        if head is None:
            continue
        parts = [head]
        for k in range(1, MAX_SPLIT_PARTS):
            r = rows.get(first + k)
            if r is None or not r.is_split_result or source(r) != source(head) or r.id in firsts:
                break
            parts.append(r)
        out[first] = parts
    return out


def first_part_id(db: Session, part_id: int) -> int | None:
    """The first part of the split that made `part_id`, or None when no split's link says so.

    The nearest first part at or below it is the only one it can belong to: a first part ends
    the run of the split before it.
    """
    nearest = (
        db.query(Segment.split_into_id)
        .filter(Segment.split_into_id.in_(range(part_id - MAX_SPLIT_PARTS + 1, part_id + 1)))
        .order_by(Segment.split_into_id.desc())
        .limit(1).scalar()
    )
    if nearest is None:
        return None
    parts = parts_by_first(db, [nearest]).get(nearest, [])
    return nearest if any(p.id == part_id for p in parts) else None
