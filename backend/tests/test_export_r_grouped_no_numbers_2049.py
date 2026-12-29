"""#2049 — a GROUPED mean chart in the R script leaves out a category with no numbers.

The mean of a Yes/No variable by team drew East 1.33, North 1.75, South 1.5: `.mm_num` falls back
to a factor's level POSITIONS, and only the ungrouped arms asked `_has_no_numbers` (#2043, #2048).
The app has no mean for any group. Each of the three grouped arms (bar, dumbbell, line) now names
the variable in a `# Not drawn:` line, and what is drawn is sourced in R against `compute_metric`.
"""
from __future__ import annotations

import io
import re
import subprocess
import zipfile

import pytest

from tests import r_support
from tests.test_export_r_charts_2048 import _materials, _results, _script, _section
from tests.test_export_r_grouped_metric_1636 import C_ANS, C_SCORE, C_TEAM, _seed

NOT_DRAWN = "# Not drawn: ans — in Mixed Measures a category with no numbers has no mean."
BY_TEAM = {"metric_type": "mean", "grouping_column_id": C_TEAM}
# The category LAST beside a number: a bar or dumbbell reuses one object per variable, so the
# frame kept at the end is the category's wherever it is still drawn.
BOTH, ALONE = [C_SCORE, C_ANS], [C_ANS]
CHARTS = [(kind, {**BY_TEAM, "column_ids": ids}, f"{kind} {name}")
          for kind in ("vertical_bar", "dumbbell", "line")
          for ids, name in ((BOTH, "both"), (ALONE, "alone"))]
FRAME = {"vertical_bar": ("bar_data", "value"), "dumbbell": ("db_data", "mean"),
         "line": ("line_data", "value")}


def _drawn(raw: bytes, tmp_path) -> dict[str, dict[str, float]]:
    """Every frame the sourced script holds where a chart's `ggsave` comment stands."""
    with zipfile.ZipFile(io.BytesIO(raw)) as zf:
        zf.extractall(tmp_path)
        setup = next(n for n in zf.namelist() if n.endswith(".R"))
    keep = "".join(
        f'if (exists("{o}")) {{ cat(paste("KEPT", "{{slug}}", {o}$group, {o}${v}, sep = "\\t"),'
        f' sep = "\\n", file = "kept.txt", append = TRUE); rm({o}) }}\n'
        for o, v in FRAME.values())
    path = tmp_path / setup
    path.write_text(re.sub(
        r'^# ggsave\("([a-z0-9_]+)\.pdf"', lambda m: keep.replace("{slug}", m[1]) + m[0],
        path.read_text(encoding="utf-8"), flags=re.M) + '\ncat("RAN_TO_THE_END\\n")\n',
        encoding="utf-8")
    proc = subprocess.run([r_support.RSCRIPT, setup], cwd=tmp_path, capture_output=True,
                          text=True, timeout=300)
    assert "RAN_TO_THE_END" in proc.stdout, proc.stderr[-2000:]
    kept: dict[str, dict[str, float]] = {}
    for line in (tmp_path / "kept.txt").read_text(encoding="utf-8").splitlines():
        _, slug, group, value = line.split("\t")
        kept.setdefault(slug, {})[group] = float(value)
    return kept


@pytest.mark.skipif(not r_support.HAS_R, reason=r_support.SKIP_REASON_R)
def test_each_grouped_mean_chart_draws_the_apps_means_and_no_others(db_session, tmp_path):
    db = db_session
    _seed(db)
    raw = _materials(db, CHARTS)
    app = {g: r["mean"] for g, r in _results(db, "mean", C_SCORE, grp=C_TEAM).items() if g}
    assert len(app) == 3 and None not in app.values()
    assert {r.get("mean") for r in _results(db, "mean", C_ANS, grp=C_TEAM).values()} == {None}

    kept = _drawn(raw, tmp_path)
    # A line of the category alone holds no frame, and the script still ran to its end.
    assert set(kept) == {f"{kind}_both" for kind in FRAME}
    for slug, groups in kept.items():
        assert groups == pytest.approx(app, abs=1e-4), slug   # the app keeps four places


def test_the_script_names_what_it_leaves_out(db_session):
    db = db_session
    _seed(db)
    script = _script(_materials(db, CHARTS))
    for _, _, name in CHARTS:
        section = _section(script, name)
        assert section.count(NOT_DRAWN) == 1, name
        assert ("ggplot(" in section) == name.endswith("both"), name
