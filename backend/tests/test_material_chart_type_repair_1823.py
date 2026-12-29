"""#1823 — the chart type a Descriptives chart was drawn as, and the repair of older ones.

Until cb53c23d the saver took the config's `chart_type` from the URL, which names no type
for the DEFAULT one: the material's `material_type` said what the page drew, and the config
— all a canvas embed holds — said nothing, so the Canvas and its exports guessed (often a
heatmap table where the page drew bars). `material_config.stamp_drawn_chart_types` writes the
row's type into every stored copy: the material, each embed, each snapshot.

It shares #1315's walk, so what that walk promises (never raises, an unreadable row skipped,
the scope of a merge) is pinned in `test_material_rc_key_repair.py`. Here: the rule, each door
entered where the product enters it, what must be left alone, and the gate.
"""
import json
import re
from pathlib import Path

import pytest
from sqlalchemy import event
from sqlalchemy.orm import Session

from app.models.canvas import Canvas, CanvasSnapshot, CanvasTheme
from app.models.materials import Material, MaterialCollection
from app.models.project import Project
from app.services.material_config import (
    COMPARISONS_TAB, CORRELATIONS_TAB, DESCRIPTIVES_CHART_TYPES, DESCRIPTIVES_TAB,
    RcRepairScope, chart_types_need_repair, config_with_drawn_type, stamp_drawn_chart_types,
)
from app.services.project_portability import export_project, import_project

REPO = Path(__file__).resolve().parents[2]

#: A Descriptives save with no type chosen. Ids that name no row, so an import keeps them.
BASE = {"title": "Trust", "metric_type": "frequency_distribution", "column_ids": [555_555], "domain_ids": []}

#: name → (source_tab, material_type, stored config, config after the repair)
SHAPES = {
    # The defect. `vertical_bar`, never `heatmap` or `horizontal_bar`: those are what the
    # Canvas would have guessed for some payload, so a repair writing its own default
    # would pass on them.
    "default": (DESCRIPTIVES_TAB, "vertical_bar", BASE, {**BASE, "chart_type": "vertical_bar"}),
    "histogram": (DESCRIPTIVES_TAB, "histogram", BASE, {**BASE, "chart_type": "histogram"}),
    # A pre-#1315 save too: R&C keys leaked onto it, `rc_chart_type` among them — which the
    # gate's pattern must not take for a `chart_type`.
    "leaked": (DESCRIPTIVES_TAB, "table", {**BASE, "rc_chart_type": "box"},
               {**BASE, "rc_chart_type": "box", "chart_type": "table"}),
    # ── Left alone ──
    # A type is stored: kept, even where the two columns name different ones.
    "typed": (DESCRIPTIVES_TAB, "horizontal_bar", {**BASE, "chart_type": "stacked_bar"}, None),
    # A type this build cannot draw.
    "unknown": (DESCRIPTIVES_TAB, "sunburst", BASE, None),
    # The other tabs draw by their own keys; a `chart_type` there would be a leak (#1315).
    "corr": (CORRELATIONS_TAB, "correlation_matrix", {**BASE, "rc_view": "correlations"}, None),
    "cmp": (COMPARISONS_TAB, "comparison_box", {**BASE, "rc_view": "comparisons"}, None),
    # Its two columns disagree, each way round. The second would hold the startup gate open
    # for good if the gate did not ask the tab: the repair never changes it.
    "disagree": (DESCRIPTIVES_TAB, "correlation_matrix", BASE, None),
    "disagree_tab": (COMPARISONS_TAB, "vertical_bar", BASE, None),
    # Qualitative: an absent type there MEANS heatmap.
    "qual": ("qualitative_descriptives", "qual_heatmap", {"code_mode": "codes", "code_ids": []}, None),
    "qual_config": (DESCRIPTIVES_TAB, "vertical_bar", {"code_mode": "codes", "code_ids": []}, None),
}
REPAIRED = {name for name, shape in SHAPES.items() if shape[3] is not None}
ORPHAN_ID = 987_654


def _expected(name: str) -> dict:
    _, _, stored, after = SHAPES[name]
    return dict(stored if after is None else after)


def _embed(material_id: int, title: str, config) -> dict:
    return {"type": "chart-embed", "attrs": {
        "materialId": material_id, "title": title, "config": config, "materialTag": "confirms",
        "figureHash": "abc123", "figureEpoch": 4}}


def _build(db, pid: int) -> dict[str, int]:
    """Every shape as a material and as an embed (a JSON string), `default` once more as a
    nested DICT config, an orphan embed, and a snapshot of it all."""
    db.add(Project(id=pid, name=f"P{pid}", user_id=1))
    db.flush()
    coll = MaterialCollection(project_id=pid, name="M")
    canvas = Canvas(project_id=pid, name="Cv")
    db.add_all([coll, canvas])
    db.flush()
    ids = {}
    for name, (tab, material_type, stored, _) in SHAPES.items():
        m = Material(collection_id=coll.id, material_type=material_type, auto_name=name,
                     source_tab=tab, config=json.dumps(stored))
        db.add(m)
        db.flush()
        ids[name] = m.id
    content = json.dumps({"type": "doc", "content": [
        {"type": "paragraph", "content": [{"type": "text", "text": "Prose, ünïcödé."}]},
        *(_embed(mid, name, json.dumps(SHAPES[name][2])) for name, mid in ids.items()),
        {"type": "blockquote", "content": [_embed(ids["default"], "default@dict", dict(BASE))]},
        _embed(ORPHAN_ID, "orphan", json.dumps(BASE)),
    ]})
    theme = CanvasTheme(canvas_id=canvas.id, name="T", content=content)
    db.add(theme)
    db.flush()
    db.add(CanvasSnapshot(canvas_id=canvas.id, name="S", theme_count=1, snapshot_data=json.dumps({
        "format_version": 1, "themes": [{"id": theme.id, "name": "T", "content": content}],
        "relationships": [], "pending_items": []})))
    db.commit()
    return ids


def _materials(db, pid) -> dict[str, dict]:
    return {m.auto_name: json.loads(m.config) for m in
            db.query(Material).join(MaterialCollection).filter(MaterialCollection.project_id == pid)}


def _theme_content(db, pid) -> str:
    return db.query(CanvasTheme).join(Canvas).filter(Canvas.project_id == pid).one().content


def _snapshot_content(db, pid) -> str:
    snap = db.query(CanvasSnapshot).join(Canvas).filter(Canvas.project_id == pid).one()
    return json.loads(snap.snapshot_data)["themes"][0]["content"]


def _embeds(content: str) -> dict[str, dict]:
    found: dict[str, dict] = {}

    def walk(node):
        if node.get("type") == "chart-embed":
            found[node["attrs"]["title"]] = node["attrs"]
        for child in node.get("content", []):
            walk(child)
    walk(json.loads(content))
    return found


def _config(attrs: dict) -> dict:
    raw = attrs["config"]
    return json.loads(raw) if isinstance(raw, str) else raw


# ── 1. The rule ──────────────────────────────────────────────────────────────


class TestTheRule:
    def test_the_types_are_the_ones_the_page_can_draw(self):
        """Cross-language: a chart type added to the client is one a row can hold."""
        src = (REPO / "frontend/src/lib/chart-data.ts").read_text()
        union = re.search(r"^export type ChartType =\n((?:  \|.*\n)+)", src, re.M)
        assert union, "lib/chart-data.ts::ChartType has moved or changed shape"
        assert set(re.findall(r"'(\w+)'", union.group(1))) == DESCRIPTIVES_CHART_TYPES

    # These two are the walk's to turn away, before the rule is asked (the doors below).
    @pytest.mark.parametrize("name", [n for n in SHAPES if n not in ("qual_config", "disagree_tab")])
    def test_each_shape(self, name):
        _, material_type, stored, after = SHAPES[name]
        assert config_with_drawn_type(stored, material_type) == after

    def test_the_config_it_is_given_is_not_changed(self):
        given = dict(BASE)
        config_with_drawn_type(given, "line")
        assert given == BASE


# ── 2. The repair, at each door ──────────────────────────────────────────────


def _via_service(db, pid, tmp_path) -> int:
    report = stamp_drawn_chart_types(db, scope=RcRepairScope.everything())
    db.flush()
    # 3 materials; those 3 embeds + the dict one, in the theme and again in the snapshot.
    assert (report.materials, report.embeds, report.themes, report.snapshots) == (3, 8, 1, 1)
    return pid


def _via_startup(db, pid, tmp_path) -> int:
    from app.services.data_repairs import repair_saved_chart_types

    repair_saved_chart_types(lambda: Session(bind=db.get_bind()))
    db.expire_all()
    return pid


def _via_import(db, pid, tmp_path) -> int:
    (tmp_path / "docs").mkdir()
    archive = tmp_path / "old-build.mmproject"
    archive.write_bytes(export_project(db, pid, tmp_path / "docs").getvalue())
    new_pid, _ = import_project(db, archive, tmp_path / "i", media_dir=None, user_id=1, import_mode="new")
    db.flush()
    assert new_pid != pid
    # `inserted_ids` (#714): the project the file came from is not this import's to repair.
    assert _materials(db, pid) == {name: shape[2] for name, shape in SHAPES.items()}
    return new_pid


DOORS = {"service": _via_service, "startup": _via_startup, "import": _via_import}


@pytest.mark.parametrize("door", list(DOORS))
class TestTheRepairAtEachDoor:
    def test_every_stored_copy_names_the_type_the_page_drew(self, door, db_session, tmp_path):
        db = db_session
        pid = 8300 + list(DOORS).index(door)
        _build(db, pid)
        pid = DOORS[door](db, pid, tmp_path)
        expected = {name: _expected(name) for name in SHAPES}
        if door == "import":  # …which runs #1315's repair first, on the same chart
            del expected["leaked"]["rc_chart_type"]

        assert _materials(db, pid) == expected
        stores = [_theme_content(db, pid)]
        if door != "import":  # a project file carries no snapshots
            stores.append(_snapshot_content(db, pid))
        for content in stores:
            embeds = _embeds(content)
            assert {n: _config(embeds[n]) for n in SHAPES} == expected
            assert all(isinstance(embeds[n]["config"], str) for n in SHAPES)
            assert embeds["default@dict"]["config"] == _expected("default")
            assert _config(embeds["orphan"]) == BASE, "an orphan has no row to say its type"
            assert all(e["materialTag"] == "confirms" and e["figureEpoch"] == 4 for e in embeds.values())
            assert "ünïcödé" in json.dumps(json.loads(content), ensure_ascii=False)

    def test_a_second_run_changes_nothing(self, door, db_session, tmp_path):
        db = db_session
        pid = 8310 + list(DOORS).index(door)
        _build(db, pid)
        pid = DOORS[door](db, pid, tmp_path)
        db.commit()
        before = (_materials(db, pid), _theme_content(db, pid))
        report = stamp_drawn_chart_types(db, scope=RcRepairScope(
            project_ids=frozenset({pid}), material_ids=None, theme_ids=None, snapshots=True))
        assert not report.changed
        assert (_materials(db, pid), _theme_content(db, pid)) == before


class TestTheWiring:
    def test_startup_and_a_restore_run_it(self, db_session):
        """Entered at the list both call, after #1315's: one chart needing BOTH gets both."""
        from app.services.data_repairs import run_data_repairs

        db = db_session
        _build(db, 8320)
        run_data_repairs(lambda: Session(bind=db.get_bind()))
        db.expire_all()
        stored = _materials(db, 8320)
        assert stored["default"] == {**BASE, "chart_type": "vertical_bar"}
        assert stored["leaked"] == {**BASE, "chart_type": "table"}

    def test_the_import_call_is_scoped_by_what_it_inserted(self):
        """Unobservable while a merge blanks materials and canvases, so the CALL is pinned."""
        src = (REPO / "backend/app/services/project_portability.py").read_text()
        calls = re.findall(r"stamp_drawn_chart_types\((.*?)\)\n", src, re.S)
        assert len(calls) == 1, calls
        assert "RcRepairScope.imported(pid, inserted_ids)" in calls[0]


# ── 3. The startup gate ──────────────────────────────────────────────────────


def _one_material(db, pid, material_type, config, tab=DESCRIPTIVES_TAB) -> Material:
    db.add(Project(id=pid, name="G", user_id=1))
    db.flush()
    coll = MaterialCollection(project_id=pid, name="M")
    db.add(coll)
    db.flush()
    m = Material(collection_id=coll.id, material_type=material_type, auto_name="a",
                 source_tab=tab, config=json.dumps(config))
    db.add(m)
    db.commit()
    return m


class TestTheGate:
    @pytest.mark.parametrize("name", list(SHAPES))
    def test_it_opens_exactly_for_what_the_repair_changes(self, name, db_session):
        tab, material_type, stored, _ = SHAPES[name]
        _one_material(db_session, 8330, material_type, stored, tab)
        assert chart_types_need_repair(db_session) is (name in REPAIRED)

    def test_a_settled_install_pays_ONE_query(self, db_session):
        """…with every shape that is left alone on purpose still in it."""
        from app.services.data_repairs import repair_saved_chart_types

        db = db_session
        _build(db, 8340)
        stamp_drawn_chart_types(db, scope=RcRepairScope.everything())
        db.commit()
        seen: list[str] = []

        def _record(conn, cursor, statement, params, context, executemany):
            seen.append(statement)
        event.listen(db.get_bind(), "before_cursor_execute", _record)
        try:
            repair_saved_chart_types(lambda: Session(bind=db.get_bind()))
        finally:
            event.remove(db.get_bind(), "before_cursor_execute", _record)
        assert len(seen) == 1 and "materials" in seen[0], seen
