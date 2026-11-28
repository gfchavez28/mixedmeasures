"""#1813 (a) — `/validate-import` refuses a file every in-place import would refuse for its
values, so a merge or overwrite of it stops BEFORE the confirm flow.

#1722's closed-value refusal (and #1798's non-finite numbers) ran only in
`_preflight_import_refusals`, so a merge or overwrite of a refused file went through the whole
confirm flow — coder mapping, code reconcile — and was refused at Run (nothing written; the
2026-11-26b `/codebase-audit`, R1). Now the match branch of `_validate_import_result` reads
`project.json` once (the additions preview read it there already) and asks
`refuse_values_every_import_refuses`.

⚠️ The import asks AFTER a merge blanks its sections, so a value only in a blanked section (a
recode rule) refuses an overwrite and not a merge. Validate does not know the mode, so it asks
of a merge-blanked copy — never stricter than the merge.

Called at `_validate_import_result`, the function the endpoint runs in its worker thread (the
endpoint maps its `ValueError` to 400).
"""
import io
import json
import uuid
import zipfile

import pytest

from app.models.document import Document, SegmentationMode
from app.models.project import Project
from app.models.user import User
from app.routers.project_portability import _validate_import_result
from app.services import project_portability as pp
from app.services.merge_additions import build_merge_additions_preview
from tests.archive_support import archive_extras, archive_payload, write_archive


def _exported(db_session, tmp_path):
    project = Project(user_id=1, name="Mine")
    db_session.add(project)
    db_session.flush()
    db_session.add(Document(
        project_id=project.id, name="d", source_filename="d.txt", source_format="txt",
        segmentation_mode=SegmentationMode.PARAGRAPH,
    ))
    db_session.commit()
    buf = pp.export_project(db_session, project.id, tmp_path / "docs", tmp_path / "media")
    zf = zipfile.ZipFile(io.BytesIO(buf.getvalue()))
    return project, json.loads(zf.read("manifest.json")), archive_payload(zf), archive_extras(zf)


def _validate(db_session, path):
    return _validate_import_result(db_session, path, db_session.get(User, 1))


def test_a_matched_file_with_an_unknown_value_is_refused_at_validate(db_session, tmp_path):
    """The file shares this install's project identity, so merge and overwrite are offered —
    and both would refuse it at Run. Validate says so first, naming the value."""
    _, manifest, payload, extras = _exported(db_session, tmp_path)
    payload["documents"][0]["source_format"] = "x/../../../SECRET.txt"
    path = write_archive(tmp_path / "edited.mmproject", manifest, payload, extras)
    with pytest.raises(ValueError, match="file format"):
        _validate(db_session, path)


def test_CONTROL_the_same_file_unedited_validates_with_its_previews(db_session, tmp_path):
    project, manifest, payload, extras = _exported(db_session, tmp_path)
    path = write_archive(tmp_path / "plain.mmproject", manifest, payload, extras)
    result = _validate(db_session, path)
    assert result["existing_project"] == {"id": project.id, "name": "Mine"}
    # The additions preview took the shared parse and answers as it does reading its own.
    assert result["merge_additions"] == build_merge_additions_preview(db_session, path, project.id)


def test_a_value_only_a_merge_ignores_is_not_refused_at_validate(db_session, tmp_path):
    """A recode rule is a section a merge BLANKS, so its unknown kind refuses an overwrite and
    not a merge. Validate does not know the mode: it must not refuse the merge — and the
    overwrite is still refused at Run, before any write."""
    project, manifest, payload, extras = _exported(db_session, tmp_path)
    payload.setdefault("recode_definitions", []).append({"recode_type": "bogus-kind"})
    path = write_archive(tmp_path / "rule.mmproject", manifest, payload, extras)
    assert _validate(db_session, path)["existing_project"] is not None
    with pytest.raises(ValueError, match="bogus-kind"):
        pp.import_project(db_session, path, tmp_path / "docs", tmp_path / "media", user_id=1,
                          import_mode="overwrite", target_project_id=project.id)


def test_a_file_with_no_local_copy_is_left_to_the_import_as_before(db_session, tmp_path):
    """No match: no merge or overwrite is offered, and the coding copy or "new" import refuses
    at its own first step (unchanged; this entry was about the confirm flow of the two
    in-place modes)."""
    _, manifest, payload, extras = _exported(db_session, tmp_path)
    other = str(uuid.uuid4())
    manifest["project_uuid"] = other
    payload["project"]["project_uuid"] = other
    payload["documents"][0]["source_format"] = "x/../../../SECRET.txt"
    path = write_archive(tmp_path / "elsewhere.mmproject", manifest, payload, extras)
    assert _validate(db_session, path)["existing_project"] is None
    with pytest.raises(ValueError, match="file format"):
        pp.import_project(db_session, path, tmp_path / "docs", tmp_path / "media", user_id=1)


def test_the_merge_blanking_is_one_list_read_by_the_import_and_by_validate():
    """`import_project` and the validate refusal blank through one function, so the two cannot
    disagree about what a merge leaves out."""
    import inspect
    src = inspect.getsource(pp.import_project)
    assert "blank_for_merge(data)" in src
    assert '"recode_definitions", "analysis_domains"' not in src  # the inline tuple is gone
    data = {"recode_definitions": [{"recode_type": "x"}], "documents": [{}]}
    pp.refuse_values_every_import_refuses(data, streamed=set())   # a merge ignores the rule
    assert data["recode_definitions"] == [{"recode_type": "x"}]   # the caller's data untouched


def test_an_inline_copy_the_import_never_reads_is_not_refused_at_validate(db_session, tmp_path):
    """The review's find: from v7 the import reads `dataset_values` from its `.jsonl` member,
    never an inline list in `project.json`, so an inline copy holding *Infinity* (hand-edited —
    no export writes one) must not refuse a file every mode would import. Its control: the
    same list in a v≤6-shaped file (no member) IS what the import reads, and is refused."""
    _, manifest, payload, extras = _exported(db_session, tmp_path)
    bad = [{"_original_id": 1, "row_id": 1, "column_id": 1, "value_numeric": float("inf")}]
    # A v7 archive: the members exist, and the stray inline list rides `project.json`.
    path = write_archive(tmp_path / "v7.mmproject", manifest, payload, extras)
    import zipfile as _z
    with _z.ZipFile(path) as zf:
        members = {n: zf.read(n) for n in zf.namelist()}
    doc = json.loads(members["project.json"])
    doc["dataset_values"] = bad
    members["project.json"] = json.dumps(doc).encode()
    with _z.ZipFile(path, "w") as zf:
        for name, body in members.items():
            zf.writestr(name, body)
    assert "dataset_values" in pp.streamed_entity_keys(path)
    assert _validate(db_session, path)["existing_project"] is not None
    # Control: no member — the inline list is the import's own, and is refused.
    pp_data = {"dataset_values": bad}
    with pytest.raises(ValueError):
        pp.refuse_values_every_import_refuses(pp_data, streamed=set())
