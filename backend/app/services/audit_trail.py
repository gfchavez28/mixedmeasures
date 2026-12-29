"""What a READER of the audit trail is shown (#2093, decided 2026-12-23).

The log and its reader are not the same thing. The log keeps the old wording of an edited turn or
answer, because a withdrawal finds the person's quotes on a Canvas by it (`withdrawal_history`,
`withdrawal_redaction.answer_wordings`). The *Audit Trail* sheet goes to other people, and it
printed that wording beside the new one: a name taken out of a line was in both.

So a reader is told that something was edited, by whom and when, and never the words. This module is
the one place that says so; the Excel sheet and the audit-trail page (`audit_trail_page.py`) ask it, and
so does any later reader of the log.

- **`EDITED_WORDS`** — an edit's wording, never shown. A turn's becomes its two lengths, the shape a
  document paragraph's entry has always had (D6). An answer's does not: "Male" and "Female" differ by
  their lengths.
- **`NAMES_IN_USE`** — a title, a file name, a subject ID: shown only while something in the project
  is still called that. The rest of the workbook prints a title in use, so this adds nothing to it;
  one that was changed is gone from everywhere else. ⚠️ Matched by the words and never by
  `entity_id`: until migration `c3a7e1f9b5d8` a deleted conversation's id went to the next one, and
  the entries written then are still here.
- **`NEVER_SHOWN`** — a document's description, which is prose.

What is left out is named in the entry (`"not_shown": ["name"]`), so a reader is not told that
nothing was there. A null stays: it is an empty answer, or words already removed (`"redacted"`).

Not here, each a decision: a *deleted* entry's title or ID (what it was called then, and nothing else
says which it was, #2091), `withdrawn` (D9), and the researcher's own labels — a code, a category, a
variable, a canvas. A memo's and a note's words are never logged (`audit.LOGGED_PROSE`, #2094).

Guard: `tests/test_trail_words_2093.py` drives each door and reads both; its census fails a new
entry about a source, a passage, an answer, a memo or a note until somebody decides.
"""

from __future__ import annotations

import json
from collections.abc import Callable

from sqlalchemy.orm import Session

from ..models.audit import AuditEntry
from ..models.conversation import Conversation
from ..models.dataset import Dataset
from ..models.document import Document
from ..models.observation import Observation
from . import media_storage

Kind = tuple[str, str]

#: entity type, action → where the words are. A dot steps into the clip's `old` and `new`.
EDITED_WORDS: dict[Kind, tuple[str, ...]] = {
    ("segment", "segment_updated"): ("old_text", "new_text"),
    ("segment", "clip_update"): ("old.text", "new.text"),
    ("dataset_value", "value_updated"): ("old_value", "new_value"),
}

#: A turn's wording, and the length that stands in for it.
_AS_LENGTH = {"old_text": "old_length", "new_text": "new_length"}

#: entity type, action → each key, and the column that says whether it is in use.
NAMES_IN_USE: dict[Kind, dict] = {
    ("conversation", "imported"): {"name": Conversation.name},
    ("conversation", "updated"): {"name": Conversation.name, "subject_id": Conversation.subject_id},
    ("document", "imported"): {"name": Document.name},
    ("document", "updated"): {"name": Document.name},
    ("dataset", "imported"): {"name": Dataset.name},
    ("dataset", "dataset_created"): {"name": Dataset.name},
    ("observation", "observation_create"): {"name": Observation.name},
    ("observation", "observation_update"): {"name": Observation.name},
    ("observation", "segmentation_freeze"): {"name": Observation.name},
    ("observation", "segmentation_unfreeze"): {"name": Observation.name},
    # A recording's file name cannot be edited, so removing the file and adding it again is how a
    # name comes out of one: its *delete* follows this rule, not a source's.
    **{(kind, action): {"filename": owner.media_filename}
       for kind, owner in ((media_storage.CONVERSATION, Conversation),
                           (media_storage.OBSERVATION, Observation))
       for action in ("media_upload", "media_copy", "media_delete")},
}

NEVER_SHOWN: dict[Kind, tuple[str, ...]] = {
    ("document", "updated"): ("description",),
}

_KINDS_WITH_WORDS = {*EDITED_WORDS, *NAMES_IN_USE, *NEVER_SHOWN}


class TrailReader:
    """One project's entries, as a reader is shown them. The names in use are read when first asked."""

    def __init__(self, db: Session, project_id: int):
        self._db = db
        self._project_id = project_id
        self._names: dict[object, set[str]] = {}

    def details(self, entry: AuditEntry) -> str:
        """The entry's details, less the words. "" for none, and for an entry of a kind that holds
        words whose details cannot be read: what cannot be judged is not shown."""
        kind = (entry.entity_type, entry.action)
        if not entry.details or kind not in _KINDS_WITH_WORDS:
            return entry.details or ""
        try:
            details = json.loads(entry.details)
        except (TypeError, ValueError):
            return ""
        if not isinstance(details, dict):
            return ""
        left_out: list[str] = []

        def leave_out(path: str, unless: Callable[[str], bool] = lambda _: False) -> None:
            *steps, key = path.split(".")
            holder = details
            for step in steps:
                holder = holder.get(step)
                if not isinstance(holder, dict):
                    return
            if isinstance(holder.get(key), str) and not unless(holder[key]):
                if key in _AS_LENGTH:
                    details[_AS_LENGTH[key]] = len(holder[key])
                else:
                    left_out.append(path)
                del holder[key]

        for path in (*EDITED_WORDS.get(kind, ()), *NEVER_SHOWN.get(kind, ())):
            leave_out(path)
        for key, column in NAMES_IN_USE.get(kind, {}).items():
            leave_out(key, unless=lambda name, column=column: name in self._in_use(column))
        if left_out:
            details["not_shown"] = left_out
        return json.dumps(details)

    def _in_use(self, column) -> set[str]:
        if column not in self._names:
            self._names[column] = {
                name for (name,) in self._db.query(column)
                .filter(column.class_.project_id == self._project_id, column.isnot(None))
            }
        return self._names[column]
