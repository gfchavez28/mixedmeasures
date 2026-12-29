"""#2089 — a category rule in effect was an empty column in the datasets workbook.

The rule in effect was written from the stored number, which a category rule never has: *School
[numeric]*, filled 0 of 48, while the same rule out of effect wrote its groups. Entered at the
export, after the app's own function has put each rule in effect.
"""
import asyncio
import io
import json

import pytest
from openpyxl import load_workbook

from app.models.dataset import ColumnType, Dataset, DatasetColumn, DatasetRow, DatasetValue
from app.models.project import Project
from app.models.recode import OutputType, RecodeDefinition, RecodeType
from app.models.user import User
from app.routers.export_excel import export_datasets_excel
from app.services.recode import recompute_primary_value_numeric

PID = 2089
SCHOOLS = ["Adams", "Baker", "Chavez", "99", None]
GRADES = ["3", "10", "12", "99", None]
AGREE = ["Agree", "Disagree", "Agree", "99", None]


class Book:
    def __init__(self, db):
        self.db = db
        db.add(Project(id=PID, name="Schools", user_id=1))
        db.add(Dataset(id=PID, project_id=PID, name="visits"))
        db.flush()
        self.rows = [DatasetRow(dataset_id=PID, row_identifier=f"R{i}") for i in range(5)]
        db.add_all(self.rows)
        db.flush()

    def variable(self, name, column_type, answers) -> DatasetColumn:
        order = self.db.query(DatasetColumn).count()
        column = DatasetColumn(
            dataset_id=PID, column_code=f"C{order + 1:03d}", column_name=name, column_text=name,
            column_type=column_type, sequence_order=order, display_order=order, source="imported",
            missing_values=json.dumps([{"value": "99", "label": "Refused"}]),
        )
        self.db.add(column)
        self.db.flush()
        for row, answer in zip(self.rows, answers):
            if answer is not None:
                self.db.add(DatasetValue(
                    row_id=row.id, column_id=column.id, value_text=answer,
                    value_numeric=float(answer) if answer.isdigit() and answer != "99" else None))
        self.db.flush()
        return column

    def rule(self, column, name, kind, mapping, *, in_effect=False, **kw) -> RecodeDefinition:
        rule = RecodeDefinition(
            column_id=column.id, name=name, recode_type=kind, mapping=json.dumps(mapping), is_primary=in_effect,
            **{"output_type": OutputType.CATEGORICAL if kind == RecodeType.CATEGORY_GROUP else OutputType.NUMERIC, **kw})
        self.db.add(rule)
        self.db.flush()
        if in_effect:
            self.db.refresh(column)
            recompute_primary_value_numeric(self.db, rule, column.id)
            self.db.flush()
        return rule

    def export(self):
        self.db.expire_all()
        user = self.db.query(User).filter(User.id == 1).one()
        response = export_datasets_excel(project_id=PID, user=user, db=self.db)

        async def body() -> bytes:
            return b"".join([part async for part in response.body_iterator])
        return load_workbook(io.BytesIO(asyncio.run(body())))

    def columns(self) -> dict[str, list]:
        sheet = list(self.export()["visits"].iter_rows(values_only=True))
        return {heading: [row[i] or None if row[i] != 0 else 0 for row in sheet[1:]]
                for i, heading in enumerate(sheet[0])}


@pytest.fixture
def book(db_session):
    return Book(db_session)


HALVES = {"Adams": "First half", "baker": "First half", "Chavez": "Second half", "99": "Second half"}


def test_it_holds_the_groups_under_the_rules_own_name(book):
    school = book.variable("School", ColumnType.NOMINAL, SCHOOLS)
    book.rule(school, "Halves", RecodeType.CATEGORY_GROUP, HALVES, in_effect=True)
    said = book.columns()
    assert list(said) == ["Record", "Participant", "School", "School [Halves]"]
    # A declared missing answer stays empty though the rule names it (#592).
    assert said["School [Halves]"] == ["First half", "First half", "Second half", None, None]


def test_and_so_does_one_on_a_number(book):
    """Its answers have stored numbers of their own, which are not what the rule says."""
    grade = book.variable("Grade", ColumnType.NUMERIC, GRADES)
    book.rule(grade, "Level", RecodeType.CATEGORY_GROUP,
              {"3": "Primary", "10": "High", "12": "High"}, in_effect=True)
    assert book.columns()["Grade [Level]"] == ["Primary", "High", "High", None, None]


def test_in_effect_or_not_it_reads_the_same(book):
    school = book.variable("School", ColumnType.NOMINAL, SCHOOLS)
    rule = book.rule(school, "Halves", RecodeType.CATEGORY_GROUP, HALVES)
    out_of_effect = book.columns()
    rule.is_primary = True
    recompute_primary_value_numeric(book.db, rule, school.id)
    assert book.columns() == out_of_effect


def test_what_it_stores_is_asked_of_its_type_never_its_output(book):
    """#581: the two may disagree, and the type decides what is stored."""
    school = book.variable("School", ColumnType.NOMINAL, SCHOOLS)
    book.rule(school, "Halves", RecodeType.CATEGORY_GROUP, HALVES, in_effect=True,
              output_type=OutputType.NUMERIC)
    assert book.columns()["School [Halves]"][0] == "First half"


def test_a_rule_that_stores_numbers_writes_them_as_before(book):
    first = book.variable("Clear", ColumnType.ORDINAL, AGREE)
    scale = book.rule(first, "Scale", RecodeType.SCALE_MAP, {"Disagree": 0, "Agree": 4}, in_effect=True)
    second = book.variable("Unclear", ColumnType.ORDINAL, AGREE)
    forward = book.rule(second, "Forward", RecodeType.SCALE_MAP, {"Disagree": 0, "Agree": 4})
    book.rule(second, "Turned", RecodeType.REVERSE, {"Disagree": 0, "Agree": 4}, in_effect=True,
              source_definition_id=forward.id)
    said = book.columns()
    assert scale.is_primary
    assert said["Clear [numeric]"] == [4, 0, 4, None, None]
    assert said["Unclear [numeric]"] == [0, 4, 0, None, None]
    assert said["Unclear [Forward]"] == [4, 0, 4, None, None]


def test_the_dictionary_names_the_column_as_the_sheet_does(book):
    """A counter included, when another rule of the variable has the same name."""
    school = book.variable("School", ColumnType.NOMINAL, SCHOOLS)
    book.rule(school, "Halves", RecodeType.CATEGORY_GROUP, {"Adams": "Other"})
    book.rule(school, "Halves", RecodeType.CATEGORY_GROUP, HALVES, in_effect=True)
    said = book.columns()
    assert said["School [Halves]"][:2] == ["First half", "First half"]
    # *Baker* is not in this rule, so it keeps its own words. This line held a blank until #2172.
    assert said["School [Halves] (2)"][:2] == ["Other", "Baker"]
    heads, *rows = book.export()["Data Dictionary"].iter_rows(values_only=True)
    name, heading = heads.index("Recode Name"), heads.index("Rule column heading")
    assert {(r[name], r[heading]) for r in rows} == {
        ("Halves (primary)", "School [Halves]"), ("Halves", "School [Halves] (2)")}


def test_a_group_named_like_a_formula_is_written_as_words(book):
    school = book.variable("School", ColumnType.NOMINAL, SCHOOLS)
    book.rule(school, "=1+1", RecodeType.CATEGORY_GROUP, {"Adams": "=2+2", "Baker": "a\x01b"}, in_effect=True)
    sheet = book.export()["visits"]
    cells = [sheet.cell(row=r, column=4) for r in (1, 2, 3)]
    assert [c.data_type for c in cells] == ["s"] * 3
    assert "2+2" in cells[1].value and cells[2].value == "ab"
