"""#1859's group comparisons, server and files (session C of the many-tests build, 2026-12-16).

A group comparison runs one test per chosen variable, so it is a SET of tests and is
corrected as R corrects a set: Holm by default (D413), over the variables whose test ran
(D415), the uncorrected p beside it. The same two numbers must come out of the app, its CSV
and the R script, and a test only one of them runs would move every other adjusted p.

So the script may run no test the app refuses, and each way it did has a case here: a
category with no numbers (#1550 a), a variable that varies in no group (`t.test` halted the
script; `aov` printed p = 0), groups counted over records the comparison never reads (an
ANOVA where the app ran a t-test), and a second grouping variable nobody read (#1191).
"""
from __future__ import annotations

import asyncio
import csv
import io
import json
import re
import subprocess
import zipfile
from pathlib import Path

import pytest
from pydantic import ValidationError

from app.models.dataset import Dataset, DatasetColumn, DatasetRow, DatasetValue
from app.models.materials import Material
from app.models.statistical_test import StatisticalTest
from app.routers.comparisons import group_comparison, group_comparison_csv
from app.schemas.comparison import GroupComparisonRequest, GroupComparisonResponse
from app.services import multiplicity as mt
from app.services.comparisons import compared_groups, compute_group_comparison
from app.services.undefined_stats import (
    EMPTY_GROUP, FORMS_THE_GROUPS, MORE_THAN_TWO_GROUPS, NO_VARIANCE, NOT_NUMERIC,
)
from tests import r_support
from tests import test_export_r_roundtrip as rt

#: By `am` the four p-values are .001374, .22098, 6.272e-06 and .00023: raw and Holm differ
#: on three of them, and 6.272e-06 * 4 rounds differently from 6e-06 * 4.
COLS = [rt.MPG, rt.HP, rt.WT, rt.DISP]
NEW = 99001


def _compare(db, *, cols=COLS, by=rt.AM, by2=None, test_type="auto", nonparametric=False,
             exclude=None, correction=mt.CORRECTION_HOLM):
    return compute_group_comparison(
        db, rt.PID, cols, [], by, by2, test_type, True, exclude_groups=exclude,
        nonparametric=nonparametric, correction=correction)


def _tests(result, key):
    return [r["test"][key] if r["test"] else None for r in result["rows"]]


def _add(db, kind, cell, *, column_id=NEW, dataset_id=rt.DSID, **kw):
    """A new variable; `cell(k)` gives record k's (text, number), or None for no answer."""
    name = f"v{column_id}"
    db.add(DatasetColumn(id=column_id, dataset_id=dataset_id, column_code=name, column_name=name,
                         column_text=name, column_type=kind, sequence_order=column_id,
                         display_order=column_id, **kw))
    db.flush()
    rows = db.query(DatasetRow.id).filter(DatasetRow.dataset_id == dataset_id).order_by(DatasetRow.id)
    for k, (row_id,) in enumerate(rows.all()):
        if (c := cell(k)) is not None:
            db.add(DatasetValue(row_id=row_id, column_id=column_id, value_text=c[0], value_numeric=c[1]))
    db.flush()
    return column_id


def _cyl(k):
    return str(rt.MTCARS[k]["cyl"])


def _twin(db, column_id):
    """Another variable holding the same numbers as this one."""
    key = {rt.AM: "am", rt.CYL: "cyl"}[column_id]
    return _add(db, "numeric", lambda k: (str(rt.MTCARS[k][key]), float(rt.MTCARS[k][key])))


def _thirds(db):
    """Three groups whose p-values are middling: by `cyl` raw and Holm agree to six decimals."""
    return _add(db, "nominal", lambda k: ("abc"[k % 3], None), column_id=99002)


def _alike(db):
    return _add(db, "numeric", lambda k: ("3", 3.0))


def _category(db):
    return _add(db, "nominal", lambda k: (["North", "South", "East"][k % 3], None))


def _unanswered_category(db):
    return _add(db, "nominal", lambda k: ("", None) if k else None)


def _numbers_as_text(db):
    return _add(db, "nominal", lambda k: (str(k % 3 + 1), None))


def _from_another_dataset(db):
    db.add(Dataset(id=901, project_id=rt.PID, name="second"))
    db.flush()
    db.add_all(DatasetRow(id=95000 + k, dataset_id=901) for k in range(10))
    db.flush()
    return _add(db, "numeric", lambda k: (str(k), float(k)), dataset_id=901)


@pytest.fixture
def cars(db_session):
    db_session.info["user"] = rt._seed(db_session)
    return db_session


# ── The service ──────────────────────────────────────────────────────────────


class TestTheFamily:
    def test_holm_is_what_nobody_asked_for(self, cars):
        r = compute_group_comparison(cars, rt.PID, COLS, [], rt.AM, None, "auto", False)
        assert (r["correction"], r["family_size"]) == ("holm", 4)
        assert _tests(r, "p") == pytest.approx([.001374, .220980, .000006, .000230], abs=1e-6)
        assert _tests(r, "p_adjusted") == pytest.approx([.002747, .220980, .000025, .000690], abs=1e-6)

    def test_the_p_as_tested_never_moves(self, cars):
        holm, none = _compare(cars), _compare(cars, correction="none")
        assert _tests(holm, "p") == _tests(none, "p")
        assert _tests(none, "p_adjusted") == _tests(none, "p")
        assert (none["correction"], none["family_size"]) == ("none", 4)

    @pytest.mark.parametrize("groups", [2, 3])
    @pytest.mark.parametrize("nonparametric", [False, True])
    def test_statsmodels_agrees_on_the_unrounded_p(self, cars, groups, nonparametric):
        """Every one of the four tests hands its unrounded p to the correction."""
        from scipy import stats
        from statsmodels.stats.multitest import multipletests
        by = rt.AM if groups == 2 else _thirds(cars)
        raw = []
        for name in ("mpg", "hp", "wt", "disp"):
            split = {}
            for k, row in enumerate(rt.MTCARS):
                split.setdefault(row["am"] if groups == 2 else k % 3, []).append(float(row[name]))
            a = [split[g] for g in sorted(split)]
            raw.append(
                stats.kruskal(*a).pvalue if nonparametric and len(a) > 2
                else stats.mannwhitneyu(*a, method="asymptotic").pvalue if nonparametric
                else stats.f_oneway(*a).pvalue if len(a) > 2
                else stats.ttest_ind(*a, equal_var=False).pvalue)
        r = _compare(cars, by=by, nonparametric=nonparametric)
        assert _tests(r, "p") == [round(p, 6) for p in raw]
        assert _tests(r, "p_adjusted") == [round(p, 6) for p in multipletests(raw, method="holm")[1]]
        assert _tests(r, "p_adjusted") != _tests(r, "p")

    def test_the_unrounded_p_is_what_is_corrected(self, cars):
        r = _compare(cars)
        assert _tests(r, "p")[2] == 6e-06
        assert _tests(r, "p_adjusted")[2] == 2.5e-05      # 4 x 6.272e-06; 4 x 6e-06 is 2.4e-05

    @pytest.mark.parametrize("make,reason", [
        (_alike, NO_VARIANCE), (_category, NOT_NUMERIC), (_from_another_dataset, EMPTY_GROUP)])
    def test_a_variable_that_was_not_tested_is_not_counted(self, cars, make, reason):
        alone = _compare(cars)
        r = _compare(cars, cols=[*COLS, make(cars)])
        assert r["rows"][4]["test"] is None and r["rows"][4]["test_omitted_reason"] == reason
        assert r["family_size"] == 4
        assert _tests(r, "p_adjusted")[:4] == _tests(alone, "p_adjusted")

    def test_one_variable_is_a_single_test(self, cars):
        r = _compare(cars, cols=[rt.MPG])
        assert r["family_size"] == 1
        assert _tests(r, "p_adjusted") == _tests(r, "p")

    def test_tukeys_pairs_are_not_in_the_family(self, cars):
        holm = _compare(cars, by=rt.CYL)
        none = _compare(cars, by=rt.CYL, correction="none")
        assert holm["family_size"] == 4
        assert _tests(holm, "post_hoc") == _tests(none, "post_hoc")

    @pytest.mark.parametrize("word", ["bonferroni", "bh", "discrete_holm", ""])
    def test_a_correction_this_page_does_not_have_is_refused(self, cars, word):
        with pytest.raises(ValueError, match="cannot be corrected"):
            _compare(cars, correction=word)

    @pytest.mark.parametrize("config,want", [
        ({}, "holm"), ({"correction": "none"}, "none"), ({"correction": "holm"}, "holm"),
        # The correlation view's old tick box, leaked onto a comparison (#1315).
        ({"bonferroni": True}, "holm"), ({"correction": "bonferroni"}, "holm"),
        ({"correction": "a later word"}, "holm"), ({"correction": ["none"]}, "holm")])
    def test_what_a_saved_comparison_means(self, config, want):
        assert mt.saved_comparison_correction(config) == want


class TestTheRoute:
    def _post(self, db, **body):
        return GroupComparisonResponse(**asyncio.run(group_comparison(
            rt.PID, GroupComparisonRequest(grouping_column_id=rt.AM, **body), db.info["user"], db)))

    def test_it_states_the_correction_and_the_count(self, cars):
        r = self._post(cars, column_ids=COLS)
        assert (r.correction, r.family_size) == ("holm", 4)
        assert (r.rows[0].test.p, r.rows[0].test.p_adjusted) == (.001374, .002747)

    def test_an_empty_answer_states_it_too(self, cars):
        r = self._post(cars, column_ids=[_category(cars)], correction="none")
        assert (r.correction, r.family_size, r.rows) == ("none", 0, [])

    def test_an_answer_withheld_while_blind_states_it_too(self, cars, monkeypatch):
        from app.routers import comparisons as router

        class Hidden:
            def split_columns(self, ids):
                return [], len(ids)

            def split_domains(self, db, ids):
                return [], len(ids)

            def column(self, cid):
                return False

        monkeypatch.setattr(router, "rating_withholding", lambda *a: Hidden())
        r = self._post(cars, column_ids=COLS, correction="none")
        assert (r.unavailable_reason, r.correction, r.family_size) == ("rating_withheld_blind", "none", 0)

    @pytest.mark.parametrize("word", ["bonferroni", "bh", "", "holm "])
    def test_an_unknown_correction_is_a_422_not_a_500(self, word):
        with pytest.raises(ValidationError):
            GroupComparisonRequest(grouping_column_id=1, correction=word)
        import typing
        hint = typing.get_type_hints(group_comparison_csv, include_extras=True)["correction"]
        pattern = next(m.pattern for m in hint.__metadata__[0].metadata if hasattr(m, "pattern"))
        assert not re.match(pattern, word)
        assert all(re.match(pattern, c) for c in mt.COMPARISON_CORRECTIONS)


# ── The CSV ──────────────────────────────────────────────────────────────────


def _csv(db, *, cols=COLS, by=rt.AM, nonparametric=False, correction="holm"):
    async def go():
        r = await group_comparison_csv(
            rt.PID, column_ids=",".join(map(str, cols)), domain_ids=None, grouping_column_id=by,
            grouping_column_id_2=None, test_type="auto", exclude_groups=None,
            nonparametric=nonparametric, correction=correction, user=db.info["user"], db=db)
        return "".join([c if isinstance(c, str) else c.decode() async for c in r.body_iterator])
    return list(csv.reader(io.StringIO(asyncio.run(go()))))


def _table(rows):
    """``(the lines above the table, its heading, {variable: its row as a dict})``"""
    h = next(i for i, r in enumerate(rows) if r and r[0] == "Variable")
    return rows[:h], rows[h], {r[0]: dict(zip(rows[h], r)) for r in rows[h + 1:]}


class TestTheCsv:
    def test_both_p_values_and_sig_reads_the_adjusted_one(self, cars):
        # hp by am: .0457 on its own, .0914 for three variables.
        above, head, rows = _table(_csv(cars, cols=[rt.MPG, rt.HP, rt.Q1], nonparametric=True))
        assert head[head.index("p") + 1] == "p (adjusted, Holm)"
        assert (rows["hp"]["p"], rows["hp"]["p (adjusted, Holm)"], rows["hp"]["Sig"]) == (".046", ".091", "")
        assert rows["mpg"]["Sig"] == "**"
        assert ["p values are adjusted across the 3 variables tested (Holm), "
                "and Sig reads the adjusted p."] in above

    def test_no_correction_says_so_and_has_one_p(self, cars):
        above, head, rows = _table(_csv(cars, cols=[rt.MPG, rt.HP, rt.Q1], nonparametric=True, correction="none"))
        assert not any("adjusted" in h for h in head)
        assert rows["hp"]["Sig"] == "*"
        assert ["p values are not corrected for the 3 variables tested."] in above

    def test_the_interval_of_d_is_said_to_be_the_variables_own(self, cars):
        above, head, _ = _table(_csv(cars))
        assert "d_CI_lower" in head
        assert above[-1] == ["p values are adjusted across the 4 variables tested (Holm), and Sig "
                             "reads the adjusted p. The interval of d is not adjusted."]

    def test_one_variable_has_nothing_to_say_about_a_set(self, cars):
        above, head, _ = _table(_csv(cars, cols=[rt.MPG]))
        assert len(above) == 1 and above[0][0].startswith("Significance:")
        assert not any("adjusted" in h for h in head)

    def test_a_row_with_no_test_is_blank_and_not_counted(self, cars):
        above, _, rows = _table(_csv(cars, cols=[*COLS, _alike(cars)]))
        row = rows[f"v{NEW}"]
        assert (row["p"], row["p (adjusted, Holm)"], row["Sig"]) == ("", "", "")
        assert "across the 4 variables tested" in above[-1][0]

    def test_one_tested_row_of_two_says_there_is_nothing_to_correct(self, cars):
        above, head, _ = _table(_csv(cars, cols=[rt.MPG, _alike(cars)]))
        assert above[-1] == ["1 variable was tested, so there is nothing to correct for."]
        assert not any("adjusted" in h for h in head)

    def test_tukeys_rows_say_whose_p_is_adjusted(self, cars):
        rows = _csv(cars, by=rt.CYL, cols=[rt.MPG, rt.Q1])
        titles = [r[0] for r in rows if r and r[0].startswith("Post-hoc")]
        assert titles == ["Post-hoc (tukey_hsd): p adjusted for this variable's pairs only"] * 2


# ── The R script ─────────────────────────────────────────────────────────────


def _script(db, tmp_path, config, *, saved_tests=False):
    """The exported script for ONE saved comparison, run in R: its text, what it printed and
    its table of tests."""
    for m in db.query(Material).all():
        if m.id != 9401:
            db.delete(m)
    m = db.get(Material, 9401)
    m.source_tab, m.material_type = "comparisons", "comparison_table"
    m.config = json.dumps({"column_ids": COLS, "compare_by": rt.AM, **config})
    if not saved_tests:
        for t in db.query(StatisticalTest).all():
            db.delete(t)
    db.flush()
    raw = asyncio.run(rt._export_zip_bytes(rt.PID, db.info["user"], db))
    with zipfile.ZipFile(io.BytesIO(raw)) as z:
        z.extractall(tmp_path)
        name = next(n for n in z.namelist() if n.endswith(".R"))
    (tmp_path / "run.R").write_text(
        f'source("{name}")\n'
        'if (exists("cmp_tests")) write.csv(cmp_tests, "tests.csv", row.names = FALSE, na = "")\n'
        'cat("RAN TO THE END\\n")\n', encoding="utf-8")
    done = subprocess.run([r_support.RSCRIPT, "run.R"], cwd=tmp_path, capture_output=True,
                          text=True, timeout=300)
    assert "RAN TO THE END" in done.stdout, done.stdout[-1500:] + done.stderr[-1500:]
    rows = []
    if (tmp_path / "tests.csv").exists():
        with open(tmp_path / "tests.csv", newline="") as f:
            rows = list(csv.DictReader(f))
    return (tmp_path / name).read_text(encoding="utf-8"), done.stdout, rows


def _agrees(rows, result):
    """Row by row, both p-values; a test the app refused is one R did not run either."""
    assert len(rows) == len(result["rows"])
    for r, ours in zip(rows, result["rows"]):
        test = ours["test"]
        if test is None:
            assert (r["p"], r["p_adjusted"]) == ("", ""), (r, ours["test_omitted_reason"])
        else:
            assert float(r["p"]) == pytest.approx(test["p"], abs=5.1e-7), r
            assert float(r["p_adjusted"]) == pytest.approx(test["p_adjusted"], abs=5.1e-7), r


@pytest.mark.skipif(not r_support.HAS_R, reason=r_support.SKIP_REASON_R)
class TestACommaInAGroupsName:
    """#2023 — asked over HTTP, as the page asks: one parameter per group. Joined text split
    "Lee, A" in two, so the file kept the group and its first line said it was left out."""

    def _get(self, db, *groups):
        import httpx

        from app.auth import get_current_user
        from app.database import get_db
        from app.main import app
        site = _add(db, "nominal", lambda k: (["Lee, A", "Moss", "Okoro"][k % 3], None))

        # `async`, so the request stays on this thread: the in-memory database lives on it.
        async def the_db():
            return db

        async def the_user():
            return db.info["user"]

        async def ask():
            async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://localhost") as c:
                return await c.get(
                    f"/api/projects/{rt.PID}/metrics/group-comparison/csv",
                    params={"column_ids": f"{rt.MPG},{rt.WT}", "grouping_column_id": site, "exclude_groups": list(groups)})

        app.dependency_overrides.update({get_db: the_db, get_current_user: the_user})
        try:
            r = asyncio.run(ask())
        finally:
            app.dependency_overrides.clear()
        assert r.status_code == 200, r.text
        return site, _table(list(csv.reader(io.StringIO(r.text))))

    def test_the_file_is_the_screens(self, cars):
        site, (above, head, rows) = self._get(cars, "Lee, A")
        screen = _compare(cars, cols=[rt.MPG, rt.WT], by=site, exclude=["Lee, A"])
        assert screen["groups"] == ["Moss", "Okoro"]
        assert above[0] == ["Scope: groups excluded: Lee, A"]
        assert not any(h.startswith("Lee") for h in head)
        assert "Delta" in head and float(rows["mpg"]["df"]) == pytest.approx(screen["rows"][0]["test"]["df"], abs=.05)

    def test_several_names(self, cars):
        """#2197: with commas between them too, "Lee, A" read as two groups."""
        _, (above, head, _rows) = self._get(cars, "Lee, A", "Moss")
        assert above[0] == ["Scope: groups excluded: Lee, A; Moss"]
        assert not any(h.startswith(("Lee", "Moss")) for h in head)


class TestCrossLanguageContract:
    def _ts(self):
        return (Path(__file__).resolve().parents[2] / "frontend/src/lib/list-correction.ts").read_text(encoding="utf-8")

    def test_the_page_offers_what_the_request_takes(self):
        listed = re.search(r"export const COMPARISON_CORRECTIONS = \[([^\]]+)\] as const", self._ts()).group(1)
        names = {n.strip() for n in listed.split(",") if n.strip()}
        assert names == {f"CORRECTION_{c.upper()}" for c in mt.COMPARISON_CORRECTIONS} == {"CORRECTION_HOLM", "CORRECTION_NONE"}

    def test_the_payload_has_one_statement_about_its_list(self, cars):
        """The old *"Consider Bonferroni"* fields went with their one reader."""
        assert not [k for k in GroupComparisonResponse.model_fields if "bonferroni" in k]
        assert not [k for k in _compare(cars) if "bonferroni" in k]


class TestTheScript:
    @pytest.mark.parametrize("correction,words", [("holm", "Holm"), ("none", "no correction")])
    @pytest.mark.parametrize("groups", [2, 3])
    @pytest.mark.parametrize("nonparametric", [False, True])
    def test_both_p_values_are_the_apps(self, cars, tmp_path, groups, nonparametric, correction, words):
        by = rt.AM if groups == 2 else _thirds(cars)
        expected = _compare(cars, by=by, nonparametric=nonparametric, correction=correction)
        assert (_tests(expected, "p") != _tests(expected, "p_adjusted")) is (correction == "holm")
        _, out, rows = _script(cars, tmp_path, {
            "compare_by": by, "nonparametric": nonparametric,
            **({"correction": "none"} if correction == "none" else {})})
        _agrees(rows, expected)
        assert f"p_adjusted: {words}, over the 4 variables tested." in out

    @pytest.mark.parametrize("by,nonparametric", [(rt.AM, False), (rt.CYL, False), (rt.AM, True), (rt.CYL, True)])
    @pytest.mark.parametrize("make", [_alike, _category, _unanswered_category, _numbers_as_text,
                                      _from_another_dataset])
    def test_a_variable_the_app_does_not_test_is_not_tested_or_counted(
            self, cars, tmp_path, make, by, nonparametric):
        cols = [rt.MPG, make(cars), rt.HP]
        expected = _compare(cars, cols=cols, by=by, nonparametric=nonparametric)
        assert expected["rows"][1]["test"] is None and expected["family_size"] == 2
        _, out, rows = _script(cars, tmp_path, {
            "column_ids": cols, "compare_by": by, "nonparametric": nonparametric})
        _agrees(rows, expected)
        assert re.search(rf"^Not tested: \S*v{NEW}\s*$", out, re.M)
        assert "over the 2 variables tested." in out

    @pytest.mark.parametrize("nonparametric", [False, True])
    @pytest.mark.parametrize("by", [rt.AM, rt.CYL])
    def test_the_grouping_variable_measured_by_itself(self, cars, tmp_path, by, nonparametric):
        """*Select all* beside an imported category with codes: it forms the groups, so it is not
        compared, nor counted. A rank test called it p = .00002 until row 62's session 3b."""
        cols = [rt.MPG, by, rt.HP]
        expected = _compare(cars, cols=cols, by=by, nonparametric=nonparametric)
        assert expected["rows"][1]["test_omitted_reason"] == FORMS_THE_GROUPS
        assert expected["family_size"] == 2
        text, _, rows = _script(cars, tmp_path, {
            "column_ids": cols, "compare_by": by, "nonparametric": nonparametric})
        _agrees(rows, expected)
        assert "it forms the groups, so it is not compared across them (as in Mixed Measures)." in text

    @pytest.mark.parametrize("by", [rt.AM, rt.CYL])
    def test_another_variable_that_varies_in_no_group(self, cars, tmp_path, by):
        cols = [rt.MPG, _twin(cars, by), rt.HP]
        expected = _compare(cars, cols=cols, by=by)
        assert expected["rows"][1]["test"] is None
        _, out, rows = _script(cars, tmp_path, {"column_ids": cols, "compare_by": by})
        _agrees(rows, expected)
        assert "Not computed: no group's values vary, as in Mixed Measures." in out

    @pytest.mark.parametrize("by", [rt.AM, rt.CYL])
    def test_a_rank_test_of_groups_each_alike_but_different_does_run(self, cars, tmp_path, by):
        """Ranks need the values to differ, not to differ inside a group."""
        cols = [rt.MPG, _twin(cars, by), rt.HP]
        expected = _compare(cars, cols=cols, by=by, nonparametric=True)
        assert expected["family_size"] == 3
        _agrees(_script(cars, tmp_path, {"column_ids": cols, "compare_by": by,
                                         "nonparametric": True})[2], expected)

    def test_a_variable_that_varies_in_one_group_is_tested(self, cars, tmp_path):
        am = [r["am"] for r in rt.MTCARS]
        cols = [rt.MPG, _add(cars, "numeric", lambda k: ("3", 3.0) if am[k] else (str(k), float(k)))]
        expected = _compare(cars, cols=cols)
        assert expected["family_size"] == 2
        _agrees(_script(cars, tmp_path, {"column_ids": cols})[2], expected)

    def test_a_category_WITH_numbers_is_compared(self, cars, tmp_path):
        """An imported category with codes: the app compares it, so the question is asked of
        the values and never of the type."""
        cols = [rt.MPG, _add(cars, "nominal", lambda k: [("North", 1.0), ("South", 5.0), ("Other", None)][k % 3],
                             scale_labels=json.dumps(["North", "South"]), scale_values=json.dumps([1, 5]))]
        expected = _compare(cars, cols=cols)
        assert expected["family_size"] == 2
        _agrees(_script(cars, tmp_path, {"column_ids": cols})[2], expected)

    @pytest.mark.parametrize("nonparametric", [False, True])
    def test_the_groups_are_those_of_the_records_compared(self, cars, tmp_path, nonparametric):
        """A question asked of two of the three groups: the app has two groups, so a t-test."""
        col = _add(cars, "numeric", lambda k: None if _cyl(k) == "8" else
                   (str(k % 7), float(k % 7 + (2 if _cyl(k) == "4" else 0))))
        expected = _compare(cars, cols=[col], by=rt.CYL, nonparametric=nonparametric)
        assert len(expected["groups"]) == 2
        # The test of three groups gives another p here, or this fixture shows nothing.
        from app.services.comparisons import _run_test
        grouped = {"4": [], "6": []}
        for v in cars.query(DatasetValue).filter(DatasetValue.column_id == col):
            grouped[_cyl(v.row_id - 90000)].append(v.value_numeric)
        other, _ = _run_test(grouped, ["4", "6"], "kruskal_wallis" if nonparametric else "one_way_anova",
                             False, nonparametric=nonparametric)
        assert abs(other["p"] - _tests(expected, "p")[0]) > 1e-5
        _agrees(_script(cars, tmp_path, {"column_ids": [col], "compare_by": rt.CYL,
                                         "nonparametric": nonparametric})[2], expected)

    @pytest.mark.parametrize("nonparametric", [False, True])
    def test_two_grouping_variables_make_one_group_per_pair(self, cars, tmp_path, nonparametric):
        """#1191, with a second answer missing, two excluded pairs (one named for the missing
        answer, so the script must name it as the app does) and labels that need escaping."""
        site = _add(cars, "nominal", lambda k: None if k % 5 == 0 else
                    (['North "x"', "South\\y", "É · b"][k % 3], None))
        exclude = ["1 · South\\y", "1 · (Missing)"]
        expected = _compare(cars, by2=site, nonparametric=nonparametric, exclude=exclude)
        assert "0 · (Missing)" in expected["groups"] and len(expected["groups"]) == 6
        single = _compare(cars, nonparametric=nonparametric)
        assert abs(_tests(single, "p")[0] - _tests(expected, "p")[0]) > 1e-3
        text, _, rows = _script(cars, tmp_path, {
            "compare_by_2": site, "nonparametric": nonparametric, "exclude_groups": exclude})
        _agrees(rows, expected)
        assert f"by am and v{site}" in text

    def test_two_grouping_variables_excluded_down_to_a_t_test(self, cars, tmp_path):
        exclude = ["0 · 4", "0 · 6", "1 · 6", "1 · 8"]
        expected = _compare(cars, by2=rt.CYL, exclude=exclude)
        assert {t["test_type"] for t in (r["test"] for r in expected["rows"])} == {"independent_t_test"}
        _agrees(_script(cars, tmp_path, {"compare_by_2": rt.CYL, "exclude_groups": exclude})[2], expected)

    def test_a_chosen_t_test_over_crossed_groups_is_refused_by_both(self, cars, tmp_path):
        expected = _compare(cars, by2=rt.CYL, test_type="t_test")
        assert {r["test_omitted_reason"] for r in expected["rows"]} == {MORE_THAN_TWO_GROUPS}
        _, out, rows = _script(cars, tmp_path, {"compare_by_2": rt.CYL, "test_type": "t_test"})
        _agrees(rows, expected)
        assert "Not tested: mpg, hp, wt, disp" in out
        assert "p_adjusted:" not in out

    def test_a_second_variable_that_is_gone_skips_the_comparison(self, cars, tmp_path):
        text, _, rows = _script(cars, tmp_path, {"compare_by_2": 987654})
        assert "# Skipped comparison: second grouping column 987654 not found" in text
        assert rows == []

    def test_rounding_noise_does_not_halt_it(self, cars, tmp_path):
        """`t.test` also refuses values alike but for the last binary digit. The app does not."""
        cols = [rt.MPG, _add(cars, "numeric", lambda k: ("0.3", 0.3 if k % 2 else 0.1 + 0.2)), rt.HP]
        _, out, rows = _script(cars, tmp_path, {"column_ids": cols})
        assert "Not computed: data are essentially constant" in out
        assert rows[2]["p"] != ""

    def test_a_saved_test_whose_answers_all_became_alike_does_not_halt_it(self, cars, tmp_path):
        """A saved test keeps its result when its data changes (#1540), so the script meets it."""
        for v in cars.query(DatasetValue).filter(DatasetValue.column_id == rt.MPG):
            v.value_numeric, v.value_text = 3.0, "3"
        cars.flush()
        _, out, _ = _script(cars, tmp_path, {"column_ids": [rt.HP]}, saved_tests=True)
        assert out.count("Not computed: no group's values vary, as in Mixed Measures.") == 2


def test_the_scripts_groups_are_the_comparisons(cars):
    """`compared_groups`, the one question the exporter asks, over every shape of grouping."""
    narrow = _add(cars, "numeric", lambda k: None if _cyl(k) == "8" else ("1", float(k)))
    for cols in (COLS, [narrow], [narrow, rt.MPG]):
        for by, by2, exclude in ((rt.AM, None, None), (rt.CYL, None, ["4"]), (rt.AM, rt.CYL, ["0 · 4"])):
            assert compared_groups(cars, rt.PID, cols, [], by, by2, exclude).groups == \
                _compare(cars, cols=cols, by=by, by2=by2, exclude=exclude)["groups"]
    assert compared_groups(cars, rt.PID, [rt.IDC], [], rt.AM, None, None).groups == []
    # A variable of another project is not read (#390).
    assert compared_groups(cars, rt.PID + 1, COLS, [], rt.AM, None, None).groups == []
