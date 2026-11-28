"""#1796: a typed cell on a value-labelled MANUAL variable keeps its number.

`routers/dataset.py::update_value` asked only `compute_value(raw text, primary)`.
On a manual variable given value labels the primary is `apply_value_labels`'
machine-made `scale_map`, keyed by LABELS, so every CODE typed into the grid —
and the grid's numeric editor accepts nothing else — was stored with no number
and dropped out of every mean and test. The append path resolves a cell through
`value_labels.resolve_labelled_cell` and then applies the primary with
`keeps_unmapped_numbers`; the edit door now does the same, so a typed cell and an
appended one are stored alike.

Each case sets the column up through the real endpoints (manual column create,
*Value labels*, *Missing values*, a researcher's rule) and types through the real
cell PATCH.
"""
import asyncio
import json

import pytest

from app.models.dataset import Dataset, DatasetColumn, DatasetValue
from app.models.project import Project
from app.models.recode import OutputType, RecodeDefinition, RecodeType
from app.models.user import User
from app.routers.dataset import create_manual_column, update_value
from app.routers.recode import (
    apply_value_labels_endpoint,
    create_definition,
    set_missing_values,
    set_primary,
)
from app.schemas.dataset import ManualColumnCreate, ValueUpdate
from app.schemas.recode import (
    ApplyValueLabelsRequest,
    MissingValuesUpdate,
    RecodeDefinitionCreate,
)
from app.services.dataset_import import import_dataset_csv
from app.services.missing_values import column_missing_rules
from app.services.recode import apply_definition_to_column, compute_cell_number

PID = 1796


def _setup(db, column_type, rows=6, scale_labels=None):
    db.add(Project(id=PID, name="p", user_id=1))
    db.flush()
    import_dataset_csv(
        db=db, project_id=PID, name="D",
        column_configs=[{"column_index": 0, "column_text": "id", "column_name": "id",
                         "column_type": "identifier"}],
        file_contents="id\n" + "\n".join(f"r{i}" for i in range(rows)) + "\n",
    )
    db.flush()
    ds = db.query(Dataset).filter_by(project_id=PID).one()
    user = db.get(User, 1)
    col = asyncio.run(create_manual_column(
        project_id=PID, dataset_id=ds.id,
        req=ManualColumnCreate(column_text="grade", column_type=column_type,
                               scale_labels=scale_labels),
        user=user, db=db,
    ))
    db.expire_all()
    col = db.get(DatasetColumn, col.id)
    cells = (db.query(DatasetValue).filter_by(column_id=col.id)
             .order_by(DatasetValue.id).all())
    assert len(cells) == rows
    return ds, col, user, [c.id for c in cells]


def _type(db, ds, user, value_id, text):
    asyncio.run(update_value(project_id=PID, dataset_id=ds.id, value_id=value_id,
                             req=ValueUpdate(value_text=text), user=user, db=db))
    db.expire_all()
    v = db.get(DatasetValue, value_id)
    return v.value_text, v.value_numeric


def _label(db, ds, col, user, labels):
    apply_value_labels_endpoint(
        project_id=PID, dataset_id=ds.id, column_id=col.id,
        data=ApplyValueLabelsRequest(
            labels=[{"value": v, "label": lab} for v, lab in labels], column_type=None),
        user=user, db=db,
    )
    db.expire_all()


class TestNumeric:
    def test_a_partly_labelled_variable(self, db_session):
        db = db_session
        ds, col, user, ids = _setup(db, "numeric")
        for vid, t in zip(ids[:4], ["3", "4", "3", "5"]):
            _type(db, ds, user, vid, t)
        _label(db, ds, col, user, [(3, "Third grade")])
        # The labelled code lands as its label, with its number — as the
        # existing 3s did when the label was declared.
        assert _type(db, ds, user, ids[4], "3") == ("Third grade", 3.0)
        # An undeclared code keeps its number, like the existing 4 and 5.
        assert _type(db, ds, user, ids[5], "4") == ("4", 4.0)
        # Typing the label itself is unchanged.
        assert _type(db, ds, user, ids[0], "Third grade") == ("Third grade", 3.0)

    def test_a_fully_labelled_variable(self, db_session):
        db = db_session
        ds, col, user, ids = _setup(db, "numeric")
        for vid, t in zip(ids[:2], ["1", "2"]):
            _type(db, ds, user, vid, t)
        _label(db, ds, col, user, [(1, "Low"), (2, "High")])
        assert _type(db, ds, user, ids[2], "2") == ("High", 2.0)
        assert _type(db, ds, user, ids[3], "1") == ("Low", 1.0)
        # A number outside the dictionary keeps it (#1729's rule).
        assert _type(db, ds, user, ids[4], "7") == ("7", 7.0)

    def test_a_declared_missing_code_has_no_number(self, db_session):
        db = db_session
        ds, col, user, ids = _setup(db, "numeric")
        for vid, t in zip(ids[:2], ["3", "4"]):
            _type(db, ds, user, vid, t)
        _label(db, ds, col, user, [(3, "Third grade")])
        asyncio.run(set_missing_values(
            project_id=PID, dataset_id=ds.id, column_id=col.id,
            data=MissingValuesUpdate(rules=[{"value": "99", "label": "Refused"}]),
            user=user, db=db,
        ))
        db.expire_all()
        # The missing channel runs first and lands the rule's label (#607),
        # even though an undeclared code would otherwise keep its number.
        assert _type(db, ds, user, ids[2], "99") == ("Refused", None)
        assert _type(db, ds, user, ids[3], "3") == ("Third grade", 3.0)

    def test_a_researchers_rule_numbers_the_label_and_nothing_else(self, db_session):
        """The resolver feeds EVERY primary, not only the machine one: a typed
        code meets the researcher's rule as its label. Their rule still gives
        no number to what it does not map (`keeps_unmapped_numbers` is False
        for a rule a person wrote)."""
        db = db_session
        ds, col, user, ids = _setup(db, "numeric")
        for vid, t in zip(ids[:2], ["3", "4"]):
            _type(db, ds, user, vid, t)
        _label(db, ds, col, user, [(3, "Third grade")])
        defn = asyncio.run(create_definition(
            project_id=PID, dataset_id=ds.id, column_id=col.id,
            data=RecodeDefinitionCreate(
                name="Grade bands", recode_type="scale_map", output_type="numeric",
                mapping={"Third grade": 30}),
            user=user, db=db,
        ))
        asyncio.run(set_primary(project_id=PID, dataset_id=ds.id, column_id=col.id,
                                definition_id=defn.id, user=user, db=db))
        db.expire_all()
        assert _type(db, ds, user, ids[2], "3") == ("Third grade", 30.0)
        assert _type(db, ds, user, ids[3], "4") == ("4", None)


class TestBinary:
    def test_a_relabelled_binary_variable(self, db_session):
        db = db_session
        ds, col, user, ids = _setup(db, "binary")
        _type(db, ds, user, ids[0], "Yes")
        _label(db, ds, col, user, [(0, "Absent"), (1, "Present")])
        # The words the grid now offers (EditableCell: the column's own labels).
        assert _type(db, ds, user, ids[1], "Present") == ("Present", 1.0)
        assert _type(db, ds, user, ids[2], "Absent") == ("Absent", 0.0)
        # A code lands as its label.
        assert _type(db, ds, user, ids[3], "1") == ("Present", 1.0)
        assert _type(db, ds, user, ids[4], "0") == ("Absent", 0.0)


class TestOrdinal:
    """A manual ordinal variable is created WITH its scale (the schema requires
    two labels), and no primary until *Value labels* writes one."""

    def test_as_created(self, db_session):
        db = db_session
        ds, col, user, ids = _setup(db, "ordinal", scale_labels=["Poor", "Fair", "Good"])
        assert _type(db, ds, user, ids[0], "Good") == ("Good", 3.0)
        # A code lands as its label, as it would in an appended file.
        assert _type(db, ds, user, ids[1], "2") == ("Fair", 2.0)

    def test_after_value_labels(self, db_session):
        db = db_session
        ds, col, user, ids = _setup(db, "ordinal", scale_labels=["Poor", "Good"])
        _type(db, ds, user, ids[0], "Poor")
        _type(db, ds, user, ids[1], "Good")
        _label(db, ds, col, user, [(1, "Poor"), (2, "Good")])
        assert _type(db, ds, user, ids[2], "Good") == ("Good", 2.0)
        assert _type(db, ds, user, ids[3], "1") == ("Poor", 1.0)
        # ⚠️ #1730's residual, as at an append: on an ORDINAL variable an
        # undeclared code gets no number (`keeps_unmapped_numbers` excludes it).
        assert _type(db, ds, user, ids[4], "5") == ("5", None)


def test_the_audit_entry_records_what_was_stored(db_session):
    """A withdrawal matches an answer's quotes against its `value_updated` wordings
    (#1473), so the entry carries the STORED text — "Third grade" — never the "3"
    that was typed (the 11-26c review)."""
    from app.models.audit import AuditEntry

    db = db_session
    ds, col, user, ids = _setup(db, "numeric", rows=2)
    _type(db, ds, user, ids[0], "3")
    _label(db, ds, col, user, [(3, "Third grade")])
    _type(db, ds, user, ids[1], "3")
    entry = (db.query(AuditEntry)
             .filter(AuditEntry.action == "value_updated", AuditEntry.entity_id == ids[1])
             .one())
    details = entry.details if isinstance(entry.details, dict) else json.loads(entry.details)
    assert details["new_value"] == "Third grade"


@pytest.mark.parametrize("keep_unmapped", [True, False])
def test_the_one_cell_form_agrees_with_the_bulk_apply(db_session, keep_unmapped):
    """`compute_cell_number` is the one-cell form of `apply_definition_to_column`
    (#542b: one cell, one number, whichever path computes it). Held to it on the
    cells where the two could part: a value the definition EXCLUDES (the null
    set NULLs it even when unmapped numbers are kept), an unmapped number, a
    mapped label, a recognised non-answer, and a non-numeric mapping value."""
    db = db_session
    ds, col, user, ids = _setup(db, "numeric", rows=5)
    cells = [("99", 99.0), ("7", 7.0), ("Low", None), ("N/A", None), ("Odd", None)]
    for vid, (t, n) in zip(ids, cells):
        v = db.get(DatasetValue, vid)
        v.value_text, v.value_numeric = t, n
    defn = RecodeDefinition(
        column_id=col.id, name="r", recode_type=RecodeType.SCALE_MAP,
        output_type=OutputType.NUMERIC,
        mapping=json.dumps({"Low": 1, "Odd": "x"}), exclude_values=json.dumps(["99"]),
        is_primary=False, sequence_order=0,
    )
    db.add(defn)
    db.flush()
    one_cell = [compute_cell_number(t, defn, held=n, keep_unmapped=keep_unmapped,
                                    missing_rules=column_missing_rules(col))
                for t, n in cells]
    apply_definition_to_column(db, defn, keep_unmapped=keep_unmapped)
    db.expire_all()
    bulk = [db.get(DatasetValue, vid).value_numeric for vid in ids]
    assert one_cell == bulk
    # And the fixture discriminates: the excluded "99" holds a number the
    # keep-unmapped arm would otherwise keep.
    assert one_cell[0] is None and cells[0][1] is not None


@pytest.mark.parametrize("column_type", ["numeric", "binary", "nominal"])
def test_an_unlabelled_variable_is_unchanged(db_session, column_type):
    """#582's behaviour holds with no labels and no primary: the type's own rule."""
    db = db_session
    ds, col, user, ids = _setup(db, column_type, rows=1)
    typed, expected = {
        "numeric": ("42", ("42", 42.0)),
        "binary": ("Yes", ("Yes", 1.0)),
        "nominal": ("Apples", ("Apples", None)),
    }[column_type]
    assert _type(db, ds, user, ids[0], typed) == expected
