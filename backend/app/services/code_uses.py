"""What still refers to a code, asked before it is deleted (#2061).

A code nobody has used can be deleted; any other can only be switched off. "Used" is wider
than coded: a code set, a memo, a saved chart, a canvas and a variable all name a code, and
most of them hold its id with no foreign key, so the database neither stops the delete nor
says what it left pointing at nothing.

The code's own columns answer for three of these; each of the rest is one arm below. **A new
place that stores a code's id gets an arm here**, or is one of the two left out on purpose:

- **A "fully coded" mark** (`CodingMark.code_ids`) lists every code there was when it was
  made, so counting it would keep any code that existed at the time. Nothing reads a listed
  code that is gone, and `codes` never reissues an id (#1639).
- **A canvas snapshot**: a past version. Brought back, a display says that a code is gone.
"""
from __future__ import annotations

import copy
import json

from sqlalchemy.orm import Session

from ..models.canvas import Canvas, CanvasTheme
from ..models.code import Code
from ..models.code_application import CodeApplication
from ..models.dataset import Dataset, DatasetColumn
from ..models.materials import Material, MaterialCollection
from ..models.memo import Memo
from . import material_config
from .canvas import walk_tiptap_nodes
from .joint_display_node import JOINT_DISPLAY_NODE, display_of, remap_display
from .managed_spec import parse_managed_spec

CHART_NODE = "chart-embed"


def _parsed(raw):
    """JSON as stored: text, or an object already. None when it cannot be read."""
    if not isinstance(raw, str):
        return raw
    try:
        return json.loads(raw)
    except (ValueError, TypeError):
        return None


def _is_id(value, code_id: int) -> bool:
    return isinstance(value, int) and not isinstance(value, bool) and value == code_id


def _chart_names(raw, code_id: int) -> bool:
    """Whether a saved chart's settings choose this code. `material_config.ID_KEYS` says which
    settings hold a code; the axis ORDER is not one, since a chart of every code lists all."""
    config = _parsed(raw)
    if not isinstance(config, dict):
        return False
    for key, spec in material_config.ID_KEYS.items():
        if spec.kind != material_config.CODE:
            continue
        held = config.get(key)
        if any(_is_id(v, code_id) for v in (held if isinstance(held, list) else [held])):
            return True
    return False


def _display_names(attrs: dict, code_id: int) -> bool:
    """Whether a joint display names this code, by the walk an IMPORT takes over every id a
    display holds: a new kind of id joins that walk or an import breaks it, and so joins this.
    On a copy, because the walk rewrites what it reads."""
    display = display_of(copy.deepcopy(attrs), strict=False)
    if display is None:
        return False
    seen: set[int] = set()

    def note(table: str, held: int) -> int:
        if table == "codes":
            seen.add(held)
        return held

    remap_display(display, note)
    return code_id in seen


def _on_a_canvas(db: Session, code: Code) -> bool:
    found = False

    def look(node: dict) -> None:
        nonlocal found
        attrs = node.get("attrs")
        if found or not isinstance(attrs, dict):
            return
        found = (_chart_names(attrs.get("config"), code.id) if node.get("type") == CHART_NODE
                 else _display_names(attrs, code.id))

    for (content,) in (
        db.query(CanvasTheme.content)
        .join(Canvas, CanvasTheme.canvas_id == Canvas.id)
        .filter(Canvas.project_id == code.project_id, CanvasTheme.content.isnot(None))
    ):
        walk_tiptap_nodes(_parsed(content), {CHART_NODE, JOINT_DISPLAY_NODE}, look)
        if found:
            return True
    return False


def code_uses(db: Session, code: Code) -> list[str]:
    """What uses this code, each as the end of "it is …"; empty when nothing does.

    Every coder's coding counts, a colleague's and a model's too, and so does coding on a turn
    since joined or split, which no count on screen includes and an undo brings back.
    """
    uses: list[str] = []
    if db.query(CodeApplication.id).filter(CodeApplication.code_id == code.id).first():
        uses.append("applied to a passage or an answer")
    if code.code_set_id is not None:
        uses.append("in a code set")
    if code.code_equivalence_group_id is not None:
        uses.append("linked with another code")
    if db.query(Memo.id).filter(Memo.entity_type == "code", Memo.entity_id == code.id).first():
        uses.append("the subject of a memo")
    if any(_chart_names(config, code.id) for (config,) in (
        db.query(Material.config)
        .join(MaterialCollection, Material.collection_id == MaterialCollection.id)
        .filter(MaterialCollection.project_id == code.project_id)
    )):
        uses.append("in a saved chart")
    if _on_a_canvas(db, code):
        uses.append("on a canvas")
    if any((spec := parse_managed_spec(raw)) and spec.get("code_id") == code.id for (raw,) in (
        db.query(DatasetColumn.managed_spec)
        .join(Dataset, DatasetColumn.dataset_id == Dataset.id)
        .filter(Dataset.project_id == code.project_id, DatasetColumn.managed_spec.isnot(None))
    )):
        uses.append("a variable in the participant table")
    return uses


def in_use_sentence(code: Code, uses: list[str]) -> str:
    """The refusal: what holds the code, and what can be done instead."""
    listed = uses[0] if len(uses) == 1 else f"{', '.join(uses[:-1])} and {uses[-1]}"
    return (f"“{code.name}” cannot be deleted: it is {listed}. "
            "You can deactivate it instead.")
