"""Service layer for cross-conversation qualitative code analysis.

Supports three source modes:
- "conversations" (default): segment-based code applications (conversations + documents)
- "comments": only dataset-value-based code applications (comment coding)
- "all": merged results from all sources
"""

from collections import defaultdict
from dataclasses import dataclass
from itertools import combinations
from sqlalchemy.orm import Session, contains_eager, joinedload
from sqlalchemy import func, select, case as sa_case

from ..models.code import Code
from ..models.code_application import CodeApplication
from ..models.code_category import CodeCategory
from ..models.segment import Segment
from ..models.conversation import Conversation
from ..models.document import Document
from ..models.observation import Observation
from ..models.speaker import Speaker
from ..models.participant import Participant
from ..models.dataset import (
    CATEGORICAL_GROUPING_TYPES, ColumnType, Dataset, DatasetColumn, DatasetRow, DatasetValue,
)
from ..models.excerpt import Excerpt, segment_has_any_quote_filter
from .coding_layers import LAYER_CONSENSUS, layer_scope_filter, narrow_to_coders
from ..routers.helpers import visible_segment_filter
# #1536 (D116–D118): what a participant filter keeps, per passage kind — the ONE statement.
from . import participant_filter as pf
from .grouping import order_value_labels
from .missing_values import column_missing_rules, is_missing
from .value_labels import answer_label_resolver
from .text_analysis import substantive_text_clause, treat_as_empty_for_project
from ..models.text_coding_config import is_empty_text
from .undefined_stats import NO_SEGMENTS, finite_or_none
from .participant_scores import withheld_rating_columns_in_project
from .code_variables import codes_behind
from . import comparison_basis as cmp_basis
from .multiplicity import (
    CORRECTIONS, DEFAULT_CORRECTION, adjust_p_values, best_case_adjusted, tarone_family_size,
)

# ── Rounding precision constants ─────────────────────────────────────────────
DISPLAY_PERCENTAGE_PRECISION = 1  # round(x, 1) for display percentages (e.g. 42.9%)

# ── What a saturation curve's x-axis is ordered BY (#708) ────────────────────
# Rides the wire so the chart states its ordering instead of the client assuming
# one — the `ci_method` (#690/#715) / `aggregation_basis` (#693) /
# `split_basis` (#710) seam.
#
# ⚠️ A user-chosen ordering (a fieldwork date, a manual sequence) MUST take a
# new value here. It is also a bigger change than it looks: only `Conversation`
# has a date field (`conversation_date`, nullable); `Document` and `Observation`
# have none, so ordering by fieldwork needs two new columns and a migration
# before it can be offered at all.
SATURATION_ORDERING_IMPORT_DATE = "import_date"

# The category fold used by `get_source_frequencies` when `aggregation="category"`.
# An uncategorised code becomes its own pseudo-category keyed on the NEGATIVE of
# its code id, which is what keeps the two id spaces from colliding inside one
# response. Declared once because several queries must agree on it exactly: a
# second copy that folded uncategorised codes differently would put a row's
# counts under a key no consumer looks up, and the row would silently read zero.
# Its one Python twin, `_effective_category_id`, builds the rows' metadata.
#
# 🔴 #1529 D91 (1.5.9): a UNIVERSAL code is always its own pseudo-category, whatever its
# `category_id` — the codebook's own reading (`routers/codebook.py` draws universal codes in
# their own group however they are filed). A unit marked only "Unclear" is not coded
# (invariant J-A), so a category holding a universal code would count such units in a
# theme's count (a theme read 3 → 8 on the review's probe), and the row would lose the
# `is_universal` flag the client's coded-share rule keys on (#1526 D79). The PATCH door
# refuses the state since D93; an install that took it before, or a `.mmproject` file
# that carries it, still holds it — this fold is what makes every door harmless.
_EFFECTIVE_CAT_ID = sa_case(
    ((Code.category_id.isnot(None)) & (Code.is_universal == False), Code.category_id),  # noqa: E712
    else_=(-1 * Code.id),
)


def _effective_category_id(code: Code) -> int:
    """`_EFFECTIVE_CAT_ID` for one loaded code — the fold's ONE Python twin (#1529 D91)."""
    return code.category_id if (code.category_id and not code.is_universal) else -code.id


def _get_universal_code_ids(db: Session, project_id: int) -> set[int]:
    return set(
        cid for (cid,) in db.query(Code.id).filter(
            Code.project_id == project_id, Code.is_universal == True,
        ).all()
    )


def _coder_filter(query, coder_ids: list[int] | None, layer_scope: str | None = None):
    """Track J · J1/J2 — scope a `CodeApplication` analysis query to a coder layer.

    Two responsibilities, both on `CodeApplication`, single-sourced HERE so every
    count/frequency/co-occurrence surface in this module is layer-correct:
      - **Layer selection (J2-C, Slab 7):** `layer_scope_filter(layer_scope)` —
        `layer_scope='consensus'` selects ONLY the derived consensus layer;
        otherwise (the `'human'` default) excludes consensus (the J2-B guard). The
        consensus layer is a single synthetic coder, so a `coder_ids` restriction
        is meaningless there and is skipped.
      - **J1 coder scope (human layer only):** `coder_ids` None/empty → all
        (non-consensus) coders; otherwise restrict to the selected coders.

    Apply ONLY to queries that count/join `CodeApplication` (frequency numerators,
    coded denominators, co-occurrence) — NEVER to the segment/participant-universe
    denominators (e.g. total participants who spoke). The display "what codes are
    on this unit" queries (codes_by_seg / codes_by_dv) stay all-coder under a
    coder FILTER, and follow the scope only when the caller asks — while blind
    (#1531 D102, `_chip_filter`).
    The `~code_id.in_(universal_ids)` exclusion is orthogonal and stays put.
    """
    query = query.filter(layer_scope_filter(layer_scope))
    if layer_scope == LAYER_CONSENSUS:
        return query  # consensus is one synthetic coder — coder_ids is moot
    return narrow_to_coders(query, coder_ids)


def _chip_filter(query, coder_ids: list[int] | None, layer_scope: str | None,
                 chips_follow_coder_ids: bool):
    """The coder scope of a unit's code CHIPS on the analysis page's passage lists.

    By default every coder's codes on the unit, in the selected layer — under a
    coder FILTER the list narrows WHICH units appear and keeps the whole unit's
    codes as context. 🔴 **#1531 D102 (1.5.9): while blind the chips are the
    viewer's own** — `chips_follow_coder_ids` asks the passage's codes through
    `_coder_filter`, the scope that chose the passages, because the list carries
    bare code ids and the client's blind lens cannot narrow them (measured: a
    blind coder's own passage listed a code only a colleague applied). The client
    sends it only while `withholding`, so a coder filter, a single-coder install
    and a coder who has revealed read exactly as before.
    """
    if chips_follow_coder_ids:
        return _coder_filter(query, coder_ids, layer_scope)
    return query.filter(layer_scope_filter(layer_scope))


def _unit_chips(rows) -> tuple[dict[int, list[int]], dict[int, list[dict]]]:
    """#1592 — ONE read of a passage list's `(unit, code, coder)` applications, two views.

    `applied_code_ids` is each unit's DISTINCT codes, in the order the read returned them
    (what the chips draw, as before); `applied_code_details` is each application's
    `(code_id, user_id)` — who applied it — from the SAME rows, so the two can never
    disagree about scope: both follow `_chip_filter` (the layer, and the viewer's own
    while blind, #1531 D102). The client offers *Remove code* only on a chip the viewer
    holds (`lib/coding-progress.ts::viewerMayRemoveChip`): the remove door deletes the
    caller's application alone, so on a colleague's chip it removed nothing, silently.
    """
    codes: dict[int, list[int]] = defaultdict(list)
    details: dict[int, list[dict]] = defaultdict(list)
    seen: set[tuple[int, int]] = set()
    for unit_id, code_id, user_id in rows:
        if (unit_id, code_id) not in seen:
            seen.add((unit_id, code_id))
            codes[unit_id].append(code_id)
        details[unit_id].append({"code_id": code_id, "user_id": user_id})
    return codes, details


# ── Internal: conversation-based frequencies ─────────────────────────────────

def _get_conversation_frequencies(
    db: Session,
    project_id: int,
    code_ids: list[int] | None = None,
    exclude_facilitator: bool = True,
    conversation_ids: list[int] | None = None,
    participant_ids: list[int] | None = None,
    coder_ids: list[int] | None = None,
    layer_scope: str | None = None,
) -> dict:
    """Compute code frequency stats from conversation segments only."""
    base = (
        db.query(
            CodeApplication.code_id,
            func.count(func.distinct(CodeApplication.segment_id)).label("seg_count"),
            func.count(func.distinct(Segment.conversation_id)).label("conv_count"),
            func.count(func.distinct(Speaker.participant_id)).label("part_count"),
        )
        .filter(CodeApplication.segment_id.isnot(None))
        .join(Segment, CodeApplication.segment_id == Segment.id)
        .join(Conversation, Segment.conversation_id == Conversation.id)
        .outerjoin(Speaker, Segment.speaker_id == Speaker.id)
        .filter(
            Conversation.project_id == project_id,
            Segment.merged_into_id == None,
            Segment.split_into_id == None,
        )
    )

    if exclude_facilitator:
        base = base.filter(
            (Speaker.is_facilitator == 0) | (Speaker.id == None)
        )
    if conversation_ids:
        base = base.filter(Segment.conversation_id.in_(conversation_ids))
    base = pf.narrow_to_participants(base, pf.TURN, participant_ids)
    if code_ids:
        base = base.filter(CodeApplication.code_id.in_(code_ids))
    base = _coder_filter(base, coder_ids, layer_scope)

    freq_rows = base.group_by(CodeApplication.code_id).all()
    freq_map = {row[0]: (row[1], row[2], row[3]) for row in freq_rows}

    # Totals
    universal_ids = _get_universal_code_ids(db, project_id)

    coded_seg_query = (
        db.query(func.count(func.distinct(CodeApplication.segment_id)))
        .filter(CodeApplication.segment_id.isnot(None))
        .join(Segment, CodeApplication.segment_id == Segment.id)
        .join(Conversation, Segment.conversation_id == Conversation.id)
        .outerjoin(Speaker, Segment.speaker_id == Speaker.id)
        .filter(
            Conversation.project_id == project_id,
            Segment.merged_into_id == None,
            Segment.split_into_id == None,
        )
    )
    if universal_ids:
        coded_seg_query = coded_seg_query.filter(~CodeApplication.code_id.in_(universal_ids))
    if exclude_facilitator:
        coded_seg_query = coded_seg_query.filter((Speaker.is_facilitator == 0) | (Speaker.id == None))
    if conversation_ids:
        coded_seg_query = coded_seg_query.filter(Segment.conversation_id.in_(conversation_ids))
    coded_seg_query = pf.narrow_to_participants(coded_seg_query, pf.TURN, participant_ids)
    coded_seg_query = _coder_filter(coded_seg_query, coder_ids, layer_scope)
    total_coded_segments = coded_seg_query.scalar() or 0

    total_conv_query = (
        db.query(func.count(func.distinct(Segment.conversation_id)))
        .join(CodeApplication, CodeApplication.segment_id == Segment.id)
        .join(Conversation, Segment.conversation_id == Conversation.id)
        .outerjoin(Speaker, Segment.speaker_id == Speaker.id)
        .filter(
            CodeApplication.segment_id.isnot(None),
            Conversation.project_id == project_id,
            Segment.merged_into_id == None,
            Segment.split_into_id == None,
        )
    )
    if exclude_facilitator:
        total_conv_query = total_conv_query.filter((Speaker.is_facilitator == 0) | (Speaker.id == None))
    if conversation_ids:
        total_conv_query = total_conv_query.filter(Segment.conversation_id.in_(conversation_ids))
    total_conv_query = pf.narrow_to_participants(total_conv_query, pf.TURN, participant_ids)
    total_conv_query = _coder_filter(total_conv_query, coder_ids, layer_scope)
    total_conversations = total_conv_query.scalar() or 0

    part_query = (
        db.query(func.count(func.distinct(Speaker.participant_id)))
        .join(Segment, Segment.speaker_id == Speaker.id)
        .join(Conversation, Segment.conversation_id == Conversation.id)
        .filter(
            Conversation.project_id == project_id,
            Speaker.participant_id != None,
            Speaker.is_facilitator == 0,
            Segment.merged_into_id == None,
            Segment.split_into_id == None,
        )
    )
    if conversation_ids:
        part_query = part_query.filter(Segment.conversation_id.in_(conversation_ids))
    part_query = pf.narrow_to_participants(part_query, pf.TURN, participant_ids)
    total_participants = part_query.scalar() or 0

    unlinked_query = (
        db.query(func.count(func.distinct(Speaker.id)))
        .join(Segment, Segment.speaker_id == Speaker.id)
        .join(Conversation, Segment.conversation_id == Conversation.id)
        .join(CodeApplication, CodeApplication.segment_id == Segment.id)
        .filter(
            CodeApplication.segment_id.isnot(None),
            Conversation.project_id == project_id,
            Speaker.participant_id == None,
            Speaker.is_facilitator == 0,
            Segment.merged_into_id == None,
            Segment.split_into_id == None,
        )
    )
    if conversation_ids:
        unlinked_query = unlinked_query.filter(Segment.conversation_id.in_(conversation_ids))
    unlinked_query = _coder_filter(unlinked_query, coder_ids, layer_scope)
    if participant_ids:
        unlinked_speaker_count = 0
    else:
        unlinked_speaker_count = unlinked_query.scalar() or 0

    return {
        "freq_map": freq_map,
        "total_coded_segments": total_coded_segments,
        "total_conversations": total_conversations,
        "total_participants": total_participants,
        "unlinked_speaker_count": unlinked_speaker_count,
    }


# ── Internal: comment-based frequencies ──────────────────────────────────────

class CommentFrequencyOrderError(RuntimeError):
    """An answer's rows came back after the answer closed — the read lost its ORDER BY."""


# How many rows the text arm's frequency read fetches at a time: the tally streams them.
_COMMENT_FREQUENCY_FETCH_BATCH = 20_000


def _tally_comment_frequencies(
    rows, code_ids: list[int] | None, universal_ids: set[int] | frozenset[int],
) -> dict:
    """#1463 (D66, 1.5.9) — the text arm's frequency count, tallied in ONE pass.

    ``rows`` yields ``(answer, code, record)`` — ``CodeApplication.dataset_value_id``,
    ``code_id`` and the answer's ``DatasetValue.row_id`` — with each answer's rows
    ADJACENT and the answers ASCENDING (the read is ORDERED BY the answer, and that
    ORDER BY is load-bearing). An answer is counted when the next one starts, so the
    tally holds ONE answer's codes at a time; only RECORD ids are kept, because a
    record spans many answers. An answer that comes back after it closed would be
    counted twice, so a descending answer RAISES (#1335's rule for its tally).

    Returns:

    * ``freq_map`` — per code, ``(answers carrying it, records carrying it)``, for
      the codes in ``code_ids`` (all codes when it is empty or None) that occur;
    * ``total_coded_texts`` — the answers carrying at least one NON-universal code
      (#1526 D78, 1.5.9): invariant J-A, the rule the three segment arms' segment totals
      and every gauge apply, so an answer marked only "Unclear" or
      "Unsubstantive/Artifact" is not a coded answer here either. It decides the
      analysis page's ``hasCoding`` — before D78 a survey answer marked only "Unclear"
      opened the analysis tabs where the same mark on a document did not. ⚠️ **The total
      ignores ``code_ids``, as the old total statement did**, so it reads the same
      whichever codes the request names. (``total_rows``, ``text_percentage`` and
      ``row_percentage`` were deleted by D81: no reader since #749.)

    ``universal_ids`` is REQUIRED (no default): a caller that forgot it would count
    every universal-only answer again, silently.
    """
    wanted = set(code_ids) if code_ids else None
    answers_by_code: dict[int, int] = defaultdict(int)
    records_by_code: dict[int, set[int]] = defaultdict(set)
    n_coded = 0
    current = None
    started = False
    codes_here: set[int] = set()
    coded_here = False

    def _close() -> None:
        nonlocal n_coded
        for c in codes_here:
            answers_by_code[c] += 1
        if coded_here:
            n_coded += 1

    for answer, code, record in rows:
        if answer != current:
            if started:
                if answer < current:
                    raise CommentFrequencyOrderError(
                        f"frequency rows must arrive ordered by answer: {answer} after {current}"
                    )
                _close()
            started = True
            current = answer
            codes_here = set()
            coded_here = False
        if code not in universal_ids:
            coded_here = True
        if (wanted is None or code in wanted) and code not in codes_here:
            codes_here.add(code)
            records_by_code[code].add(record)
    if started:
        _close()

    return {
        "freq_map": {c: (n, len(records_by_code[c])) for c, n in answers_by_code.items()},
        "total_coded_texts": n_coded,
    }


def _get_comment_frequencies(
    db: Session,
    project_id: int,
    code_ids: list[int] | None = None,
    participant_ids: list[int] | None = None,
    coder_ids: list[int] | None = None,
    layer_scope: str | None = None,
) -> dict:
    """Compute code frequency stats from comment coding only.

    #1463 (D66, 1.5.9): ONE read, ordered by the answer, tallied while it streams
    (`_tally_comment_frequencies`). It replaced three statements — per code, total
    answers, total records — each a hand-written copy of this filter, each walking
    every open-text cell of the project: 16.9–17.2 s on the encrypted BES copy, which
    with the page's other requests put the Qualitative analysis page past the client's
    30 s limit. Read through ``db.connection()`` (Core), not the Session: the ORM's
    per-row work was ~2.4 s of the one-pass form (`_stream_core_rows`' rule, #1015).
    The old three are kept verbatim as the oracle in `test_comment_frequency_one_pass.py`
    (their total, before #1526 D78, counted an answer marked only with a universal code).
    """
    # Read BEFORE the stream opens: the stream holds this Session's connection mid-iteration.
    universal_ids = _get_universal_code_ids(db, project_id)
    stmt = (
        select(CodeApplication.dataset_value_id, CodeApplication.code_id, DatasetValue.row_id)
        .join(DatasetValue, CodeApplication.dataset_value_id == DatasetValue.id)
        .join(DatasetColumn, DatasetValue.column_id == DatasetColumn.id)
        .join(Dataset, DatasetColumn.dataset_id == Dataset.id)
        .where(
            CodeApplication.dataset_value_id.isnot(None),
            Dataset.project_id == project_id,
            DatasetColumn.column_type.in_([ColumnType.OPEN_TEXT]),
        )
    )
    if participant_ids:
        stmt = (
            stmt.join(DatasetRow, DatasetValue.row_id == DatasetRow.id)
            .where(pf.participant_clause(pf.ANSWER, participant_ids))
        )
    stmt = _coder_filter(stmt, coder_ids, layer_scope)
    stmt = (
        stmt.order_by(CodeApplication.dataset_value_id)
        .execution_options(yield_per=_COMMENT_FREQUENCY_FETCH_BATCH)
    )
    rows = (
        row
        for partition in db.connection().execute(stmt).partitions()
        for row in partition
    )
    return _tally_comment_frequencies(rows, code_ids, universal_ids)


# ── Internal: document-based frequencies ──────────────────────────────────

def _get_document_frequencies(
    db: Session,
    project_id: int,
    code_ids: list[int] | None = None,
    document_ids: list[int] | None = None,
    coder_ids: list[int] | None = None,
    layer_scope: str | None = None,
    participant_ids: list[int] | None = None,
) -> dict:
    """Compute code frequency stats from document segments only.

    #1536 (D116): under a participant filter, a document's passages count only when the document
    is linked to one of the participants (`services/participant_filter.py`).
    """
    base = (
        db.query(
            CodeApplication.code_id,
            func.count(func.distinct(CodeApplication.segment_id)).label("seg_count"),
            func.count(func.distinct(Segment.document_id)).label("doc_count"),
        )
        .filter(CodeApplication.segment_id.isnot(None))
        .join(Segment, CodeApplication.segment_id == Segment.id)
        .join(Document, Segment.document_id == Document.id)
        .filter(
            Document.project_id == project_id,
            Segment.merged_into_id == None,
            Segment.split_into_id == None,
        )
    )

    if document_ids:
        base = base.filter(Segment.document_id.in_(document_ids))
    base = pf.narrow_to_participants(base, pf.DOCUMENT, participant_ids)
    if code_ids:
        base = base.filter(CodeApplication.code_id.in_(code_ids))
    base = _coder_filter(base, coder_ids, layer_scope)

    freq_rows = base.group_by(CodeApplication.code_id).all()
    freq_map = {row[0]: (row[1], row[2]) for row in freq_rows}

    # Totals
    universal_ids = _get_universal_code_ids(db, project_id)

    coded_seg_query = (
        db.query(func.count(func.distinct(CodeApplication.segment_id)))
        .filter(CodeApplication.segment_id.isnot(None))
        .join(Segment, CodeApplication.segment_id == Segment.id)
        .join(Document, Segment.document_id == Document.id)
        .filter(
            Document.project_id == project_id,
            Segment.merged_into_id == None,
            Segment.split_into_id == None,
        )
    )
    if universal_ids:
        coded_seg_query = coded_seg_query.filter(~CodeApplication.code_id.in_(universal_ids))
    if document_ids:
        coded_seg_query = coded_seg_query.filter(Segment.document_id.in_(document_ids))
    coded_seg_query = pf.narrow_to_participants(coded_seg_query, pf.DOCUMENT, participant_ids)
    coded_seg_query = _coder_filter(coded_seg_query, coder_ids, layer_scope)
    total_coded_doc_segments = coded_seg_query.scalar() or 0

    total_doc_query = (
        db.query(func.count(func.distinct(Segment.document_id)))
        .join(CodeApplication, CodeApplication.segment_id == Segment.id)
        .join(Document, Segment.document_id == Document.id)
        .filter(
            CodeApplication.segment_id.isnot(None),
            Document.project_id == project_id,
            Segment.merged_into_id == None,
            Segment.split_into_id == None,
        )
    )
    if document_ids:
        total_doc_query = total_doc_query.filter(Segment.document_id.in_(document_ids))
    total_doc_query = pf.narrow_to_participants(total_doc_query, pf.DOCUMENT, participant_ids)
    total_doc_query = _coder_filter(total_doc_query, coder_ids, layer_scope)
    total_documents = total_doc_query.scalar() or 0

    return {
        "freq_map": freq_map,
        "total_coded_doc_segments": total_coded_doc_segments,
        "total_documents": total_documents,
    }


def _get_observation_frequencies(
    db: Session,
    project_id: int,
    code_ids: list[int] | None = None,
    observation_ids: list[int] | None = None,
    coder_ids: list[int] | None = None,
    layer_scope: str | None = None,
    participant_ids: list[int] | None = None,
) -> dict:
    """Compute code frequency stats from observation clips only (slab 4c).

    Mirrors ``_get_document_frequencies`` — clips have no speaker, so there is no
    facilitator dimension; the same ``_coder_filter`` threading gives
    consensus-layer selection for free (a FROZEN observation's clips carry a
    consensus layer since D18). #1536 (D117): an observation names no participant,
    so under a participant filter every clip is left out.
    """
    base = (
        db.query(
            CodeApplication.code_id,
            func.count(func.distinct(CodeApplication.segment_id)).label("clip_count"),
            func.count(func.distinct(Segment.observation_id)).label("obs_count"),
        )
        .filter(CodeApplication.segment_id.isnot(None))
        .join(Segment, CodeApplication.segment_id == Segment.id)
        .join(Observation, Segment.observation_id == Observation.id)
        .filter(
            Observation.project_id == project_id,
            Segment.merged_into_id == None,
            Segment.split_into_id == None,
        )
    )

    if observation_ids:
        base = base.filter(Segment.observation_id.in_(observation_ids))
    base = pf.narrow_to_participants(base, pf.CLIP, participant_ids)
    if code_ids:
        base = base.filter(CodeApplication.code_id.in_(code_ids))
    base = _coder_filter(base, coder_ids, layer_scope)

    freq_rows = base.group_by(CodeApplication.code_id).all()
    freq_map = {row[0]: (row[1], row[2]) for row in freq_rows}

    # Totals
    universal_ids = _get_universal_code_ids(db, project_id)

    coded_clip_query = (
        db.query(func.count(func.distinct(CodeApplication.segment_id)))
        .filter(CodeApplication.segment_id.isnot(None))
        .join(Segment, CodeApplication.segment_id == Segment.id)
        .join(Observation, Segment.observation_id == Observation.id)
        .filter(
            Observation.project_id == project_id,
            Segment.merged_into_id == None,
            Segment.split_into_id == None,
        )
    )
    if universal_ids:
        coded_clip_query = coded_clip_query.filter(~CodeApplication.code_id.in_(universal_ids))
    if observation_ids:
        coded_clip_query = coded_clip_query.filter(Segment.observation_id.in_(observation_ids))
    coded_clip_query = pf.narrow_to_participants(coded_clip_query, pf.CLIP, participant_ids)
    coded_clip_query = _coder_filter(coded_clip_query, coder_ids, layer_scope)
    total_coded_clips = coded_clip_query.scalar() or 0

    total_obs_query = (
        db.query(func.count(func.distinct(Segment.observation_id)))
        .join(CodeApplication, CodeApplication.segment_id == Segment.id)
        .join(Observation, Segment.observation_id == Observation.id)
        .filter(
            CodeApplication.segment_id.isnot(None),
            Observation.project_id == project_id,
            Segment.merged_into_id == None,
            Segment.split_into_id == None,
        )
    )
    if observation_ids:
        total_obs_query = total_obs_query.filter(Segment.observation_id.in_(observation_ids))
    total_obs_query = pf.narrow_to_participants(total_obs_query, pf.CLIP, participant_ids)
    total_obs_query = _coder_filter(total_obs_query, coder_ids, layer_scope)
    total_observations = total_obs_query.scalar() or 0

    return {
        "freq_map": freq_map,
        "total_coded_clips": total_coded_clips,
        "total_observations": total_observations,
    }


# #1526 D79 (1.5.9): a universal code's row has counts and no share of the coded total. By
# invariant J-A a unit marked only with universal codes is not coded, so it is outside the coded
# total "% of Coded" divides by, while a universal code's own count is made of exactly such units
# (it read 150–200% on the #1526 review's probe). The words saying so are the client's ONE
# statement, `frontend/src/lib/universal-share.ts::UNIVERSAL_SHARE_NOTE` — the summary table and,
# since #1528 (1.5.9), the Frequencies CSV written from it; the server copy went with the server
# file.


# ── Public: get_code_frequencies ─────────────────────────────────────────────

def get_code_frequencies(
    db: Session,
    project_id: int,
    code_ids: list[int] | None = None,
    exclude_facilitator: bool = True,
    conversation_ids: list[int] | None = None,
    participant_ids: list[int] | None = None,
    source: str = "conversations",
    document_ids: list[int] | None = None,
    coder_ids: list[int] | None = None,
    layer_scope: str | None = None,
    observation_ids: list[int] | None = None,
) -> dict:
    """Compute code frequency statistics.

    source: "conversations" | "text" | "all" (legacy "comments" coerced to "text")
    When source is "conversations" or "all", document segments and observation
    clips are included (the segment-shaped sources travel together).

    ⚠️ **#749 — this reads an empty id list DIFFERENTLY from its sibling
    `get_source_frequencies` (below, ~line 2140). Read that one before changing
    this one.**

    Here (and in the four `_get_*_frequencies` helpers) the test is truthy —
    ``if <ids>:`` — so an empty or absent list means **ALL sources of that kind**.
    `get_source_frequencies` tests ``is not None``, where an empty list means
    **NONE of that kind**. The two live ~1,600 lines apart and neither said so,
    which is how #745 shipped: the summary table summed its Count over one
    payload and took its percentage from the other, and every code read
    ``Count 0`` beside ``25.0%``.

    ⚠️ **Do not "harmonise" this to ``is not None`` on its own.**
    `routers/helpers.py::parse_int_list` returns ``None`` for an absent param AND
    for an empty string, so no client can express "none of this kind" over the
    wire regardless; the only behaviour that would change is for in-process
    callers passing a literal ``[]``. It looks like a fix and closes nothing.

    ⚠️ **The resulting scope is a HYBRID, not "project-wide" — measured, not
    inferred.** Because the UI omits unselected kinds entirely, selecting one
    conversation in a 4-conversation project moved ``total_conversations`` 2 → 1
    while ``total_coded_segments`` only moved 21 → 20: conversations were
    restricted, observations were not. So these totals are neither the project
    nor the selection, and there is no honest one-line label for them. Closing
    that is a wire-contract decision recorded in ISSUES #749.
    """
    # Backward-compat: legacy callers may still pass "comments"
    if source == "comments":
        source = "text"

    # Load code metadata
    code_query = (
        db.query(Code)
        .outerjoin(CodeCategory, Code.category_id == CodeCategory.id)
        .options(contains_eager(Code.category))
        .filter(Code.project_id == project_id, Code.is_active == True)
        .order_by(Code.is_universal.desc(), Code.numeric_id)
    )
    all_codes = code_query.all()
    if code_ids:
        all_codes = [c for c in all_codes if c.id in set(code_ids)]

    conv_data = None
    comment_data = None
    doc_data = None
    obs_data = None

    if source in ("conversations", "all"):
        conv_data = _get_conversation_frequencies(
            db, project_id,
            code_ids=code_ids,
            exclude_facilitator=exclude_facilitator,
            conversation_ids=conversation_ids,
            participant_ids=participant_ids,
            coder_ids=coder_ids,
            layer_scope=layer_scope,
        )
        doc_data = _get_document_frequencies(
            db, project_id,
            code_ids=code_ids,
            document_ids=document_ids,
            coder_ids=coder_ids,
            layer_scope=layer_scope,
            participant_ids=participant_ids,
        )
        obs_data = _get_observation_frequencies(
            db, project_id,
            code_ids=code_ids,
            observation_ids=observation_ids,
            coder_ids=coder_ids,
            layer_scope=layer_scope,
            participant_ids=participant_ids,
        )

    if source in ("text", "all"):
        comment_data = _get_comment_frequencies(
            db, project_id,
            code_ids=code_ids,
            participant_ids=participant_ids,
            coder_ids=coder_ids,
            layer_scope=layer_scope,
        )

    # Build frequencies — coded clips fold into the segment total (a clip IS a
    # segment; a per-code count that omitted it would disagree with "N uses").
    total_coded_segments = (
        (conv_data["total_coded_segments"] if conv_data else 0)
        + (doc_data["total_coded_doc_segments"] if doc_data else 0)
        + (obs_data["total_coded_clips"] if obs_data else 0)
    )
    total_conversations = conv_data["total_conversations"] if conv_data else 0
    total_documents = doc_data["total_documents"] if doc_data else 0
    total_observations = obs_data["total_observations"] if obs_data else 0
    total_participants = conv_data["total_participants"] if conv_data else 0
    unlinked_speaker_count = conv_data["unlinked_speaker_count"] if conv_data else 0
    total_coded_texts = comment_data["total_coded_texts"] if comment_data else 0

    frequencies = []
    for code in all_codes:
        entry = {
            "code_id": code.id,
            "code_name": code.name,
            "code_color": code.color,
            "is_universal": code.is_universal,
            "category_id": code.category_id,
            "category_name": code.category.name if code.category else None,
            "category_color": code.category.color if code.category else None,
        }

        if conv_data:
            seg_c, conv_c, part_c = conv_data["freq_map"].get(code.id, (0, 0, 0))
            doc_seg_c, doc_c = doc_data["freq_map"].get(code.id, (0, 0)) if doc_data else (0, 0)
            obs_clip_c, obs_c = obs_data["freq_map"].get(code.id, (0, 0)) if obs_data else (0, 0)
            combined_seg = seg_c + doc_seg_c + obs_clip_c
            entry["segment_count"] = combined_seg
            # #1526 D79: a universal code's segments are, by J-A, outside the coded total
            # it would be divided by — no share (`frontend/src/lib/universal-share.ts`).
            entry["segment_percentage"] = (
                None if code.is_universal
                else round(combined_seg / total_coded_segments * 100, DISPLAY_PERCENTAGE_PRECISION)
                if total_coded_segments else 0.0
            )
            entry["conversation_count"] = conv_c
            entry["conversation_percentage"] = round(conv_c / total_conversations * 100, DISPLAY_PERCENTAGE_PRECISION) if total_conversations else 0.0
            entry["document_count"] = doc_c
            entry["document_percentage"] = round(doc_c / total_documents * 100, DISPLAY_PERCENTAGE_PRECISION) if total_documents else 0.0
            entry["observation_count"] = obs_c
            entry["observation_percentage"] = round(obs_c / total_observations * 100, DISPLAY_PERCENTAGE_PRECISION) if total_observations else 0.0
            entry["participant_count"] = part_c
            entry["participant_percentage"] = round(part_c / total_participants * 100, DISPLAY_PERCENTAGE_PRECISION) if total_participants else 0.0
        else:
            entry["segment_count"] = 0
            entry["segment_percentage"] = None if code.is_universal else 0.0
            entry["conversation_count"] = 0
            entry["conversation_percentage"] = 0.0
            entry["document_count"] = 0
            entry["document_percentage"] = 0.0
            entry["observation_count"] = 0
            entry["observation_percentage"] = 0.0
            entry["participant_count"] = 0
            entry["participant_percentage"] = 0.0

        # #1526 D81: no text or record PERCENTAGE here — nothing has read one since #749
        # moved the summary table to `get_source_frequencies`, and their base was not J-A.
        if comment_data:
            comment_c, row_c = comment_data["freq_map"].get(code.id, (0, 0))
            entry["text_count"] = comment_c
            entry["row_count"] = row_c
        else:
            entry["text_count"] = 0
            entry["row_count"] = 0

        frequencies.append(entry)

    result = {
        "frequencies": frequencies,
        "total_coded_segments": total_coded_segments,
        "total_conversations": total_conversations,
        "total_documents": total_documents,
        "total_observations": total_observations,
        "total_participants": total_participants,
        "total_codes_active": len(frequencies),
        "unlinked_speaker_count": unlinked_speaker_count,
        "total_coded_texts": total_coded_texts,
        "source": source,
    }

    return result


def get_segments_with_context(
    db: Session,
    project_id: int,
    code_id: int,
    context_size: int = 1,
    exclude_facilitator: bool = True,
    conversation_ids: list[int] | None = None,
    participant_ids: list[int] | None = None,
    limit: int = 200,
    offset: int = 0,
    document_ids: list[int] | None = None,
    coder_ids: list[int] | None = None,
    layer_scope: str | None = None,
    observation_ids: list[int] | None = None,
    chips_follow_coder_ids: bool = False,
) -> dict:
    """Get coded segments with surrounding context, grouped by conversation,
    document, and observation (D25 — once frequencies count clips, a Content
    tab that omits them is a defect-shaped split-brain).

    Returns focal segments (those with the given code applied) plus
    preceding/following context segments from the same parent.
    """
    code = (
        db.query(Code)
        .options(joinedload(Code.category))
        .filter(Code.id == code_id, Code.project_id == project_id)
        .first()
    )
    if not code:
        return None

    app_query = (
        db.query(CodeApplication.segment_id, Segment.conversation_id)
        .filter(CodeApplication.segment_id.isnot(None))
        .join(Segment, CodeApplication.segment_id == Segment.id)
        .join(Conversation, Segment.conversation_id == Conversation.id)
        .outerjoin(Speaker, Segment.speaker_id == Speaker.id)
        .filter(
            CodeApplication.code_id == code_id,
            Conversation.project_id == project_id,
            Segment.merged_into_id == None,
            Segment.split_into_id == None,
        )
    )

    if exclude_facilitator:
        app_query = app_query.filter(
            (Speaker.is_facilitator == 0) | (Speaker.id == None)
        )
    if conversation_ids:
        app_query = app_query.filter(Segment.conversation_id.in_(conversation_ids))
    if participant_ids:
        app_query = app_query.filter(pf.participant_clause(pf.TURN, participant_ids))
    app_query = _coder_filter(app_query, coder_ids, layer_scope)

    app_query = app_query.order_by(Segment.conversation_id, Segment.sequence_order)
    # #491: application grain → distinct-segment grain. A segment coded by two
    # coders is ONE reading unit — the raw rows listed (and counted) it once per
    # coder, so multi-coder segments rendered as duplicate cards and the header
    # total exceeded the rendered list. Dedup in Python (order-preserving) —
    # SQL DISTINCT would reject the ORDER BY on the unselected sequence_order.
    seen_seg_ids: set[int] = set()
    all_apps = [
        (sid, cid) for sid, cid in app_query.all()
        if not (sid in seen_seg_ids or seen_seg_ids.add(sid))
    ]

    total_segments = len(all_apps)
    paged_apps = all_apps[offset:offset + limit]

    # #618: NO early return on an empty conversation arm — the document and
    # observation gathers below must still run (a doc-only or clip-only code
    # used to render an EMPTY Content view while its frequency badge said N
    # uses). The conversation block is empty-safe: every lookup is `.in_()` on
    # an empty set or guarded, and `conversations` ends [].
    focal_by_conv: dict[int, list[int]] = defaultdict(list)
    focal_seg_ids = set()
    conv_ids_needed = set()
    for seg_id, conv_id in paged_apps:
        focal_by_conv[conv_id].append(seg_id)
        focal_seg_ids.add(seg_id)
        conv_ids_needed.add(conv_id)

    all_segments = (
        db.query(Segment)
        .filter(
            Segment.conversation_id.in_(conv_ids_needed),
            Segment.merged_into_id == None,
            Segment.split_into_id == None,
        )
        .order_by(Segment.conversation_id, Segment.sequence_order)
        .all()
    )

    segs_by_conv: dict[int, list] = defaultdict(list)
    seg_lookup: dict[int, object] = {}
    for seg in all_segments:
        segs_by_conv[seg.conversation_id].append(seg)
        seg_lookup[seg.id] = seg

    speaker_ids = set(seg.speaker_id for seg in all_segments if seg.speaker_id)
    speakers = {}
    if speaker_ids:
        speaker_rows = db.query(Speaker).filter(Speaker.id.in_(speaker_ids)).all()
        speakers = {s.id: s for s in speaker_rows}

    speaker_participant_ids = set(s.participant_id for s in speakers.values() if s.participant_id)
    participants = {}
    if speaker_participant_ids:
        part_rows = db.query(Participant).filter(Participant.id.in_(speaker_participant_ids)).all()
        participants = {p.id: p for p in part_rows}

    # Per-segment code chips: honor the selected layer (J2-C) and de-dup per
    # coder — without distinct, a code applied by N coders yields N entries
    # (consensus inflation + the #441 duplicate-key collision downstream).
    # #1592: the coder rides the same read, so each passage also says who applied each
    # code (`_unit_chips`) — the chips stay its distinct codes.
    focal_codes = _chip_filter(
        db.query(CodeApplication.segment_id, CodeApplication.code_id, CodeApplication.user_id)
        .filter(CodeApplication.segment_id.in_(focal_seg_ids)),
        coder_ids, layer_scope, chips_follow_coder_ids,
    ).distinct().all()
    codes_by_seg, details_by_seg = _unit_chips(focal_codes)

    # Quote flag: shape-agnostic (whole OR time-range — slab 5 D32); char-range
    # excerpts deliberately don't mark a segment quoted (pre-slab-5 behavior).
    quoted_seg_ids = set(
        eid for (eid,) in db.query(Excerpt.segment_id).filter(
            Excerpt.segment_id.in_(focal_seg_ids),
            segment_has_any_quote_filter(),
        ).all()
    )

    conv_rows = db.query(Conversation.id, Conversation.name).filter(
        Conversation.id.in_(conv_ids_needed)
    ).all()
    conv_names = {cid: cname for cid, cname in conv_rows}

    def seg_to_context(seg) -> dict:
        speaker = speakers.get(seg.speaker_id)
        return {
            "id": seg.id,
            "sequence_order": seg.sequence_order,
            "speaker_name": speaker.name if speaker else None,
            "speaker_color_index": speaker.color_index if speaker else 0,
            "speaker_color": speaker.color if speaker else None,
            "is_facilitator": bool(speaker.is_facilitator) if speaker else False,
            "text": seg.text,
            "start_time": seg.start_time,
        }

    def seg_to_focal(seg) -> dict:
        speaker = speakers.get(seg.speaker_id)
        participant = None
        if speaker and speaker.participant_id:
            participant = participants.get(speaker.participant_id)
        return {
            "id": seg.id,
            "sequence_order": seg.sequence_order,
            "speaker_name": speaker.name if speaker else None,
            "speaker_color_index": speaker.color_index if speaker else 0,
            "speaker_color": speaker.color if speaker else None,
            "is_facilitator": bool(speaker.is_facilitator) if speaker else False,
            "text": seg.text,
            "start_time": seg.start_time,
            "is_quoted": seg.id in quoted_seg_ids,
            "applied_code_ids": codes_by_seg.get(seg.id, []),
            "applied_code_details": details_by_seg.get(seg.id, []),
            "participant_id": participant.id if participant else None,
            "participant_name": (participant.display_name or participant.identifier) if participant else None,
        }

    conversations = []
    for conv_id in focal_by_conv:
        conv_segs = segs_by_conv.get(conv_id, [])
        seq_index = {seg.id: idx for idx, seg in enumerate(conv_segs)}

        focal_ids_in_conv = set(focal_by_conv[conv_id])
        context_indices = set()
        focal_indices = set()

        for seg_id in focal_ids_in_conv:
            idx = seq_index.get(seg_id)
            if idx is not None:
                focal_indices.add(idx)
                for ci in range(max(0, idx - context_size), idx):
                    context_indices.add(ci)
                for ci in range(idx + 1, min(len(conv_segs), idx + context_size + 1)):
                    context_indices.add(ci)

        context_indices -= focal_indices

        segments_out = []
        for seg_id in focal_by_conv[conv_id]:
            idx = seq_index.get(seg_id)
            if idx is None:
                continue
            seg = conv_segs[idx]

            preceding = []
            for ci in range(max(0, idx - context_size), idx):
                preceding.append(seg_to_context(conv_segs[ci]))

            following = []
            for ci in range(idx + 1, min(len(conv_segs), idx + context_size + 1)):
                following.append(seg_to_context(conv_segs[ci]))

            focal = seg_to_focal(seg)
            focal["preceding_context"] = preceding
            focal["following_context"] = following
            segments_out.append(focal)

        conversations.append({
            "conversation_id": conv_id,
            "conversation_name": conv_names.get(conv_id, "Unknown"),
            "segment_count": len(segments_out),
            "segments": segments_out,
        })

    # ── Document segments ──
    doc_app_query = (
        db.query(CodeApplication.segment_id, Segment.document_id)
        .filter(CodeApplication.segment_id.isnot(None))
        .join(Segment, CodeApplication.segment_id == Segment.id)
        .join(Document, Segment.document_id == Document.id)
        .filter(
            CodeApplication.code_id == code_id,
            Document.project_id == project_id,
            Segment.merged_into_id == None,
            Segment.split_into_id == None,
        )
    )
    if document_ids:
        doc_app_query = doc_app_query.filter(Segment.document_id.in_(document_ids))
    doc_app_query = pf.narrow_to_participants(doc_app_query, pf.DOCUMENT, participant_ids)  # #1536 D116
    doc_app_query = _coder_filter(doc_app_query, coder_ids, layer_scope)
    doc_app_query = doc_app_query.order_by(Segment.document_id, Segment.sequence_order)
    # #491: distinct-segment grain (see the conversation branch above).
    seen_doc_seg_ids: set[int] = set()
    all_doc_apps = [
        (sid, did) for sid, did in doc_app_query.all()
        if not (sid in seen_doc_seg_ids or seen_doc_seg_ids.add(sid))
    ]

    doc_total_segments = len(all_doc_apps)
    # #968/#969 — each kind is its own ordered list and pages by the SAME window,
    # so a page of N asks every kind for its next N. This was `[:limit]`: the
    # first `limit` documents on every page, so paging re-sent them (duplicate
    # cards) and no request could reach document segment `limit + 1`.
    doc_paged_apps = all_doc_apps[offset:offset + limit]

    doc_focal_by_doc: dict[int, list[int]] = defaultdict(list)
    doc_focal_seg_ids = set()
    doc_ids_needed = set()
    for seg_id, did in doc_paged_apps:
        doc_focal_by_doc[did].append(seg_id)
        doc_focal_seg_ids.add(seg_id)
        doc_ids_needed.add(did)

    doc_results = []
    if doc_ids_needed:
        doc_all_segments = (
            db.query(Segment)
            .filter(
                Segment.document_id.in_(doc_ids_needed),
                Segment.merged_into_id == None,
                Segment.split_into_id == None,
            )
            .order_by(Segment.document_id, Segment.sequence_order)
            .all()
        )

        doc_segs_by_doc: dict[int, list] = defaultdict(list)
        for seg in doc_all_segments:
            doc_segs_by_doc[seg.document_id].append(seg)

        doc_focal_codes = _chip_filter(
            db.query(CodeApplication.segment_id, CodeApplication.code_id, CodeApplication.user_id)
            .filter(CodeApplication.segment_id.in_(doc_focal_seg_ids)),
            coder_ids, layer_scope, chips_follow_coder_ids,
        ).distinct().all()
        doc_codes_by_seg, doc_details_by_seg = _unit_chips(doc_focal_codes)  # #1592

        doc_quoted_seg_ids = set(
            eid for (eid,) in db.query(Excerpt.segment_id).filter(
                Excerpt.segment_id.in_(doc_focal_seg_ids),
                segment_has_any_quote_filter(),
            ).all()
        ) if doc_focal_seg_ids else set()

        doc_name_rows = db.query(Document.id, Document.name).filter(
            Document.id.in_(doc_ids_needed)
        ).all()
        doc_names = {did: dname for did, dname in doc_name_rows}

        def doc_seg_to_context(seg) -> dict:
            return {
                "id": seg.id,
                "sequence_order": seg.sequence_order,
                "speaker_name": None,
                "speaker_color_index": 0,
                "speaker_color": None,
                "is_facilitator": False,
                "text": seg.text,
                "start_time": None,
            }

        def doc_seg_to_focal(seg) -> dict:
            return {
                "id": seg.id,
                "sequence_order": seg.sequence_order,
                "speaker_name": None,
                "speaker_color_index": 0,
                "speaker_color": None,
                "is_facilitator": False,
                "text": seg.text,
                "start_time": None,
                "is_quoted": seg.id in doc_quoted_seg_ids,
                "applied_code_ids": doc_codes_by_seg.get(seg.id, []),
                "applied_code_details": doc_details_by_seg.get(seg.id, []),
                "participant_id": None,
                "participant_name": None,
            }

        for did in doc_focal_by_doc:
            d_segs = doc_segs_by_doc.get(did, [])
            seq_index = {seg.id: idx for idx, seg in enumerate(d_segs)}

            segments_out = []
            for seg_id in doc_focal_by_doc[did]:
                idx = seq_index.get(seg_id)
                if idx is None:
                    continue
                seg = d_segs[idx]

                preceding = []
                for ci in range(max(0, idx - context_size), idx):
                    preceding.append(doc_seg_to_context(d_segs[ci]))

                following = []
                for ci in range(idx + 1, min(len(d_segs), idx + context_size + 1)):
                    following.append(doc_seg_to_context(d_segs[ci]))

                focal = doc_seg_to_focal(seg)
                focal["preceding_context"] = preceding
                focal["following_context"] = following
                segments_out.append(focal)

            doc_results.append({
                "document_id": did,
                "document_name": doc_names.get(did, "Unknown"),
                "segment_count": len(segments_out),
                "segments": segments_out,
            })

    # ── Observation clips (D25) ──
    obs_app_query = (
        db.query(CodeApplication.segment_id, Segment.observation_id)
        .filter(CodeApplication.segment_id.isnot(None))
        .join(Segment, CodeApplication.segment_id == Segment.id)
        .join(Observation, Segment.observation_id == Observation.id)
        .filter(
            CodeApplication.code_id == code_id,
            Observation.project_id == project_id,
            Segment.merged_into_id == None,
            Segment.split_into_id == None,
        )
    )
    if observation_ids:
        obs_app_query = obs_app_query.filter(Segment.observation_id.in_(observation_ids))
    obs_app_query = pf.narrow_to_participants(obs_app_query, pf.CLIP, participant_ids)  # #1536 D117
    obs_app_query = _coder_filter(obs_app_query, coder_ids, layer_scope)
    obs_app_query = obs_app_query.order_by(Segment.observation_id, Segment.sequence_order)
    # #491: distinct-segment grain (see the conversation branch above).
    seen_clip_ids: set[int] = set()
    all_obs_apps = [
        (sid, oid) for sid, oid in obs_app_query.all()
        if not (sid in seen_clip_ids or seen_clip_ids.add(sid))
    ]

    obs_total_clips = len(all_obs_apps)
    # #968/#969 — the same window as the other two kinds (see documents above).
    obs_paged_apps = all_obs_apps[offset:offset + limit]

    obs_focal_by_obs: dict[int, list[int]] = defaultdict(list)
    obs_focal_seg_ids = set()
    obs_ids_needed = set()
    for seg_id, oid in obs_paged_apps:
        obs_focal_by_obs[oid].append(seg_id)
        obs_focal_seg_ids.add(seg_id)
        obs_ids_needed.add(oid)

    obs_results = []
    if obs_ids_needed:
        obs_all_segments = (
            db.query(Segment)
            .filter(
                Segment.observation_id.in_(obs_ids_needed),
                Segment.merged_into_id == None,
                Segment.split_into_id == None,
            )
            .order_by(Segment.observation_id, Segment.sequence_order)
            .all()
        )

        obs_segs_by_obs: dict[int, list] = defaultdict(list)
        for seg in obs_all_segments:
            obs_segs_by_obs[seg.observation_id].append(seg)

        obs_focal_codes = _chip_filter(
            db.query(CodeApplication.segment_id, CodeApplication.code_id, CodeApplication.user_id)
            .filter(CodeApplication.segment_id.in_(obs_focal_seg_ids)),
            coder_ids, layer_scope, chips_follow_coder_ids,
        ).distinct().all()
        obs_codes_by_seg, obs_details_by_seg = _unit_chips(obs_focal_codes)  # #1592

        # ONE query answers both "is this clip quoted?" and "where are its
        # sub-clip quotes?" (slab 5c). It already read these rows and threw the
        # ranges away; keeping them is what lets the card show a quote's range
        # without a second round-trip — and `list_quoted_excerpts`, the only
        # alternative source, has no observation_ids param to scope it with.
        obs_quoted_seg_ids: set[int] = set()
        obs_quote_ranges: dict[int, list[dict]] = {}
        if obs_focal_seg_ids:
            for sid, q_start, q_end in db.query(
                Excerpt.segment_id, Excerpt.start_time, Excerpt.end_time,
            ).filter(
                Excerpt.segment_id.in_(obs_focal_seg_ids),
                segment_has_any_quote_filter(),
            ).all():
                obs_quoted_seg_ids.add(sid)
                # A WHOLE-clip quote has no range of its own — it is the clip.
                # Only sub-clip time ranges get a row, so the card can say
                # "quoted 1:05.0–1:12.4" without lying about a whole-clip quote.
                if q_start is not None:
                    obs_quote_ranges.setdefault(sid, []).append(
                        {"start_time": q_start, "end_time": q_end}
                    )

        obs_name_rows = db.query(
            Observation.id, Observation.name, Observation.media_duration_seconds
        ).filter(
            Observation.id.in_(obs_ids_needed)
        ).all()
        obs_names = {oid: oname for oid, oname, _ in obs_name_rows}
        # The occurrence-strip denominator (slab 5, D31). Nullable — pre-#574
        # .mov/.webm rows hold NULL; the client degrades to max clip end.
        obs_durations = {oid: dur for oid, _, dur in obs_name_rows}

        def clip_to_context(seg) -> dict:
            return {
                "id": seg.id,
                "sequence_order": seg.sequence_order,
                "speaker_name": None,
                "speaker_color_index": 0,
                "speaker_color": None,
                "is_facilitator": False,
                "text": seg.text,  # the clip's LABEL ("" = unlabeled)
                "start_time": seg.start_time,
            }

        def clip_to_focal(seg) -> dict:
            return {
                "id": seg.id,
                "sequence_order": seg.sequence_order,
                "speaker_name": None,
                "speaker_color_index": 0,
                "speaker_color": None,
                "is_facilitator": False,
                "text": seg.text,  # the clip's LABEL ("" = unlabeled)
                "start_time": seg.start_time,
                "end_time": seg.end_time,  # clips only — the timecode RANGE
                "is_quoted": seg.id in obs_quoted_seg_ids,
                "quote_ranges": obs_quote_ranges.get(seg.id, []),
                "applied_code_ids": obs_codes_by_seg.get(seg.id, []),
                "applied_code_details": obs_details_by_seg.get(seg.id, []),
                "participant_id": None,
                "participant_name": None,
            }

        for oid in obs_focal_by_obs:
            o_segs = obs_segs_by_obs.get(oid, [])
            seq_index = {seg.id: idx for idx, seg in enumerate(o_segs)}

            segments_out = []
            for seg_id in obs_focal_by_obs[oid]:
                idx = seq_index.get(seg_id)
                if idx is None:
                    continue
                seg = o_segs[idx]

                preceding = []
                for ci in range(max(0, idx - context_size), idx):
                    preceding.append(clip_to_context(o_segs[ci]))

                following = []
                for ci in range(idx + 1, min(len(o_segs), idx + context_size + 1)):
                    following.append(clip_to_context(o_segs[ci]))

                focal = clip_to_focal(seg)
                focal["preceding_context"] = preceding
                focal["following_context"] = following
                segments_out.append(focal)

            obs_results.append({
                "observation_id": oid,
                "observation_name": obs_names.get(oid, "Unknown"),
                "media_duration_seconds": obs_durations.get(oid),
                "segment_count": len(segments_out),
                "segments": segments_out,
            })

    return {
        "code_id": code.id,
        "code_name": code.name,
        "code_color": code.color,
        "category_name": code.category.name if code.category else None,
        # Clip-inclusive total (D25) — must agree with the frequencies count.
        "total_segments": total_segments + doc_total_segments + obs_total_clips,
        # #969 — per KIND, because each section says "Showing N of M" for its own
        # list and the sum cannot be split back apart.
        "conversation_total": total_segments,
        "document_total": doc_total_segments,
        "observation_total": obs_total_clips,
        # #969 — ANY kind has more. It was the conversation arm's alone, so a code
        # with ≤ limit conversation passages and more document segments or clips
        # than that offered no Load more anywhere and ended those lists silently.
        "has_more": (offset + limit) < max(total_segments, doc_total_segments, obs_total_clips),
        "conversations": conversations,
        "documents": doc_results,
        "observations": obs_results,
    }


def _withheld_subtypes(db: Session, project_id: int, demo_cols, blind_scope) -> set[str]:
    """#1615: the subtypes among ``demo_cols`` holding a column withheld under the scope."""
    withheld = withheld_rating_columns_in_project(db, project_id, blind_scope)
    return {c.demographic_subtype or c.column_text for c in demo_cols if c.id in withheld}


def get_demographic_filter_options(
    db: Session,
    project_id: int,
    *,
    blind_scope,
) -> dict:
    """Get available demographic filter options for a project.

    Returns demographic columns grouped by subtype, with distinct values
    and which participant IDs match each value. Also returns conversation list.

    #1615: under a blind scope a subtype holding a rating-derived column is LEFT OUT
    whole and counted (``withheld_rating_filters``) — its values would name who is in a
    band of colleagues' ratings. The group-by refuses the same subtype
    (`_build_participant_group_map`).
    """
    demo_cols = (
        db.query(DatasetColumn)
        .join(Dataset, DatasetColumn.dataset_id == Dataset.id)
        .filter(
            Dataset.project_id == project_id,
            DatasetColumn.column_type == ColumnType.DEMOGRAPHIC,
        )
        .all()
    )
    hidden = _withheld_subtypes(db, project_id, demo_cols, blind_scope)
    demo_cols = [c for c in demo_cols if (c.demographic_subtype or c.column_text) not in hidden]

    if not demo_cols:
        convs = (
            db.query(Conversation.id, Conversation.name)
            .filter(Conversation.project_id == project_id)
            .order_by(Conversation.name)
            .all()
        )
        return {
            "filters": [],
            "conversations": [{"id": c_id, "name": c_name} for c_id, c_name in convs],
            "withheld_rating_filters": len(hidden),
        }

    linked_rows = (
        db.query(DatasetRow.id, DatasetRow.participant_id, DatasetRow.dataset_id)
        .join(Dataset, DatasetRow.dataset_id == Dataset.id)
        .filter(
            Dataset.project_id == project_id,
            DatasetRow.participant_id != None,
        )
        .all()
    )

    row_participant = {r.id: r.participant_id for r in linked_rows}
    row_dataset = {r.id: r.dataset_id for r in linked_rows}
    linked_row_ids = [r.id for r in linked_rows]

    demo_col_ids = [c.id for c in demo_cols]
    values = []
    if linked_row_ids and demo_col_ids:
        values = (
            db.query(
                DatasetValue.row_id,
                DatasetValue.column_id,
                DatasetValue.value_text,
            )
            .filter(
                DatasetValue.row_id.in_(linked_row_ids),
                DatasetValue.column_id.in_(demo_col_ids),
            )
            .all()
        )

    subtype_map: dict[str, dict[str, set[int]]] = defaultdict(lambda: defaultdict(set))
    col_subtype = {c.id: (c.demographic_subtype or c.column_text) for c in demo_cols}
    col_dataset = {c.id: c.dataset_id for c in demo_cols}
    # #1332 (D56): the filter offers the groups `_build_participant_group_map`
    # forms — an answer under the declared label it matches without case.
    as_label_by_col = {c.id: answer_label_resolver(c) for c in demo_cols}

    for row_id, col_id, val_text in values:
        if not val_text or not val_text.strip():
            continue
        subtype = col_subtype.get(col_id, "other")
        pid = row_participant.get(row_id)
        if pid is None:
            continue
        if col_dataset.get(col_id) != row_dataset.get(row_id):
            continue
        subtype_map[subtype][as_label_by_col[col_id](val_text).strip()].add(pid)

    participants_with_role = (
        db.query(Participant.id, Participant.role)
        .filter(
            Participant.project_id == project_id,
            Participant.role != None,
            Participant.role != "",
        )
        .all()
    )
    if participants_with_role:
        for pid, role in participants_with_role:
            subtype_map["role"][role].add(pid)

    filters = []
    subtype_order = sorted(subtype_map.keys(), key=lambda s: (0 if s == "role" else 1, s))
    for subtype in subtype_order:
        value_map = subtype_map[subtype]
        values_list = []
        # #496 / AC-4: filter dropdown values in numeric-aware order too.
        for val in order_value_labels(value_map.keys()):
            pids = sorted(value_map[val])
            values_list.append({
                "value": val,
                "participant_ids": pids,
                "count": len(pids),
            })
        filters.append({
            "subtype": subtype,
            "label": _subtype_label(subtype),
            "values": values_list,
        })

    convs = (
        db.query(Conversation.id, Conversation.name)
        .filter(Conversation.project_id == project_id)
        .order_by(Conversation.name)
        .all()
    )

    return {
        "filters": filters,
        "conversations": [{"id": c_id, "name": c_name} for c_id, c_name in convs],
        "withheld_rating_filters": len(hidden),
    }


# ── Co-occurrence: the rule, and its ONE tally (#1335) ───────────────────────

#: #1335 (D46/D47, 1.5.9) — the rule, said where the number is read: the CSV's
#: first line, the Excel sheet's corner cell, and on the client the screen's
#: caption (which its Canvas embed renders) and the Canvas export's note
#: (`frontend/src/lib/cooccurrence-rule.ts::COOCCURRENCE_RULE`, held equal to this
#: by `test_cooccurrence_one_coder.py`). One rule for every scope is a DEFINITION,
#: not a stated basis (D47: a one-valued vocabulary), so it never rides the wire.
COOCCURRENCE_RULE = "Two codes count as co-occurring only where one coder applied both."

#: #1527 D86 — the co-occurrence CSV's first line at the SOURCE level, before the rule: a
#: file has no caption, and there each cell counts sources, not passages. Server-only (the
#: screen's caption has its own sentence for the level).
COOCCURRENCE_SOURCE_LEVEL_NOTE = "Counted per source: each cell is a number of sources, not passages."


class CooccurrenceOrderError(RuntimeError):
    """A unit's rows came back after the unit closed — the query lost its ORDER BY."""


def _tally_cooccurrence(rows) -> tuple[dict[tuple[int, int], int], int]:
    """#1335 (D46) — THE co-occurrence tally. Every builder, and the source level, call it.

    ``rows`` yields ``(unit, coder, code)`` with each unit's rows ADJACENT and the
    units ASCENDING: the caller's query is ORDERED BY the unit, and that ORDER BY is
    load-bearing. The tally closes a unit when the next one starts, so it holds ONE
    unit in memory, never the corpus (the builders used to materialise every row,
    then every unit's set). A unit that comes back after it closed would be
    counted twice, so a descending unit RAISES — a lost ORDER BY fails loudly
    instead of printing a wrong matrix.

    The rule (D46): the DIAGONAL counts the units carrying a code, by anyone, so
    the matrix keeps agreeing with the frequency table beside it; an OFF-DIAGONAL
    cell counts the units where ONE coder applied both codes. Coder A's X beside
    coder B's Y on one passage is a disagreement about the passage, not a
    relationship between X and Y. A unit adds at most 1 to a cell, however many
    coders applied the pair there. A single coder, and the consensus layer (one
    synthetic coder), read exactly as before, by construction. Rows with no coder
    (``user_id`` NULL — the pre-J1 legacy rows) are ONE coder, as a merge's
    "Unattributed" bucket is.

    Returns ``(cooccur, n_units)``; ``n_units`` counts the units holding any code.
    """
    cooccur: dict[tuple[int, int], int] = defaultdict(int)
    n_units = 0
    current = None
    by_coder: dict = {}

    def close_unit() -> None:
        carried: set[int] = set()
        pairs: set[tuple[int, int]] = set()
        for codes in by_coder.values():
            carried |= codes
            pairs.update(combinations(sorted(codes), 2))
        for c in carried:
            cooccur[(c, c)] += 1
        for a, b in pairs:
            cooccur[(a, b)] += 1
            cooccur[(b, a)] += 1

    for unit, coder, code in rows:
        if unit != current:
            if n_units:
                if unit < current:
                    raise CooccurrenceOrderError(
                        f"co-occurrence rows must arrive ordered by unit: {unit} after {current}"
                    )
                close_unit()
            current = unit
            by_coder = defaultdict(set)
            n_units += 1
        by_coder[coder].add(code)
    if n_units:
        close_unit()
    return cooccur, n_units


# How many rows a co-occurrence read fetches at a time: the tally streams them.
_COOCCURRENCE_FETCH_BATCH = 10_000


def _none_of_this_kind(ids: list[int] | None) -> bool:
    """#1527 D84 — the co-occurrence reads a source list the way the comparison does
    (#1297): ``None`` (absent) is EVERY source of that kind, ``[]`` is NONE of it.

    The page sends a kind as ``[]`` only when the researcher selected something of
    another kind (``lib/qual-comparison.ts::comparisonSources``), so selecting one
    interview no longer counts every document and clip in the figure. Each builder
    asks this before it reads; a kind it answers True for adds nothing to the
    matrix or to its N. ⚠️ `get_code_frequencies` deliberately keeps the other
    reading (#749: `hasCoding`), and shares no helper with the co-occurrence.
    """
    return ids is not None and len(ids) == 0


# ── Internal: conversation-based co-occurrence ───────────────────────────────

def _build_conversation_cooccurrence(
    db: Session,
    project_id: int,
    code_ids: list[int] | None = None,
    exclude_facilitator: bool = True,
    conversation_ids: list[int] | None = None,
    participant_ids: list[int] | None = None,
    coder_ids: list[int] | None = None,
    layer_scope: str | None = None,
) -> tuple[dict, int]:
    """Build co-occurrence matrix from conversation segments (#1335: one coder per pair)."""
    if _none_of_this_kind(conversation_ids):
        return {}, 0
    query = (
        db.query(CodeApplication.segment_id, CodeApplication.user_id, CodeApplication.code_id)
        .filter(CodeApplication.segment_id.isnot(None))
        .join(Segment, CodeApplication.segment_id == Segment.id)
        .join(Conversation, Segment.conversation_id == Conversation.id)
        .outerjoin(Speaker, Segment.speaker_id == Speaker.id)
        .filter(
            Conversation.project_id == project_id,
            Segment.merged_into_id == None,
            Segment.split_into_id == None,
        )
    )

    if exclude_facilitator:
        query = query.filter((Speaker.is_facilitator == 0) | (Speaker.id == None))
    if conversation_ids:
        query = query.filter(Segment.conversation_id.in_(conversation_ids))
    if participant_ids:
        query = query.filter(pf.participant_clause(pf.TURN, participant_ids))
    if code_ids:
        query = query.filter(CodeApplication.code_id.in_(code_ids))
    query = _coder_filter(query, coder_ids, layer_scope)

    return _tally_cooccurrence(
        query.order_by(CodeApplication.segment_id).yield_per(_COOCCURRENCE_FETCH_BATCH)
    )


def _build_comment_cooccurrence(
    db: Session,
    project_id: int,
    code_ids: list[int] | None = None,
    participant_ids: list[int] | None = None,
    text_column_ids: list[int] | None = None,
    coder_ids: list[int] | None = None,
    layer_scope: str | None = None,
) -> tuple[dict, int]:
    """Build co-occurrence matrix from coded comments (#1335: one coder per pair).

    #1527 D85: an answer the project treats as no response ("N/A", "-", …) is not a
    unit here, as it is not in the summary table's counts (#1526 D80) — so the
    diagonal keeps agreeing with the frequency table beside it (#1335 D46).
    """
    if _none_of_this_kind(text_column_ids):
        return {}, 0
    query = (
        db.query(CodeApplication.dataset_value_id, CodeApplication.user_id, CodeApplication.code_id)
        .filter(CodeApplication.dataset_value_id.isnot(None))
        .join(DatasetValue, CodeApplication.dataset_value_id == DatasetValue.id)
        .join(DatasetColumn, DatasetValue.column_id == DatasetColumn.id)
        .join(Dataset, DatasetColumn.dataset_id == Dataset.id)
        .filter(
            Dataset.project_id == project_id,
            DatasetColumn.column_type.in_([ColumnType.OPEN_TEXT]),
            substantive_text_clause(treat_as_empty_for_project(db, project_id)),
        )
    )

    if text_column_ids:
        query = query.filter(DatasetValue.column_id.in_(text_column_ids))
    if participant_ids:
        query = query.join(DatasetRow, DatasetValue.row_id == DatasetRow.id)
        query = query.filter(pf.participant_clause(pf.ANSWER, participant_ids))
    if code_ids:
        query = query.filter(CodeApplication.code_id.in_(code_ids))
    query = _coder_filter(query, coder_ids, layer_scope)

    return _tally_cooccurrence(
        query.order_by(CodeApplication.dataset_value_id).yield_per(_COOCCURRENCE_FETCH_BATCH)
    )


def _build_document_cooccurrence(
    db: Session,
    project_id: int,
    code_ids: list[int] | None = None,
    document_ids: list[int] | None = None,
    coder_ids: list[int] | None = None,
    layer_scope: str | None = None,
    participant_ids: list[int] | None = None,
) -> tuple[dict, int]:
    """Build co-occurrence matrix from document segments (#1335: one coder per pair).

    #1536 (D116): under a participant filter, only documents linked to those participants."""
    if _none_of_this_kind(document_ids):
        return {}, 0
    query = (
        db.query(CodeApplication.segment_id, CodeApplication.user_id, CodeApplication.code_id)
        .filter(CodeApplication.segment_id.isnot(None))
        .join(Segment, CodeApplication.segment_id == Segment.id)
        .join(Document, Segment.document_id == Document.id)
        .filter(
            Document.project_id == project_id,
            Segment.merged_into_id == None,
            Segment.split_into_id == None,
        )
    )

    if document_ids:
        query = query.filter(Segment.document_id.in_(document_ids))
    query = pf.narrow_to_participants(query, pf.DOCUMENT, participant_ids)
    if code_ids:
        query = query.filter(CodeApplication.code_id.in_(code_ids))
    query = _coder_filter(query, coder_ids, layer_scope)

    return _tally_cooccurrence(
        query.order_by(CodeApplication.segment_id).yield_per(_COOCCURRENCE_FETCH_BATCH)
    )


def _build_observation_cooccurrence(
    db: Session,
    project_id: int,
    code_ids: list[int] | None = None,
    observation_ids: list[int] | None = None,
    coder_ids: list[int] | None = None,
    layer_scope: str | None = None,
    participant_ids: list[int] | None = None,
) -> tuple[dict, int]:
    """Build co-occurrence matrix from observation clips (slab 4c — mirrors the
    document builder; a clip is a Segment, so the unit is the clip; #1335: one
    coder per pair). #1536 (D117): no clip under a participant filter."""
    if _none_of_this_kind(observation_ids):
        return {}, 0
    query = (
        db.query(CodeApplication.segment_id, CodeApplication.user_id, CodeApplication.code_id)
        .filter(CodeApplication.segment_id.isnot(None))
        .join(Segment, CodeApplication.segment_id == Segment.id)
        .join(Observation, Segment.observation_id == Observation.id)
        .filter(
            Observation.project_id == project_id,
            Segment.merged_into_id == None,
            Segment.split_into_id == None,
        )
    )

    if observation_ids:
        query = query.filter(Segment.observation_id.in_(observation_ids))
    query = pf.narrow_to_participants(query, pf.CLIP, participant_ids)
    if code_ids:
        query = query.filter(CodeApplication.code_id.in_(code_ids))
    query = _coder_filter(query, coder_ids, layer_scope)

    return _tally_cooccurrence(
        query.order_by(CodeApplication.segment_id).yield_per(_COOCCURRENCE_FETCH_BATCH)
    )


def build_code_cooccurrence_matrix(
    db: Session,
    project_id: int,
    code_ids: list[int] | None = None,
    exclude_facilitator: bool = True,
    conversation_ids: list[int] | None = None,
    participant_ids: list[int] | None = None,
    source: str = "conversations",
    text_column_ids: list[int] | None = None,
    document_ids: list[int] | None = None,
    coder_ids: list[int] | None = None,
    layer_scope: str | None = None,
    observation_ids: list[int] | None = None,
) -> tuple[dict, int, int, int, int]:
    """Returns (cooccur_dict, total_units, conv_total, text_total, doc_total).

    cooccur_dict: (code_id_a, code_id_b) -> count
    total_units: combined total across sources (incl. observation clips —
        clips ride the matrix + this total exactly the way documents do; there
        is deliberately no positional obs_total, matching the 5-tuple arity the
        export_helpers wrapper unpacks). 🔴 THIS is the figure's N (#1527 D83):
        the units the matrix was counted over. The figure drew conv_total +
        text_total until 1.5.9, which left out every document passage and clip
        (N 0 on a documents-only project, beside a matrix with pairs in it).
    conv_total: conversation segment count (0 if source != conversations/all)
    text_total: text-column count (0 if source != text/all)
    doc_total: document segment count (0 if source != conversations/all)
    """
    # Backward-compat: legacy callers may still pass "comments"
    if source == "comments":
        source = "text"

    if source == "conversations":
        cooccur, conv_total = _build_conversation_cooccurrence(
            db, project_id, code_ids=code_ids,
            exclude_facilitator=exclude_facilitator,
            conversation_ids=conversation_ids,
            participant_ids=participant_ids,
            coder_ids=coder_ids,
            layer_scope=layer_scope,
        )
        doc_cooccur, doc_total = _build_document_cooccurrence(
            db, project_id, code_ids=code_ids,
            document_ids=document_ids,
            coder_ids=coder_ids,
            layer_scope=layer_scope,
            participant_ids=participant_ids,
        )
        obs_cooccur, obs_total = _build_observation_cooccurrence(
            db, project_id, code_ids=code_ids,
            observation_ids=observation_ids,
            coder_ids=coder_ids,
            layer_scope=layer_scope,
            participant_ids=participant_ids,
        )
        # Merge conversation + document + observation
        merged = defaultdict(int)
        for k, v in cooccur.items():
            merged[k] += v
        for k, v in doc_cooccur.items():
            merged[k] += v
        for k, v in obs_cooccur.items():
            merged[k] += v
        return merged, conv_total + doc_total + obs_total, conv_total, 0, doc_total
    elif source == "text":
        cooccur, total = _build_comment_cooccurrence(
            db, project_id, code_ids=code_ids,
            participant_ids=participant_ids,
            text_column_ids=text_column_ids,
            coder_ids=coder_ids,
            layer_scope=layer_scope,
        )
        return cooccur, total, 0, total, 0
    else:  # "all"
        conv_cooccur, conv_total = _build_conversation_cooccurrence(
            db, project_id, code_ids=code_ids,
            exclude_facilitator=exclude_facilitator,
            conversation_ids=conversation_ids,
            participant_ids=participant_ids,
            coder_ids=coder_ids,
            layer_scope=layer_scope,
        )
        comment_cooccur, comment_total = _build_comment_cooccurrence(
            db, project_id, code_ids=code_ids,
            participant_ids=participant_ids,
            text_column_ids=text_column_ids,
            coder_ids=coder_ids,
            layer_scope=layer_scope,
        )
        doc_cooccur, doc_total = _build_document_cooccurrence(
            db, project_id, code_ids=code_ids,
            document_ids=document_ids,
            coder_ids=coder_ids,
            layer_scope=layer_scope,
            participant_ids=participant_ids,
        )
        obs_cooccur, obs_total = _build_observation_cooccurrence(
            db, project_id, code_ids=code_ids,
            observation_ids=observation_ids,
            coder_ids=coder_ids,
            layer_scope=layer_scope,
            participant_ids=participant_ids,
        )
        # Merge
        merged = defaultdict(int)
        for k, v in conv_cooccur.items():
            merged[k] += v
        for k, v in comment_cooccur.items():
            merged[k] += v
        for k, v in doc_cooccur.items():
            merged[k] += v
        for k, v in obs_cooccur.items():
            merged[k] += v
        return merged, conv_total + comment_total + doc_total + obs_total, conv_total, comment_total, doc_total


def get_coded_comments_with_context(
    db: Session,
    project_id: int,
    code_id: int,
    participant_ids: list[int] | None = None,
    text_column_ids: list[int] | None = None,
    limit: int = 200,
    offset: int = 0,
    coder_ids: list[int] | None = None,
    layer_scope: str | None = None,
    chips_follow_coder_ids: bool = False,
) -> dict | None:
    """Get coded texts for a specific code, grouped by dataset.

    Returns texts (DatasetValues) that have CodeApplications for the given code,
    including record info, dataset/column names, and all applied code IDs.
    """
    code = (
        db.query(Code)
        .outerjoin(CodeCategory, Code.category_id == CodeCategory.id)
        .options(contains_eager(Code.category))
        .filter(Code.id == code_id, Code.project_id == project_id)
        .first()
    )
    if not code:
        return None

    # Find all dataset_value_ids with this code applied
    app_query = (
        db.query(CodeApplication.dataset_value_id)
        .filter(
            CodeApplication.dataset_value_id.isnot(None),
            CodeApplication.code_id == code_id,
        )
        .join(DatasetValue, CodeApplication.dataset_value_id == DatasetValue.id)
        .join(DatasetColumn, DatasetValue.column_id == DatasetColumn.id)
        .join(Dataset, DatasetColumn.dataset_id == Dataset.id)
        .filter(
            Dataset.project_id == project_id,
            DatasetColumn.column_type.in_([ColumnType.OPEN_TEXT]),
        )
    )

    if text_column_ids:
        app_query = app_query.filter(DatasetValue.column_id.in_(text_column_ids))

    if participant_ids:
        app_query = (
            app_query
            .join(DatasetRow, DatasetValue.row_id == DatasetRow.id)
            .filter(pf.participant_clause(pf.ANSWER, participant_ids))
        )
    app_query = _coder_filter(app_query, coder_ids, layer_scope)

    # #491: application grain → distinct-value grain. The rendered list already
    # deduped, so the header total ("N comments") and the Load-more arithmetic
    # overcounted multi-coder values.
    seen_dv_ids: set[int] = set()
    all_dv_ids = [
        row[0] for row in app_query.order_by(CodeApplication.dataset_value_id).all()
        if not (row[0] in seen_dv_ids or seen_dv_ids.add(row[0]))
    ]
    total_texts = len(all_dv_ids)
    paged_dv_ids = all_dv_ids[offset:offset + limit]
    has_more = (offset + limit) < total_texts

    if not paged_dv_ids:
        return {
            "code_id": code.id,
            "code_name": code.name,
            "code_color": code.color,
            "category_name": code.category.name if code.category else None,
            "total_texts": total_texts,
            "has_more": has_more,
            "datasets": [],
        }

    # Load full DatasetValue + joins for paged IDs
    values = (
        db.query(
            DatasetValue.id,
            DatasetValue.value_text,
            DatasetValue.row_id,
            DatasetColumn.id.label("col_id"),
            DatasetColumn.column_name,
            DatasetColumn.column_text,
            Dataset.id.label("ds_id"),
            Dataset.name.label("ds_name"),
        )
        .join(DatasetColumn, DatasetValue.column_id == DatasetColumn.id)
        .join(Dataset, DatasetColumn.dataset_id == Dataset.id)
        .filter(DatasetValue.id.in_(paged_dv_ids))
        .all()
    )

    # Get row identifiers via DatasetRow → Participant
    row_ids = list({v.row_id for v in values if v.row_id})
    row_map: dict[int, str | None] = {}
    if row_ids:
        rows = (
            db.query(DatasetRow.id, DatasetRow.row_identifier, Participant.identifier, Participant.display_name)
            .outerjoin(Participant, DatasetRow.participant_id == Participant.id)
            .filter(DatasetRow.id.in_(row_ids))
            .all()
        )
        for r_id, row_ident, p_ident, dname in rows:
            row_map[r_id] = dname or p_ident or row_ident

    # Get all code applications for these dataset_values — layer-scoped + per-coder
    # de-duped (see the conversation focal_codes note; #447 / #441 class).
    all_apps = _chip_filter(
        db.query(CodeApplication.dataset_value_id, CodeApplication.code_id, CodeApplication.user_id)
        .filter(CodeApplication.dataset_value_id.in_(paged_dv_ids)),
        coder_ids, layer_scope, chips_follow_coder_ids,
    ).distinct().all()
    codes_by_dv, details_by_dv = _unit_chips(all_apps)  # #1592

    # #1640: an answer the project counts as no response ("N/A", …) stays in this
    # list — it is a coding, and the header and badges above it (`get_code_frequencies`'
    # usage count, #1526 D80) count it — and says so, because the Descriptives table's
    # shares leave it out. Decided by the ONE rule, `is_empty_text` (#519).
    treat_as_empty = treat_as_empty_for_project(db, project_id)

    # Group by dataset
    ds_groups: dict[int, dict] = {}
    for v in values:
        text = v.value_text or ""
        word_count = len(text.split()) if text.strip() else 0
        col_display = v.column_name or v.column_text or f"Column {v.col_id}"

        if v.ds_id not in ds_groups:
            ds_groups[v.ds_id] = {
                "dataset_id": v.ds_id,
                "dataset_name": v.ds_name,
                "texts": [],
            }

        ds_groups[v.ds_id]["texts"].append({
            "dataset_value_id": v.id,
            "dataset_row_id": v.row_id,
            "column_id": v.col_id,
            "value_text": text,
            "word_count": word_count,
            "row_identifier": row_map.get(v.row_id),
            "dataset_name": v.ds_name,
            "column_name": col_display,
            "applied_code_ids": codes_by_dv.get(v.id, []),
            "applied_code_details": details_by_dv.get(v.id, []),
            "counted_as_no_response": is_empty_text(v.value_text, treat_as_empty),
        })

    datasets = []
    for ds in ds_groups.values():
        ds["text_count"] = len(ds["texts"])
        datasets.append(ds)

    return {
        "code_id": code.id,
        "code_name": code.name,
        "code_color": code.color,
        "category_name": code.category.name if code.category else None,
        "total_texts": total_texts,
        "has_more": has_more,
        "datasets": datasets,
    }


def _get_ordered_codes(
    db: Session,
    project_id: int,
    code_ids: list[int] | None = None,
) -> list:
    """Get active codes ordered by universal → numeric_id, optionally filtered."""
    code_query = (
        db.query(Code)
        .outerjoin(CodeCategory, Code.category_id == CodeCategory.id)
        .options(contains_eager(Code.category))
        .filter(Code.project_id == project_id, Code.is_active == True)
        .order_by(Code.is_universal.desc(), Code.numeric_id)
    )
    all_codes = code_query.all()
    if code_ids:
        code_id_set = set(code_ids)
        all_codes = [c for c in all_codes if c.id in code_id_set]
    return all_codes


def _build_cooccurrence_response(
    cooccur: dict,
    all_codes: list,
    n_units: int,
    source: str,
) -> dict:
    """Build the structured co-occurrence response from raw cooccurrence data and code list.

    #1527 D83: ``n_units`` is the count the matrix was taken over — the passages,
    paragraphs, clips and answers holding a code it shows (the source level: the
    sources). It replaced ``total_coded_segments`` + ``total_coded_texts``, whose one
    reader summed them into the figure's N and which left documents and clips out.
    Not called "coded": a unit marked only with a universal code is not coded by J-A,
    and the matrix counts it (its diagonal does).
    """
    codes_info = []
    for c in all_codes:
        codes_info.append({
            "id": c.id,
            "name": c.name,
            "color": c.color,
            "category_name": c.category.name if c.category else None,
            "category_color": c.category.color if c.category else None,
            "is_universal": c.is_universal,
        })

    matrix = []
    max_cooccurrence = 0
    for i, row_code in enumerate(all_codes):
        row = []
        for j, col_code in enumerate(all_codes):
            count = cooccur.get((row_code.id, col_code.id), 0)
            row.append(count)
            if i != j and count > max_cooccurrence:
                max_cooccurrence = count
        matrix.append(row)

    return {
        "codes": codes_info,
        "matrix": matrix,
        "max_cooccurrence": max_cooccurrence,
        "n_units": n_units,
        "source": source,
    }


def get_code_cooccurrence(
    db: Session,
    project_id: int,
    code_ids: list[int] | None = None,
    exclude_facilitator: bool = True,
    conversation_ids: list[int] | None = None,
    participant_ids: list[int] | None = None,
    source: str = "conversations",
    document_ids: list[int] | None = None,
    coder_ids: list[int] | None = None,
    layer_scope: str | None = None,
    observation_ids: list[int] | None = None,
    text_column_ids: list[int] | None = None,
    level: str = "segment",
) -> dict:
    """Build a structured co-occurrence matrix with code metadata.

    #1527 — the ONE dispatch the screen's route and the CSV share, so the file is
    the matrix the screen shows (D86: the CSV took no level until 1.5.9).
    ``level="source"`` counts sources, ``"segment"`` units. A source list reads as
    `_none_of_this_kind` says: absent = every source of the kind, ``[]`` = none (D84).
    ``text_column_ids`` reaches the unit level too (it was dropped there until 1.5.9).
    """
    if level == "source":
        cooccur, n_units = get_source_level_cooccurrence(
            db, project_id,
            code_ids=code_ids,
            exclude_facilitator=exclude_facilitator,
            conversation_ids=conversation_ids,
            text_column_ids=text_column_ids,
            participant_ids=participant_ids,
            source=source,
            document_ids=document_ids,
            coder_ids=coder_ids,
            layer_scope=layer_scope,
            observation_ids=observation_ids,
        )
    else:
        cooccur, n_units, _conv, _text, _doc = build_code_cooccurrence_matrix(
            db, project_id,
            code_ids=code_ids,
            exclude_facilitator=exclude_facilitator,
            conversation_ids=conversation_ids,
            participant_ids=participant_ids,
            source=source,
            text_column_ids=text_column_ids,
            document_ids=document_ids,
            coder_ids=coder_ids,
            layer_scope=layer_scope,
            observation_ids=observation_ids,
        )

    all_codes = _get_ordered_codes(db, project_id, code_ids)

    return _build_cooccurrence_response(cooccur, all_codes, n_units, source)


# ── Participant → demographic group mapping ───────────────────────────────

class GroupingColumnError(ValueError):
    """The variable named to form participant groups cannot (D166).

    A subclass, so a caller that catches ``ValueError`` still does; ``status_code``
    says which refusal it is — 404 for a column outside this project (never a hint
    that it exists elsewhere), 400 for one whose TYPE cannot form groups.
    """

    def __init__(self, message: str, status_code: int):
        super().__init__(message)
        self.status_code = status_code


#: #1615 — why a variable worked out from participant scores forms no groups while blind.
#: The participant table's words (`RATING_COLUMNS_WITHHELD_NOTE`, true of a code variable too
#: since row 62), said of a GROUPING: a band of a score tells a blind coder which band each
#: person's every-coder score fell in.
def rating_grouping_refusal(name: str) -> str:
    return (f"“{name}” cannot form groups while blind: it is worked out from coding that "
            "includes your colleagues', so its groups would show their judgements.")


def grouping_column(
    db: Session, project_id: int, column_id: int, *, blind_scope,
) -> DatasetColumn:
    """The project's column ``column_id``, if it may form groups — else the refusal.

    The ONE eligibility gate for grouping participants by a column id: the comparison
    and the joint display both ask it, so neither can accept what the other refuses.

    🔴 #1615: ``blind_scope`` is REQUIRED (D197's shape) — the viewer's coder ids while
    blind mode withholds, else None. A column the participant table's snapshot fills
    from a coder outside it (`participant_scores.withheld_rating_columns_in_project`:
    a score, its rated-passage count, anything computed or derived from one) is
    refused with 409 — its groups would sort people by colleagues' ratings. Never a
    live self-scoped substitute (D198).
    """
    column = (
        db.query(DatasetColumn)
        .join(Dataset, DatasetColumn.dataset_id == Dataset.id)
        .filter(DatasetColumn.id == column_id, Dataset.project_id == project_id)
        .first()
    )
    if column is None:
        raise GroupingColumnError("That variable is not in this project.", 404)
    if column.column_type not in CATEGORICAL_GROUPING_TYPES:
        name = column.column_name or column.column_text
        raise GroupingColumnError(
            f"“{name}” cannot form groups: only an ordinal, nominal, binary or "
            "demographic variable can. A continuous variable can be banded into "
            "groups with a recode first.",
            400,
        )
    if column.id in withheld_rating_columns_in_project(db, project_id, blind_scope):
        raise GroupingColumnError(
            rating_grouping_refusal(column.column_name or column.column_text), 409)
    return column


def _participant_groups_by_column(db: Session, column: DatasetColumn) -> dict[int, str]:
    """Map participant_id → their answer's group on ONE column (D166).

    A column belongs to one dataset, and a dataset holds at most one row per
    participant (`uq_dataset_rows_dataset_participant`), so each person has at most
    one cell here — #1549 (c)'s "two values for one demographic" cannot arise on this
    path. The rules are the subtype path's: #598/#592's column-aware missing rule (a
    declared or default non-answer forms no group) and #1332's label the answer
    matches (`answer_label_resolver`). Read through the column's cells to their linked
    rows — never a list of row ids bound into a query (#1548 a, `sql-id-sets.md`).
    """
    rules = column_missing_rules(column)
    as_label = answer_label_resolver(column)
    mapping: dict[int, str] = {}
    cells = (
        db.query(DatasetValue.value_text, DatasetRow.participant_id)
        .join(DatasetRow, DatasetValue.row_id == DatasetRow.id)
        .filter(
            DatasetValue.column_id == column.id,
            DatasetRow.dataset_id == column.dataset_id,
            DatasetRow.participant_id != None,
        )
    )
    for value_text, participant_id in cells:
        if not value_text or not value_text.strip():
            continue
        if is_missing(value_text, rules):
            continue  # missing never defines a group (#598; #592: column-aware)
        mapping[participant_id] = as_label(value_text).strip()
    return mapping


def _subtype_columns(db: Session, project_id: int, subtype: str) -> list[DatasetColumn]:
    """The demographic columns, in every dataset, that one subtype name groups by."""
    demo_cols = (
        db.query(DatasetColumn)
        .join(Dataset, DatasetColumn.dataset_id == Dataset.id)
        .filter(
            Dataset.project_id == project_id,
            DatasetColumn.column_type == ColumnType.DEMOGRAPHIC,
        )
        .all()
    )
    return [c for c in demo_cols if (c.demographic_subtype or c.column_text) == subtype]


def comparison_grouping_columns(
    db: Session, project_id: int, group_by_subtype: str | None, group_by_column_id: int | None,
) -> list[DatasetColumn]:
    """The columns a qualitative comparison's groups are read from (D166): the one chosen, or
    every demographic column the subtype names. One list, asked by #1607's `codes_behind`
    (`get_demographic_comparison`) and by #2036's freshness (`routers/code_analysis.py`)."""
    if group_by_column_id is not None:
        return [db.get(DatasetColumn, group_by_column_id)]
    return _subtype_columns(db, project_id, group_by_subtype)


def _build_participant_group_map(
    db: Session,
    project_id: int,
    subtype: str | None = None,
    *,
    column_id: int | None = None,
    blind_scope,
) -> dict[int, str]:
    """Map participant_id → demographic group value for the given subtype.

    D166: or for ONE column named by id (``column_id``), of any categorical type
    (`grouping_column` decides which). Exactly one of the two. The subtype path stays
    for saved materials that carry ``group_by_subtype``.

    Reuses the same linkage logic as get_demographic_filter_options().

    #598: dataset-sourced values apply the #384 missing rule — a "Decline to
    state" respondent must not form a comparison / Compare-By group here
    while every quantitative surface folds them into the missing bucket.
    Participant-keyed (not row-keyed), so this applies the rule in place
    rather than routing through ``grouping.load_grouping_values``. #592: the
    rule is column-aware (a declared ``missing_values`` list wins).
    """
    if (subtype is None) == (column_id is None):
        raise ValueError("group participants by a subtype or by a column id, exactly one")
    if column_id is not None:
        return _participant_groups_by_column(
            db, grouping_column(db, project_id, column_id, blind_scope=blind_scope))

    # Check participant.role first if subtype == "role".
    # Deliberately EXEMPT from the N/A rule: role is a curated participant
    # field the researcher typed, not a survey answer (#598).
    mapping: dict[int, str] = {}
    if subtype == "role":
        rows = (
            db.query(Participant.id, Participant.role)
            .filter(
                Participant.project_id == project_id,
                Participant.role != None,
                Participant.role != "",
            )
            .all()
        )
        for pid, role in rows:
            mapping[pid] = role

    # Overlay dataset-based demographics
    target_cols = _subtype_columns(db, project_id, subtype)
    # #1615: a subtype is ONE grouping, so one rating-derived column in it withholds it
    # whole (fail closed) — the Filters list leaves the same subtype out
    # (`get_demographic_filter_options`), so the two cannot disagree.
    if _withheld_subtypes(db, project_id, target_cols, blind_scope):
        raise GroupingColumnError(rating_grouping_refusal(subtype), 409)
    if not target_cols:
        return mapping

    target_col_ids = [c.id for c in target_cols]
    col_dataset = {c.id: c.dataset_id for c in target_cols}
    # #592: column-aware missing rules (None = the _is_na defaults)
    rules_by_col = {c.id: column_missing_rules(c) for c in target_cols}
    # #1332 (D56): a group is named by the declared label its answer matches
    # without case — as `grouping.load_grouping_values_for_columns` names the
    # quantitative comparison's groups from the same column.
    as_label_by_col = {c.id: answer_label_resolver(c) for c in target_cols}

    # #1548 (a): ONE read from the target columns' cells to their linked rows. It
    # used to read every linked row of the project, then bind every one of their ids
    # into `row_id IN (…)` — 225,001 parameters on the D12 corpus, 25,000 short of
    # SQLite's ceiling (#960: a raw 500 past 250,000 linked rows), planned as a SCAN of
    # every cell in the project (1.6 s there; this read 0.45 s). The target columns
    # are the project's (read above), so their cells' rows are too.
    # ⚠️ ORDER BY the cell's id keeps who-wins for a person with two values (#1549
    # (c), decided with D166) what the old SCAN gave on this corpus: the later cell.
    values = (
        db.query(DatasetValue.column_id, DatasetValue.value_text,
                 DatasetRow.participant_id, DatasetRow.dataset_id)
        .join(DatasetRow, DatasetValue.row_id == DatasetRow.id)
        .filter(
            DatasetValue.column_id.in_(target_col_ids),
            DatasetRow.participant_id != None,
        )
        .order_by(DatasetValue.id)
        .all()
    )
    for col_id, val_text, pid, row_dataset_id in values:
        if not val_text or not val_text.strip():
            continue
        if is_missing(val_text, rules_by_col.get(col_id)):
            # missing never defines a group (#598; #592: column-aware)
            continue
        if col_dataset.get(col_id) != row_dataset_id:
            continue
        mapping[pid] = as_label_by_col[col_id](val_text).strip()

    return mapping


# ── Source Frequencies ────────────────────────────────────────────────────

def _compute_source_groups(
    db: Session,
    project_id: int,
    part_group_map: dict[int, str],
    effective_id_expr,
    universal_ids: set[int],
    exclude_facilitator: bool,
    conv_ids_filter: set[int] | None,
    text_column_ids: list[int] | None,
    participant_ids: list[int] | None,
    code_ids: list[int] | None,
    coder_ids: list[int] | None,
    layer_scope: str | None,
    doc_ids_filter: set[int] | None = None,
) -> tuple[dict, dict, dict]:
    """Per-(source, demographic group) breakdowns for the Compare-By grouped
    bar chart (#498 — `sources[].groups` was hard-coded None while the UI
    offered the control, so a grouping request silently rendered ungrouped).

    A unit joins a group through its participant (conversation segments via
    Speaker.participant_id, text responses via DatasetRow.participant_id,
    **document segments via Document.participant_id — row 46**); units without
    a mapped participant belong to no group. Semantics mirror the flat
    per-source queries: totals = visible (non-empty) units, coded = distinct
    units with ≥1 non-universal application (human layer), code_counts =
    distinct units per code (or per effective category).

    🔴 **The document arm has a DIFFERENT GRAIN from the other two, and that is
    the whole point of row 46.** A conversation's subject is per-SEGMENT (each
    turn carries its own speaker), so one conversation can contribute to several
    groups at once. A document has no speaker: its subject is a property of the
    DOCUMENT, so every visible segment of a linked document lands in exactly one
    group. `exclude_facilitator` is therefore not consulted on that arm — a
    document has no facilitator to exclude, and applying the conversation's
    filter there would drop every document segment whenever it was on.
    """
    pids = list(part_group_map.keys())

    def _bucket():
        return {
            "code_counts": defaultdict(lambda: [0, 0]),
            "total_segments": 0,
            "total_word_count": 0,
            "coded_segments": 0,
        }

    conv_groups: dict[int, dict[str, dict]] = defaultdict(lambda: defaultdict(_bucket))
    col_groups: dict[int, dict[str, dict]] = defaultdict(lambda: defaultdict(_bucket))
    doc_groups: dict[int, dict[str, dict]] = defaultdict(lambda: defaultdict(_bucket))

    # ── conversation totals per (conversation, group) ──
    q = (
        db.query(
            Segment.conversation_id,
            Speaker.participant_id,
            func.count(Segment.id),
            func.coalesce(func.sum(Segment.word_count), 0),
        )
        .join(Conversation, Segment.conversation_id == Conversation.id)
        .join(Speaker, Segment.speaker_id == Speaker.id)
        .filter(
            Conversation.project_id == project_id,
            Segment.merged_into_id == None,
            Segment.split_into_id == None,
            Speaker.participant_id.in_(pids),
        )
    )
    if exclude_facilitator:
        q = q.filter(Speaker.is_facilitator == 0)
    if conv_ids_filter is not None:
        q = q.filter(Segment.conversation_id.in_(conv_ids_filter))
    if participant_ids:
        q = q.filter(pf.participant_clause(pf.TURN, participant_ids))
    for conv_id, pid, cnt, wc in q.group_by(
        Segment.conversation_id, Speaker.participant_id
    ).all():
        b = conv_groups[conv_id][part_group_map[pid]]
        b["total_segments"] += cnt
        b["total_word_count"] += int(wc)

    # ── conversation application rows (distinct) → code_counts + coded ──
    # DISTINCT drops the per-coder duplication AND same-category sibling codes
    # (code_id is deliberately NOT selected — the category branch's rule).
    app_q = (
        db.query(
            Segment.conversation_id,
            Speaker.participant_id,
            effective_id_expr.label("eff_id"),
            Segment.id,
            Segment.word_count,
            Code.is_universal,
        )
        .select_from(CodeApplication)
        .filter(CodeApplication.segment_id.isnot(None))
        .join(Segment, CodeApplication.segment_id == Segment.id)
        .join(Code, Code.id == CodeApplication.code_id)
        .join(Conversation, Segment.conversation_id == Conversation.id)
        .join(Speaker, Segment.speaker_id == Speaker.id)
        .filter(
            Conversation.project_id == project_id,
            Segment.merged_into_id == None,
            Segment.split_into_id == None,
            Speaker.participant_id.in_(pids),
        )
    )
    if exclude_facilitator:
        app_q = app_q.filter(Speaker.is_facilitator == 0)
    if conv_ids_filter is not None:
        app_q = app_q.filter(Segment.conversation_id.in_(conv_ids_filter))
    if participant_ids:
        app_q = app_q.filter(pf.participant_clause(pf.TURN, participant_ids))
    if code_ids is not None:
        app_q = app_q.filter(CodeApplication.code_id.in_(code_ids))
    app_q = _coder_filter(app_q, coder_ids, layer_scope)  # + J2-B consensus exclusion
    coded_seen: set[tuple] = set()
    for conv_id, pid, eff_id, seg_id, wc, is_universal in app_q.distinct().all():
        group = part_group_map[pid]
        b = conv_groups[conv_id][group]
        cc = b["code_counts"][eff_id]
        cc[0] += 1
        cc[1] += int(wc or 0)
        if not is_universal and (conv_id, group, seg_id) not in coded_seen:
            coded_seen.add((conv_id, group, seg_id))
            b["coded_segments"] += 1

    # ── document totals per (document, group) ── (row 46)
    # No speaker join and no facilitator filter — see the docstring's grain note.
    doc_q = (
        db.query(
            Segment.document_id,
            Document.participant_id,
            func.count(Segment.id),
            func.coalesce(func.sum(Segment.word_count), 0),
        )
        .join(Document, Segment.document_id == Document.id)
        .filter(
            Document.project_id == project_id,
            Segment.merged_into_id == None,
            Segment.split_into_id == None,
            Document.participant_id.in_(pids),
        )
    )
    if doc_ids_filter is not None:
        doc_q = doc_q.filter(Segment.document_id.in_(doc_ids_filter))
    if participant_ids:
        doc_q = doc_q.filter(pf.participant_clause(pf.DOCUMENT, participant_ids))
    for doc_id, pid, cnt, wc in doc_q.group_by(
        Segment.document_id, Document.participant_id
    ).all():
        b = doc_groups[doc_id][part_group_map[pid]]
        b["total_segments"] += cnt
        b["total_word_count"] += int(wc)

    # ── document application rows (distinct) → code_counts + coded ──
    doc_app_q = (
        db.query(
            Segment.document_id,
            Document.participant_id,
            effective_id_expr.label("eff_id"),
            Segment.id,
            Segment.word_count,
            Code.is_universal,
        )
        .select_from(CodeApplication)
        .filter(CodeApplication.segment_id.isnot(None))
        .join(Segment, CodeApplication.segment_id == Segment.id)
        .join(Code, Code.id == CodeApplication.code_id)
        .join(Document, Segment.document_id == Document.id)
        .filter(
            Document.project_id == project_id,
            Segment.merged_into_id == None,
            Segment.split_into_id == None,
            Document.participant_id.in_(pids),
        )
    )
    if doc_ids_filter is not None:
        doc_app_q = doc_app_q.filter(Segment.document_id.in_(doc_ids_filter))
    if participant_ids:
        doc_app_q = doc_app_q.filter(pf.participant_clause(pf.DOCUMENT, participant_ids))
    if code_ids is not None:
        doc_app_q = doc_app_q.filter(CodeApplication.code_id.in_(code_ids))
    doc_app_q = _coder_filter(doc_app_q, coder_ids, layer_scope)  # + J2-B consensus exclusion
    doc_coded_seen: set[tuple] = set()
    for doc_id, pid, eff_id, seg_id, wc, is_universal in doc_app_q.distinct().all():
        group = part_group_map[pid]
        b = doc_groups[doc_id][group]
        cc = b["code_counts"][eff_id]
        cc[0] += 1
        cc[1] += int(wc or 0)
        if not is_universal and (doc_id, group, seg_id) not in doc_coded_seen:
            doc_coded_seen.add((doc_id, group, seg_id))
            b["coded_segments"] += 1

    # ── text-column totals per (column, group) ──
    # #840: which texts count is the CODING GAUGE's rule, not "not blank" — a
    # cell reading "N/A" is hidden from the workbench by default and so can never
    # be coded. Counting it puts rows in the denominator the numerator cannot
    # reach, and the column can never read 100%.
    tae = treat_as_empty_for_project(db, project_id)
    col_q = (
        db.query(
            DatasetValue.column_id,
            DatasetRow.participant_id,
            func.count(DatasetValue.id),
            func.coalesce(func.sum(DatasetValue.word_count), 0),
        )
        .join(DatasetRow, DatasetValue.row_id == DatasetRow.id)
        .join(DatasetColumn, DatasetValue.column_id == DatasetColumn.id)
        .join(Dataset, DatasetColumn.dataset_id == Dataset.id)
        .filter(
            Dataset.project_id == project_id,
            DatasetColumn.column_type.in_([ColumnType.OPEN_TEXT]),
            substantive_text_clause(tae),
            DatasetRow.participant_id.in_(pids),
        )
    )
    if text_column_ids is not None:
        col_q = col_q.filter(DatasetValue.column_id.in_(text_column_ids))
    if participant_ids:
        col_q = col_q.filter(pf.participant_clause(pf.ANSWER, participant_ids))
    for col_id, pid, cnt, wc in col_q.group_by(
        DatasetValue.column_id, DatasetRow.participant_id
    ).all():
        b = col_groups[col_id][part_group_map[pid]]
        b["total_segments"] += cnt
        b["total_word_count"] += int(wc)

    # ── text-column application rows (distinct) → code_counts + coded ──
    col_app_q = (
        db.query(
            DatasetValue.column_id,
            DatasetRow.participant_id,
            effective_id_expr.label("eff_id"),
            DatasetValue.id,
            DatasetValue.word_count,
            Code.is_universal,
        )
        .select_from(CodeApplication)
        .filter(CodeApplication.dataset_value_id.isnot(None))
        .join(DatasetValue, CodeApplication.dataset_value_id == DatasetValue.id)
        .join(Code, Code.id == CodeApplication.code_id)
        .join(DatasetRow, DatasetValue.row_id == DatasetRow.id)
        .join(DatasetColumn, DatasetValue.column_id == DatasetColumn.id)
        .join(Dataset, DatasetColumn.dataset_id == Dataset.id)
        .filter(
            Dataset.project_id == project_id,
            DatasetColumn.column_type.in_([ColumnType.OPEN_TEXT]),
            # Paired with `col_q` above: the coded count must stay a SUBSET of
            # the total, or a coded-but-non-substantive cell reads as >100%.
            substantive_text_clause(tae),
            DatasetRow.participant_id.in_(pids),
        )
    )
    if text_column_ids is not None:
        col_app_q = col_app_q.filter(DatasetValue.column_id.in_(text_column_ids))
    if participant_ids:
        col_app_q = col_app_q.filter(pf.participant_clause(pf.ANSWER, participant_ids))
    if code_ids is not None:
        col_app_q = col_app_q.filter(CodeApplication.code_id.in_(code_ids))
    col_app_q = _coder_filter(col_app_q, coder_ids, layer_scope)
    col_coded_seen: set[tuple] = set()
    for col_id, pid, eff_id, dv_id, wc, is_universal in col_app_q.distinct().all():
        group = part_group_map[pid]
        b = col_groups[col_id][group]
        cc = b["code_counts"][eff_id]
        cc[0] += 1
        cc[1] += int(wc or 0)
        if not is_universal and (col_id, group, dv_id) not in col_coded_seen:
            col_coded_seen.add((col_id, group, dv_id))
            b["coded_segments"] += 1

    return conv_groups, col_groups, doc_groups


def _shape_groups(group_data: dict[str, dict] | None) -> dict | None:
    """Serialize a _compute_source_groups bucket into the SourceGroupData wire
    shape (code_counts keyed by str id, matching the flat code_counts)."""
    if not group_data:
        return None
    return {
        group: {
            "total_segments": b["total_segments"],
            "total_word_count": b["total_word_count"],
            "coded_segments": b["coded_segments"],
            "code_counts": {
                str(eff): {"count": v[0], "word_count": v[1]}
                for eff, v in b["code_counts"].items()
            },
        }
        for group, b in group_data.items()
    }


def get_source_frequencies(
    db: Session,
    project_id: int,
    code_ids: list[int] | None = None,
    conversation_ids: list[int] | None = None,
    text_column_ids: list[int] | None = None,
    exclude_facilitator: bool = True,
    participant_ids: list[int] | None = None,
    group_by_subtype: str | None = None,
    aggregation: str = "code",
    document_ids: list[int] | None = None,
    coder_ids: list[int] | None = None,
    layer_scope: str | None = None,
    observation_ids: list[int] | None = None,
    *,
    blind_scope=None,
    group_by_column_id: int | None = None,
) -> dict:
    """Compute per-source, per-code frequencies with word counts.

    #1615: ``blind_scope`` (the viewer while blind mode withholds) reaches the subtype
    grouping — a rating-derived subtype is refused (`_build_participant_group_map`).

    #1357 LIVE-07: the bar chart's groups are a subtype or ONE categorical column named by id
    (``group_by_column_id``, D166) — at most one. A column goes through the comparison's own
    gate (`grouping_column`: 404 / 400 / 409), so the chart and the comparison beside it
    cannot form different groups from one choice.

    ⚠️ **#749 — this reads an empty id list DIFFERENTLY from its sibling
    `get_code_frequencies` (above, ~line 462). Read that one before changing
    this one.**

    Here the test is ``is not None``, so an empty list means **NONE of that
    kind** — the UI sends ``[]`` for kinds the researcher did not select.
    `get_code_frequencies` uses a truthy ``if <ids>:``, where the same ``[]``
    means **ALL of that kind**. Both readings are load-bearing for their own
    callers; the bug was never the disagreement, it was that #745 built ONE
    number out of both payloads and printed it beside a number from the other
    ([[feedback_two_halves_of_one_fact]]).

    This side is the one that can express a scoped selection exactly, which is
    why the summary table now sources BOTH its count and its percentage here.
    """

    # #840 — the project's "which texts count" rule, shared by every open-text
    # total and coded count below so this response cannot disagree with the
    # coding-progress gauge (#519). Read once: it is one small query.
    text_tae = treat_as_empty_for_project(db, project_id)

    # Load code metadata
    code_query = (
        db.query(Code)
        .outerjoin(CodeCategory, Code.category_id == CodeCategory.id)
        .options(contains_eager(Code.category))
        .filter(Code.project_id == project_id, Code.is_active == True)
        .order_by(Code.is_universal.desc(), Code.numeric_id)
    )
    all_codes = code_query.all()
    if code_ids is not None:
        code_id_set = set(code_ids)
        all_codes = [c for c in all_codes if c.id in code_id_set]

    # Build participant→group mapping if grouping requested
    part_group_map: dict[int, str] | None = None
    if group_by_subtype and group_by_column_id is not None:
        raise ValueError("group by a subtype or by a column id, not both")
    if group_by_column_id is not None:
        part_group_map = _build_participant_group_map(
            db, project_id, column_id=group_by_column_id, blind_scope=blind_scope)
    elif group_by_subtype:
        part_group_map = _build_participant_group_map(
            db, project_id, group_by_subtype, blind_scope=blind_scope)

    # ── Conversations ──
    conversations = (
        db.query(Conversation.id, Conversation.name, Conversation.created_at)
        .filter(Conversation.project_id == project_id)
        .order_by(Conversation.created_at.asc(), Conversation.id.asc())
        .all()
    )
    conv_map = {c.id: (c.name, idx) for idx, c in enumerate(conversations)}
    conv_ids_filter = set(conversation_ids) if conversation_ids is not None else None

    # Per-conversation totals (visible segments)
    conv_totals_q = (
        db.query(
            Segment.conversation_id,
            func.count(Segment.id),
            func.coalesce(func.sum(Segment.word_count), 0),
        )
        .join(Conversation, Segment.conversation_id == Conversation.id)
        .outerjoin(Speaker, Segment.speaker_id == Speaker.id)
        .filter(
            Conversation.project_id == project_id,
            Segment.merged_into_id == None,
            Segment.split_into_id == None,
        )
    )
    if exclude_facilitator:
        conv_totals_q = conv_totals_q.filter(
            (Speaker.is_facilitator == 0) | (Speaker.id == None)
        )
    if conv_ids_filter is not None:
        conv_totals_q = conv_totals_q.filter(Segment.conversation_id.in_(conv_ids_filter))
    if participant_ids:
        conv_totals_q = conv_totals_q.filter(pf.participant_clause(pf.TURN, participant_ids))
    conv_totals_q = conv_totals_q.group_by(Segment.conversation_id)
    conv_totals = {r[0]: (r[1], int(r[2])) for r in conv_totals_q.all()}

    # Per-conversation coded segment count (excluding universal codes)
    universal_ids = _get_universal_code_ids(db, project_id)

    conv_coded_q = (
        db.query(
            Segment.conversation_id,
            func.count(func.distinct(CodeApplication.segment_id)),
        )
        .filter(CodeApplication.segment_id.isnot(None))
        .join(Segment, CodeApplication.segment_id == Segment.id)
        .join(Conversation, Segment.conversation_id == Conversation.id)
        .outerjoin(Speaker, Segment.speaker_id == Speaker.id)
        .filter(
            Conversation.project_id == project_id,
            Segment.merged_into_id == None,
            Segment.split_into_id == None,
        )
    )
    if universal_ids:
        conv_coded_q = conv_coded_q.filter(~CodeApplication.code_id.in_(universal_ids))
    if exclude_facilitator:
        conv_coded_q = conv_coded_q.filter(
            (Speaker.is_facilitator == 0) | (Speaker.id == None)
        )
    if conv_ids_filter is not None:
        conv_coded_q = conv_coded_q.filter(Segment.conversation_id.in_(conv_ids_filter))
    if participant_ids:
        conv_coded_q = conv_coded_q.filter(pf.participant_clause(pf.TURN, participant_ids))
    conv_coded_q = _coder_filter(conv_coded_q, coder_ids, layer_scope)
    conv_coded_q = conv_coded_q.group_by(Segment.conversation_id)
    conv_coded = {r[0]: r[1] for r in conv_coded_q.all()}

    # ── Per-code or per-category count queries ──
    if aggregation == "category":
        # Group codes by category; uncategorized codes become pseudo-categories
        cat_groups: dict[int, list[int]] = defaultdict(list)
        cat_meta: dict[int, dict] = {}
        for c in all_codes:
            eff_cat_id = _effective_category_id(c)
            cat_groups[eff_cat_id].append(c.id)
            if eff_cat_id not in cat_meta:
                if eff_cat_id > 0 and c.category:
                    cat_meta[eff_cat_id] = {"name": c.category.name, "color": c.category.color or c.color,
                                            "is_universal": False}
                else:
                    # A pseudo-category is ONE code, so it is universal exactly when its code
                    # is (#1529 D91) — the flag `codedSharePercent` withholds a coded share on.
                    cat_meta[eff_cat_id] = {"name": c.name, "color": c.color,
                                            "is_universal": bool(c.is_universal)}

        codes_info = [
            {
                "id": cat_id,
                "name": meta["name"],
                "color": meta["color"],
                "category_id": cat_id if cat_id > 0 else None,
                "category_name": meta["name"] if cat_id > 0 else None,
                "category_color": None,
                "is_universal": meta["is_universal"],
                "numeric_id": idx,
            }
            for idx, (cat_id, meta) in enumerate(cat_meta.items())
        ]

        # Effective category ID expression for SQL — the module-level fold, so
        # the per-source counts below and the cross-source counts further down
        # key their rows identically.
        effective_cat_id = _EFFECTIVE_CAT_ID

        # Conversation category counts: DISTINCT segments per category per conversation
        conv_cat_subq = (
            db.query(
                Segment.conversation_id.label("conv_id"),
                effective_cat_id.label("eff_cat_id"),
                Segment.id.label("seg_id"),
                Segment.word_count.label("wc"),
            )
            .join(CodeApplication, CodeApplication.segment_id == Segment.id)
            .join(Code, Code.id == CodeApplication.code_id)
            .join(Conversation, Segment.conversation_id == Conversation.id)
            .outerjoin(Speaker, Segment.speaker_id == Speaker.id)
            .filter(
                Conversation.project_id == project_id,
                Segment.merged_into_id == None,
                Segment.split_into_id == None,
            )
        )
        if exclude_facilitator:
            conv_cat_subq = conv_cat_subq.filter(
                (Speaker.is_facilitator == 0) | (Speaker.id == None)
            )
        if conv_ids_filter is not None:
            conv_cat_subq = conv_cat_subq.filter(Segment.conversation_id.in_(conv_ids_filter))
        if participant_ids:
            conv_cat_subq = conv_cat_subq.filter(pf.participant_clause(pf.TURN, participant_ids))
        if code_ids is not None:
            conv_cat_subq = conv_cat_subq.filter(CodeApplication.code_id.in_(code_ids))
        conv_cat_subq = _coder_filter(conv_cat_subq, coder_ids, layer_scope)
        conv_cat_subq = conv_cat_subq.distinct().subquery()

        conv_cat_agg = (
            db.query(
                conv_cat_subq.c.conv_id,
                conv_cat_subq.c.eff_cat_id,
                func.count(conv_cat_subq.c.seg_id),
                func.coalesce(func.sum(conv_cat_subq.c.wc), 0),
            )
            .group_by(conv_cat_subq.c.conv_id, conv_cat_subq.c.eff_cat_id)
            .all()
        )

        conv_code_counts: dict[int, dict[int, tuple[int, int]]] = defaultdict(dict)
        for conv_id, cat_id, cnt, wc in conv_cat_agg:
            conv_code_counts[conv_id][cat_id] = (cnt, int(wc))

        # Comment column category counts: DISTINCT responses per category per column
        col_cat_subq = (
            db.query(
                DatasetValue.column_id.label("col_id"),
                effective_cat_id.label("eff_cat_id"),
                DatasetValue.id.label("dv_id"),
                DatasetValue.word_count.label("wc"),
            )
            .join(CodeApplication, CodeApplication.dataset_value_id == DatasetValue.id)
            .join(Code, Code.id == CodeApplication.code_id)
            .join(DatasetColumn, DatasetValue.column_id == DatasetColumn.id)
            .join(Dataset, DatasetColumn.dataset_id == Dataset.id)
            .filter(
                Dataset.project_id == project_id,
                DatasetColumn.column_type.in_([ColumnType.OPEN_TEXT]),
                # #1526 D80 (#840's pairing): only an answer the base can hold — a code
                # applied to "N/A" counted here while `col_coded_q` (the % Texts base) and
                # `col_totals_q` dropped it, so a row read Texts 2 beside Records 1 (200%).
                # The grouped arm (`_compute_source_groups`) and `rec_by_code_q` already pair.
                substantive_text_clause(text_tae),
            )
        )
        if text_column_ids is not None:
            col_cat_subq = col_cat_subq.filter(DatasetValue.column_id.in_(text_column_ids))
        if participant_ids:
            col_cat_subq = col_cat_subq.join(DatasetRow, DatasetValue.row_id == DatasetRow.id)
            col_cat_subq = col_cat_subq.filter(pf.participant_clause(pf.ANSWER, participant_ids))
        if code_ids is not None:
            col_cat_subq = col_cat_subq.filter(CodeApplication.code_id.in_(code_ids))
        col_cat_subq = _coder_filter(col_cat_subq, coder_ids, layer_scope)
        col_cat_subq = col_cat_subq.distinct().subquery()

        col_cat_agg = (
            db.query(
                col_cat_subq.c.col_id,
                col_cat_subq.c.eff_cat_id,
                func.count(col_cat_subq.c.dv_id),
                func.coalesce(func.sum(col_cat_subq.c.wc), 0),
            )
            .group_by(col_cat_subq.c.col_id, col_cat_subq.c.eff_cat_id)
            .all()
        )

        col_code_counts: dict[int, dict[int, tuple[int, int]]] = defaultdict(dict)
        for col_id, cat_id, cnt, wc in col_cat_agg:
            col_code_counts[col_id][cat_id] = (cnt, int(wc))

    else:
        # Default: per-code aggregation
        codes_info = [
            {
                "id": c.id,
                "name": c.name,
                "color": c.color,
                "category_id": c.category_id,
                "category_name": c.category.name if c.category else None,
                "category_color": c.category.color if c.category else None,
                "is_universal": c.is_universal,
                "numeric_id": c.numeric_id,
            }
            for c in all_codes
        ]

        # Per-conversation, per-code counts + word_count. Track J · J2: dedupe to
        # DISTINCT (conv, code, segment) in a subquery BEFORE counting/summing —
        # under per-coder layers two coders on one segment are two rows, which
        # would otherwise inflate BOTH the count AND the word_count sum. Mirrors
        # the category-mode subquery above. (_coder_filter applies the J2-B
        # consensus exclusion.)
        conv_code_subq = (
            db.query(
                Segment.conversation_id.label("conv_id"),
                CodeApplication.code_id.label("code_id"),
                Segment.id.label("seg_id"),
                Segment.word_count.label("wc"),
            )
            .filter(CodeApplication.segment_id.isnot(None))
            .join(Segment, CodeApplication.segment_id == Segment.id)
            .join(Conversation, Segment.conversation_id == Conversation.id)
            .outerjoin(Speaker, Segment.speaker_id == Speaker.id)
            .filter(
                Conversation.project_id == project_id,
                Segment.merged_into_id == None,
                Segment.split_into_id == None,
            )
        )
        if exclude_facilitator:
            conv_code_subq = conv_code_subq.filter(
                (Speaker.is_facilitator == 0) | (Speaker.id == None)
            )
        if conv_ids_filter is not None:
            conv_code_subq = conv_code_subq.filter(Segment.conversation_id.in_(conv_ids_filter))
        if participant_ids:
            conv_code_subq = conv_code_subq.filter(pf.participant_clause(pf.TURN, participant_ids))
        if code_ids is not None:
            conv_code_subq = conv_code_subq.filter(CodeApplication.code_id.in_(code_ids))
        conv_code_subq = _coder_filter(conv_code_subq, coder_ids, layer_scope)  # + J2-B consensus exclusion
        conv_code_subq = conv_code_subq.distinct().subquery()

        conv_code_agg = (
            db.query(
                conv_code_subq.c.conv_id,
                conv_code_subq.c.code_id,
                func.count(conv_code_subq.c.seg_id),
                func.coalesce(func.sum(conv_code_subq.c.wc), 0),
            )
            .group_by(conv_code_subq.c.conv_id, conv_code_subq.c.code_id)
            .all()
        )

        conv_code_counts: dict[int, dict[int, tuple[int, int]]] = defaultdict(dict)
        for conv_id, code_id, cnt, wc in conv_code_agg:
            conv_code_counts[conv_id][code_id] = (cnt, int(wc))

        # Per-column, per-code counts + word_count. Track J · J2: DISTINCT
        # (column, code, dataset_value) before count/sum — see the conversation
        # block above. Mirrors the category-mode column subquery.
        col_code_subq = (
            db.query(
                DatasetValue.column_id.label("col_id"),
                CodeApplication.code_id.label("code_id"),
                DatasetValue.id.label("dv_id"),
                DatasetValue.word_count.label("wc"),
            )
            .filter(CodeApplication.dataset_value_id.isnot(None))
            .join(DatasetValue, CodeApplication.dataset_value_id == DatasetValue.id)
            .join(DatasetColumn, DatasetValue.column_id == DatasetColumn.id)
            .join(Dataset, DatasetColumn.dataset_id == Dataset.id)
            .filter(
                Dataset.project_id == project_id,
                DatasetColumn.column_type.in_([ColumnType.OPEN_TEXT]),
                # #1526 D80 — paired with `col_coded_q` / `col_totals_q`; see the category arm.
                substantive_text_clause(text_tae),
            )
        )
        if text_column_ids is not None:
            col_code_subq = col_code_subq.filter(DatasetValue.column_id.in_(text_column_ids))
        if participant_ids:
            col_code_subq = col_code_subq.join(DatasetRow, DatasetValue.row_id == DatasetRow.id)
            col_code_subq = col_code_subq.filter(pf.participant_clause(pf.ANSWER, participant_ids))
        if code_ids is not None:
            col_code_subq = col_code_subq.filter(CodeApplication.code_id.in_(code_ids))
        col_code_subq = _coder_filter(col_code_subq, coder_ids, layer_scope)  # + J2-B consensus exclusion
        col_code_subq = col_code_subq.distinct().subquery()

        col_code_agg = (
            db.query(
                col_code_subq.c.col_id,
                col_code_subq.c.code_id,
                func.count(col_code_subq.c.dv_id),
                func.coalesce(func.sum(col_code_subq.c.wc), 0),
            )
            .group_by(col_code_subq.c.col_id, col_code_subq.c.code_id)
            .all()
        )

        col_code_counts: dict[int, dict[int, tuple[int, int]]] = defaultdict(dict)
        for col_id, code_id, cnt, wc in col_code_agg:
            col_code_counts[col_id][code_id] = (cnt, int(wc))

    # ── Cross-source distinct counts: participants and records (#749) ──
    #
    # These two grains CANNOT be derived from the per-source counts above, and
    # that is the whole reason they ride the payload instead of being summed on
    # the client: a participant speaks in several conversations and one record
    # can be coded in several text columns, so adding per-source counts
    # double-counts the same person and the same row. Everything else the
    # summary table renders IS a per-source roll-up and is derived client-side.
    #
    # `group_expr` is the same fold the per-source queries use, so a category
    # row's participant count is the participants who have ANY code in that
    # category — not the sum over its codes, which would double-count anyone
    # coded twice inside one category.
    group_expr = _EFFECTIVE_CAT_ID if aggregation == "category" else CodeApplication.code_id

    part_by_code_q = (
        db.query(group_expr.label("gid"), func.count(func.distinct(Speaker.participant_id)))
        .select_from(CodeApplication)
        .join(Code, Code.id == CodeApplication.code_id)
        .join(Segment, CodeApplication.segment_id == Segment.id)
        .join(Conversation, Segment.conversation_id == Conversation.id)
        .join(Speaker, Segment.speaker_id == Speaker.id)
        .filter(
            Conversation.project_id == project_id,
            Speaker.participant_id != None,
            Speaker.is_facilitator == 0,
            Segment.merged_into_id == None,
            Segment.split_into_id == None,
        )
    )
    if conv_ids_filter is not None:
        part_by_code_q = part_by_code_q.filter(Segment.conversation_id.in_(conv_ids_filter))
    if participant_ids:
        part_by_code_q = part_by_code_q.filter(pf.participant_clause(pf.TURN, participant_ids))
    if code_ids is not None:
        part_by_code_q = part_by_code_q.filter(CodeApplication.code_id.in_(code_ids))
    part_by_code_q = _coder_filter(part_by_code_q, coder_ids, layer_scope)
    part_by_code = {r[0]: r[1] for r in part_by_code_q.group_by(group_expr).all()}

    rec_by_code_q = (
        db.query(group_expr.label("gid"), func.count(func.distinct(DatasetValue.row_id)))
        .select_from(CodeApplication)
        .join(Code, Code.id == CodeApplication.code_id)
        .join(DatasetValue, CodeApplication.dataset_value_id == DatasetValue.id)
        .join(DatasetColumn, DatasetValue.column_id == DatasetColumn.id)
        .join(Dataset, DatasetColumn.dataset_id == Dataset.id)
        .filter(
            CodeApplication.dataset_value_id.isnot(None),
            Dataset.project_id == project_id,
            DatasetColumn.column_type.in_([ColumnType.OPEN_TEXT]),
            # Paired with `total_rec_q` below — see the subset note there.
            substantive_text_clause(text_tae),
        )
    )
    if text_column_ids is not None:
        rec_by_code_q = rec_by_code_q.filter(DatasetValue.column_id.in_(text_column_ids))
    if participant_ids:
        rec_by_code_q = rec_by_code_q.join(DatasetRow, DatasetValue.row_id == DatasetRow.id)
        rec_by_code_q = rec_by_code_q.filter(pf.participant_clause(pf.ANSWER, participant_ids))
    if code_ids is not None:
        rec_by_code_q = rec_by_code_q.filter(CodeApplication.code_id.in_(code_ids))
    rec_by_code_q = _coder_filter(rec_by_code_q, coder_ids, layer_scope)
    rec_by_code = {r[0]: r[1] for r in rec_by_code_q.group_by(group_expr).all()}

    # Their denominators. Both are "how many of these exist in the SELECTION",
    # not "how many carry any coding" — the per-code numerator above is a subset
    # of exactly this set, which is what makes the percentage a share rather
    # than a ratio of two differently-scoped counts (the #745 shape).
    total_part_q = (
        db.query(func.count(func.distinct(Speaker.participant_id)))
        .select_from(Segment)
        .join(Conversation, Segment.conversation_id == Conversation.id)
        .join(Speaker, Segment.speaker_id == Speaker.id)
        .filter(
            Conversation.project_id == project_id,
            Speaker.participant_id != None,
            Speaker.is_facilitator == 0,
            Segment.merged_into_id == None,
            Segment.split_into_id == None,
        )
    )
    if conv_ids_filter is not None:
        total_part_q = total_part_q.filter(Segment.conversation_id.in_(conv_ids_filter))
    if participant_ids:
        total_part_q = total_part_q.filter(pf.participant_clause(pf.TURN, participant_ids))
    total_participants = total_part_q.scalar() or 0

    # Speakers never linked to a participant. They are excluded from the
    # participant counts above (the `participant_id != None` filter), so the
    # table says how many are unaccounted for rather than silently absorbing
    # them. A participant filter makes the question moot — an unlinked speaker
    # cannot match a participant id — hence the 0.
    unlinked_q = (
        db.query(func.count(func.distinct(Speaker.id)))
        .select_from(CodeApplication)
        .join(Segment, CodeApplication.segment_id == Segment.id)
        .join(Conversation, Segment.conversation_id == Conversation.id)
        .join(Speaker, Segment.speaker_id == Speaker.id)
        .filter(
            Conversation.project_id == project_id,
            Speaker.participant_id == None,
            Speaker.is_facilitator == 0,
            Segment.merged_into_id == None,
            Segment.split_into_id == None,
        )
    )
    if conv_ids_filter is not None:
        unlinked_q = unlinked_q.filter(Segment.conversation_id.in_(conv_ids_filter))
    unlinked_q = _coder_filter(unlinked_q, coder_ids, layer_scope)
    unlinked_speaker_count = 0 if participant_ids else (unlinked_q.scalar() or 0)

    total_rec_q = (
        db.query(func.count(func.distinct(DatasetValue.row_id)))
        .join(DatasetColumn, DatasetValue.column_id == DatasetColumn.id)
        .join(Dataset, DatasetColumn.dataset_id == Dataset.id)
        .filter(
            Dataset.project_id == project_id,
            DatasetColumn.column_type.in_([ColumnType.OPEN_TEXT]),
            # #840 — a record whose only open-text answer is "N/A" has not
            # responded, and can never be coded. `rec_by_code_q` above carries
            # the same clause so the per-code numerator stays a subset of this.
            substantive_text_clause(text_tae),
        )
    )
    if text_column_ids is not None:
        total_rec_q = total_rec_q.filter(DatasetValue.column_id.in_(text_column_ids))
    if participant_ids:
        total_rec_q = total_rec_q.join(DatasetRow, DatasetValue.row_id == DatasetRow.id)
        total_rec_q = total_rec_q.filter(pf.participant_clause(pf.ANSWER, participant_ids))
    total_records = total_rec_q.scalar() or 0

    for _c in codes_info:
        _c["participant_count"] = part_by_code.get(_c["id"], 0)
        _c["record_count"] = rec_by_code.get(_c["id"], 0)

    # ── Documents ──
    documents = (
        db.query(Document.id, Document.name, Document.created_at)
        .filter(Document.project_id == project_id)
        .order_by(Document.created_at.asc(), Document.id.asc())
        .all()
    )
    doc_map = {d.id: (d.name, idx) for idx, d in enumerate(documents)}
    doc_ids_filter = set(document_ids) if document_ids is not None else None

    # Per-document totals (visible segments)
    doc_totals_q = (
        db.query(
            Segment.document_id,
            func.count(Segment.id),
            func.coalesce(func.sum(Segment.word_count), 0),
        )
        .join(Document, Segment.document_id == Document.id)
        .filter(
            Document.project_id == project_id,
            Segment.merged_into_id == None,
            Segment.split_into_id == None,
            Segment.document_id.isnot(None),
        )
    )
    if doc_ids_filter is not None:
        doc_totals_q = doc_totals_q.filter(Segment.document_id.in_(doc_ids_filter))
    # #1536 (D116): under a participant filter, only documents linked to those participants.
    doc_totals_q = pf.narrow_to_participants(doc_totals_q, pf.DOCUMENT, participant_ids)
    doc_totals_q = doc_totals_q.group_by(Segment.document_id)
    doc_totals = {r[0]: (r[1], int(r[2])) for r in doc_totals_q.all()}

    # Per-document coded segment count
    doc_coded_q = (
        db.query(
            Segment.document_id,
            func.count(func.distinct(CodeApplication.segment_id)),
        )
        .filter(CodeApplication.segment_id.isnot(None))
        .join(Segment, CodeApplication.segment_id == Segment.id)
        .join(Document, Segment.document_id == Document.id)
        .filter(
            Document.project_id == project_id,
            Segment.merged_into_id == None,
            Segment.split_into_id == None,
        )
    )
    if universal_ids:
        doc_coded_q = doc_coded_q.filter(~CodeApplication.code_id.in_(universal_ids))
    if doc_ids_filter is not None:
        doc_coded_q = doc_coded_q.filter(Segment.document_id.in_(doc_ids_filter))
    doc_coded_q = pf.narrow_to_participants(doc_coded_q, pf.DOCUMENT, participant_ids)
    doc_coded_q = _coder_filter(doc_coded_q, coder_ids, layer_scope)
    doc_coded_q = doc_coded_q.group_by(Segment.document_id)
    doc_coded = {r[0]: r[1] for r in doc_coded_q.all()}

    # Per-document, per-code counts
    if aggregation == "category":
        doc_cat_subq = (
            db.query(
                Segment.document_id.label("doc_id"),
                effective_cat_id.label("eff_cat_id"),
                Segment.id.label("seg_id"),
                Segment.word_count.label("wc"),
            )
            .join(CodeApplication, CodeApplication.segment_id == Segment.id)
            .join(Code, Code.id == CodeApplication.code_id)
            .join(Document, Segment.document_id == Document.id)
            .filter(
                Document.project_id == project_id,
                Segment.merged_into_id == None,
                Segment.split_into_id == None,
            )
        )
        if doc_ids_filter is not None:
            doc_cat_subq = doc_cat_subq.filter(Segment.document_id.in_(doc_ids_filter))
        if code_ids is not None:
            doc_cat_subq = doc_cat_subq.filter(CodeApplication.code_id.in_(code_ids))
        doc_cat_subq = pf.narrow_to_participants(doc_cat_subq, pf.DOCUMENT, participant_ids)
        doc_cat_subq = _coder_filter(doc_cat_subq, coder_ids, layer_scope)
        doc_cat_subq = doc_cat_subq.distinct().subquery()

        doc_cat_agg = (
            db.query(
                doc_cat_subq.c.doc_id,
                doc_cat_subq.c.eff_cat_id,
                func.count(doc_cat_subq.c.seg_id),
                func.coalesce(func.sum(doc_cat_subq.c.wc), 0),
            )
            .group_by(doc_cat_subq.c.doc_id, doc_cat_subq.c.eff_cat_id)
            .all()
        )

        doc_code_counts: dict[int, dict[int, tuple[int, int]]] = defaultdict(dict)
        for doc_id, cat_id, cnt, wc in doc_cat_agg:
            doc_code_counts[doc_id][cat_id] = (cnt, int(wc))
    else:
        # Track J · J2: DISTINCT (document, code, segment) before count/sum — see
        # the conversation block above. Mirrors the category-mode document subquery.
        doc_code_subq = (
            db.query(
                Segment.document_id.label("doc_id"),
                CodeApplication.code_id.label("code_id"),
                Segment.id.label("seg_id"),
                Segment.word_count.label("wc"),
            )
            .filter(CodeApplication.segment_id.isnot(None))
            .join(Segment, CodeApplication.segment_id == Segment.id)
            .join(Document, Segment.document_id == Document.id)
            .filter(
                Document.project_id == project_id,
                Segment.merged_into_id == None,
                Segment.split_into_id == None,
            )
        )
        if doc_ids_filter is not None:
            doc_code_subq = doc_code_subq.filter(Segment.document_id.in_(doc_ids_filter))
        if code_ids is not None:
            doc_code_subq = doc_code_subq.filter(CodeApplication.code_id.in_(code_ids))
        doc_code_subq = pf.narrow_to_participants(doc_code_subq, pf.DOCUMENT, participant_ids)
        doc_code_subq = _coder_filter(doc_code_subq, coder_ids, layer_scope)  # + J2-B consensus exclusion
        doc_code_subq = doc_code_subq.distinct().subquery()

        doc_code_agg = (
            db.query(
                doc_code_subq.c.doc_id,
                doc_code_subq.c.code_id,
                func.count(doc_code_subq.c.seg_id),
                func.coalesce(func.sum(doc_code_subq.c.wc), 0),
            )
            .group_by(doc_code_subq.c.doc_id, doc_code_subq.c.code_id)
            .all()
        )

        doc_code_counts: dict[int, dict[int, tuple[int, int]]] = defaultdict(dict)
        for doc_id, code_id, cnt, wc in doc_code_agg:
            doc_code_counts[doc_id][code_id] = (cnt, int(wc))

    # ── Observations (slab 4c — the document posture: no speaker/participant
    # spine, so no facilitator filter and groups stay None; a clip's
    # word_count is its LABEL's, deliberately, so word metrics stay honest) ──
    observations = (
        db.query(Observation.id, Observation.name, Observation.created_at)
        .filter(Observation.project_id == project_id)
        .order_by(Observation.created_at.asc(), Observation.id.asc())
        .all()
    )
    obs_map = {o.id: (o.name, idx) for idx, o in enumerate(observations)}
    obs_ids_filter = set(observation_ids) if observation_ids is not None else None

    # Per-observation totals (visible clips)
    obs_totals_q = (
        db.query(
            Segment.observation_id,
            func.count(Segment.id),
            func.coalesce(func.sum(Segment.word_count), 0),
        )
        .join(Observation, Segment.observation_id == Observation.id)
        .filter(
            Observation.project_id == project_id,
            Segment.merged_into_id == None,
            Segment.split_into_id == None,
            Segment.observation_id.isnot(None),
        )
    )
    if obs_ids_filter is not None:
        obs_totals_q = obs_totals_q.filter(Segment.observation_id.in_(obs_ids_filter))
    # #1536 (D117): under a participant filter no observation is listed at all (the assembly
    # loop below skips them), so these four reads need no participant clause.
    obs_totals_q = obs_totals_q.group_by(Segment.observation_id)
    obs_totals = {r[0]: (r[1], int(r[2])) for r in obs_totals_q.all()}

    # Per-observation coded clip count
    obs_coded_q = (
        db.query(
            Segment.observation_id,
            func.count(func.distinct(CodeApplication.segment_id)),
        )
        .filter(CodeApplication.segment_id.isnot(None))
        .join(Segment, CodeApplication.segment_id == Segment.id)
        .join(Observation, Segment.observation_id == Observation.id)
        .filter(
            Observation.project_id == project_id,
            Segment.merged_into_id == None,
            Segment.split_into_id == None,
        )
    )
    if universal_ids:
        obs_coded_q = obs_coded_q.filter(~CodeApplication.code_id.in_(universal_ids))
    if obs_ids_filter is not None:
        obs_coded_q = obs_coded_q.filter(Segment.observation_id.in_(obs_ids_filter))
    obs_coded_q = _coder_filter(obs_coded_q, coder_ids, layer_scope)
    obs_coded_q = obs_coded_q.group_by(Segment.observation_id)
    obs_coded = {r[0]: r[1] for r in obs_coded_q.all()}

    # Per-observation, per-code counts
    if aggregation == "category":
        obs_cat_subq = (
            db.query(
                Segment.observation_id.label("obs_id"),
                effective_cat_id.label("eff_cat_id"),
                Segment.id.label("seg_id"),
                Segment.word_count.label("wc"),
            )
            .join(CodeApplication, CodeApplication.segment_id == Segment.id)
            .join(Code, Code.id == CodeApplication.code_id)
            .join(Observation, Segment.observation_id == Observation.id)
            .filter(
                Observation.project_id == project_id,
                Segment.merged_into_id == None,
                Segment.split_into_id == None,
            )
        )
        if obs_ids_filter is not None:
            obs_cat_subq = obs_cat_subq.filter(Segment.observation_id.in_(obs_ids_filter))
        if code_ids is not None:
            obs_cat_subq = obs_cat_subq.filter(CodeApplication.code_id.in_(code_ids))
        obs_cat_subq = _coder_filter(obs_cat_subq, coder_ids, layer_scope)
        obs_cat_subq = obs_cat_subq.distinct().subquery()

        obs_cat_agg = (
            db.query(
                obs_cat_subq.c.obs_id,
                obs_cat_subq.c.eff_cat_id,
                func.count(obs_cat_subq.c.seg_id),
                func.coalesce(func.sum(obs_cat_subq.c.wc), 0),
            )
            .group_by(obs_cat_subq.c.obs_id, obs_cat_subq.c.eff_cat_id)
            .all()
        )

        obs_code_counts: dict[int, dict[int, tuple[int, int]]] = defaultdict(dict)
        for obs_id, cat_id, cnt, wc in obs_cat_agg:
            obs_code_counts[obs_id][cat_id] = (cnt, int(wc))
    else:
        # Track J · J2: DISTINCT (observation, code, segment) before count/sum.
        obs_code_subq = (
            db.query(
                Segment.observation_id.label("obs_id"),
                CodeApplication.code_id.label("code_id"),
                Segment.id.label("seg_id"),
                Segment.word_count.label("wc"),
            )
            .filter(CodeApplication.segment_id.isnot(None))
            .join(Segment, CodeApplication.segment_id == Segment.id)
            .join(Observation, Segment.observation_id == Observation.id)
            .filter(
                Observation.project_id == project_id,
                Segment.merged_into_id == None,
                Segment.split_into_id == None,
            )
        )
        if obs_ids_filter is not None:
            obs_code_subq = obs_code_subq.filter(Segment.observation_id.in_(obs_ids_filter))
        if code_ids is not None:
            obs_code_subq = obs_code_subq.filter(CodeApplication.code_id.in_(code_ids))
        obs_code_subq = _coder_filter(obs_code_subq, coder_ids, layer_scope)  # + J2-B consensus exclusion
        obs_code_subq = obs_code_subq.distinct().subquery()

        obs_code_agg = (
            db.query(
                obs_code_subq.c.obs_id,
                obs_code_subq.c.code_id,
                func.count(obs_code_subq.c.seg_id),
                func.coalesce(func.sum(obs_code_subq.c.wc), 0),
            )
            .group_by(obs_code_subq.c.obs_id, obs_code_subq.c.code_id)
            .all()
        )

        obs_code_counts: dict[int, dict[int, tuple[int, int]]] = defaultdict(dict)
        for obs_id, code_id, cnt, wc in obs_code_agg:
            obs_code_counts[obs_id][code_id] = (cnt, int(wc))

    # Per-column totals
    col_totals_q = (
        db.query(
            DatasetValue.column_id,
            func.count(DatasetValue.id),
            func.coalesce(func.sum(DatasetValue.word_count), 0),
        )
        .join(DatasetColumn, DatasetValue.column_id == DatasetColumn.id)
        .join(Dataset, DatasetColumn.dataset_id == Dataset.id)
        .filter(
            Dataset.project_id == project_id,
            DatasetColumn.column_type.in_([ColumnType.OPEN_TEXT]),
            # #840 — this total is displayed as a text source's denominator
            # beside `col_coded_q`'s coded count. Both use the gauge's rule.
            substantive_text_clause(text_tae),
        )
    )
    if text_column_ids is not None:
        col_totals_q = col_totals_q.filter(DatasetValue.column_id.in_(text_column_ids))
    if participant_ids:
        col_totals_q = col_totals_q.join(DatasetRow, DatasetValue.row_id == DatasetRow.id)
        col_totals_q = col_totals_q.filter(pf.participant_clause(pf.ANSWER, participant_ids))
    col_totals_q = col_totals_q.group_by(DatasetValue.column_id)
    col_totals = {r[0]: (r[1], int(r[2])) for r in col_totals_q.all()}

    # Per-column coded count
    col_coded_q = (
        db.query(
            DatasetValue.column_id,
            func.count(func.distinct(CodeApplication.dataset_value_id)),
        )
        .filter(CodeApplication.dataset_value_id.isnot(None))
        .join(DatasetValue, CodeApplication.dataset_value_id == DatasetValue.id)
        .join(DatasetColumn, DatasetValue.column_id == DatasetColumn.id)
        .join(Dataset, DatasetColumn.dataset_id == Dataset.id)
        .filter(
            Dataset.project_id == project_id,
            DatasetColumn.column_type.in_([ColumnType.OPEN_TEXT]),
            # Paired with `col_totals_q` — see the subset note there.
            substantive_text_clause(text_tae),
        )
    )
    if universal_ids:
        col_coded_q = col_coded_q.filter(~CodeApplication.code_id.in_(universal_ids))
    if text_column_ids is not None:
        col_coded_q = col_coded_q.filter(DatasetValue.column_id.in_(text_column_ids))
    if participant_ids:
        col_coded_q = col_coded_q.join(DatasetRow, DatasetValue.row_id == DatasetRow.id)
        col_coded_q = col_coded_q.filter(pf.participant_clause(pf.ANSWER, participant_ids))
    col_coded_q = _coder_filter(col_coded_q, coder_ids, layer_scope)
    col_coded_q = col_coded_q.group_by(DatasetValue.column_id)
    col_coded = {r[0]: r[1] for r in col_coded_q.all()}

    # Column metadata
    comment_cols = (
        db.query(DatasetColumn.id, DatasetColumn.column_name, DatasetColumn.column_text, Dataset.id.label("ds_id"), Dataset.name.label("ds_name"))
        .join(Dataset, DatasetColumn.dataset_id == Dataset.id)
        .filter(
            Dataset.project_id == project_id,
            DatasetColumn.column_type.in_([ColumnType.OPEN_TEXT]),
        )
        .all()
    )
    col_meta = {c.id: c for c in comment_cols}

    # ── Assemble sources ──
    # ── Per-group breakdowns (#498) — only when a demographic mapping exists ──
    conv_groups: dict = {}
    col_groups: dict = {}
    doc_groups: dict = {}
    if part_group_map:
        # The module's one fold (#1529 D91) — this arm carried an inline copy that would
        # have kept a universal code inside its category while every other arm took it out.
        effective_id_expr = _EFFECTIVE_CAT_ID if aggregation == "category" else Code.id
        conv_groups, col_groups, doc_groups = _compute_source_groups(
            db,
            project_id,
            part_group_map,
            effective_id_expr,
            set(universal_ids),
            exclude_facilitator,
            conv_ids_filter,
            text_column_ids,
            participant_ids,
            code_ids,
            coder_ids,
            layer_scope,
            doc_ids_filter,
        )

    sources = []
    total_segs = 0
    total_wc = 0
    total_coded = 0
    # `total_coded` pools segments and texts because several charts want one
    # "coded units" denominator. The summary table wants them apart: a % of
    # coded TEXTS computed over a denominator that also counted transcript
    # segments is the #745 shape with different nouns. Split here, at the one
    # place that knows which kind each source is, rather than asking the client
    # to re-derive it from `source_type`.
    total_coded_segments = 0
    total_coded_texts = 0
    conv_count = 0
    doc_count = 0
    obs_count = 0
    col_count = 0

    for conv_id, (conv_name, import_order) in conv_map.items():
        if conv_ids_filter is not None and conv_id not in conv_ids_filter:
            continue
        t_segs, t_wc = conv_totals.get(conv_id, (0, 0))
        coded = conv_coded.get(conv_id, 0)
        code_map = conv_code_counts.get(conv_id, {})

        cc = {
            str(c["id"]): {"count": code_map.get(c["id"], (0, 0))[0], "word_count": code_map.get(c["id"], (0, 0))[1]}
            for c in codes_info
            if c["id"] in code_map
        }

        sources.append({
            "source_type": "conversation",
            "source_id": conv_id,
            "source_label": conv_name,
            "dataset_id": None,
            "dataset_name": None,
            "total_segments": t_segs,
            "total_word_count": t_wc,
            "coded_segments": coded,
            "import_order": import_order,
            # Flat counts stay populated even under grouping (#498): they are
            # the chart's fallback when no participants map to any group.
            "code_counts": cc,
            "groups": _shape_groups(conv_groups.get(conv_id)),
        })
        total_segs += t_segs
        total_wc += t_wc
        total_coded += coded
        total_coded_segments += coded
        conv_count += 1

    for d_id, (doc_name, import_order) in doc_map.items():
        if doc_ids_filter is not None and d_id not in doc_ids_filter:
            continue
        t_segs, t_wc = doc_totals.get(d_id, (0, 0))
        coded = doc_coded.get(d_id, 0)
        code_map = doc_code_counts.get(d_id, {})

        cc = {
            str(c["id"]): {"count": code_map.get(c["id"], (0, 0))[0], "word_count": code_map.get(c["id"], (0, 0))[1]}
            for c in codes_info
            if c["id"] in code_map
        }

        sources.append({
            "source_type": "document",
            "source_id": d_id,
            "source_label": doc_name,
            "dataset_id": None,
            "dataset_name": None,
            "total_segments": t_segs,
            "total_word_count": t_wc,
            "coded_segments": coded,
            "import_order": import_order,
            "code_counts": cc,
            # Row 46 — documents joined the participant spine. A document's
            # subject is per-DOCUMENT, so a linked one contributes to exactly
            # one group; an unlinked one has no participant and `.get` yields
            # None here, which is the pre-row-46 behaviour and stays correct.
            "groups": _shape_groups(doc_groups.get(d_id)),
        })
        total_segs += t_segs
        total_wc += t_wc
        total_coded += coded
        total_coded_segments += coded
        doc_count += 1

    for o_id, (obs_name, import_order) in obs_map.items():
        if obs_ids_filter is not None and o_id not in obs_ids_filter:
            continue
        # #1536 (D117): under a participant filter an observation is LEFT OUT, not listed with
        # zeros — it can reach no participant, so a row (and the summary's Obs. columns, which
        # `presentSourceKinds` derives from these sources) would print "0.0%" for every code,
        # a share of clips that were never counted. A conversation or document the filter
        # leaves empty stays listed: it could have reached them.
        if participant_ids:
            continue
        t_segs, t_wc = obs_totals.get(o_id, (0, 0))
        coded = obs_coded.get(o_id, 0)
        code_map = obs_code_counts.get(o_id, {})

        cc = {
            str(c["id"]): {"count": code_map.get(c["id"], (0, 0))[0], "word_count": code_map.get(c["id"], (0, 0))[1]}
            for c in codes_info
            if c["id"] in code_map
        }

        sources.append({
            "source_type": "observation",
            "source_id": o_id,
            "source_label": obs_name,
            "dataset_id": None,
            "dataset_name": None,
            "total_segments": t_segs,
            "total_word_count": t_wc,
            "coded_segments": coded,
            "import_order": import_order,
            "code_counts": cc,
            # Observations have no participant spine — no demographic grouping
            # (the document posture; _compute_source_groups untouched).
            "groups": None,
        })
        total_segs += t_segs
        total_wc += t_wc
        total_coded += coded
        total_coded_segments += coded
        obs_count += 1

    for col_id, meta in col_meta.items():
        if text_column_ids is not None and col_id not in text_column_ids:
            continue
        t_segs, t_wc = col_totals.get(col_id, (0, 0))
        coded = col_coded.get(col_id, 0)
        code_map = col_code_counts.get(col_id, {})

        label = meta.ds_name + " › " + (meta.column_name or meta.column_text[:60])
        cc = {
            str(c["id"]): {"count": code_map.get(c["id"], (0, 0))[0], "word_count": code_map.get(c["id"], (0, 0))[1]}
            for c in codes_info
            if c["id"] in code_map
        }

        sources.append({
            "source_type": "text_column",
            "source_id": col_id,
            "source_label": label,
            "dataset_id": meta.ds_id,
            "dataset_name": meta.ds_name,
            "total_segments": t_segs,
            "total_word_count": t_wc,
            "coded_segments": coded,
            "import_order": None,
            "code_counts": cc,
            "groups": _shape_groups(col_groups.get(col_id)),
        })
        total_segs += t_segs
        total_wc += t_wc
        total_coded += coded
        total_coded_texts += coded
        col_count += 1

    return {
        "codes": codes_info,
        "sources": sources,
        "totals": {
            "total_segments": total_segs,
            "total_word_count": total_wc,
            "coded_segments": total_coded,
            "total_sources": conv_count + doc_count + obs_count + col_count,
            "total_conversations": conv_count,
            "total_documents": doc_count,
            "total_observations": obs_count,
            "total_text_columns": col_count,
            # #749 — the summary table's remaining denominators. Every number it
            # renders now comes from this one response; it used to take its
            # per-kind columns from `get_code_frequencies`, which reads an
            # unselected kind as ALL of that kind, so a conversations-only
            # selection still counted every observation in the project.
            "coded_transcript_segments": total_coded_segments,
            "coded_texts": total_coded_texts,
            "total_participants": total_participants,
            "total_records": total_records,
            "unlinked_speaker_count": unlinked_speaker_count,
        },
        "group_by": group_by_subtype if group_by_column_id is None else None,
        "group_by_column_id": group_by_column_id,
        **_grouping_said(db, project_id, group_by_subtype, group_by_column_id),
    }


def _subtype_label(subtype: str) -> str:
    """A participant attribute as every menu names it: `years_teaching` is *Years Teaching*."""
    return subtype.replace("_", " ").title()


def _grouping_said(
    db: Session, project_id: int, subtype: str | None, column_id: int | None,
) -> dict:
    """What a grouped chart says it is grouped by, and whether a CODE decides who is in a group
    (#2169): a person whose material is not all marked fully coded is then in none, and the
    chart has to say that beside the count of what it leaves out."""
    from .code_variables import codes_behind   # it reaches the rating rollup, which imports this

    if column_id is not None:
        column = db.get(DatasetColumn, column_id)
        return {"group_by_name": column.column_name or column.column_text or "",
                "group_by_code": bool(codes_behind(db, project_id, [column]))}
    return {"group_by_name": _subtype_label(subtype) if subtype else None, "group_by_code": False}


# ── Source-Level Co-occurrence ────────────────────────────────────────────

def get_source_level_cooccurrence(
    db: Session,
    project_id: int,
    code_ids: list[int] | None = None,
    exclude_facilitator: bool = True,
    conversation_ids: list[int] | None = None,
    text_column_ids: list[int] | None = None,
    participant_ids: list[int] | None = None,
    source: str = "all",
    document_ids: list[int] | None = None,
    coder_ids: list[int] | None = None,
    layer_scope: str | None = None,
    observation_ids: list[int] | None = None,
) -> tuple[dict, int]:
    """Build binary co-occurrence at source level (conversation, document, or column).

    Each source contributes at most 1 to each code pair — and, since #1335 (D46),
    only where ONE coder applied both codes somewhere in the source; the diagonal
    still counts the sources carrying a code, by anyone. Each source kind is its
    own read, tallied by `_tally_cooccurrence` ordered by the source's id; the
    kinds' sources never coincide, so their tallies add.

    #1527: a kind sent as ``[]`` is not read (D84, `_none_of_this_kind`), and a
    question counts only its answers the project does not treat as no response (D85).
    """
    # Backward-compat: legacy callers may still pass "comments"
    if source == "comments":
        source = "text"

    cooccur: dict[tuple[int, int], int] = defaultdict(int)
    n_sources = 0

    def tally(query, source_id_column) -> None:
        nonlocal n_sources
        part, n = _tally_cooccurrence(
            query.order_by(source_id_column).yield_per(_COOCCURRENCE_FETCH_BATCH)
        )
        for k, v in part.items():
            cooccur[k] += v
        n_sources += n

    # Conversations
    if source in ("conversations", "all"):
        conv_q = (
            db.query(
                Segment.conversation_id,
                CodeApplication.user_id,
                CodeApplication.code_id,
            )
            .filter(CodeApplication.segment_id.isnot(None))
            .join(Segment, CodeApplication.segment_id == Segment.id)
            .join(Conversation, Segment.conversation_id == Conversation.id)
            .outerjoin(Speaker, Segment.speaker_id == Speaker.id)
            .filter(
                Conversation.project_id == project_id,
                Segment.merged_into_id == None,
                Segment.split_into_id == None,
            )
        )
        if exclude_facilitator:
            conv_q = conv_q.filter((Speaker.is_facilitator == 0) | (Speaker.id == None))
        if conversation_ids:
            conv_q = conv_q.filter(Segment.conversation_id.in_(conversation_ids))
        if participant_ids:
            conv_q = conv_q.filter(pf.participant_clause(pf.TURN, participant_ids))
        if code_ids:
            conv_q = conv_q.filter(CodeApplication.code_id.in_(code_ids))
        conv_q = _coder_filter(conv_q, coder_ids, layer_scope)
        if not _none_of_this_kind(conversation_ids):
            tally(conv_q, Segment.conversation_id)

        # Documents (segment-based, same source mode as conversations)
        doc_q = (
            db.query(
                Segment.document_id,
                CodeApplication.user_id,
                CodeApplication.code_id,
            )
            .filter(CodeApplication.segment_id.isnot(None))
            .join(Segment, CodeApplication.segment_id == Segment.id)
            .join(Document, Segment.document_id == Document.id)
            .filter(
                Document.project_id == project_id,
                Segment.merged_into_id == None,
                Segment.split_into_id == None,
            )
        )
        if document_ids:
            doc_q = doc_q.filter(Segment.document_id.in_(document_ids))
        doc_q = pf.narrow_to_participants(doc_q, pf.DOCUMENT, participant_ids)  # #1536 D116
        if code_ids:
            doc_q = doc_q.filter(CodeApplication.code_id.in_(code_ids))
        doc_q = _coder_filter(doc_q, coder_ids, layer_scope)
        if not _none_of_this_kind(document_ids):
            tally(doc_q, Segment.document_id)

        # Observations (clip-based; the source unit is the OBSERVATION)
        obs_q = (
            db.query(
                Segment.observation_id,
                CodeApplication.user_id,
                CodeApplication.code_id,
            )
            .filter(CodeApplication.segment_id.isnot(None))
            .join(Segment, CodeApplication.segment_id == Segment.id)
            .join(Observation, Segment.observation_id == Observation.id)
            .filter(
                Observation.project_id == project_id,
                Segment.merged_into_id == None,
                Segment.split_into_id == None,
            )
        )
        if observation_ids:
            obs_q = obs_q.filter(Segment.observation_id.in_(observation_ids))
        obs_q = pf.narrow_to_participants(obs_q, pf.CLIP, participant_ids)  # #1536 D117
        if code_ids:
            obs_q = obs_q.filter(CodeApplication.code_id.in_(code_ids))
        obs_q = _coder_filter(obs_q, coder_ids, layer_scope)
        if not _none_of_this_kind(observation_ids):
            tally(obs_q, Segment.observation_id)

    # Text columns
    if source in ("text", "all"):
        col_q = (
            db.query(
                DatasetValue.column_id,
                CodeApplication.user_id,
                CodeApplication.code_id,
            )
            .filter(CodeApplication.dataset_value_id.isnot(None))
            .join(DatasetValue, CodeApplication.dataset_value_id == DatasetValue.id)
            .join(DatasetColumn, DatasetValue.column_id == DatasetColumn.id)
            .join(Dataset, DatasetColumn.dataset_id == Dataset.id)
            .filter(
                Dataset.project_id == project_id,
                DatasetColumn.column_type.in_([ColumnType.OPEN_TEXT]),
                substantive_text_clause(treat_as_empty_for_project(db, project_id)),
            )
        )
        if text_column_ids:
            col_q = col_q.filter(DatasetValue.column_id.in_(text_column_ids))
        if participant_ids:
            col_q = col_q.join(DatasetRow, DatasetValue.row_id == DatasetRow.id)
            col_q = col_q.filter(pf.participant_clause(pf.ANSWER, participant_ids))
        if code_ids:
            col_q = col_q.filter(CodeApplication.code_id.in_(code_ids))
        col_q = _coder_filter(col_q, coder_ids, layer_scope)
        if not _none_of_this_kind(text_column_ids):
            tally(col_q, DatasetValue.column_id)

    return cooccur, n_sources


# ── Demographic Comparison ────────────────────────────────────────────────

@dataclass
class ParticipantGather:
    """Every passage in scope and the codes on it, folded per PERSON (#1548 (a)).

    The code-by-group comparison's steps 1 and 2, extracted so the joint display's
    code strand (D167/D168) reads the same people, the same passages and the same
    codes — two gathers would be two answers to "who used this code" (#733).
    ``person_codes`` rows are (participant id | None, code id, distinct passages).

    ``coded_people`` (#1626, D243) is everyone with at least one passage in scope that
    carries a coding under the request's coder AND layer scope — J-A's "coded" (a
    NON-universal code, a visible passage), over EVERY code, never narrowed by the code
    selection: a person coded only with other codes is coded. A person with material and
    NO coding counts as "not applied" for every code, which is true only once their material
    has been coded, so both consumers SAY how many there are per group. It follows the
    coder scope on purpose: a blind coder's shares are over the people she has coded, and
    a count over every coder would tell her how far her colleagues have got (#964).
    """

    sources: dict[str, set[int]]
    person_passages: dict[int, int]
    person_words: dict[int, int]
    unassigned: int
    person_codes: list[tuple[int | None, int, int]]
    coded_people: set[int]


def passage_arms(
    db: Session,
    project_id: int,
    *,
    conversation_ids: list[int] | None,
    document_ids: list[int] | None,
    text_column_ids: list[int] | None,
    exclude_facilitator: bool,
) -> list[tuple]:
    """How each source kind reaches a person, and which of its passages count: the ONE scope
    behind every "who has this code" (#1548 (a)).

    Two readers: `gather_participant_codes`, over everybody, and `participant_codes.person_codes`,
    one person in SQL (row 63). Two copies of these scopes would be two answers to one question.
    A source list reads as the gather's: ``None`` = every one, ``[]`` = none.
    """
    # #1548 (b): both scopes reach a segment through its PARENT, so the visibility test
    # is `from_parent=True` (#1463 D62): with the default form SQLite started every arm
    # at `ix_segments_merged_into_id` — every visible segment on the INSTALL — and
    # probed each for the parent (0.4 s per document arm on a 1.2M-turn install with
    # no documents at all; ~0 ms this way).
    def _scope_conv(q):
        q = (q.join(Conversation, Segment.conversation_id == Conversation.id)
              .outerjoin(Speaker, Segment.speaker_id == Speaker.id)
              .filter(Conversation.project_id == project_id,
                      *visible_segment_filter(from_parent=True)))
        if exclude_facilitator:
            q = q.filter((Speaker.is_facilitator == 0) | (Speaker.id == None))
        if conversation_ids is not None:
            q = q.filter(Segment.conversation_id.in_(conversation_ids))
        return q

    def _scope_doc(q):
        q = (q.join(Document, Segment.document_id == Document.id)
              .filter(Document.project_id == project_id,
                      *visible_segment_filter(from_parent=True)))
        if document_ids is not None:
            q = q.filter(Segment.document_id.in_(document_ids))
        return q

    tae = treat_as_empty_for_project(db, project_id)

    def _scope_text(q):
        q = (q.join(DatasetColumn, DatasetValue.column_id == DatasetColumn.id)
              .join(Dataset, DatasetColumn.dataset_id == Dataset.id)
              .join(DatasetRow, DatasetValue.row_id == DatasetRow.id)
              .filter(Dataset.project_id == project_id,
                      DatasetColumn.column_type == ColumnType.OPEN_TEXT,
                      substantive_text_clause(tae)))
        if text_column_ids is not None:
            q = q.filter(DatasetValue.column_id.in_(text_column_ids))
        return q

    # Each arm: (its kind, the person column, the source column, the passage's id and
    # word-count columns, the coding column that names the passage, the passage table,
    # its scope, and whether SQL counts per person and source). A passage has ONE
    # person, so counting per person loses nothing the per-passage fold had. Turns and
    # document passages are counted in SQL (many per person and source: 600,300 turns
    # → 900 rows on D12); answers are read one row each, because a person has one per
    # column and a GROUP BY there only adds a sort (D12: 1.8 s plain, 2.6–4.8 s grouped).
    arms = []
    if conversation_ids is None or conversation_ids:
        arms.append(("conv", Speaker.participant_id, Segment.conversation_id, Segment.id,
                     Segment.word_count, CodeApplication.segment_id, Segment, _scope_conv, True))
    if document_ids is None or document_ids:
        arms.append(("doc", Document.participant_id, Segment.document_id, Segment.id,
                     Segment.word_count, CodeApplication.segment_id, Segment, _scope_doc, True))
    if text_column_ids is None or text_column_ids:
        arms.append(("col", DatasetRow.participant_id, DatasetValue.column_id, DatasetValue.id,
                     DatasetValue.word_count, CodeApplication.dataset_value_id, DatasetValue,
                     _scope_text, False))
    return arms


def gather_participant_codes(
    db: Session,
    project_id: int,
    *,
    conversation_ids: list[int] | None,
    document_ids: list[int] | None,
    text_column_ids: list[int] | None,
    exclude_facilitator: bool,
    participant_ids: list[int] | None,
    code_ids: list[int] | None,
    coder_ids: list[int] | None,
    layer_scope: str | None,
) -> ParticipantGather:
    """Steps 1–2 of ``get_demographic_comparison`` — see its docstring for the rules.

    Per source kind, ``None`` = every source of that kind and a list = exactly those
    (``[]`` = none, #1297). Every keyword is REQUIRED, so a second caller decides each
    scope rather than inheriting the comparison's.
    """
    # ── 1. Every passage in scope, folded per PERSON (None = nobody) as it is read ──
    # Rows of (participant id | None, source id, passages, words) — one per person and
    # source, never one per passage (#1548 (a): the per-passage dicts and their second
    # pass cost seconds on 1.5M passages). Filtered by the SOURCE selection and the
    # project; never by a participant-id list built from the data (SQLite's
    # 250,000-parameter ceiling, `sql-id-sets.md`).
    sources: dict[str, set[int]] = {"conv": set(), "doc": set(), "col": set()}
    wanted = set(participant_ids) if participant_ids else None
    person_passages: dict[int, int] = defaultdict(int)
    person_words: dict[int, int] = defaultdict(int)
    unassigned = 0
    arms = passage_arms(
        db, project_id, conversation_ids=conversation_ids, document_ids=document_ids,
        text_column_ids=text_column_ids, exclude_facilitator=exclude_facilitator)

    for kind, person, source, unit_id, word_count, _target, table, scope, grouped in arms:
        if grouped:
            rows = (scope(db.query(person, source, func.count(unit_id), func.sum(word_count))
                          .select_from(table))
                    .group_by(person, source).all())
        else:
            rows = ((pid, src, 1, wc) for pid, src, wc in
                    scope(db.query(person, source, word_count).select_from(table)).all())
        for pid, src, n, wc in rows:
            sources[kind].add(src)
            # A participant filter makes "unassigned" moot (source frequencies' rule).
            if wanted is not None and pid not in wanted:
                continue
            if pid is None:
                unassigned += n
                continue
            person_passages[pid] += n
            person_words[pid] += int(wc or 0)

    # ── 2. Which codes each PERSON's passages carry (coder + layer scope) ──
    # Rows of (participant id | None, code id, distinct passages carrying it) — per
    # person, never per passage (#1548 (a): 54,000 rows where the per-passage read
    # returned 1,800,900 on D12, 4.2 s against 9.9 s).
    def _code_scope(q):
        if code_ids:
            q = q.filter(CodeApplication.code_id.in_(code_ids))
        return _coder_filter(q, coder_ids, layer_scope)  # + J2-B consensus exclusion

    person_codes: list[tuple[int | None, int, int]] = []
    for _kind, person, _source, _uid, _wc, target, table, scope, _grouped in arms:
        q = (db.query(person, CodeApplication.code_id, func.count(func.distinct(target)))
             .select_from(CodeApplication)
             .join(table, target == table.id))
        person_codes.extend(_code_scope(scope(q)).group_by(person, CodeApplication.code_id).all())

    # ── 3. Who has ANY coding in scope (#1626, D243) — see the dataclass ──
    # With no code selected, `person_codes` already holds every code, so the answer is
    # free; a selection (and every joint display) narrowed it, so ask once per arm, under
    # the same coder + layer scope and the same passage scope, over every code.
    universal_ids = {cid for (cid,) in db.query(Code.id).filter(
        Code.project_id == project_id, Code.is_universal == True)}  # noqa: E712
    coded_people: set[int] = set()
    if not code_ids:
        coded_people = {pid for pid, cid, _n in person_codes
                        if pid is not None and cid not in universal_ids}
    else:
        for _kind, person, _source, _uid, _wc, target, table, scope, _grouped in arms:
            q = (db.query(person)
                 .select_from(CodeApplication)
                 .join(table, target == table.id)
                 .distinct())
            if universal_ids:
                q = q.filter(CodeApplication.code_id.notin_(universal_ids))
            coded_people.update(pid for (pid,) in _coder_filter(scope(q), coder_ids, layer_scope)
                                if pid is not None)

    return ParticipantGather(sources, person_passages, person_words, unassigned, person_codes,
                             coded_people)


def get_demographic_comparison(
    db: Session,
    project_id: int,
    group_by_subtype: str | None = None,
    code_ids: list[int] | None = None,
    conversation_ids: list[int] | None = None,
    text_column_ids: list[int] | None = None,
    exclude_facilitator: bool = True,
    participant_ids: list[int] | None = None,
    coder_ids: list[int] | None = None,
    layer_scope: str | None = None,
    document_ids: list[int] | None = None,
    observation_ids: list[int] | None = None,
    unit: str = cmp_basis.DEFAULT_COMPARISON_UNIT,
    correction: str = DEFAULT_CORRECTION,
    group_by_column_id: int | None = None,
    *,
    blind_scope=None,
) -> dict:
    """Compare, per code, how many PARTICIPANTS in each group used it (#1323).

    **The groups (D166).** By ``group_by_subtype`` (a demographic subtype NAME, or
    ``role``, matched across every dataset — what saved materials carry) or by
    ``group_by_column_id`` (ONE categorical column of any participant-linked dataset,
    `grouping_column` deciding which). Exactly one.

    **The unit.** A participant counts once: they "used" a code when at least one of
    their passages in the material compared carries it. The denominator is the
    group's participants WITH material in scope (≥1 passage) — a participant
    surveyed but silent here is not a "did not use" (#1421's four doors). Passage
    counts ride every cell as a DESCRIPTION; passages from one person are not
    independent, so they are never tested (``comparison_basis.TESTED_UNITS``).

    **The material (#1297 / #1298).** Each source kind reaches a person its own way:
    a conversation turn through its speaker's participant link (facilitator turns
    out by default); a document segment through ``Document.participant_id``; an
    open-text answer through its row's ``DatasetRow.participant_id``, counted only
    when substantive (`treat_as_empty`, #519). Observations have no participant link
    and are never counted — the ``scope`` block says how many were left out. A
    passage with no person (an unlinked speaker, a document with no subject, an
    answer row with no participant) is counted in ``scope.unassigned_passages`` and
    in no group. Per kind, ``None`` = every source of that kind, a list = exactly
    those (``[]`` = none) — the client sends lists whenever ANY source is selected.

    **The test.** Per code, over the groups that HAVE participants with material
    (an empty group stays a column, marked, and leaves the test — #591's rule):
    Fisher's exact test for two, Freeman–Halton for three or more. The p-values are
    corrected together (``correction``, discrete Holm by default —
    `services/multiplicity.py`); stars and ``significant`` read the ADJUSTED p.

    🔴 **The family is every active code that could be tested (#1607, D414), and
    ``code_ids`` only chooses the rows.** Corrected over the ticked codes alone, ticking
    just the best-looking of 28 codes starred it in 36% of simulated studies with no
    difference anywhere, against 5% now (2026-12-16). So nothing below may read
    ``code_ids`` before the correction is done.

    **A code that forms the groups is not compared (D411)** — nor its synonyms, nor when
    the grouping was made from its variable (`code_variables.codes_behind`). It has no row
    and no test, and the basis names it (``grouping_codes``).
    """
    if unit not in cmp_basis.COMPARISON_UNITS:
        raise ValueError(f"unknown comparison unit: {unit!r}")
    # Checked up front, not only where the p-values are adjusted: the early return
    # below states the correction too, and must never state one nobody can apply.
    if correction not in CORRECTIONS:
        raise ValueError(f"unknown multiplicity correction: {correction!r}")

    part_group = _build_participant_group_map(
        db, project_id, group_by_subtype, column_id=group_by_column_id,
        blind_scope=blind_scope)  # #1615
    # Filter to requested participants
    if participant_ids:
        wanted = set(participant_ids)
        part_group = {pid: g for pid, g in part_group.items() if pid in wanted}

    # #496 / AC-4: numeric-aware label ordering — a plain sorted() put "10"
    # before "8" (the #406 class) in the comparison columns.
    groups = order_value_labels(set(part_group.values()))

    # ── 1–2. Every passage in scope and the codes on it, folded per PERSON ──
    gathered = gather_participant_codes(
        db, project_id,
        conversation_ids=conversation_ids, document_ids=document_ids,
        text_column_ids=text_column_ids, exclude_facilitator=exclude_facilitator,
        participant_ids=participant_ids,
        code_ids=None,  # #1607: every code is tested, whatever is ticked
        coder_ids=coder_ids, layer_scope=layer_scope,
    )
    sources = gathered.sources
    person_passages = gathered.person_passages
    person_words = gathered.person_words
    unassigned = gathered.unassigned
    person_codes = gathered.person_codes

    # ── 3. Fold people into groups: the denominators in both units ──
    without_group = {p for p in person_passages if p not in part_group}
    group_people: dict[str, set[int]] = {g: set() for g in groups}
    group_passages: dict[str, int] = defaultdict(int)
    group_words: dict[str, int] = defaultdict(int)
    code_people: dict[str, dict[int, set[int]]] = {g: defaultdict(set) for g in groups}
    code_passages: dict[str, dict[int, int]] = {g: defaultdict(int) for g in groups}
    for pid, n in person_passages.items():
        g = part_group.get(pid)
        if g is None:
            continue
        group_people[g].add(pid)
        group_passages[g] += n
        group_words[g] += person_words[pid]
    for pid, cid, n in person_codes:
        # `part_group` already holds only the filtered people (top of the function).
        g = part_group.get(pid) if pid is not None else None
        if g is None:
            continue
        code_people[g][cid].add(pid)
        code_passages[g][cid] += n

    def _n(g: str) -> int:
        return len(group_people[g]) if unit == cmp_basis.COMPARISON_UNIT_PARTICIPANT else group_passages[g]

    def _count(g: str, cid: int) -> int:
        if unit == cmp_basis.COMPARISON_UNIT_PARTICIPANT:
            return len(code_people[g].get(cid, ()))
        return code_passages[g].get(cid, 0)

    tested_groups = [g for g in groups if _n(g) > 0]
    if unit not in cmp_basis.TESTED_UNITS:
        test_omitted = cmp_basis.TEST_OMITTED_PASSAGE_UNIT
    elif len(tested_groups) < 2:
        test_omitted = cmp_basis.TEST_OMITTED_INSUFFICIENT_GROUPS
    else:
        test_omitted = None
    # Observations have no participant link: the selected ones (every one when the
    # selection is the whole project) are LEFT OUT, and the result says how many.
    if observation_ids is None:
        n_obs_left_out = db.query(func.count(Observation.id)).filter(
            Observation.project_id == project_id).scalar() or 0
    else:
        n_obs_left_out = len(set(observation_ids))
    scope = {
        "conversations": len(sources["conv"]),
        "documents": len(sources["doc"]),
        "text_columns": len(sources["col"]),
        "observations_left_out": int(n_obs_left_out),
        "unassigned_passages": unassigned,
        "participants_without_group": len(without_group),
        # #1626 (D244): whose coding `group_totals[g].without_coding` is about.
        "no_coding_scope": cmp_basis.no_coding_scope(coder_ids, layer_scope),
    }
    # #1626 (D243): the group's participants with material and NO coding in scope. They
    # count as "not applied" for every code — true only once their material has been coded —
    # so the result SAYS how many there are; the denominator and the test stay D5's.
    coded_people = gathered.coded_people
    group_totals = {
        g: {"n": _n(g), "participants": len(group_people[g]),
            "total_segments": group_passages[g], "total_word_count": group_words[g],
            "without_coding": len(group_people[g] - coded_people)}
        for g in groups
    }
    if len(groups) < 2:
        return {
            "groups": groups, "group_totals": group_totals, "codes": [],
            "basis": _comparison_basis(unit, correction, 0, tested_groups,
                                       test_omitted or cmp_basis.TEST_OMITTED_INSUFFICIENT_GROUPS),
            "scope": scope,
        }

    # Load codes
    code_query = (
        db.query(Code)
        .outerjoin(CodeCategory, Code.category_id == CodeCategory.id)
        .options(contains_eager(Code.category))
        .filter(Code.project_id == project_id, Code.is_active == True)
        .order_by(Code.is_universal.desc(), Code.numeric_id)
    )
    all_codes = code_query.all()
    # #1607 (D411): a code compared with itself is 100% against 0%.
    grouping_columns = comparison_grouping_columns(
        db, project_id, group_by_subtype, group_by_column_id)
    behind = codes_behind(db, project_id, grouping_columns)

    # Build every code's entry, ticked or not; the tests are corrected TOGETHER below.
    entries = []
    for code in all_codes:
        if code.id in behind:
            continue
        by_group = {}
        for g in groups:
            count = _count(g, code.id)
            n = _n(g)
            # #1421: a group with no material in the sources compared has no share
            # — None WITH a reason, never 0.0. ⚠️ Keyed on the group's n, never on
            # the count: a group WITH material that never used the code is a real 0.
            by_group[g] = {
                "count": count,
                "proportion": round(count / n, 4) if n > 0 else None,
                "undefined_reason": None if n > 0 else NO_SEGMENTS,
                # Always the PASSAGE count — a description beside the tested number.
                "passages": code_passages[g].get(code.id, 0),
            }

        delta = None
        delta_ci = None
        if len(groups) == 2:
            p1, p2 = (by_group[g]["proportion"] for g in groups)
            # #1421: a difference needs both shares.
            delta = round(p1 - p2, 4) if p1 is not None and p2 is not None else None
            # D3: Δ's interval (Newcombe, UNADJUSTED) — only over a TESTED unit:
            # passages from one person are not independent, so an interval over
            # them would claim a precision the data do not have.
            if delta is not None and unit in cmp_basis.TESTED_UNITS:
                g1, g2 = groups
                delta_ci = cmp_basis.delta_interval(
                    by_group[g1]["count"], _n(g1), by_group[g2]["count"], _n(g2))

        test_result = None
        omitted = test_omitted
        if omitted is None and code.is_universal and not cmp_basis.UNIVERSAL_CODES_TESTED:
            omitted = cmp_basis.TEST_OMITTED_UNIVERSAL
        if omitted is None:
            test_result = cmp_basis.presence_test(
                [by_group[g]["count"] for g in tested_groups], [_n(g) for g in tested_groups])
            if test_result is None:
                omitted = cmp_basis.TEST_OMITTED_NO_VARIANCE

        entries.append({
            "code_id": code.id,
            "code_name": code.name,
            "category_name": code.category.name if code.category else None,
            "by_group": by_group,
            "delta_proportion": delta,
            "delta_ci": delta_ci,
            "test": test_result,
            "test_omitted_reason": omitted,
        })

    # 🔴 The family is every code TESTED, ticked or not (#1607) — a code with no test (no
    # variance, a universal code) cannot be rejected and must not widen it.
    family = [e for e in entries if e["test"] is not None]
    supports = [e["test"].pop("support") for e in family]
    mins = [e["test"]["min_attainable_p"] for e in family]
    adjusted = adjust_p_values([e["test"]["p_value"] for e in family], correction, supports)
    # The marker: the best adjusted p each code could EVER get with these margins.
    # From the margins alone — not a selection on the result.
    best = best_case_adjusted(mins, correction, supports)
    for e, p_adj, b in zip(family, adjusted, best):
        t = e["test"]
        t["p_value"] = finite_or_none(t["p_value"], 6)
        t["p_adjusted"] = finite_or_none(p_adj, 6)
        t["significant"] = bool(p_adj < cmp_basis.COMPARISON_ALPHA)
        t["min_attainable_p"] = finite_or_none(t["min_attainable_p"], 6)
        t["can_reach_significance"] = None if b is None else bool(b < cmp_basis.COMPARISON_ALPHA)
    n_reachable = sum(1 for e in family if e["test"]["can_reach_significance"])

    # Sort: by |Δ| desc for 2 groups, by adjusted p asc for 3+ (untested last)
    if len(groups) == 2:
        entries.sort(key=lambda e: abs(e["delta_proportion"] or 0), reverse=True)
    else:
        entries.sort(key=lambda e: (e["test"] is None, e["test"]["p_adjusted"] if e["test"] else 1.0))

    # Only now, with every p corrected, do the ticks choose the rows (#1607, D414).
    if code_ids:
        ticked = set(code_ids)
        entries = [e for e in entries if e["code_id"] in ticked]

    return {
        "groups": groups,
        "group_totals": group_totals,
        "codes": entries,
        "basis": _comparison_basis(
            unit, correction, len(family), tested_groups, test_omitted,
            n_reachable, tarone_family_size(mins, cmp_basis.COMPARISON_ALPHA),
            family_shown=sum(1 for e in entries if e["test"] is not None),
            grouping_codes=[c.name for c in all_codes if c.id in behind]),
        "scope": scope,
    }


def _comparison_basis(unit: str, correction: str, family_size: int,
                      tested_groups: list[str], test_omitted: str | None,
                      family_reachable: int = 0, tarone_family: int = 0,
                      family_shown: int = 0, grouping_codes: list[str] | None = None) -> dict:
    """The comparison's stated basis — every field present on every response."""
    return {
        "unit": unit,
        "correction": correction,
        "family_size": family_size,
        # How many of the family have a row here, and the codes left out because their
        # coding forms the groups (#1607).
        "family_shown": family_shown,
        "grouping_codes": grouping_codes or [],
        # How many of the family could reach significance with these group sizes
        # under THIS correction, and Tarone's effective family — both from margins.
        "family_reachable": family_reachable,
        "tarone_family_size": tarone_family,
        "alpha": cmp_basis.COMPARISON_ALPHA,
        "tested_groups": list(tested_groups) if test_omitted is None else [],
        "test_omitted_reason": test_omitted,
    }


# ── Saturation ────────────────────────────────────────────────────────────

def get_saturation_data(
    db: Session,
    project_id: int,
    exclude_facilitator: bool = True,
    category_level: bool = False,
    conversation_ids: list[int] | None = None,
    document_ids: list[int] | None = None,
    coder_ids: list[int] | None = None,
    layer_scope: str | None = None,
    observation_ids: list[int] | None = None,
) -> dict:
    """Compute code saturation curve across conversations, documents, and
    observations in chronological (``created_at``) order — each source is one
    x-axis step, so a coded clip is invisible on the curve until its
    observation joins the interleave.

    #1544: each source list reads as the comparison's does (#1297, #1527 D84):
    ``None`` (absent) is every source of that kind, ``[]`` is NONE of it
    (`_none_of_this_kind`). The page sends ``[]`` for a kind only when something
    of another kind is selected, so one selected interview is a one-source curve
    — before #1544 it walked every document and clip in the project."""

    # Get conversations in chronological order
    conversations = (
        db.query(Conversation.id, Conversation.name, Conversation.created_at)
        .filter(Conversation.project_id == project_id)
        .order_by(Conversation.created_at.asc(), Conversation.id.asc())
        .all()
    )

    # Get documents in chronological order
    documents = (
        db.query(Document.id, Document.name, Document.created_at)
        .filter(Document.project_id == project_id)
        .order_by(Document.created_at.asc(), Document.id.asc())
        .all()
    )

    # Get observations in chronological order
    observations = (
        db.query(Observation.id, Observation.name, Observation.created_at)
        .filter(Observation.project_id == project_id)
        .order_by(Observation.created_at.asc(), Observation.id.asc())
        .all()
    )

    # Get all (conversation_id, code_id) pairs
    conv_q = (
        db.query(Segment.conversation_id, CodeApplication.code_id)
        .filter(CodeApplication.segment_id.isnot(None))
        .join(Segment, CodeApplication.segment_id == Segment.id)
        .join(Conversation, Segment.conversation_id == Conversation.id)
        .outerjoin(Speaker, Segment.speaker_id == Speaker.id)
        .filter(
            Conversation.project_id == project_id,
            Segment.merged_into_id == None,
            Segment.split_into_id == None,
        )
    )
    if exclude_facilitator:
        conv_q = conv_q.filter((Speaker.is_facilitator == 0) | (Speaker.id == None))
    if conversation_ids:
        conv_q = conv_q.filter(Segment.conversation_id.in_(conversation_ids))
    conv_q = _coder_filter(conv_q, coder_ids, layer_scope)
    # #1544: a kind sent as `[]` is not read at all (the interleave below skips it too).
    conv_code_pairs = [] if _none_of_this_kind(conversation_ids) else conv_q.all()

    # Get all (document_id, code_id) pairs
    doc_q = (
        db.query(Segment.document_id, CodeApplication.code_id)
        .filter(CodeApplication.segment_id.isnot(None))
        .join(Segment, CodeApplication.segment_id == Segment.id)
        .join(Document, Segment.document_id == Document.id)
        .filter(
            Document.project_id == project_id,
            Segment.merged_into_id == None,
            Segment.split_into_id == None,
        )
    )
    if document_ids:
        doc_q = doc_q.filter(Segment.document_id.in_(document_ids))
    doc_q = _coder_filter(doc_q, coder_ids, layer_scope)
    doc_code_pairs = [] if _none_of_this_kind(document_ids) else doc_q.all()

    # Get all (observation_id, code_id) pairs
    obs_q = (
        db.query(Segment.observation_id, CodeApplication.code_id)
        .filter(CodeApplication.segment_id.isnot(None))
        .join(Segment, CodeApplication.segment_id == Segment.id)
        .join(Observation, Segment.observation_id == Observation.id)
        .filter(
            Observation.project_id == project_id,
            Segment.merged_into_id == None,
            Segment.split_into_id == None,
        )
    )
    if observation_ids:
        obs_q = obs_q.filter(Segment.observation_id.in_(observation_ids))
    obs_q = _coder_filter(obs_q, coder_ids, layer_scope)
    obs_code_pairs = [] if _none_of_this_kind(observation_ids) else obs_q.all()

    # Build source → set of code_ids (or category_ids)
    source_items: dict[str, set] = defaultdict(set)

    if category_level:
        code_cats = dict(
            db.query(Code.id, Code.category_id)
            .filter(Code.project_id == project_id)
            .all()
        )
        cat_names = dict(
            db.query(CodeCategory.id, CodeCategory.name)
            .filter(CodeCategory.project_id == project_id)
            .all()
        )
        cat_names[-1] = "Uncategorized"

        for conv_id, code_id in conv_code_pairs:
            cat_id = code_cats.get(code_id) or -1
            source_items[f"conv_{conv_id}"].add(cat_id)
        for doc_id, code_id in doc_code_pairs:
            cat_id = code_cats.get(code_id) or -1
            source_items[f"doc_{doc_id}"].add(cat_id)
        for obs_id, code_id in obs_code_pairs:
            cat_id = code_cats.get(code_id) or -1
            source_items[f"obs_{obs_id}"].add(cat_id)

        item_names = cat_names
    else:
        # #508: no is_active filter — the pair queries above (correctly) count
        # inactive codes' applications, so the name map must cover them too or
        # the tooltip falls to the "Unknown (id)" placeholder.
        code_names = dict(
            db.query(Code.id, Code.name)
            .filter(Code.project_id == project_id)
            .all()
        )
        for conv_id, code_id in conv_code_pairs:
            source_items[f"conv_{conv_id}"].add(code_id)
        for doc_id, code_id in doc_code_pairs:
            source_items[f"doc_{doc_id}"].add(code_id)
        for obs_id, code_id in obs_code_pairs:
            source_items[f"obs_{obs_id}"].add(code_id)
        item_names = code_names

    # Interleave conversations, documents, and observations chronologically
    # #1544: `is not None`, never truthiness — `[]` keeps NO source of its kind, where
    # the truthy test read it as every one.
    def _kept(ids: list[int] | None, source_id: int) -> bool:
        return ids is None or source_id in ids

    all_sources = []
    for c in conversations:
        if not _kept(conversation_ids, c.id):
            continue
        all_sources.append(("conversation", c.id, c.name, c.created_at))
    for d in documents:
        if not _kept(document_ids, d.id):
            continue
        all_sources.append(("document", d.id, d.name, d.created_at))
    for o in observations:
        if not _kept(observation_ids, o.id):
            continue
        all_sources.append(("observation", o.id, o.name, o.created_at))
    all_sources.sort(key=lambda x: (x[3], x[0], x[1]))

    # Build cumulative saturation curve. The key MAP (not a two-way ternary):
    # the old `conv if … else doc` shape would silently bucket a third source
    # kind as doc_{id} — the §8i "source-key ternary" trap.
    _KEY_PREFIX = {"conversation": "conv", "document": "doc", "observation": "obs"}
    seen: set = set()
    points = []
    for idx, (stype, sid, sname, _) in enumerate(all_sources):
        key = f"{_KEY_PREFIX[stype]}_{sid}"
        items = source_items.get(key, set())
        new_items = items - seen
        seen.update(new_items)
        new_names = [item_names.get(item_id, f"Unknown ({item_id})") for item_id in sorted(new_items)]

        points.append({
            "source_index": idx,
            "source_label": sname,
            "source_type": stype,
            "cumulative_unique_codes": len(seen),
            "new_codes_this_source": len(new_items),
            "new_code_names": new_names,
        })

    return {
        "points": points,
        "total_unique_codes": len(seen),
        "total_sources": len(all_sources),
        "category_level": category_level,
        # #708(i): the curve's x-axis is an ORDERING, and a saturation curve is
        # entirely order-dependent — a plateau after the twelfth source may be
        # a property of the sequence, not of the data. The docstring disclosed
        # this honestly and the CHART did not, and the chart is what goes in the
        # report.
        #
        # The server names the ordering rather than the client assuming it (the
        # `ci_method` / `aggregation_basis` / `split_basis` pattern). `created_at`
        # is when each source was IMPORTED into the project, which is not when
        # fieldwork happened — only `Conversation` records a fieldwork date at
        # all, and documents and observations have no equivalent, so an
        # ordering CHOICE is a schema change rather than a display option and
        # deliberately not attempted here.
        "ordering": SATURATION_ORDERING_IMPORT_DATE,
    }


# ── Comment Columns with Coding ──────────────────────────────────────────

def get_text_columns_with_coding(
    db: Session,
    project_id: int,
) -> list[dict]:
    """Get open-ended columns with their coded value counts (including 0)."""

    # Subquery: count distinct CODED VALUES per column. Track J · J2: distinct
    # dataset values (not application rows — two coders on one value are two
    # rows), excluding the consensus layer (J2-B) AND universal-only values
    # (#492 / invariant J-A — a lone "Unclear" must not make a value "coded";
    # this badge previously disagreed with the coding-progress gauge).
    # #1029: and a MACHINE coder's labels — the human arm of `layer_scope_filter`,
    # the analysis page's own default layer. `non_consensus_filter()` kept the
    # model, so the Sources list read "480 coded" beside a coding gauge at 0.
    coded_sub = (
        db.query(
            DatasetValue.column_id,
            func.count(func.distinct(CodeApplication.dataset_value_id)).label("coded_count"),
        )
        .join(CodeApplication, CodeApplication.dataset_value_id == DatasetValue.id)
        .join(Code, Code.id == CodeApplication.code_id)
        .filter(Code.is_universal == False, layer_scope_filter())
        .group_by(DatasetValue.column_id)
        .subquery()
    )

    results = (
        db.query(
            DatasetColumn.id.label("column_id"),
            DatasetColumn.column_name,
            DatasetColumn.column_text,
            Dataset.id.label("dataset_id"),
            Dataset.name.label("dataset_name"),
            func.coalesce(coded_sub.c.coded_count, 0).label("coded_count"),
        )
        .join(Dataset, DatasetColumn.dataset_id == Dataset.id)
        .outerjoin(coded_sub, coded_sub.c.column_id == DatasetColumn.id)
        .filter(
            Dataset.project_id == project_id,
            DatasetColumn.column_type.in_([ColumnType.OPEN_TEXT]),
        )
        .order_by(Dataset.name, DatasetColumn.display_order)
        .all()
    )

    return [
        {
            "column_id": r.column_id,
            "column_name": r.column_name,
            "column_text": r.column_text,
            "dataset_id": r.dataset_id,
            "dataset_name": r.dataset_name,
            "coded_count": r.coded_count,
        }
        for r in results
    ]
