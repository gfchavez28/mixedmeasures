from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.orm import Session, joinedload

from ..database import get_db
from ..models.user import User
from ..models.conversation import Conversation
from ..models.document import Document
from ..models.observation import Observation
from ..models.dataset import Dataset, DatasetColumn, DatasetValue
from ..models.segment import Segment
from ..models.note import Note
from ..models.excerpt import Excerpt
from ..services.note_numbering import next_note_sequence
from ..services.note_passage import NotePassages
from ..schemas.note import ListedNote, NoteCreate, NoteUpdate, NoteResponse, NoteListResponse
from ..auth import get_current_user
from ..services.audit import log_action, without_words
from .helpers import _get_project_or_404, _verify_conversation_ownership, visible_segment_filter

router = APIRouter(tags=["notes"])


def _validate_note_parent(db: Session, note: Note) -> int:
    """Validate note's parent exists and return project_id."""
    if note.conversation_id:
        conv = db.query(Conversation).filter(Conversation.id == note.conversation_id).first()
        if not conv:
            raise HTTPException(status_code=404, detail="Note's parent conversation not found")
        return conv.project_id
    elif note.document_id:
        doc = db.query(Document).filter(Document.id == note.document_id).first()
        if not doc:
            raise HTTPException(status_code=404, detail="Note's parent document not found")
        return doc.project_id
    elif note.observation_id:
        obs = db.query(Observation).filter(Observation.id == note.observation_id).first()
        if not obs:
            raise HTTPException(status_code=404, detail="Note's parent observation not found")
        return obs.project_id
    elif note.dataset_value_id:
        dataset = (
            db.query(Dataset)
            .join(DatasetColumn, DatasetColumn.dataset_id == Dataset.id)
            .join(DatasetValue, DatasetValue.column_id == DatasetColumn.id)
            .filter(DatasetValue.id == note.dataset_value_id)
            .first()
        )
        if not dataset:
            raise HTTPException(status_code=404, detail="Note's parent comment not found")
        return dataset.project_id
    raise HTTPException(status_code=404, detail="Note has no valid parent")


def _passage_in_note_source(db: Session, note: Note, segment_id: int) -> Segment | None:
    """#1805 — a passage the note may be attached to: a SHOWN one of the note's OWN source.

    A note hangs from one parent, in `_validate_note_parent`'s order. The check
    here used to compare `Segment.conversation_id` with `note.conversation_id`,
    which renders `IS NULL` for a document or observation note — so ANY project's
    document paragraph or clip was accepted, and that project's passage then held
    this project's note. A note on a response has no passage at all, so none is.
    A passage a merge or split hid is no workbench's to attach to (the review of
    session B: it was accepted).
    """
    if note.conversation_id is not None:
        parent = Segment.conversation_id == note.conversation_id
    elif note.document_id is not None:
        parent = Segment.document_id == note.document_id
    elif note.observation_id is not None:
        parent = Segment.observation_id == note.observation_id
    else:
        return None
    return db.query(Segment).filter(Segment.id == segment_id, parent, *visible_segment_filter()).first()


def _hidden_by(segment: Segment | None) -> str | None:
    """What hides a passage from every workbench: 'merged', 'split', or None."""
    if segment is None:
        return None
    if segment.merged_into_id is not None:
        return "merged"
    if segment.split_into_id is not None:
        return "split"
    return None


@router.get("/api/conversations/{conversation_id}/notes", response_model=NoteListResponse)
async def list_notes(
    conversation_id: int,
    include_archived: bool = False,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db)
):
    """List all notes for a conversation."""
    _verify_conversation_ownership(db, conversation_id, user.id)

    query = (
        db.query(Note)
        .options(joinedload(Note.segment))
        .filter(Note.conversation_id == conversation_id)
    )
    if not include_archived:
        query = query.filter(Note.is_archived == False)

    notes = query.order_by(Note.sequence_number).all()

    passages = NotePassages(db, notes)
    return NoteListResponse(
        notes=[ListedNote(**NoteResponse.model_validate(n).model_dump(),
                          shown_segment_id=passages.shown(n)) for n in notes],
        total=len(notes)
    )


@router.post("/api/conversations/{conversation_id}/notes", response_model=NoteResponse)
async def create_note(
    conversation_id: int,
    data: NoteCreate,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db)
):
    """Create a new note for a conversation."""
    conversation = _verify_conversation_ownership(db, conversation_id, user.id)

    # Validate segment if provided
    if data.segment_id:
        segment = db.query(Segment).filter(
            Segment.id == data.segment_id,
            Segment.conversation_id == conversation_id,
            *visible_segment_filter(),
        ).first()
        if not segment:
            raise HTTPException(status_code=400, detail="Segment not found in this conversation")

    # Validate excerpt if provided
    excerpt_id = None
    detached_note_id = None
    if data.excerpt_id:
        excerpt = db.query(Excerpt).filter(
            Excerpt.id == data.excerpt_id,
            Excerpt.project_id == conversation.project_id,
        ).first()
        if not excerpt:
            raise HTTPException(status_code=400, detail="Excerpt not found")
        # #1805's sibling: the quote must be one of THIS conversation's. Its passage
        # becomes the note's (below), and the project check alone let a note on
        # this conversation take another conversation's turn or a document's
        # paragraph.
        quoted = None if excerpt.segment_id is None else db.query(Segment).filter(
            Segment.id == excerpt.segment_id,
            Segment.conversation_id == conversation_id,
        ).first()
        if quoted is None:
            raise HTTPException(status_code=400, detail="That quote is not in this conversation.")
        # #1881: the note takes the quote's passage (below), so a quote left on a
        # passage a merge or split HID — a text merge carries no quotes (#1369) —
        # would put the note where no workbench shows it, as the segment arm above
        # already refuses.
        if _hidden_by(quoted) is not None:
            raise HTTPException(
                status_code=400,
                detail="That quote's passage was merged or split, so a note can't be added to it.",
            )
        # The note takes the quote's passage (below); one named beside it must be that one.
        if data.segment_id and data.segment_id != excerpt.segment_id:
            raise HTTPException(status_code=400, detail="That quote is not on that passage.")
        # `ix_notes_excerpt_unique` holds ONE note per quote, archived or not.
        holder = db.query(Note).filter(Note.excerpt_id == data.excerpt_id).first()
        if holder is not None and not holder.is_archived:
            raise HTTPException(status_code=409, detail="Excerpt already has a note")
        if holder is not None:
            # #1804 — the quote's note was archived, so the quote offers a note
            # again; the insert below then broke the index (a 500, every retry).
            # The new note takes the quote. The archived one keeps its passage and
            # its words, and comes back from Show archived as a note on the passage.
            holder.excerpt_id = None
            detached_note_id = holder.id
            db.flush()
        excerpt_id = data.excerpt_id
        # Auto-set segment_id from excerpt so note appears in segment's attached_notes
        if not data.segment_id and excerpt.segment_id:
            data.segment_id = excerpt.segment_id

    note = Note(
        conversation_id=conversation_id,
        segment_id=data.segment_id,
        excerpt_id=excerpt_id,
        content=data.content,
    )
    # #747: one numbering rule for all four parents. This path was the only one
    # that ever numbered anything; the inline `max()` it used lives in
    # `note_numbering` now so the other three cannot disagree with it.
    note.sequence_number = next_note_sequence(db, note)
    db.add(note)
    db.flush()

    log_action(
        db,
        action="created",
        entity_type="note",
        entity_id=note.id,
        user_id=user.id,
        project_id=conversation.project_id,
        details={"conversation_id": conversation_id, "segment_id": data.segment_id,
                 **({"took_quote_from_archived_note": detached_note_id} if detached_note_id is not None else {})}
    )
    db.commit()

    return NoteResponse.model_validate(note)


@router.get("/api/projects/{project_id}/notes/{note_id}", response_model=NoteResponse)
async def get_note(
    project_id: int,
    note_id: int,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db)
):
    """Get a single note."""
    _get_project_or_404(db, project_id, user.id)
    note = db.query(Note).filter(Note.id == note_id).first()
    if not note:
        raise HTTPException(status_code=404, detail="Note not found")

    actual_project_id = _validate_note_parent(db, note)
    if actual_project_id != project_id:
        raise HTTPException(status_code=404, detail="Note not found")

    return NoteResponse.model_validate(note)


@router.patch("/api/projects/{project_id}/notes/{note_id}", response_model=NoteResponse)
async def update_note(
    project_id: int,
    note_id: int,
    data: NoteUpdate,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db)
):
    """Update a note's content or segment association."""
    _get_project_or_404(db, project_id, user.id)
    note = db.query(Note).filter(Note.id == note_id).first()
    if not note:
        raise HTTPException(status_code=404, detail="Note not found")

    actual_project_id = _validate_note_parent(db, note)
    if actual_project_id != project_id:
        raise HTTPException(status_code=404, detail="Note not found")

    # Validate segment if being updated
    if data.segment_id is not None:
        if data.segment_id != 0:  # 0 means disassociate
            if _passage_in_note_source(db, note, data.segment_id) is None:
                raise HTTPException(status_code=400, detail="That passage is not in this note's source.")
            note.segment_id = data.segment_id
        else:
            note.segment_id = None

    if data.content is not None:
        note.content = data.content

    # #1761 LP-7: `NoteUpdate` has always DECLARED `is_archived`, and the client's
    # `notesApi.restore` sends `{is_archived: false}` — but nothing applied it, so a
    # restore answered 200 and changed nothing, and an archived note had no way back.
    # #1802: a restore UN-ARCHIVES the note where it is — on its own passage, even one
    # a merge or split has hidden since. #1761 moved such a note onto the source as a
    # whole, which took it out of a withdrawal's count of notes on the person's turns
    # (the report counts notes by passage). Moving it anywhere else is worse: a merge
    # leaves every note on its hidden originals and Unmerge DELETES the notes on its
    # result, and a split records nowhere which part took the turn's notes. On its own
    # passage it is counted, listed in the source's notes, and back in place when the
    # merge or split is undone; `passage_hidden` lets the client say so.
    restored_hidden_by = None
    if data.is_archived is not None:
        if note.is_archived and not data.is_archived and note.segment_id is not None:
            restored_hidden_by = _hidden_by(db.get(Segment, note.segment_id))
        note.is_archived = data.is_archived

    log_action(
        db,
        action="updated",
        entity_type="note",
        entity_id=note.id,
        user_id=user.id,
        project_id=project_id,
        details=without_words(data.model_dump(exclude_unset=True), ("content",)),
    )
    db.commit()
    db.refresh(note)

    response = NoteResponse.model_validate(note)
    if restored_hidden_by is not None:
        response = response.model_copy(update={"passage_hidden": restored_hidden_by})
    return response


@router.delete("/api/projects/{project_id}/notes/{note_id}")
async def archive_note(
    project_id: int,
    note_id: int,
    permanent: bool = False,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db)
):
    """Archive or permanently delete a note."""
    _get_project_or_404(db, project_id, user.id)
    note = db.query(Note).filter(Note.id == note_id).first()
    if not note:
        raise HTTPException(status_code=404, detail="Note not found")

    actual_project_id = _validate_note_parent(db, note)
    if actual_project_id != project_id:
        raise HTTPException(status_code=404, detail="Note not found")

    if permanent:
        db.delete(note)
        action = "deleted"
    else:
        note.is_archived = True
        action = "archived"

    log_action(
        db,
        action=action,
        entity_type="note",
        entity_id=note_id,
        user_id=user.id,
        project_id=project_id,
    )
    db.commit()

    return {"status": "ok", "action": action, "note_id": note_id}


