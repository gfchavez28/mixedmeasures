"""Group comparison computation service.

Provides batch computation of group comparisons (t-test, ANOVA,
Mann-Whitney U, Kruskal-Wallis) for multiple variables against
a grouping demographic column.
"""

import logging
import math
import statistics
from collections.abc import Iterable, Mapping
from dataclasses import dataclass
from functools import partial

import numpy as np
from sqlalchemy.orm import Session

from ..models.dataset import Dataset, DatasetColumn, DatasetValue, VALUE_NUMERIC_TYPES
from .comparison_basis import list_correction_note
from .correlations import _load_column_vectors, _load_domain_vectors, stale_score_domain_ids
from .grouping import MISSING_GROUP_LABEL, order_value_labels
from .metrics import COMPOSITE_SEPARATOR, _Z_975, _t_critical
from .multiplicity import (
    COMPARISON_CORRECTIONS,
    CORRECTION_NONE,
    DEFAULT_LIST_CORRECTION,
    adjust_p_values,
)
from .people_grouping import (
    NOT_BY_PERSON,
    PeopleRead,
    counted_twice,
    read_people,
    records_left_out,
    values_by_record,
)
from .scale_scores import scale_score_metrics
from .statistical_tests import (
    _classify_effect_cohens_d,
    _classify_effect_eta_squared,
    pooled_cohens_d,
)
from .assumption_checks import normality_check, variance_homogeneity_check
from .qq_plot import qq_summary
from .testable_groups import (
    MIN_VALUES_PER_GROUP_PARAMETRIC,
    MIN_VALUES_PER_GROUP_RANK,
    split_testable,
)
from .undefined_stats import (
    DEGENERATE,
    DOMAIN_SCORES_MISSING,
    DOMAIN_SCORES_NOT_COMPUTED,
    EMPTY_GROUP,
    FORMS_THE_GROUPS,
    INSUFFICIENT_GROUPS,
    INSUFFICIENT_N,
    MORE_THAN_TWO_GROUPS,
    NO_GROUP_VALUES,
    NO_VARIABLES,
    NO_VARIANCE,
    NOT_NUMERIC,
    PEOPLE_COUNTED_TWICE,
    finite_or_none,
)

logger = logging.getLogger(__name__)

# ── Effect size thresholds ──────────────────────────────────────────────────

# The 95% normal quantile for Cohen's d SE (Hedges & Olkin). Imported, never
# re-declared: this file used to hold its own `1.96` while `metrics.py` held
# another, so two CI computations in one app could drift apart on the same
# constant (#768, the #733 copies class). `_t_critical` already comes from the
# same module, so there is no new import edge.
_Z_CRIT_975 = _Z_975

RANK_BISERIAL_THRESHOLDS = {"small": 0.1, "medium": 0.3, "large": 0.5}


# ── How a Mann–Whitney p was computed (#1326 STAT-12, 1.5.9, D58) ─────────────
#
# 🔴 **The app takes R's rule, so the script's default `wilcox.test` IS the rule.**
# An EXACT p when neither group holds `MANN_WHITNEY_EXACT_MAX_N` or more values
# and no value is tied (anywhere in the combined sample); otherwise the
# tie-corrected normal approximation with a continuity correction, as before.
# scipy's own `method='auto'` goes exact only at 8 or fewer, so on tie-free
# 10 v 10 data the app printed .0376 where R and every R-based package (jamovi,
# JASP) print the exact .0355 — and the normal approximation overstates a
# tie-free p by 13–27% near .01 at these sizes. ⚠️ **scipy's `method='exact'`
# IGNORES ties silently** (on tied data it returns a p for an untied sample), so
# the tie check is the app's own, never scipy's. Measured, scipy 1.18.0.
#
# The method is chosen BY THE DATA, so it rides the result as `p_method` — the
# FIFTEENTH stated-basis member (`statistics.md` §2), mirrored in
# `frontend/src/lib/p-method.ts`; `test_mann_whitney_p_method.py` holds the two
# equal. Another test that gains a data-chosen p method takes these values.
MANN_WHITNEY_EXACT_MAX_N = 50
P_METHOD_EXACT = "exact"
P_METHOD_NORMAL_APPROXIMATION = "normal_approximation"

#: What the CSV prints in its `p method` column — words, never the wire key
#: (the #1323 `CORRECTION_CSV_LABEL` precedent: a file is read by people).
P_METHOD_CSV_LABEL = {
    P_METHOD_EXACT: "exact",
    P_METHOD_NORMAL_APPROXIMATION: "normal approximation, continuity-corrected",
}

#: #1543 (1.6.0): what the group-comparison CSV's `Note` column says about a row
#: whose test was not run — the screen's sentence for the same reason, held equal to
#: `frontend/src/lib/stat-format.ts::REASON_TEXT` by
#: `test_comparison_csv_notes_1543.py` (hand-mirrored; no codegen). Only the reasons
#: `_run_test` and the not-numeric arm can give a row.
TEST_OMITTED_CSV_TEXT = {
    EMPTY_GROUP: "No values in this group, after missing data was excluded.",
    INSUFFICIENT_N: "Too few values to compute this, after missing data was excluded.",
    DEGENERATE: "Too few distinct categories to compute this.",
    NO_VARIANCE: "Every value here is identical, so this cannot be computed.",
    NOT_NUMERIC: "This variable holds categories, not numbers, so it cannot be compared "
                 "across groups.",
    MORE_THAN_TWO_GROUPS: "A t-test compares two groups, and this comparison has more than "
                          "two that can be tested. Choose Auto or One-way ANOVA, or exclude "
                          "groups until two remain.",
    FORMS_THE_GROUPS: "This variable forms the groups, so it is not compared across them.",
    PEOPLE_COUNTED_TWICE: "This variable group covers datasets that share participants, so one "
                          "person would count more than once. Compare the variables of one "
                          "dataset instead.",
}


def untested_groups_note(groups: list[str] | None) -> str | None:
    """The screen's sentence for a row's left-out groups (#1329's `untested_groups`) —
    `frontend/src/lib/untested-groups.ts::untestedGroupsNote`, mirrored for the CSV
    (#1543) and held equal to it by `test_comparison_csv_notes_1543.py`."""
    if not groups:
        return None
    one = len(groups) == 1
    names = groups[0] if one else f"{', '.join(groups[:-1])} and {groups[-1]}"
    return (
        f"{names} {'has' if one else 'have'} only one value{'' if one else ' each'}, "
        f"so {'it is' if one else 'they are'} shown without an SD and left out of the tests."
    )


def mann_whitney_p_method(v1: list[float], v2: list[float]) -> str:
    """R's `wilcox.test` choice for two independent samples (D58).

    R: `exact <- (n.x < 50) && (n.y < 50)`, then the exact distribution only
    when the combined sample has no ties. A tie is two EQUAL values, which is
    what equal ranks are.
    """
    n1, n2 = len(v1), len(v2)
    if n1 >= MANN_WHITNEY_EXACT_MAX_N or n2 >= MANN_WHITNEY_EXACT_MAX_N:
        return P_METHOD_NORMAL_APPROXIMATION
    if len(set(v1) | set(v2)) < n1 + n2:
        return P_METHOD_NORMAL_APPROXIMATION
    return P_METHOD_EXACT


# ── Box-plot five-number summary (#522b) ───────────────────────────────────────

#: The quartile definition, STATED because several exist and they disagree on
#: small samples. Type 7 is R's `quantile()` default, and numpy's and pandas'.
#: VERIFIED against R's reference values rather than assumed:
#: `quantile(1:10, type=7)` gives 3.25 / 5.5 / 7.75, which is exactly what
#: `statistics.quantiles(method="inclusive")` returns.
QUARTILE_METHOD_TYPE7 = "type7_linear"

#: Whisker rule: Tukey's — each whisker reaches the most extreme observation
#: still within 1.5 x IQR of its hinge, and anything beyond is drawn as a point.
WHISKER_RULE_TUKEY = "tukey_1_5_iqr"

#: A pathological group (thousands of outliers) must not put thousands of points
#: on the wire or on the canvas. Past this the count is reported instead.
MAX_OUTLIERS_PER_GROUP = 50


def box_summary(values: list[float]) -> dict | None:
    """Five-number summary + Tukey whiskers + outliers for one group.

    ⚠️ The quartile METHOD and the whisker RULE ride the payload rather than
    being assumed by the client (the stated-basis family): a box plot is only
    interpretable if you know which convention drew it, and readers of a figure
    in a paper need to be told.

    ⚠️ **The trap to remember if this surface ever gains an R export**: R's
    `boxplot()` does NOT use `quantile(type=7)` — it uses `fivenum()`, i.e.
    Tukey HINGES, which differ on some sample sizes. Emitting a bare
    `boxplot(...)` alongside these numbers would put the tool and its own script
    in disagreement while each half looked right. Build the box from
    `quantile(x, type = 7)` instead. Today the comparisons panel is screen-only
    (no CSV, no Excel, and `export_r` emits saved StatisticalTest rows, not this
    panel), so nothing round-trips yet.
    """
    n = len(values)
    if n == 0:
        return None
    ordered = sorted(values)
    if n == 1:
        v = finite_or_none(ordered[0], 4)
        if v is None:
            return None
        return {
            "min": v, "q1": v, "median": v, "q3": v, "max": v,
            "whisker_low": v, "whisker_high": v, "outliers": [],
            "outliers_omitted": 0,
            "quartile_method": QUARTILE_METHOD_TYPE7,
            "whisker_rule": WHISKER_RULE_TUKEY,
        }

    q1_raw, med_raw, q3_raw = statistics.quantiles(ordered, n=4, method="inclusive")
    q1 = finite_or_none(q1_raw, 4)
    med = finite_or_none(med_raw, 4)
    q3 = finite_or_none(q3_raw, 4)
    if q1 is None or med is None or q3 is None:
        return None

    iqr = q3 - q1
    fence_lo = q1 - 1.5 * iqr
    fence_hi = q3 + 1.5 * iqr
    inside = [v for v in ordered if fence_lo <= v <= fence_hi]
    # `inside` is non-empty whenever iqr >= 0, because q1 and q3 are themselves
    # within the fences — but guard rather than reason, since a NaN input would
    # make every comparison False.
    whisker_low = finite_or_none(inside[0] if inside else ordered[0], 4)
    whisker_high = finite_or_none(inside[-1] if inside else ordered[-1], 4)

    out = [v for v in ordered if v < fence_lo or v > fence_hi]
    shown = [finite_or_none(v, 4) for v in out[:MAX_OUTLIERS_PER_GROUP]]
    shown = [v for v in shown if v is not None]
    return {
        "min": finite_or_none(ordered[0], 4),
        "q1": q1, "median": med, "q3": q3,
        "max": finite_or_none(ordered[-1], 4),
        "whisker_low": whisker_low,
        "whisker_high": whisker_high,
        "outliers": shown,
        "outliers_omitted": max(0, len(out) - len(shown)),
        "quartile_method": QUARTILE_METHOD_TYPE7,
        "whisker_rule": WHISKER_RULE_TUKEY,
    }


def _classify_effect_rank_biserial(r: float) -> str:
    r = abs(r)
    if r >= RANK_BISERIAL_THRESHOLDS["large"]:
        return "large"
    if r >= RANK_BISERIAL_THRESHOLDS["medium"]:
        return "medium"
    if r >= RANK_BISERIAL_THRESHOLDS["small"]:
        return "small"
    return "negligible"


def _classify_effect_epsilon_squared(eps2: float) -> str:
    """Classify epsilon-squared (ε²) — uses same thresholds as eta-squared."""
    return _classify_effect_eta_squared(eps2)


#: The `ci_method` of `_cohens_d_ci`'s interval: Hedges & Olkin's (1985) large-sample
#: NORMAL approximation to the sampling distribution of Cohen's d, SE =
#: √((n₁+n₂)/(n₁n₂) + d²/(2(n₁+n₂−2))). Minted for the joint display (D168.3), where
#: the survey strand's d carries it; a fifth `ci_method` module
#: (`test_ci_method_contract.py::_VOCABULARY_MODULES`). ⚠️ The group comparison's own
#: d interval (`_run_t_test` below) is the same computation and does not yet state it
#: on its wire.
CI_METHOD_HEDGES_OLKIN_D = "hedges_olkin_d"

#: #1782 (F-10) — the `effect_size_basis` of a `cohens_d`: the POOLED standard deviation
#: (`statistical_tests.py::pooled_cohens_d`, the one implementation). Cohen's d has more
#: than one denominator in use, and the t it sits beside is Welch's, which pools nothing,
#: so the result states it and the client names it from this, never from the type
#: (`frontend/src/lib/group-comparison-display.ts::EFFECT_BASES`, held equal by
#: `tests/test_effect_size_basis_1782.py`). A different denominator takes a NEW value.
EFFECT_SIZE_BASIS_POOLED_SD = "pooled_sd"


def _cohens_d_ci(d: float, n1: int, n2: int) -> tuple[float, float]:
    """Compute 95% CI for Cohen's d using Hedges & Olkin formula.

    Uses the normal quantile, which is standard for effect size CIs (the
    textbook writes it 1.96; `_Z_975` carries the exact value — #768).
    """
    se = math.sqrt((n1 + n2) / (n1 * n2) + d ** 2 / (2 * (n1 + n2 - 2)))
    return (round(d - _Z_CRIT_975 * se, 4), round(d + _Z_CRIT_975 * se, 4))


def _mean_ci(values: list[float]) -> tuple[float | None, float | None]:
    """Compute 95% CI for the mean using t-distribution.

    #1329 (D51): below two values there is no interval — `(None, None)`, never
    the zero-width `(m, m)` this returned, which read as a mean known exactly.
    """
    n = len(values)
    if n < 2:
        return (None, None)
    m = statistics.mean(values)
    se = statistics.stdev(values) / math.sqrt(n)
    t_crit = _t_critical(n - 1)
    return (round(m - t_crit * se, 4), round(m + t_crit * se, 4))


# ── Main computation ────────────────────────────────────────────────────────


def comparison_method_note(correction: str, family_size: int, *, with_d_interval: bool) -> str | None:
    """The CSV's line about its p-values (#1859), or None when no test ran. The interval of
    Cohen's d is each variable's own, so beside an adjusted p the file says so, as the code
    comparison's does of its difference (#1323 D3)."""
    note = list_correction_note(correction, family_size, "variable", "variables")
    if note is None:
        return None
    if family_size < 2 or correction == CORRECTION_NONE:
        return f"{note}."
    interval = " The interval of d is not adjusted." if with_d_interval else ""
    return f"{note}, and Sig reads the adjusted p.{interval}"


def _no_comparison(
    reason: str,
    group_column_label: str = "",
    groups: list[str] | None = None,
    correction: str = DEFAULT_LIST_CORRECTION,
    left_out: dict | None = None,
) -> dict:
    """An empty comparison that says why (#823c · #827 · #830b family).

    Every early return from `compute_group_comparison` used to be the same
    shapeless `rows: []`, so the client had nothing to render but a guess — and
    the guess it made ("The selected demographic may have fewer than 2 groups")
    is right for exactly ONE of the ways this happens. The reason is computable
    at each of them, and it is the only thing the researcher needs.
    """
    return {
        "groups": groups or [],
        "group_column_label": group_column_label,
        "rows": [],
        "correction": correction,
        "family_size": 0,
        "unavailable_reason": reason,
        "left_out": left_out,
    }


def _diagnose_no_rows(db: Session, project_id: int, domain_ids: list[int]) -> str:
    """Why a variable GROUP produced no per-row scores (#823c).

    Two states with different remedies: no scale-score metric exists at all
    (create one), or one exists and has never been computed (compute it). The
    researcher's undiscoverable fix for the second was to open Variable Groups
    and click a chip — nothing on the comparison screen said so.

    ⚠️ **Runs only on the failure path**, so the happy path pays nothing for it.
    ⚠️ **It must NOT compute the scores itself.** A GET that writes is the
    recompute-on-read hazard this codebase already decided against (DEC-C:
    SQLite lock races against the write-side sweep); the honest move is to name
    the action, and the client offers a button that calls the existing
    idempotent create-or-recompute endpoint.
    """
    if not domain_ids:
        return NO_VARIABLES
    # ⚠️ The SAME selection the loader read (#1177): a lookalike aggregate is not a
    # scale score, so a group holding only one has none — the remedy is to create.
    if not scale_score_metrics(db, project_id, domain_ids):
        return DOMAIN_SCORES_MISSING
    return DOMAIN_SCORES_NOT_COMPUTED


def _analysed_row_ids(values: dict[int, dict[int, float]], var_info: list[tuple]) -> set[int]:
    """The records holding a value of at least one of these variables."""
    return {row_id for vid, _, _ in var_info for row_id in values.get(vid, {})}


@dataclass(frozen=True)
class Grouping:
    """Who is compared with whom. Decided once, by ``_decide_groups``, for the comparison and for
    the R script that must reproduce it."""

    #: Each analysed record's group. An excluded group's records keep their name here.
    group_of: dict[int, str]
    #: The groups compared, in the app's order; their number chooses the test.
    groups: list[str]
    #: Which grouping variables answer for a person (`people_grouping`).
    people: PeopleRead = NOT_BY_PERSON
    #: Variables not compared, because one person would count more than once.
    refused: frozenset[int] = frozenset()
    #: Variables not compared, because they are what forms the groups.
    themselves: frozenset[int] = frozenset()
    left_out: dict | None = None


def _forming_the_groups(column_ids: Iterable[int], *grouping: int | None) -> frozenset[int]:
    """The variables compared that are the grouping itself (`FORMS_THE_GROUPS`)."""
    return frozenset(column_ids) & frozenset(g for g in grouping if g is not None)


def _decide_groups(
    db: Session,
    project_id: int,
    row_ids: set[int],
    grouping_column_id: int,
    grouping_column_id_2: int | None,
    exclude_groups: list[str] | None,
    records_of: Mapping[int, Iterable[int]] | None = None,
    themselves: frozenset[int] = frozenset(),
) -> Grouping:
    """The groups over these records — the ONE place they are decided, and so whether two of them
    mean a t-test.

    ``records_of`` is each variable GROUP's own records. Only a variable group can reach two
    datasets, so only one can count a person twice.
    """
    people = read_people(db, project_id, (grouping_column_id, grouping_column_id_2), row_ids)
    group_of = _load_grouping_map(
        db, grouping_column_id, grouping_column_id_2, list(row_ids), project_id, people,
    )
    excluded = set(exclude_groups or [])
    refused = counted_twice(
        records_of or {}, {r: g for r, g in group_of.items() if g and g not in excluded}, people)
    others = {r for v, records in (records_of or {}).items() if v not in refused for r in records}
    if refused and others:
        # A variable not compared decides nothing for the ones that are. Alone, it still shows
        # its groups, beside the reason.
        row_ids = others
        group_of = {r: g for r, g in group_of.items() if r in others}
    return Grouping(
        group_of=group_of,
        # #406: numeric group labels order numerically
        groups=[g for g in order_value_labels(set(g for g in group_of.values() if g))
                if g not in excluded],
        people=people,
        refused=refused,
        themselves=themselves,
        left_out=records_left_out(
            row_ids, group_of, people,
            _names_that_leave_out(db, grouping_column_id, grouping_column_id_2, people)),
    )


def _names_that_leave_out(
    db: Session, grouping_column_id: int, grouping_column_id_2: int | None, people: PeopleRead,
) -> list[str]:
    """The grouping variables a record must answer to be compared: the first always, the second
    where it answers for a person (elsewhere a blank there is a "(Missing)" group)."""
    if not people.column_ids:
        return []
    ids = [grouping_column_id]
    if grouping_column_id_2 in people.column_ids:
        ids.append(grouping_column_id_2)
    named = {
        cid: name or text or "" for cid, name, text in db.query(
            DatasetColumn.id, DatasetColumn.column_name, DatasetColumn.column_text,
        ).filter(DatasetColumn.id.in_(ids))
    }
    return [named[cid] for cid in ids if cid in named]


def compared_groups(
    db: Session,
    project_id: int,
    column_ids: list[int],
    domain_ids: list[int],
    grouping_column_id: int,
    grouping_column_id_2: int | None,
    exclude_groups: list[str] | None,
) -> Grouping:
    """Whom ``compute_group_comparison`` would compare, for the R export: the script's test must
    be chosen over the same groups (#1859's build), and refuse the same variables.

    ⚠️ Over the records that HOLD a value of these variables, never every record of the
    dataset: a question asked of two of three schools is a t-test in the app, and the
    script ran an ANOVA (p = .00145 against .00166).

    The record ids alone: an export asks once per saved comparison, and loading every
    value of ten variables over 40,000 records took 1.4 s each."""
    records_of: dict[int, Iterable[int]] = {}
    themselves: frozenset[int] = frozenset()
    if column_ids:
        owned = [cid for (cid,) in db.query(DatasetColumn.id)
                 .join(Dataset, DatasetColumn.dataset_id == Dataset.id)
                 .filter(DatasetColumn.id.in_(column_ids), Dataset.project_id == project_id)]
        themselves = _forming_the_groups(owned, grouping_column_id, grouping_column_id_2)

        def holding_a_value(of: list[int]) -> set[int]:
            return {rid for (rid,) in db.query(DatasetValue.row_id).filter(
                DatasetValue.column_id.in_(of), DatasetValue.value_numeric.isnot(None),
            ).distinct()}

        # The same two steps as `compute_group_comparison`: the variables really compared first.
        row_ids = (holding_a_value([c for c in owned if c not in themselves])
                   or (holding_a_value(owned) if themselves else set()))
    else:
        values, var_info, _ = _load_domain_vectors(db, domain_ids, project_id)
        row_ids = _analysed_row_ids(values, var_info)
        records_of = _records_of(values, var_info)
    if not row_ids:
        return Grouping({}, [])
    return _decide_groups(db, project_id, row_ids, grouping_column_id, grouping_column_id_2,
                          exclude_groups, records_of, themselves)


def _records_of(
    values: dict[int, dict[int, float]], var_info: list[tuple],
) -> dict[int, Iterable[int]]:
    return {vid: values.get(vid, {}).keys() for vid, _, _ in var_info}


def compute_group_comparison(
    db: Session,
    project_id: int,
    column_ids: list[int],
    domain_ids: list[int],
    grouping_column_id: int,
    grouping_column_id_2: int | None,
    test_type: str,
    include_effect_size_ci: bool,
    exclude_groups: list[str] | None = None,
    nonparametric: bool = False,
    correction: str = DEFAULT_LIST_CORRECTION,
    include_qq: bool = False,
) -> dict:
    """Compute group comparisons for all selected variables.

    Loads all data in batch, groups by demographic column in-memory,
    then runs t-test/ANOVA per variable.

    🔴 **The rows are a SET of tests, one per variable, so they are corrected as one
    (#1859, D413/D415).** A test's ``p`` is its variable's own and never moves;
    ``p_adjusted`` is what a star reads. The family is the variables whose test RAN: a
    refused row is not in it. ⚠️ The correction takes the UNROUNDED p, so the runners
    return it unrounded and each is rounded for the wire at the end, here. Tukey's pairs
    are already corrected inside their own variable and are not in this family.

    ⚠️ ``include_qq`` is OPT-IN, unlike every other diagnostic here, and the
    asymmetry is deliberate: `box_summary` and `normality_check` are O(1) in the
    group's size — about ten numbers each — while a QQ plot is O(n) points. On a
    2800-row dataset across five variables the unconditional version would build
    and serialize tens of thousands of pairs for the four chart types that never
    draw them. It is requested by the one panel that shows it.
    """
    if correction not in COMPARISON_CORRECTIONS:
        raise ValueError(f"a group comparison cannot be corrected with {correction!r}")
    nothing = partial(_no_comparison, correction=correction)

    # Determine source type
    if column_ids:
        values, var_info = _load_column_vectors(db, column_ids, project_id)
        source_type = "column"
    elif domain_ids:
        # ⚠️ The loader's third value is the domains with no `RowScore` rows at all
        # (#958 §6). This surface does NOT read it: it already distinguishes the two
        # causes one level up, per RESULT rather than per cell, through
        # `_domain_scores_reason` — `DOMAIN_SCORES_MISSING` when no scale-score
        # metric exists, `DOMAIN_SCORES_NOT_COMPUTED` when one does — and that
        # vocabulary drives the *Compute the scale score* button. Reading it here
        # would be a second derivation of a question already answered.
        values, var_info, _unscored = _load_domain_vectors(db, domain_ids, project_id)
        source_type = "domain"
    else:
        return nothing(NO_VARIABLES)

    if not var_info:
        return nothing(NO_VARIABLES)

    # Get grouping column label. #390: join Dataset.project_id so a foreign
    # column id can't resolve a label (defense-in-depth; matches correlations).
    def _label_of(column_id: int) -> str:
        col = (
            db.query(DatasetColumn.column_name, DatasetColumn.column_text)
            .join(Dataset, DatasetColumn.dataset_id == Dataset.id)
            .filter(DatasetColumn.id == column_id, Dataset.project_id == project_id)
            .first()
        )
        return (col.column_name or col.column_text or "") if col else ""

    # #2041: two groupings at once are named as the pair, as the page's menus and a saved
    # chart's name say it (`lib/groupings-tried.ts::pairName`), so the title, the pictures' and
    # the CSV's file names follow. It named the first alone, beside groups that name both.
    group_column_label = _label_of(grouping_column_id)
    if grouping_column_id_2 is not None and group_column_label:
        if second_label := _label_of(grouping_column_id_2):
            group_column_label = f"{group_column_label} × {second_label}"

    # #830(b): which of these variables can hold a number at all.
    #
    # A nominal column is a legitimate metric input (#371 — a frequency chart on
    # `School` is exactly right) and is offered in the same picker, so it reaches
    # this comparison from an ordinary selection. `_load_column_vectors` reads
    # `value_numeric`, which a nominal column has none of, so every group came
    # back n=0 — reported as `empty_group`, i.e. *"No values in this group, after
    # missing data was excluded"*, blaming the grouping and the missing data for
    # a type mismatch, once per group. The type is the reason and the type is
    # known here. ⚠️ Read `VALUE_NUMERIC_TYPES` (#399), never a hand-rolled list.
    non_numeric_ids: set[int] = set()
    if source_type == "column":
        non_numeric_ids = {
            cid for (cid, ctype) in db.query(DatasetColumn.id, DatasetColumn.column_type)
            .join(Dataset, DatasetColumn.dataset_id == Dataset.id)
            .filter(DatasetColumn.id.in_([v[0] for v in var_info]),
                    Dataset.project_id == project_id)
            .all()
            if ctype not in VALUE_NUMERIC_TYPES
        }

    # Row 62 (3b): a variable that forms the groups is not compared, so it does not decide whom
    # the others compare: answered by everyone, it turned a t-test of two schools into an ANOVA
    # of three. On its own it still shows its groups, beside the reason.
    themselves = (_forming_the_groups(column_ids, grouping_column_id, grouping_column_id_2)
                  if source_type == "column" else frozenset())
    all_row_ids = (_analysed_row_ids(values, [v for v in var_info if v[0] not in themselves])
                   or _analysed_row_ids(values, var_info))

    if not all_row_ids:
        # 🔴 #823(c). The grouping column has not been looked at yet, so any
        # sentence about its group count is a guess — and the one the client
        # used to print ("fewer than 2 groups") was exactly that. The variables
        # produced no rows; for a variable GROUP the reason is recoverable and
        # actionable, so recover it.
        return nothing(
            _diagnose_no_rows(db, project_id, domain_ids) if source_type == "domain"
            else NO_VARIABLES,
            group_column_label,
        )

    grouping = _decide_groups(
        db, project_id, all_row_ids, grouping_column_id, grouping_column_id_2, exclude_groups,
        _records_of(values, var_info) if source_type == "domain" else None, themselves,
    )
    group_map, unique_groups = grouping.group_of, grouping.groups
    # What a row says when it is not compared at all, whatever its values.
    not_compared = {vid: NOT_NUMERIC for vid in non_numeric_ids} | {
        vid: PEOPLE_COUNTED_TWICE for vid in grouping.refused} | {
        vid: FORMS_THE_GROUPS for vid in grouping.themselves}

    if len(unique_groups) < 2:
        # 🔴 #827. "Fewer than 2 groups" is true here only when the grouping
        # column HAS values on these rows. When it has none, the cause is that
        # the analysis and the grouping column do not share rows at all — the
        # cross-dataset case — and telling a researcher their 3-group variable
        # has fewer than 2 groups sends them to inspect data that is fine.
        return nothing(
            INSUFFICIENT_GROUPS if group_map else NO_GROUP_VALUES,
            group_column_label,
            unique_groups,
            left_out=grouping.left_out,
        )

    # Determine effective test type
    num_groups = len(unique_groups)
    effective_test = _resolve_test_type(test_type, num_groups, nonparametric=nonparametric)

    # Build comparison rows
    rows = []
    for var_id, label, full_label in var_info:
        var_values = {} if var_id in grouping.refused | grouping.themselves else values.get(var_id, {})

        # Split values by group
        grouped: dict[str, list[float]] = {g: [] for g in unique_groups}
        for row_id, val in var_values.items():
            g = group_map.get(row_id)
            if g and g in grouped:
                grouped[g].append(val)

        # Compute group stats
        group_stats = []
        for g in unique_groups:
            gvals = grouped[g]
            n = len(gvals)
            if n == 0:
                # #689: nobody in this group has a usable value. A mean of 0.0
                # with a zero-width CI is a measurement claim about people who
                # are not there — and `"median": None` already sat in this very
                # dict literal, so the module knew the convention and applied it
                # to one field out of five.
                group_stats.append({
                    "group": g, "n": 0, "mean": None, "sd": None,
                    "median": None, "ci_lower": None, "ci_upper": None,
                    "undefined_reason": not_compared.get(var_id, EMPTY_GROUP),
                })
                continue
            m = statistics.mean(gvals)
            # #1329 (D51): one value has no SD and no interval. The old `0.0`
            # read as a group whose every member answered alike.
            sd = round(statistics.stdev(gvals), 4) if n >= 2 else None
            mdn = statistics.median(gvals)
            if nonparametric:
                ci_lower, ci_upper = None, None
            else:
                ci_lower, ci_upper = _mean_ci(gvals)
            group_stats.append({
                "group": g, "n": n,
                "mean": round(m, 4), "sd": sd,
                "median": round(mdn, 4),
                "ci_lower": ci_lower, "ci_upper": ci_upper,
                # Why `sd` (and the interval) are absent, when they are.
                "undefined_reason": INSUFFICIENT_N if sd is None else None,
                # #522b — the box plot's five-number summary. Computed here
                # because the client never receives the raw values: it gets this
                # summary, so quartiles cannot be derived downstream.
                "box": box_summary(gvals),
                # #525 — the panel offers "use the non-parametric test" and never
                # said whether the data needs one. Computed regardless of the
                # toggle: that is the whole point of showing it.
                "normality": normality_check(gvals),
            })

        # Run statistical test. #566: when it does not run, the row carries WHY
        # — a blank delta/p/d with no explanation is indistinguishable from a
        # broken tool, and this is the single most common honest refusal
        # (a group left with fewer than 2 values after missing-data exclusion).
        test_result, test_omitted_reason = _run_test(
            grouped, unique_groups, effective_test, include_effect_size_ci,
            nonparametric=nonparametric,
        )
        # The row's own refusal follows the same rule: `_run_test` can only see
        # empty lists and reports EMPTY_GROUP, which is a claim about the data.
        if test_result is None and var_id in not_compared:
            test_omitted_reason = not_compared[var_id]

        # #1329 (D51): the groups this row SHOWS and its tests leave out — the
        # same function `_run_test` asks, with the same inputs, so the sentence
        # and the test cannot disagree about who was tested.
        _, untested_groups = split_testable(
            grouped, unique_groups,
            MIN_VALUES_PER_GROUP_RANK if nonparametric else MIN_VALUES_PER_GROUP_PARAMETRIC,
        )

        rows.append({
            "label": label,
            "full_label": full_label,
            "source_id": var_id,
            "source_type": source_type,
            "group_stats": group_stats,
            "test": test_result,
            "test_omitted_reason": test_omitted_reason,
            # #1329 (D51): shown in the table, left out of every test of this
            # row (too few values for it) — named, never silently absorbed.
            "untested_groups": untested_groups,
            # #525 — equal variances is a property of the COMPARISON, not of any
            # one group, so it rides the row rather than the group stats.
            "variance_homogeneity": variance_homogeneity_check(
                [grouped[g] for g in unique_groups], names=unique_groups
            ),
            # #525b — the QQ diagnostic is per-ROW for the same reason Levene is:
            # normality is a property of the model's residuals, not of any one
            # group. Opt-in because it is the only O(n) field in this payload.
            "qq": qq_summary({g: grouped[g] for g in unique_groups}) if include_qq else None,
        })

    # #1859: the tests that ran, corrected as the set they are, then rounded for the wire.
    tested = [row["test"] for row in rows if row["test"]]
    for test, adjusted in zip(tested, adjust_p_values([t["p"] for t in tested], correction)):
        test["p_adjusted"] = round(adjusted, 6)
        test["p"] = round(test["p"], 6)

    return {
        "groups": unique_groups,
        "group_column_label": group_column_label,
        "rows": rows,
        "correction": correction,
        "family_size": len(tested),
        # Present on EVERY response, `None` when rows were produced — the client
        # branches on rows, and a field that only sometimes exists invites a
        # consumer to infer its absence means something.
        "unavailable_reason": None,
        # Row 62 (3a): how many records are in no group, when the groups come from participants.
        "left_out": grouping.left_out,
        # #1168 R7 — the groups whose stored scale scores are out of date.
        "stale_domain_ids": (
            stale_score_domain_ids(db, [v[0] for v in var_info], project_id)
            if source_type == "domain" else []
        ),
    }


# ── Helpers ─────────────────────────────────────────────────────────────────


def _load_grouping_map(
    db: Session,
    grouping_column_id: int,
    grouping_column_id_2: int | None,
    row_ids: list[int],
    project_id: int | None = None,
    people: PeopleRead = NOT_BY_PERSON,
) -> dict[int, str]:
    """Load group labels for rows, optionally compositing two columns.

    #384: recognized N/A values are excluded (via values_by_record) so they
    don't form a spurious comparison group; rows missing a primary group are
    dropped by the `if g` filter in the caller, as truly-missing values already are.
    #390: ``project_id`` threads an ownership join through values_by_record
    (defense-in-depth — matches the correlations path).

    A variable in ``people.column_ids`` is read through each record's participant.
    """
    def read(column_id: int) -> dict[int, str]:
        return values_by_record(db, column_id, row_ids, people, project_id)

    primary = read(grouping_column_id)

    if not grouping_column_id_2:
        return primary

    # Secondary grouping — composite labels with " · " separator
    secondary = read(grouping_column_id_2)

    composite: dict[int, str] = {}
    for rid in set(primary.keys()) | set(secondary.keys()):
        p = primary.get(rid)
        s = secondary.get(rid)
        if p and s:
            composite[rid] = f"{p}{COMPOSITE_SEPARATOR}{s}"
        elif p and grouping_column_id_2 not in people.column_ids:
            # The RESIDUAL: a row with a primary group and no secondary value.
            # It used to be labelled with the bare primary name (#823l), which
            # in a crossed table sits directly beside `X · Under 45` and
            # `X · 45 and over` and reads as their MARGINAL TOTAL --
            # measured on GSS, `Associate/junior college` (n = 26) beside a true
            # marginal of 2,444. The rows are real and must not be dropped; what
            # was wrong is that nothing said which cell this was.
            #
            # The word comes from MISSING_GROUP_LABEL, never a literal: the
            # Excel export has labelled its own missing bucket since #506, and
            # two spellings of one concept is how an exported table and a
            # rendered one start disagreeing.
            composite[rid] = f"{p}{COMPOSITE_SEPARATOR}{MISSING_GROUP_LABEL}"
        # If only secondary, skip — primary grouping is required. And a second variable that
        # answers for a person leaves out whoever has no answer, as it does when it comes first:
        # an unfinished person is no group (the order of the two changed who was tested).

    return composite


def _resolve_test_type(test_type: str, num_groups: int, nonparametric: bool = False) -> str:
    """Resolve the effective test type based on group count and parametric preference."""
    if nonparametric:
        return "mann_whitney_u" if num_groups == 2 else "kruskal_wallis"
    if test_type == "auto":
        return "independent_t_test" if num_groups == 2 else "one_way_anova"
    if test_type == "t_test":
        return "independent_t_test"
    if test_type == "anova":
        return "one_way_anova"
    return "independent_t_test"


def _run_test(
    grouped: dict[str, list[float]],
    group_names: list[str],
    test_type: str,
    include_ci: bool,
    nonparametric: bool = False,
) -> tuple[dict | None, str | None]:
    """Run a statistical test, returning ``(result, omitted_reason)``.

    ⚠️ The result's ``p`` is UNROUNDED: ``compute_group_comparison`` corrects it as one of
    a set and then rounds both (#1859).

    Exactly one of the two is set. A bare ``None`` used to be the whole answer,
    which is #566: the row rendered blank delta/p/d cells and the researcher had
    no way to tell "refused to compute, honestly" from "broken". The reason now
    travels with the omission.

    **Why the reason is per-TEST rather than per-value.** Measured, not assumed:
    whenever an effect size is undefined here the statistic is non-finite too
    (both groups constant ⇒ Welch t = ±inf or nan, ANOVA F likewise), so there
    is no case where a test is half-defined. One reason per omitted test covers
    every case, and the row-level field is what the screen and the CSV read.
    """
    # Rank tests need ≥1 value per group, the variance-based ones ≥2. #1329
    # (D51): every runner below receives ONLY the groups that clear that bar —
    # the F, Tukey and the Welch t alike — so a one-value group cannot be in one
    # of them and out of another (the F dropped it while its own Tukey kept it).
    min_per_group = MIN_VALUES_PER_GROUP_RANK if nonparametric else MIN_VALUES_PER_GROUP_PARAMETRIC
    arrays = [grouped[g] for g in group_names]
    if len([a for a in arrays if a]) < 2:
        return None, EMPTY_GROUP
    testable, _untested = split_testable(grouped, group_names, min_per_group)
    if len(testable) < 2:
        return None, INSUFFICIENT_N
    # #1856 (1.8.1): a t-test compares two groups. A CHOSEN one over more than two
    # testable groups is refused, as the saved t-test refuses it and as R does; it
    # took the first two in display order and named neither them nor the rest.
    # Asked after `split_testable`, so a third group left out for holding one value
    # does not block it. `auto` never reaches this: it picks the ANOVA at 3+.
    if test_type == "independent_t_test" and len(testable) > 2:
        return None, MORE_THAN_TWO_GROUPS

    if test_type == "independent_t_test":
        result = _run_t_test(grouped, testable, include_ci)
    elif test_type == "one_way_anova":
        result = _run_anova(grouped, testable, include_ci)
    elif test_type == "mann_whitney_u":
        result = _run_mann_whitney(grouped, testable)
    elif test_type == "kruskal_wallis":
        result = _run_kruskal_wallis(grouped, testable)
    else:
        return None, DEGENERATE

    if result is None:
        return None, NO_VARIANCE

    # ── The finiteness chokepoint ────────────────────────────────────────────
    # ONE check for all four runners rather than four copies, and it covers a
    # runner added later. Measured, all on real scipy calls:
    #   Welch t   constant groups, different means -> -inf ; same mean -> nan
    #   ANOVA F   internally-constant groups       ->  inf ; all equal  -> nan
    #   Kruskal H all values identical             ->  nan  (the NON-parametric
    #             path, i.e. the robust alternative a researcher switches to
    #             after the first failure, fails the same way)
    #   Mann-Whitney p all values identical        ->  nan under scipy 1.18 (it
    #             was 1.0 under 1.17 — NOT safe by construction; `statistics.md` §1)
    # A non-finite number here is not a bad value, it is a 500: starlette's
    # JSONResponse renders with allow_nan=False and raises at RESPONSE time.
    for key in ("statistic", "p", "df", "df2", "effect_size"):
        value = result.get(key)
        if value is not None and finite_or_none(value) is None:
            logger.warning(
                "Non-finite %s from %s; reporting the test as undefined", key, test_type,
            )
            return None, NO_VARIANCE

    return result, None


def _run_t_test(
    grouped: dict[str, list[float]],
    group_names: list[str],
    include_ci: bool,
) -> dict | None:
    """Run Welch's t-test for 2-group comparison."""
    from scipy.stats import ttest_ind

    # `_run_test` hands this exactly the two testable groups: it refuses more
    # (#1856), so no group is ever passed over here.
    if len(group_names) < 2:
        return None

    g1, g2 = group_names[0], group_names[1]
    v1, v2 = grouped[g1], grouped[g2]

    if len(v1) < 2 or len(v2) < 2:
        return None

    t_stat, p_value = ttest_ind(v1, v2, equal_var=False)

    n1, n2 = len(v1), len(v2)
    m1, m2 = statistics.mean(v1), statistics.mean(v2)
    s1, s2 = statistics.stdev(v1), statistics.stdev(v2)

    # Welch-Satterthwaite degrees of freedom
    se1_sq = s1 ** 2 / n1
    se2_sq = s2 ** 2 / n2
    if se1_sq + se2_sq > 0:
        denom = se1_sq ** 2 / (n1 - 1) + se2_sq ** 2 / (n2 - 1)
        df = (se1_sq + se2_sq) ** 2 / denom if denom > 0 else n1 + n2 - 2
    else:
        df = n1 + n2 - 2
    if not math.isfinite(df):
        df = n1 + n2 - 2

    # Cohen's d (pooled SD) — single-sourced with the saved-test path, which
    # carried a byte-identical copy of this block (#733: a copy propagates a
    # defect verbatim, it does not merely drift). Unreachable-by-construction
    # here now that a non-finite t has already returned, but the helper is the
    # thing both callers share.
    cohens_d = pooled_cohens_d(m1, s1, n1, m2, s2, n2)
    if cohens_d is None:
        return None

    ci_lower, ci_upper = None, None
    if include_ci:
        ci_lower, ci_upper = _cohens_d_ci(cohens_d, n1, n2)

    return {
        "test_type": "independent_t_test",
        "statistic": round(float(t_stat), 4),
        "df": round(float(df), 4),
        "p": float(p_value),
        "effect_size": round(cohens_d, 4),
        "effect_size_type": "cohens_d",
        # #1782 (F-10): the denominator this d was computed on, stated beside it —
        # beside a WELCH t, which pools nothing (`statistics.md` §2's 17th member).
        "effect_size_basis": EFFECT_SIZE_BASIS_POOLED_SD,
        "effect_size_label": _classify_effect_cohens_d(cohens_d),
        "effect_size_ci_lower": ci_lower,
        "effect_size_ci_upper": ci_upper,
    }


def _run_anova(
    grouped: dict[str, list[float]],
    group_names: list[str],
    include_ci: bool,
) -> dict | None:
    """Run one-way ANOVA (with Tukey's post hoc) over ``group_names``.

    #1329 (D51): ``group_names`` are the TESTABLE groups — `_run_test` passes
    only what `split_testable` returns — and the F and Tukey both read exactly
    them. The F used to filter one-value groups here while `_run_post_hoc` was
    handed every group, so one row carried two models.
    """
    from scipy.stats import f_oneway

    arrays = [grouped[g] for g in group_names]
    if len(arrays) < 2:
        return None

    f_stat, p_value = f_oneway(*arrays)

    # Compute eta-squared
    all_vals = [v for arr in arrays for v in arr]
    grand_mean = statistics.mean(all_vals)
    ss_between = sum(
        len(arr) * (statistics.mean(arr) - grand_mean) ** 2
        for arr in arrays
    )
    ss_total = sum((v - grand_mean) ** 2 for v in all_vals)
    # ⚠️ `ss_total == 0` means every value in every group is identical. The old
    # `if ss_total > 0 else 0.0` guarded eta-squared only, and the omega term
    # below divides by `(ss_total + ms_within)` — which is 0 + 0 — so this case
    # raised ZeroDivisionError, an unhandled 500, NOT the "eta = 0.0" the issue
    # described. The finiteness guard above already returned for it; this stays
    # as the explicit statement of the invariant the omega line depends on.
    if ss_total <= 0:
        return None
    eta_squared = ss_between / ss_total

    total_n = sum(len(arr) for arr in arrays)
    k = len(arrays)
    df_between = k - 1
    df_within = total_n - k

    # Omega-squared (less biased than eta-squared)
    ss_within = ss_total - ss_between
    ms_within = ss_within / df_within if df_within > 0 else 0
    omega_sq = max((ss_between - df_between * ms_within) / (ss_total + ms_within), 0.0)

    # Post-hoc pairwise comparisons (Tukey HSD)
    post_hoc = None
    post_hoc_error = False
    try:
        post_hoc = _run_post_hoc(grouped, group_names)
    except Exception:
        logger.warning("Post-hoc computation failed for ANOVA", exc_info=True)
        post_hoc_error = True

    result = {
        "test_type": "one_way_anova",
        "statistic": round(float(f_stat), 4),
        "df": float(df_between),
        "df2": float(df_within),
        "p": float(p_value),
        "effect_size": round(eta_squared, 4),
        "effect_size_type": "eta_squared",
        "effect_size_label": _classify_effect_eta_squared(eta_squared),
        "omega_squared": round(omega_sq, 4),
        # #742: omega-squared gets its OWN label. Both comparison surfaces
        # DISPLAY omega and were printing the eta-derived word beside it — and
        # omega <= eta always, so any pair straddling a threshold read e.g.
        # "omega^2 = 0.14 (large)" when 0.14 is the boundary eta cleared and
        # omega did not. Same classifier because both are the proportion of
        # variance explained on one scale, so Cohen's benchmarks apply to each.
        "omega_squared_label": _classify_effect_eta_squared(omega_sq),
        "post_hoc": post_hoc,
        "effect_size_ci_lower": None,
        "effect_size_ci_upper": None,
    }
    if post_hoc_error:
        result["post_hoc_error"] = True
    return result


def _run_post_hoc(
    grouped: dict[str, list[float]],
    group_names: list[str],
) -> dict | None:
    """Run Tukey HSD post-hoc pairwise comparisons."""
    from statsmodels.stats.multicomp import pairwise_tukeyhsd

    values_array = []
    labels_array = []
    for g in group_names:
        for v in grouped[g]:
            values_array.append(v)
            labels_array.append(g)

    if len(values_array) < 3:
        return None

    result = pairwise_tukeyhsd(
        np.array(values_array), np.array(labels_array),
    )

    k = len(result.groupsunique)
    expected_pairs = k * (k - 1) // 2
    if len(result.meandiffs) != expected_pairs:
        logger.warning(
            "Post-hoc result length mismatch: expected %d pairs for %d groups, got %d",
            expected_pairs, k, len(result.meandiffs),
        )
        return None

    comparisons = []
    for i in range(len(result.groupsunique)):
        for j in range(i + 1, len(result.groupsunique)):
            idx = i * len(result.groupsunique) - i * (i + 1) // 2 + (j - i - 1)
            comparisons.append({
                "group_a": str(result.groupsunique[i]),
                "group_b": str(result.groupsunique[j]),
                "mean_diff": round(float(result.meandiffs[idx]), 4),
                "p": round(float(result.pvalues[idx]), 4),
                "ci_lower": round(float(result.confint[idx, 0]), 4),
                "ci_upper": round(float(result.confint[idx, 1]), 4),
            })

    return {
        "post_hoc_method": "tukey_hsd",
        "comparisons": comparisons,
    }


def _run_mann_whitney(
    grouped: dict[str, list[float]],
    group_names: list[str],
) -> dict | None:
    """Run Mann-Whitney U test for 2-group non-parametric comparison."""
    from scipy.stats import mannwhitneyu

    if len(group_names) < 2:
        return None

    g1, g2 = group_names[0], group_names[1]
    v1, v2 = grouped[g1], grouped[g2]

    if len(v1) < 1 or len(v2) < 1:
        return None

    # #1326 STAT-12 (D58): R's rule, decided by the app — never scipy's `auto`
    # (exact only at ≤ 8) and never scipy's `exact` on tied data (it ignores
    # the ties). `asymptotic` keeps scipy's tie correction and continuity
    # correction, which is what R's `wilcox.test` applies off the exact arm.
    p_method = mann_whitney_p_method(v1, v2)
    u_stat, p_value = mannwhitneyu(
        v1, v2, alternative='two-sided',
        method='exact' if p_method == P_METHOD_EXACT else 'asymptotic',
    )

    n1, n2 = len(v1), len(v2)
    # Rank-biserial correlation as effect size
    r = float(1 - (2 * u_stat) / (n1 * n2))

    return {
        "test_type": "mann_whitney_u",
        "statistic": round(float(u_stat), 4),
        # #1735: no "df" — a rank-sum U has no degrees of freedom (R's
        # `wilcox.test` reports none). It carried n1 + n2 − 2, a t-test's.
        "p": float(p_value),
        # D58 — chosen by the data, so stated (the fifteenth stated-basis member).
        "p_method": p_method,
        "effect_size": round(r, 4),
        "effect_size_type": "rank_biserial_r",
        "effect_size_label": _classify_effect_rank_biserial(r),
        "effect_size_ci_lower": None,
        "effect_size_ci_upper": None,
    }


def _run_kruskal_wallis(
    grouped: dict[str, list[float]],
    group_names: list[str],
) -> dict | None:
    """Run Kruskal-Wallis H test for 3+ group non-parametric comparison."""
    from scipy.stats import kruskal

    arrays = [grouped[g] for g in group_names if len(grouped[g]) >= 1]
    if len(arrays) < 2:
        return None

    h_stat, p_value = kruskal(*arrays)

    k = len(arrays)
    n = sum(len(a) for a in arrays)
    # Epsilon-squared, Tomczak & Tomczak (2014): E²_R = H / ((n² − 1) / (n + 1)),
    # which is H / (n − 1) (#1327). With scipy's tie-corrected H it is EXACTLY the
    # one-way η² of the RANKS (between-group over total sum of squares), so it lies
    # in [0, 1] by construction and needs no clamp. The formula this replaced,
    # (H − k + 1) / (n − 1), was neither ε² nor η²_H — (H − k + 1) / (n − k), which
    # divides by zero when every group holds one value, a size this test accepts.
    # n ≥ 2 here: two or more arrays, each with a value.
    eps2 = float(h_stat) / (n - 1)

    return {
        "test_type": "kruskal_wallis",
        "statistic": round(float(h_stat), 4),
        "df": float(k - 1),
        "p": float(p_value),
        "effect_size": round(eps2, 4),
        "effect_size_type": "epsilon_squared",
        "effect_size_label": _classify_effect_epsilon_squared(eps2),
        "effect_size_ci_lower": None,
        "effect_size_ci_upper": None,
    }
