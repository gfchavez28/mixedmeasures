"""#1732 (audit CB-2) — an append says which derived variables it left empty.

A variable made with *Create as new variable* holds a COPY of a rule's output, not a
formula (Decision B, `recode-and-labels.md` § Derived variables), so an append leaves
it with no value for the records it adds. That is by design; the defect was that
nothing said so — the Results step reported success and the new records sat blank in
the derived variable while its source had their answers.

The append now names every derived variable whose SOURCE took values from the file
(`DatasetAppendResponse.derived_not_filled`). A derived variable whose source the
file did not touch is not named: the new records have no source answer to derive
from, so its blank is not a gap. Nothing is named when no record was added.
"""
import asyncio
import io
import json

from starlette.datastructures import UploadFile

from app.models.dataset import Dataset, DatasetColumn, DatasetValue
from app.models.project import Project
from app.models.recode import OutputType, RecodeDefinition, RecodeType
from app.models.user import User
from app.routers.dataset import append_import
from app.services.dataset_import import import_dataset_csv
from app.services.derive_column import derive_column

PID = 1732


def _survey(db):
    """120 records of gender + school, and "Gender (clean)" derived from gender."""
    db.add(Project(id=PID, name="#1732", user_id=1))
    db.flush()
    cells = ["M,Brookside", "F,Franklin", "m,Maple Ridge"] * 40
    import_dataset_csv(
        db=db, project_id=PID, name="Survey",
        column_configs=[
            {"column_index": 0, "column_text": "Gender", "column_name": "gender",
             "column_type": "nominal"},
            {"column_index": 1, "column_text": "School", "column_name": "school",
             "column_type": "nominal"},
        ],
        file_contents="gender,school\n" + "\n".join(cells) + "\n",
    )
    db.flush()
    ds = db.query(Dataset).filter_by(project_id=PID).one()
    cols = {c.column_name: c for c in db.query(DatasetColumn).filter_by(dataset_id=ds.id)}
    rule = RecodeDefinition(
        column_id=cols["gender"].id, name="Clean gender",
        recode_type=RecodeType.CATEGORY_GROUP, output_type=OutputType.CATEGORICAL,
        mapping=json.dumps({"M": "Male", "m": "Male", "F": "Female"}), sequence_order=0,
    )
    db.add(rule)
    db.flush()
    derived, _ = derive_column(db, cols["gender"], rule, "Gender (clean)")
    db.flush()
    return ds, cols, derived, db.query(User).filter(User.id == 1).one()


def _append(db, ds, user, header, mapping, rows, *, skip_duplicates=False):
    body = (header + "\n" + "\n".join(rows) + "\n").encode()
    resp = asyncio.run(append_import(
        project_id=PID, dataset_id=ds.id,
        file=UploadFile(filename="more.csv", file=io.BytesIO(body)),
        import_config=json.dumps({
            "column_mapping": [
                {"csv_column_index": i, "column_id": cid} for i, cid in enumerate(mapping)
            ],
            "skip_duplicates": skip_duplicates,
        }),
        encoding="utf-8", user=user, db=db,
    ))
    db.expire_all()
    return resp


def _values(db, col):
    """Cells holding a value. A derived variable is `source="manual"`, so every new
    record also gets an EMPTY editable cell (`materialise_manual_cells`, #897) —
    counted as present by a bare row count, which is not what the researcher sees."""
    return db.query(DatasetValue).filter(
        DatasetValue.column_id == col.id,
        DatasetValue.value_text.isnot(None),
        DatasetValue.value_text != "",
    ).count()


def test_the_append_names_the_derived_variable_it_left_empty(db_session):
    db = db_session
    ds, cols, derived, user = _survey(db)
    assert _values(db, derived) == 120          # the copy covers every existing record

    resp = _append(db, ds, user, "gender,school",
                   [cols["gender"].id, cols["school"].id],
                   ["F,Jefferson", "M,Washington", "x,Franklin"])

    assert resp.rows_created == 3
    # The design, unchanged: a copy is not re-run by an append.
    assert _values(db, derived) == 120
    assert _values(db, cols["gender"]) == 123
    # The fix: the response says so, naming both variables and the rule.
    assert [d.model_dump() for d in resp.derived_not_filled] == [{
        "column": {"id": derived.id, "column_name": None,
                   "column_text": "Gender (clean)", "column_code": derived.column_code},
        "source": {"id": cols["gender"].id, "column_name": "gender",
                   "column_text": "Gender", "column_code": cols["gender"].column_code},
        "rule_name": "Clean gender",
    }]


def test_a_variable_derived_from_a_derived_one_is_named_too(db_session):
    """A chain is empty all the way down: "Gender (binary)" is made from
    "Gender (clean)", whose new records are blank, so its are too."""
    db = db_session
    ds, cols, derived, user = _survey(db)
    rule = RecodeDefinition(
        column_id=derived.id, name="Binary",
        recode_type=RecodeType.CATEGORY_GROUP, output_type=OutputType.CATEGORICAL,
        mapping=json.dumps({"Male": "M", "Female": "F"}), sequence_order=0,
    )
    db.add(rule)
    db.flush()
    binary, _ = derive_column(db, derived, rule, "Gender (binary)")
    db.flush()

    resp = _append(db, ds, user, "gender,school",
                   [cols["gender"].id, cols["school"].id], ["F,Jefferson"])

    assert [(d.column.id, d.source.id, d.rule_name) for d in resp.derived_not_filled] == [
        (derived.id, cols["gender"].id, "Clean gender"),
        (binary.id, derived.id, "Binary"),
    ]


def test_a_derived_variable_whose_source_the_file_did_not_touch_is_not_named(db_session):
    """The new records have no gender to derive from, so the blank is not a gap."""
    db = db_session
    ds, cols, derived, user = _survey(db)

    resp = _append(db, ds, user, "school", [cols["school"].id], ["Jefferson", "Washington"])

    assert resp.rows_created == 2
    assert resp.derived_not_filled == []


def test_nothing_is_named_when_every_record_was_a_duplicate(db_session):
    db = db_session
    ds, cols, derived, user = _survey(db)

    resp = _append(db, ds, user, "gender,school",
                   [cols["gender"].id, cols["school"].id],
                   ["M,Brookside", "F,Franklin"], skip_duplicates=True)

    assert resp.rows_created == 0
    assert resp.derived_not_filled == []


def test_a_derived_variable_whose_source_was_deleted_is_not_named(db_session):
    """Its source is gone (``derived_from_column_id`` SET NULL), so no file can
    have filled it and there is nothing to make it again from."""
    db = db_session
    ds, cols, derived, user = _survey(db)
    derived.derived_from_column_id = None
    db.flush()

    resp = _append(db, ds, user, "gender,school",
                   [cols["gender"].id, cols["school"].id], ["F,Jefferson"])

    assert resp.rows_created == 1
    assert resp.derived_not_filled == []
