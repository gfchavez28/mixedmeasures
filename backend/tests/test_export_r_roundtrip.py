"""End-to-end R-export round-trip: does the exported script, run in real R,
reproduce the numbers the tool itself computes?

`test_export_r_runnable.py` is *parse-only* — it proves the emitted `.R` is
syntactically valid R (no BOM, CRAN mirror set, factor-coercion helper applied).
It never runs the script, never loads the CSV, and never compares R's output
back to the tool. This test closes that gap for the full statistical surface:

  1. Seed one dataset (32-row mtcars + 4 complete ordinal Likert items) plus the
     metric / statistical-test / material rows that drive each export emission.
  2. Compute the TOOL's results via the same services the analysis views use
     (compute_group_comparison / compute_correlation_matrix /
     compute_cross_tabulation / compute_statistical_test / compute_metric).
  3. Export → unzip the real `.R` + `.csv`.
  4. In R: `source()` the ACTUAL exported script (proving it runs to completion —
     packages load, CSV parses, every stat computes — strictly stronger than
     parse-only), then emit R's computed numbers on stdout for capture.
  5. Assert R ≈ tool within tolerance.

Capture strategy: after `source()`, reuse the objects the exported script leaves
in the global env (`aov_result`, `cor_vars`, `cross_tab`, `sh_r`/`sh_sb`,
`domain_means`) rather than parsing R's verbose auto-print. Calls the script
makes without assigning (t.test, kruskal.test, mean/sd, table) are re-run with
the identical expression — `source()` already proved each runs.

Coverage (every statistical output the export can emit):
  - Welch's t-test (t, df)            exact
  - One-way ANOVA (F, df)             exact
  - Tukey HSD post-hoc (diff, p)      exact
  - Pearson correlation (r)           exact
  - Spearman correlation (r)          exact
  - Chi-square (X^2, df)              exact
  - Cramer's V                        exact
  - Kruskal-Wallis (H, df)            exact (the script emits no epsilon^2 — #1187; unit-anchored)
  - Mann-Whitney U (W, p)             exact (2-group non-param; wilcox.test defaults == scipy.stats.mannwhitneyu)
  - Cronbach's alpha                  exact on COMPLETE data (listwise == pairwise == psych::alpha)
  - Split-half r + Spearman-Brown     exact (both use odd-even split)
  - mean / sd                         exact
  - frequency distribution (counts)   exact
  - domain-aggregate scale score      exact (mean of per-column means)

The export branches the non-parametric path by effective group count (N/A-aware,
matching the tool): 2 groups -> `wilcox.test` (Mann-Whitney), 3+ -> `kruskal.test`.
Both branches are exercised here (mpg by am = 2 groups, mpg by cyl = 3 groups).
The script computes no KW epsilon-squared yet (#1187 — it is Tomczak & Tomczak's
H/(n-1) since #1327, unit-anchored in test_comparisons.py against the rank eta^2),
and the MCAR test diverges from R by design; neither is asserted equal here.

Gated on Rscript like the runnable test; skips cleanly when R is absent.
"""
import os

os.environ["MM_DATABASE_PATH"] = ":memory:"

import asyncio
import io
import json
import re
import subprocess
import tempfile
import zipfile
from pathlib import Path

import pytest

from app.models.project import Project
from app.models.user import User
from app.models.dataset import Dataset, DatasetColumn, DatasetRow, DatasetValue
from app.models.analysis_domain import AnalysisDomain, AnalysisDomainMember
from app.models.metric import MetricDefinition
from app.models.statistical_test import StatisticalTest
from app.models.materials import MaterialCollection, Material
from app.routers.export_r import export_r_data
from tests import r_support
from app.services.comparisons import compute_group_comparison
from app.services.correlations import compute_correlation_matrix
from app.services.cross_tabulation import compute_cross_tabulation
from app.services.statistical_tests import compute_statistical_test
from app.services.metrics import compute_metric
from app.services.undefined_stats import MORE_THAN_TWO_GROUPS

from tests.conftest import MTCARS

PID = 900
DSID = 900
MPG, HP, WT, DISP, CYL, AM = 9001, 9002, 9003, 9004, 9005, 9006
Q1, Q2, Q3, Q4 = 9011, 9012, 9013, 9014
SCALE_COLS = [Q1, Q2, Q3, Q4]
# #537: ordinals whose codes differ from their 1..K factor POSITIONS — the
# degenerate-fixture rule: every other scale here is 1..N, where positional
# coercion coincides with the codes and can't catch the regression.
ZB, GAP = 9021, 9022
ZB_LABELS = ["None", "A little", "Some", "A lot"]        # codes 0..3
GAP_LABELS = ["Never", "Rarely", "Often", "Always"]      # codes 1,2,4,5
GAP_CODES = [1, 2, 4, 5]
# #533: an identifier column with LEADING-ZERO ids — the degenerate fixture
# where character and numeric reads disagree ("007" numeric-guesses to 7).
IDC = 9031


def _likert(row_idx: int, item: int) -> int:
    """Deterministic, correlated, complete 1..5 Likert values (no NAs)."""
    latent = (row_idx % 5) + 1
    v = latent + ((row_idx + item) % 3) - 1
    return max(1, min(5, v))


def _seed(db):
    db.add(Project(id=PID, name="R Roundtrip", user_id=1))
    db.flush()
    db.add(Dataset(id=DSID, project_id=PID, name="combined"))
    db.flush()

    numeric = [(MPG, "mpg"), (HP, "hp"), (WT, "wt"), (DISP, "disp")]
    nominal = [(CYL, "cyl"), (AM, "am")]
    order = 0
    for cid, code in numeric:
        db.add(DatasetColumn(id=cid, dataset_id=DSID, column_code=code,
                             column_name=code, column_text=code,
                             column_type="numeric", sequence_order=order,
                             display_order=order))
        order += 1
    for cid, code in nominal:
        db.add(DatasetColumn(id=cid, dataset_id=DSID, column_code=code,
                             column_name=code, column_text=code,
                             column_type="nominal", sequence_order=order,
                             display_order=order))
        order += 1
    labels = json.dumps(["1", "2", "3", "4", "5"])
    for cid, code in [(Q1, "Q1"), (Q2, "Q2"), (Q3, "Q3"), (Q4, "Q4")]:
        db.add(DatasetColumn(id=cid, dataset_id=DSID, column_code=code,
                             column_name=code, column_text=code,
                             column_type="ordinal", scale_labels=labels,
                             sequence_order=order, display_order=order))
        order += 1
    # #537: a 0-based and a gapped scale (SPSS-import shapes, #28 D2)
    db.add(DatasetColumn(id=ZB, dataset_id=DSID, column_code="zb",
                         column_name="zb", column_text="zb",
                         column_type="ordinal",
                         scale_labels=json.dumps(ZB_LABELS),
                         scale_values=json.dumps([0, 1, 2, 3]),
                         sequence_order=order, display_order=order))
    order += 1
    db.add(DatasetColumn(id=GAP, dataset_id=DSID, column_code="gap",
                         column_name="gap", column_text="gap",
                         column_type="ordinal",
                         scale_labels=json.dumps(GAP_LABELS),
                         scale_values=json.dumps(GAP_CODES),
                         sequence_order=order, display_order=order))
    order += 1
    # #533: identifier column — must ride the export as a character join key
    # (never a stats input, never numeric-guessed).
    db.add(DatasetColumn(id=IDC, dataset_id=DSID, column_code="pid",
                         column_name="pid", column_text="pid",
                         column_type="identifier",
                         sequence_order=order, display_order=order))
    order += 1
    db.flush()

    vid = 0
    for r, row in enumerate(MTCARS):
        dr = DatasetRow(id=90000 + r, dataset_id=DSID)
        db.add(dr)
        db.flush()
        cells = {MPG: row["mpg"], HP: row["hp"], WT: row["wt"],
                 DISP: row["disp"], CYL: row["cyl"], AM: row["am"]}
        for cid, val in cells.items():
            vid += 1
            db.add(DatasetValue(id=900000 + vid, row_id=dr.id, column_id=cid,
                                value_text=str(val), value_numeric=float(val)))
        for item, cid in enumerate(SCALE_COLS, start=1):
            v = _likert(r, item)
            vid += 1
            db.add(DatasetValue(id=900000 + vid, row_id=dr.id, column_id=cid,
                                value_text=str(v), value_numeric=float(v)))
        # #537: 8 of each code across 32 rows → true means 1.5 (zb) / 3.0 (gap);
        # positional coercion says 2.5 for BOTH.
        idx = r % 4
        vid += 1
        db.add(DatasetValue(id=900000 + vid, row_id=dr.id, column_id=ZB,
                            value_text=ZB_LABELS[idx], value_numeric=float(idx)))
        vid += 1
        db.add(DatasetValue(id=900000 + vid, row_id=dr.id, column_id=GAP,
                            value_text=GAP_LABELS[idx],
                            value_numeric=float(GAP_CODES[idx])))
        # #533: zero-padded ids "007".."038" — value_text only, no numeric.
        vid += 1
        db.add(DatasetValue(id=900000 + vid, row_id=dr.id, column_id=IDC,
                            value_text=f"{r + 7:03d}", value_numeric=None))
    db.flush()

    # --- metric definitions (origin="human" so the export emits them) ---
    # t-test target: mpg by am
    db.add(MetricDefinition(id=9101, project_id=PID, name="mpg by am",
                            metric_type="mean", input_source_type="dataset_column",
                            input_source_id=MPG, grouping_column_id=AM,
                            config="{}", origin="human", stale=False))
    # ANOVA target: mpg by cyl
    db.add(MetricDefinition(id=9102, project_id=PID, name="mpg by cyl",
                            metric_type="mean", input_source_type="dataset_column",
                            input_source_id=MPG, grouping_column_id=CYL,
                            config="{}", origin="human", stale=False))
    # mean/sd metric on wt (distinct input so it isn't deduped against mpg)
    db.add(MetricDefinition(id=9103, project_id=PID, name="wt mean",
                            metric_type="mean", input_source_type="dataset_column",
                            input_source_id=WT, config="{}", origin="human", stale=False))
    # frequency distribution on cyl
    db.add(MetricDefinition(id=9104, project_id=PID, name="cyl freq",
                            metric_type="frequency_distribution",
                            input_source_type="dataset_column", input_source_id=CYL,
                            config="{}", origin="human", stale=False))
    # #537: mean metrics on the 0-based and gapped scales — the emission must
    # reproduce the tool's means from the CODES, not the factor positions.
    db.add(MetricDefinition(id=9107, project_id=PID, name="zb mean",
                            metric_type="mean", input_source_type="dataset_column",
                            input_source_id=ZB, config="{}", origin="human",
                            stale=False))
    db.add(MetricDefinition(id=9108, project_id=PID, name="gap mean",
                            metric_type="mean", input_source_type="dataset_column",
                            input_source_id=GAP, config="{}", origin="human",
                            stale=False))
    # #537: t-test on an ORDINAL (factor) DV — the pre-fix emission
    # `t.test(gap ~ am, data)` crashed source() outright ("var(x) on a factor"),
    # and gapped codes are non-affine so even the t-statistic differs from a
    # positional coercion.
    db.add(MetricDefinition(id=9109, project_id=PID, name="gap by am",
                            metric_type="mean", input_source_type="dataset_column",
                            input_source_id=GAP, grouping_column_id=AM,
                            config="{}", origin="human", stale=False))
    db.flush()

    # Cronbach + split-half domain over the 4 Likert items
    db.add(AnalysisDomain(id=9300, project_id=PID, name="Scale", sequence_order=0))
    db.flush()
    for i, cid in enumerate(SCALE_COLS):
        db.add(AnalysisDomainMember(domain_id=9300, member_type="column",
                                    member_id=cid, sequence_order=i))
    db.flush()
    # domain-aggregate scale-score metric on the same domain
    db.add(MetricDefinition(id=9105, project_id=PID, name="Scale score",
                            metric_type="domain_aggregate",
                            input_source_type="dataset_domain", input_source_id=9300,
                            config=json.dumps({"child_metric_type": "mean",
                                               "child_config": {}, "aggregation": "mean"}),
                            origin="human", stale=False))
    db.flush()

    # #432 regression: a SECOND domain whose scale-score (domain_aggregate)
    # metric is NOT also saved as a descriptives Material, so it reaches the
    # export only via the human_metrics supplement loop. Pre-fix that loop
    # emitted a bare `# Metric:` comment with no computation. Same 4 items as
    # 9300 so the shared `domain_means` R object keeps an identical value (the
    # existing domain_agg assertion stays valid) while the new path is exercised.
    db.add(AnalysisDomain(id=9301, project_id=PID, name="Scale dup", sequence_order=1))
    db.flush()
    for i, cid in enumerate(SCALE_COLS):
        db.add(AnalysisDomainMember(domain_id=9301, member_type="column",
                                    member_id=cid, sequence_order=i))
    db.flush()
    db.add(MetricDefinition(id=9106, project_id=PID, name="Scale dup score",
                            metric_type="domain_aggregate",
                            input_source_type="dataset_domain", input_source_id=9301,
                            config=json.dumps({"child_metric_type": "mean",
                                               "child_config": {}, "aggregation": "mean"}),
                            origin="human", stale=False))
    db.flush()

    # #821(b): a MEAN over a domain input. `metrics.py` POOLS every member
    # column's values into one flat list for this metric type (it is not the
    # mean-of-means that `domain_aggregate` computes), and the export used to
    # emit `mean(.mm_num(data$domains$Scale_dup, ...))` — `domains` is a
    # top-level list(), so `data$domains` is NULL, R warns "Unknown or
    # uninitialised column" and the mean comes back NA. Silent, green script.
    db.add(MetricDefinition(id=9110, project_id=PID, name="Scale pooled mean",
                            metric_type="mean",
                            input_source_type="dataset_domain", input_source_id=9301,
                            config="{}", origin="human", stale=False))
    db.flush()

    # result_data must be non-null: the export only emits tests the user has
    # actually run (computed), via `StatisticalTest.result_data != None`.
    db.add(StatisticalTest(id=9201, project_id=PID, test_type="independent_t_test",
                           target_type="metric_definition", target_id=9101,
                           config="{}", result_data="{}"))
    db.add(StatisticalTest(id=9202, project_id=PID, test_type="one_way_anova",
                           target_type="metric_definition", target_id=9102,
                           config="{}", result_data="{}"))
    db.add(StatisticalTest(id=9205, project_id=PID, test_type="independent_t_test",
                           target_type="metric_definition", target_id=9109,
                           config="{}", result_data="{}"))
    db.add(StatisticalTest(id=9203, project_id=PID, test_type="cronbachs_alpha",
                           target_type="analysis_domain", target_id=9300,
                           config="{}", result_data="{}"))
    db.add(StatisticalTest(id=9204, project_id=PID, test_type="split_half",
                           target_type="analysis_domain", target_id=9300,
                           config="{}", result_data="{}"))

    # Materials
    coll = MaterialCollection(id=9400, project_id=PID, name="Materials")
    db.add(coll)
    db.flush()
    # Pearson correlation (mpg/hp/wt/disp) — drives `cor_vars` AND, as a
    # correlation_matrix chart (#12a), the ggplot2 correlation heatmap.
    db.add(Material(id=9401, collection_id=9400, material_type="correlation_matrix",
                    config=json.dumps({"column_ids": [MPG, HP, WT, DISP],
                                       "corr_type": "pearson"}),
                    auto_name="Correlations", source_tab="correlations",
                    display_order=0))
    # Cross-tab (cyl x am) — drives `cross_tab`
    db.add(Material(id=9402, collection_id=9400, material_type="cross_tabulation",
                    config=json.dumps({"column_ids": [CYL],
                                       "cross_tab_column_id": AM}),
                    auto_name="cyl x am", source_tab="cross_tabulation",
                    display_order=1))
    # Non-parametric comparison (mpg by cyl, 3 groups) — drives `kruskal.test`
    db.add(Material(id=9403, collection_id=9400, material_type="comparison",
                    config=json.dumps({"column_ids": [MPG], "compare_by": CYL,
                                       "nonparametric": True}),
                    auto_name="mpg by cyl (KW)", source_tab="comparisons",
                    display_order=2))
    # Non-parametric comparison (mpg by am, 2 groups) — drives `wilcox.test`
    # (Mann-Whitney). Exercises the 2-group branch of the export fix.
    db.add(Material(id=9405, collection_id=9400, material_type="comparison",
                    config=json.dumps({"column_ids": [MPG], "compare_by": AM,
                                       "nonparametric": True}),
                    auto_name="mpg by am (MW)", source_tab="comparisons",
                    display_order=4))
    # #821(a) PARAMETRIC comparison, 3 groups (mpg by cyl) — drives `aov`.
    #
    # 🔴 **The fixture blindness this closes.** Before it, EVERY comparison
    # material here was non-parametric, so the parametric arm of the export was
    # emitted by no test at all — and that arm wrote `t.test` for any group
    # count, which R refuses above two levels ("grouping factor must have
    # exactly 2 levels. Execution halted"). Because `_RUNNER` sources the
    # exported script, a halt fails the whole round-trip: this material is the
    # fixture on which old and new behaviour DISAGREE.
    db.add(Material(id=9408, collection_id=9400, material_type="comparison",
                    config=json.dumps({"column_ids": [MPG], "compare_by": CYL}),
                    auto_name="mpg by cyl (ANOVA)", source_tab="comparisons",
                    display_order=7))
    # #821(a), the other arm: an EXPLICITLY chosen t-test over those same 3
    # groups. Since #1856 (1.8.1) the app refuses it — all three can be tested —
    # and the export must say so rather than emit a call that cannot run (until
    # 1.8.1 both took the first two groups in display order).
    db.add(Material(id=9409, collection_id=9400, material_type="comparison",
                    config=json.dumps({"column_ids": [MPG], "compare_by": CYL,
                                       "test_type": "t_test"}),
                    auto_name="mpg by cyl (forced t)", source_tab="comparisons",
                    display_order=8))
    # Descriptives material for the domain — drives `domain_means <- colMeans(...)`
    # (the domain-aggregate emission lives in the materials loop, not human_metrics).
    db.add(Material(id=9404, collection_id=9400, material_type="domain_aggregate",
                    config=json.dumps({"metric_type": "domain_aggregate",
                                       "domain_ids": [9300]}),
                    auto_name="Scale score", source_tab="descriptives",
                    display_order=3))
    # Stacked bar (#12a): frequency distribution across the 4 Likert items.
    db.add(Material(id=9406, collection_id=9400, material_type="stacked_bar",
                    config=json.dumps({"metric_type": "frequency_distribution",
                                       "column_ids": SCALE_COLS,
                                       "display": "percentage"}),
                    auto_name="Likert stacked", source_tab="descriptives",
                    display_order=5))
    # Line (#12a): ungrouped mean profile across the 4 Likert items — the
    # per-item means average to the domain aggregate, so the chart's data
    # object round-trips against a known tool number.
    db.add(Material(id=9407, collection_id=9400, material_type="line",
                    config=json.dumps({"metric_type": "mean",
                                       "column_ids": SCALE_COLS}),
                    auto_name="Likert means", source_tab="descriptives",
                    display_order=6))
    db.flush()
    return db.query(User).filter(User.id == 1).one()


async def _export_zip_bytes(pid, user, db) -> bytes:
    resp = export_r_data(project_id=pid, user=user, db=db)
    chunks = [c async for c in resp.body_iterator]
    return b"".join(chunks if isinstance(chunks[0], bytes)
                    else [c.encode() for c in chunks])


def _pair_key(a: str, b: str) -> tuple:
    return tuple(sorted([str(a), str(b)]))


def _tool_expected(db) -> dict:
    """The numbers the tool itself shows the user, via its own services."""
    exp = {}
    # Welch t-test (mpg by am)
    t = compute_group_comparison(db, project_id=PID, column_ids=[MPG], domain_ids=[],
                                 grouping_column_id=AM, grouping_column_id_2=None,
                                 test_type="auto", include_effect_size_ci=False)
    tt = t["rows"][0]["test"]
    assert tt["test_type"] == "independent_t_test"
    exp["t_stat"], exp["t_df"] = tt["statistic"], tt["df"]
    # #537: Welch t on the gapped ordinal (factor DV) — codes, not positions
    tg = compute_group_comparison(db, project_id=PID, column_ids=[GAP], domain_ids=[],
                                  grouping_column_id=AM, grouping_column_id_2=None,
                                  test_type="auto", include_effect_size_ci=False)
    tgt = tg["rows"][0]["test"]
    assert tgt["test_type"] == "independent_t_test"
    exp["gap_t_stat"] = tgt["statistic"]
    # One-way ANOVA + Tukey post-hoc (mpg by cyl)
    a = compute_group_comparison(db, project_id=PID, column_ids=[MPG], domain_ids=[],
                                 grouping_column_id=CYL, grouping_column_id_2=None,
                                 test_type="auto", include_effect_size_ci=False)
    at = a["rows"][0]["test"]
    assert at["test_type"] == "one_way_anova"
    exp["anova_F"], exp["anova_df1"] = at["statistic"], at["df"]
    exp["tukey"] = {}
    for c in at["post_hoc"]["comparisons"]:
        exp["tukey"][_pair_key(c["group_a"], c["group_b"])] = {
            "diff": abs(c["mean_diff"]), "p": c["p"],
        }
    # Kruskal-Wallis (mpg by cyl) — exact H + df; effect size diverges by design
    kw = compute_group_comparison(db, project_id=PID, column_ids=[MPG], domain_ids=[],
                                  grouping_column_id=CYL, grouping_column_id_2=None,
                                  test_type="auto", include_effect_size_ci=False,
                                  nonparametric=True)
    kwt = kw["rows"][0]["test"]
    assert kwt["test_type"] == "kruskal_wallis"
    exp["kw_H"], exp["kw_df"] = kwt["statistic"], kwt["df"]
    # Mann-Whitney (mpg by am, 2 groups) — exact; R wilcox.test defaults == scipy
    mw = compute_group_comparison(db, project_id=PID, column_ids=[MPG], domain_ids=[],
                                  grouping_column_id=AM, grouping_column_id_2=None,
                                  test_type="auto", include_effect_size_ci=False,
                                  nonparametric=True)
    mwt = mw["rows"][0]["test"]
    assert mwt["test_type"] == "mann_whitney_u"
    exp["mw_stat"], exp["mw_p"] = mwt["statistic"], mwt["p"]
    # #821(a): the parametric comparison MATERIAL path (distinct from the saved
    # StatisticalTest path above — different emission code).
    cmp_anova = compute_group_comparison(db, project_id=PID, column_ids=[MPG], domain_ids=[],
                                         grouping_column_id=CYL, grouping_column_id_2=None,
                                         test_type="auto", include_effect_size_ci=False)
    ct = cmp_anova["rows"][0]["test"]
    assert ct["test_type"] == "one_way_anova", "fixture must have 3+ groups"
    exp["cmp_anova_F"] = ct["statistic"]
    # The forced-t arm: the app REFUSES a t-test over three testable groups (#1856).
    cmp_forced_t = compute_group_comparison(db, project_id=PID, column_ids=[MPG], domain_ids=[],
                                            grouping_column_id=CYL, grouping_column_id_2=None,
                                            test_type="t_test", include_effect_size_ci=False)
    assert cmp_forced_t["rows"][0]["test"] is None
    exp["cmp_forced_t_reason"] = cmp_forced_t["rows"][0]["test_omitted_reason"]
    # #821(b): the pooled domain mean (one flat list across the member columns).
    pm = json.loads(compute_metric(db, db.get(MetricDefinition, 9110))[0].result_data)
    exp["domain_pooled_mean"] = pm["mean"]
    # Pearson + Spearman correlation (mpg/hp/wt/disp); order mpg(0) hp(1) wt(2) disp(3)
    cp = compute_correlation_matrix(db, project_id=PID, column_ids=[MPG, HP, WT, DISP],
                                    domain_ids=[], correlation_type="pearson",
                                    bonferroni=False)["matrix"]
    exp["cor_mpg_hp"], exp["cor_mpg_wt"] = cp[0][1]["r"], cp[0][2]["r"]
    cs = compute_correlation_matrix(db, project_id=PID, column_ids=[MPG, HP, WT, DISP],
                                    domain_ids=[], correlation_type="spearman",
                                    bonferroni=False)["matrix"]
    exp["scor_mpg_hp"], exp["scor_mpg_wt"] = cs[0][1]["r"], cs[0][2]["r"]
    # Chi-square + Cramer's V (cyl x am)
    x = compute_cross_tabulation(db, PID, CYL, AM)
    exp["chisq"], exp["chisq_df"] = x["chi_square"]["statistic"], x["chi_square"]["df"]
    exp["cramers_v"] = x["chi_square"]["cramers_v"]
    # Cronbach's alpha (complete data → listwise == pairwise == psych::alpha)
    cron = compute_statistical_test(db, db.get(StatisticalTest, 9203))
    exp["cronbach"] = cron["alpha"]
    # Split-half (odd-even, Spearman-Brown — same split as the export)
    sh = compute_statistical_test(db, db.get(StatisticalTest, 9204))
    exp["sh_r"], exp["sh_sb"] = sh["split_half_r"], sh["spearman_brown"]
    # mean / sd (wt)
    mr = json.loads(compute_metric(db, db.get(MetricDefinition, 9103))[0].result_data)
    exp["wt_mean"], exp["wt_sd"] = mr["mean"], mr["std_dev"]
    # #537: 0-based / gapped scale means (true code means 1.5 / 3.0; positional
    # coercion of either factor gives 2.5)
    zm = json.loads(compute_metric(db, db.get(MetricDefinition, 9107))[0].result_data)
    exp["zb_mean"] = zm["mean"]
    gm = json.loads(compute_metric(db, db.get(MetricDefinition, 9108))[0].result_data)
    exp["gap_mean"] = gm["mean"]
    # frequency (cyl)
    fr = json.loads(compute_metric(db, db.get(MetricDefinition, 9104))[0].result_data)
    exp["freq"] = {str(k): int(v) for k, v in fr["counts"].items()}
    # queue #42: the per-category interval the app shows. Taken from the SAME
    # result_data the screen reads, so the assertion is literally "does the
    # exported R reproduce what the researcher saw?"
    exp["freq_ci"] = {
        str(k): (fr["ci_lower_by_label"][k], fr["ci_upper_by_label"][k])
        for k in fr["counts"]
    }
    # domain-aggregate scale score (mean of per-column means)
    dr = json.loads(compute_metric(db, db.get(MetricDefinition, 9105))[0].result_data)
    exp["domain_agg"] = dr["aggregate_value"]
    return exp


_RUNNER = r'''
# Source the ACTUAL exported script — if it errors (bad package, unparseable CSV,
# a stat call that blows up), Rscript exits non-zero and the test fails. This is
# the runtime-success check the parse-only test cannot make. What it printed is
# kept: a refusal the script prints is the result to check (#1856).
.rt_out <- capture.output(suppressWarnings(suppressMessages(
  source("__SETUP__", echo = FALSE)
)))

emit <- function(k, v) cat("RT", k, format(v, digits = 12, scientific = TRUE), "\n")

# t-test: re-run the identical Welch call (auto-printed, no object to recover).
tt <- t.test(mpg ~ am, data = data, var.equal = FALSE)
emit("t_stat", unname(tt$statistic)); emit("t_df", unname(tt$parameter))

# ANOVA: reuse the `aov_result` object the exported script created.
asum <- summary(aov_result)[[1]]
emit("anova_F", asum[["F value"]][1]); emit("anova_df1", asum[["Df"]][1])

# Tukey HSD: reuse `aov_result`. Key by sorted group pair; abs(diff) is sign-
# and order-agnostic vs the tool's statsmodels convention.
tk <- TukeyHSD(aov_result)[[1]]
for (rn in rownames(tk)) {
  parts <- sort(strsplit(rn, "-")[[1]])
  key <- paste(parts[1], parts[2], sep = "_")
  emit(paste0("tukey_diff_", key), abs(tk[rn, "diff"]))
  emit(paste0("tukey_p_", key), tk[rn, "p adj"])
}

# Kruskal-Wallis: the export emits kruskal.test (auto-printed) — re-run identical.
kw <- kruskal.test(mpg ~ cyl, data = data)
emit("kw_H", unname(kw$statistic)); emit("kw_df", unname(kw$parameter))

# Mann-Whitney: the export emits wilcox.test for the 2-group comparison on its
# `.mm_testable` frame — re-run that call on that frame. Since #1326 STAT-12
# (D58) the app takes R's default rule, so the defaults ARE the app's method.
mw <- suppressWarnings(wilcox.test(y ~ g, data = cmp_rank_mpg_by_am))
emit("mw_stat", unname(mw$statistic)); emit("mw_p", mw$p.value)

# #821(a): the comparison MATERIAL's ANOVA, from the object the script named.
# A shared `aov_result` would have collided with the StatisticalTest one above.
casum <- summary(aov_mpg_by_cyl)[[1]]
emit("cmp_anova_F", casum[["F value"]][1])

# #821(a) / #1856: the forced t-test over 3 groups, all three testable. The app
# refuses it (1.8.1; it took the first two until then), so the script's
# `.mm_testable` frame must be NULL and the refusal printed, naming the count.
emit("cmp_forced_t_frame_is_null", as.numeric(is.null(cmp_t_mpg_by_cyl)))
emit("cmp_forced_t_refusal_printed", as.numeric(any(grepl(
  "Not computed: Welch's t-test compares two groups, and 3 can be tested here",
  .rt_out, fixed = TRUE))))

# Pearson + Spearman: reuse the `cor_vars` the exported script created.
cmp <- cor(.mm_num(data[, cor_vars]), use = "pairwise.complete.obs", method = "pearson")
emit("cor_mpg_hp", cmp[1, 2]); emit("cor_mpg_wt", cmp[1, 3])
cms <- cor(.mm_num(data[, cor_vars]), use = "pairwise.complete.obs", method = "spearman")
emit("scor_mpg_hp", cms[1, 2]); emit("scor_mpg_wt", cms[1, 3])

# chi-square + Cramer's V: the OBJECTS the exported script built (#1328/#1326,
# D49/D50 — Pearson's chi-square on the observed table, V from it), never a
# restatement of its calls (#1039 h).
emit("chisq", unname(xt_chisq$statistic)); emit("chisq_df", unname(xt_chisq$parameter))
emit("cramers_v", xt_v)

# Cronbach: re-run psych::alpha on the item frame the exported script built
# (#495a: items are EG-collapsed + listwise-complete; frame name lifted from
# the script so the runner tracks the export's naming).
al <- suppressWarnings(psych::alpha(__SCALE_FRAME__, check.keys = FALSE))
emit("cronbach", al$total$raw_alpha)

# Split-half: reuse the `sh_r` / `sh_sb` objects the exported script created.
emit("sh_r", sh_r); emit("sh_sb", sh_sb)

# mean / sd (wt): re-run identical base-R calls.
emit("wt_mean", mean(.mm_num(data$wt), na.rm = TRUE))
emit("wt_sd", sd(.mm_num(data$wt), na.rm = TRUE))

# #537: 0-based + gapped scales — factor POSITIONS disagree with codes here,
# so these only match the tool if .mm_num recovers the registered codes.
emit("zb_mean", mean(.mm_num(data$zb, "zb"), na.rm = TRUE))
emit("gap_mean", mean(.mm_num(data$gap, "gap"), na.rm = TRUE))

# #537: t-test on the factor DV — re-run the exported script's own call form
# (the pre-fix `t.test(gap ~ am, data)` emission crashed source() entirely).
tg <- t.test(.mm_num(data$gap, "gap") ~ data$am, var.equal = FALSE)
emit("gap_t_stat", unname(tg$statistic))

# frequency (cyl): re-run table().
tb <- table(data$cyl)
for (nm in names(tb)) emit(paste0("freq_", nm), tb[[nm]])

# queue #42: the per-category margin of error the app displays. Runs the
# script's OWN `.mm_freq` helper rather than reimplementing it here — the point
# is that the exported script reproduces the tool's numbers, so a private
# reimplementation in the harness would prove nothing about the export.
fq <- .mm_freq(data$cyl)
for (i in seq_len(nrow(fq))) {
  emit(paste0("freqci_lo_", fq$level[i]), fq$ci_lower[i])
  emit(paste0("freqci_hi_", fq$level[i]), fq$ci_upper[i])
}

# #821(b): the pooled domain mean, run through the export's OWN emitted
# expression (lifted from the script), so a private reimplementation here could
# not paper over a broken emission.
emit("domain_pooled_mean", __DOMAIN_MEAN__)

# domain-aggregate scale score: reuse the `domain_means` object the script created.
emit("domain_agg", mean(domain_means))

# stacked bar (#12a): reuse the `sb_long` frequency table the chart code built.
# Total count across all variables == rows * complete columns.
emit("sb_total_count", sum(sb_long$count))

# line (#12a): reuse the `line_data` object the ungrouped line chart built; the
# mean of its per-item means is the domain aggregate (mean of per-column means).
emit("line_grand_mean", mean(line_data$value))

# #533: the identifier column must arrive as CHARACTER with leading zeros
# intact — a numeric guess reads "007" as 7 and breaks joins on external data.
emit("id_is_character", as.numeric(is.character(data$pid)))
emit("id_leading_zero_count", sum(data$pid == "007", na.rm = TRUE))
'''


def _run_r(setup_path: Path, workdir: Path) -> dict:
    # Lift the scale-item column vector straight from the exported script so the
    # runner matches whatever r_names the export emitted.
    script_text = setup_path.read_text(encoding="utf-8")
    # #495a: the export now builds an EG-collapsed, listwise-complete item
    # frame and runs psych::alpha on it — lift the frame name so the runner
    # reuses the object the sourced script created.
    mobj = re.search(r"psych::alpha\((\w+), check\.keys = FALSE\)", script_text)
    assert mobj, "exported script did not emit a psych::alpha (Cronbach) call"
    scale_frame = mobj.group(1)

    # #821(b): the pooled-domain-mean line, verbatim. Lifting it means the
    # runner executes what the export emitted rather than an equivalent of it.
    dm = re.search(
        r"mean\(unlist\(\.mm_num\(data\[, domains\$\w+, drop = FALSE\]\),"
        r" use\.names = FALSE\), na\.rm = TRUE\)",
        script_text,
    )
    assert dm, "exported script did not emit a pooled domain mean"

    runner = workdir / "runner.R"
    runner.write_text(
        _RUNNER.replace("__SETUP__", setup_path.name)
               .replace("__SCALE_FRAME__", scale_frame)
               .replace("__DOMAIN_MEAN__", dm.group(0)),
        encoding="utf-8",
    )
    proc = subprocess.run(
        [r_support.RSCRIPT, runner.name],
        cwd=str(workdir), capture_output=True, text=True, timeout=300,
    )
    assert proc.returncode == 0, (
        f"exported R script failed to run end-to-end:\n"
        f"STDOUT:\n{proc.stdout}\nSTDERR:\n{proc.stderr}"
    )
    out = {}
    for line in proc.stdout.splitlines():
        mobj = re.match(r"^RT (\w+)\s+([-\d.eE+]+)\s*$", line.strip())
        if mobj:
            out[mobj.group(1)] = float(mobj.group(2))
    return out


@pytest.mark.skipif(not r_support.HAS_R, reason=r_support.SKIP_REASON_R)
def test_exported_script_reproduces_tool_results(db_session):
    db = db_session
    user = _seed(db)
    expected = _tool_expected(db)

    raw = asyncio.run(_export_zip_bytes(PID, user, db))
    with tempfile.TemporaryDirectory() as d:
        workdir = Path(d)
        with zipfile.ZipFile(io.BytesIO(raw)) as zf:
            zf.extractall(workdir)
            setup_name = next(n for n in zf.namelist() if n.endswith(".R"))
        # The export fix must branch by effective group count: Mann-Whitney
        # (wilcox.test) for the 2-group comparison, Kruskal-Wallis for the 3-group.
        script_text = (workdir / setup_name).read_text(encoding="utf-8")
        # #1329 (D52): each test reads a `.mm_testable` frame of the groups it
        # may use, built at run time from the same values, in the app's group
        # order (#1550 b).
        assert ('cmp_rank_mpg_by_am <- .mm_testable(.mm_num(data$mpg, "mpg"), data$am,'
                ' min_n = 1, order = c(') in script_text
        assert "print(wilcox.test(y ~ g, data = cmp_rank_mpg_by_am))" in script_text, \
            "2-group non-parametric comparison must emit wilcox.test (Mann-Whitney)"
        assert "print(kruskal.test(y ~ g, data = cmp_rank_mpg_by_cyl))" in script_text, \
            "3-group non-parametric comparison must emit kruskal.test"
        assert "kruskal.test(y ~ g, data = cmp_rank_mpg_by_am)" not in script_text, \
            "2-group comparison must NOT emit kruskal.test"
        # #821(a): the PARAMETRIC arm branches on group count too. The comment
        # that used to carry the correct call ("If 3+ groups, use: aov(...)")
        # must be gone — a comment is not a reproduction.
        assert "aov_mpg_by_cyl <- aov(y ~ g, data = cmp_aov_mpg_by_cyl)" in script_text, \
            "3-group parametric comparison must emit aov, not t.test"
        assert "If 3+ groups, use" not in script_text, \
            "the correct call must be emitted, not left in a comment"
        # #537: the level-value registry must carry the real codes.
        assert re.search(r"`zb` = c\(0, 1, 2, 3\)", script_text), \
            ".mm_scale_codes must register the 0-based scale's codes"
        assert re.search(r"`gap` = c\(1, 2, 4, 5\)", script_text), \
            ".mm_scale_codes must register the gapped scale's codes"
        actual = _run_r(workdir / setup_name, workdir)

    # --- scalar statistics: every one must have come back from R ---
    scalar_keys = ("t_stat", "t_df", "anova_F", "anova_df1", "kw_H", "kw_df",
                   "mw_stat", "mw_p", "cor_mpg_hp", "cor_mpg_wt", "scor_mpg_hp",
                   "scor_mpg_wt", "chisq", "chisq_df", "cramers_v", "cronbach",
                   "sh_r", "sh_sb", "wt_mean", "wt_sd", "domain_agg",
                   "sb_total_count", "line_grand_mean", "zb_mean", "gap_mean",
                   "gap_t_stat", "id_is_character", "id_leading_zero_count",
                   "cmp_anova_F", "cmp_forced_t_frame_is_null",
                   "cmp_forced_t_refusal_printed", "domain_pooled_mean")
    for key in scalar_keys:
        assert key in actual, f"R did not emit {key}; got {sorted(actual)}"

    # R ≈ tool. Inferential statistics + df: abs 0.01; correlations/alpha/scores: abs 0.001.
    assert actual["t_stat"] == pytest.approx(expected["t_stat"], abs=0.01)
    assert actual["t_df"] == pytest.approx(expected["t_df"], abs=0.1)
    assert actual["anova_F"] == pytest.approx(expected["anova_F"], abs=0.01)
    assert actual["anova_df1"] == pytest.approx(expected["anova_df1"], abs=0.001)
    assert actual["kw_H"] == pytest.approx(expected["kw_H"], abs=0.01)
    assert actual["kw_df"] == pytest.approx(expected["kw_df"], abs=0.001)
    # Mann-Whitney: p is the inferential value (exact match); the W statistic
    # matches the tool's U directly or as its complement (n1*n2 - W), depending
    # on factor-level vs group-name ordering — both are the same test.
    assert actual["mw_p"] == pytest.approx(expected["mw_p"], abs=1e-4)
    n1n2 = 13 * 19  # am: 13 manual (1), 19 auto (0)
    assert (actual["mw_stat"] == pytest.approx(expected["mw_stat"], abs=0.5)
            or actual["mw_stat"] == pytest.approx(n1n2 - expected["mw_stat"], abs=0.5)), \
        f'R W={actual["mw_stat"]} matches neither tool U={expected["mw_stat"]} nor complement'
    assert actual["cor_mpg_hp"] == pytest.approx(expected["cor_mpg_hp"], abs=0.001)
    assert actual["cor_mpg_wt"] == pytest.approx(expected["cor_mpg_wt"], abs=0.001)
    assert actual["scor_mpg_hp"] == pytest.approx(expected["scor_mpg_hp"], abs=0.001)
    assert actual["scor_mpg_wt"] == pytest.approx(expected["scor_mpg_wt"], abs=0.001)
    assert actual["chisq"] == pytest.approx(expected["chisq"], abs=0.01)
    assert actual["chisq_df"] == pytest.approx(expected["chisq_df"], abs=0.001)
    assert actual["cramers_v"] == pytest.approx(expected["cramers_v"], abs=0.001)
    assert actual["cronbach"] == pytest.approx(expected["cronbach"], abs=0.001)
    assert actual["sh_r"] == pytest.approx(expected["sh_r"], abs=0.001)
    assert actual["sh_sb"] == pytest.approx(expected["sh_sb"], abs=0.001)
    assert actual["wt_mean"] == pytest.approx(expected["wt_mean"], abs=0.001)
    assert actual["wt_sd"] == pytest.approx(expected["wt_sd"], abs=0.001)
    assert actual["domain_agg"] == pytest.approx(expected["domain_agg"], abs=0.001)
    # #537: inputs where factor positions and scale codes DISAGREE — positional
    # coercion returns 2.5 for both; the tool's code means are 1.5 and 3.0.
    assert expected["zb_mean"] == pytest.approx(1.5, abs=1e-9)
    assert expected["gap_mean"] == pytest.approx(3.0, abs=1e-9)
    assert actual["zb_mean"] == pytest.approx(expected["zb_mean"], abs=0.001)
    assert actual["gap_mean"] == pytest.approx(expected["gap_mean"], abs=0.001)
    assert actual["gap_t_stat"] == pytest.approx(expected["gap_t_stat"], abs=0.01)
    # #821(a): the comparison MATERIAL's parametric emission.
    #
    # Pre-fix the "auto" arm wrote `t.test` for these three groups, which halts
    # the script — so this assertion is unreachable under the defect and the
    # whole round-trip fails at `source()` with R's own message.
    assert actual["cmp_anova_F"] == pytest.approx(expected["cmp_anova_F"], abs=0.01)
    # #1856: the forced-t arm refuses in BOTH — the app with its reason, the script
    # with no frame and the app's sentence printed (it ran the first two groups,
    # 4 and 6, until 1.8.1). `is.null` of an object the script never made would
    # raise, so the frame was made and is empty.
    assert expected["cmp_forced_t_reason"] == MORE_THAN_TWO_GROUPS
    assert actual["cmp_forced_t_frame_is_null"] == pytest.approx(1.0, abs=1e-9)
    assert actual["cmp_forced_t_refusal_printed"] == pytest.approx(1.0, abs=1e-9)
    # #821(b): the pooled domain mean reproduces, and it is a DIFFERENT number
    # from the domain aggregate — so this assertion cannot be satisfied by the
    # mean-of-means emission sitting a few lines away in the same script.
    assert actual["domain_pooled_mean"] == pytest.approx(expected["domain_pooled_mean"], abs=0.001)
    # #533: the identifier column arrived in R as character, leading zeros intact
    # (a numeric guess would read "007" as 7 → count 0, is_character 0).
    assert actual["id_is_character"] == pytest.approx(1.0, abs=1e-9)
    assert actual["id_leading_zero_count"] == pytest.approx(1.0, abs=1e-9)

    # --- #12a chart code ran under source() and reproduced known tool numbers ---
    # Stacked bar: 32 complete rows x 4 Likert columns = 128 tallied responses.
    assert actual["sb_total_count"] == pytest.approx(32 * 4, abs=0.5)
    # Line: the ungrouped per-item means average to the domain aggregate.
    assert actual["line_grand_mean"] == pytest.approx(expected["domain_agg"], abs=0.001)
    # Correlation heatmap: emitted only for correlation_matrix materials.
    assert "ggplot(cor_long" in script_text, \
        "correlation_matrix material must emit a ggplot2 correlation heatmap"

    # #821(b): `data$domains$X` never appears. It is not an error in R — it is
    # NULL plus a warning — so the script stays green and the number vanishes.
    assert "data$domains$" not in script_text, \
        "a domain reference must not be interpolated as a data column (#821b)"

    # --- #432: a domain_aggregate metric not saved as a Material now emits
    # colMeans computation, not a bare comment. Material 9105 (via the materials
    # loop) + human-metric 9106 (via the human_metrics loop) = 2 colMeans lines;
    # pre-fix the human_metrics path emitted none, so this was 1. ---
    assert script_text.count("<- colMeans") >= 2, \
        "domain_aggregate metric without a Material must emit colMeans computation"

    # --- Tukey HSD: per-pair |diff| and adjusted p (matched by sorted group pair) ---
    assert expected["tukey"], "tool produced no Tukey comparisons"
    for (ga, gb), exp in expected["tukey"].items():
        dkey, pkey = f"tukey_diff_{ga}_{gb}", f"tukey_p_{ga}_{gb}"
        assert dkey in actual and pkey in actual, f"R missing Tukey pair {ga}-{gb}: {sorted(actual)}"
        assert actual[dkey] == pytest.approx(exp["diff"], abs=0.01)
        assert actual[pkey] == pytest.approx(exp["p"], abs=0.005)

    # --- frequency distribution: every category count matches ---
    for label, count in expected["freq"].items():
        fkey = f"freq_{label}"
        assert fkey in actual, f"R missing frequency category {label}: {sorted(actual)}"
        assert actual[fkey] == pytest.approx(count, abs=0.5)

    # --- queue #42: and every category's interval matches ---
    #
    # Tolerance is 0.01 on a PERCENTAGE scale, i.e. tighter than the second
    # decimal the app displays. That is deliberate: the two implementations
    # agree exactly on the quantile (#768), so anything looser would let a
    # continuity correction (R's `prop.test` default, which the app does not
    # apply) slip through unnoticed.
    for label, (lo, hi) in expected["freq_ci"].items():
        lo_key, hi_key = f"freqci_lo_{label}", f"freqci_hi_{label}"
        assert lo_key in actual, f"R missing CI for category {label}: {sorted(actual)}"
        assert actual[lo_key] == pytest.approx(lo, abs=0.01)
        assert actual[hi_key] == pytest.approx(hi, abs=0.01)


def test_identifier_column_rides_export_as_character_join_key(db_session):
    """#533 (NOT Rscript-gated — content checks only; the gated round-trip above
    proves R actually reads it as character). The identifier column must ride
    the CSV with raw zero-padded values, get a col_character() read spec, and
    stay OUT of every analysis emission — no factor, no scale codes, no stats
    reference `data$pid` anywhere in the script.

    Mutation note (2026-07-10): THIS test is the enforced guard for the read
    spec — readr's current guesser happens to keep leading-zero strings as
    character on its own, so the gated R-side assertions certify the end state
    but do not fail when the col_types emission is dropped. The explicit spec
    protects against guesser drift and readr's first-1000-rows inference on ID
    columns whose early values look numeric."""
    db = db_session
    user = _seed(db)

    raw = asyncio.run(_export_zip_bytes(PID, user, db))
    with zipfile.ZipFile(io.BytesIO(raw)) as zf:
        setup_name = next(n for n in zf.namelist() if n.endswith(".R"))
        csv_name = next(n for n in zf.namelist() if n.endswith("_data.csv"))
        script_text = zf.read(setup_name).decode("utf-8")
        csv_text = zf.read(csv_name).decode("utf-8-sig")

    # CSV: header carries the column; row 0's id survives verbatim with its
    # leading zeros (this is what a numeric guess would destroy).
    header = csv_text.splitlines()[0].split(",")
    assert "pid" in header, f"identifier column missing from CSV header: {header}"
    assert any(line.split(",")[header.index("pid")] == "007"
               for line in csv_text.splitlines()[1:]), \
        "zero-padded identifier value did not survive into the CSV"

    # Script: forced character at read time…
    assert "`pid` = col_character()" in script_text, \
        "identifier column must get a col_character() read spec"
    # …and never referenced by any analysis code (factors, stats, registries).
    assert "data$pid" not in script_text, \
        "no analysis emission may reference the identifier column"
    assert '"pid"' not in script_text.split("col_character()")[1], \
        ".mm_scale_codes / stats must not register the identifier column"


# ═══════════════════════════════════════════════════════════════════════════
# #494 / #495 (numbers-audit fix round A) — the audit-corpus classes the
# original fixture never exercised: a label-less TEXT nominal grouping column,
# recognized non-response labels in the data, and a CROSS-DATASET domain
# reliability test (EG-stacked items).
# ═══════════════════════════════════════════════════════════════════════════

PID2 = 901


def _seed_cross_dataset(db):
    from app.models.equivalence_group import EquivalenceGroup
    from app.services.statistical_tests import compute_statistical_test

    db.add(Project(id=PID2, name="Audit Corpus RT", user_id=1))
    db.flush()
    ds1 = Dataset(id=9301, project_id=PID2, name="Site A")
    ds2 = Dataset(id=9302, project_id=PID2, name="Site B")
    db.add_all([ds1, ds2])
    db.flush()

    cols = {}
    specs = [
        (9310, 9301, "Site", "nominal", 0),     # label-less TEXT nominal (#494)
        (9311, 9301, "A1", "ordinal", 1),
        (9312, 9301, "A2", "ordinal", 2),
        (9321, 9302, "B1", "ordinal", 0),
        (9322, 9302, "B2", "ordinal", 1),
    ]
    for cid, dsid, name, ctype, seq in specs:
        c = DatasetColumn(id=cid, dataset_id=dsid, column_code=name,
                          column_name=name, column_text=name, column_type=ctype,
                          sequence_order=seq, display_order=seq)
        db.add(c)
        cols[name] = c
    db.flush()

    # DS1: 8 rows — sites North/South + one refusal label (#495b), A-items 1–5
    a_rows = [
        ("North", 4, 5), ("North", 3, 4), ("North", 5, 5), ("South", 2, 2),
        ("South", 3, 3), ("South", 4, 4), ("North", 4, 4),
        ("Decline to state", 3, 3),
    ]
    for i, (site, a1, a2) in enumerate(a_rows, 1):
        row = DatasetRow(id=9330 + i, dataset_id=9301, row_identifier=f"A{i}")
        db.add(row)
        db.flush()
        db.add_all([
            DatasetValue(row_id=row.id, column_id=9310, value_text=site),
            DatasetValue(row_id=row.id, column_id=9311, value_text=str(a1),
                         value_numeric=float(a1)),
            DatasetValue(row_id=row.id, column_id=9312, value_text=str(a2),
                         value_numeric=float(a2)),
        ])
    # DS2: 5 rows, B-items
    for i, (b1, b2) in enumerate([(4, 4), (3, 3), (5, 4), (2, 3), (4, 5)], 1):
        row = DatasetRow(id=9350 + i, dataset_id=9302, row_identifier=f"B{i}")
        db.add(row)
        db.flush()
        db.add_all([
            DatasetValue(row_id=row.id, column_id=9321, value_text=str(b1),
                         value_numeric=float(b1)),
            DatasetValue(row_id=row.id, column_id=9322, value_text=str(b2),
                         value_numeric=float(b2)),
        ])
    db.flush()

    # EG pairs A1≡B1, A2≡B2 + cross-dataset domain over all four
    for i, (a, b) in enumerate([("A1", "B1"), ("A2", "B2")]):
        eg = EquivalenceGroup(id=9360 + i, project_id=PID2,
                              label=f"item {i+1}", sequence_order=i)
        db.add(eg)
        db.flush()
        cols[a].equivalence_group_id = eg.id
        cols[b].equivalence_group_id = eg.id
    domain = AnalysisDomain(id=9361, project_id=PID2, name="Wellbeing X",
                            sequence_order=0)
    db.add(domain)
    db.flush()
    for i, name in enumerate(["A1", "A2", "B1", "B2"]):
        db.add(AnalysisDomainMember(domain_id=9361, member_type="column",
                                    member_id=cols[name].id, sequence_order=i))
    db.flush()

    test = StatisticalTest(id=9370, project_id=PID2, test_type="cronbachs_alpha",
                           target_type="analysis_domain", target_id=9361,
                           origin="human")
    db.add(test)
    db.flush()
    compute_statistical_test(db, test)
    tool_alpha = json.loads(test.result_data)["alpha"]
    return db.get(User, 1), tool_alpha


_RUNNER2 = '''
options(warn = 1)
source("__SETUP__")
emit <- function(key, val) cat(sprintf("RT %s %.10g\\n", key, val))

# #494: the label-less nominal column must carry DATA (it exported empty).
tb <- table(data$site_a__site)
emit("site_n_levels_observed", sum(tb > 0))
emit("site_total", sum(tb))
# #495b: the refusal label must NOT be a level with data (exported as missing).
emit("site_has_refusal", as.numeric("Decline to state" %in% names(tb[tb > 0])))

# #495a: the emitted EG-stacked item frame reproduces the tool's alpha.
al <- suppressWarnings(psych::alpha(__SCALE_FRAME__, check.keys = FALSE))
emit("cronbach", al$total$raw_alpha)
emit("n_complete", nrow(__SCALE_FRAME__))
'''


@pytest.mark.skipif(not r_support.HAS_R, reason=r_support.SKIP_REASON_R)
def test_export_r_cross_dataset_nominal_and_na(db_session):
    db = db_session
    user, tool_alpha = _seed_cross_dataset(db)

    raw = asyncio.run(_export_zip_bytes(PID2, user, db))
    with tempfile.TemporaryDirectory() as d:
        workdir = Path(d)
        with zipfile.ZipFile(io.BytesIO(raw)) as zf:
            zf.extractall(workdir)
        setup_name = next(p.name for p in workdir.iterdir() if p.suffix == ".R")
        script_text = (workdir / setup_name).read_text(encoding="utf-8")

        # #495c: factor levels in canonical order, refusal label absent.
        assert '"Decline to state"' not in script_text, \
            "recognized-N/A label leaked into factor levels"

        mobj = re.search(r"psych::alpha\((\w+), check\.keys = FALSE\)", script_text)
        assert mobj, "no items-frame alpha emitted for the cross-dataset domain"

        runner = workdir / "runner.R"
        runner.write_text(
            _RUNNER2.replace("__SETUP__", setup_name)
                    .replace("__SCALE_FRAME__", mobj.group(1)),
            encoding="utf-8",
        )
        proc = subprocess.run(
            [r_support.RSCRIPT, runner.name],
            cwd=str(workdir), capture_output=True, text=True, timeout=300,
        )
        assert proc.returncode == 0, (
            f"exported R script failed:\nSTDOUT:\n{proc.stdout}\nSTDERR:\n{proc.stderr}"
        )
        actual = {}
        for line in proc.stdout.splitlines():
            m = re.match(r"^RT (\w+)\s+([-\d.eE+]+)\s*$", line.strip())
            if m:
                actual[m.group(1)] = float(m.group(2))

    # #494: the nominal column carries its 7 non-refusal values (8 rows - 1).
    assert actual["site_total"] == pytest.approx(7, abs=0.5)
    assert actual["site_n_levels_observed"] == pytest.approx(2, abs=0.5)
    assert actual["site_has_refusal"] == 0
    # #495a: pooled EG-stacked alpha reproduces the tool's displayed number.
    assert actual["n_complete"] == pytest.approx(13, abs=0.5)  # 8 + 5 rows
    assert actual["cronbach"] == pytest.approx(tool_alpha, abs=0.001)


# ═══════════════════════════════════════════════════════════════════════════
# #611 — declared missing rules in the R export (#592).
#
# Two-sided per the REPLACE corollary: the declared "99" is blanked (→ R NA)
# while "Prefer not to say" survives as data on the declared column, and a
# []-declared column keeps "N/A" as DATA (and as an R factor level). The CSV
# bytes arm pins `_text_cell` directly (no test referenced it at all); the
# Rscript-gated arm proves the R side computes the tool's own numbers.
# ═══════════════════════════════════════════════════════════════════════════

DECLARED_PID = 977


def _seed_declared(db):
    import csv as _csv  # noqa: F401  (used by the bytes test below)
    db.add(Project(id=DECLARED_PID, name="Declared", user_id=1))
    db.flush()
    db.add(Dataset(id=9770, project_id=DECLARED_PID, name="Survey"))
    db.flush()
    db.add_all([
        # Numeric + declared: the mean arm. NUMERIC columns export via
        # value_numeric, which the write paths NULL for declared cells — so
        # the declared "99" carries vn=None here (the true at-rest state; a
        # vn-populated declared cell is unreachable post-slab-3). The
        # declaration-KEYED emission under test is `_text_cell` (the nominal
        # columns below, which have no vn at all).
        DatasetColumn(
            id=9771, dataset_id=9770, column_code="sat", column_text="sat",
            column_type="numeric", sequence_order=0,
            missing_values=json.dumps([{"value": "99", "label": "Refused"}]),
        ),
        # Nominal + declared: the factor-level arm (two-sided).
        DatasetColumn(
            id=9772, dataset_id=9770, column_code="grade", column_text="grade",
            column_type="nominal", sequence_order=1,
            missing_values=json.dumps([{"value": "99"}]),
        ),
        # Nominal + []-declared: recognized-N/A text stays DATA.
        DatasetColumn(
            id=9773, dataset_id=9770, column_code="consent", column_text="consent",
            column_type="nominal", sequence_order=2, missing_values="[]",
        ),
    ])
    db.flush()
    cells = [
        ("2", 2.0, "A", "Yes"),
        ("4", 4.0, "B", "N/A"),
        ("99", None, "99", "Yes"),
        ("2", 2.0, "Prefer not to say", "No"),
    ]
    for i, (sat, satn, grade, consent) in enumerate(cells):
        row = DatasetRow(id=9780 + i, dataset_id=9770)
        db.add(row)
        db.flush()
        db.add(DatasetValue(row_id=row.id, column_id=9771,
                            value_text=sat, value_numeric=satn))
        db.add(DatasetValue(row_id=row.id, column_id=9772, value_text=grade))
        db.add(DatasetValue(row_id=row.id, column_id=9773, value_text=consent))
    db.flush()
    return db.query(User).filter(User.id == 1).one()


def _declared_csv_rows(raw: bytes) -> tuple[list[str], list[list[str]]]:
    import csv as _csv
    with zipfile.ZipFile(io.BytesIO(raw)) as zf:
        for name in zf.namelist():
            if not name.endswith("_data.csv"):
                continue
            text = zf.read(name).decode("utf-8")
            rows = list(_csv.reader(io.StringIO(text)))
            if rows and "sat" in rows[0]:
                return rows[0], rows[1:]
    raise AssertionError("data CSV with the declared columns not found in the export")


def test_declared_rules_blank_the_exported_csv(db_session):
    """The `_text_cell` pin (#611a): declared-missing cells export EMPTY —
    otherwise R keeps them as factor groups the tool's analyses exclude —
    while REPLACE-substantive text survives."""
    user = _seed_declared(db_session)
    raw = asyncio.run(_export_zip_bytes(DECLARED_PID, user, db_session))
    header, data = _declared_csv_rows(raw)
    sat_i, grade_i = header.index("sat"), header.index("grade")
    consent_i = header.index("consent")

    assert data[2][sat_i] == "", "declared-missing 99 must export blank"
    assert data[2][grade_i] == "", "declared-missing 99 must export blank (nominal)"
    assert data[3][grade_i] == "Prefer not to say", (
        "REPLACE: substantive on the declared column, must survive"
    )
    assert data[1][consent_i] == "N/A", (
        "[]-declared: recognized-N/A text is DATA and must survive"
    )
    assert data[0][sat_i] == "2.0"  # numeric columns emit value_numeric


@pytest.mark.skipif(not r_support.HAS_R, reason=r_support.SKIP_REASON_R)
def test_declared_rules_round_trip_in_real_r(db_session):
    """#611b — the declared arm in REAL R: the exported frame's mean equals
    the tool's (sentinel → NA), and the factor levels mirror the declaration
    both ways."""
    user = _seed_declared(db_session)
    raw = asyncio.run(_export_zip_bytes(DECLARED_PID, user, db_session))
    with tempfile.TemporaryDirectory() as d:
        workdir = Path(d)
        with zipfile.ZipFile(io.BytesIO(raw)) as zf:
            zf.extractall(workdir)
            setup_name = next(n for n in zf.namelist() if n.endswith(".R"))
        driver = workdir / "mm_declared_check.R"
        driver.write_text(
            f'source("{setup_name}")\n'
            'cat(sprintf("[MM] sat_mean = %.6f\\n",'
            ' mean(.mm_num(data$sat, "sat"), na.rm = TRUE)))\n'
            'cat(sprintf("[MM] sat_na = %.6f\\n",'
            ' sum(is.na(.mm_num(data$sat, "sat")))))\n'
            'cat(sprintf("[MM] grade_has_99 = %.6f\\n",'
            ' as.numeric("99" %in% as.character(data$grade))))\n'
            'cat(sprintf("[MM] grade_has_pnts = %.6f\\n",'
            ' as.numeric("Prefer not to say" %in% as.character(data$grade))))\n'
            'cat(sprintf("[MM] consent_has_na = %.6f\\n",'
            ' as.numeric("N/A" %in% as.character(data$consent))))\n',
            encoding="utf-8",
        )
        proc = subprocess.run(
            [r_support.RSCRIPT, "--vanilla", driver.name], cwd=workdir,
            capture_output=True, text=True, timeout=300,
        )
        assert proc.returncode == 0, f"R failed:\n{proc.stdout}\n{proc.stderr}"
        actual = {}
        for line in proc.stdout.splitlines():
            m = re.match(r"\[MM\] (\w+) = (-?[\d.]+)", line)
            if m:
                actual[m.group(1)] = float(m.group(2))

    # The tool's own mean of sat is (2 + 4 + 2) / 3 — the declared 99 is out.
    assert actual["sat_mean"] == pytest.approx(8 / 3, abs=1e-6)
    assert actual["sat_na"] == pytest.approx(1.0)
    assert actual["grade_has_99"] == 0.0, "declared 99 became an R value"
    assert actual["grade_has_pnts"] == 1.0, "REPLACE text lost on the way to R"
    assert actual["consent_has_na"] == 1.0, "[]-kept N/A lost on the way to R"


# ═══════════════════════════════════════════════════════════════════════════
# #1244 — split-half in the variable group's OWN order, not column-id order.
#
# Since #710 the group's item order decides split-half's odd/even halves. The
# export sorted the items by column id, which every fixture above happens to
# share with the group order (members added in id order), so the round-trip
# could not see it: after a reorder the app showed r = −0.13 and the script
# printed 1.0. This fixture's group order is NOT its id order.
# ═══════════════════════════════════════════════════════════════════════════

ORDER_PID = 961
ORDER_DOMAIN = 9620
ID_ORDER_DOMAIN = 9621
#: Column ids rise A < B < C < D; the group lists them A, C, B, D.
ORDER_COLS = {"ItemA": 9611, "ItemB": 9612, "ItemC": 9613, "ItemD": 9614}
GROUP_ORDER = ["ItemA", "ItemC", "ItemB", "ItemD"]
#: Ten complete records, found by a seeded search over 1..5 items for a fixture
#: where both splits give a POSITIVE correlation that differs from the other's:
#: group order → halves A,B | C,D, r ≈ 0.45; id order → halves A,C | B,D,
#: r ≈ 0.76.
ORDER_DATA = {
    "ItemA": [5, 5, 1, 4, 4, 2, 5, 5, 5, 4],
    "ItemB": [5, 3, 2, 4, 2, 1, 5, 4, 5, 4],
    "ItemC": [5, 4, 1, 5, 4, 5, 5, 2, 4, 5],
    "ItemD": [4, 3, 1, 3, 5, 1, 5, 1, 2, 5],
}


def _seed_reordered_group(db):
    db.add(Project(id=ORDER_PID, name="Reordered group", user_id=1))
    db.flush()
    db.add(Dataset(id=9610, project_id=ORDER_PID, name="Survey"))
    db.flush()
    labels = json.dumps(["1", "2", "3", "4", "5"])
    for seq, (name, cid) in enumerate(ORDER_COLS.items()):
        db.add(DatasetColumn(id=cid, dataset_id=9610, column_code=name, column_name=name,
                             column_text=name, column_type="ordinal", scale_labels=labels,
                             sequence_order=seq, display_order=seq))
    db.flush()
    for r in range(10):
        db.add(DatasetRow(id=96100 + r, dataset_id=9610))
        db.flush()
        for name, cid in ORDER_COLS.items():
            v = ORDER_DATA[name][r]
            db.add(DatasetValue(row_id=96100 + r, column_id=cid,
                                value_text=str(v), value_numeric=float(v)))
    # The state a reorder leaves — or a group whose items were added in this order.
    db.add(AnalysisDomain(id=ORDER_DOMAIN, project_id=ORDER_PID, name="Scale", sequence_order=0))
    db.flush()
    for seq, name in enumerate(GROUP_ORDER):
        db.add(AnalysisDomainMember(domain_id=ORDER_DOMAIN, member_type="column",
                                    member_id=ORDER_COLS[name], sequence_order=seq))
    db.add(StatisticalTest(id=9630, project_id=ORDER_PID, test_type="split_half",
                           target_type="analysis_domain", target_id=ORDER_DOMAIN,
                           config="{}", result_data="{}"))
    db.flush()
    return db.get(User, 1)


_ORDER_RUNNER = r'''
invisible(capture.output(suppressWarnings(suppressMessages(
  source("__SETUP__", echo = FALSE)
))))
emit <- function(k, v) cat("RT", k, format(v, digits = 12, scientific = TRUE), "\n")
emit("sh_r", sh_r); emit("sh_sb", sh_sb)
'''


@pytest.mark.skipif(not r_support.HAS_R, reason=r_support.SKIP_REASON_R)
def test_split_half_follows_the_groups_order_not_column_ids(db_session):
    """#1244: the exported split-half reproduces the app's on a group whose order
    is not its column-id order.

    ⚠️ Both splits give a POSITIVE r on purpose. The app clamps a negative
    Spearman–Brown to 0 and the R script does not (#1245, outside this fix), so
    a fixture where either split went negative could pass or fail on the clamp
    rather than on the split.
    """
    db = db_session
    user = _seed_reordered_group(db)
    app = compute_statistical_test(db, db.get(StatisticalTest, 9630))
    assert app["half1_items"] == ["ItemA", "ItemB"]  # the group's order decided it

    raw = asyncio.run(_export_zip_bytes(ORDER_PID, user, db))
    with tempfile.TemporaryDirectory() as d:
        workdir = Path(d)
        with zipfile.ZipFile(io.BytesIO(raw)) as zf:
            zf.extractall(workdir)
            setup_name = next(n for n in zf.namelist() if n.endswith(".R"))
        script_text = (workdir / setup_name).read_text(encoding="utf-8")
        frame = re.search(r"\w+_items <- data\.frame\((.*?)\n\)", script_text, re.S)
        assert frame, "the export emitted no split-half item frame"
        emitted = re.findall(r'c\("(\w+)"\)', frame.group(1))
        assert emitted == [name.lower() for name in GROUP_ORDER], emitted

        runner = workdir / "runner.R"
        runner.write_text(_ORDER_RUNNER.replace("__SETUP__", setup_name), encoding="utf-8")
        proc = subprocess.run(
            [r_support.RSCRIPT, runner.name],
            cwd=str(workdir), capture_output=True, text=True, timeout=300,
        )
        assert proc.returncode == 0, (
            f"exported R script failed:\nSTDOUT:\n{proc.stdout}\nSTDERR:\n{proc.stderr}"
        )
        actual = {}
        for line in proc.stdout.splitlines():
            m = re.match(r"^RT (\w+)\s+([-\d.eE+]+)\s*$", line.strip())
            if m:
                actual[m.group(1)] = float(m.group(2))

    assert actual["sh_r"] == pytest.approx(app["split_half_r"], abs=0.001)
    assert actual["sh_sb"] == pytest.approx(app["spearman_brown"], abs=0.001)

    # Discrimination: the column-id order gives a different positive coefficient,
    # so the assertions above could not pass on the old sort. Read through the
    # app's own computation, on a second group over the same items in id order
    # (added after the export, so the script carries one split-half).
    db.add(AnalysisDomain(id=ID_ORDER_DOMAIN, project_id=ORDER_PID, name="Id order",
                          sequence_order=1))
    db.flush()
    for seq, cid in enumerate(sorted(ORDER_COLS.values())):
        db.add(AnalysisDomainMember(domain_id=ID_ORDER_DOMAIN, member_type="column",
                                    member_id=cid, sequence_order=seq))
    db.add(StatisticalTest(id=9631, project_id=ORDER_PID, test_type="split_half",
                           target_type="analysis_domain", target_id=ID_ORDER_DOMAIN,
                           config="{}"))
    db.flush()
    by_id = compute_statistical_test(db, db.get(StatisticalTest, 9631))
    assert app["split_half_r"] > 0 and by_id["split_half_r"] > 0
    assert abs(app["split_half_r"] - by_id["split_half_r"]) > 0.2
