from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy.orm import Session
from sqlalchemy import func

from ..database import get_db
from ..models.user import User
from ..models.segment import Segment
from ..models.code import Code
from ..models.code_application import CodeApplication
from ..models.code_set import CodeSet
from ..models.conversation import Conversation
from ..models.document import Document
from ..models.observation import Observation
from ..schemas.coding import (
    ApplyCodeRequest,
    BulkCodeRequest,
    CodeApplicationResponse,
    BulkCodeResponse,
    CodingProgressResponse,
    MagnitudeValueUpdate,
    NotRatableCodeCountResponse,
    RatingQueueCodeCountResponse,
    RatingQueueEntryResponse,
    ReplacedOnTarget,
    RatingQueueResponse,
    RatingQueueViewCountsResponse,
)
from ..auth import get_current_user
from ..services.audit import log_action
from ..services.coding_counts import (
    coded_segment_count,
    participant_segment_count,
)
from ..services.consensus import consensus_enabled
from ..services.consensus_staleness import mark_consensus_stale
from ..services.participant_scores import mark_participant_scores_stale
from ..services.coding_layers import project_scoped_segments
from ..services.segment_groups import group_target_ids
from ..services.rating_queue import (
    DEFAULT_QUEUE_LIMIT, RATING_VIEW_PATTERN, VIEW_UNRATED, RatingQueueError, build_rating_queue,
)
from ..services import code_sets as code_set_rules
from ..services import magnitude
from ..services.coding_layers import build_effective_code_map
from ..schemas.code_set import CodeSetSelectionRequest, CodeSetSelectionResponse
from .helpers import _get_project_or_404, _verify_segment_ownership, _verify_conversation_ownership

router = APIRouter(prefix="/api", tags=["coding"])


HIDDEN_SEGMENT_CODING_MESSAGE = (
    "This passage has been merged or split, so it is not shown and cannot be coded. "
    "Code the passage shown in its place."
)


def _refuse_hidden_segment(segment: Segment) -> None:
    """#1819 — no coding is written onto, or taken off, a passage a merge or split HID.

    A hidden passage (`merged_into_id` or `split_into_id` set — `visible_segment_filter`'s
    rule) is on no workbench, so a coding there is one nobody can see: measured 2026-11-26f, a
    note on a merged-away turn selected that turn, and a chord then coded it unseen. Its own
    codings are kept — the merge's or split's undo brings them back — so a REMOVE is refused
    too (a chord on a hidden turn that already holds the code would take it off unseen), and so
    is a rating or a code-set choice. 409: the request conflicts with what the passage now is
    (`segment_operations._refuse_undo_of_hidden`'s shape). Every segment-coding door asks it;
    `bulk_code` fails a hidden id like a missing one. Guard: `test_hidden_segment_coding_1819.py`.
    """
    if segment.merged_into_id is not None or segment.split_into_id is not None:
        raise HTTPException(status_code=409, detail=HIDDEN_SEGMENT_CODING_MESSAGE)


def _get_segment_project_id(db: Session, segment: Segment) -> int | None:
    """Get project_id for a segment via its parent (conversation, document, or
    observation).

    A missing parent arm here does NOT fail open — it returns None, and the callers
    turn that into a 400 "same project" refusal. But it is a helper that LIES about
    a perfectly valid segment, and it was masking the (now-fixed) fail-open in
    `_verify_segment_ownership`. Every Segment parent gets an arm.
    """
    if segment.conversation_id:
        conv = db.query(Conversation).filter(Conversation.id == segment.conversation_id).first()
        return conv.project_id if conv else None
    elif segment.document_id:
        doc = db.query(Document).filter(Document.id == segment.document_id).first()
        return doc.project_id if doc else None
    elif segment.observation_id:
        obs = db.query(Observation).filter(Observation.id == segment.observation_id).first()
        return obs.project_id if obs else None
    return None


def _mark_segment_consensus_stale(db: Session, project_id: int, segment: Segment) -> None:
    """Mark this segment (and its visible group siblings) for consensus recompute.

    A coded segment's consensus depends on every coder's layer, so an apply/remove
    by ANY coder invalidates it. Grouped coding fans out to the group's visible
    siblings, so they invalidate too. Gated on multi-coder (no-op for single-coder
    projects) and drained by the background sweep (Track J · J2-3, Slab 5b).

    🔴 **THE RATING-SCORE MARKER RUNS FIRST AND IS NOT GATED (row 45 step 4).**
    The `consensus_enabled` early return below is correct for CONSENSUS, which is
    meaningless with one voter — and wrong for anything derived from RATINGS,
    which is not: the rollup has a sole-voter arm precisely so a single-coder
    project (the default install) produces scores. Putting the call above the
    gate is what stops those projects holding a score that is never marked out of
    date. Do not "tidy" it below.
    """
    mark_participant_scores_stale(db, project_id)
    if not consensus_enabled(db):
        return
    ids = [segment.id]
    if segment.group_id:
        ids = [
            r[0] for r in db.query(Segment.id).filter(
                Segment.group_id == segment.group_id,
                Segment.merged_into_id == None,  # noqa: E711
                Segment.split_into_id == None,  # noqa: E711
            ).all()
        ]
        if segment.id not in ids:
            ids.append(segment.id)
    mark_consensus_stale(db, project_id, segment_ids=ids)


def _fan_out_rating(
    db: Session, segment: Segment, code_id: int, user_id: int, rating: float | None,
) -> None:
    """Write THIS coder's rating (and clear the merge flag) across a segment group.

    A group is coded as ONE unit — that is what it is for — so it is rated as one
    unit; rating its members differently would be a distinction the interface
    never offered. ⚠️ #869 (f): there are THREE doors that write a rating
    (`set_code_magnitude`, `apply_code`'s first apply, `apply_code`'s re-rate on
    an existing row) and two of them fanned out while the third updated one
    row. The rule lives HERE so a fourth door cannot forget it. No-op outside a
    group. Scoped to this coder's rows and to VISIBLE members, exactly like the
    apply path's sibling loop.
    """
    if not segment.group_id:
        return
    db.query(CodeApplication).filter(
        CodeApplication.code_id == code_id,
        CodeApplication.user_id == user_id,
        CodeApplication.segment_id.in_(
            db.query(Segment.id).filter(
                Segment.group_id == segment.group_id,
                Segment.merged_into_id == None,  # noqa: E711
                Segment.split_into_id == None,  # noqa: E711
            )
        ),
    ).update({"magnitude": rating, "magnitude_conflict": None}, synchronize_session=False)


@router.post("/segments/{segment_id}/codes/{code_id}", response_model=CodeApplicationResponse)
async def apply_code(
    segment_id: int,
    code_id: int,
    data: ApplyCodeRequest = None,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db)
):
    """Apply a code to a segment. Target: <50ms response time."""
    # Verify ownership and that segment exists
    segment = _verify_segment_ownership(db, segment_id, user.id)
    _refuse_hidden_segment(segment)  # #1819

    code = db.query(Code).filter(Code.id == code_id).first()
    if not code:
        raise HTTPException(status_code=404, detail="Code not found")

    if not code.is_active:
        raise HTTPException(status_code=400, detail="Code is inactive")

    # Verify segment and code belong to the same project
    project_id = _get_segment_project_id(db, segment)
    if not project_id or project_id != code.project_id:
        raise HTTPException(status_code=400, detail="Segment and code must belong to the same project")

    # Check if already applied by THIS coder (per-coder layer; #J2-1b).
    # Scoped to user.id so a second coder applying the same code creates their
    # own layer row instead of silently no-op'ing on the first coder's row.
    existing = db.query(CodeApplication).filter(
        CodeApplication.segment_id == segment_id,
        CodeApplication.code_id == code_id,
        CodeApplication.user_id == user.id
    ).first()

    # #35 — a rating supplied here is validated against the code's declared scale
    # BEFORE anything is written, so a bad value cannot half-apply a code. Omitted
    # and explicit-null are different instructions (see `ApplyCodeRequest`).
    rating_supplied = bool(data and "magnitude" in data.model_fields_set)
    rating = None
    if rating_supplied:
        try:
            rating = magnitude.validate_value(code, data.magnitude)
        except magnitude.MagnitudeError as exc:
            raise HTTPException(status_code=400, detail=str(exc))

    # 🔴 #1028 — a VALUE of a code set replaces this coder's other value of that
    # set, here as at the set's own endpoint. This door is where a chord, a click
    # in the code list, the context menu and *+ Add code* all land, and it used to
    # ADD a second value: the coder dropped out of the set's α on that passage and
    # no consensus row was written, with nothing on screen saying so. Across the
    # segment GROUP, because the apply below fans out to it. Before the `existing`
    # return: a coder holding two values who presses one of them is choosing it.
    removed = code_set_rules.clear_rivals_before_apply(
        db, code, user_id=user.id, segment_ids=group_target_ids(db, segment),
    )
    replaced = code_set_rules.replaced_code_ids(removed)
    # #1070 — per SEGMENT as well: a group's siblings can lose different values,
    # and the undo has to put back each one's own.
    replaced_by_target = [
        ReplacedOnTarget(segment_id=sid, replaced_code_ids=sorted(set(ids)))
        for sid, ids in sorted(removed.items()) if ids
    ]

    if existing:
        # Already applied by this coder. Re-applying is a no-op EXCEPT for a
        # rating: variant A's flow can arrive here when a coder re-rates, and
        # silently discarding the value would make the strip appear to save.
        # ⚠️ #869 (f): the group fan-out runs here too — this was the one rating
        # door that updated a single row. It runs whenever the segment is grouped,
        # not only when THIS row changed, because a sibling may carry a stale
        # value or a merge flag this row does not.
        rerated = rating_supplied and (
            existing.magnitude != rating
            or existing.magnitude_conflict is not None
            or segment.group_id
        )
        if rerated:
            existing.magnitude = rating
            # #35 — rating it again IS the adjudication of a merge conflict.
            existing.magnitude_conflict = None
            _fan_out_rating(db, segment, code_id, user.id, rating)
        if replaced:
            log_action(
                db, action="code_set_selection", entity_type="code_application",
                entity_id=existing.id, user_id=user.id, project_id=project_id,
                details={"segment_id": segment_id, "code_id": code_id,
                         "replaced_code_ids": replaced},
            )
        if rerated or replaced:
            _mark_segment_consensus_stale(db, project_id, segment)
            db.commit()
        return CodeApplicationResponse(
            segment_id=segment_id,
            code_id=code_id,
            applied=True,
            created_at=existing.created_at,
            magnitude=existing.magnitude,
            replaced_code_ids=replaced,
            replaced_by_target=replaced_by_target,
        )

    # Apply code
    application = CodeApplication(
        segment_id=segment_id,
        code_id=code_id,
        user_id=user.id,
        attribution=data.attribution if data else None,
        magnitude=rating,
    )
    db.add(application)

    # If segment is in a group, apply to all visible segments in group
    if segment.group_id:
        group_segments = db.query(Segment).filter(
            Segment.group_id == segment.group_id,
            Segment.id != segment_id,
            Segment.merged_into_id == None,
            Segment.split_into_id == None,
        ).all()

        for group_seg in group_segments:
            existing_group = db.query(CodeApplication).filter(
                CodeApplication.segment_id == group_seg.id,
                CodeApplication.code_id == code_id,
                CodeApplication.user_id == user.id
            ).first()

            if not existing_group:
                # #35 — the rating fans out with the code. A segment group is
                # coded as ONE unit (that is what the group is for), so rating
                # the group's segments differently would be a distinction the UI
                # never offered the coder a way to make.
                group_app = CodeApplication(
                    segment_id=group_seg.id,
                    code_id=code_id,
                    user_id=user.id,
                    attribution=data.attribution if data else None,
                    magnitude=rating,
                )
                db.add(group_app)

    # Flush to get the application.id without committing
    db.flush()

    # A sibling that was ALREADY coded (before it joined the group, or by an
    # earlier apply) was skipped above and still carries its old rating; the
    # group is rated as one unit, so a rating given now reaches it too (#869 f).
    if rating_supplied:
        _fan_out_rating(db, segment, code_id, user.id, rating)

    log_action(
        db,
        action="code_applied",
        entity_type="code_application",
        entity_id=application.id,
        user_id=user.id,
        project_id=project_id,
        details={
            "segment_id": segment_id, "code_id": code_id,
            # #1028 — provenance of the swap: which of this coder's values the
            # apply removed. Only present when it removed something.
            **({"replaced_code_ids": replaced} if replaced else {}),
        },
    )
    _mark_segment_consensus_stale(db, project_id, segment)
    db.commit()

    return CodeApplicationResponse(
        segment_id=segment_id,
        code_id=code_id,
        applied=True,
        created_at=application.created_at,
        magnitude=application.magnitude,
        replaced_code_ids=replaced,
        replaced_by_target=replaced_by_target,
    )


# This segment plus its VISIBLE group siblings — the targets one act covers.
#
# MOVED to `services/segment_groups.py` on 2026-09-22 (queue row 49) and
# re-exported here under its old private name, the #578 pattern: the bulk coding
# import writes code-set selections and a SERVICE may not import a ROUTER, while
# `code-sets.md` §6 requires the import and the workbench to hand
# `apply_selection` the SAME sibling ids (it does not re-derive the group,
# precisely so two derivations cannot drift). Behaviour is unchanged and no call
# site moved.
_group_target_ids = group_target_ids


@router.post(
    "/segments/{segment_id}/code-sets/{set_id}/selection",
    response_model=CodeSetSelectionResponse,
)
def set_segment_code_set_selection(
    segment_id: int,
    set_id: int,
    data: CodeSetSelectionRequest,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Choose ONE member of a code set on a segment — the row-48 write path.

    One transaction: delete this coder's other members of the set on this target
    (and its group siblings), insert the chosen one, mark staleness ONCE.

    ⚠️ **A plain `def`, not `async def` (#837).** It does only synchronous DB work
    and awaits nothing, so `async def` would run that work on the event loop. A
    direct-call test must therefore NOT wrap it in `asyncio.run`.
    """
    segment = _verify_segment_ownership(db, segment_id, user.id)
    _refuse_hidden_segment(segment)  # #1819
    project_id = _get_segment_project_id(db, segment)
    if not project_id:
        raise HTTPException(status_code=400, detail="Segment is not in a project")

    code_set = db.query(CodeSet).filter(
        CodeSet.id == set_id, CodeSet.project_id == project_id,
    ).first()
    if not code_set:
        raise HTTPException(status_code=404, detail="Code set not found")

    code = None
    if data.code_id is not None:
        code = db.query(Code).filter(
            Code.id == data.code_id, Code.project_id == project_id,
        ).first()
        if not code:
            raise HTTPException(status_code=404, detail="Code not found")
        # A member deactivated after it joined stays a member (the historical
        # record needs it) but cannot be CHOSEN — offering a control the server
        # then refuses is the #806 shape, so the panel filters on the same rule.
        if not code.is_active:
            raise HTTPException(status_code=400, detail="Code is inactive")

    index = code_set_rules.build_code_set_index(
        db, project_id, build_effective_code_map(db, project_id),
    )
    resolved = index.by_id(set_id)
    if resolved is None:
        raise HTTPException(status_code=404, detail="Code set not found")

    try:
        outcome = code_set_rules.apply_selection(
            db, resolved, user_id=user.id, code_id=data.code_id,
            segment_ids=_group_target_ids(db, segment),
        )
    except code_set_rules.SetSelectionError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    chosen, removed = outcome.code_id, outcome.removed

    log_action(
        db, action="code_set_selection", entity_type="code_application",
        entity_id=segment_id, user_id=user.id, project_id=project_id,
        details={"segment_id": segment_id, "set_id": set_id, "code_id": chosen},
    )
    _mark_segment_consensus_stale(db, project_id, segment)
    db.commit()
    return CodeSetSelectionResponse(set_id=set_id, code_id=chosen, removed=removed)


@router.patch("/segments/{segment_id}/codes/{code_id}/magnitude", response_model=CodeApplicationResponse)
def set_code_magnitude(
    segment_id: int,
    code_id: int,
    data: MagnitudeValueUpdate,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Set or clear THIS coder's rating on an already-applied code (#35).

    Separate from `apply_code` on purpose. That endpoint returns early when the
    application already exists, so it is structurally unable to edit one — and
    "edit the rating afterwards" is a requirement, not a nicety: it is the only
    way to correct a mis-keyed value, and the one affordance Dedoose's own
    interface provides (weights are editable in its Selection Info panel).

    ⚠️ Rates the CALLER's application only, never a colleague's — the per-coder
    layer rule. A rating is that coder's judgement; overwriting someone else's
    would fabricate agreement, which is the one thing a reliability statistic
    must never be handed.

    ⚠️ `magnitude: null` UNRATES. It does not write 0.
    """
    segment = _verify_segment_ownership(db, segment_id, user.id)
    _refuse_hidden_segment(segment)  # #1819

    code = db.query(Code).filter(Code.id == code_id).first()
    if not code:
        raise HTTPException(status_code=404, detail="Code not found")

    project_id = _get_segment_project_id(db, segment)
    if not project_id or project_id != code.project_id:
        raise HTTPException(status_code=400, detail="Segment and code must belong to the same project")

    application = db.query(CodeApplication).filter(
        CodeApplication.segment_id == segment_id,
        CodeApplication.code_id == code_id,
        CodeApplication.user_id == user.id,
    ).first()
    if application is None and segment.group_id:
        # 🔴 #1334 unit 3 (D36) — a group is rated as ONE unit, so the coder's
        # application may sit on another visible member (a coding made before
        # grouping, `bulk_code`, a merged copy); the Reconciliation grid rates a
        # group through one member. Any member's row is the unit's: the fan-out
        # below writes the rating to every member the coder holds it on.
        application = db.query(CodeApplication).join(
            Segment, CodeApplication.segment_id == Segment.id,
        ).filter(
            Segment.group_id == segment.group_id,
            Segment.merged_into_id == None,  # noqa: E711
            Segment.split_into_id == None,  # noqa: E711
            CodeApplication.code_id == code_id,
            CodeApplication.user_id == user.id,
        ).order_by(Segment.sequence_order, Segment.id).first()
    if not application:
        raise HTTPException(
            status_code=404,
            detail="You have not applied this code to this segment, so there is nothing to rate.",
        )

    try:
        rating = magnitude.validate_value(code, data.magnitude)
    except magnitude.MagnitudeError as exc:
        raise HTTPException(status_code=400, detail=str(exc))

    application.magnitude = rating
    # #35 — re-rating (or unrating) IS the adjudication of a merge conflict: the
    # coder has looked at this application and decided. The flag goes with it.
    application.magnitude_conflict = None

    # A group is coded as one unit, so it is rated as one unit — the same rule the
    # apply path follows, through the same helper (#869 f).
    _fan_out_rating(db, segment, code_id, user.id, rating)

    log_action(
        db,
        action="code_magnitude_set" if rating is not None else "code_magnitude_cleared",
        entity_type="code_application",
        entity_id=application.id,
        user_id=user.id,
        project_id=project_id,
        details={"segment_id": segment_id, "code_id": code_id, "magnitude": rating},
    )
    # A rating change moves what a consensus over this target would say, so it
    # staleizes exactly like an apply/remove does (the every-mutation-site rule).
    _mark_segment_consensus_stale(db, project_id, segment)
    db.commit()

    return CodeApplicationResponse(
        segment_id=segment_id,
        code_id=code_id,
        applied=True,
        created_at=application.created_at,
        magnitude=rating,
    )


@router.get("/projects/{project_id}/rating-queue", response_model=RatingQueueResponse)
def get_rating_queue(
    project_id: int,
    code_id: int | None = None,
    limit: int = DEFAULT_QUEUE_LIMIT,
    view: Annotated[str, Query(pattern=RATING_VIEW_PATTERN)] = VIEW_UNRATED,
    search: str | None = None,
    second_look: bool = False,
    after: str | None = None,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """This coder's applications on a declared scale: unrated, rated or all (#35 B, #1949).

    The read half of the Ratings page. Every filter it applies is a refusal one
    of the two commit endpoints would otherwise issue — offering a work item
    whose commit 403s is the #806 shape — and the grain is the RATING ACT, so a
    coded segment group appears once rather than once per member. Both are
    argued in `services/rating_queue.py`.

    `after` is the previous answer's `next_after`, for the two lists only;
    `second_look` narrows to the entries D432 marks.

    ⚠️ **Own applications only, and no colleague's rating is carried** (the
    developer's design call, 2026-09-12): a rating seen before yours is given
    destroys the independence a reliability coefficient needs. That makes the
    surface blind by construction rather than by a lens, so there is no reveal
    to gate and nothing here consults `useBlindMode`.

    ⚠️ **`code_id` narrows to one code on purpose.** Rating one instrument
    across many passages in a row is what makes those ratings comparable; a
    mixed queue asks the coder to re-read a different scale every item.
    """
    _get_project_or_404(db, project_id, user.id)
    try:
        queue = build_rating_queue(
            db, project_id, user.id, code_id=code_id, limit=limit,
            view=view, search=search, second_look=second_look, after=after,
        )
    except RatingQueueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    return RatingQueueResponse(
        entries=[RatingQueueEntryResponse(**e.as_dict()) for e in queue.entries],
        total=queue.total,
        truncated=queue.truncated,
        next_after=queue.next_after,
        per_code=[RatingQueueCodeCountResponse(**vars(c)) for c in queue.per_code],
        counts=RatingQueueViewCountsResponse(**vars(queue.counts)),
        second_looks=RatingQueueViewCountsResponse(**vars(queue.second_looks)),
        not_ratable=[NotRatableCodeCountResponse(**vars(c)) for c in queue.not_ratable],
    )


@router.delete("/segments/{segment_id}/codes/{code_id}", response_model=CodeApplicationResponse)
async def remove_code(
    segment_id: int,
    code_id: int,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db)
):
    """Remove a code from a segment."""
    segment = _verify_segment_ownership(db, segment_id, user.id)
    _refuse_hidden_segment(segment)  # #1819

    # Verify segment and code belong to the same project
    code = db.query(Code).filter(Code.id == code_id).first()
    if not code:
        raise HTTPException(status_code=404, detail="Code not found")
    project_id = _get_segment_project_id(db, segment)
    if not project_id or project_id != code.project_id:
        raise HTTPException(status_code=400, detail="Segment and code must belong to the same project")

    # Find and delete THIS coder's application only (per-coder layer; #J2-1b).
    # If segment is in a group, remove from all visible segments in group.
    # Scoped to user.id so removing a grouped code deletes only THIS coder's
    # applications across the group — never another coder's (#J2-1b nuke site).
    #
    # 🔴 #1334 unit 3 (D36) — on a group, "is it applied?" is asked of the GROUP,
    # not of the addressed turn. The Reconciliation grid acts on a group through
    # ONE member, and a coder's code can sit on another member only (a coding
    # made before grouping, `bulk_code`, a merged copy); asking the addressed
    # turn answered "not applied" and removed nothing.
    if segment.group_id:
        mine_in_group = db.query(CodeApplication).filter(
            CodeApplication.segment_id.in_(
                db.query(Segment.id).filter(
                    Segment.group_id == segment.group_id,
                    Segment.merged_into_id == None,
                    Segment.split_into_id == None,
                )
            ),
            CodeApplication.code_id == code_id,
            CodeApplication.user_id == user.id
        )
        if mine_in_group.first() is None:
            return CodeApplicationResponse(
                segment_id=segment_id,
                code_id=code_id,
                applied=False
            )
        mine_in_group.delete(synchronize_session=False)
    else:
        application = db.query(CodeApplication).filter(
            CodeApplication.segment_id == segment_id,
            CodeApplication.code_id == code_id,
            CodeApplication.user_id == user.id
        ).first()
        if not application:
            return CodeApplicationResponse(
                segment_id=segment_id,
                code_id=code_id,
                applied=False
            )
        db.delete(application)

    log_action(
        db,
        action="code_removed",
        entity_type="code_application",
        user_id=user.id,
        project_id=project_id,
        details={"segment_id": segment_id, "code_id": code_id}
    )

    _mark_segment_consensus_stale(db, project_id, segment)
    db.commit()

    return CodeApplicationResponse(
        segment_id=segment_id,
        code_id=code_id,
        applied=False
    )


@router.post("/segments/bulk-code", response_model=BulkCodeResponse)
async def bulk_code(
    data: BulkCodeRequest,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db)
):
    """Apply or remove a code from multiple segments."""
    code = db.query(Code).filter(Code.id == data.code_id).first()
    if not code:
        raise HTTPException(status_code=404, detail="Code not found")

    # Verify user owns the project this code belongs to
    _get_project_or_404(db, code.project_id, user.id)

    if data.action == "apply" and not code.is_active:
        raise HTTPException(status_code=400, detail="Code is inactive")

    # Batch fetch all segments in one query, verify same project as code.
    # project_scoped_segments spans all THREE parents (conversation/document/
    # observation) — the old two-parent outerjoin silently dropped clips from the
    # map, so every multi-clip chord commit came back applied=False inside a 200
    # (D23; the first thing the coding surface does on a clip selection).
    # De-duplicate while preserving order. A repeated id would otherwise be
    # processed twice, and the second pass still sees the stale `existing_set`
    # (it is not updated in the loop) — so it adds a SECOND CodeApplication for
    # the same (segment, code, coder), which the per-coder unique index rejects
    # with an IntegrityError at commit. That is a 500 on a request the client
    # believes is ordinary, so dedup here rather than trusting every caller.
    requested_ids = list(dict.fromkeys(data.segment_ids))

    segments = project_scoped_segments(
        db.query(Segment), code.project_id
    ).filter(Segment.id.in_(requested_ids)).all()
    # #1819 — a passage a merge or split hid fails like a missing one (`_refuse_hidden_segment`'s
    # rule). Judged here, not in the query, so the read's plan is the one it always had.
    segment_map = {
        s.id: s for s in segments if s.merged_into_id is None and s.split_into_id is None
    }

    # Batch check existing code applications by THIS coder (per-coder dedup;
    # #J2-1b — "have *I* applied this?", not "has anyone?").
    existing_apps = db.query(CodeApplication).filter(
        CodeApplication.segment_id.in_(requested_ids),
        CodeApplication.code_id == data.code_id,
        CodeApplication.user_id == user.id
    ).all()
    existing_set = {ca.segment_id for ca in existing_apps}

    # 🔴 #1028 — a bulk apply of a code-set VALUE replaces this coder's other
    # value on each listed segment, exactly as the single door does. Only the
    # LISTED segments: this endpoint has never fanned out to a group, and the
    # swap must cover what the apply covers and nothing else.
    replaced_by_segment: dict[int, list[int]] = {}
    if data.action == "apply":
        replaced_by_segment = code_set_rules.clear_rivals_before_apply(
            db, code, user_id=user.id,
            segment_ids=[sid for sid in requested_ids if sid in segment_map],
        )

    results = []
    success_count = 0
    error_count = 0
    failed_segment_ids: list[int] = []

    for segment_id in requested_ids:
        # Check if segment exists using pre-fetched map
        if segment_id not in segment_map:
            error_count += 1
            failed_segment_ids.append(segment_id)
            results.append(CodeApplicationResponse(
                segment_id=segment_id,
                code_id=data.code_id,
                applied=False
            ))
            continue

        if data.action == "apply":
            # Check existence using pre-fetched set
            if segment_id not in existing_set:
                application = CodeApplication(
                    segment_id=segment_id,
                    code_id=data.code_id,
                    user_id=user.id,
                    attribution=data.attribution
                )
                db.add(application)

            success_count += 1
            results.append(CodeApplicationResponse(
                segment_id=segment_id,
                code_id=data.code_id,
                applied=True,
                replaced_code_ids=replaced_by_segment.get(segment_id, []),
            ))
        else:  # remove
            # For remove, we still need to delete but can do it in batch after the loop
            success_count += 1
            results.append(CodeApplicationResponse(
                segment_id=segment_id,
                code_id=data.code_id,
                applied=False
            ))

    # The ids the server actually acted on. Computed once and reused by the
    # bulk-remove delete, the consensus marker and the audit row — they were
    # three copies of one comprehension, which is three chances to drift.
    affected_ids = [sid for sid in requested_ids if sid in segment_map]

    # Batch delete for remove action — scoped to THIS coder so a bulk-remove
    # never nukes another coder's applications (#J2-1b critical nuke site).
    if data.action == "remove" and affected_ids:
        db.query(CodeApplication).filter(
            CodeApplication.segment_id.in_(affected_ids),
            CodeApplication.code_id == data.code_id,
            CodeApplication.user_id == user.id
        ).delete(synchronize_session=False)

    # Ungated, and before the consensus gate for the reason
    # `_mark_segment_consensus_stale` states: a bulk apply/remove moves every
    # score those segments' participants hold, on single-coder projects too.
    if affected_ids:
        mark_participant_scores_stale(db, code.project_id)
    if consensus_enabled(db) and affected_ids:
        mark_consensus_stale(db, code.project_id, segment_ids=affected_ids)

    # Audit the bulk operation. The single apply/remove paths each log_action; the
    # bulk path never did — a coding-provenance gap (conv/doc too) closed here. One
    # row per operation; entity_id is N/A for a batch.
    if affected_ids:
        log_action(
            db,
            action="code_applied" if data.action == "apply" else "code_removed",
            entity_type="code_application",
            user_id=user.id,
            project_id=code.project_id,
            details={
                "code_id": data.code_id, "segment_ids": affected_ids, "bulk": True,
                # #1028 — which of this coder's values each segment lost.
                **({"replaced_code_ids_by_segment": {
                    str(sid): ids for sid, ids in replaced_by_segment.items()
                }} if replaced_by_segment else {}),
            },
        )

    db.commit()

    return BulkCodeResponse(
        results=results,
        success_count=success_count,
        error_count=error_count,
        failed_segment_ids=failed_segment_ids,
    )


@router.get("/conversations/{conversation_id}/coding-progress", response_model=CodingProgressResponse)
async def get_coding_progress(
    conversation_id: int,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db)
):
    """Get coding progress for a conversation (excludes soft-deleted segments)."""
    _verify_conversation_ownership(db, conversation_id, user.id)

    # Total segments (exclude soft-deleted)
    total_segments = db.query(func.count(Segment.id)).filter(
        Segment.conversation_id == conversation_id,
        Segment.merged_into_id == None,
        Segment.split_into_id == None
    ).scalar() or 0

    # Coded counts via the shared source of truth (invariant J-A). The
    # non-participant `coded_segments` and participant-only `participant_coded`
    # differ only in the Speaker dimension. Both exclude universal-only segments
    # (#351/#352) — the gauge reads `participant_coded`.
    coded_segments = coded_segment_count(
        db, Segment.conversation_id, conversation_id, participant_only=False
    )

    # Participant segments (not facilitator, exclude soft-deleted) — denominator.
    participant_segments = participant_segment_count(
        db, Segment.conversation_id, conversation_id
    )

    participant_coded = coded_segment_count(
        db, Segment.conversation_id, conversation_id, participant_only=True
    )

    progress = (participant_coded / participant_segments * 100) if participant_segments > 0 else 0

    return CodingProgressResponse(
        conversation_id=conversation_id,
        total_segments=total_segments,
        coded_segments=coded_segments,
        participant_segments=participant_segments,
        participant_coded=participant_coded,
        progress_percent=round(progress, 1)
    )
