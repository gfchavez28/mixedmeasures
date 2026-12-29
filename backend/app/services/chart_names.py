"""A saved chart's automatic name follows its datasets and its variables (#2248).

The page names a chart when it is saved, *Mean · Pay records: Pay, Pay records: Trust by Team*, and sends the
words (`frontend/src/lib/material-auto-name.ts`). They are stored in `materials.auto_name`, and copied into a
Canvas as the title over the chart. Through 1.9.0 nothing changed either again: a dataset renamed to an ID
kept its old name over a chart whose axes said the new one, on two pages, in Search, in the R script, in every
report and in the project file. A researcher cannot correct it, only cover it with a title of their own.

🔴 **The name is read back with the chart's settings, or left alone.** They say which variables it draws, in
order. Each one's words are known, so what stands before them is what its dataset was called, whatever that
was: no old name has to be known, and one rule serves a rename, a project file and an older database. A name
that does not read as the page writes it is left whole, never guessed: a chart from before 1.0's names, one
cut at its end, one of a variable that is gone or was itself renamed before this.

⚠️ So a RENAMED VARIABLE has to be followed too (`was`), or the name could not be read at the next rename. Its
words after *by* and *×* go with it; no start can put those right, since nothing says what they were.

**Not followed:** the name of a variable group or a code, and a *Qualitative* chart's grouping variable (#2261).
The doors are `canvas_quote_sources`: its
`follow_rename`, which every rename of a dataset or a variable calls, and `settle_chart_names` for a project
file and for each start and restore. Never logs a name.
"""

from __future__ import annotations

import json
import re
from collections.abc import Callable, Collection

from sqlalchemy.orm import Session

from ..models.dataset import Dataset, DatasetColumn
from ..models.materials import Material, MaterialCollection
from .canvas import walk_tiptap_nodes
from .id_set import in_id_set

CHART_EMBED = "chart-embed"
#: `generateMaterialAutoName`: a longer name was cut there and ends in "…". Nothing longer is read.
_LONGEST = 500
#: `joinLabels`: how many variables are named; then *, +2*.
_NAMED = 3
#: The settings that name a variable after *by* or *×*.
_BY = ("grouping_column_id", "grouping_column_id_2", "compare_by", "compare_by_2", "cross_tab_column_id")

#: What stands after a variable's words: another variable or a group; *, +2*; the end of them all.
_THEN = re.compile(r", .", re.DOTALL)
_MORE = re.compile(r", \+\d+(?:\Z| (?:by|×) .)", re.DOTALL)
_END = re.compile(r"\Z| (?:by|×) .", re.DOTALL)

#: Each variable of the project: its dataset's name, its short name and its full wording.
_Variables = dict[int, tuple[str, str | None, str | None]]


def _ids(config: dict, *keys: str) -> list[int]:
    """The first of these settings that holds a list, as ids. `selected_columns` is the older spelling."""
    found = next((config[k] for k in keys if isinstance(config.get(k), list)), [])
    return [i for i in found if isinstance(i, int) and not isinstance(i, bool)]


def _next(name: str, at: int, words: list[str], ends: re.Pattern) -> tuple[int, str] | None:
    """Where one of these wordings stands next as a variable's: after a dataset's name and a colon, and
    before one of these ends."""
    found = []
    for word in words:
        k = name.find(f": {word}", at + 1)
        while k >= 0 and not ends.match(name, k + 2 + len(word)):
            k = name.find(f": {word}", k + 1)
        if k >= 0:
            found.append((k, -len(word), word))
    return (min(found)[0], min(found)[2]) if found else None


def _read(name: str, config: dict, variables: _Variables, column: int | None, was: str | None,
          ) -> tuple[int, list[tuple[int, str]], int] | None:
    """Where the variables' names begin, `(variable, its words)` for each, and where they end. None: it
    does not read as the page writes it. From left to right and never back, however it was made up: the
    app's start waits for this over projects anybody made (#2179)."""
    drawn = _ids(config, "column_ids", "selected_columns")
    shown = drawn[:_NAMED]
    start = name.find(" · ") + 3
    if not shown or start < 3 or any(i not in variables for i in shown):
        return None
    last = (_MORE if len(drawn) > _NAMED else
            _THEN if len(shown) < _NAMED and _ids(config, "domain_ids", "selected_domains") else _END)
    at, labels = start, []
    for n, i in enumerate(shown):
        words = [was] if i == column and was else [w for w in variables[i][1:] if w]
        found = _next(name, at, words, last if n == len(shown) - 1 else _THEN)
        if found is None:
            return None
        labels.append((i, found[1]))
        at = found[0] + 2 + len(found[1])
        if n < len(shown) - 1:
            at += len(", ")
    return start, labels, at


def renamed(name: str, config: dict, variables: _Variables, column: int | None = None,
            was: str | None = None) -> str:
    """The name with every dataset called what it is called now, and ``column``, which was called ``was``.
    The same name where it cannot be read."""
    if len(name) > _LONGEST:
        return name
    now = "" if column is None else variables[column][1] or variables[column][2] or ""
    if read := _read(name, config, variables, column, was):
        start, labels, end = read
        name = name[:start] + ", ".join(
            f"{variables[i][0]}: {now if i == column else words}" for i, words in labels) + name[end:]
    if was and column in [config.get(k) for k in _BY]:
        name = re.sub(rf"( (?:by|×) ){re.escape(was)}(?=\Z| × )", lambda m: m[1] + now, name)
    return name if len(name) <= _LONGEST else name[:_LONGEST - 1] + "…"


def settle(db: Session, project_id: int, *, column: int | None = None, was: str | None = None,
           only: Collection[int] | None = None) -> dict[int, tuple[str, str]]:
    """Every chart of the project, or ``only`` these. `{chart: (what it was called, what it is)}`.

    ``column``, ``was``: a variable that has just been renamed, and its name from before."""
    charts = (
        db.query(Material)
        .join(MaterialCollection, Material.collection_id == MaterialCollection.id)
        .filter(MaterialCollection.project_id == project_id))
    if only is not None:
        charts = charts.filter(in_id_set(Material.id, only))
    read = [(chart, config) for chart in charts if (config := _config(chart)) is not None]
    asked = {i for _, config in read for i in _ids(config, "column_ids", "selected_columns")[:_NAMED]}
    if column is not None:
        asked.add(column)
    if not asked:
        return {}
    variables: _Variables = {i: (dataset, short, full) for i, dataset, short, full in db.query(
        DatasetColumn.id, Dataset.name, DatasetColumn.column_name, DatasetColumn.column_text,
    ).join(Dataset, DatasetColumn.dataset_id == Dataset.id).filter(
        Dataset.project_id == project_id, in_id_set(DatasetColumn.id, asked))}
    if column is not None and column not in variables:
        return {}
    changed: dict[int, tuple[str, str]] = {}
    for chart, config in read:
        name = renamed(chart.auto_name, config, variables, column, was)
        if name != chart.auto_name:
            changed[chart.id] = (chart.auto_name, name)
            chart.auto_name = name
    db.flush()
    return changed


def _config(chart: Material) -> dict | None:
    try:
        config = json.loads(chart.config)
    except (TypeError, ValueError, RecursionError):
        return None
    return config if isinstance(config, dict) and chart.auto_name else None


def retitle(changed: dict[int, tuple[str, str]]) -> Callable[[object], bool]:
    """For one section of a Canvas: the title over each of these charts, where it is still the name the app
    gave the chart. One placed under a title of the researcher's own keeps that."""
    def change(content) -> bool:
        hit = False

        def one(node: dict) -> None:
            nonlocal hit
            attrs = node.get("attrs")
            chart = attrs.get("materialId") if isinstance(attrs, dict) else None
            was, now = changed.get(chart, (None, None)) if isinstance(chart, int) else (None, None)
            if was is not None and attrs.get("title") == was:
                attrs["title"] = now
                hit = True

        walk_tiptap_nodes(content, {CHART_EMBED}, one)
        return hit
    return change
