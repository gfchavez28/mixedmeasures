"""#2043 — an UNGROUPED bar chart in the R script draws the app's number, or says it does not.

#2031's probe found three faults in the *Charts* section's ungrouped bar arm: (a) a proportion bar
drew `mean()` of the variable under the axis title "Mean" (score >= 10: 9.75, where the app shows
33.3%), and of a text variable `mean()` of a factor, NA; (b) a frequency bar with *Show N* wrote
the words `N = nrow(data)` as its caption; (c) a bar of a variable group's MEAN wrote only its
`ggsave` comment — no plot, no word. Reading the arm at pickup found the rest of (c)'s population
(a group's frequency and proportion bars fell through the same way) and one more wrong figure on
(a)'s line: an ungrouped MEAN read `mean(data$x)`, NA for a coded variable (its column is a
factor) and blind to the chart's exclusions.

Every drawn value is SOURCED in real R and compared with `compute_metric`'s own result for the
same chart — the oracle is the app (#1039 h). Each chart's frame is captured where the script
writes its `ggsave` comment, since the scalar arm reuses one object name (`bar_data`).
"""
from __future__ import annotations

import asyncio
import io
import json
import re
import subprocess
import tempfile
import zipfile
from pathlib import Path

import pytest

from app.models.materials import Material, MaterialCollection
from app.models.metric import MetricDefinition
from app.models.user import User
from app.routers.export_r import _slugify
from app.services.metrics import compute_metric
from tests import r_support
from tests.test_export_r_grouped_metric_1636 import (
    C_ANS, C_LEVEL, C_SCORE, C_SCORE2, DOMAIN, HOSTILE, LEVELS, PID, ROWS, _seed,
)
from tests.test_export_r_score_names import _zip

needs_r = pytest.mark.skipif(not r_support.HAS_R, reason=r_support.SKIP_REASON_R)

COLLECTION = PID * 10 + 43
PROP_NUM = {"mode": "numeric", "operator": ">=", "threshold_numeric": 10}
PROP_TEXT = {"mode": "values", "threshold_values": ["yes"]}   # lower-case: the app folds case

# (material type, config, name). Every one ungrouped.
CHARTS = [
    ("vertical_bar", {"metric_type": "proportion", "column_ids": [C_SCORE],
                      "proportion_config": PROP_NUM}, "Score at 10 or more"),
    ("horizontal_bar", {"metric_type": "proportion", "column_ids": [C_ANS],
                        "proportion_config": PROP_TEXT}, "Said yes"),
    ("vertical_bar", {"metric_type": "mean", "column_ids": [C_LEVEL]}, "Mean level"),
    ("vertical_bar", {"metric_type": "mean", "column_ids": [C_SCORE2], "exclude_values": ["999"]},
     "Second score without 999"),
    ("vertical_bar", {"metric_type": "mean", "domain_ids": [DOMAIN]}, "Both scores mean"),
    ("vertical_bar", {"metric_type": "proportion", "domain_ids": [DOMAIN],
                      "proportion_config": PROP_NUM}, "Both scores at 10 or more"),
    ("vertical_bar", {"metric_type": "frequency_distribution", "domain_ids": [DOMAIN]},
     "Both scores answers"),
    ("vertical_bar", {"metric_type": "frequency_distribution", "column_ids": [C_ANS],
                      "exclude_values": ["no"], "showChartN": True, "footnote": "Survey"},
     "Answers with N"),
    ("vertical_bar", {"metric_type": "mean", "column_ids": [C_ANS]}, "Mean of a category"),
    # #1468: a threshold value is user text written into live code.
    ("vertical_bar", {"metric_type": "proportion", "column_ids": [C_ANS],
                      "proportion_config": {"mode": "values", "threshold_values": [HOSTILE, "No"]}},
     "Hostile threshold"),
]
NOT_DRAWN_NAMES = {"Mean of a category"}


def _app(db, mt, src, *, src_type="dataset_column", config=None, excl=None) -> dict:
    """The app's own result for the chart (ungrouped: its one result)."""
    m = MetricDefinition(project_id=PID, name="oracle", metric_type=mt,
                         config=json.dumps(config or {}), input_source_type=src_type,
                         input_source_id=src, exclude_values=json.dumps(excl) if excl else None,
                         origin="auto", stale=False)
    db.add(m)
    db.flush()
    compute_metric(db, m)
    db.flush()
    (r,) = m.results
    return {"n": r.valid_n, **json.loads(r.result_data)}


def _export(db) -> str:
    db.add(MaterialCollection(id=COLLECTION, project_id=PID, name="Charts"))
    db.flush()
    for i, (mtype, cfg, name) in enumerate(CHARTS):
        db.add(Material(id=PID * 10 + 600 + i, collection_id=COLLECTION, material_type=mtype,
                        config=json.dumps(cfg), auto_name=name, source_tab="descriptives",
                        display_order=300 + i))
    db.flush()
    raw = asyncio.run(_zip(PID, db.get(User, 1), db))
    return raw


def _script(raw: bytes) -> str:
    with zipfile.ZipFile(io.BytesIO(raw)) as zf:
        return zf.read(next(n for n in zf.namelist() if n.endswith(".R"))).decode()


def _section(script: str, name: str) -> str:
    return script.split(f"# ---- Chart: {name} ----", 1)[1].split("\n# ---- ", 1)[0]


def _run_capturing_each_chart(raw: bytes) -> dict[str, str]:
    """Sources the script with each chart's `bar_data` value kept where its `ggsave` comment
    stands (the scalar arm reuses the name), then prints every kept value and every frequency
    frame. Returns tag -> printed text."""
    with tempfile.TemporaryDirectory() as d:
        work = Path(d)
        with zipfile.ZipFile(io.BytesIO(raw)) as zf:
            zf.extractall(work)
            setup = next(n for n in zf.namelist() if n.endswith(".R"))
        path = work / setup
        text = path.read_text(encoding="utf-8")
        text = re.sub(
            r'^# ggsave\("([a-z0-9_]+)\.pdf"',
            lambda m: (f'.mm_kept[["{m.group(1)}"]] <- if (exists("bar_data")) bar_data$value'
                       ' else "none"; suppressWarnings(rm(bar_data))\n' + m.group(0)),
            text, flags=re.M)
        path.write_text(".mm_kept <- list()\n" + text, encoding="utf-8")
        (work / "run.R").write_text(
            "invisible(capture.output(suppressWarnings(suppressMessages("
            f'source("{setup}", echo = FALSE)))))\n'
            'for (k in names(.mm_kept)) cat("KEPT", k, format(.mm_kept[[k]], digits = 15), "\\n", sep = "\\t")\n'
            'for (o in c("ch_ans", "ch_domainsboth_scores")) if (exists(o)) { f <- get(o);'
            ' for (i in seq_len(nrow(f))) cat("FREQ", o, as.character(f$value[i]), f$count[i],'
            ' format(f$pct[i], digits = 15), "\\n", sep = "\\t") }\n'
            'if (exists("ch_ans_n")) cat("N", "ch_ans", ch_ans_n, "\\n", sep = "\\t")\n'
            'cat("INJECTED_RAN", exists("INJECTED"), "\\n", sep = "\\t")\n'
            'cat("RAN_TO_THE_END\\n")\n',
            encoding="utf-8")
        proc = subprocess.run([r_support.RSCRIPT, "run.R"], cwd=str(work),
                              capture_output=True, text=True, timeout=300)
    assert proc.returncode == 0, f"the exported script did not run:\n{proc.stdout}\n{proc.stderr}"
    return proc.stdout


def _kept(out: str) -> dict[str, str]:
    return {f[1]: f[2].strip() for f in (line.split("\t") for line in out.splitlines())
            if f[0] == "KEPT"}


def test_the_fixture_tells_the_old_figures_from_the_apps(db_session):
    """#707a — on every arm fixed, what the old script drew differs from what the app draws."""
    db = db_session
    _seed(db)
    scores = [r[3] for r in ROWS]
    prop = _app(db, "proportion", C_SCORE, config=PROP_NUM)
    assert sum(scores) / len(scores) == 9.75 and prop["percentage"] == pytest.approx(33.3, abs=0.1)
    # The mean of the coded variable is of its codes; R's mean() of its factor is NA.
    assert _app(db, "mean", C_LEVEL)["mean"] == pytest.approx(
        sum(LEVELS.index(r[2]) + 1 for r in ROWS) / len(ROWS), abs=1e-3)
    # The exclusion moves the mean the old line drew.
    second = [r[4] for r in ROWS]
    assert _app(db, "mean", C_SCORE2, excl=["999"])["mean"] != pytest.approx(
        sum(second) / len(second), abs=1)
    # The text rule folds case: "yes" counts every "Yes"; an exact match counts none.
    assert _app(db, "proportion", C_ANS, config=PROP_TEXT)["count_meeting"] == sum(
        1 for r in ROWS if r[5] == "Yes") > 0


@needs_r
def test_every_ungrouped_bar_draws_the_apps_number(db_session):
    db = db_session
    _seed(db)
    raw = _export(db)
    script = _script(raw)
    out = _run_capturing_each_chart(raw)
    assert "RAN_TO_THE_END" in out
    kept = _kept(out)

    def value(name: str) -> float:
        return float(kept[_slugify(name, max_len=40)])

    assert value("Score at 10 or more") == pytest.approx(
        _app(db, "proportion", C_SCORE, config=PROP_NUM)["percentage"], abs=0.05)
    assert value("Said yes") == pytest.approx(
        _app(db, "proportion", C_ANS, config=PROP_TEXT)["percentage"], abs=0.05)
    assert value("Mean level") == pytest.approx(_app(db, "mean", C_LEVEL)["mean"], abs=1e-3)
    assert value("Second score without 999") == pytest.approx(
        _app(db, "mean", C_SCORE2, excl=["999"])["mean"], abs=1e-3)
    assert value("Both scores mean") == pytest.approx(
        _app(db, "mean", DOMAIN, src_type="dataset_domain")["mean"], abs=1e-3)
    assert value("Both scores at 10 or more") == pytest.approx(
        _app(db, "proportion", DOMAIN, src_type="dataset_domain", config=PROP_NUM)["percentage"],
        abs=0.05)
    # The hostile value is a value (it matches nothing); "No" still counts — the control that
    # the chart's rule ran over this list.
    assert "INJECTED_RAN\tFALSE" in out, "a threshold value ran as code (#1468)"
    assert value("Hostile threshold") == pytest.approx(_app(
        db, "proportion", C_ANS, config={"mode": "values", "threshold_values": [HOSTILE, "No"]},
    )["percentage"], abs=0.05) == pytest.approx(5 / 12 * 100, abs=0.05)
    for name in ("Score at 10 or more", "Said yes", "Both scores at 10 or more"):
        assert 'y = "Percentage"' in _section(script, name), name

    # A variable group's pooled answers, as the app pools them.
    pooled = _app(db, "frequency_distribution", DOMAIN, src_type="dataset_domain")
    rows = [line.split("\t") for line in out.splitlines() if line.startswith("FREQ\tch_domainsboth")]
    assert {v: int(c) for _, _, v, c, _ in (r[:5] for r in rows) if int(c)} == \
        {k: v for k, v in pooled["counts"].items() if v}

    # Show N: the answers the chart counts (its exclusion out), never the words.
    answers = _app(db, "frequency_distribution", C_ANS, excl=["no"])
    n_line = next(line for line in out.splitlines() if line.startswith("N\tch_ans"))
    assert int(n_line.split("\t")[2]) == answers["n"] == sum(1 for r in ROWS if r[5] == "Yes")
    block = _section(script, "Answers with N")
    assert 'caption = paste0("Survey N = ", ch_ans_n)' in block and "nrow(data)" not in block

    for _mtype, _cfg, name in CHARTS:
        block = _section(script, name)
        if name in NOT_DRAWN_NAMES:
            assert "ggplot(" not in block and "# Not drawn: in Mixed Measures a category with no" \
                " numbers (ans) has no mean or numeric threshold." in block, name
        else:
            assert "ggplot(" in block and "# Not drawn" not in block, name


def test_a_bar_the_script_has_no_form_for_says_so(db_session):
    """The arm's population is closed: a kind with no branch writes a line, never only `ggsave`."""
    db = db_session
    _seed(db)
    db.add(MaterialCollection(id=COLLECTION, project_id=PID, name="Charts"))
    db.add(Material(id=PID * 10 + 699, collection_id=COLLECTION, material_type="vertical_bar",
                    config=json.dumps({"metric_type": "domain_aggregate",
                                       "column_ids": [C_SCORE]}),
                    auto_name="Scale score of a variable", source_tab="descriptives",
                    display_order=1))
    db.flush()
    block = _section(_script(asyncio.run(_zip(PID, db.get(User, 1), db))),
                     "Scale score of a variable")
    assert "# Not drawn: the script has no version of this chart." in block
    assert "ggplot(" not in block
