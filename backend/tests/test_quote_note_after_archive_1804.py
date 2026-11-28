"""#1804 — a note written on a quote whose note was archived.

The workbench reads a quote with only an ARCHIVED note as having none
(`segments.py`: `has_note = note and not note.is_archived`) and offers *Add note
to quote* again; `ix_notes_excerpt_unique` holds one note per quote, archived or
not, so the create broke it — a 500 (*"Something went wrong"*), and the same on
every retry. The audit's probe:
the internal design notes.

Decided at the build (said in the session's reply): the NEW note takes the
quote; the archived one keeps its passage and its words and comes back from
*Show archived* as a note on the passage. An active note still refuses (409).
"""
import asyncio
import json

import pytest
from fastapi import HTTPException

from app.models.audit import AuditEntry
from app.models.conversation import Conversation
from app.models.excerpt import Excerpt
from app.models.note import Note
from app.models.project import Project
from app.models.segment import Segment
from app.models.user import User
from app.routers.notes import archive_note, create_note, update_note
from app.schemas.note import NoteCreate, NoteUpdate


@pytest.fixture
def quoted(db_session):
    db = db_session
    p = Project(name="Q", user_id=1)
    db.add(p)
    db.flush()
    conv = Conversation(project_id=p.id, name="C")
    db.add(conv)
    db.flush()
    seg = Segment(conversation_id=conv.id, sequence_order=1, text="alpha beta", word_count=2)
    db.add(seg)
    db.flush()
    ex = Excerpt(project_id=p.id, segment_id=seg.id)
    db.add(ex)
    db.commit()
    user = db.query(User).filter(User.id == 1).first()
    return {"db": db, "p": p, "conv": conv, "seg": seg, "ex": ex, "user": user}


def _note(s, content: str):
    return asyncio.run(create_note(s["conv"].id, NoteCreate(content=content, excerpt_id=s["ex"].id),
                                   user=s["user"], db=s["db"]))


def test_a_new_note_takes_the_quote_from_an_archived_one(quoted):
    s = quoted
    first = _note(s, "first")
    asyncio.run(archive_note(s["p"].id, first.id, permanent=False, user=s["user"], db=s["db"]))
    second = _note(s, "second")
    assert second.excerpt_id == s["ex"].id
    s["db"].expire_all()
    old = s["db"].get(Note, first.id)
    assert old.is_archived is True, "the archived note stays archived"
    assert old.excerpt_id is None, "the quote is the new note's"
    assert (old.content, old.segment_id) == ("first", s["seg"].id), "its words and passage are kept"


def test_the_audit_entry_names_the_note_the_quote_was_taken_from(quoted):
    s = quoted
    first = _note(s, "first")
    asyncio.run(archive_note(s["p"].id, first.id, permanent=False, user=s["user"], db=s["db"]))
    second = _note(s, "second")
    entry = (s["db"].query(AuditEntry)
             .filter(AuditEntry.entity_type == "note", AuditEntry.entity_id == second.id,
                     AuditEntry.action == "created").one())
    assert json.loads(entry.details)["took_quote_from_archived_note"] == first.id


def test_an_active_note_still_refuses_a_second(quoted):
    """The positive control for the refusal: only an ARCHIVED holder gives way."""
    s = quoted
    first = _note(s, "first")
    with pytest.raises(HTTPException) as exc:
        _note(s, "second")
    assert exc.value.status_code == 409
    s["db"].rollback()
    s["db"].expire_all()
    assert s["db"].get(Note, first.id).excerpt_id == s["ex"].id


def test_the_archived_note_restores_beside_the_new_one(quoted):
    """Restored later, the old note comes back on the passage; no index breaks."""
    s = quoted
    first = _note(s, "first")
    asyncio.run(archive_note(s["p"].id, first.id, permanent=False, user=s["user"], db=s["db"]))
    second = _note(s, "second")
    res = asyncio.run(update_note(s["p"].id, first.id, NoteUpdate(is_archived=False), user=s["user"], db=s["db"]))
    assert (res.is_archived, res.excerpt_id, res.segment_id) == (False, None, s["seg"].id)
    assert s["db"].get(Note, second.id).excerpt_id == s["ex"].id
