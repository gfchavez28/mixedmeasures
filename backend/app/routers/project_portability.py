"""Project portability API — export/import projects and codebooks."""

import errno
import json
import logging
import os
import re
import tempfile
from pathlib import Path

from fastapi import APIRouter, Depends, Form, HTTPException, UploadFile
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import StreamingResponse, Response
from sqlalchemy.orm import Session

from ..auth import get_current_user
from ..config import get_documents_dir, get_media_dir, get_settings
from ..database import get_db
from ..models.audit import AuditEntry
from ..models.project import Project
from ..models.user import User
from ..schemas.project_portability import (
    CodebookImportResult,
    ImportValidationResult,
    ProjectImportResult,
)
from ..services.codebook_exchange import (
    EmptyCodebookError,
    export_codebook_native,
    export_codebook_qdc,
    import_codebook_native,
    import_codebook_qdc,
)
from ..services.merge_additions import build_merge_additions_preview
from ..services.project_portability import (
    MAX_UPLOAD_SIZE,
    MergeDivergenceError,
    ProjectTooLargeError,
    build_file_coder_preview,
    build_merge_coder_preview,
    build_merge_code_preview,
    export_project,
    import_project,
    read_project_json,
    refuse_values_every_import_refuses,
    streamed_entity_keys,
    validate_project_file,
)
from .helpers import (
    _get_project_or_404,
    apply_project_owner_filter,
    in_pieces,
    read_upload_with_limit,
)

logger = logging.getLogger(__name__)
router = APIRouter(prefix="/api/projects", tags=["project-portability"])


def _get_data_dirs() -> tuple[Path, Path]:
    """Return (docs_dir, media_dir)."""
    return get_documents_dir(), get_media_dir()


def _slugify(name: str) -> str:
    """Sanitize a project name for use in filenames."""
    slug = re.sub(r"[^a-zA-Z0-9]+", "_", name).strip("_").lower()
    return slug[:60] or "project"


async def _stream_upload_to_temp(
    file: UploadFile, suffix: str = ".mmproject",
) -> Path:
    """Stream uploaded file to a temp file with size limit.

    Returns the temp file path. Caller is responsible for cleanup.
    """
    tmp_fd, tmp_path = tempfile.mkstemp(suffix=suffix)
    try:
        total = 0
        with os.fdopen(tmp_fd, "wb") as f:
            while True:
                chunk = await file.read(1024 * 1024)  # 1MB chunks
                if not chunk:
                    break
                total += len(chunk)
                if total > MAX_UPLOAD_SIZE:
                    raise HTTPException(
                        413,
                        f"File too large (max {MAX_UPLOAD_SIZE // (1024 * 1024)}MB)",
                    )
                f.write(chunk)
        return Path(tmp_path)
    except HTTPException:
        os.unlink(tmp_path)
        raise
    except Exception:
        os.unlink(tmp_path)
        raise


_PORTABILITY_SYNC_NOTE = """🔴 `export_project_endpoint` and `duplicate_project_endpoint`
are `def`, NOT `async def` (#837, applied by MEASUREMENT 2026-08-30).

A FastAPI endpoint declared `async def` runs ON the event loop; one declared `def` is
dispatched to the threadpool. Neither body contains an `await`, so `async` put the whole
operation on the loop and froze every other request — including Electron's `/health` probe —
for its duration. Measured on the real GSS corpus: the export alone was **118.6 s** before
this batch's streaming fix, and `duplicate` pays BOTH halves (export + re-import), making it
the most expensive operation in this router.

⚠️ Converted on a MEASUREMENT, never on the shape. `export.py`'s small CSV exports are
deliberately still `async def` at 0.01–0.05 s (#837's own note — five then; three since 1.5.9,
which made the co-occurrence CSV `def` on #1335's measurement and deleted the code-frequencies
file, #1527 / #1528), and
`export_codebook_endpoint` is left alone here for the same reason — a codebook is small and
nobody has measured it. ⚠️ `import_project_endpoint` genuinely awaits its upload, so it
CANNOT become `def`; its synchronous half goes through `run_in_threadpool` instead."""


# ── Project export ──────────────────────────────────────────────────────

@router.get("/{project_id}/export-project")
# `def`, not `async def` — see the note above `_PORTABILITY_SYNC_NOTE`. (#837)
def export_project_endpoint(
    project_id: int,
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
    # Appended LAST + bare default (tests the internal design notes: direct-call positional
    # args must not shift; a Query() default would leak its sentinel).
    include_media: bool = True,
):
    """Export a project as a .mmproject ZIP file.

    include_media=False produces a media-less archive (canvas images still
    travel — they are canvas content): transcripts/coding/documents only,
    with recordings re-attachable after import. The archive-then-trim flow
    for large video projects is a media-INCLUSIVE export to external
    storage, then Remove Recording locally.
    """
    project = _get_project_or_404(db, project_id, user.id)
    docs_dir, media_dir = _get_data_dirs()
    try:
        buf = export_project(db, project_id, docs_dir, media_dir, include_media=include_media)
    except ProjectTooLargeError as e:
        # #842: caught BEFORE the generic arm. The project exists and is perfectly
        # readable — it is simply too large to put in one archive, and answering 404
        # would tell the researcher it was not found (#797's defect exactly).
        raise HTTPException(status_code=400, detail=str(e))
    except ValueError as e:
        raise HTTPException(404, str(e))
    slug = _slugify(project.name)
    from datetime import datetime, timezone
    date_str = datetime.now(timezone.utc).strftime("%Y%m%d")
    filename = f"{slug}_{date_str}.mmproject"

    # Audit
    audit = AuditEntry(
        user_id=user.id,
        action="project_export",
        entity_type="project",
        entity_id=project_id,
        project_id=project_id,
        details=json.dumps({"filename": filename, "include_media": include_media}),
    )
    db.add(audit)
    db.commit()

    return StreamingResponse(
        in_pieces(buf),
        media_type="application/zip",
        headers={
            "Content-Disposition": f'attachment; filename="{filename}"',
        },
    )


# ── Project duplicate (#464) ────────────────────────────────────────────

#: What a failed duplicate says (#1268). It ended "Check server logs for details." —
#: a desktop user has no log to open (the backend writes to stderr only). "Nothing was
#: changed" is true: the copy is an import whose files are staged until the one commit
#: at the end, and every failure rolls back first (pinned by test).
DUPLICATE_FAILED = (
    "The project could not be duplicated, and nothing was changed. It is safe to try "
    "again."
)
DUPLICATE_DISK_FULL = (
    "There is not enough free disk space to duplicate this project. Nothing was "
    "changed. Free some space and try again."
)


@router.post("/{project_id}/duplicate", response_model=ProjectImportResult)
# `def`, not `async def` — see the note above `_PORTABILITY_SYNC_NOTE`. (#837)
def duplicate_project_endpoint(
    project_id: int,
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
):
    """Duplicate a project in place.

    Exports the project to an in-memory .mmproject, then re-imports it as a
    brand-new project (import_mode="new" → fresh project_uuid + entity uuids, so
    the copy is fully independent and can itself be exported/merged later). The
    copy's name gets a guaranteed-unique " (copy)" / " (copy N)" suffix so it never
    shares a name with the original or an earlier copy in the project list.
    """
    project = _get_project_or_404(db, project_id, user.id)
    docs_dir, media_dir = _get_data_dirs()

    try:
        buf = export_project(db, project_id, docs_dir, media_dir)
    except ProjectTooLargeError as e:
        # #842 — Duplicate Project runs through the SAME export machinery, which is
        # why it broke too and why nobody connected the two. Same refusal, same words.
        raise HTTPException(status_code=400, detail=str(e))
    except ValueError as e:
        raise HTTPException(404, str(e))

    # import_project takes a path; spill the in-memory ZIP to a temp file.
    tmp_fd, tmp_name = tempfile.mkstemp(suffix=".mmproject")
    tmp_path = Path(tmp_name)
    try:
        with os.fdopen(tmp_fd, "wb") as f:
            f.write(buf.getvalue())
        # #958 §6 — a duplicate is an export + import, so the copy's saved results are
        # declared out of date exactly as an imported colleague's would be. Reported for
        # the same reason: the researcher should not have to discover it from a blank
        # scale-score column.
        import_report: dict = {}
        new_id, project_name = import_project(
            db, tmp_path, docs_dir, media_dir, user_id=user.id, import_mode="new",
            import_report=import_report,
        )

        # Distinguish the copy in the project list with a GUARANTEED-UNIQUE name:
        # "X (copy)", then "X (copy 2)" / "(copy 3)" / … if those already exist
        # (scoped to this user's projects). Without the collision loop, duplicating
        # the same project twice produced two identically-named "X (copy)" rows.
        new_project = db.query(Project).filter(Project.id == new_id).first()
        if new_project is not None:
            base = f"{project.name} (copy)"
            name = base
            suffix = 2
            while (
                db.query(Project)
                .filter(
                    Project.user_id == user.id,
                    Project.name == name,
                    Project.id != new_id,
                )
                .first()
            ):
                name = f"{project.name} (copy {suffix})"
                suffix += 1
            new_project.name = name
            project_name = name

        audit = AuditEntry(
            user_id=user.id,
            action="project_duplicate",
            entity_type="project",
            entity_id=new_id,
            project_id=new_id,
            details=json.dumps({
                "source_project_id": project_id,
                "project_name": project_name,
                "metrics_marked_stale": import_report.get("metrics_marked_stale", 0),
                "tests_marked_stale": import_report.get("tests_marked_stale", 0),
            }),
        )
        db.add(audit)
        db.commit()

        return ProjectImportResult(
            project_id=new_id,
            project_name=project_name,
            merge_report=None,
            metrics_marked_stale=import_report.get("metrics_marked_stale", 0),
            tests_marked_stale=import_report.get("tests_marked_stale", 0),
        )
    except ValueError as e:
        db.rollback()
        raise HTTPException(400, str(e))
    except OSError as e:
        # #1268 — a duplicate stages a second copy of every document and recording, so
        # a full disk is its likeliest fault; said as the import endpoint says it.
        db.rollback()
        logger.error("Project duplicate failed: %s", e, exc_info=True)
        if e.errno == errno.ENOSPC:
            raise HTTPException(507, DUPLICATE_DISK_FULL)
        raise HTTPException(500, DUPLICATE_FAILED)
    except Exception as e:
        db.rollback()
        logger.error("Project duplicate failed: %s", e, exc_info=True)
        raise HTTPException(500, DUPLICATE_FAILED)
    finally:
        if tmp_path.exists():
            os.unlink(tmp_path)


# ── Project import ──────────────────────────────────────────────────────

def _find_existing_project_by_uuid(db: Session, project_uuid: str, user: User) -> Project | None:
    """Track J · J3-1: a local project sharing this stable identity, scoped to the
    same visibility as list_projects (all roster projects locally; own projects only
    under multi-tenant auth)."""
    q = apply_project_owner_filter(
        db.query(Project).filter(Project.project_uuid == project_uuid), user.id
    )
    return q.first()


@router.post("/validate-import", response_model=ImportValidationResult)
async def validate_import_endpoint(
    file: UploadFile,
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
):
    """Validate an uploaded .mmproject file and return a preview.

    Track J · J3-1: also reports `existing_project` when a local project already
    shares the file's stable project_uuid, so the UI can offer "overwrite my copy"
    vs "import as a new copy".
    """
    tmp_path = await _stream_upload_to_temp(file)
    try:
        # 🔴 #1797 — OFF the event loop, all of it. The coder preview falls back to
        # parsing `project.json` for an archive with no `merge_preview.json`, measured
        # at +1.5 GB and 13.2 s for a 0.3 MB file declaring 300 MB — on the loop, that
        # held every request, `/health` included (#1022), merely because the file was
        # chosen. The session is used by that one thread while this awaits it, as the
        # merge-additions preview's already was.
        return await run_in_threadpool(_validate_import_result, db, tmp_path, user)
    except ValueError as e:
        raise HTTPException(400, str(e))
    finally:
        if tmp_path.exists():
            os.unlink(tmp_path)


def _validate_import_result(db: Session, tmp_path, user: User) -> dict:
    """`validate_import_endpoint`'s answer, computed in a worker thread (#1797)."""
    result = validate_project_file(tmp_path)
    existing_project = None
    merge_coders = None
    merge_codes_preview = None
    file_coders = None
    merge_additions = None
    incoming_uuid = result["manifest"].get("project_uuid")
    if incoming_uuid:
        match = _find_existing_project_by_uuid(db, incoming_uuid, user)
        if not match:
            # #1321 — no local copy, so the dialog offers a CODING COPY. Its import
            # lands nobody by name (#1352 — every install's first coder is
            # "Researcher"), so the dialog reads this preview to ask which of the
            # file's people is you (D2); a coder known by identity needs no answer.
            file_coders = build_file_coder_preview(db, tmp_path)
        if match:
            existing_project = {"id": match.id, "name": match.name}
            # #1813 (a): a file every in-place import would refuse for its values (#1722's
            # closed values, #1798's numbers) is refused HERE, before the merge's or the
            # overwrite's confirm flow — it was refused only at Run. One parse, shared with
            # the additions preview below, which read `project.json` here already.
            file_data = read_project_json(tmp_path)
            refuse_values_every_import_refuses(file_data, streamed=streamed_entity_keys(tmp_path))
            # Track J · J3-2: a merge is possible — surface the file's coders +
            # their local match candidates so the UI can confirm the mapping (D8).
            merge_coders = build_merge_coder_preview(db, tmp_path)
            # Track J · J3-2b: + the divergent codes (if any) with ranked local
            # reconcile candidates, so the UI can show the reconcile step BEFORE
            # attempting the merge (no failed-merge round-trip). Empty when the
            # codebook is shared-frozen.
            merge_codes_preview = build_merge_code_preview(db, tmp_path, match.id)
            # #1190 (D15): what the merge would also ADD (deleted things coming back).
            # It reads the archive's `dataset_rows` member once and asks the database
            # about every record — 1.3 s on BES (122,382 records, 2026-10-23).
            merge_additions = build_merge_additions_preview(db, tmp_path, match.id, data=file_data)
    return {
        **result,
        "existing_project": existing_project,
        "merge_coders": merge_coders,
        "merge_codes_preview": merge_codes_preview,
        "file_coders": file_coders,
        "merge_additions": merge_additions,
    }


def _import_failure(import_mode: str, *, disk_full: bool) -> str:
    """What a failed import says (#1225). "Nothing was changed" is true since the files are
    staged: a failure before the commit changes neither the database nor a file (the safety
    copy, if one was written, is a NEW file). A merge names itself, because the Merge page
    shows the server's sentence first (#1232) and a merge is not "an import" to the
    researcher who pressed Merge. #1268: it ended "Check server logs for details.", and a
    desktop user has no log to open — so it says the one thing they can do."""
    merging = import_mode == "merge"
    if disk_full:
        what, verb = ("merge this file", "merge") if merging else ("import this project", "import")
        return (
            f"There is not enough free disk space to {what}. Nothing was changed. "
            f"Free some space and {verb} the file again."
        )
    failed = ("The merge could not be completed" if merging
              else "Project import failed")
    return f"{failed}, and nothing was changed. It is safe to try again."


@router.post("/import-project", response_model=ProjectImportResult)
async def import_project_endpoint(
    file: UploadFile,
    import_mode: str = Form("new"),
    target_project_id: int | None = Form(None),
    coder_mapping: str | None = Form(None),
    code_mapping: str | None = Form(None),
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
):
    """Import an .mmproject file.

    import_mode="new" (default) creates a new project. import_mode="overwrite" (Track
    J · J3-1) replaces `target_project_id` — an existing local copy that shares the
    file's stable identity — preserving its project_uuid (the single-device round-trip).
    import_mode="merge" (Track J · J3-2) merges a colleague's codings into
    `target_project_id` (matched by stable identity); `coder_mapping` is the optional
    JSON-encoded D8 confirm decisions (file coder original_id -> {action,...}).
    """
    docs_dir, media_dir = _get_data_dirs()

    if import_mode in ("overwrite", "merge"):
        # Ownership/visibility gate up front (mirrors list_projects + validate-import).
        # This is the real authz boundary — the service trusts target_project_id, so
        # without this a holder of a colleague's file could write into someone else's
        # project under multi-tenant auth.
        if target_project_id is None:
            raise HTTPException(400, f"{import_mode.capitalize()} import requires target_project_id.")
        target = apply_project_owner_filter(
            db.query(Project).filter(Project.id == target_project_id), user.id
        )
        if target.first() is None:
            raise HTTPException(404, "Target project not found.")

    parsed_mapping: dict | None = None
    if coder_mapping:
        try:
            parsed_mapping = json.loads(coder_mapping)
            if not isinstance(parsed_mapping, dict):
                raise ValueError("coder_mapping must be a JSON object")
        except (json.JSONDecodeError, ValueError):
            raise HTTPException(400, "Invalid coder_mapping (expected a JSON object).")

    parsed_code_mapping: dict | None = None
    if code_mapping:
        try:
            parsed_code_mapping = json.loads(code_mapping)
            if not isinstance(parsed_code_mapping, dict):
                raise ValueError("code_mapping must be a JSON object")
        except (json.JSONDecodeError, ValueError):
            raise HTTPException(400, "Invalid code_mapping (expected a JSON object).")

    tmp_path = await _stream_upload_to_temp(file)
    merge_report: dict | None = {} if import_mode == "merge" else None
    # Passed for EVERY mode, unlike merge_report: the service records a filename only
    # when it actually took a snapshot, so "was one taken?" stays the service's answer
    # rather than a mode list this router would have to keep in step with it.
    safety_report: dict = {}
    # #958 §6 — also every mode, for the same reason: a merge imports no metrics, so the
    # service answers 0 there rather than this router deciding which modes can be affected.
    import_report: dict = {}
    try:
        # 🔴 **OFF THE EVENT LOOP (#847).** `import_project` is minutes of synchronous
        # SQLite work, and this endpoint is `async def`, so it ran ON the loop — every
        # other request, including Electron's `/health` probe, was frozen for the whole
        # import. ⚠️ **Unlike #837's five endpoints this one cannot simply become `def`**:
        # it genuinely awaits `_stream_upload_to_temp` above, so the fix is to move the
        # synchronous half instead.
        #
        # ⚠️ **This is the first router in the codebase to hand a `Session` to a threadpool,
        # and it is safe for a reason worth stating rather than assuming:** both engines are
        # built with `connect_args={"check_same_thread": False}` (`database.py`), and the
        # Session is used by exactly ONE thread at a time — the loop awaits and touches
        # nothing while the worker runs. A Session shared CONCURRENTLY across threads would
        # still be unsafe.
        #
        # ⚠️ It does NOT make the import cancellable: the server keeps working after a
        # client disconnects, which is why the client budget below had to move too.
        new_id, project_name = await run_in_threadpool(
            import_project,
            db, tmp_path, docs_dir, media_dir, user_id=user.id,
            import_mode=import_mode, target_project_id=target_project_id,
            coder_mapping=parsed_mapping, code_mapping=parsed_code_mapping, report=merge_report,
            safety_report=safety_report, import_report=import_report,
        )

        # Audit
        audit = AuditEntry(
            user_id=user.id,
            action="project_import",
            entity_type="project",
            entity_id=new_id,
            project_id=new_id,
            details=json.dumps({
                "project_name": project_name,
                "source_filename": file.filename,
                "import_mode": import_mode,
                "overwrote_project_id": target_project_id if import_mode == "overwrite" else None,
                "merged_into_project_id": target_project_id if import_mode == "merge" else None,
                "merge_report": merge_report,
                # The durable half of naming the recovery snapshot: a toast is gone in
                # seconds and the researcher who needs this file is looking hours later.
                # The audit log is the one place that still says what happened.
                "safety_backup_filename": safety_report.get("filename"),
                # #958 §6 — the durable half of the same bargain as the line above: a
                # toast says this once and the researcher meets the consequence (a blank
                # scale-score column, an empty record × variable export) days later.
                "metrics_marked_stale": import_report.get("metrics_marked_stale", 0),
                "tests_marked_stale": import_report.get("tests_marked_stale", 0),
            }),
        )
        db.add(audit)
        # #1225: the import's staged files are moved into place by the session's
        # `after_commit` (and an overwrite's replaced folders set aside and removed —
        # what this endpoint used to `rmtree` itself, and only when the ids differed).
        # Off the event loop: that removal can be gigabytes.
        await run_in_threadpool(db.commit)

        return ProjectImportResult(
            project_id=new_id,
            project_name=project_name,
            merge_report=merge_report,
            safety_backup_filename=safety_report.get("filename"),
            metrics_marked_stale=import_report.get("metrics_marked_stale", 0),
            tests_marked_stale=import_report.get("tests_marked_stale", 0),
        )
    except MergeDivergenceError as e:
        # Track J · J3-2c: structured refusal (per-source / per-code diff) for the UI.
        # (A rollback discards the import's staged files — off the loop, #1225.)
        await run_in_threadpool(db.rollback)
        raise HTTPException(409, detail=e.payload)
    except ValueError as e:
        await run_in_threadpool(db.rollback)
        raise HTTPException(400, str(e))
    except OSError as e:
        await run_in_threadpool(db.rollback)
        logger.error("Project import failed: %s", e, exc_info=True)
        if e.errno == errno.ENOSPC:
            raise HTTPException(507, _import_failure(import_mode, disk_full=True))
        raise HTTPException(500, _import_failure(import_mode, disk_full=False))
    except Exception as e:
        await run_in_threadpool(db.rollback)
        logger.error("Project import failed: %s", e, exc_info=True)
        raise HTTPException(500, _import_failure(import_mode, disk_full=False))
    finally:
        if tmp_path.exists():
            os.unlink(tmp_path)


# ── Codebook export ─────────────────────────────────────────────────────

@router.get("/{project_id}/export-codebook")
async def export_codebook_endpoint(
    project_id: int,
    format: str = "native",
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
):
    """Export a project's codebook as .mmcodebook (JSON) or .qdc (XML)."""
    project = _get_project_or_404(db, project_id, user.id)

    slug = _slugify(project.name)

    if format == "qdc":
        try:
            xml_content = export_codebook_qdc(db, project_id)
        except EmptyCodebookError as e:
            # 400, not 404 — the project exists, the request is just not
            # satisfiable in a format whose schema requires at least one code.
            raise HTTPException(400, str(e))
        except ValueError as e:
            raise HTTPException(404, str(e))

        filename = f"{slug}_codebook.qdc"
        audit = AuditEntry(
            user_id=user.id,
            action="codebook_export",
            entity_type="project",
            entity_id=project_id,
            project_id=project_id,
            details=json.dumps({"format": "qdc", "filename": filename}),
        )
        db.add(audit)
        db.commit()

        return Response(
            content=xml_content,
            media_type="application/xml",
            headers={
                "Content-Disposition": f'attachment; filename="{filename}"',
            },
        )
    else:
        try:
            codebook_data = export_codebook_native(db, project_id)
        except ValueError as e:
            raise HTTPException(404, str(e))

        filename = f"{slug}_codebook.mmcodebook"
        audit = AuditEntry(
            user_id=user.id,
            action="codebook_export",
            entity_type="project",
            entity_id=project_id,
            project_id=project_id,
            details=json.dumps({"format": "native", "filename": filename}),
        )
        db.add(audit)
        db.commit()

        content = json.dumps(codebook_data, indent=2)
        return Response(
            content=content,
            media_type="application/json",
            headers={
                "Content-Disposition": f'attachment; filename="{filename}"',
            },
        )


# ── Codebook import ─────────────────────────────────────────────────────

#: The codebook upload's cap. Named because the client refuses an over-limit file at
#: SELECTION (#1203), so its number must be this one —
#: `frontend/src/lib/upload-limits.ts::MAX_CODEBOOK_FILE_BYTES`, held together by
#: `test_upload_limit_mirror.py`.
MAX_CODEBOOK_UPLOAD_SIZE = 10 * 1024 * 1024


def _not_a_codebook(filename: str | None) -> str:
    """The refusal for a file that is not a codebook of either kind (#1203)."""
    named = f"“{filename}”" if filename else "That file"
    return (
        f"{named} is not a codebook file. Import codebook takes a Mixed Measures "
        "codebook (.mmcodebook) or a REFI-QDA codebook (.qdc)."
    )


@router.post("/{project_id}/import-codebook", response_model=CodebookImportResult)
async def import_codebook_endpoint(
    project_id: int,
    file: UploadFile,
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
):
    """Import a codebook file (.mmcodebook or .qdc) into a project."""
    # #553: this was the one endpoint in the router with NO ownership gate at
    # all — it passed project_id straight to the import service, so under
    # multi-tenant auth a file holder could inject codes into any project.
    _get_project_or_404(db, project_id, user.id)
    content = await read_upload_with_limit(file, MAX_CODEBOOK_UPLOAD_SIZE)
    # "utf-8-sig" strips a leading BOM if present and is byte-identical to "utf-8"
    # when absent. REQUIRED for foreign files: QualCoder writes its codebook with
    # encoding='utf-8-sig' (refi.py::export_codebook), and a plain utf-8 decode
    # leaves U+FEFF at the head — which str.lstrip() does NOT remove (it is not
    # whitespace), so the XML sniff below missed and every QualCoder .qdc was
    # rejected as malformed JSON: "Unexpected UTF-8 BOM". #760.
    #
    # #1203: what is not a codebook is refused HERE, in a sentence naming the file,
    # never inside the `try` below — its `except Exception` turns an HTTPException
    # into a 500. A binary file (a project or a backup is a ZIP) answered a 500
    # from this decode, which sat outside that `try`; a CSV toasted the parser's
    # "Expecting value: line 1 column 1 (char 0)"; a JSON list a 500 from `.get`.
    try:
        content_str = content.decode("utf-8-sig")
    except UnicodeDecodeError:
        raise HTTPException(400, _not_a_codebook(file.filename))

    # Detect format by content (XML vs JSON)
    is_xml = content_str.lstrip().startswith("<?xml") or content_str.lstrip().startswith("<")
    if not is_xml:
        try:
            data = json.loads(content_str)
        except json.JSONDecodeError:
            raise HTTPException(400, _not_a_codebook(file.filename))
        if not isinstance(data, dict) or data.get("format_type") != "mmcodebook":
            raise HTTPException(400, _not_a_codebook(file.filename))

    try:
        if is_xml:
            counts = import_codebook_qdc(db, project_id, content_str)
            fmt = "qdc"
        else:
            counts = import_codebook_native(db, project_id, data)
            fmt = "native"
    except ValueError as e:
        db.rollback()
        raise HTTPException(400, str(e))
    except Exception as e:
        # #1268 — "nothing was changed" is true: the exchange service never commits, and
        # this rollback runs before the audit row (pinned by test). It said "Check server
        # logs", and a desktop user has no log to open.
        db.rollback()
        logger.error("Codebook import failed: %s", e, exc_info=True)
        raise HTTPException(
            500, "Codebook import failed, and nothing was changed. It is safe to try again.",
        )

    # Audit
    audit = AuditEntry(
        user_id=user.id,
        action="codebook_import",
        entity_type="project",
        entity_id=project_id,
        project_id=project_id,
        details=json.dumps({
            "format": fmt,
            "filename": file.filename,
            **counts,
        }),
    )
    db.add(audit)
    db.commit()

    return CodebookImportResult(**counts)
