"""The audit-trail page: who did what in this project, and when (ROADMAP row 65).

Read-only. What a line may say and name is decided in `services/audit_trail_page.py` and
`services/audit_trail.py`; this router gates the project and shapes the answer.

🔴 While colleagues' work is hidden the page shows the viewer's own entries only (D424), and the server
narrows only what a request asks it to: the client sends ``coder_ids``, as every export does (#1530).
Here a list that holds no id is NOBODY, never everyone.
"""
from datetime import date

from fastapi import APIRouter, Depends, Query
from sqlalchemy.orm import Session

from ..auth import get_current_user
from ..database import get_db
from ..models.user import User
from ..schemas.audit_trail import (
    AuditTrailLine,
    AuditTrailPage,
    AuditTrailPerson,
    AuditTrailStart,
    TrailThing,
)
from ..services import audit_trail_page as trail
from .helpers import _get_project_or_404, parse_source_ids

router = APIRouter(prefix="/api/projects/{project_id}/audit-trail", tags=["audit-trail"])


@router.get("", response_model=AuditTrailPage)
def get_audit_trail_page(  # def, not async: a filter that matches little walks the project's entries
    project_id: int,
    coder_ids: str | None = Query(None, description="Only these people's entries; absent = everyone's"),
    kind: str | None = Query(None, pattern=f"^({'|'.join(trail.KINDS)})$"),
    date_from: date | None = Query(None, description="First day shown, on the reader's calendar"),
    date_to: date | None = Query(None, description="Last day shown"),
    before: int | None = Query(None, ge=1),
    since_id: int | None = Query(None, ge=1, description="With fold=false: a run's oldest entry"),
    fold: bool = True,
    lines: int = Query(50, ge=1, le=200),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    _get_project_or_404(db, project_id, user.id)
    page = trail.read_page(
        db, project_id, coder_ids=parse_source_ids(coder_ids), kind=kind,
        date_from=date_from, date_to=date_to, before=before, since_id=since_id, fold=fold, lines=lines,
    )
    names = trail.user_names(db, (line.user_id for line in page.lines))
    start = trail.record_start(db, project_id) if page.next_before is None and since_id is None else None
    return AuditTrailPage(
        lines=[
            AuditTrailLine(
                newest_id=line.newest_id, oldest_id=line.oldest_id, at=line.at, since=line.since,
                count=line.count, codings=line.codings, user_id=line.user_id,
                user_name=names.get(line.user_id), kind=line.kind,
                entity_type=line.entity_type, action=line.action, act=line.act,
                things={role: TrailThing(type=t.type, id=t.id, name=t.name)
                        for role, t in line.things.items()},
                details=line.details,
            )
            for line in page.lines
        ],
        next_before=page.next_before,
        start=AuditTrailStart(at=start.at, how=start.how) if start else None,
    )


@router.get("/people", response_model=list[AuditTrailPerson])
def list_audit_trail_people(  # def, not async: it reads every entry of the project once
    project_id: int,
    coder_ids: str | None = Query(None),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Who has an entry in this project, for the page's *Who* menu."""
    _get_project_or_404(db, project_id, user.id)
    return [
        AuditTrailPerson(id=i, name=name)
        for i, name in trail.people_with_entries(db, project_id, parse_source_ids(coder_ids))
    ]
