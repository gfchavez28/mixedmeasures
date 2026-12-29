"""#1607 session E-2 (D416) and #2041 — the files say the groupings the visit tried, and a
comparison by two groupings is named as the pair.

Session E-1 put a line under both comparison pages (`lib/groupings-tried.ts`) and kept it with a
saved chart. The files did not carry it: a star found on the fourth grouping tried read, in the
CSV or the R script, like one found on the only grouping looked at. Now the page sends its visit
to both comparison CSVs (`groupings_tried`, the saved record's JSON) and the R script reads a saved
comparison's record; `services/groupings_tried.py` words both, as the client's `savedSentence`
does, held equal by `groupings-tried.cases.json`, which the client's test reads too.

#2041: `group_column_label` named the first grouping only, so a comparison by School and
Teacher_ID was titled, and its CSV named, *School*.
"""
from __future__ import annotations

import asyncio
import csv
import io
import json
import zipfile
from pathlib import Path

import pytest

from app.models.dataset import ColumnType, Dataset, DatasetColumn
from app.models.materials import Material
from app.models.project import Project
from app.models.statistical_test import StatisticalTest
from app.models.user import User
from app.routers.code_analysis import demographic_comparison_csv
from app.routers.comparisons import group_comparison_csv
from app.services.comparisons import compute_group_comparison
from app.services.groupings_tried import saved_sentence, sent_sentence
from tests import test_export_r_roundtrip as rt
from tests.test_comparison_unit_1323 import PID as CODES_PID, b, four_codes  # noqa: F401 — fixtures
from tests.test_one_value_groups_1329 import GRP, GRP2, PID as GROUPS_PID, Y, _seed

CLIENT = Path(__file__).resolve().parents[2] / "frontend" / "src" / "lib"
CASES = json.loads((CLIENT / "groupings-tried.cases.json").read_text(encoding="utf-8"))

FOREIGN = 132999  # a column of another project
VISIT = {"groupings": ["Role", "Lee, A", "=1+1"], "current": "Lee, A", "variables": 4}
VISIT_LINE = "Made in a visit that compared 4 variables by 3 groupings: Role; Lee, A (this one); =1+1."


def _body(resp) -> str:
    async def go():
        return "".join([c if isinstance(c, str) else c.decode() async for c in resp.body_iterator])
    return asyncio.run(go())


# ── The words ────────────────────────────────────────────────────────────────


class TestTheWordsAreTheClients:
    def test_the_cases_are_there_to_read(self):
        assert len(CASES) >= 15 and any(c["sentence"] for c in CASES)

    @pytest.mark.parametrize("case", CASES, ids=[f"case {i}" for i in range(len(CASES))])
    def test_each_case(self, case):
        assert saved_sentence(case["value"], case["what"]) == case["sentence"]

    @pytest.mark.parametrize("case", CASES, ids=[f"case {i}" for i in range(len(CASES))])
    def test_a_sent_record_reads_as_the_saved_one(self, case):
        assert sent_sentence(json.dumps(case["value"]), case["what"]) == case["sentence"]

    @pytest.mark.parametrize("raw", [None, "", "not json", '{"groupings": ["A"', '"School"', "[]"])
    def test_nothing_readable_is_no_line(self, raw):
        assert sent_sentence(raw, "variables") is None

    @pytest.mark.parametrize("count", ["1e400", "1" + "0" * 400])
    def test_a_count_javascript_reads_as_infinity_is_no_count(self, count):
        assert sent_sentence(f'{{"groupings": ["A"], "variables": {count}}}', "variables") == (
            "Made in a visit that compared these by 1 grouping: A.")


# ── The group comparison's CSV ───────────────────────────────────────────────


def _groups_csv(db, *, tried=None, second=None):
    resp = asyncio.run(group_comparison_csv(
        project_id=GROUPS_PID, column_ids=str(Y), domain_ids=None, grouping_column_id=GRP,
        grouping_column_id_2=second, test_type="auto", exclude_groups=None, nonparametric=False,
        user=db.get(User, 1), db=db, groupings_tried=tried,
    ))
    rows = list(csv.reader(io.StringIO(_body(resp))))
    header = next(i for i, r in enumerate(rows) if r and r[0] == "Variable")
    return rows[:header], rows[header:], resp.headers["content-disposition"]


class TestTheGroupComparisonCsv:
    def test_the_line_is_the_last_before_the_table(self, db_session):
        _seed(db_session)
        notes, table, _ = _groups_csv(db_session, tried=json.dumps(VISIT))
        assert notes[-1] == [VISIT_LINE]          # one cell: the commas stayed inside it
        assert notes[-2][0].startswith("p is adjusted") or notes[-2][0].startswith("Significance")
        assert table[1][0] == "y"                 # control: the table follows, as before

    def test_without_a_visit_the_file_is_as_before(self, db_session):
        _seed(db_session)
        with_line, _, _ = _groups_csv(db_session, tried=json.dumps(VISIT))
        without, _, _ = _groups_csv(db_session)
        assert without == with_line[:-1]
        assert not any("Made in a visit" in c for r in without for c in r)

    def test_an_unreadable_visit_is_no_line_and_no_error(self, db_session):
        _seed(db_session)
        notes, _, _ = _groups_csv(db_session, tried='{"groupings": "Role"}')
        assert not any("Made in a visit" in c for r in notes for c in r)

    def test_a_line_that_would_start_a_formula_is_defanged(self, db_session, monkeypatch):
        """The sentence starts with *Made*, so this cannot happen today; the writer defangs it
        anyway, as every user-derived cell (`csv_safe`), so a rewording cannot make it one."""
        from app.routers import comparisons as router
        _seed(db_session)
        monkeypatch.setattr(router, "sent_sentence", lambda raw, what: "=HYPERLINK(1)")
        notes, _, _ = _groups_csv(db_session, tried=json.dumps(VISIT))
        assert notes[-1] == ["'=HYPERLINK(1)"]


# ── The code comparison's CSV ────────────────────────────────────────────────


def _codes_csv(db, *, tried=None):
    resp = demographic_comparison_csv(
        project_id=CODES_PID, group_by_subtype="Role", code_ids=None, conversation_ids=None,
        text_column_ids=None, exclude_facilitator=True, participant_ids=None, coder_ids=None,
        layer_scope=None, group_by_column_id=None, user=db.get(User, 1), db=db,
        groupings_tried=tried)
    rows = list(csv.reader(io.StringIO(_body(resp))))
    header = next(i for i, r in enumerate(rows) if r and r[0] == "Code")
    return rows[:header], rows[header:]


class TestTheCodeComparisonCsv:
    def test_the_codes_are_what_was_compared(self, four_codes):
        visit = {"groupings": ["Role", "School"], "current": "Role", "variables": None}
        notes, table = _codes_csv(four_codes.db, tried=json.dumps(visit))
        assert notes[-1] == ["Made in a visit that compared the codes by 2 groupings: Role (this one); School."]
        assert len(table) > 1

    def test_without_a_visit_the_file_is_as_before(self, four_codes):
        """1.9.0's file when no visit is sent (the Export dialog's door, or an older page)."""
        visit = {"groupings": ["Role"], "current": "Role", "variables": None}
        with_line, _ = _codes_csv(four_codes.db, tried=json.dumps(visit))
        without, _ = _codes_csv(four_codes.db)
        assert without == with_line[:-1]
        assert not any("Made in a visit" in c for r in without for c in r)


# ── The R script ─────────────────────────────────────────────────────────────


@pytest.fixture
def cars(db_session):
    db_session.info["user"] = rt._seed(db_session)
    return db_session


def _script(db, config) -> list[str]:
    """The exported script's lines for ONE saved comparison (its text only; the injection
    census sources a hostile record in R: `test_export_r_injection.py`, `groupings_tried`)."""
    for m in db.query(Material).all():
        if m.id != 9401:
            db.delete(m)
    for t in db.query(StatisticalTest).all():
        db.delete(t)
    m = db.get(Material, 9401)
    m.source_tab, m.material_type, m.auto_name = "comparisons", "comparison_table", "mpg by am"
    m.config = json.dumps({"column_ids": [rt.MPG, rt.HP], "compare_by": rt.AM, **config})
    db.flush()
    raw = asyncio.run(rt._export_zip_bytes(rt.PID, db.info["user"], db))
    with zipfile.ZipFile(io.BytesIO(raw)) as z:
        name = next(n for n in z.namelist() if n.endswith(".R"))
        return z.read(name).decode("utf-8").splitlines()


class TestTheScript:
    def test_the_line_follows_the_comparisons_heading(self, cars):
        lines = _script(cars, {"groupings_tried": {"groupings": ["cyl", "am"], "current": "am",
                                                   "variables": 2}})
        at = lines.index("# Comparison: mpg by am")
        assert lines[at + 1] == "# Made in a visit that compared 2 variables by 2 groupings: cyl; am (this one)."

    def test_a_comparison_saved_without_it_has_no_line(self, cars):
        lines = _script(cars, {})
        at = lines.index("# Comparison: mpg by am")
        assert not lines[at + 1].startswith("# Made in a visit")

    def test_a_line_break_in_a_name_stays_inside_the_comment(self, cars):
        lines = _script(cars, {"groupings_tried": {"groupings": ["a\nsystem('x')", "am"],
                                                   "current": "am", "variables": 2}})
        at = lines.index("# Comparison: mpg by am")
        assert lines[at + 1].startswith("# Made in a visit") and "a\\nsystem(\\'x\\')" in lines[at + 1]
        assert not any(line.startswith("system(") for line in lines)


# ── #2041: two groupings are named as the pair ──────────────────────────────


class TestThePairIsNamed:
    def test_the_label_names_both(self, db_session):
        _seed(db_session)
        both = compute_group_comparison(db_session, GROUPS_PID, [Y], [], GRP, GRP2, "auto", False)
        one = compute_group_comparison(db_session, GROUPS_PID, [Y], [], GRP, None, "auto", False)
        assert both["group_column_label"] == "grp × grp2"
        assert one["group_column_label"] == "grp"          # control: one grouping, as before

    def test_a_second_grouping_from_another_project_adds_no_name(self, db_session):
        """#390's join: another project's column names nothing here, so the first stands alone."""
        _seed(db_session)
        db_session.add(Project(id=GROUPS_PID + 1, name="Elsewhere", user_id=1))
        db_session.flush()
        db_session.add(Dataset(id=GROUPS_PID + 1, project_id=GROUPS_PID + 1, name="e"))
        db_session.flush()
        db_session.add(DatasetColumn(id=FOREIGN, dataset_id=GROUPS_PID + 1, column_code="Other",
                                     column_name="Other", column_text="Other",
                                     column_type=ColumnType.NOMINAL, sequence_order=0, display_order=0))
        db_session.flush()
        other = compute_group_comparison(db_session, GROUPS_PID, [Y], [], GRP, FOREIGN, "auto", False)
        assert "Other" not in other.get("group_column_label", "")

    def test_the_csv_is_named_for_both(self, db_session):
        _seed(db_session)
        _, _, both = _groups_csv(db_session, second=GRP2)
        _, _, one = _groups_csv(db_session)
        assert both == 'attachment; filename="group_comparison_grp__grp2.csv"'
        assert one == 'attachment; filename="group_comparison_grp.csv"'
