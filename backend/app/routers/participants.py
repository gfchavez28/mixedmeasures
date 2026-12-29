import logging
from collections import defaultdict
from pathlib import Path

from fastapi import APIRouter, Depends, HTTPException, Response
from sqlalchemy.orm import Session, joinedload
from sqlalchemy import select

from ..database import get_db
from ..models.user import User
from ..models.participant import Participant
from ..models.speaker import Speaker
from ..models.segment import Segment
from ..models.conversation import Conversation
from ..models.document import Document
from ..models.dataset import (
    DatasetRow as DatasetRowModel,
    DatasetColumn,
    DatasetValue,
    Dataset,
    PARTICIPANT_PROFILE_TYPES,
)
from ..schemas.participant import (
    ParticipantCreate,
    ParticipantUpdate,
    ParticipantResponse,
    ParticipantDetailResponse,
    ParticipantListResponse,
    LinkedSpeakerInfo,
    LinkedDocumentInfo,
    LinkedConversationRef,
    DatasetRowInfo,
    LinkedDemographicValue,
    LinkDatasetRowRequest,
    UnlinkDatasetRowRequest,
    WithdrawalReportResponse,
    ParticipantCodesResponse,
    ParticipantCodeCountsResponse,
)
from ..services.code_analysis import comparison_grouping_columns
from ..services.participant_codes import ROLE, codes_by_group, person_codes
from ..services.participant_table_freshness import reads_out_of_date_table
from ..services.tombstones import reinstate_if_withdrawn, withdrawn_identifier_refusal
from ..services.withdrawal_report import build_withdrawal_report, copies_elsewhere
from ..services.withdrawal_redaction import apply_withdrawal
from ..services.canvas_embed_scrub import (
    ACT_DELETE,
    ACT_REPORT,
    ACT_WITHDRAWAL,
    CanvasScrubError,
    check_canvas_copies,
    scrub_misfit_cases,
)
from ..services.backup import (
    DatabaseBusyError,
    DatabaseDamagedError,
    create_backup,
    damaged_database_way_back,
)
from ..config import get_documents_dir, get_media_dir, get_backup_dir, get_settings
from ..auth import get_current_user
from ..services.audit import log_action
from ..services.combined_speakers import rename_combined_speakers
from ..services.participant_memos import keep_memos_of_deleted_person
from ..services.participant_scores import mark_participant_scores_stale
from ..services.staleness import mark_person_grouped_metrics_stale
from ..services.participant_dataset import (
    ACTION_LINK_PARTICIPANTS,
    managed_dataset_refusal,
    managed_kind_refusal,
    relabel_participant,
)

logger = logging.getLogger(__name__)
from ..services.participant_linking import auto_fill_role_from_linked_row
from .helpers import _get_project_or_404, parse_int_list, visible_segment_filter
from ..services.participant_scores import withheld_rating_column_ids

router = APIRouter(tags=["participants"])


def participant_to_response(
    participant: Participant, db: Session
) -> ParticipantResponse:
    """Convert Participant model to response with linked speaker/conversation info."""
    # Build linked speakers
    linked_speakers = []
    speaker_ids = [s.id for s in participant.speakers]

    # Batch query: conversations (id + name) per speaker (avoids N+1).
    # #422b: carry the id so the frontend can link each conversation; dedup by
    # conversation id (a speaker spans a conversation via many segments).
    convs_by_speaker: dict[int, list[LinkedConversationRef]] = {sid: [] for sid in speaker_ids}
    if speaker_ids:
        rows = db.execute(
            select(Segment.speaker_id, Conversation.id, Conversation.name)
            .join(Conversation, Segment.conversation_id == Conversation.id)
            .where(Segment.speaker_id.in_(speaker_ids))
            .where(*visible_segment_filter())
            .distinct()
            # By id, as `participant_list_payload` orders them (#1047).
            .order_by(Segment.speaker_id, Conversation.id)
        ).all()
        seen_conv_ids: dict[int, set[int]] = {sid: set() for sid in speaker_ids}
        for speaker_id, conv_id, conv_name in rows:
            if conv_id not in seen_conv_ids[speaker_id]:
                seen_conv_ids[speaker_id].add(conv_id)
                convs_by_speaker[speaker_id].append(
                    LinkedConversationRef(id=conv_id, name=conv_name)
                )

    for speaker in participant.speakers:
        linked_speakers.append(
            LinkedSpeakerInfo(
                speaker_id=speaker.id,
                speaker_name=speaker.name,
                is_facilitator=bool(speaker.is_facilitator),
                conversations=convs_by_speaker.get(speaker.id, []),
                color_index=speaker.color_index or 0,
                color=speaker.color,
            )
        )

    # Build dataset rows
    dataset_rows = []
    for dr in participant.dataset_rows:
        dataset_rows.append(
            DatasetRowInfo(
                id=dr.id,
                dataset_name=dr.dataset.name if dr.dataset else "Unknown",
                dataset_id=dr.dataset_id,
                row_identifier=dr.row_identifier,
                submitted_at=dr.submitted_at,
                link_refusal=managed_dataset_refusal(dr.dataset, ACTION_LINK_PARTICIPANTS),
            )
        )

    # Build linked documents (row 46). Unbounded per participant by design —
    # `Document.participant_id` carries no unique index, unlike the dataset-row
    # link above it, so successive workplans about one person all land here.
    linked_documents = [
        LinkedDocumentInfo(id=doc.id, name=doc.name, source_format=doc.source_format)
        for doc in participant.documents
    ]

    return ParticipantResponse(
        id=participant.id,
        project_id=participant.project_id,
        identifier=participant.identifier,
        display_name=participant.display_name,
        role=participant.role,
        demographics=participant.demographics,
        role_auto_filled_from=participant.role_auto_filled_from,
        created_at=participant.created_at,
        updated_at=participant.updated_at,
        linked_speakers=linked_speakers,
        dataset_rows=dataset_rows,
        linked_documents=linked_documents,
    )


def _build_linked_demographics(
    participant: Participant, db: Session, coder_ids: list[int] | None = None,
) -> list[LinkedDemographicValue]:
    """Query linked-row column values across all of the participant's linked
    rows.

    #353: widened from "DEMOGRAPHIC type only" to "any non-text column
    unless opted out via `show_in_participant_profile`". The participant→
    row link is an explicit user action; the expected next behavior is
    "show me what's in that row" rather than "show me only the columns
    you happened to type as demographic" (which auto-detect almost never
    picks for non-survey datasets like School Profiles).

    Field name `linked_demographics` retained for backwards-compat —
    the schema contract stays valid; just the included set is broader.
    """
    linked_row_ids = [dr.id for dr in participant.dataset_rows]
    if not linked_row_ids:
        return []

    # #353: include any non-text column the researcher hasn't opted out of.
    # OPEN_TEXT (verbatim comments), SKIP (ignored at import) and IDENTIFIER (the
    # link itself) stay out. The set is `models/dataset.py::PARTICIPANT_PROFILE_TYPES`,
    # which the Data view's *Show in participant profile* offering reads too (#1762 DW-2).
    surfaced_cols = (
        db.query(DatasetColumn)
        .filter(
            DatasetColumn.dataset_id.in_(
                [dr.dataset_id for dr in participant.dataset_rows]
            ),
            DatasetColumn.column_type.in_(sorted(PARTICIPANT_PROFILE_TYPES)),
            DatasetColumn.show_in_participant_profile == True,  # noqa: E712 -- SQLAlchemy column comparison
        )
        .all()
    )
    # #1608 — a person's scores are the participant table's rating columns: while
    # blind (``coder_ids``) the profile leaves them out, as the Data view does.
    if coder_ids:
        withheld: set[int] = set()
        for dr in participant.dataset_rows:
            withheld |= withheld_rating_column_ids(db, dr.dataset, coder_ids)
        surfaced_cols = [c for c in surfaced_cols if c.id not in withheld]
    if not surfaced_cols:
        return []

    surfaced_col_ids = [c.id for c in surfaced_cols]
    values = (
        db.query(DatasetValue)
        .filter(
            DatasetValue.row_id.in_(linked_row_ids),
            DatasetValue.column_id.in_(surfaced_col_ids),
        )
        .all()
    )

    val_map = {(v.row_id, v.column_id): v.value_text for v in values}

    ds_map = {
        dr.dataset_id: (dr.dataset.name if dr.dataset else "Unknown")
        for dr in participant.dataset_rows
    }
    row_dataset_map = {dr.id: dr.dataset_id for dr in participant.dataset_rows}

    linked_demographics = []
    for col in surfaced_cols:
        for row_id in linked_row_ids:
            if row_dataset_map.get(row_id) != col.dataset_id:
                continue
            val = val_map.get((row_id, col.id))
            linked_demographics.append(
                LinkedDemographicValue(
                    column_id=col.id,
                    column_text=col.column_text,
                    demographic_subtype=col.demographic_subtype,
                    value=val,
                    dataset_name=ds_map.get(col.dataset_id, "Unknown"),
                    dataset_id=col.dataset_id,
                    column_type=col.column_type.value,  # #353 — frontend formats by type
                )
            )

    return linked_demographics


def _participant_to_detail(
    participant: Participant, db: Session, coder_ids: list[int] | None = None,
) -> ParticipantDetailResponse:
    """Build full detail response with demographics."""
    base = participant_to_response(participant, db)
    linked_demographics = _build_linked_demographics(participant, db, coder_ids)
    return ParticipantDetailResponse(
        **base.model_dump(),
        linked_demographics=linked_demographics,
    )


def _load_participant_with_relations(
    db: Session, participant_id: int
) -> Participant | None:
    """Load participant with eager-loaded speakers, dataset rows and documents."""
    return (
        db.query(Participant)
        .options(
            joinedload(Participant.speakers),
            joinedload(Participant.dataset_rows).joinedload(
                DatasetRowModel.dataset
            ),
            # Row 46 — `participant_to_response` iterates this; without the
            # eager load the detail endpoint takes an extra query per read.
            joinedload(Participant.documents),
        )
        .filter(Participant.id == participant_id)
        .first()
    )


def participant_list_payload(db: Session, project_id: int) -> list[dict]:
    """Every participant of a project, in `ParticipantResponse`'s shape, from
    five set-based reads (#1047).

    🔴 **The list's own builder, and `participant_to_response` stays the ONE
    for a single participant.** The list used to call that per participant over
    an ORM load with three joined collections — MEASURED on BES's 122,382
    participants: 10.1 s to load, 2.8 s to build, 15.1 s end to end with every
    other request held behind it. And the single builder queries each linked
    speaker's conversations PER PARTICIPANT, so a project whose speakers are
    linked paid one query per person on top.

    ⚠️ **Two builders of one shape is #542b's risk**, so
    `tests/test_participant_list.py` pins them to each other on a fixture that
    reaches every field (speakers over two conversations and a merged-away
    segment, a dataset row, a document, and a participant with none).

    Every read is scoped by JOINING to this project's participants — the same
    rows the ORM relationships would reach — never by an id list: the lists here
    grow with the participants (the internal design notes). Order within a
    participant is by id.
    """
    member = Participant.project_id == project_id

    conversations: dict[int, list[dict]] = defaultdict(list)
    for speaker_id, conv_id, conv_name in db.execute(
        select(Segment.speaker_id, Conversation.id, Conversation.name)
        .join(Conversation, Segment.conversation_id == Conversation.id)
        .join(Speaker, Speaker.id == Segment.speaker_id)
        .join(Participant, Participant.id == Speaker.participant_id)
        .where(member, *visible_segment_filter())
        .distinct()
        .order_by(Segment.speaker_id, Conversation.id)
    ):
        conversations[speaker_id].append({"id": conv_id, "name": conv_name})

    speakers: dict[int, list[dict]] = defaultdict(list)
    for speaker_id, participant_id, name, facilitator, color_index, color in db.execute(
        select(
            Speaker.id, Speaker.participant_id, Speaker.name,
            Speaker.is_facilitator, Speaker.color_index, Speaker.color,
        )
        .join(Participant, Participant.id == Speaker.participant_id)
        .where(member)
        .order_by(Speaker.id)
    ):
        speakers[participant_id].append({
            "speaker_id": speaker_id,
            "speaker_name": name,
            "is_facilitator": bool(facilitator),
            "conversations": conversations.get(speaker_id, []),
            "color_index": color_index or 0,
            "color": color,
        })

    dataset_rows: dict[int, list[dict]] = defaultdict(list)
    for (
        row_id, participant_id, dataset_id, dataset_name, row_identifier, submitted_at,
        managed_kind,
    ) in db.execute(
        select(
            DatasetRowModel.id, DatasetRowModel.participant_id, Dataset.id, Dataset.name,
            DatasetRowModel.row_identifier, DatasetRowModel.submitted_at,
            Dataset.managed_kind,
        )
        .join(Participant, Participant.id == DatasetRowModel.participant_id)
        .join(Dataset, Dataset.id == DatasetRowModel.dataset_id)
        .where(member)
        .order_by(DatasetRowModel.id)
    ):
        dataset_rows[participant_id].append({
            "id": row_id,
            "dataset_name": dataset_name,
            "dataset_id": dataset_id,
            "row_identifier": row_identifier,
            "submitted_at": submitted_at,
            "link_refusal": managed_kind_refusal(managed_kind, ACTION_LINK_PARTICIPANTS),
        })

    documents: dict[int, list[dict]] = defaultdict(list)
    for doc_id, participant_id, name, source_format in db.execute(
        select(Document.id, Document.participant_id, Document.name, Document.source_format)
        .join(Participant, Participant.id == Document.participant_id)
        .where(member)
        .order_by(Document.id)
    ):
        documents[participant_id].append(
            {"id": doc_id, "name": name, "source_format": source_format}
        )

    return [
        {
            "id": pid,
            "project_id": project_id,
            "identifier": identifier,
            "display_name": display_name,
            "role": role,
            "demographics": demographics,
            "role_auto_filled_from": role_auto_filled_from,
            "created_at": created_at,
            "updated_at": updated_at,
            "linked_speakers": speakers.get(pid, []),
            "dataset_rows": dataset_rows.get(pid, []),
            "linked_documents": documents.get(pid, []),
        }
        for (
            pid, identifier, display_name, role, demographics,
            role_auto_filled_from, created_at, updated_at,
        ) in db.execute(
            select(
                Participant.id, Participant.identifier, Participant.display_name,
                Participant.role, Participant.demographics,
                Participant.role_auto_filled_from,
                Participant.created_at, Participant.updated_at,
            )
            .where(member)
            .order_by(Participant.identifier)
        )
    ]


@router.get(
    "/api/projects/{project_id}/participants",
    response_model=ParticipantListResponse,
)
def list_participants(
    project_id: int,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """List all participants for a project with linked speaker info.

    ⚠️ **Plain `def` (#837's rule, #1047).** It awaits nothing, and as
    `async def` its whole build ran ON the event loop: MEASURED on BES's
    122,382 participants, 15.1 s with `/health` held for 14.9 s — the stale
    Datasets list the developer saw after a large linked import. Pinned in
    `test_endpoint_event_loop.py::MUST_BE_SYNC`.

    ⚠️ **Validated ONCE and serialised ONCE.** Returned as a model, FastAPI
    dumped it, validated it against `response_model` and serialised it again
    (1.8 s of the 15.1 s); this validates the payload through the same schema
    — so a missing or extra field still fails, and a timestamp still gets its
    `UTCTimestamp` — and returns the JSON it produces.
    """
    _get_project_or_404(db, project_id, user.id)

    payload = participant_list_payload(db, project_id)
    body = ParticipantListResponse.model_validate(
        {"participants": payload, "total": len(payload)}
    )
    return Response(content=body.model_dump_json(), media_type="application/json")


@router.post(
    "/api/projects/{project_id}/participants",
    response_model=ParticipantResponse,
)
async def create_participant(
    project_id: int,
    data: ParticipantCreate,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Create a new participant."""
    _get_project_or_404(db, project_id, user.id)

    # Check for duplicate identifier
    existing = (
        db.query(Participant)
        .filter(
            Participant.project_id == project_id,
            Participant.identifier == data.identifier,
        )
        .first()
    )
    if existing:
        raise HTTPException(
            status_code=409,
            detail=f"Participant with identifier '{data.identifier}' already exists in this project",
        )
    # #1190 D12 — a withdrawn identifier is not re-created by one click (the grid's
    # create is one). After the duplicate check: a live participant holding it is
    # someone the researcher already reinstated, and that is the 409 above.
    refusal = withdrawn_identifier_refusal(
        db, project_id, data.identifier, confirmed=data.confirm_withdrawn,
    )
    if refusal is not None:
        raise HTTPException(status_code=409, detail=refusal)

    participant = Participant(
        project_id=project_id,
        identifier=data.identifier,
        display_name=data.display_name,
        role=data.role,
        demographics=data.demographics,
    )
    db.add(participant)
    db.flush()
    reinstated = reinstate_if_withdrawn(db, project_id, participant)
    mark_participant_scores_stale(db, project_id)  # D408 — the table has no record of them yet

    log_action(
        db,
        action="created",
        entity_type="participant",
        entity_id=participant.id,
        user_id=user.id,
        project_id=project_id,
        # No name: one written here outlives an ID typed over it (#2091). `entity_id` says who.
        details={"reinstated_withdrawn_identifier": True} if reinstated else None,
    )
    db.commit()
    db.refresh(participant)

    return participant_to_response(participant, db)


@router.get(
    "/api/projects/{project_id}/participants/{participant_id}",
    response_model=ParticipantDetailResponse,
)
async def get_participant(
    project_id: int,
    participant_id: int,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
    # #1608 — bare default, LAST; the Participants page sends it while blind.
    coder_ids: str | None = None,
):
    """Get a single participant with full details including linked demographics."""
    _get_project_or_404(db, project_id, user.id)
    participant = _load_participant_with_relations(db, participant_id)
    if not participant or participant.project_id != project_id:
        raise HTTPException(status_code=404, detail="Participant not found")

    return _participant_to_detail(participant, db, parse_int_list(coder_ids))


@router.get(
    "/api/projects/{project_id}/participants/{participant_id}/codes",
    response_model=ParticipantCodesResponse,
)
def get_participant_codes(  # def, not async: MUST_BE_SYNC
    project_id: int,
    participant_id: int,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
    # The viewer's id, sent only while colleagues' coding is hidden. Bare default, LAST.
    coder_ids: str | None = None,
):
    """The codes on this person's words (row 63, D420)."""
    _get_project_or_404(db, project_id, user.id)
    if not db.query(Participant.id).filter(
        Participant.id == participant_id, Participant.project_id == project_id,
    ).first():
        raise HTTPException(status_code=404, detail="Participant not found")
    return person_codes(db, project_id, participant_id, coder_ids=parse_int_list(coder_ids))


@router.get(
    "/api/projects/{project_id}/participant-code-counts",
    response_model=ParticipantCodeCountsResponse,
)
def get_participant_code_counts(  # def, not async: MUST_BE_SYNC
    project_id: int,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
    # As above. Bare default, LAST.
    coder_ids: str | None = None,
):
    """How many people each code was applied to: everyone, and each role. Asked once for the
    whole page, never per person (`services/participant_codes.py`)."""
    _get_project_or_404(db, project_id, user.id)
    return {
        **codes_by_group(db, project_id, coder_ids=parse_int_list(coder_ids)),
        "participant_table_out_of_date": reads_out_of_date_table(
            db, project_id,
            column_ids=[c.id for c in comparison_grouping_columns(db, project_id, ROLE, None)]),
    }


@router.patch(
    "/api/projects/{project_id}/participants/{participant_id}",
    response_model=ParticipantResponse,
)
async def update_participant(
    project_id: int,
    participant_id: int,
    data: ParticipantUpdate,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Update a participant."""
    _get_project_or_404(db, project_id, user.id)
    participant = (
        db.query(Participant)
        .filter(Participant.id == participant_id, Participant.project_id == project_id)
        .first()
    )
    if not participant:
        raise HTTPException(status_code=404, detail="Participant not found")

    update_data = data.model_dump(exclude_unset=True)
    confirm_withdrawn = bool(update_data.pop("confirm_withdrawn", False))
    renamed = (
        "identifier" in update_data and update_data["identifier"] != participant.identifier
    )

    # Check identifier uniqueness if changing
    if renamed:
        existing = (
            db.query(Participant)
            .filter(
                Participant.project_id == participant.project_id,
                Participant.identifier == update_data["identifier"],
                Participant.id != participant.id,
            )
            .first()
        )
        if existing:
            raise HTTPException(
                status_code=409,
                detail=f"Participant with identifier '{update_data['identifier']}' already exists",
            )
        # #1190 D12 — a rename TO a withdrawn identifier is the create's question:
        # carried by another participant, the identifier would make every later merge
        # skip them and every coding copy of the project refuse.
        refusal = withdrawn_identifier_refusal(
            db, participant.project_id, update_data["identifier"], confirmed=confirm_withdrawn,
        )
        if refusal is not None:
            raise HTTPException(status_code=409, detail=refusal)

    # Track if role is being manually changed (clear auto-fill provenance)
    role_changed = "role" in update_data and update_data["role"] != participant.role

    # #2091 — the audit entry says WHICH fields changed, and the role's new value. Never what a
    # name became: it would stay there after an ID is typed over it. The page sends every field
    # each time, so what was sent says nothing; what differs does.
    audit: dict = {"changed": sorted(
        f for f, value in update_data.items() if value != getattr(participant, f))}
    if role_changed:
        audit["role"] = update_data["role"]

    for field, value in update_data.items():
        setattr(participant, field, value)

    if role_changed:
        participant.role_auto_filled_from = None

    if renamed and reinstate_if_withdrawn(db, participant.project_id, participant):
        audit["reinstated_withdrawn_identifier"] = True

    # Propagate name changes to linked speakers
    if "display_name" in update_data or "identifier" in update_data:
        new_speaker_name = participant.display_name or participant.identifier
        linked_speakers = (
            db.query(Speaker)
            .filter(Speaker.participant_id == participant.id)
            .all()
        )
        names_before = {speaker.id: speaker.name for speaker in linked_speakers}
        for speaker in linked_speakers:
            speaker.name = new_speaker_name
        # #1376 — "Maria & Sam" is a speaker of its own, linked to nobody. The audit entry
        # says how many moved, never the name that was replaced.
        combined = rename_combined_speakers(db, participant.project_id, names_before)
        if combined:
            audit["combined_speakers_renamed"] = combined

    # #2055 — and their record in the participant table, which used to keep the old ID until
    # somebody refreshed the table.
    if renamed and relabel_participant(db, participant):
        audit["participant_table_relabelled"] = True

    log_action(
        db,
        action="updated",
        entity_type="participant",
        entity_id=participant.id,
        user_id=user.id,
        project_id=participant.project_id,
        details=audit,
    )
    db.commit()
    db.refresh(participant)

    return participant_to_response(participant, db)


@router.post(
    "/api/projects/{project_id}/participants/{participant_id}/link-dataset-row",
    response_model=ParticipantDetailResponse,
)
async def link_dataset_row(
    project_id: int,
    participant_id: int,
    req: LinkDatasetRowRequest,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Link a participant to a dataset row."""
    _get_project_or_404(db, project_id, user.id)
    participant = (
        db.query(Participant)
        .filter(Participant.id == participant_id, Participant.project_id == project_id)
        .first()
    )
    if not participant:
        raise HTTPException(status_code=404, detail="Participant not found")

    # Verify row exists and belongs to specified dataset
    row = (
        db.query(DatasetRowModel)
        .filter(
            DatasetRowModel.id == req.row_id,
            DatasetRowModel.dataset_id == req.dataset_id,
        )
        .first()
    )
    if not row:
        raise HTTPException(status_code=404, detail="Dataset row not found")

    # Verify dataset belongs to same project
    dataset = (
        db.query(Dataset)
        .filter(
            Dataset.id == req.dataset_id,
            Dataset.project_id == participant.project_id,
        )
        .first()
    )
    if not dataset:
        raise HTTPException(
            status_code=404,
            detail="Dataset not found in this project",
        )
    # 🔴 #1157 — a table the tool keeps in step with the participants links itself
    # ("locked spine, open columns", `backend-invariants.md` §5b). The dataset
    # router's three link doors asked; this one did not.
    refusal = managed_dataset_refusal(dataset, ACTION_LINK_PARTICIPANTS)
    if refusal is not None:
        raise HTTPException(status_code=409, detail=refusal)

    # Check participant not already linked to another row in this dataset
    existing_link = (
        db.query(DatasetRowModel)
        .filter(
            DatasetRowModel.dataset_id == req.dataset_id,
            DatasetRowModel.participant_id == participant_id,
        )
        .first()
    )
    if existing_link:
        raise HTTPException(
            status_code=409,
            detail=f"Participant already linked to {existing_link.row_identifier or 'a row'} in this dataset",
        )

    # Check row not already linked to another participant
    if row.participant_id is not None and row.participant_id != participant_id:
        other = db.query(Participant).filter(Participant.id == row.participant_id).first()
        other_name = (other.display_name or other.identifier) if other else "another participant"
        raise HTTPException(
            status_code=409,
            detail=f"Row already linked to {other_name}",
        )

    row.participant_id = participant_id
    auto_fill_role_from_linked_row(db, participant, row)
    # Row 45 step 4 — a link is a SCORE input: it decides which coded passages
    # reach this person. This whole class is invisible to any rating-write
    # trigger, which is why the freshness marker is a pair and the timestamp is
    # the half that can be trusted.
    mark_participant_scores_stale(db, project_id)
    mark_person_grouped_metrics_stale(db, project_id, [row.dataset_id])

    log_action(
        db,
        action="linked_participant",
        entity_type="dataset_row",
        entity_id=row.id,
        user_id=user.id,
        project_id=participant.project_id,
        details={
            "dataset_id": req.dataset_id,
            "participant_id": participant_id,
        },
    )
    db.commit()

    # Reload with relations for full detail response
    participant = _load_participant_with_relations(db, participant_id)
    return _participant_to_detail(participant, db)


@router.post(
    "/api/projects/{project_id}/participants/{participant_id}/unlink-dataset-row",
    response_model=ParticipantDetailResponse,
)
async def unlink_dataset_row(
    project_id: int,
    participant_id: int,
    req: UnlinkDatasetRowRequest,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Unlink a dataset row from a participant."""
    _get_project_or_404(db, project_id, user.id)
    participant = (
        db.query(Participant)
        .filter(Participant.id == participant_id, Participant.project_id == project_id)
        .first()
    )
    if not participant:
        raise HTTPException(status_code=404, detail="Participant not found")

    row = (
        db.query(DatasetRowModel)
        .filter(DatasetRowModel.id == req.row_id)
        .first()
    )
    if not row:
        raise HTTPException(status_code=404, detail="Dataset row not found")

    if row.participant_id != participant_id:
        raise HTTPException(
            status_code=409,
            detail="Row is not linked to this participant",
        )
    # 🔴 #1157 — on the participant table this is not an unlink but a DELETE with a
    # delay: the next refresh reaps the row (`sync_rows` step 2), inserts a fresh
    # one, and every value typed into the researcher's own variables is gone. The
    # panel offered it; nothing refused it. Measured on a scratch install
    # 2026-10-08 — the typed text left the database.
    refusal = managed_dataset_refusal(row.dataset, ACTION_LINK_PARTICIPANTS)
    if refusal is not None:
        raise HTTPException(status_code=409, detail=refusal)

    row.participant_id = None
    # Row 45 step 4 — a link is a SCORE input: it decides which coded passages
    # reach this person. This whole class is invisible to any rating-write
    # trigger, which is why the freshness marker is a pair and the timestamp is
    # the half that can be trusted.
    mark_participant_scores_stale(db, project_id)
    mark_person_grouped_metrics_stale(db, project_id, [row.dataset_id])

    log_action(
        db,
        action="unlinked_participant",
        entity_type="dataset_row",
        entity_id=row.id,
        user_id=user.id,
        project_id=participant.project_id,
        details={
            "dataset_id": row.dataset_id,
            "participant_id": participant_id,
        },
    )
    db.commit()

    # Reload with relations for full detail response
    participant = _load_participant_with_relations(db, participant_id)
    return _participant_to_detail(participant, db)


@router.get(
    "/api/projects/{project_id}/participants/{participant_id}/withdrawal-report",
    response_model=WithdrawalReportResponse,
)
def get_withdrawal_report(  # def, not async: it walks the project's canvas — MUST_BE_SYNC
    project_id: int,
    participant_id: int,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """What would have to be removed to honour this participant's withdrawal — #702(2).

    #1676 D362: `def` — the report parses every canvas copy (once since D362), which as an
    `async def` ran on the event loop on every participant panel open (4.5 s on the slice 2
    build's heavy canvas, during which no other request was answered).

    🔴 **Built before the cascade delete, deliberately.** The hard part of a
    withdrawal request is FINDING the data, not deleting it — and deleting the
    participant record first makes it harder, because that destroys the link
    this report walks. So the first tool is the one that answers "what would I
    have to remove?" while the answer is still knowable.

    ⛔ Read-only. It changes nothing, and the orphaning default is unchanged.

    ⚠️ **No `log_action` call**, deliberately: a GET stays free of side effects.
    The audit-log spine is there for the DELETE that step (3) will add — the act
    worth recording is the removal, not the reading.

    ⚠️ This is a code-level reachability report, **not legal advice**; a
    compliance reviewer owns the conclusion.
    """
    _get_project_or_404(db, project_id, user.id)
    participant = (
        db.query(Participant)
        .filter(Participant.id == participant_id, Participant.project_id == project_id)
        .first()
    )
    if not participant:
        raise HTTPException(status_code=404, detail="Participant not found")

    # #1667 (D340) — a canvas copy the report cannot read is REFUSED in a sentence that names it,
    # as the delete and the withdrawal refuse it: the confirms show a refusal's words through
    # `LoadState` and keep their act unavailable. Uncaught, it was a 500 — "Something went
    # wrong" — and the researcher could not tell which copy stood in the way.
    try:
        return build_withdrawal_report(db, participant, act=ACT_REPORT).to_dict()
    except CanvasScrubError as exc:
        raise HTTPException(status_code=409, detail=str(exc))


@router.delete("/api/projects/{project_id}/participants/{participant_id}")
def delete_participant(  # def, not async: the misfit scrub walks the project's canvas — MUST_BE_SYNC
    project_id: int,
    participant_id: int,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Delete a participant. Speaker.participant_id will be set to NULL via ondelete='SET NULL'."""
    _get_project_or_404(db, project_id, user.id)
    participant = (
        db.query(Participant)
        .filter(Participant.id == participant_id, Participant.project_id == project_id)
        .first()
    )
    if not participant:
        raise HTTPException(status_code=404, detail="Participant not found")

    project_id = participant.project_id
    participant_identifier = participant.identifier

    # Joint display slice 2 (R11, r3-14): a joint display's "case that doesn't fit" names this
    # person by id and carries the researcher's reason about them, so it goes with them. Since
    # #1639 (D319, migration c3a7e1f9b5d8) `participants` never reissues a deleted id, so a case
    # left behind would no longer describe someone else — but its reason is about this person,
    # and D320's leftover (an id freed before that upgrade) can still be issued once. The
    # withdrawal's own scrub removes them first
    # (sections and snapshots); a display it cannot walk refuses the delete, because passing
    # over it could leave a case behind (fail closed, as the withdrawal, #1320) — in the DELETE's
    # words: nothing is being withdrawn here (#1651, D338).
    try:
        scrub_misfit_cases(db, project_id, participant.id, act=ACT_DELETE)
    except CanvasScrubError as exc:
        db.rollback()
        raise HTTPException(
            status_code=409,
            detail=f"Could not delete this participant, so nothing was changed. {exc}",
        )

    # Row 63 (D421): this act keeps their data, so it keeps the memos about them too.
    memos_kept = keep_memos_of_deleted_person(db, participant)

    log_action(
        db,
        action="deleted",
        entity_type="participant",
        entity_id=participant.id,
        user_id=user.id,
        project_id=project_id,
        details={"identifier": participant_identifier,
                 **({"memos_moved_to_project": memos_kept} if memos_kept else {})},
    )
    # Their records stay in their surveys, linked to nobody (SET NULL): read before they are.
    surveyed_in = [d for (d,) in db.query(DatasetRowModel.dataset_id)
                   .filter(DatasetRowModel.participant_id == participant.id).distinct()]
    db.delete(participant)
    # D408 — their record stays in the participant table, belonging to nobody, until a refresh.
    mark_participant_scores_stale(db, project_id)
    mark_person_grouped_metrics_stale(db, project_id, surveyed_in)
    db.commit()

    return {"status": "ok", "deleted_id": participant_id}


@router.post(
    "/api/projects/{project_id}/participants/{participant_id}/withdraw",
)
def withdraw_participant(
    project_id: int,
    participant_id: int,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Honour a withdrawal: remove the person, keep everyone else's data — #702(3).

    `def`, not `async def` (#1025): nothing here is awaited, so as `async` the full
    backup below — and, since #1025, its wait for a busy database — ran ON the event
    loop, and no other request was answered until it finished.

    Deletes the participant record and everything that is unambiguously theirs
    (their dataset rows and responses), renames their speaker to a numbered
    withdrawal token, and BLANKS their conversation turns rather than deleting
    them — a turn removed outright damages the records of participants who did
    not withdraw, and moves every coverage and reliability figure in the project.

    ⚠️ **A full backup is taken FIRST and its filename is returned.** There is no
    per-participant undo: `restore_from_backup` replaces the whole database, so
    reversing this also reverses everything done after it. The backup is what
    makes the operation recoverable at all, so a failure to take one aborts the
    withdrawal rather than proceeding without it.

    ⚠️ **This cannot find the person's name inside OTHER people's turns, or
    inside free-text answers, notes or memos.** Those need reading by someone who
    knows the project, and the response reports the counts to review. A researcher
    who believes this endpoint completed a withdrawal while the name sits three
    turns later is worse off than with no feature at all.

    ⚠️ Code applications on blanked turns are KEPT — they are the researcher's
    analysis rather than the participant's personal data, and deleting them would
    silently change reliability figures other coders' work feeds.

    ⚠️ Not legal advice; a compliance reviewer owns the conclusion.
    """
    _get_project_or_404(db, project_id, user.id)
    participant = (
        db.query(Participant)
        .filter(Participant.id == participant_id, Participant.project_id == project_id)
        .first()
    )
    if not participant:
        raise HTTPException(status_code=404, detail="Participant not found")

    # #1606 (D234, D235) — where their data still is that this does not reach: other
    # projects holding their ID, and the update copies. Read BEFORE anything changes,
    # so a failure here changes nothing. Returned for the note after, and deliberately
    # NOT stored in the audit entry below: it names this computer's folder, and the
    # entry travels in every export (and the Excel Audit Trail sheet).
    elsewhere = copies_elsewhere(db, project_id, participant.identifier)

    # #1676 D363 — a canvas copy the act cannot read is refused BEFORE the backup: the
    # `pre_withdrawal` backup is never rotated, so a refusal after it left one more full copy
    # of the project behind each time. The same walk as the act's (its refusals are exactly
    # these), read and dropped — never carried across the backup's minutes.
    try:
        check_canvas_copies(db, project_id, act=ACT_WITHDRAWAL)
    except CanvasScrubError as exc:
        raise HTTPException(
            status_code=409,
            detail=f"Could not remove this participant, so nothing was changed. {exc}",
        )

    # The forced backup comes first and is not optional. If it cannot be taken,
    # the withdrawal does not happen — an irreversible removal with no recovery
    # point is the one outcome this must never produce.
    settings = get_settings()
    try:
        backup_info = create_backup(
            Path(settings.mm_database_path),
            get_documents_dir(),
            get_media_dir(),
            get_backup_dir(),
            "pre_withdrawal",
        )
    except DatabaseBusyError as exc:
        # #1025: a backup that cannot be complete is refused rather than written —
        # and "check disk space" would send them the wrong way. Since #1044 only
        # another program's lock causes this (`routers/backup.py::_busy_backup_refusal`).
        raise HTTPException(
            status_code=409,
            detail=(
                "Could not take a backup before removing this participant, because "
                f"another program kept the database locked for the {exc.waited_seconds:.0f} "
                "seconds it waited. Nothing was changed. If another program has the "
                "Mixed Measures database open, close it, then try again."
            ),
        )
    except DatabaseDamagedError:
        # #1738: the copy failed its check, so it would not restore — a withdrawal
        # with no recovery point is the outcome this block exists to prevent.
        raise HTTPException(
            status_code=409,
            detail=(
                "Could not take a backup before removing this participant, because the "
                "database failed its integrity check. Nothing was changed. "
                f"{damaged_database_way_back(get_backup_dir())}"
            ),
        )
    except Exception as exc:  # noqa: BLE001 - reported to the caller verbatim
        logger.error("Pre-withdrawal backup failed: %s", exc)
        raise HTTPException(
            status_code=500,
            detail=(
                "Could not take a backup before removing this participant, so "
                "nothing was changed. Check disk space and try again."
            ),
        )

    # #1320 — FAIL CLOSED. The redaction reaches canvas copies, snapshots, the
    # audit trail and stored results; one it cannot read raises rather than being
    # skipped, and the whole removal is rolled back — a withdrawal reported as done
    # while a copy kept the words is the failure that matters. The backup above
    # stays: it is a copy of the project as it was, which is what it was taken for.
    try:
        outcome = apply_withdrawal(db, participant)
    except Exception as exc:  # noqa: BLE001 - every failure rolls back, then is said
        db.rollback()
        logger.error("Withdrawal failed and was rolled back: %s", exc)
        refused = isinstance(exc, CanvasScrubError)
        reason = str(exc) if refused else ""
        raise HTTPException(
            # #1676 D363 — a copy damaged in the backup's window is the same refusal the
            # check above makes, so it is a 409 as the report's and the delete's are.
            status_code=409 if refused else 500,
            detail=(
                "Could not finish removing this participant, so nothing was changed. "
                + (f"{reason} " if reason else "")
                + f"The backup taken first, {backup_info.filename}, is in Settings › "
                "Backup & Data."
            ),
        )

    log_action(
        db,
        action="withdrawn",
        entity_type="participant",
        entity_id=participant_id,
        user_id=user.id,
        project_id=project_id,
        details={**outcome.to_dict(), "backup_filename": backup_info.filename},
    )
    db.commit()

    return {**outcome.to_dict(), "backup_filename": backup_info.filename, **elsewhere}
