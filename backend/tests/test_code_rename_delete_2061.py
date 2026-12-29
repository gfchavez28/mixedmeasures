"""A code can be renamed, and one nobody has used can be deleted (#1774, #2061, #924).

What each half could get wrong without a sound:

- **The rename** leaves the old name standing in the participant table (#924), or takes a
  heading the researcher wrote, or breaks a formula, which names its columns by their words.
- **The delete** takes a code something still names. Only the coding has a foreign key, and it
  CASCADES; everything else would be left pointing at nothing. So the places that can name a
  code are a POPULATION here, read from the models and the two JSON vocabularies, and each is
  either refused below or left out with its reason.
"""
from __future__ import annotations

import asyncio
import json
from types import SimpleNamespace

import pytest
from fastapi import HTTPException
from sqlalchemy import text
from starlette.testclient import TestClient

from app.database import Base, SessionLocal, engine
from app.main import app
from app.models.audit import AuditEntry
from app.models.canvas import Canvas, CanvasTheme
from app.models.code import Code
from app.models.code_application import CodeApplication
from app.models.code_equivalence_group import CodeEquivalenceGroup
from app.models.code_set import CodeSet
from app.models.coding_mark import CodingMark
from app.models.dataset import ColumnType, DatasetColumn
from app.models.materials import Material, MaterialCollection
from app.models.memo import Memo
from app.models.metric import MetricDefinition
from app.models.project import Project
from app.models.user import User
from app.routers import codes as codes_router
from app.routers.codes import delete_code, update_code
from app.schemas.code import CodeUpdate
from app.services import code_uses as cu
from app.services import joint_display_node as jd
from app.services import magnitude, material_config
from app.services.computed_columns import evaluate_computed_column
from app.services.managed_spec import MANAGED_SPEC_KINDS, CODELESS_SPEC_KINDS, code_column_heading
from tests.test_code_variables import DANA, SAM, Study


@pytest.fixture
def study(db_session):
    return Study(db_session)


def _user(study, uid=DANA):
    return study.db.get(User, uid)


def rename(study, code, name):
    return asyncio.run(update_code(
        study.pid, code.id, CodeUpdate(name=name), user=_user(study), db=study.db))


def remove(study, code, pid=None):
    return delete_code(pid or study.pid, code.id, user=_user(study), db=study.db)


def refusal(study, code) -> str:
    """The refusal's words, and that the code is still there after it."""
    code_id = code.id
    with pytest.raises(HTTPException) as caught:
        remove(study, code)
    assert caught.value.status_code == 409
    study.db.expire_all()
    assert study.db.get(Code, code_id) is not None
    return caught.value.detail


# ── The rename and the participant table (#924) ──────────────────────────────


def _with_a_table(study):
    """Trust is a code variable AND rated, so it heads three columns; Workload heads one."""
    magnitude.write_scale(study.trust, magnitude.normalize_scale({"min": 0, "max": 4, "step": 1}))
    study.db.flush()
    study.put(study.trust, study.workload)
    study.refresh()
    assert {"Trust (code)", "Trust (score)", "Trust (rated passages)",
            "Workload (code)", "Fully coded"} <= set(study.columns())


def test_a_rename_reaches_every_column_about_the_code_and_no_other(study):
    _with_a_table(study)
    rename(study, study.trust, "Confidence")
    headings = set(study.columns())
    assert {"Confidence (code)", "Confidence (score)", "Confidence (rated passages)",
            "Workload (code)", "Fully coded"} <= headings
    assert not [h for h in headings if h.startswith("Trust")]
    # It lasts: the refresh finds its columns by code, never by heading, and adds no second set.
    study.refresh()
    assert set(study.columns()) == headings


def test_a_heading_the_researcher_wrote_is_left_alone(study):
    _with_a_table(study)
    study.columns()["Trust (score)"].column_text = "Trust, 0 to 4"
    study.columns()["Trust (code)"].column_name = "trust_yn"
    study.db.commit()
    rename(study, study.trust, "Confidence")
    columns = study.columns()
    assert "Trust, 0 to 4" in columns
    # A SHORT name is theirs too, and does not stop the heading under it from following.
    assert columns["Confidence (code)"].column_name == "trust_yn"


def test_another_codes_column_with_the_same_words_is_left_alone(study):
    _with_a_table(study)
    study.columns()["Workload (code)"].column_text = "Trust (code)"
    study.db.commit()
    rename(study, study.trust, "Confidence")
    assert {"Trust (code)", "Confidence (code)"} <= set(study.columns())


def test_a_column_a_formula_is_built_on_keeps_its_heading_and_the_formula_works(study):
    _with_a_table(study)
    source = study.columns()["Trust (score)"]
    computed = study.add(DatasetColumn(
        dataset_id=study.table.id, column_text="Doubled", column_type=ColumnType.NUMERIC,
        sequence_order=90, display_order=90, source="computed",
        expression="[Trust (score)] * 2", depends_on_column_ids=json.dumps([source.id])))
    study.db.commit()
    rename(study, study.trust, "Confidence")
    assert "Trust (score)" in study.columns()
    assert "Confidence (code)" in study.columns()   # …and only that one is held back
    evaluate_computed_column(study.db, computed)    # raised "Unknown column" otherwise


def test_a_rename_marks_a_saved_result_built_on_the_column(study):
    _with_a_table(study)
    columns = study.columns()
    on_trust, on_workload = (study.add(MetricDefinition(
        project_id=study.pid, name=h, metric_type="frequency_distribution", config="{}",
        input_source_type="dataset_column", input_source_id=columns[h].id, stale=False))
        for h in ("Trust (code)", "Workload (code)"))
    study.db.commit()
    rename(study, study.trust, "Confidence")
    study.db.expire_all()
    assert (on_trust.stale, on_workload.stale) == (True, False)


def test_an_edit_that_keeps_the_name_touches_no_heading(study, monkeypatch):
    _with_a_table(study)
    monkeypatch.setattr(codes_router, "relabel_code_columns",
                        lambda *a: pytest.fail("asked to relabel"))
    asyncio.run(update_code(study.pid, study.trust.id, CodeUpdate(color="#112233"),
                            user=_user(study), db=study.db))
    rename(study, study.trust, "Trust")


def test_a_project_with_no_participant_table_renames(study):
    assert rename(study, study.trust, "Confidence").name == "Confidence"


def test_every_kind_of_column_about_a_code_has_a_heading():
    """POPULATION: a new kind with no suffix would raise in the rename of a real project."""
    for kind in MANAGED_SPEC_KINDS - CODELESS_SPEC_KINDS:
        assert code_column_heading("Trust", kind).startswith("Trust (")


# ── Deleting an unused code ──────────────────────────────────────────────────


def test_an_unused_code_is_deleted_and_the_trail_keeps_its_name(study):
    code_id = study.workload.id
    assert remove(study, study.workload)["deleted_id"] == code_id
    study.db.expire_all()
    assert study.db.get(Code, code_id) is None
    assert study.db.get(Code, study.trust.id) is not None
    entry = study.db.query(AuditEntry).filter(
        AuditEntry.entity_type == "code", AuditEntry.action == "deleted").one()
    assert (entry.entity_id, json.loads(entry.details)["name"]) == (code_id, "Workload")


def test_one_that_was_switched_off_can_go_too(study):
    study.workload.is_active = False
    study.db.commit()
    remove(study, study.workload)


def test_a_universal_code_and_another_projects_are_refused(study):
    with pytest.raises(HTTPException) as caught:
        remove(study, study.unclear)
    assert caught.value.status_code == 400
    other = study.add(Project(name="Other", user_id=1))
    with pytest.raises(HTTPException) as caught:
        remove(study, study.trust, pid=other.id)
    assert caught.value.status_code == 404
    assert study.db.get(Code, study.trust.id) is not None


def _material(study, config, title="Saved"):
    collection = study.add(MaterialCollection(project_id=study.pid))
    return study.add(Material(collection_id=collection.id, material_type="qual_frequencies",
                              config=json.dumps(config), auto_name=title))


def _canvas(study, node_type, attrs):
    canvas = study.add(Canvas(project_id=study.pid))
    # Nested in a list, as an embed can be: a reader of the top level alone would miss it.
    doc = {"type": "doc", "content": [{"type": "bulletList", "content": [
        {"type": node_type, "attrs": attrs}]}]}
    return study.add(CanvasTheme(canvas_id=canvas.id, name="T", content=json.dumps(doc)))


def _set(study):
    code_set = study.add(CodeSet(project_id=study.pid, label="Stance"))
    study.workload.code_set_id = code_set.id


def _linked(study):
    group = study.add(CodeEquivalenceGroup(project_id=study.pid, label="Load"))
    study.workload.code_equivalence_group_id = group.id


def _merged_away(study):
    """Coding on a turn since joined: no count on screen includes it, and the undo restores it."""
    study.apply(study.workload, study.turns["Ana"])
    study.turns["Ana"].merged_into_id = study.turns["Ben"].id


USES = {
    "coding on a turn": (lambda s: s.apply(s.workload, s.turns["Ana"]), "applied to a passage"),
    "coding on an answer": (lambda s: s.apply(s.workload, s.cal_why), "applied to a passage"),
    "a colleague's coding": (lambda s: s.apply(s.workload, s.entry, user=SAM), "applied to a passage"),
    "coding on a turn since joined": (_merged_away, "applied to a passage"),
    "a code set": (_set, "in a code set"),
    "a linked group": (_linked, "linked with another code"),
    "a memo": (lambda s: s.add(Memo(project_id=s.pid, entity_type="code",
                                    entity_id=s.workload.id, numeric_id=1, content="x")),
               "the subject of a memo"),
    "a code variable": (lambda s: s.put(s.workload), "a variable in the participant table"),
}


@pytest.mark.parametrize("use", USES, ids=str)
def test_a_code_in_use_is_refused_by_what_uses_it(study, use):
    make, words = USES[use]
    make(study)
    study.db.commit()
    said = refusal(study, study.workload)
    assert words in said and "“Workload”" in said and "deactivate" in said
    remove(study, study.trust)   # …and what holds one code holds no other


@pytest.mark.parametrize("key", [k for k, s in material_config.ID_KEYS.items()
                                 if s.kind == material_config.CODE])
def test_every_chart_setting_that_holds_a_code_keeps_it(study, key):
    """POPULATION: the settings come from the one declaration, so a new one is covered."""
    many = material_config.ID_KEYS[key].is_array
    _material(study, {key: [study.workload.id] if many else study.workload.id})
    assert "in a saved chart" in refusal(study, study.workload)
    remove(study, study.trust)


def test_a_charts_axis_order_keeps_nothing(study):
    """A chart of every code lists every code in its order, stray ones included."""
    _material(study, {"code_mode": "codes", "code_ids": [], "custom_order": [study.workload.id]})
    remove(study, study.workload)


def test_a_chart_on_a_canvas_keeps_its_code_after_the_saved_one_is_gone(study):
    config = json.dumps({"code_mode": "codes", "code_ids": [study.workload.id]})
    _canvas(study, "chart-embed", {"materialId": 999, "config": config})
    assert "on a canvas" in refusal(study, study.workload)
    remove(study, study.trust)


def _where_a_display_names_a_code(code_id) -> dict[str, dict]:
    """One display per declared place, from the vocabulary the import's own walk reads."""
    def held(key, many):
        return {key: [code_id] if many else code_id}
    places = {}
    for key, (table, many) in jd.ROW_ID_KEYS.items():
        if table == "codes":
            places[f"row.{key}"] = {"rows": [held(key, many)]}
    for key, (table, many) in jd.BINDING_ID_KEYS.items():
        if table == "codes":
            places[f"binding.{key}"] = {"rows": [{"bindings": {"s1": held(key, many)}}]}
    for key, (table, many) in jd.MISFIT_CONDITION_ID_KEYS.items():
        if table == "codes":
            places[f"rule.{key}"] = {"rows": [{"misfit": {"rule": {
                "conditions": [{"kind": "code", **held(key, many)}]}}}]}
    return places


def test_every_place_a_joint_display_names_a_code_keeps_it(study):
    places = _where_a_display_names_a_code(study.workload.id)
    assert len(places) >= 3, places   # the scan still sees them
    for place, display in places.items():
        for stored in (display, json.dumps(display)):
            theme = _canvas(study, "joint-display", {"display": stored})
            assert "on a canvas" in refusal(study, study.workload), place
            study.db.delete(study.db.get(CanvasTheme, theme.id))
            study.db.commit()
    remove(study, study.workload)


def test_something_else_with_the_codes_number_keeps_nothing(study):
    """Ids are counted per table: a conversation, a variable and a code can all be number 3."""
    number = study.workload.id
    study.add(Memo(project_id=study.pid, entity_type="conversation", entity_id=number,
                   numeric_id=1, content="x"))
    _material(study, {"code_mode": "codes", "code_ids": [], "column_ids": [number]})
    _canvas(study, "joint-display", {"display": {"group_by_column_id": number, "rows": [
        {"code_ids": [study.trust.id], "column_ids": [number]}]}})
    remove(study, study.workload)
    assert "on a canvas" in refusal(study, study.trust)


def test_another_projects_chart_keeps_nothing(study):
    other = study.add(Project(name="Other", user_id=1))
    collection = study.add(MaterialCollection(project_id=other.id))
    study.add(Material(collection_id=collection.id, material_type="qual_frequencies",
                       config=json.dumps({"code_ids": [study.workload.id]}), auto_name="x"))
    remove(study, study.workload)


def test_unreadable_settings_neither_break_the_delete_nor_hold_a_code(study):
    collection = study.add(MaterialCollection(project_id=study.pid))
    study.add(Material(collection_id=collection.id, material_type="x", config="{", auto_name="x"))
    _canvas(study, "chart-embed", {"config": "{"})
    canvas = study.add(Canvas(project_id=study.pid))
    study.add(CanvasTheme(canvas_id=canvas.id, name="T", content="not json"))
    remove(study, study.workload)


def test_all_of_it_is_named_at_once(study):
    study.apply(study.workload, study.turns["Ana"])
    _set(study)
    _canvas(study, "chart-embed", {"config": {"code_ids": [study.workload.id]}})
    study.db.commit()
    assert refusal(study, study.workload) == (
        "“Workload” cannot be deleted: it is applied to a passage or an answer, in a code set "
        "and on a canvas. You can deactivate it instead.")


def test_a_mark_that_lists_the_code_does_not_hold_it_and_still_stands(study):
    """Every mark lists every code there was, so it would hold any code older than itself."""
    study.mark(study.group, study.diary)
    study.db.commit()
    remove(study, study.workload)
    study.put(study.trust)
    study.refresh()
    assert study.column("Fully coded")["Ben"] == "Yes"
    assert study.db.query(CodingMark).count() == 2


def test_a_coding_saved_while_it_was_asking_survives(study, monkeypatch):
    """The foreign key would delete that coding with the code, in silence."""
    def late(db, code):
        study.apply(study.workload, study.turns["Ana"])
        db.commit()
        return []
    monkeypatch.setattr(codes_router, "code_uses", late)
    assert "just used" in refusal(study, study.workload)
    assert study.db.query(CodeApplication).count() == 1
    assert not study.db.query(AuditEntry).filter(AuditEntry.action == "deleted").count()


#: Every column that can name a code, and what the delete makes of it.
NAMES_A_CODE = {
    "code_applications.code_id": "refused",
    "code_category_memberships.code_id": "a retired table nothing writes; the row goes with the code",
    "code_equivalence_groups.canonical_code_id": "refused, by the code's own group link",
    "coding_marks.code_ids": "left out, with its reason, in `code_uses`",
    "codes.code_set_id": "refused",
    "codes.code_equivalence_group_id": "refused",
}


def test_every_column_that_can_name_a_code_is_classified():
    """POPULATION: a model that starts to hold a code's id fails here until it is decided."""
    found = set()
    for table in Base.metadata.tables.values():
        for column in table.columns:
            to_codes = any(fk.target_fullname == "codes.id" for fk in column.foreign_keys)
            if to_codes or column.name.endswith(("code_id", "code_ids")):
                found.add(f"{table.name}.{column.name}")
    links = {"codes.code_set_id", "codes.code_equivalence_group_id"}
    assert found == set(NAMES_A_CODE) - links, found ^ (set(NAMES_A_CODE) - links)


# ── A colleague's copy, made before ──────────────────────────────────────────


@pytest.fixture
def client():
    Base.metadata.create_all(bind=engine)
    with TestClient(app) as c:
        H = {"X-CSRF-Token": c.get("/api/auth/status").json()["user"]["csrf_token"]}
        yield SimpleNamespace(c=c, H=H)
    db = SessionLocal()
    try:
        for table in ("audit_entries", "sessions", "projects", "users"):
            db.execute(text(f"DELETE FROM {table}"))
        db.commit()
    finally:
        db.close()
    Base.metadata.drop_all(bind=engine)


def test_a_copy_sent_out_before_meets_the_rename_and_the_delete(client):
    """What the frozen-codebook warning says of each: a renamed code is still the same code to
    a merge, and keeps its new name; a deleted one is asked about."""
    pid = client.c.post("/api/projects", json={"name": "S"}, headers=client.H).json()["id"]
    codes = f"/api/projects/{pid}/codes"
    trust, stray = (client.c.post(codes, json={"name": n}, headers=client.H).json()["id"]
                    for n in ("Trust", "Skept"))
    copy = client.c.get(f"/api/projects/{pid}/export-project").content

    def merge():
        return client.c.post(
            "/api/projects/import-project",
            data={"import_mode": "merge", "target_project_id": str(pid)},
            files={"file": ("copy.mmproject", copy, "application/zip")}, headers=client.H)

    assert client.c.patch(f"{codes}/{trust}", json={"name": "Confidence"},
                          headers=client.H).status_code == 200
    merged = merge()
    assert merged.status_code == 200, merged.text[:400]
    names = {c["name"] for c in client.c.get(codes).json()["codes"]}
    assert "Confidence" in names and "Trust" not in names

    assert client.c.delete(f"{codes}/{stray}", headers=client.H).status_code == 200
    refused = merge()
    assert refused.status_code == 409, refused.text[:400]
    assert refused.json()["detail"]["diverged_codes"] == ["Skept"]
