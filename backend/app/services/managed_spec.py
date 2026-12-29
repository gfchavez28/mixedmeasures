"""What a tool-maintained column IS: the vocabulary of ``DatasetColumn.managed_spec``.

A participant-table column the tool writes is found by this record, never by its heading:
renaming it is allowed. Two families, and a reader that means one must ask for it by name:

- **score columns** (`SCORE_SPEC_KINDS`, row 45): a rated code's score and its rated passages.
- **code columns** (`CODE_SPEC_KINDS`, row 62): was this code applied to the person's
  material, and is that material fully coded. Rules: `services/code_variables.py`.

A leaf module: `participant_dataset`, `participant_scores` and `code_variables` all read it,
and they cannot all import one another.
"""
from __future__ import annotations

import json

#: The column carrying the participant score itself.
MANAGED_SPEC_KIND_SCORE = "magnitude_score"

#: ...and the one carrying that score's *n*. Two kinds rather than a boolean: a third derived
#: column (a spread, a flagged-target count) is a new value here, not a second flag.
MANAGED_SPEC_KIND_RATED_TARGETS = "magnitude_rated_targets"

#: Row 62 (D401): *Applied* / *Not applied*, one column per chosen code.
MANAGED_SPEC_KIND_CODE_APPLIED = "code_applied"

#: Row 62 (D402): *Yes* / *No* — why a person is blank. One column, about no one code.
MANAGED_SPEC_KIND_FULLY_CODED = "fully_coded"

SCORE_SPEC_KINDS = frozenset({MANAGED_SPEC_KIND_SCORE, MANAGED_SPEC_KIND_RATED_TARGETS})
CODE_SPEC_KINDS = frozenset({MANAGED_SPEC_KIND_CODE_APPLIED, MANAGED_SPEC_KIND_FULLY_CODED})
MANAGED_SPEC_KINDS = SCORE_SPEC_KINDS | CODE_SPEC_KINDS

#: The kinds that name no code. ⚠️ A reader takes `spec.get("code_id")` for these: the key is
#: absent, not null.
CODELESS_SPEC_KINDS = frozenset({MANAGED_SPEC_KIND_FULLY_CODED})

#: What follows the code's name in a column's heading. They are read in a picker, so they say
#: what the column is, not how it was made: the basis is a separate, stated field.
_HEADING_SUFFIX = {
    MANAGED_SPEC_KIND_SCORE: "(score)",
    MANAGED_SPEC_KIND_RATED_TARGETS: "(rated passages)",
    MANAGED_SPEC_KIND_CODE_APPLIED: "(code)",
}


def code_column_heading(code_name: str, kind: str) -> str:
    """The heading the tool gives a column about one code. The writers and the rename
    (`participant_scores.relabel_code_columns`) ask here, so the rename can tell a heading
    the tool wrote from one the researcher did."""
    return f"{code_name} {_HEADING_SUFFIX[kind]}".strip()


def build_managed_spec(kind: str, code_id: int | None, basis: str | None = None) -> str:
    """Serialise a managed column's provenance. Fails closed on an unknown kind, and on a
    kind given a code it does not take or refused one it needs."""
    if kind not in MANAGED_SPEC_KINDS:
        raise ValueError(
            f"unknown managed column kind {kind!r}; expected one of "
            f"{sorted(MANAGED_SPEC_KINDS)}"
        )
    if (code_id is None) != (kind in CODELESS_SPEC_KINDS):
        raise ValueError(f"managed column kind {kind!r} given code_id={code_id!r}")
    spec: dict = {"kind": kind}
    if code_id is not None:
        spec["code_id"] = code_id
    if basis is not None:
        spec["basis"] = basis
    return json.dumps(spec)


def parse_managed_spec(raw: str | None) -> dict | None:
    """Read a managed column's provenance, or None if it has none.

    Tolerant on the way OUT and strict on the way IN: a malformed or
    unrecognised spec reads as "not a managed column" rather than raising, so a
    hand-edited database or a file from a future build degrades to an ordinary
    (if read-only) column instead of 500ing every dataset request.
    """
    if not raw:
        return None
    try:
        spec = json.loads(raw)
    except (ValueError, TypeError):
        return None
    if not isinstance(spec, dict) or spec.get("kind") not in MANAGED_SPEC_KINDS:
        return None
    if spec["kind"] in CODELESS_SPEC_KINDS:
        return spec
    if not isinstance(spec.get("code_id"), int):
        return None
    return spec
