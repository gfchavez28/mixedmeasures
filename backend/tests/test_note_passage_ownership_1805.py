"""#1805 — a note is attached only to a passage of its OWN source.

`PATCH …/notes/{id}` checked `Segment.conversation_id == note.conversation_id`,
which renders `IS NULL` for a document or observation note: any project's
document paragraph or clip was accepted, and that project's passage then listed
this project's note (`backend-invariants.md` §1 — the project gate passed; the
per-entity check after it did not check). The audit's probe:
the internal design notes.

Found beside it (2026-11-26, session B): `POST …/conversations/{id}/notes` with
an `excerpt_id` checked only the quote's PROJECT, then copied the quote's
passage onto the note — so a note on one conversation could take another
conversation's turn, or a document's paragraph.

Each refusal has a positive control on the note's own source: a guard that
refused every attach would pass every negative here.
"""
import asyncio

import pytest
from fastapi import HTTPException

from app.models.conversation import Conversation
from app.models.dataset import ColumnType, Dataset, DatasetColumn, DatasetRow, DatasetValue
from app.models.document import Document
from app.models.excerpt import Excerpt
from app.models.note import Note
from app.models.observation import Observation
from app.models.project import Project
from app.models.segment import Segment
from app.models.user import User
from app.routers.notes import create_note, update_note
from app.schemas.note import NoteCreate, NoteUpdate


@pytest.fixture
def two_projects(db_session):
    """Project A and project B, each with a conversation, a document and an
    observation holding one passage; A also has a second document and a response."""
    db = db_session
    out = {"db": db}
    for key in ("a", "b"):
        p = Project(name=key.upper(), user_id=1)
        db.add(p)
        db.flush()
        conv = Conversation(project_id=p.id, name=f"C{key}")
        doc = Document(project_id=p.id, name=f"D{key}", source_filename=f"{key}.txt", source_format="txt")
        obs = Observation(project_id=p.id, name=f"O{key}")
        db.add_all([conv, doc, obs])
        db.flush()
        segs = {
            "turn": Segment(conversation_id=conv.id, sequence_order=1, text=f"{key} turn", word_count=2),
            "para": Segment(document_id=doc.id, sequence_order=1, text=f"{key} paragraph", word_count=2),
            "clip": Segment(observation_id=obs.id, sequence_order=1, text=f"{key} clip", word_count=2,
                            start_time=0.0, end_time=1.0),
        }
        db.add_all(segs.values())
        db.flush()
        out[key] = {"project": p, "conv": conv, "doc": doc, "obs": obs, **segs}
    a = out["a"]
    other_doc = Document(project_id=a["project"].id, name="D2", source_filename="d2.txt", source_format="txt")
    db.add(other_doc)
    db.flush()
    a["other_para"] = Segment(document_id=other_doc.id, sequence_order=1, text="another document", word_count=2)
    ds = Dataset(project_id=a["project"].id, name="DS")
    db.add_all([a["other_para"], ds])
    db.flush()
    col = DatasetColumn(dataset_id=ds.id, column_name="q1", column_text="Q1",
                        column_type=ColumnType.OPEN_TEXT, sequence_order=1)
    row = DatasetRow(dataset_id=ds.id, row_identifier="R1")
    db.add_all([col, row])
    db.flush()
    a["answer"] = DatasetValue(row_id=row.id, column_id=col.id, value_text="an answer")
    db.add(a["answer"])
    db.flush()
    a["notes"] = {
        "conversation": Note(conversation_id=a["conv"].id, content="conv note", sequence_number=1),
        "document": Note(document_id=a["doc"].id, content="doc note", sequence_number=1),
        "observation": Note(observation_id=a["obs"].id, content="obs note", sequence_number=1),
        "text": Note(dataset_value_id=a["answer"].id, content="text note", sequence_number=1),
    }
    db.add_all(a["notes"].values())
    db.commit()
    out["user"] = db.query(User).filter(User.id == 1).first()
    return out


def _attach(s, kind: str, segment: Segment):
    a = s["a"]
    return asyncio.run(update_note(a["project"].id, a["notes"][kind].id, NoteUpdate(segment_id=segment.id),
                                   user=s["user"], db=s["db"]))


def _refused(s, kind: str, segment: Segment) -> None:
    with pytest.raises(HTTPException) as exc:
        _attach(s, kind, segment)
    assert exc.value.status_code == 400
    s["db"].rollback()
    s["db"].expire_all()
    assert s["db"].get(Note, s["a"]["notes"][kind].id).segment_id is None, "nothing was attached"


# (note kind, the passage of its OWN source, passages it must never take)
CASES = [
    ("conversation", "turn", [("b", "turn"), ("a", "para"), ("a", "clip")]),
    ("document", "para", [("b", "para"), ("a", "other_para"), ("a", "turn"), ("a", "clip")]),
    ("observation", "clip", [("b", "clip"), ("a", "para"), ("a", "turn")]),
]


@pytest.mark.parametrize("kind,own,foreign", CASES, ids=[c[0] for c in CASES])
def test_a_note_takes_only_a_passage_of_its_own_source(two_projects, kind, own, foreign):
    s = two_projects
    for project_key, passage in foreign:
        _refused(s, kind, s[project_key][passage])
    # The positive control: the note's own source still attaches.
    res = _attach(s, kind, s["a"][own])
    assert res.segment_id == s["a"][own].id


def test_another_projects_passage_never_lists_the_note(two_projects):
    """The probe's harm: project B's paragraph held project A's note afterwards."""
    s = two_projects
    _refused(s, "document", s["b"]["para"])
    assert s["db"].get(Segment, s["b"]["para"].id).attached_notes == []


def test_a_passage_a_merge_hid_is_refused_even_in_the_notes_own_source(two_projects):
    """Session B's review: the first build accepted a hidden turn of the note's own
    conversation — the state no workbench shows."""
    s = two_projects
    db, a = s["db"], s["a"]
    hidden = Segment(conversation_id=a["conv"].id, sequence_order=2, text="merged away", word_count=2,
                     merged_into_id=a["turn"].id)
    db.add(hidden)
    db.commit()
    _refused(s, "conversation", hidden)
    assert _attach(s, "conversation", a["turn"]).segment_id == a["turn"].id   # the shown one still attaches


def test_a_note_on_a_response_takes_no_passage(two_projects):
    s = two_projects
    _refused(s, "text", s["a"]["turn"])
    _refused(s, "text", s["a"]["para"])


def test_detaching_still_works_on_every_kind(two_projects):
    """`segment_id: 0` means detach, and never reaches the passage check."""
    s = two_projects
    _attach(s, "document", s["a"]["para"])
    res = asyncio.run(update_note(s["a"]["project"].id, s["a"]["notes"]["document"].id, NoteUpdate(segment_id=0),
                                  user=s["user"], db=s["db"]))
    assert res.segment_id is None


def _quote(db, segment: Segment, project: Project) -> Excerpt:
    ex = Excerpt(project_id=project.id, segment_id=segment.id)
    db.add(ex)
    db.commit()
    return ex


def test_a_quote_note_takes_only_this_conversations_quote(two_projects):
    """The sibling found in session B: the excerpt arm of the create."""
    s = two_projects
    db, a = s["db"], s["a"]
    other_conv = Conversation(project_id=a["project"].id, name="C2")
    db.add(other_conv)
    db.flush()
    other_turn = Segment(conversation_id=other_conv.id, sequence_order=1, text="other turn", word_count=2)
    db.add(other_turn)
    db.commit()
    for passage in (other_turn, a["para"]):
        ex = _quote(db, passage, a["project"])
        with pytest.raises(HTTPException) as exc:
            asyncio.run(create_note(a["conv"].id, NoteCreate(content="x", excerpt_id=ex.id), user=s["user"], db=db))
        assert exc.value.status_code == 400
        db.rollback()
    assert db.query(Note).filter(Note.content == "x").count() == 0
    # The positive control: a quote of this conversation's own turn.
    ex = _quote(db, a["turn"], a["project"])
    res = asyncio.run(create_note(a["conv"].id, NoteCreate(content="mine", excerpt_id=ex.id), user=s["user"], db=db))
    assert res.excerpt_id == ex.id and res.segment_id == a["turn"].id


def test_a_quote_note_names_the_quotes_own_passage(two_projects):
    """Session B's review: a note could name one turn while its quote sat on another."""
    s = two_projects
    db, a = s["db"], s["a"]
    other = Segment(conversation_id=a["conv"].id, sequence_order=2, text="another turn", word_count=2)
    db.add(other)
    db.commit()
    ex = _quote(db, a["turn"], a["project"])
    with pytest.raises(HTTPException) as exc:
        asyncio.run(create_note(a["conv"].id, NoteCreate(content="x", excerpt_id=ex.id, segment_id=other.id),
                                user=s["user"], db=db))
    assert exc.value.status_code == 400
    db.rollback()
    res = asyncio.run(create_note(a["conv"].id, NoteCreate(content="y", excerpt_id=ex.id, segment_id=a["turn"].id),
                                  user=s["user"], db=db))
    assert res.segment_id == a["turn"].id
