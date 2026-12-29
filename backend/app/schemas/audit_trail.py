"""The audit-trail page on the wire (ROADMAP row 65). Rules: `services/audit_trail_page.py`."""
from typing import Any, Literal

from pydantic import BaseModel

from .common import UTCTimestamp


class TrailThing(BaseModel):
    """Something a line is certainly about and that still exists, so it can be a link."""
    type: Literal["conversation", "document", "observation", "dataset", "dataset_column", "code",
                  "participant", "excerpt"]
    id: int
    #: What the app calls it now. None for a quote: its words are a person's.
    name: str | None = None


class AuditTrailLine(BaseModel):
    """One act, or a run of them. 🔴 No bare number travels: an entry's own id for a thing is not
    proof of which thing, so what is not in ``things`` cannot be named or linked."""
    #: The run's entries, newest and oldest. The same for a single act. They open a run (`fold=false`).
    newest_id: int
    oldest_id: int
    at: UTCTimestamp
    since: UTCTimestamp
    count: int
    #: Codings applied or removed, where the act is one of those: a bulk act is one entry for many.
    codings: int | None = None
    user_id: int | None = None
    #: None for something the app did itself, or a person this install no longer has.
    user_name: str | None = None
    kind: str | None = None
    entity_type: str
    action: str
    #: Which of an action's several acts it was (`audit_trail_page.ACTS`), on a run too. None = its plain one.
    act: str | None = None
    #: Role → thing: subject · source · dataset · column · code · participant · about. On a run, what
    #: every act in it shares.
    things: dict[str, TrailThing] = {}
    #: What a reader may see of the entry (`TrailReader`), a list of ids as its length. None on a run.
    details: dict[str, Any] | None = None


class AuditTrailStart(BaseModel):
    """Where the project's record begins. A project file carries no entries, so an imported project's
    begins at its import."""
    at: UTCTimestamp
    how: Literal["created", "imported", "duplicated", "unknown"]


class AuditTrailPage(BaseModel):
    lines: list[AuditTrailLine]
    #: Ask for entries before this one to go on. None = there are no earlier ones for these filters.
    next_before: int | None = None
    #: On the last page only, and of the whole record whatever the filters.
    start: AuditTrailStart | None = None


class AuditTrailPerson(BaseModel):
    id: int
    name: str
