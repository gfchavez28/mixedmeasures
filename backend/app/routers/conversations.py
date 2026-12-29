import csv
import logging
import shutil
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, UploadFile, File, Form
from fastapi.concurrency import run_in_threadpool
from sqlalchemy.orm import Session
from sqlalchemy import func
import json

from ..config import get_media_dir
from ..database import get_db
from ..models.user import User
from ..models.conversation import Conversation
from ..models.segment import Segment
from ..models.speaker import Speaker
from ..models.code import Code, UNIVERSAL_CODES
from ..models.code_application import CodeApplication
from ..models.participant import Participant
from ..schemas.conversation import (
    ConversationUpdate,
    ConversationResponse,
    ConversationListResponse,
    CSVPreviewResponse,
    CSVImportRequest,
    SubtitlePreview,
    ConversationImportResponse
)
from ..auth import get_current_user
from ..services import media_storage
from ..services.audit import log_action
from ..services.canvas_quote_sources import follow_rename, quoted_as  # #2128
from ..services.deleted_source_audit import strip_deleted_conversation_words
from ..services.participant_scores import mark_participant_scores_stale
from ..services.csv_import import preview_csv, import_csv_to_segments
from ..services.dataset_import import CsvReadError
from ..services.subtitle_import import (
    SubtitleImportError,
    is_subtitle_upload,
    subtitles_to_csv_bytes,
)
from ..services.uploaded_text import UnreadableTextError
from ..services.coding_layers import layer_scope_filter
from ..services.coding_counts import (
    coded_segment_count as coded_segment_count_fn,
    coded_segment_counts,
    participant_segment_count,
    participant_segment_counts,
)
from .helpers import _get_project_or_404, read_upload_with_limit

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api/projects/{project_id}/conversations", tags=["conversations"])


def ensure_participant_for_speaker(
    db: Session, project_id: int, speaker: Speaker, name: str,
    *, confirmed_withdrawn: bool = False,
) -> str | None:
    """Auto-create or link Participant for non-facilitator speakers.

    #534: matching is trim-then-exact on Participant.identifier — the same rule
    dataset linking uses (services/participant_linking.py, DEC-2) — so a stray
    leading/trailing space in a CSV speaker label can't silently mint a
    duplicate participant. Case stays sensitive; a whitespace-only label
    identifies nobody and links nothing.

    Returns how the label matched — `tombstones.SPEAKER_MATCH_EXACT` or
    `SPEAKER_MATCH_FOLDED` (#1605, D237) — when the speaker was left UNLINKED
    because the project's withdrawal record names it (#1391 / #1472, D73–D74): by
    the withdrawn person's ID or by a name the project knew her by. The import says
    so, and says when capitals or spacing were ignored. Otherwise None. An existing
    participant holding the identifier is matched first, so someone reinstated
    under it (D12), or created by hand under one of her names, is linked.

    ``confirmed_withdrawn`` is the researcher's own answer (#2053, `POST …/speakers`): they
    were told the record remembers the name and said it is someone else. An import never
    passes it — nobody was asked.
    """
    if speaker.is_facilitator or speaker.participant_id is not None:
        return None
    name = name.strip()
    if not name:
        return None
    existing = db.query(Participant).filter(
        Participant.project_id == project_id,
        Participant.identifier == name,
    ).first()
    if existing:
        speaker.participant_id = existing.id
    else:
        # #1190 — never re-create a withdrawn participant from a speaker label; and
        # #1472 (D73) — nor from a NAME she was known by, which only this door reads.
        from ..models.project import Project
        from ..services import tombstones
        project_uuid = db.query(Project.project_uuid).filter(Project.id == project_id).scalar()
        match = tombstones.load(db, project_uuid).withdrawn_speaker_match(name)
        if match is not None and not confirmed_withdrawn:
            return match
        participant = Participant(
            project_id=project_id,
            identifier=name,
            display_name=name,
        )
        db.add(participant)
        db.flush()
        speaker.participant_id = participant.id
        if confirmed_withdrawn:
            # D12's marker, or every later merge would skip this person as her.
            tombstones.reinstate_if_withdrawn(db, project_id, participant)
    return None


def conversation_to_response(
    conversation: Conversation,
    db: Session,
    segment_count: int | None = None,
    coded_segment_count: int | None = None,
    speaker_count: int | None = None,
    code_count: int | None = None,
) -> ConversationResponse:
    """Convert Conversation model to response with counts.

    If segment_count and coded_segment_count are provided, use them directly.
    Otherwise, query the database (for single-conversation endpoints).
    Excludes soft-deleted segments (merged_into_id IS NOT NULL).
    """
    # #351/#352: counts exclude facilitator segments so the "X of Y coded"
    # gauges across all surfaces (overview, conversations list, TopRail) match
    # the CodingWorkbench's participant-only gauge. Both numerator and
    # denominator route through the shared source of truth (invariant J-A).
    if segment_count is None:
        segment_count = participant_segment_count(
            db, Segment.conversation_id, conversation.id
        )

    if coded_segment_count is None:
        coded_segment_count = coded_segment_count_fn(
            db, Segment.conversation_id, conversation.id, participant_only=True
        )

    if speaker_count is None:
        speaker_count = db.query(func.count(func.distinct(Segment.speaker_id))).filter(
            Segment.conversation_id == conversation.id,
            Segment.merged_into_id == None,
            Segment.split_into_id == None,
            Segment.speaker_id.isnot(None),
        ).scalar() or 0

    if code_count is None:
        code_count = db.query(func.count(func.distinct(CodeApplication.code_id))).join(
            Segment, Segment.id == CodeApplication.segment_id
        ).filter(
            Segment.conversation_id == conversation.id,
            Segment.merged_into_id == None,
            Segment.split_into_id == None,
            # #1029: PEOPLE's codes only — the human arm drops the derived consensus
            # layer AND a machine coder's labels, as the coded count beside it does.
            layer_scope_filter(),
        ).scalar() or 0

    # On-disk recording size + cache token (slab 5 storage / #549), single-
    # sourced with the media router + the observation response builder.
    media_size_bytes, media_version = media_storage.media_file_stat(
        conversation.project_id, media_storage.CONVERSATION,
        conversation.id, conversation.media_format,
    ) if conversation.media_filename else (None, None)

    return ConversationResponse(
        id=conversation.id,
        project_id=conversation.project_id,
        name=conversation.name,
        subject_id=conversation.subject_id,
        conversation_date=conversation.conversation_date,
        status=conversation.status,
        created_at=conversation.created_at,
        updated_at=conversation.updated_at,
        segment_count=segment_count,
        coded_segment_count=coded_segment_count,
        speaker_count=speaker_count,
        code_count=code_count,
        media_filename=conversation.media_filename,
        media_format=conversation.media_format,
        media_type=conversation.media_type,
        media_duration_seconds=conversation.media_duration_seconds,
        media_offset_seconds=conversation.media_offset_seconds,
        media_is_vbr=conversation.media_is_vbr,
        has_media=conversation.media_filename is not None,
        media_size_bytes=media_size_bytes,
        media_version=media_version,
    )


def ensure_universal_codes(db: Session, project_id: int) -> None:
    """Ensure universal codes exist for the project."""
    for code_data in UNIVERSAL_CODES:
        existing = db.query(Code).filter(
            Code.project_id == project_id,
            Code.numeric_id == code_data["numeric_id"]
        ).first()

        if not existing:
            code = Code(
                project_id=project_id,
                **code_data
            )
            db.add(code)

    db.commit()


@router.get("", response_model=ConversationListResponse)
def list_conversations(  # def, not async: #1463 D67 — test_endpoint_event_loop.py::MUST_BE_SYNC
    project_id: int,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db)
):
    """List all conversations in a project."""
    _get_project_or_404(db, project_id, user.id)

    conversations = db.query(Conversation).filter(
        Conversation.project_id == project_id
    ).order_by(Conversation.created_at.desc()).all()

    if not conversations:
        return ConversationListResponse(conversations=[], total=0)

    conversation_ids = [c.id for c in conversations]

    # Batch participant-segment + coded-segment counts via the shared source of
    # truth (invariant J-A; #351/#352 facilitator exclusion + universal exclusion).
    segment_counts = participant_segment_counts(
        db, Segment.conversation_id, conversation_ids
    )
    coded_counts = coded_segment_counts(
        db, Segment.conversation_id, conversation_ids, participant_only=True
    )

    # Batch query: speaker counts per conversation
    speaker_counts = dict(
        db.query(Segment.conversation_id, func.count(func.distinct(Segment.speaker_id)))
        .filter(
            Segment.conversation_id.in_(conversation_ids),
            Segment.merged_into_id == None,
            Segment.split_into_id == None,
            Segment.speaker_id.isnot(None),
        )
        .group_by(Segment.conversation_id)
        .all()
    )

    # Batch query: distinct code counts per conversation
    code_counts = dict(
        db.query(Segment.conversation_id, func.count(func.distinct(CodeApplication.code_id)))
        .join(CodeApplication, CodeApplication.segment_id == Segment.id)
        .filter(
            Segment.conversation_id.in_(conversation_ids),
            Segment.merged_into_id == None,
            Segment.split_into_id == None,
            # #1029: PEOPLE's codes only — the human arm drops the derived consensus
            # layer AND a machine coder's labels, as the coded count beside it does.
            layer_scope_filter(),
        )
        .group_by(Segment.conversation_id)
        .all()
    )

    return ConversationListResponse(
        conversations=[
            conversation_to_response(
                c, db,
                segment_count=segment_counts.get(c.id, 0),
                coded_segment_count=coded_counts.get(c.id, 0),
                speaker_count=speaker_counts.get(c.id, 0),
                code_count=code_counts.get(c.id, 0),
            )
            for c in conversations
        ],
        total=len(conversations)
    )


@router.post("/preview", response_model=CSVPreviewResponse)
async def preview_csv_upload(
    project_id: int,
    file: UploadFile = File(...),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
    subtitle_names: Annotated[list[str] | None, Form()] = None,
):
    """Preview a CSV file before importing."""
    _get_project_or_404(db, project_id, user.id)

    content = await read_upload_with_limit(file)
    # VTT/SRT transcripts (#524) convert to conversation-CSV at the boundary; the
    # converter emits UTF-8, so the words to check (#1233) come from ITS reading.
    subtitle = None
    subtitle_words: list[str] = []
    if is_subtitle_upload(file.filename):
        try:
            converted = await run_in_threadpool(
                subtitles_to_csv_bytes, content, subtitle_names or ())
        except SubtitleImportError as e:
            logger.warning("Subtitle parse failed: %s", e)
            raise HTTPException(status_code=400, detail=str(e))
        content, read = converted.csv, converted.read
        subtitle = SubtitlePreview(
            lines=len(read.cues),
            unnamed_lines=sum(not c["named"] for c in read.cues),
            possible_names=read.possible_names,
            warnings=read.left_out,
        )
        subtitle_words = read.words_to_check

    try:
        result = preview_csv(content)
    except (CsvReadError, UnreadableTextError) as e:
        # #1127: the reader's own sentence — which line, and what to fix — never the
        # generic one below, which named neither (#1083's defect, on this side too).
        raise HTTPException(status_code=400, detail=str(e))
    except (ValueError, csv.Error) as e:
        logger.warning("CSV parse failed: %s", e)
        raise HTTPException(status_code=400, detail="Unable to parse CSV file. Check the file format and try again.")

    return CSVPreviewResponse(
        headers=result.headers,
        sample_rows=result.sample_rows,
        total_rows=result.total_rows,
        unique_speakers=result.unique_speakers,
        detected_columns=result.detected_columns,
        unique_values_by_column=result.unique_values_by_column,
        overlong_records=result.overlong_records,
        words_to_check=subtitle_words or result.words_to_check,
        subtitle=subtitle,
    )


@router.post("/import", response_model=ConversationImportResponse)
async def import_csv(
    project_id: int,
    file: UploadFile = File(...),
    import_config: str = Form(...),  # JSON string of CSVImportRequest
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db)
):
    """Import a CSV file as a conversation."""
    _get_project_or_404(db, project_id, user.id)

    # Parse import config
    try:
        config = CSVImportRequest.model_validate(json.loads(import_config))
    except (json.JSONDecodeError, ValueError) as e:
        logger.warning("Invalid import config: %s", e)
        raise HTTPException(status_code=400, detail="Invalid import configuration.")

    content = await read_upload_with_limit(file)
    # VTT/SRT transcripts (#524): same boundary conversion as the preview. A file read
    # as Windows text (#1233) was said there, before the import; it is not said again.
    subtitle_warnings: list[str] = []
    if is_subtitle_upload(file.filename):
        try:
            converted = await run_in_threadpool(
                subtitles_to_csv_bytes, content, config.subtitle_names)
        except SubtitleImportError as e:
            logger.warning("Subtitle parse failed: %s", e)
            raise HTTPException(status_code=400, detail=str(e))
        content, subtitle_warnings = converted.csv, converted.read.left_out

    # Build speaker mapping dict
    speaker_mapping = {
        sm.original_label: sm.normalized_name
        for sm in config.speaker_mappings
    }

    # Build facilitator lookup
    facilitator_flags = {
        sm.original_label: sm.is_facilitator
        for sm in config.speaker_mappings
    }

    # Parse CSV. import_csv_to_segments returns (segments, warnings) — #356
    # surfaces import-time validation issues (backward timestamps) so the
    # researcher can fix them in the source CSV + re-import if they care.
    try:
        segments, warnings = import_csv_to_segments(
            content,
            config.column_mapping,
            speaker_mapping,
        )
    except (CsvReadError, UnreadableTextError) as e:
        raise HTTPException(status_code=400, detail=str(e))
    except (ValueError, csv.Error, KeyError) as e:
        logger.warning("CSV parse failed: %s", e)
        raise HTTPException(status_code=400, detail="Unable to parse CSV file. Check the file format and try again.")

    if not segments:
        raise HTTPException(status_code=400, detail="No segments found in CSV")
    warnings = [*subtitle_warnings, *warnings]  # missing words outrank times out of order

    # Ensure universal codes exist
    ensure_universal_codes(db, project_id)

    # Create conversation
    conversation = Conversation(
        project_id=project_id,
        name=config.name,
        subject_id=config.subject_id,
        conversation_date=config.conversation_date
    )
    db.add(conversation)
    db.flush()

    # Create or get speakers
    # Assign color indices based on speaker order in config
    speaker_cache = {}
    # #1391 / #1472 (D74) — the speakers the withdrawal record kept unlinked, by id
    # (two labels mapped onto one name are one speaker), each with how its label
    # matched (#1605, D237: the warning says when capitals or spacing were ignored).
    withdrawn_speakers: dict[int, str] = {}
    for i, sm in enumerate(config.speaker_mappings):
        # Check if speaker exists
        existing = db.query(Speaker).filter(
            Speaker.project_id == project_id,
            Speaker.name == sm.normalized_name
        ).first()

        if existing:
            # Update color_index if provided
            existing.color_index = sm.color_index if sm.color_index else i
            if sm.color is not None:
                existing.color = sm.color
            speaker_cache[sm.normalized_name] = existing
            match = ensure_participant_for_speaker(db, project_id, existing, sm.normalized_name)
            if match is not None:
                withdrawn_speakers[existing.id] = match
        else:
            speaker = Speaker(
                project_id=project_id,
                name=sm.normalized_name,  # never the file's own label beside it (#2052)
                is_facilitator=1 if sm.is_facilitator else 0,
                color_index=sm.color_index if sm.color_index else i,
                color=sm.color,
            )
            db.add(speaker)
            db.flush()
            speaker_cache[sm.normalized_name] = speaker
            match = ensure_participant_for_speaker(db, project_id, speaker, sm.normalized_name)
            if match is not None:
                withdrawn_speakers[speaker.id] = match
    if withdrawn_speakers:
        # First: it is about consent, the rest are about the file's timestamps.
        from ..services.tombstones import SPEAKER_MATCH_FOLDED, withdrawn_speaker_warning
        folded = sum(1 for m in withdrawn_speakers.values() if m == SPEAKER_MATCH_FOLDED)
        warnings = [withdrawn_speaker_warning(len(withdrawn_speakers), folded), *warnings]

    # Create segments
    for seg in segments:
        speaker = speaker_cache.get(seg.speaker_label)

        segment = Segment(
            conversation_id=conversation.id,
            speaker_id=speaker.id if speaker else None,
            sequence_order=seg.sequence_order,
            start_time=seg.start_time,
            end_time=seg.end_time,
            text=seg.text,
            word_count=len(seg.text.split()) if seg.text and seg.text.strip() else 0,
        )
        db.add(segment)

    # D408 — more of these people's material, none of it finished.
    if any(s.participant_id is not None for s in speaker_cache.values()):
        mark_participant_scores_stale(db, project_id)

    log_action(
        db,
        action="imported",
        entity_type="conversation",
        entity_id=conversation.id,
        user_id=user.id,
        project_id=project_id,
        details={
            "name": conversation.name,
            "segment_count": len(segments)
        }
    )
    db.commit()
    db.refresh(conversation)

    # #356: wrap response so import-time warnings reach the UI without
    # polluting bare ConversationResponse (which is also returned by
    # GET /conversations/{id} where warnings would always be empty).
    return ConversationImportResponse(
        conversation=conversation_to_response(conversation, db),
        warnings=warnings,
    )


@router.get("/{conversation_id}", response_model=ConversationResponse)
async def get_conversation(
    project_id: int,
    conversation_id: int,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db)
):
    """Get a conversation by ID."""
    _get_project_or_404(db, project_id, user.id)
    conversation = db.query(Conversation).filter(
        Conversation.id == conversation_id,
        Conversation.project_id == project_id
    ).first()

    if not conversation:
        raise HTTPException(status_code=404, detail="Conversation not found")

    return conversation_to_response(conversation, db)


@router.patch("/{conversation_id}", response_model=ConversationResponse)
async def update_conversation(
    project_id: int,
    conversation_id: int,
    data: ConversationUpdate,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db)
):
    """Update a conversation."""
    _get_project_or_404(db, project_id, user.id)
    conversation = db.query(Conversation).filter(
        Conversation.id == conversation_id,
        Conversation.project_id == project_id
    ).first()

    if not conversation:
        raise HTTPException(status_code=404, detail="Conversation not found")

    was = quoted_as(conversation)
    update_data = data.model_dump(exclude_unset=True)
    for field, value in update_data.items():
        setattr(conversation, field, value)
    follow_rename(db, project_id, conversation, was)

    log_action(
        db,
        action="updated",
        entity_type="conversation",
        entity_id=conversation.id,
        user_id=user.id,
        project_id=project_id,
        details=update_data
    )
    db.commit()
    db.refresh(conversation)

    return conversation_to_response(conversation, db)


@router.delete("/{conversation_id}")
async def delete_conversation(
    project_id: int,
    conversation_id: int,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db)
):
    """Delete a conversation and all associated data."""
    _get_project_or_404(db, project_id, user.id)
    conversation = db.query(Conversation).filter(
        Conversation.id == conversation_id,
        Conversation.project_id == project_id
    ).first()

    if not conversation:
        raise HTTPException(status_code=404, detail="Conversation not found")

    conversation_name = conversation.name

    # #1546 (D157) — its turns' edit wording leaves the audit trail with them: after
    # the delete nothing links those entries to the people who spoke, so a later
    # withdrawal could not find them, and the next turn given an id inherited them.
    strip_deleted_conversation_words(db, project_id, conversation.id)

    log_action(
        db,
        action="deleted",
        entity_type="conversation",
        entity_id=conversation.id,
        user_id=user.id,
        project_id=project_id,
        details={"name": conversation_name}
    )

    db.delete(conversation)
    mark_participant_scores_stale(db, project_id)  # D408 — its codings went with it
    db.commit()

    # Clean up media files on disk (populated when audio/video is attached)
    media_dir = get_media_dir() / str(project_id) / str(conversation_id)
    try:
        if media_dir.is_dir():
            shutil.rmtree(media_dir)
    except Exception:
        logger.warning("Failed to clean up media files at %s", media_dir)

    return {"status": "ok", "deleted_id": conversation_id}
