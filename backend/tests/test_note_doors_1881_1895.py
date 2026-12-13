"""#1895 and #1881 — the note doors, as one population.

#1895: four of the eight note write doors wrote no audit entry — the document create and all
three survey-answer (Text Coding) doors — so the audit trail, which the Excel *Audit Trail*
export reads, missed every such note. Each logs now, with ids only, never the note's words.
A scan holds every router function that creates, edits, archives or deletes a note to calling
`log_action`, so the next door cannot be written without it.

#1881: #1805 made the conversation door refuse a passage a merge or split HID; the document
and observation creates, and the conversation door's quote arm (which copies the quote's
passage onto the note), still accepted one. No screen sends such a request — a stale
selection or the API does — and each refusal has a positive control on a shown passage.
"""
import ast
import asyncio
import json

import pytest
from fastapi import HTTPException

from app.models.audit import AuditEntry
from app.models.conversation import Conversation
from app.models.dataset import ColumnType, Dataset, DatasetColumn, DatasetRow, DatasetValue
from app.models.document import Document
from app.models.excerpt import Excerpt
from app.models.note import Note
from app.models.observation import Observation
from app.models.project import Project
from app.models.segment import Segment
from app.models.user import User
from app.routers.documents import create_document_note
from app.routers.notes import create_note
from app.routers.observations import create_observation_note
from app.routers.text_coding import create_text_note, delete_text_note, update_text_note
from app.schemas.document import DocumentNoteCreateRequest
from app.schemas.note import NoteCreate
from app.schemas.observation import ObservationNoteCreate
from app.schemas.text_coding import TextNoteCreate, TextNoteUpdate
from tests.guard_support import app_files


def _run(coro):
    return asyncio.run(coro)


@pytest.fixture
def s(db_session):
    db = db_session
    p = Project(name="P", user_id=1)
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
    answer = DatasetValue(row_id=row.id, column_id=col.id, value_text="an answer")
    db.add(answer)
    db.flush()

    def passage(**parent):
        seg = Segment(sequence_order=parent.pop("order"), text="words", word_count=1, **parent)
        db.add(seg)
        db.flush()
        return seg

    out = {"db": db, "project": p, "conv": conv, "doc": doc, "obs": obs, "answer": answer,
           "user": db.query(User).filter(User.id == 1).one()}
    out["turn"] = passage(conversation_id=conv.id, order=1)
    out["para"] = passage(document_id=doc.id, order=1)
    out["clip"] = passage(observation_id=obs.id, order=1, start_time=0.0, end_time=1.0)
    # A passage of each kind that a merge HID: its result is shown, it is not.
    for kind, parent in (("turn", {"conversation_id": conv.id}),
                         ("para", {"document_id": doc.id}),
                         ("clip", {"observation_id": obs.id, "start_time": 2.0, "end_time": 3.0})):
        result = passage(order=10, **dict(parent))
        hidden = passage(order=11, **dict(parent))
        hidden.merged_into_id = result.id
        out[f"hidden_{kind}"] = hidden
    db.commit()
    return out


def _entries(db, note_id: int) -> list[AuditEntry]:
    return (db.query(AuditEntry)
            .filter(AuditEntry.entity_type == "note", AuditEntry.entity_id == note_id)
            .order_by(AuditEntry.id).all())


# ── #1895: every note door writes its entry ──────────────────────────────────


def test_a_document_note_is_in_the_audit_trail(s):
    res = _run(create_document_note(s["project"].id, s["doc"].id,
                                    DocumentNoteCreateRequest(segment_id=s["para"].id, content="secret words"),
                                    s["user"], s["db"]))
    [entry] = _entries(s["db"], res["id"])
    assert (entry.action, entry.project_id, entry.user_id) == ("created", s["project"].id, 1)
    assert json.loads(entry.details) == {"document_id": s["doc"].id, "segment_id": s["para"].id}


def test_a_survey_answer_note_is_in_the_audit_trail_through_its_life(s):
    """Create, edit, archive — the Text Coding panel's three doors, each logged, and none
    carrying the note's words (an audit entry is out of a withdrawal's reach)."""
    db, pid, user = s["db"], s["project"].id, s["user"]
    note = _run(create_text_note(pid, TextNoteCreate(dataset_value_id=s["answer"].id, content="first words"),
                                 user, db))
    _run(update_text_note(pid, note.id, TextNoteUpdate(content="second words"), user, db))
    _run(delete_text_note(pid, note.id, user, db))
    entries = _entries(db, note.id)
    assert [e.action for e in entries] == ["created", "updated", "archived"]
    assert all(e.project_id == pid and e.user_id == 1 for e in entries)
    for e in entries:
        assert "words" not in (e.details or ""), e.details


def _route_functions(tree: ast.AST):
    for node in ast.walk(tree):
        if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)) and any(
            isinstance(d, ast.Call) and isinstance(d.func, ast.Attribute)
            and isinstance(d.func.value, ast.Name) and d.func.value.id == "router"
            for d in node.decorator_list
        ):
            yield node


def _writes_a_note(fn: ast.AST) -> bool:
    """Constructs a `Note(`, assigns a note's `content` / `is_archived`, or deletes a note."""
    for node in ast.walk(fn):
        if isinstance(node, ast.Call) and isinstance(node.func, ast.Name) and node.func.id == "Note":
            return True
        if isinstance(node, ast.Assign):
            for t in node.targets:
                if (isinstance(t, ast.Attribute) and t.attr in ("content", "is_archived")
                        and isinstance(t.value, ast.Name) and "note" in t.value.id.lower()):
                    return True
        if (isinstance(node, ast.Call) and isinstance(node.func, ast.Attribute) and node.func.attr == "delete"
                and node.args and isinstance(node.args[0], ast.Name) and "note" in node.args[0].id.lower()):
            return True
    return False


def _logs(fn: ast.AST) -> bool:
    return any(isinstance(n, ast.Call) and isinstance(n.func, ast.Name) and n.func.id == "log_action"
               for n in ast.walk(fn))


def _note_writers():
    found = {}
    for path in app_files("routers", floor=30, sentinels=("routers/notes.py",)):
        for fn in _route_functions(ast.parse(path.read_text(encoding="utf-8"))):
            if _writes_a_note(fn):
                found[f"{path.name}::{fn.name}"] = _logs(fn)
    return found


def test_every_route_that_writes_a_note_logs_it():
    found = _note_writers()
    # POPULATION: today's eight (four creates, the shared edit and archive, the text edit and
    # archive) — a walk that finds fewer has gone blind, not clean.
    assert len(found) >= 8, sorted(found)
    assert "text_coding.py::create_text_note" in found and "documents.py::create_document_note" in found
    silent = sorted(name for name, logs in found.items() if not logs)
    assert not silent, f"a note write with no audit entry (#1895): {silent}"


def test_the_scan_discriminates():
    """PREDICATE falsifier: a create with no `log_action` is found and flagged; the same
    create with one is not; a function writing no note is not counted at all."""
    src = (
        "@router.post('/x')\nasync def a(db):\n    note = Note(content='c')\n    db.add(note)\n"
        "@router.post('/y')\nasync def b(db):\n    note = Note(content='c')\n    log_action(db)\n"
        "@router.patch('/z')\nasync def c(note):\n    note.is_archived = True\n"
        "@router.get('/w')\nasync def d(db):\n    return db.query(Note).all()\n"
    )
    fns = {fn.name: fn for fn in _route_functions(ast.parse(src))}
    assert [n for n, f in fns.items() if _writes_a_note(f)] == ["a", "b", "c"]
    assert not _logs(fns["a"]) and _logs(fns["b"]) and not _logs(fns["c"])


# ── #1881: no note on a passage a merge or split hid ─────────────────────────


def test_a_document_note_on_a_hidden_paragraph_is_refused(s):
    with pytest.raises(HTTPException) as exc:
        _run(create_document_note(s["project"].id, s["doc"].id,
                                  DocumentNoteCreateRequest(segment_id=s["hidden_para"].id, content="n"),
                                  s["user"], s["db"]))
    assert exc.value.status_code == 404
    assert s["db"].query(Note).filter(Note.segment_id == s["hidden_para"].id).count() == 0
    # Positive control: a shown paragraph takes the note.
    res = _run(create_document_note(s["project"].id, s["doc"].id,
                                    DocumentNoteCreateRequest(segment_id=s["para"].id, content="n"),
                                    s["user"], s["db"]))
    assert res["segment_id"] == s["para"].id


def test_an_observation_note_on_a_hidden_clip_is_refused(s):
    with pytest.raises(HTTPException) as exc:
        _run(create_observation_note(s["project"].id, s["obs"].id,
                                     ObservationNoteCreate(segment_id=s["hidden_clip"].id, content="n"),
                                     s["user"], s["db"]))
    assert exc.value.status_code == 404
    res = _run(create_observation_note(s["project"].id, s["obs"].id,
                                       ObservationNoteCreate(segment_id=s["clip"].id, content="n"),
                                       s["user"], s["db"]))
    assert res["segment_id"] == s["clip"].id


def test_a_quote_note_whose_quote_sits_on_a_hidden_turn_is_refused(s):
    """The quote arm copies the quote's passage onto the note, so it asks what the segment
    arm asks. A text merge carries no quotes (#1369), which is how one is left there."""
    db = s["db"]
    hidden_quote = Excerpt(project_id=s["project"].id, segment_id=s["hidden_turn"].id)
    shown_quote = Excerpt(project_id=s["project"].id, segment_id=s["turn"].id)
    db.add_all([hidden_quote, shown_quote])
    db.commit()
    with pytest.raises(HTTPException) as exc:
        _run(create_note(s["conv"].id, NoteCreate(content="n", excerpt_id=hidden_quote.id), s["user"], db))
    assert exc.value.status_code == 400 and "merged or split" in exc.value.detail
    assert db.query(Note).filter(Note.excerpt_id == hidden_quote.id).count() == 0
    res = _run(create_note(s["conv"].id, NoteCreate(content="n", excerpt_id=shown_quote.id), s["user"], db))
    assert res.segment_id == s["turn"].id
