"""The datasets workbook heads each column with the variable's NAME (#1779).

**What it did.** Every data-sheet heading was the variable's code, and a CSV or
`.xlsx` import makes a code up from the column's position when the file brings
none — so a survey opened as `Record, Participant, C001, C002…`, and the names
were on the Data Dictionary sheet only. An SPSS import kept the variable's name
(`satisfied`) in `column_name`, where the workbook never wrote it at all.

**The rule (decided by the developer, 2026-11-24: "Yes, go ahead with the
recommendation").** A heading is the name the app shows — `column_name`, else
the question text — EXCEPT that a code the researcher's own FILE brought (a
LimeSurvey `G01Q03`, a code given in the import mapping) stays, because a script
may key on it. "The file brought it" is one exact test: an IMPORTED column whose
code is not the importer's own default for its position
(`dataset_import.default_column_code`). Columns the app made — by hand,
computed, derived — take their name.

Headings must stay unique (case-blind, as SPSS reads variable names): a name two
columns share, or one equal to `Record`/`Participant`, takes the column's code in
brackets. The Data Dictionary gains a LAST column naming each variable's heading,
so the sheet joins back to its codes; no existing dictionary column moves.

⚠️ The R export is deliberately untouched — its script's names come from the code
(`export_r.py`), and changing them would break scripts written against it. That
is its own decision (filed beside this one).
"""

import asyncio
import io
import json
from datetime import datetime, timezone

import pytest
from openpyxl import load_workbook

from app.models.dataset import ColumnType, Dataset, DatasetColumn, DatasetRow, DatasetValue
from app.models.metric import ComputedResult, MetricDefinition
from app.models.project import Project
from app.models.recode import OutputType, RecodeDefinition, RecodeType
from app.models.user import User
from app.routers.export_excel import export_datasets_excel

PID = 1779

# (id, seq, code, name, text, source) — every way a column comes to carry a code.
COLUMNS = [
    # A plain CSV import: the importer numbered it. Heading = the file's own heading.
    (17790, 0, "C001", None, "How satisfied are you?", "imported"),
    # An SPSS import: numbered by the importer, the SPSS name kept as its name.
    (17791, 1, "C002", "satisfied", "Satisfaction with services", "imported"),
    # A LimeSurvey import: the FILE brought the code. It stays.
    (17792, 2, "G01Q03", None, "How often did you attend?", "imported"),
    # Two columns whose names differ only by case — both take their code.
    (17793, 3, "C004", None, "Age", "imported"),
    (17794, 4, "C005", None, "AGE", "imported"),
    # A name equal to a leading heading takes its code too.
    (17795, 5, "C006", None, "Participant", "imported"),
    # Made in the app: their codes are the app's, so they take their names.
    (17796, 6, "M001", "Notes", "Notes", "manual"),
    (17797, 7, "C1", None, "Total score", "computed"),
    (17798, 8, "D001", "Age bands", "Age bands", "manual"),  # a derived variable's shape
    # A code that LOOKS like the importer's but is not THIS position's: the file
    # (or the mapping) gave it, so it stays — the test is the position, not a pattern.
    (17799, 9, "C001", None, "Wave", "imported"),
    # A formula-led name is a heading like any other, and is defanged.
    (17800, 10, "C011", None, "=1+1", "imported"),
]


def _run(coro):
    return asyncio.run(coro)


async def _collect(resp) -> bytes:
    out = []
    async for chunk in resp.body_iterator:
        out.append(chunk if isinstance(chunk, bytes) else chunk.encode())
    return b"".join(out)


@pytest.fixture
def workbook(db_session):
    db = db_session
    db.add(Project(id=PID, name="Headings", user_id=1))
    db.flush()
    db.add(Dataset(id=PID, project_id=PID, name="survey"))
    db.flush()
    for cid, seq, code, name, text, source in COLUMNS:
        db.add(DatasetColumn(
            id=cid, dataset_id=PID, column_code=code, column_name=name, column_text=text,
            column_type=ColumnType.NUMERIC if cid == 17793 else ColumnType.NOMINAL,
            sequence_order=seq, display_order=seq, source=source,
        ))
    db.flush()
    row = DatasetRow(id=PID, dataset_id=PID, row_identifier="R1")
    db.add(row)
    db.flush()
    for cid, *_ in COLUMNS:
        db.add(DatasetValue(row_id=PID, column_id=cid, value_text="3",
                            value_numeric=3.0 if cid == 17793 else None))
    # A primary and a non-primary rule on the case-twin "Age": their headings
    # follow the variable's resolved heading.
    db.add(RecodeDefinition(
        column_id=17793, name="Score", recode_type=RecodeType.SCALE_MAP,
        output_type=OutputType.NUMERIC, mapping=json.dumps({"3": 3}), is_primary=True,
    ))
    db.add(RecodeDefinition(
        column_id=17793, name="Bands", recode_type=RecodeType.CATEGORY_GROUP,
        output_type=OutputType.CATEGORICAL, mapping=json.dumps({"3": "Low"}), is_primary=False,
    ))
    # A metric grouped by a SUFFIXED variable: the Grouped Metrics sheet must name
    # it as the sheet does ("Age (C004)"), which only the sheet's map knows.
    db.add(MetricDefinition(
        id=PID, project_id=PID, name="Mean wave", metric_type="mean", config="{}",
        input_source_type="dataset_column", input_source_id=17799, sequence_order=1,
        grouping_column_id=17793,
    ))
    db.flush()
    db.add(ComputedResult(
        metric_definition_id=PID, valid_n=1, total_n=1,
        computed_at=datetime.now(timezone.utc).replace(tzinfo=None),
        group_value="3", result_data=json.dumps({"mean": 3.0}),
    ))
    db.flush()
    user = db.query(User).filter(User.id == 1).one()
    body = _run(_collect(export_datasets_excel(project_id=PID, user=user, db=db)))
    return load_workbook(io.BytesIO(body))


def _headings(wb) -> list:
    return [c.value for c in wb["survey"][1]]


EXPECTED = [
    "Record", "Participant",
    "How satisfied are you?",
    "satisfied",
    "G01Q03",
    "Age (C004)", "Age (C004) [numeric]", "Age (C004) [Bands]",
    "AGE (C005)",
    "Participant (C006)",
    "Notes",
    "Total score",
    "Age bands",
    "C001",
    "=1+1",
]


class TestTheDataSheetIsHeadedByName:
    def test_every_heading(self, workbook):
        assert _headings(workbook) == EXPECTED

    def test_headings_are_unique_ignoring_case(self, workbook):
        folded = [str(h).casefold() for h in _headings(workbook)]
        assert len(folded) == len(set(folded)), _headings(workbook)

    def test_a_formula_led_name_is_text_not_a_formula(self, workbook):
        cell = next(c for c in workbook["survey"][1] if c.value == "=1+1")
        assert cell.data_type == "s"


class TestTheDictionaryJoinsTheSheetToItsCodes:
    def _rows(self, workbook):
        rows = list(workbook["Data Dictionary"].iter_rows(values_only=True))
        return list(rows[0]), rows[1:]

    def test_the_heading_column_is_appended_last_and_nothing_moves(self, workbook):
        headers, _ = self._rows(workbook)
        # #1813 (d): "Rule column heading" appended after it — nothing before moves.
        assert headers == [
            "Dataset", "Code", "Column label", "Type", "Scale Labels",
            "Missing Values", "Source", "Recode Name", "Recode Type", "Mapping",
            "Data sheet heading", "Rule column heading",
        ]

    def test_every_rule_column_on_the_sheet_joins_back_through_its_own_heading(self, workbook):
        """#1813 (d) — a rule row names its own column as the sheet writes it; a variable
        with no rule leaves it blank."""
        headers, rows = self._rows(workbook)
        ri, ni = headers.index("Rule column heading"), headers.index("Recode Name")
        rule_columns = [h for h in _headings(workbook)[2:] if str(h).endswith("]")]
        assert rule_columns == ["Age (C004) [numeric]", "Age (C004) [Bands]"]
        assert {r[ri] for r in rows if r[ni]} == set(rule_columns)
        assert all(r[ri] in (None, "") for r in rows if not r[ni])

    def test_each_variable_names_its_heading_beside_its_code(self, workbook):
        headers, rows = self._rows(workbook)
        ci, hi, ti = headers.index("Code"), headers.index("Data sheet heading"), headers.index("Column label")
        by_text = {}
        for r in rows:
            by_text.setdefault(r[ti], set()).add((r[ci], r[hi]))
        assert by_text["How satisfied are you?"] == {("C001", "How satisfied are you?")}
        assert by_text["Satisfaction with services"] == {("C002", "satisfied")}
        assert by_text["How often did you attend?"] == {("G01Q03", "G01Q03")}
        # One dictionary row per rule on "Age"; each names the VARIABLE's heading.
        assert by_text["Age"] == {("C004", "Age (C004)")}
        assert by_text["Wave"] == {("C001", "C001")}

    def test_every_variable_heading_on_the_sheet_is_in_the_dictionary(self, workbook):
        headers, rows = self._rows(workbook)
        hi = headers.index("Data sheet heading")
        named = {r[hi] for r in rows}
        variables = [h for h in _headings(workbook)[2:] if not str(h).endswith("]")]
        assert variables and set(variables) <= named, (variables, named)


def test_a_rule_column_that_took_a_counter_is_named_by_its_counter_1813(db_session):
    """#1813 (d) — a variable already headed `Age [numeric]` makes Age's primary rule column
    `Age [numeric] (2)`. The dictionary's variable heading (`Age`) cannot join that column
    back; its rule row's "Rule column heading" names it exactly as the sheet does."""
    db = db_session
    pid = 18131
    db.add(Project(id=pid, name="Counter", user_id=1))
    db.flush()
    db.add(Dataset(id=pid, project_id=pid, name="survey"))
    db.flush()
    for cid, seq, name in ((18131, 0, "Age"), (18132, 1, "Age [numeric]")):
        db.add(DatasetColumn(id=cid, dataset_id=pid, column_code=f"C00{seq + 1}", column_name=name,
                             column_text=name, column_type=ColumnType.NUMERIC,
                             sequence_order=seq, display_order=seq, source="imported"))
    db.flush()
    db.add(DatasetRow(id=pid, dataset_id=pid, row_identifier="R1"))
    db.flush()
    db.add(DatasetValue(row_id=pid, column_id=18131, value_text="3", value_numeric=3.0))
    db.add(RecodeDefinition(column_id=18131, name="Score", recode_type=RecodeType.SCALE_MAP,
                            output_type=OutputType.NUMERIC, mapping=json.dumps({"3": 3}),
                            is_primary=True))
    db.flush()
    user = db.query(User).filter(User.id == 1).one()
    wb = load_workbook(io.BytesIO(_run(_collect(export_datasets_excel(project_id=pid, user=user, db=db)))))
    assert _headings(wb) == ["Record", "Participant", "Age", "Age [numeric] (2)", "Age [numeric]"]
    rows = list(wb["Data Dictionary"].iter_rows(values_only=True))
    headers, body = list(rows[0]), rows[1:]
    hi, ri, ni = (headers.index("Data sheet heading"), headers.index("Rule column heading"),
                  headers.index("Recode Name"))
    (rule_row,) = [r for r in body if r[ni]]
    assert rule_row[hi] == "Age"                     # the variable, as #1779 decided
    assert rule_row[ri] == "Age [numeric] (2)"       # its own column, counter included


class TestTheRuleAtItsEdges:
    """Straight at `resolve_variable_headings`, for shapes the fixture cannot hold."""

    @staticmethod
    def _col(cid, seq, code, name=None, text="", source="imported"):
        from types import SimpleNamespace
        return SimpleNamespace(id=cid, sequence_order=seq, column_code=code,
                               column_name=name, column_text=text, source=source)

    @staticmethod
    def _resolve(cols):
        from app.routers.export_excel import resolve_variable_headings
        return resolve_variable_headings(cols)

    def test_a_kept_code_keeps_its_bare_form_and_the_name_yields(self):
        # It is kept so a script finds it; a NAME that collides with it moves.
        got = self._resolve([self._col(1, 0, "age", text="Age of respondent"),
                             self._col(2, 1, "C002", text="AGE")])
        assert got == {1: "age", 2: "AGE (C002)"}

    def test_two_columns_carrying_one_code_the_second_takes_a_counter(self):
        got = self._resolve([self._col(1, 0, "Q1", text="First"), self._col(2, 1, "Q1", text="Second")])
        assert got == {1: "Q1", 2: "Q1 (2)"}

    def test_a_column_with_no_code_is_never_given_a_made_up_one(self):
        # A managed participant-table column carries no code; the dictionary's Code
        # cell is blank, so a "(C002)" there would name nothing.
        got = self._resolve([self._col(1, 1, None, name="Trust (score)", source="managed"),
                             self._col(2, 2, None, name="Trust (score)", source="managed")])
        assert got == {1: "Trust (score)", 2: "Trust (score) (2)"}

    def test_the_old_q_numbering_is_the_importers_too(self):
        # Before c5d95b81 (2026-04-28, pre-1.0) the import numbered `Q001…`.
        got = self._resolve([self._col(1, 2, "Q003", text="Gender")])
        assert got == {1: "Gender"}

    def test_uniqueness_is_judged_on_the_text_the_cell_will_hold(self):
        # A control character is cleaned as the cell is written (#1485), so two
        # names that differ only by one are the SAME heading on the sheet.
        got = self._resolve([self._col(1, 0, "C001", text="Age"),
                             self._col(2, 1, "C002", text="Age\x01")])
        assert got == {1: "Age (C001)", 2: "Age (C002)"}
        assert self._resolve([self._col(1, 0, "C001", text="A\x0bB")]) == {1: "A B"}

    def test_reordering_the_data_view_never_swaps_which_twin_a_heading_names(self):
        cols = [self._col(1, 0, None, name="X", source="managed"),
                self._col(2, 1, None, name="X", source="managed")]
        assert self._resolve(cols) == self._resolve(list(reversed(cols)))

    def test_a_column_with_nothing_to_show_falls_back_to_its_number(self):
        got = self._resolve([self._col(1, 4, None, name="  ", text="  ")])
        assert got == {1: "C005"}


class TestThroughTheRealImport:
    """Entered at the pipeline's MOUTH: a CSV imported by the real import, then
    exported — the import's own numbering is what the export must recognise."""

    def test_a_csv_import_is_headed_by_its_own_headings(self, db_session):
        from app.services.dataset_import import import_dataset_csv
        db = db_session
        db.add(Project(id=PID + 1, name="Imported", user_id=1))
        db.flush()
        import_dataset_csv(
            db=db, project_id=PID + 1, name="wave1",
            column_configs=[
                {"column_index": 0, "column_text": "School", "column_type": "nominal"},
                {"column_index": 1, "column_text": "How satisfied?", "column_type": "nominal"},
            ],
            file_contents="School,How satisfied?\nNorth,Very\nSouth,Somewhat\n",
        )
        db.flush()
        codes = [c.column_code for c in db.query(DatasetColumn).order_by(DatasetColumn.sequence_order)
                 .filter(DatasetColumn.dataset_id == db.query(Dataset).filter_by(project_id=PID + 1).one().id)]
        assert codes == ["C001", "C002"], "precondition: the import numbered them"
        user = db.query(User).filter(User.id == 1).one()
        body = _run(_collect(export_datasets_excel(project_id=PID + 1, user=user, db=db)))
        wb = load_workbook(io.BytesIO(body))
        assert [c.value for c in wb["wave1"][1]] == ["Record", "Participant", "School", "How satisfied?"]


class TestOtherSheetsNameTheVariableTheSameWay:
    def test_grouped_metrics_group_by_uses_the_heading(self, workbook):
        ws = workbook["Grouped Metrics"]
        rows = list(ws.iter_rows(values_only=True))
        gi = list(rows[0]).index("Group By")
        assert [r[gi] for r in rows[1:] if r[gi]] == ["Age (C004)"]
