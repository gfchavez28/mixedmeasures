"""Pydantic schemas for group comparison endpoints."""

from pydantic import BaseModel, Field

from .common import RecordsLeftOut
from ..services.multiplicity import COMPARISON_CORRECTIONS, DEFAULT_LIST_CORRECTION

#: Checked at the door, so an unknown word is a 422 and never a silent "no correction".
COMPARISON_CORRECTION_PATTERN = f"^({'|'.join(COMPARISON_CORRECTIONS)})$"


# ── Request schemas ────────────────────────────────────────────────────────────


class GroupComparisonRequest(BaseModel):
    column_ids: list[int] = Field(default_factory=list)
    domain_ids: list[int] = Field(default_factory=list)
    grouping_column_id: int
    grouping_column_id_2: int | None = None
    test_type: str = Field(default="auto", pattern="^(auto|t_test|anova)$")
    include_effect_size_ci: bool = True
    exclude_groups: list[str] = Field(default_factory=list)
    nonparametric: bool = False
    #: How the p-values allow for the number of variables tested (#1859, D413).
    correction: str = Field(default=DEFAULT_LIST_CORRECTION, pattern=COMPARISON_CORRECTION_PATTERN)
    #: #525b — OPT-IN, unlike every other diagnostic in this payload. The box
    #: summary and the normality check are ~10 numbers per group; a QQ plot is
    #: O(n) points, so it is built only for the panel that draws it.
    include_qq: bool = False


# ── Response schemas ───────────────────────────────────────────────────────────


class BoxSummary(BaseModel):
    """The five-number summary behind a box plot (#522b).

    ⚠️ `quartile_method` and `whisker_rule` ride the payload deliberately — the
    stated-basis family. Several quartile definitions exist and they disagree on
    small samples, so a box plot is only interpretable if the reader is told
    which one drew it. The client DISPLAYS these; it must never assume them.
    """

    min: float | None = None
    q1: float | None = None
    median: float | None = None
    q3: float | None = None
    max: float | None = None
    #: Tukey whiskers — the most extreme observation still within 1.5 x IQR.
    whisker_low: float | None = None
    whisker_high: float | None = None
    #: Points beyond the fences, capped; `outliers_omitted` counts the rest so a
    #: pathological group reports honestly instead of silently truncating.
    outliers: list[float] = []
    outliers_omitted: int = 0
    quartile_method: str
    whisker_rule: str


class AssumptionCheck(BaseModel):
    """A normality or equal-variance check (#525).

    ⚠️ `statistic`/`p` are `None` WITH a reason rather than absent — the #566/#689
    convention: a blank cell is indistinguishable from a broken tool. `center` is
    present on Levene only, and is STATED because centring on the mean gives a
    different number from the same data (median = Brown–Forsythe).
    """

    test: str
    statistic: float | None = None
    p: float | None = None
    center: str | None = None
    undefined_reason: str | None = None
    #: #525b — Levene only. Groups that are in the COMPARISON but not in the
    #: test, named rather than absorbed: empty ones, and (#1329, D51) ones with
    #: a single value — which since 1.5.9 are left OUT of the test like every
    #: other test of the row (they contributed a structural-zero deviation that
    #: read as perfect homogeneity).
    excluded_groups: list[str] = []
    singleton_groups: list[str] = []


class QQPoint(BaseModel):
    """One plotted pair. `theoretical` is the normal quantile at this position."""

    theoretical: float
    sample: float


class QQSummary(BaseModel):
    """The normal QQ diagnostic for a comparison row (#525b).

    ⚠️ `plotting_position` and `reference_line` ride the payload — the
    stated-basis family. R's `ppoints()` switches convention at n > 10 (Blom
    below, Hazen above), so "which position" is sample-size-dependent in the
    reference implementation itself and cannot be assumed by a reader.
    """

    #: Thinned to `MAX_QQ_POINTS` by evenly-spaced order statistics, ALWAYS
    #: keeping both extremes — the tails are what the reader is judging.
    points: list[QQPoint] = []
    #: Points not drawn, so a truncation is never silent (`outliers_omitted`).
    points_omitted: int = 0
    #: Residuals behind the plot — NOT `len(points)`, which is post-thinning.
    n: int = 0
    #: Probability-plot correlation: how straight the line is. Computed on ALL
    #: the residuals, never the thinned set — it describes the data, not the
    #: drawing. This is the accessible equivalent of the picture.
    ppcc: float | None = None
    #: R's `qqline()` — through the first and third quartile pairs.
    line_slope: float | None = None
    line_intercept: float | None = None
    #: #1549 (b): the groups of one the plot LEFT OUT, by name — the parametric tests'
    #: rule (`split_testable`), so the plot diagnoses the model they fit. Was a count
    #: of groups of one kept in, whose residual is exactly 0 by construction.
    singleton_groups: list[str] = []
    plotting_position: str
    reference_line: str
    undefined_reason: str | None = None


class GroupStat(BaseModel):
    group: str
    n: int
    # #689: `None`, not `0.0`, when the group is empty — a mean of zero with a
    # zero-width CI is a measurement claim about people who are not there.
    # `median` was ALREADY nullable in the same object, which is how the
    # inconsistency stayed invisible.
    mean: float | None = None
    sd: float | None = None
    median: float | None = None
    ci_lower: float | None = None
    ci_upper: float | None = None
    #: Why the values above are absent. One of `services/undefined_stats.py`'s
    #: reasons; `None` when they are present.
    undefined_reason: str | None = None
    #: #522b — absent for an empty group, exactly like `mean`/`median` above.
    box: BoxSummary | None = None
    #: #525 — Shapiro-Wilk for THIS group.
    normality: AssumptionCheck | None = None


class TestResult(BaseModel):
    test_type: str
    statistic: float
    #: Absent for Mann–Whitney's U, which has none (#1735).
    df: float | None = None
    df2: float | None = None
    #: The p of this variable's own test. Never corrected, whatever `correction` says.
    p: float
    #: The p after `correction` over the comparison's family: what a star reads (#1859).
    #: Equal to `p` with no correction, and for a family of one.
    p_adjusted: float
    effect_size: float
    effect_size_type: str
    #: #1782 (F-10) — how the effect size was computed where its type alone does not say:
    #: `pooled_sd` for every `cohens_d` (`comparisons.EFFECT_SIZE_BASIS_*`). `None` for a
    #: type with one definition. The seventeenth stated-basis member.
    effect_size_basis: str | None = None
    effect_size_label: str | None = None
    omega_squared: float | None = None
    # Classified from omega_squared, not from effect_size — a display that shows
    # omega must not borrow eta's word for it (#742).
    omega_squared_label: str | None = None
    post_hoc: dict | None = None
    effect_size_ci_lower: float | None = None
    effect_size_ci_upper: float | None = None
    #: #1326 STAT-12 (D58) — how THIS p was computed, when the method is chosen
    #: by the data: Mann–Whitney's `exact` or `normal_approximation`
    #: (`comparisons.P_METHOD_*` ↔ `lib/p-method.ts`). `None` for a test whose
    #: p has one method. The fifteenth stated-basis member.
    p_method: str | None = None


class ComparisonRow(BaseModel):
    label: str
    full_label: str
    source_id: int
    source_type: str
    group_stats: list[GroupStat]
    test: TestResult | None = None
    #: #566 — why no test was run. A bare `None` test rendered blank delta/p/d
    #: cells that a researcher could not tell from a broken tool; this names the
    #: refusal. `None` when a test IS present.
    test_omitted_reason: str | None = None
    #: #1329 (D51) — groups this row SHOWS that every test of it leaves out:
    #: they hold values, but fewer than the test needs (one value, for a
    #: variance-based test). Decided by `testable_groups.split_testable`, the
    #: function the tests themselves ask. Always present; `[]` when none.
    untested_groups: list[str] = []
    #: #525 — Levene across the row's groups; a property of the comparison.
    variance_homogeneity: AssumptionCheck | None = None
    #: #525b — the QQ diagnostic, per ROW because normality is a property of the
    #: model's residuals. `None` unless the request asked for it.
    qq: QQSummary | None = None


class GroupComparisonResponse(BaseModel):
    groups: list[str]
    #: The grouping's name; two groupings at once as the pair, "School × Teacher_ID" (#2041).
    group_column_label: str
    rows: list[ComparisonRow]
    #: The stated basis of `p_adjusted` (#1859): the correction applied, and how many
    #: variables were TESTED, which is the family. A row whose test did not run is not in it.
    correction: str
    family_size: int
    #: Why `rows` is empty — one of `services/undefined_stats.py`'s
    #: `UNAVAILABLE_REASONS`; `None` when rows were produced.
    #:
    #: 🔴 **The client used to invent this.** It printed *"The selected
    #: demographic may have fewer than 2 groups"* for every empty result, which
    #: is right for one of four causes and actively misleading for the rest — a
    #: 5-group variable whose scale scores had never been computed (#823c) and a
    #: 3-group variable in another dataset (#827) both got it. The server knows
    #: which cause applies at each early return; the client renders the sentence
    #: and never derives one, the same contract as the stated-basis family.
    unavailable_reason: str | None = None
    #: #1168 R7 — the variable groups whose stored per-record scale scores are
    #: OUT OF DATE (a member's cells moved since they were computed). Read, never
    #: recomputed, here; the client names them beside the recompute action.
    stale_domain_ids: list[int] = []
    #: Row 62 (3a) — ``None`` unless a grouping variable is read through participants.
    left_out: RecordsLeftOut | None = None
    #: #1615 — how many of the variables asked for were left out because the viewer
    #: is blind and each is a participant rating score (or computed from one).
    withheld_rating_variables: int = 0
    #: #2036 — a variable or grouping it READ is in the participant table, which is marked
    #: out of date (`participant_table_freshness`). True is a claim; False is none.
    participant_table_out_of_date: bool = False


class ComparableGroup(BaseModel):
    name: str
    records: int


class ComparableDataset(BaseModel):
    """One dataset's scores, and the groups a variable would put its records in."""
    dataset_id: int
    score_ids: list[int]
    #: `services/comparable_scores.py::REASONS`, or None when its scores can be compared.
    reason: str | None = None
    #: The first few, in order; `group_count` says how many there are.
    groups: list[ComparableGroup] = []
    group_count: int = 0
    #: The groups of one record, where they leave fewer than two a t-test can use.
    single: list[str] = []


class ComparableDatasetsResponse(BaseModel):
    #: The grouping variable is hidden from a blind viewer, and nothing was counted.
    withheld: bool = False
    datasets: list[ComparableDataset] = []
