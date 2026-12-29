"""Dataset import and read endpoints."""

import csv
import json
import logging
import re
from datetime import datetime, timezone

logger = logging.getLogger(__name__)

from typing import Annotated, NamedTuple

from fastapi import APIRouter, Depends, File, Form, HTTPException, Query, UploadFile
from fastapi.concurrency import run_in_threadpool
from pydantic import ValidationError
from sqlalchemy import case, func
from sqlalchemy.exc import IntegrityError, SQLAlchemyError
from sqlalchemy.orm import Session, joinedload, selectinload

from ..auth import get_current_user
from ..database import get_db
from ..models.user import User
from ..models.dataset import (
    ColumnType,
    Dataset,
    DatasetColumn,
    DatasetRow,
    DatasetValue,
)
from ..models.participant import Participant
from ..schemas.dataset import (
    CodeVariableProgress,
    PrimaryRecodeSummary,
    DatasetColumnsResponse,
    DatasetColumnSummary,
    DatasetPreviewResponse,
    DatasetColumnPreview,
    DatasetCreate,
    DatasetImportRequest,
    DatasetImportResponse,
    DatasetResponse,
    DatasetListResponse,
    DatasetUpdate,
    ParticipantDatasetRefreshResponse,
    RemovalPlanGroup,
    RemovalPlanResponse,
    DatasetColumnResponse,
    DatasetValueResponse,
    DatasetRowDetail,
    DatasetRowCreated,
    DatasetRowPosition,
    DatasetValueCell,
    DatasetDataRow,
    DatasetDataResponse,
    DatasetRecordListResponse,
    DatasetAnswerCount,
    DatasetFilterOffer,
    DatasetRowFound,
    DatasetDataColumnResponse,
    data_column_response,
    RecodeDefinitionSummary,
    LinkParticipantRequest,
    LinkParticipantResponse,
    BulkLinkRequest,
    BulkLinkResponse,
    BulkLinkResultItem,
    BulkLinkSkippedItem,
    ManualColumnCreate,
    ComputedColumnCreate,
    ComputedColumnUpdate,
    ManualColumnUpdate,
    ColumnHeaderUpdate,
    ValueUpdate,
    ValueCellResponse,
    ALLOWED_MANUAL_TYPES,
    AppendMatchedColumn,
    AppendUnmatchedCsvColumn,
    AppendUnmatchedColumn,
    AppendPreviewRow,
    AppendLinkColumnOffer,
    DatasetAppendPreviewResponse,
    DatasetAppendRequest,
    DatasetAppendResponse,
    DerivedNotFilled,
    ColumnReorderRequest,
    LinkByColumnRequest,
    LinkableRowsPage,
    ParticipantLinkReport,
)
from ..services.linkable_rows import (  # #1053
    LINKABLE_PAGE_SIZE,
    MAX_LINKABLE_PAGE_SIZE,
    MAX_SEARCH_TERM_LENGTH,
    search_linkable_rows,
)
from ..models.recode import RecodeDefinition, RecodeType
from ..services.dataset_import import (
    ColumnSelectionError,
    CsvReadError,
    CsvRecords,
    DatasetTooLargeError,
    LinkColumnError,
    MAX_DATASET_CELLS,
    NothingToImportError,
    OverlongRecords,
    append_cell_count_error,
    cell_count_error,
    convert_xlsx,
    csv_heading_rows,
    describe_csv_text,
    describe_xlsx,
    preview_dataset_csv,
    import_dataset_csv,
    is_importer_numbering,
    narrow_csv_columns,
    parse_header,
    is_xlsx_upload,
    XlsxImportError,
)
from ..services.survey_headings import HeadingRows, apply_to_columns
from ..services.sav_import import (
    apply_sav_metadata,
    describe_sav,
    is_sav_upload,
    sav_to_csv_text,
    SavColumnMeta,
    SavImportError,
)
from ..services.uploaded_text import TextFile, UnreadableTextError, read_uploaded_text
from ..services.id_set import in_id_set
from ..services.value_labels import (
    build_code_to_label,
    keeps_unmapped_numbers,
    label_resolver,
    resolve_labelled_cell,
)
from ..services.missing_values import column_missing_rules, is_missing, parse_missing_rules  # #592
from ..schemas.equivalence import ProjectColumnInfo, ProjectColumnListResponse
from ..services.recode import (
    apply_definition_to_column,
    clear_value_numeric,
    compute_cell_number,
    definition_reflection_offset,
)
from ..services.recode_ranges import parse_ranges
from ..services.scale_scores import scale_score_metrics  # #1177
from ..models.analysis_domain import AnalysisDomain, AnalysisDomainMember
from ..models.metric import MetricDefinition
from ..models.row_score import RowScore
from ..services.staleness import (
    grouping_sets,
    mark_dataset_grouped_metrics_stale,
    mark_metrics_stale,
    mark_person_grouped_metrics_stale,
    mark_regrouped_metrics_stale,
)
from ..services.canvas_quote_sources import (  # #2128, #2133
    follow_rename, follow_words, quoted_as, words_on,
)
from ..services.column_retype import plan_rederived_cells, write_rederived_cells  # #1079 (b)
from ..services.append_duplicates import (  # #1014
    DuplicateCheck,
    existing_fingerprints,
    fingerprint,
)
from ..services.dataset_rows import (  # #897 / row 47
    create_manual_row,
    dataset_row_order,
    format_record_identifier,
    materialise_manual_cells,
    next_record_number,
    parse_record_identifier,
    rows_before,
)
from ..services.participant_dataset import (
    ACTION_ADD_ROW,
    ACTION_APPEND,
    ACTION_DELETE_DATASET,
    ACTION_DELETE_ROW,
    ACTION_LINK_PARTICIPANTS,
    create_participant_dataset,
    get_participant_dataset,
    managed_dataset_refusal,
)
from ..services.rating_withholding import rating_withholding  # #1615
from ..services.record_list import (  # #1627
    MAX_FILTERED_VARIABLES, filter_offer, find_in_records, link_counts, make_record_list,
    read_filters, record_numbers,
)
from ..services.participant_scores import (
    withheld_rating_column_ids,
    PARTICIPANT_TABLE_BUSY_MESSAGE,
    ParticipantTableBusy,
    mark_participant_scores_stale,
    mark_stale_if_question,
    parse_managed_spec,
    participant_table_turn,
    refresh_participant_dataset,
    wait_for_participant_table_turn,
)
from ..services.column_cleanup import (
    ColumnRemovalPlan,
    delete_column_references,
    plan_column_removal,
)
from ..services.computed_columns import (
    ExpressionError as ComputedExpressionError,
    parse as parse_expression,
    validate as validate_expression,
    to_r_expression,
    column_info,
    evaluate_computed_column,
)
from ..services.audit import log_action
from ..services.deleted_source_audit import strip_deleted_answer_words
from ..services.participant_linking import (
    LINK_STOPPED_ERROR,
    LINK_WRITE_BATCH,
    LinkBusy,
    LinkStopped,
    auto_fill_role_from_linked_row,
    link_report,
    link_rows_by_identifier_column,
    link_stopped_sentence,
    link_turn,
    plan_identifier_links,
)

router = APIRouter(
    prefix="/api/projects/{project_id}/datasets",
    tags=["datasets"],
)

#: #1781 — a computed variable's SAVE (create, edit, recompute) whose formula is written
#: correctly but refuses on a row: the engine's own sentence follows. A parse or validate
#: refusal is the sentence alone (it used to read "Expression error: …" in every case).
FORMULA_CANNOT_RUN = "The formula cannot run on this data:"


from .helpers import (
    _get_project_or_404, _get_dataset_or_404, parse_int_list, read_upload_with_limit,
)


def _safe_json_loads(text: str | None, fallback=None):
    """Parse JSON from a DB field, returning fallback on corruption."""
    if not text:
        return fallback
    try:
        return json.loads(text)
    except (json.JSONDecodeError, TypeError):
        logger.warning("Corrupted JSON in DB field: %.80s", text)
        return fallback


def _mapping_remaps_codes(mapping_json: str | None, ranges_json: str | None = None) -> bool:
    """Does this rule send a NUMERIC value somewhere other than itself?

    A flip (`{"1": 5}`) or a collapse (`{"1": 1, "2": 1}`) means `value_numeric`
    is the rule's OUTPUT rather than the response's own code. Used to describe
    the rule in the Variables view.

    ⚠️ **A SHAPE test — NOT the #793 guard.** Blind to a hand-flip keyed on
    LABELS, which carries no numeric key to judge. The authority is
    `value_labels.code_identity_violation`, which reads the stored cells and
    cannot run per column across a list response. Non-numeric keys are skipped
    rather than judged: on a labelled column the keys ARE the labels, and
    `value_numeric` is the code — the ordinary case.

    🔴 **RANGE BANDS COUNT, and omitting them would have been a false negative
    on the rule most obviously guilty (#823d).** A banding rule collapses many
    codes into few by construction — that IS the operation — and a rule built
    entirely from bands has an EMPTY `mapping`, so a mapping-only test would
    report `remaps_codes: False` for the clearest possible case. Any band whose
    output is a number remaps; a `category_group`'s named bands do not write
    `value_numeric` at all (that type clears it), so they are not judged here.
    """
    for band in parse_ranges(ranges_json):
        output = band.get("output")
        if isinstance(output, (int, float)) and not isinstance(output, bool):
            return True
        if isinstance(output, str):
            try:
                float(output)
                return True
            except ValueError:
                continue

    try:
        mapping = json.loads(mapping_json) if mapping_json else {}
    except (json.JSONDecodeError, TypeError):
        return False
    if not isinstance(mapping, dict):
        return False
    for key, value in mapping.items():
        try:
            if float(key) != float(value):
                return True
        except (TypeError, ValueError):
            continue
    return False


def _recode_definition_summary(d, column_rules) -> RecodeDefinitionSummary:
    """Serialize ONE recode definition. The single builder for both payloads.

    ⚠️ **Extracted from the `/data` loop (2026-08-31, #830f), not copied.** It
    lived inline there, so `recode_definitions` rode `/data` alone and the
    Variables view — the screen where rules are AUTHORED — could not offer
    "new variable from a rule" at all. A second copy here would be the #602 shape
    (one field, two population rules) on the very field #602 was about.
    """
    mapping = {}
    try:
        mapping = json.loads(d.mapping) if d.mapping else {}
    except (json.JSONDecodeError, TypeError) as e:
        logger.warning("Failed to parse mapping JSON for recode definition %s: %s", d.id, e)
    exclude_values = None
    try:
        if d.exclude_values:
            exclude_values = json.loads(d.exclude_values)
    except (json.JSONDecodeError, TypeError) as e:
        logger.warning("Failed to parse exclude_values JSON for recode definition %s: %s", d.id, e)

    # #600/#602: the authoritative reflection offset, over the mapping's REAL
    # scale points using the same null set the cells use. The client cannot
    # compute this (it has neither the recognized-N/A rule nor the column's
    # declaration), and a client mirror would be the #578 display-vs-storage
    # drift. Populated for EVERY definition type, not just `reverse`: a
    # `scale_map`'s offset is what the reverse editor's DRAFT preview shows.
    # Branch on `recode_type`, never on this field's presence.
    rtype = d.recode_type.value if hasattr(d.recode_type, "value") else str(d.recode_type)
    return RecodeDefinitionSummary(
        id=d.id,
        name=d.name,
        recode_type=rtype,
        output_type=d.output_type.value if hasattr(d.output_type, "value") else str(d.output_type),
        mapping=mapping,
        exclude_values=exclude_values,
        is_primary=bool(d.is_primary),
        is_auto_detected=bool(d.is_auto_detected),
        source_definition_id=d.source_definition_id,
        reverse_offset=definition_reflection_offset(d, column_rules),
        ranges=parse_ranges(d.ranges),
    )


def _dataset_to_response(
    ds: Dataset, *, column_count: int, row_count: int, open_ended_count: int = 0,
) -> DatasetResponse:
    """The ONE place a `Dataset` becomes a `DatasetResponse`.

    ⚠️ It exists because there were FOUR hand-listed construction sites, and row
    45 step 4 adds three fields to this schema. That is the #586 / #733 shape
    exactly — a field declared on the schema, populated at three of four call
    sites, and silently absent from the fourth payload with no type error. The
    counts differ per caller (one has them pre-aggregated for a list, the others
    query per dataset), so they stay parameters; everything read off the model
    is read in one place.
    """
    return DatasetResponse(
        id=ds.id,
        name=ds.name,
        description=ds.description,
        source=ds.source,
        color=ds.color,
        created_at=ds.created_at,
        column_count=column_count,
        row_count=row_count,
        open_ended_count=open_ended_count,
        managed_kind=ds.managed_kind,
        managed_synced_at=ds.managed_synced_at,
        managed_stale=bool(ds.managed_stale),
    )


def _column_to_response(q: DatasetColumn) -> DatasetColumnResponse:
    """Convert a DatasetColumn ORM object to response schema."""
    scale_labels = None
    if q.scale_labels:
        try:
            scale_labels = json.loads(q.scale_labels)
        except (json.JSONDecodeError, TypeError) as e:
            logger.warning("Failed to parse scale_labels JSON for column %s: %s", q.id, e)
            scale_labels = None

    scale_values = None
    if q.scale_values:
        try:
            scale_values = json.loads(q.scale_values)
        except (json.JSONDecodeError, TypeError) as e:
            logger.warning("Failed to parse scale_values JSON for column %s: %s", q.id, e)
            scale_values = None

    eq_group = getattr(q, 'equivalence_group', None)

    # The rule driving this column's value_numeric (the Variables view states it
    # per variable). Read from the loaded relationship rather than a query, so
    # `list_columns` pays ONE selectinload for the whole dataset and the
    # single-column callers pay one lazy load for their one column. `/data`
    # already has it loaded.
    #
    # ⚠️ Computed HERE rather than at the list endpoint on purpose: every caller
    # of this builder then returns an accurate value, so `None` can only ever
    # mean "no primary" — never "this endpoint did not look". That distinction
    # is the one the stated-basis family keeps being bitten by.
    #
    # #830f: the FULL list rides here too, from the same already-loaded
    # relationship. `primary_recode` stays because it carries `remaps_codes`,
    # which is computed rather than readable off a summary.
    # #1048: the offset is computed over the column's EFFECTIVE rules, once.
    column_rules = column_missing_rules(q)
    recode_definitions = [
        _recode_definition_summary(d, column_rules) for d in q.recode_definitions
    ]

    primary_recode = None
    primary = next((d for d in q.recode_definitions if d.is_primary), None)
    if primary is not None:
        rtype = primary.recode_type
        rtype = rtype.value if hasattr(rtype, "value") else rtype
        primary_recode = PrimaryRecodeSummary(
            id=primary.id,
            name=primary.name,
            recode_type=rtype,
            remaps_codes=_mapping_remaps_codes(primary.mapping, primary.ranges),
        )

    return DatasetColumnResponse(
        id=q.id,
        column_code=q.column_code,
        column_name=q.column_name,
        group_code=q.group_code,
        group_label=q.group_label,
        column_text=q.column_text,
        column_type=q.column_type.value if hasattr(q.column_type, 'value') else q.column_type,
        sequence_order=q.sequence_order,
        display_order=q.display_order,
        scale_labels=scale_labels,
        scale_values=scale_values,
        scale_points=q.scale_points,
        numeric_min=q.numeric_min,
        numeric_max=q.numeric_max,
        numeric_format=q.numeric_format,
        missing_values=parse_missing_rules(q.missing_values),  # #592

        source=q.source,
        # Row 45 (i) step 4 — parsed through the service, never inline: a
        # malformed spec must degrade to "not a managed column" rather than
        # 500 every request that touches this dataset.
        managed_spec=parse_managed_spec(q.managed_spec),
        expression=q.expression,
        depends_on_column_ids=_safe_json_loads(q.depends_on_column_ids) if q.depends_on_column_ids else None,
        stale=q.stale,
        demographic_subtype=q.demographic_subtype,
        primary_recode=primary_recode,
        recode_definitions=recode_definitions,
        # Decision B provenance. The ID rides the wire and the LABEL does not,
        # deliberately: `lib/dataset-column-label.ts::columnDisplayLabel` is the
        # single source for how a column is named (#575), the Variables view
        # already holds every column of the dataset, and resolving here would be
        # both a second naming rule and a lazy load per column. `derived_via` is
        # a snapshot of the rule's name, so it survives the source column's
        # deletion — which nulls the FK by design.
        derived_from_column_id=q.derived_from_column_id,
        derived_via=q.derived_via,
        equivalence_group_id=q.equivalence_group_id,
        equivalence_group_label=eq_group.label if eq_group else None,
        show_in_participant_profile=q.show_in_participant_profile,  # #353
    )


# ── Import endpoints ─────────────────────────────────────────────────────────



def _refuse_if_managed(dataset, action: str) -> None:
    """409 when `action` would change a tool-maintained dataset's ROW SET.

    THE gate for "locked spine, open columns" (row 45 (i) step 3). Ordinary
    datasets pass unconditionally, so a call site needs no branch of its own.
    409 rather than 403: the request is well-formed and the caller is entitled —
    it conflicts with what the table IS. The reason is the researcher's to read
    (`participant_dataset._REFUSALS`), so it is passed through verbatim.

    ⚠️ Every endpoint that deletes, appends or re-links a ROW must call this;
    `tests/test_participant_dataset.py::TestEveryRowSetEndpointAsksTheGate`
    fails the suite for one that does not.
    """
    refusal = managed_dataset_refusal(dataset, action)
    if refusal is not None:
        raise HTTPException(status_code=409, detail=refusal)


def _refuse_oversize_append(db: Session, dataset_id: int, incoming_rows: int) -> None:
    """400 when appending this file would take the dataset over the cell cap (#972).

    🔴 **Adding ONE record by hand asked this question and appending TEN THOUSAND
    did not** — `create_row` has carried `cell_count_error` since row 47 while the
    only bound on an append was the 50 MB byte cap on the file. The cheap operation
    was guarded and the expensive one was not, which is the reverse of what
    `create_row`'s own note reasons its way to.

    🔴 **CALL THIS BEFORE THE DUPLICATE-FINGERPRINT READ.** Both append steps read
    every existing value of the mapped columns to build their dedup fingerprints
    (`services/append_duplicates.py`) — ~3.6M values on the GSS corpus. Streamed
    since #1014 rather than loaded as ORM objects, it is still the expensive part,
    so a refusal placed after it would read the entire dataset in order to say
    the dataset is too large. Two `COUNT`s answer it first, which is
    `preview_dataset_csv`'s own rule: never spend the memory you are refusing.

    ⚠️ **The width is the DATASET's, not the file's.** An append maps onto columns
    that already exist, so the file's column count decides nothing about how wide
    the result is. `create_row` counts the same way, and the two are the only
    non-import writers that can grow a table.
    """
    existing_rows = (
        db.query(func.count(DatasetRow.id))
        .filter(DatasetRow.dataset_id == dataset_id)
        .scalar()
    ) or 0
    n_cols = (
        db.query(func.count(DatasetColumn.id))
        .filter(DatasetColumn.dataset_id == dataset_id)
        .scalar()
    ) or 0
    over = append_cell_count_error(existing_rows, incoming_rows, n_cols)
    if over:
        raise HTTPException(status_code=400, detail=over)


#: How many of the file's records the append preview shows. The duplicate count
#: covers the whole file; only the sample is capped.
APPEND_PREVIEW_ROWS = 10


def _append_column_meta(column: DatasetColumn) -> dict:
    """What `_resolve_append_cell` needs to know about one existing column.

    Shared by both append steps (#1014): the preview used to fingerprint the
    raw cell while the import fingerprinted the resolved one, so a code-format
    file appended to a value-labelled column matched duplicates at the import
    that the preview had reported as new.

    `scale_values` carries the codes the column was imported with (#28) — an
    SPSS scale may be 0-based or gapped, and an append must encode identically
    to the original import or the same label would mean two different numbers
    within one column.
    """
    scale_labels = None
    scale_values = None
    if column.scale_labels:
        try:
            scale_labels = json.loads(column.scale_labels)
        except (json.JSONDecodeError, TypeError) as e:
            logger.warning("Failed to parse scale_labels JSON for column %s during append: %s", column.id, e)
    if column.scale_values:
        try:
            scale_values = json.loads(column.scale_values)
        except (json.JSONDecodeError, TypeError) as e:
            logger.warning("Failed to parse scale_values JSON for column %s during append: %s", column.id, e)
    code_to_label = build_code_to_label(scale_labels, scale_values)
    return {
        "column_type": column.column_type.value,
        "scale_labels": scale_labels,
        "scale_values": scale_values,
        # #575 append parity: {code: label} lets a code-format file appended to
        # a value-labelled column substitute code→label so value_text (and the
        # dedup fingerprint) match the existing label rows. Empty for non-scale
        # columns → resolve_labelled_cell leaves them untouched.
        "code_to_label": code_to_label,
        # The column's label rule, built once rather than per cell (#1729).
        "resolve_label": label_resolver(code_to_label) if code_to_label else None,
        # #592: the column's missing rules — its declaration drives the append
        # missing channel in resolve_labelled_cell; #1048: with none, the
        # defaults its TYPE calls for.
        "missing_rules": column_missing_rules(column),
    }


def _resolve_append_cell(cell: str, meta: dict) -> tuple[str, float | None]:
    """One appended cell → the `(value_text, value_numeric)` it would be stored as."""
    return resolve_labelled_cell(
        cell, meta["column_type"], meta["scale_labels"],
        meta["scale_values"], meta["code_to_label"],
        missing_rules=meta["missing_rules"],
        resolve_label=meta["resolve_label"],
    )


def _parse_column_selection(raw: str | None, *, field: str = "columns") -> list[int] | None:
    """A JSON array of ORIGINAL column indices, or None for the whole file (#973 c).

    Validated HERE rather than trusted, because the selection decides what the
    adapter reads: a non-integer, a negative index or a duplicate would each
    produce a narrowed file that does not match what the wizard believes it
    chose. Order is the caller's and is preserved — the researcher may reorder.
    """
    if raw is None or raw == "":
        return None
    try:
        value = json.loads(raw)
    except json.JSONDecodeError as e:
        raise HTTPException(status_code=400, detail=f"Invalid {field}: {e}")
    if not isinstance(value, list) or not all(
        isinstance(i, int) and not isinstance(i, bool) for i in value
    ):
        raise HTTPException(status_code=400, detail=f"{field} must be a list of integers.")
    if not value:
        raise HTTPException(
            status_code=400,
            detail="Select at least one column to import.",
        )
    if any(i < 0 for i in value):
        raise HTTPException(status_code=400, detail=f"{field} must not contain negative indices.")
    if len(set(value)) != len(value):
        raise HTTPException(status_code=400, detail=f"{field} must not repeat a column.")
    return value


# ⚠️ NOT `/columns`: `GET /columns` on this same prefix already lists the
# PROJECT's existing dataset columns (the crosswalk's source). Two unrelated
# meanings on one path, separated only by the verb, is a trap for the next
# reader — this is the cheap half of `/preview`, and is named for it.
@router.post("/preview-columns", response_model=DatasetColumnsResponse)
async def describe_dataset_columns(
    project_id: int,
    file: UploadFile = File(...),
    sheet_name: str | None = Form(None),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """What columns this file has, and how big it is — WITHOUT reading it (#973 c).

    🔴 **The one dataset endpoint that does NOT apply `MAX_DATASET_CELLS`,
    deliberately.** It is the way out of that refusal: `/preview` cannot answer
    for an over-cap file (every format refuses before it has a column list —
    `.xlsx` on declared dimensions, `.sav` on metadata, CSV by bailing
    mid-stream), so a researcher told to "remove columns you do not need" had no
    way to see what the columns were. This answers that, then `/preview` runs
    against the chosen subset.

    Cheap by construction rather than by a limit: a row counter and five sample
    values per column. MEASURED on the GSS workbook — **0.15 s against 22.9 s for
    the full conversion**, because `describe_xlsx` reads the header row and the
    sheet's declared dimensions instead of every cell.
    """
    _get_project_or_404(db, project_id, user.id)

    content = await read_upload_with_limit(file)
    sheet_names: list[str] | None = None

    try:
        if is_xlsx_upload(file.filename, content):
            described = await run_in_threadpool(describe_xlsx, content, sheet_name)
            sheet_names = described["sheet_names"]
        elif is_sav_upload(file.filename, content):
            described = await run_in_threadpool(describe_sav, content)
        else:
            text, _ = await _read_csv_text(content)
            described = await run_in_threadpool(describe_csv_text, text)
    except (XlsxImportError, SavImportError) as e:
        logger.warning("column describe failed: %s", e)
        raise HTTPException(status_code=400, detail=str(e))
    except CsvReadError as e:
        # #1083 — the reader's own sentence names the line and the likely fault;
        # caught BEFORE the generic arm, which would rewrite it to "check the format".
        logger.warning("column describe failed: %s", e)
        raise HTTPException(status_code=400, detail=str(e))
    except (ValueError, csv.Error, TypeError) as e:
        logger.warning("column describe failed: %s", e)
        raise HTTPException(
            status_code=400,
            detail="Unable to read this file. Check the file format and try again.",
        )

    headers = described["headers"]
    if not headers:
        raise HTTPException(status_code=400, detail="This file has no columns.")
    rows = described["row_count"]
    samples = described["samples"]

    return DatasetColumnsResponse(
        columns=[
            DatasetColumnSummary(
                column_index=i,
                column_name=name,
                sample_values=samples[i] if i < len(samples) else [],
            )
            for i, name in enumerate(headers)
        ],
        total_rows=rows,
        # None, not a guess, when the format did not declare a row count (#539).
        cells=rows * len(headers) if rows >= 0 else None,
        max_cells=MAX_DATASET_CELLS,
        sheet_names=sheet_names,
    )


@router.post("/preview", response_model=DatasetPreviewResponse)
async def preview_dataset(
    project_id: int,
    file: UploadFile = File(...),
    sheet_name: str | None = Form(None),
    column_indices: str | None = Form(None),
    keep_heading_rows: Annotated[bool, Form()] = False,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Preview a dataset file (CSV, .xlsx #523, or SPSS .sav #28) before importing.

    ``column_indices`` (#973 c) is a JSON array of ORIGINAL column indices; the
    file is narrowed to them at the format seam, so the preview's statistics —
    and the cell cap — describe the selection and nothing else. Omitted for an
    ordinary import, which is every file that fits.
    """
    _get_project_or_404(db, project_id, user.id)

    selection = _parse_column_selection(column_indices, field="column_indices")
    upload = await _upload_to_csv_text(file, sheet_name, selection, keep_heading_rows)
    sav_meta = upload.sav_meta

    try:
        # #596: .sav carries its user-missing declaration, and the preview must
        # judge cells by it BEFORE inferring — type detection, na_count and
        # numeric_min/max all read the substantive set, so an overlay afterwards
        # cannot reach them. Without this, a preserved "Refused" reads as real
        # text and flips a column's suggested type.
        # #796: OFF THE EVENT LOOP. Inference is pure Python over every cell and
        # MEASURED at 9.8s on a 75,700 x 41 workbook — running it inline froze
        # the whole backend for that long, `/health` included (the Electron probe
        # the media path threadpools for). Its two neighbours in
        # `_upload_to_csv_text` were already threadpooled for the same reason;
        # this call was the one that was not. Safe to move: `preview_dataset_csv`
        # is pure — a str in, a dict out, no Session.
        result = await run_in_threadpool(
            preview_dataset_csv,
            upload.text,
            missing_rules_by_column=(
                {n: m.missing_rules for n, m in sav_meta.items() if m.missing_rules}
                if sav_meta else None
            ),
        )
    except DatasetTooLargeError as e:
        # #803: caught BEFORE the generic arm. This file parses fine; it is
        # simply too big, and saying "check the file format" would send the
        # researcher hunting a fault that does not exist (#797).
        # ⚠️ `ColumnSelectionError` is deliberately NOT listed: the narrowing it
        # comes from runs inside `_upload_to_csv_text`, above this block, and is
        # converted there. An arm here could never fire (#941).
        raise HTTPException(status_code=400, detail=str(e))
    except CsvReadError as e:
        # #1083 — see the describe endpoint: the sentence says where and why.
        logger.warning("CSV parse failed: %s", e)
        raise HTTPException(status_code=400, detail=str(e))
    except (ValueError, csv.Error, TypeError) as e:
        logger.warning("CSV parse failed: %s", e)
        raise HTTPException(status_code=400, detail="Unable to parse CSV file. Check the file format and try again.")

    # #28: SPSS carries an authoritative ordinal order + scale codes that no amount
    # of inference over the CSV text can recover. Overlay it onto the suggestions;
    # the wizard still shows them to the user for confirmation.
    if sav_meta:
        apply_sav_metadata(result["columns"], sav_meta)
    # #1235: the left-out rows held the question wording. Kept as records, they are data.
    if upload.headings and upload.headings_left_out:
        apply_to_columns(result["columns"], upload.headings)

    return DatasetPreviewResponse(
        total_rows=result["total_rows"],
        columns=[DatasetColumnPreview(**col) for col in result["columns"]],
        sheet_names=upload.sheet_names,
        # #985: a narrowed file is exactly as wide as the selection, so its own
        # read finds nothing — the ORIGINAL's report comes from the narrowing.
        overlong_records=(
            upload.narrowed_overlong.as_payload() if upload.narrowed_overlong is not None
            else result["overlong_records"]
        ),
        words_to_check=upload.words_to_check,
        extra_heading_rows=upload.headings_payload(),
    )


def _inject_sav_missing_rules(
    column_configs: list[dict], sav_meta: dict, csv_text: str,
) -> None:
    """Seed each column config with SPSS's user-missing declaration (#596).

    In place. The configs key on ``column_index``; ``sav_meta`` keys on the SPSS
    variable NAME, which is the CSV header the adapter just wrote — so the header
    row is the join. An explicit config value wins (the wizard may override SPSS
    once it offers the control, and an empty list `[]` is a real declaration
    meaning "nothing is missing", so only `None` counts as absent).

    Injection happens AFTER the config's pydantic validation (the configs are
    plain dicts here), so the rules route through the same shared payload
    validator the schemas use (#614 — no second unguarded write path). Per
    column and fail-safe: a pathological declaration (e.g. a label colliding
    with another rule's value) is dropped WITH a warning — for that column the
    behavior degrades to pre-#596, never a whole-import 400 over one weird
    variable's metadata.
    """
    from ..services.missing_values import normalize_missing_rules_payload

    header = CsvRecords(csv_text).header
    for cfg in column_configs:
        idx = cfg.get("column_index")
        if not isinstance(idx, int) or not (0 <= idx < len(header)):
            continue
        if cfg.get("missing_values") is not None:
            continue
        meta = sav_meta.get(header[idx])
        if meta is not None and meta.missing_rules:
            try:
                cfg["missing_values"] = normalize_missing_rules_payload(
                    list(meta.missing_rules))
            except ValueError as e:
                logger.warning(
                    "Dropping .sav missing declaration for %r: %s",
                    header[idx], e,
                )


@router.post("/import", response_model=DatasetImportResponse)
async def import_dataset(
    project_id: int,
    file: UploadFile = File(...),
    import_config: str = Form(...),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Import a dataset CSV with confirmed column configs."""
    _get_project_or_404(db, project_id, user.id)

    # Parse import config
    try:
        config = DatasetImportRequest.model_validate(json.loads(import_config))
    except (json.JSONDecodeError, ValueError) as e:
        raise HTTPException(
            status_code=400, detail=f"Invalid import config: {e}",
        )

    # #973 (c): narrow to the SAME selection the preview was given. The wizard's
    # `column_index` values are positions in the narrowed text, so this list and
    # the preview's must agree or the researcher's type choices land on other
    # columns. It is validated the same way the preview's Form field is.
    selection = config.source_column_indices
    if selection is not None:
        selection = _parse_column_selection(
            json.dumps(selection), field="source_column_indices",
        )
    upload = await _upload_to_csv_text(
        file, config.sheet_name, selection, config.keep_heading_rows,
    )
    text, sav_meta, narrowed_overlong = (
        upload.text, upload.sav_meta, upload.narrowed_overlong,
    )

    # Convert Pydantic models to dicts for the service
    column_configs = [cfg.model_dump() for cfg in config.column_configs]

    # #596: SPSS's own user-missing declaration is injected HERE, server-side,
    # from the metadata this endpoint re-reads anyway — NOT threaded through the
    # wizard. The adapter now preserves user-missing codes instead of blanking
    # them (they used to vanish entirely), so if the declaration failed to
    # arrive, every "99 = Refused" would import as ordinary data and feed the
    # means — strictly worse than the old destructive blank. Owning it on the
    # server makes that impossible: it cannot be lost by a client that omits the
    # field, and a direct API caller gets it too. Same "the import must protect
    # itself" logic as the format gate. An explicit config value still wins, so
    # the wizard can override SPSS once it offers the control.
    if sav_meta:
        _inject_sav_missing_rules(column_configs, sav_meta, text)

    try:
        result = import_dataset_csv(
            db=db,
            project_id=project_id,
            name=config.name,
            column_configs=column_configs,
            file_contents=text,
            description=config.description,
            source=config.source,
            participant_link_column_index=config.participant_link_column_index,
            # #985: the ORIGINAL file's report when a selection narrowed it.
            overlong=narrowed_overlong,
        )
    except DatasetTooLargeError as e:
        # #803: same reason as the preview arm — this file is fine, it is too
        # big, and "check the file format" would be a wrong diagnosis (#797).
        # ⚠️ `ColumnSelectionError` is converted at the seam; see the preview.
        db.rollback()
        raise HTTPException(status_code=400, detail=str(e))
    except CsvReadError as e:
        db.rollback()
        logger.warning("Dataset import failed: %s", e)
        raise HTTPException(status_code=400, detail=str(e))
    except LinkColumnError as e:
        # #1753: the file is fine; the link column is not an identifier. Its
        # sentence names the column and the ways out — before the generic arm.
        db.rollback()
        raise HTTPException(status_code=400, detail=str(e))
    except NothingToImportError as e:
        # #1763 IW-11: every column skipped — the file is fine, so not the
        # generic "check the file format" arm.
        db.rollback()
        raise HTTPException(status_code=400, detail=str(e))
    except (ValueError, csv.Error, TypeError, KeyError) as e:
        db.rollback()
        logger.warning("Dataset import failed: %s", e)
        raise HTTPException(status_code=400, detail="Import failed. Check the file format and column configuration.")

    log_action(
        db,
        action="imported",
        entity_type="dataset",
        entity_id=result["dataset_id"],
        user_id=user.id,
        project_id=project_id,
        details={
            "name": config.name,
            "columns_created": result["columns_created"],
            "rows_created": result["rows_created"],
            "values_created": result["values_created"],
            # #414: record what linking did when it ran
            **(
                {
                    "participants_linked": result["participant_link_report"]["linked"],
                    "participants_created": result["participant_link_report"]["created"],
                }
                if result.get("participant_link_report")
                else {}
            ),
        },
    )
    # Service flushed; commit import data + audit log together
    db.commit()

    return DatasetImportResponse(**result)


# ── Read endpoints ───────────────────────────────────────────────────────────


@router.get("/", response_model=DatasetListResponse)
async def list_datasets(
    project_id: int,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """List datasets for a project with column and row counts."""
    _get_project_or_404(db, project_id, user.id)

    datasets = (
        db.query(Dataset)
        .filter(Dataset.project_id == project_id)
        .order_by(Dataset.created_at.desc())
        .all()
    )

    if not datasets:
        return DatasetListResponse(datasets=[], total=0)

    dataset_ids = [d.id for d in datasets]

    # Batch COUNT queries — column counts + open-ended in one pass
    col_stats = (
        db.query(
            DatasetColumn.dataset_id,
            func.count(DatasetColumn.id),
            func.count(case(
                (DatasetColumn.column_type.in_([ColumnType.OPEN_TEXT.value]), DatasetColumn.id),
                else_=None,
            )),
        )
        .filter(DatasetColumn.dataset_id.in_(dataset_ids))
        .group_by(DatasetColumn.dataset_id)
        .all()
    )
    column_counts = {r[0]: r[1] for r in col_stats}
    open_ended_counts = {r[0]: r[2] for r in col_stats}
    row_counts = dict(
        db.query(DatasetRow.dataset_id, func.count(DatasetRow.id))
        .filter(DatasetRow.dataset_id.in_(dataset_ids))
        .group_by(DatasetRow.dataset_id)
        .all()
    )

    items = [
        _dataset_to_response(
            ds,
            column_count=column_counts.get(ds.id, 0),
            row_count=row_counts.get(ds.id, 0),
            open_ended_count=open_ended_counts.get(ds.id, 0),
        )
        for ds in datasets
    ]

    return DatasetListResponse(datasets=items, total=len(items))


@router.post("", response_model=DatasetResponse, status_code=201)
async def create_dataset(
    project_id: int,
    req: DatasetCreate,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Author a dataset by hand — no file (queue row 47).

    🔴 **Declared `@router.post("")`, never `"/"`.** The sibling GET root is one
    of the two tolerated legacy `"/"` roots and the client calls it WITH the
    slash; declaring `"/"` here would register `…/datasets/` and 307-redirect a
    slash-less POST to the absolute backend origin, which is cross-origin in the
    Vite dev setup and silently drops the credentialed body.

    🔴 **The dataset is ORDINARY: `managed_kind` stays NULL**, so it keeps every
    affordance — delete, delete a record, append a file, link a participant.
    `managedDatasetRefusal` returns null for it by construction, which is the
    whole point of keying that predicate on one property rather than on a list.
    Do NOT reuse the participant table's refusals here.

    Born with no columns and no rows; see `DatasetCreate` for why.
    """
    _get_project_or_404(db, project_id, user.id)

    dataset = Dataset(
        project_id=project_id,
        # #925 — the trim is the SCHEMA's (`DatasetCreate._trim_name`). It was here,
        # after validation, so `min_length=1` passed a whitespace-only name and this
        # line stored `""`.
        name=req.name,
        description=req.description,
        # Import PROVENANCE, and nothing was imported — the same call
        # `create_participant_dataset` makes for the same reason.
        source=None,
    )
    db.add(dataset)
    db.flush()

    log_action(
        db,
        action="dataset_created",
        entity_type="dataset",
        entity_id=dataset.id,
        user_id=user.id,
        project_id=project_id,
        details={"name": dataset.name, "authored": True},
    )
    db.commit()
    db.refresh(dataset)

    return _dataset_to_response(dataset, column_count=0, row_count=0)


# ── The participant dataset (row 45 (i) step 4) ──────────────────────────────
#
# ⚠️ Declared BEFORE `/{dataset_id}` on purpose: FastAPI matches in declaration
# order, so a literal segment registered after the parameterised one is
# unreachable — `participants` would be parsed as a dataset id and 422.


#: #1073 (c) — how long a second press of *Add participant table* waits for the
#: first. A first create measured 31.6–33.2 s on 122,382 participants (#1033);
#: this leaves room for that and a margin, and is bounded so a hung request
#: cannot hold a worker thread forever.
PARTICIPANT_TABLE_WAIT_SECONDS = 120.0


def _create_and_score_participant_table(db: Session, project_id: int, user_id: int) -> int:
    """Create (or find) the table and refresh it — with the project's turn held."""
    existing = get_participant_dataset(db, project_id)
    try:
        dataset = create_participant_dataset(db, project_id)
    except IntegrityError:
        # `uq_datasets_project_managed_kind`: another PROCESS created it between
        # the read above and this insert (this process's turn rules out another
        # request here). It is the table the researcher asked for.
        db.rollback()
        existing = dataset = get_participant_dataset(db, project_id)
        if dataset is None:
            raise
    dataset_id = dataset.id
    if existing is None:
        log_action(
            db,
            action="participant_dataset_created",
            entity_type="dataset",
            entity_id=dataset_id,
            user_id=user_id,
            project_id=project_id,
        )
    refresh_participant_dataset(db, project_id)
    db.commit()
    return dataset_id


@router.post("/participants", response_model=DatasetResponse, status_code=201)
def create_participants_dataset(
    project_id: int,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Create (or return) this project's participant dataset, filled and scored.

    🔴 **THE CREATION AFFORDANCE — until this endpoint existed, nothing in the
    product could make a participant dataset at all**, so step 3's whole seam was
    unreachable and auditing its absence was a false positive.

    Idempotent by `uq_datasets_project_managed_kind`: a second call returns the
    existing table rather than 409ing, because the button that calls it is a
    "take me to my participant table" affordance and a double-click is not an
    error.

    It refreshes on creation so the table is never born empty — an empty table is
    what makes a new capability read as broken.

    ⚠️ **Plain `def`, like the refresh below, and for its reason** — it runs the
    same whole-project rollup, on every call.

    ⚠️ **The new table is COMMITTED before its scores are computed (#1033).**
    `refresh_participant_dataset` commits its claim before the rollup, so the
    table, its rows and this audit entry land first and the rollup then reads
    with no write lock held. A refresh that fails leaves a table with rows and
    no scores, marked stale — which the next press of this button refreshes.

    🔴 **ONE create or refresh at a time (#1073 c).** Two presses used to race:
    both inserted the table and one died on `uq_datasets_project_managed_kind` —
    a 500, against the idempotent promise above. Creation and its refresh now
    hold the project's `participant_table_turn`; a second press WAITS for the
    first and returns the table it built, without a second refresh. A collision
    on the index (another PROCESS got there first) re-reads that table.
    """
    _get_project_or_404(db, project_id, user.id)

    try:
        with participant_table_turn(project_id):
            dataset_id = _create_and_score_participant_table(db, project_id, user.id)
    except ParticipantTableBusy:
        # A double press, or a refresh already running from the Data view. End
        # this request's read transaction before waiting, then return what the
        # other one leaves. The wait is bounded; the client sets no timeout.
        db.rollback()
        dataset = None
        if wait_for_participant_table_turn(project_id, PARTICIPANT_TABLE_WAIT_SECONDS):
            dataset = get_participant_dataset(db, project_id)
        if dataset is None:
            raise HTTPException(status_code=409, detail=PARTICIPANT_TABLE_BUSY_MESSAGE)
        dataset_id = dataset.id
    dataset = db.get(Dataset, dataset_id)

    col_count = (
        db.query(func.count(DatasetColumn.id))
        .filter(DatasetColumn.dataset_id == dataset.id)
        .scalar()
    )
    row_count = (
        db.query(func.count(DatasetRow.id))
        .filter(DatasetRow.dataset_id == dataset.id)
        .scalar()
    )
    return _dataset_to_response(
        dataset, column_count=col_count, row_count=row_count,
    )


@router.post("/participants/refresh", response_model=ParticipantDatasetRefreshResponse)
def refresh_participants_dataset(
    project_id: int,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
    # 🔴 Who is fully coded is colleagues' progress: only for a request that says the viewer
    # is not blind, as `routers/code_variables.py` has it.
    include_team: bool = False,
):
    """Recompute the participant dataset's rows AND every column the tool keeps in it.

    🔴 **ON THE DATASET, NOT THE COLUMN, deliberately departing from
    `POST …/columns/{id}/recompute`.** The rollup is ONE project-wide scan that
    produces every participant's every score at once, so a per-column verb would
    re-run that whole scan once per rated code to write numbers it already had.
    The Data view's per-column Recompute item calls this and says so.

    ⚠️ A GET may not do this (DEC-C, and `GET …/data` is the endpoint paginated
    for scale). The snapshot moves when the researcher says so.

    ⚠️ **Plain `def` (#837's rule): it awaits nothing, and as `async def` the
    whole rollup ran ON the event loop** — measured on BES (843,408 coded cells),
    19.3 s with every concurrent request, `/health` included, held for 19.3 s.
    Pinned in `test_endpoint_event_loop.py::MUST_BE_SYNC`.

    ⚠️ **Off the loop it runs BESIDE other writers, so its transaction shape is
    the other half (#1033):** the service commits a claim, reads the rollup with
    no write lock held, then writes in one short transaction that this commit
    ends. See `refresh_participant_dataset`.
    """
    _get_project_or_404(db, project_id, user.id)

    try:
        report = refresh_participant_dataset(db, project_id)
    except ParticipantTableBusy as busy:
        # #1073 (c): a second refresh while one runs — 409, nothing touched.
        raise HTTPException(status_code=409, detail=str(busy)) from None
    if report is None:
        raise HTTPException(
            status_code=404,
            detail=(
                "This project has no participant table yet. Create one from the "
                "Datasets page to hold per-person variables."
            ),
        )
    db.commit()
    filled = report.code_progress if include_team else None

    return ParticipantDatasetRefreshResponse(
        rows_added=report.rows_added,
        rows_removed=report.rows_removed,
        columns_added=report.columns_added,
        columns_removed=report.columns_removed,
        metrics_removed=report.metrics_removed,
        cells_written=report.cells_written,
        cells_cleared=report.cells_cleared,
        participants_scored=report.participants_scored,
        participants_coded_unrated=report.participants_coded_unrated,
        excluded_ratings=report.excluded_ratings,
        synced_at=report.synced_at,
        code_progress=None if filled is None else CodeVariableProgress(**vars(filled)),
    )


@router.get("/columns", response_model=ProjectColumnListResponse)
async def list_all_columns(
    project_id: int,
    ungrouped: bool = False,
    dataset_id: int | None = None,
    search: str | None = None,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """List all columns across all datasets in a project."""
    _get_project_or_404(db, project_id, user.id)

    query = (
        db.query(DatasetColumn)
        .join(Dataset)
        .options(
            joinedload(DatasetColumn.dataset),
            joinedload(DatasetColumn.equivalence_group),
            joinedload(DatasetColumn.recode_definitions),
        )
        .filter(Dataset.project_id == project_id)
    )

    # Exclude skip type
    query = query.filter(DatasetColumn.column_type != ColumnType.SKIP)

    if ungrouped:
        query = query.filter(DatasetColumn.equivalence_group_id.is_(None))

    if dataset_id is not None:
        query = query.filter(DatasetColumn.dataset_id == dataset_id)

    if search:
        search_term = f"%{search}%"
        query = query.filter(
            (DatasetColumn.column_text.ilike(search_term)) |
            (DatasetColumn.column_code.ilike(search_term))
        )

    columns = query.order_by(
        Dataset.name,
        DatasetColumn.sequence_order,
    ).all()

    items = []
    for q in columns:
        qtype = q.column_type.value
        if qtype == "skip":
            continue
        # Phase 4.5: enrich with scale_labels (for mismatch v2 detection) and
        # recode_def_count (for the TypePickerPopover pre-flight gate).
        scale_labels_parsed: list[str] | None = None
        if q.scale_labels:
            try:
                parsed = json.loads(q.scale_labels) if isinstance(q.scale_labels, str) else q.scale_labels
                if isinstance(parsed, list):
                    scale_labels_parsed = [str(x) for x in parsed]
            except (ValueError, TypeError):
                scale_labels_parsed = None
        items.append(ProjectColumnInfo(
            id=q.id,
            dataset_id=q.dataset_id,
            dataset_name=q.dataset.name,
            dataset_color=q.dataset.color,
            column_code=q.column_code,
            column_name=q.column_name,
            column_text=q.column_text,
            column_type=qtype,
            scale_points=q.scale_points,
            scale_labels=scale_labels_parsed,
            recode_def_count=len(q.recode_definitions or []),
            equivalence_group_id=q.equivalence_group_id,
            equivalence_group_label=q.equivalence_group.label if q.equivalence_group else None,
        ))

    return ProjectColumnListResponse(columns=items, total=len(items))


@router.get(
    "/{dataset_id}",
    response_model=DatasetResponse,
)
async def get_dataset(
    project_id: int,
    dataset_id: int,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Get a single dataset with column and row counts."""
    ds = _get_dataset_or_404(db, project_id, dataset_id, user.id)

    col_count = (
        db.query(func.count(DatasetColumn.id))
        .filter(DatasetColumn.dataset_id == dataset_id)
        .scalar()
    )
    row_count = (
        db.query(func.count(DatasetRow.id))
        .filter(DatasetRow.dataset_id == dataset_id)
        .scalar()
    )

    return _dataset_to_response(ds, column_count=col_count, row_count=row_count)


@router.patch("/{dataset_id}")
async def update_dataset(
    project_id: int,
    dataset_id: int,
    data: DatasetUpdate,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Update dataset name and/or description."""
    ds = _get_dataset_or_404(db, project_id, dataset_id, user.id)

    renamed = "name" in data.model_fields_set and data.name != ds.name
    was = quoted_as(ds)
    for field in data.model_fields_set:
        setattr(ds, field, getattr(data, field))
    follow_rename(db, project_id, ds, was)
    if renamed:
        # A variable group grouped BY DATASET labels its groups with dataset
        # names, so its saved result shows the old name until recomputed.
        mark_dataset_grouped_metrics_stale(db, project_id, dataset_id)

    # #898 — BEFORE the commit, not after. `log_action` only `db.add`s the entry;
    # it never commits. `get_db` only CLOSES the session, so an entry added after
    # the commit is discarded and the rename is never audited — measured, and
    # this was the ONLY site in any router with the two in this order.
    log_action(
        db,
        action="dataset_updated",
        entity_type="dataset",
        entity_id=ds.id,
        user_id=user.id,
        project_id=project_id,
    )

    db.commit()
    db.refresh(ds)

    col_count = (
        db.query(func.count(DatasetColumn.id))
        .filter(DatasetColumn.dataset_id == dataset_id)
        .scalar()
    )
    row_count = (
        db.query(func.count(DatasetRow.id))
        .filter(DatasetRow.dataset_id == dataset_id)
        .scalar()
    )

    return _dataset_to_response(ds, column_count=col_count, row_count=row_count)


def _removal_plan_response(
    db: Session, plan: ColumnRemovalPlan, blocked_by: list[str] | None = None,
) -> RemovalPlanResponse:
    """The removal plan as the delete confirmations read it — names and counts."""
    # Quick compute's own metrics are `origin="auto"`: a cache any chart rebuilds.
    # Everything else was created on purpose, and is named.
    saved = [
        name for (name,) in
        db.query(MetricDefinition.name)
        .filter(
            MetricDefinition.id.in_(plan.removed_metric_ids),
            MetricDefinition.origin != "auto",
        )
        .order_by(MetricDefinition.name)
        .all()
    ] if plan.removed_metric_ids else []
    names = {
        d_id: name for d_id, name in
        db.query(AnalysisDomain.id, AnalysisDomain.name)
        .filter(AnalysisDomain.id.in_(plan.recalculated_domain_ids + plan.emptied_domain_ids))
        .all()
    } if (plan.recalculated_domain_ids or plan.emptied_domain_ids) else {}
    refusal = None
    if plan.refusal is not None:
        detail = plan.refusal.detail
        refusal = detail.get("message") if isinstance(detail, dict) else str(detail)
    return RemovalPlanResponse(
        saved_metrics_removed=saved,
        tests_removed=len(plan.test_ids),
        groups_recalculated=[
            RemovalPlanGroup(id=d, name=names.get(d, f"#{d}")) for d in plan.recalculated_domain_ids
        ],
        groups_removed=[
            RemovalPlanGroup(id=d, name=names.get(d, f"#{d}")) for d in plan.emptied_domain_ids
        ],
        refusal=refusal,
        blocked_by=blocked_by or [],
    )


@router.get("/{dataset_id}/removal-plan", response_model=RemovalPlanResponse)
def get_dataset_removal_plan(
    project_id: int,
    dataset_id: int,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """What deleting this dataset would remove, recalculate or refuse (#1175).

    Read-only, and computed by the function the delete runs. Plain `def`: it
    reads every column of the dataset.
    """
    _get_dataset_or_404(db, project_id, dataset_id, user.id)
    column_ids = [
        r[0] for r in
        db.query(DatasetColumn.id).filter(DatasetColumn.dataset_id == dataset_id).all()
    ]
    return _removal_plan_response(db, plan_column_removal(db, project_id, column_ids))


@router.delete("/{dataset_id}")
async def delete_dataset(
    project_id: int,
    dataset_id: int,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Delete an entire dataset and all its columns, rows, and values."""
    dataset = _get_dataset_or_404(db, project_id, dataset_id, user.id)
    _refuse_if_managed(dataset, ACTION_DELETE_DATASET)

    # 🔴 The ONE column cascade (`services/column_cleanup.py`), scoped to every
    # column of the dataset. This endpoint carried its own inline copy of the
    # six steps until the saved-statistics batch (2026-10-10), which had to
    # change both copies the same three ways (#1168 doors 2–3) — so it calls
    # the service instead. A surviving cross-dataset group left unpaired is
    # refused with 409 `cross_dataset_unpaired` before anything is written.
    column_ids = [
        r[0] for r in
        db.query(DatasetColumn.id)
        .filter(DatasetColumn.dataset_id == dataset_id)
        .all()
    ]
    delete_column_references(db, project_id, column_ids, validate_domains=True)
    # #1546 (D157) — its answers' edit wording leaves the audit trail with them.
    strip_deleted_answer_words(db, project_id, dataset_id=dataset.id)

    log_action(
        db,
        action="deleted",
        entity_type="dataset",
        entity_id=dataset.id,
        user_id=user.id,
        project_id=project_id,
        details={"name": dataset.name},
    )

    db.delete(dataset)
    mark_participant_scores_stale(db, project_id)  # D408 — its answers' codings went with it
    db.commit()
    return {"ok": True}


@router.delete("/{dataset_id}/rows/{row_id}")
async def delete_row(
    project_id: int,
    dataset_id: int,
    row_id: int,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Delete a single dataset row (case) and all its values."""
    dataset = _get_dataset_or_404(db, project_id, dataset_id, user.id)
    _refuse_if_managed(dataset, ACTION_DELETE_ROW)
    row = (
        db.query(DatasetRow)
        .filter(
            DatasetRow.id == row_id,
            DatasetRow.dataset_id == dataset_id,
        )
        .first()
    )
    if not row:
        raise HTTPException(status_code=404, detail="Row not found")

    # Get all column IDs for the dataset before deleting
    col_ids = [
        c[0] for c in db.query(DatasetColumn.id)
        .filter(DatasetColumn.dataset_id == dataset_id)
        .all()
    ]

    # #1546 (D157) — its answers' edit wording leaves the audit trail with them.
    strip_deleted_answer_words(db, project_id, row_ids=[row.id])
    if row.participant_id is not None:
        mark_participant_scores_stale(db, project_id)  # D408 — that person's answers go
    db.delete(row)
    db.flush()

    if col_ids:
        mark_metrics_stale(db, project_id, column_ids=col_ids)

    log_action(
        db,
        action="deleted",
        entity_type="dataset_row",
        entity_id=row.id,
        user_id=user.id,
        project_id=project_id,
        details={"record": row.row_identifier},
    )
    db.commit()
    return {"ok": True}


@router.get(
    "/{dataset_id}/columns",
    response_model=list[DatasetColumnResponse],
)
async def list_columns(
    project_id: int,
    dataset_id: int,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """List columns for a dataset, ordered by sequence."""
    _get_dataset_or_404(db, project_id, dataset_id, user.id)

    columns = (
        db.query(DatasetColumn)
        .options(
            joinedload(DatasetColumn.equivalence_group),
            # ONE extra query for the whole dataset instead of one per column
            # when `_column_to_response` reads the primary. A dataset is capped
            # at 500 columns, so a lazy load here would be up to 500 round trips
            # on the Variables view's only query.
            selectinload(DatasetColumn.recode_definitions),
        )
        .filter(DatasetColumn.dataset_id == dataset_id)
        .order_by(DatasetColumn.sequence_order)
        .all()
    )

    return [_column_to_response(q) for q in columns]


# `GET /{dataset_id}/rows` (a row summary with value counts) was DELETED
# 2026-09-06 (#882). Its client method `datasetsApi.listRows` was declared and
# called by nothing, and the grid reads `/data` — which is paginated (#800),
# unlike this endpoint, which returned every row of the dataset. Removed rather
# than kept as substrate because nothing has ever reached it and a paginated
# replacement would not look like this.


@router.get(
    "/{dataset_id}/rows/{row_id}",
    response_model=DatasetRowDetail,
)
async def get_row(
    project_id: int,
    dataset_id: int,
    row_id: int,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Get a single row with all its values."""
    _get_dataset_or_404(db, project_id, dataset_id, user.id)

    row = (
        db.query(DatasetRow)
        .options(joinedload(DatasetRow.values))
        .filter(
            DatasetRow.id == row_id,
            DatasetRow.dataset_id == dataset_id,
        )
        .first()
    )
    if not row:
        raise HTTPException(status_code=404, detail="Row not found")

    return DatasetRowDetail(
        id=row.id,
        participant_id=row.participant_id,
        row_identifier=row.row_identifier,
        submitted_at=row.submitted_at,
        values=[
            DatasetValueResponse(
                id=v.id,
                column_id=v.column_id,
                value_text=v.value_text,
                value_numeric=v.value_numeric,
            )
            for v in row.values
        ],
    )


# ── Grid paging (#800) ───────────────────────────────────────────────────────
# The default is what the grid asks for when it doesn't say. Sized from the
# MEASURED cost: the unpaginated endpoint returned 226 MB of JSON for 75,699
# rows, i.e. ~3 KB per row at 41 columns — so 200 rows is ~600 KB, and ~8,200
# cells of DOM, which is the order the grid already renders comfortably today
# (the largest pre-existing dataset in the corpus is 120 rows).
# ⚠️ Raising MAX_DATASET_PAGE_SIZE re-opens the payload problem in proportion;
# it is a bound on what a caller may ASK for, not a tuning knob.
DATASET_PAGE_SIZE = 200
MAX_DATASET_PAGE_SIZE = 1_000

# `dataset_row_order` and `rows_before` live in `services/dataset_rows.py` since
# #1053 (imported above): the record picker's search is a SERVICE and orders its
# page the same way, and a service must not import a router.


@router.get(
    "/{dataset_id}/data",
    response_model=DatasetDataResponse,
)
async def get_dataset_data(
    project_id: int,
    dataset_id: int,
    # ⚠️ `Annotated[...] = <value>`, NOT `= Query(<value>)`. FastAPI resolves a
    # `Query(...)` default only through the HTTP layer, so the many tests that
    # call this coroutine DIRECTLY would receive the `Query` object itself as
    # the value — three of them failed exactly that way. With Annotated the
    # default is a real int and both entry points agree.
    limit: Annotated[int, Query(ge=1, le=MAX_DATASET_PAGE_SIZE)] = DATASET_PAGE_SIZE,
    offset: Annotated[int, Query(ge=0)] = 0,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
    # #1608 — bare default, LAST (direct-call tests); the grid sends it while blind.
    coder_ids: str | None = None,
    # #1627 — the page's records BY ID, for a sorted, searched or filtered grid, and the words to mark.
    row_ids: str | None = None,
    find: str | None = None,
):
    """One PAGE of dataset data as a spreadsheet-like grid (#800).

    🔴 **#1627 — with ``row_ids`` the page is THOSE records, in that order**, and ``offset`` is only
    said back: the grid holds a list made once by `GET …/record-list` and asks for a slice of it, so
    no refetch can move a record. A record that has gone, or is not in this dataset, is left out:
    the answer can be shorter than what was asked. An empty ``row_ids`` is a page of nothing (a
    search that found no record), never "every record".

    ⚠️ **This used to return every row with every value in one response.**
    MEASURED on a 75,699 x 41 import (3,103,659 values): **90.1s, 226 MB of
    JSON, ~5.9 GB peak RSS** — on the 2 GB VPS this project targets that request
    is an OOM kill, not a slow response, and the client aborted at its 30s
    default long before it could arrive.

    ``total_rows`` is the count for the WHOLE dataset, not the page — every
    caller that displays "N records" needs the total, and `DatasetResponse.
    row_count` carries the same number for the same reason.

    ⚠️ ``linked_participants`` is deliberately DATASET-scoped rather than
    page-scoped. It backs the picker's already-linked guard, and deriving it
    from the loaded page would let a researcher pick a participant already
    linked on another page — refused by ``uq_dataset_rows_dataset_participant``,
    so a 409 rather than corruption, but an offer we should never have made. It
    is bounded by the number of LINKED participants, not by row count.

    🔴 **#1608 — while blind, the participant table's rating columns are left out.**
    They are one shared snapshot of every coder's ratings, so a viewer scoped to
    ``coder_ids`` gets neither their headers nor their cells, and
    ``withheld_rating_columns`` says how many (the grid says why). The rule:
    `participant_scores.withheld_rating_column_ids`.
    """
    ds = _get_dataset_or_404(db, project_id, dataset_id, user.id)
    withheld = withheld_rating_column_ids(db, ds, parse_int_list(coder_ids))

    # Columns ordered by sequence, with recode definitions and equivalence group eager-loaded
    columns = (
        db.query(DatasetColumn)
        .options(
            joinedload(DatasetColumn.recode_definitions),
            joinedload(DatasetColumn.equivalence_group),
        )
        .filter(DatasetColumn.dataset_id == dataset_id)
        .order_by(
            DatasetColumn.display_order.asc().nulls_last(),
            DatasetColumn.sequence_order,
        )
        .all()
    )
    columns = [c for c in columns if c.id not in withheld]  # #1608

    # The dataset's TOTAL row count — the page below cannot supply it.
    total_rows = (
        db.query(func.count(DatasetRow.id))
        .filter(DatasetRow.dataset_id == dataset_id)
        .scalar()
    ) or 0

    # Dataset-scoped already-linked map (see the docstring). Bounded by linked
    # participants, so it stays small even on a 75,699-row dataset.
    linked_participants = {
        str(pid_): ident or ""
        for pid_, ident in db.query(DatasetRow.participant_id, DatasetRow.row_identifier)
        .filter(
            DatasetRow.dataset_id == dataset_id,
            DatasetRow.participant_id.isnot(None),
        )
        .all()
    }

    # ONE PAGE of rows, values and participant eagerly loaded.
    # ⚠️ VERIFIED, not assumed: `joinedload` of a COLLECTION plus `limit` is the
    # classic trap where LIMIT counts JOINed rows instead of entities.
    # SQLAlchemy 2.0 wraps this in a subquery (`anon_1`) — checked against the
    # real 75,699-row dataset: limit 5 returns 5 entities, each with all 41
    # values. Do not "optimise" the subquery away.
    page = db.query(DatasetRow).options(
        joinedload(DatasetRow.values),
        joinedload(DatasetRow.participant),
    )
    if row_ids is None:
        rows = (
            page.filter(DatasetRow.dataset_id == dataset_id)
            .order_by(*dataset_row_order())
            .offset(offset)
            .limit(limit)
            .all()
        )
        numbers = {row.id: offset + i + 1 for i, row in enumerate(rows)}
    else:
        asked = _record_ids_of_one_page(row_ids)
        # Read by id alone and scoped in Python (`sql-id-sets.md` §6).
        held = {
            row.id: row for row in page.filter(DatasetRow.id.in_(asked))
            if row.dataset_id == dataset_id
        }
        rows = [held[row_id] for row_id in asked if row_id in held]
        numbers = record_numbers(
            db, dataset_id, [row.id for row in rows if not row.row_identifier],
        )
    found = find_in_records(db, [row.id for row in rows], find or "", withheld=withheld)

    # Build dataset response with counts from loaded collections
    dataset_resp = _dataset_to_response(
        ds,
        column_count=len(columns),
        # The DATASET's count, never the page's — this drives "N records".
        row_count=total_rows,
    )

    # Build data rows
    data_rows = []
    for row in rows:
        values_dict: dict[str, DatasetValueCell] = {}
        for val in row.values:
            if val.column_id in withheld:  # #1608 — never a withheld column's cell
                continue
            values_dict[str(val.column_id)] = DatasetValueCell(
                id=val.id,
                value_text=val.value_text,
                value_numeric=val.value_numeric,
            )

        participant_name = None
        if row.participant:
            participant_name = row.participant.display_name or row.participant.identifier

        data_rows.append(DatasetDataRow(
            id=row.id,
            participant_id=row.participant_id,
            participant_display_name=participant_name,
            row_identifier=row.row_identifier,
            record_number=None if row.row_identifier else numbers.get(row.id),
            submitted_at=row.submitted_at,
            values=values_dict,
            found=DatasetRowFound(**found[row.id]._asdict()) if row.id in found else None,
        ))

    # Build column responses. `_column_to_response` carries `recode_definitions`
    # since #830f, so this is a plain splat — the per-definition serialization
    # that used to live here moved into `_recode_definition_summary`.
    #
    # ⚠️ Passing `recode_definitions=` again here would be a DUPLICATE keyword
    # argument, i.e. a `TypeError` on every `/data` request. The field crossing
    # from the base schema is exactly what `test_column_schema_siblings.py`
    # requires (#586), so the projection is the whole construction — and it is
    # ONE function, `schemas/dataset.py::data_column_response`, which excludes
    # the three fields the data payload deliberately drops (`DATA_PAYLOAD_OMITS`)
    # by name. Under the test session's `extra='forbid'` (#855) a key the sibling
    # does not declare is a ValidationError, not a silent drop, and the tests
    # that pin the crossing call the same function rather than re-splatting.
    data_columns = [data_column_response(_column_to_response(q)) for q in columns]

    return DatasetDataResponse(
        dataset=dataset_resp,
        columns=data_columns,
        rows=data_rows,
        total_rows=total_rows,
        offset=offset,
        limit=limit,
        linked_participants=linked_participants,
        withheld_rating_columns=len(withheld),
    )


def _record_ids_of_one_page(raw: str) -> list[int]:
    """``row_ids`` as asked for: at most one page of plain record ids, or a 400."""
    try:
        asked = [int(part) for part in raw.split(",") if part.strip()]
    except ValueError:
        raise HTTPException(status_code=400, detail="row_ids must be record ids.")
    if len(asked) > MAX_DATASET_PAGE_SIZE:
        raise HTTPException(
            status_code=400, detail=f"Ask for at most {MAX_DATASET_PAGE_SIZE:,} records at a time.",
        )
    return asked


@router.get(
    "/{dataset_id}/record-list",
    response_model=DatasetRecordListResponse,
)
def get_record_list(
    project_id: int,
    dataset_id: int,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
    sort: int | None = None,
    descending: bool = False,
    find: str | None = None,
    filters: Annotated[list[str] | None, Query(alias="filter")] = None,
    coder_ids: str | None = None,
):
    """The Data grid's list: every record it shows, in the asked order (#1627).

    Made once and held by the page, which reads its records through ``/data?row_ids=`` (D441).
    ``sort`` is a variable of this dataset; each ``filter`` is one choice in one of them
    (`record_list.read_filters`).

    ⚠️ A plain ``def``: it reads every record of the dataset, 1 to 2.5 s encrypted on 75,699
    (`test_endpoint_event_loop.py`).
    """
    ds = _get_dataset_or_404(db, project_id, dataset_id, user.id)
    withheld = withheld_rating_column_ids(db, ds, parse_int_list(coder_ids))
    try:
        asked, linked = read_filters(filters or ())
    except ValueError:
        raise HTTPException(status_code=400, detail="That is not a filter this page knows.")
    if len(asked) > MAX_FILTERED_VARIABLES:
        raise HTTPException(
            status_code=400, detail=f"Filter by at most {MAX_FILTERED_VARIABLES} variables at a time.",
        )
    columns = _listed_columns(db, dataset_id, {*asked, *(() if sort is None else (sort,))}, withheld)
    return DatasetRecordListResponse(row_ids=make_record_list(
        db, dataset_id, sort=None if sort is None else columns[sort], descending=descending,
        find=find, filters=[(columns[column_id], what) for column_id, what in asked.items()],
        linked=linked, withheld=withheld,
    ))


def _listed_columns(
    db: Session, dataset_id: int, column_ids: set[int], withheld: set[int],
) -> dict[int, DatasetColumn]:
    """The variables a list is asked to sort or filter by, or a 404 that names the ones it cannot.

    🔴 **One a blind viewer may not see is refused in the words of one that is not there (D445):** a
    different answer would say that it exists. The ids are said back because the page drops those
    parts of its question and keeps the rest.
    """
    columns = {column.id: column for column in db.query(DatasetColumn).filter(
        DatasetColumn.id.in_(column_ids), DatasetColumn.dataset_id == dataset_id,
    ) if column.id not in withheld} if column_ids else {}
    gone = sorted(column_ids - columns.keys())
    if gone:
        raise HTTPException(status_code=404, detail={
            "message": "That variable is not in this dataset.", "variables": gone,
        })
    return columns


@router.get(
    "/{dataset_id}/record-list/filter",
    response_model=DatasetFilterOffer,
)
def get_record_filter(
    project_id: int,
    dataset_id: int,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
    variable: int | None = None,
    find: str | None = None,
    coder_ids: str | None = None,
):
    """What the Data grid's filter offers for one variable, with how many records hold each choice
    (#1627, D439); for the *Participant* column where none is named. ``find`` narrows the answers.

    Refuses as the list does: a withheld variable's counts are its answers.

    ⚠️ A plain ``def``: it reads that variable in every record (`test_endpoint_event_loop.py`).
    """
    ds = _get_dataset_or_404(db, project_id, dataset_id, user.id)
    if variable is None:
        linked, not_linked = link_counts(db, dataset_id)
        return DatasetFilterOffer(offers="participant", linked=linked, not_linked=not_linked)
    withheld = withheld_rating_column_ids(db, ds, parse_int_list(coder_ids))
    column = _listed_columns(db, dataset_id, {variable}, withheld)[variable]
    offer = filter_offer(db, column, find=find)._asdict()
    for part in ("answers", "missing"):
        offer[part] = [DatasetAnswerCount(**answer._asdict()) for answer in offer[part]]
    return DatasetFilterOffer(**offer)


@router.get(
    "/{dataset_id}/rows/{row_id}/position",
    response_model=DatasetRowPosition,
)
async def get_row_position(
    project_id: int,
    dataset_id: int,
    row_id: int,
    limit: Annotated[int, Query(ge=1, le=MAX_DATASET_PAGE_SIZE)] = DATASET_PAGE_SIZE,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Where does this row sit in the grid, and which page holds it? (#834)

    The search hit that sent a researcher here knows a `row_id`; the grid is
    addressed by `offset`. Only the server can bridge the two, because the
    position is an ordinal under `dataset_row_order()` and the client holds one
    page.

    ⚠️ **This is deliberately a SEPARATE round trip rather than a `?row=`
    parameter on `/data`.** Letting `/data` resolve the row and return whichever
    page contains it would make the offset a property of the RESPONSE — and the
    grid's React Query key carries the offset (#800), with ten optimistic-patch
    and rollback sites keyed on it (`setQueryData` is EXACT-match while
    `invalidateQueries` is PREFIX-match). A client that cannot know its own key
    until the response lands would write patches where nothing reads. Resolving
    first, then paging normally, keeps that invariant intact for one extra
    ~2.6ms query.

    ⚠️ ``limit`` must be the SAME page size the caller will then request, or the
    returned ``offset`` addresses a page boundary the grid does not use.
    """
    _get_dataset_or_404(db, project_id, dataset_id, user.id)

    row = (
        db.query(DatasetRow)
        .filter(DatasetRow.id == row_id, DatasetRow.dataset_id == dataset_id)
        .first()
    )
    if not row:
        # Scoped to the dataset on purpose: a row id from ANOTHER dataset is a
        # 404 here, never a position in this one.
        raise HTTPException(status_code=404, detail="Row not found")

    return row_position(db, dataset_id, row, limit)


def row_position(
    db: Session, dataset_id: int, row: DatasetRow, limit: int,
) -> DatasetRowPosition:
    """Where ``row`` sits in the grid's ordering, and which page holds it.

    ⚠️ **Extracted because there are TWO callers now** — the search deep link
    (`GET …/rows/{id}/position`) and the hand-added record (row 47), which must
    tell the client where the record it just made will appear. Two copies of
    this arithmetic would agree today and diverge the first time either is
    touched, and the failure is silent: the jump lands on the wrong page, which
    reads as "the record isn't there" (#834's own lesson, one caller later).
    """
    index = (
        db.query(func.count(DatasetRow.id))
        .filter(DatasetRow.dataset_id == dataset_id, rows_before(dataset_id, row))
        .scalar()
    ) or 0

    total_rows = (
        db.query(func.count(DatasetRow.id))
        .filter(DatasetRow.dataset_id == dataset_id)
        .scalar()
    ) or 0

    return DatasetRowPosition(
        row_id=row.id,
        index=index,
        offset=(index // limit) * limit,
        limit=limit,
        total_rows=total_rows,
    )


@router.post(
    "/{dataset_id}/rows",
    response_model=DatasetRowCreated,
    status_code=201,
)
async def create_row(
    project_id: int,
    dataset_id: int,
    limit: Annotated[int, Query(ge=1, le=MAX_DATASET_PAGE_SIZE)] = DATASET_PAGE_SIZE,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Add one empty record to a dataset (queue row 47).

    Until this existed a `DatasetRow` could only arrive from a FILE — the
    importer or the append wizard — while a manual COLUMN could already be added
    by hand. The asymmetry was the tell: the tool let a researcher add a
    variable but not a record.

    ⚠️ **`limit` must be the page size the caller will then request**, for the
    same reason `GET …/rows/{id}/position` says so: the returned `offset`
    addresses a page boundary, and the grid's React Query key carries it (#800).

    🔴 **The refusal is REQUIRED here and the guard is what says so.** This path
    matches `tests/test_participant_dataset.py`'s route scan on `/rows` + POST,
    so shipping it without asking the predicate fails the suite with
    instructions — which is exactly how the fifth managed action came to be
    written rather than forgotten.
    """
    dataset = _get_dataset_or_404(db, project_id, dataset_id, user.id)
    _refuse_if_managed(dataset, ACTION_ADD_ROW)

    col_count = (
        db.query(func.count(DatasetColumn.id))
        .filter(DatasetColumn.dataset_id == dataset_id)
        .scalar()
    ) or 0
    row_count = (
        db.query(func.count(DatasetRow.id))
        .filter(DatasetRow.dataset_id == dataset_id)
        .scalar()
    ) or 0

    # #803's cap, asked on the way IN rather than only at import. One record
    # cannot plausibly breach 4,000,000 cells on its own, but nothing else
    # bounds a hand-authored table at all, and the check is one comparison
    # against counts this endpoint already has.
    over = cell_count_error(row_count + 1, col_count)
    if over:
        raise HTTPException(status_code=400, detail=over)

    row = create_manual_row(db, dataset_id)

    # A record appearing changes denominators even while every cell is empty —
    # data-quality percentages and the text-coding response rates count ROWS
    # (#830d), not cells. `delete_row` marks the same set for the same reason.
    col_ids = [
        c[0] for c in db.query(DatasetColumn.id)
        .filter(DatasetColumn.dataset_id == dataset_id)
    ]
    if col_ids:
        mark_metrics_stale(db, project_id, column_ids=col_ids)

    log_action(
        db,
        action="dataset_row_created",
        entity_type="dataset_row",
        entity_id=row.id,
        user_id=user.id,
        project_id=project_id,
        details={"dataset_id": dataset_id, "record": row.row_identifier},
    )
    db.commit()
    db.refresh(row)

    position = row_position(db, dataset_id, row, limit)
    return DatasetRowCreated(
        **position.model_dump(), row_identifier=row.row_identifier,
    )




# ── Participant linking endpoints ────────────────────────────────────────────


@router.patch(
    "/{dataset_id}/rows/{row_id}/link-participant",
    response_model=LinkParticipantResponse,
)
async def link_participant(
    project_id: int,
    dataset_id: int,
    row_id: int,
    req: LinkParticipantRequest,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Link or unlink a dataset row to a participant."""
    dataset = _get_dataset_or_404(db, project_id, dataset_id, user.id)
    _refuse_if_managed(dataset, ACTION_LINK_PARTICIPANTS)

    row = (
        db.query(DatasetRow)
        .filter(
            DatasetRow.id == row_id,
            DatasetRow.dataset_id == dataset_id,
        )
        .first()
    )
    if not row:
        raise HTTPException(status_code=404, detail="Row not found")

    participant_name = None

    if req.participant_id is not None:
        # Verify participant belongs to same project
        participant = (
            db.query(Participant)
            .filter(
                Participant.id == req.participant_id,
                Participant.project_id == project_id,
            )
            .first()
        )
        if not participant:
            raise HTTPException(status_code=404, detail="Participant not found")

        # Check uniqueness: participant can only be linked once per dataset
        existing = (
            db.query(DatasetRow)
            .filter(
                DatasetRow.dataset_id == dataset_id,
                DatasetRow.participant_id == req.participant_id,
                DatasetRow.id != row_id,
            )
            .first()
        )
        if existing:
            existing_label = existing.row_identifier or f"Row #{existing.id}"
            p_name = participant.display_name or participant.identifier
            raise HTTPException(
                status_code=409,
                detail=f"{p_name} is already linked to {existing_label}",
            )

        participant_name = participant.display_name or participant.identifier

    relinked = row.participant_id != req.participant_id
    row.participant_id = req.participant_id
    mark_participant_scores_stale(db, project_id)  # D408 — whose answers these are
    if relinked:
        mark_person_grouped_metrics_stale(db, project_id, [dataset_id])

    # Auto-fill role from linked row if applicable
    if req.participant_id is not None:
        auto_fill_role_from_linked_row(db, participant, row)

    db.flush()

    action = "linked_participant" if req.participant_id else "unlinked_participant"
    log_action(
        db,
        action=action,
        entity_type="dataset_row",
        entity_id=row_id,
        user_id=user.id,
        project_id=project_id,
        details={
            "dataset_id": dataset_id,
            "participant_id": req.participant_id,
        },
    )
    db.commit()

    return LinkParticipantResponse(
        row_id=row.id,
        participant_id=row.participant_id,
        participant_display_name=participant_name,
        row_identifier=row.row_identifier,
    )


@router.post(
    "/{dataset_id}/rows/bulk-link-participants",
    response_model=BulkLinkResponse,
)
async def bulk_link_participants(
    project_id: int,
    dataset_id: int,
    req: BulkLinkRequest,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Bulk link/unlink dataset rows to participants."""
    dataset = _get_dataset_or_404(db, project_id, dataset_id, user.id)
    _refuse_if_managed(dataset, ACTION_LINK_PARTICIPANTS)

    # Validate no duplicate row_ids
    row_ids = [item.row_id for item in req.links]
    if len(row_ids) != len(set(row_ids)):
        raise HTTPException(
            status_code=422, detail="Duplicate row_id values in request",
        )

    # Validate no duplicate non-null participant_ids
    participant_ids = [item.participant_id for item in req.links if item.participant_id is not None]
    if len(participant_ids) != len(set(participant_ids)):
        raise HTTPException(
            status_code=422, detail="Duplicate participant_id values in request",
        )

    # Batch-load rows for this dataset
    rows_map = {
        r.id: r
        for r in db.query(DatasetRow)
        .filter(
            DatasetRow.id.in_(row_ids),
            DatasetRow.dataset_id == dataset_id,
        )
        .all()
    }

    # Batch-load participants for this project
    all_participant_ids = [item.participant_id for item in req.links if item.participant_id is not None]
    participants_map = {}
    if all_participant_ids:
        participants_map = {
            p.id: p
            for p in db.query(Participant)
            .filter(
                Participant.id.in_(all_participant_ids),
                Participant.project_id == project_id,
            )
            .all()
        }

    # Build existing-links map: participant_id → row_identifier
    # for rows already linked on this dataset (excluding items in this batch)
    existing_links = {}
    existing = (
        db.query(DatasetRow)
        .filter(
            DatasetRow.dataset_id == dataset_id,
            DatasetRow.participant_id.isnot(None),
        )
        .all()
    )
    for r in existing:
        if r.id not in rows_map:
            existing_links[r.participant_id] = r.row_identifier or f"Row #{r.id}"

    linked: list[BulkLinkResultItem] = []
    unlinked: list[BulkLinkResultItem] = []
    skipped: list[BulkLinkSkippedItem] = []

    for item in req.links:
        row = rows_map.get(item.row_id)
        if not row:
            skipped.append(BulkLinkSkippedItem(
                row_id=item.row_id, reason="Row not found",
            ))
            continue

        if item.participant_id is None:
            # Unlink
            row.participant_id = None
            unlinked.append(BulkLinkResultItem(
                row_id=row.id, participant_id=None, participant_display_name=None,
            ))
            continue

        participant = participants_map.get(item.participant_id)
        if not participant:
            skipped.append(BulkLinkSkippedItem(
                row_id=item.row_id, reason="Participant not found",
            ))
            continue

        # Check if participant already linked to a different row
        if item.participant_id in existing_links:
            skipped.append(BulkLinkSkippedItem(
                row_id=item.row_id,
                reason=f"Already linked to {existing_links[item.participant_id]}",
            ))
            continue

        row.participant_id = item.participant_id
        p_name = participant.display_name or participant.identifier
        linked.append(BulkLinkResultItem(
            row_id=row.id,
            participant_id=item.participant_id,
            participant_display_name=p_name,
        ))
        # Track this participant as linked for subsequent items
        existing_links[item.participant_id] = row.row_identifier or f"Row #{row.id}"

    if linked or unlinked:
        mark_participant_scores_stale(db, project_id)  # D408 — whose answers these are
        mark_person_grouped_metrics_stale(db, project_id, [dataset_id])

    log_action(
        db,
        action="bulk_linked_participants",
        entity_type="dataset",
        entity_id=dataset_id,
        user_id=user.id,
        project_id=project_id,
        details={
            "linked": len(linked),
            "unlinked": len(unlinked),
            "skipped": len(skipped),
        },
    )
    db.commit()

    return BulkLinkResponse(linked=linked, unlinked=unlinked, skipped=skipped)


@router.post("/{dataset_id}/link-by-column/preview", response_model=ParticipantLinkReport)
def preview_link_by_column(
    project_id: int,
    dataset_id: int,
    payload: LinkByColumnRequest,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """#1054 (D6) — what Link by column WOULD do, read and decided but not written.

    One click can create a participant per record (122,382 on BES), and undoing
    that is a delete per participant, so the client asks first and the
    confirmation names the numbers. The SAME plan the act writes
    (`plan_identifier_links`), so the confirmation cannot disagree with the click
    except by what changes in between (#795). Plain `def`: ~1-2 s of reads on BES.
    """
    _get_project_or_404(db, project_id, user.id)
    dataset = _get_dataset_or_404(db, project_id, dataset_id, user.id)
    _refuse_if_managed(dataset, ACTION_LINK_PARTICIPANTS)
    try:
        plan = plan_identifier_links(
            db, project_id=project_id, dataset_id=dataset_id, column_id=payload.column_id,
        )
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    finally:
        db.rollback()  # it wrote nothing; end the read
    return ParticipantLinkReport(**link_report(plan, len(plan.to_link), len(plan.to_create)))


@router.post("/{dataset_id}/link-by-column", response_model=ParticipantLinkReport)
def link_by_column(
    project_id: int,
    dataset_id: int,
    payload: LinkByColumnRequest,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """#414 (DEC-8) — retro bulk-link: run the identifier-column linking over
    a dataset that already exists (imported before the feature, or imported
    with linking opted out). Processes UNLINKED rows only — a manual link is
    user intent and is never overwritten (the service counts them
    ``already_linked``). Same service, same semantics as import-time linking.

    🔴 #1054: plain `def`, and the link COMMITS every `LINK_WRITE_BATCH` records.
    It held the event loop 76 s on BES as `async def`; as `def` in one
    transaction it held SQLite's write lock long enough that 9 of 17 concurrent
    writes failed at the 5 s timeout. Batched, the longest hold was 0.35 s. An
    interrupted link leaves some records linked; running it again finishes it.
    One link at a time per project (`link_turn`): a second answers 409 at once.
    """
    _get_project_or_404(db, project_id, user.id)
    dataset = _get_dataset_or_404(db, project_id, dataset_id, user.id)
    _refuse_if_managed(dataset, ACTION_LINK_PARTICIPANTS)

    try:
        with link_turn(project_id):
            report = link_rows_by_identifier_column(
                db,
                project_id=project_id,
                dataset_id=dataset_id,
                column_id=payload.column_id,
                commit_every=LINK_WRITE_BATCH,
            )
    except LinkBusy as e:
        raise HTTPException(status_code=409, detail=str(e))
    except ValueError as e:
        # Before any batch committed: the column check refused (a re-plan after
        # the dataset was deleted meets no column — say what happened).
        gone = db.query(Dataset.id).filter(Dataset.id == dataset_id).first() is None
        db.rollback()
        if gone:
            raise HTTPException(status_code=404, detail="Dataset not found")
        raise HTTPException(status_code=400, detail=str(e))
    except LinkStopped as e:
        # #1231: some batches committed, then the link could not go on. What
        # committed is real and stays — record it, and answer with the count. The
        # service rolled back the batch in flight before it raised.
        if e.reason == LINK_STOPPED_ERROR:
            # It used to be a 500 whose traceback reached the log; keep that.
            logger.error("Link by column stopped part-way", exc_info=e.__cause__)
        gone = db.query(Dataset.id).filter(Dataset.id == dataset_id).first() is None
        _record_link(db, project_id, dataset_id, user.id, {
            "column_id": payload.column_id, "linked": e.linked, "created": e.created,
            "stopped": True, "reason": e.reason,
        })
        if gone:
            raise HTTPException(status_code=404, detail="Dataset not found")
        raise HTTPException(status_code=409, detail=link_stopped_sentence(e))

    _record_link(db, project_id, dataset_id, user.id, {
        "column_id": payload.column_id,
        "linked": report["linked"],
        "created": report["created"],
        "matched": report["matched"],
        "skipped_duplicate": report["skipped_duplicate"],
        "skipped_conflict": report["skipped_conflict"],
    })
    return ParticipantLinkReport(**report)


def _record_link(db: Session, project_id: int, dataset_id: int, user_id: int, details: dict) -> None:
    """The audit entry of a Link by column, written AFTER its batches committed (#1231).

    Its own short transaction, so it can meet the same lock that stopped the link
    (a project delete holds it 11-27 s). The link's work is done either way, so a
    refused entry is logged and the answer still states what happened — failing
    the request here turned a finished link into "could not be linked".
    """
    try:
        log_action(
            db,
            action="participants_linked_by_column",
            entity_type="dataset",
            entity_id=dataset_id,
            user_id=user_id,
            project_id=project_id,
            details=details,
        )
        db.commit()
    except SQLAlchemyError:
        db.rollback()
        logger.warning(
            "Link by column: its audit entry could not be written (%s)", details, exc_info=True,
        )


# ── Linkable rows endpoint ───────────────────────────────────────────────


@router.get("/{dataset_id}/linkable-rows", response_model=LinkableRowsPage)
def get_linkable_rows(
    project_id: int,
    dataset_id: int,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
    # ⚠️ New parameters LAST and `Annotated[...] = <value>` — direct-call tests
    # pass the first four by keyword and would otherwise receive a `Query` object
    # as the value (`get_dataset_data`'s note).
    q: Annotated[str, Query(max_length=MAX_SEARCH_TERM_LENGTH)] = "",
    limit: Annotated[int, Query(ge=1, le=MAX_LINKABLE_PAGE_SIZE)] = LINKABLE_PAGE_SIZE,
    offset: Annotated[int, Query(ge=0)] = 0,
):
    """One page of the records a participant can be linked to, matching ``q`` (#1053).

    `services/linkable_rows.py` owns the search, the ranking and the labels. ``def``,
    not ``async def``: it awaits nothing, and the old version held the event loop
    for the whole read — 70 s on GSS (`test_endpoint_event_loop.py`).
    """
    dataset = _get_dataset_or_404(db, project_id, dataset_id, user.id)
    return search_linkable_rows(db, dataset, q=q, limit=limit, offset=offset)


# ── Column subtype endpoint ──────────────────────────────────────────────


from pydantic import BaseModel as _BaseModel


class _SubtypeUpdateRequest(_BaseModel):
    demographic_subtype: str | None = None


@router.patch("/{dataset_id}/columns/{column_id}/subtype")
async def update_column_subtype(
    project_id: int,
    dataset_id: int,
    column_id: int,
    req: _SubtypeUpdateRequest,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Update the demographic subtype for a column."""
    _get_project_or_404(db, project_id, user.id)
    _get_dataset_or_404(db, project_id, dataset_id, user.id)

    column = (
        db.query(DatasetColumn)
        .filter(
            DatasetColumn.id == column_id,
            DatasetColumn.dataset_id == dataset_id,
        )
        .first()
    )
    if not column:
        raise HTTPException(status_code=404, detail="Column not found")

    if column.column_type != ColumnType.DEMOGRAPHIC:
        raise HTTPException(
            status_code=422,
            detail="Column must be of type 'demographic' to set a subtype",
        )

    # #1168 door 8 — the subtype is tier 2 of the sibling match, so it decides
    # which column groups another dataset's rows in a grouped variable group.
    before = grouping_sets(db, project_id)
    column.demographic_subtype = req.demographic_subtype
    mark_regrouped_metrics_stale(db, project_id, before)

    log_action(
        db,
        action="updated_subtype",
        entity_type="dataset_column",
        entity_id=column_id,
        user_id=user.id,
        project_id=project_id,
        details={
            "dataset_id": dataset_id,
            "demographic_subtype": req.demographic_subtype,
        },
    )
    db.commit()

    return {"status": "ok", "demographic_subtype": column.demographic_subtype}


# ── Column header edit endpoint ───────────────────────────────────────────


@router.patch(
    "/{dataset_id}/columns/{column_id}/header",
    response_model=DatasetColumnResponse,
)
async def update_column_header(
    project_id: int,
    dataset_id: int,
    column_id: int,
    req: ColumnHeaderUpdate,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Update column_name and/or column_text for any column."""
    _get_project_or_404(db, project_id, user.id)
    _get_dataset_or_404(db, project_id, dataset_id, user.id)

    column = (
        db.query(DatasetColumn)
        .options(joinedload(DatasetColumn.equivalence_group))
        .filter(
            DatasetColumn.id == column_id,
            DatasetColumn.dataset_id == dataset_id,
        )
        .first()
    )
    if not column:
        raise HTTPException(status_code=404, detail="Column not found")

    changed_text = False

    # #1168 door 8 — the short name is tier 3 of the sibling match.
    before = grouping_sets(db, project_id) if req.column_name is not None else None
    was = quoted_as(column)
    if req.column_name is not None:
        column.column_name = req.column_name.strip() or None

    if req.column_text is not None:
        new_text = req.column_text.strip()
        if new_text and new_text != column.column_text:
            column.column_text = new_text
            changed_text = True
    follow_rename(db, project_id, column, was)

    # #353: per-column opt-out for the participant detail panel.
    if req.show_in_participant_profile is not None:
        column.show_in_participant_profile = req.show_in_participant_profile

    if changed_text:
        mark_metrics_stale(db, project_id, column_ids=[column_id])
    if before is not None:
        mark_regrouped_metrics_stale(db, project_id, before)

    log_action(
        db,
        action="updated_header",
        entity_type="dataset_column",
        entity_id=column_id,
        user_id=user.id,
        project_id=project_id,
        details={
            "dataset_id": dataset_id,
            "column_name": column.column_name,
            "column_text": column.column_text,
            "show_in_participant_profile": column.show_in_participant_profile,
        },
    )
    db.commit()

    return _column_to_response(column)


# ── Column reorder endpoint ──────────────────────────────────────────────


@router.post("/{dataset_id}/columns/reorder")
async def reorder_columns(
    project_id: int,
    dataset_id: int,
    req: ColumnReorderRequest,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Set display_order for columns based on the provided ID list."""
    _get_project_or_404(db, project_id, user.id)
    _get_dataset_or_404(db, project_id, dataset_id, user.id)

    # Verify all column IDs belong to this dataset
    existing_ids = set(
        cid for (cid,) in db.query(DatasetColumn.id)
        .filter(DatasetColumn.dataset_id == dataset_id)
        .all()
    )

    provided_ids = set(req.ordered_column_ids)
    if provided_ids != existing_ids:
        raise HTTPException(
            status_code=422,
            detail="ordered_column_ids must contain exactly all column IDs for this dataset",
        )

    # Bulk update display_order
    for idx, cid in enumerate(req.ordered_column_ids):
        db.query(DatasetColumn).filter(DatasetColumn.id == cid).update(
            {DatasetColumn.display_order: idx},
            synchronize_session=False,
        )

    db.commit()
    return {"status": "ok"}


# ── Manual column endpoints ────────────────────────────────────────────────


@router.post(
    "/{dataset_id}/columns/manual",
    response_model=DatasetColumnResponse,
    status_code=201,
)
async def create_manual_column(
    project_id: int,
    dataset_id: int,
    req: ManualColumnCreate,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Create a new manual column in a dataset."""
    _get_project_or_404(db, project_id, user.id)
    ds = _get_dataset_or_404(db, project_id, dataset_id, user.id)

    # Validate column_type
    if req.column_type not in ALLOWED_MANUAL_TYPES:
        raise HTTPException(
            status_code=422,
            detail=f"column_type must be one of: {', '.join(sorted(ALLOWED_MANUAL_TYPES))}",
        )

    # Validate ordinal scale labels
    if req.column_type == "ordinal":
        if not req.scale_labels or len(req.scale_labels) < 2:
            raise HTTPException(
                status_code=422,
                detail="Ordinal columns must have at least 2 scale labels",
            )

    # Auto-generate column_code if omitted
    column_code = req.column_code
    if not column_code:
        existing_codes = (
            db.query(DatasetColumn.column_code)
            .filter(
                DatasetColumn.dataset_id == dataset_id,
                DatasetColumn.source == "manual",
                DatasetColumn.column_code.like("M%"),
            )
            .all()
        )
        max_num = 0
        for (code,) in existing_codes:
            try:
                num = int(code[1:])
                if num > max_num:
                    max_num = num
            except (ValueError, IndexError):
                pass
        column_code = f"M{max_num + 1:03d}"

    # sequence_order = max + 1
    max_seq = (
        db.query(func.max(DatasetColumn.sequence_order))
        .filter(DatasetColumn.dataset_id == dataset_id)
        .scalar()
    )
    seq_order = (max_seq or 0) + 1

    # display_order = max + 1 (ensures new manual column appears at end of reordered view)
    max_display = (
        db.query(func.max(DatasetColumn.display_order))
        .filter(DatasetColumn.dataset_id == dataset_id)
        .scalar()
    )
    display_order = (max_display or 0) + 1

    # Build scale metadata
    scale_labels_json = None
    scale_values_json = None
    scale_points = None
    if req.scale_labels:
        scale_labels_json = json.dumps(req.scale_labels)
        scale_values = req.scale_values or list(range(1, len(req.scale_labels) + 1))
        scale_values_json = json.dumps(scale_values)
        scale_points = len(req.scale_labels)

    # Handle binary type defaults
    if req.column_type == "binary" and not req.scale_labels:
        scale_labels_json = json.dumps(["Yes", "No"])
        scale_values_json = json.dumps([1, 0])
        scale_points = 2

    new_col = DatasetColumn(
        dataset_id=dataset_id,
        column_code=column_code,
        group_code=req.group_code,
        group_label=req.group_label,
        column_text=req.column_text,
        column_type=req.column_type,
        sequence_order=seq_order,
        display_order=display_order,
        scale_labels=scale_labels_json,
        scale_values=scale_values_json,
        scale_points=scale_points,
        numeric_min=req.numeric_min,
        numeric_max=req.numeric_max,
        numeric_format=req.numeric_format,
        demographic_subtype=req.demographic_subtype if req.column_type == "demographic" else None,
        source="manual",
    )
    db.add(new_col)
    db.flush()

    # Bulk-create empty value rows for all existing rows
    rows = (
        db.query(DatasetRow.id)
        .filter(DatasetRow.dataset_id == dataset_id)
        .all()
    )
    if rows:
        db.execute(
            DatasetValue.__table__.insert(),
            [{"row_id": r.id, "column_id": new_col.id} for r in rows],
        )

    log_action(
        db,
        action="manual_column_created",
        entity_type="dataset_column",
        entity_id=new_col.id,
        user_id=user.id,
        project_id=project_id,
        details={
            "dataset_id": dataset_id,
            "column_text": req.column_text,
            "column_type": req.column_type,
            "column_code": column_code,
        },
    )
    db.commit()

    return _column_to_response(new_col)


def _computed_dependent_names(db: Session, dataset_id: int, column_id: int) -> list[str]:
    """The computed columns whose formula uses this column — both column deletes
    refuse while any exist, and the removal plan names them first (#1175).

    Excludes the column itself: a self-reference is validator-rejected, but it
    must not block its own delete (#361).
    """
    names: list[str] = []
    for cc in (
        db.query(DatasetColumn)
        .filter(
            DatasetColumn.dataset_id == dataset_id,
            DatasetColumn.id != column_id,
            DatasetColumn.expression.isnot(None),
        )
        .all()
    ):
        if cc.depends_on_column_ids:
            try:
                if column_id in json.loads(cc.depends_on_column_ids):
                    names.append(cc.column_text)
            except (json.JSONDecodeError, TypeError):
                pass
    return names


@router.get(
    "/{dataset_id}/columns/{column_id}/removal-plan",
    response_model=RemovalPlanResponse,
)
def get_column_removal_plan(
    project_id: int,
    dataset_id: int,
    column_id: int,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """What deleting this variable would remove, recalculate or refuse (#1175).

    Read-only, and computed by the function the delete runs, so *Delete
    variable* can say before the click what the click does.
    """
    _get_project_or_404(db, project_id, user.id)
    _get_dataset_or_404(db, project_id, dataset_id, user.id)
    exists = (
        db.query(DatasetColumn.id)
        .filter(DatasetColumn.id == column_id, DatasetColumn.dataset_id == dataset_id)
        .first()
    )
    if not exists:
        raise HTTPException(status_code=404, detail="Column not found")
    return _removal_plan_response(
        db,
        plan_column_removal(db, project_id, [column_id]),
        blocked_by=_computed_dependent_names(db, dataset_id, column_id),
    )


@router.patch(
    "/{dataset_id}/columns/{column_id}/manual",
    response_model=DatasetColumnResponse,
)
def update_manual_column(
    project_id: int,
    dataset_id: int,
    column_id: int,
    req: ManualColumnUpdate,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Update metadata of a manual column.

    ⚠️ **Plain `def` since #1079 (b):** a retype now re-derives every stored cell,
    MEASURED at ~1 s for a 122,382-cell column — on the event loop as `async def`.
    Its write transaction is the metadata and those cells, planned first.
    """
    _get_project_or_404(db, project_id, user.id)
    _get_dataset_or_404(db, project_id, dataset_id, user.id)

    column = (
        db.query(DatasetColumn)
        .filter(
            DatasetColumn.id == column_id,
            DatasetColumn.dataset_id == dataset_id,
        )
        .first()
    )
    if not column:
        raise HTTPException(status_code=404, detail="Column not found")
    if column.source != "manual":
        raise HTTPException(status_code=403, detail="Only manual columns can be edited")

    # #1168 door 8 — a type change to or from demographic, or a new subtype,
    # changes which column is a grouped variable group's sibling.
    before = grouping_sets(db, project_id)

    # Validate new type if changing
    retyped = False
    if req.column_type is not None and req.column_type != (
        column.column_type.value
    ):
        retyped = True
        if req.column_type not in ALLOWED_MANUAL_TYPES:
            raise HTTPException(
                status_code=422,
                detail=f"column_type must be one of: {', '.join(sorted(ALLOWED_MANUAL_TYPES))}",
            )

        # Check if column has recode definitions
        recode_count = (
            db.query(func.count(RecodeDefinition.id))
            .filter(RecodeDefinition.column_id == column_id)
            .scalar()
        )
        if recode_count > 0:
            raise HTTPException(
                status_code=409,
                detail=f"Cannot change type: column has {recode_count} recode definition(s). Delete them first.",
            )

        mark_stale_if_question(db, project_id, column.column_type, req.column_type)
        column.column_type = req.column_type

        # Clear inapplicable metadata when type changes
        if req.column_type not in ("ordinal", "binary"):
            column.scale_labels = None
            column.scale_values = None
            column.scale_points = None
        if req.column_type not in ("numeric", "percentage"):
            column.numeric_min = None
            column.numeric_max = None
            column.numeric_format = None
        if req.column_type != "demographic":
            column.demographic_subtype = None

    if req.column_text is not None:
        was = quoted_as(column)
        column.column_text = req.column_text
        follow_rename(db, project_id, column, was)
    if req.column_code is not None:
        column.column_code = req.column_code
    if req.group_code is not None:
        column.group_code = req.group_code
    if req.group_label is not None:
        column.group_label = req.group_label

    # Update scale metadata if provided
    if req.scale_labels is not None:
        column.scale_labels = json.dumps(req.scale_labels) if req.scale_labels else None
        scale_values = req.scale_values or (list(range(1, len(req.scale_labels) + 1)) if req.scale_labels else None)
        column.scale_values = json.dumps(scale_values) if scale_values else None
        column.scale_points = len(req.scale_labels) if req.scale_labels else None

    if req.numeric_min is not None:
        column.numeric_min = req.numeric_min
    if req.numeric_max is not None:
        column.numeric_max = req.numeric_max
    if req.numeric_format is not None:
        column.numeric_format = req.numeric_format
    if req.demographic_subtype is not None:
        column.demographic_subtype = req.demographic_subtype if column.column_type == ColumnType.DEMOGRAPHIC else None

    # 🔴 #1079 (b) — a retype (or new scale labels) changes what every cell's
    # text MEANS as a number and which cells are MISSING (#1048: free text judges
    # whole answers), and neither was re-derived: a column of numbers typed
    # nominal and retyped numeric kept NULL in every cell (measured), and nothing
    # that reads it was marked stale. Planned from the in-memory metadata before
    # anything is written, then written with it in one short transaction.
    if retyped or req.scale_labels is not None:
        write_rederived_cells(db, plan_rederived_cells(db, column))
        db.flush()
        mark_metrics_stale(db, project_id, column_ids=[column_id])
    mark_regrouped_metrics_stale(db, project_id, before)

    log_action(
        db,
        action="manual_column_updated",
        entity_type="dataset_column",
        entity_id=column_id,
        user_id=user.id,
        project_id=project_id,
        details={"dataset_id": dataset_id},
    )
    db.commit()

    return _column_to_response(column)


@router.delete(
    "/{dataset_id}/columns/{column_id}/manual",
    status_code=204,
)
async def delete_manual_column(
    project_id: int,
    dataset_id: int,
    column_id: int,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Delete a manual column and all its values/recode definitions."""
    _get_project_or_404(db, project_id, user.id)
    _get_dataset_or_404(db, project_id, dataset_id, user.id)

    column = (
        db.query(DatasetColumn)
        .filter(
            DatasetColumn.id == column_id,
            DatasetColumn.dataset_id == dataset_id,
        )
        .first()
    )
    if not column:
        raise HTTPException(status_code=404, detail="Column not found")
    if column.source != "manual":
        raise HTTPException(status_code=403, detail="Only manual columns can be deleted")

    # Block deletion if this column is referenced by computed columns
    dep_names = _computed_dependent_names(db, dataset_id, column_id)
    if dep_names:
        raise HTTPException(
            status_code=409,
            detail=f"Cannot delete: computed column(s) depend on this column: {', '.join(dep_names)}",
        )

    # #923 — the ONE cleanup, shared with the computed-column path and with the
    # participant table's reap. This block used to be a verbatim copy of
    # `_cascade_delete_column_refs`; the third caller is what made the duplicate
    # worth collapsing rather than extending.
    _cascade_delete_column_refs(db, project_id, column_id)
    # #1546 (D157) — its answers' edit wording leaves the audit trail with them.
    strip_deleted_answer_words(db, project_id, column_id=column_id)

    log_action(
        db,
        action="manual_column_deleted",
        entity_type="dataset_column",
        entity_id=column_id,
        user_id=user.id,
        project_id=project_id,
        details={
            "dataset_id": dataset_id,
            "column_text": column.column_text,
        },
    )

    mark_stale_if_question(db, project_id, column.column_type)
    db.delete(column)
    db.commit()


# ── Computed column endpoints ────────────────────────────────────────────────


def _cascade_delete_column_refs(db: Session, project_id: int, column_id: int):
    """Delete every reference to a column that is about to be deleted.

    🔴 **The body moved to `services/column_cleanup.py::delete_column_references`
    (#923).** It lived here in TWO verbatim copies — this one and an inline block
    in `delete_manual_column` — and the participant table's score-column reap
    needed a third. A `MetricDefinition` names its column through the polymorphic
    `input_source_id`, which carries no ForeignKey, so nothing in the database can
    do this for us.

    This wrapper stays for its two router callers and because the name is the one
    the internal design notes documents. `validate_domains=True` is
    the router's answer to the #298 question: a researcher deleting a column is
    entitled to be told that a cross-dataset domain would be left unpaired (409
    `cross_dataset_unpaired`, transaction rolled back). The reap answers it
    differently and has to say so at its own call site.
    """
    delete_column_references(
        db, project_id, [column_id], validate_domains=True,
    )


@router.get("/{dataset_id}/domain-scores")
async def get_domain_scores(
    project_id: int,
    dataset_id: int,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
    # #1615 — bare default, LAST (direct-call tests); the client sends it while blind.
    coder_ids: str | None = None,
):
    """Return per-row domain aggregate scores for this dataset's domains.

    #1615: while blind, a variable group holding a participant rating score is left
    out (each row's scale score averages every coder's ratings) and counted."""
    _get_project_or_404(db, project_id, user.id)
    _get_dataset_or_404(db, project_id, dataset_id, user.id)

    # Find domains that have member columns in this dataset
    domain_ids_in_dataset = (
        db.query(AnalysisDomainMember.domain_id)
        .join(DatasetColumn, (AnalysisDomainMember.member_type == "column") & (AnalysisDomainMember.member_id == DatasetColumn.id))
        .filter(DatasetColumn.dataset_id == dataset_id)
        .distinct()
        .all()
    )
    domain_ids, withheld = rating_withholding(
        db, project_id, parse_int_list(coder_ids)).split_domains(
        db, [r[0] for r in domain_ids_in_dataset])
    if not domain_ids:
        return {"domain_scores": [], "withheld_rating_variables": withheld}

    # Load domain metadata
    domains = (
        db.query(AnalysisDomain)
        .filter(AnalysisDomain.id.in_(domain_ids))
        .all()
    )
    domain_map = {d.id: d for d in domains}

    # #292: count distinct datasets per domain so we can flag virtual columns
    # whose label ("Wellness") understates that the value is only the
    # current-dataset subset of a cross-dataset domain. Returned alongside
    # the per-row scores; frontend renders "Wellness — Board subset" when
    # `is_cross_dataset_subset` is true.
    members_by_domain = (
        db.query(AnalysisDomainMember.domain_id, DatasetColumn.dataset_id)
        .join(DatasetColumn, (AnalysisDomainMember.member_type == "column") & (AnalysisDomainMember.member_id == DatasetColumn.id))
        .filter(AnalysisDomainMember.domain_id.in_(domain_ids))
        .all()
    )
    domain_dataset_counts: dict[int, set[int]] = {}
    for dom_id, ds_id in members_by_domain:
        domain_dataset_counts.setdefault(dom_id, set()).add(ds_id)

    current_dataset = (
        db.query(Dataset).filter(Dataset.id == dataset_id).first()
    )
    current_dataset_name = current_dataset.name if current_dataset else None

    # Each group's scale score — ONE column per group (#1177). Every ungrouped
    # `domain_aggregate` used to qualify, so a lookalike (the aggregate with some
    # answers excluded) became a second column under the same group's name.
    metrics = sorted(
        scale_score_metrics(db, project_id, domain_ids).values(), key=lambda m: m.id,
    )
    if not metrics:
        return {"domain_scores": [], "withheld_rating_variables": withheld}

    metric_ids = [m.id for m in metrics]

    # Load row scores, filtered to rows in this dataset
    row_ids = [r[0] for r in db.query(DatasetRow.id).filter(DatasetRow.dataset_id == dataset_id).all()]
    scores = (
        db.query(RowScore.dataset_row_id, RowScore.metric_definition_id, RowScore.score)
        .filter(
            RowScore.metric_definition_id.in_(metric_ids),
            RowScore.dataset_row_id.in_(row_ids),
        )
        .all()
    ) if row_ids else []

    # Pivot: {metric_id: {row_id: score}}
    score_pivot: dict[int, dict[int, float | None]] = {}
    for row_id, metric_id, score in scores:
        score_pivot.setdefault(metric_id, {})[row_id] = score

    result = []
    for m in metrics:
        dom = domain_map.get(m.input_source_id)
        if not dom:
            continue
        ds_count = len(domain_dataset_counts.get(dom.id, set()))
        is_subset = ds_count > 1
        result.append({
            "domain_id": dom.id,
            "domain_name": dom.name,
            "domain_color": dom.color,
            "metric_id": m.id,
            "stale": m.stale,
            # #292: subset metadata so the frontend can render
            # "Wellness — Board subset" with a tooltip explaining the scope.
            "is_cross_dataset_subset": is_subset,
            "subset_dataset_name": current_dataset_name if is_subset else None,
            "member_dataset_count": ds_count,
            "scores": {str(k): v for k, v in score_pivot.get(m.id, {}).items()},
        })

    return {"domain_scores": result, "withheld_rating_variables": withheld}


@router.post("/{dataset_id}/columns/computed/preview")
async def preview_computed_column(
    project_id: int,
    dataset_id: int,
    req: ComputedColumnCreate,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
    # #1615 — bare default, LAST; the computed-column dialog sends it while blind.
    coder_ids: str | None = None,
):
    """Validate an expression and return a preview of first 5 rows without persisting.

    🔴 #1615: a preview prints its source cells and its result, so an expression over a
    column `withheld_rating_column_ids` withholds under ``coder_ids`` is still CHECKED
    (valid, error, warnings, the R form) but sends no rows, and says why
    (``values_withheld_while_blind``) — the Data view's rule (D198)."""
    _get_project_or_404(db, project_id, user.id)
    dataset = _get_dataset_or_404(db, project_id, dataset_id, user.id)

    try:
        ast = parse_expression(req.expression)
    except ComputedExpressionError as e:
        return {"valid": False, "error": str(e), "warnings": [], "preview_rows": []}

    existing_cols = (
        db.query(DatasetColumn)
        .filter(DatasetColumn.dataset_id == dataset_id)
        .all()
    )
    col_infos = [column_info(c) for c in existing_cols]
    try:
        result = validate_expression(ast, col_infos)
    except ComputedExpressionError as e:
        return {"valid": False, "error": str(e), "warnings": [], "preview_rows": []}
    # The SAVE evaluates with each column's missing rules
    # (`evaluate_computed_column`); the preview must judge a cell the same way,
    # or a declared code previews as a number and saves as missing.
    preview_missing_rules = {ci.id: ci.missing_rules for ci in col_infos}

    from ..services.computed_columns import evaluate as eval_expr

    # #1615 — the check above names no value; the rows below print them.
    values_withheld = bool(
        set(result.dependency_ids)
        & withheld_rating_column_ids(db, dataset, parse_int_list(coder_ids))
    )

    # Load first 5 rows
    first_rows = [] if values_withheld else (
        db.query(DatasetRow.id)
        .filter(DatasetRow.dataset_id == dataset_id)
        .order_by(DatasetRow.id)
        .limit(5)
        .all()
    )
    row_ids = [r[0] for r in first_rows]

    # Load source values
    dep_ids = result.dependency_ids
    source_values_q = (
        db.query(DatasetValue.row_id, DatasetValue.column_id,
                 DatasetValue.value_text, DatasetValue.value_numeric)
        .filter(DatasetValue.column_id.in_(dep_ids), DatasetValue.row_id.in_(row_ids))
        .all()
    ) if dep_ids and row_ids else []

    row_data: dict[int, dict[int, tuple]] = {}
    for resp_id, col_id, vt, vn in source_values_q:
        row_data.setdefault(resp_id, {})[col_id] = (vt, vn)

    # Build column name lookup for source display
    col_name_map = {c.id: c.column_code or c.column_text for c in existing_cols}

    preview_rows = []
    # #823d — the preview used to swallow a per-row evaluation error into a
    # silent null, so a formula that CANNOT run reported "Valid" with five empty
    # rows while `evaluate_computed_column` (no per-row catch) 400s the save.
    # Two surfaces, two answers, and the one the researcher sees first was the
    # reassuring one. The rows still render — a blank cell is honest — but the
    # reason now rides its own field, `evaluation_error` (#1781: on `warnings`,
    # #823d's first channel, it sat under a green "Valid"), so preview and save
    # agree that something is wrong. ⚠️ The dialog showed `warnings` only as a
    # COUNT, "(1 warning)", until #1368, so this sentence reached nobody then.
    eval_error: str | None = None
    for rid in row_ids:
        rd = row_data.get(rid, {})
        try:
            vt, vn = eval_expr(result.resolved_ast, rd, preview_missing_rules)
        except ComputedExpressionError as e:
            vt, vn = None, None
            if eval_error is None:
                eval_error = str(e)
        source_vals = {col_name_map.get(cid, str(cid)): pair[0] for cid, pair in rd.items() if cid in dep_ids}
        preview_rows.append({
            "row_id": rid,
            "source_values": source_vals,
            "result_text": vt,
            "result_numeric": vn,
        })

    # #1781 (CB-9): a formula that cannot RUN is not "Valid". The sentence used to
    # ride `warnings`, so the dialog printed a green "Valid" above it — two answers
    # at once, and the save then refused. It is its own field now, and the dialog
    # shows it in the status's place. `valid` keeps its meaning: the formula is
    # WRITTEN correctly (so its R form and the rows still render).
    evaluation_error = (
        f"The formula is written correctly but cannot run on the first rows: {eval_error}"
        if eval_error is not None else None
    )

    # Generate R code equivalent
    r_code = None
    try:
        col_r_names = {}
        for c in existing_cols:
            r_name = (c.column_code or c.column_text).lower()
            r_name = re.sub(r'[^a-z0-9_]', '_', r_name)
            col_r_names[c.id] = r_name
        r_code = to_r_expression(result.resolved_ast, col_r_names)
    except Exception:
        logger.debug("R expression preview failed", exc_info=True)

    return {
        "valid": True,
        "error": None,
        "evaluation_error": evaluation_error,
        "warnings": result.warnings,
        "preview_rows": preview_rows,
        "r_expression": r_code,
        "values_withheld_while_blind": values_withheld,  # #1615
    }


@router.post(
    "/{dataset_id}/columns/computed",
    response_model=DatasetColumnResponse,
    status_code=201,
)
async def create_computed_column(
    project_id: int,
    dataset_id: int,
    req: ComputedColumnCreate,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Create a computed column with a formula expression."""
    _get_project_or_404(db, project_id, user.id)
    _get_dataset_or_404(db, project_id, dataset_id, user.id)

    # Parse and validate expression
    try:
        ast = parse_expression(req.expression)
    except ComputedExpressionError as e:
        raise HTTPException(status_code=400, detail=str(e))

    existing_cols = (
        db.query(DatasetColumn)
        .filter(DatasetColumn.dataset_id == dataset_id)
        .all()
    )
    col_infos = [column_info(c) for c in existing_cols]
    try:
        result = validate_expression(ast, col_infos)
    except ComputedExpressionError as e:
        raise HTTPException(status_code=400, detail=str(e))

    # Auto-generate column_code
    existing_codes = {c.column_code for c in existing_cols if c.column_code}
    code_num = 1
    while f"C{code_num}" in existing_codes:
        code_num += 1
    column_code = req.column_code or f"C{code_num}"

    # Compute ordering
    max_seq = (
        db.query(func.max(DatasetColumn.sequence_order))
        .filter(DatasetColumn.dataset_id == dataset_id)
        .scalar()
    )
    max_disp = (
        db.query(func.max(DatasetColumn.display_order))
        .filter(DatasetColumn.dataset_id == dataset_id)
        .scalar()
    )
    seq_order = (max_seq or 0) + 1
    display_order = (max_disp or 0) + 1

    new_col = DatasetColumn(
        dataset_id=dataset_id,
        column_code=column_code,
        column_text=req.column_text,
        column_type=req.column_type,
        sequence_order=seq_order,
        display_order=display_order,
        source="computed",
        expression=req.expression,
        depends_on_column_ids=json.dumps(result.dependency_ids),
        stale=False,
    )
    db.add(new_col)
    db.flush()

    # Evaluate all rows. A per-row evaluation error is a client-side expression
    # problem (the formula can't be applied to this data), not a server fault —
    # surface it as 400, not an unhandled 500 (#360). new_col was only flushed,
    # not committed, so it's discarded when the session closes on the raise.
    try:
        evaluate_computed_column(db, new_col)
    except ComputedExpressionError as e:
        # #1781: the engine's sentence, framed as the preview frames it — no "Expression error:".
        raise HTTPException(status_code=400, detail=f"{FORMULA_CANNOT_RUN} {e}")

    log_action(
        db,
        action="computed_column_created",
        entity_type="dataset_column",
        entity_id=new_col.id,
        user_id=user.id,
        project_id=project_id,
        details={
            "dataset_id": dataset_id,
            "column_text": req.column_text,
            "expression": req.expression,
        },
    )
    db.commit()
    return _column_to_response(new_col)


@router.patch(
    "/{dataset_id}/columns/{column_id}/computed",
    response_model=DatasetColumnResponse,
)
async def update_computed_column(
    project_id: int,
    dataset_id: int,
    column_id: int,
    req: ComputedColumnUpdate,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Update a computed column's formula."""
    _get_project_or_404(db, project_id, user.id)
    _get_dataset_or_404(db, project_id, dataset_id, user.id)

    column = (
        db.query(DatasetColumn)
        .filter(DatasetColumn.id == column_id, DatasetColumn.dataset_id == dataset_id)
        .first()
    )
    if not column:
        raise HTTPException(status_code=404, detail="Column not found")
    if column.source != "computed":
        raise HTTPException(status_code=403, detail="Only computed columns can be updated via this endpoint")

    # Parse and validate new expression
    try:
        ast = parse_expression(req.expression)
    except ComputedExpressionError as e:
        raise HTTPException(status_code=400, detail=str(e))

    sibling_cols = (
        db.query(DatasetColumn)
        .filter(DatasetColumn.dataset_id == dataset_id, DatasetColumn.id != column_id)
        .all()
    )
    col_infos = [column_info(c) for c in sibling_cols]
    try:
        result = validate_expression(ast, col_infos, self_column_id=column_id)
    except ComputedExpressionError as e:
        raise HTTPException(status_code=400, detail=str(e))

    # #1168 door 8 — a retype to or from demographic changes who is a sibling.
    before = grouping_sets(db, project_id) if req.column_type else None
    old_expression = column.expression
    column.expression = req.expression
    column.depends_on_column_ids = json.dumps(result.dependency_ids)
    if req.column_type:
        column.column_type = req.column_type
    column.stale = False

    try:
        evaluate_computed_column(db, column)  # 400 not 500 on bad-for-data formula (#360)
    except ComputedExpressionError as e:
        raise HTTPException(status_code=400, detail=f"{FORMULA_CANNOT_RUN} {e}")
    mark_metrics_stale(db, project_id, column_ids=[column_id])
    if before is not None:
        mark_regrouped_metrics_stale(db, project_id, before)

    log_action(
        db,
        action="computed_column_updated",
        entity_type="dataset_column",
        entity_id=column_id,
        user_id=user.id,
        project_id=project_id,
        details={
            "old_expression": old_expression,
            "new_expression": req.expression,
        },
    )
    db.commit()
    return _column_to_response(column)


@router.post(
    "/{dataset_id}/columns/{column_id}/recompute",
)
async def recompute_column(
    project_id: int,
    dataset_id: int,
    column_id: int,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Recompute a stale computed column."""
    _get_project_or_404(db, project_id, user.id)
    _get_dataset_or_404(db, project_id, dataset_id, user.id)

    column = (
        db.query(DatasetColumn)
        .filter(DatasetColumn.id == column_id, DatasetColumn.dataset_id == dataset_id)
        .first()
    )
    if not column:
        raise HTTPException(status_code=404, detail="Column not found")
    if column.source != "computed":
        raise HTTPException(status_code=403, detail="Only computed columns can be recomputed")

    try:
        count = evaluate_computed_column(db, column)  # 400 not 500 (#360)
    except ComputedExpressionError as e:
        raise HTTPException(status_code=400, detail=f"{FORMULA_CANNOT_RUN} {e}")
    column.stale = False
    # #1168 door 1 — this rewrites every cell of the column, and it is the moment
    # they move: an edit to an INPUT marks this column's metrics one level deep
    # (the column is only flagged then), so a column computed FROM this one is
    # marked here, when its own input actually changes.
    db.flush()
    mark_metrics_stale(db, project_id, column_ids=[column_id])
    db.commit()
    return {"status": "ok", "rows_evaluated": count}


@router.delete(
    "/{dataset_id}/columns/{column_id}/computed",
    status_code=204,
)
async def delete_computed_column(
    project_id: int,
    dataset_id: int,
    column_id: int,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Delete a computed column and all its values."""
    _get_project_or_404(db, project_id, user.id)
    _get_dataset_or_404(db, project_id, dataset_id, user.id)

    column = (
        db.query(DatasetColumn)
        .filter(DatasetColumn.id == column_id, DatasetColumn.dataset_id == dataset_id)
        .first()
    )
    if not column:
        raise HTTPException(status_code=404, detail="Column not found")
    if column.source != "computed":
        raise HTTPException(status_code=403, detail="Only computed columns can be deleted via this endpoint")

    # Block deletion if another computed column depends on this one (#361).
    # Mirrors delete_manual_column's guard — without it, deleting e.g.
    # Annualized_Base silently orphans FTE_Adjusted_Annual, whose expression
    # then references a column that no longer exists. Exclude self so a column's
    # own (validator-rejected, but defensively) self-reference can't block it.
    dep_names = _computed_dependent_names(db, dataset_id, column_id)
    if dep_names:
        raise HTTPException(
            status_code=409,
            detail=f"Cannot delete: computed column(s) depend on this column: {', '.join(dep_names)}",
        )

    _cascade_delete_column_refs(db, project_id, column_id)
    # #1546 (D157) — every door that deletes answers asks, even one whose cells no
    # researcher edits by hand: an entry under a REUSED id is still someone's words.
    strip_deleted_answer_words(db, project_id, column_id=column_id)

    log_action(
        db,
        action="computed_column_deleted",
        entity_type="dataset_column",
        entity_id=column_id,
        user_id=user.id,
        project_id=project_id,
        details={"column_text": column.column_text, "expression": column.expression},
    )
    db.delete(column)
    db.commit()


@router.patch(
    "/{dataset_id}/values/{value_id}",
    response_model=ValueCellResponse,
)
async def update_value(
    project_id: int,
    dataset_id: int,
    value_id: int,
    req: ValueUpdate,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Update a single value cell (manual columns only)."""
    _get_project_or_404(db, project_id, user.id)
    _get_dataset_or_404(db, project_id, dataset_id, user.id)

    value = (
        db.query(DatasetValue)
        .options(joinedload(DatasetValue.column))
        .filter(DatasetValue.id == value_id)
        .first()
    )
    if not value:
        raise HTTPException(status_code=404, detail="Value not found")
    if value.column.dataset_id != dataset_id:
        raise HTTPException(status_code=404, detail="Value not found in this dataset")
    if value.column.source != "manual":
        raise HTTPException(status_code=403, detail="Only manual column values can be edited")

    said = words_on(db, project_id, value)  # #2133
    old_value = value.value_text
    new_value = req.value_text.strip() if req.value_text and req.value_text.strip() else None
    value.value_text = new_value

    # Update word_count for open-ended columns
    if value.column.column_type == ColumnType.OPEN_TEXT:
        value.word_count = len(new_value.split()) if new_value and new_value.strip() else 0

    # 🔴 #1796: a typed cell is stored EXACTLY as an appended one — the append
    # resolver gives its text and number (#1014's `_resolve_append_cell`: the
    # missing channel, a label, a DECLARED code → its label, the type's own
    # rule, an undeclared code keeps its number), then the column's primary is
    # applied to that one cell as `append_import` applies it to its new rows
    # (`compute_cell_number`, with `keeps_unmapped_numbers(…,
    # assigns_new_numbers=True)`). The door asked only `compute_value` of the
    # RAW text, and the value-label primary is keyed by LABELS, so every code
    # typed into a labelled manual variable was stored with no number and left
    # every mean and test. #582 (no primary: the type's own rule) and #592
    # (the declaration governs both arms) are the resolver's first rungs.
    value.value_numeric = None
    if new_value:
        col = value.column
        meta = _append_column_meta(col)
        stored_text, number = _resolve_append_cell(new_value, meta)
        value.value_text = stored_text
        primary_def = (
            db.query(RecodeDefinition)
            .filter(
                RecodeDefinition.column_id == value.column_id,
                RecodeDefinition.is_primary == True,
            )
            .first()
        )
        if primary_def:
            number = compute_cell_number(
                stored_text, primary_def, held=number,
                keep_unmapped=keeps_unmapped_numbers(
                    primary_def, col, assigns_new_numbers=True,
                ),
                missing_rules=meta["missing_rules"],
            )
        value.value_numeric = number

    follow_words(db, project_id, value, said)
    mark_metrics_stale(db, project_id, column_ids=[value.column_id])
    mark_stale_if_question(db, project_id, value.column.column_type)

    log_action(
        db,
        action="value_updated",
        entity_type="dataset_value",
        entity_id=value_id,
        user_id=user.id,
        project_id=project_id,
        details={
            "dataset_id": dataset_id,
            "column_id": value.column_id,
            "old_value": old_value,
            # #1796: what was STORED — a typed code lands as its label, and a
            # withdrawal matches an answer's quotes against these wordings (#1473).
            "new_value": value.value_text,
        },
    )
    db.commit()

    return ValueCellResponse(
        id=value.id,
        row_id=value.row_id,
        column_id=value.column_id,
        value_text=value.value_text,
        value_numeric=value.value_numeric,
    )


# ── Append import endpoints ─────────────────────────────────────────────────


class DatasetUpload(NamedTuple):
    """A dataset file as CSV text, and what CSV text cannot say about it."""
    text: str
    #: .xlsx only.
    sheet_names: list[str] | None = None
    #: .sav only: SPSS's measure and code-ordered scale points. Only the preview can act on
    #: them — everything downstream consumes plain CSV, unchanged.
    sav_meta: dict[str, SavColumnMeta] | None = None
    #: #985: the ORIGINAL file's too-long records when a CSV was narrowed to a selection. The
    #: narrowed text is exactly as wide as the selection, so it cannot show them.
    narrowed_overlong: OverlongRecords | None = None
    #: #1233: words for the researcher to check, when a CSV was read as Windows text.
    words_to_check: list[str] = []
    #: #1235: the file's extra heading rows, for the columns in `text`. Set whether or not they
    #: were left out of it (`headings_left_out`), so the page can offer the other choice.
    headings: HeadingRows | None = None
    headings_left_out: bool = False

    def headings_payload(self) -> dict | None:
        return self.headings and self.headings.as_payload(left_out=self.headings_left_out)


async def _upload_to_csv_text(
    file: UploadFile,
    sheet_name: str | None = None,
    columns: list[int] | None = None,
    keep_heading_rows: bool = False,
) -> DatasetUpload:
    """Read a dataset upload (CSV, .xlsx, or SPSS .sav) as CSV text (#523/#28).

    The single format seam for ALL dataset upload endpoints (preview / import /
    append preview / append import): .xlsx converts through the openpyxl adapter
    and .sav through the pyreadstat adapter (both in a threadpool — untrusted
    binary parse); everything else is a text file, read by `_read_csv_text`.

    🔴 **``columns`` (#973 c) narrows to those ORIGINAL column indices HERE, at
    the one seam every dataset upload passes through, and that placement is the
    design.** Downstream then sees a file that IS the selection, so nothing else
    has to learn about selections: `preview_dataset_csv` and `import_dataset_csv`
    are unchanged, every `column_index` means the same thing on both paths, and
    `cell_count_error(rows, len(headers))` is already counting the selection —
    which is #973 (a), obtained rather than built.

    ⚠️ **The caller must pass the SAME selection to the preview and to the
    import.** The wizard's `column_index` values are positions in the narrowed
    text; a different list at import time would apply the researcher's type
    choices to different columns, silently. `DatasetImportRequest` carries it for
    exactly that reason.

    ⚠️ Each format narrows at its own source — openpyxl per row, pyreadstat via
    `usecols`, CSV by re-emitting — because a post-hoc filter would first spend
    the memory the cell cap exists to refuse.

    🔴 **A survey export's extra heading rows (#1235) go HERE too**, for the same
    reason: every step then reads a file without them. ``keep_heading_rows`` is the
    researcher's choice to import them as records, and it must be the same at the
    preview and the import. What the rows ARE is worked out from the file each time.
    """
    content = await read_upload_with_limit(file)
    if is_xlsx_upload(file.filename, content):
        try:
            sheet = await run_in_threadpool(
                convert_xlsx, content, sheet_name, columns,
                keep_heading_rows=keep_heading_rows,
            )
            return DatasetUpload(
                sheet.text, sheet_names=sheet.sheet_names, headings=sheet.headings,
                headings_left_out=sheet.headings is not None and not keep_heading_rows,
            )
        except XlsxImportError as e:
            logger.warning("xlsx parse failed: %s", e)
            raise HTTPException(status_code=400, detail=str(e))
    if is_sav_upload(file.filename, content):
        try:
            text, sav_meta = await run_in_threadpool(sav_to_csv_text, content, columns)
            return DatasetUpload(text, sav_meta=sav_meta)
        except SavImportError as e:
            logger.warning("sav parse failed: %s", e)
            raise HTTPException(status_code=400, detail=str(e))
    text, words_to_check = await _read_csv_text(content)
    narrowed_overlong = None
    try:
        headings = await run_in_threadpool(csv_heading_rows, text)
        left_out = headings.count if headings and not keep_heading_rows else 0
        if columns is not None or left_out:
            text, narrowed_overlong = await run_in_threadpool(
                narrow_csv_columns, text, columns, leave_out=left_out,
            )
    except ColumnSelectionError as e:
        # Converted HERE, like the two binary arms above: the narrowing runs
        # before either endpoint's own try block, and a bare ValueError
        # escaping to their generic arm would be rewritten to "check the file
        # format" — wrong twice, since the file parses and the fault is in
        # the request (#797).
        logger.warning("column selection rejected: %s", e)
        raise HTTPException(status_code=400, detail=str(e))
    except CsvReadError as e:
        # 🔴 #1083 (a): a file the reader could not read escaped this seam as a
        # 500 — only `ColumnSelectionError` was caught here, and the endpoints'
        # own arms sit below this call. Without a selection the same file
        # answered 400, so the two paths disagreed about one file.
        logger.warning("CSV parse failed at the format seam: %s", e)
        raise HTTPException(status_code=400, detail=str(e))
    if headings and columns is not None:
        headings = headings.narrowed(columns)
    return DatasetUpload(
        text, narrowed_overlong=narrowed_overlong, words_to_check=words_to_check,
        headings=headings, headings_left_out=bool(left_out),
    )


async def _read_csv_text(content: bytes) -> tuple[str, list[str]]:
    """A CSV's text and the words to check (#1233), or a 400 saying what is wrong with it.

    Off the event loop: deciding how a 50 MB file was written takes about half a second.
    """
    try:
        read = await run_in_threadpool(read_uploaded_text, content, TextFile.CSV)
    except UnreadableTextError as e:
        logger.warning("CSV could not be read as text: %s", e)
        raise HTTPException(status_code=400, detail=str(e))
    return read.text, read.words_to_check


def _append_column_matcher(columns: list[DatasetColumn]):
    """How an appended file's columns find their variables: ``(heading, wording) → (column, how)``,
    asked in the file's order, each variable given out once.

    By the code in its heading, then by a heading that IS a code the first file brought
    (Qualtrics' ``Q1``, whose variable is named by the question), then by its wording in a
    second heading row (#1235), then by its heading.

    🔴 **A blank heading matches nothing (#2107).** It names no variable, and SurveyMonkey's file has
    dozens: matched on blank text, the first of them went into the LAST blank-named variable
    of the dataset, so one question's answers were stored under another, without a word.
    ⚠️ Variables that share a name are given out in the dataset's order, for the same reason.
    """
    by_code: dict[str, list[DatasetColumn]] = {}
    by_brought_code: dict[str, list[DatasetColumn]] = {}
    by_text: dict[str, list[DatasetColumn]] = {}
    for q in columns:
        code = (q.column_code or "").strip().lower()
        if code:
            by_code.setdefault(code, []).append(q)
            if not is_importer_numbering(q.column_code, q.sequence_order):
                by_brought_code.setdefault(code, []).append(q)
        if q.column_text.strip():
            by_text.setdefault(q.column_text.strip().lower(), []).append(q)
    given: set[int] = set()

    def match(heading: str, wording: str | None) -> tuple[DatasetColumn | None, str]:
        parsed = parse_header(heading.strip())
        for how, named, name in (
            ("code", by_code, parsed["column_code"]),
            ("code", by_brought_code, heading),
            ("text", by_text, wording),
            ("text", by_text, parsed["column_text"]),
        ):
            found = named.get((name or "").strip().lower())
            if found:
                q = next((q for q in found if q.id not in given), None)
                if q:
                    given.add(q.id)
                return q, how
        return None, ""

    return match


def _read_append_records(
    upload: DatasetUpload,
) -> tuple[OverlongRecords, list[str], list[list[str]]]:
    """Both append steps read the file here, through `CsvRecords` (#983/#985).

    So an append counts records by the rule an import does — a blank line in a
    two-or-more-column file is not a respondent — and reports a too-long record
    the same way. Before it, each step read `csv.reader(io.StringIO(text))`
    itself: the UCS-4 copy `_csv_lines` exists to avoid, and a blank line
    became an empty record.

    ⚠️ The records are still LISTED, not streamed — both steps need the count
    before the cap refusal, and the preview a sample; that retention is #984.
    """
    try:
        records = CsvRecords(upload.text)
        rows = list(records)
    except CsvReadError as e:
        # #1083 — the reader's sentence, not the generic one below.
        logger.warning("CSV parse failed: %s", e)
        raise HTTPException(status_code=400, detail=str(e))
    except (csv.Error, ValueError) as e:
        logger.warning("CSV parse failed: %s", e)
        raise HTTPException(status_code=400, detail="Unable to read this file. Check the file format and try again.")
    if not records.header:
        raise HTTPException(status_code=400, detail="This file has no column headings.")
    if not rows:
        raise HTTPException(status_code=400, detail="This file has no data rows.")
    # A file re-emitted without its extra heading rows is no wider than its headings, so
    # the too-long report is the ORIGINAL's, as it is for the preview (#985).
    overlong = records.overlong if upload.narrowed_overlong is None else upload.narrowed_overlong
    return overlong, records.header, rows


@router.post(
    "/{dataset_id}/append-preview",
    response_model=DatasetAppendPreviewResponse,
)
async def append_preview(
    project_id: int,
    dataset_id: int,
    file: UploadFile = File(...),
    sheet_name: str | None = Form(None),
    keep_heading_rows: Annotated[bool, Form()] = False,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Preview a file (CSV or .xlsx, #523) for appending rows to an existing dataset."""
    _get_project_or_404(db, project_id, user.id)
    ds = _get_dataset_or_404(db, project_id, dataset_id, user.id)
    _refuse_if_managed(ds, ACTION_APPEND)

    upload = await _upload_to_csv_text(
        file, sheet_name, keep_heading_rows=keep_heading_rows,
    )

    # `CsvRecords`: the import's record rule (#983) and its too-long report (#985).
    overlong, csv_headers, csv_rows = _read_append_records(upload)

    # #972: refuse here as well as at the import, so the wall arrives BEFORE the
    # researcher maps every column rather than after. The import keeps its own
    # call — a script reaches it directly, and a guard at one of two doors is not
    # a guard on the operation (#589).
    _refuse_oversize_append(db, dataset_id, len(csv_rows))

    # Load existing columns (imported only -- manual columns excluded from matching)
    columns = (
        db.query(DatasetColumn)
        .filter(
            DatasetColumn.dataset_id == dataset_id,
            DatasetColumn.source == "imported",
        )
        .order_by(DatasetColumn.sequence_order)
        .all()
    )

    if not columns:
        raise HTTPException(status_code=400, detail="Dataset has no imported columns to match against")

    # Match CSV columns to existing dataset columns
    matched: list[AppendMatchedColumn] = []
    unmatched_csv: list[AppendUnmatchedCsvColumn] = []
    matched_column_ids: set[int] = set()
    col_to_column: dict[int, DatasetColumn] = {}  # csv col_index -> column
    match_column = _append_column_matcher(columns)
    wording = (
        upload.headings.wording if upload.headings and upload.headings_left_out
        else [None] * len(csv_headers)
    )

    for col_idx, header in enumerate(csv_headers):
        q, match_method = match_column(header, wording[col_idx])
        # A SurveyMonkey option has a blank heading: show the name the file does give it.
        header = header.strip() or wording[col_idx] or ""

        if q:
            matched_column_ids.add(q.id)
            col_to_column[col_idx] = q
            qtype = q.column_type.value
            matched.append(AppendMatchedColumn(
                csv_column_name=header,
                csv_column_index=col_idx,
                column_id=q.id,
                column_code=q.column_code,
                column_text=q.column_text,
                column_type=qtype,
                match_method=match_method,
            ))
        else:
            unmatched_csv.append(AppendUnmatchedCsvColumn(
                csv_column_name=header,
                csv_column_index=col_idx,
            ))

    if not matched:
        raise HTTPException(
            status_code=400,
            detail="No column in this file matched a column of the dataset. Check the column headings.",
        )

    # Unmatched columns (existing columns not matched by any CSV column)
    unmatched_cols = [
        AppendUnmatchedColumn(
            column_id=q.id,
            column_code=q.column_code,
            column_text=q.column_text,
        )
        for q in columns
        if q.id not in matched_column_ids
    ]

    # Duplicate detection (#1014): the SAME resolution, fingerprint and decision
    # as `append_import`, so "N rows match" here is what the import will skip.
    # The displayed values stay the file's own cells; only the comparison
    # resolves them (#575: a code-format "3" matches an existing "Agree").
    col_meta = {q.id: _append_column_meta(q) for q in col_to_column.values()}
    dup_check = DuplicateCheck(existing_fingerprints(db, dataset_id, matched_column_ids))

    preview_rows: list[AppendPreviewRow] = []
    duplicate_count = 0
    in_file_duplicate_count = 0

    for row_idx, row in enumerate(csv_rows):
        values: dict[str, str] = {}
        resolved: dict[int, str] = {}

        for col_idx, q in col_to_column.items():
            cell = row[col_idx].strip() if col_idx < len(row) else ""
            values[str(q.id)] = cell
            resolved[q.id] = _resolve_append_cell(cell, col_meta[q.id])[0]

        kind = dup_check.check(fingerprint(resolved, matched_column_ids))
        if kind is not None:
            duplicate_count += 1
            if kind == DuplicateCheck.IN_FILE:
                in_file_duplicate_count += 1

        if row_idx < APPEND_PREVIEW_ROWS:
            preview_rows.append(AppendPreviewRow(
                csv_row_index=row_idx,
                values=values,
                is_duplicate=kind is not None,
            ))

    # The same derivation the import uses (#542b — this was a second copy).
    next_num, pad_width = next_record_number(db, dataset_id)
    next_rid = format_record_identifier(next_num, pad_width)

    # #414 (DEC-7): offer append-linking when the dataset has exactly ONE
    # identifier column AND the file matched it (otherwise new rows would
    # carry no identifier values and every row would report skipped_missing).
    identifier_cols = [c for c in columns if c.column_type == ColumnType.IDENTIFIER]
    participant_link_column = None
    if len(identifier_cols) == 1 and identifier_cols[0].id in matched_column_ids:
        participant_link_column = AppendLinkColumnOffer(
            column_id=identifier_cols[0].id,
            column_text=identifier_cols[0].column_text,
        )

    return DatasetAppendPreviewResponse(
        matched_columns=matched,
        unmatched_csv_columns=unmatched_csv,
        unmatched_columns=unmatched_cols,
        total_rows=len(csv_rows),
        duplicate_count=duplicate_count,
        in_file_duplicate_count=in_file_duplicate_count,
        preview_rows=preview_rows,
        next_row_id=next_rid,
        row_pad_width=pad_width,
        sheet_names=upload.sheet_names,
        participant_link_column=participant_link_column,
        overlong_records=overlong.as_payload(),
        words_to_check=upload.words_to_check,
        extra_heading_rows=upload.headings_payload(),
    )


@router.post(
    "/{dataset_id}/append-import",
    response_model=DatasetAppendResponse,
)
async def append_import(
    project_id: int,
    dataset_id: int,
    file: UploadFile = File(...),
    import_config: str = Form(...),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Append CSV rows to an existing dataset."""
    _get_project_or_404(db, project_id, user.id)
    ds = _get_dataset_or_404(db, project_id, dataset_id, user.id)
    _refuse_if_managed(ds, ACTION_APPEND)

    # Parse config
    try:
        config = DatasetAppendRequest.model_validate(json.loads(import_config))
    except ValidationError as e:
        # #1020: say WHICH entry is wrong — the typed mapping names it. A script is
        # the only sender that can get here (the wizard maps the preview's own
        # matches), and "Invalid import configuration." gave it nothing to fix.
        logger.warning("Invalid import config: %s", e)
        raise HTTPException(
            status_code=400,
            detail="Invalid import configuration: " + "; ".join(
                (".".join(str(p) for p in err["loc"]) + ": " if err["loc"] else "")
                + err["msg"].removeprefix("Value error, ")
                for err in e.errors()
            ),
        )
    except (json.JSONDecodeError, ValueError) as e:
        logger.warning("Invalid import config: %s", e)
        raise HTTPException(status_code=400, detail="Invalid import configuration.")

    upload = await _upload_to_csv_text(
        file, config.sheet_name, keep_heading_rows=config.keep_heading_rows,
    )

    overlong, csv_headers, csv_rows = _read_append_records(upload)

    # #972: BEFORE the duplicate-fingerprint read below, which reads every existing
    # value of the mapped columns (#1014). See `_refuse_oversize_append`.
    _refuse_oversize_append(db, dataset_id, len(csv_rows))

    # Build column mapping: csv_col_index -> column. #1020: every entry is
    # checked against what this endpoint alone knows — the file's width and the
    # dataset's columns — and refused by name rather than dropped or trusted.
    if not config.column_mapping:
        raise HTTPException(status_code=400, detail="No valid column mappings provided")
    width = len(csv_headers)
    for m in config.column_mapping:
        if m.csv_column_index >= width:
            # `row[i] if i < len(row) else ""` would store NOTHING for every record,
            # and report success.
            raise HTTPException(
                status_code=400,
                detail=(
                    f"The column mapping names file column {m.csv_column_index + 1}, "
                    f"but this file has {width} column{'' if width == 1 else 's'}."
                ),
            )
    mapped_ids = [m.column_id for m in config.column_mapping]
    found = {
        q.id: q
        for q in db.query(DatasetColumn).filter(
            DatasetColumn.id.in_(mapped_ids),
            DatasetColumn.dataset_id == dataset_id,
        )
    }
    unknown = [cid for cid in mapped_ids if cid not in found]
    if unknown:
        # A column of ANOTHER dataset used to be dropped from the mapping in
        # silence, and the append went ahead without it (#782/#783's per-entity
        # rule: the id is checked, and a foreign one is an error, not a skip).
        raise HTTPException(
            status_code=400,
            detail=f"Column {unknown[0]} is not a column of this dataset.",
        )
    not_imported = [q for q in found.values() if q.source != "imported"]
    if not_imported:
        # The preview matches IMPORTED columns only; a computed column is its
        # formula's and a hand-made one is the researcher's, so neither takes a
        # file's values — the import must say the same thing the preview does.
        q = not_imported[0]
        raise HTTPException(
            status_code=400,
            detail=(
                f"“{q.column_text}” is a {q.source} column. Appended data can only "
                "go into the columns the dataset was imported with."
            ),
        )
    col_mapping: dict[int, DatasetColumn] = {
        m.csv_column_index: found[m.column_id] for m in config.column_mapping
    }
    column_ids_in_mapping: set[int] = set(found)

    # Duplicate detection — the preview's check, streamed (#1014).
    dup_check = DuplicateCheck(existing_fingerprints(db, dataset_id, column_ids_in_mapping))

    # Determine record start ID. #897/row 47: the scan is
    # `services/dataset_rows.py::next_record_number` now — ONE derivation shared
    # with the hand-added record, so the two cannot disagree about what the next
    # identifier is (a second copy is #542b's shape, and here the disagreement
    # would show up in the data as an `R121` among `R0001…R0120`).
    next_num, pad_width = next_record_number(db, dataset_id)

    # An explicit start still wins, auto-adjusted when it collides.
    if config.row_start_id:
        parsed_start = parse_record_identifier(config.row_start_id)
        if parsed_start:
            req_num, req_pad = parsed_start
            next_num = max(req_num, next_num)
            pad_width = req_pad

    # Build column metadata for value_numeric computation. `scale_values` carries
    # the codes the column was imported with (#28) — an SPSS scale may be 0-based
    # or gapped, and an append must encode identically to the original import or
    # the same label would mean two different numbers within one column.
    col_meta = {q.id: _append_column_meta(q) for q in col_mapping.values()}

    # Generate batch ID
    file_name = file.filename or "unknown"
    batch_id = f"append_{datetime.now(timezone.utc).isoformat()}_{file_name}"
    if len(batch_id) > 255:
        batch_id = batch_id[:255]

    # Process rows
    rows_created = 0
    values_created = 0
    duplicates_skipped = 0
    new_row_ids: list[int] = []
    # #985: the row each named too-long record became, for the report's links.
    overlong_by_record = {e["record"]: e for e in overlong.examples}
    # #575: value_texts of appended cells per scale column, so we can report which
    # appended values ended with NO number (an unknown label; an undeclared code
    # on an ORDINAL column, #1730) — the append analog of the wizard's
    # unmatched-scale-values note. #1729: an undeclared code elsewhere keeps its.
    appended_texts: dict[int, set[str]] = {}

    for row_idx, row in enumerate(csv_rows):
        # Resolve every mapped cell ONCE (value-labelled columns substitute a
        # code-format cell → its declared label). Done before the fingerprint so
        # the dedup key uses the SAME text the existing rows were fingerprinted
        # from — else a code-format append never dup-matches a label row (#575).
        resolved: dict[int, tuple[str, float | None]] = {}
        for col_idx, q in col_mapping.items():
            cell = row[col_idx].strip() if col_idx < len(row) else ""
            resolved[col_idx] = _resolve_append_cell(cell, col_meta[q.id])

        # Fingerprint the resolved text; the check remembers every record, so a
        # later copy within the file is a duplicate too.
        fp = fingerprint(
            {q.id: resolved[col_idx][0] for col_idx, q in col_mapping.items()},
            column_ids_in_mapping,
        )
        is_duplicate = dup_check.check(fp) is not None

        if config.skip_duplicates and is_duplicate:
            duplicates_skipped += 1
            continue

        # Create row
        rid = format_record_identifier(next_num, pad_width)
        next_num += 1

        new_row = DatasetRow(
            dataset_id=dataset_id,
            participant_id=None,
            row_identifier=rid,
            import_batch=batch_id,
            submitted_at=None,
        )
        db.add(new_row)
        db.flush()
        new_row_ids.append(new_row.id)
        rows_created += 1
        named = overlong_by_record.get(row_idx + 1)
        if named is not None:
            named["row_id"] = new_row.id

        # Create values from the resolved (text, numeric) pair.
        for col_idx, q in col_mapping.items():
            value_text, value_numeric = resolved[col_idx]
            if not value_text:
                continue

            meta = col_meta[q.id]
            wc = len(value_text.split()) if meta["column_type"] == "open_text" else None
            if meta["code_to_label"] and not is_missing(value_text, meta["missing_rules"]):
                appended_texts.setdefault(q.id, set()).add(value_text)

            db.add(DatasetValue(
                row_id=new_row.id,
                column_id=q.id,
                value_text=value_text,
                value_numeric=value_numeric,
                word_count=wc,
            ))
            values_created += 1

    db.flush()

    # #897 — the appended rows need a cell for every hand-editable column. This
    # loop only ever writes cells for columns the FILE was mapped to, so a
    # manual variable the file knows nothing about got none — and without a
    # `DatasetValue` row the grid cannot save an edit to it at all.
    #
    # ⚠️ Dataset-wide, NOT scoped to `new_row_ids`, and that is deliberate: an
    # install that has already appended to a dataset with a manual variable
    # carries permanently uneditable cells, and a scoped call would never
    # revisit them. One `INSERT … SELECT`, so it REPAIRS as well as prevents.
    materialise_manual_cells(db, dataset_id)

    # Re-apply each column's PRIMARY recode scoped to the new rows, mirroring
    # routers/recode.py::_recompute_primary_value_numeric's apply-vs-clear
    # decision (the #359 seam). #538: filtering to SCALE_MAP here left a
    # REVERSE-primary column's appended rows FORWARD-coded while every existing
    # row was reversed — same label, two numbers in one column; and a
    # category_group primary means the column carries NO numeric encoding, so
    # new rows must be cleared, not stamped with the raw scale codes.
    #
    # #1729: the machine-made value-label primary leaves a cell its mapping does
    # not cover with the number the resolver gave it (an undeclared code keeps
    # its number, as `apply_value_labels` kept the existing ones) — decided by
    # `keeps_unmapped_numbers`, which says why an ORDINAL column is excluded.
    unmapped_values: set[str] = set()
    if new_row_ids:
        primary_defs = (
            db.query(RecodeDefinition)
            .filter(
                RecodeDefinition.column_id.in_(column_ids_in_mapping),
                RecodeDefinition.is_primary == True,
            )
            .all()
        )
        for defn in primary_defs:
            if defn.recode_type in (RecodeType.SCALE_MAP, RecodeType.REVERSE):
                result = apply_definition_to_column(
                    db, defn, row_ids=new_row_ids,
                    keep_unmapped=keeps_unmapped_numbers(
                        defn, found[defn.column_id], assigns_new_numbers=True,
                    ),
                )
                # #575: warn about APPENDED values (not pre-existing ones) that
                # ended with no number. #1729: read from the cells, because an
                # unmapped value may have kept the number the resolver gave it.
                candidates = [
                    v for v in result["unmapped"]
                    if v in appended_texts.get(defn.column_id, set())
                ]
                if candidates:
                    unnumbered = {
                        t for (t,) in db.query(DatasetValue.value_text)
                        .filter(
                            DatasetValue.column_id == defn.column_id,
                            in_id_set(DatasetValue.row_id, new_row_ids),
                            DatasetValue.value_numeric.is_(None),
                        )
                        .distinct()
                    }
                    for v in candidates:
                        if v in unnumbered and len(unmapped_values) < 25:
                            unmapped_values.add(v)
            else:  # category_group → categorical output only
                clear_value_numeric(db, defn.column_id, row_ids=new_row_ids)

    # Evaluate computed columns for new rows
    if new_row_ids:
        computed_cols = (
            db.query(DatasetColumn)
            .filter(
                DatasetColumn.dataset_id == dataset_id,
                DatasetColumn.expression.isnot(None),
            )
            .all()
        )
        for cc in computed_cols:
            try:
                evaluate_computed_column(db, cc, row_ids=new_row_ids)
            except Exception:
                logger.warning("Failed to evaluate computed column %s during append", cc.id)

    derived_not_filled = _derived_left_empty(db, dataset_id, mapped_ids) if new_row_ids else []

    # #414 (DEC-7): link the NEW rows by the identifier column. `is not None`
    # is load-bearing (falsy-zero); runs even when new_row_ids is empty so the
    # response shape is consistent (an all-duplicates append reports zeros).
    participant_link_report = None
    if config.participant_link_column_id is not None:
        try:
            participant_link_report = link_rows_by_identifier_column(
                db,
                project_id=project_id,
                dataset_id=dataset_id,
                column_id=config.participant_link_column_id,
                row_ids=new_row_ids,
            )
        except ValueError as e:
            db.rollback()
            raise HTTPException(status_code=400, detail=str(e))

    # Compute next record ID for response
    final_next_rid = f"R{str(next_num).zfill(pad_width)}"

    # Mark affected metrics stale
    all_col_ids = [
        c[0] for c in db.query(DatasetColumn.id)
        .filter(DatasetColumn.dataset_id == dataset_id)
        .all()
    ]
    if all_col_ids:
        mark_metrics_stale(db, project_id, column_ids=all_col_ids)

    log_action(
        db,
        action="dataset_append_imported",
        entity_type="dataset",
        entity_id=dataset_id,
        user_id=user.id,
        project_id=project_id,
        details={
            "batch_id": batch_id,
            "rows_created": rows_created,
            "values_created": values_created,
            "duplicates_skipped": duplicates_skipped,
            "file_name": file_name,
            # #414: record what linking did when it ran
            **(
                {
                    "participants_linked": participant_link_report["linked"],
                    "participants_created": participant_link_report["created"],
                }
                if participant_link_report
                else {}
            ),
        },
    )
    db.commit()

    return DatasetAppendResponse(
        rows_created=rows_created,
        values_created=values_created,
        duplicates_skipped=duplicates_skipped,
        batch_id=batch_id,
        next_row_id=final_next_rid,
        participant_link_report=participant_link_report,
        unmapped_values=sorted(unmapped_values),
        overlong_records=overlong.as_payload(),
        derived_not_filled=derived_not_filled,
    )


def _derived_left_empty(
    db: Session, dataset_id: int, mapped_ids: list[int],
) -> list[DerivedNotFilled]:
    """#1732: the derived variables an append has left with no value for its new
    records — each one whose source took values from the file, and each one made
    from one of THOSE (a chain is empty all the way down).

    ⚠️ A derived variable is a COPY of a rule's output (Decision B) and is never
    re-run here: `derived_via` is the rule's NAME, snapshotted, because a live link
    would make the copy's claim false once the rule is edited. Saying so is the
    whole fix. A derived variable whose source the file did not touch is not
    named — its new records have no source answer to derive from — and neither is
    one whose source was deleted (`derived_from_column_id` is SET NULL).
    """
    derived = (
        db.query(DatasetColumn)
        .filter(
            DatasetColumn.dataset_id == dataset_id,
            DatasetColumn.derived_from_column_id.isnot(None),
        )
        .order_by(DatasetColumn.display_order, DatasetColumn.id)
        .all()
    )
    if not derived:
        return []
    empty_sources = set(mapped_ids)
    reported: list[DatasetColumn] = []
    grew = True
    while grew:
        grew = False
        for col in derived:
            if col not in reported and col.derived_from_column_id in empty_sources:
                reported.append(col)
                empty_sources.add(col.id)
                grew = True
    by_id = {
        c.id: c for c in db.query(DatasetColumn).filter(
            DatasetColumn.dataset_id == dataset_id,
            DatasetColumn.id.in_({c.derived_from_column_id for c in reported}),
        )
    } if reported else {}

    def _names(c: DatasetColumn) -> dict:
        return {"id": c.id, "column_name": c.column_name,
                "column_text": c.column_text, "column_code": c.column_code}

    order = {c.id: i for i, c in enumerate(derived)}
    return [
        DerivedNotFilled(
            column=_names(c), source=_names(by_id[c.derived_from_column_id]),
            rule_name=c.derived_via,
        )
        for c in sorted(reported, key=lambda c: order[c.id])
    ]
