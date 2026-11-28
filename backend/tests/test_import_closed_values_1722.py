"""#1722 / #1723 — a `.mmproject` value outside a closed column's list is refused, whole.

#1722: an unknown ENUM value imported with a 200, then the project list answered 500 and
the project could not be deleted. #1723: a FORMAT string became a path component and
*Open original* served a file outside the data folder. Both were PROBED on 1.7.0
(the full audit's probes, kept in the private notes).

The population is DERIVED (`import_vocabulary.closed_vocabulary` reads every Enum column
off the models), so a new closed column fails here until the file check reaches it.
"""
import asyncio
import io
import json
import zipfile
from types import SimpleNamespace

import pytest
from fastapi import HTTPException

from app.database import Base
from app.models.conversation import MEDIA_FORMATS, VIDEO_FORMATS
from app.models.document import DOCUMENT_SOURCE_FORMATS, Document, SegmentationMode
from app.models.project import Project
from app.config import get_backup_dir
from app.services import import_vocabulary as iv
from app.services import media_storage
from app.services import project_portability as pp
from tests.archive_support import archive_extras, archive_payload, write_archive


def _closed_columns():
    """Every (model, attribute, allowed) the check covers, from the mappers."""
    out = []
    for mapper in Base.registry.mappers:
        for key, allowed in iv.closed_vocabulary(mapper.class_).items():
            out.append((mapper.class_, key, allowed))
    return sorted(out, key=lambda t: (t[0].__tablename__, t[1]))


CLOSED = _closed_columns()
CLOSED_IDS = [f"{m.__tablename__}.{k}" for m, k, _ in CLOSED]
KEY_FOR = {model: key for key, model in iv.FILE_KEYS.items()}


def test_the_derived_population_is_the_one_we_know():
    """Population self-check: a walk that found nothing would pass every test below."""
    found = {(m.__tablename__, k) for m, k, _ in CLOSED}
    assert found >= {
        ("projects", "status"), ("conversations", "status"),
        ("conversations", "media_format"), ("observations", "media_format"),
        ("documents", "source_format"), ("documents", "segmentation_mode"),
        ("dataset_columns", "column_type"),
        ("recode_definitions", "recode_type"), ("recode_definitions", "output_type"),
    }


@pytest.mark.parametrize("model,key,allowed", CLOSED, ids=CLOSED_IDS)
def test_every_closed_column_is_reached_by_the_file_check_and_has_words(model, key, allowed):
    assert model in KEY_FOR, (
        f"{model.__tablename__}.{key} is a closed column but import_vocabulary.FILE_KEYS "
        "does not say where its rows sit in project.json, so the pre-flight cannot refuse "
        "an unknown value before the import writes. Add its key, or (if a project file "
        "never carries this model) record why here."
    )
    assert (model.__tablename__, key) in iv.PHRASES, "give the column its words in PHRASES"


@pytest.mark.parametrize("model,key,allowed", CLOSED, ids=CLOSED_IDS)
def test_the_file_check_refuses_an_unknown_value_and_names_it(model, key, allowed):
    row = {key: "not-a-real-value"}
    data = {KEY_FOR[model]: row if KEY_FOR[model] == "project" else [row]}
    with pytest.raises(ValueError) as err:
        iv.refuse_unknown_values_in_file(data)
    assert "not-a-real-value" in str(err.value)
    assert iv.PHRASES[(model.__tablename__, key)] in str(err.value)
    # …and a value on the list passes (the check is not refusing everything).
    ok = {key: sorted(allowed)[0]}
    iv.refuse_unknown_values_in_file({KEY_FOR[model]: ok if KEY_FOR[model] == "project" else [ok]})


@pytest.mark.parametrize("model,key,allowed", CLOSED, ids=CLOSED_IDS)
def test_the_row_builder_refuses_it_too(model, key, allowed):
    """The backstop: every row either insert path builds goes through `_entity_kwargs`."""
    with pytest.raises(ValueError, match="doesn't recognise"):
        pp._entity_kwargs(model, {key: "not-a-real-value"})


def test_the_legacy_column_types_still_import():
    """An older build wrote `open_short` / `open_long`; the import translates them."""
    iv.refuse_unknown_values_in_file({"dataset_columns": [{"column_type": "open_short"},
                                                          {"column_type": "open_long"}]})


def test_the_format_lists_match_the_seams_that_write_them():
    from app.routers.documents import _CONTENT_TYPES
    from app.routers.media import MEDIA_MIME

    assert MEDIA_FORMATS == frozenset(MEDIA_MIME)
    assert VIDEO_FORMATS <= MEDIA_FORMATS
    assert DOCUMENT_SOURCE_FORMATS == frozenset(_CONTENT_TYPES)


# ── At the pipeline's mouth: a real export, edited, through `import_project` ─────────

def _exported(db_session, tmp_path):
    project = Project(user_id=1, name="src")
    db_session.add(project)
    db_session.flush()
    db_session.add(Document(
        project_id=project.id, name="d", source_filename="d.txt", source_format="txt",
        segmentation_mode=SegmentationMode.PARAGRAPH,
    ))
    db_session.flush()
    buf = pp.export_project(db_session, project.id, tmp_path / "docs", tmp_path / "media")
    zf = zipfile.ZipFile(io.BytesIO(buf.getvalue()))
    return project, json.loads(zf.read("manifest.json")), archive_payload(zf), archive_extras(zf)


def test_an_unknown_project_status_is_refused_before_anything_is_written(db_session, tmp_path):
    _, manifest, payload, extras = _exported(db_session, tmp_path)
    payload["project"]["status"] = "bogus-status"
    path = write_archive(tmp_path / "edited.mmproject", manifest, payload, extras)
    before = db_session.query(Project).count()
    with pytest.raises(ValueError, match="bogus-status"):
        pp.import_project(db_session, path, tmp_path / "docs", tmp_path / "media", user_id=1)
    assert db_session.query(Project).count() == before


def test_a_path_in_a_document_format_is_refused_before_the_safety_copy(db_session, tmp_path):
    """An OVERWRITE writes a safety copy first; the refusal comes before it (#1150 a)."""
    project, manifest, payload, extras = _exported(db_session, tmp_path)
    payload["documents"][0]["source_format"] = "x/../../../SECRET.txt"
    path = write_archive(tmp_path / "edited.mmproject", manifest, payload, extras)
    copies = set(get_backup_dir().glob("*.mmproject")) if get_backup_dir().exists() else set()
    with pytest.raises(ValueError, match="file format"):
        pp.import_project(db_session, path, tmp_path / "docs", tmp_path / "media", user_id=1,
                          import_mode="overwrite", target_project_id=project.id)
    after = set(get_backup_dir().glob("*.mmproject")) if get_backup_dir().exists() else set()
    assert after == copies


# ── #1723: the path builders refuse a format we never store ──────────────────────────

@pytest.mark.parametrize("fmt", [None, "", "x/../../../SECRET.txt", "..", "mp3/../x", "MP3"])
def test_the_recording_path_builder_has_no_path_for_an_unknown_format(fmt):
    assert media_storage.original_file_name(fmt) is None
    assert media_storage.original_media_path(1, media_storage.CONVERSATION, 1, fmt) is None
    assert media_storage.media_file_stat(1, media_storage.CONVERSATION, 1, fmt) == (None, None)


def test_every_stored_recording_format_has_its_file_name():
    for fmt in MEDIA_FORMATS:
        assert media_storage.original_file_name(fmt) == f"original.{fmt}"


def _outside_file_reachable_by(base, climb_from_parts: int):
    """A secret beside the data folder, and the traversal string that reaches it."""
    secret = base.parent / "SECRET_OUTSIDE.txt"
    secret.write_text("TOP-SECRET")
    return secret, "x/" + "../" * climb_from_parts + "SECRET_OUTSIDE.txt"


def test_a_stored_traversal_format_never_streams_an_outside_file(tmp_path, monkeypatch):
    """A row an older build imported still carries the string; the stream refuses it."""
    from app.routers import media as media_router

    data = tmp_path / "data"
    monkeypatch.setattr(media_storage, "get_media_dir", lambda: data / "media")
    owner_dir = media_storage.media_owner_dir(7, media_storage.CONVERSATION, 3)
    (owner_dir / "original.x").mkdir(parents=True)
    # media/7/3/original.x → up five reaches tmp_path, beside `data`.
    secret, fmt = _outside_file_reachable_by(data, 5)
    assert (owner_dir / f"original.{fmt}").resolve() == secret.resolve()  # the probe holds
    owner = SimpleNamespace(id=3, media_filename="a.mp3", media_format=fmt)
    with pytest.raises(HTTPException) as err:
        media_router.stream_recording(7, owner, media_storage.CONVERSATION)
    assert err.value.status_code == 404


def test_a_stored_traversal_format_never_serves_an_outside_document(db_session, tmp_path, monkeypatch):
    from app.routers import documents as documents_router

    project = Project(user_id=1, name="p")
    db_session.add(project)
    db_session.flush()
    doc = Document(project_id=project.id, name="d", source_filename="d.txt",
                   source_format="txt", segmentation_mode=SegmentationMode.PARAGRAPH)
    db_session.add(doc)
    db_session.flush()
    docs = tmp_path / "data" / "documents"
    monkeypatch.setattr(documents_router, "get_documents_dir", lambda: docs)
    doc_dir = docs / str(project.id) / str(doc.id)
    (doc_dir / "original.x").mkdir(parents=True)
    # documents/{pid}/{id}/original.x → up five reaches tmp_path, beside `data`.
    secret, fmt = _outside_file_reachable_by(tmp_path / "data", 5)
    assert (doc_dir / f"original.{fmt}").resolve() == secret.resolve()
    # Written the way an older build's import wrote it — around today's import check.
    db_session.execute(Document.__table__.update().where(Document.id == doc.id)
                       .values(source_format=fmt))
    db_session.expire_all()
    user = SimpleNamespace(id=1)
    with pytest.raises(HTTPException) as err:
        asyncio.run(documents_router.get_original_file(project.id, doc.id, user, db_session))
    assert err.value.status_code == 404
