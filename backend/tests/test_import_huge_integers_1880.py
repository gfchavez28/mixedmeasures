"""#1880: a whole number too large for a float, in a file, is refused as a sentence — never a 500.

JSON reads a whole number at any size, and ``math.isfinite(10**400)`` RAISES ``OverflowError``
instead of answering, so #1798's finite-number refusal let it escape: the import answered its
generic *"could not be completed"*, and `/validate-import` — which maps only ``ValueError`` to
400 — a bare 500. The same operation in two more readers of a file's numbers: a rating
(``magnitude.finite_rating``, which coerces a non-finite rating to unrated) and a codebook's
declared scale (``magnitude.normalize_scale`` → ``_finite``, whose ``float()`` raised it).
``2**70`` is a whole number a float CAN hold, and still imports (the positive control).
"""
import io
import json
import zipfile

import pytest

from app.models.code import Code
from app.models.dataset import DatasetValue
from app.models.project import Project
from app.services import import_vocabulary as iv
from app.services import magnitude
from app.services import project_portability as pp
from app.services.codebook_exchange import import_codebook_native
from tests.archive_support import archive_extras, archive_payload, write_archive

HUGE = 10 ** 400


def _export(db, tmp_path):
    buf = pp.export_project(db, 1, tmp_path / "docs", tmp_path / "media")
    zf = zipfile.ZipFile(io.BytesIO(buf.getvalue()))
    return json.loads(zf.read("manifest.json")), archive_payload(zf), archive_extras(zf)


@pytest.mark.parametrize("bad", [HUGE, -HUGE], ids=["huge", "negative_huge"])
def test_a_streamed_answer_too_large_for_a_float_refuses_the_file(bfi_session, tmp_path, bad):
    """Through the import's mouth: `dataset_values` is a `.jsonl` member, checked as each
    row is built (`_entity_kwargs`). Before the fix this raised `OverflowError`."""
    db = bfi_session
    manifest, payload, extras = _export(db, tmp_path)
    payload["dataset_values"][0]["value_numeric"] = bad
    path = write_archive(tmp_path / "e.mmproject", manifest, payload, extras)
    before = db.query(Project).count()
    with pytest.raises(ValueError, match="an answer's number") as caught:
        pp.import_project(db, path, tmp_path / "docs", tmp_path / "media", user_id=1)
    db.rollback()
    assert db.query(Project).count() == before
    # The value is SHOWN shortened, never as 401 digits.
    assert len(str(caught.value)) < 400


def test_the_preflight_refuses_one_in_memory_before_any_row_is_built(bfi_session, tmp_path, monkeypatch):
    db = bfi_session
    manifest, payload, extras = _export(db, tmp_path)
    payload["dataset_columns"][0]["numeric_max"] = HUGE
    path = write_archive(tmp_path / "e.mmproject", manifest, payload, extras)
    reached: list[bool] = []
    real = pp._entity_kwargs
    monkeypatch.setattr(pp, "_entity_kwargs", lambda *a, **k: reached.append(True) or real(*a, **k))
    with pytest.raises(ValueError, match="a variable's highest value"):
        pp.import_project(db, path, tmp_path / "docs", tmp_path / "media", user_id=1)
    db.rollback()
    assert reached == []


def test_the_validate_door_refuses_it_as_a_sentence():
    """`/validate-import` asks `refuse_values_every_import_refuses` and maps `ValueError`
    to 400; an `OverflowError` passed it as a 500. Codes are not merge-blanked, so a
    code's scale bound is one every import mode reads."""
    with pytest.raises(ValueError, match="a code's lowest rating"):
        pp.refuse_values_every_import_refuses(
            {"codes": [{"magnitude_min": HUGE}]}, streamed=set())


def test_a_whole_number_a_float_can_hold_still_imports(bfi_session, tmp_path):
    """Positive control: the refusal is about what no Float column can hold, not about
    whole numbers being large — `2**70` imports, as it did before."""
    db = bfi_session
    manifest, payload, extras = _export(db, tmp_path)
    payload["dataset_values"][0]["value_numeric"] = 2 ** 70
    path = write_archive(tmp_path / "ok.mmproject", manifest, payload, extras)
    new_pid, _ = pp.import_project(db, path, tmp_path / "docs", tmp_path / "media", user_id=1)
    assert new_pid
    assert db.query(DatasetValue).filter(DatasetValue.value_numeric == float(2 ** 70)).count() >= 1
    db.rollback()


def test_the_predicate():
    assert iv.finite_number(5) and iv.finite_number(2.5) and iv.finite_number(2 ** 70)
    assert not iv.finite_number(HUGE) and not iv.finite_number(-HUGE)
    assert not iv.finite_number(float("inf")) and not iv.finite_number(float("nan"))


def test_a_rating_too_large_for_a_float_reads_as_unrated():
    """`finite_rating` is the ONE file-side rating coercion (#869 c): a non-finite rating is
    unrated, and so now is one no float can hold — it raised before."""
    assert magnitude.finite_rating(HUGE) is None
    assert magnitude.finite_rating(-HUGE) is None
    assert magnitude.finite_rating(2 ** 70) == float(2 ** 70)
    assert magnitude.finite_rating(0) == 0.0  # a real zero survives (§2)


def test_a_codebook_scale_bound_too_large_for_a_float_is_refused_by_its_gate():
    with pytest.raises(magnitude.MagnitudeError, match="must be between"):
        magnitude.normalize_scale({"min": 0, "max": HUGE, "step": 1})


def test_a_codebook_file_with_such_a_scale_imports_the_code_without_it(db_session):
    """Through the codebook import's mouth: the scale's gate refuses it, so the code lands
    without a scale and the count says so — the designed answer for a malformed scale
    (#869 d), where before the `OverflowError` escaped the import entirely."""
    project = Project(name="P", user_id=1)
    db_session.add(project)
    db_session.flush()
    data = {
        "format_type": "mmcodebook",
        "format_version": 1,
        "categories": [],
        # numeric_id 0 or 1 is read as the universal code and skipped.
        "codes": [{"name": "Joy", "numeric_id": 5, "color": "#123456",
                   "magnitude_scale": {"min": 0, "max": HUGE, "step": 1}}],
    }
    counts = import_codebook_native(db_session, project.id, data)
    db_session.flush()
    assert counts["codes_created"] == 1
    assert counts["scales_imported"] == 0
    landed = db_session.query(Code).filter(Code.project_id == project.id, Code.name == "Joy").one()
    assert magnitude.read_scale(landed) is None
