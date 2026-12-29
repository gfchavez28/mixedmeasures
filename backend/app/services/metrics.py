"""Metrics computation service: resolvers, computers, and orchestration.

Concurrent compute for the same metric is NOT supported. The caller must
ensure that only one compute_metric() call runs at a time per metric_definition.
"""

import json
import logging
import math
import statistics
from collections import Counter, defaultdict
from dataclasses import dataclass, field
from datetime import datetime, timezone
from typing import Any

logger = logging.getLogger(__name__)

from pydantic import BaseModel, field_validator
from sqlalchemy import exists, func, or_
from sqlalchemy.orm import Session

from ..models.dataset import (
    ColumnType, Dataset, DatasetColumn, DatasetValue, SHARED_GROUPING_TYPES,
)
from ..models.analysis_domain import AnalysisDomain, AnalysisDomainMember
from ..models.metric import MetricDefinition, ComputedResult
from ..models.row_score import RowScore
# #381: recognized N/A strings (e.g. "N/A", "Don't know") are preserved as
# value_text but mean "missing" — exclude them from value_text-keyed computes
# (frequency, proportion) so they match the Data Quality tab's missing handling.
from .metric_cleanup import emptied_metric_ids
from .missing_values import column_missing_rules, is_missing
# #384: shared grouping-value loader (excludes recognized N/A from group keys).
from .grouping import (
    load_grouping_values_for_columns,
    order_value_labels,
)
from .participant_dataset import MANAGED_KIND_PARTICIPANTS
from .people_grouping import counted_twice, read_people, records_left_out, values_by_record
from .undefined_stats import NO_GROUP_VALUES, PEOPLE_COUNTED_TWICE
# #1332 (D56): the category an answer is counted under.
from .value_labels import answer_label_resolver

# ── Rounding precision constants ─────────────────────────────────────────────
PERCENTAGE_PRECISION = 2   # round(x, 2) for percentage values (e.g. 85.71%)
STATS_PRECISION = 4        # round(x, 4) for proportions, means, and descriptive stats

# ── How a domain aggregate was computed (#693) ───────────────────────────────
# Written into `result_data.aggregation_basis` so every display surface can say
# what the number is, instead of inferring it from the metric type. The value is
# mirrored in `frontend/src/lib/aggregate-basis.ts`; the two are hand-kept in
# step and pinned by a cross-language assertion in `test_aggregate_basis.py`.
#
# ⚠️ A second basis (POMP / z-scored — #693(ii)) MUST take a new value here
# rather than reusing this one. The whole point is that the client displays what
# the server did; a basis that lies is worse than no basis at all.
AGGREGATION_BASIS_UNWEIGHTED_ITEM_MEANS = "unweighted_item_means"

# ── What kind of interval a payload carries (#690/#715, extended by queue #42) ─
# `ci_method` rides the wire and `frontend/src/lib/ci-label.ts` DISPLAYS it —
# never derives it. The values below are the vocabulary; the client mirror is
# enumeration-checked, so a value added here without a label there is a
# TypeScript error rather than a silent fall-through to a bare "95% CI".
#
# ⚠️ A per-category interval is a different CLAIM from a single-proportion one,
# not a different rendering of the same claim, which is why it takes its own
# value. See `compute_frequency_distribution` for the multinomial caveat.
CI_METHOD_T_INTERVAL = "t_interval"
CI_METHOD_WILSON = "wilson"
CI_METHOD_ITEM_LEVEL_T = "item_level_t"
CI_METHOD_WILSON_PER_CATEGORY = "wilson_per_category"

# ── Intervals over a variable group's POOLED answers: the record is the unit ──
# (#1330, 1.5.9, D53/D54). A mean, proportion or frequency over a variable group
# pools every member column's answers into one list (`compute_metric`'s
# non-aggregate domain branch), and each computer used to treat that list as
# independent people — so a record that answered four items counted four times in
# the interval's width (1.6–1.7x too narrow at four items, the review's probe).
# The ESTIMATES stay the pooled ones; only the intervals change, with the records
# as clusters (`record_cluster_variance`, the CR1 variance with G/(G−1)):
#   * the mean: a t interval on G−1 df — identical to the t on record means
#     whenever every record answers every item;
#   * a proportion, and each category of a frequency: a Wilson interval on a
#     Korn–Graubard effective n, n* = p(1−p)/v̂ · (z/t_{G−1})², capped at n
#     (a design effect floored at 1) — Stata's `proportion, citype(wilson)`
#     under `vce(cluster)`. At p = 0 or 1, n* = n.
# Each states its own method, so a client cannot mistake it for the naive kind.
CI_METHOD_RECORD_CLUSTER_T = "record_cluster_t"
CI_METHOD_WILSON_EFFECTIVE_N = "wilson_effective_n"
CI_METHOD_WILSON_PER_CATEGORY_EFFECTIVE_N = "wilson_per_category_effective_n"
#: How many RECORDS a pooled result's values came from (D53: the n reads
#: "N values from M records"). Rides only a pooled result.
RECORD_COUNT_KEY = "record_count"
#: The pooled mean's or proportion's standard error over records, on the
#: estimate's own scale (a proportion's in percentage points). Sent because the
#: naive `sd / √n` a client would derive is exactly the error #1330 removes.
STD_ERROR_KEY = "std_error"

# ── t-distribution critical values (two-tailed 95% CI, α=0.025 each tail) ────
# Precomputed t.ppf(0.975, df) for df 1..200 + ∞ (the ∞ tail is `_Z_975`).
# Avoids scipy dependency; uses linear interpolation for df > 200.
_T_CRIT_975: dict[int, float] = {
    1: 12.7062, 2: 4.3027, 3: 3.1824, 4: 2.7764, 5: 2.5706,
    6: 2.4469, 7: 2.3646, 8: 2.3060, 9: 2.2622, 10: 2.2281,
    11: 2.2010, 12: 2.1788, 13: 2.1604, 14: 2.1448, 15: 2.1314,
    16: 2.1199, 17: 2.1098, 18: 2.1009, 19: 2.0930, 20: 2.0860,
    25: 2.0595, 30: 2.0423, 35: 2.0301, 40: 2.0211, 45: 2.0141,
    50: 2.0086, 60: 2.0003, 70: 1.9944, 80: 1.9901, 90: 1.9867,
    100: 1.9840, 120: 1.9799, 150: 1.9759, 200: 1.9719,
}

_T_CRIT_SORTED_DFS = sorted(_T_CRIT_975.keys())

# The two-tailed 95% normal quantile, EXACT rather than the textbook 1.96 (#768).
#
# ⚠️ The rounding is visible at the precision we display. Measured against R's
# `prop.test(x, n, correct = FALSE)$conf.int`, which is the same uncorrected
# Wilson interval `_ci_wilson` computes: with 1.96 the 0-of-50 case reports an
# upper bound of **7.14** where R reports **7.13**; with the exact quantile every
# case agrees to the displayed 2 decimal places. That case is not exotic — since
# #591 put declared-but-unchosen levels back on the axis, a zero-count category
# is exactly where a proportion interval gets read.
#
# Written as a literal, NOT `scipy.stats.norm.ppf(0.975)`, deliberately: the
# lookup table above exists to keep this module import-free on a hot path, and a
# module-level scipy import would undo that for one number. Provenance, so it can
# be re-derived: `scipy.stats.norm.ppf(0.975)` == `qnorm(0.975)` in R.
#
# Single-sourced — `comparisons.py` imports this rather than keeping its own copy
# (it held a second `1.96`, and two CI computations in one app disagreeing about
# the same constant is the #733 class). A configurable confidence level (B9 /
# queue #42's sibling) replaces this constant in ONE place because of that.
_Z_975 = 1.959963984540054


def _t_critical(df: int) -> float:
    """Return t-critical value for 95% CI (two-tailed) at given degrees of freedom.

    Uses lookup table with linear interpolation. For df > 200, returns the
    normal quantile `_Z_975` — which also brings this tail into agreement with
    the R export's own `qt(0.975, n-1)` at large n (#768).
    """
    if df <= 0:
        return float('inf')
    if df in _T_CRIT_975:
        return _T_CRIT_975[df]
    if df > 200:
        return _Z_975
    # Interpolate between two surrounding tabulated values
    lo = 1
    hi = 200
    for d in _T_CRIT_SORTED_DFS:
        if d <= df:
            lo = d
        if d >= df:
            hi = d
            break
    if lo == hi:
        return _T_CRIT_975[lo]
    frac = (df - lo) / (hi - lo)
    return _T_CRIT_975[lo] + frac * (_T_CRIT_975[hi] - _T_CRIT_975[lo])


def _ci_mean(
    mean_val: float, std_dev: float, n: int, *, method: str = CI_METHOD_T_INTERVAL
) -> dict | None:
    """Compute 95% CI for a mean using t-distribution. Returns None if n < 3.

    ``method`` names what the interval is OVER, because that is not always
    respondents. The domain aggregate treats its *k* column-level scalars as the
    sample, so its interval is driven by between-ITEM variance, not sampling error
    — it widens and narrows with the number of items rather than the number of
    respondents (#690). Callers pass the honest label; the default is the
    respondent-level case every other caller is.

    ⚠️ Do NOT go back to letting the caller stamp the label after the fact. That is
    exactly what broke: `compute_domain_aggregate` seeded its dict with the honest
    ``item_level_t`` and then REPLACED the whole dict with this function's return
    value, so the honest label survived only when ``k < 3`` — i.e. only when there
    was no interval to label at all.
    """
    if n < 3 or std_dev is None:
        return None
    se = std_dev / math.sqrt(n)
    t_crit = _t_critical(n - 1)
    margin = t_crit * se
    return {
        "ci_lower": round(mean_val - margin, STATS_PRECISION),
        "ci_upper": round(mean_val + margin, STATS_PRECISION),
        "ci_level": 0.95,
        "ci_method": method,
    }


def _ci_wilson(proportion: float, n: int) -> dict | None:
    """Compute 95% CI for a proportion using Wilson score interval.

    Returns bounds on the percentage scale (0-100). Returns None if n < 2.
    """
    if n < 2 or proportion is None:
        return None
    return _wilson_bounds(proportion, n, CI_METHOD_WILSON)


def _wilson_bounds(proportion: float, n: float, method: str) -> dict:
    """The Wilson score interval at sample size ``n`` — which may be an EFFECTIVE,
    fractional n (#1330, D54). Callers decide when there is an interval at all."""
    z = _Z_975
    p = proportion  # 0-1 scale
    z2 = z * z
    denom = 1 + z2 / n
    centre = (p + z2 / (2 * n)) / denom
    # Guard against negative radicand from floating point
    radicand = p * (1 - p) / n + z2 / (4 * n * n)
    if radicand < 0:
        radicand = 0.0
    margin = z * math.sqrt(radicand) / denom
    ci_lower = max(0.0, centre - margin) * 100
    ci_upper = min(1.0, centre + margin) * 100
    return {
        "ci_lower": round(ci_lower, PERCENTAGE_PRECISION),
        "ci_upper": round(ci_upper, PERCENTAGE_PRECISION),
        "ci_level": 0.95,
        "ci_method": method,
    }


def record_cluster_variance(
    totals: dict[int, float], sizes: dict[int, int],
) -> float | None:
    """The CR1 variance of a POOLED mean whose clusters are records (#1330, D53/D54).

    The ONE variance the three pooled computers use. ``sizes`` maps every record
    that contributed a value to how many it contributed (m_g); ``totals`` maps a
    record to the sum of its values (t_g) — absent means 0, which is how a
    category's indicator is passed. With n = Σm_g, ŷ = Σt_g / n and G records:

        v̂ = G/(G−1) · Σ_g (t_g − ŷ·m_g)² / n²

    (Stata's small-sample factor (N−1)/(N−K) is 1 for a mean.) With every m_g
    equal it is the variance of the record means over G, so the t interval on
    it equals the t on record means; with unequal m_g it is the response-weighted
    pooled mean's, the survey ratio estimator. None below two records.
    """
    G = len(sizes)
    n = sum(sizes.values())
    if G < 2 or n == 0:
        return None
    est = math.fsum(totals.values()) / n
    spread = math.fsum((totals.get(g, 0.0) - est * m) ** 2 for g, m in sizes.items())
    return G / (G - 1) * spread / (n * n)


def _ci_mean_by_record(mean_val: float, variance: float | None, records: int) -> dict | None:
    """A pooled mean's interval over records: t on G−1 df (#1330, D53).

    The same floor as ``_ci_mean``'s (an interval needs three), counted in
    RECORDS — the unit the interval is over."""
    if variance is None or records < 3:
        return None
    margin = _t_critical(records - 1) * math.sqrt(variance)
    return {
        "ci_lower": round(mean_val - margin, STATS_PRECISION),
        "ci_upper": round(mean_val + margin, STATS_PRECISION),
        "ci_level": 0.95,
        "ci_method": CI_METHOD_RECORD_CLUSTER_T,
    }


def effective_n(proportion: float, n: int, variance: float | None, records: int) -> float:
    """A proportion's Korn–Graubard effective sample size over records (#1330, D54).

    n* = p(1−p)/v̂ · (z/t_{G−1})², capped at n — a design effect floored at 1, the
    cap NCHS applies — and n itself at p = 0 or 1, or when the records' answers
    carry no spread at all (v̂ = 0). Stata's ``proportion, citype(wilson)`` under
    ``vce(cluster)``; the R script emits the same formula.
    """
    if proportion <= 0 or proportion >= 1 or variance is None or variance <= 0:
        return float(n)
    df_factor = (_Z_975 / _t_critical(records - 1)) ** 2
    return min(float(n), proportion * (1 - proportion) / variance * df_factor)


def _ci_wilson_by_record(
    proportion: float, n: int, variance: float | None, records: int, *, method: str,
) -> dict | None:
    """A Wilson interval on the effective n — none below two values or two records."""
    if n < 2 or records < 2:
        return None
    return _wilson_bounds(proportion, effective_n(proportion, n, variance, records), method)


def _record_tallies(rows, value) -> tuple[dict[int, float], dict[int, int]]:
    """``(totals, sizes)`` for ``record_cluster_variance``: each row's ``value(row)``
    summed per record, and how many rows each record contributed."""
    totals: dict[int, float] = {}
    sizes: dict[int, int] = {}
    for r in rows:
        totals[r.row_id] = totals.get(r.row_id, 0.0) + value(r)
        sizes[r.row_id] = sizes.get(r.row_id, 0) + 1
    return totals, sizes


# ═══════════════════════════════════════════════════════════════════════════════
# Helpers
# ═══════════════════════════════════════════════════════════════════════════════


@dataclass
class ResolvedRow:
    row_id: int
    value_numeric: float | None
    value_text: str | None
    excluded: bool = False
    # #592 slab 2: pre-marked by the RESOLVERS (the only place col_id is in
    # hand — the domain path pools rows and discards it, C2), column-aware via
    # services/missing_values. The computers TRUST this mark and carry no
    # missing logic of their own (§I.7 — one owner, or surfaces disagree).
    # Distinct from `excluded` (metric-level exclude_values) on purpose so
    # exports can tell "researcher excluded" from "missing".
    missing: bool = False


class GroupedRows(dict):
    """A metric's rows by group (a variable group's: by variable, then by group), and what the
    grouping left out. A plain dict to every reader that asks only for the rows."""

    #: `people_grouping.records_left_out`'s answer, when the groups are read through participants.
    left_out: dict | None = None
    #: Why this metric is not split into groups at all (`PEOPLE_COUNTED_TWICE`). Its rows then sit
    #: in no group, so a reader of the records themselves still has them.
    refused: str | None = None


def _parse_json(text: str | None) -> Any:
    """Safely parse a JSON text field, returning None on failure."""
    if not text:
        return None
    try:
        return json.loads(text)
    except (json.JSONDecodeError, TypeError) as exc:
        logger.warning("Failed to parse JSON field: %s — %s", text[:100], exc)
        return None


def _parse_exclude_values(metric_def: MetricDefinition) -> set[str]:
    """Parse exclude_values JSON into a lowercase set."""
    raw = _parse_json(metric_def.exclude_values)
    if not raw or not isinstance(raw, list):
        return set()
    return {str(v).lower() for v in raw}


COMPOSITE_SEPARATOR = " · "


def _build_composite_group_value(val1: str | None, val2: str | None) -> str | None:
    """Build composite group value from two dimension values.
    Uses COMPOSITE_SEPARATOR (' · ') between values, e.g. 'Male · Board Member'.
    Returns None if either dimension is None, excluding that record from
    composite groups (listwise deletion)."""
    if val1 is None or val2 is None:
        return None
    return f"{val1}{COMPOSITE_SEPARATOR}{val2}"


def _compare(value: float, operator: str, threshold: float) -> bool:
    """Evaluate a numeric comparison."""
    if operator == ">":
        return value > threshold
    elif operator == ">=":
        return value >= threshold
    elif operator == "<":
        return value < threshold
    elif operator == "<=":
        return value <= threshold
    elif operator in ("==", "="):
        return value == threshold
    return False


# ═══════════════════════════════════════════════════════════════════════════════
# Config validation (internal Pydantic models)
# ═══════════════════════════════════════════════════════════════════════════════

VALID_OPERATORS = {">", ">=", "<", "<=", "==", "="}
VALID_CHILD_METRIC_TYPES = {"proportion", "mean"}
VALID_AGGREGATIONS = {"mean"}


class _ProportionConfig(BaseModel):
    mode: str  # "values" or "numeric"
    threshold_values: list[str] | None = None
    operator: str | None = None
    threshold_numeric: float | None = None

    @field_validator("mode")
    @classmethod
    def validate_mode(cls, v: str) -> str:
        if v not in ("values", "numeric"):
            raise ValueError("mode must be 'values' or 'numeric'")
        return v


class _DomainAggregateConfig(BaseModel):
    child_metric_type: str
    child_config: dict
    aggregation: str = "mean"

    @field_validator("child_metric_type")
    @classmethod
    def validate_child_type(cls, v: str) -> str:
        if v not in VALID_CHILD_METRIC_TYPES:
            raise ValueError(f"child_metric_type must be one of {sorted(VALID_CHILD_METRIC_TYPES)}")
        return v

    @field_validator("aggregation")
    @classmethod
    def validate_aggregation(cls, v: str) -> str:
        if v not in VALID_AGGREGATIONS:
            raise ValueError(f"aggregation must be one of {sorted(VALID_AGGREGATIONS)}")
        return v


def validate_metric_config(metric_type: str, config: dict) -> list[str]:
    """Validate metric config, returning a list of error strings (empty = valid)."""
    errors: list[str] = []

    if metric_type == "frequency_distribution":
        # No config fields required
        pass

    elif metric_type == "proportion":
        try:
            pc = _ProportionConfig(**config)
        except (TypeError, ValueError) as e:
            return [str(e)]

        if pc.mode == "values":
            if not pc.threshold_values or len(pc.threshold_values) == 0:
                errors.append("Select at least one response to count")
        elif pc.mode == "numeric":
            if pc.operator is None:
                errors.append("operator is required for mode='numeric'")
            elif pc.operator not in VALID_OPERATORS:
                errors.append(f"operator must be one of {sorted(VALID_OPERATORS)}")
            if pc.threshold_numeric is None:
                errors.append("threshold_numeric is required for mode='numeric'")

    elif metric_type == "mean":
        # No config fields required
        pass

    elif metric_type == "domain_aggregate":
        try:
            da = _DomainAggregateConfig(**config)
        except (TypeError, ValueError) as e:
            return [str(e)]

        # Recursively validate child config
        child_errors = validate_metric_config(da.child_metric_type, da.child_config)
        for err in child_errors:
            errors.append(f"child_config: {err}")

    else:
        errors.append(f"Unknown metric_type: {metric_type}")

    return errors


# ═══════════════════════════════════════════════════════════════════════════════
# Source existence check
# ═══════════════════════════════════════════════════════════════════════════════


def _normalize_metric_key(
    metric_type: str,
    input_source_type: str,
    input_source_id: int,
    grouping_column_id: int | None,
    exclude_values: list[str] | None,
    config: dict,
    grouping_mode: str | None = None,
    grouping_column_id_2: int | None = None,
) -> tuple:
    """Produce a canonical tuple for metric identity comparison."""
    norm_config = json.dumps(config, sort_keys=True) if config else "{}"
    norm_exclude = tuple(sorted(str(v).lower() for v in (exclude_values or [])))
    return (
        metric_type,
        input_source_type,
        input_source_id,
        grouping_column_id,
        norm_exclude,
        norm_config,
        grouping_mode or "column",
        grouping_column_id_2,
    )


def find_or_create_metric(
    db: Session,
    project_id: int,
    source_type: str,
    source_id: int,
    metric_type: str,
    config: dict,
    grouping_column_id: int | None = None,
    grouping_column_id_2: int | None = None,
    exclude_values: list[str] | None = None,
    grouping_mode: str | None = None,
) -> tuple[MetricDefinition, bool]:
    """Find an existing MetricDefinition or create a new one.

    Returns (metric, is_new).
    """
    now = datetime.now(timezone.utc).replace(tzinfo=None)
    target_key = _normalize_metric_key(
        metric_type, source_type, source_id,
        grouping_column_id, exclude_values, config,
        grouping_mode, grouping_column_id_2,
    )

    # Query candidates by indexed columns
    candidates = (
        db.query(MetricDefinition)
        .filter(
            MetricDefinition.project_id == project_id,
            MetricDefinition.metric_type == metric_type,
            MetricDefinition.input_source_type == source_type,
            MetricDefinition.input_source_id == source_id,
        )
        .all()
    )

    for candidate in candidates:
        cand_config = _parse_json(candidate.config) or {}
        cand_exclude = _parse_json(candidate.exclude_values) or []
        cand_key = _normalize_metric_key(
            candidate.metric_type,
            candidate.input_source_type,
            candidate.input_source_id,
            candidate.grouping_column_id,
            cand_exclude,
            cand_config,
            candidate.grouping_mode,
            candidate.grouping_column_id_2,
        )
        if cand_key == target_key:
            candidate.last_accessed_at = now
            return candidate, False

    # Not found — create
    config_json = json.dumps(config)
    exclude_json = json.dumps(exclude_values) if exclude_values else None

    # Auto-name from source
    name = _auto_name_metric(db, source_type, source_id, metric_type, config)

    # Auto-assign sequence_order
    from sqlalchemy import func as sa_func
    max_order = (
        db.query(sa_func.max(MetricDefinition.sequence_order))
        .filter(MetricDefinition.project_id == project_id)
        .scalar()
    )
    next_order = (max_order or 0) + 1

    metric = MetricDefinition(
        project_id=project_id,
        name=name,
        metric_type=metric_type,
        config=config_json,
        input_source_type=source_type,
        input_source_id=source_id,
        grouping_column_id=grouping_column_id,
        grouping_column_id_2=grouping_column_id_2,
        grouping_mode=grouping_mode,
        exclude_values=exclude_json,
        sequence_order=next_order,
        origin="auto",
        origin_context="quick-compute",
        last_accessed_at=now,
    )
    db.add(metric)
    db.flush()
    return metric, True


def _auto_name_metric(
    db: Session, source_type: str, source_id: int, metric_type: str,
    config: dict | None = None,
) -> str:
    """Generate a name for an auto-created metric.

    ⚠️ **`config` is not decoration — without it a DECOMPOSED domain's metrics
    are indistinguishable from each other and from the domain aggregate
    (#823k, 2026-08-25).**

    `quick_compute` expands a domain into one metric per constituent column when
    `decompose` is on, so a three-item scale legitimately produces four rows: the
    aggregate plus one per item. They differ ONLY in `config`
    (`decompose_column_ids` / `decompose_label`), which this function could not
    see — so all four were named after the domain and read as duplicates.

    🔴 **The filed report called them "duplicate metric definitions … from
    switching chart type" and asked for de-duplication. They are NOT duplicates:
    measured on the real corpus, ids 69-72 are the aggregate plus `fair A3`,
    `helpful A3` and `trust A3`. De-duplicating would have DELETED three real
    computations.** `find_or_create_metric` already keys on `config`, so the
    reuse that report assumed was missing has always worked.
    """
    type_label = {
        "frequency_distribution": "Freq. Dist.",
        "proportion": "Proportion",
        "mean": "Mean",
        "domain_aggregate": "Domain Agg.",
    }.get(metric_type, metric_type)

    # The item a decomposed metric actually computes. APPENDED rather than
    # replacing the domain name: the domain is still what the researcher
    # selected, and the item alone would lose that context.
    decompose_label = (config or {}).get("decompose_label")
    suffix = f" · {decompose_label}" if decompose_label else ""

    if source_type == "dataset_column":
        col = db.query(DatasetColumn).filter(DatasetColumn.id == source_id).first()
        if col:
            source_label = col.column_name or col.column_text or f"Column {source_id}"
            # Truncate to keep name reasonable
            if len(source_label) > 60:
                source_label = source_label[:57] + "..."
            return f"{type_label}: {source_label}{suffix}"
    elif source_type == "dataset_domain":
        domain = db.query(AnalysisDomain).filter(AnalysisDomain.id == source_id).first()
        if domain:
            return f"{type_label}: {domain.name}{suffix}"

    return f"{type_label}: Source {source_id}"


def _check_source_exists(
    db: Session, project_id: int, source_type: str, source_id: int,
) -> str | None:
    """Check that the referenced source exists. Returns error string or None."""
    if source_type == "dataset_column":
        col = (
            db.query(DatasetColumn.id)
            .join(Dataset)
            .filter(
                DatasetColumn.id == source_id,
                Dataset.project_id == project_id,
            )
            .first()
        )
        if not col:
            return f"Dataset column {source_id} not found in project"

    elif source_type == "dataset_domain":
        domain = (
            db.query(AnalysisDomain.id)
            .filter(
                AnalysisDomain.id == source_id,
                AnalysisDomain.project_id == project_id,
            )
            .first()
        )
        if not domain:
            return f"Analysis domain {source_id} not found in project"

    else:
        return f"Unknown input_source_type: {source_type}"

    return None


# ═══════════════════════════════════════════════════════════════════════════════
# Resolvers — load raw data from the database
# ═══════════════════════════════════════════════════════════════════════════════


def _blank_is_no_cell(column) -> bool:
    """In a variable the TOOL fills in, a blank is nobody's answer: most have no cell, and a code
    on a joined turn has an empty one (#2164, `code_variables.ON_A_JOINED_TURN`). Counted, one of
    the two blanks would be a *Missing* answer in a frequency table and the other nothing."""
    return column is not None and column.source == "managed"


def resolve_dataset_column(
    metric_def: MetricDefinition, db: Session,
) -> GroupedRows:
    """Resolve values for a single dataset column, optionally grouped.

    Returns a dict mapping group_value (None for ungrouped) to list of ResolvedRow.
    """
    excludes = _parse_exclude_values(metric_def)
    column_id = metric_def.input_source_id

    # #592: the column's missing declaration (None = the _is_na defaults)
    # #1048: and the defaults its TYPE calls for.
    _col = (
        db.query(
            DatasetColumn.missing_values, DatasetColumn.column_type,
            DatasetColumn.scale_labels, DatasetColumn.scale_values, DatasetColumn.source,
        )
        .filter(DatasetColumn.id == column_id)
        .first()
    )
    missing_rules = column_missing_rules(_col) if _col is not None else None
    # #1332 (D56): an answer is counted under the declared label it matches
    # without case or surrounding space — the rule the import numbered it by.
    as_label = answer_label_resolver(_col) if _col is not None else (lambda t: t)

    # Load all values for this column
    values = (
        db.query(
            DatasetValue.row_id,
            DatasetValue.value_numeric,
            DatasetValue.value_text,
        )
        .filter(DatasetValue.column_id == column_id)
        .all()
    )

    # Build row_id -> row mapping
    rows_by_response: dict[int, ResolvedRow] = {}
    for row_id, val_num, val_text in values:
        if val_text is None and _blank_is_no_cell(_col):
            continue
        excluded = bool(val_text and val_text.strip().lower() in excludes)
        missing = is_missing(val_text, missing_rules)
        rows_by_response[row_id] = ResolvedRow(
            row_id=row_id,
            value_numeric=val_num,
            value_text=val_text if missing else as_label(val_text),
            excluded=excluded,
            missing=missing,
        )

    # If no grouping, return single group
    if metric_def.grouping_column_id is None:
        return GroupedRows({None: list(rows_by_response.values())})

    if not rows_by_response:
        return GroupedRows()

    # #384: a recognized N/A is no answer, so its row is in no group (the None bucket), as a
    # truly-missing value's is.
    groups = _groups_of_metric(
        db, metric_def, [[metric_def.grouping_column_id], [metric_def.grouping_column_id_2]],
        {None: rows_by_response.values()},
    )
    group_map = GroupedRows()
    group_map.left_out = groups.left_out
    for row_id, row in rows_by_response.items():
        group_map.setdefault(groups.of.get(row_id), []).append(row)

    return group_map


@dataclass(frozen=True)
class _MetricGroups:
    """Each record's group; a record in none is absent."""

    of: dict[int, str]
    left_out: dict | None = None
    refused: str | None = None


def _groups_of_metric(
    db: Session,
    metric_def: MetricDefinition,
    candidates: list[list[int | None]],
    rows_of: dict[int | None, Any],
) -> _MetricGroups:
    """Which group each of a metric's records is in — the ONE place, for a variable and a variable
    group alike.

    ``candidates``: for each of the two grouping variables, the variable and (over a variable
    group) its siblings in the other datasets. ``rows_of``: the metric's rows by variable.

    A variable of the participant table answers for a PERSON (`people_grouping`, D410): a record
    of a linked dataset takes its participant's answer, as in a group comparison. Records missing
    either of two grouping variables are in no group.
    """
    anchors = [metric_def.grouping_column_id, metric_def.grouping_column_id_2]
    row_ids = {r.row_id for rows in rows_of.values() for r in rows}
    people = read_people(db, metric_def.project_id, anchors, row_ids)
    answers = [
        values_by_record(db, anchor, row_ids, people, metric_def.project_id)
        if anchor in people.column_ids
        # #593: the shared loader, so one N/A rule holds on every path.
        else load_grouping_values_for_columns(db, columns, list(row_ids))
        for anchor, columns in zip(anchors, candidates) if anchor is not None
    ]
    if len(answers) == 1:
        of = answers[0]
    else:
        of = {
            r: both for r in answers[0]
            if (both := _build_composite_group_value(answers[0][r], answers[1].get(r))) is not None
        }
    if not people.column_ids:
        return _MetricGroups(of)      # every other chart: nobody to count
    # Who is counted: only a record whose answer the chart uses, so the count agrees with its n.
    by_number = _reads_numbers(metric_def)
    used = {r.row_id for rows in rows_of.values() for r in rows if _is_used(r, by_number)}
    if counted_twice({0: used}, of, people):
        return _MetricGroups({}, refused=PEOPLE_COUNTED_TWICE)
    return _MetricGroups(of, left_out=records_left_out(used, of, people, names=[]))


def _reads_numbers(metric_def: MetricDefinition) -> bool:
    """Whether this metric counts an answer by its number (a mean) or by its words."""
    if metric_def.metric_type == "proportion":
        return (_parse_json(metric_def.config) or {}).get("mode", "values") != "values"
    return metric_def.metric_type != "frequency_distribution"


def _is_used(row: ResolvedRow, by_number: bool) -> bool:
    """The computers' own rule for a valid answer (`compute_mean`, `compute_proportion`,
    `compute_frequency_distribution`), held to theirs by a test."""
    value = row.value_numeric if by_number else row.value_text
    return not row.excluded and not row.missing and value is not None


def _domain_member_column_ids(db: Session, domain_id: int) -> list[int]:
    """A variable group's member columns — every member is a column now."""
    return list({
        member_id for (member_id,) in
        db.query(AnalysisDomainMember.member_id)
        .filter(
            AnalysisDomainMember.domain_id == domain_id,
            AnalysisDomainMember.member_type == "column",
        )
        .all()
    })


def _apply_decompose_filter(metric_def, column_ids: list[int]) -> list[int]:
    """Narrow a domain's columns to a decomposed metric's own items, if it has any."""
    config = _parse_json(metric_def.config) or {}
    decompose_col_ids = config.get("decompose_column_ids")
    if not decompose_col_ids:
        return column_ids
    allowed = set(decompose_col_ids)
    return [cid for cid in column_ids if cid in allowed]


def effective_grouping_column_ids(
    db: Session, metric_def: MetricDefinition, _cache: dict | None = None,
) -> set[int]:
    """Every column whose cells decide this metric's GROUPS (#1168 door 8).

    🔴 **For a grouped variable-group metric that is more than the anchor.**
    `resolve_dataset_domain` groups the rows of the group's OTHER datasets by a
    sibling demographic column, matched to the anchor by equivalence group, then
    subtype, then name (`_resolve_grouping_siblings`). The staleness marker knew
    only `grouping_column_id`, so an edit to a sibling's cells moved the groups
    with no marker. This answers through the SAME resolution compute uses — a
    second implementation of the matching would drift from it.

    A dataset-grouped metric (`grouping_mode="dataset"`) is grouped by dataset
    NAMES, not cells, so it has none; the rename door marks it instead.
    """
    if metric_def.grouping_mode == "dataset" or metric_def.grouping_column_id is None:
        return set()
    anchors = {
        cid for cid in (metric_def.grouping_column_id, metric_def.grouping_column_id_2)
        if cid is not None
    }
    if metric_def.input_source_type != "dataset_domain":
        return anchors
    column_ids = _apply_decompose_filter(
        metric_def, _domain_member_column_ids(db, metric_def.input_source_id),
    )
    if not column_ids:
        return anchors
    grouping = set(_resolve_grouping_siblings(
        db, metric_def.grouping_column_id, column_ids, _cache=_cache,
    ))
    if metric_def.grouping_column_id_2 is not None:
        grouping.update(_resolve_grouping_siblings(
            db, metric_def.grouping_column_id_2, column_ids, _cache=_cache,
        ))
    return grouping


def _resolve_grouping_siblings(
    db: Session,
    anchor_column_id: int,
    domain_column_ids: list[int],
    _cache: dict | None = None,
    *,
    types: frozenset[ColumnType] = SHARED_GROUPING_TYPES,
) -> list[int]:
    """Find matching grouping columns across datasets in a domain.

    🔴 **Every type the page offers as shared (`SHARED_GROUPING_TYPES`).** The menu has listed
    nominal variables since #371 and this matched demographic ones only, so a chart of two
    surveys by a shared nominal *School* drew the first survey and dropped the second.

    🔴 **A variable of the participant table has no sibling.** It answers for a person, so it
    reaches every linked dataset already; matched by name, a chart used a survey's own *Role*
    where the comparison used the participant's.

    Given an anchor grouping column and the domain's member column IDs,
    finds sibling columns in other datasets using 3-tier matching:
      1. Same equivalence_group_id (explicitly linked by user)
      2. Same demographic_subtype (e.g., both "role")
      3. Same column_name case-insensitive (e.g., both "Role")

    Each dataset gets at most one match (first tier wins).
    Returns list of all column IDs (anchor + siblings).

    Optional _cache dict avoids repeated DB queries for the same
    anchor + domain combination within a compute_all_for_project batch.
    """
    if _cache is not None:
        cache_key = (anchor_column_id, tuple(sorted(domain_column_ids)))
        if cache_key in _cache:
            return _cache[cache_key]

    # Load anchor column metadata
    anchor = (
        db.query(DatasetColumn)
        .filter(DatasetColumn.id == anchor_column_id)
        .first()
    )
    if not anchor:
        return [anchor_column_id]

    if anchor.dataset.managed_kind == MANAGED_KIND_PARTICIPANTS:
        return [anchor_column_id]

    # Find all dataset IDs that own the domain's columns
    domain_dataset_rows = (
        db.query(DatasetColumn.dataset_id)
        .filter(DatasetColumn.id.in_(domain_column_ids))
        .distinct()
        .all()
    )
    domain_dataset_ids = {row[0] for row in domain_dataset_rows}

    # Remove anchor's own dataset — we already have it
    domain_dataset_ids.discard(anchor.dataset_id)
    if not domain_dataset_ids:
        return [anchor_column_id]

    # The candidates in this domain's other datasets, a demographic before any other type: which
    # of two columns of one name is taken must not be chance, and stays the one it was.
    candidates = sorted(
        db.query(DatasetColumn)
        .filter(
            DatasetColumn.dataset_id.in_(domain_dataset_ids),
            DatasetColumn.column_type.in_(types),
        )
        .all(),
        key=lambda c: (c.column_type != ColumnType.DEMOGRAPHIC, c.id),
    )

    if not candidates:
        return [anchor_column_id]

    # Match: one column per dataset, first tier wins
    matched: dict[int, int] = {}  # dataset_id -> column_id

    # Tier 1: Same equivalence_group_id.
    # Assumes 1:1 column-per-dataset within an equivalence group — enforced
    # at the schema level (a partial unique index in the baseline migration) and validated at the
    # router layer. Under the 1:1 invariant the `not in matched` guard is
    # always true for same-group siblings; it remains as belt-and-suspenders
    # against a hypothetical schema bypass.
    if anchor.equivalence_group_id is not None:
        for col in candidates:
            if col.dataset_id not in matched and col.equivalence_group_id == anchor.equivalence_group_id:
                matched[col.dataset_id] = col.id

    # Tier 2: Same demographic_subtype
    if anchor.demographic_subtype:
        anchor_subtype = anchor.demographic_subtype.lower()
        for col in candidates:
            if col.dataset_id not in matched and col.demographic_subtype and col.demographic_subtype.lower() == anchor_subtype:
                matched[col.dataset_id] = col.id

    # Tier 3: Same column_name case-insensitive
    anchor_name = (anchor.column_name or "").strip().lower()
    if anchor_name:
        for col in candidates:
            if col.dataset_id not in matched and col.column_name and col.column_name.strip().lower() == anchor_name:
                matched[col.dataset_id] = col.id

    result = [anchor_column_id] + list(matched.values())
    if _cache is not None:
        _cache[cache_key] = result
    return result


@dataclass
class DecomposeResult:
    """One sub-source from decomposing a domain into equivalence groups."""
    column_ids: list[int]
    label: str
    domain_id: int


def decompose_domain_sources(
    db: Session, domain_id: int,
) -> list[DecomposeResult]:
    """Decompose a domain into sub-sources grouped by equivalence group.

    Columns sharing the same non-null equivalence_group_id form one group.
    Columns with no equivalence group become individual groups.
    Returns sorted by label.
    """
    members = (
        db.query(AnalysisDomainMember)
        .filter(
            AnalysisDomainMember.domain_id == domain_id,
            AnalysisDomainMember.member_type == "column",
        )
        .all()
    )
    if not members:
        return []

    member_col_ids = [m.member_id for m in members]

    # Load column metadata + dataset name
    col_rows = (
        db.query(
            DatasetColumn.id,
            DatasetColumn.equivalence_group_id,
            DatasetColumn.column_name,
            DatasetColumn.column_text,
            Dataset.name,
        )
        .join(Dataset, DatasetColumn.dataset_id == Dataset.id)
        .filter(DatasetColumn.id.in_(member_col_ids))
        .order_by(Dataset.name, DatasetColumn.id)
        .all()
    )

    # Group by equivalence_group_id
    equiv_groups: dict[int, list] = {}  # equiv_group_id -> [(col_id, col_name, col_text, ds_name)]
    unlinked: list[tuple] = []  # [(col_id, col_name, col_text, ds_name)]

    for col_id, equiv_id, col_name, col_text, ds_name in col_rows:
        entry = (col_id, col_name, col_text, ds_name)
        if equiv_id is not None:
            equiv_groups.setdefault(equiv_id, []).append(entry)
        else:
            unlinked.append(entry)

    results: list[DecomposeResult] = []

    for _equiv_id, entries in equiv_groups.items():
        column_ids = [e[0] for e in entries]
        # Use column_name of first entry (ordered by dataset name), fallback to column_text
        label = entries[0][1] or entries[0][2] or f"Column {entries[0][0]}"
        results.append(DecomposeResult(
            column_ids=column_ids,
            label=label,
            domain_id=domain_id,
        ))

    for col_id, col_name, col_text, ds_name in unlinked:
        label = col_name or col_text or f"Column {col_id}"
        results.append(DecomposeResult(
            column_ids=[col_id],
            label=label,
            domain_id=domain_id,
        ))

    results.sort(key=lambda r: r.label.lower())
    return results


def _assert_eg_one_column_per_dataset(
    db: Session, domain_id: int, member_col_ids: list[int]
) -> None:
    """Runtime defense-in-depth for #289 (1:1 per dataset within EG).

    The 1:1-per-dataset rule is enforced at three layers: (1) the partial
    unique index `ix_equivalence_unique_column_per_dataset` in the baseline
    migration, (2) router-layer validators in `routers/equivalence.py`,
    (3) UI hard-disable on the crosswalk move-members and Suggest accept paths.

    This is the runtime safety net (#294): if all three router layers and
    the schema index are bypassed (direct ORM edits in a future refactor,
    a migration that temporarily violates, or a raw-SQL fix that doesn't
    enable PRAGMA foreign_keys), this catch fires when the metric tries
    to compute. Mirrors the `_assert_domain_members_paired` pattern for
    #290.

    If this ever fires, an upstream layer was bypassed — the error message
    surfaces the offending EG and the dataset whose duplicate columns
    triggered it so root cause is findable.
    """
    if not member_col_ids:
        return
    cols = (
        db.query(DatasetColumn)
        .filter(DatasetColumn.id.in_(member_col_ids))
        .all()
    )
    # eg_id → dataset_id → list of column IDs
    eg_to_ds_cols: dict[int, dict[int, list[int]]] = {}
    for c in cols:
        if c.equivalence_group_id is None:
            continue
        eg_to_ds_cols.setdefault(c.equivalence_group_id, {}).setdefault(
            c.dataset_id, []
        ).append(c.id)
    bad: list[dict] = []
    for eg_id, ds_map in eg_to_ds_cols.items():
        for ds_id, col_ids in ds_map.items():
            if len(col_ids) > 1:
                bad.append({
                    "equivalence_group_id": eg_id,
                    "dataset_id": ds_id,
                    "column_ids": col_ids,
                })
    if bad:
        raise ValueError(
            f"AnalysisDomain {domain_id} contains an equivalence group with "
            f"multiple columns from the same dataset (#289). "
            f"Violations: {bad}. This should have been blocked at the schema "
            f"layer (partial unique index `ix_equivalence_unique_column_per_dataset`) "
            f"or by router validators. If you see this, an upstream layer was "
            f"bypassed — investigate before ignoring."
        )


def _assert_domain_members_paired(
    db: Session, domain_id: int, member_col_ids: list[int]
) -> None:
    """Runtime defense-in-depth for #290.

    Refuse to compute on a cross-dataset AnalysisDomain whose members
    aren't fully linked via equivalence groups. Placed in the single
    entry point for domain resolution (resolve_dataset_domain) so it
    covers metric computation AND statistical tests (which resolve
    through the same function via `_ResolverProxy` in statistical_tests.py).

    If this ever fires, a router-layer validator was bypassed — either
    via direct ORM edit, a future refactor that drops the validator, or
    a migration that temporarily violates the invariant. The error
    message should make the bypass visible so root cause can be found.
    """
    if not member_col_ids:
        return
    cols = (
        db.query(DatasetColumn)
        .filter(DatasetColumn.id.in_(member_col_ids))
        .all()
    )
    datasets = {c.dataset_id for c in cols}
    if len(datasets) < 2:
        return
    eg_to_datasets: dict[int, set[int]] = {}
    for c in cols:
        if c.equivalence_group_id is not None:
            eg_to_datasets.setdefault(c.equivalence_group_id, set()).add(c.dataset_id)
    bad: list[int] = []
    for c in cols:
        if c.equivalence_group_id is None:
            bad.append(c.id)
            continue
        if not (eg_to_datasets.get(c.equivalence_group_id, set()) - {c.dataset_id}):
            bad.append(c.id)
    if bad:
        raise ValueError(
            f"AnalysisDomain {domain_id} violates the cross-dataset pairing "
            f"invariant (#290). Unpaired cross-dataset members: {bad}. "
            f"This should have been blocked at the router layer. If you see "
            f"this, a validator was bypassed — investigate before ignoring."
        )


def _assert_domain_members_numeric_eligible(
    db: Session, domain_id: int, member_col_ids: list[int]
) -> None:
    """Runtime defense-in-depth for #350.

    Refuse to compute a `domain_aggregate` metric on an AnalysisDomain whose
    members are ALL of a non-numeric column type. Without this guard, the
    aggregate silently produces `valid_n=0` across every row (see #350 repro).

    Router-layer `assert_domain_members_numeric_eligible` in
    `services/equivalence_validators.py` blocks this at create time for all
    known create paths (`create_score_metric`, `create_metric`,
    `bulk_create_metrics`, `quick_compute`). This runtime check fires only if
    a path bypassed pre-validation — a future refactor, raw SQL edit, or
    `.mmproject` import of a legacy file produced by a pre-fix version.

    Empty list: silent pass. Mixed (≥1 numeric-eligible) members: silent
    pass — the aggregate drops non-numeric rows at compute time, which is
    the intended fallback.

    Numeric-eligible types: see SCALE_SCORE_ELIGIBLE_TYPES (ORDINAL, NUMERIC,
    PERCENTAGE) — the single source of truth in models/dataset.py (#399).
    """
    from ..models.dataset import SCALE_SCORE_ELIGIBLE_TYPES

    if not member_col_ids:
        return
    cols = (
        db.query(DatasetColumn)
        .filter(DatasetColumn.id.in_(member_col_ids))
        .all()
    )
    if not cols:
        return
    has_numeric = any(
        c.column_type in SCALE_SCORE_ELIGIBLE_TYPES
        for c in cols
    )
    if has_numeric:
        return
    type_summary = sorted({
        (c.column_type.value if hasattr(c.column_type, "value") else str(c.column_type))
        for c in cols
    })
    raise ValueError(
        f"AnalysisDomain {domain_id} cannot produce a scale-score aggregate: "
        f"all {len(cols)} members are of non-numeric types ({', '.join(type_summary)}). "
        f"This should have been blocked at the router layer (#350). "
        f"If you see this, a validator was bypassed — investigate before ignoring."
    )


def resolve_dataset_domain(
    metric_def: MetricDefinition, db: Session,
    _sibling_cache: dict | None = None,
) -> GroupedRows:
    """Resolve values for all columns in an analysis domain.

    Uses batch 5-query approach for efficiency.
    Returns dict mapping column_id to grouped ResolvedRows.
    """
    excludes = _parse_exclude_values(metric_def)
    domain_id = metric_def.input_source_id

    # Query 1: Load domain members
    all_column_ids = _domain_member_column_ids(db, domain_id)
    if not all_column_ids:
        return GroupedRows()

    # Runtime enforcement of the #290 cross-dataset pairing invariant.
    # Validator bypass → ValueError with a descriptive message.
    _assert_domain_members_paired(db, domain_id, all_column_ids)

    # Runtime enforcement of the #289 1:1-per-dataset invariant (#294).
    # Defense-in-depth for the partial unique index — fires if a future
    # refactor or direct DB edit bypasses the schema-level constraint.
    _assert_eg_one_column_per_dataset(db, domain_id, all_column_ids)

    # Runtime defense-in-depth for #350. Refuse to compute domain_aggregate
    # over a domain whose members are all non-numeric (nominal/binary/text/
    # demographic), which would silently produce `valid_n=0`. Router-layer
    # `assert_domain_members_numeric_eligible` blocks this at create time;
    # this fires only if a future refactor, raw SQL edit, or import path
    # bypasses pre-creation validation. Scope: only for `MetricDefinition`
    # callers with `metric_type == 'domain_aggregate'`. The
    # `statistical_tests._ResolverProxy` caller (Cronbach's alpha, split-half)
    # has no `metric_type` field — it gets `None` via getattr and is skipped.
    # `mean`/`frequency` metrics on the same domain are also skipped (those
    # metric types silently drop non-numeric rows by design, which is the
    # correct fallback for them).
    if getattr(metric_def, "metric_type", None) == "domain_aggregate":
        _assert_domain_members_numeric_eligible(db, domain_id, all_column_ids)

    # If decompose_column_ids is set in config, filter to that subset
    all_column_ids = _apply_decompose_filter(metric_def, all_column_ids)
    if not all_column_ids:
        return GroupedRows()

    # Query 3: Load ALL DatasetValues for all columns at once
    all_values = (
        db.query(
            DatasetValue.column_id,
            DatasetValue.row_id,
            DatasetValue.value_numeric,
            DatasetValue.value_text,
        )
        .filter(DatasetValue.column_id.in_(all_column_ids))
        .all()
    )

    # #592: per-column missing declarations. Marked HERE, per column, because
    # the pooled paths below merge rows and discard col_id (C2) — the resolver
    # is the last place the right rules can be chosen.
    member_cols = db.query(
        DatasetColumn.id, DatasetColumn.missing_values, DatasetColumn.column_type,
        DatasetColumn.scale_labels, DatasetColumn.scale_values, DatasetColumn.source,
    ).filter(DatasetColumn.id.in_(all_column_ids)).all()
    blank_is_no_cell = {c.id for c in member_cols if _blank_is_no_cell(c)}
    missing_rules_by_col = {c.id: column_missing_rules(c) for c in member_cols}
    # #1332 (D56): each answer under ITS OWN column's declared label, before the
    # pooled paths below discard which column it came from.
    as_label_by_col = {c.id: answer_label_resolver(c) for c in member_cols}

    # Query 4: Load ALL primary RecodeDefinitions for exclude_values
    # (we don't actually need recode defs for the metric's own exclude_values —
    #  the metric's exclude_values field is already parsed above)

    # Query 5: Load grouping values
    groups: _MetricGroups | None = None
    col_to_dataset_name: dict[int, str] = {}

    if metric_def.grouping_mode == "dataset":
        # Group by dataset: map each column to its parent dataset name
        col_dataset_rows = (
            db.query(DatasetColumn.id, Dataset.name)
            .join(Dataset, DatasetColumn.dataset_id == Dataset.id)
            .filter(DatasetColumn.id.in_(all_column_ids))
            .all()
        )
        col_to_dataset_name = {cid: dname for cid, dname in col_dataset_rows}
    elif metric_def.grouping_column_id is not None:
        # Group by demographic column — resolve sibling columns across datasets
        grouping_col_ids = _resolve_grouping_siblings(
            db, metric_def.grouping_column_id, all_column_ids,
            _cache=_sibling_cache,
        )
        grouping_col_ids_2 = _resolve_grouping_siblings(
            db, metric_def.grouping_column_id_2, all_column_ids, _cache=_sibling_cache,
        ) if metric_def.grouping_column_id_2 is not None else []

    # Partition in Python: column_id -> group_value -> list[ResolvedRow]
    rows_of: dict[int, list[ResolvedRow]] = {}
    for col_id, row_id, val_num, val_text in all_values:
        if val_text is None and col_id in blank_is_no_cell:
            continue
        excluded = bool(val_text and val_text.strip().lower() in excludes)
        missing = is_missing(val_text, missing_rules_by_col.get(col_id))
        rows_of.setdefault(col_id, []).append(ResolvedRow(
            row_id=row_id,
            value_numeric=val_num,
            value_text=val_text if missing else as_label_by_col[col_id](val_text),
            excluded=excluded,
            missing=missing,
        ))

    if metric_def.grouping_mode != "dataset" and metric_def.grouping_column_id is not None:
        groups = _groups_of_metric(
            db, metric_def, [grouping_col_ids, grouping_col_ids_2], rows_of,
        )

    result = GroupedRows()
    if groups is not None:
        result.left_out, result.refused = groups.left_out, groups.refused
    for col_id, rows in rows_of.items():
        by_group = result.setdefault(col_id, {})
        for row in rows:
            if metric_def.grouping_mode == "dataset":
                group_val = col_to_dataset_name.get(col_id)
            else:
                group_val = groups.of.get(row.row_id) if groups is not None else None
            by_group.setdefault(group_val, []).append(row)

    return result


# ═══════════════════════════════════════════════════════════════════════════════
# Computers — produce result_data dicts
# ═══════════════════════════════════════════════════════════════════════════════


def compute_frequency_distribution(
    rows: list[ResolvedRow],
    scale_labels: list[str] | None = None,
    *,
    by_record: bool = False,
) -> tuple[dict, int, int]:
    """Compute frequency distribution.

    Returns (result_data, valid_n, total_n).
    result_data: {counts: {label: n}, percentages: {label: float}, scale_order: [...]}

    ``by_record`` (#1330, D54): the rows are a variable group's POOLED answers, so
    each category's interval counts each record once — a Wilson interval on its
    effective n — and the result carries the record count.
    """
    total_n = len(rows)
    # #381: exclude missing value_text. §I.7: the MARK is the resolver's
    # (column-aware, #592) — no bare _is_na here, or a column that DECLARES
    # its missing set would disagree with this computer's hardcoded default.
    valid_rows = [
        r for r in rows
        if not r.excluded and not r.missing and r.value_text is not None
    ]
    valid_n = len(valid_rows)

    counts: dict[str, int] = {}
    for r in valid_rows:
        key = r.value_text.strip() if r.value_text else ""
        counts[key] = counts.get(key, 0) + 1

    # Determine sort order (#406: numeric labels order numerically, via the
    # shared order_value_labels — scale_labels, when present, still win)
    if scale_labels:
        order = list(scale_labels)
        # Add any values not in scale_labels
        for key in order_value_labels(counts.keys()):
            if key not in order:
                order.append(key)
    else:
        order = order_value_labels(counts.keys())

    # Compute percentages
    percentages: dict[str, float | None] = {}
    for key in order:
        c = counts.get(key, 0)
        percentages[key] = round(c / valid_n * 100, PERCENTAGE_PRECISION) if valid_n > 0 else None

    # Ensure all order keys appear in counts
    for key in order:
        if key not in counts:
            counts[key] = 0

    # ── Margin of error, per response category (queue #42) ───────────────────
    #
    # "What % chose each option" is the most-reported number in survey work and
    # it shipped with no interval at all, while Wilson was already implemented
    # and wired to the threshold-`proportion` metric.
    #
    # ⚠️ **A per-category interval on a multinomial is a per-category BINOMIAL
    # interval, not a simultaneous one.** Each is a statement about ONE category
    # against everything else; they do not jointly cover at 95%. That is why
    # `ci_method` takes a NEW value rather than reusing `"wilson"` — a client
    # cannot tell the two apart from the numbers, and B9's governing rule is
    # that an interval must say what kind it is.
    #
    # ⚠️ **Keys are deliberately NOT `ci_lower`/`ci_upper`.** Those are SCALARS
    # on every other metric type and five shaping functions read them as
    # numbers; a same-named field holding a dict here is the type-overloading
    # trap, and it would fail silently in JS rather than loudly.
    #
    # Wilson (not Wald) is what makes the structural zeros #591 put back on the
    # axis reportable: at p = 0 Wald gives the degenerate [0, 0] while Wilson
    # gives an honest upper bound — "nobody chose it, and with this n the true
    # rate could still be as high as X" is the useful statement.
    ci_lower_by_label: dict[str, float | None] = {}
    ci_upper_by_label: dict[str, float | None] = {}
    if by_record:
        # #1330 (D54): per category, the indicator "answered this", records as
        # clusters. A record that gave two answers in a category moves its
        # interval once, not twice.
        _, sizes = _record_tallies(valid_rows, lambda r: 0.0)
        hits_by_key: dict[str, dict[int, float]] = {}
        for r in valid_rows:
            hits = hits_by_key.setdefault(r.value_text.strip(), {})
            hits[r.row_id] = hits.get(r.row_id, 0.0) + 1.0
    for key in order:
        if by_record:
            p = counts.get(key, 0) / valid_n if valid_n > 0 else 0.0
            ci = _ci_wilson_by_record(
                p, valid_n, record_cluster_variance(hits_by_key.get(key, {}), sizes),
                len(sizes), method=CI_METHOD_WILSON_PER_CATEGORY_EFFECTIVE_N,
            )
        else:
            ci = _ci_wilson(counts.get(key, 0) / valid_n, valid_n) if valid_n > 0 else None
        ci_lower_by_label[key] = ci["ci_lower"] if ci else None
        ci_upper_by_label[key] = ci["ci_upper"] if ci else None

    result_data = {
        "counts": counts,
        "percentages": percentages,
        "scale_order": order,
        "ci_lower_by_label": ci_lower_by_label,
        "ci_upper_by_label": ci_upper_by_label,
        "ci_level": 0.95,
        "ci_method": (
            CI_METHOD_WILSON_PER_CATEGORY_EFFECTIVE_N if by_record
            else CI_METHOD_WILSON_PER_CATEGORY
        ),
    }
    if by_record:
        result_data[RECORD_COUNT_KEY] = len(sizes)
    return result_data, valid_n, total_n


def compute_proportion(
    rows: list[ResolvedRow], config: dict, *, by_record: bool = False,
) -> tuple[dict, int, int]:
    """Compute proportion of values meeting criteria.

    Returns (result_data, valid_n, total_n).
    result_data: {count_meeting: int, proportion: float|null, percentage: float|null}

    ``by_record`` (#1330, D54): the rows are a variable group's POOLED answers —
    the interval is Wilson on the records' effective n, and the result carries
    the record count and the standard error over records.
    """
    total_n = len(rows)
    valid_rows = [r for r in rows if not r.excluded]
    mode = config.get("mode", "values")

    if mode == "values":
        threshold_values = {v.lower() for v in (config.get("threshold_values") or [])}
        # Filter to rows with non-null text for valid count.
        # #381: exclude missing so it doesn't inflate the denominator
        # (§I.7: resolver-marked, column-aware — never a bare _is_na here).
        countable = [
            r for r in valid_rows
            if not r.missing and r.value_text is not None
        ]
        valid_n = len(countable)

        def meets(r: ResolvedRow) -> bool:
            return r.value_text.strip().lower() in threshold_values
    else:  # numeric
        operator = config.get("operator", ">=")
        threshold_numeric = config.get("threshold_numeric", 0)
        # Filter to rows with non-null numeric values
        countable = [
            r for r in valid_rows
            if not r.missing and r.value_numeric is not None
        ]
        valid_n = len(countable)

        def meets(r: ResolvedRow) -> bool:
            return _compare(r.value_numeric, operator, threshold_numeric)

    count_meeting = sum(1 for r in countable if meets(r))

    if valid_n == 0:
        proportion = None
        percentage = None
    else:
        proportion = round(count_meeting / valid_n, STATS_PRECISION)
        percentage = round(proportion * 100, PERCENTAGE_PRECISION)

    result_data = {
        "count_meeting": count_meeting,
        "proportion": proportion,
        "percentage": percentage,
    }
    if by_record:
        # #1330 (D54): the indicator per answer, records as clusters.
        totals, sizes = _record_tallies(countable, lambda r: 1.0 if meets(r) else 0.0)
        variance = record_cluster_variance(totals, sizes)
        method = CI_METHOD_WILSON_EFFECTIVE_N
        ci = (
            _ci_wilson_by_record(count_meeting / valid_n, valid_n, variance, len(sizes),
                                 method=method)
            if valid_n > 0 else None
        )
        result_data[RECORD_COUNT_KEY] = len(sizes)
        result_data[STD_ERROR_KEY] = (
            round(math.sqrt(variance) * 100, STATS_PRECISION) if variance is not None else None
        )
    else:
        # Confidence interval (Wilson score)
        method = CI_METHOD_WILSON
        ci = _ci_wilson(proportion, valid_n) if proportion is not None else None

    if ci:
        result_data.update(ci)
    else:
        result_data.update({"ci_lower": None, "ci_upper": None, "ci_level": 0.95, "ci_method": method})

    return result_data, valid_n, total_n


def compute_mean(rows: list[ResolvedRow], *, by_record: bool = False) -> tuple[dict, int, int]:
    """Compute descriptive statistics (mean, median, std_dev, min, max).

    Returns (result_data, valid_n, total_n).

    ``by_record`` (#1330, D53): the rows are a variable group's POOLED answers.
    The mean stays the pooled one; its interval is over RECORDS (CR1, t on G−1
    df), and the result carries the record count and the standard error over
    records. ``std_dev`` still describes the pooled values.
    """
    total_n = len(rows)
    # `not r.missing` is belt-and-suspenders: a missing cell's value_numeric
    # is NULL at rest (write-time invariant), but a #594-class writer (recode
    # mapping "N/A" → 99) can leave a numeric on a missing-text cell — the
    # resolver's mark keeps it out of the mean either way.
    valid_rows = [
        r for r in rows
        if not r.excluded and not r.missing and r.value_numeric is not None
    ]
    valid_n = len(valid_rows)

    if valid_n == 0:
        result_data = {
            "mean": None,
            "median": None,
            "std_dev": None,
            "min": None,
            "max": None,
        }
        if by_record:
            result_data[RECORD_COUNT_KEY] = 0
        return result_data, valid_n, total_n

    values = [r.value_numeric for r in valid_rows]
    mean_val = round(statistics.mean(values), STATS_PRECISION)
    median_val = round(statistics.median(values), STATS_PRECISION)
    min_val = round(min(values), STATS_PRECISION)
    max_val = round(max(values), STATS_PRECISION)

    # n=1: std_dev is undefined (statistics.stdev raises StatisticsError)
    if valid_n >= 2:
        std_dev_val = round(statistics.stdev(values), STATS_PRECISION)
    else:
        std_dev_val = None

    result_data = {
        "mean": mean_val,
        "median": median_val,
        "std_dev": std_dev_val,
        "min": min_val,
        "max": max_val,
    }

    if by_record:
        # #1330 (D53): the pooled mean's interval over records — a record's
        # several answers move it once.
        totals, sizes = _record_tallies(valid_rows, lambda r: r.value_numeric)
        variance = record_cluster_variance(totals, sizes)
        method = CI_METHOD_RECORD_CLUSTER_T
        ci = _ci_mean_by_record(mean_val, variance, len(sizes))
        result_data[RECORD_COUNT_KEY] = len(sizes)
        result_data[STD_ERROR_KEY] = (
            round(math.sqrt(variance), STATS_PRECISION) if variance is not None else None
        )
    else:
        # Confidence interval
        method = CI_METHOD_T_INTERVAL
        ci = _ci_mean(mean_val, std_dev_val, valid_n) if std_dev_val is not None else None
    if ci:
        result_data.update(ci)
    else:
        result_data.update({"ci_lower": None, "ci_upper": None, "ci_level": 0.95, "ci_method": method})

    return result_data, valid_n, total_n


def compute_domain_aggregate(
    column_groups: dict[int, dict[str | None, list[ResolvedRow]]],
    config: dict,
) -> tuple[dict, int, int]:
    """Compute domain aggregate across multiple columns.

    Returns (result_data, valid_n, total_n).
    result_data: {aggregate_value: float|null, child_results: {col_id: {...}}, column_count: int, aggregation: str}
    """
    child_metric_type = config.get("child_metric_type", "mean")
    child_config = config.get("child_config", {})
    aggregation = config.get("aggregation", "mean")

    child_results: dict[str, dict] = {}
    scalars: list[float] = []
    # #693: the per-item respondent counts, kept so the client can state what
    # the pooled `valid_n` is a pool OF. See `MEMBER_N_*` below.
    contributing_ns: list[int] = []
    total_valid = 0
    total_total = 0

    for col_id, group_map in column_groups.items():
        # For domain aggregate, we use the ungrouped data (None key)
        rows = group_map.get(None, [])
        if not rows:
            continue

        if child_metric_type == "proportion":
            result_data, valid_n, total_n = compute_proportion(rows, child_config)
            scalar = result_data.get("percentage")
        elif child_metric_type == "mean":
            result_data, valid_n, total_n = compute_mean(rows)
            scalar = result_data.get("mean")
        else:
            continue

        child_results[str(col_id)] = {
            **result_data,
            "valid_n": valid_n,
            "total_n": total_n,
        }
        if scalar is not None:
            scalars.append(scalar)
            contributing_ns.append(valid_n)
        total_valid += valid_n
        total_total += total_n

    # Aggregate
    if scalars:
        aggregate_value = round(statistics.mean(scalars), STATS_PRECISION)
    else:
        aggregate_value = None

    # CI for the aggregate: treat the k column-level scalars as the sample, so this
    # interval is over ITEMS, not respondents (#690). The label rides in rather than
    # being stamped on afterwards — see `_ci_mean`'s docstring for why.
    ci_data: dict = {"ci_lower": None, "ci_upper": None, "ci_level": 0.95, "ci_method": CI_METHOD_ITEM_LEVEL_T}
    k = len(scalars)
    if k >= 3 and aggregate_value is not None:
        item_sd = statistics.stdev(scalars)
        ci = _ci_mean(aggregate_value, item_sd, k, method=CI_METHOD_ITEM_LEVEL_T)
        if ci:
            ci_data = ci

    result_data = {
        "aggregate_value": aggregate_value,
        "child_results": child_results,
        "column_count": len(column_groups),
        "aggregation": aggregation,
        # #693 — what this number IS, said by the code that computes it.
        #
        # The R export has always emitted an honest comment block ("the final
        # mean equally weights each item"), and the app said nothing. The basis
        # rides the wire for the same reason `ci_method` does (#690/#715): the
        # server owns the computation, so a client that inferred the basis from
        # `metric_type === 'domain_aggregate'` would drift the moment a second
        # aggregation exists — which is exactly what POMP/z-scoring will be.
        "aggregation_basis": AGGREGATION_BASIS_UNWEIGHTED_ITEM_MEANS,
        # The per-item respondent counts this aggregate pooled. `valid_n` is
        # their SUM, and a sum reads as a respondent count beside a mean:
        # n=1000 mean=2.0 plus n=10 mean=8.0 displays 5.0 next to "n = 1010"
        # when the respondent-weighted estimate is ≈2.06. The client states the
        # spread instead. Both are None for an aggregate with no contributing
        # items, so a consumer cannot render "n 0–0" for an empty scale.
        "member_n_min": min(contributing_ns) if contributing_ns else None,
        "member_n_max": max(contributing_ns) if contributing_ns else None,
        "member_count": len(scalars),
        **ci_data,
    }
    return result_data, total_valid, total_total


# ═══════════════════════════════════════════════════════════════════════════════
# Per-record scoring
# ═══════════════════════════════════════════════════════════════════════════════

MISSING_ITEM_THRESHOLD = 0.5  # record must have ≥50% valid items

# ── Which items a record is scored against (#1313) ───────────────────────────
# A record answers its OWN dataset's questionnaire, so it is scored when it
# answered at least half of the group's items ITS OWN DATASET CARRIES — counted
# from the group's member columns (metadata), never from the columns that happen
# to hold a stored cell. Until #1313 the denominator was every column of the
# group that held a cell, across every dataset: in a group over three datasets a
# complete record answered a third of it and was never scored, and a column
# nobody answered dropped out of the count.
#
# Written into every `dataset_domain` metric's `result_data` by `compute_metric`.
# It is a REPAIR marker, not a stated basis: the client does not read it.
# `repair_record_score_rule` below keys on its absence, so a result written by an
# older build is found and its scores and saved tests are marked out of date.
# ⚠️ A different rule takes a NEW value, and the repair gate then looks for it.
RECORD_SCORE_RULE_KEY = "record_score_rule"
RECORD_SCORE_RULE_OWN_DATASET_ITEMS = "own_dataset_items"

# ── Whose answer puts a record in a group (row 62, session 3c) ────────────────
# Written into every result of a metric grouped by a variable, for the same use: a
# result without it was computed before a participant-table variable was read through
# participants, and before a variable group's datasets were paired on a NOMINAL
# variable (the menu offered one from #371 on, and the second dataset's records were
# dropped). `repair_grouping_rule` keys on its absence.
GROUPING_RULE_KEY = "grouping_rule"
GROUPING_RULE_PERSON_AND_SHARED = "person_and_shared"
#: How many records are in no group, and why (`people_grouping.records_left_out`). Stored with no
#: variable named, since a name can change: `groups_of_a_result` names them when it is read. Only
#: where the groups are read through participants.
LEFT_OUT_KEY = "left_out"

# The metric types whose records `_compute_row_scores` scores over a group.
ROW_SCORED_DOMAIN_TYPES = frozenset({"domain_aggregate", "mean", "proportion"})


def _score_single_row(
    metric_type: str, row: ResolvedRow, config: dict,
) -> float | None:
    """Compute a single record's score for a column-level metric.

    Returns None if the record is excluded or has missing data.
    """
    if row.excluded or row.missing:
        return None

    if metric_type == "mean":
        return row.value_numeric  # None if null

    if metric_type == "proportion":
        mode = config.get("mode", "values")
        if mode == "values":
            if row.value_text is None:
                return None
            threshold_values = {v.lower() for v in (config.get("threshold_values") or [])}
            return 1.0 if row.value_text.strip().lower() in threshold_values else 0.0
        else:  # numeric
            if row.value_numeric is None:
                return None
            operator = config.get("operator", ">=")
            threshold_numeric = config.get("threshold_numeric", 0)
            return 1.0 if _compare(row.value_numeric, operator, threshold_numeric) else 0.0

    return None


def _score_domain_row(
    child_metric_type: str,
    child_config: dict,
    items: list[ResolvedRow],
    own_item_count: int,
    missing_threshold: float = MISSING_ITEM_THRESHOLD,
) -> float | None:
    """One record's score over a group: the mean of its valid item scores, UNROUNDED.

    items: the record's cells in the group's columns.
    own_item_count: how many of the group's items the record's OWN dataset
    carries (#1313) — never the group's whole width, and never the number of
    columns that hold a stored cell. Returns None when the record answered fewer
    than half of them.
    """
    valid_scores: list[float] = []
    for row in items:
        s = _score_single_row(child_metric_type, row, child_config)
        if s is not None:
            valid_scores.append(s)

    if own_item_count == 0 or len(valid_scores) / own_item_count < missing_threshold:
        return None

    return statistics.mean(valid_scores)


def _metric_item_datasets(db: Session, metric_def) -> dict[int, int]:
    """A variable-group metric's items → the dataset each belongs to.

    The items are the group's member columns, narrowed by the metric's own
    decompose list (`_apply_decompose_filter`, the filter `resolve_dataset_domain`
    applies), read from METADATA — a member column nobody answered is still an
    item its dataset asked (#1313, decision D2).
    """
    column_ids = _apply_decompose_filter(
        metric_def, _domain_member_column_ids(db, metric_def.input_source_id),
    )
    if not column_ids:
        return {}
    return dict(
        db.query(DatasetColumn.id, DatasetColumn.dataset_id)
        .filter(DatasetColumn.id.in_(column_ids))
        .all()
    )


def _record_scoring_rule(metric_def) -> tuple[str, dict]:
    """How one cell of this metric is scored: `(child metric type, its config)`.

    A Group Aggregate scores by its child; a pooled mean or proportion by itself.
    A type with no per-record rule of its own (a frequency distribution, which a
    saved t-test or ANOVA can still target) is scored as the mean of its items —
    what the test resolver always did for every type.
    """
    config = _parse_json(metric_def.config) or {}
    if metric_def.metric_type == "domain_aggregate":
        return config.get("child_metric_type", "mean"), config.get("child_config", {})
    if metric_def.metric_type in ("mean", "proportion"):
        return metric_def.metric_type, config
    return "mean", {}


def domain_record_scores(
    db: Session,
    metric_def,
    column_groups: dict[int, dict[str | None, list[ResolvedRow]]],
) -> dict[int, float | None]:
    """THE per-record score over a variable group (#1313): `{row_id: score}`, unrounded.

    🔴 **A record is scored against the items ITS OWN DATASET carries.** It is
    scored when it answered at least `MISSING_ITEM_THRESHOLD` of them, as the
    mean of its valid item scores (`_record_scoring_rule`). Every reader of "who is
    scored" calls this — both `_compute_row_scores` branches (which round on
    write) and the saved t-test / ANOVA (`statistical_tests._resolve_grouped_values`)
    — so the stored scores and the tests cannot disagree about the sample.

    ``column_groups`` is `resolve_dataset_domain`'s answer for this same metric
    (or a bucket-filtered copy of it). A record appears once per column however
    many group buckets hold it.

    ⚠️ Not "collapse equivalence groups first": on a partial crosswalk a dataset
    carrying fewer than half of the group's items could never be scored, which is
    #1313 again (measured, the 2026-10-22 pre-implementation review, D1). Neither
    rule matches α's sample, which deletes listwise.
    """
    item_dataset = _metric_item_datasets(db, metric_def)
    own_item_count = Counter(item_dataset.values())
    child_metric_type, child_config = _record_scoring_rule(metric_def)

    record_items: dict[int, list[ResolvedRow]] = {}
    record_dataset: dict[int, int] = {}
    for col_id, group_map in column_groups.items():
        dataset_id = item_dataset.get(col_id)
        if dataset_id is None:
            # The resolver and this count read the same member list through the
            # same decompose filter; a column outside it means one of them was
            # handed a different metric. Refuse rather than score against a
            # count that does not include the column being scored.
            raise ValueError(
                f"Column {col_id} is not one of metric {metric_def.id}'s items, "
                "so its records cannot be scored against their dataset's items."
            )
        seen: set[int] = set()
        for rows in group_map.values():
            for row in rows:
                if row.row_id in seen:
                    continue
                seen.add(row.row_id)
                record_items.setdefault(row.row_id, []).append(row)
                record_dataset[row.row_id] = dataset_id

    return {
        row_id: _score_domain_row(
            child_metric_type, child_config, items,
            own_item_count=own_item_count[record_dataset[row_id]],
        )
        for row_id, items in record_items.items()
    }


def _compute_row_scores(
    db: Session,
    metric_def: MetricDefinition,
    grouped_rows: dict[str | None, list[ResolvedRow]] | None = None,
    column_groups: dict[int, dict[str | None, list[ResolvedRow]]] | None = None,
) -> None:
    """Compute and store per-record scores for a metric.

    For column-level metrics (mean/proportion): one score per record.
    For domain_aggregate: mean of item-level scores per record.
    Frequency distributions produce no record scores.
    """
    if metric_def.metric_type == "frequency_distribution":
        return

    config = _parse_json(metric_def.config) or {}
    now = datetime.now(timezone.utc).replace(tzinfo=None)

    # Delete old scores
    db.query(RowScore).filter(
        RowScore.metric_definition_id == metric_def.id,
    ).delete(synchronize_session="fetch")

    score_dicts: list[dict] = []

    if metric_def.metric_type in ("mean", "proportion") and grouped_rows is not None:
        # Column-level: iterate all rows, deduplicate by row_id
        seen: set[int] = set()
        for rows in grouped_rows.values():
            for row in rows:
                if row.row_id in seen:
                    continue
                seen.add(row.row_id)
                s = _score_single_row(metric_def.metric_type, row, config)
                score_dicts.append({
                    "metric_definition_id": metric_def.id,
                    "dataset_row_id": row.row_id,
                    "score": s,
                    "computed_at": now,
                })

    elif metric_def.metric_type == "domain_aggregate" and column_groups is not None:
        # The ungrouped data (None key), matching compute_domain_aggregate.
        ungrouped = {
            col_id: {None: group_map.get(None, [])}
            for col_id, group_map in column_groups.items()
        }
        score_dicts.extend(_row_score_dicts(
            metric_def, domain_record_scores(db, metric_def, ungrouped), now,
        ))

    elif metric_def.metric_type in ("mean", "proportion") and column_groups is not None:
        # Non-aggregate domain metrics (pooled): each record's scores across the
        # group's columns, from every group bucket it sits in.
        score_dicts.extend(_row_score_dicts(
            metric_def, domain_record_scores(db, metric_def, column_groups), now,
        ))

    if score_dicts:
        db.execute(RowScore.__table__.insert(), score_dicts)


def _row_score_dicts(
    metric_def: MetricDefinition, scores: dict[int, float | None], now: datetime,
) -> list[dict]:
    """`RowScore` insert rows for a group's record scores, rounded on write."""
    return [
        {
            "metric_definition_id": metric_def.id,
            "dataset_row_id": row_id,
            "score": None if s is None else round(s, STATS_PRECISION),
            "computed_at": now,
        }
        for row_id, s in scores.items()
    ]


# ═══════════════════════════════════════════════════════════════════════════════
# Main entry points
# ═══════════════════════════════════════════════════════════════════════════════


def _grouping_basis(metric_def: MetricDefinition, rows: GroupedRows) -> dict:
    """What every stored result of a metric grouped by a variable says about its groups."""
    if metric_def.grouping_column_id is None or metric_def.grouping_mode == "dataset":
        return {}
    basis = {GROUPING_RULE_KEY: GROUPING_RULE_PERSON_AND_SHARED}
    if rows.left_out is not None:
        basis[LEFT_OUT_KEY] = rows.left_out
    return basis


def compute_metric(
    db: Session, metric_def: MetricDefinition,
    _sibling_cache: dict | None = None,
) -> list[ComputedResult]:
    """Compute (or recompute) a single metric definition.

    Deletes existing results and creates fresh ones.
    Returns the list of created ComputedResult objects.

    🔴 **Recomputing a STALE metric marks its tests stale (#1039 a).** The metric
    was stale because what it describes changed, so a test computed against it is
    out of date too — and once this clears the metric's flag, nothing else would
    say so. Every door that recomputes reaches this: the analysis page's quick
    compute (which recomputes before it answers, so the flag is gone by the time
    anything reads it), *Recompute all*, the crosswalk, the import's backfill.
    ⚠️ Only when it WAS stale: recomputing a current metric moves no number, and
    marking its tests then would be the marker that teaches a researcher to ignore
    it. (The single-metric endpoint marks unconditionally, as it always has — a
    researcher who presses Compute is asking for fresh numbers.)
    """
    was_stale = bool(metric_def.stale)

    # Defensive source check
    source_err = _check_source_exists(
        db, metric_def.project_id,
        metric_def.input_source_type, metric_def.input_source_id,
    )
    if source_err:
        raise ValueError(source_err)

    config = _parse_json(metric_def.config) or {}
    now = datetime.now(timezone.utc).replace(tzinfo=None)

    # Touch last_accessed_at so auto-metrics aren't cleaned up while in use
    metric_def.last_accessed_at = now

    # Delete old results
    db.query(ComputedResult).filter(
        ComputedResult.metric_definition_id == metric_def.id,
    ).delete(synchronize_session="fetch")

    # Load scale_labels for frequency_distribution
    scale_labels = None
    if metric_def.metric_type == "frequency_distribution" and metric_def.input_source_type == "dataset_column":
        col = db.query(DatasetColumn).filter(DatasetColumn.id == metric_def.input_source_id).first()
        if col and col.scale_labels:
            scale_labels = _parse_json(col.scale_labels)

    created_results: list[ComputedResult] = []
    column_groups = None  # populated for domain-level metrics
    grouped_rows = None   # populated for column-level metrics

    if metric_def.input_source_type == "dataset_domain":
        # Domain-level metrics: resolve all columns, then dispatch
        column_groups = resolve_dataset_domain(metric_def, db, _sibling_cache=_sibling_cache)

        if metric_def.metric_type == "domain_aggregate":
            result_data, valid_n, total_n = compute_domain_aggregate(column_groups, config)
            result_data[RECORD_SCORE_RULE_KEY] = RECORD_SCORE_RULE_OWN_DATASET_ITEMS
            result = ComputedResult(
                metric_definition_id=metric_def.id,
                group_value=None,
                result_data=json.dumps(result_data),
                valid_n=valid_n,
                total_n=total_n,
                computed_at=now,
            )
            db.add(result)
            created_results.append(result)

        else:
            # Non-aggregate domain metrics (frequency_distribution, proportion, mean):
            # pool all column values into one flat list per group
            if metric_def.metric_type == "frequency_distribution":
                # Batch-load scale_labels from domain columns (single query).
                # NOTE (#592 §I.1): the FIRST member column with any labels
                # wins — pre-existing arbitrariness that per-column
                # declarations make more visible (members can legitimately
                # disagree). Not changed in slab 2; recorded as intent.
                domain_col_ids = list(column_groups.keys())
                if domain_col_ids:
                    domain_cols = (
                        db.query(DatasetColumn.id, DatasetColumn.scale_labels)
                        .filter(DatasetColumn.id.in_(domain_col_ids))
                        .all()
                    )
                    for _cid, sl in domain_cols:
                        if sl:
                            scale_labels = _parse_json(sl)
                            break

            pooled: dict[str | None, list[ResolvedRow]] = {}
            for _col_id, group_map in column_groups.items():
                for group_value, rows in group_map.items():
                    pooled.setdefault(group_value, []).extend(rows)

            # Refused (a person would count twice): one result that says so, and no number.
            held = sum(len(rows) for rows in pooled.values())
            if column_groups.refused:
                pooled = {None: []}

            # #1330 (D53/D54): the pool holds several answers per record, so
            # every interval below is over RECORDS (`by_record`), never over
            # the answers as if each were a different person.
            for group_value, rows in pooled.items():
                if metric_def.metric_type == "frequency_distribution":
                    result_data, valid_n, total_n = compute_frequency_distribution(
                        rows, scale_labels, by_record=True,
                    )
                elif metric_def.metric_type == "proportion":
                    result_data, valid_n, total_n = compute_proportion(
                        rows, config, by_record=True,
                    )
                elif metric_def.metric_type == "mean":
                    result_data, valid_n, total_n = compute_mean(rows, by_record=True)
                else:
                    continue

                # #1313: every variable-group metric, frequency included — a
                # saved t-test or ANOVA scores its records by the same rule.
                result_data[RECORD_SCORE_RULE_KEY] = RECORD_SCORE_RULE_OWN_DATASET_ITEMS
                result_data.update(_grouping_basis(metric_def, column_groups))
                if column_groups.refused:
                    result_data["undefined_reason"], total_n = column_groups.refused, held
                result = ComputedResult(
                    metric_definition_id=metric_def.id,
                    group_value=group_value,
                    result_data=json.dumps(result_data),
                    valid_n=valid_n,
                    total_n=total_n,
                    computed_at=now,
                )
                db.add(result)
                created_results.append(result)

    else:
        # Column-level metrics: resolve single column
        grouped_rows = resolve_dataset_column(metric_def, db)

        for group_value, rows in grouped_rows.items():
            if metric_def.metric_type == "frequency_distribution":
                result_data, valid_n, total_n = compute_frequency_distribution(rows, scale_labels)
            elif metric_def.metric_type == "proportion":
                result_data, valid_n, total_n = compute_proportion(rows, config)
            elif metric_def.metric_type == "mean":
                result_data, valid_n, total_n = compute_mean(rows)
            else:
                continue

            result_data.update(_grouping_basis(metric_def, grouped_rows))
            result = ComputedResult(
                metric_definition_id=metric_def.id,
                group_value=group_value,
                result_data=json.dumps(result_data),
                valid_n=valid_n,
                total_n=total_n,
                computed_at=now,
            )
            db.add(result)
            created_results.append(result)

    # Compute per-record scores (error-isolated: failures don't break main results)
    try:
        _compute_row_scores(
            db, metric_def,
            grouped_rows=grouped_rows,
            column_groups=column_groups,
        )
    except Exception:
        logger.error(
            "Failed to compute record scores for metric %d (%s)",
            metric_def.id, metric_def.name, exc_info=True,
        )

    # Clear stale flag — and take the tests that read this metric with it (#1039 a).
    metric_def.stale = False
    if was_stale:
        from .staleness import mark_metric_tests_stale
        mark_metric_tests_stale(db, [metric_def.id])
    db.flush()

    return created_results


@dataclass(frozen=True)
class GroupsOfAResult:
    """What a grouped metric's stored results say about its groups, for a response or a file."""

    #: Why no group is there to draw: nobody has an answer, or a person would count twice. The
    #: stored result then sits in no group, and drawn plainly it reads as an ungrouped chart.
    unavailable_reason: str | None = None
    #: `people_grouping.records_left_out`'s shape, the variables named as they are named now.
    left_out: dict | None = None


def grouping_names(db: Session, metric_def: MetricDefinition) -> list[str]:
    """The variables a metric is grouped by, the first then the second, as they are named NOW
    (a comparison's `group_column_label` rule). Empty when no variable groups it."""
    if metric_def.grouping_column_id is None or metric_def.grouping_mode == "dataset":
        return []
    # `get` reads the session first, so forty variables by one code ask for its name once.
    columns = (
        db.get(DatasetColumn, column_id)
        for column_id in (metric_def.grouping_column_id, metric_def.grouping_column_id_2)
        if column_id is not None
    )
    return [c.column_name or c.column_text or "" for c in columns if c is not None]


def groups_of_a_result(
    db: Session, metric_def: MetricDefinition, results: list[ComputedResult],
) -> GroupsOfAResult:
    """Read from what `compute_metric` stored; computes nothing. Nothing for a metric not grouped
    by a variable. ⚠️ Pass no results for a viewer they are withheld from: who is unfinished is a
    colleague's progress (D409)."""
    if not results or metric_def.grouping_column_id is None or metric_def.grouping_mode == "dataset":
        return GroupsOfAResult()
    data = _parse_json(results[0].result_data)
    data = data if isinstance(data, dict) else {}
    reason = None
    if data.get("undefined_reason") == PEOPLE_COUNTED_TWICE:
        reason = PEOPLE_COUNTED_TWICE
    elif all(r.group_value is None for r in results):
        reason = NO_GROUP_VALUES
    left_out = data.get(LEFT_OUT_KEY)
    # An imported file's JSON is not this build's: a count that is not one is no count.
    if isinstance(left_out, dict) and all(
        isinstance(left_out.get(k), int) for k in ("records", "of", "not_linked", "no_value", "by_code")
    ):
        left_out = {**left_out, "variables": grouping_names(db, metric_def)}
    else:
        left_out = None
    return GroupsOfAResult(unavailable_reason=reason, left_out=left_out)


def compute_all_for_project(
    db: Session, project_id: int, stale_only: bool = False,
) -> dict:
    """Compute all metrics for a project. Returns summary dict."""
    query = db.query(MetricDefinition).filter(
        MetricDefinition.project_id == project_id,
    )
    if stale_only:
        query = query.filter(MetricDefinition.stale == True)

    # #2081: every measure ever looked at keeps its row; only the ones in use are worth the work.
    emptied = emptied_metric_ids(db, project_id)
    metrics = [m for m in query.order_by(MetricDefinition.sequence_order).all() if m.id not in emptied]

    computed = 0
    errors: list[dict] = []

    sibling_cache: dict = {}

    for metric_def in metrics:
        try:
            compute_metric(db, metric_def, _sibling_cache=sibling_cache)
            computed += 1
        except Exception as e:
            errors.append({
                "metric_id": metric_def.id,
                "name": metric_def.name,
                "error": str(e),
            })

    db.commit()
    return {"computed": computed, "errors": errors}


# ═══════════════════════════════════════════════════════════════════════════════
# Repair — results written before the own-dataset rule (#1313)
# ═══════════════════════════════════════════════════════════════════════════════

# The marker exactly as `compute_metric` serialises it into `result_data`.
_RECORD_SCORE_RULE_STAMP = json.dumps(
    {RECORD_SCORE_RULE_KEY: RECORD_SCORE_RULE_OWN_DATASET_ITEMS},
)[1:-1]


# The same for the grouping rule (row 62's 3c).
_GROUPING_RULE_STAMP = json.dumps({GROUPING_RULE_KEY: GROUPING_RULE_PERSON_AND_SHARED})[1:-1]


def metrics_lacking_grouping_rule(db: Session) -> list[int]:
    """THE gate of the grouping repair — ONE query, as `metrics_lacking_record_score_rule` below:
    every current metric grouped by a variable whose stored result an older build wrote."""
    return sorted(metric_id for (metric_id,) in (
        db.query(MetricDefinition.id)
        .join(ComputedResult, ComputedResult.metric_definition_id == MetricDefinition.id)
        .filter(
            MetricDefinition.grouping_column_id.isnot(None),
            or_(MetricDefinition.grouping_mode.is_(None),
                MetricDefinition.grouping_mode != "dataset"),
            MetricDefinition.metric_type != "domain_aggregate",   # never split by a variable
            MetricDefinition.stale == False,  # noqa: E712
            func.instr(ComputedResult.result_data, _GROUPING_RULE_STAMP) == 0,
        )
        .distinct()
        .all()
    ))


def repair_grouping_rule(db: Session, metric_ids) -> list[int]:
    """Mark out of date the grouped results this build would group differently; stamp the rest.
    Returns the metrics marked.

    🔴 **Quick compute serves a stored result whenever it is not stale**, so a chart of two surveys
    by a shared nominal variable would have gone on drawing the first survey alone. What moves:

    - a variable of the participant table groups records of another dataset: they were in no
      group, or (a variable group) in the group of their own variable of the same name;
    - a variable group's datasets are now paired by a nominal variable too.

    Marks only; recomputes nothing (startup must stay a few queries).
    """
    ids = sorted({int(i) for i in metric_ids})
    if not ids:
        return []
    from .staleness import _mark_metric_ids_stale

    moved = []
    cache: dict = {}
    old_cache: dict = {}
    for metric in db.query(MetricDefinition).filter(MetricDefinition.id.in_(ids)):
        over_a_group = metric.input_source_type == "dataset_domain"
        read = (
            _apply_decompose_filter(metric, _domain_member_column_ids(db, metric.input_source_id))
            if over_a_group else [metric.input_source_id]
        )
        anchors = [c for c in (metric.grouping_column_id, metric.grouping_column_id_2) if c]
        datasets_read = {d for (d,) in db.query(DatasetColumn.dataset_id)
                         .filter(DatasetColumn.id.in_(read))}
        of_a_person = {d for (d,) in db.query(Dataset.id).join(DatasetColumn)
                       .filter(DatasetColumn.id.in_(anchors),
                               Dataset.managed_kind == MANAGED_KIND_PARTICIPANTS)}
        if of_a_person and datasets_read - of_a_person:
            moved.append(metric.id)
        elif over_a_group and any(
            set(_resolve_grouping_siblings(db, a, read, _cache=cache))
            != set(_resolve_grouping_siblings(
                db, a, read, _cache=old_cache, types=frozenset({ColumnType.DEMOGRAPHIC})))
            for a in anchors
        ):
            moved.append(metric.id)

    settled = set(ids) - set(moved)
    for result in db.query(ComputedResult).filter(ComputedResult.metric_definition_id.in_(settled)):
        data = _parse_json(result.result_data)
        if isinstance(data, dict):
            result.result_data = json.dumps(
                {**data, GROUPING_RULE_KEY: GROUPING_RULE_PERSON_AND_SHARED})
        else:
            moved.append(result.metric_definition_id)   # unreadable: recomputing rewrites it
    db.flush()
    _mark_metric_ids_stale(db, moved)
    db.flush()
    return sorted(set(moved))


def metrics_lacking_record_score_rule(db: Session) -> list[int]:
    """THE gate of the #1313 repair — ONE query.

    Every current (not stale) variable-group metric with a stored result that
    carries no `record_score_rule` marker: a result an older build wrote. A
    settled install pays this query and nothing else, because every result this
    build writes carries the marker, and the repair either marks a metric stale
    (it drops out until it is recomputed, which writes the marker) or stamps it.
    A stale metric is left alone: recomputing it writes the marker, and
    `compute_metric` marks its tests then (#1039 a).
    """
    rows = (
        db.query(MetricDefinition.id)
        .join(ComputedResult, ComputedResult.metric_definition_id == MetricDefinition.id)
        .filter(
            MetricDefinition.input_source_type == "dataset_domain",
            MetricDefinition.stale == False,  # noqa: E712
            func.instr(ComputedResult.result_data, _RECORD_SCORE_RULE_STAMP) == 0,
        )
        .distinct()
        .all()
    )
    return sorted(metric_id for (metric_id,) in rows)


@dataclass
class RecordScoreRuleRepair:
    """What `repair_record_score_rule` did, by metric id."""
    # Their per-record scores move: marked stale, with their saved tests.
    marked_stale: list[int] = field(default_factory=list)
    # Their scores cannot move but a saved test's sample can: tests marked, stamped.
    tests_marked_for: list[int] = field(default_factory=list)
    # Nothing they produce can move: stamped, so the gate goes quiet.
    stamped: list[int] = field(default_factory=list)
    tests_marked: int = 0


def repair_record_score_rule(db: Session, metric_ids) -> RecordScoreRuleRepair:
    """Mark out of date what the own-dataset rule moves, for results an older build wrote.

    🔴 **Quick compute serves a metric's stored result whenever it is not stale**,
    and nothing marked these: a record score from before #1313 sits in the Data
    view, the correlations, the matrix and the R export (whose #958 note fires
    only when a column has NO scores), and a saved t-test or ANOVA keeps its
    sample. Per metric, from its group's metadata:

    - **Its record scores move** (a `ROW_SCORED_DOMAIN_TYPES` metric) when its
      items span two or more datasets (the old count was the group's whole
      width), or one item column holds no stored cell (the old count skipped it;
      decision D2). Marked stale, with its tests.
    - **Only a saved test's sample moves** when the old test resolver saw a
      different item set or rule: the whole group although the metric is
      decomposed (it never read `decompose_column_ids`), or a plain mean although
      the metric scores proportions — or the count changed, for a frequency
      metric (no record scores of its own). Its tests are marked; the metric is
      stamped, because its own numbers are what this build would write.
    - **Nothing moves** otherwise (one dataset, every item answered by someone, a
      mean). Stamped.

    A result whose JSON cannot be read is marked stale: recomputing rewrites it.
    Marks only; recomputes nothing (startup must stay a few queries).
    """
    from .staleness import mark_metric_tests_stale

    report = RecordScoreRuleRepair()
    ids = sorted({int(i) for i in metric_ids})
    if not ids:
        return report

    metrics = db.query(MetricDefinition).filter(MetricDefinition.id.in_(ids)).all()
    domain_ids = sorted({m.input_source_id for m in metrics})
    members: dict[int, list[int]] = defaultdict(list)
    for domain_id, member_id in (
        db.query(AnalysisDomainMember.domain_id, AnalysisDomainMember.member_id)
        .filter(
            AnalysisDomainMember.domain_id.in_(domain_ids),
            AnalysisDomainMember.member_type == "column",
        )
        .all()
    ):
        members[domain_id].append(member_id)
    member_ids = sorted({c for cols in members.values() for c in cols})
    column_dataset = dict(
        db.query(DatasetColumn.id, DatasetColumn.dataset_id)
        .filter(DatasetColumn.id.in_(member_ids))
        .all()
    ) if member_ids else {}
    # Member columns holding no stored cell — an index seek per column, not a scan.
    unanswered = {
        cid for (cid,) in
        db.query(DatasetColumn.id)
        .filter(
            DatasetColumn.id.in_(member_ids),
            ~exists().where(DatasetValue.column_id == DatasetColumn.id),
        )
        .all()
    } if member_ids else set()

    results_by_metric: dict[int, list[ComputedResult]] = defaultdict(list)
    for result in (
        db.query(ComputedResult)
        .filter(ComputedResult.metric_definition_id.in_(ids))
        .all()
    ):
        results_by_metric[result.metric_definition_id].append(result)

    for metric in metrics:
        group_columns = sorted(
            c for c in set(members.get(metric.input_source_id, [])) if c in column_dataset
        )
        items = _apply_decompose_filter(metric, group_columns)
        count_moves = (
            len({column_dataset[c] for c in items}) >= 2
            or any(c in unanswered for c in items)
        )
        child_metric_type, _ = _record_scoring_rule(metric)
        test_sample_moves = (
            count_moves
            or len(items) != len(group_columns)
            or child_metric_type != "mean"
        )
        parsed = [(r, _parse_json(r.result_data)) for r in results_by_metric[metric.id]]
        unreadable = any(not isinstance(data, dict) for _r, data in parsed)

        if unreadable or (count_moves and metric.metric_type in ROW_SCORED_DOMAIN_TYPES):
            metric.stale = True
            report.marked_stale.append(metric.id)
            continue
        if test_sample_moves:
            report.tests_marked_for.append(metric.id)
        else:
            report.stamped.append(metric.id)
        for result, data in parsed:
            if data.get(RECORD_SCORE_RULE_KEY) != RECORD_SCORE_RULE_OWN_DATASET_ITEMS:
                data[RECORD_SCORE_RULE_KEY] = RECORD_SCORE_RULE_OWN_DATASET_ITEMS
                result.result_data = json.dumps(data)

    db.flush()
    report.tests_marked = mark_metric_tests_stale(
        db, report.marked_stale + report.tests_marked_for,
    )
    db.flush()
    return report


# ═══════════════════════════════════════════════════════════════════════════════
# Tier 3 crosswalk — scale-score metric auto-creation (Task 1.4 / GAP 3.1)
# ═══════════════════════════════════════════════════════════════════════════════


def create_scale_score_metric(
    db: Session, domain: AnalysisDomain,
) -> tuple[MetricDefinition, bool]:
    """Create (or return existing) ungrouped scale-score metric for a variable group.

    Called by the Tier 3 crosswalk's `POST /analysis-domains/{id}/create-score-metric`
    endpoint AND by the portability import backfill in Task 1.9 (for legacy
    `.mmproject` files that predate the crosswalk).

    **Does NOT pre-validate cross-dataset pairing** — callers must do so. Router
    callers should call `assert_cross_dataset_members_are_paired` from
    `services/equivalence_validators.py` beforehand for a clean structured 409.
    Portability callers should catch any `ValueError` from this function
    (which propagates from `compute_metric`'s internal validator) and skip the
    domain with a warning. See directive Revision 5 for why pre-validation
    lives outside this service function.

    Returns (metric, computed) where:
    - metric: the persisted `MetricDefinition` (new or existing)
    - computed: True if the metric has fresh scores, False if compute failed

    **Locked field values** (see foot-gun and §2 item 43):
    - `origin="human"` — NOT `"auto"`. Setting `"auto"` would subject the metric
      to `services/metric_cleanup.py`'s weekly clean-up AND exclude it
      from R exports at `routers/export_r.py:1912`.
    - `origin_context="crosswalk_auto"` — UI filter key for AnalysisView's
      `(auto)` label + "Scale scores" collapsible group (§2 item 43).
    - `stale=True` on insert — cleared by `compute_metric` on success. If
      compute fails, the metric remains stale and the idempotency-on-stale
      recompute path fires correctly on retry.
    - `config` payload locked to `{"child_metric_type": "mean", "child_config": {},
      "aggregation": "mean"}` per directive GAP 3.1.
    """
    from sqlalchemy import func as sa_func
    from .scale_scores import SCALE_SCORE_CONFIG, scale_score_metrics

    # Idempotency: THE scale score, as every reader of it chooses it (#1177). It
    # was `.first()` over every ungrouped aggregate of the group, so a lookalike
    # quick compute made (the aggregate with some answers excluded) could be
    # returned — and recomputed — in place of the scale score the tabs read.
    existing = scale_score_metrics(db, domain.project_id, [domain.id]).get(domain.id)

    if existing is not None:
        if not existing.stale:
            return (existing, True)  # fresh, no-op
        # Stale existing: retry compute so the retry path from Phase 3.5's
        # "Create scale score manually" toast doesn't leave the researcher
        # in a degraded state (Revision 3 idempotency correction).
        try:
            compute_metric(db, existing)
            return (existing, True)
        except Exception as exc:
            logger.warning(
                "compute_metric failed for stale scale-score metric %d (%s): %s",
                existing.id, existing.name, exc,
            )
            return (existing, False)

    # Insert new. `config` is a Text column, not JSON — must json.dumps().
    # See foot-gun. Match pattern at backend/app/routers/metrics.py:335-348.
    config_json = json.dumps(SCALE_SCORE_CONFIG)

    max_order = (
        db.query(sa_func.max(MetricDefinition.sequence_order))
        .filter(MetricDefinition.project_id == domain.project_id)
        .scalar()
    ) or 0

    metric = MetricDefinition(
        project_id=domain.project_id,
        name=f"{domain.name} Score",
        metric_type="domain_aggregate",
        config=config_json,
        input_source_type="dataset_domain",
        input_source_id=domain.id,
        grouping_column_id=None,
        grouping_column_id_2=None,
        sequence_order=max_order + 1,
        origin="human",                    # NOT "auto" — see foot-gun
        origin_context="crosswalk_auto",   # UI filter key, see §2 item 43
        stale=True,                        # compute_metric clears on success
    )
    db.add(metric)
    db.flush()

    try:
        compute_metric(db, metric)
        # compute_metric sets metric.stale = False on success (metrics.py:1434)
        return (metric, True)
    except Exception as exc:
        logger.warning(
            "compute_metric failed for new scale-score metric %d (%s): %s",
            metric.id, metric.name, exc,
        )
        # Metric remains in session with stale=True. Caller commits both the
        # insert and the stale=True state. Idempotency retry picks it up.
        return (metric, False)


# ═══════════════════════════════════════════════════════════════════════════════
# Label resolution
# ═══════════════════════════════════════════════════════════════════════════════


def resolve_input_source_labels(
    db: Session, metrics: list[MetricDefinition],
) -> dict[tuple[str, int], str]:
    """Batch-resolve input_source_label for a list of metrics.

    Returns dict mapping (source_type, source_id) to label string.
    """
    if not metrics:
        return {}

    # Collect distinct (type, id) pairs
    column_ids: set[int] = set()
    domain_ids: set[int] = set()

    for m in metrics:
        if m.input_source_type == "dataset_column":
            column_ids.add(m.input_source_id)
        elif m.input_source_type == "dataset_domain":
            domain_ids.add(m.input_source_id)

    label_map: dict[tuple[str, int], str] = {}

    # Batch load column labels
    if column_ids:
        columns = (
            db.query(
                DatasetColumn.id, DatasetColumn.column_name,
                DatasetColumn.column_text, Dataset.name,
            )
            .join(Dataset)
            .filter(DatasetColumn.id.in_(column_ids))
            .all()
        )
        for col_id, col_name, col_text, ds_name in columns:
            # #575: honor the short name so a user's column rename reaches chart /
            # metric labels (this builder is the chart default), matching the
            # sibling builders that already prefer column_name.
            label_map[("dataset_column", col_id)] = f"{ds_name}: {col_name or col_text}"

    # Batch load domain labels
    if domain_ids:
        domains = (
            db.query(AnalysisDomain.id, AnalysisDomain.name)
            .filter(AnalysisDomain.id.in_(domain_ids))
            .all()
        )
        for dom_id, dom_name in domains:
            label_map[("dataset_domain", dom_id)] = dom_name

    return label_map
