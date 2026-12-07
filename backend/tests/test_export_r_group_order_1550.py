"""#1550 (b) — the R script's comparison frames take the APP's group order.

The app orders a comparison's groups by `order_value_labels` (#406); R orders a factor by
its levels — a declared scale's order for an ordinal grouping. Where the two differ, a
two-group test compared the groups the other way round: t and its interval with the
opposite sign (p unchanged), Mann-Whitney's W as the other group's U. (The ANOVA's frame
takes the order too; R's Tukey table is NOT compared with the app's post-hoc table here.)
#1856 (1.8.1) widened it: the chosen Welch's t over three groups, one left out
for holding a single value, had been handed the app's order (`groups =`), and that
argument went with the "first two" rule (the 2026-12-06c audit, R4, in real R:
app t = -0.2596, script +0.2596).

`.mm_testable(…, order = c(<the app's groups>))` puts the frame's levels in the app's
order, at all four comparison call sites — one case each below:

- the two-group t (`auto` over two groups)         — the arm #1550 (b) was filed on
- the chosen Welch's t over three, one left out     — the arm #1856 widened
- the rank test over two groups (Mann-Whitney)
- the ANOVA's frame (Tukey's pairs read in it)

Every fixture is an ORDINAL grouping declared Low < (Medium <) High, whose labels the
app orders High, Low, Medium — so the script's own factor order DISAGREES with the app's
(asserted, the discrimination half), and a wrong order changes the number's sign.

The emitted script is sourced in real R (`MM_REQUIRE_R=1` in CI); what it PRINTS is
compared with the app's own service.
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
from app.models.user import User
from app.services.comparisons import compute_group_comparison
from tests import r_support
from tests.test_export_r_score_names import _build, _zip

CODES = {"Low": 1.0, "Medium": 2.0, "High": 3.0}
FRAMES = ("cmp_t_i1_by_grp", "cmp_rank_i1_by_grp", "cmp_aov_i1_by_grp")
PLANTED = "pwned_1550"

R_RUNNER = r'''
out <- character(0)
res <- tryCatch({
  out <- capture.output(suppressWarnings(suppressMessages(source("__S__", echo = FALSE))))
  "COMPLETED"
}, error = function(e) paste("HALTED:", conditionMessage(e)))
cat("RESULT", res, "\n")
for (l in out) cat("OUT", l, "\n")
cat("SCRIPT_LEVELS", paste(levels(data$grp), collapse = "|"), "\n")
for (nm in c(__FRAMES__)) {
  f <- get0(nm)
  if (!is.null(f)) cat("FRAME", nm, paste(levels(f$g), collapse = "|"), "\n")
}
'''


def _project(db, pid, *, test_type="auto", nonparametric=False, labels=None):
    config = {"column_codes": ["i1"], "compare_by_code": "grp", "test_type": test_type}
    if nonparametric:
        config["nonparametric"] = True
    cols, _d, _t = _build(
        db, pid, domains=[], extra_cols=("i1",),
        materials=[{"type": "comparison", "name": "i1 by grp", "tab": "comparisons",
                    "config": config}],
    )
    if labels is not None:
        col = db.get(DatasetColumn, cols["grp"])
        col.column_type = ColumnType.ORDINAL
        col.scale_labels = json.dumps(labels)
        col.scale_values = json.dumps([CODES[lab] for lab in labels])
    return cols


def _relabel(db, cols, mapping, *, ordinal=True):
    """Each grp cell A/B/C becomes `mapping(old, k)`, k its 0-based count within `old`."""
    seen: dict[str, int] = {}
    cells = db.query(DatasetValue).filter(DatasetValue.column_id == cols["grp"]) \
        .order_by(DatasetValue.id).all()
    for v in cells:
        k = seen.get(v.value_text, 0)
        seen[v.value_text] = k + 1
        lab = mapping(v.value_text, k)
        v.value_text, v.value_numeric = lab, (CODES[lab] if ordinal else None)
    db.flush()


def _app(db, pid, cols, *, test_type="auto", nonparametric=False):
    return compute_group_comparison(
        db, project_id=pid, column_ids=[cols["i1"]], domain_ids=[],
        grouping_column_id=cols["grp"], grouping_column_id_2=None, test_type=test_type,
        include_effect_size_ci=False, nonparametric=nonparametric,
    )


def _source(db, pid) -> tuple[str, str, bool]:
    """(R's output, the emitted script, whether the planted file appeared)."""
    raw = asyncio.run(_zip(pid, db.get(User, 1), db))
    with tempfile.TemporaryDirectory() as d:
        work = Path(d)
        with zipfile.ZipFile(io.BytesIO(raw)) as zf:
            zf.extractall(work)
            setup = next(n for n in zf.namelist() if n.endswith(".R"))
        script = (work / setup).read_text(encoding="utf-8")
        runner = R_RUNNER.replace("__S__", setup).replace(
            "__FRAMES__", ", ".join(f'"{f}"' for f in FRAMES))
        (work / "run.R").write_text(runner, encoding="utf-8")
        proc = subprocess.run([r_support.RSCRIPT, "run.R"], cwd=str(work),
                              capture_output=True, text=True, timeout=300)
        return proc.stdout + proc.stderr, script, (work / PLANTED).exists()


def _line(out: str, prefix: str) -> str:
    return next((ln for ln in out.splitlines() if ln.startswith(prefix)), "")


def _frame_levels(out: str, frame: str) -> list[str]:
    line = _line(out, f"FRAME {frame} ")
    return line.split(" ", 2)[2].strip().split("|") if line else []


def _printed(out: str, pattern: str) -> float:
    m = re.search(pattern, out)
    assert m, f"no {pattern!r} in R's output:\n{out}"
    return float(m.group(1))


# A: High (means lowest) · B and C: Low — two groups, the app compares High with Low.
TWO_GROUPS = (["Low", "High"], lambda old, k: "High" if old == "A" else "Low")
# A: High · B: Medium · C: one Low, the rest Medium — Low is left out for one value.
THREE_ONE_LEFT_OUT = (["Low", "Medium", "High"],
                      lambda old, k: {"A": "High", "B": "Medium"}.get(old, "Low" if k == 0 else "Medium"))
# A: High · B: Medium · C: Low — three groups of ten, the ANOVA.
THREE_GROUPS = (["Low", "Medium", "High"],
                lambda old, k: {"A": "High", "B": "Medium", "C": "Low"}[old])


@pytest.mark.skipif(not r_support.HAS_R, reason=r_support.SKIP_REASON_R)
class TestTheScriptComparesTheGroupsTheAppsWayRound:
    def test_the_two_group_t_has_the_apps_sign(self, db_session):
        pid = 15501
        labels, mapping = TWO_GROUPS
        cols = _project(db_session, pid, labels=labels)
        _relabel(db_session, cols, mapping)
        res = _app(db_session, pid, cols)
        assert res["groups"] == ["High", "Low"]          # the app's order
        t = res["rows"][0]["test"]
        assert t["test_type"] == "independent_t_test"
        assert abs(t["statistic"]) > 1                    # a sign worth reading
        out, _script, _ = _source(db_session, pid)
        assert "RESULT COMPLETED" in out, out
        # The discrimination half: the script's own factor order is NOT the app's.
        assert "SCRIPT_LEVELS Low|High" in out, out
        assert _frame_levels(out, "cmp_t_i1_by_grp") == ["High", "Low"], out
        assert _printed(out, r"t = (-?[\d.]+), df") == pytest.approx(t["statistic"], rel=1e-3)
        assert "between group High and group Low" in out, out

    def test_the_chosen_t_over_three_with_one_left_out_has_the_apps_sign(self, db_session):
        """#1856's arm: 1.8.0 matched here (it passed `groups =`), 1.8.1 flipped it."""
        pid = 15502
        labels, mapping = THREE_ONE_LEFT_OUT
        cols = _project(db_session, pid, test_type="t_test", labels=labels)
        _relabel(db_session, cols, mapping)
        res = _app(db_session, pid, cols, test_type="t_test")
        row = res["rows"][0]
        assert res["groups"] == ["High", "Low", "Medium"]
        assert row["untested_groups"] == ["Low"]
        assert abs(row["test"]["statistic"]) > 1
        out, _script, _ = _source(db_session, pid)
        assert "RESULT COMPLETED" in out, out
        assert "SCRIPT_LEVELS Low|Medium|High" in out, out
        assert "Left out of this test (fewer than 2 values): Low" in out, out
        assert _frame_levels(out, "cmp_t_i1_by_grp") == ["High", "Medium"], out
        assert _printed(out, r"t = (-?[\d.]+), df") == pytest.approx(
            row["test"]["statistic"], rel=1e-3)

    def test_mann_whitney_prints_the_apps_u(self, db_session):
        pid = 15503
        labels, mapping = TWO_GROUPS
        cols = _project(db_session, pid, nonparametric=True, labels=labels)
        _relabel(db_session, cols, mapping)
        res = _app(db_session, pid, cols, nonparametric=True)
        row = res["rows"][0]
        u = row["test"]["statistic"]
        n1, n2 = (s["n"] for s in row["group_stats"])
        assert row["test"]["test_type"] == "mann_whitney_u"
        assert u != pytest.approx(n1 * n2 - u)            # the other group's U differs
        out, _script, _ = _source(db_session, pid)
        assert "RESULT COMPLETED" in out, out
        assert _frame_levels(out, "cmp_rank_i1_by_grp") == ["High", "Low"], out
        assert _printed(out, r"W = ([\d.]+), p-value") == pytest.approx(u, abs=1e-3)

    def test_the_anova_frame_takes_the_apps_order(self, db_session):
        pid = 15504
        labels, mapping = THREE_GROUPS
        cols = _project(db_session, pid, labels=labels)
        _relabel(db_session, cols, mapping)
        res = _app(db_session, pid, cols)
        assert res["rows"][0]["test"]["test_type"] == "one_way_anova"
        out, _script, _ = _source(db_session, pid)
        assert "RESULT COMPLETED" in out, out
        assert "SCRIPT_LEVELS Low|Medium|High" in out, out
        assert _frame_levels(out, "cmp_aov_i1_by_grp") == res["groups"] == ["High", "Low", "Medium"]


@pytest.mark.skipif(not r_support.HAS_R, reason=r_support.SKIP_REASON_R)
class TestTheOrderIsUserTextInLiveCode:
    """A group label reaches live code in `order = c(…)`, so it is escaped (#1468)."""

    HOSTILE = f'x"); writeLines("1", "{PLANTED}"); c("x'

    def test_a_hostile_label_runs_nothing_and_the_script_completes(self, db_session):
        pid = 15505
        cols = _project(db_session, pid)
        _relabel(db_session, cols, lambda old, k: self.HOSTILE if old == "A" else "Other",
                 ordinal=False)
        out, script, planted = _source(db_session, pid)
        assert not planted, "R ran code from a group label"
        assert "RESULT COMPLETED" in out, out
        # The positive control: the label did reach the order vector.
        order_line = next(ln for ln in script.splitlines()
                          if ln.startswith("cmp_t_i1_by_grp <- .mm_testable("))
        assert "order = c(" in order_line and "writeLines" in order_line, order_line
