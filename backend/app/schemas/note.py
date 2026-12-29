from typing import Literal

from pydantic import BaseModel, ConfigDict
from datetime import datetime
from .common import UTCTimestamp


class NoteCreate(BaseModel):
    content: str
    segment_id: int | None = None
    excerpt_id: int | None = None


class NoteUpdate(BaseModel):
    content: str | None = None
    segment_id: int | None = None
    is_archived: bool | None = None


class NoteResponse(BaseModel):
    id: int
    conversation_id: int | None
    segment_id: int | None
    dataset_value_id: int | None = None
    excerpt_id: int | None = None
    content: str
    sequence_number: int
    is_archived: bool
    created_at: UTCTimestamp
    updated_at: UTCTimestamp
    # #1802 — set ONLY by a restore whose note's passage a merge or split has hidden
    # since it was archived: the note stays on it and is back in place when that is
    # undone. None everywhere else, including a listed note on a hidden passage.
    passage_hidden: Literal["merged", "split"] | None = None

    model_config = ConfigDict(from_attributes=True)


class ListedNote(NoteResponse):
    #: Where a jump to this note goes: the shown passage that says its words (#2242,
    #: `services/note_passage.py`). `segment_id` can be a turn that a merge or split hid.
    #: Required on every list of notes, so none can forget to say it.
    shown_segment_id: int | None


class NoteListResponse(BaseModel):
    notes: list[ListedNote]
    total: int


# --- All-Notes hierarchy schemas ---

class AllNotesConversationNote(BaseModel):
    id: int
    content: str
    sequence_number: int
    segment_id: int | None
    shown_segment_id: int | None  # #2242 — see ListedNote
    segment_text: str | None = None
    created_at: UTCTimestamp
    # #1761 LP-7: `include_archived` ADDS archived notes, so each one says which it
    # is — the page marks it and offers Restore. Required on all four note kinds.
    is_archived: bool


class AllNotesSpeaker(BaseModel):
    speaker_id: int | None
    speaker_name: str
    notes: list[AllNotesConversationNote]


class AllNotesConversation(BaseModel):
    conversation_id: int
    conversation_name: str
    general_notes: list[AllNotesConversationNote]
    speakers: list[AllNotesSpeaker]


class AllNotesCommentNote(BaseModel):
    id: int
    content: str
    sequence_number: int
    dataset_value_id: int
    source_text: str | None = None
    created_at: UTCTimestamp
    is_archived: bool  # #1761 LP-7 — see AllNotesConversationNote


class AllNotesRow(BaseModel):
    dataset_row_id: int
    row_label: str
    notes: list[AllNotesCommentNote]


class AllNotesColumn(BaseModel):
    column_id: int
    column_name: str | None
    column_text: str
    rows: list[AllNotesRow]


class AllNotesDocumentNote(BaseModel):
    id: int
    content: str
    sequence_number: int
    segment_id: int | None
    shown_segment_id: int | None  # #2242 — see ListedNote
    segment_text: str | None = None
    created_at: UTCTimestamp
    is_archived: bool  # #1761 LP-7 — see AllNotesConversationNote


class AllNotesDocument(BaseModel):
    document_id: int
    document_name: str
    notes: list[AllNotesDocumentNote]


class AllNotesObservationNote(BaseModel):
    id: int
    content: str
    sequence_number: int
    segment_id: int | None
    shown_segment_id: int | None  # #2242 — see ListedNote
    # The clip's LABEL, not transcript text — on an observation `Segment.text` is
    # the researcher's label for a time range and is frequently ''.
    segment_text: str | None = None
    created_at: UTCTimestamp
    is_archived: bool  # #1761 LP-7 — see AllNotesConversationNote


class AllNotesObservation(BaseModel):
    observation_id: int
    observation_name: str
    notes: list[AllNotesObservationNote]


class AllNotesResponse(BaseModel):
    """Every note in a project, grouped by the source it hangs off.

    ⚠️ **One group per Note PARENT — and `Note` has four.** A parent missing here
    is invisible on the Memos & Notes page even though the note exists and the
    workbench shows it (#515 for documents, #676 for observations: the reader was
    two parents behind the writer both times). `test_all_notes_arity.py` fails if
    a parent gains a `Note` FK without gaining a group here.
    """
    conversations: list[AllNotesConversation]
    texts: list[AllNotesColumn]
    documents: list[AllNotesDocument] = []
    observations: list[AllNotesObservation] = []
