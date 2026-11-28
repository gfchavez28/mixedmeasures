"""#1802 — a note restored after its turn was split or merged stays in a
withdrawal's count of notes to review, and survives the merge being undone.

#1761's restore brought such a note back on the conversation as a whole
(`segment_id = NULL`), and `withdrawal_report` counts notes by the passages
it reaches — so the confirm under-counted what the researcher must review by
hand, the failure the count exists to prevent (`backend-invariants.md` §5).
The audit's probe (before 1, after the split 1, after the restore 0):
the internal design notes.

The note now stays on its own passage. The first build moved it onto the merge's
result, and session B's fresh review showed why that is worse: a merge leaves every
note on its hidden originals and `unmerge_segment` DELETES the notes on its result,
so an ordinary undo of the merge destroyed it (`test_…_survives_the_merge_being_undone`).
"""
import asyncio
from types import SimpleNamespace

import pytest

from app.models.conversation import Conversation
from app.models.note import Note
from app.models.participant import Participant
from app.models.project import Project
from app.models.segment import Segment
from app.models.speaker import Speaker
from app.models.user import User
from app.routers.notes import update_note
from app.schemas.note import NoteUpdate
from app.services.segment_operations import merge_segments, split_segment, unmerge_segment, unsplit_segment
from app.services.withdrawal_report import build_withdrawal_report


def _notes_in_report(db, participant) -> int:
    return sum(c.notes for c in build_withdrawal_report(db, participant).conversations)


@pytest.fixture
def interview(db_session):
    """P1's two turns, an archived note on the first; a facilitator's turn after."""
    db = db_session
    p = Project(name="W", user_id=1)
    db.add(p)
    db.flush()
    part = Participant(project_id=p.id, identifier="P1")
    conv = Conversation(project_id=p.id, name="C")
    db.add_all([part, conv])
    db.flush()
    ann = Speaker(project_id=p.id, name="Ann", participant_id=part.id)
    fac = Speaker(project_id=p.id, name="Facilitator", is_facilitator=True)
    db.add_all([ann, fac])
    db.flush()
    turns = [
        Segment(conversation_id=conv.id, sequence_order=1, text="alpha beta gamma delta", word_count=4,
                speaker_id=ann.id),
        Segment(conversation_id=conv.id, sequence_order=2, text="epsilon zeta", word_count=2, speaker_id=ann.id),
        Segment(conversation_id=conv.id, sequence_order=3, text="and then?", word_count=2, speaker_id=fac.id),
    ]
    db.add_all(turns)
    db.flush()
    note = Note(conversation_id=conv.id, segment_id=turns[0].id, content="she said X about her employer",
                sequence_number=1, is_archived=True)
    db.add(note)
    db.commit()
    user = db.query(User).filter(User.id == 1).first()
    return {"db": db, "p": p, "part": part, "conv": conv, "turns": turns, "note": note, "user": user}


def _restore(s):
    s["db"].expire_all()
    return asyncio.run(update_note(s["p"].id, s["note"].id, NoteUpdate(is_archived=False),
                                   user=s["user"], db=s["db"]))


def test_a_split_turns_note_is_still_counted_after_the_restore(interview):
    s = interview
    db = s["db"]
    assert _notes_in_report(db, s["part"]) == 1, "precondition: the note is counted"
    split_segment(db, [SimpleNamespace(segment_id=s["turns"][0].id, start_offset=6, end_offset=10)],
                  "conversation", s["conv"].id, s["p"].id, 1)
    db.commit()
    db.expire_all()
    assert _notes_in_report(db, s["part"]) == 1, "the control: archived on the hidden turn, still counted"
    res = _restore(s)
    db.expire_all()
    assert _notes_in_report(db, s["part"]) == 1
    assert (res.segment_id, res.passage_hidden) == (s["turns"][0].id, "split")


@pytest.mark.parametrize("with_facilitator", [False, True], ids=["own-turns", "with-another-speaker"])
def test_a_merged_turns_note_is_still_counted_after_the_restore(interview, with_facilitator):
    """Merged with their own next turn, and with the facilitator's (a combined turn)."""
    s = interview
    db = s["db"]
    ids = [t.id for t in s["turns"][:3]] if with_facilitator else [s["turns"][0].id, s["turns"][1].id]
    merge_segments(db, ids, "conversation", s["conv"].id, s["p"].id, 1)
    db.commit()
    db.expire_all()
    assert _notes_in_report(db, s["part"]) == 1, "the control: archived on the hidden turn, still counted"
    res = _restore(s)
    db.expire_all()
    assert _notes_in_report(db, s["part"]) == 1
    assert (res.segment_id, res.passage_hidden) == (s["turns"][0].id, "merged")


def test_a_restored_note_survives_the_merge_being_undone(interview):
    """The review's blocking find against the first build: restored onto the merge's
    RESULT, the note was deleted by Unmerge (`unmerge_segment` removes the result's
    notes), an ordinary Ctrl+Z with no confirm."""
    s = interview
    db = s["db"]
    merged, _ = merge_segments(db, [s["turns"][0].id, s["turns"][1].id], "conversation", s["conv"].id, s["p"].id, 1)
    db.commit()
    _restore(s)
    unmerge_segment(db, merged.id, "conversation", s["conv"].id, s["p"].id, 1)
    db.commit()
    db.expire_all()
    note = db.get(Note, s["note"].id)
    assert note is not None, "the restored note was deleted by Unmerge"
    assert (note.is_archived, note.segment_id) == (False, s["turns"][0].id)
    assert _notes_in_report(db, s["part"]) == 1


def test_a_restored_note_is_back_in_place_when_the_split_is_undone(interview):
    s = interview
    db = s["db"]
    halves, _ = split_segment(db, [SimpleNamespace(segment_id=s["turns"][0].id, start_offset=6, end_offset=10)],
                              "conversation", s["conv"].id, s["p"].id, 1)
    db.commit()
    _restore(s)
    unsplit_segment(db, halves[0].id, "conversation", s["conv"].id, s["p"].id, 1)
    db.commit()
    db.expire_all()
    original = db.get(Segment, s["turns"][0].id)
    assert original.split_into_id is None, "precondition: the turn is shown again"
    note = db.get(Note, s["note"].id)
    assert (note.is_archived, note.segment_id) == (False, original.id)
