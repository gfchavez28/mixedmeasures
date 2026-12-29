"""#2163 — the R script looks for an answer's WORDS where the words are.

A yes/no, rating or number variable's cell in the exported CSV is its NUMBER. The script looked for
*Yes*, or for a left-out `999.0`, in that number: the share of *Yes* read 0% where the app said 60%,
a chart that leaves out *No* drew it, and `999.0` stayed in a mean. The guards of #2043 and #2048
typed their yes/no variable *nominal*, the one type whose cell does hold the word.

So where a saved analysis reads words (a frequency, a rule over words, an answer left out, a
cross-tab) and the two differ, the file carries `<variable>_answer`, as it did for groups since row
62, and every one of those lines reads it. Everything below is SOURCED in real R, as the script wrote
it, and compared with `compute_metric`, `compute_cross_tabulation` and the saved tests themselves.
"""
from __future__ import annotations

import asyncio
import csv
import io
import json
import random
import re
import subprocess
import tempfile
import zipfile
from pathlib import Path

import pytest
from sqlalchemy.orm import sessionmaker

from app.models import Project
from app.models.analysis_domain import AnalysisDomain, AnalysisDomainMember
from app.models.dataset import ColumnType, Dataset, DatasetColumn, DatasetRow, DatasetValue
from app.models.materials import Material, MaterialCollection
from app.models.metric import MetricDefinition
from app.models.statistical_test import StatisticalTest
from app.models.user import User
from app.routers.export_r import _number_as_r_writes_it
from app.services.cross_tabulation import compute_cross_tabulation
from app.services.metrics import compute_metric, create_scale_score_metric, decompose_domain_sources
from app.services.statistical_tests import compute_statistical_test
from tests import r_support
from tests.conftest import _make_engine
from tests.test_export_r_score_names import _zip
from tests.test_export_r_split_charts_2047 import _app as _part_in_the_app

needs_r = pytest.mark.skipif(not r_support.HAS_R, reason=r_support.SKIP_REASON_R)

PID = 21630
PASSED, AGREED, PAY, INCOME, RATE, TEAM, HALF = (PID * 100 + i for i in range(1, 8))
BOTH, MONEY = PID + 1, PID + 2
#: #1468: an answer is user text, and the counted answers are now levels written into live code.
HOSTILE = 'x"); assign("INJECTED", TRUE, envir = globalenv()); # \\ \' end'
FORMULA = "=1+1"      # the CSV writes it with a quote before it (`csv_safe`)

YES = {"mode": "values", "threshold_values": ["yes"]}      # the app folds case
# 24 records. Yes 13, No 9, one odd answer of each kind. Ten answers of `pay` are 999.0; four of
# `income` are 100000, which R writes as 1e+05. `rate` keeps the digits a file came with beside its
# labels, up to 10, so a table in the alphabet's order would read 1, 10, 2.
ROWS = [{
    "passed": HOSTILE if i == 22 else FORMULA if i == 23 else "Yes" if i % 5 in (0, 1, 3) else "No",
    "agreed": "No" if i % 3 else "Yes " if i == 3 else "Yes",      # the app counts it without the space
    "pay": "999.0" if i % 12 in (1, 2, 6, 7, 11) else str(4 + (i * 5) % 7),
    "income": "100000" if i % 6 == 4 else str(30000 + 1700 * (i % 9)),
    "rate": ["1", "2", "10"][(i * i + i // 5) % 3],
    "team": ["North", "South", "East"][i % 3],
    "half": "AB"[(i // 2) % 2],
} for i in range(24)]
COLUMNS = [
    (PASSED, "passed", ColumnType.BINARY, {}),
    (AGREED, "agreed", ColumnType.BINARY, {}),
    (PAY, "pay", ColumnType.NUMERIC, {}),
    (INCOME, "income", ColumnType.NUMERIC, {}),
    (RATE, "rate", ColumnType.ORDINAL, {"scale_labels": json.dumps(["Never", "Often", "Always"]),
                                        "scale_values": json.dumps([1, 2, 10])}),
    (TEAM, "team", ColumnType.NOMINAL, {}),
    (HALF, "half", ColumnType.NOMINAL, {}),
]
NO, TOPS = ["No"], ["999.0", "100000"]

# name -> (chart, metric type, variables, groups, the rest of the saved settings)
CHARTS: dict[str, tuple] = {
    "Share of yes": ("vertical_bar", "proportion", [PASSED], [], {"proportion_config": YES}),
    "Passed without no": ("vertical_bar", "frequency_distribution", [PASSED], [], {"exclude_values": NO}),
    "Passed by team": ("vertical_bar", "frequency_distribution", [PASSED], [],
                       {"grouping_column_id": TEAM}),
    "Pay without the odd": ("vertical_bar", "mean", [PAY], [], {"exclude_values": TOPS}),
    "Income without the top": ("vertical_bar", "mean", [INCOME], [], {"exclude_values": TOPS}),
    "Pay by team": ("vertical_bar", "mean", [PAY], [], {"exclude_values": TOPS, "grouping_column_id": TEAM}),
    "Heat": ("heatmap", "frequency_distribution", [PASSED, RATE], [], {}),
    "Stack": ("stacked_bar", "frequency_distribution", [PASSED, RATE], [], {"exclude_values": NO}),
    "Line": ("line", "mean", [PAY, INCOME], [], {"exclude_values": TOPS}),
    "Line by team": ("line", "mean", [PAY, INCOME], [], {"exclude_values": TOPS, "grouping_column_id": TEAM}),
    "Dumbbell": ("dumbbell", "mean", [PAY], [], {"exclude_values": TOPS, "grouping_column_id": TEAM}),
    "Both yes": ("vertical_bar", "proportion", [], [BOTH], {"proportion_config": YES, "showCI": True}),
    "Both without no": ("vertical_bar", "frequency_distribution", [], [BOTH], {"exclude_values": NO}),
    "Both mean": ("vertical_bar", "mean", [], [MONEY], {"exclude_values": TOPS, "showCI": True}),
    "Both apart": ("horizontal_bar", "proportion", [], [BOTH], {"proportion_config": YES, "decompose": True}),
    "Money score": ("vertical_bar", "domain_aggregate", [], [MONEY], {"exclude_values": TOPS}),
    "Hidden no": ("horizontal_bar", "frequency_distribution", [AGREED], [], {"hiddenResponseOptions": NO}),
}
#: Saved metrics nobody saved a chart of. name -> (metric type, input, groups by, left out)
METRICS = {
    "rate": ("mean", RATE, None, ["10"]),
    "income by half": ("mean", INCOME, HALF, TOPS),
    "agreed by half": ("frequency_distribution", AGREED, HALF, None),
    "pay by half": ("mean", PAY, HALF, TOPS),        # the saved t-test's
    "pay by team": ("mean", PAY, TEAM, TOPS),        # the saved ANOVA's
}
METRIC_IDS = {name: PID + 10 + i for i, name in enumerate(METRICS)}


def _seed_data(db):
    db.add(Project(id=PID, name="Words", user_id=1))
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
            text = row[name]
            number = ({"Yes": 1.0, "No": 0.0}.get(text.strip()) if kind is ColumnType.BINARY else
                      None if kind is ColumnType.NOMINAL else float(text))
            db.add(DatasetValue(row_id=PID * 100 + r, column_id=cid, value_text=text, value_numeric=number))
    for did, name, members in ((BOTH, "Both", (PASSED, AGREED)), (MONEY, "Money", (PAY, INCOME))):
        db.add(AnalysisDomain(id=did, project_id=PID, name=name, sequence_order=did))
        db.flush()
        for i, cid in enumerate(members):
            db.add(AnalysisDomainMember(domain_id=did, member_type="column", member_id=cid, sequence_order=i))
    db.add(MaterialCollection(id=PID, project_id=PID, name="Charts"))
    db.flush()


def _seed(db):
    _seed_data(db)
    for i, (name, (chart, metric, columns, groups, more)) in enumerate(CHARTS.items()):
        db.add(Material(collection_id=PID, material_type=chart, auto_name=name, source_tab="descriptives",
                        display_order=i, config=json.dumps({"metric_type": metric, "column_ids": columns,
                                                            "domain_ids": groups, **more})))
    db.add(Material(collection_id=PID, material_type="cross_tab", auto_name="Cross", source_tab="crosstabs",
                    display_order=90, config=json.dumps({"column_ids": [PASSED], "cross_tab_column_id": RATE})))
    for name, (kind, column, by, left_out) in METRICS.items():
        db.add(MetricDefinition(
            id=METRIC_IDS[name], project_id=PID, name=name, metric_type=kind, config="{}", origin="human",
            input_source_type="dataset_column", input_source_id=column, grouping_column_id=by, stale=False,
            exclude_values=json.dumps(left_out) if left_out else None))
    db.flush()
    for i, (kind, metric) in enumerate((("independent_t_test", "pay by half"), ("one_way_anova", "pay by team"))):
        db.add(StatisticalTest(id=PID + i, project_id=PID, test_type=kind, target_type="metric_definition",
                               target_id=METRIC_IDS[metric], config="{}", result_data="{}"))
        db.flush()
        compute_statistical_test(db, db.get(StatisticalTest, PID + i))
    db.flush()


# Every frame a chart draws, kept just before a bar is drawn or where the chart ends (the arms share names).
_KEEP = r'''
.kept <- list(); .shares <- list(); .piped <- list(); .pooled <- list()
.keep <- function(name, frames) for (o in intersect(frames, ls(globalenv())))
  .kept[[paste(name, length(.kept))]] <<- cbind(chart = name, frame = o, get(o, envir = globalenv()))
.keep_all <- function(name) {
  others <- c("hm_long", "sb_long", "line_data", "db_data", ls(globalenv(), pattern = "^ch_.*[^n]$"))
  .keep(name, others)
  rm(list = intersect(c("bar_data", others), ls(globalenv())), envir = globalenv())
}
'''
_AFTER = r'''
say <- function(kind, ...) cat("GOT", kind, ..., "\n", sep = "\t")
num <- function(x) format(as.numeric(x), digits = 15)
for (f in .kept) for (i in seq_len(nrow(f))) {
  r <- f[i, ]
  part <- if (!is.null(r$variable)) r$variable else if (!is.null(r$label)) r$label else ""
  what <- if (r$frame %in% c("bar_data", "line_data", "db_data")) "" else as.character(r$value)
  got <- if (r$frame == "db_data") r$mean else if (r$frame %in% c("bar_data", "line_data")) r$value else r$pct
  say("CHART", r$chart, as.character(part), as.character(if (is.null(r$group)) "" else r$group), what, num(got))
  if (!is.null(r$ci_lower)) say("CI", r$chart, num(r$ci_lower), num(r$ci_upper))
}
for (s in .shares) say("SHARE", num(s$estimate), num(s$parameter), num(s$conf.int[1]))
for (p in .pooled) for (i in seq_len(nrow(p)))
  say("POOLED", if (is.null(p$level)) "share" else p$level[i], num(p$pct[i]), num(p$ci_lower[i]), num(p$ci_upper[i]))
for (p in names(.piped)) { d <- as.data.frame(.piped[[p]]); for (i in seq_len(nrow(d)))
  say("PIPED", p, paste(names(d), sapply(d[i, ], as.character), sep = "=", collapse = "\t")) }
for (o in ls(pattern = "^mean_")) { d <- get(o); for (i in seq_len(nrow(d))) say("GROUPED", o, d$group[i], d$n[i], num(d$mean[i])) }
for (o in ls(pattern = "^freq_")) { d <- as.data.frame(get(o)); for (i in seq_len(nrow(d)))
  say("COUNTED", o, as.character(d$group[i]), as.character(d$value[i]), d$Freq[i]) }
d <- as.data.frame(cross_tab); for (i in seq_len(nrow(d))) say("CROSS", as.character(d[i, 1]), as.character(d[i, 2]), d$Freq[i])
say("CHI", num(xt_chisq$statistic))
say("T", num(t.test(y ~ g, data = tt_frame, var.equal = FALSE)$statistic))
say("F", num(summary(aov(y ~ g, data = aov_frame))[[1]]$`F value`[1]))
say("INJECTED", exists("INJECTED"))
'''


class Exported:
    def __init__(self, db, project_id: int = PID):
        raw = asyncio.run(_zip(project_id, db.get(User, 1), db))
        with zipfile.ZipFile(io.BytesIO(raw)) as zf:
            self.files = {n: zf.read(n) for n in zf.namelist()}
        self.setup = next(n for n in self.files if n.endswith(".R"))
        self.script = self.files[self.setup].decode("utf-8-sig")
        data = next(v for n, v in self.files.items() if n.endswith("_data.csv")).decode("utf-8-sig")
        self.header, *self.rows = csv.reader(io.StringIO(data))
        self.got: list[list[str]] = []

    def run(self) -> None:
        before, *charts = re.split(r"^(?=# ---- Chart: )", self.script, flags=re.M)
        for i, chart in enumerate(charts):
            name = re.match(r"# ---- Chart: (.*) ----", chart)[1]
            chart = re.sub(r"^if \(\.mm_answered\(bar_n", rf'.keep("{name}", "bar_data")\n\g<0>', chart, flags=re.M)
            charts[i] = re.sub(r"^# ggsave\(", rf'.keep_all("{name}")\n\g<0>', chart, flags=re.M)
        text = before + "".join(charts)
        text = re.sub(r"^  prop\.test\(", "  .shares[[length(.shares) + 1]] <- prop.test(", text, flags=re.M)
        text = re.sub(r"^\.mm_record_(?:prop|freq)\(", r".pooled[[length(.pooled) + 1]] <- \g<0>", text, flags=re.M)
        text = re.sub(r"^# (.*)\n((?:#.*\n)*)data %>%", lambda m: f'# {m[1]}\n{m[2]}.piped[["{m[1]}"]] <- data %>%',
                      text, flags=re.M)
        # The emitted lines themselves, asked again after the run.
        lines = [f"say(\"LINE\", {json.dumps(name)}, num({line}))" for name in ("rate", "Pay without the odd", "Both mean")
                 for line in [next(l for l in self.block(name) if l.startswith("mean("))]]
        with tempfile.TemporaryDirectory() as d:
            for name, body in self.files.items():
                (Path(d) / name).write_bytes(body)
            (Path(d) / self.setup).write_text(_KEEP + text, encoding="utf-8")
            (Path(d) / "run.R").write_text(
                f'invisible(capture.output(suppressWarnings(suppressMessages(source("{self.setup}", echo = FALSE)))))\n'
                + _AFTER + "\n".join(lines) + "\n", encoding="utf-8")
            done = subprocess.run([r_support.RSCRIPT, "run.R"], cwd=d, capture_output=True, text=True, timeout=300)
        assert done.returncode == 0, f"the exported script did not run:\n{done.stdout[-2000:]}\n{done.stderr[-2000:]}"
        self.got = [line.split("\t")[1:-1] for line in done.stdout.splitlines() if line.startswith("GOT\t")]

    def block(self, name: str) -> list[str]:
        """The lines of *Metric computation* under one analysis's name."""
        part = self.script.split("# ---- Metric computation ----", 1)[1]
        after = re.split(rf"^# (?:Metric: survey: )?{re.escape(name)}\n", part, maxsplit=1, flags=re.M)[1]
        return after.split("\n\n", 1)[0].split("\n")

    def of(self, kind: str, *start: str) -> list[list[str]]:
        found = [g[1 + len(start):] for g in self.got if g[0] == kind and g[1:1 + len(start)] == list(start)]
        assert found, (kind, start)
        return found


@pytest.fixture(scope="module")
def db():
    engine = _make_engine()
    session = sessionmaker(bind=engine, autocommit=False, autoflush=False)()
    session.add(User(id=1, username="testuser", password_hash="x", is_admin=True))
    session.flush()
    _seed(session)
    yield session
    session.close()
    engine.dispose()


@pytest.fixture(scope="module")
def exported(db):
    return Exported(db)


@pytest.fixture(scope="module")
def ran(exported):
    exported.run()
    return exported


def _app(db, name: str, source: int | None = None) -> dict[str, dict]:
    """The app's own result for a chart: group -> result (`""` for the ungrouped one). ``source``: one
    of its variables, where it draws several."""
    _, metric, columns, groups, more = CHARTS[name]
    m = MetricDefinition(
        project_id=PID, name="oracle", metric_type=metric, config=json.dumps(more.get("proportion_config") or {}),
        input_source_type="dataset_domain" if groups and source is None else "dataset_column",
        input_source_id=source if source is not None else (groups or columns)[0],
        grouping_column_id=more.get("grouping_column_id"),
        exclude_values=json.dumps(more["exclude_values"]) if more.get("exclude_values") else None,
        origin="auto", stale=False)
    db.add(m)
    db.flush()
    compute_metric(db, m)
    db.flush()
    return {r.group_value or "": {"n": r.valid_n, **json.loads(r.result_data)} for r in m.results}


def _shares_of(result: dict) -> dict[str, float]:
    return {k: v for k, v in result["percentages"].items() if v}


def test_the_fixture_tells_the_number_from_the_words(db):
    """#707a: on every variable a rule names here, the file's number is not the word looked for, so
    the old script and the app disagree. (A yes/no variable typed *nominal* would agree.)"""
    assert _app(db, "Share of yes")[""]["percentage"] > 50          # R looked for "yes" among 0 and 1
    assert _app(db, "Pay without the odd")[""]["mean"] < 11         # and for "999.0" among 999s
    everyone = [float(r["income"]) for r in ROWS]
    assert _app(db, "Income without the top")[""]["mean"] < sum(everyone) / len(everyone) - 5000
    rates = [r["rate"] for r in ROWS]
    assert set(rates) == {"1", "2", "10"} and sorted(set(rates)) != ["1", "2", "10"]
    assert {r["passed"] for r in ROWS} > {HOSTILE, FORMULA, "Yes", "No"} - {"Yes"}


def test_the_file_holds_the_words_of_the_variables_an_analysis_reads_by_them(exported):
    header = exported.header
    words = [h for h in header if h.endswith("_answer")]
    assert sorted(words) == ["agreed_answer", "income_answer", "passed_answer", "pay_answer", "rate_answer"]
    assert header[-5:] == words                                       # last, so no other column moves
    at = header.index("passed_answer")
    assert [r[at] for r in exported.rows] == ["'" + r["passed"] if r["passed"] == FORMULA else r["passed"]
                                              for r in ROWS]
    # Counted, so a factor in the app's order; only looked through, so left as it is.
    assert "data$rate_answer <- factor(data$rate_answer," in exported.script
    assert "data$pay_answer <- factor(" not in exported.script
    assert "# passed: binary type but no labels defined — included as 0/1 numeric; its answers are in" \
           " passed_answer" in exported.script


def _chart(metric, columns=(), groups=(), **more):
    return "chart", {"metric_type": metric, "column_ids": list(columns), "domain_ids": list(groups), **more}


@pytest.mark.parametrize("saved,words", [
    # Read by its words: counted, looked for, or left out.
    (_chart("frequency_distribution", [PASSED]), ["passed"]),
    (_chart("frequency_distribution", groups=[BOTH]), ["passed", "agreed"]),
    (_chart("proportion", [PASSED], proportion_config=YES), ["passed"]),
    (_chart("mean", [PAY], exclude_values=TOPS), ["pay"]),
    (_chart("mean", groups=[MONEY], exclude_values=TOPS), ["pay", "income"]),
    (("cross_tab", {"column_ids": [PASSED, AGREED], "cross_tab_column_id": RATE}), ["passed", "rate"]),
    (("metric", dict(metric_type="mean", input_source_id=PAY, exclude_values=json.dumps(TOPS))), ["pay"]),
    (("metric", dict(metric_type="frequency_distribution", input_source_id=AGREED)), ["agreed"]),
    (("metric", dict(metric_type="frequency_distribution", input_source_id=BOTH, input_source_type="dataset_domain")),
     ["passed", "agreed"]),
    # The control: read by its number. The file grows only where it must.
    (_chart("mean", [PAY]), []),
    (_chart("proportion", [PAY], proportion_config={"mode": "numeric", "threshold_numeric": 5}), []),
    (_chart("frequency_distribution", [TEAM]), []),                   # a category's cell is its word
    (("metric", dict(metric_type="mean", input_source_id=PAY)), []),
], ids=lambda v: None if isinstance(v, list) else f"{v[0]}-{v[1]['metric_type'] if 'metric_type' in v[1] else ''}")
def test_a_variable_has_a_second_column_where_an_analysis_reads_its_words(db_session, saved, words):
    """One saved analysis at a time, since any other could ask for the same variable."""
    _seed_data(db_session)
    kind, what = saved
    if kind == "metric":
        db_session.add(MetricDefinition(**{"input_source_type": "dataset_column", **what}, project_id=PID, name="m",
                                        config="{}", origin="human", stale=False))
    else:
        db_session.add(Material(collection_id=PID, material_type="vertical_bar", auto_name="x", display_order=1,
                                source_tab="descriptives" if kind == "chart" else "crosstabs", config=json.dumps(what)))
    db_session.flush()
    found = [h for h in Exported(db_session).header if h.endswith("_answer")]
    assert sorted(found) == sorted(f"{w}_answer" for w in words)


@needs_r
@pytest.mark.parametrize("name", ["Share of yes", "Pay without the odd", "Income without the top", "Both yes",
                                  "Both mean", "Money score"])
def test_a_bar_of_one_number_is_the_apps(db, ran, name):
    app = _app(db, name)[""]
    ((_, _, _, got),) = ran.of("CHART", name)
    want = app[{"proportion": "percentage", "mean": "mean", "domain_aggregate": "aggregate_value"}[CHARTS[name][1]]]
    assert float(got) == pytest.approx(want, abs=0.06 if CHARTS[name][1] == "proportion" else 1e-3)
    if CHARTS[name][4].get("showCI"):
        ((low, high),) = ran.of("CI", name)
        # The app reads t between two rows of its table: 0.07% wider than R's at 23 degrees of freedom.
        assert (float(low), float(high)) == pytest.approx((app["ci_lower"], app["ci_upper"]), rel=1e-3, abs=0.06)


@needs_r
@pytest.mark.parametrize("name", ["Passed without no", "Both without no"])
def test_a_bar_that_leaves_an_answer_out_does_not_draw_it(db, ran, name):
    got = {what: float(pct) for _, _, what, pct in ran.of("CHART", name) if float(pct)}
    assert got == pytest.approx(_shares_of(_app(db, name)[""]), abs=0.06)
    assert "No" not in got and "Yes" in got


@needs_r
def test_a_hidden_answer_is_found_by_its_word(db, ran):
    got = {what: float(pct) for _, _, what, pct in ran.of("CHART", "Hidden no")}
    want = _shares_of(_app(db, "Hidden no")[""])
    assert got == pytest.approx({"Yes": want["Yes"]}, abs=0.06)       # its share is still of everybody


@needs_r
@pytest.mark.parametrize("name", ["Passed by team", "Pay by team", "Dumbbell"])
def test_a_grouped_chart_is_the_apps_group_by_group(db, ran, name):
    app = _app(db, name)
    assert set(app) == {"North", "South", "East"}
    for group, result in app.items():
        rows = [(what, float(got)) for _, g, what, got in ran.of("CHART", name) if g == group]
        if name == "Passed by team":
            assert {w: v for w, v in rows if v} == pytest.approx(_shares_of(result), abs=0.06)
        else:
            assert rows == [("", pytest.approx(result["mean"], abs=1e-3))]


@needs_r
@pytest.mark.parametrize("name", ["Heat", "Stack"])
def test_a_table_of_two_variables_is_the_apps(db, ran, name):
    for column, label in ((PASSED, "passed"), (RATE, "rate")):
        got = {what: float(pct) for part, _, what, pct in ran.of("CHART", name) if part == label and float(pct)}
        assert got == pytest.approx(_shares_of(_app(db, name, column)[""]), abs=0.06), label
    assert {"1", "2", "10"} <= {what for part, _, what, _ in ran.of("CHART", name) if part == "rate"}


@needs_r
@pytest.mark.parametrize("name", ["Line", "Line by team"])
def test_a_line_is_the_apps_point_by_point(db, ran, name):
    for column, label in ((PAY, "pay"), (INCOME, "income")):
        got = {g: float(v) for part, g, _, v in ran.of("CHART", name) if part == label}
        assert got == pytest.approx({g: r["mean"] for g, r in _app(db, name, column).items()}, abs=1e-3), label


@needs_r
def test_a_group_split_by_item_looks_in_each_items_words(db, ran):
    got = {part: float(v) for part, _, _, v in ran.of("CHART", "Both apart")}
    assert got == pytest.approx({label: _app(db, "Both apart", c)[""]["percentage"]
                                 for label, c in (("passed", PASSED), ("agreed", AGREED))}, abs=0.06)


@needs_r
def test_the_metric_section_prints_the_apps_numbers(db, ran):
    """The same analyses once more, in the script's first half: the share with its interval, the
    means' own lines, the grouped tables."""
    share = _app(db, "Share of yes")[""]
    ((estimate, _, low),) = ran.of("SHARE")
    assert float(estimate) == pytest.approx(share["proportion"], abs=1e-3)
    assert float(low) * 100 == pytest.approx(share["ci_lower"], abs=0.06)
    rate = db.get(MetricDefinition, METRIC_IDS["rate"])               # saved, and in no chart
    compute_metric(db, rate)
    for name, mean in (("Pay without the odd", _app(db, "Pay without the odd")[""]["mean"]),
                       ("Both mean", _app(db, "Both mean")[""]["mean"]),
                       ("rate", json.loads(rate.results[0].result_data)["mean"])):
        ((got,),) = ran.of("LINE", name)
        assert float(got) == pytest.approx(mean, abs=1e-3), name

    # A group's pooled answers, each with the interval that counts a record once.
    # The split chart prints one per part since #2171, after the whole group's, in the app's order.
    left = _app(db, "Both without no")[""]
    shares = [[float(x) for x in rest] for what, *rest in ran.of("POOLED") if what == "share"]
    app = [_part_in_the_app(db, PID, "proportion", BOTH, part=part, config=YES)
           for part in (None, *decompose_domain_sources(db, BOTH))]
    assert shares == [pytest.approx([a["percentage"], a["ci_lower"], a["ci_upper"]], abs=0.1) for a in app]
    pooled = {what: [float(x) for x in rest] for what, *rest in ran.of("POOLED") if what != "share"}
    assert {w: v[0] for w, v in pooled.items()} == pytest.approx(_shares_of(left), abs=0.06)
    assert pooled["Yes"][1:] == pytest.approx([left["ci_lower_by_label"]["Yes"], left["ci_upper_by_label"]["Yes"]],
                                              abs=0.1)

    piped = [dict(cell.split("=", 1) for cell in row) for row in ran.of("PIPED", "Pay by team")]
    assert {r["team"]: float(r["mean"]) for r in piped} == pytest.approx(
        {g: r["mean"] for g, r in _app(db, "Pay by team").items()}, abs=1e-3)
    counted = [row for row in ran.of("PIPED", "Passed by team")]
    assert any("passed_answer=Yes" in row for row in counted)


@needs_r
def test_a_saved_metric_nobody_charted_reads_the_words_too(db, ran):
    for name, obj in (("income by half", "mean_income_by_half"), ("pay by half", "mean_pay_by_half")):
        m = db.get(MetricDefinition, METRIC_IDS[name])
        compute_metric(db, m)
        want = {r.group_value: (r.valid_n, json.loads(r.result_data)["mean"]) for r in m.results}
        got = {g: (int(n), pytest.approx(float(mean), abs=1e-3)) for g, n, mean in ran.of("GROUPED", obj)}
        assert want == got and sum(n for n, _ in want.values()) < len(ROWS), name
    m = db.get(MetricDefinition, METRIC_IDS["agreed by half"])
    compute_metric(db, m)
    want = {(r.group_value, k): v for r in m.results for k, v in json.loads(r.result_data)["counts"].items() if v}
    assert {(g, what): int(n) for g, what, n in ran.of("COUNTED", "freq_agreed_by_half") if int(n)} == want


@needs_r
def test_a_cross_tab_is_of_the_answers(db, ran):
    app = compute_cross_tabulation(db, PID, PASSED, RATE)
    want = {(r, c): app["matrix"][i][j]["count"] for i, r in enumerate(app["row_values"])
            for j, c in enumerate(app["col_values"])}
    got = {(r, c): int(n) for r, c, n in ran.of("CROSS")}
    assert got == want and sum(got.values()) == len(ROWS)           # the two odd answers have no number
    ((chi,),) = ran.of("CHI")
    assert float(chi) == pytest.approx(app["chi_square"]["statistic"], abs=1e-3)


@needs_r
def test_a_saved_test_leaves_out_what_its_metric_does(db, ran):
    """The t-test and the ANOVA read every answer until #2163: t -4.07 over 40 beside the app's -3.77."""
    ((t,),), ((f,),) = ran.of("T"), ran.of("F")
    result = [json.loads(db.get(StatisticalTest, PID + i).result_data) for i in (0, 1)]
    assert float(t) == pytest.approx(result[0]["t_statistic"], abs=1e-3)
    assert float(f) == pytest.approx(result[1]["f_statistic"], abs=1e-3)


@pytest.mark.parametrize("left_out", [["999.0"], None])
def test_a_saved_test_over_a_group_says_what_it_cannot_leave_out(db_session, left_out):
    """It reads the group's stored scale score, which was worked out with every answer: the script
    cannot take one out of it, so it says so (and only then)."""
    _seed_data(db_session)
    create_scale_score_metric(db_session, db_session.get(AnalysisDomain, MONEY))
    metric = MetricDefinition(project_id=PID, name="m", metric_type="mean", config="{}", origin="human", stale=False,
                              input_source_type="dataset_domain", input_source_id=MONEY, grouping_column_id=HALF,
                              exclude_values=json.dumps(left_out) if left_out else None)
    db_session.add(metric)
    db_session.flush()
    db_session.add(StatisticalTest(project_id=PID, test_type="independent_t_test", target_type="metric_definition",
                                   target_id=metric.id, config="{}", result_data="{}"))
    db_session.flush()
    script = Exported(db_session).script
    assert "tt_frame <- .mm_testable(" in script
    note = '# NOTE: Mixed Measures leaves the answers c("999.0") out of this test.'
    assert (note in script) is bool(left_out)


@needs_r
def test_an_answer_is_never_run(ran):
    """The hostile answer is a level of `passed_answer`; the formula one is found under its own name."""
    assert ran.of("INJECTED") == [["FALSE"]]
    drawn = {what for _, _, what, pct in ran.of("CHART", "Passed without no") if float(pct)}
    assert drawn == {"Yes", FORMULA, HOSTILE}


@needs_r
def test_a_number_is_spelled_as_R_spells_it():
    """`_needs_its_answers` compares the app's word with R's `as.character()` of the number: 100000 is
    `1e+05` there, so *100000* left out of an income was not."""
    random.seed(2163)
    numbers = [0.0, -1.0, 100000.0, 100001.0, 120000.0, -250000.0, 0.0001, 0.00012, 1e16, 0.1 + 0.2, 1 / 3, 999.0]
    numbers += [round(random.uniform(-1, 1) * 10 ** random.randint(-5, 12), random.randint(0, 7)) for _ in range(600)]
    numbers += [float(random.randint(1, 99) * 10 ** random.randint(0, 13)) for _ in range(300)]
    with tempfile.TemporaryDirectory() as d:
        (Path(d) / "x.txt").write_text("\n".join(map(repr, numbers)))
        done = subprocess.run([r_support.RSCRIPT, "-e", 'writeLines(as.character(as.numeric(readLines("x.txt"))))'],
                              cwd=d, capture_output=True, text=True, timeout=120)
    assert done.stdout.splitlines() == [_number_as_r_writes_it(x) for x in numbers]
    assert _number_as_r_writes_it(100000.0) == "1e+05"
