"""Correlation computation service.

Provides functions for computing correlation matrices, scatter data, and
scatter matrix data for pairs of dataset columns or analysis domains.
"""

import math

from sqlalchemy.orm import Session

from ..models.dataset import DatasetColumn, DatasetValue, Dataset
from ..models.analysis_domain import AnalysisDomain
from ..models.row_score import RowScore
from .comparison_basis import list_correction_note
from .grouping import load_grouping_values
from .multiplicity import (
    CORRECTION_NONE,
    DEFAULT_LIST_CORRECTION,
    LIST_CORRECTIONS,
    adjust_p_values,
)
from .scale_scores import scale_score_metrics
from .undefined_stats import (
    INSUFFICIENT_N,
    NO_VARIANCE,
    SCORES_NOT_COMPUTED,
    finite_or_none,
)


# ── Data loading helpers ─────────────────────────────────────────────────────


def _load_column_vectors(
    db: Session,
    column_ids: list[int],
    project_id: int,
) -> tuple[dict[int, dict[int, float]], list[tuple[int, str, str]]]:
    """Load numeric values for multiple columns, keyed by (column_id, row_id).

    Returns:
        values: {column_id: {row_id: value_numeric}}
        column_info: [(id, short_label, full_label), ...]
    """
    # Get column metadata — validate project ownership
    columns = (
        db.query(DatasetColumn.id, DatasetColumn.column_name, DatasetColumn.column_text)
        .join(Dataset, DatasetColumn.dataset_id == Dataset.id)
        .filter(DatasetColumn.id.in_(column_ids), Dataset.project_id == project_id)
        .all()
    )
    col_map = {c.id: c for c in columns}

    # Preserve requested order
    column_info = []
    for cid in column_ids:
        c = col_map.get(cid)
        if c:
            label = c.column_name or c.column_text
            full = c.column_text
            column_info.append((c.id, label, full))

    valid_ids = [ci[0] for ci in column_info]
    if not valid_ids:
        return {}, []

    # Bulk load all numeric values
    rows = (
        db.query(
            DatasetValue.column_id,
            DatasetValue.row_id,
            DatasetValue.value_numeric,
        )
        .filter(
            DatasetValue.column_id.in_(valid_ids),
            DatasetValue.value_numeric.isnot(None),
        )
        .all()
    )

    values: dict[int, dict[int, float]] = {cid: {} for cid in valid_ids}
    for col_id, row_id, val in rows:
        values[col_id][row_id] = val

    return values, column_info


def _domain_score_metrics(db: Session, domain_ids: list[int], project_id: int):
    """The metrics whose `RowScore`s stand in for each group's per-record score —
    the ONE selection both `_load_domain_vectors` and `stale_score_domain_ids` use,
    so what is disclosed as out of date is exactly what was read.

    🔴 **One per group, THE scale score (#1177).** This was every ungrouped
    `domain_aggregate` of the group, merged per record with the last one winning,
    so a lookalike quick compute made beside it — the same aggregate with some
    answers excluded — was read as the scale score. `scale_scores` decides, and
    *Compute the scale score* refreshes the same metric.
    """
    return list(scale_score_metrics(db, project_id, domain_ids).values())


def stale_score_domain_ids(db: Session, domain_ids: list[int], project_id: int) -> list[int]:
    """The groups whose per-record scores were read from an OUT-OF-DATE metric.

    🔴 **Correlations, scatter and Comparisons read stored `RowScore`s and never
    recompute** (DEC-C: no compute inside a GET), so after a member's cells move the
    stored scores are served until the scale score is recomputed — and nothing on
    those tabs said so (#1168 R7, found 2026-10-10 by reading, reproduced by
    `test_saved_statistics_doors.py`). The payloads carry this list and the tabs
    name the groups beside the recompute action.

    Only metrics that HAVE rows count: a stale metric with none contributed nothing,
    and its group is reported as never computed instead.
    """
    stale = [m for m in _domain_score_metrics(db, domain_ids, project_id) if m.stale]
    if not stale:
        return []
    scored = {
        mid for (mid,) in db.query(RowScore.metric_definition_id)
        .filter(RowScore.metric_definition_id.in_([m.id for m in stale]))
        .distinct()
        .all()
    }
    return sorted({m.input_source_id for m in stale if m.id in scored})


def _load_domain_vectors(
    db: Session,
    domain_ids: list[int],
    project_id: int,
) -> tuple[dict[int, dict[int, float]], list[tuple[int, str, str]], set[int]]:
    """Load per-row domain scores for multiple domains.

    Uses pre-computed RowScore records (via domain_aggregate metrics).

    Returns:
        values: {domain_id: {row_id: score}}
        domain_info: [(id, short_label, full_label), ...]
        unscored: the domain ids with NO `RowScore` rows at all — never computed,
            as opposed to computed-and-empty. **A THIRD return value rather than
            an inference at the caller**, because "the vector is empty" is true of
            both and they have opposite remedies (#958 §6).
    """
    # Get domain metadata
    domains = (
        db.query(AnalysisDomain.id, AnalysisDomain.name)
        .filter(
            AnalysisDomain.id.in_(domain_ids),
            AnalysisDomain.project_id == project_id,
        )
        .all()
    )
    dom_map = {d.id: d for d in domains}

    domain_info = []
    for did in domain_ids:
        d = dom_map.get(did)
        if d:
            domain_info.append((d.id, d.name, d.name))

    valid_ids = [di[0] for di in domain_info]
    if not valid_ids:
        return {}, [], set()

    # Each group's scale score — one metric per group (#1177)
    metrics = _domain_score_metrics(db, valid_ids, project_id)

    metric_to_domain = {m.id: m.input_source_id for m in metrics}
    if not metric_to_domain:
        # No scale-score metric at all — nothing has been computed for any of
        # these groups, which is the same remedy as "computed nothing".
        return {}, domain_info, set(valid_ids)

    # Bulk load row scores
    scores = (
        db.query(
            RowScore.metric_definition_id,
            RowScore.dataset_row_id,
            RowScore.score,
        )
        .filter(
            RowScore.metric_definition_id.in_(list(metric_to_domain.keys())),
            RowScore.score.isnot(None),
        )
        .all()
    )

    values: dict[int, dict[int, float]] = {did: {} for did in valid_ids}
    for metric_id, row_id, score in scores:
        domain_id = metric_to_domain[metric_id]
        values[domain_id][row_id] = score

    # 🔴 **WHICH GROUPS HAVE NO `RowScore` ROWS AT ALL — a SEPARATE question from
    # "no usable values", and asking it is the whole of #958 §6's disclosure here.**
    # The load above filters `score IS NOT NULL`, so a group that was computed and
    # came out entirely missing is indistinguishable from one that was never
    # computed — and those have opposite remedies. One grouped COUNT settles it,
    # over the same bounded metric set, so it costs no scan of the scores.
    #
    # ⚠️ A group whose metric exists but has produced no rows counts as NOT
    # COMPUTED: `compute_metric` writes a `RowScore` per record, so an empty set
    # means it has not run (or its error-isolated row-score block failed), never
    # that every record was excluded.
    scored_metric_ids = {
        mid for (mid,) in db.query(RowScore.metric_definition_id)
        .filter(RowScore.metric_definition_id.in_(list(metric_to_domain.keys())))
        .distinct()
        .all()
    }
    computed_domains = {metric_to_domain[mid] for mid in scored_metric_ids}
    unscored = {did for did in valid_ids if did not in computed_domains}

    return values, domain_info, unscored


def _load_grouping_values(
    db: Session,
    group_column_id: int,
    row_ids: list[int],
    project_id: int | None = None,
) -> dict[int, str]:
    """Load group labels for rows from a demographic column.

    #384: delegates to the shared loader, which excludes recognized N/A values
    so they don't form a spurious color-group (missing rows fall to the default
    no-group color, as before).
    """
    return load_grouping_values(db, group_column_id, row_ids, project_id=project_id)


# ── Correlation matrix ───────────────────────────────────────────────────────

#: Why a pair has no correlation, for the CSV: the screen's own sentences
#: (`lib/stat-format.ts::REASON_TEXT`) in ASCII, since a CSV's encoding is guessed.
UNDEFINED_PAIR_CSV_TEXT = {
    INSUFFICIENT_N: "Too few values to compute this, after missing data was excluded.",
    NO_VARIANCE: "Every value here is identical, so this cannot be computed.",
    SCORES_NOT_COMPUTED: "This variable group's scale score has not been computed yet, so "
                         "there is nothing to correlate.",
}


def correlation_method_note(correction: str, family_size: int) -> str | None:
    """The CSV's sentence about its p-values, or None when no pair was tested. The
    screen's is `lib/list-correction.ts::listMethodNote`."""
    note = list_correction_note(correction, family_size, "pair", "pairs")
    if note is None:
        return None
    if family_size > 1 and correction != CORRECTION_NONE:
        return f"{note}; the table below shows r and the adjusted p."
    return f"{note}."


def compute_correlation_matrix(
    db: Session,
    project_id: int,
    column_ids: list[int],
    domain_ids: list[int],
    correlation_type: str,
    correction: str = DEFAULT_LIST_CORRECTION,
) -> dict:
    """Compute a full correlation matrix for selected columns or domains.

    Uses numpy for Pearson, scipy for Spearman. Handles pairwise deletion.

    🔴 **The matrix is a SET of tests, one per pair, so it is corrected as one (#1859,
    D413/D415).** `p` is the pair's own test and never moves; `p_adjusted` is what a star
    reads. The family is the pairs that were TESTED: one sharing fewer than three records,
    or holding a variable that does not vary, is not in it (Bonferroni multiplied by every
    pair until 2026-12-16). ⚠️ The correction takes the UNROUNDED p, and only then is each
    rounded for the wire.
    """
    import numpy as np

    if correction not in LIST_CORRECTIONS:
        raise ValueError(f"a correlation matrix cannot be corrected with {correction!r}")
    nothing = {"labels": [], "full_labels": [], "matrix": [],
               "correction": correction, "family_size": 0}

    # Load data vectors. ⚠️ `unscored` is EMPTY on the column path by construction:
    # a dataset column's values are the researcher's data, present or not, and
    # nothing about them is waiting to be computed.
    unscored: set[int] = set()
    if column_ids:
        values, var_info = _load_column_vectors(db, column_ids, project_id)
    elif domain_ids:
        values, var_info, unscored = _load_domain_vectors(db, domain_ids, project_id)
    else:
        return nothing

    if len(var_info) < 2:
        return nothing

    var_ids = [v[0] for v in var_info]
    labels = [v[1] for v in var_info]
    full_labels = [v[2] for v in var_info]
    k = len(var_ids)

    # Build pairwise correlation matrix
    matrix = [[None] * k for _ in range(k)]
    tested: list[tuple[dict, float]] = []  # each tested pair's cell and its UNROUNDED p

    for i in range(k):
        # Diagonal
        n_diag = len(values.get(var_ids[i], {}))
        matrix[i][i] = {"r": 1.0, "p": 0.0, "p_adjusted": None, "n": n_diag}

        for j in range(i + 1, k):
            vi = values.get(var_ids[i], {})
            vj = values.get(var_ids[j], {})

            # Pairwise: rows where both have values
            common_ids = set(vi.keys()) & set(vj.keys())
            n = len(common_ids)

            if n < 3:
                # #689: `r = 0.00, p = 1.00` is read as "measured, no
                # relationship". Three shared rows is the floor for a
                # correlation at all — say so instead.
                #
                # 🔴 **BUT SAY WHICH (#958 §6).** If either variable group's scale
                # score was never computed there are no shared rows for a reason
                # that has nothing to do with the researcher's data, and
                # INSUFFICIENT_N's sentence — *"Too few values … after missing
                # data was excluded"* — blames the data and offers a remedy that
                # cannot work. This is the ordinary state of a freshly imported
                # project, because the per-record scores are derived and are not
                # carried in the archive. ⚠️ Checked against `unscored`, never
                # against `n == 0`: a group that was computed and came out
                # entirely missing is INSUFFICIENT_N's case, and the two are
                # indistinguishable from the vector alone.
                reason = (
                    SCORES_NOT_COMPUTED
                    if var_ids[i] in unscored or var_ids[j] in unscored
                    else INSUFFICIENT_N
                )
                cell = {"r": None, "p": None, "p_adjusted": None, "n": n,
                        "undefined_reason": reason}
                matrix[i][j] = cell
                matrix[j][i] = cell
                continue

            x = np.array([vi[rid] for rid in common_ids])
            y = np.array([vj[rid] for rid in common_ids])

            if correlation_type == "spearman":
                from scipy.stats import spearmanr
                r_val, p_val = spearmanr(x, y)
            else:
                # Pearson
                r_val = float(np.corrcoef(x, y)[0, 1])
                # Compute p-value from t-distribution
                if abs(r_val) >= 1.0:
                    p_val = 0.0
                else:
                    from scipy.stats import t as t_dist
                    t_stat = r_val * math.sqrt((n - 2) / (1 - r_val ** 2))
                    p_val = float(2 * t_dist.sf(abs(t_stat), df=n - 2))

            if finite_or_none(r_val) is None or finite_or_none(p_val) is None:
                # A constant column: `np.corrcoef` divides by a zero standard
                # deviation and returns nan. The old cell claimed a measured
                # zero for "this variable does not vary, so it cannot covary
                # with anything" — a different fact, and a common one (an item
                # everyone answered identically, a flag that is all-1 after a
                # subgroup filter). Widened from isnan to isfinite: ±inf is the
                # same non-answer and would 500 under allow_nan=False.
                cell = {"r": None, "p": None, "p_adjusted": None, "n": n,
                        "undefined_reason": NO_VARIANCE}
                matrix[i][j] = cell
                matrix[j][i] = cell
                continue

            cell = {"r": round(float(r_val), 4), "p": round(float(p_val), 6), "n": n}
            tested.append((cell, float(p_val)))
            matrix[i][j] = cell
            matrix[j][i] = cell

    for (cell, _), adjusted in zip(tested, adjust_p_values([p for _, p in tested], correction)):
        cell["p_adjusted"] = round(adjusted, 6)

    return {
        "labels": labels,
        "full_labels": full_labels,
        "matrix": matrix,
        "correction": correction,
        "family_size": len(tested),
        "stale_domain_ids": (
            stale_score_domain_ids(db, var_ids, project_id) if not column_ids else []
        ),
    }


# ── Scatter data (single pair) ──────────────────────────────────────────────


def compute_scatter_data(
    db: Session,
    project_id: int,
    x_id: int,
    y_id: int,
    id_type: str,
    group_column_id: int | None,
) -> dict:
    """Compute scatter data for a single pair of variables."""
    if id_type == "column":
        values, var_info = _load_column_vectors(db, [x_id, y_id], project_id)
    else:
        # A scatter plots the points it has; with none it renders an empty plot
        # and carries no per-cell reason to hang the third value on.
        values, var_info, _unscored = _load_domain_vectors(db, [x_id, y_id], project_id)

    if len(var_info) < 2:
        return {"x_label": "", "y_label": "", "x": [], "y": [], "record_ids": [],
                "groups": None, "n": 0, "regression": _empty_regression(), "group_regressions": None}

    x_label = var_info[0][2]  # full label
    y_label = var_info[1][2]

    vx = values.get(var_info[0][0], {})
    vy = values.get(var_info[1][0], {})

    common_ids = sorted(set(vx.keys()) & set(vy.keys()))
    n = len(common_ids)

    x_vals = [vx[rid] for rid in common_ids]
    y_vals = [vy[rid] for rid in common_ids]

    # Group labels
    groups = None
    group_regressions = None
    if group_column_id and common_ids:
        group_map = _load_grouping_values(db, group_column_id, common_ids, project_id)
        groups = [group_map.get(rid, "") for rid in common_ids]

        # Per-group regressions
        group_data: dict[str, tuple[list[float], list[float]]] = {}
        for i, rid in enumerate(common_ids):
            g = group_map.get(rid, "")
            if g not in group_data:
                group_data[g] = ([], [])
            group_data[g][0].append(x_vals[i])
            group_data[g][1].append(y_vals[i])

        group_regressions = {}
        for g, (gx, gy) in group_data.items():
            if len(gx) >= 3:
                group_regressions[g] = _compute_regression(gx, gy)

    regression = _compute_regression(x_vals, y_vals) if n >= 3 else _empty_regression()

    return {
        "x_label": x_label,
        "y_label": y_label,
        "x": x_vals,
        "y": y_vals,
        "record_ids": common_ids,
        "groups": groups,
        "n": n,
        "regression": regression,
        "group_regressions": group_regressions if group_regressions else None,
        "stale_domain_ids": (
            stale_score_domain_ids(db, [x_id, y_id], project_id) if id_type != "column" else []
        ),
    }


# ── Scatter matrix (all pairs) ──────────────────────────────────────────────


def compute_scatter_matrix(
    db: Session,
    project_id: int,
    column_ids: list[int],
    domain_ids: list[int],
    id_type: str,
    group_column_id: int | None,
    max_variables: int,
) -> dict:
    """Compute scatter data for all lower-triangle pairs."""
    source_ids = column_ids if id_type == "column" else domain_ids
    truncated = len(source_ids) > max_variables
    source_ids = source_ids[:max_variables]

    if id_type == "column":
        values, var_info = _load_column_vectors(db, source_ids, project_id)
    else:
        values, var_info, _unscored = _load_domain_vectors(db, source_ids, project_id)

    if len(var_info) < 2:
        return {"labels": [], "full_labels": [], "pairs": [], "truncated": truncated}

    var_ids = [v[0] for v in var_info]
    labels = [v[1] for v in var_info]
    full_labels = [v[2] for v in var_info]

    # Collect all row_ids across all variables for group loading
    all_row_ids: set[int] = set()
    for vid in var_ids:
        all_row_ids.update(values.get(vid, {}).keys())

    group_map: dict[int, str] = {}
    if group_column_id and all_row_ids:
        group_map = _load_grouping_values(db, group_column_id, list(all_row_ids), project_id)

    pairs = []
    for i in range(len(var_ids)):
        for j in range(i + 1, len(var_ids)):
            vi = values.get(var_ids[i], {})
            vj = values.get(var_ids[j], {})
            common_ids = sorted(set(vi.keys()) & set(vj.keys()))
            n = len(common_ids)

            x_vals = [vi[rid] for rid in common_ids]
            y_vals = [vj[rid] for rid in common_ids]

            groups = None
            if group_column_id:
                groups = [group_map.get(rid, "") for rid in common_ids]

            regression = _compute_regression(x_vals, y_vals) if n >= 3 else _empty_regression()

            pairs.append({
                "x_index": i,
                "y_index": j,
                "x_label": full_labels[i],
                "y_label": full_labels[j],
                "x": x_vals,
                "y": y_vals,
                "record_ids": common_ids,
                "groups": groups,
                "n": n,
                "regression": regression,
            })

    return {
        "labels": labels,
        "full_labels": full_labels,
        "pairs": pairs,
        "truncated": truncated,
        "stale_domain_ids": (
            stale_score_domain_ids(db, var_ids, project_id) if id_type != "column" else []
        ),
    }


# ── Regression helper ────────────────────────────────────────────────────────


def _compute_regression(x: list[float], y: list[float]) -> dict:
    """Compute linear regression via scipy.stats.linregress.

    ⚠️ **Both degenerate directions were unhandled, and they fail differently**
    (#689, measured against scipy rather than reasoned about):

    * a constant **x** makes `linregress` **raise** ``ValueError`` — an
      unhandled 500 on the scatter surface whenever the horizontal variable
      does not vary;
    * a constant **y** returns ``slope=0.0`` with ``r=nan, p=nan`` — which then
      500s at response time under ``allow_nan=False``.

    Neither is exotic: a subgroup filter that leaves one value, an all-1 derived
    flag, an item everyone answered identically.
    """
    from scipy.stats import linregress

    try:
        result = linregress(x, y)
    except ValueError:
        # scipy's own message names the x case specifically.
        return _empty_regression(NO_VARIANCE)

    slope = finite_or_none(result.slope, 4)
    r_val = finite_or_none(result.rvalue, 4)
    p_val = finite_or_none(result.pvalue, 6)
    if slope is None or r_val is None or p_val is None:
        return _empty_regression(NO_VARIANCE)

    return {
        "slope": slope,
        "intercept": finite_or_none(result.intercept, 4),
        "r_squared": finite_or_none(result.rvalue ** 2, 4),
        "r": r_val,
        "p": p_val,
        "undefined_reason": None,
    }


def _empty_regression(reason: str = INSUFFICIENT_N) -> dict:
    """The scatter fallback when no line can be fitted (#689).

    Was all-zeros, which draws a flat line through the origin and reports
    `r = 0.00` — a fitted model, confidently claiming no relationship, where
    none was fitted at all.
    """
    return {
        "slope": None, "intercept": None, "r_squared": None,
        "r": None, "p": None, "undefined_reason": reason,
    }
