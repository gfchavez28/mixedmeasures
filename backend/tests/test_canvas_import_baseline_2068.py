"""#2068 — an imported canvas does not say its figures changed when nothing did.

A chart embed holds a fingerprint of the numbers it last drew (#808): a one-way hash over
rows keyed by DATABASE ids (`components/canvas/figure-baseline.ts`). An import gives every
measure, code and source a new id, so the carried hash could never match again, and the copy
said "The figures have changed" on almost every chart. The import removes the baseline, and
the copy takes its own the first time a chart is drawn.

⚠️ `figureEpoch` stays. It says which update the embed was placed under, and the client reads
"no baseline, older generation" as "an update changed this figure" (`figurePredatesBaseline`,
pinned in `ChartEmbedView.figure-epoch-1323.test.tsx`) — a notice the copy must keep.
"""
import json
import re
from pathlib import Path

import pytest

from app.models.canvas import Canvas, CanvasTheme
from app.models.code import Code
from app.models.materials import Material, MaterialCollection
from app.models.project import Project
from app.services.canvas import (
    CHART_BASELINE_ATTRS, create_snapshot, duplicate_canvas, restore_snapshot,
)
from app.services.project_deletion import delete_project_tree
from app.services.project_portability import export_project, import_project

REPO = Path(__file__).resolve().parents[2]
BASELINE = {"figureHash": "deadbeef", "figureHeadline": "n = 120", "figureStampedAt": "2026-12-01"}


def _build(db, name: str) -> Project:
    """A canvas with one chart embed at the top (a JSON-string config, as `CanvasView`
    writes it) and one nested, holding a dict — each with a baseline."""
    project = Project(name=name, user_id=1)
    db.add(project)
    db.flush()
    coll = MaterialCollection(project_id=project.id, name="M")
    canvas = Canvas(project_id=project.id, name="Cv")
    code = Code(project_id=project.id, name="Trust", numeric_id=1)
    db.add_all([coll, canvas, code])
    db.flush()
    config = {"code_mode": "codes", "code_ids": [code.id]}
    material = Material(collection_id=coll.id, material_type="qual_bar", auto_name="chart",
                        source_tab="qualitative_descriptives", config=json.dumps(config))
    db.add(material)
    db.flush()

    def embed(title, cfg, epoch):
        return {"type": "chart-embed", "attrs": {
            "materialId": material.id, "title": title, "config": cfg, "materialTag": "confirms",
            **BASELINE, "figureEpoch": epoch}}
    db.add(CanvasTheme(canvas_id=canvas.id, name="T", doc_order=0, content=json.dumps({
        "type": "doc", "content": [
            {"type": "paragraph", "content": [{"type": "text", "text": "Prose."}]},
            embed("top", json.dumps(config), 1),
            {"type": "blockquote", "content": [embed("nested", dict(config), 4)]},
        ]})))
    db.commit()
    return project


def _embeds(db, canvas_filter) -> dict[str, dict]:
    theme = db.query(CanvasTheme).join(Canvas).filter(canvas_filter).one()
    doc = json.loads(theme.content)
    return {"top": doc["content"][1]["attrs"], "nested": doc["content"][2]["content"][0]["attrs"]}


def _import(db, project: Project, tmp_path, mode: str) -> int:
    (tmp_path / "docs").mkdir()
    archive = tmp_path / "p.mmproject"
    archive.write_bytes(export_project(db, project.id, tmp_path / "docs").getvalue())
    if mode == "copy_for_coding":  # refused while this identity is here (merge instead)
        delete_project_tree(db, project)
        db.commit()
    pid, _ = import_project(
        db, archive, tmp_path / "docs", media_dir=None, user_id=1, import_mode=mode,
        target_project_id=project.id if mode == "overwrite" else None,
    )
    db.commit()
    db.expire_all()
    return pid


@pytest.mark.parametrize("mode", ["new", "copy_for_coding", "overwrite"])
def test_an_imported_chart_carries_no_baseline_and_keeps_its_generation(mode, db_session, tmp_path):
    db = db_session
    project = _build(db, f"Source {mode}")
    source_id = project.id
    pid = _import(db, project, tmp_path, mode)

    embeds = _embeds(db, Canvas.project_id == pid)
    for title, epoch in (("top", 1), ("nested", 4)):
        attrs = embeds[title]
        assert not any(attrs.get(k) for k in BASELINE), f"{mode} {title}: {attrs}"
        assert attrs["figureEpoch"] == epoch
        # Everything else travelled, and the embed still points at a chart of ITS project.
        assert attrs["title"] == title and attrs["materialTag"] == "confirms"
        owner = (db.query(MaterialCollection.project_id).join(Material)
                 .filter(Material.id == attrs["materialId"]).scalar())
        assert owner == pid
    if mode == "new":
        source = _embeds(db, Canvas.project_id == source_id)
        assert all(source["top"][k] == v for k, v in BASELINE.items()), "the source keeps its own"


def test_a_copy_inside_the_project_keeps_the_baseline(db_session):
    """The controls: the same project, so the same ids, so the hash still means something —
    and a figure that moved since keeps saying so."""
    db = db_session
    project = _build(db, "Inside")
    canvas = db.query(Canvas).filter(Canvas.project_id == project.id).one()

    copy = duplicate_canvas(db, project.id, canvas)
    db.flush()
    for attrs in _embeds(db, Canvas.id == copy.id).values():
        assert {k: attrs[k] for k in BASELINE} == BASELINE

    snapshot = create_snapshot(db, canvas.id, "S")
    restore_snapshot(db, canvas, snapshot)
    db.flush()
    for attrs in _embeds(db, Canvas.id == canvas.id).values():
        assert {k: attrs[k] for k in BASELINE} == BASELINE


def test_every_figure_attribute_of_the_node_is_classified():
    """Cross-language: a new `figure…` attribute is either built on ids (removed) or not."""
    src = (REPO / "frontend/src/components/canvas/extensions/chart-embed.ts").read_text()
    declared = set(re.findall(r"^\s+(figure\w+):\s+\{ default:", src, re.M))
    assert "figureEpoch" in declared, "the scan no longer sees the node's attributes"
    assert declared == set(CHART_BASELINE_ATTRS) | {"figureEpoch"}
