"""#1607 session E-2 (D416) — the groupings a visit tried, said in the files a comparison writes.

Session E-1 put one line under both comparison pages naming every grouping the visit has shown
with a test run (`frontend/src/lib/groupings-tried.ts`), and a saved chart keeps it as text
(`groupings_tried`, a plain key in `services/material_config.py`). This module writes the same
words into the files: the group comparison's CSV and the code comparison's CSV (the page sends its
visit, `groupings_tried`, as the saved record's JSON), and the R script's saved comparisons (from
the saved record).

**The words are the client's `savedSentence`, past tense**: a file is read outside the visit, as a
saved chart is. They are held equal to the TypeScript by `frontend/src/lib/groupings-tried.cases.json`,
which a test on each side reads (`groupings-tried.test.ts`, `test_groupings_tried_files_1607e.py`).

**Names as text, never re-derived here.** The page names a grouping as its menus do (#1777: the
dataset only when a name is shared; a pair as one), and the file must say what the page said. A
record of then, so a rename or a delete since changes nothing. The writer escapes for its format:
`csv_safe` in a CSV, `_escape_r_string` in the R script (a name may hold a line break, #1468).
"""
from __future__ import annotations

import json
import math
from typing import Literal

What = Literal["variables", "codes"]


def _count(n: int | float) -> str:
    """A count as the client's template literal prints it: `5`, never `5.0`."""
    return str(int(n)) if float(n).is_integer() else repr(float(n))


def _finite(n: int | float) -> bool:
    """JavaScript reads an integer too large for a double as Infinity, which is no count."""
    try:
        return math.isfinite(n)
    except OverflowError:
        return False


def _plural(n: int | float, one: str, many: str) -> str:
    return f"{_count(n)} {one if n == 1 else many}"


def read_saved_groupings_tried(value: object) -> dict | None:
    """A saved or sent record, read leniently: anything malformed is no record, never an error
    (the client's `readSavedGroupingsTried`). ``{groupings, current, variables}``."""
    if not isinstance(value, dict):
        return None
    raw = value.get("groupings")
    if not isinstance(raw, list):
        return None
    groupings = [g for g in raw if isinstance(g, str) and len(g) > 0]
    if not groupings:
        return None
    current = value.get("current")
    variables = value.get("variables")
    counted = (
        isinstance(variables, (int, float)) and not isinstance(variables, bool)
        and _finite(variables) and variables >= 0
    )
    return {
        "groupings": groupings,
        "current": current if isinstance(current, str) else None,
        "variables": variables if counted else None,
    }


def saved_sentence(value: object, what: What) -> str | None:
    """The line a file prints for a record, or None (the client's `savedSentence`). `what`: the
    page that made the file compared variables (the group comparison) or the codes."""
    record = read_saved_groupings_tried(value)
    if record is None:
        return None
    groupings, current, variables = record["groupings"], record["current"], record["variables"]
    k = len(groupings)
    names = "; ".join(f"{g} (this one)" if k > 1 and g == current else g for g in groupings)
    if what == "codes":
        subject = "the codes"
    else:
        subject = _plural(variables, "variable", "variables") if variables is not None else "these"
    return (f"Made in a visit that compared {subject} by "
            f"{_plural(k, 'grouping', 'groupings')}: {names}.")


def sent_sentence(raw: str | None, what: What) -> str | None:
    """The line for a file the page asked for: `raw` is the request's `groupings_tried`, the
    saved record's JSON. Absent or unreadable is no line (a file from before E-2, or a visit
    that has shown nothing)."""
    if not raw:
        return None
    try:
        value = json.loads(raw)
    except ValueError:
        return None
    return saved_sentence(value, what)
