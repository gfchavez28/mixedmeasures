"""#2170 — a saved analysis of a variable nobody answered does not stop the R script.

`names(x) <- c("value", "count")` over an empty table, a data frame of an empty table beside one name,
and `prop.test` over nobody are errors in R, and an error ends the script: every chart and test after
it was lost. The app draws the variables that have answers and says of the others that they have none.

"Nobody" has five roads here, and the script can only tell when it runs: a blank variable, one of N/As,
one with declared answers that nobody chose, one whose every answer the chart leaves out, and one
answered only by people in none of the chart's groups.
"""
from __future__ import annotations

import json
import re
import subprocess
import tempfile
from pathlib import Path

import pytest

from app.models import Project
from app.models.analysis_domain import AnalysisDomain, AnalysisDomainMember
from app.models.dataset import ColumnType, Dataset, DatasetColumn, DatasetRow, DatasetValue
from app.models.materials import Material, MaterialCollection
from app.models.metric import MetricDefinition
from tests import r_support
from tests.test_export_r_words_2163 import Exported

needs_r = pytest.mark.skipif(not r_support.HAS_R, reason=r_support.SKIP_REASON_R)

PID = 21700
SCORE, BLANK, LATER, SCALE, SAME, HALF, SITE, ARM = (PID * 100 + i for i in range(1, 9))
NONE, SOME = PID + 1, PID + 2      # groups: of two variables nobody answered; of one that has answers and one not
LABELS = {"scale_labels": json.dumps(["Low", "High"]), "scale_values": json.dumps([1, 2])}
COLUMNS = [
    (SCORE, "score", ColumnType.NUMERIC, {}), (BLANK, "blank", ColumnType.NOMINAL, {}),
    (LATER, "later", ColumnType.NUMERIC, {}), (SCALE, "scale", ColumnType.ORDINAL, LABELS),
    (SAME, "same", ColumnType.BINARY, {}), (HALF, "half", ColumnType.NUMERIC, {}),
    (SITE, "site", ColumnType.NOMINAL, {}), (ARM, "arm", ColumnType.NOMINAL, {}),
]
# `half` is answered by the last four alone, who are in no arm; everybody's `same` is No.
ROWS = [{"score": str(i % 5 + 1), "later": "N/A", "same": "No", "site": "NS"[i % 2],
         "arm": "AB"[i % 2] if i < 16 else None, "half": str(i % 3) if i >= 16 else None} for i in range(20)]
UNANSWERED = [BLANK, LATER, SCALE]
SHARE = {"mode": "values", "threshold_values": ["Yes"]}
HIGH = {"mode": "numeric", "operator": ">=", "threshold_numeric": 4}


def _chart(kind, metric, columns=(), groups=(), drawn=(), left_out=(), **more):
    """A saved chart, the names it draws and the names it says nobody answered."""
    return kind, {"metric_type": metric, "column_ids": list(columns), "domain_ids": list(groups), **more}, drawn, left_out


COUNTS, NOBODY = "frequency_distribution", ("blank", "later", "scale")
CHARTS = {
    "Bar": _chart("vertical_bar", COUNTS, [SCORE, *UNANSWERED], drawn=["score"], left_out=NOBODY),
    "Bar with N": _chart("horizontal_bar", COUNTS, [BLANK, SCORE], drawn=["score"], left_out=["blank"],
                         showChartN=True, sort="desc", hiddenResponseOptions=["1"]),
    "Heatmap": _chart("heatmap", COUNTS, [*UNANSWERED, SCORE], drawn=["score"], left_out=NOBODY),
    "Heatmap of nobody": _chart("heatmap", COUNTS, UNANSWERED, left_out=NOBODY, hiddenResponseOptions=["Low"]),
    "Stacked": _chart("stacked_bar", COUNTS, [SCORE, *UNANSWERED], drawn=["score"], left_out=NOBODY),
    "Stacked of nobody": _chart("stacked_bar", COUNTS, UNANSWERED, left_out=NOBODY, sort="custom",
                                custom_order=["High", "Low"]),
    "Bar by site": _chart("vertical_bar", COUNTS, [SCORE, *UNANSWERED], drawn=["score"], left_out=NOBODY,
                          grouping_column_id=SITE, sort="desc"),
    "Bar by site and arm": _chart("vertical_bar", COUNTS, [SCORE, *UNANSWERED, HALF], drawn=["score"],
                                  left_out=[*NOBODY, "half"], grouping_column_id=SITE, grouping_column_id_2=ARM),
    "Bar by arm": _chart("vertical_bar", COUNTS, [SCORE, HALF], drawn=["score"], left_out=["half"],
                         grouping_column_id=ARM),
    "Bar without the only answer": _chart("vertical_bar", COUNTS, [SAME, SCORE], drawn=["score"], left_out=["same"],
                                          exclude_values=["No"]),
    "Heatmap without the only answer": _chart("heatmap", COUNTS, [SAME, SCORE], drawn=["score"], left_out=["same"],
                                              exclude_values=["No"]),
    "Share": _chart("vertical_bar", "proportion", [BLANK, SAME], drawn=["same"], left_out=["blank"],
                    proportion_config=SHARE, showCI=True),
    "Share of high": _chart("vertical_bar", "proportion", [LATER, SCORE], drawn=["score"], left_out=["later"],
                            proportion_config=HIGH, showCI=True, showChartN=True),
    "Mean": _chart("vertical_bar", "mean", [LATER, SCALE, SCORE], drawn=["score"], left_out=["later", "scale"],
                   showCI=True),
    "Mean by site": _chart("vertical_bar", "mean", [LATER, SCORE], drawn=["score"], left_out=["later"],
                           grouping_column_id=SITE, showCI=True),
    "Dumbbell": _chart("dumbbell", "mean", [LATER, SCORE], drawn=["score"], left_out=["later"], grouping_column_id=SITE),
    "Line": _chart("line", "mean", [LATER, SCORE], drawn=["score"]),
    "Line by site": _chart("line", "mean", [LATER, SCORE], drawn=["score"], grouping_column_id=SITE),
    **{f"Group {metric}": _chart("vertical_bar", metric, groups=[NONE, SOME], drawn=["Some"], left_out=["None of them"],
                                 showCI=True, proportion_config=HIGH)
       for metric in (COUNTS, "proportion", "mean", "domain_aggregate")},
    "Group split": _chart("vertical_bar", COUNTS, groups=[SOME], drawn=["score"], left_out=["later"], decompose=True),
}


def _seed(db):
    db.add(Project(id=PID, name="Nobody", user_id=1))
    db.flush()
    db.add(Dataset(id=PID, project_id=PID, name="survey"))
    db.flush()
    for order, (cid, name, kind, extra) in enumerate(COLUMNS):
        db.add(DatasetColumn(id=cid, dataset_id=PID, column_code=name, column_name=name, column_text=name,
                             column_type=kind, sequence_order=order, display_order=order, **extra))
    db.flush()
    for r, row in enumerate(ROWS):
        db.add(DatasetRow(id=PID * 100 + r, dataset_id=PID, row_identifier=f"R{r}"))
        db.flush()
        for cid, name, kind, _ in COLUMNS:
            text = row.get(name)
            number = 0.0 if name == "same" else float(text) if name in ("score", "half") and text else None
            db.add(DatasetValue(row_id=PID * 100 + r, column_id=cid, value_text=text, value_numeric=number))
    for did, name, members in ((NONE, "None of them", (LATER, SCALE)), (SOME, "Some", (SCORE, LATER))):
        db.add(AnalysisDomain(id=did, project_id=PID, name=name, sequence_order=did))
        db.flush()
        for i, cid in enumerate(members):
            db.add(AnalysisDomainMember(domain_id=did, member_type="column", member_id=cid, sequence_order=i))
    db.add(MaterialCollection(id=PID, project_id=PID, name="Charts"))
    db.flush()


def _save(db, name, kind, cfg, tab="descriptives", order=0):
    db.add(Material(collection_id=PID, material_type=kind, auto_name=name, source_tab=tab, display_order=order,
                    config=json.dumps(cfg)))
    db.flush()


# `ggplot` itself says what it is asked to draw, and still draws it.
_HEAD = r'''
.drawn <- list(); .chart <- ""
ggplot <- function(data, ...) {
  .drawn[[length(.drawn) + 1]] <<- cbind(.chart = .chart, data)
  ggplot2::ggplot(data, ...)
}
'''
_TAIL = r'''
for (d in .drawn) for (i in seq_len(nrow(d))) {
  got <- if (!is.null(d$pct)) d$pct[i] else if (!is.null(d$value)) d$value[i] else if (!is.null(d$mean)) d$mean[i] else NA
  cat("DRAWN", d$.chart[i], as.character(if (!is.null(d$variable)) d$variable[i] else if (!is.null(d$label)) d$label[i] else ""),
      if (is.na(got)) "nothing" else "something", "\n", sep = "\t")
}
cat("PLOTS", length(.drawn), "\nREACHED THE END\n")
'''


def _run(db) -> tuple[str, dict[str, list[tuple[str, str]]]]:
    """The script as exported, its printing and its plots included. Its output, and chart -> what it drew."""
    out = Exported(db, PID)
    text = re.sub(r"^# ---- Chart: (.*) ----$", r'\g<0>\n.chart <- "\1"; cat("CHART", .chart, "\\n")', out.script, flags=re.M)
    with tempfile.TemporaryDirectory() as d:
        for name, body in out.files.items():
            (Path(d) / name).write_bytes(body)
        (Path(d) / "run.R").write_text(_HEAD + text + _TAIL, encoding="utf-8")
        done = subprocess.run([r_support.RSCRIPT, "run.R"], cwd=d, capture_output=True, text=True, timeout=300)
    assert "REACHED THE END" in done.stdout, f"the script stopped:\n{done.stdout[-1500:]}\n{done.stderr[-1500:]}"
    drawn: dict[str, list[tuple[str, str]]] = {}
    for line in done.stdout.splitlines():
        if line.startswith("DRAWN\t"):
            _, chart, name, what = line.split("\t")[:4]
            drawn.setdefault(chart, []).append((name, what))
    return done.stdout, drawn


@needs_r
def test_every_chart_draws_what_was_answered_and_names_what_was_not(db_session):
    db = db_session
    _seed(db)
    for i, (name, (kind, cfg, _, _)) in enumerate(CHARTS.items()):
        _save(db, name, kind, cfg, order=i)
    out, drawn = _run(db)
    said = {m[1]: m[2] for m in re.finditer(r"^CHART (.*?) ?\n(.*?)(?=^CHART |^DRAWN|\Z)", out, re.M | re.S)}
    assert set(said) == set(CHARTS)
    for name, (kind, cfg, draws, left_out) in CHARTS.items():
        assert re.findall(r"^Not drawn: nobody answered (.*) \(or every answer is left out\)\.$", said[name], re.M) \
            == list(left_out), name
        if not draws:
            assert name not in drawn, name
            continue
        assert any(what == "something" for _, what in drawn[name]), name
        named = {n for n, what in drawn[name] if n and what == "something"}
        assert named in (set(draws), set()), name       # a bar of one variable's answers has no name in its rows
        assert not named & set(left_out), name


@needs_r
def test_the_metric_section_says_there_is_nobody_and_goes_on(db_session):
    db = db_session
    _seed(db)
    _save(db, "Share", "vertical_bar", CHARTS["Share"][1])
    _save(db, "Share of high", "vertical_bar", CHARTS["Share of high"][1], order=1)
    out, _ = _run(db)
    section = out.split("CHART ", 1)[0]
    assert re.findall(r"^Not computed: nobody answered (\w+)", section, re.M) == ["blank", "later"]
    assert section.count("sample estimates:") == 2      # `same` and `score`: each beside one nobody answered


@needs_r
def test_the_other_saved_analyses_reach_the_end_too(db_session):
    """The rest of the population: they did not stop the script before, and still do not."""
    db = db_session
    _seed(db)
    _save(db, "Cross", "cross_tab", {"column_ids": [BLANK], "cross_tab_column_id": SCALE}, tab="crosstabs")
    _save(db, "Cross with answers", "cross_tab", {"column_ids": [SITE], "cross_tab_column_id": SCALE}, tab="crosstabs")
    _save(db, "Together", "correlation_matrix", {"column_ids": [LATER, SCALE, SCORE]}, tab="correlations")
    for nonparametric in (False, True):
        _save(db, "Compared", "comparison", {"column_ids": [LATER, SCORE], "compare_by": SITE,
                                             "nonparametric": nonparametric}, tab="comparisons")
    for i, (kind, source, by) in enumerate(((COUNTS, BLANK, None), (COUNTS, SCALE, SITE), ("mean", LATER, None),
                                            ("mean", LATER, SITE), (COUNTS, SCALE, None))):
        db.add(MetricDefinition(id=PID + 10 + i, project_id=PID, name=f"m{i}", metric_type=kind, config="{}",
                                origin="human", input_source_type="dataset_column", input_source_id=source,
                                grouping_column_id=by, stale=False))
    db.flush()
    out, _ = _run(db)
    assert out.count("Chi-square not computed: fewer than two observed rows or columns.") == 2
    assert "Not computed: later with score" in out


def test_the_script_answers_an_empty_table_with_its_columns():
    """Read, so that the helper is one: no arm names the columns of a table by itself."""
    source = (Path(__file__).resolve().parents[1] / "app/routers/export_r.py").read_text(encoding="utf-8")
    assert source.count('c("value", "count")') == source.count('c("group", "value", "count")') == 0
    assert source.count(".mm_rows(") >= 4 and "names(tbl)" not in source
