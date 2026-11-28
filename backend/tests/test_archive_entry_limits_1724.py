"""#1724 — an archive entry read WHOLE is refused, on its declared size, before it is read.

PROBED on 1.7.0: a 1 MB `.mmproject` declaring a 1 GB manifest took validation from
71 MB to 2,122 MB; a 1 MB Word file and a 1 MB workbook did the same. The limits and the
measurements behind them are in `services/archive_safety.py`.

The real constants are used where a fixture of that size is cheap (a padded manifest
compresses to a few KB); elsewhere the limit is lowered for the test.
"""
import io
import json
import zipfile

import pytest

from app.models.project import Project
from app.services import archive_safety as safety
from app.services import project_portability as pp
from tests.archive_support import archive_extras, archive_payload, write_archive


def _zip(members: dict[str, bytes]) -> bytes:
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as z:
        for name, blob in members.items():
            z.writestr(name, blob)
    return buf.getvalue()


def test_the_bounded_read_refuses_one_byte_over_and_reads_at_the_limit():
    zf = zipfile.ZipFile(io.BytesIO(_zip({"a": b"x" * 100})))
    assert safety.read_entry_bounded(zf, "a", limit=100) == b"x" * 100
    with pytest.raises(safety.ArchiveEntryTooLargeError, match="most this version reads"):
        safety.read_entry_bounded(zf, "a", limit=99)
    with pytest.raises(KeyError):  # a missing entry still raises as zf.read does
        safety.read_entry_bounded(zf, "missing", limit=99)


def test_choosing_a_project_file_with_an_oversized_manifest_is_refused(tmp_path):
    manifest = {"format_type": "mmproject", "format_version": 8,
                "pad": "x" * (safety.MAX_MANIFEST_ENTRY_BYTES + 1)}
    path = tmp_path / "big.mmproject"
    path.write_bytes(_zip({"manifest.json": json.dumps(manifest).encode(),
                           "project.json": b"{}"}))
    with pytest.raises(safety.ArchiveEntryTooLargeError, match="manifest.json"):
        pp.validate_project_file(path)


def test_an_oversized_project_json_is_refused_at_import(db_session, tmp_path, monkeypatch):
    project = Project(user_id=1, name="src")
    db_session.add(project)
    db_session.flush()
    buf = pp.export_project(db_session, project.id, tmp_path / "docs", tmp_path / "media")
    zf = zipfile.ZipFile(io.BytesIO(buf.getvalue()))
    path = write_archive(tmp_path / "p.mmproject", json.loads(zf.read("manifest.json")),
                         archive_payload(zf), archive_extras(zf))
    monkeypatch.setattr(pp, "MAX_PROJECT_JSON_ENTRY_BYTES", 10)
    before = db_session.query(Project).count()
    with pytest.raises(safety.ArchiveEntryTooLargeError, match="project.json"):
        pp.import_project(db_session, path, tmp_path / "docs", tmp_path / "media", user_id=1)
    assert db_session.query(Project).count() == before


def test_an_oversized_merge_preview_falls_back_to_the_projection(db_session, tmp_path, monkeypatch):
    """The entry is DERIVED: oversized, it is read as absent (never trusted, never fatal)."""
    project = Project(user_id=1, name="src")
    db_session.add(project)
    db_session.flush()
    buf = pp.export_project(db_session, project.id, tmp_path / "docs", tmp_path / "media")
    zf = zipfile.ZipFile(io.BytesIO(buf.getvalue()))
    extras = archive_extras(zf)
    planted = json.loads(extras["merge_preview.json"])
    planted["coders"].append({"username": "PLANTED-ONLY-IN-THE-ENTRY"})
    extras["merge_preview.json"] = json.dumps(planted).encode()
    path = write_archive(tmp_path / "p.mmproject", json.loads(zf.read("manifest.json")),
                         archive_payload(zf), extras)
    monkeypatch.setattr(pp, "MAX_MERGE_PREVIEW_ENTRY_BYTES", 10)
    with zipfile.ZipFile(path) as z:
        inputs = pp._merge_preview_inputs(z)
    assert "PLANTED-ONLY-IN-THE-ENTRY" not in json.dumps(inputs)


def test_a_backup_with_an_oversized_manifest_is_refused_in_the_backups_own_words(tmp_path):
    from app.services.backup import BackupDamaged, validate_backup

    path = tmp_path / "auto_20260101_000000.mmbackup"
    path.write_bytes(_zip({"manifest.json": b'{"pad":"' + b"x" * (safety.MAX_MANIFEST_ENTRY_BYTES + 1) + b'"}',
                           "database.db": b""}))
    with pytest.raises(BackupDamaged, match="manifest.json could not be read") as err:
        validate_backup(path, expansion_limit=None)
    # The CAUSE is the size, decided before the read — not the parse of a 1 MB string
    # (which this fixture's shape would also fail, so the sentence alone proves nothing).
    assert isinstance(err.value.__cause__, safety.ArchiveEntryTooLargeError)


def _docx_bytes(paragraph_text: str) -> bytes:
    import docx

    d = docx.Document()
    d.add_paragraph(paragraph_text)
    out = io.BytesIO()
    d.save(out)
    return out.getvalue()


def test_a_word_file_with_an_oversized_part_is_refused_before_python_docx_reads_it(monkeypatch):
    from app.services.document_import import extract_text_from_docx

    content = _docx_bytes("hello " * 2000)
    monkeypatch.setattr(safety, "MAX_WORD_PART_BYTES", 5000)
    with pytest.raises(ValueError, match="word/document.xml") as err:
        extract_text_from_docx(content)
    assert "could not be read as a Word document" not in str(err.value)  # the size is said


def test_an_ordinary_word_file_still_reads():
    from app.services.document_import import extract_text_from_docx

    assert extract_text_from_docx(_docx_bytes("hello")).paragraphs


def test_a_workbook_with_an_oversized_part_is_refused_before_openpyxl_reads_it(monkeypatch):
    import openpyxl
    from app.services.dataset_import import XlsxImportError, describe_xlsx

    wb = openpyxl.Workbook()
    wb.active.append(["h"])
    wb.active.append(["v" * 20000])
    out = io.BytesIO()
    wb.save(out)
    monkeypatch.setattr(safety, "MAX_WORKBOOK_PART_BYTES", 5000)
    with pytest.raises(XlsxImportError, match="can't be imported"):
        describe_xlsx(out.getvalue())


def test_content_that_is_not_a_zip_is_left_to_the_library():
    assert safety.oversized_part(b"not a zip at all", limit=1) is None
