"""Codes as participant variables (ROADMAP row 62): what can be chosen, and choosing it.

Every rule is in `services/code_variables.py`. This router gates the project, holds the
participant table's turn, turns a refusal into a sentence and writes the audit entry.

🔴 **Fail closed while blind.** Who has finished what, and whose coding was chosen, are
colleagues' work. Both are left out unless the request says the viewer is not blind
(`include_team`), so a caller that forgets to say so learns nothing.
"""
from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.orm import Session

from ..auth import get_current_user, reliability_coder_clause
from ..database import get_db
from ..models.dataset import Dataset
from ..models.user import User
from ..schemas.code_variable import (
    CodeVariableProgress,
    CodeVariablesPreview,
    CodeVariablesResponse,
    CodeVariablesSaved,
    CodeVariableSource,
    CodeVariablesUpdate,
)
from ..schemas.coding_mark import CodingMarkSource
from ..services import code_variables as rules
from ..services.audit import log_action
from ..services.coding_marks import Source, codes_counted_as_one
from ..services.column_cleanup import plan_column_removal
from ..services.participant_dataset import create_participant_dataset, get_participant_dataset
from ..services.participant_scores import (
    ParticipantTableBusy,
    participant_table_turn,
    refresh_participant_dataset,
)
from .coding_marks import refusals_said, write_marks
from .dataset import _removal_plan_response
from .helpers import _get_project_or_404

router = APIRouter(prefix="/api/projects/{project_id}/code-variables", tags=["code-variables"])


def _own(settings: rules.Settings | None, user_id: int) -> bool:
    """Do the columns rest on this viewer's work alone?"""
    return (settings is not None and settings.basis == rules.CODE_BASIS_ONE_CODER
            and settings.coder_id == user_id)


def _progress(
    progress, settings: rules.Settings | None, user_id: int, include_team: bool,
) -> CodeVariableProgress | None:
    if progress is None or not (include_team or _own(settings, user_id)):
        return None
    return CodeVariableProgress(
        fully_coded=progress.fully_coded, partly=progress.partly,
        unfinished=progress.unfinished, no_material=progress.no_material,
        on_a_joined_turn=progress.on_a_joined_turn,
    )


@router.get("", response_model=CodeVariablesResponse)
def get_code_variables(
    project_id: int,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
    include_team: bool = False,
):
    """What is chosen, what each person's material is, and how many people it can fill in."""
    _get_project_or_404(db, project_id, user.id)
    state = rules.read_state(db, project_id, coder_ids=None if include_team else [user.id])
    settings = state.settings or rules.Settings()
    hidden = (
        settings.basis == rules.CODE_BASIS_ONE_CODER and settings.coder_id is not None
        and not include_team and settings.coder_id != user.id
    )
    return CodeVariablesResponse(
        code_ids=state.code_ids, basis=settings.basis,
        coder_id=None if hidden else settings.coder_id, coder_hidden=hidden,
        sources=[
            CodeVariableSource(
                source_type=s.source.type, source_id=s.source.id, name=s.name,
                dataset_name=s.dataset_name, participants=s.participants,
                counted=s.counted, has_coding=s.has_coding,
            )
            for s in state.sources
        ],
        synonyms=codes_counted_as_one(db, project_id),
        room_for=state.room_for,
        progress=_progress(state.progress, settings, user.id, include_team),
    )


def _whose(db: Session, data: CodeVariablesUpdate, stored: rules.Settings | None) -> int | None:
    """The coder a choice of one coder names, or a 400."""
    if data.basis != rules.CODE_BASIS_ONE_CODER:
        return None
    coder_id = data.coder_id
    if coder_id is None and stored is not None and stored.basis == rules.CODE_BASIS_ONE_CODER:
        coder_id = stored.coder_id
    # A person who still codes here: anyone else's marks never count, so every cell would be
    # blank for a reason the table could not show.
    if coder_id is None or db.query(User.id).filter(
        User.id == coder_id, User.archived.is_(False), reliability_coder_clause(),
    ).first() is None:
        raise HTTPException(status_code=400, detail="Choose a coder whose coding to use.")
    return coder_id


def _asked(db: Session, project_id: int, data: CodeVariablesUpdate, for_code: int | None) -> list[int]:
    """The codes a request chooses: the ones it lists, and ``for_code`` where no variable answers
    for it yet — asked here, because only the server knows a synonym's is its group's."""
    chosen = list(dict.fromkeys(data.code_ids))
    if for_code is None or for_code in chosen:
        return chosen
    return chosen if rules.column_for_code(db, project_id, for_code) is not None else [*chosen, for_code]


@router.post("/preview", response_model=CodeVariablesPreview)
def preview_code_variables(
    project_id: int,
    data: CodeVariablesUpdate,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
    include_team: bool = False,
    for_code: int | None = None,
):
    """What saving this choice would add, remove and fill in, with its ticks counted. A refusal
    the save would give is a sentence here, not an error: the window shows it beside the choice
    that caused it.

    ``for_code`` is the Codebook's *Compare scores by this code*: that code joins the choice, and
    who is filled in is told for it alone."""
    _get_project_or_404(db, project_id, user.id)
    dataset = get_participant_dataset(db, project_id)
    settings = _settings(db, data, dataset)
    try:
        column_id = rules.column_for_code(db, project_id, for_code) if for_code is not None else None
        code_ids = rules.check_choice(
            db, project_id, _asked(db, project_id, data, for_code), settings)
        with refusals_said():
            found = rules.preview(
                db, project_id, user.id, code_ids, settings,
                mark=_sources(data.mark), unmark=_sources(data.unmark), about=for_code)
    except rules.CodeNotFound:
        raise HTTPException(status_code=404, detail="Code not found") from None
    except (rules.NotChoosable, rules.TooManyValues) as refusal:
        return CodeVariablesPreview(refusal=str(refusal))
    removal = (
        _removal_plan_response(db, plan_column_removal(db, project_id, found.going))
        if found.going else None
    )
    progress = _progress(found.progress, settings, user.id, include_team)

    def told(sources: set[Source]) -> list[CodingMarkSource] | None:
        return None if progress is None else [
            CodingMarkSource(source_type=s.type, source_id=s.id) for s in sorted(sources)]
    return CodeVariablesPreview(
        code_ids=code_ids, columns_added=found.added, columns_removed=len(found.going),
        removal=removal, refusal=removal.refusal if removal is not None else None,
        progress=progress, unfinished=told(found.holding.blank),
        partly_finished=told(found.holding.partly),
        column_id=column_id,
        out_of_date=column_id is not None and dataset is not None and bool(dataset.managed_stale),
    )


def _settings(db: Session, data: CodeVariablesUpdate, dataset: Dataset | None) -> rules.Settings:
    stored = rules.parse_settings(dataset.managed_settings) if dataset is not None else None
    return rules.Settings(
        basis=data.basis, coder_id=_whose(db, data, stored),
        question_ids=frozenset(data.question_ids),
    )


def _sources(named: list[CodingMarkSource]) -> list[Source]:
    return [Source(s.source_type, s.source_id) for s in named]


@router.put("", response_model=CodeVariablesSaved)
def set_code_variables(
    project_id: int,
    data: CodeVariablesUpdate,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
    include_team: bool = False,
    for_code: int | None = None,
):
    """Make exactly these codes participant variables (and ``for_code``, as in the preview), then
    refresh the table.

    Creates the participant table if there is none. The columns are committed before the
    refresh reads anything (`refresh_participant_dataset` says why), so a refresh that fails
    leaves them empty in a table marked out of date, never half filled.
    """
    _get_project_or_404(db, project_id, user.id)
    try:
        with participant_table_turn(project_id):
            dataset = get_participant_dataset(db, project_id)
            settings = _settings(db, data, dataset)
            code_ids = rules.check_choice(
                db, project_id, _asked(db, project_id, data, for_code), settings)
            # Before the columns: a refusal below takes these with it, and the refresh reads them.
            for named, marked in ((data.mark, True), (data.unmark, False)):
                if named:
                    write_marks(db, project_id, user.id, named, marked=marked)
            if dataset is None:
                if not code_ids:
                    db.commit()
                    return CodeVariablesSaved(
                        dataset_id=None, columns_added=0, columns_removed=0, metrics_removed=0)
                dataset = create_participant_dataset(db, project_id)
                log_action(
                    db, action="participant_dataset_created", entity_type="dataset",
                    entity_id=dataset.id, user_id=user.id, project_id=project_id,
                )
            dataset_id = dataset.id
            changed = rules.choose(db, dataset, code_ids, settings)
            log_action(
                db, action="code_variables_set", entity_type="dataset", entity_id=dataset_id,
                user_id=user.id, project_id=project_id,
                details={"code_ids": code_ids, "question_ids": sorted(settings.question_ids),
                         "basis": settings.basis},
            )
            db.commit()
            report = refresh_participant_dataset(db, project_id)
            db.commit()
    except ParticipantTableBusy as busy:
        raise HTTPException(status_code=409, detail=str(busy)) from None
    except rules.CodeNotFound:
        raise HTTPException(status_code=404, detail="Code not found") from None
    except (rules.NotChoosable, rules.TooManyValues) as refusal:
        raise HTTPException(status_code=400, detail=str(refusal)) from None
    return CodeVariablesSaved(
        dataset_id=dataset_id,
        columns_added=changed.added + report.columns_added,
        columns_removed=changed.removed + report.columns_removed,
        metrics_removed=changed.metrics_removed + report.metrics_removed,
        synced_at=report.synced_at,
        progress=_progress(report.code_progress, settings, user.id, include_team),
        column_id=rules.column_for_code(db, project_id, for_code) if for_code is not None else None,
    )
