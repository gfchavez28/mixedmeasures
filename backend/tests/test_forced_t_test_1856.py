"""#1856 (1.8.1) — a CHOSEN t-test over more than two testable groups is refused, not
run on the first two.

The comparison panel's *Welch's t-test* ran on the first two groups in display order
whatever the group count (#1329's D51), and named neither them nor the groups it passed
over. On the bundled example, *Post_Score* by *School* (nine schools) read ANOVA
F(8, 101) = 5.91, p < .001 under *Auto* and t = -0.50, p = .684 under *Welch's t-test*:
Brookside against the misspelled "Frankin" (n = 2), with `untested_groups` empty.
Decided 2026-12-05 (direction (a)): refuse, as the saved t-test already does and as R
does. Keyed AFTER `split_testable`, so three groups of which one holds a single value
still run (`test_one_value_groups_1329.py` holds that case).

The fixture's three groups have different means and spreads, so the old first-two t is a
real number here: a mutant restoring it fails on `row["test"]`, not on an empty fixture.
"""

import asyncio
import csv
import io
import json
import subprocess
import tempfile
import zipfile
from pathlib import Path

import pytest
from scipy.stats import ttest_ind

from app.models.dataset import ColumnType, Dataset, DatasetColumn, DatasetRow, DatasetValue
from app.models.metric import MetricDefinition
from app.models.project import Project
from app.models.statistical_test import StatisticalTest
from app.models.user import User
from app.routers.comparisons import group_comparison_csv
from app.services.comparisons import TEST_OMITTED_CSV_TEXT, compute_group_comparison
from app.services.statistical_tests import compute_statistical_test
from app.services.undefined_stats import MORE_THAN_TWO_GROUPS, UNDEFINED_REASONS
from tests import r_support
from tests.test_export_r_score_names import _build, _zip

PID = 18560
Y, GRP = 185601, 185602

# Display order is North, South, West (`order_value_labels`): the old rule compared
# North with South and said nothing about West.
NORTH = [12.0, 14.0, 13.5, 15.0, 12.5]
SOUTH = [18.0, 21.0, 19.5, 22.0]
WEST = [10.0, 30.0, 25.0, 11.0, 28.0, 16.0]


def _seed(db):
    db.add(Project(id=PID, name="Forced t", user_id=1))
    db.flush()
    db.add(Dataset(id=PID, project_id=PID, name="d"))
    db.flush()
    for i, (cid, name, ctype) in enumerate([(Y, "y", ColumnType.NUMERIC),
                                            (GRP, "region", ColumnType.NOMINAL)]):
        db.add(DatasetColumn(id=cid, dataset_id=PID, column_code=name, column_name=name,
                             column_text=name, column_type=ctype,
                             sequence_order=i, display_order=i))
    db.flush()
    rows = ([(v, "North") for v in NORTH] + [(v, "South") for v in SOUTH]
            + [(v, "West") for v in WEST])
    vid = PID * 100
    for r, (v, g) in enumerate(rows):
        db.add(DatasetRow(id=PID * 10 + r, dataset_id=PID))
        db.flush()
        for cid, text, num in ((Y, str(v), v), (GRP, g, None)):
            vid += 1
            db.add(DatasetValue(id=vid, row_id=PID * 10 + r, column_id=cid,
                                value_text=text, value_numeric=num))
    db.flush()


def _compare(db, test_type, exclude_groups=None, nonparametric=False):
    return compute_group_comparison(
        db, project_id=PID, column_ids=[Y], domain_ids=[], grouping_column_id=GRP,
        grouping_column_id_2=None, test_type=test_type, include_effect_size_ci=True,
        exclude_groups=exclude_groups, nonparametric=nonparametric,
    )


class TestTheRefusal:
    def test_a_chosen_t_test_over_three_testable_groups_is_refused_with_its_reason(self, db_session):
        _seed(db_session)
        out = _compare(db_session, "t_test")
        row = out["rows"][0]
        assert out["groups"] == ["North", "South", "West"]      # all three are shown
        assert row["test"] is None
        assert row["test_omitted_reason"] == MORE_THAN_TWO_GROUPS
        # Nobody is left out for too few values: the refusal is about the count.
        assert row["untested_groups"] == []
        # The groups' own statistics still show.
        assert [s["n"] for s in row["group_stats"]] == [5, 4, 6]
        json.dumps(out, allow_nan=False)

    def test_the_fixture_could_have_shown_the_old_first_two_t(self):
        """Discrimination: the number the old rule printed exists and is not trivial."""
        old = ttest_ind(NORTH, SOUTH, equal_var=False)
        assert abs(old.statistic) > 3

    def test_auto_still_runs_the_anova(self, db_session):
        _seed(db_session)
        row = _compare(db_session, "auto")["rows"][0]
        assert row["test"]["test_type"] == "one_way_anova"
        assert row["test_omitted_reason"] is None

    def test_excluding_a_group_until_two_remain_runs_it_on_those_two(self, db_session):
        """The remedy the sentence names works."""
        _seed(db_session)
        row = _compare(db_session, "t_test", exclude_groups=["South"])["rows"][0]
        assert row["test"]["test_type"] == "independent_t_test"
        expected = ttest_ind(NORTH, WEST, equal_var=False).statistic
        assert row["test"]["statistic"] == pytest.approx(round(float(expected), 4))

    def test_the_non_parametric_switch_is_unaffected(self, db_session):
        _seed(db_session)
        row = _compare(db_session, "t_test", nonparametric=True)["rows"][0]
        assert row["test"]["test_type"] == "kruskal_wallis"

    def test_the_reason_is_in_the_vocabulary_and_the_csv_says_it(self):
        assert MORE_THAN_TWO_GROUPS in UNDEFINED_REASONS
        assert MORE_THAN_TWO_GROUPS in TEST_OMITTED_CSV_TEXT


class TestTheFile:
    def test_the_csv_row_says_why_its_test_is_empty(self, db_session):
        _seed(db_session)
        resp = asyncio.run(group_comparison_csv(
            project_id=PID, column_ids=str(Y), domain_ids=None, grouping_column_id=GRP,
            grouping_column_id_2=None, test_type="t_test", exclude_groups=None,
            nonparametric=False, user=db_session.get(User, 1), db=db_session,
        ))

        async def body():
            return b"".join([c if isinstance(c, bytes) else c.encode()
                             async for c in resp.body_iterator])

        lines = list(csv.reader(io.StringIO(asyncio.run(body()).decode())))
        header = next(l for l in lines if l and l[0] == "Variable")
        row = dict(zip(header, next(l for l in lines if l and l[0] == "y")))
        assert row["p"] == ""
        assert row["Note"] == TEST_OMITTED_CSV_TEXT[MORE_THAN_TWO_GROUPS]


class TestTheTwoDoorsAgree:
    def test_the_saved_t_test_refuses_the_same_grouping(self, db_session):
        """The saved test has refused 3+ groups all along; the panel now agrees."""
        _seed(db_session)
        db_session.add(MetricDefinition(id=PID, project_id=PID, name="y by region",
                                        metric_type="mean", input_source_type="dataset_column",
                                        input_source_id=Y, grouping_column_id=GRP,
                                        config="{}", origin="human", stale=False))
        db_session.flush()
        st = StatisticalTest(id=PID, project_id=PID, test_type="independent_t_test",
                             target_type="metric_definition", target_id=PID, config="{}")
        db_session.add(st)
        db_session.flush()
        with pytest.raises(ValueError, match=r"exactly 2 groups, got 3"):
            compute_statistical_test(db_session, st)
        assert _compare(db_session, "t_test")["rows"][0]["test"] is None


# ── The R script decides it at run time, as the app does ────────────────────
#
# The round trip (`test_export_r_roundtrip.py`) holds the refusal over three testable
# groups. This holds the other side, which only the DATA decides: three groups of which
# one holds a single value — the app runs Welch on the other two, so the script must
# too, with the same t. A script counting the groups that hold a value (rather than the
# testable ones) would refuse here, and this fails.

R_PID = 18561

R_RUNNER = r'''
out <- character(0)
res <- tryCatch({
  out <- capture.output(suppressWarnings(suppressMessages(source("__S__", echo = FALSE))))
  "COMPLETED"
}, error = function(e) paste("HALTED:", conditionMessage(e)))
cat("RESULT", res, "\n")
for (l in out) cat("OUT", l, "\n")
cat("FRAME_EXISTS", exists("cmp_t_i1_by_grp"), "\n")
f <- get0("cmp_t_i1_by_grp")
cat("FRAME_NULL", is.null(f), "\n")
if (!is.null(f)) {
  cat("LEVELS", paste(levels(f$g), collapse = ","), "\n")
  cat("T", format(unname(t.test(y ~ g, data = f, var.equal = FALSE)$statistic), digits = 12), "\n")
}
'''


def _r_project(db):
    cols, _doms, _tids = _build(
        db, R_PID, domains=[], extra_cols=("i1",),
        materials=[{"type": "comparison", "name": "i1 by grp (Welch)", "tab": "comparisons",
                    "config": {"column_codes": ["i1"], "compare_by_code": "grp",
                               "test_type": "t_test"}}],
    )
    return cols


def _r_source(db) -> str:
    raw = asyncio.run(_zip(R_PID, db.get(User, 1), db))
    with tempfile.TemporaryDirectory() as d:
        work = Path(d)
        with zipfile.ZipFile(io.BytesIO(raw)) as zf:
            zf.extractall(work)
            setup = next(n for n in zf.namelist() if n.endswith(".R"))
        (work / "run.R").write_text(R_RUNNER.replace("__S__", setup), encoding="utf-8")
        proc = subprocess.run([r_support.RSCRIPT, "run.R"], cwd=str(work),
                              capture_output=True, text=True, timeout=300)
        return proc.stdout


def _app_row(db, cols):
    return compute_group_comparison(
        db, project_id=R_PID, column_ids=[cols["i1"]], domain_ids=[],
        grouping_column_id=cols["grp"], grouping_column_id_2=None, test_type="t_test",
        include_effect_size_ci=False,
    )["rows"][0]


@pytest.mark.skipif(not r_support.HAS_R, reason=r_support.SKIP_REASON_R)
class TestTheScript:
    def test_three_testable_groups_are_refused_in_the_app_and_the_script(self, db_session):
        cols = _r_project(db_session)
        assert _app_row(db_session, cols)["test_omitted_reason"] == MORE_THAN_TWO_GROUPS
        out = _r_source(db_session)
        assert "RESULT COMPLETED" in out, out
        assert "FRAME_EXISTS TRUE" in out and "FRAME_NULL TRUE" in out, out
        assert ("Not computed: Welch's t-test compares two groups, and 3 can be tested "
                "here (A, B, C), as in Mixed Measures.") in out, out

    def test_two_testable_of_three_run_in_both_with_the_same_t(self, db_session):
        cols = _r_project(db_session)
        # Leave ONE row in group C: it is shown, left out of the tests, and the t runs.
        c_cells = db_session.query(DatasetValue).filter(
            DatasetValue.column_id == cols["grp"], DatasetValue.value_text == "C",
        ).order_by(DatasetValue.id).all()
        for v in c_cells[1:]:
            v.value_text = "B"
        db_session.flush()
        row = _app_row(db_session, cols)
        assert row["untested_groups"] == ["C"]
        assert row["test"]["test_type"] == "independent_t_test"
        out = _r_source(db_session)
        assert "RESULT COMPLETED" in out, out
        assert "FRAME_NULL FALSE" in out and "LEVELS A,B" in out, out
        assert "Left out of this test (fewer than 2 values): C" in out, out
        r_t = float(next(l.split()[1] for l in out.splitlines() if l.startswith("T ")))
        assert r_t == pytest.approx(row["test"]["statistic"], abs=1e-3)
