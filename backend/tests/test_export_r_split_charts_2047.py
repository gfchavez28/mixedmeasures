"""#2047 — a chart that SPLITS a variable group by item (`decompose`) is drawn as the app draws it.

#2043 began to draw an ungrouped bar of a variable group, pooled as the app pools a group. A chart
saved with `decompose` is not one bar: the app's quick compute asks
`metrics.decompose_domain_sources` and makes a metric per PART (one per equivalence group, else
per variable — `decompose_column_ids`, `decompose_label`), each part's variables pooled, and the
chart draws a bar per part. The script read `decompose` nowhere and drew the whole group pooled:
97.2917 where the app drew 9.75 and 184.8333 (found 2026-12-20c; unreleased — 1.9.0 drew nothing
for a group's bar).

Every drawn value is SOURCED in real R and compared with `compute_metric`'s result for the part —
the metric the app makes (#1039 h: the oracle is the app). A group across two datasets is the
fixture where a part is more than one variable (its equivalence group's), and a group holding a
variable the script does not carry is the one where a part cannot be drawn.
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

from app.models import Project
from app.models.analysis_domain import AnalysisDomain, AnalysisDomainMember
from app.models.dataset import ColumnType, Dataset, DatasetColumn, DatasetRow, DatasetValue
from app.models.equivalence_group import EquivalenceGroup
from app.models.materials import Material, MaterialCollection
from app.models.metric import MetricDefinition
from app.models.user import User
from app.services.metrics import compute_metric, decompose_domain_sources
from tests import r_support
from tests.test_export_r_grouped_metric_1636 import (
    C_NOTE, C_SCORE, C_TEAM, DOMAIN, HOSTILE, PID, _seed,
)
from tests.test_export_r_score_names import _zip

needs_r = pytest.mark.skipif(not r_support.HAS_R, reason=r_support.SKIP_REASON_R)

PROP_NUM = {"mode": "numeric", "operator": ">=", "threshold_numeric": 10}
NOTE_DOMAIN = PID + 47        # score and an open-text note: the note is not a type the script carries

# (material type, config, name) over the #1636 fixture's one dataset: score (9.75), score2
# (184.8333 with its two 999s), the group "Both scores" of the two, pooled 97.2917.
CHARTS = [
    ("vertical_bar", {"metric_type": "mean", "domain_ids": [DOMAIN], "decompose": True},
     "Split mean"),
    ("vertical_bar", {"metric_type": "mean", "domain_ids": [DOMAIN], "decompose": True,
                      "exclude_values": ["999"]}, "Split mean without 999"),
    ("horizontal_bar", {"metric_type": "proportion", "domain_ids": [DOMAIN], "decompose": True,
                        "proportion_config": PROP_NUM}, "Split proportion"),
    ("vertical_bar", {"metric_type": "frequency_distribution", "domain_ids": [DOMAIN],
                      "decompose": True}, "Split answers"),
    ("vertical_bar", {"metric_type": "frequency_distribution", "domain_ids": [NOTE_DOMAIN],
                      "decompose": True}, "Split with a note"),
    # The control: not split, so the group's pooled number (#2043).
    ("vertical_bar", {"metric_type": "mean", "domain_ids": [DOMAIN]}, "Whole group mean"),
    # The app never splits a scale score (the server refuses it): its arm is unchanged.
    ("vertical_bar", {"metric_type": "domain_aggregate", "domain_ids": [DOMAIN], "decompose": True},
     "Split scale score"),
    # Grouped: the script has no grouped form for a group's bars (#2031), split or not.
    ("vertical_bar", {"metric_type": "mean", "domain_ids": [DOMAIN], "decompose": True,
                      "grouping_column_id": C_TEAM}, "Split mean by team"),
]

# A group across two datasets: each part is an equivalence group, one variable from each wave.
PID2 = 20470
DS_SPRING, DS_AUTUMN = PID2 * 10 + 1, PID2 * 10 + 2
SP_Q1, SP_Q2, AU_Q1, AU_Q2 = (PID2 * 100 + i for i in range(1, 5))
EG_Q1, EG_Q2 = PID2 + 1, PID2 + 2
WAVES_DOMAIN = PID2 + 3
SPRING = [(1, 5), (2, 5), (3, 6), (4, 6)]          # (q1, q2)
AUTUMN = [(10, 100), (20, 200), (30, 300)]


def _app(db, pid, mt, domain, *, part=None, config=None, excl=None) -> dict:
    """The app's own result for the chart — for a split chart, the PART's metric as the app's
    quick compute makes it (`routers/metrics.py`: `decompose_column_ids`, `decompose_label`)."""
    cfg = dict(config or {})
    if part is not None:
        cfg.update(decompose_column_ids=sorted(part.column_ids), decompose_label=part.label)
    m = MetricDefinition(project_id=pid, name="oracle", metric_type=mt, config=json.dumps(cfg),
                         input_source_type="dataset_domain", input_source_id=domain,
                         exclude_values=json.dumps(excl) if excl else None,
                         origin="auto", stale=False)
    db.add(m)
    db.flush()
    compute_metric(db, m)
    db.flush()
    (r,) = m.results
    return {"n": r.valid_n, **json.loads(r.result_data)}


def _materials(db, pid, charts):
    db.add(MaterialCollection(id=pid * 10 + 47, project_id=pid, name="Charts"))
    db.flush()
    for i, (mtype, cfg, name) in enumerate(charts):
        db.add(Material(id=pid * 10 + 700 + i, collection_id=pid * 10 + 47, material_type=mtype,
                        config=json.dumps(cfg), auto_name=name, source_tab="descriptives",
                        display_order=400 + i))
    db.flush()


def _seed_with_note_group(db):
    _seed(db)
    db.add(AnalysisDomain(id=NOTE_DOMAIN, project_id=PID, name="Score and note", sequence_order=1))
    db.flush()
    for i, cid in enumerate((C_SCORE, C_NOTE)):
        db.add(AnalysisDomainMember(domain_id=NOTE_DOMAIN, member_type="column", member_id=cid,
                                    sequence_order=i))
    db.flush()


def _seed_waves(db):
    db.add(Project(id=PID2, name="Two waves", user_id=1))
    db.flush()
    db.add(EquivalenceGroup(id=EG_Q1, project_id=PID2, label="q1"))
    db.add(EquivalenceGroup(id=EG_Q2, project_id=PID2, label="q2"))
    db.flush()
    vid = PID2 * 1000
    for ds, name, (c1, c2), rows in ((DS_SPRING, "spring", (SP_Q1, SP_Q2), SPRING),
                                    (DS_AUTUMN, "autumn", (AU_Q1, AU_Q2), AUTUMN)):
        db.add(Dataset(id=ds, project_id=PID2, name=name))
        db.flush()
        for order, (cid, col, eg) in enumerate(((c1, "q1", EG_Q1), (c2, "q2", EG_Q2))):
            # #1468: a part is named by its first variable's name (autumn's, the first dataset by
            # name) — user text the bar's label carries into live code.
            name_ = HOSTILE if cid == AU_Q1 else col
            db.add(DatasetColumn(id=cid, dataset_id=ds, column_code=col, column_name=name_,
                                 column_text=col, column_type=ColumnType.NUMERIC,
                                 sequence_order=order, display_order=order,
                                 equivalence_group_id=eg))
        db.flush()
        for r, (q1, q2) in enumerate(rows):
            rid = ds * 10 + r
            db.add(DatasetRow(id=rid, dataset_id=ds, row_identifier=f"{name}{r}"))
            db.flush()
            for cid, v in ((c1, q1), (c2, q2)):
                vid += 1
                db.add(DatasetValue(id=vid, row_id=rid, column_id=cid, value_text=str(v),
                                    value_numeric=float(v)))
    db.flush()
    db.add(AnalysisDomain(id=WAVES_DOMAIN, project_id=PID2, name="Both waves", sequence_order=0))
    db.flush()
    for i, cid in enumerate((SP_Q1, SP_Q2, AU_Q1, AU_Q2)):
        db.add(AnalysisDomainMember(domain_id=WAVES_DOMAIN, member_type="column", member_id=cid,
                                    sequence_order=i))
    db.flush()


def _script(raw: bytes) -> str:
    with zipfile.ZipFile(io.BytesIO(raw)) as zf:
        return zf.read(next(n for n in zf.namelist() if n.endswith(".R"))).decode()


def _section(script: str, name: str) -> str:
    return script.split(f"# ---- Chart: {name} ----", 1)[1].split("\n# ---- ", 1)[0]


def _drawn(raw: bytes) -> tuple[dict[str, list[tuple[str, float]]], dict[str, list[dict]], str]:
    """Sources the script with every bar frame and every frequency frame kept as it is drawn,
    under its chart's name (one chart draws a plot per part). Returns {chart: [(label, value)]},
    {chart: [{value: count}, …]} (a frequency per plot) and what R printed."""
    with tempfile.TemporaryDirectory() as d:
        work = Path(d)
        with zipfile.ZipFile(io.BytesIO(raw)) as zf:
            zf.extractall(work)
            setup = next(n for n in zf.namelist() if n.endswith(".R"))
        path = work / setup
        text = path.read_text(encoding="utf-8")
        # The test's own chart names are plain words, so they can be written as R strings here.
        # Its names start `.t2047_`, which the script never uses (it has its own `.mm_freq`).
        text = re.sub(r"^# ---- Chart: (.+?) ----$",
                      lambda m: f'{m.group(0)}\n.t2047_chart <- "{m.group(1)}"', text, flags=re.M)
        text = re.sub(r"^ggplot\(bar_data,",
                      lambda m: ('.t2047_bars[[length(.t2047_bars) + 1]] <- data.frame('
                                 'chart = .t2047_chart, label = as.character(bar_data[[1]]),'
                                 ' value = bar_data$value)\n' + m.group(0)), text, flags=re.M)
        text = re.sub(r"^ggplot\((ch_[a-z0-9_]+),",
                      lambda m: (f'.t2047_freq[[length(.t2047_freq) + 1]] <- data.frame('
                                 f'chart = .t2047_chart, plot = length(.t2047_freq) + 1,'
                                 f' value = as.character({m.group(1)}$value),'
                                 f' count = {m.group(1)}$count)\n' + m.group(0)), text, flags=re.M)
        path.write_text(".t2047_bars <- list(); .t2047_freq <- list(); .t2047_chart <- ''\n" + text,
                        encoding="utf-8")
        (work / "run.R").write_text(
            "invisible(capture.output(suppressWarnings(suppressMessages("
            f'source("{setup}", echo = FALSE)))))\n'
            "for (f in .t2047_bars) for (i in seq_len(nrow(f))) cat('BAR', f$chart[i], f$label[i],"
            " format(f$value[i], digits = 15), '\\n', sep = '\\t')\n"
            "for (f in .t2047_freq) for (i in seq_len(nrow(f))) cat('FREQ', f$chart[i], f$plot[i],"
            " f$value[i], f$count[i], '\\n', sep = '\\t')\n"
            "cat('INJECTED_RAN', exists('INJECTED'), '\\n', sep = '\\t')\n"
            "cat('RAN_TO_THE_END\\n')\n",
            encoding="utf-8")
        proc = subprocess.run([r_support.RSCRIPT, "run.R"], cwd=str(work),
                              capture_output=True, text=True, timeout=300)
    assert proc.returncode == 0, f"the exported script did not run:\n{proc.stdout}\n{proc.stderr}"
    assert "RAN_TO_THE_END" in proc.stdout
    bars: dict[str, list[tuple[str, float]]] = {}
    plots: dict[str, dict[str, dict[str, int]]] = {}
    for line in proc.stdout.splitlines():
        f = [x.strip() for x in line.split("\t")]
        if f[0] == "BAR":
            bars.setdefault(f[1], []).append((f[2], float(f[3])))
        elif f[0] == "FREQ" and int(f[4]):
            plots.setdefault(f[1], {}).setdefault(f[2], {})[f[3]] = int(f[4])
    return bars, {chart: list(p.values()) for chart, p in plots.items()}, proc.stdout


def test_the_fixture_tells_the_split_from_the_pooled(db_session):
    """#707a — every part's figure differs from the whole group's, which the old script drew."""
    db = db_session
    _seed(db)
    parts = decompose_domain_sources(db, DOMAIN)
    assert [p.label for p in parts] == ["score", "score2"]
    pooled = _app(db, PID, "mean", DOMAIN)["mean"]
    means = [_app(db, PID, "mean", DOMAIN, part=p)["mean"] for p in parts]
    assert pooled == pytest.approx(97.2917, abs=1e-3)
    assert means == [pytest.approx(9.75), pytest.approx(184.8333, abs=1e-3)]
    # The exclusion reaches a part: without its 999s score2's mean moves.
    assert _app(db, PID, "mean", DOMAIN, part=parts[1], excl=["999"])["mean"] != pytest.approx(
        means[1], abs=1)


@needs_r
def test_every_part_is_drawn_as_the_app_draws_it(db_session):
    db = db_session
    _seed_with_note_group(db)
    _materials(db, PID, CHARTS)
    raw = asyncio.run(_zip(PID, db.get(User, 1), db))
    script = _script(raw)
    bars, freqs, _ = _drawn(raw)
    parts = decompose_domain_sources(db, DOMAIN)

    def expected(mt, *, config=None, excl=None, key, tol=1e-3):
        return [(p.label, pytest.approx(_app(db, PID, mt, DOMAIN, part=p, config=config,
                                             excl=excl)[key], abs=tol)) for p in parts]

    assert bars["Split mean"] == expected("mean", key="mean")
    assert bars["Split mean without 999"] == expected("mean", excl=["999"], key="mean")
    # The app stores a percentage to two places (33.33); the script draws it unrounded.
    assert bars["Split proportion"] == expected("proportion", config=PROP_NUM, key="percentage",
                                                tol=0.05)
    assert bars["Whole group mean"] == [
        ("Both scores", pytest.approx(_app(db, PID, "mean", DOMAIN)["mean"], abs=1e-3))]
    # A frequency per part, each its own answers.
    assert freqs["Split answers"] == [
        {k: v for k, v in _app(db, PID, "frequency_distribution", DOMAIN, part=p)["counts"].items()
         if v} for p in parts]

    # A part the script cannot carry says so; the other is drawn.
    block = _section(script, "Split with a note")
    assert "# Not drawn: note — the script does not carry every variable of this part." in block
    (score_part,) = [p for p in decompose_domain_sources(db, NOTE_DOMAIN) if p.label == "score"]
    assert freqs["Split with a note"] == [
        {k: v for k, v in _app(db, PID, "frequency_distribution", NOTE_DOMAIN,
                               part=score_part)["counts"].items() if v}]

    # A scale score is never split: its arm reads the whole group's items, once — one bar
    # (#2048 d: the score, under the group's name).
    block = _section(script, "Split scale score")
    assert block.count("bar_data <- data.frame(") == 1 and '  label = "Both scores",' in block
    assert block.count('.mm_num(data$score, "score")') == 1
    assert block.count('.mm_num(data$score2, "score2")') == 1
    # A grouped split chart is not drawn, as a grouped chart of a group never was (#2031).
    block = _section(script, "Split mean by team")
    assert "ggplot(" not in block and "# Not drawn" in block


@needs_r
def test_a_part_across_two_datasets_pools_its_variables(db_session):
    """Each part is an equivalence group — one variable from each wave — pooled as the app pools
    it; never one wave's variable, and never the whole group."""
    db = db_session
    _seed_waves(db)
    _materials(db, PID2, [
        ("vertical_bar", {"metric_type": "mean", "domain_ids": [WAVES_DOMAIN], "decompose": True},
         "Split across waves"),
    ])
    parts = decompose_domain_sources(db, WAVES_DOMAIN)   # the app's order: by name
    by_cols = {frozenset(p.column_ids): p for p in parts}
    assert set(by_cols) == {frozenset((SP_Q1, AU_Q1)), frozenset((SP_Q2, AU_Q2))}
    assert by_cols[frozenset((SP_Q1, AU_Q1))].label == HOSTILE
    want = [(p.label, _app(db, PID2, "mean", WAVES_DOMAIN, part=p)["mean"]) for p in parts]
    # The discrimination (#707a): a pooled part is neither wave's mean, nor the whole group's.
    assert _app(db, PID2, "mean", WAVES_DOMAIN, part=by_cols[frozenset((SP_Q1, AU_Q1))])[
        "mean"] == pytest.approx(10.0)
    assert _app(db, PID2, "mean", WAVES_DOMAIN, part=by_cols[frozenset((SP_Q2, AU_Q2))])[
        "mean"] == pytest.approx(622 / 7, abs=1e-3)
    raw = asyncio.run(_zip(PID2, db.get(User, 1), db))
    bars, _, out = _drawn(raw)
    # The hostile name is a label, drawn as written; it runs nothing (#1468).
    assert "INJECTED_RAN\tFALSE" in out, "a part's name ran as code (#1468)"
    assert bars["Split across waves"] == [(label, pytest.approx(v, abs=1e-3)) for label, v in want]
