"""Memos about a PERSON — `Memo.entity_type == "participant"` (ROADMAP row 63, D421).

A participant memo is the researcher's writing about one named person, which makes it unlike a
memo on a conversation or a code in two ways, and both rules live here:

- **What happens to it when the person goes.** The two acts already differ, and the memo follows
  them (D421, 2026-12-22): a WITHDRAWAL removes the person's data, so it removes the memo and every
  copy of its words (`remove_memos_about`); a plain DELETE of the record keeps their data, so it
  keeps the memo, moved to the project's own (`keep_memos_of_deleted_person`).
- **Its words never enter the audit trail** (`logged_details`). An entry outlives the memo, so a
  withdrawal could not then remove what it promises to. The rule began here and is every memo's
  since #2094: the Excel *Audit Trail* sheet printed a memo that had been deleted for good.

⚠️ `Memo.entity_id` has no foreign key (`models/memo.py`): nothing in the database removes or
re-points these rows. A new door that deletes a participant calls one of the two functions above —
`test_participant_memos.py` finds the doors by what they delete.
"""

from __future__ import annotations

import json
from dataclasses import dataclass

from sqlalchemy.orm import Session

from ..models.audit import AuditEntry
from ..models.memo import PARTICIPANT_MEMO, Memo
from ..models.participant import Participant
from ..models.scratchpad import ScratchpadEntry
from .audit import without_words
from .canvas_embed_scrub import count_memo_embeds, scrub_memo_embeds

#: The audit log's own word for a memo (its vocabulary, not `MEMO_ENTITY_TYPES`).
_AUDIT_MEMO = "memo"


def person_label(participant: Participant) -> str:
    """What the Participants page calls them: the display name, else the ID."""
    return participant.display_name or participant.identifier


def subject_names(db: Session, memos: list[Memo]) -> dict[int, str]:
    """Participant id → what to call them, for the participant memos among ``memos``.

    One read for a whole list: every reader that names a memo's subject (the memos list, search,
    the Excel sheet) asks here, so none falls back to "Participant 24".
    """
    ids = {m.entity_id for m in memos if m.entity_type == PARTICIPANT_MEMO}
    if not ids:
        return {}
    return {
        pid: display_name or identifier
        for pid, display_name, identifier in db.query(
            Participant.id, Participant.display_name, Participant.identifier,
        ).filter(Participant.id.in_(sorted(ids)))
    }


def logged_details(memo: Memo, details: dict) -> dict:
    """``details`` for an audit entry about ``memo``, whatever it is about: what it is about, and
    never its words (#2094; until then only a participant memo's were left out)."""
    return without_words({**details, "entity_type": memo.entity_type, "entity_id": memo.entity_id},
                         ("title", "content"))


def memos_about(db: Session, project_id: int, participant_id: int) -> list[Memo]:
    """Every memo about them, archived ones included."""
    return (
        db.query(Memo)
        .filter(Memo.project_id == project_id, Memo.entity_type == PARTICIPANT_MEMO,
                Memo.entity_id == participant_id)
        .order_by(Memo.id)
        .all()
    )


def _deleted_memo_ids_about(db: Session, project_id: int, participant_id: int) -> set[int]:
    """Ids of memos about them that were deleted for good — a canvas copy outlives its memo.

    Read from the audit trail, where a participant memo's `created` entry names its person.
    SQLite gives a freed memo id to the next memo, so an id is theirs only when their memo was the
    LAST to hold it: created about them, deleted once, nothing logged for that id since, and no
    memo holding it now. Anything else could be another memo's copy, and is left.
    """
    about: set[int] = set()
    ended: set[int] = set()
    entries = (
        db.query(AuditEntry.entity_id, AuditEntry.action, AuditEntry.details)
        .filter(AuditEntry.project_id == project_id, AuditEntry.entity_type == _AUDIT_MEMO,
                AuditEntry.action.in_(("created", "deleted")))
        .order_by(AuditEntry.id)
    )
    for memo_id, action, details in entries:
        if action == "created":
            ended.discard(memo_id)
            about.discard(memo_id)
            made = json.loads(details) if details else {}
            if (made.get("entity_type"), made.get("entity_id")) == (PARTICIPANT_MEMO, participant_id):
                about.add(memo_id)
        elif memo_id in ended:
            about.discard(memo_id)  # a second end: someone else held the id in between
        else:
            ended.add(memo_id)
    gone = about & ended
    if gone:
        gone -= {i for (i,) in db.query(Memo.id).filter(Memo.id.in_(sorted(gone)))}
    return gone


@dataclass
class MemosAbout:
    """What the withdrawal report counts before the act."""

    memos: int = 0
    canvas_copies: int = 0


def count_memos_about(db: Session, project_id: int, participant_id: int, *, copies) -> MemosAbout:
    """The report's count, over the same memos and the same walk the act removes with."""
    live = memos_about(db, project_id, participant_id)
    ids = {m.id for m in live} | _deleted_memo_ids_about(db, project_id, participant_id)
    return MemosAbout(len(live), count_memo_embeds(ids, copies=copies) if ids else 0)


def remove_memos_about(
    db: Session, project_id: int, participant_id: int, *, replacement_text: str, copies,
) -> tuple[list[str], int, int]:
    """A WITHDRAWAL's: delete every memo about them and every copy of its words (D421).

    Returns (the removed memos' uuids for the tombstones, memos deleted, canvas copies cleared).
    The copies are its embeds in canvas sections and snapshots, its inbox items, and the jotting it
    was converted from (kept after a conversion until #2183; one is left only where the start could
    not remove it, `kept_names.settle`). ``copies`` is the
    withdrawal's one read of the canvas (#1676 D363). Flushes, does not commit; the canvas scrub
    raises on a copy it cannot read, as its siblings do.
    """
    live = memos_about(db, project_id, participant_id)
    ids = {m.id for m in live} | _deleted_memo_ids_about(db, project_id, participant_id)
    if not ids:
        return [], 0, 0
    scrubbed = scrub_memo_embeds(
        db, project_id, ids, replacement_text=replacement_text, copies=copies)
    for memo in live:
        # A freed memo id is reissued, so an older jotting can point at this id too: the one this
        # memo came from was converted when the memo was made, never before it. ⚠️ Compared in
        # Python: `func.now()` stores no fraction and a bound datetime has one, so in SQL a jotting
        # converted in the memo's own second reads as earlier.
        for entry in db.query(ScratchpadEntry).filter(
            ScratchpadEntry.project_id == project_id,
            ScratchpadEntry.resolved_into_type == "memo",
            ScratchpadEntry.resolved_into_id == memo.id,
        ):
            if entry.updated_at >= memo.created_at:
                db.delete(entry)
    uuids = [m.uuid for m in live if m.uuid]
    for memo in live:
        db.delete(memo)
    db.flush()
    return uuids, len(live), scrubbed


def keep_memos_of_deleted_person(db: Session, participant: Participant) -> int:
    """A plain DELETE's: move every memo about them to the project's own memos (D421).

    The memo loses its subject with the record, so its first line says who it was about; the
    memos lists show a memo's text and never its title. Flushes, so the rows have moved before the
    participant they named goes. Returns how many moved.
    """
    moved = memos_about(db, participant.project_id, participant.id)
    for memo in moved:
        memo.content = f"About {person_label(participant)}\n\n{memo.content}".rstrip()
        memo.entity_type = "project"
        memo.entity_id = participant.project_id
    db.flush()
    return len(moved)
