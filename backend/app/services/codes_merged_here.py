"""A code merged into another HERE, met again in a copy of the project made before (#2176).

Merging S into T moves S's codings to T and keeps S, inactive. A colleague's older copy still holds
the two apart. Their codings of S used to land on the inactive S, where nothing counts them, while
their "fully coded" mark, and everybody's here, went on covering T: a person they had coded read
*Not applied*. So a project merge does with the file's codings what was decided here: they follow S
to T, as they do when the researcher folds a colleague's code into one of theirs.

And T means both now, so a mark in the file covers it only if it looked for everything T stands for
(`coding_marks.apply_code_merge`'s rule, asked of a list made elsewhere).

⚠️ Where a code went is in the merge's audit entry and nowhere else. A project file carries no audit
trail, so a merge made before the project was imported here is not known, nor is one that DELETED
its source: that code is new again in an older copy, and the merge page asks about it.
"""
from __future__ import annotations

import json
from dataclasses import dataclass, field

from sqlalchemy import select
from sqlalchemy.orm import Session

from ..models.audit import AuditEntry
from ..models.code import Code
from .audit import rarely_in


@dataclass(frozen=True)
class MergedHere:
    #: The file's codes whose codings go to the code that stands for them here.
    followed: frozenset[int] = frozenset()
    #: A code here that others were merged into → the file's codes one mark must ALL list to cover
    #: it, or None: no mark in this file can.
    asks: dict[int, frozenset[int] | None] = field(default_factory=dict)


def survivors(db: Session, project_id: int) -> dict[int, int]:
    """Each code here that was merged away and kept → the code in use that stands for it now.

    Left out: a code retired by hand, one brought back since its merge (a code of its own again,
    whatever was done to it later), and one whose survivor is itself retired or gone.
    """
    active = dict(db.execute(select(Code.id, Code.is_active).where(Code.project_id == project_id)).all())
    if all(active.values()):
        return {}
    into: dict[int, int] = {}
    for action, entity_id, raw in db.execute(
        select(AuditEntry.action, AuditEntry.entity_id, AuditEntry.details)
        .where(rarely_in(project_id), AuditEntry.entity_type == "code",
               AuditEntry.action.in_(("merged", "updated")))
        .order_by(AuditEntry.id)
    ):
        try:
            details = json.loads(raw or "{}")
        except (TypeError, ValueError):
            continue
        if not isinstance(details, dict):
            continue
        if action == "merged":
            # A source the merge DELETED left its number to the next code made, before migration
            # `c3a7e1f9b5d8`: whatever holds it now was merged into nothing.
            if details.get("source_action") != "deleted":
                into[details.get("source_code_id")] = entity_id
        elif details.get("is_active"):
            into.pop(entity_id, None)
    out = {}
    for code in (c for c, used in active.items() if not used):
        seen, now = {code}, into.get(code)
        while now not in seen and active.get(now) is False:
            seen.add(now)
            now = into.get(now)
        if active.get(now):
            out[code] = now
    return out


def follow(
    db: Session, project_id: int, file_codes: list[dict], code_ids: dict[int, int],
) -> MergedHere:
    """Send the file's codes that were merged away here on to what stands for them.

    ``code_ids``, the import's file code → code here, is CHANGED: every coding is read through it.
    """
    into = survivors(db, project_id)
    if not into:
        return MergedHere()
    landed: dict[int, list[dict]] = {}
    for item in file_codes:
        here = code_ids.get(item.get("_original_id"))
        if here is not None:
            landed.setdefault(here, []).append(item)

    stands_for: dict[int, list[int]] = {}
    for gone, survivor in into.items():
        stands_for.setdefault(survivor, [survivor]).append(gone)
    asks: dict[int, frozenset[int] | None] = {}
    for survivor, codes in stands_for.items():
        # The file does not have one of them: it was made here after that copy was, so nobody
        # there looked for it. One the file holds inactive was settled there too, and a mark
        # lists no inactive code.
        known = all(code in landed for code in codes)
        listed = frozenset(
            item["_original_id"] for code in codes for item in landed.get(code, ())
            if item.get("is_active", True))
        asks[survivor] = listed if known and listed else None

    followed = {item["_original_id"]: into[gone] for gone in into for item in landed.get(gone, ())}
    code_ids.update(followed)
    return MergedHere(frozenset(followed), asks)
