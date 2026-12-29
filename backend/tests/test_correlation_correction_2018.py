"""#2018 and #1859's correlations (session B of the many-tests build, 2026-12-16).

A correlation matrix runs one test per pair, so it is a SET of tests and is corrected the
way R corrects a set: Holm by default (D413), over every pair that could be tested (D415 and
rule 5), with the uncorrected p kept beside it. The same two numbers must come out of the
app, its CSV and the R script, whatever else the project holds.

Four ways round the plan were run before it was built, and each has a class here: a pair that
shares fewer than three records HALTED the script; Spearman without ties is an EXACT test in R
and an approximation in the app; one pair that could not be computed made the whole CSV a 500;
and Bonferroni multiplied by pairs that were never tested.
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
from fastapi import HTTPException

from app.models.dataset import DatasetColumn, DatasetValue
from app.models.materials import Material
from app.models.statistical_test import StatisticalTest
from app.routers.correlations import correlation_matrix, correlation_matrix_csv
from app.schemas.correlation import CorrelationMatrixRequest, CorrelationMatrixResponse
from app.services import correlations as svc
from app.services import multiplicity as mt
from app.services.correlations import compute_correlation_matrix
from tests import r_support
from tests import test_export_r_roundtrip as rt

#: raw, Holm and Bonferroni all differ on mpg x am here: .000285, .000855, .00285.
COLS = [rt.MPG, rt.HP, rt.WT, rt.DISP, rt.AM]
NAMES = ["mpg", "hp", "wt", "disp", "am"]
FRONTEND = Path(__file__).resolve().parents[2] / "frontend" / "src"


def _matrix(db, *, cols=COLS, kind="pearson", correction=mt.CORRECTION_HOLM):
    return compute_correlation_matrix(db, rt.PID, cols, [], kind, correction)


def _pairs(result, key):
    m = result["matrix"]
    return {(i, j): m[i][j][key] for i in range(len(m)) for j in range(i)}


def _blank(db, column_id, keep, *, skip=0):
    """Leave `column_id` a value on `keep` records only, the first ones after `skip`."""
    vals = (db.query(DatasetValue).filter(DatasetValue.column_id == column_id)
            .order_by(DatasetValue.row_id).all())
    for v in vals[:skip] + vals[skip + keep:]:
        v.value_numeric = None
        v.value_text = None
    db.flush()


def _constant(db, column_id):
    for v in db.query(DatasetValue).filter(DatasetValue.column_id == column_id):
        v.value_numeric, v.value_text = 3.0, "3"
    db.flush()


@pytest.fixture
def cars(db_session):
    db_session.info["user"] = rt._seed(db_session)
    return db_session


# ── The service ──────────────────────────────────────────────────────────────


class TestTheFamily:
    def test_the_fixture_tells_the_three_corrections_apart(self, cars):
        got = {c: _pairs(_matrix(cars, correction=c), "p_adjusted")[(4, 0)]
               for c in mt.LIST_CORRECTIONS}
        assert got == {"none": pytest.approx(.000285, abs=1e-6),
                       "holm": pytest.approx(.000855, abs=1e-6),
                       "bonferroni": pytest.approx(.00285, abs=1e-6)}

    def test_holm_is_what_nobody_asked_for(self, cars):
        r = compute_correlation_matrix(cars, rt.PID, COLS, [], "pearson")
        assert r["correction"] == mt.CORRECTION_HOLM == mt.DEFAULT_LIST_CORRECTION
        assert _pairs(r, "p_adjusted") == _pairs(_matrix(cars), "p_adjusted")

    @pytest.mark.parametrize("correction", mt.LIST_CORRECTIONS)
    def test_the_p_as_tested_never_moves(self, cars, correction):
        raw = _pairs(_matrix(cars, correction="none"), "p")
        assert _pairs(_matrix(cars, correction=correction), "p") == raw
        assert raw[(4, 0)] == pytest.approx(.000285, abs=1e-6)

    def test_statsmodels_agrees(self, cars):
        from scipy.stats import pearsonr
        from statsmodels.stats.multitest import multipletests

        import app.services.correlations as c
        values, _ = c._load_column_vectors(cars, COLS, rt.PID)
        keys, raw = [], []
        for i in range(len(COLS)):
            for j in range(i):
                a, b = values[COLS[i]], values[COLS[j]]
                shared = sorted(set(a) & set(b))
                keys.append((i, j))
                raw.append(pearsonr([a[k] for k in shared], [b[k] for k in shared]).pvalue)
        for ours, theirs in (("holm", "holm"), ("bonferroni", "bonferroni")):
            want = dict(zip(keys, multipletests(raw, method=theirs)[1]))
            got = _pairs(_matrix(cars, correction=ours), "p_adjusted")
            for k in keys:
                assert got[k] == pytest.approx(want[k], abs=1e-6), (ours, k)

    def test_the_unrounded_p_is_what_is_corrected(self, cars):
        """hp x disp is 7.14e-08, which six decimals make 0.0: × 10 of THAT is 0, and of the
        p itself .0000007, sent as .000001."""
        raw = _pairs(_matrix(cars, correction="none"), "p")[(3, 1)]
        assert (raw, _pairs(_matrix(cars, correction="bonferroni"), "p_adjusted")[(3, 1)]) == (0.0, 1e-06)

    @pytest.mark.parametrize("spoil,reason", [(lambda db: _blank(db, rt.WT, 2), "insufficient_n"),
                                              (lambda db: _constant(db, rt.WT), "no_variance")])
    @pytest.mark.parametrize("correction", ["holm", "bonferroni"])
    def test_a_pair_that_was_not_tested_is_not_counted(self, cars, spoil, reason, correction):
        spoil(cars)
        r = _matrix(cars, correction=correction)
        assert r["family_size"] == 6  # of 10 pairs; four of them hold wt
        assert r["matrix"][2][0]["undefined_reason"] == reason
        assert r["matrix"][2][0]["p_adjusted"] is None
        raw = _pairs(_matrix(cars, correction="none"), "p")
        if correction == "bonferroni":  # it multiplied by 10 until this
            assert r["matrix"][4][0]["p_adjusted"] == pytest.approx(raw[(4, 0)] * 6, abs=4e-6)

    def test_one_pair_is_a_single_test(self, cars):
        r = _matrix(cars, cols=[rt.HP, rt.AM])
        assert r["family_size"] == 1
        assert r["matrix"][1][0]["p_adjusted"] == r["matrix"][1][0]["p"]

    def test_the_diagonal_is_not_a_test(self, cars):
        assert all(_matrix(cars)["matrix"][i][i]["p_adjusted"] is None for i in range(5))

    def test_a_correction_nobody_offers_is_refused(self, cars):
        with pytest.raises(ValueError):
            _matrix(cars, correction="bh")
        with pytest.raises(ValueError):  # needs each test's attainable p-values
            _matrix(cars, correction="discrete_holm")


class TestTheRoute:
    def _post(self, db, **body):
        return CorrelationMatrixResponse(**asyncio.run(correlation_matrix(
            rt.PID, CorrelationMatrixRequest(column_ids=COLS, **body), db.info["user"], db)))

    def test_it_states_the_correction_and_the_count(self, cars):
        r = self._post(cars)
        assert (r.correction, r.family_size) == ("holm", 10)
        assert r.matrix[4][0].p == pytest.approx(.000285, abs=1e-6)
        assert r.matrix[4][0].p_adjusted == pytest.approx(.000855, abs=1e-6)

    def test_an_empty_answer_states_it_too(self, cars):
        r = CorrelationMatrixResponse(**asyncio.run(correlation_matrix(
            rt.PID, CorrelationMatrixRequest(column_ids=[rt.MPG], correction="none"),
            cars.info["user"], cars)))
        assert (r.correction, r.family_size, r.labels) == ("none", 0, [])

    def test_an_unknown_correction_is_a_422_not_a_500(self):
        from pydantic import ValidationError
        with pytest.raises(ValidationError):
            CorrelationMatrixRequest(column_ids=COLS, correction="bh")
        with pytest.raises(ValidationError):
            CorrelationMatrixRequest(column_ids=COLS, correction="")

    def test_the_csv_route_checks_it_as_well(self):
        import inspect
        param = inspect.signature(correlation_matrix_csv).parameters["correction"].default
        assert param.default == mt.DEFAULT_LIST_CORRECTION
        pattern = next(m.pattern for m in param.metadata if hasattr(m, "pattern"))
        assert all(re.match(pattern, c) for c in mt.LIST_CORRECTIONS)
        assert not any(re.match(pattern, c) for c in ("bh", "discrete_holm", "", "holm "))


# ── The CSV ──────────────────────────────────────────────────────────────────


def _csv(db, correction="holm", cols=COLS, kind="pearson"):
    async def go():
        r = await correlation_matrix_csv(
            rt.PID, column_ids=",".join(map(str, cols)), domain_ids=None, correlation_type=kind,
            correction=correction, user=db.info["user"], db=db)
        return "".join([c if isinstance(c, str) else c.decode() async for c in r.body_iterator])
    return list(csv.reader(io.StringIO(asyncio.run(go()))))


def _section(rows, title):
    i = next(n for n, r in enumerate(rows) if r and r[0] == title)
    out = []
    for r in rows[i + 1:]:
        if not r:
            break
        out.append(r)
    return out


class TestTheCsv:
    def test_each_p_has_its_own_section_and_the_method_is_named(self, cars):
        rows = _csv(cars)
        assert rows[0] == ["Correlation Matrix (Pearson)"]
        assert rows[1] == ["p values are adjusted across the 10 pairs tested (Holm); the table "
                           "below shows r and the adjusted p."]
        raw, adj = _section(rows, "p values (not adjusted)"), _section(rows, "adjusted p values (Holm)")
        assert raw[0] == adj[0] == ["", *NAMES]
        assert (raw[5][2], adj[5][2]) == (".180", ".180")       # am x hp, the largest
        assert (raw[3][2], adj[3][2]) == ("<.001", "<.001")
        assert rows[3][0] == "mpg" and rows[7][1] == ".60 (<.001)"

    def test_the_first_table_shows_the_adjusted_p(self, cars):
        rows = _csv(cars, "bonferroni")
        assert "(Bonferroni)" in rows[1][0]
        assert rows[7][1] == ".60 (.003)"                       # .000285 as tested
        assert _section(rows, "p values (not adjusted)")[5][1] == "<.001"
        assert _section(rows, "adjusted p values (Bonferroni)")[5][1] == ".003"

    def test_no_correction_says_so_and_has_one_p_section(self, cars):
        rows = _csv(cars, "none")
        assert rows[1] == ["p values are not corrected for the 10 pairs tested."]
        assert _section(rows, "p values (not adjusted)")[5][2] == ".180"
        assert not any(r and r[0].startswith("adjusted p") for r in rows)

    def test_a_single_pair_claims_no_correction(self, cars):
        rows = _csv(cars, cols=[rt.HP, rt.AM])
        assert rows[1] == ["1 pair was tested, so there is nothing to correct for."]
        assert not any(r and r[0].startswith("adjusted p") for r in rows)

    @pytest.mark.parametrize("spoil,n,why", [
        (lambda db: _blank(db, rt.WT, 2), "2", svc.UNDEFINED_PAIR_CSV_TEXT["insufficient_n"]),
        (lambda db: _constant(db, rt.WT), "32", svc.UNDEFINED_PAIR_CSV_TEXT["no_variance"])])
    def test_a_pair_that_cannot_be_computed_is_blank_with_its_reason(self, cars, spoil, n, why):
        """It was a 500: `_fmt_r(None)`, since #689 made the cell None (2026-08-10)."""
        spoil(cars)
        rows = _csv(cars)
        assert "across the 6 pairs tested" in rows[1][0]
        for title in ("r values", "p values (not adjusted)", "adjusted p values (Holm)"):
            assert _section(rows, title)[3][1:3] == ["", ""], title
        assert rows[5][1:3] == ["", ""]                         # never "( )" or "None"
        left_out = _section(rows, "Not computed")
        assert left_out[0] == ["variable", "with", "n", "why"]
        assert [r[:2] for r in left_out[1:]] == [["wt", "mpg"], ["wt", "hp"], ["disp", "wt"], ["am", "wt"]]
        assert {tuple(r[2:]) for r in left_out[1:]} == {(n, why)}

    def test_every_pair_computed_adds_no_section(self, cars):
        assert not any(r == ["Not computed"] for r in _csv(cars))

    def test_every_reason_a_cell_can_carry_has_words(self):
        src = Path(svc.__file__).read_text()
        body = src[src.index("def compute_correlation_matrix"):src.index("def compute_scatter_data")]
        from app.services import undefined_stats as u
        used = {getattr(u, name) for name in re.findall(r"\b([A-Z_]{6,})\b", body)
                if getattr(u, name, None) in u.UNDEFINED_REASONS}
        assert len(used) == 3
        assert used == set(svc.UNDEFINED_PAIR_CSV_TEXT)

    def test_one_variable_is_still_refused(self, cars):
        with pytest.raises(HTTPException) as e:
            _csv(cars, cols=[rt.HP])
        assert e.value.status_code == 400


# ── The R script ─────────────────────────────────────────────────────────────


def _script(db, tmp_path, config, *, reliability):
    """The exported script for ONE saved correlation matrix, cut after it, and R's own numbers."""
    for m in db.query(Material).all():
        if m.id != 9401:
            db.delete(m)
    db.get(Material, 9401).config = json.dumps({"column_ids": COLS, **config})
    for t in db.query(StatisticalTest).all():
        if not reliability or t.test_type != "cronbachs_alpha":
            db.delete(t)
    db.flush()
    raw = asyncio.run(rt._export_zip_bytes(rt.PID, db.info["user"], db))
    with zipfile.ZipFile(io.BytesIO(raw)) as z:
        z.extractall(tmp_path)
        name = next(n for n in z.namelist() if n.endswith(".R"))
    text = (tmp_path / name).read_text(encoding="utf-8")
    (tmp_path / "run.R").write_text(
        f'source("{name}")\n'
        'write.csv(cor_tests, "tests.csv", row.names = FALSE, na = "")\n'
        'cat("RAN TO THE END\\n")\n', encoding="utf-8")
    done = subprocess.run([r_support.RSCRIPT, "run.R"], cwd=tmp_path, capture_output=True,
                          text=True, timeout=300)
    assert "RAN TO THE END" in done.stdout, done.stdout[-1500:] + done.stderr[-1500:]
    with open(tmp_path / "tests.csv", newline="") as f:
        rows = {(r["variable"], r["with"]): r for r in csv.DictReader(f)}
    return text, done.stdout, rows


def _agrees(rows, result):
    """Every pair, both p-values, r and n: the script's numbers are the app's."""
    m = result["matrix"]
    assert len(rows) == 10
    for i in range(5):
        for j in range(i):
            cell, r = m[i][j], rows[(NAMES[j], NAMES[i])]
            assert int(r["n"]) == cell["n"]
            for ours, theirs, tol in (("r", "r", 5.1e-5), ("p", "p", 5.1e-7),
                                      ("p_adjusted", "p_adjusted", 5.1e-7)):
                if cell[ours] is None:
                    assert r[theirs] == "", (NAMES[j], NAMES[i], theirs, r)
                else:
                    assert float(r[theirs]) == pytest.approx(cell[ours], abs=tol), (NAMES[j], NAMES[i], ours)


@pytest.mark.skipif(not r_support.HAS_R, reason=r_support.SKIP_REASON_R)
class TestTheScript:
    @pytest.mark.parametrize("reliability", [False, True])
    @pytest.mark.parametrize("config,correction", [
        ({}, "holm"), ({"bonferroni": True}, "bonferroni"), ({"correction": "none"}, "none")])
    def test_both_p_values_are_the_apps_whatever_else_is_saved(
            self, cars, tmp_path, config, correction, reliability):
        expected = _matrix(cars, correction=correction)
        text, _out, rows = _script(cars, tmp_path, config, reliability=reliability)
        _agrees(rows, expected)
        assert "corr.test" not in text
        assert ('"psych"' in text) is reliability

    def test_the_script_names_the_method_and_the_count(self, cars, tmp_path):
        _text, out, _rows = _script(cars, tmp_path, {}, reliability=False)
        assert "p_adjusted: Holm, over the 10 pairs tested." in out

    def test_no_correction_is_said(self, cars, tmp_path):
        _text, out, _rows = _script(cars, tmp_path, {"correction": "none"}, reliability=False)
        assert "p_adjusted: no correction, over the 10 pairs tested." in out

    @pytest.mark.parametrize("kind", ["pearson", "spearman"])
    @pytest.mark.parametrize("shared", [0, 1, 2])
    def test_too_few_shared_records_do_not_halt_it(self, cars, tmp_path, kind, shared):
        """`cor.test` raises on fewer than three (Pearson) or two (Spearman)."""
        _blank(cars, rt.WT, shared)
        expected = _matrix(cars, kind=kind)
        _text, out, rows = _script(cars, tmp_path, {"corr_type": kind}, reliability=False)
        _agrees(rows, expected)
        assert rows[("mpg", "wt")]["not_computed"] == "fewer than 3 shared records"
        assert rows[("mpg", "hp")]["not_computed"] == ""
        assert "over the 6 pairs tested." in out
        assert out.count("Not computed: ") == 4
        assert "Not computed: mpg with wt (fewer than 3 shared records)." in out

    def test_a_constant_variable_is_left_out_and_named(self, cars, tmp_path):
        _constant(cars, rt.WT)
        expected = _matrix(cars)
        _text, _out, rows = _script(cars, tmp_path, {}, reliability=False)
        _agrees(rows, expected)
        assert rows[("mpg", "wt")]["not_computed"] == "no variation"

    def test_spearman_without_ties_uses_the_apps_method(self, cars, tmp_path):
        """R's default is an EXACT test when nothing is tied; the app's is the t
        approximation. Eight records, untied: .0154 against .0102 (R 4.3.3)."""
        x, y = [1, 2, 3, 4, 5, 6, 7, 8], [2, 1, 4, 3, 7, 5, 8, 6]
        for col, seq in ((rt.MPG, x), (rt.HP, y)):
            vals = (cars.query(DatasetValue).filter(DatasetValue.column_id == col)
                    .order_by(DatasetValue.row_id).all())
            for k, v in enumerate(vals):
                v.value_numeric = float(seq[k]) if k < 8 else None
                v.value_text = str(seq[k]) if k < 8 else None
        cars.flush()
        expected = _matrix(cars, kind="spearman")
        assert expected["matrix"][1][0]["p"] == pytest.approx(.010176, abs=1e-6)
        _text, _out, rows = _script(cars, tmp_path, {"corr_type": "spearman"}, reliability=False)
        _agrees(rows, expected)

    def test_the_matrix_and_its_heatmap_leave_out_what_the_table_does(self, cars, tmp_path):
        """`cor()` reads two shared records as r = 1 or -1; the app and the table say neither."""
        # The third and fourth cars: the first two are alike (21 mpg both), so R already gives
        # NA for them and the rule under test would not be what blanked the pair.
        _blank(cars, rt.WT, 2, skip=2)
        text, _out, _rows = _script(cars, tmp_path, {}, reliability=False)
        (tmp_path / "m.R").write_text(
            f'source("{next(p.name for p in tmp_path.glob("*.R") if p.name != "run.R")}")\n'
            'cat("MAT", is.na(cor_mat["mpg", "wt"]), cor_mat["wt", "wt"], round(cor_mat["mpg", "hp"], 4), "\\n")\n')
        out = subprocess.run([r_support.RSCRIPT, "m.R"], cwd=tmp_path, capture_output=True, text=True,
                             timeout=300).stdout
        assert "MAT TRUE 1 -0.7762" in out
        assert text.count("cor_mat <- ") == 1


@pytest.mark.skipif(not r_support.HAS_R, reason=r_support.SKIP_REASON_R)
class TestACategoryHasNoNumbers:
    """*Select all* on a dataset takes its categories too. The app reads `value_numeric`, which
    an unlabelled category has none of, so those pairs are not tested; the script numbered the
    labels 1..K and correlated THAT, which also put them in the family and moved every other
    adjusted p. Found by running it, 2026-12-16c."""

    def _with_category(self, db, kind, *, labels=None, values=("North", "South", "East")):
        dataset_id = db.get(DatasetColumn, rt.MPG).dataset_id
        db.add(DatasetColumn(id=99001, dataset_id=dataset_id, column_code="am2", column_name="am2",
                             column_text="am2", column_type=kind, sequence_order=99, display_order=99,
                             scale_labels=labels and json.dumps(labels)))
        db.flush()
        rows = [v.row_id for v in db.query(DatasetValue).filter(DatasetValue.column_id == rt.MPG)]
        for k, row in enumerate(rows):
            v = values[k % 3] if values else None
            db.add(DatasetValue(row_id=row, column_id=99001, value_text=v,
                                value_numeric=float(labels.index(v) + 1) if labels else None))
        db.flush()
        return [rt.MPG, rt.HP, rt.WT, rt.DISP, 99001]

    def _run(self, cars, tmp_path, cols):
        expected = _matrix(cars, cols=cols)
        text, out, rows = _script(cars, tmp_path, {"column_ids": cols}, reliability=False)
        return expected, text, out, {(a, b.replace("am2", "am")): r for (a, b), r in rows.items()}

    @pytest.mark.parametrize("kind", ["nominal", "demographic"])
    def test_it_is_left_out_and_the_rest_still_agree(self, cars, tmp_path, kind):
        expected, text, _out, rows = self._run(cars, tmp_path, self._with_category(cars, kind))
        assert expected["family_size"] == 6          # it was 10 in the script
        _agrees(rows, expected)
        assert "# Categories with no numbers, so not correlated (as in Mixed Measures): am2" in text

    def test_one_nobody_answered_does_not_halt_it(self, cars, tmp_path):
        """No level at all leaves a CHARACTER column, which `cor()` refuses outright."""
        expected, _text, _out, rows = self._run(cars, tmp_path, self._with_category(cars, "nominal", values=None))
        _agrees(rows, expected)

    def test_a_category_WITH_numbers_is_correlated(self, cars, tmp_path):
        """The control: a labelled one (an SPSS import) holds its codes, and the app uses them."""
        cols = self._with_category(cars, "nominal", labels=["North", "South", "East"])
        expected, text, _out, rows = self._run(cars, tmp_path, cols)
        assert expected["family_size"] == 10
        _agrees(rows, expected)
        assert "Categories with no numbers" not in text


class TestTheSavedSetting:
    @pytest.mark.parametrize("config,want", [
        ({}, "holm"), ({"bonferroni": False}, "holm"), ({"bonferroni": True}, "bonferroni"),
        ({"correction": "none"}, "none"), ({"correction": "none", "bonferroni": True}, "none"),
        ({"correction": "holm", "bonferroni": True}, "holm"), ({"correction": "bonferroni"}, "bonferroni"),
        ({"correction": "bh"}, "holm"), ({"correction": ["none"]}, "holm"), ({"correction": None}, "holm"),
        ({"correction": 'none"); q("no'}, "holm")])
    def test_what_a_saved_chart_means(self, config, want):
        assert mt.saved_list_correction(config) == want


class TestCrossLanguageContract:
    def _ts(self):
        return (FRONTEND / "lib" / "list-correction.ts").read_text(encoding="utf-8")

    def test_the_client_offers_the_servers_corrections(self):
        ts = self._ts()
        listed = re.search(r"export const LIST_CORRECTIONS = \[([^\]]+)\] as const", ts).group(1)
        names = [n.strip() for n in listed.split(",") if n.strip()]
        basis = (FRONTEND / "lib" / "comparison-basis.ts").read_text(encoding="utf-8")
        values = {re.search(rf"export const {n} = '(\w+)'", basis).group(1) for n in names}
        assert values == set(mt.LIST_CORRECTIONS) == {"holm", "none", "bonferroni"}
        assert f"DEFAULT_LIST_CORRECTION: ListCorrection = CORRECTION_{mt.DEFAULT_LIST_CORRECTION.upper()}" in ts

    def test_the_client_keeps_its_exhaustiveness_guard(self):
        assert "satisfies Record<ListCorrection," in self._ts()
