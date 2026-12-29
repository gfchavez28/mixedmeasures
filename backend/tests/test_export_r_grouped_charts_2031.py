"""#2031 — a saved chart grouped in the app is drawn by its groups in the R script, or says it is not.

The script's *Charts* section read only the first grouping variable, and only in some arms: a
frequency bar, a heatmap, a stacked bar and a variable group's bar drew EVERYONE's figure under the
grouped chart's name; a mean bar, a line and a dumbbell drew the first grouping alone and a bar for
the records with no group ("NA"); and a proportion bar of a text variable grouped by anything
stopped the script, so nothing after it ran. #1178's rule: an ungrouped figure never passes for the
grouped one.

Now a frequency or mean bar, a line and a dumbbell of means draw the app's own groups
(`export_r._groups_in_the_app`, through `.mm_group_table` / `.mm_group_summary`: both groupings,
the app's order, its exclusions, its hidden groups left out and named), and every other grouped
chart is not drawn and says so. Every drawn frame is SOURCED in real R and compared with
`compute_metric`'s own results for the same chart — the oracle is the app (#1039 h).
"""
from __future__ import annotations

import asyncio
import io
import json
import zipfile

import pytest

from app.models.materials import Material, MaterialCollection
from app.models.metric import MetricDefinition
from app.models.user import User
from app.services.grouping import order_value_labels
from app.services.metrics import COMPOSITE_SEPARATOR, STATS_PRECISION, compute_metric
from tests import r_support
from tests.test_export_r_grouped_metric_1636 import (
    C_ANS, C_LEVEL, C_SCORE, C_SCORE2, C_SITE, C_TAG, C_TEAM, C_WAVE, DOMAIN, HOSTILE, PID, ROWS,
    _script_and_run, _seed,
)
from tests.test_export_r_score_names import _zip

needs_r = pytest.mark.skipif(not r_support.HAS_R, reason=r_support.SKIP_REASON_R)

COLLECTION = PID * 10 + 31
NOT_DRAWN = "the script has no grouped version of it."

# Each frame the drawn arms leave behind, one line per row: tag, then the columns named.
_DUMP = r'''
.dump <- function(tag, obj, cols) {
  if (!exists(obj)) return(invisible(NULL))
  f <- get(obj)
  for (i in seq_len(nrow(f))) cat(tag, paste(vapply(cols, function(k) {
    v <- f[[k]][i]
    if (is.factor(v)) as.character(v) else format(v, digits = 15)
  }, ""), collapse = "\t"), "\n", sep = "\t")
}
.dump("FREQ_ANS", "ch_ans", c("group", "value", "count", "pct"))
.dump("FREQ_LEVEL", "ch_level", c("group", "value", "count", "pct"))
.dump("BAR", "bar_data", c("group", "n", "value", "ci_lower"))
.dump("LINE", "line_data", c("variable", "group", "value"))
.dump("DUMBBELL", "db_data", c("group", "n", "mean"))
.dump("LEVELS_BAR", "bar_data", c("group"))
for (obj in c("ch_ans", "ch_level", "bar_data")) if (exists(obj))
  cat(paste0("ORDER_", obj), paste(levels(get(obj)$group), collapse = "|"), "\n", sep = "\t")
if (exists("line_data")) cat("ORDER_LINE", paste(levels(line_data$group), collapse = "|"), "\n", sep = "\t")
cat("INJECTED_RAN", exists("INJECTED"), "\n")
cat("RAN_TO_THE_END\n")
'''


def _charts(db, charts: list[tuple[str, dict, str]]):
    """Saves the charts as the page saves them (materials, not metrics), exports, sources."""
    db.add(MaterialCollection(id=COLLECTION, project_id=PID, name="Charts"))
    db.flush()
    for i, (mtype, cfg, name) in enumerate(charts):
        db.add(Material(id=PID * 10 + 400 + i, collection_id=COLLECTION, material_type=mtype,
                        config=json.dumps(cfg), auto_name=name, source_tab="descriptives",
                        display_order=200 + i))
    db.flush()
    return _script_and_run(db, _DUMP)


def _rows(out: str, tag: str) -> list[list[str]]:
    return [[f.strip() for f in line.rstrip("\t ").split("\t")][1:]
            for line in out.splitlines() if line.startswith(f"{tag}\t")]


def _app(db, mt, col, by, by2=None, excl=None) -> dict[str, dict]:
    """The app's own results for the chart, group by group (never the no-group bucket)."""
    m = MetricDefinition(project_id=PID, name="oracle", metric_type=mt, config="{}",
                         input_source_type="dataset_column", input_source_id=col,
                         grouping_column_id=by, grouping_column_id_2=by2,
                         exclude_values=json.dumps(excl) if excl else None,
                         origin="auto", stale=False)
    db.add(m)
    db.flush()
    compute_metric(db, m)
    db.flush()
    return {r.group_value: {"n": r.valid_n, **json.loads(r.result_data)}
            for r in m.results if r.group_value is not None}


def _section(script: str, name: str) -> str:
    return script.split(f"# ---- Chart: {name} ----", 1)[1].split("\n# ---- ", 1)[0]


def _freq(rows) -> dict[str, dict[str, tuple[int, float]]]:
    got: dict[str, dict[str, tuple[int, float]]] = {}
    for group, value, count, pct in rows:
        if int(count):
            got.setdefault(group, {})[value] = (int(count), float(pct))
    return got


def _order(out: str, obj: str) -> list[str]:
    """A drawn frame's groups as R orders them (its factor's levels)."""
    found = [line.split("\t")[1].strip() for line in out.splitlines()
             if line.startswith(f"ORDER_{obj}\t")]
    assert len(found) == 1, (obj, found)
    return found[0].split("|")


def _assert_frequencies_are_the_apps(got, app):
    assert set(got) == {g for g, res in app.items() if any(res["counts"].values())}
    for group, res in app.items():
        counts = {k: v for k, v in res["counts"].items() if v}
        assert {v: c for v, (c, _) in got.get(group, {}).items()} == counts, group
        for value, (_, pct) in got.get(group, {}).items():
            assert abs(pct - res["percentages"][value]) < 0.051, (group, value)


DRAWN = [
    ("vertical_bar", {"metric_type": "frequency_distribution", "column_ids": [C_ANS],
                      "grouping_column_id": C_TEAM}, "Answers by team"),
    ("horizontal_bar", {"metric_type": "frequency_distribution", "column_ids": [C_LEVEL],
                        "grouping_column_id": C_TEAM, "grouping_column_id_2": C_SITE},
     "Levels by team and site"),
    ("vertical_bar", {"metric_type": "mean", "column_ids": [C_SCORE], "showCI": True,
                      "grouping_column_id": C_TEAM, "grouping_column_id_2": C_SITE},
     "Score by team and site"),
    ("line", {"metric_type": "mean", "column_ids": [C_SCORE, C_SCORE2],
              "grouping_column_id": C_TEAM, "grouping_column_id_2": C_SITE}, "Both by team and site"),
    ("dumbbell", {"metric_type": "mean", "column_ids": [C_SCORE],
                  "grouping_column_id": C_TEAM, "grouping_column_id_2": C_SITE}, "Dumbbell by both"),
]
# The grouped charts the script has no grouped form for. The proportion of a TEXT variable
# grouped by anything halted the script (`sd()` of a factor inside `summarise`).
NOT_DRAWN_CHARTS = [
    ("vertical_bar", {"metric_type": "proportion", "column_ids": [C_ANS],
                      "grouping_column_id": C_TEAM,
                      "proportion_config": {"mode": "text", "threshold_values": ["Yes"]}},
     "Yes by team"),
    ("heatmap", {"metric_type": "frequency_distribution", "column_ids": [C_ANS, C_SITE],
                 "grouping_column_id": C_TEAM}, "Heatmap by team"),
    ("stacked_bar", {"metric_type": "frequency_distribution", "column_ids": [C_ANS],
                     "grouping_column_id": C_TEAM}, "Stacked by team"),
    ("vertical_bar", {"metric_type": "domain_aggregate", "domain_ids": [DOMAIN],
                      "grouping_column_id": C_TEAM}, "Score of the group by team"),
    ("vertical_bar", {"metric_type": "mean", "domain_ids": [DOMAIN], "grouping_mode": "dataset"},
     "Group by dataset"),
]


def test_the_fixture_tells_the_groups_from_everyone(db_session):
    """#707a — what the old script drew differs from what the app draws, on every drawn arm."""
    _seed(db_session)
    team = _app(db_session, "frequency_distribution", C_ANS, C_TEAM)
    pooled_yes = sum(1 for r in ROWS if r[5] == "Yes") / len(ROWS) * 100
    assert any(abs(res["percentages"]["Yes"] - pooled_yes) > 10 for res in team.values())
    pair = _app(db_session, "mean", C_SCORE, C_TEAM, C_SITE)
    assert len(pair) == 6 and all(COMPOSITE_SEPARATOR in g for g in pair)
    # A record whose team is declared missing: the old dplyr arms drew it as an "NA" bar.
    assert any(r[0] == "Unknown" for r in ROWS) and "Unknown" not in pair


@needs_r
def test_every_drawn_chart_is_the_apps_groups(db_session):
    db = db_session
    _seed(db)
    script, out = _charts(db, DRAWN + NOT_DRAWN_CHARTS)
    assert "RAN_TO_THE_END" in out, "a grouped chart stopped the script"

    by_team = _app(db, "frequency_distribution", C_ANS, C_TEAM)
    _assert_frequencies_are_the_apps(_freq(_rows(out, "FREQ_ANS")), by_team)
    assert _order(out, "ch_ans") == order_value_labels(set(by_team))
    by_pair = _app(db, "frequency_distribution", C_LEVEL, C_TEAM, C_SITE)
    _assert_frequencies_are_the_apps(_freq(_rows(out, "FREQ_LEVEL")), by_pair)
    assert _order(out, "ch_level") == order_value_labels(set(by_pair))

    pair = _app(db, "mean", C_SCORE, C_TEAM, C_SITE)
    order = order_value_labels(set(pair))
    bar = _rows(out, "BAR")
    assert [g for g, *_ in bar] == order == _order(out, "bar_data")
    for group, n, mean, ci_lower in bar:
        assert int(n) == pair[group]["n"] and round(float(mean), STATS_PRECISION) == pair[group]["mean"]
        if pair[group]["n"] < 2:
            assert ci_lower in ("NA", "NaN"), "no interval under two values"

    second = _app(db, "mean", C_SCORE2, C_TEAM, C_SITE)
    line = {(v, g): float(x) for v, g, x in _rows(out, "LINE") if x not in ("NA", "NaN")}
    assert line == {**{("score", g): pytest.approx(r["mean"], abs=1e-4) for g, r in pair.items()},
                    **{("score2", g): pytest.approx(r["mean"], abs=1e-4) for g, r in second.items()}}

    dumbbell = _rows(out, "DUMBBELL")
    assert [(g, int(n), round(float(m), STATS_PRECISION)) for g, n, m in dumbbell] == \
        [(g, pair[g]["n"], pair[g]["mean"]) for g in order]

    for _mtype, _cfg, name in DRAWN:
        block = _section(script, name)
        assert "ggplot(" in block and NOT_DRAWN not in block, name


@needs_r
def test_a_chart_with_no_grouped_form_is_not_drawn_and_says_so(db_session):
    db = db_session
    _seed(db)
    script, out = _charts(db, NOT_DRAWN_CHARTS)
    assert "RAN_TO_THE_END" in out
    for _mtype, cfg, name in NOT_DRAWN_CHARTS:
        block = _section(script, name)
        assert "ggplot(" not in block, f"{name}: everyone's figure under a grouped chart's name"
        by = "dataset" if cfg.get("grouping_mode") == "dataset" else "team"
        assert f"# Not drawn: this chart is grouped in Mixed Measures (by {by}), and {NOT_DRAWN}" \
            in block, name


def test_an_ungrouped_chart_is_drawn_as_before(db_session):
    """The ungrouped arms are not this fix: a frequency bar of everyone stays everyone's."""
    db = db_session
    _seed(db)
    db.add(MaterialCollection(id=COLLECTION, project_id=PID, name="Charts"))
    db.add(Material(id=PID * 10 + 499, collection_id=COLLECTION, material_type="vertical_bar",
                    config=json.dumps({"metric_type": "frequency_distribution",
                                       "column_ids": [C_ANS]}),
                    auto_name="Everyone", source_tab="descriptives", display_order=1))
    db.flush()
    raw = asyncio.run(_zip(PID, db.get(User, 1), db))
    with zipfile.ZipFile(io.BytesIO(raw)) as zf:
        script = zf.read(next(n for n in zf.namelist() if n.endswith(".R"))).decode()
    block = _section(script, "Everyone")
    assert "ch_ans <- .mm_rows(table(data$ans))" in block and NOT_DRAWN not in block


@needs_r
def test_hidden_groups_exclusions_order_and_a_hostile_label(db_session):
    """A group hidden on the chart is not drawn and is named; the chart's exclusions leave the
    base; the app's order is numeric (9, 10, 12 — #406); a label is text, never code (#1468)."""
    db = db_session
    _seed(db)
    script, out = _charts(db, [
        ("vertical_bar", {"metric_type": "frequency_distribution", "column_ids": [C_ANS],
                          "grouping_column_id": C_TEAM, "exclude_values": ["no"],
                          "hidden_group_values": ["North", "not a group"], "showChartN": True},
         "Answers by team, hidden"),
        ("vertical_bar", {"metric_type": "mean", "column_ids": [C_SCORE2],
                          "grouping_column_id": C_WAVE, "exclude_values": ["999"]},
         "Second score by wave"),
        ("line", {"metric_type": "mean", "column_ids": [C_SCORE], "grouping_column_id": C_TAG},
         "Score by tag"),
    ])
    assert "INJECTED_RAN\tFALSE" in out.replace(" ", "\t"), "a group label ran as code (#1468)"

    app = _app(db, "frequency_distribution", C_ANS, C_TEAM, excl=["no"])
    got = _freq(_rows(out, "FREQ_ANS"))
    assert "North" not in got and set(got) == set(app) - {"North"}
    _assert_frequencies_are_the_apps(got, {g: r for g, r in app.items() if g != "North"})
    assert all(set(values) == {"Yes"} for values in got.values()), "the excluded answer is drawn"
    block = _section(script, "Answers by team, hidden")
    assert "# Hidden on this chart in Mixed Measures, so not drawn: North\n" in block
    # The chart's N is its shown groups' records added up (`statedChartN`), never a literal.
    assert 'caption = paste0("N = ", ch_ans_n)' in block
    assert "ch_ans_n <- sum(ch_ans$count)" in block

    waves = _app(db, "mean", C_SCORE2, C_WAVE, excl=["999"])
    assert order_value_labels(set(waves)) == ["9", "10", "12"]
    bar = _rows(out, "BAR")
    assert [(g, int(n), round(float(m), STATS_PRECISION)) for g, n, m, _ in bar] == \
        [(g, waves[g]["n"], waves[g]["mean"]) for g in ["9", "10", "12"]]

    tags = _app(db, "mean", C_SCORE, C_TAG)
    line = {g: float(x) for _v, g, x in _rows(out, "LINE")}
    assert set(line) == {"plain", HOSTILE} == set(tags)
    assert all(line[g] == pytest.approx(tags[g]["mean"], abs=1e-4) for g in tags)
