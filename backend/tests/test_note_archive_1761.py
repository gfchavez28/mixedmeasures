"""#1761 LP-7 — the Memos & Notes page's *Archived* toggle, and the way back.

Driven 2026-11-22 (controls round P3): a note archived in a workbench, then the
Notes pane's *Archived* pressed — it appeared with no marker and no Restore, so
it was indistinguishable from an active note. Two causes, both here:

1. `include_archived` ADDS archived notes, but no all-notes note said which it
   was, so the page could not mark one.
2. `NoteUpdate` has always DECLARED `is_archived`, and the client's
   `notesApi.restore` sends `{is_archived: false}` — but `update_note` never
   applied it, so a restore answered 200 and changed nothing. No surface called
   it, so an archived note had no way back anywhere in the app.

The schema test derives the note kinds from `AllNotesResponse` itself and checks
there are at least as many as `Note` has parents, so a fifth kind of note on the
page is held to the field without anyone listing it here (the #515 → #676 lesson:
pin the relationship, never the parent you just added).
"""
import asyncio
import typing
from types import SimpleNamespace

import pytest
from pydantic import BaseModel

from app.models.conversation import Conversation
from app.models.dataset import ColumnType, Dataset, DatasetColumn, DatasetRow, DatasetValue
from app.models.document import Document
from app.models.note import Note
from app.models.observation import Observation
from app.models.project import Project
from app.models.segment import Segment
from app.models.user import User
from app.routers.all_notes import get_all_notes
from app.routers.notes import update_note
from app.schemas.note import AllNotesResponse, NoteUpdate
from app.services.note_numbering import declared_note_parents
from app.services.segment_operations import merge_segments, split_segment


def _nested_models(model: type[BaseModel], seen: set[type[BaseModel]]) -> None:
    """Every BaseModel reachable from `model` through its fields (lists included)."""
    for field in model.model_fields.values():
        stack = [field.annotation]
        while stack:
            ann = stack.pop()
            if isinstance(ann, type) and issubclass(ann, BaseModel):
                if ann not in seen:
                    seen.add(ann)
                    _nested_models(ann, seen)
            else:
                stack.extend(typing.get_args(ann))


def _note_kinds() -> list[type[BaseModel]]:
    """The models the page renders as a NOTE: they carry a note's own content and number."""
    seen: set[type[BaseModel]] = set()
    _nested_models(AllNotesResponse, seen)
    return sorted(
        (m for m in seen if {"content", "sequence_number"} <= set(m.model_fields)),
        key=lambda m: m.__name__,
    )


def test_every_note_kind_on_the_page_says_whether_it_is_archived():
    kinds = _note_kinds()
    # POPULATION: one note kind per parent at least — a walk that found nothing
    # would pass the loop below vacuously.
    assert len(kinds) >= len(declared_note_parents()), [k.__name__ for k in kinds]
    for kind in kinds:
        field = kind.model_fields.get("is_archived")
        assert field is not None, f"{kind.__name__} has no is_archived: the page cannot mark an archived note"
        assert field.is_required(), f"{kind.__name__}.is_archived must be required, never defaulted"


@pytest.fixture
def seeded(db_session):
    """An ACTIVE and an ARCHIVED note on each of the four parents."""
    db = db_session
    p = Project(name="Archive", user_id=1)
    db.add(p)
    db.flush()
    conv = Conversation(project_id=p.id, name="C")
    doc = Document(project_id=p.id, name="D", source_filename="d.txt", source_format="txt")
    obs = Observation(project_id=p.id, name="O")
    ds = Dataset(project_id=p.id, name="DS")
    db.add_all([conv, doc, obs, ds])
    db.flush()
    col = DatasetColumn(dataset_id=ds.id, column_name="q1", column_text="Q1",
                        column_type=ColumnType.OPEN_TEXT, sequence_order=1)
    row = DatasetRow(dataset_id=ds.id, row_identifier="R1")
    db.add_all([col, row])
    db.flush()
    dv = DatasetValue(row_id=row.id, column_id=col.id, value_text="hello")
    db.add(dv)
    db.flush()
    parents = {
        "conversation": {"conversation_id": conv.id},
        "document": {"document_id": doc.id},
        "observation": {"observation_id": obs.id},
        "text": {"dataset_value_id": dv.id},
    }
    notes = {}
    for kind, parent in parents.items():
        for n, archived in enumerate((False, True), start=1):
            note = Note(content=f"{kind} {'archived' if archived else 'active'}",
                        sequence_number=n, is_archived=archived, **parent)
            db.add(note)
            db.flush()
            notes[note.content] = note.id
    db.commit()
    user = db.query(User).filter(User.id == 1).first()
    return {"db": db, "project_id": p.id, "user": user, "notes": notes}


def _notes_on_page(res: AllNotesResponse) -> dict[str, bool]:
    """content → is_archived, for every note the page would render."""
    out: dict[str, bool] = {}
    for conv in res.conversations:
        for note in conv.general_notes:
            out[note.content] = note.is_archived
        for speaker in conv.speakers:
            for note in speaker.notes:
                out[note.content] = note.is_archived
    for col in res.texts:
        for r in col.rows:
            for note in r.notes:
                out[note.content] = note.is_archived
    for group in (*res.documents, *res.observations):
        for note in group.notes:
            out[note.content] = note.is_archived
    return out


def _page(s, include_archived: bool) -> dict[str, bool]:
    res = asyncio.run(get_all_notes(s["project_id"], search=None, include_archived=include_archived,
                                    user=s["user"], db=s["db"]))
    return _notes_on_page(res)


def test_including_archived_notes_marks_each_one_on_all_four_parents(seeded):
    page = _page(seeded, include_archived=True)
    assert page == {
        "conversation active": False, "conversation archived": True,
        "document active": False, "document archived": True,
        "observation active": False, "observation archived": True,
        "text active": False, "text archived": True,
    }


def test_the_default_page_still_leaves_archived_notes_out(seeded):
    assert _page(seeded, include_archived=False) == {
        "conversation active": False, "document active": False,
        "observation active": False, "text active": False,
    }


@pytest.mark.parametrize("kind", ["conversation", "document", "observation", "text"])
def test_restore_brings_an_archived_note_back(seeded, kind):
    note_id = seeded["notes"][f"{kind} archived"]
    res = asyncio.run(update_note(seeded["project_id"], note_id, NoteUpdate(is_archived=False),
                                  user=seeded["user"], db=seeded["db"]))
    assert res.is_archived is False
    assert seeded["db"].get(Note, note_id).is_archived is False
    assert _page(seeded, include_archived=False)[f"{kind} archived"] is False


def _split_conversation_with_an_archived_note(db):
    """A turn holding an ACTIVE and an ARCHIVED note, then split (the review's repro).
    The split carries only the active note; the archived one stays on the original,
    which the split hides."""
    p = Project(name="Split", user_id=1)
    db.add(p)
    db.flush()
    conv = Conversation(project_id=p.id, name="C")
    db.add(conv)
    db.flush()
    seg = Segment(conversation_id=conv.id, sequence_order=1, text="alpha beta gamma delta", word_count=4)
    db.add(seg)
    db.flush()
    active = Note(conversation_id=conv.id, segment_id=seg.id, content="active", sequence_number=1)
    archived = Note(conversation_id=conv.id, segment_id=seg.id, content="archived", sequence_number=2,
                    is_archived=True)
    db.add_all([active, archived])
    db.commit()
    split_segment(db, [SimpleNamespace(segment_id=seg.id, start_offset=6, end_offset=10)],
                  "conversation", conv.id, p.id, 1)
    db.expire_all()
    assert db.get(Segment, seg.id).split_into_id is not None, "precondition: the original is hidden"
    assert db.get(Note, archived.id).segment_id == seg.id, "precondition: the archived note stayed on it"
    return p.id, archived.id


def test_a_note_whose_passage_was_split_stays_on_it_and_says_so(db_session):
    """#1761 moved a note whose passage was split onto the conversation as a whole;
    #1802 found that took it out of a withdrawal's count. It stays on its own passage
    (hidden until the split is undone — `test_note_restore_withdrawal_1802.py`), and
    the response says what hides it so the client can tell the researcher."""
    pid, note_id = _split_conversation_with_an_archived_note(db_session)
    original_id = db_session.get(Note, note_id).segment_id
    user = db_session.query(User).filter(User.id == 1).first()
    res = asyncio.run(update_note(pid, note_id, NoteUpdate(is_archived=False), user=user, db=db_session))
    assert res.is_archived is False
    assert (res.segment_id, res.passage_hidden) == (original_id, "split")


def test_a_note_whose_passage_was_merged_stays_on_it_and_says_so(db_session):
    """#1811 (b): the restore's MERGE arm had no test — removing it left every test
    here green. A turn holding an archived note is merged with its neighbour; the
    note stays on its turn, as every note of a merged turn does (Unmerge brings them
    back), and the response says so."""
    db = db_session
    p = Project(name="Merge", user_id=1)
    db.add(p)
    db.flush()
    conv = Conversation(project_id=p.id, name="C")
    db.add(conv)
    db.flush()
    first = Segment(conversation_id=conv.id, sequence_order=1, text="alpha beta", word_count=2)
    second = Segment(conversation_id=conv.id, sequence_order=2, text="gamma delta", word_count=2)
    db.add_all([first, second])
    db.flush()
    archived = Note(conversation_id=conv.id, segment_id=second.id, content="archived",
                    sequence_number=1, is_archived=True)
    db.add(archived)
    db.commit()
    merge_segments(db, [first.id, second.id], "conversation", conv.id, p.id, 1)
    db.commit()
    db.expire_all()
    result_id = db.get(Segment, second.id).merged_into_id
    assert result_id is not None, "precondition: the note's turn is hidden by the merge"
    assert db.get(Note, archived.id).segment_id == second.id, "precondition: the archived note stayed on it"
    user = db.query(User).filter(User.id == 1).first()
    res = asyncio.run(update_note(p.id, archived.id, NoteUpdate(is_archived=False), user=user, db=db))
    assert (res.segment_id, res.passage_hidden) == (second.id, "merged")


def test_a_note_on_a_visible_passage_keeps_it(seeded):
    """The positive control: nothing moved, so the restore keeps the passage."""
    db = seeded["db"]
    note_id = seeded["notes"]["conversation archived"]
    seg = Segment(conversation_id=db.get(Note, note_id).conversation_id, sequence_order=1, text="t", word_count=1)
    db.add(seg)
    db.flush()
    db.get(Note, note_id).segment_id = seg.id
    db.commit()
    res = asyncio.run(update_note(seeded["project_id"], note_id, NoteUpdate(is_archived=False),
                                  user=seeded["user"], db=db))
    assert (res.segment_id, res.passage_hidden) == (seg.id, None)


def test_an_edit_that_names_no_archive_state_leaves_it_alone(seeded):
    """The positive control's other side: a content edit must not restore by accident."""
    note_id = seeded["notes"]["document archived"]
    asyncio.run(update_note(seeded["project_id"], note_id, NoteUpdate(content="edited"),
                            user=seeded["user"], db=seeded["db"]))
    assert seeded["db"].get(Note, note_id).is_archived is True
