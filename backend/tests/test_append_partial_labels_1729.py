"""#1729 — an append to a PARTLY value-labelled variable lands where an identical
existing cell already sits.

The reviewer's flow, through the functions the endpoints use: a NUMERIC variable of
bare codes (3/4/5 x 40), the Variables editor labels ONE code (3 = "Third grade",
``column_type`` omitted, as ``ColumnDictionaryEditor`` sends it), 5 is declared
missing, and a file of 3, 3, 4 is appended. Before the fix:

  1. the appended "3" was never matched to its label — ``resolve_labelled_cell`` ran
     the type's own rule first, and a numeric column parses every number;
  2. the appended "4" lost its number — the append re-applied the value-label
     primary, whose mapping holds only "Third grade", with ``else NULL``;
  3. declaring 5 missing AFTER labelling took the number from the 40 EXISTING 4s,
     through the same re-apply in ``apply_missing_declaration``.

The rule each case is held to is PARITY: an appended cell lands in the state an
identical cell already in the column holds, and a declaration changes only the
cells it declares. ``value_labels.keeps_unmapped_numbers`` is the one predicate;
its docstring says why an ORDINAL column keeps today's append answer (#1730),
which ``TestOrdinalResidual1730`` pins as the residual it is.
"""
import asyncio
import io
import json

import pytest
from starlette.datastructures import UploadFile

from app.models.dataset import Dataset, DatasetColumn, DatasetValue
from app.models.project import Project
from app.models.recode import OutputType, RecodeDefinition, RecodeType
from app.models.user import User
from app.routers.dataset import append_import
from app.routers.recode import apply_value_labels_endpoint, set_missing_values
from app.schemas.recode import ApplyValueLabelsRequest, MissingValuesUpdate
from app.services.dataset_import import import_dataset_csv
from app.services.recode import recompute_primary_value_numeric

PID = 1729

THIRD = ("Third grade", 3.0)
FOUR = ("4", 4.0)


# ── The flow ───────────────────────────────────────────────────────────────────


def _import(db, *, cells, config):
    db.add(Project(id=PID, name="#1729", user_id=1))
    db.flush()
    import_dataset_csv(
        db=db, project_id=PID, name="Grades",
        column_configs=[{"column_index": 0, "column_text": "grade",
                         "column_name": "grade", **config}],
        file_contents="grade\n" + "\n".join(cells) + "\n",
    )
    db.flush()
    ds = db.query(Dataset).filter_by(project_id=PID).one()
    col = db.query(DatasetColumn).filter_by(dataset_id=ds.id).one()
    return ds, col, db.query(User).filter(User.id == 1).one()


def _grades(db):
    """The reviewer's variable: bare integer codes, no labels."""
    return _import(db, cells=["3"] * 40 + ["4"] * 40 + ["5"] * 40,
                   config={"column_type": "numeric"})


def _label(db, ds, col, user, pairs=((3, "Third grade"),), column_type=None):
    """The Variables editor's "Value labels" section (its endpoint)."""
    apply_value_labels_endpoint(
        project_id=PID, dataset_id=ds.id, column_id=col.id,
        data=ApplyValueLabelsRequest(
            labels=[{"value": v, "label": lab} for v, lab in pairs],
            column_type=column_type,
        ),
        user=user, db=db,
    )


def _declare(db, ds, col, user, rules):
    """The editor's "Missing values" section (its endpoint); None un-declares."""
    return asyncio.run(set_missing_values(
        project_id=PID, dataset_id=ds.id, column_id=col.id,
        data=MissingValuesUpdate(rules=rules), user=user, db=db,
    ))


def _append(db, ds, col, user, cells, *, skip_duplicates=False):
    body = ("grade\n" + "\n".join(cells) + "\n").encode()
    resp = asyncio.run(append_import(
        project_id=PID, dataset_id=ds.id,
        file=UploadFile(filename="more.csv", file=io.BytesIO(body)),
        import_config=json.dumps({
            "column_mapping": [{"csv_column_index": 0, "column_id": col.id}],
            "skip_duplicates": skip_duplicates,
        }),
        encoding="utf-8", user=user, db=db,
    ))
    db.expire_all()
    return resp


def _row_ids(db, col):
    return {v.row_id for v in db.query(DatasetValue).filter_by(column_id=col.id)}


def _state(db, col, row_ids=None):
    """``{(value_text, value_numeric): count}`` for the column, or for some rows."""
    q = db.query(DatasetValue).filter(DatasetValue.column_id == col.id)
    if row_ids is not None:
        q = q.filter(DatasetValue.row_id.in_(row_ids))
    out: dict = {}
    for v in q:
        out[(v.value_text, v.value_numeric)] = out.get((v.value_text, v.value_numeric), 0) + 1
    return out


def _append_and_split(db, ds, col, user, cells, **kw):
    before = _row_ids(db, col)
    resp = _append(db, ds, col, user, cells, **kw)
    new = _row_ids(db, col) - before
    return _state(db, col, row_ids=new), _state(db, col, row_ids=before), resp


# ── The reviewer's flow, in each order the editor can produce ─────────────────


EXISTING_DECLARED = {THIRD: 40, FOUR: 40, ("5", None): 40}


@pytest.mark.parametrize("order", ["label_then_declare", "declare_then_label", "label_only"])
def test_the_appended_cells_land_where_the_existing_ones_sit(db_session, order):
    db = db_session
    ds, col, user = _grades(db)
    if order == "label_then_declare":          # two saves, labels first
        _label(db, ds, col, user)
        _declare(db, ds, col, user, [{"value": "5"}])
    elif order == "declare_then_label":        # ONE Apply: the editor sends missing first
        _declare(db, ds, col, user, [{"value": "5"}])
        _label(db, ds, col, user)
    else:
        _label(db, ds, col, user)

    appended, existing, resp = _append_and_split(db, ds, col, user, ["3", "3", "4"])

    assert appended == {THIRD: 2, FOUR: 1}, (
        "an appended code with a label is matched to it (symptom 1), and an "
        f"undeclared code keeps its number like the existing 4s (symptom 2); got {appended}"
    )
    assert resp.unmapped_values == [], (
        "nothing appended ended without a number, so nothing may be reported as such"
    )
    expected_existing = (
        {THIRD: 40, FOUR: 40, ("5", 5.0): 40} if order == "label_only" else EXISTING_DECLARED
    )
    assert existing == expected_existing


def test_declaring_after_labelling_keeps_the_numbers_it_does_not_declare(db_session):
    """Symptom 3: the declaration's #603 re-apply NULLed every cell the one-entry
    mapping does not cover — the 40 existing 4s — while declaring only 5."""
    db = db_session
    ds, col, user = _grades(db)
    _label(db, ds, col, user)
    assert _state(db, col) == {THIRD: 40, FOUR: 40, ("5", 5.0): 40}
    _declare(db, ds, col, user, [{"value": "5"}])
    db.expire_all()
    assert _state(db, col) == EXISTING_DECLARED, (
        "declaring 5 missing may move the 5s only — the 40 existing 4s keep 4.0"
    )


def test_a_declared_value_still_ends_with_no_number(db_session):
    """The keep arm never rescues a value the column declares missing — at the
    declaration (the 5s above) or on an appended cell, which is not reported."""
    db = db_session
    ds, col, user = _grades(db)
    _label(db, ds, col, user)
    _declare(db, ds, col, user, [{"value": "5"}])
    appended, _, resp = _append_and_split(db, ds, col, user, ["5", "4"])
    assert appended == {("5", None): 1, FOUR: 1}
    assert resp.unmapped_values == []


def test_un_declaring_gives_the_number_back(db_session):
    """An un-declared value regains the number it parses to — the state it held
    before it was declared, and the one ``apply_value_labels`` keeps on every
    undeclared code."""
    db = db_session
    ds, col, user = _grades(db)
    _label(db, ds, col, user)
    _declare(db, ds, col, user, [{"value": "5"}])
    db.expire_all()
    assert _state(db, col) == EXISTING_DECLARED
    resp = _declare(db, ds, col, user, None)
    db.expire_all()
    assert _state(db, col) == {THIRD: 40, FOUR: 40, ("5", 5.0): 40}
    assert resp.recovered_unmapped == []


def test_un_declaring_says_so_when_the_primary_still_excludes_the_value(db_session):
    """In the editor's one-Apply order (missing values first) the labelling seeds
    the primary's ``exclude_values`` with the declared 5, and on an UNDECLARED
    column that exclusion still reaches the null set — so the re-apply NULLs the
    5s again. Whatever the right outcome there (an open question in #1729's
    report), the disclosure must match the cells: the recovered 5 ended with no
    number, so it is listed."""
    db = db_session
    ds, col, user = _grades(db)
    _declare(db, ds, col, user, [{"value": "5"}])
    _label(db, ds, col, user)
    resp = _declare(db, ds, col, user, None)
    db.expire_all()
    assert _state(db, col) == EXISTING_DECLARED
    assert resp.recovered_unmapped == ["5"]


def test_a_code_format_append_dedups_against_the_labelled_rows(db_session):
    """The fingerprint reads the resolved text (#575/#1014), so an appended "3" is
    the duplicate of an existing "Third grade" row; with the label missed it was
    fingerprinted as "3" and never matched."""
    db = db_session
    ds, col, user = _grades(db)
    _label(db, ds, col, user)
    resp = _append(db, ds, col, user, ["3"], skip_duplicates=True)
    assert resp.rows_created == 0 and resp.duplicates_skipped == 1


def test_a_label_format_append_on_the_numeric_column_keeps_its_code(db_session):
    """The other direction: a file carrying the LABEL lands at its code."""
    db = db_session
    ds, col, user = _grades(db)
    _label(db, ds, col, user)
    appended, _, resp = _append_and_split(db, ds, col, user, ["Third grade", "third grade"])
    assert appended == {THIRD: 1, ("third grade", 3.0): 1}, (
        "a label matches the way the import numbers one — without case — and the "
        "cell keeps its spelling (stored cells are never rewritten, D56)"
    )
    assert resp.unmapped_values == []


@pytest.mark.parametrize("column_type", ["nominal", "binary"])
def test_other_labellable_types_behave_like_numeric(db_session, column_type):
    db = db_session
    if column_type == "nominal":
        ds, col, user = _grades(db)
        _declare(db, ds, col, user, [{"value": "5"}])
        _label(db, ds, col, user, column_type="nominal")      # the dialog's choice
    else:
        # Binary is not one of the dialog's choices; an imported binary column
        # keeps its type through the labelling (`column_type` omitted).
        ds, col, user = _import(db, cells=["3"] * 4 + ["4"] * 4 + ["5"] * 4,
                                config={"column_type": "binary"})
        _declare(db, ds, col, user, [{"value": "5"}])
        _label(db, ds, col, user)
    db.refresh(col)
    assert col.column_type.value == column_type
    assert _state(db, col).get(FOUR), "the labelling kept the undeclared 4s' number"
    appended, _, resp = _append_and_split(db, ds, col, user, ["3", "3", "4"])
    assert appended == {THIRD: 2, FOUR: 1}
    assert resp.unmapped_values == []


# ── The rule's edges ──────────────────────────────────────────────────────────


def test_a_label_that_is_another_codes_number_reads_as_the_label(db_session):
    """Code 4 labelled "5" beside a declared 5 ("Five"). No write path refuses it
    (the endpoint schema, the import config and the service all accept it,
    measured 2026-11-20), and the labelling stores the 4s as ("5", 4.0). So an
    appended "5" is read as the LABEL — the state an identical existing cell
    holds — because the label match comes before the code lookup."""
    db = db_session
    ds, col, user = _import(db, cells=["4", "5"], config={"column_type": "numeric"})
    _label(db, ds, col, user, pairs=((4, "5"), (5, "Five")))
    assert _state(db, col) == {("5", 4.0): 1, ("Five", 5.0): 1}
    appended, _, _ = _append_and_split(db, ds, col, user, ["5", "Five"])
    assert appended == {("5", 4.0): 1, ("Five", 5.0): 1}


def test_a_researcher_scale_map_still_nulls_what_it_does_not_map(db_session):
    """The keep arm is the machine-made primary's alone: a researcher's rule
    (``is_auto_detected`` False, the state ``set_primary`` applies) writes ITS
    output, which need not be the cell's own code (#793) — so a value it does not
    map lands with no number, as before."""
    db = db_session
    ds, col, user = _grades(db)
    rule = RecodeDefinition(
        column_id=col.id, name="Grades I teach", recode_type=RecodeType.SCALE_MAP,
        output_type=OutputType.NUMERIC, mapping=json.dumps({"3": 3, "4": 4}),
        is_primary=True, is_auto_detected=False, sequence_order=0,
    )
    db.add(rule)
    db.flush()
    recompute_primary_value_numeric(db, rule, col.id)
    db.flush()
    assert _state(db, col) == {("3", 3.0): 40, FOUR: 40, ("5", None): 40}
    appended, _, _ = _append_and_split(db, ds, col, user, ["4", "5"])
    assert appended == {FOUR: 1, ("5", None): 1}


# ── Parity with the import, on the fully labelled ORDINAL import ──────────────


LABELS = ["Low", "Mid", "High", "Top"]
CODES = [2, 4, 6, 10]


def _ordinal_import(db):
    """``TestAppendValueLabelParity``'s shape: labelled AT IMPORT, label cells —
    plus one out-of-scale code, to read what the import stores for it."""
    return _import(db, cells=LABELS + ["99"], config={
        "column_type": "ordinal", "scale_labels": LABELS, "scale_values": CODES,
    })


def test_an_out_of_scale_code_lands_as_the_import_stored_it(db_session):
    db = db_session
    ds, col, user = _ordinal_import(db)
    assert _state(db, col).get(("99", None)) == 1, "the import stores 99 with no number"
    appended, _, resp = _append_and_split(db, ds, col, user, ["99", "6"])
    assert appended == {("99", None): 1, ("High", 6.0): 1}, (
        "99 lands as the import stored it; the declared code 6 still meets its label"
    )
    assert resp.unmapped_values == ["99"]


class TestOrdinalResidual1730:
    """Pinned as the RESIDUAL it is, not as a decision: on an ORDINAL column the
    label-format import's primary and ``apply_value_labels``' are identical at
    rest with opposite answers for an undeclared code (see
    ``keeps_unmapped_numbers``), so an editor-labelled ordinal column keeps
    today's append and un-declare behaviour. Change these with #1730."""

    def test_an_appended_undeclared_code_has_no_number(self, db_session):
        db = db_session
        ds, col, user = _grades(db)
        _declare(db, ds, col, user, [{"value": "5"}])
        _label(db, ds, col, user, column_type="ordinal")
        appended, existing, resp = _append_and_split(db, ds, col, user, ["3", "3", "4"])
        assert appended == {THIRD: 2, ("4", None): 1}, "the label match is fixed; the 4 is #1730"
        assert existing == EXISTING_DECLARED, "the declaration side is fixed on ordinal too"
        assert resp.unmapped_values == ["4"], "and the report says so"

    def test_an_un_declared_code_stays_without_a_number(self, db_session):
        # Labels FIRST, so no seeded exclusion decides it (see the test above
        # this class): the recovery's own ordinal rule is what is pinned here.
        db = db_session
        ds, col, user = _grades(db)
        _label(db, ds, col, user, column_type="ordinal")
        _declare(db, ds, col, user, [{"value": "5"}])
        resp = _declare(db, ds, col, user, None)
        db.expire_all()
        assert _state(db, col) == {THIRD: 40, FOUR: 40, ("5", None): 40}
        assert resp.recovered_unmapped == ["5"], "and the report says so"
