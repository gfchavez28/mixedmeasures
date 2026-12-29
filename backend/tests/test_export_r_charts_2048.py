"""#2048 — the R script's other figures draw the app's numbers, or say they do not.

Measured by #2043's probe (2026-12-20c) on `test_export_r_grouped_metric_1636.py`'s fixture:
(a) a heatmap and an ungrouped line kept the answers the chart leaves out (Yes 58.3 % where the
app shows 100 %; a line at 184.83 where the app shows 22.0); (b) a saved proportion's text rule
over one variable was exact, where the app trims and folds case (a threshold of "yes" counted 0
where the app counts 7); (c) a variable group was dropped from a heatmap or a stacked bar without
a word; (d) a scale-score bar drew each item's mean and never the score; (e) an ungrouped mean or
proportion bar drew no interval under *Show CI* and no subtitle, footnote or N.

Found at pickup and fixed with it: an ungrouped LINE also dropped a variable group without a
word, and drew a mean of a category with no numbers (its labels' positions); the GROUPED mean bar
drew an interval over two values, where the app draws none below three (`_ci_mean`), and had no
subtitle, footnote or N either.

Every drawn value is SOURCED in real R and compared with `compute_metric`'s own result for the
same chart — the oracle is the app (#1039 h). Each chart's objects are captured where the script
writes its `ggsave` comment, since charts reuse object names.
"""
from __future__ import annotations

import io
import json
import re
import subprocess
import tempfile
import zipfile
from pathlib import Path

import asyncio
import pytest

from app.models.analysis_domain import AnalysisDomain, AnalysisDomainMember
from app.models.materials import Material, MaterialCollection
from app.models.metric import MetricDefinition
from app.models.user import User
from app.routers.export_r import _slugify
from app.services.metrics import compute_metric
from tests import r_support
from tests.test_export_r_grouped_metric_1636 import (
    C_ANS, C_LEVEL, C_SCORE, C_SCORE2, C_TEAM, DOMAIN, PID, ROWS, _seed,
)
from tests.test_export_r_score_names import _zip

needs_r = pytest.mark.skipif(not r_support.HAS_R, reason=r_support.SKIP_REASON_R)

COLLECTION = PID * 10 + 48
MIXED = PID + 48     # score and ans: a category with no numbers has no item mean in the app
THREE = PID + 49     # score, score2 and level: three items, so the scale score has an interval
FEW = ["1", "2", "3", "4", "6", "7", "8", "9", "12", "15"]   # leaves score's 20 and 30: n = 2
PROP_NUM = {"mode": "numeric", "operator": ">=", "threshold_numeric": 10}

# (material type, config, name). Names are distinct slugs: each chart's objects are kept by it.
CHARTS = [
    ("heatmap", {"metric_type": "frequency_distribution", "column_ids": [C_ANS],
                 "exclude_values": ["no"]}, "Heatmap without no"),
    ("heatmap", {"metric_type": "frequency_distribution", "column_ids": [C_ANS],
                 "domain_ids": [DOMAIN]}, "Heatmap with a group"),
    ("stacked_bar", {"metric_type": "frequency_distribution", "domain_ids": [DOMAIN]},
     "Stacked group only"),
    ("stacked_bar", {"metric_type": "frequency_distribution", "column_ids": [C_ANS],
                     "domain_ids": [DOMAIN], "exclude_values": ["no"]}, "Stacked without no"),
    ("line", {"metric_type": "mean", "column_ids": [C_SCORE2], "domain_ids": [DOMAIN],
              "exclude_values": ["999"]}, "Line without 999"),
    ("line", {"metric_type": "mean", "column_ids": [C_ANS, C_SCORE]}, "Line with a category"),
    ("vertical_bar", {"metric_type": "domain_aggregate", "domain_ids": [DOMAIN], "showCI": True},
     "Scale score"),
    ("vertical_bar", {"metric_type": "domain_aggregate", "domain_ids": [DOMAIN],
                      "exclude_values": ["999"]}, "Scale score without 999"),
    ("vertical_bar", {"metric_type": "domain_aggregate", "domain_ids": [MIXED]},
     "Scale score with a category"),
    ("horizontal_bar", {"metric_type": "domain_aggregate", "domain_ids": [THREE], "showCI": True,
                        "showChartN": True}, "Scale score of three"),
    ("vertical_bar", {"metric_type": "mean", "column_ids": [C_SCORE], "showCI": True,
                      "showChartN": True, "footnote": "Survey", "subtitle": "Wave one"},
     "Mean with everything"),
    ("vertical_bar", {"metric_type": "mean", "column_ids": [C_SCORE], "showCI": True,
                      "exclude_values": FEW}, "Mean of two"),
    ("vertical_bar", {"metric_type": "proportion", "column_ids": [C_ANS], "showCI": True,
                      "proportion_config": {"mode": "values", "threshold_values": ["yes"]}},
     "Said yes"),
    ("vertical_bar", {"metric_type": "proportion", "column_ids": [C_SCORE], "showCI": True,
                      "proportion_config": PROP_NUM}, "Score at 10 or more"),
    ("vertical_bar", {"metric_type": "mean", "domain_ids": [DOMAIN], "showCI": True},
     "Pooled mean"),
    ("vertical_bar", {"metric_type": "mean", "domain_ids": [DOMAIN], "showCI": True,
                      "showChartN": True, "exclude_values": ["999"]}, "Pooled mean without 999"),
    ("vertical_bar", {"metric_type": "proportion", "domain_ids": [DOMAIN], "showCI": True,
                      "proportion_config": PROP_NUM}, "Pooled at 10 or more"),
    ("vertical_bar", {"metric_type": "proportion", "domain_ids": [DOMAIN], "showCI": True,
                      "exclude_values": ["999"],
                      "proportion_config": {"mode": "values", "threshold_values": ["10", "20"]}},
     "Pooled said ten or twenty"),
    ("vertical_bar", {"metric_type": "mean", "column_ids": [C_SCORE], "showCI": True,
                      "showChartN": True, "grouping_column_id": C_TEAM, "exclude_values": ["12"]},
     "Mean by team"),
]

KEEP = (
    '.mm_kept[["{slug}"]] <- list(bar = if (exists("bar_data")) bar_data,'
    ' n = if (exists("bar_n")) bar_n, hm = if (exists("hm_long")) hm_long,'
    ' sb = if (exists("sb_long")) sb_long, line = if (exists("line_data")) line_data);'
    " suppressWarnings(rm(bar_data, bar_n, hm_long, sb_long, line_data))\n"
)
DUMP = r'''
.f <- function(v) if (is.null(v) || length(v) == 0) "NULL" else if (is.na(v)) "NA" else format(v, digits = 15)
for (k in names(.mm_kept)) {
  x <- .mm_kept[[k]]
  if (!is.null(x$bar)) for (i in seq_len(nrow(x$bar))) cat("BAR", k,
    as.character(x$bar[[if ("group" %in% names(x$bar)) "group" else "label"]][i]),
    .f(x$bar$value[i]), .f(x$bar$ci_lower[i]), .f(x$bar$ci_upper[i]), "\n", sep = "\t")
  if (!is.null(x$n)) cat("N", k, .f(x$n), "\n", sep = "\t")
  if (!is.null(x$hm)) for (i in seq_len(nrow(x$hm))) cat("HM", k, x$hm$variable[i],
    x$hm$value[i], .f(x$hm$pct[i]), "\n", sep = "\t")
  if (!is.null(x$sb)) for (i in seq_len(nrow(x$sb))) cat("SB", k, x$sb$variable[i],
    x$sb$value[i], .f(x$sb$count[i]), "\n", sep = "\t")
  if (!is.null(x$line)) for (i in seq_len(nrow(x$line))) cat("LINE", k,
    as.character(x$line$variable[i]), .f(x$line$value[i]), "\n", sep = "\t")
}
if (exists("count_meeting")) cat("COUNT_MEETING", count_meeting, "\n", sep = "\t")
cat("RAN_TO_THE_END\n")
'''


def _groups(db):
    """Two more variable groups beside the fixture's *Both scores*."""
    for did, name, members in ((MIXED, "Score and answer", (C_SCORE, C_ANS)),
                               (THREE, "Three items", (C_SCORE, C_SCORE2, C_LEVEL))):
        db.add(AnalysisDomain(id=did, project_id=PID, name=name, sequence_order=did - PID))
        db.flush()
        for i, cid in enumerate(members):
            db.add(AnalysisDomainMember(domain_id=did, member_type="column", member_id=cid,
                                        sequence_order=i))
    db.flush()


def _results(db, mt, src, *, src_type="dataset_column", config=None, excl=None, grp=None):
    """The app's own results for the chart: group value -> {n, ...result_data}."""
    m = MetricDefinition(project_id=PID, name="oracle", metric_type=mt,
                         config=json.dumps(config or {}), input_source_type=src_type,
                         input_source_id=src, grouping_column_id=grp,
                         exclude_values=json.dumps(excl) if excl else None,
                         origin="auto", stale=False)
    db.add(m)
    db.flush()
    compute_metric(db, m)
    db.flush()
    return {r.group_value: {"n": r.valid_n, **json.loads(r.result_data)} for r in m.results}


def _app(db, mt, src, **kw) -> dict:
    """An ungrouped chart's one result."""
    (only,) = _results(db, mt, src, **kw).values()
    return only


def _materials(db, charts):
    db.add(MaterialCollection(id=COLLECTION, project_id=PID, name="Charts"))
    db.flush()
    for i, (mtype, cfg, name) in enumerate(charts):
        db.add(Material(id=PID * 10 + 700 + i, collection_id=COLLECTION, material_type=mtype,
                        config=json.dumps(cfg), auto_name=name, source_tab="descriptives",
                        display_order=700 + i))
    db.flush()
    return asyncio.run(_zip(PID, db.get(User, 1), db))


def _script(raw: bytes) -> str:
    with zipfile.ZipFile(io.BytesIO(raw)) as zf:
        return zf.read(next(n for n in zf.namelist() if n.endswith(".R"))).decode()


def _section(script: str, name: str) -> str:
    return script.split(f"# ---- Chart: {name} ----", 1)[1].split("\n# ---- ", 1)[0]


def _source(raw: bytes) -> list[list[str]]:
    """Sources the script with each chart's objects kept where its `ggsave` comment stands, then
    prints them: one tab-separated row per value."""
    with tempfile.TemporaryDirectory() as d:
        work = Path(d)
        with zipfile.ZipFile(io.BytesIO(raw)) as zf:
            zf.extractall(work)
            setup = next(n for n in zf.namelist() if n.endswith(".R"))
        path = work / setup
        text = re.sub(r'^# ggsave\("([a-z0-9_]+)\.pdf"',
                      lambda m: KEEP.format(slug=m.group(1)) + m.group(0),
                      path.read_text(encoding="utf-8"), flags=re.M)
        path.write_text(".mm_kept <- list()\n" + text, encoding="utf-8")
        (work / "run.R").write_text(
            "invisible(capture.output(suppressWarnings(suppressMessages("
            f'source("{setup}", echo = FALSE)))))\n' + DUMP, encoding="utf-8")
        proc = subprocess.run([r_support.RSCRIPT, "run.R"], cwd=str(work),
                              capture_output=True, text=True, timeout=300)
    assert proc.returncode == 0, f"the exported script did not run:\n{proc.stdout}\n{proc.stderr}"
    assert "RAN_TO_THE_END" in proc.stdout
    return [line.split("\t")[:-1] for line in proc.stdout.splitlines() if "\t" in line]


def _num(text: str) -> float | None:
    return None if text in ("NA", "NULL") else float(text)


def _close(got: float | None, want: float | None, tol: float) -> bool:
    return (got is None and want is None) or (
        got is not None and want is not None and abs(got - want) <= tol)


def test_the_fixture_tells_the_old_figures_from_the_apps(db_session):
    """#707a — on every arm fixed, what the old script drew differs from what the app draws."""
    db = db_session
    _seed(db)
    _groups(db)
    answers = [r[5] for r in ROWS]
    # (a) The exclusion moves the heatmap's shares and the line's mean.
    assert _app(db, "frequency_distribution", C_ANS, excl=["no"])["percentages"]["Yes"] == 100.0
    assert answers.count("Yes") / len(answers) < 0.6
    second = [r[4] for r in ROWS]
    assert _app(db, "mean", C_SCORE2, excl=["999"])["mean"] == 22.0 != sum(second) / len(second)
    # (b) The text rule folds case: every stored answer is "Yes", so an exact "yes" counts none.
    assert _app(db, "proportion", C_ANS, config={"mode": "values", "threshold_values": ["yes"]}
                )["count_meeting"] == answers.count("Yes") > 0 and "yes" not in answers
    # (d) The score is neither item's mean; a category's item is left out of it.
    score = _app(db, "domain_aggregate", DOMAIN, src_type="dataset_domain")["aggregate_value"]
    items = [_app(db, "mean", c)["mean"] for c in (C_SCORE, C_SCORE2)]
    assert all(abs(score - i) > 1 for i in items)
    assert _app(db, "domain_aggregate", MIXED, src_type="dataset_domain")["aggregate_value"] == \
        pytest.approx(items[0], abs=1e-4)
    # (e) No interval below three values, where R's t would draw one over two.
    two = _app(db, "mean", C_SCORE, excl=FEW)
    assert two["n"] == 2 and two["ci_lower"] is None
    # A pooled mean's interval is over records, not over its values as if each were a person.
    pooled = _app(db, "mean", DOMAIN, src_type="dataset_domain")
    assert pooled["record_count"] == len(ROWS) < pooled["n"]


@needs_r
def test_every_figure_draws_the_apps_number(db_session):
    db = db_session
    _seed(db)
    _groups(db)
    raw = _materials(db, CHARTS)
    script = _script(raw)
    rows = _source(raw)

    def kept(kind: str, name: str) -> list[list[str]]:
        slug = _slugify(name, max_len=40)
        return [r[2:] for r in rows if r[0] == kind and r[1] == slug]

    def bar(name: str) -> tuple[float | None, float | None, float | None]:
        ((_label, v, lo, hi),) = kept("BAR", name)
        return _num(v), _num(lo), _num(hi)

    def n_of(name: str) -> float:
        ((n,),) = kept("N", name)
        return float(n)

    # (a) The heatmap leaves out what the chart excluded, before its shares.
    shares = {v: float(p) for _var, v, p in kept("HM", "Heatmap without no") if float(p)}
    assert shares == {k: pytest.approx(v, abs=0.06) for k, v in _app(
        db, "frequency_distribution", C_ANS, excl=["no"])["percentages"].items() if v}

    # (c) A group's row is its pooled answers, as the app pools them.
    pooled = _app(db, "frequency_distribution", DOMAIN, src_type="dataset_domain")
    hm = {v: float(p) for var, v, p in kept("HM", "Heatmap with a group") if var == "Both scores"}
    assert {k: v for k, v in hm.items() if v} == {
        k: pytest.approx(v, abs=0.06) for k, v in pooled["percentages"].items() if v}
    assert {var for var, _v, _p in kept("HM", "Heatmap with a group")} == {"ans", "Both scores"}
    for name in ("Stacked group only", "Stacked without no"):
        sb = {v: int(float(c)) for var, v, c in kept("SB", name) if var == "Both scores"}
        assert {k: c for k, c in sb.items() if c} == {k: c for k, c in pooled["counts"].items() if c}
    sb_ans = {v: int(float(c)) for var, v, c in kept("SB", "Stacked without no") if var == "ans"}
    assert {k: c for k, c in sb_ans.items() if c} == {
        k: c for k, c in _app(db, "frequency_distribution", C_ANS, excl=["no"])["counts"].items() if c}

    # (a, and at pickup) The line's points are the app's means: its exclusion, a group's pooled
    # mean; a category with no numbers has no point.
    line = dict(kept("LINE", "Line without 999"))
    assert _num(line["score2"]) == pytest.approx(_app(db, "mean", C_SCORE2, excl=["999"])["mean"])
    assert _num(line["Both scores"]) == pytest.approx(_app(
        db, "mean", DOMAIN, src_type="dataset_domain", excl=["999"])["mean"], abs=1e-3)
    line = dict(kept("LINE", "Line with a category"))
    assert line["ans"] == "NA" and _num(line["score"]) == pytest.approx(9.75)
    assert "# Not drawn: ans — in Mixed Measures a category with no numbers has no mean." in \
        _section(script, "Line with a category")

    # (d) One bar, the score; an item with no numbers left out and named; an interval over items
    # only from three (two here: none, as in the app).
    for name, did, excl in (("Scale score", DOMAIN, None), ("Scale score without 999", DOMAIN, ["999"]),
                            ("Scale score with a category", MIXED, None),
                            ("Scale score of three", THREE, None)):
        app = _app(db, "domain_aggregate", did, src_type="dataset_domain", excl=excl)
        value, lo, hi = bar(name)
        assert value == pytest.approx(app["aggregate_value"], abs=1e-3), name
        assert len(kept("BAR", name)) == 1, name
    assert bar("Scale score")[1:] == (None, None)
    three = _app(db, "domain_aggregate", THREE, src_type="dataset_domain")
    assert three["ci_lower"] is not None
    # 0.01: the app's t is a four-place table (`_t_critical`: 4.3027 at 2 df, R's `qt` 4.302653),
    # and this interval's margin is about 257, so the table alone moves it by 0.003.
    assert bar("Scale score of three")[1:] == (pytest.approx(three["ci_lower"], abs=0.01),
                                               pytest.approx(three["ci_upper"], abs=0.01))
    assert n_of("Scale score of three") == three["n"]
    assert "# Left out, as in Mixed Measures: a category with no numbers has no item mean (ans)." \
        in _section(script, "Scale score with a category")

    # (e) The interval the app draws, and its N; none below its floor.
    checks = [
        ("Mean with everything", _app(db, "mean", C_SCORE)),
        ("Mean of two", _app(db, "mean", C_SCORE, excl=FEW)),
        ("Said yes", _app(db, "proportion", C_ANS,
                          config={"mode": "values", "threshold_values": ["yes"]})),
        ("Score at 10 or more", _app(db, "proportion", C_SCORE, config=PROP_NUM)),
        ("Pooled mean", _app(db, "mean", DOMAIN, src_type="dataset_domain")),
        ("Pooled mean without 999", _app(db, "mean", DOMAIN, src_type="dataset_domain",
                                         excl=["999"])),
        ("Pooled at 10 or more", _app(db, "proportion", DOMAIN, src_type="dataset_domain",
                                      config=PROP_NUM)),
        ("Pooled said ten or twenty", _app(
            db, "proportion", DOMAIN, src_type="dataset_domain", excl=["999"],
            config={"mode": "values", "threshold_values": ["10", "20"]})),
    ]
    for name, app in checks:
        want = app.get("percentage", app.get("mean"))
        tol = 0.06 if "percentage" in app else 1e-3   # the app rounds a share to one place
        value, lo, hi = bar(name)
        assert _close(value, want, tol), (name, value, want)
        assert _close(lo, app["ci_lower"], tol) and _close(hi, app["ci_upper"], tol), (
            name, lo, hi, app["ci_lower"], app["ci_upper"])
    assert bar("Mean of two")[1:] == (None, None)
    assert n_of("Mean with everything") == 12
    assert n_of("Pooled mean without 999") == _app(
        db, "mean", DOMAIN, src_type="dataset_domain", excl=["999"])["n"]
    block = _section(script, "Mean with everything")
    assert 'subtitle = "Wave one"' in block and 'caption = paste0("Survey N = ", bar_n)' in block
    assert "geom_errorbar(" in block

    # At pickup: a grouped mean bar draws no interval over two values (East keeps 15 and 20), and
    # its N is the drawn groups' values added up (`statedChartN`).
    by_team = _results(db, "mean", C_SCORE, excl=["12"], grp=C_TEAM)
    drawn = {g: r for g, r in by_team.items() if g is not None}
    assert drawn["East"]["n"] == 2 and drawn["East"]["ci_lower"] is None
    got = {label: (_num(v), _num(lo), _num(hi)) for label, v, lo, hi in kept("BAR", "Mean by team")}
    assert set(got) == set(drawn)
    for g, r in drawn.items():
        assert _close(got[g][0], r["mean"], 1e-3) and _close(got[g][1], r["ci_lower"], 1e-3) \
            and _close(got[g][2], r["ci_upper"], 1e-3), (g, got[g], r)
    assert n_of("Mean by team") == sum(r["n"] for r in drawn.values())

    for _mtype, _cfg, name in CHARTS:
        assert "ggplot(" in _section(script, name), name


@needs_r
def test_a_saved_proportions_text_rule_is_the_apps(db_session):
    """(b) The metric section's one-variable proportion trims and folds case, as the app does."""
    db = db_session
    _seed(db)
    # Every stored answer is "Yes" or "No"; the app folds the answer's case (and trims it).
    raw = _materials(db, [("summary_table", {
        "metric_type": "proportion", "column_ids": [C_ANS],
        "proportion_config": {"mode": "values", "threshold_values": ["yes"]}}, "Said yes")])
    (count,) = [r[1] for r in _source(raw) if r[0] == "COUNT_MEETING"]
    assert int(count) == _app(db, "proportion", C_ANS, config={
        "mode": "values", "threshold_values": ["yes"]})["count_meeting"] == 7
