"""The CLOSED values a `.mmproject` may carry, and the one check of them (#1722, #1723).

**Why.** The import copies every column it does not override as written
(`project_portability._entity_kwargs`). For a column whose values are a closed list
that is two different defects:

- **An Enum column (#1722).** SQLite stores any string; SQLAlchemy raises when it READS
  one its enum does not declare. One project file with `"status": "bogus-status"`
  imported with a 200, and afterwards the project LIST answered 500 — the Dashboard —
  and the project could not be opened, exported or deleted (PROBED 2026-11-20). The
  way out was restoring a backup taken before the import.
- **A format column that becomes a PATH (#1723).** A document's original is
  `original.{source_format}` and a recording `original.{media_format}`, so a file
  carrying `x/../../../SECRET.txt` read a file outside the data folder (PROBED).

**The rule:** every closed column is checked before the import writes anything
(`refuse_unknown_values_in_file`, called by `_preflight_import_refusals`, ahead of the
safety copy), and again for every row the import builds (`refuse_unknown_values`, called
by `_entity_kwargs`, the one place both insert paths coerce a row). A value outside the
list refuses the WHOLE import, naming the value — the developer's decision, 2026-11-20:
a file from someone else that this version cannot read is refused, never repaired.

**The population is DERIVED, not listed:** `closed_vocabulary(model)` reads every
SQLAlchemy `Enum` column off the model, plus the string columns in
`STRING_VOCABULARIES`. `tests/test_import_closed_values_1722.py` walks every mapped
model and fails on a closed column whose model the file check does not reach
(`FILE_KEYS`), and on one with no sentence (`PHRASES`).
"""

from __future__ import annotations

import enum
import math
from functools import lru_cache

from sqlalchemy import Enum as SAEnum
from sqlalchemy import Float, Numeric
from sqlalchemy import inspect as sa_inspect

from ..models.canvas import CanvasTheme
from ..models.code import Code
from ..models.code_application import CodeApplication
from ..models.conversation import MEDIA_FORMATS, Conversation
from ..models.dataset import DatasetColumn, DatasetValue
from ..models.document import DOCUMENT_SOURCE_FORMATS, Document
from ..models.excerpt import Excerpt
from ..models.observation import Observation
from ..models.project import Project
from ..models.recode import RecodeDefinition
from ..models.row_score import RowScore
from ..models.segment import Segment

#: String columns closed by a list in code rather than an Enum type.
STRING_VOCABULARIES: dict[tuple[type, str], frozenset[str]] = {
    (Conversation, "media_format"): MEDIA_FORMATS,
    (Observation, "media_format"): MEDIA_FORMATS,
    (Document, "source_format"): DOCUMENT_SOURCE_FORMATS,
}

#: Spellings an older build wrote that the import translates before it builds the row.
#: The check accepts them; `import_project` reads this map to translate them.
LEGACY_ALIASES: dict[tuple[type, str], dict[str, str]] = {
    (DatasetColumn, "column_type"): {"open_short": "open_text", "open_long": "open_text"},
}

#: Where each model with a closed column sits in `project.json`. `"project"` is one
#: object; every other key is a list of rows.
FILE_KEYS: dict[str, type] = {
    "project": Project,
    "conversations": Conversation,
    "documents": Document,
    "observations": Observation,
    "dataset_columns": DatasetColumn,
    "recode_definitions": RecodeDefinition,
}

#: What each closed column is called in the refusal.
PHRASES: dict[tuple[str, str], str] = {
    ("projects", "status"): "the project's status",
    ("conversations", "status"): "a conversation's status",
    ("conversations", "media_format"): "a conversation's recording format",
    ("observations", "media_format"): "an observation's recording format",
    ("documents", "source_format"): "a document's file format",
    ("documents", "segmentation_mode"): "a document's way of splitting into passages",
    ("dataset_columns", "column_type"): "a variable's type",
    ("recode_definitions", "recode_type"): "a recode rule's kind",
    ("recode_definitions", "output_type"): "a recode rule's output",
}

_SHOWN_LIMIT = 40


@lru_cache(maxsize=None)
def closed_vocabulary(model: type) -> dict[str, frozenset[str]]:
    """``{attribute: allowed values}`` for every closed column of ``model``."""
    out: dict[str, frozenset[str]] = {}
    for key, column in sa_inspect(model).columns.items():
        if isinstance(column.type, SAEnum):
            out[key] = frozenset(column.type.enums)
    for (owner, key), allowed in STRING_VOCABULARIES.items():
        if owner is model:
            out[key] = allowed
    for (owner, key), aliases in LEGACY_ALIASES.items():
        if owner is model and key in out:
            out[key] = out[key] | frozenset(aliases)
    return out


def unknown_value(model: type, item: dict) -> tuple[str, object] | None:
    """The first closed column of ``item`` holding a value outside its list, or None.

    An absent key or a None passes: whether the column may be empty is the database's
    NOT NULL to decide, and the import leaves an absent column to its default.
    """
    for key, allowed in closed_vocabulary(model).items():
        if key not in item:
            continue
        value = item[key]
        if value is None:
            continue
        text = value.value if isinstance(value, enum.Enum) else value
        if not isinstance(text, str) or text not in allowed:
            return key, value
    return None


def refusal_sentence(model: type, key: str, value: object) -> str:
    table = model.__tablename__
    what = PHRASES.get((table, key), f"the {key} of a row in {table}")
    shown = "".join(ch if ch.isprintable() else "?" for ch in str(value))
    if len(shown) > _SHOWN_LIMIT:
        shown = shown[:_SHOWN_LIMIT] + "…"
    return (
        f"This file can't be imported: it gives {what} as “{shown}”, which this "
        "version of Mixed Measures doesn't recognise. The file may be damaged, edited by "
        "hand, or made by a newer version. Nothing was imported."
    )


def refuse_unknown_values(model: type, item: dict) -> None:
    """Raise ``ValueError`` naming the value when ``item`` holds one outside its list."""
    found = unknown_value(model, item)
    if found is not None:
        raise ValueError(refusal_sentence(model, *found))


def refuse_unknown_values_in_file(data: dict) -> None:
    """Check every closed column of every row in a parsed `project.json`, before any write
    — and every number column (#1798)."""
    for key, model in FILE_KEYS.items():
        rows = data.get(key)
        if rows is None:
            continue
        for item in ([rows] if isinstance(rows, dict) else rows):
            if isinstance(item, dict):
                refuse_unknown_values(model, item)
    refuse_non_finite_values_in_file(data)


# ── #1798: a number from a file is FINITE ─────────────────────────────────────
#
# JSON's `Infinity` / `NaN` (and `1e400`) parse to non-finite floats, `_entity_kwargs`
# copied them, and SQLite keeps `inf` — after which Starlette's `allow_nan=False` made
# every read of the row a 500: one such cell in a dataset took its whole Data view down
# (PROBED 2026-11-26b). The same rule as the closed values: refused, the whole file,
# naming the field. The population is DERIVED — every Float/Numeric column of every
# model — less the columns below, whose import already has its own designed answer.

#: Number columns the import treats on purpose rather than refusing, with the reason.
#: `tests/test_import_finite_numbers_1798.py` holds every number column to being either
#: checked or listed here.
NUMBER_POLICIES: dict[tuple[type, str], str] = {
    (Conversation, "media_duration_seconds"):
        "`_sanitize_imported_media_numbers` bounds it (#625): an older build could store "
        "a non-finite length it measured, and its files must still import",
    (Conversation, "media_offset_seconds"): "bounded by the same pass (#625)",
    (Observation, "media_duration_seconds"): "bounded by the same pass (#625)",
    (Observation, "media_offset_seconds"): "bounded by the same pass (#625)",
    (CodeApplication, "magnitude"):
        "`magnitude.finite_rating` reads a non-finite rating as unrated (#869 c)",
    (CodeApplication, "magnitude_conflict"): "the same coercion (#869 c)",
    (RowScore, "score"):
        "never imported, in any format version (#958 §6) — a score the file carries "
        "cannot reach the database, so it must not refuse the file either",
}

#: Where each model with a checked number column sits in `project.json` (or its own
#: `.jsonl` member, from v7).
NUMBER_FILE_KEYS: dict[str, type] = {
    "codes": Code,
    "dataset_columns": DatasetColumn,
    "dataset_values": DatasetValue,
    "segments": Segment,
    "excerpts": Excerpt,
    "canvas_themes": CanvasTheme,
}

#: What each checked number column is called in the refusal.
NUMBER_PHRASES: dict[tuple[str, str], str] = {
    ("codes", "magnitude_min"): "a code's lowest rating",
    ("codes", "magnitude_max"): "a code's highest rating",
    ("codes", "magnitude_step"): "a code's rating step",
    ("dataset_columns", "numeric_min"): "a variable's lowest value",
    ("dataset_columns", "numeric_max"): "a variable's highest value",
    ("dataset_values", "value_numeric"): "an answer's number",
    ("segments", "start_time"): "a passage's start time",
    ("segments", "end_time"): "a passage's end time",
    ("excerpt", "start_time"): "a quote's start time",
    ("excerpt", "end_time"): "a quote's end time",
    ("canvas_themes", "viz_x"): "a canvas section's position",
    ("canvas_themes", "viz_y"): "a canvas section's position",
}


@lru_cache(maxsize=None)
def checked_number_columns(model: type) -> tuple[str, ...]:
    """Every Float/Numeric column of ``model`` the import requires to be finite."""
    return tuple(
        key for key, column in sa_inspect(model).columns.items()
        if isinstance(column.type, (Float, Numeric)) and (model, key) not in NUMBER_POLICIES
    )


def non_finite_value(model: type, item: dict) -> tuple[str, object] | None:
    """The first checked number column of ``item`` holding anything but a finite
    number, or None.

    A None or an absent key passes (the column's own NOT NULL decides). ⚠️ TEXT is
    refused too, never passed to the database: SQLite's REAL affinity converts
    ``"1e400"`` or ``"Infinity"`` to the same stored ``inf`` (probed, the 11-26c
    review). A bool is refused as ``magnitude.finite_rating`` refuses one — ``True``
    is an ``int`` to ``isinstance``.
    """
    for key in checked_number_columns(model):
        if key not in item:
            continue
        value = item[key]
        if value is None:
            continue
        if isinstance(value, bool) or not isinstance(value, (int, float)):
            return key, value
        if not math.isfinite(value):
            return key, value
    return None


def number_refusal_sentence(model: type, key: str, value: object) -> str:
    table = model.__tablename__
    what = NUMBER_PHRASES.get((table, key), f"the {key} of a row in {table}")
    shown = "".join(ch if ch.isprintable() else "?" for ch in str(value))
    if len(shown) > _SHOWN_LIMIT:
        shown = shown[:_SHOWN_LIMIT] + "…"
    return (
        f"This file can't be imported: it gives {what} as “{shown}”, which is not a "
        "number Mixed Measures can store. The file may be damaged or edited by hand. "
        "Nothing was imported."
    )


def refuse_non_finite_values(model: type, item: dict) -> None:
    """Raise ``ValueError`` naming the field when ``item`` holds Infinity or NaN."""
    found = non_finite_value(model, item)
    if found is not None:
        raise ValueError(number_refusal_sentence(model, *found))


def refuse_non_finite_values_in_file(data: dict) -> None:
    """Check every checked number column of every row already in memory, before any write.

    ⚠️ Only a LIST is walked: from v7 the data-scaled entities are their own `.jsonl`
    members, attached as a re-iterable reader, and a pass here would read the largest
    member of the file an extra time. Those rows are checked as the import builds them
    (`_entity_kwargs`), inside its transaction — so a refused merge or overwrite there has
    already written its safety copy (#1150 a's cost, stated).
    """
    for key, model in NUMBER_FILE_KEYS.items():
        rows = data.get(key)
        if not isinstance(rows, list):
            continue
        for item in rows:
            if isinstance(item, dict):
                refuse_non_finite_values(model, item)
