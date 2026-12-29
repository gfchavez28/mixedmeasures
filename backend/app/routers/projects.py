import asyncio
import logging
import os
import shutil
from datetime import datetime, timezone
from pathlib import Path

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.orm import Session, joinedload
from sqlalchemy import func
from ..config import get_documents_dir, get_media_dir
from ..database import get_db
from ..models.user import User
from ..models.project import Project
from ..models.conversation import Conversation, VIDEO_FORMATS
from ..models.segment import Segment
from ..models.code import Code
from ..models.speaker import Speaker
from ..models.dataset import Dataset, DatasetColumn, DatasetRow, DatasetValue, ColumnType
from ..models.participant import Participant
from ..models.memo import Memo
from ..models.materials import MaterialCollection, Material
from ..models.audit import AuditEntry
from ..models.statistical_test import StatisticalTest
from ..models.code_category import CodeCategory
from ..models.note import Note
from ..models.document import Document
from ..models.observation import Observation
from ..models.canvas import Canvas
from ..schemas.project import (
    ProjectCreate,
    ProjectUpdate,
    ProjectResponse,
    ProjectListResponse,
    ProjectExportCeilingResponse,
    ProjectStorageResponse,
    ProjectSummaryResponse,
    CodebookFreezeRequest,
    RecentConversation,
    RecentDataset,
    RecentDocument,
    RecentObservation,
)
from ..services.project_portability import (  # #974 — the disclosure shares the gate's counter
    MAX_PROJECT_EXPORT_VALUES,
    PROJECT_EXPORT_WARN_FRACTION,
    project_export_value_count,
)
from .helpers import visible_segment_filter, _get_project_or_404
from .conversations import ensure_participant_for_speaker
from ..schemas.segment import (
    SpeakerColorUpdateRequest,
    SpeakerCreateRequest,
    SpeakerCreateResponse,
    SpeakerResponse,
)
from ..auth import get_current_user
from ..services.audit import PROJECT_DELETED_ACTION, forget_project_audit, log_action
from ..services.coding_counts import (
    coded_segment_counts,
    coded_segment_count_for_project,
    participant_segment_counts,
    visible_segment_count_for_project,
)
from ..services.coding_coverage import project_coder_counts
from ..services.participant_scores import mark_participant_scores_stale
from ..services.project_deletion import delete_project_tree
from ..services.tombstones import withdrawn_speaker_refusal

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api/projects", tags=["projects"])


def project_to_response(project: Project, db: Session) -> ProjectResponse:
    """Convert a Project model to response with counts."""
    conversation_count = db.query(func.count(Conversation.id)).filter(
        Conversation.project_id == project.id
    ).scalar() or 0

    code_count = db.query(func.count(Code.id)).filter(
        Code.project_id == project.id,
        Code.is_active == True
    ).scalar() or 0

    dataset_count = db.query(func.count(Dataset.id)).filter(
        Dataset.project_id == project.id
    ).scalar() or 0

    participant_count = db.query(func.count(Participant.id)).filter(
        Participant.project_id == project.id
    ).scalar() or 0

    document_count = db.query(func.count(Document.id)).filter(
        Document.project_id == project.id
    ).scalar() or 0

    observation_count = db.query(func.count(Observation.id)).filter(
        Observation.project_id == project.id
    ).scalar() or 0

    coder_count = project_coder_counts(db, [project.id]).get(project.id, 0)

    return ProjectResponse(
        id=project.id,
        user_id=project.user_id,
        name=project.name,
        description=project.description,
        status=project.status,
        created_at=project.created_at,
        updated_at=project.updated_at,
        conversation_count=conversation_count,
        code_count=code_count,
        dataset_count=dataset_count,
        document_count=document_count,
        observation_count=observation_count,
        participant_count=participant_count,
        coder_count=coder_count,
        category_level_names=project.category_level_names,
        codebook_frozen_at=project.codebook_frozen_at,
    )


@router.get("", response_model=ProjectListResponse)
async def list_projects(
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db)
):
    """List all projects (shared across the local coder roster unless multi-tenant)."""
    return project_list_response(db, user)


def project_list_response(db: Session, user: User) -> ProjectListResponse:
    """The Dashboard's project list — the first screen's read. Its own function because
    the startup check (`services/serving_check.py`, #1742) makes the SAME reads: a
    database damaged where they read used to open onto a Dashboard whose list failed,
    after which every request on that connection failed too (SQLCipher keeps a failed
    page check as the connection's error), Settings included."""
    from ..config import get_settings
    query = db.query(Project)
    if get_settings().mm_multiuser_auth_enabled:
        query = query.filter(Project.user_id == user.id)
    projects = query.order_by(Project.updated_at.desc()).all()

    if not projects:
        return ProjectListResponse(projects=[], total=0)

    # B1: Batch count queries instead of N+1
    project_ids = [p.id for p in projects]

    conv_counts = dict(
        db.query(Conversation.project_id, func.count(Conversation.id))
        .filter(Conversation.project_id.in_(project_ids))
        .group_by(Conversation.project_id)
        .all()
    )

    code_counts = dict(
        db.query(Code.project_id, func.count(Code.id))
        .filter(Code.project_id.in_(project_ids), Code.is_active == True)
        .group_by(Code.project_id)
        .all()
    )

    dataset_counts = dict(
        db.query(Dataset.project_id, func.count(Dataset.id))
        .filter(Dataset.project_id.in_(project_ids))
        .group_by(Dataset.project_id)
        .all()
    )

    participant_counts = dict(
        db.query(Participant.project_id, func.count(Participant.id))
        .filter(Participant.project_id.in_(project_ids))
        .group_by(Participant.project_id)
        .all()
    )

    document_counts = dict(
        db.query(Document.project_id, func.count(Document.id))
        .filter(Document.project_id.in_(project_ids))
        .group_by(Document.project_id)
        .all()
    )

    observation_counts = dict(
        db.query(Observation.project_id, func.count(Observation.id))
        .filter(Observation.project_id.in_(project_ids))
        .group_by(Observation.project_id)
        .all()
    )

    coder_counts = project_coder_counts(db, project_ids)

    # #422(c): "last activity" = most-recent audit entry per project. Audit is written
    # across ~all mutation paths (coding, datasets, canvas, memos, notes, segments…),
    # so this reflects real recent WORK — unlike updated_at, which only bumps on
    # Project-row edits. No new column/migration needed.
    audit_max = dict(
        db.query(AuditEntry.project_id, func.max(AuditEntry.timestamp))
        .filter(AuditEntry.project_id.in_(project_ids))
        .group_by(AuditEntry.project_id)
        .all()
    )

    def _last_activity(p: Project):
        # Floor by updated_at/created_at so it never regresses below the row's own
        # timestamps. A deleted project's entries are removed with it (#1230), so none
        # reach a project that reuses its id — a floor alone could not exclude them, as
        # an import copies the file's created_at.
        return max(t for t in (audit_max.get(p.id), p.updated_at, p.created_at) if t is not None)

    # Most-recently-active first (stable: ties keep the SQL updated_at.desc() order).
    projects.sort(key=_last_activity, reverse=True)

    return ProjectListResponse(
        projects=[
            ProjectResponse(
                id=p.id,
                user_id=p.user_id,
                name=p.name,
                description=p.description,
                status=p.status,
                created_at=p.created_at,
                updated_at=p.updated_at,
                conversation_count=conv_counts.get(p.id, 0),
                code_count=code_counts.get(p.id, 0),
                dataset_count=dataset_counts.get(p.id, 0),
                document_count=document_counts.get(p.id, 0),
                observation_count=observation_counts.get(p.id, 0),
                participant_count=participant_counts.get(p.id, 0),
                coder_count=coder_counts.get(p.id, 0),
                category_level_names=p.category_level_names,
                codebook_frozen_at=p.codebook_frozen_at,
                last_activity_at=_last_activity(p),
            )
            for p in projects
        ],
        total=len(projects)
    )


@router.post("", response_model=ProjectResponse)
async def create_project(
    data: ProjectCreate,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db)
):
    """Create a new project."""
    project = Project(
        name=data.name,
        description=data.description,
        user_id=user.id,
    )
    db.add(project)
    db.flush()

    # Auto-create default material collection
    collection = MaterialCollection(project_id=project.id, name="Materials", display_order=0)
    db.add(collection)

    log_action(
        db,
        action="created",
        entity_type="project",
        entity_id=project.id,
        user_id=user.id,
        project_id=project.id,
        details={"name": project.name}
    )
    db.commit()

    return project_to_response(project, db)


@router.get("/{project_id}", response_model=ProjectResponse)
async def get_project(
    project_id: int,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db)
):
    """Get a project by ID."""
    project = _get_project_or_404(db, project_id, user.id)
    return project_to_response(project, db)


@router.get("/{project_id}/storage", response_model=ProjectStorageResponse)
async def get_project_storage(
    project_id: int,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db)
):
    """On-disk storage footprint (media incl. video + documents) for one
    project — drives the Overview storage line and the export dialog's
    include-media default (video V1 slab 5)."""
    _get_project_or_404(db, project_id, user.id)

    def _dir_bytes(root: Path) -> tuple[int, int]:
        total = video = 0
        if root.is_dir():
            for walk_root, _dirs, files in os.walk(root):
                for f in files:
                    p = Path(walk_root) / f
                    try:
                        size = p.stat().st_size
                    except OSError:
                        continue
                    total += size
                    if p.suffix.lstrip(".").lower() in VIDEO_FORMATS:
                        video += size
        return total, video

    media_bytes, video_bytes = _dir_bytes(get_media_dir() / str(project_id))
    documents_bytes, _ = _dir_bytes(get_documents_dir() / str(project_id))
    return ProjectStorageResponse(
        media_bytes=media_bytes,
        video_bytes=video_bytes,
        documents_bytes=documents_bytes,
    )


@router.get("/{project_id}/export-ceiling", response_model=ProjectExportCeilingResponse)
async def get_project_export_ceiling(
    project_id: int,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db)
):
    """How close this project is to the limit that governs sharing it (#974).

    🔴 **Before this there was NO warning before the wall.** `assert_project_exportable`
    had exactly ONE caller, inside `export_project`, so the only signal a researcher
    ever got was the refusal itself — at the moment they tried to export, duplicate,
    or accept a colleague's merge. MEASURED 2026-09-20: the developer's own GSS
    project sits at 3,633,552 of 4,000,000 (90.8%), four computed variables from
    losing all three, with nothing on any screen saying so.

    ⚠️ **Shares the gate's own counter** (`project_export_value_count`) so the figure
    shown and the figure enforced cannot drift apart.
    """
    _get_project_or_404(db, project_id, user.id)
    return ProjectExportCeilingResponse(
        dataset_values=project_export_value_count(db, project_id),
        limit=MAX_PROJECT_EXPORT_VALUES,
        warn_fraction=PROJECT_EXPORT_WARN_FRACTION,
    )


@router.get("/{project_id}/summary", response_model=ProjectSummaryResponse)
def get_project_summary(
    project_id: int,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db)
):
    """Get summary counts for a project.

    ``def``, not ``async def`` (#1463, D62): TopRail reads it on every project page,
    and on 1.2M turns (encrypted) it took 10.7 s alone and 18.9 s inside the
    Overview's load — every second of it on the event loop, so the page's other
    requests and the packaged app's ``/health`` waited behind it. The document and
    observation counts below are planned from the parent (``from_parent=True``).
    """
    _get_project_or_404(db, project_id, user.id)

    conversations = db.query(func.count(Conversation.id)).filter(
        Conversation.project_id == project_id
    ).scalar() or 0

    datasets = db.query(func.count(Dataset.id)).filter(
        Dataset.project_id == project_id
    ).scalar() or 0

    participants = db.query(func.count(Participant.id)).filter(
        Participant.project_id == project_id
    ).scalar() or 0

    # Substantive codes only (#468): exclude the 2 built-in universal codes so a
    # project with no real coding doesn't read "2 codes". Consistent with the
    # "Coded Segments" stat (which already excludes universal) and shared by the
    # Overview banner + AnalysisHub, both of which render this field.
    codes = db.query(func.count(Code.id)).filter(
        Code.project_id == project_id,
        Code.is_active == True,
        Code.is_universal == False,
    ).scalar() or 0

    categories = db.query(func.count(CodeCategory.id)).filter(
        CodeCategory.project_id == project_id
    ).scalar() or 0

    # Coded PARTICIPANT segments (#351/#352) via the shared source of truth
    # (invariant J-A). Conversation segments only; documents are counted
    # separately (coded_doc_segments below) and summed into the response.
    coded_segments = coded_segment_count_for_project(
        db, project_id, source="conversation"
    )

    materials_count = db.query(func.count(Material.id)).join(
        MaterialCollection, Material.collection_id == MaterialCollection.id
    ).filter(
        MaterialCollection.project_id == project_id
    ).scalar() or 0

    statistical_tests = db.query(func.count(StatisticalTest.id)).filter(
        StatisticalTest.project_id == project_id
    ).scalar() or 0

    memos = db.query(func.count(Memo.id)).filter(
        Memo.project_id == project_id
    ).scalar() or 0

    # Dataset-level aggregates via join
    dataset_ids_subq = db.query(Dataset.id).filter(
        Dataset.project_id == project_id
    ).subquery()

    total_records = db.query(func.count(DatasetRow.id)).filter(
        DatasetRow.dataset_id.in_(db.query(dataset_ids_subq))
    ).scalar() or 0

    # #1901: EVERY column, as the Datasets list's `column_count` and both dataset
    # views count — it left out demographic and Skip columns, so the Overview said
    # 27 variables beside a list that said 28 for the same datasets.
    total_variables = db.query(func.count(DatasetColumn.id)).filter(
        DatasetColumn.dataset_id.in_(db.query(dataset_ids_subq)),
    ).scalar() or 0

    open_ended_columns = db.query(func.count(DatasetColumn.id)).filter(
        DatasetColumn.dataset_id.in_(db.query(dataset_ids_subq)),
        DatasetColumn.column_type.in_([ColumnType.OPEN_TEXT.value])
    ).scalar() or 0

    # Notes count: conversation notes + comment notes
    conv_notes_count = db.query(func.count(Note.id)).join(
        Conversation, Note.conversation_id == Conversation.id
    ).filter(
        Conversation.project_id == project_id,
        Note.is_archived == False
    ).scalar() or 0

    comment_notes_count = db.query(func.count(Note.id)).join(
        DatasetValue, Note.dataset_value_id == DatasetValue.id
    ).join(
        DatasetColumn, DatasetValue.column_id == DatasetColumn.id
    ).join(
        Dataset, DatasetColumn.dataset_id == Dataset.id
    ).filter(
        Dataset.project_id == project_id,
        Note.is_archived == False
    ).scalar() or 0

    # Recent conversations (4 most recently updated)
    recent_convs = db.query(Conversation).filter(
        Conversation.project_id == project_id
    ).order_by(Conversation.updated_at.desc()).limit(4).all()

    recent_conversations = []
    if recent_convs:
        conv_ids = [c.id for c in recent_convs]
        # Recent-conversations cards: participant denominator + coded numerator
        # via the shared source of truth (invariant J-A), so they match the
        # conversations-list and overview gauges (#351/#352 + universal exclusion).
        seg_counts = participant_segment_counts(db, Segment.conversation_id, conv_ids)
        coded_counts = coded_segment_counts(
            db, Segment.conversation_id, conv_ids, participant_only=True
        )
        recent_conversations = [
            RecentConversation(
                id=c.id,
                name=c.name,
                updated_at=c.updated_at,
                segment_count=seg_counts.get(c.id, 0),
                coded_segment_count=coded_counts.get(c.id, 0),
            )
            for c in recent_convs
        ]

    # Recent datasets (4 most recently created, matching conversations/documents)
    recent_ds = db.query(Dataset).filter(
        Dataset.project_id == project_id
    ).order_by(Dataset.created_at.desc()).limit(4).all()

    recent_datasets = []
    if recent_ds:
        ds_ids = [d.id for d in recent_ds]
        row_counts = dict(
            db.query(DatasetRow.dataset_id, func.count(DatasetRow.id))
            .filter(DatasetRow.dataset_id.in_(ds_ids))
            .group_by(DatasetRow.dataset_id)
            .all()
        )
        col_counts = dict(
            db.query(DatasetColumn.dataset_id, func.count(DatasetColumn.id))
            .filter(DatasetColumn.dataset_id.in_(ds_ids))
            .group_by(DatasetColumn.dataset_id)
            .all()
        )
        recent_datasets = [
            RecentDataset(
                id=d.id,
                name=d.name,
                created_at=d.created_at,
                row_count=row_counts.get(d.id, 0),
                column_count=col_counts.get(d.id, 0),
            )
            for d in recent_ds
        ]

    # Document counts
    document_count = db.query(func.count(Document.id)).filter(
        Document.project_id == project_id
    ).scalar() or 0

    observation_count = db.query(func.count(Observation.id)).filter(
        Observation.project_id == project_id
    ).scalar() or 0

    document_segments = visible_segment_count_for_project(db, project_id, source="document")

    # #627: project-wide clip total for the Overview's Observations stat cell.
    # `recent_observations` carries per-observation counts for the four most
    # recent only, so the sub-label needs its own aggregate — same shape as
    # document_segments directly above.
    observation_clips = visible_segment_count_for_project(db, project_id, source="observation")

    # Recent documents (4 most recently updated)
    recent_docs = db.query(Document).filter(
        Document.project_id == project_id
    ).order_by(Document.updated_at.desc()).limit(4).all()

    recent_documents = []
    if recent_docs:
        rd_ids = [d.id for d in recent_docs]
        doc_seg_counts = dict(
            db.query(Segment.document_id, func.count(Segment.id))
            .filter(
                Segment.document_id.in_(rd_ids),
                *visible_segment_filter(),
            )
            .group_by(Segment.document_id)
            .all()
        )
        # Coded counts via the shared source of truth (invariant J-A). Documents
        # have no speaker (participant_only=False); the universal-code exclusion
        # (#398) now applies here, matching the conversation surfaces.
        doc_coded_counts = coded_segment_counts(
            db, Segment.document_id, rd_ids, participant_only=False
        )
        recent_documents = [
            RecentDocument(
                id=d.id,
                name=d.name,
                updated_at=d.updated_at,
                segment_count=doc_seg_counts.get(d.id, 0),
                coded_segment_count=doc_coded_counts.get(d.id, 0),
            )
            for d in recent_docs
        ]

    # Recent observations (4 most recently updated). Batched exactly like the
    # documents block above — never a per-row count.
    recent_obs_rows = db.query(Observation).filter(
        Observation.project_id == project_id
    ).order_by(Observation.updated_at.desc()).limit(4).all()

    recent_observations = []
    if recent_obs_rows:
        ro_ids = [o.id for o in recent_obs_rows]
        obs_clip_counts = dict(
            db.query(Segment.observation_id, func.count(Segment.id))
            .filter(
                Segment.observation_id.in_(ro_ids),
                *visible_segment_filter(),
            )
            .group_by(Segment.observation_id)
            .all()
        )
        # An observation has no speaker spine, so participant_only=False (same
        # posture as documents).
        obs_coded_counts = coded_segment_counts(
            db, Segment.observation_id, ro_ids, participant_only=False
        )
        recent_observations = [
            RecentObservation(
                id=o.id,
                name=o.name,
                updated_at=o.updated_at,
                segment_count=obs_clip_counts.get(o.id, 0),
                coded_segment_count=obs_coded_counts.get(o.id, 0),
                has_media=o.media_filename is not None,
            )
            for o in recent_obs_rows
        ]

    # Document notes count
    doc_notes_count = db.query(func.count(Note.id)).join(
        Document, Note.document_id == Document.id
    ).filter(
        Document.project_id == project_id,
        Note.is_archived == False,
    ).scalar() or 0

    notes_count = conv_notes_count + comment_notes_count + doc_notes_count

    canvas_count = db.query(func.count(Canvas.id)).filter(
        Canvas.project_id == project_id
    ).scalar() or 0

    # Coded segments: also count document segments (invariant J-A; #398 applies
    # the universal-code exclusion here too) and observation clips (Observations
    # track — media segments coded on a timeline count toward the project total).
    coded_doc_segments = coded_segment_count_for_project(
        db, project_id, source="document"
    )
    coded_observation_segments = coded_segment_count_for_project(
        db, project_id, source="observation"
    )

    return ProjectSummaryResponse(
        conversations=conversations,
        datasets=datasets,
        documents=document_count,
        observations=observation_count,
        participants=participants,
        codes=codes,
        categories=categories,
        coded_segments=coded_segments + coded_doc_segments + coded_observation_segments,
        document_segments=document_segments,
        observation_clips=observation_clips,
        materials=materials_count,
        statistical_tests=statistical_tests,
        memos=memos,
        total_records=total_records,
        total_variables=total_variables,
        open_ended_columns=open_ended_columns,
        notes_count=notes_count,
        canvas_count=canvas_count,
        recent_conversations=recent_conversations,
        recent_datasets=recent_datasets,
        recent_documents=recent_documents,
        recent_observations=recent_observations,
    )


@router.patch("/{project_id}", response_model=ProjectResponse)
async def update_project(
    project_id: int,
    data: ProjectUpdate,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db)
):
    """Update a project."""
    project = _get_project_or_404(db, project_id, user.id)

    update_data = data.model_dump(exclude_unset=True)
    for field, value in update_data.items():
        setattr(project, field, value)

    log_action(
        db,
        action="updated",
        entity_type="project",
        entity_id=project.id,
        user_id=user.id,
        project_id=project.id,
        details=update_data
    )
    db.commit()
    db.refresh(project)

    return project_to_response(project, db)


@router.post("/{project_id}/codebook/freeze", response_model=ProjectResponse)
async def set_codebook_freeze(
    project_id: int,
    data: CodebookFreezeRequest,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db)
):
    """Track J · J3-1: toggle the codebook "freeze" soft-lock.

    Freeze stamps `codebook_frozen_at` (preserving an existing freeze time on a
    re-freeze, so the original anchor survives); unfreeze clears it. Every toggle is
    written to the audit log so a researcher can later reconstruct when the codebook
    drifted (the freeze/unfreeze timestamps + `Code.created_at` answer "what was the
    first code after the unfreeze, and where applied"). Soft-lock only — the actual
    add/rename/delete warning is a frontend affordance; the backend just records state.
    """
    project = _get_project_or_404(db, project_id, user.id)

    already_frozen = project.codebook_frozen_at is not None
    if data.frozen:
        # Preserve the original freeze instant on an idempotent re-freeze.
        # Naive UTC to match the ORM DateTime storage convention (see the internal design notes wire-format).
        if not already_frozen:
            project.codebook_frozen_at = datetime.now(timezone.utc).replace(tzinfo=None)
        action = "codebook_froze"
    else:
        project.codebook_frozen_at = None
        action = "codebook_unfroze"

    log_action(
        db,
        action=action,
        entity_type="codebook",
        entity_id=project.id,
        user_id=user.id,
        project_id=project.id,
        details={"frozen": data.frozen},
    )
    db.commit()
    db.refresh(project)

    return project_to_response(project, db)


def _remove_project_folders(project_id: int) -> None:
    """Remove the project's documents and recordings from disk; failures are only logged."""
    for folder, what in (
        (get_documents_dir() / str(project_id), "document"),
        (get_media_dir() / str(project_id), "media"),
    ):
        try:
            if folder.is_dir():
                shutil.rmtree(folder)
        except Exception:
            logger.warning("Failed to clean up project %s files at %s", what, folder)


@router.delete("/{project_id}")
async def delete_project(
    project_id: int,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db)
):
    """Delete a project and all associated data.

    🔴 Deliberately `async def` (#1035, #837) — NOT in `MUST_BE_SYNC`. The delete
    holds SQLite's write lock for its whole transaction (11-27 s on the scale
    corpus). As `def` it runs BESIDE other requests, and they fail at the 5 s busy
    timeout: another session's edit, and a plain GET whose activity stamp is due
    (`get_current_user` commits on the event loop) — both 500'd, driven over HTTP.
    On the loop, every request waits instead and none fails. `def` waits for a
    chunked delete with a resumable marker (1.5.8+).
    """
    project = _get_project_or_404(db, project_id, user.id)

    project_name = project.name

    log_action(
        db,
        action=PROJECT_DELETED_ACTION,
        entity_type="project",
        entity_id=project.id,
        user_id=user.id,
        details={"name": project_name}
    )

    delete_project_tree(db, project)
    # #1230: its entries go with it — the next project may be given this id.
    forget_project_audit(db, project_id)
    db.commit()

    # After the commit, so a failure here leaves a deleted project with stray
    # folders (logged), never folders deleted under a project that still exists.
    # Off the event loop: a recordings folder can hold gigabytes.
    await asyncio.to_thread(_remove_project_folders, project_id)

    return {"status": "ok", "deleted_id": project_id}


def _speaker_fields(speaker: Speaker) -> dict:
    """What every speaker route answers with, in one place."""
    return {
        "id": speaker.id,
        "name": speaker.name,
        "is_facilitator": bool(speaker.is_facilitator),
        "color_index": speaker.color_index or 0,
        "color": speaker.color,
        "participant": speaker.participant,
    }


@router.get("/{project_id}/speakers", response_model=list[SpeakerResponse])
async def list_speakers(
    project_id: int,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db)
):
    """List all speakers for a project, each with the participant they are, if any."""
    _get_project_or_404(db, project_id, user.id)

    speakers = db.query(Speaker).filter(
        Speaker.project_id == project_id
    ).options(joinedload(Speaker.participant)).order_by(Speaker.name).all()

    return [SpeakerResponse(**_speaker_fields(s)) for s in speakers]


@router.post("/{project_id}/speakers", response_model=SpeakerCreateResponse)
async def create_speaker(
    project_id: int,
    data: SpeakerCreateRequest,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Add a speaker by hand (#2053): a turn's speaker list offers only speakers the project
    has, and a transcript without names brings one.

    A participant speaker takes the import's own rule for who they are
    (`ensure_participant_for_speaker`): the participant whose ID is this name, else a new one.
    A name the withdrawal record remembers is asked about first — typed, so it is the
    researcher's question to answer (`removal-tombstones.md` §3), never a silent skip.
    """
    _get_project_or_404(db, project_id, user.id)

    if db.query(Speaker.id).filter(
        Speaker.project_id == project_id, Speaker.name == data.name,
    ).first():
        raise HTTPException(
            status_code=409,
            detail=f"“{data.name}” is already a speaker in this project. "
                   "Choose that name from the turn's list of speakers.",
        )

    already_a_participant = db.query(Participant.id).filter(
        Participant.project_id == project_id, Participant.identifier == data.name,
    ).first() is not None
    last_color = db.query(func.max(Speaker.color_index)).filter(
        Speaker.project_id == project_id,
    ).scalar()
    speaker = Speaker(
        project_id=project_id,
        name=data.name,
        is_facilitator=1 if data.is_facilitator else 0,
        color_index=0 if last_color is None else last_color + 1,
    )
    db.add(speaker)
    db.flush()
    match = ensure_participant_for_speaker(
        db, project_id, speaker, data.name, confirmed_withdrawn=data.confirm_withdrawn,
    )
    if match is not None:
        db.rollback()  # nothing of the request is kept: the researcher has not answered yet
        raise HTTPException(status_code=409, detail=withdrawn_speaker_refusal(match))

    created = speaker.participant_id is not None and not already_a_participant
    if created:
        mark_participant_scores_stale(db, project_id)  # D408 — the table has no record of them yet
    log_action(
        db,
        action="created",
        entity_type="speaker",
        entity_id=speaker.id,
        user_id=user.id,
        project_id=project_id,
        # Ids only: a name written here would outlive an ID typed over it later (#2052).
        details={"participant_id": speaker.participant_id, "participant_created": created},
    )
    db.commit()
    db.refresh(speaker)

    return SpeakerCreateResponse(
        **_speaker_fields(speaker),
        participant_id=speaker.participant_id,
        participant_created=created,
    )


@router.patch("/{project_id}/speakers/{speaker_id}", response_model=SpeakerResponse)
async def update_speaker_color(
    project_id: int,
    speaker_id: int,
    data: SpeakerColorUpdateRequest,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db)
):
    """Update a speaker's custom color."""
    _get_project_or_404(db, project_id, user.id)
    speaker = db.query(Speaker).filter(
        Speaker.id == speaker_id,
        Speaker.project_id == project_id,
    ).first()
    if not speaker:
        raise HTTPException(status_code=404, detail="Speaker not found")

    speaker.color = data.color
    db.commit()
    db.refresh(speaker)

    return SpeakerResponse(**_speaker_fields(speaker))
