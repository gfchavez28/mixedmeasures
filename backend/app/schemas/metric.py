"""Pydantic schemas for metric definition endpoints."""

from datetime import datetime
from .common import RecordsLeftOut, UTCTimestamp

from pydantic import BaseModel, Field, field_validator, model_validator


# ═══════════════════════════════════════════════════════════════════════════════
# Request schemas
# ═══════════════════════════════════════════════════════════════════════════════

VALID_METRIC_TYPES = {"frequency_distribution", "proportion", "mean", "domain_aggregate"}
VALID_SOURCE_TYPES = {"dataset_column", "dataset_domain"}
VALID_GROUPING_MODES = {None, "column", "dataset"}


def _check_grouping_mode(v: str | None) -> str | None:
    if v not in VALID_GROUPING_MODES:
        raise ValueError("grouping_mode must be one of: null, 'column', 'dataset'")
    return v


def _check_composite_grouping(v: int | None, info) -> int | None:
    if v is not None and info.data.get("grouping_column_id") is None:
        raise ValueError("grouping_column_id_2 requires grouping_column_id to also be set")
    return v


class MetricDefinitionCreate(BaseModel):
    name: str = Field(..., min_length=1, max_length=255)
    description: str | None = None
    metric_type: str
    config: dict
    input_source_type: str
    input_source_id: int
    grouping_column_id: int | None = None
    grouping_column_id_2: int | None = None
    grouping_mode: str | None = None
    exclude_values: list[str] | None = None
    sequence_order: int = 0

    @field_validator("metric_type")
    @classmethod
    def validate_metric_type(cls, v: str) -> str:
        if v not in VALID_METRIC_TYPES:
            raise ValueError(f"metric_type must be one of {sorted(VALID_METRIC_TYPES)}")
        return v

    @field_validator("input_source_type")
    @classmethod
    def validate_source_type(cls, v: str) -> str:
        if v not in VALID_SOURCE_TYPES:
            raise ValueError(f"input_source_type must be one of {sorted(VALID_SOURCE_TYPES)}")
        return v

    @field_validator("grouping_mode")
    @classmethod
    def validate_grouping_mode(cls, v: str | None) -> str | None:
        return _check_grouping_mode(v)

    @field_validator("grouping_column_id_2")
    @classmethod
    def validate_composite(cls, v: int | None, info) -> int | None:
        return _check_composite_grouping(v, info)

    @model_validator(mode="after")
    def default_grouping_mode(self):
        # Make grouping_mode self-describing: when a grouping column is set
        # without an explicit mode, persist it as 'column'. Avoids ambiguous
        # NULL state in the DB and keeps downstream consumers (UI filters,
        # exports) from having to coalesce NULL → 'column' themselves.
        if self.grouping_mode is None and self.grouping_column_id is not None:
            self.grouping_mode = "column"
        return self


class MetricDefinitionUpdate(BaseModel):
    name: str | None = Field(None, min_length=1, max_length=255)
    description: str | None = None
    metric_type: str | None = None
    config: dict | None = None
    input_source_type: str | None = None
    input_source_id: int | None = None
    grouping_column_id: int | None = None
    grouping_column_id_2: int | None = None
    grouping_mode: str | None = None
    exclude_values: list[str] | None = None
    sequence_order: int | None = None

    @field_validator("metric_type")
    @classmethod
    def validate_metric_type(cls, v: str | None) -> str | None:
        if v is not None and v not in VALID_METRIC_TYPES:
            raise ValueError(f"metric_type must be one of {sorted(VALID_METRIC_TYPES)}")
        return v

    @field_validator("input_source_type")
    @classmethod
    def validate_source_type(cls, v: str | None) -> str | None:
        if v is not None and v not in VALID_SOURCE_TYPES:
            raise ValueError(f"input_source_type must be one of {sorted(VALID_SOURCE_TYPES)}")
        return v

    @field_validator("grouping_mode")
    @classmethod
    def validate_grouping_mode(cls, v: str | None) -> str | None:
        return _check_grouping_mode(v)

    @field_validator("grouping_column_id_2")
    @classmethod
    def validate_composite(cls, v: int | None, info) -> int | None:
        return _check_composite_grouping(v, info)


class MetricBulkCreate(BaseModel):
    metrics: list[MetricDefinitionCreate] = Field(..., min_length=1)


class MetricReorderRequest(BaseModel):
    metric_ids: list[int] = Field(..., min_length=1)


class ComputeAllRequest(BaseModel):
    stale_only: bool = False


class ValidateConfigRequest(BaseModel):
    metric_type: str
    config: dict
    input_source_type: str
    input_source_id: int

    @field_validator("metric_type")
    @classmethod
    def validate_metric_type(cls, v: str) -> str:
        if v not in VALID_METRIC_TYPES:
            raise ValueError(f"metric_type must be one of {sorted(VALID_METRIC_TYPES)}")
        return v

    @field_validator("input_source_type")
    @classmethod
    def validate_source_type(cls, v: str) -> str:
        if v not in VALID_SOURCE_TYPES:
            raise ValueError(f"input_source_type must be one of {sorted(VALID_SOURCE_TYPES)}")
        return v


# ═══════════════════════════════════════════════════════════════════════════════
# Response schemas
# ═══════════════════════════════════════════════════════════════════════════════


class ComputedResultResponse(BaseModel):
    id: int
    group_value: str | None = None
    result_data: dict
    valid_n: int
    total_n: int
    computed_at: UTCTimestamp


class MetricDefinitionResponse(BaseModel):
    id: int
    project_id: int
    name: str
    description: str | None = None
    metric_type: str
    config: dict
    input_source_type: str
    input_source_id: int
    input_source_label: str | None = None
    grouping_column_id: int | None = None
    grouping_column_id_2: int | None = None
    grouping_mode: str | None = None
    exclude_values: list[str] | None = None
    sequence_order: int
    origin: str
    origin_context: str | None = None
    stale: bool
    result_type: str
    results: list[ComputedResultResponse] = []
    #: What the groups are OF, the first variable then the second, as they are named now. *Applied*
    #: and *Not applied* do not say of which code, so a chart's picture prints it. Empty unless a
    #: variable makes the groups.
    grouping_names: list[str] = []
    #: Row 62 (3c) — why a metric grouped by a variable has no group to draw: ``no_group_values``
    #: or ``people_counted_twice``. Its one result then sits in no group, and drawn plainly it
    #: reads as an ungrouped chart.
    unavailable_reason: str | None = None
    #: ``None`` unless a grouping variable is read through participants.
    left_out: RecordsLeftOut | None = None
    #: #1615 — while blind, this item is computed from a participant rating score
    #: (`services/rating_withholding.py`), so its numbers are left out. Never WHO rated.
    withheld_while_blind: bool = False
    last_accessed_at: UTCTimestamp | None = None
    created_at: UTCTimestamp
    updated_at: UTCTimestamp


class MetricDefinitionSummaryResponse(BaseModel):
    id: int
    project_id: int
    name: str
    description: str | None = None
    metric_type: str
    config: dict
    input_source_type: str
    input_source_id: int
    input_source_label: str | None = None
    grouping_column_id: int | None = None
    grouping_column_id_2: int | None = None
    grouping_mode: str | None = None
    exclude_values: list[str] | None = None
    sequence_order: int
    origin: str
    origin_context: str | None = None
    stale: bool
    result_type: str
    latest_computed_at: UTCTimestamp | None = None
    total_valid_n: int | None = None
    result_count: int = 0
    # #506: results with a non-null group_value — excludes the None
    # listwise-deletion bucket. Group-count displays and the t-vs-ANOVA
    # picker must read this, never result_count.
    real_group_count: int = 0
    # #1177: this metric is its variable group's scale score — the one metric
    # Correlations, Comparisons, the Data view and the R export read for the group,
    # decided by `services/scale_scores.py`. The client reads it and never
    # re-derives it from the grouping fields (a lookalike shares them).
    is_scale_score: bool
    #: #1615 — while blind, this item is computed from a participant rating score
    #: (`services/rating_withholding.py`), so its numbers are left out. Never WHO rated.
    withheld_while_blind: bool = False
    last_accessed_at: UTCTimestamp | None = None
    created_at: UTCTimestamp
    updated_at: UTCTimestamp


class MetricListResponse(BaseModel):
    metrics: list[MetricDefinitionSummaryResponse]
    total: int


class ComputeAllResponse(BaseModel):
    computed: int
    errors: list[dict] = []


class ValidateConfigResponse(BaseModel):
    valid: bool
    errors: list[str] = []


class BulkCreateResponse(BaseModel):
    created: int
    metrics: list[MetricDefinitionResponse]


# ═══════════════════════════════════════════════════════════════════════════════
# Quick-compute schemas
# ═══════════════════════════════════════════════════════════════════════════════


class QuickComputeSource(BaseModel):
    source_type: str  # "dataset_column" | "dataset_domain"
    source_id: int

    @field_validator("source_type")
    @classmethod
    def validate_source_type(cls, v: str) -> str:
        if v not in VALID_SOURCE_TYPES:
            raise ValueError(f"source_type must be one of {sorted(VALID_SOURCE_TYPES)}")
        return v


class QuickComputeRequest(BaseModel):
    sources: list[QuickComputeSource] = Field(..., min_length=1)
    metric_type: str = "frequency_distribution"
    config: dict = {}
    grouping_column_id: int | None = None
    grouping_column_id_2: int | None = None
    grouping_mode: str | None = None
    exclude_values: list[str] | None = None
    decompose: bool = False

    @field_validator("metric_type")
    @classmethod
    def validate_metric_type(cls, v: str) -> str:
        if v not in VALID_METRIC_TYPES:
            raise ValueError(f"metric_type must be one of {sorted(VALID_METRIC_TYPES)}")
        return v

    @field_validator("grouping_mode")
    @classmethod
    def validate_grouping_mode(cls, v: str | None) -> str | None:
        return _check_grouping_mode(v)

    @field_validator("grouping_column_id_2")
    @classmethod
    def validate_composite(cls, v: int | None, info) -> int | None:
        return _check_composite_grouping(v, info)

    @model_validator(mode="after")
    def default_grouping_mode(self):
        # Mirror MetricDefinitionCreate: a grouping column set without an
        # explicit mode is normalized to 'column' so persisted metrics are
        # self-describing.
        if self.grouping_mode is None and self.grouping_column_id is not None:
            self.grouping_mode = "column"
        return self


class QuickComputeResponse(BaseModel):
    metrics: list[MetricDefinitionResponse]
    computed_count: int
    reused_count: int
    #: #2036 — a variable or grouping a chart drawn READ is in the participant table, which
    #: is marked out of date (`participant_table_freshness`). True is a claim; False is none.
    participant_table_out_of_date: bool = False


# ═══════════════════════════════════════════════════════════════════════════════
# Analysis columns schemas
# ═══════════════════════════════════════════════════════════════════════════════


class AnalysisColumnItem(BaseModel):
    id: int
    dataset_id: int
    dataset_name: str
    column_code: str | None = None
    column_name: str | None = None
    column_text: str
    column_type: str
    scale_labels: list[str] | None = None
    equivalence_group_id: int | None = None
    domain_ids: list[int] = []
    #: #795 — a COMPUTED column whose dependency changed and has not been
    #: recomputed, so every surface reading it is drawing its earlier values.
    #: Always False for imported and manual columns, which cannot go stale.
    #:
    #: ⚠️ On THIS payload rather than derived per consumer because the canvas
    #: chart embed is the surface that needs it and it has only column ids: it
    #: computes ad-hoc through `quickCompute`, so unlike a saved chart it has no
    #: `MetricDefinition.stale` to read. Neither project-wide column payload
    #: carried a staleness flag before this (`ProjectColumnInfo` still does not),
    #: which is why the embed's indicator sat unwired for its whole life.
    stale: bool = False
    #: #1615 — while blind, this item is computed from a participant rating score
    #: (`services/rating_withholding.py`), so its numbers are left out. Never WHO rated.
    withheld_while_blind: bool = False


class AnalysisDatasetGroup(BaseModel):
    id: int
    name: str
    columns: list[AnalysisColumnItem]
    # #1357 LIVE-07: at least one record is linked to a participant. Only such a dataset's
    # variables can group participants (the Qualitative page's comparison and bar chart offer
    # nothing else); a dataset of students or teachers kept unlinked groups nobody.
    participant_linked: bool


class AnalysisDomainItem(BaseModel):
    id: int
    name: str
    member_count: int
    datasets: list[str]
    #: #1615 — while blind, this item is computed from a participant rating score
    #: (`services/rating_withholding.py`), so its numbers are left out. Never WHO rated.
    withheld_while_blind: bool = False


class AnalysisDemographicItem(BaseModel):
    id: int
    column_name: str | None = None
    column_text: str
    dataset_id: int
    dataset_name: str
    subtype: str | None = None
    #: #1615 — while blind, this item is computed from a participant rating score
    #: (`services/rating_withholding.py`), so its numbers are left out. Never WHO rated.
    withheld_while_blind: bool = False


class AnalysisColumnsResponse(BaseModel):
    datasets: list[AnalysisDatasetGroup]
    domains: list[AnalysisDomainItem]
    demographics: list[AnalysisDemographicItem]
    #: The participant table's dataset id, or None where the project has none (row 62, 3b). Its
    #: variables answer for a PERSON, so they can group the records of any dataset linked to
    #: participants (`services/people_grouping.py`); every other variable groups its own records.
    people_dataset_id: int | None


# ═══════════════════════════════════════════════════════════════════════════════
# Cross-tabulation schemas
# ═══════════════════════════════════════════════════════════════════════════════


class CrossTabRequest(BaseModel):
    row_column_id: int
    col_column_id: int
    include_chi_square: bool = True


class CrossTabCell(BaseModel):
    count: int
    row_pct: float
    col_pct: float
    total_pct: float


class ChiSquareResult(BaseModel):
    statistic: float | None = None
    p_value: float | None = None
    df: int
    # #689: a table with a single effective row or column cannot express
    # association at all; V was reported as a measured 0.
    cramers_v: float | None = None
    undefined_reason: str | None = None
    # #591: displayed levels the test could not use — a declared level nobody
    # chose is a legitimate row of the TABLE and an illegitimate row of the
    # STATISTIC (scipy raises on the all-zero row it produces). The table and
    # the test now differ in dimension on purpose, so the payload states it
    # instead of leaving the researcher to reverse-engineer df.
    omitted_levels: int = 0
    # #709: chi-square is a large-sample approximation, and nothing said so.
    # The figures ride alongside the verdict because a threshold with no number
    # behind it is a warning people learn to dismiss. Computed on the same
    # observed submatrix as the statistic (#591) — a structurally-empty level is
    # not a sparse cell.
    low_expected_warning: bool = False
    cells_below_5: int = 0
    cell_count: int = 0
    min_expected: float | None = None
    # 2x2 only — scipy implements Fisher's exact for that shape alone, and an
    # r x c version is a different computation, not a wider call to the same one.
    fisher_exact_p: float | None = None


class CrossTabResponse(BaseModel):
    row_values: list[str]
    col_values: list[str]
    matrix: list[list[CrossTabCell]]  # matrix[row_idx][col_idx]
    row_totals: list[int]
    col_totals: list[int]
    n_shared: int
    row_column_label: str
    col_column_label: str
    chi_square: ChiSquareResult | None = None
    #: #1615 — how many of the variables asked for were left out because the viewer
    #: is blind and each is a participant rating score (or computed from one).
    withheld_rating_variables: int = 0
    #: #2036 — either axis is in the participant table, which is marked out of date.
    participant_table_out_of_date: bool = False


# ═══════════════════════════════════════════════════════════════════════════════
# Row score schemas
# ═══════════════════════════════════════════════════════════════════════════════


class MatrixColumnInfo(BaseModel):
    metric_id: int
    label: str
    metric_type: str
    # #1229: the matrix serves STORED per-record scores and recomputes nothing
    # (DEC-C), so a metric marked out of date is served as it was. Required, not
    # defaulted: a default of False would be a freshness claim nobody made.
    stale: bool


class MatrixRowItem(BaseModel):
    dataset_row_id: int
    row_identifier: str | None = None
    dataset_name: str | None = None
    scores: dict[str, float | None]  # metric_id (as string) -> score


class RowMatrixResponse(BaseModel):
    columns: list[MatrixColumnInfo]
    rows: list[MatrixRowItem]
    #: #1615 — how many of the variables asked for were left out because the viewer
    #: is blind and each is a participant rating score (or computed from one).
    withheld_rating_variables: int = 0
