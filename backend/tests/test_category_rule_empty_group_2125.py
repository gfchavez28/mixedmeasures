"""#2125 — a category rule's empty box is no answer, not the group named nothing.

*New Definition* starts a Category Group with an empty group for every response. Correcting one
misspelled school and leaving the rest empty made every other school blank in the new variable.
The rules here hold the empty groups, as the form saves them and as 1.9.0's projects have them.
"""
import json

import pytest

from app.models.dataset import ColumnType, Dataset, DatasetColumn, DatasetRow, DatasetValue
from app.models.project import Project
from app.models.recode import OutputType, RecodeDefinition, RecodeType
from app.services.derive_column import DeriveColumnError, derive_column, plan_derived_column
from app.services.recode import compute_value, plan_definition_over_column

SCHOOLS = ["Franklin", "Frankin", "Adams", "Adams", "Baker"]


@pytest.fixture
def variable(db_session):
    db = db_session
    db.add(Project(id=2125, name="Schools", user_id=1))
    db.add(Dataset(id=2125, project_id=2125, name="visits"))
    db.flush()

    def make(answers, column_type=ColumnType.NOMINAL):
        column = DatasetColumn(dataset_id=2125, column_code="C001", column_name="School", column_text="School",
                               column_type=column_type, sequence_order=0, display_order=0, source="imported")
        db.add(column)
        db.flush()
        for i, answer in enumerate(answers):
            row = DatasetRow(dataset_id=2125, row_identifier=f"R{i}")
            db.add(row)
            db.flush()
            db.add(DatasetValue(row_id=row.id, column_id=column.id, value_text=answer))
        db.flush()
        return column
    return make


def _rule(db, column, mapping, kind=RecodeType.CATEGORY_GROUP, **kw):
    rule = RecodeDefinition(
        column_id=column.id, name="One spelling", recode_type=kind, mapping=json.dumps(mapping),
        output_type=OutputType.CATEGORICAL if kind == RecodeType.CATEGORY_GROUP else OutputType.NUMERIC, **kw)
    db.add(rule)
    db.flush()
    return rule


def _said(db, column):
    return [t for (t,) in db.query(DatasetValue.value_text).filter(
        DatasetValue.column_id == column.id).order_by(DatasetValue.row_id)]


ONE_GROUP = {"Franklin": "", "Frankin": "Franklin", "Adams": "  ", "Baker": ""}


def test_a_response_with_no_group_keeps_its_own_words(db_session, variable):
    school = variable(SCHOOLS)
    rule = _rule(db_session, school, ONE_GROUP)
    new, report = derive_column(db_session, school, rule, "School, one spelling")
    assert _said(db_session, new) == ["Franklin", "Franklin", "Adams", "Adams", "Baker"]
    assert sorted(report["unmapped_values"]) == ["Adams", "Baker", "Franklin"]
    assert json.loads(rule.mapping) == ONE_GROUP, "the rule is read so, not rewritten: its rows stay"


def test_the_window_says_which_before_anything_is_made(db_session, variable):
    school = variable(SCHOOLS)
    plan = plan_derived_column(db_session, school, _rule(db_session, school, ONE_GROUP))
    assert plan.mapped == [("Frankin", "Franklin")]
    assert sorted(plan.unmapped) == ["Adams", "Baker", "Franklin"]


def test_an_empty_box_does_not_beat_a_band(db_session, variable):
    """A band beside the untouched boxes of the form: every value it covers was blank."""
    age = variable(["25", "61"], ColumnType.NUMERIC)
    rule = _rule(db_session, age, {"25": "", "61": ""},
                 ranges=json.dumps([{"lo": 0, "hi": 30, "output": "Young"}]))
    planned = {d.value_text: (d.kind, d.output) for d in plan_definition_over_column(db_session, rule)}
    assert planned == {"25": ("mapped", "Young"), "61": ("unmapped", None)}
    assert [compute_value(v, rule) for v in ("25", "61")] == ["Young", None]


def test_a_real_zero_is_an_answer(db_session, variable):
    agree = variable(["No", "Yes"], ColumnType.ORDINAL)
    rule = _rule(db_session, agree, {"No": 0, "Yes": 1}, RecodeType.SCALE_MAP)
    assert {d.value_text: d.output for d in plan_definition_over_column(db_session, rule)} == {"No": 0.0, "Yes": 1.0}
    assert compute_value("No", rule) == 0


def test_a_rule_with_nothing_filled_in_is_refused_for_that_reason(db_session, variable):
    school = variable(SCHOOLS)
    with pytest.raises(DeriveColumnError, match="has nothing filled in yet"):
        derive_column(db_session, school, _rule(db_session, school, dict.fromkeys(SCHOOLS, "")), "X")
    with pytest.raises(DeriveColumnError, match="does not match any response"):
        derive_column(db_session, school, _rule(db_session, school, {"Gone": "Franklin"}), "X")
