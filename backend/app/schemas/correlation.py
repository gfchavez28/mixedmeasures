"""Pydantic schemas for correlation endpoints."""

from pydantic import BaseModel, Field

from ..services.multiplicity import DEFAULT_LIST_CORRECTION, LIST_CORRECTIONS

#: Checked at the door, so an unknown word is a 422 and never a silent "no correction".
LIST_CORRECTION_PATTERN = f"^({'|'.join(LIST_CORRECTIONS)})$"


# ── Request schemas ────────────────────────────────────────────────────────────


class CorrelationMatrixRequest(BaseModel):
    column_ids: list[int] = Field(default_factory=list)
    domain_ids: list[int] = Field(default_factory=list)
    correlation_type: str = Field(default="pearson", pattern="^(pearson|spearman)$")
    #: How the p-values allow for the number of pairs tested (#1859, D413).
    correction: str = Field(default=DEFAULT_LIST_CORRECTION, pattern=LIST_CORRECTION_PATTERN)


class ScatterDataRequest(BaseModel):
    x_id: int
    y_id: int
    id_type: str = Field(default="column", pattern="^(column|domain)$")
    group_column_id: int | None = None


class ScatterMatrixRequest(BaseModel):
    column_ids: list[int] = Field(default_factory=list)
    domain_ids: list[int] = Field(default_factory=list)
    id_type: str = Field(default="column", pattern="^(column|domain)$")
    group_column_id: int | None = None
    max_variables: int = Field(default=10, ge=2, le=20)


# ── Response schemas ───────────────────────────────────────────────────────────


class CorrelationCell(BaseModel):
    # #689: `None`, not `0.0`/`1.0`. A cell reading `r = 0.00 (p = 1.00)` is
    # read as a measured absence of relationship; the truth in these cells is
    # "not computable" — too few shared rows, or a column that does not vary.
    r: float | None = None
    #: The p of this pair's own test. Never corrected, whatever `correction` says.
    p: float | None = None
    #: The p after `correction` over the matrix's family — what a star reads. `None` on
    #: the diagonal and for a pair that was not tested; equal to `p` with no correction.
    p_adjusted: float | None = None
    n: int
    undefined_reason: str | None = None


class CorrelationMatrixResponse(BaseModel):
    labels: list[str]
    full_labels: list[str]
    matrix: list[list[CorrelationCell]]
    #: The stated basis of `p_adjusted` (#1859): the correction applied, and how many pairs
    #: were TESTED — the family. A pair that could not be computed is not in it.
    correction: str
    family_size: int
    #: #1168 R7 — the variable groups whose stored per-record scale scores are
    #: OUT OF DATE (a member's cells moved since they were computed). Read, never
    #: recomputed, here; the client names them beside the recompute action.
    stale_domain_ids: list[int] = []
    #: #1615 — how many of the variables asked for were left out because the viewer
    #: is blind and each is a participant rating score (or computed from one).
    withheld_rating_variables: int = 0
    #: #2036 — a variable it READ is in the participant table, which is marked out of date
    #: (`participant_table_freshness`). True is a claim; False is none.
    participant_table_out_of_date: bool = False


class RegressionResult(BaseModel):
    # #689: all-zeros drew a flat line through the origin and reported
    # `r = 0.00` — a fitted model where nothing was fitted.
    slope: float | None = None
    intercept: float | None = None
    r_squared: float | None = None
    r: float | None = None
    p: float | None = None
    undefined_reason: str | None = None


class ScatterDataResponse(BaseModel):
    x_label: str
    y_label: str
    x: list[float]
    y: list[float]
    record_ids: list[int]
    groups: list[str] | None = None
    n: int
    regression: RegressionResult
    group_regressions: dict[str, RegressionResult] | None = None
    #: #1168 R7 — the variable groups whose stored per-record scale scores are
    #: OUT OF DATE (a member's cells moved since they were computed). Read, never
    #: recomputed, here; the client names them beside the recompute action.
    stale_domain_ids: list[int] = []
    #: #1615 — how many of the variables asked for were left out because the viewer
    #: is blind and each is a participant rating score (or computed from one).
    withheld_rating_variables: int = 0
    #: #2036 — an axis or the colour READ is in the participant table, marked out of date.
    participant_table_out_of_date: bool = False


class ScatterPair(BaseModel):
    x_index: int
    y_index: int
    x_label: str
    y_label: str
    x: list[float]
    y: list[float]
    record_ids: list[int]
    groups: list[str] | None = None
    n: int
    regression: RegressionResult


class ScatterMatrixResponse(BaseModel):
    labels: list[str]
    full_labels: list[str]
    pairs: list[ScatterPair]
    truncated: bool = False
    #: #1168 R7 — the variable groups whose stored per-record scale scores are
    #: OUT OF DATE (a member's cells moved since they were computed). Read, never
    #: recomputed, here; the client names them beside the recompute action.
    stale_domain_ids: list[int] = []
    #: #1615 — how many of the variables asked for were left out because the viewer
    #: is blind and each is a participant rating score (or computed from one).
    withheld_rating_variables: int = 0
    #: #2036 — a variable drawn or the colour is in the participant table, marked out of date.
    participant_table_out_of_date: bool = False
