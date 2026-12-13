"""#1878: a non-finite number INSIDE a text column holding JSON refuses the import, naming it.

#1798 refused `Infinity` / `NaN` in the number columns, which the model's types find. A
column like a variable's `scale_values` or a code's `magnitude_labels` is TEXT holding JSON:
the import copied the string, and the app's readers parse it with Python's `json`, which
reads `Infinity`, `NaN` and `1e400` as numbers no response can carry — so the dataset's Data
view, or every code list in the project, then answered 500 (the 2026-12-06c audit's probe).

The rule is #1798's: refuse the whole file, name the field, write nothing. The population is
DERIVED — every String/Text/JSON column — less the columns that hold a source's own words
(`JSON_TEXT_POLICIES`), where a value that happens to parse as JSON is still just text.
"""
import io
import json
import zipfile

import pytest
from sqlalchemy import JSON, String, Text

from app.database import Base
from app.models.code import Code
from app.models.dataset import DatasetColumn, DatasetValue
from app.models.project import Project
from app.models.segment import Segment
from app.services import import_vocabulary as iv
from app.services import project_portability as pp
from tests.archive_support import archive_extras, archive_payload, write_archive

BAD = ["Infinity", "-Infinity", "NaN", "1e400"]


def _export(db, tmp_path):
    buf = pp.export_project(db, 1, tmp_path / "docs", tmp_path / "media")
    zf = zipfile.ZipFile(io.BytesIO(buf.getvalue()))
    return json.loads(zf.read("manifest.json")), archive_payload(zf), archive_extras(zf)


def _add_rated_code(db):
    db.add(Code(
        project_id=1, numeric_id=901, name="Engagement (1878)",
        magnitude_min=1.0, magnitude_max=5.0,
        magnitude_labels=json.dumps([{"value": 3, "label": "mid"}]),
    ))
    db.flush()


def _import(db, tmp_path, manifest, payload, extras, name="e.mmproject"):
    path = write_archive(tmp_path / name, manifest, payload, extras)
    return pp.import_project(db, path, tmp_path / "docs", tmp_path / "media", user_id=1)


@pytest.mark.parametrize("bad", BAD)
def test_a_variables_scale_values_refuse_the_file(bfi_session, tmp_path, bad):
    """The audit's first arm: `GET …/datasets/{id}/data` answered 500 afterwards."""
    db = bfi_session
    manifest, payload, extras = _export(db, tmp_path)
    payload["dataset_columns"][0]["scale_values"] = f"[{bad}, 2, 3, 4, 5]"
    before = db.query(Project).count()
    with pytest.raises(ValueError, match="a variable's scale values"):
        _import(db, tmp_path, manifest, payload, extras)
    db.rollback()
    assert db.query(Project).count() == before


@pytest.mark.parametrize("bad", BAD)
def test_a_codes_rating_labels_refuse_the_file(bfi_session, tmp_path, bad):
    """The audit's second arm: `list_codes` answered 500 — every page listing the codes."""
    db = bfi_session
    _add_rated_code(db)
    manifest, payload, extras = _export(db, tmp_path)
    code = next(c for c in payload["codes"] if c["name"] == "Engagement (1878)")
    code["magnitude_labels"] = f'[{{"value": {bad}, "label": "mid"}}]'
    with pytest.raises(ValueError, match="a code's rating labels"):
        _import(db, tmp_path, manifest, payload, extras)
    db.rollback()


def test_the_sentence_names_the_token_as_the_file_wrote_it(bfi_session, tmp_path):
    db = bfi_session
    manifest, payload, extras = _export(db, tmp_path)
    payload["dataset_columns"][0]["scale_values"] = "[1, 1e400]"
    with pytest.raises(ValueError) as caught:
        _import(db, tmp_path, manifest, payload, extras)
    db.rollback()
    assert "“1e400”" in str(caught.value)
    assert "Nothing was imported." in str(caught.value)


def test_a_nested_value_deep_in_a_json_document_is_found(bfi_session, tmp_path):
    """Anywhere in the document — here a canvas-shaped object two levels down — not only a
    top-level list."""
    data = {"canvas_themes": [{"content": json.dumps({"type": "doc"})[:-1] + ', "x": [{"y": NaN}]}'}]}
    with pytest.raises(ValueError, match="a canvas section's content"):
        iv.refuse_unknown_values_in_file(data)


def test_the_preflight_refuses_before_any_row_is_built(bfi_session, tmp_path, monkeypatch):
    """`dataset_columns` is in `project.json`, so the refusal comes before the import builds
    a row — ahead of a merge's or an overwrite's safety copy (#1150 a)."""
    db = bfi_session
    manifest, payload, extras = _export(db, tmp_path)
    payload["dataset_columns"][0]["scale_values"] = "[NaN]"
    reached: list[bool] = []
    real = pp._entity_kwargs
    monkeypatch.setattr(pp, "_entity_kwargs", lambda *a, **k: reached.append(True) or real(*a, **k))
    with pytest.raises(ValueError, match="a variable's scale values"):
        _import(db, tmp_path, manifest, payload, extras)
    db.rollback()
    assert reached == []


def test_the_preflight_walks_the_models_1798_did_not_list():
    """A saved chart's settings (`materials`, outside #1798's `NUMBER_FILE_KEYS`) and a
    one-object key (`project`, whose `category_level_names` is a JSON column, read parsed)."""
    with pytest.raises(ValueError, match="a saved chart's settings"):
        iv.refuse_unknown_values_in_file({"materials": [{"config": '{"y_max": Infinity}'}]})
    with pytest.raises(ValueError, match="category_level_names"):
        iv.refuse_unknown_values_in_file({"project": {"category_level_names": ["Theme", float("nan")]}})
    iv.refuse_unknown_values_in_file({  # positive control: finite, in both shapes
        "materials": [{"config": '{"y_max": 5.5}'}],
        "project": {"category_level_names": ["Theme", "Sub-theme"]},
    })


def test_the_row_backstop_refuses_a_column_the_preflight_does_not_walk(bfi_session):
    """`_entity_kwargs` asks the same question of every row it builds, so a model the
    pre-flight does not walk (here a code application's `origin_context`) is refused too."""
    from app.models.code_application import CodeApplication
    with pytest.raises(ValueError, match="origin_context"):
        pp._entity_kwargs(CodeApplication, {"origin_context": '{"magnitude": Infinity}'})


def test_a_finite_json_document_still_imports(bfi_session, tmp_path):
    """Positive control: a fraction, a negative and a nested object are numbers, not refusals."""
    db = bfi_session
    _add_rated_code(db)
    manifest, payload, extras = _export(db, tmp_path)
    payload["dataset_columns"][0]["scale_values"] = "[-1, 0, 2.5, 1e300]"
    code = next(c for c in payload["codes"] if c["name"] == "Engagement (1878)")
    code["magnitude_labels"] = '[{"value": 2.5, "label": "mid", "extra": {"n": [1, 2]}}]'
    new_pid, _ = _import(db, tmp_path, manifest, payload, extras, name="ok.mmproject")
    assert new_pid
    db.rollback()


def test_a_survey_answer_or_a_passage_that_reads_as_json_is_still_just_text(bfi_session, tmp_path):
    """A respondent may type `[NaN]`, and a transcript line may read `{"x": Infinity}`: those
    are a source's own words, never parsed — so they import as written (`JSON_TEXT_POLICIES`)."""
    db = bfi_session
    manifest, payload, extras = _export(db, tmp_path)
    payload["dataset_values"][0]["value_text"] = "[NaN]"
    new_pid, _ = _import(db, tmp_path, manifest, payload, extras, name="answer.mmproject")
    assert new_pid
    assert db.query(DatasetValue).filter(DatasetValue.value_text == "[NaN]").count() >= 1
    db.rollback()
    iv.refuse_non_finite_values(Segment, {"text": '{"x": Infinity}'})  # does not raise


def test_text_that_is_not_json_is_not_read_as_json():
    """`[inaudible]` opens like JSON and is not; a parse failure is not this check's business."""
    for text in ["[inaudible] yes", "{not json", "[1, 2", "Infinity", "NaN"]:
        assert iv.non_finite_json(text) is None


# ── The population ──────────────────────────────────────────────────────────

def _text_columns():
    for table in Base.metadata.sorted_tables:
        for column in table.columns:
            if isinstance(column.type, (String, Text, JSON)):
                yield table.name, column.name


def test_every_text_column_is_checked_or_has_a_stated_policy():
    """Every String/Text/JSON column of every model the import builds is checked unless
    `JSON_TEXT_POLICIES` says why not — derived, so a new JSON column is checked by default."""
    models = {m.class_.__tablename__: m.class_ for m in Base.registry.mappers}
    checked = set()
    for table, key in _text_columns():
        model = models[table]
        if key in iv.checked_json_columns(model):
            checked.add((table, key))
        else:
            assert (model, key) in iv.JSON_TEXT_POLICIES, f"{table}.{key} is neither checked nor exempt"
    # Population self-check: the audit's two columns are among the checked ones.
    assert {("dataset_columns", "scale_values"), ("codes", "magnitude_labels")} <= checked
    assert len(checked) > 50


def test_every_policy_and_phrase_names_a_real_text_column():
    for model, key in iv.JSON_TEXT_POLICIES:
        assert key in Base.metadata.tables[model.__tablename__].columns, (model, key)
    tables = set(_text_columns())
    for table, key in iv.JSON_TEXT_PHRASES:
        assert (table, key) in tables, (table, key)


def test_the_file_keys_the_preflight_walks_are_keys_the_export_writes(bfi_session, tmp_path):
    _manifest, payload, _extras = _export(bfi_session, tmp_path)
    for key in iv.JSON_FILE_KEYS:
        assert key in payload, key


def test_the_predicate_discriminates():
    """Falsifier: each non-finite spelling is found, and each finite one is not."""
    for bad in BAD:
        assert iv.non_finite_json(f"[{bad}]") == bad
        assert iv.non_finite_json(f'{{"a": {{"b": [{bad}]}}}}') == bad
    for good in ["[1, -2, 3.5, 1e300]", '{"a": null, "b": [true, "Infinity"]}', "[]", "{}"]:
        assert iv.non_finite_json(good) is None
