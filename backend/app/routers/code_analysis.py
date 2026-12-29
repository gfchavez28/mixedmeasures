"""Router for cross-conversation qualitative code analysis."""

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from fastapi.responses import StreamingResponse
from sqlalchemy.exc import OperationalError
from sqlalchemy.orm import Session
import io
import csv

from ..database import get_db
from ..models.user import User
from ..auth import get_current_user
from .auth import limiter
from .helpers import (
    parse_int_list, parse_source_ids, _get_observation_or_404, _get_project_or_404,
    sanitize_csv_filename, _fmt_stat,
)
from .export_helpers import csv_safe, file_scope_line
from ..services import comparison_basis as cmp_basis
from ..services.coding_layers import LAYER_SCOPE_PATTERN
from ..services.groupings_tried import sent_sentence
from ..services.code_analysis import (
    get_code_frequencies,
    get_segments_with_context,
    get_demographic_filter_options,
    get_code_cooccurrence,
    get_coded_comments_with_context,
    get_source_frequencies,
    get_demographic_comparison,
    get_saturation_data,
    get_text_columns_with_coding,
    GroupingColumnError,
    comparison_grouping_columns,
    grouping_column,
)
from ..services.participant_table_freshness import reads_out_of_date_table  # #2036
from ..services.irr import compute_irr, parse_source_token
from ..services.machine_agreement import compute_machine_agreement
from ..services.open_cut_reliability import (
    DEFAULT_BIN_SECONDS,
    compute_binned_kappa,
    compute_unitizing_alpha,
)
from ..services.coding_coverage import source_coder_coverage, project_coder_coverage
from ..services.reconciliation import RECONCILIATION_SOURCE_TYPES, build_reconciliation
from ..services.consensus import consensus_enabled, consensus_exists_for_project
from ..services.consensus_staleness import drain_stale_consensus
from ..services.audit import BLIND_MODE_REVEAL_ACTION, log_action
from ..models.consensus_stale_target import ConsensusStaleTarget
from ..schemas.code_analysis import (
    CoderCoverageItem,
    CoderCoverageResponse,
    CodeSegmentsWithContextResponse,
    DemographicFilterOptionsResponse,
    CodeTextsResponse,
    SourceFrequenciesRequest,
    SourceFrequenciesResponse,
    DemographicComparisonRequest,
    DemographicComparisonResponse,
    SaturationResponse,
    TextColumnInfo,
    BinnedKappaResponse,
    IrrResponse,
    MachineAgreementResponse,
    MachineCodeAgreement,
    MachinePairAgreementResponse,
    UnitizingAlphaResponse,
    ConsensusStatusResponse,
    ReconciliationResponse,
    RecomputeConsensusResponse,
    RevealRequest,
    RevealResponse,
)

router = APIRouter(prefix="/api/projects/{project_id}/code-analysis", tags=["code-analysis"])


def _blind_scope(coder_ids, ratings_follow_coder_ids: bool, *, ratings_viewer_id: int | None):
    """#1615 — the blind scope of a door whose ``coder_ids`` is ALSO a lead's coder filter
    (#499): the viewer's ids only when the client says blind mode withholds
    (``ratings_follow_coder_ids``, D102's shape), else None — a lead filtering to one coder is
    not blind, and keeps every grouping.

    A Canvas embed's ``coder_ids`` is the FIGURE's saved scope, so it names the viewer
    instead (``ratings_viewer_id``, sent only while withholding; D297's Canvas path) — the
    viewer decides the ratings question, never the figure's scope. REQUIRED keyword, so
    each door decides it (the CSVs have no Canvas caller: None)."""
    if ratings_viewer_id is not None:
        return [ratings_viewer_id]
    return coder_ids if ratings_follow_coder_ids else None


@router.get("/demographic-filters", response_model=DemographicFilterOptionsResponse)
async def demographic_filter_options(
    project_id: int,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
    # #1615 (C2): the viewer's id, sent ONLY while blind mode withholds — this door has no
    # coder filter, so the scope is the blind one. Bare default (backend/tests/the internal design notes).
    coder_ids: str | None = None,
):
    """Get available demographic filter options for qualitative analysis."""
    _get_project_or_404(db, project_id, user.id)
    return get_demographic_filter_options(db, project_id, blind_scope=parse_int_list(coder_ids))


@router.get("/coder-coverage", response_model=CoderCoverageResponse)
async def coder_coverage(
    project_id: int,
    conversation_id: int | None = None,
    document_id: int | None = None,
    text_column_ids: str | None = None,
    observation_id: int | None = None,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Distinct coders who applied ≥1 non-universal code to a source — or, with no
    source selector, anywhere in the project (Track J · Group A — #1/#3/#13).

    The #444-safe "who coded HERE" surface: derived from codings, NOT the
    instance-global roster. Includes archived coders (flagged ``archived``);
    excludes the consensus/Unattributed system coders and null-applier rows.
    Pass exactly one of ``conversation_id`` / ``document_id`` / ``observation_id`` /
    ``text_column_ids`` for per-source coverage; omit all for project-wide coverage.
    """
    _get_project_or_404(db, project_id, user.id)
    col_ids = parse_int_list(text_column_ids)
    if (
        conversation_id is not None
        or document_id is not None
        or observation_id is not None
        or col_ids
    ):
        coverage = source_coder_coverage(
            db,
            project_id,
            conversation_id=conversation_id,
            document_id=document_id,
            observation_id=observation_id,
            text_column_ids=col_ids,
        )
    else:
        coverage = project_coder_coverage(db, project_id)
    return CoderCoverageResponse(
        coders=[
            CoderCoverageItem(
                user_id=c.user_id,
                username=c.username,
                display_color=c.display_color,
                archived=c.archived,
                coder_type=c.coder_type,
            )
            for c in coverage
        ],
        count=len(coverage),
    )


@router.get("/frequencies")
def code_frequencies(  # def, not async: #1463 D67 — test_endpoint_event_loop.py::MUST_BE_SYNC
    project_id: int,
    code_ids: str | None = Query(None, description="Comma-separated code IDs"),
    exclude_facilitator: bool = Query(True),
    conversation_ids: str | None = Query(None, description="Comma-separated conversation IDs"),
    participant_ids: str | None = Query(None, description="Comma-separated participant IDs"),
    document_ids: str | None = Query(None, description="Comma-separated document IDs"),
    coder_ids: str | None = Query(None, description="Comma-separated coder (user) IDs; omit/empty = all coders"),
    layer_scope: str | None = Query(None, pattern=LAYER_SCOPE_PATTERN, description="Coder layer (J2 Slab 7 + #989): 'human' (default — people's coding, optionally narrowed by coder_ids; excludes consensus AND machine), 'consensus' (the derived layer) or 'machine' (imported model output)"),
    source: str = Query("conversations", description="Source: all, conversations, or text (legacy 'comments' is coerced to 'text')"),
    # Appended LAST (bare-default convention) — 4c: observation scoping.
    observation_ids: str | None = None,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Get code frequency statistics across conversations, documents, observations, and/or text columns."""
    _get_project_or_404(db, project_id, user.id)

    # Backward-compat: legacy callers may still pass "comments"
    if source == "comments":
        source = "text"

    if source not in ("conversations", "text", "all"):
        raise HTTPException(status_code=400, detail="source must be 'conversations', 'text', or 'all'")

    result = get_code_frequencies(
        db,
        project_id,
        code_ids=parse_int_list(code_ids),
        exclude_facilitator=exclude_facilitator,
        conversation_ids=parse_int_list(conversation_ids),
        participant_ids=parse_int_list(participant_ids),
        source=source,
        document_ids=parse_int_list(document_ids),
        coder_ids=parse_int_list(coder_ids),
        layer_scope=layer_scope,
        observation_ids=parse_int_list(observation_ids),
    )
    return result


@router.get("/codes/{code_id}/segments", response_model=CodeSegmentsWithContextResponse)
async def code_segments_with_context(
    project_id: int,
    code_id: int,
    context_size: int = Query(1, ge=0, le=5),
    exclude_facilitator: bool = Query(True),
    conversation_ids: str | None = Query(None, description="Comma-separated conversation IDs"),
    participant_ids: str | None = Query(None, description="Comma-separated participant IDs"),
    document_ids: str | None = Query(None, description="Comma-separated document IDs"),
    coder_ids: str | None = Query(None, description="Comma-separated coder (user) IDs; omit/empty = all coders"),
    layer_scope: str | None = Query(None, pattern=LAYER_SCOPE_PATTERN, description="Coder layer (J2 Slab 7 + #989): 'human' (default — people's coding, optionally narrowed by coder_ids; excludes consensus AND machine), 'consensus' (the derived layer) or 'machine' (imported model output)"),
    limit: int = Query(200, ge=1, le=1000),
    offset: int = Query(0, ge=0),
    # Appended LAST (bare-default convention) — 4c: observation scoping.
    observation_ids: str | None = None,
    # #1531 D102 (1.5.9) — the client sends it only while blind: each passage's
    # code chips then follow `coder_ids` too (`code_analysis._chip_filter`).
    chips_follow_coder_ids: bool = False,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Get segments with a specific code applied, including surrounding context."""
    _get_project_or_404(db, project_id, user.id)

    result = get_segments_with_context(
        db,
        project_id,
        code_id=code_id,
        context_size=context_size,
        exclude_facilitator=exclude_facilitator,
        conversation_ids=parse_int_list(conversation_ids),
        participant_ids=parse_int_list(participant_ids),
        limit=limit,
        offset=offset,
        document_ids=parse_int_list(document_ids),
        coder_ids=parse_int_list(coder_ids),
        layer_scope=layer_scope,
        observation_ids=parse_int_list(observation_ids),
        chips_follow_coder_ids=chips_follow_coder_ids,
    )
    if result is None:
        raise HTTPException(status_code=404, detail="Code not found")

    return result


@router.get("/codes/{code_id}/texts", response_model=CodeTextsResponse)
async def code_comments_with_context(
    project_id: int,
    code_id: int,
    participant_ids: str | None = Query(None, description="Comma-separated participant IDs"),
    text_column_ids: str | None = Query(None, description="Comma-separated text column IDs"),
    coder_ids: str | None = Query(None, description="Comma-separated coder (user) IDs; omit/empty = all coders"),
    layer_scope: str | None = Query(None, pattern=LAYER_SCOPE_PATTERN, description="Coder layer (J2 Slab 7 + #989): 'human' (default — people's coding, optionally narrowed by coder_ids; excludes consensus AND machine), 'consensus' (the derived layer) or 'machine' (imported model output)"),
    limit: int = Query(200, ge=1, le=1000),
    offset: int = Query(0, ge=0),
    # #1531 D102 (1.5.9) — as on `/segments`: sent only while blind.
    chips_follow_coder_ids: bool = False,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Get coded comments for a specific code, grouped by dataset."""
    _get_project_or_404(db, project_id, user.id)

    result = get_coded_comments_with_context(
        db,
        project_id,
        code_id=code_id,
        participant_ids=parse_int_list(participant_ids),
        text_column_ids=parse_int_list(text_column_ids),
        limit=limit,
        offset=offset,
        coder_ids=parse_int_list(coder_ids),
        layer_scope=layer_scope,
        chips_follow_coder_ids=chips_follow_coder_ids,
    )
    if result is None:
        raise HTTPException(status_code=404, detail="Code not found")

    return result


@router.get("/cooccurrence")
def code_cooccurrence(  # def, not async: #1527 D89 — test_endpoint_event_loop.py::MUST_BE_SYNC
    project_id: int,
    code_ids: str | None = Query(None, description="Comma-separated code IDs"),
    exclude_facilitator: bool = Query(True),
    conversation_ids: str | None = Query(None, description="Comma-separated conversation IDs"),
    participant_ids: str | None = Query(None, description="Comma-separated participant IDs"),
    text_column_ids: str | None = Query(None, description="Comma-separated text column IDs"),
    document_ids: str | None = Query(None, description="Comma-separated document IDs"),
    coder_ids: str | None = Query(None, description="Comma-separated coder (user) IDs; omit/empty = all coders"),
    layer_scope: str | None = Query(None, pattern=LAYER_SCOPE_PATTERN, description="Coder layer (J2 Slab 7 + #989): 'human' (default — people's coding, optionally narrowed by coder_ids; excludes consensus AND machine), 'consensus' (the derived layer) or 'machine' (imported model output)"),
    source: str = Query("conversations", description="Source: all, conversations, or text (legacy 'comments' is coerced to 'text')"),
    level: str = Query("segment", description="Level: segment or source"),
    # Appended LAST (bare-default convention) — 4c: observation scoping.
    observation_ids: str | None = None,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Get code co-occurrence matrix across conversations, documents, observations, and/or text columns."""
    _get_project_or_404(db, project_id, user.id)

    # Backward-compat: legacy callers may still pass "comments"
    if source == "comments":
        source = "text"

    if source not in ("conversations", "text", "all"):
        raise HTTPException(status_code=400, detail="source must be 'conversations', 'text', or 'all'")
    if level not in ("segment", "source"):
        raise HTTPException(status_code=400, detail="level must be 'segment' or 'source'")

    # #1527: ONE dispatch for both levels, shared with the CSV (D86), and a source
    # list keeps "absent" (every source of the kind) apart from "sent empty" (none
    # of it), as the comparison's does (D84, #1297). The question selection now
    # reaches the unit level too (it was parsed and dropped there until 1.5.9).
    return get_code_cooccurrence(
        db, project_id,
        code_ids=parse_int_list(code_ids),
        exclude_facilitator=exclude_facilitator,
        conversation_ids=parse_source_ids(conversation_ids),
        participant_ids=parse_int_list(participant_ids),
        source=source,
        document_ids=parse_source_ids(document_ids),
        coder_ids=parse_int_list(coder_ids),
        layer_scope=layer_scope,
        observation_ids=parse_source_ids(observation_ids),
        text_column_ids=parse_source_ids(text_column_ids),
        level=level,
    )


# ── New Endpoints ─────────────────────────────────────────────────────────

@router.post("/source-frequencies", response_model=SourceFrequenciesResponse)
def source_frequencies(  # def, not async: #1526 D82 — test_endpoint_event_loop.py::MUST_BE_SYNC
    project_id: int,
    body: SourceFrequenciesRequest,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Get per-source, per-code frequency statistics with word counts."""
    _get_project_or_404(db, project_id, user.id)

    try:
        result = get_source_frequencies(
            db, project_id,
            code_ids=body.code_ids,
            conversation_ids=body.conversation_ids,
            text_column_ids=body.text_column_ids,
            exclude_facilitator=body.exclude_facilitator,
            participant_ids=body.participant_ids,
            group_by_subtype=body.group_by_subtype,
            aggregation=body.aggregation,
            document_ids=body.document_ids,
            coder_ids=body.coder_ids,
            layer_scope=body.layer_scope,
            observation_ids=body.observation_ids,
            blind_scope=_blind_scope(body.coder_ids, body.ratings_follow_coder_ids,  # #1615
                                     ratings_viewer_id=body.ratings_viewer_id),
            group_by_column_id=body.group_by_column_id,  # #1357 LIVE-07 (D166)
        )
    except GroupingColumnError as exc:  # #1615 — a rating-derived grouping while blind; D166's 404/400
        raise HTTPException(status_code=exc.status_code, detail=str(exc))
    return result


@router.post("/demographic-comparison", response_model=DemographicComparisonResponse)
def demographic_comparison(  # def, not async: #1323 D11 — test_endpoint_event_loop.py::MUST_BE_SYNC
    project_id: int,
    body: DemographicComparisonRequest,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Compare code frequencies across demographic groups."""
    _get_project_or_404(db, project_id, user.id)

    try:
        result = get_demographic_comparison(
            db, project_id,
            group_by_subtype=body.group_by_subtype,
            code_ids=body.code_ids,
            conversation_ids=body.conversation_ids,
            text_column_ids=body.text_column_ids,
            exclude_facilitator=body.exclude_facilitator,
            participant_ids=body.participant_ids,
            coder_ids=body.coder_ids,
            layer_scope=body.layer_scope,
            document_ids=body.document_ids,
            observation_ids=body.observation_ids,
            group_by_column_id=body.group_by_column_id,
            blind_scope=_blind_scope(body.coder_ids, body.ratings_follow_coder_ids,  # #1615
                                     ratings_viewer_id=body.ratings_viewer_id),
        )
    except GroupingColumnError as exc:  # D166 — before any ValueError arm
        raise HTTPException(status_code=exc.status_code, detail=str(exc))
    # #2036 — the groups are people's answers in the columns that form them; one of the
    # participant table's is as its last refresh left it. "Fewer than two groups" included.
    grouping = comparison_grouping_columns(
        db, project_id, body.group_by_subtype, body.group_by_column_id)
    return {**result, "participant_table_out_of_date": reads_out_of_date_table(
        db, project_id, column_ids=[c.id for c in grouping if c is not None])}


@router.get("/saturation", response_model=SaturationResponse)
async def saturation(
    project_id: int,
    exclude_facilitator: bool = Query(True),
    category_level: bool = Query(False),
    conversation_ids: str | None = Query(None, description="Comma-separated conversation IDs"),
    document_ids: str | None = Query(None, description="Comma-separated document IDs"),
    coder_ids: str | None = Query(None, description="Comma-separated coder (user) IDs; omit/empty = all coders"),
    layer_scope: str | None = Query(None, pattern=LAYER_SCOPE_PATTERN, description="Coder layer (J2 Slab 7 + #989): 'human' (default — people's coding, optionally narrowed by coder_ids; excludes consensus AND machine), 'consensus' (the derived layer) or 'machine' (imported model output)"),
    # Appended LAST (bare-default convention) — 4c: observation scoping.
    observation_ids: str | None = None,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Get code saturation curve across conversations, documents, and observations."""
    _get_project_or_404(db, project_id, user.id)

    # #1544: the three source lists keep "absent" (every source of the kind) apart from
    # "present and empty" (none of it) — the comparison's rule (#1297), which the page
    # and the Canvas send through `lib/qual-comparison.ts::saturationParams`.
    # `parse_int_list` folded '' into None, so one selected interview walked every
    # document and clip in the project.
    result = get_saturation_data(
        db, project_id,
        exclude_facilitator=exclude_facilitator,
        category_level=category_level,
        conversation_ids=parse_source_ids(conversation_ids),
        document_ids=parse_source_ids(document_ids),
        coder_ids=parse_int_list(coder_ids),
        layer_scope=layer_scope,
        observation_ids=parse_source_ids(observation_ids),
    )
    return result


@router.get("/text-columns", response_model=list[TextColumnInfo])
def comment_columns(  # def, not async: #1463 D67 — test_endpoint_event_loop.py::MUST_BE_SYNC
    project_id: int,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Get open-ended columns that have coded responses."""
    _get_project_or_404(db, project_id, user.id)
    return get_text_columns_with_coding(db, project_id)


@router.get("/irr", response_model=IrrResponse)
def inter_rater_reliability(
    project_id: int,
    coder_ids: str | None = Query(None, description="Comma-separated coder (user) IDs to compare; omit = all roster coders"),
    source: str | None = Query(None, description='Scope to ONE source: "conv:7" | "doc:3" | "obs:2" | "col:16". Omit = pooled across every multi-coder source.'),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Inter-rater reliability (Track J · J2-4): per-code + overall Cohen's κ
    (2 coders) / Krippendorff's α (n) / percent agreement over the human roster,
    source-level engagement (Option B). `available=False` when <2 coders share a
    source. Universal codes + the consensus layer are excluded by construction.

    #829: `source` scopes the whole table to ONE conversation / document / frozen
    observation / text column. ⚠️ **That is a UNIT filter, never a CODER filter** —
    the matrix stays all-roster, because a visibility filter must not change a
    reliability statistic (J2-5). Omitting it keeps the pooled behaviour.

    ⚠️ **A plain `def`, not `async def` (#837, converted with #43).** It carries
    no `await`, so as a coroutine every query AND the α bootstrap ran ON the
    event loop, during which the server answers nothing — including Electron's
    `/health` probe. As a `def` FastAPI runs it in the threadpool.
    """
    _get_project_or_404(db, project_id, user.id)
    return compute_irr(
        db, project_id,
        coder_ids=parse_int_list(coder_ids),
        source=parse_source_token(source),
    )


@router.get("/machine-agreement", response_model=MachineAgreementResponse)
def machine_agreement(
    project_id: int,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
    # #1030 — blind mode's self-scope: one PERSON against every machine. A bare
    # default, appended last, so a direct-call test that omits it gets a real
    # None rather than FastAPI's `Query` sentinel (tests/the internal design notes).
    human_id: int | None = None,
):
    """How far each MACHINE coder's labels agree with each person's (row 49).

    🔴 **A SEPARATE table, never pooled.** It does not contribute to the headline
    α, it does not appear in the per-code reliability table, and there is no
    project-level figure. One coefficient per (person × machine × code) — the
    grain the claim is actually about.

    🔴 **IT DESCRIBES THE MODEL. IT IS NOT VALIDATION OF THE CODING.** A κ between
    a person and a model says how well the model reproduces that person's
    judgements. It is evidence for none of Krippendorff's validity types and it is
    not an inter-rater figure — the raters of one are people making independent
    interpretations, which a model run is not. The copy that says so ships with
    the table (`lib/machine-agreement-copy.ts`), and this endpoint exists in the
    first place only because #989 made the machine layer excludable everywhere
    else.

    ⚠️ The unit rule is Option B's, the SAME one the human table uses, and each
    side's coverage rides every row so a figure computed over a corner of the
    corpus cannot look like one computed over all of it. The reasoning, and the
    narrower rule that was refused, are in `services/machine_agreement.py`.

    ⚠️ Plain `def` (#837): queries and pure arithmetic, no `await`.
    """
    _get_project_or_404(db, project_id, user.id)
    result = compute_machine_agreement(db, project_id, human_id=human_id)
    return MachineAgreementResponse(
        available=result.available,
        unavailable_reason=result.unavailable_reason,
        unit_basis=result.unit_basis,
        verdict_min_units=result.verdict_min_units,
        pairs=[
            MachinePairAgreementResponse(
                human_id=p.human_id,
                human_name=p.human_name,
                machine_id=p.machine_id,
                machine_name=p.machine_name,
                machine_provenance=p.machine_provenance,
                n_units=p.n_units,
                per_code=[
                    MachineCodeAgreement(
                        code_id=c.code_id,
                        code_name=c.code_name,
                        n_units=c.n_units,
                        human_applied=c.human_applied,
                        machine_applied=c.machine_applied,
                        both_applied=c.both_applied,
                        percent_agreement=c.percent_agreement,
                        kappa=c.kappa,
                        kappa_interpretation=c.kappa_interpretation,
                        prevalence=c.prevalence,
                        undefined_reason=c.undefined_reason,
                        verdict_withheld_reason=c.verdict_withheld_reason,
                    )
                    for c in p.per_code
                ],
            )
            for p in result.pairs
        ],
    )


@router.get("/unitizing-alpha", response_model=UnitizingAlphaResponse)
def unitizing_alpha_endpoint(
    project_id: int,
    observation_id: int,
    coder_ids: str | None = Query(None, description="Comma-separated coder IDs; omit = all roster coders"),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Unitizing agreement (α_U) for ONE observation with OPEN cuts.

    Scoped to a single observation because the continuum is one recording — there
    is no meaningful project-wide α_U. Frozen observations are refused rather than
    computed: their clips are shared units, so ordinary κ applies and the
    Reliability tab has a better answer for them.

    ⚠️ SECOND ENTITY ID. `_get_observation_or_404` is what verifies the
    observation lives in THIS project — `_get_project_or_404` alone would let a
    caller name another tenant's observation and read its coding back. The
    ownership AST sweep passes on any gate token and is structurally blind to
    that, so the guarantee is the behavioural cross-tenant test, not the scan.
    """
    observation = _get_observation_or_404(db, project_id, observation_id, user.id)
    if observation.segmentation_frozen_at is not None:
        raise HTTPException(
            400,
            "This observation's clips are frozen, so every coder codes the same "
            "units — use inter-rater reliability instead of unitizing agreement.",
        )
    return compute_unitizing_alpha(
        db, project_id, observation, coder_ids=parse_int_list(coder_ids))


@router.get("/binned-kappa", response_model=BinnedKappaResponse)
def binned_kappa_endpoint(
    project_id: int,
    observation_id: int,
    bin_seconds: float = Query(DEFAULT_BIN_SECONDS, gt=0, description="Bin width in seconds — a reported parameter; it changes the result"),
    coder_ids: str | None = Query(None, description="Comma-separated coder IDs; omit = all roster coders"),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Time-binned agreement for ONE observation with OPEN cuts.

    Slices the timeline into fixed bins and scores each code per bin, which is
    what the dedicated video tools report — parity, not novelty. The bin width is
    echoed back because it MOVES the answer: wider bins absorb boundary
    disagreements and read as more agreement.

    Same second-entity-id gate as the sibling above.
    """
    observation = _get_observation_or_404(db, project_id, observation_id, user.id)
    if observation.segmentation_frozen_at is not None:
        raise HTTPException(
            400,
            "This observation's clips are frozen, so every coder codes the same "
            "units — use inter-rater reliability instead of time-binned agreement.",
        )
    return compute_binned_kappa(
        db, project_id, observation, bin_seconds=bin_seconds,
        coder_ids=parse_int_list(coder_ids))


@router.get("/consensus-status", response_model=ConsensusStatusResponse)
async def consensus_status(
    project_id: int,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Consensus-layer status for the J2-5 layer selector (Track J · M-2). Wires
    the otherwise-unused `consensus_exists_for_project`. `enabled` is the GLOBAL
    roster gate (≥2 selectable coders); `exists` + `stale_count` are project-scoped
    — `exists` drives "offer consensus only when it exists" (DEC-A), `stale_count`
    drives the "consensus may be out of date · recompute" affordance (UX-1)."""
    _get_project_or_404(db, project_id, user.id)
    stale_count = (
        db.query(ConsensusStaleTarget)
        .filter(ConsensusStaleTarget.project_id == project_id)
        .count()
    )
    return ConsensusStatusResponse(
        enabled=consensus_enabled(db),
        exists=consensus_exists_for_project(db, project_id),
        stale_count=stale_count,
    )


@router.get("/reconciliation", response_model=ReconciliationResponse)
async def reconciliation(
    project_id: int,
    source_type: str | None = Query(None, description="Narrow to one source: conversation|document|observation|column"),
    source_id: int | None = Query(None, description="Source id paired with source_type"),
    disagreements_only: bool = Query(False, description="Only units where engaged coders disagree"),
    coder_ids: str | None = Query(None, description="Comma-separated coder IDs; omit = all roster coders"),
    limit: int = Query(50, ge=1, le=200),
    offset: int = Query(0, ge=0),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Reconciliation grid (Track J · J2-5, M-1): per coding unit, what each coder
    applied + the LIVE-derived consensus (TARGET-level — matches the materialized
    layer) + a SOURCE-level disagreement flag (Option B). Read-only: reconcile by
    editing your own layer via the normal apply/remove endpoints; consensus is
    server-derived here, never written from the grid. `available=False` when <2
    roster coders share a source. Disagreements-first + paginated to keep it small."""
    _get_project_or_404(db, project_id, user.id)
    # Fail LOUD on an unknown kind. The service resolves an unrecognized tag to a
    # sentinel that matches nothing, so without this a client narrowing to a source
    # kind the backend does not yet know gets an EMPTY grid reported as
    # `available: true` — indistinguishable from "these coders agree on everything".
    # `isinstance(str)`, not `is not None`: a `Query(...)` default leaks its SENTINEL
    # OBJECT into direct-call tests (FastAPI only resolves it on a real request), and
    # that sentinel is both truthy and `is not None` — so an `is not None` check
    # would 400 every direct caller that simply omitted the parameter.
    if isinstance(source_type, str) and source_type not in RECONCILIATION_SOURCE_TYPES:
        raise HTTPException(
            400,
            f"Unknown source_type {source_type!r}. Expected one of: "
            f"{', '.join(sorted(RECONCILIATION_SOURCE_TYPES))}.",
        )
    return build_reconciliation(
        db,
        project_id,
        source_type=source_type,
        source_id=source_id,
        disagreements_only=disagreements_only,
        coder_ids=parse_int_list(coder_ids),
        limit=limit,
        offset=offset,
    )


@router.post("/recompute-consensus", response_model=RecomputeConsensusResponse)
@limiter.limit("12/minute")
async def recompute_consensus(
    request: Request,
    project_id: int,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Recompute this project's consensus layer on demand (Track J · J2-5, M-3).

    A BOUNDED project sweep of the staleness markers — NOT a full materialize, which
    would race the background `_consensus_sweep_loop` (the deliberate single writer)
    for the SQLite write lock. The loop drains markers every ~30s; this lets the user
    sync the saved consensus layer (read by the other Analysis tabs) immediately
    after a grid edit. Drains in bounded batches until clear; on a lock contention
    with the background sweep it returns what committed (both sweeps are idempotent).
    Note the reconciliation grid's own consensus column is already live-derived —
    this syncs the STORED layer for the other surfaces + clears the stale badge."""
    _get_project_or_404(db, project_id, user.id)
    recomputed = 0
    failed: tuple[int, ...] = ()
    try:
        for _ in range(20):  # cap iterations (≤10k targets/call) — runaway backstop
            # `drain_stale_consensus` commits and isolates a target that raises
            # (#1017): before it, one bad target made this button a 500 and left
            # every other marker of the project undrained. A failing marker stays
            # queued and is counted in `remaining`. It retries at most a batch of
            # known failures per call (#1039 g), so this loop's worst case is
            # bounded too: it used to retry every failure on every iteration.
            result = drain_stale_consensus(
                db, project_id=project_id, limit=500, known_failed=failed,
            )
            recomputed += result.recomputed
            new_failures = set(result.failed_marker_ids) - set(failed)
            failed = result.failed_marker_ids
            if result.recomputed + len(new_failures) < 500:
                break
    except OperationalError:
        # Two-writer lock race with the background sweep — leave the rest pending
        # (it drains on the next tick). Rollback or the session stays in a failed txn.
        db.rollback()
    remaining = (
        db.query(ConsensusStaleTarget)
        .filter(ConsensusStaleTarget.project_id == project_id)
        .count()
    )
    return RecomputeConsensusResponse(recomputed=recomputed, remaining=remaining)


@router.post("/reveal", response_model=RevealResponse)
async def reveal_blind_mode(
    project_id: int,
    body: RevealRequest,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Log that a coder broke blind mode (Track J · J2-5, DEC-G / D4). Blind coding is
    a viewer-side DEFAULT, not a lock — revealing colleagues' work is honest + logged
    (the audit trail competitors lack). Reuses `services/audit.log_action`; the entry
    flows into the Excel audit-trail export for free. Only BREAKING blindness logs;
    re-hiding does not."""
    _get_project_or_404(db, project_id, user.id)
    log_action(
        db,
        action=BLIND_MODE_REVEAL_ACTION,
        entity_type="blind_mode",
        entity_id=None,
        user_id=user.id,
        project_id=project_id,
        details={"surface": body.surface} if body.surface else None,
    )
    db.commit()
    return RevealResponse(logged=True)


# ── CSV Exports ───────────────────────────────────────────────────────────

@router.get("/source-frequencies/csv")
def source_frequencies_csv(  # def, not async: #1528 D89 — test_endpoint_event_loop.py::MUST_BE_SYNC
    project_id: int,
    code_ids: str | None = Query(None),
    conversation_ids: str | None = Query(None),
    text_column_ids: str | None = Query(None),
    document_ids: str | None = Query(None),
    exclude_facilitator: bool = Query(True),
    participant_ids: str | None = Query(None),
    group_by_subtype: str | None = Query(None),
    coder_ids: str | None = Query(None, description="Comma-separated coder (user) IDs; omit/empty = all coders"),
    layer_scope: str | None = Query(None, pattern=LAYER_SCOPE_PATTERN, description="Coder layer (J2 Slab 7 + #989): 'human' (default), 'consensus' or 'machine'"),
    # Appended LAST (bare-default convention) — 4c: observation scoping.
    observation_ids: str | None = None,
    # #1545 (1.6.0): the panel's description of the chosen filter values (D124: the server
    # cannot derive it from the ids). Bare default, appended last.
    participant_filter_label: str | None = None,
    # #1615: sent ONLY while blind mode withholds (D102's shape). Bare default, last.
    ratings_follow_coder_ids: bool = False,
    # #1357 LIVE-07 (D166): the JSON route's twin — ONE column named by id, at most one of it
    # and `group_by_subtype`. Bare default, appended last.
    group_by_column_id: int | None = None,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Export source frequencies as CSV (the analysis page's *Exports › Source Data CSV*)."""
    _get_project_or_404(db, project_id, user.id)
    if group_by_subtype and group_by_column_id is not None:  # the JSON route's schema refuses it too
        raise HTTPException(
            status_code=400,
            detail="Name the groups by group_by_subtype or group_by_column_id, not both.")

    # Forward coder_ids + layer_scope so the export matches the on-screen filter
    # (J2-5 L; also closes a pre-existing J1 coder_ids gap in the CSV path).
    # #1528 D88: a SOURCE list keeps "absent" (every source of that kind) apart from "present
    # and empty" (none of that kind) — `helpers.parse_source_ids`, #1297's rule. `parse_int_list`
    # folded `''` into None, so one selected interview listed every document, clip and question.
    try:
        result = get_source_frequencies(
            db, project_id,
            code_ids=parse_int_list(code_ids),
            conversation_ids=parse_source_ids(conversation_ids),
            text_column_ids=parse_source_ids(text_column_ids),
            exclude_facilitator=exclude_facilitator,
            participant_ids=parse_int_list(participant_ids),
            group_by_subtype=group_by_subtype,
            document_ids=parse_source_ids(document_ids),
            coder_ids=parse_int_list(coder_ids),
            layer_scope=layer_scope,
            observation_ids=parse_source_ids(observation_ids),
            blind_scope=_blind_scope(parse_int_list(coder_ids), ratings_follow_coder_ids,  # #1615
                                     ratings_viewer_id=None),  # no Canvas caller
            group_by_column_id=group_by_column_id,
        )
    except GroupingColumnError as exc:  # #1615; D166's 404 / 400
        raise HTTPException(status_code=exc.status_code, detail=str(exc))

    output = io.StringIO()
    writer = csv.writer(output)

    codes = result["codes"]
    code_names = [c["name"] for c in codes]

    # #1545 (1.6.0): a file narrowed by a coder, layer or participant filter says so on its first
    # line, as the Frequencies and Co-occurrence CSVs do — this one said nothing, so a filtered
    # and an unfiltered file had the same first line and the same name. An unscoped file is
    # unchanged (its header first).
    scope = file_scope_line(
        db, coder_ids=parse_int_list(coder_ids), layer_scope=layer_scope,
        participant_ids=parse_int_list(participant_ids),
        participant_filter_label=participant_filter_label,
    )
    if scope:
        writer.writerow([csv_safe(scope)])

    # Header — header cells starting with formula prefixes (e.g. user code
    # name "=evil") would inject when the field STARTS with the user value.
    header = ["Source", "Source Type", "Total Segments", "Total Word Count", "Coded Segments"]
    for name in code_names:
        header.append(csv_safe(f"{name} (Count)"))
        header.append(csv_safe(f"{name} (Word Count)"))
    writer.writerow(header)

    # Data rows
    for src in result["sources"]:
        row = [
            csv_safe(src["source_label"]),
            csv_safe(src["source_type"]),
            src["total_segments"],
            src["total_word_count"],
            src["coded_segments"],
        ]
        cc = src.get("code_counts") or {}
        for c in codes:
            entry = cc.get(str(c["id"]), {})
            row.append(entry.get("count", 0))
            row.append(entry.get("word_count", 0))
        writer.writerow(row)

    # Totals row
    totals = result["totals"]
    total_row = [
        "TOTAL", "", totals["total_segments"], totals["total_word_count"], totals["coded_segments"],
    ]
    # Sum code counts across sources
    for c in codes:
        total_count = 0
        total_wc = 0
        for src in result["sources"]:
            cc = src.get("code_counts") or {}
            entry = cc.get(str(c["id"]), {})
            total_count += entry.get("count", 0)
            total_wc += entry.get("word_count", 0)
        total_row.append(total_count)
        total_row.append(total_wc)
    writer.writerow(total_row)

    output.seek(0)
    filename = "source_frequencies.csv"

    return StreamingResponse(
        iter([output.getvalue()]),
        media_type="text/csv",
        headers={"Content-Disposition": f'attachment; filename="{filename}"'},
    )


@router.get("/demographic-comparison/csv")
def demographic_comparison_csv(  # def, not async: #1323 D11 — test_endpoint_event_loop.py::MUST_BE_SYNC
    project_id: int,
    group_by_subtype: str | None = Query(None),
    code_ids: str | None = Query(None),
    conversation_ids: str | None = Query(None),
    text_column_ids: str | None = Query(None),
    exclude_facilitator: bool = Query(True),
    participant_ids: str | None = Query(None),
    coder_ids: str | None = Query(None, description="Comma-separated coder (user) IDs; omit/empty = all coders"),
    layer_scope: str | None = Query(None, pattern=LAYER_SCOPE_PATTERN, description="Coder layer (J2 Slab 7 + #989): 'human' (default), 'consensus' or 'machine'"),
    # #1298 — bare defaults (a direct-call test that omits them must get None, not
    # a `Query` sentinel — backend/tests/the internal design notes).
    document_ids: str | None = None,
    observation_ids: str | None = None,
    # #1545 (1.6.0): the panel's description of the chosen filter values. Bare default, last.
    participant_filter_label: str | None = None,
    # D166: the groups by ONE categorical column's id instead of a subtype. Bare default, last.
    group_by_column_id: int | None = None,
    # #1615: sent ONLY while blind mode withholds (D102's shape). Bare default, last.
    ratings_follow_coder_ids: bool = False,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
    # #1607 E-2 (D416): the page's visit, as a saved comparison keeps it (JSON). Bare default, last.
    groupings_tried: str | None = None,
):
    """Export demographic comparison as CSV."""
    _get_project_or_404(db, project_id, user.id)
    if (group_by_subtype is None) == (group_by_column_id is None):
        raise HTTPException(
            status_code=400,
            detail="Name the groups by group_by_subtype or group_by_column_id, exactly one.")

    # Forward coder_ids + layer_scope so the export matches the on-screen filter (J2-5 L).
    # ⚠️ A SOURCE list keeps "absent" (every source of that kind) apart from "present
    # and empty" (none of that kind) — `helpers.parse_source_ids` (#1297; shared with
    # the co-occurrence since #1527).
    blind_scope = _blind_scope(parse_int_list(coder_ids), ratings_follow_coder_ids,  # #1615
                               ratings_viewer_id=None)  # no Canvas caller
    try:
        grouping_name = group_by_subtype
        if group_by_column_id is not None:
            column = grouping_column(db, project_id, group_by_column_id, blind_scope=blind_scope)
            grouping_name = column.column_name or column.column_text
        result = get_demographic_comparison(
            db, project_id,
            group_by_subtype=group_by_subtype,
            code_ids=parse_int_list(code_ids),
            conversation_ids=parse_source_ids(conversation_ids),
            text_column_ids=parse_source_ids(text_column_ids),
            exclude_facilitator=exclude_facilitator,
            participant_ids=parse_int_list(participant_ids),
            coder_ids=parse_int_list(coder_ids),
            layer_scope=layer_scope,
            document_ids=parse_source_ids(document_ids),
            observation_ids=parse_source_ids(observation_ids),
            group_by_column_id=group_by_column_id,
            blind_scope=blind_scope,
        )
    except GroupingColumnError as exc:  # D166
        raise HTTPException(status_code=exc.status_code, detail=str(exc))

    output = io.StringIO()
    writer = csv.writer(output)

    groups = result["groups"]
    basis = result["basis"]
    unit_word = cmp_basis.UNIT_CSV_LABEL[basis["unit"]]
    correction_word = cmp_basis.CORRECTION_CSV_LABEL[basis["correction"]]

    # #1545 (1.6.0): the scope line, as the Source Data CSV above — none when nothing narrows.
    scope = file_scope_line(
        db, coder_ids=parse_int_list(coder_ids), layer_scope=layer_scope,
        participant_ids=parse_int_list(participant_ids),
        participant_filter_label=participant_filter_label,
    )
    if scope:
        writer.writerow([csv_safe(scope)])
    # #1626 (D244): the participants with no coding in scope, said as the screen says it
    # (`lib/coding-completeness.ts`) — none when no group has one.
    no_coding = cmp_basis.no_coding_note(
        [(g, result["group_totals"][g]["without_coding"]) for g in groups],
        result["scope"]["no_coding_scope"],
    )
    if no_coding:
        writer.writerow([csv_safe(no_coding)])
    # #1607: which codes the correction covers, when the rows do not show it, and the code
    # the groups are made of. Neither line in an ordinary file.
    for note in (cmp_basis.grouping_codes_note(basis["grouping_codes"]),
                 cmp_basis.family_note(basis)):
        if note:
            writer.writerow([csv_safe(note)])
    # #1607 E-2 (D416): the groupings the page's visit tried, as the page said it beside this
    # result. The page sends it only from the comparison view, so a file asked for elsewhere
    # starts with its header as before.
    if tried := sent_sentence(groupings_tried, "codes"):
        writer.writerow([csv_safe(tried)])

    # Header — #1323: the UNIT is in every count column's name, the n beside it.
    header = ["Code", "Category"]
    for g in groups:
        # "with this code", not "it was applied to": grouped by a code the groups are named
        # *Applied* and *Not applied*, and "Not applied (… it was applied to)" contradicts itself.
        header.append(csv_safe(f"{g} ({unit_word} with this code)"))
        header.append(csv_safe(f"{g} ({unit_word} with material)"))
        header.append(csv_safe(f"{g} (Proportion)"))
        header.append(csv_safe(f"{g} (Passages coded)"))
    if len(groups) == 2:
        # D3: Δ's interval, named for what it is — not adjusted for the codes compared.
        level = round(cmp_basis.DELTA_CI_LEVEL * 100)
        header.extend(["Delta", f"Delta {level}% CI lower (Newcombe, unadjusted)",
                       f"Delta {level}% CI upper (Newcombe, unadjusted)"])
    header.extend(["Test Method", "p-value", f"p-value (adjusted, {correction_word})", "Sig",
                   # D2: from the margins alone — "no" means no data with these group
                   # sizes could star this code, so an empty Sig is not "no difference".
                   "Can reach significance at these group sizes", "No test because"])
    writer.writerow(header)

    # Data rows
    for entry in result["codes"]:
        row = [csv_safe(entry["code_name"]), csv_safe(entry.get("category_name") or "")]
        for g in groups:
            stats = entry["by_group"].get(g, {})
            row.append(stats.get("count", 0))
            row.append(result["group_totals"][g]["n"])
            # #1421: a group with no material has no proportion — BLANK, the
            # export convention (`_fmt_stat`); a bare `:.4f` on None is a 500.
            row.append(_fmt_stat(stats.get("proportion"), 4))
            row.append(stats.get("passages", 0))
        if len(groups) == 2:
            row.append(f"{entry.get('delta_proportion', 0):.4f}" if entry.get("delta_proportion") is not None else "")
            ci = entry.get("delta_ci")
            row.append(_fmt_stat(ci["lower"], 4) if ci else "")
            row.append(_fmt_stat(ci["upper"], 4) if ci else "")
        test = entry.get("test")
        if test:
            row.append(test["method"])
            row.append(_fmt_stat(test.get("p_value"), 6))
            row.append(_fmt_stat(test.get("p_adjusted"), 6))
            # The star reads the ADJUSTED p (`significant`), as on the screen.
            row.append("*" if test["significant"] else "")
            reach = test.get("can_reach_significance")
            row.append("" if reach is None else ("yes" if reach else "no"))
            row.append("")
        else:
            row.extend(["", "", "", "", "", entry.get("test_omitted_reason") or basis.get("test_omitted_reason") or ""])
        writer.writerow(row)

    output.seek(0)
    filename = f"demographic_comparison_{sanitize_csv_filename(grouping_name)}.csv"

    return StreamingResponse(
        iter([output.getvalue()]),
        media_type="text/csv",
        headers={"Content-Disposition": f'attachment; filename="{filename}"'},
    )
