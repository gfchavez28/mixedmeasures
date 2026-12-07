"""#1886 — the R script's SAVED t-test and ANOVA frames take the app's group order.

#1550 (b)'s defect, one emitter over: `compute_independent_t_test` takes group 1 and
group 2 by `order_value_labels` (#406) and `compute_one_way_anova` orders its groups the
same way, while R ordered `tt_frame` / `aov_frame` by the factor's own levels — a declared
scale's order for an ordinal grouping. Measured on the scratch probe that found it: app
t = −6.7389 (High − Low), script t = +6.7389 (Low − High).

Both frames now pass `order =` (the grouping column's values through
`_effective_group_values`). Every fixture is an ORDINAL grouping declared Low < (Medium <)
High, which the app orders High, Low (, Medium) — the script's own factor order is
asserted to DISAGREE (the discrimination half). The script is sourced in real R
(`MM_REQUIRE_R=1` in CI); what it PRINTS is compared with the app's saved result.
"""

import asyncio
import io
import json
import re
import subprocess
import tempfile
import zipfile
from pathlib import Path

import pytest

from app.models.dataset import ColumnType, DatasetColumn, DatasetValue
from app.models.statistical_test import StatisticalTest
from app.models.user import User
from app.services.statistical_tests import compute_statistical_test
from tests import r_support
from tests.test_export_r_score_names import _build, _zip

CODES = {"Low": 1.0, "Medium": 2.0, "High": 3.0}
PLANTED = "pwned_1886"

R_RUNNER = r'''
out <- character(0)
res <- tryCatch({
  out <- capture.output(suppressWarnings(suppressMessages(source("__S__", echo = FALSE))))
  "COMPLETED"
}, error = function(e) paste("HALTED:", conditionMessage(e)))
cat("RESULT", res, "\n")
for (l in out) cat("OUT", l, "\n")
cat("SCRIPT_LEVELS", paste(levels(data$grp), collapse = "|"), "\n")
for (nm in c("tt_frame", "aov_frame")) {
  f <- get0(nm)
  if (!is.null(f)) cat("FRAME", nm, paste(levels(f$g), collapse = "|"), "\n")
}
'''


def _project(db, pid, test, *, labels=None):
    cols, _doms, tids = _build(
        db, pid, domains=[{"name": "Scale", "items": ["i1", "i2"]}],
        saved_tests=[{"domain": "Scale", "by": "grp", "test": test}],
    )
    if labels is not None:
        col = db.get(DatasetColumn, cols["grp"])
        col.column_type = ColumnType.ORDINAL
        col.scale_labels = json.dumps(labels)
        col.scale_values = json.dumps([CODES[lab] for lab in labels])
    return cols, tids[0]


def _relabel(db, cols, mapping, *, ordinal=True):
    for v in db.query(DatasetValue).filter(DatasetValue.column_id == cols["grp"]).all():
        lab = mapping(v.value_text)
        v.value_text, v.value_numeric = lab, (CODES[lab] if ordinal else None)
    db.flush()


def _source(db, pid) -> tuple[str, str, bool]:
    """(R's output, the emitted script, whether the planted file appeared)."""
    raw = asyncio.run(_zip(pid, db.get(User, 1), db))
    with tempfile.TemporaryDirectory() as d:
        work = Path(d)
        with zipfile.ZipFile(io.BytesIO(raw)) as zf:
            zf.extractall(work)
            setup = next(n for n in zf.namelist() if n.endswith(".R"))
        script = (work / setup).read_text(encoding="utf-8")
        (work / "run.R").write_text(R_RUNNER.replace("__S__", setup), encoding="utf-8")
        proc = subprocess.run([r_support.RSCRIPT, "run.R"], cwd=str(work),
                              capture_output=True, text=True, timeout=300)
        return proc.stdout + proc.stderr, script, (work / PLANTED).exists()


def _frame_levels(out: str, frame: str) -> list[str]:
    line = next((ln for ln in out.splitlines() if ln.startswith(f"FRAME {frame} ")), "")
    return line.split(" ", 2)[2].strip().split("|") if line else []


@pytest.mark.skipif(not r_support.HAS_R, reason=r_support.SKIP_REASON_R)
class TestTheSavedTestsCompareTheGroupsTheAppsWayRound:
    def test_the_saved_t_prints_the_apps_sign(self, db_session):
        pid = 18861
        cols, tid = _project(db_session, pid, "independent_t_test", labels=["Low", "High"])
        # A: High (its scores lowest) · B and C: Low.
        _relabel(db_session, cols, lambda old: "High" if old == "A" else "Low")
        res = compute_statistical_test(db_session, db_session.get(StatisticalTest, tid))
        db_session.flush()
        assert (res["group1_label"], res["group2_label"]) == ("High", "Low")
        assert abs(res["t_statistic"]) > 1                    # a sign worth reading
        out, _script, _ = _source(db_session, pid)
        assert "RESULT COMPLETED" in out, out
        # The discrimination half: the script's own factor order is NOT the app's.
        assert "SCRIPT_LEVELS Low|High" in out, out
        assert _frame_levels(out, "tt_frame") == ["High", "Low"], out
        m = re.search(r"t = (-?[\d.]+), df", out)
        assert m, out
        assert float(m.group(1)) == pytest.approx(res["t_statistic"], rel=1e-3)
        assert "between group High and group Low" in out, out

    def test_the_saved_anova_frame_takes_the_apps_order(self, db_session):
        pid = 18862
        cols, tid = _project(db_session, pid, "one_way_anova",
                             labels=["Low", "Medium", "High"])
        _relabel(db_session, cols, lambda old: {"A": "High", "B": "Medium", "C": "Low"}[old])
        res = compute_statistical_test(db_session, db_session.get(StatisticalTest, tid))
        db_session.flush()
        assert res.get("f_statistic") is not None, res
        out, _script, _ = _source(db_session, pid)
        assert "RESULT COMPLETED" in out, out
        assert "SCRIPT_LEVELS Low|Medium|High" in out, out
        assert _frame_levels(out, "aov_frame") == ["High", "Low", "Medium"], out


@pytest.mark.skipif(not r_support.HAS_R, reason=r_support.SKIP_REASON_R)
class TestTheOrderIsUserTextInLiveCode:
    """A saved test's group label reaches live code in `order = c(…)`, escaped (#1468)."""

    HOSTILE = f'x"); writeLines("1", "{PLANTED}"); c("x'

    def test_a_hostile_label_runs_nothing_and_the_script_completes(self, db_session):
        pid = 18863
        cols, _tid = _project(db_session, pid, "independent_t_test")
        _relabel(db_session, cols, lambda old: self.HOSTILE if old == "A" else "Other",
                 ordinal=False)
        out, script, planted = _source(db_session, pid)
        assert not planted, "R ran code from a group label"
        assert "RESULT COMPLETED" in out, out
        # The positive control: the label did reach the saved test's order vector.
        line = next(ln for ln in script.splitlines() if ln.startswith("tt_frame <- .mm_testable("))
        assert "order = c(" in line and "writeLines" in line, line
