"""#1798: a number a `.mmproject` gives as Infinity or NaN refuses the import, naming it.

JSON's `Infinity` (and `1e400`) parse to `inf`; the import copied it and SQLite kept it,
after which Starlette's `allow_nan=False` made the dataset's whole Data view answer 500.
The rule is the closed values' (#1722): refuse the whole file, name the field, write
nothing. The checked columns are DERIVED from the models; the columns whose import has
its own designed answer are listed with their reason (`NUMBER_POLICIES`).
"""
import io
import json
import zipfile

import pytest
from sqlalchemy import Float, Numeric

from app.database import Base
from app.models.dataset import DatasetValue
from app.models.project import Project
from app.services import import_vocabulary as iv
from app.services import project_portability as pp
from tests.archive_support import archive_extras, archive_payload, rewrite_as_v6, write_archive


def _export(db, tmp_path):
    buf = pp.export_project(db, 1, tmp_path / "docs", tmp_path / "media")
    zf = zipfile.ZipFile(io.BytesIO(buf.getvalue()))
    return json.loads(zf.read("manifest.json")), archive_payload(zf), archive_extras(zf)


def _project_count(db):
    return db.query(Project).count()


@pytest.mark.parametrize("bad", [float("inf"), float("-inf"), float("nan")])
def test_a_streamed_answer_number_refuses_the_file(bfi_session, tmp_path, bad):
    """v7: `dataset_values` is its own `.jsonl` member, checked as the import builds
    each row (the pre-flight does not read the member a second time)."""
    db = bfi_session
    manifest, payload, extras = _export(db, tmp_path)
    assert payload["dataset_values"], "fixture has values"
    payload["dataset_values"][0]["value_numeric"] = bad
    path = write_archive(tmp_path / "e.mmproject", manifest, payload, extras)
    before = _project_count(db)
    with pytest.raises(ValueError, match="an answer's number"):
        pp.import_project(db, path, tmp_path / "docs", tmp_path / "media", user_id=1)
    db.rollback()
    assert _project_count(db) == before
    assert db.query(DatasetValue).filter(DatasetValue.value_numeric == float("inf")).count() == 0


@pytest.mark.parametrize("bad", ["Infinity", "1e400", "NaN", "3.5", True])
def test_a_number_written_as_text_or_a_bool_refuses_too(bfi_session, tmp_path, bad):
    """SQLite's REAL affinity turns the TEXT `"1e400"` into the same stored `inf`
    (probed by the 11-26c review), so anything that is not a finite number is refused —
    a numeric string too, and a bool, as `magnitude.finite_rating` refuses one."""
    db = bfi_session
    manifest, payload, extras = _export(db, tmp_path)
    payload["dataset_values"][0]["value_numeric"] = bad
    path = write_archive(tmp_path / "e.mmproject", manifest, payload, extras)
    with pytest.raises(ValueError, match="an answer's number"):
        pp.import_project(db, path, tmp_path / "docs", tmp_path / "media", user_id=1)
    db.rollback()


def test_a_score_the_import_never_reads_does_not_refuse_the_file(bfi_session, tmp_path):
    """`row_scores` is never imported (#958 §6), so a v6 file's inline `inf` score
    must not refuse the file — it is in `NUMBER_POLICIES`, not checked."""
    data = {"row_scores": [{"score": float("inf")}], "dataset_values": []}
    iv.refuse_unknown_values_in_file(data)  # does not raise


def test_an_in_memory_row_is_refused_by_the_preflight(bfi_session, tmp_path, monkeypatch):
    """A number column in `project.json` (here a variable's highest value) is refused
    BEFORE anything is written — the pre-flight, ahead of a merge's safety copy."""
    db = bfi_session
    manifest, payload, extras = _export(db, tmp_path)
    payload["dataset_columns"][0]["numeric_max"] = float("inf")
    path = write_archive(tmp_path / "e.mmproject", manifest, payload, extras)

    reached: list[bool] = []
    real = pp._entity_kwargs
    monkeypatch.setattr(pp, "_entity_kwargs",
                        lambda *a, **k: reached.append(True) or real(*a, **k))
    with pytest.raises(ValueError, match="a variable's highest value"):
        pp.import_project(db, path, tmp_path / "docs", tmp_path / "media", user_id=1)
    db.rollback()
    assert reached == [], "the refusal must come before the import builds any row"


def test_a_v6_files_inline_answers_are_refused_before_any_write(bfi_session, tmp_path):
    """A v≤6 file carries every entity inline, so the pre-flight sees the answers too."""
    db = bfi_session
    manifest, payload, extras = _export(db, tmp_path)
    payload["dataset_values"][0]["value_numeric"] = float("nan")
    path = write_archive(tmp_path / "e.mmproject", manifest, payload, extras)
    v6 = rewrite_as_v6(path, tmp_path / "v6.mmproject")
    data = json.loads(zipfile.ZipFile(v6).read("project.json"))
    with pytest.raises(ValueError, match="an answer's number"):
        iv.refuse_unknown_values_in_file(data)


def test_a_finite_file_still_imports(bfi_session, tmp_path):
    """Positive control: the round trip of a real export is untouched."""
    db = bfi_session
    manifest, payload, extras = _export(db, tmp_path)
    path = write_archive(tmp_path / "ok.mmproject", manifest, payload, extras)
    new_pid, _ = pp.import_project(db, path, tmp_path / "docs", tmp_path / "media", user_id=1)
    assert new_pid
    db.rollback()


def _number_columns():
    for table in Base.metadata.sorted_tables:
        for column in table.columns:
            if isinstance(column.type, (Float, Numeric)):
                yield table.name, column.name


def _models_by_table():
    return {m.class_.__tablename__: m.class_ for m in Base.registry.mappers}


def test_every_number_column_is_checked_or_has_a_stated_policy():
    """POPULATION: derived from the metadata, so a new Float column is checked unless
    someone decides otherwise and says why."""
    models = _models_by_table()
    found = list(_number_columns())
    assert len(found) >= 15, found  # the walk has not gone blind
    for table, key in found:
        model = models[table]
        checked = key in iv.checked_number_columns(model)
        policy = (model, key) in iv.NUMBER_POLICIES
        assert checked != policy, (table, key)
        if checked:
            assert (table, key) in iv.NUMBER_PHRASES, f"no words for {table}.{key}"
            assert model in iv.NUMBER_FILE_KEYS.values(), (
                f"{table} has a checked number column the pre-flight cannot find in a file")
    for (model, key), reason in iv.NUMBER_POLICIES.items():
        assert key in model.__table__.columns and reason


def test_the_file_keys_are_keys_the_export_writes(bfi_session, tmp_path):
    """A misnamed key makes the pre-flight skip that entity, silently."""
    _, payload, _ = _export(bfi_session, tmp_path)
    for key in iv.NUMBER_FILE_KEYS:
        assert key in payload, key


def test_the_predicate_discriminates():
    from app.models.dataset import DatasetColumn

    assert iv.non_finite_value(DatasetColumn, {"numeric_max": 5.0}) is None
    assert iv.non_finite_value(DatasetColumn, {"numeric_max": None}) is None
    assert iv.non_finite_value(DatasetColumn, {"numeric_max": float("inf")})[0] == "numeric_max"
