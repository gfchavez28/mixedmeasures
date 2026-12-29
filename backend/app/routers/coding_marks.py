"""The "fully coded" mark (#1629, ROADMAP row 62). Every rule is in
`services/coding_marks.py`; this router gates the project, turns a refusal into a sentence
and writes the audit entries.

🔴 A mark is always the CALLER's own. There is no way to read whose a colleague's is, and how
MANY colleagues marked a source is sent only to a request that asks (`include_others`) —
which the client does only while it is not withholding colleagues' work.
"""
from contextlib import contextmanager
from typing import Iterator

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.orm import Session

from ..auth import get_current_user
from ..database import get_db
from ..models.user import User
from ..schemas.coding_mark import (
    CodingMarkCode,
    CodingMarkCount,
    CodingMarkResponse,
    CodingMarkSource,
    CodingMarksResponse,
    CodingMarksUpdate,
)
from ..services import coding_marks as rules
from ..services.audit import log_action
from .helpers import _get_project_or_404, parse_source_ids

router = APIRouter(prefix="/api/projects/{project_id}/coding-marks", tags=["coding-marks"])

_NOT_FOUND = {
    rules.CONVERSATION: "Conversation not found",
    rules.DOCUMENT: "Document not found",
    rules.QUESTION: "Variable not found",
}


def _response(db: Session, project_id: int, user_id: int, sources, include_others: bool):
    others = None
    if include_others:
        others = [
            CodingMarkCount(source_type=s.type, source_id=s.id, coders=n)
            for s, n in sorted(rules.other_coders_marks(db, project_id, user_id, sources).items())
        ]
    return CodingMarksResponse(
        marks=[
            CodingMarkResponse(
                source_type=m.source.type, source_id=m.source.id,
                marked_at=m.marked_at, code_count=m.code_count,
                codes_to_check=[
                    CodingMarkCode(id=c.id, name=c.name, color=c.color) for c in m.codes_to_check
                ],
                new_answers=m.new_answers,
            )
            for m in rules.marks_of_coder(db, project_id, user_id, sources)
        ],
        others=others,
    )


@router.get("", response_model=CodingMarksResponse)
def list_coding_marks(
    project_id: int,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
    # Bare defaults, so a direct call gets None rather than a `Query` object.
    conversation_id: int | None = None,
    document_id: int | None = None,
    text_column_ids: str | None = None,
    include_others: bool = False,
):
    """The caller's marks: on the named source(s), or — naming none — in the whole project.

    An id that is not this project's simply has no mark, so it answers with nothing.
    """
    _get_project_or_404(db, project_id, user.id)
    sources = None
    if conversation_id is not None or document_id is not None or text_column_ids is not None:
        sources = [rules.Source(rules.QUESTION, i) for i in parse_source_ids(text_column_ids) or []]
        if conversation_id is not None:
            sources.append(rules.Source(rules.CONVERSATION, conversation_id))
        if document_id is not None:
            sources.append(rules.Source(rules.DOCUMENT, document_id))
    return _response(db, project_id, user.id, sources, include_others)


@router.put("", response_model=CodingMarksResponse)
def set_coding_marks(
    project_id: int,
    data: CodingMarksUpdate,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Mark or unmark sources as fully coded by the caller; answers with their marks on those
    sources. Marking again lists the codebook as it is now."""
    _get_project_or_404(db, project_id, user.id)
    sources = write_marks(db, project_id, user.id, data.sources, marked=data.marked)
    db.commit()
    return _response(db, project_id, user.id, sources, include_others=False)


@contextmanager
def refusals_said() -> Iterator[None]:
    """The marks' refusals as sentences, for this router and the setup window's."""
    try:
        yield
    except rules.SourceNotFound as exc:
        raise HTTPException(status_code=404, detail=_NOT_FOUND[exc.args[0]]) from None
    except rules.NotAQuestion as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from None


def write_marks(
    db: Session, project_id: int, user_id: int, sources: list[CodingMarkSource], *, marked: bool,
) -> list[rules.Source]:
    """Mark or unmark, with an audit entry each. The one write behind both doors: a coding
    page's button, and the setup window's list (`routers/code_variables.py`). The caller
    commits."""
    named = [rules.Source(s.source_type, s.source_id) for s in sources]
    with refusals_said():
        n_codes = rules.set_marks(db, project_id, user_id, named, marked=marked)
    for source in dict.fromkeys(named):
        log_action(
            db,
            action="marked_fully_coded" if marked else "unmarked_fully_coded",
            entity_type=source.type, entity_id=source.id,
            user_id=user_id, project_id=project_id,
            details={"code_count": n_codes} if marked else None,
        )
    return named
