from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy.orm import Session, joinedload
from sqlalchemy import false, func

from ..database import get_db
from ..models.user import User
from ..models.conversation import Conversation
from ..models.document import Document
from ..models.observation import Observation
from ..models.segment import Segment
from ..models.code import Code
from ..models.code_application import CodeApplication
from ..models.note import Note
from ..models.memo import PARTICIPANT_MEMO, Memo
from ..services.note_passage import NotePassages
from ..services.participant_memos import subject_names
from ..models.code_category import CodeCategory
from ..models.materials import Material
from ..models.excerpt import Excerpt, segment_has_any_quote_filter
from ..services.coding_layers import (
    code_usage_count_expr,
    non_consensus_filter,
    visible_target_filter,
)
from ..schemas.search import (
    SearchResponse,
    SegmentSearchResult,
    SegmentSearchResults,
    CodeSearchResult,
    CodeSearchResults,
    ConversationSearchResult,
    ConversationSearchResults,
    NoteSearchResult,
    NoteSearchResults,
    MemoSearchResult,
    MemoSearchResults,
    DocumentSearchResult,
    DocumentSearchResults,
    ObservationSearchResult,
    ObservationSearchResults,
    TextSearchResult,
    TextSearchResults,
    CanvasSearchResult,
    CanvasSearchResults,
    ParticipantSearchResult,
    ParticipantSearchResults,
    DatasetSearchResult,
    DatasetSearchResults,
    VariableSearchResult,
    VariableSearchResults,
)
from ..models.dataset import Dataset, DatasetColumn, DatasetRow, DatasetValue
from ..models.canvas import Canvas, CanvasTheme
from .helpers import _get_project_or_404, TEXT_TYPES
from ..auth import get_current_user
from ..services.name_search import (
    NAME_RESULTS_SHOWN,
    find_datasets,
    find_participants,
    find_variables,
)
from ..services.text_search import text_contains

router = APIRouter(tags=["search"])


@router.get("/api/projects/{project_id}/search", response_model=SearchResponse)
async def search_study(
    project_id: int,
    q: str = Query(..., min_length=2, description="Search query (min 2 characters)"),
    types: str = Query("segments,codes", description="Comma-separated entity types to search"),
    limit: int = Query(5, ge=1, le=50, description="Max results per type"),
    full_type: str | None = Query(None, description="If set, return all results for this type only"),
    quoted: bool | None = Query(None, description="If true, only return quoted (excerpted) segments"),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db)
):
    """
    Search across multiple entity types within a project.

    Searches: segments (text), codes (name, description), conversations (name, subject_id),
    documents and observations (name), notes (content), memos (title, content), text (survey
    answers), canvases, and by what they are called: participants, datasets, variables
    (`services/name_search.py`).

    Returns top `limit` results per type, with total counts for "show all" expansion.
    Use `full_type` to get all results for a single type.
    """
    # Verify project exists and ownership
    _get_project_or_404(db, project_id, user.id)

    # Parse requested types
    requested_types = set(t.strip().lower() for t in types.split(","))
    valid_types = {
        "segments", "codes", "conversations", "notes", "memos", "documents", "observations", "text", "canvases",
        "participants", "datasets", "variables",
    }
    requested_types = requested_types & valid_types

    # If full_type is specified, only search that type
    if full_type:
        full_type = full_type.strip().lower()
        if full_type not in valid_types:
            raise HTTPException(status_code=400, detail=f"Invalid type: {full_type}")
        requested_types = {full_type}
        limit = 500  # Cap for full type expansion

    search_pattern = f"%{q}%"
    response = SearchResponse(query=q)

    # Get conversation IDs for this project (needed for segments, notes)
    conversation_ids = [c.id for c in db.query(Conversation.id).filter(Conversation.project_id == project_id).all()]

    # Search segments (conversations + documents)
    if "segments" in requested_types:
        all_segment_items = []

        # Conversation segments
        if conversation_ids:
            segment_query = (
                db.query(Segment)
                .options(joinedload(Segment.conversation), joinedload(Segment.speaker))
                .filter(
                    Segment.conversation_id.in_(conversation_ids),
                    Segment.merged_into_id.is_(None),
                    Segment.split_into_id.is_(None),
                    Segment.text.ilike(search_pattern)
                )
            )

            if quoted:
                quoted_seg_subq = (
                    db.query(Excerpt.segment_id)
                    .filter(
                        Excerpt.project_id == project_id,
                        segment_has_any_quote_filter(),
                    )
                )
                segment_query = segment_query.filter(Segment.id.in_(quoted_seg_subq))

            segment_query = segment_query.order_by(
                Segment.conversation_id,
                Segment.sequence_order
            )

            conv_segments = segment_query.limit(limit).all()

            seg_ids = [s.id for s in conv_segments]
            quoted_seg_ids: set[int] = set()
            if seg_ids:
                quoted_seg_ids = set(
                    eid for (eid,) in db.query(Excerpt.segment_id).filter(
                        Excerpt.segment_id.in_(seg_ids),
                        segment_has_any_quote_filter(),
                    ).all()
                )

            for s in conv_segments:
                all_segment_items.append(
                    SegmentSearchResult(
                        id=s.id,
                        conversation_name=s.conversation.name if s.conversation else "Unknown",
                        speaker_name=s.speaker.name if s.speaker else None,
                        is_facilitator=s.speaker.is_facilitator if s.speaker else False,
                        start_time=s.start_time,
                        text=s.text,
                        sequence_order=s.sequence_order,
                        is_quoted=s.id in quoted_seg_ids,
                        source_kind="conversation",
                        source_id=s.conversation_id,
                    )
                )

        # Document segments
        document_ids = [d.id for d in db.query(Document.id).filter(Document.project_id == project_id).all()]
        if document_ids:
            doc_seg_query = (
                db.query(Segment)
                .options(joinedload(Segment.document))
                .filter(
                    Segment.document_id.in_(document_ids),
                    Segment.merged_into_id.is_(None),
                    Segment.split_into_id.is_(None),
                    Segment.text.ilike(search_pattern)
                )
            )

            if quoted:
                quoted_seg_subq = (
                    db.query(Excerpt.segment_id)
                    .filter(
                        Excerpt.project_id == project_id,
                        segment_has_any_quote_filter(),
                    )
                )
                doc_seg_query = doc_seg_query.filter(Segment.id.in_(quoted_seg_subq))

            doc_seg_query = doc_seg_query.order_by(
                Segment.document_id,
                Segment.sequence_order
            )

            doc_segments = doc_seg_query.limit(limit).all()

            doc_seg_ids = [s.id for s in doc_segments]
            doc_quoted_seg_ids: set[int] = set()
            if doc_seg_ids:
                doc_quoted_seg_ids = set(
                    eid for (eid,) in db.query(Excerpt.segment_id).filter(
                        Excerpt.segment_id.in_(doc_seg_ids),
                        segment_has_any_quote_filter(),
                    ).all()
                )

            for s in doc_segments:
                all_segment_items.append(
                    SegmentSearchResult(
                        id=s.id,
                        # `conversation_name` is the SOURCE display name for every
                        # kind — here the document's. The id half of that old
                        # conversation-shaped naming was the #569 overload and is
                        # gone; only the display-name field keeps the legacy name.
                        conversation_name=s.document.name if s.document else "Unknown",
                        speaker_name=None,
                        is_facilitator=False,
                        start_time=None,
                        text=s.text,
                        sequence_order=s.sequence_order,
                        is_quoted=s.id in doc_quoted_seg_ids,
                        source_kind="document",
                        source_id=s.document_id,
                    )
                )

        # Observation clips (slab 4b) — a clip's LABEL is its searchable text.
        # Every kind carries the same honest source_kind/source_id pair (#569).
        # start_time rides for the client's timecode subtitle (4e).
        observation_ids = [o.id for o in db.query(Observation.id).filter(Observation.project_id == project_id).all()]
        if observation_ids:
            clip_query = (
                db.query(Segment)
                .options(joinedload(Segment.observation))
                .filter(
                    Segment.observation_id.in_(observation_ids),
                    Segment.merged_into_id.is_(None),
                    Segment.split_into_id.is_(None),
                    Segment.text.ilike(search_pattern)
                )
            )

            if quoted:
                quoted_seg_subq = (
                    db.query(Excerpt.segment_id)
                    .filter(
                        Excerpt.project_id == project_id,
                        segment_has_any_quote_filter(),
                    )
                )
                clip_query = clip_query.filter(Segment.id.in_(quoted_seg_subq))

            clips = clip_query.order_by(
                Segment.observation_id,
                Segment.sequence_order
            ).limit(limit).all()

            clip_ids = [s.id for s in clips]
            clip_quoted_ids: set[int] = set()
            if clip_ids:
                clip_quoted_ids = set(
                    eid for (eid,) in db.query(Excerpt.segment_id).filter(
                        Excerpt.segment_id.in_(clip_ids),
                        segment_has_any_quote_filter(),
                    ).all()
                )

            for s in clips:
                all_segment_items.append(
                    SegmentSearchResult(
                        id=s.id,
                        conversation_name=s.observation.name if s.observation else "Unknown",
                        speaker_name=None,
                        is_facilitator=False,
                        start_time=s.start_time,
                        text=s.text,
                        sequence_order=s.sequence_order,
                        is_quoted=s.id in clip_quoted_ids,
                        source_kind="observation",
                        source_id=s.observation_id,
                    )
                )

        total_segments = len(all_segment_items)
        response.segments = SegmentSearchResults(
            count=total_segments,
            items=all_segment_items[:limit],
        )

    # Search codes
    if "codes" in requested_types:
        code_query = (
            db.query(Code)
            .filter(
                Code.project_id == project_id,
                Code.is_active == True,
                (Code.name.ilike(search_pattern) | Code.description.ilike(search_pattern))
            )
            .order_by(Code.numeric_id)
        )

        total_codes = code_query.count()
        codes = code_query.limit(limit).all()

        # Get usage counts
        usage_counts = {}
        if codes:
            code_ids = [c.id for c in codes]
            counts = (
                db.query(CodeApplication.code_id, code_usage_count_expr())
                .outerjoin(Segment, CodeApplication.segment_id == Segment.id)
                .filter(
                    CodeApplication.code_id.in_(code_ids),
                    non_consensus_filter(),
                    visible_target_filter(),  # #500
                )
                .group_by(CodeApplication.code_id)
                .all()
            )
            usage_counts = dict(counts)

        response.codes = CodeSearchResults(
            count=total_codes,
            items=[
                CodeSearchResult(
                    id=c.id,
                    numeric_id=c.numeric_id,
                    name=c.name,
                    description=c.description,
                    usage_count=usage_counts.get(c.id, 0),
                    is_active=c.is_active
                )
                for c in codes
            ]
        )

    # Search conversations
    if "conversations" in requested_types:
        conversation_query = (
            db.query(Conversation)
            .filter(
                Conversation.project_id == project_id,
                (
                    # #895: the `summary` arm is gone. It scanned a column no
                    # released build could write, so it could only ever cost a
                    # LIKE per conversation and match nothing.
                    Conversation.name.ilike(search_pattern) |
                    Conversation.subject_id.ilike(search_pattern)
                )
            )
            .order_by(Conversation.name)
        )

        total_conversations = conversation_query.count()
        conversations = conversation_query.limit(limit).all()

        # Get segment counts
        segment_counts = {}
        if conversations:
            conv_ids = [c.id for c in conversations]
            counts = (
                db.query(Segment.conversation_id, func.count(Segment.id))
                .filter(
                    Segment.conversation_id.in_(conv_ids),
                    Segment.merged_into_id.is_(None),
                    Segment.split_into_id.is_(None)
                )
                .group_by(Segment.conversation_id)
                .all()
            )
            segment_counts = dict(counts)

        response.conversations = ConversationSearchResults(
            count=total_conversations,
            items=[
                ConversationSearchResult(
                    id=c.id,
                    name=c.name,
                    subject_id=c.subject_id,
                    conversation_date=c.conversation_date,
                    status=c.status.value if hasattr(c.status, 'value') else str(c.status),
                    segment_count=segment_counts.get(c.id, 0)
                )
                for c in conversations
            ]
        )

    # Search notes (conversation + document)
    if "notes" in requested_types:
        note_items = []

        # Conversation notes
        if conversation_ids:
            conv_note_query = (
                db.query(Note)
                .options(joinedload(Note.conversation), joinedload(Note.segment))
                .filter(
                    Note.conversation_id.in_(conversation_ids),
                    Note.is_archived == False,
                    Note.content.ilike(search_pattern)
                )
                .order_by(Note.conversation_id, Note.sequence_number)
            )
            conv_notes = conv_note_query.limit(limit).all()

            passages = NotePassages(db, conv_notes)
            for n in conv_notes:
                note_items.append(
                    NoteSearchResult(
                        id=n.id,
                        conversation_name=n.conversation.name if n.conversation else "Unknown",
                        segment_id=n.segment_id,
                        shown_segment_id=passages.shown(n),
                        segment_text_preview=passages.words(n, limit=100),
                        content=n.content,
                        sequence_number=n.sequence_number,
                        source_kind="conversation",
                        source_id=n.conversation_id,
                    )
                )

        # Document notes
        doc_note_query = (
            db.query(Note)
            .options(joinedload(Note.document), joinedload(Note.segment))
            .filter(
                Note.document_id.isnot(None),
                Note.is_archived == False,
                Note.content.ilike(search_pattern)
            )
            .join(Document, Note.document_id == Document.id)
            .filter(Document.project_id == project_id)
            .order_by(Note.document_id, Note.id)
        )
        doc_notes = doc_note_query.limit(limit).all()

        passages = NotePassages(db, doc_notes)
        for n in doc_notes:
            note_items.append(
                NoteSearchResult(
                    id=n.id,
                    # #569 deprecation beat — same as the doc-segment block above.
                    conversation_name=n.document.name if n.document else "Unknown",
                    segment_id=n.segment_id,
                    shown_segment_id=passages.shown(n),
                    segment_text_preview=passages.words(n, limit=100),
                    content=n.content,
                    sequence_number=n.sequence_number,
                    source_kind="document",
                    source_id=n.document_id,
                )
            )

        # Observation notes (slab 4b — the 4a create/list endpoints made these
        # exist). Same honest source_kind/source_id pair as every other kind (#569).
        obs_note_query = (
            db.query(Note)
            .options(joinedload(Note.observation), joinedload(Note.segment))
            .filter(
                Note.observation_id.isnot(None),
                Note.is_archived == False,
                Note.content.ilike(search_pattern)
            )
            .join(Observation, Note.observation_id == Observation.id)
            .filter(Observation.project_id == project_id)
            .order_by(Note.observation_id, Note.id)
        )
        obs_notes = obs_note_query.limit(limit).all()

        passages = NotePassages(db, obs_notes)
        for n in obs_notes:
            note_items.append(
                NoteSearchResult(
                    id=n.id,
                    conversation_name=n.observation.name if n.observation else "Unknown",
                    segment_id=n.segment_id,
                    shown_segment_id=passages.shown(n),
                    segment_text_preview=passages.words(n, limit=100),
                    content=n.content,
                    sequence_number=n.sequence_number,
                    source_kind="observation",
                    source_id=n.observation_id,
                )
            )

        response.notes = NoteSearchResults(
            count=len(note_items),
            items=note_items[:limit],
        )

    # Search memos
    if "memos" in requested_types:
        memo_query = (
            db.query(Memo)
            .filter(
                Memo.project_id == project_id,
                Memo.is_archived == False,
                (Memo.title.ilike(search_pattern) | Memo.content.ilike(search_pattern))
            )
            .order_by(Memo.updated_at.desc())
        )

        total_memos = memo_query.count()
        memos = memo_query.limit(limit).all()

        # Batch resolve entity names (avoid N+1)
        code_ids = [m.entity_id for m in memos if m.entity_type == "code"]
        conv_ids = [m.entity_id for m in memos if m.entity_type == "conversation"]
        obs_ids = [m.entity_id for m in memos if m.entity_type == "observation"]
        cat_ids = [m.entity_id for m in memos if m.entity_type == "code_category"]
        analysis_ids = [m.entity_id for m in memos if m.entity_type == "analysis"]
        code_names = {}
        conv_names = {}
        obs_names = {}
        cat_names = {}
        analysis_names = {}
        if code_ids:
            code_names = dict(db.query(Code.id, Code.name).filter(Code.id.in_(code_ids)).all())
        if conv_ids:
            conv_names = dict(db.query(Conversation.id, Conversation.name).filter(Conversation.id.in_(conv_ids)).all())
        if obs_ids:
            obs_names = dict(db.query(Observation.id, Observation.name).filter(Observation.id.in_(obs_ids)).all())
        if cat_ids:
            cat_names = dict(db.query(CodeCategory.id, CodeCategory.name).filter(CodeCategory.id.in_(cat_ids)).all())
        if analysis_ids:
            analysis_names = dict(
                db.query(Material.id, Material.auto_name)
                .filter(Material.id.in_(analysis_ids))
                .all()
            )

        people = subject_names(db, memos)
        memo_items = []
        for m in memos:
            entity_name = None
            if m.entity_type == PARTICIPANT_MEMO:
                entity_name = people.get(m.entity_id)
            elif m.entity_type == "code":
                entity_name = code_names.get(m.entity_id)
            elif m.entity_type == "conversation":
                entity_name = conv_names.get(m.entity_id)
            elif m.entity_type == "observation":
                entity_name = obs_names.get(m.entity_id)
            elif m.entity_type == "code_category":
                entity_name = cat_names.get(m.entity_id)
            elif m.entity_type == "analysis":
                entity_name = analysis_names.get(m.entity_id)

            memo_items.append(
                MemoSearchResult(
                    id=m.id,
                    numeric_id=m.numeric_id,
                    entity_type=m.entity_type,
                    entity_id=m.entity_id,
                    entity_name=entity_name,
                    title=m.title,
                    content=m.content
                )
            )

        response.memos = MemoSearchResults(
            count=total_memos,
            items=memo_items
        )

    # Search documents (by name)
    if "documents" in requested_types:
        doc_query = (
            db.query(Document)
            .filter(
                Document.project_id == project_id,
                Document.name.ilike(search_pattern),
            )
            .order_by(Document.name)
        )

        total_docs = doc_query.count()
        docs = doc_query.limit(limit).all()

        # Get visible segment counts
        doc_seg_counts = {}
        if docs:
            doc_ids = [d.id for d in docs]
            counts = (
                db.query(Segment.document_id, func.count(Segment.id))
                .filter(
                    Segment.document_id.in_(doc_ids),
                    Segment.merged_into_id.is_(None),
                    Segment.split_into_id.is_(None),
                )
                .group_by(Segment.document_id)
                .all()
            )
            doc_seg_counts = dict(counts)

        response.documents = DocumentSearchResults(
            count=total_docs,
            items=[
                DocumentSearchResult(
                    id=d.id,
                    name=d.name,
                    segment_count=doc_seg_counts.get(d.id, 0),
                    source_format=d.source_format,
                )
                for d in docs
            ],
        )

    # Search observations (by name — the 4th name block, slab 4b)
    if "observations" in requested_types:
        obs_query = (
            db.query(Observation)
            .filter(
                Observation.project_id == project_id,
                Observation.name.ilike(search_pattern),
            )
            .order_by(Observation.name)
        )

        total_obs = obs_query.count()
        obs_hits = obs_query.limit(limit).all()

        # Visible clip counts
        obs_clip_counts = {}
        if obs_hits:
            obs_hit_ids = [o.id for o in obs_hits]
            counts = (
                db.query(Segment.observation_id, func.count(Segment.id))
                .filter(
                    Segment.observation_id.in_(obs_hit_ids),
                    Segment.merged_into_id.is_(None),
                    Segment.split_into_id.is_(None),
                )
                .group_by(Segment.observation_id)
                .all()
            )
            obs_clip_counts = dict(counts)

        response.observations = ObservationSearchResults(
            count=total_obs,
            items=[
                ObservationSearchResult(
                    id=o.id,
                    name=o.name,
                    segment_count=obs_clip_counts.get(o.id, 0),
                    has_media=bool(o.media_filename),
                )
                for o in obs_hits
            ],
        )

    # Search comments (open-ended dataset values)
    if "text" in requested_types:
        # #1920: spacing aside, like Text Coding's search over the same answers —
        # a phrase copied from an answer that holds a line break, a tab or a
        # non-breaking space found nothing here either. A query of nothing but
        # spacing finds no answer. The other arms still compare characters
        # exactly (filed as #1933).
        answer_clause = text_contains(db, DatasetValue.value_text, q)
        text_query = (
            db.query(
                DatasetValue,
                DatasetColumn.column_name,
                DatasetColumn.column_text,
                DatasetColumn.id.label("col_id"),
                DatasetRow.row_identifier,
                # #834: the row and dataset the hit belongs to. Both are already
                # JOINed for the project filter, so this costs nothing.
                DatasetRow.id.label("row_pk"),
                Dataset.id.label("ds_id"),
                Dataset.name.label("ds_name"),
            )
            .join(DatasetColumn, DatasetValue.column_id == DatasetColumn.id)
            .join(Dataset, DatasetColumn.dataset_id == Dataset.id)
            .join(DatasetRow, DatasetValue.row_id == DatasetRow.id)
            .filter(
                Dataset.project_id == project_id,
                DatasetColumn.column_type.in_(TEXT_TYPES),
                DatasetValue.value_text.isnot(None),
                DatasetValue.value_text != "",
                answer_clause if answer_clause is not None else false(),
            )
            .order_by(DatasetValue.id)
        )

        total_text = text_query.count()
        text_rows = text_query.limit(limit).all()

        # Batch lookup: quoted status and code counts
        dv_ids = [row[0].id for row in text_rows]
        quoted_dv_ids: set[int] = set()
        code_count_map: dict[int, int] = {}
        if dv_ids:
            quoted_dv_ids = set(
                eid for (eid,) in db.query(Excerpt.dataset_value_id).filter(
                    Excerpt.dataset_value_id.in_(dv_ids),
                ).all()
            )
            code_counts = (
                db.query(
                    CodeApplication.dataset_value_id,
                    func.count(func.distinct(CodeApplication.code_id)),
                )
                .filter(CodeApplication.dataset_value_id.in_(dv_ids), non_consensus_filter())
                .group_by(CodeApplication.dataset_value_id)
                .all()
            )
            code_count_map = dict(code_counts)

        response.text = TextSearchResults(
            count=total_text,
            items=[
                TextSearchResult(
                    id=dv.id,
                    value_text=dv.value_text or "",
                    # #575: coalesce name→text so a comment column with no short
                    # name (the common case for open-text) never renders a blank
                    # subtitle. column_text isn't otherwise on the wire here, so
                    # the frontend can't fall back — the coalesce must live here.
                    column_name=col_name or col_text or "",
                    column_id=col_id,
                    row_identifier=resp_id,
                    is_quoted=dv.id in quoted_dv_ids,
                    applied_code_count=code_count_map.get(dv.id, 0),
                    dataset_id=ds_id,
                    dataset_name=ds_name,
                    row_id=row_pk,
                )
                for dv, col_name, col_text, col_id, resp_id, row_pk, ds_id, ds_name in text_rows
            ],
        )

    # Search canvases (theme names/descriptions + theme content searchable_text)
    if "canvases" in requested_types:
        canvas_items: list[CanvasSearchResult] = []

        # Get canvas IDs for this project
        canvas_rows = db.query(Canvas.id, Canvas.name).filter(Canvas.project_id == project_id).all()
        canvas_name_map = {cid: cname for cid, cname in canvas_rows}
        canvas_ids = list(canvas_name_map.keys())

        if canvas_ids:
            seen_theme_ids: set[int] = set()

            # Theme name/description matches
            theme_query = (
                db.query(CanvasTheme)
                .filter(
                    CanvasTheme.canvas_id.in_(canvas_ids),
                    (CanvasTheme.name.ilike(search_pattern) | CanvasTheme.description.ilike(search_pattern))
                )
                .order_by(CanvasTheme.canvas_id, CanvasTheme.doc_order)
                .limit(limit)
            )
            for t in theme_query.all():
                match_text = t.name
                if t.description and search_pattern.strip('%').lower() in (t.description or '').lower():
                    match_text = t.description[:120]
                canvas_items.append(CanvasSearchResult(
                    id=t.canvas_id * 100000 + t.id,
                    canvas_id=t.canvas_id,
                    canvas_name=canvas_name_map.get(t.canvas_id, ""),
                    match_type="theme",
                    match_text=match_text,
                    theme_id=t.id,
                    theme_name=t.name,
                ))
                seen_theme_ids.add(t.id)

            # Theme content (searchable_text) matches — replaces block-level search
            content_query = (
                db.query(CanvasTheme)
                .filter(
                    CanvasTheme.canvas_id.in_(canvas_ids),
                    CanvasTheme.searchable_text.isnot(None),
                    CanvasTheme.searchable_text != "",
                    CanvasTheme.searchable_text.ilike(search_pattern),
                )
                .order_by(CanvasTheme.canvas_id, CanvasTheme.doc_order)
                .limit(limit)
            )
            for t in content_query.all():
                # Skip themes already matched on name/description
                if t.id in seen_theme_ids:
                    continue
                text = t.searchable_text or ""
                if len(text) > 120:
                    text = text[:120] + "..."
                canvas_items.append(CanvasSearchResult(
                    id=t.canvas_id * 100000 + t.id,
                    canvas_id=t.canvas_id,
                    canvas_name=canvas_name_map.get(t.canvas_id, ""),
                    match_type="theme_content",
                    match_text=text,
                    theme_id=t.id,
                    theme_name=t.name,
                ))

        total_canvases = len(canvas_items)
        response.canvases = CanvasSearchResults(
            count=total_canvases,
            items=canvas_items[:limit],
        )

    # Row 64: people, datasets and variables, by what they are called.
    names_limit = min(limit, NAME_RESULTS_SHOWN)
    if "participants" in requested_types:
        total, people = find_participants(db, project_id, q, names_limit)
        response.participants = ParticipantSearchResults(count=total, items=[
            ParticipantSearchResult(
                id=p.id, identifier=p.identifier, display_name=p.display_name, role=p.role,
            )
            for p in people
        ])

    if "datasets" in requested_types:
        total, datasets = find_datasets(db, project_id, q, names_limit)
        dataset_ids = [d.id for d in datasets]
        row_counts = dict(
            db.query(DatasetRow.dataset_id, func.count(DatasetRow.id))
            .filter(DatasetRow.dataset_id.in_(dataset_ids))
            .group_by(DatasetRow.dataset_id).all()
        ) if dataset_ids else {}
        column_counts = dict(
            db.query(DatasetColumn.dataset_id, func.count(DatasetColumn.id))
            .filter(DatasetColumn.dataset_id.in_(dataset_ids))
            .group_by(DatasetColumn.dataset_id).all()
        ) if dataset_ids else {}
        response.datasets = DatasetSearchResults(count=total, items=[
            DatasetSearchResult(
                id=d.id, name=d.name,
                row_count=row_counts.get(d.id, 0), column_count=column_counts.get(d.id, 0),
            )
            for d in datasets
        ])

    if "variables" in requested_types:
        total, variables = find_variables(db, project_id, q, names_limit)
        response.variables = VariableSearchResults(count=total, items=[
            VariableSearchResult(
                id=c.id, dataset_id=c.dataset_id, dataset_name=dataset_name,
                column_name=c.column_name, column_text=c.column_text, column_code=c.column_code,
            )
            for c, dataset_name in variables
        ])

    return response
