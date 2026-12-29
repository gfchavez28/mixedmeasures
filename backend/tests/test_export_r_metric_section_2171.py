"""#2171, #1663, #2214 — *Metric computation* prints the figures the charts below it draw.

The charts were taught three things that section was not, so one file held two answers for one saved
chart: a variable group SPLIT by item is a figure per part, never the group pooled (3.03 and 3.15 in
the app, 3.086 there); a scale score leaves out the answers it was saved without, and an item with no
numbers; and the mean of a category with no numbers is no figure (it printed 5, a mean of the places
its answers hold in the alphabet).

#1663: two analyses of one variable that leave out different answers, or ask for another share, were
taken for one, and the second had a heading and nothing under it. A scale score with and without an
answer became such a pair the day the first of the three was fixed.

#2214: the file writes an answer that starts like a formula with a quote before it (`csv_safe`), and
the factor looked for it without one, so everybody who gave it was missing: `=start` 0 of 10.

The section's own lines are run again in real R, block by block, after the whole script has run; each
number is compared with `compute_metric`'s (#1039 h: the lines the script wrote, never a restatement).
"""
from __future__ import annotations

import json
import re
import subprocess
import tempfile
from pathlib import Path

import pytest
from sqlalchemy.orm import sessionmaker

from app.models import Project
from app.models.analysis_domain import AnalysisDomain, AnalysisDomainMember
from app.models.dataset import ColumnType, Dataset, DatasetColumn, DatasetRow, DatasetValue
from app.models.equivalence_group import EquivalenceGroup
from app.models.materials import Material, MaterialCollection
from app.models.metric import MetricDefinition
from app.models.user import User
from app.services.metrics import compute_metric, decompose_domain_sources
from tests import r_support
from tests.conftest import _make_engine
from tests.test_export_r_words_2163 import Exported

needs_r = pytest.mark.skipif(not r_support.HAS_R, reason=r_support.SKIP_REASON_R)

PID = 21710
WAVE1, WAVE2 = PID + 1, PID + 2
Q1, Q2, Q3, TEAM, KIND, TAG, AREA, NOTE, P1, P2 = (PID * 100 + i for i in range(1, 11))
SCALE, MIXED, WORDS, NOTED, WAVES = (PID + i for i in range(10, 15))

# 40 records. The three items have different means, `q3` is answered by a quarter, and half of what is
# answered is a 5, so a pooled mean, a mean of item means and one without the 5s are all different.
FIRST = [{
    "q1": str([5, 1, 2, 5, 3][i % 5]), "q2": str([5, 4, 5, 2][i % 4]),
    "q3": str([5, 1][i // 4 % 2]) if i % 4 == 0 else None,
    "team": ["North", "South", "West"][i % 3],
    "kind": "=start" if i % 4 == 1 else "plain",                    # no declared labels
    "tag": ["@ana", "Ben", "=odd", "Ben"][i % 4],                   # two declared, one not
    "area": "@home" if i % 5 < 2 else "away",
    "note": "words",
} for i in range(40)]
SECOND = [{"p1": str(i % 5 + 1), "p2": str(5 - i % 3)} for i in range(11)]
TAGS = {"scale_labels": json.dumps(["@ana", "Ben"]), "scale_values": json.dumps([1, 2])}
COLUMNS = [
    (WAVE1, Q1, "q1", ColumnType.NUMERIC, {}), (WAVE1, Q2, "q2", ColumnType.NUMERIC, {}),
    (WAVE1, Q3, "q3", ColumnType.NUMERIC, {}), (WAVE1, TEAM, "team", ColumnType.NOMINAL, {}),
    (WAVE1, KIND, "kind", ColumnType.NOMINAL, {}), (WAVE1, TAG, "tag", ColumnType.NOMINAL, TAGS),
    (WAVE1, AREA, "area", ColumnType.DEMOGRAPHIC, {}), (WAVE1, NOTE, "note", ColumnType.OPEN_TEXT, {}),
    (WAVE2, P1, "p1", ColumnType.NUMERIC, {}), (WAVE2, P2, "p2", ColumnType.NUMERIC, {}),
]
GROUPS = [(SCALE, "Scale", (Q1, Q2, Q3)), (MIXED, "Mixed", (Q1, TEAM, Q2)), (WORDS, "Words", (TEAM, KIND)),
          (NOTED, "Noted", (Q1, NOTE)), (WAVES, "Waves", (Q1, Q2, P1, P2))]


def high(n):
    return {"mode": "numeric", "operator": ">=", "threshold_numeric": n}


# name -> (metric type, variables, groups, the rest of the saved settings)
CHARTS: dict[str, tuple] = {
    "Split mean": ("mean", [], [SCALE], {"decompose": True}),
    "Split mean without 5": ("mean", [], [SCALE], {"decompose": True, "exclude_values": ["5"]}),
    "Split share": ("proportion", [], [SCALE], {"decompose": True, "proportion_config": high(4)}),
    "Split answers": ("frequency_distribution", [], [SCALE], {"decompose": True}),
    # Each leaves out another answer: a part met before, in any chart, is not printed twice.
    "Split with a note": ("mean", [], [NOTED], {"decompose": True, "exclude_values": ["1"]}),
    "Split with a category": ("mean", [], [MIXED], {"decompose": True, "exclude_values": ["2"]}),
    "Whole mean": ("mean", [], [SCALE], {}),
    "Score": ("domain_aggregate", [], [SCALE], {}),
    "Score without 5": ("domain_aggregate", [], [SCALE], {"exclude_values": ["5"]}),
    "Score asked to split": ("domain_aggregate", [], [SCALE], {"decompose": True, "exclude_values": ["4"]}),
    "Mixed score": ("domain_aggregate", [], [MIXED], {}),
    "Words score": ("domain_aggregate", [], [WORDS], {}),
    "Waves score": ("domain_aggregate", [], [WAVES], {}),
    "Waves score without 5": ("domain_aggregate", [], [WAVES], {"exclude_values": ["5"]}),
    "Team mean": ("mean", [TEAM], [], {}),
    "Team share": ("proportion", [TEAM], [], {"proportion_config": high(1)}),
    "Mixed mean": ("mean", [], [MIXED], {}),
    "Mixed share": ("proportion", [], [MIXED], {"proportion_config": high(4)}),
    "Team by its words": ("proportion", [TEAM], [], {
        "proportion_config": {"mode": "values", "threshold_values": ["north"]}}),
    "Mean q1": ("mean", [Q1], [], {}),
    "Mean q1 without 5": ("mean", [Q1], [], {"exclude_values": ["5"]}),
    "Mean q1 without 5 again": ("mean", [Q1], [], {"exclude_values": [" 5 "]}),
    "At least 4": ("proportion", [Q1], [], {"proportion_config": high(4)}),
    "At least 5": ("proportion", [Q1], [], {"proportion_config": high(5)}),
    "Kinds": ("frequency_distribution", [KIND], [], {}),
    "Tags": ("frequency_distribution", [TAG], [], {}),
    "Areas": ("frequency_distribution", [AREA], [], {}),
}
SAME_AGAIN = "Mean q1 without 5 again"
#: Saved metrics nobody saved a chart of. name -> (metric type, input type, input, groups by, left out)
METRICS = {
    "q2 without 2": ("mean", "dataset_column", Q2, None, ["2"]),
    "q2 without 4": ("mean", "dataset_column", Q2, None, ["4"]),
    "team without North": ("mean", "dataset_column", TEAM, None, ["North"]),
    "score without 1": ("domain_aggregate", "dataset_domain", SCALE, None, ["1"]),
    "q1 by kind": ("mean", "dataset_column", Q1, KIND, None),
    "q1 by kind without 5": ("mean", "dataset_column", Q1, KIND, ["5"]),
    "q1 by area": ("mean", "dataset_column", Q1, AREA, None),
}


def _seed(db):
    db.add(Project(id=PID, name="Section", user_id=1))
    db.flush()
    db.add_all([Dataset(id=WAVE1, project_id=PID, name="First"),
                Dataset(id=WAVE2, project_id=PID, name="=second")])     # as the file's cell has it
    pairs = [EquivalenceGroup(id=PID + k, project_id=PID, label=f"pair {k}") for k in (1, 2)]
    db.add_all(pairs)
    db.flush()
    linked = {Q1: pairs[0].id, P1: pairs[0].id, Q2: pairs[1].id, P2: pairs[1].id}
    for order, (ds, cid, name, kind, extra) in enumerate(COLUMNS):
        db.add(DatasetColumn(id=cid, dataset_id=ds, column_code=name, column_name=name, column_text=name,
                             column_type=kind, sequence_order=order, display_order=order,
                             equivalence_group_id=linked.get(cid), **extra))
    db.flush()
    for ds, rows in ((WAVE1, FIRST), (WAVE2, SECOND)):
        for r, row in enumerate(rows):
            db.add(DatasetRow(id=ds * 100 + r, dataset_id=ds, row_identifier=f"R{r}"))
            db.flush()
            for owner, cid, name, kind, _ in COLUMNS:
                if owner == ds and row[name] is not None:
                    db.add(DatasetValue(row_id=ds * 100 + r, column_id=cid, value_text=row[name],
                                        value_numeric=float(row[name]) if kind is ColumnType.NUMERIC else None))
    for did, name, members in GROUPS:
        db.add(AnalysisDomain(id=did, project_id=PID, name=name, sequence_order=did))
        db.flush()
        for i, cid in enumerate(members):
            db.add(AnalysisDomainMember(domain_id=did, member_type="column", member_id=cid, sequence_order=i))
    db.add(MaterialCollection(id=PID, project_id=PID, name="Charts"))
    db.flush()
    for i, (name, (metric, columns, groups, more)) in enumerate(CHARTS.items()):
        db.add(Material(collection_id=PID, material_type="vertical_bar", auto_name=name, source_tab="descriptives",
                        display_order=i, config=json.dumps({"metric_type": metric, "column_ids": columns,
                                                            "domain_ids": groups, **more})))
    for i, (name, (kind, source, sid, by, left_out)) in enumerate(METRICS.items()):
        db.add(MetricDefinition(
            id=PID + 20 + i, project_id=PID, name=name, metric_type=kind, config="{}", origin="human",
            input_source_type=source, input_source_id=sid, grouping_column_id=by, stale=False,
            exclude_values=json.dumps(left_out) if left_out else None))
    db.flush()


def _app(db, metric, source, sid, *, part=None, config=None, left_out=None, by=None) -> dict[str, dict]:
    """The app's own result: group -> result (`""` for the ungrouped one)."""
    config = dict(config or {})
    if part is not None:
        config.update(decompose_column_ids=sorted(part.column_ids), decompose_label=part.label)
    m = MetricDefinition(project_id=PID, name="oracle", metric_type=metric, config=json.dumps(config),
                         input_source_type=source, input_source_id=sid, grouping_column_id=by,
                         exclude_values=json.dumps(left_out) if left_out else None, origin="auto", stale=False)
    db.add(m)
    db.flush()
    compute_metric(db, m)
    db.flush()
    return {r.group_value or "": {"n": r.valid_n, **json.loads(r.result_data)} for r in m.results}


def _charts(db, name, part=None) -> dict:
    metric, columns, groups, more = CHARTS[name]
    return _app(db, metric, "dataset_domain" if groups else "dataset_column", (groups or columns)[0], part=part,
                config=more.get("proportion_config"), left_out=more.get("exclude_values"))[""]


# What each line of a block answers, asked again once the script has run: one value a line.
_AGAIN = r'''
say <- function(block, part, ...) cat("GOT", block, part, ..., "\n", sep = "\t")
num <- function(x) format(as.numeric(x), digits = 15)
again <- function(block, part, text) for (e in parse(text = text)) {
  if (is.call(e) && identical(e[[1]], quote(print))) e <- e[[2]]      # `print` hands its value back unseen
  got <- withVisible(eval(e, globalenv()))
  v <- got$value
  if (!got$visible) next
  if (inherits(v, "htest")) say(block, part, "share", num(v$estimate))
  else if (is.data.frame(v) && !is.null(v$pct) && is.null(v$level)) say(block, part, "share", num(v$pct))
  else if (is.data.frame(v) && !is.null(v$group)) for (i in seq_len(nrow(v)))
    say(block, part, "group", as.character(v$group[i]), v$n[i], num(v$mean[i]))
  else if (is.table(v) && is.integer(v)) for (i in seq_along(v)) say(block, part, "count", names(v)[i], v[[i]])
  else if (is.numeric(v) && length(v) == 1) say(block, part, "number", num(v))
}
'''


class Section:
    """*Metric computation*: its blocks as text, and what each prints in R."""

    def __init__(self, db):
        self.out = Exported(db, PID)
        body = self.out.script.split("# ---- Metric computation ----", 1)[1].split("\n# ---- ", 1)[0]
        self.blocks: dict[str, list[tuple[str, str]]] = {}
        name, part, lines = None, "", []

        def close():
            if name is not None and lines:
                self.blocks[name].append((part, "\n".join(lines)))

        for line in [*body.split("\n"), ""]:
            saved = line.startswith("# Metric: ")
            if saved or (line.startswith("# ") and line[2:] in CHARTS):
                close()
                name, part, lines = line.removeprefix("# "), "", []
                while name in self.blocks:
                    name += " (again)"      # two saved metrics of one variable have one label
                self.blocks[name] = []
            elif not line:
                close()
                part, lines = "", []
            elif named := re.fullmatch(r"# (\w+):", line):     # a split group's part
                close()
                part, lines = named[1], []
            else:
                lines.append(line)
        self.got: list[list[str]] = []

    def text(self, name: str) -> str:
        return "\n".join(t for _, t in self.blocks[name])

    def run(self) -> "Section":
        asked = [f"again({json.dumps(name)}, {json.dumps(part)}, {json.dumps(text)})"
                 for name, parts in self.blocks.items() for part, text in parts]
        with tempfile.TemporaryDirectory() as d:
            for name, body in self.out.files.items():
                (Path(d) / name).write_bytes(body)
            (Path(d) / "run.R").write_text(
                "invisible(capture.output(suppressWarnings(suppressMessages("
                f'source("{self.out.setup}", echo = FALSE)))))\n' + _AGAIN + "\n".join(asked)
                + '\ncat("REACHED THE END\\n")\n', encoding="utf-8")
            done = subprocess.run([r_support.RSCRIPT, "run.R"], cwd=d, capture_output=True, text=True, timeout=300)
        assert "REACHED THE END" in done.stdout, f"{done.stdout[-1500:]}\n{done.stderr[-1500:]}"
        self.got = [l.split("\t")[1:-1] for l in done.stdout.splitlines() if l.startswith("GOT\t")]
        return self

    def of(self, name: str, kind: str, part: str | None = None) -> list[list[str]]:
        return [g[3:] for g in self.got if g[0] == name and g[2] == kind and part in (None, g[1])]

    def first(self, name: str, part: str = "") -> float:
        return float(self.of(name, "number", part)[0][0])

    def counts(self, name: str, part: str | None = None) -> dict[str, int]:
        return {what: int(n) for what, n in self.of(name, "count", part) if int(n)}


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
def section(db):
    return Section(db)


@pytest.fixture(scope="module")
def ran(section):
    return section.run()


def test_the_fixture_tells_the_two_answers_apart(db):
    """#707a: every figure asserted below differs from the one the old lines printed."""
    pooled = _charts(db, "Whole mean")["mean"]
    parts = [_charts(db, "Split mean", p)["mean"] for p in decompose_domain_sources(db, SCALE)]
    score = _charts(db, "Score")["aggregate_value"]
    assert len({round(v, 2) for v in (pooled, score, *parts)}) == 5
    assert abs(_charts(db, "Score without 5")["aggregate_value"] - score) > 0.5
    assert abs(_charts(db, "Waves score without 5")["aggregate_value"]
               - _charts(db, "Waves score")["aggregate_value"]) > 0.5
    assert _charts(db, "Team mean")["mean"] is None
    with pytest.raises(ValueError, match="non-numeric types"):       # #350: the app refuses this one
        _charts(db, "Words score")
    assert _charts(db, "At least 4")["percentage"] == _charts(db, "At least 5")["percentage"] == 40.0
    assert _app(db, "mean", "dataset_column", Q2, left_out=["2"])[""]["mean"] != pytest.approx(
        _app(db, "mean", "dataset_column", Q2, left_out=["4"])[""]["mean"], abs=0.1)


@needs_r
@pytest.mark.parametrize("name", ["Split mean", "Split mean without 5", "Split share", "Split answers"])
def test_a_split_group_prints_a_figure_for_each_part(db, ran, name):
    parts = decompose_domain_sources(db, SCALE)
    assert [label for label, _ in ran.blocks[name]] == [p.label for p in parts] == ["q1", "q2", "q3"]
    for part in parts:
        app = _charts(db, name, part)
        if name == "Split answers":
            assert ran.counts(name, part.label) == {k: n for k, n in app["counts"].items() if n}
        elif name == "Split share":
            ((share,),) = ran.of(name, "share", part.label)
            assert float(share) == pytest.approx(app["percentage"], abs=0.01)
        else:
            assert ran.first(name, part.label) == pytest.approx(app["mean"], abs=1e-3)


@needs_r
def test_a_group_that_is_not_split_is_pooled_as_before(db, ran):
    assert ran.first("Whole mean") == pytest.approx(_charts(db, "Whole mean")["mean"], abs=1e-3)


@needs_r
@pytest.mark.parametrize("name", ["Score", "Score without 5", "Score asked to split", "Mixed score", "Waves score",
                                  "Waves score without 5"])
def test_a_scale_score_is_the_apps(db, ran, name):
    assert ran.first(name) == pytest.approx(_charts(db, name)["aggregate_value"], abs=1e-3)


@needs_r
@pytest.mark.parametrize("left_out", [None, ["5"]])
def test_and_so_is_each_datasets_share_of_it(db, ran, left_out):
    """A dataset's part is the mean of its own items' means. The second one's name starts with `=`,
    and compared without the file's quote its rows were not found."""
    name = "Waves score without 5" if left_out else "Waves score"
    _, *each = [float(v) for (v,) in ran.of(name, "number")]
    want = [sum(means) / 2 for means in (
        [_app(db, "mean", "dataset_column", c, left_out=left_out)[""]["mean"] for c in items]
        for items in ((P1, P2), (Q1, Q2)))]                          # in the names' order: "=second", "First"
    assert each == pytest.approx(want, abs=1e-3)


def test_an_item_with_no_numbers_is_named_as_left_out(section):
    assert "# Left out, as in Mixed Measures: a category with no numbers has no item mean (first__team)." in (
        section.text("Mixed score"))
    assert section.text("Words score") == "# Not computed: no item of this group has numbers."
    assert "Left out, as in" not in section.text("Score")


@pytest.mark.parametrize("name, what", [
    ("Team mean", "first__team"), ("Team share", "first__team"), ("Mixed mean", "Mixed"), ("Mixed share", "Mixed"),
])
def test_a_mean_or_a_threshold_of_a_category_is_not_computed(db, section, name, what):
    text = section.text(name)
    assert text == f"# Not computed: {what} — in Mixed Measures a category with no numbers has no mean or" \
                   " numeric threshold."
    result = _charts(db, name)
    if name.startswith("Team"):
        assert result.get("mean") is None and result.get("percentage") is None


@needs_r
def test_but_a_share_of_its_words_is(db, ran):
    ((share,),) = ran.of("Team by its words", "share")
    assert float(share) * 100 == pytest.approx(_charts(db, "Team by its words")["percentage"], abs=0.01)


def test_a_part_the_script_cannot_compute_says_so_and_the_others_stand(section):
    noted, category = section.text("Split with a note"), section.text("Split with a category")
    assert "# Not computed: note — the script does not carry every variable of this part." in noted
    assert "# Not computed: team — in Mixed Measures a category with no numbers" in category
    assert [l for l in noted.split("\n") if l.startswith("mean(")] == [
        'mean(.mm_drop_excluded(unlist(.mm_num(data[, c("first__q1"), drop = FALSE]), use.names = FALSE), c("1"),'
        ' by = unlist(lapply(data[, c("first__q1"), drop = FALSE], as.character), use.names = FALSE)), na.rm = TRUE)']
    assert len([l for l in category.split("\n") if l.startswith("mean(")]) == 2


# ── #1663 ───────────────────────────────────────────────────────────────────


@needs_r
def test_two_analyses_that_leave_out_different_answers_are_two(db, ran):
    for name in ("Mean q1", "Mean q1 without 5"):
        assert ran.first(name) == pytest.approx(_charts(db, name)["mean"], abs=1e-3), name
    assert ran.first("Mean q1") != ran.first("Mean q1 without 5")
    assert ran.text(SAME_AGAIN) == "", "the same analysis saved twice is one, whatever its spaces"


def test_two_shares_that_ask_for_another_threshold_are_two(section):
    assert "count_meeting <- sum(first__q1_valid >= 4)" in section.text("At least 4")
    assert "count_meeting <- sum(first__q1_valid >= 5)" in section.text("At least 5")


@needs_r
def test_a_saved_metric_is_told_from_another_by_what_it_leaves_out(db, ran):
    for name, left_out in (("Metric: First: q2", ["2"]), ("Metric: First: q2 (again)", ["4"])):
        assert ran.first(name) == pytest.approx(
            _app(db, "mean", "dataset_column", Q2, left_out=left_out)[""]["mean"], abs=1e-3)


@needs_r
def test_a_saved_metric_asks_the_same_questions(db, ran):
    (score,) = [n for n in ran.blocks if n not in CHARTS and "domain_means" in ran.text(n)]
    assert ran.first(score) == pytest.approx(
        _app(db, "domain_aggregate", "dataset_domain", SCALE, left_out=["1"])[""]["aggregate_value"], abs=1e-3)
    team = [ran.text(n) for n in ran.blocks if n not in CHARTS and "Not computed" in ran.text(n)]
    assert len(team) == 1 and "has no mean or numeric threshold" in team[0]


# ── #2214 ───────────────────────────────────────────────────────────────────


@needs_r
@pytest.mark.parametrize("name, answers", [
    ("Kinds", {"=start": 10, "plain": 30}),                      # no declared labels
    ("Tags", {"@ana": 10, "Ben": 20, "=odd": 10}),               # declared, and one the scale does not name
    ("Areas", {"@home": 16, "away": 24}),                        # a demographic
])
def test_an_answer_that_starts_like_a_formula_is_counted_under_its_own_words(db, ran, name, answers):
    assert {k: n for k, n in _charts(db, name)["counts"].items() if n} == answers
    assert ran.counts(name) == answers


@needs_r
@pytest.mark.parametrize("by, obj, left_out", [
    (KIND, "kind", None), (KIND, "kind_2", ["5"]), (AREA, "area", None),
])
def test_and_it_is_a_group_of_a_saved_metric(db, ran, by, obj, left_out):
    """Two metrics of one variable by one other keep a table each: the second took the first's name."""
    (name,) = [n for n in ran.blocks if re.search(rf"^mean_first__q1_by_first__{obj} <- ", ran.text(n), re.M)]
    app = _app(db, "mean", "dataset_column", Q1, by=by, left_out=left_out)
    assert {g: (int(n), pytest.approx(float(mean), abs=1e-3)) for g, n, mean in ran.of(name, "group")} == {
        g: (r["n"], r["mean"]) for g, r in app.items()}


def test_the_file_still_holds_the_quote(section):
    """The guard against a spreadsheet running the answer is the file's, and stays."""
    at = section.out.header.index("first__kind")
    assert {r[at] for r in section.out.rows} == {"'=start", "plain", ""}
