"""#2172 — the datasets workbook left blank every answer a category rule does not name.

Correct one misspelled school and 115 of 120 schools were blank in the file, while the Data view and
*Create as new variable* kept them (#2125). The file asked its own question of each cell; it now asks
the rule once, as the other two do, so the oracle below is the variable the app itself makes.
"""
import json

import pytest

from app.models.dataset import ColumnType, DatasetValue
from app.models.recode import RecodeType
from app.services.derive_column import derive_column
from tests.test_category_rule_column_2089 import Book

SCHOOLS = ["Franklin", "Frankin", "Lincoln", "99", None]
FIX = {"Frankin": "Franklin"}
BOXES = {"Franklin": "", "Frankin": "Franklin", "Lincoln": "  ", "99": ""}     # as rules were saved before 12-24


@pytest.fixture
def book(db_session):
    return Book(db_session)


@pytest.mark.parametrize("mapping", [FIX, BOXES], ids=["one box", "empty boxes saved"])
@pytest.mark.parametrize("in_effect", [False, True], ids=["not in effect", "in effect"])
def test_a_school_the_rule_does_not_name_keeps_its_name(book, mapping, in_effect):
    school = book.variable("School", ColumnType.NOMINAL, SCHOOLS)
    rule = book.rule(school, "Spelling", RecodeType.CATEGORY_GROUP, mapping, in_effect=in_effect)
    said = book.columns()["School [Spelling]"]
    # The declared missing answer and the one nobody gave are blank still.
    assert said == ["Franklin", "Franklin", "Lincoln", None, None]

    made, _ = derive_column(book.db, school, rule, "School, spelling")
    book.db.flush()
    values = {v.row_id: v.value_text for v in book.db.query(DatasetValue).filter_by(column_id=made.id)}
    missing = {"99"}
    assert [None if values.get(r.id) in missing else values.get(r.id) for r in book.rows] == said


def test_an_answer_the_rule_leaves_out_is_blank(book):
    """Left out by the rule itself: a variable with a declaration of its own does not ask this list."""
    school = book.variable("School", ColumnType.NOMINAL, ["Franklin", "Frankin", "Lincoln", "N/A", "Closed"])
    school.missing_values = None
    book.rule(school, "Spelling", RecodeType.CATEGORY_GROUP, FIX, exclude_values=json.dumps(["closed"]))
    assert book.columns()["School [Spelling]"] == ["Franklin", "Franklin", "Lincoln", None, None]


def test_a_scale_rule_has_no_number_for_an_answer_it_does_not_name(book):
    """The control: only a category rule gives words."""
    agree = book.variable("Agree", ColumnType.NOMINAL, ["Agree", "Unsure", "Disagree", "99", None])
    book.rule(agree, "Scale", RecodeType.SCALE_MAP, {"Disagree": 0, "Agree": 4})
    assert book.columns()["Agree [Scale]"] == [4, None, 0, None, None]


def test_a_band_covers_what_it_covers_and_the_rest_keep_their_number(book):
    grade = book.variable("Grade", ColumnType.NUMERIC, ["3", "10", "12", "99", None])
    book.rule(grade, "Level", RecodeType.CATEGORY_GROUP, {"3": ""},
              ranges=json.dumps([{"lo": 9, "hi": 11, "output": "Middle"}]))
    assert book.columns()["Grade [Level]"] == ["3", "Middle", "12", None, None]


def test_the_dictionary_says_only_what_the_rule_says(book):
    school = book.variable("School", ColumnType.NOMINAL, SCHOOLS)
    book.rule(school, "Spelling", RecodeType.CATEGORY_GROUP, BOXES)
    agree = book.variable("Agree", ColumnType.ORDINAL, ["No", "Yes", "Yes", "99", None])
    book.rule(agree, "Scale", RecodeType.SCALE_MAP, {"No": 0, "Yes": 1})           # a real zero is an answer
    heads, *rows = book.export()["Data Dictionary"].iter_rows(values_only=True)
    mapping, name = heads.index("Mapping"), heads.index("Recode Name")
    assert {r[name]: r[mapping] for r in rows} == {"Spelling": "Frankin -> Franklin", "Scale": "No -> 0; Yes -> 1"}


def test_an_answer_like_a_formula_is_written_as_words(book):
    """It reaches this column now, so it is written as safely as the variable's own cell."""
    school = book.variable("School", ColumnType.NOMINAL, ["=1+1", "Frankin", "a\x01b"])
    book.rule(school, "Spelling", RecodeType.CATEGORY_GROUP, FIX)
    sheet = book.export()["visits"]
    cells = [sheet.cell(row=r, column=4) for r in (2, 4)]
    assert [c.data_type for c in cells] == ["s", "s"]
    assert [c.value for c in cells] == [sheet.cell(row=r, column=3).value for r in (2, 4)]
