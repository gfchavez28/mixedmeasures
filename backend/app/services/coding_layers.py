"""Single policy point for scoping code-application aggregates to a coder layer.

Track J · J2 (invariant J2-B/J2-C). Per-coder layers (J2-1) plus a derived
"consensus" layer (J2-3) mean every all-coder aggregate must decide which
``CodeApplication`` rows to count. This module is the ONE place that decision
lives — the J2-B analog of #406's single-sourced label ordering. Route every
count / frequency / usage-count surface through here; never hand-roll an
``origin == ...`` filter at a call site.

**The consensus inflation seam (J2-B — the highest-risk J2 invariant).**
Consensus applications are real ``CodeApplication`` rows (``origin='consensus'``,
owned by the dedicated consensus coder) auto-generated from the human layers
wherever coders agree. The instant such rows exist, any all-coder aggregate that
does NOT exclude them DOUBLE-counts (a segment coded by two humans AND by the
derived consensus shows three times). So every human-layer aggregate excludes
``origin='consensus'`` by DEFAULT; consensus is counted only when it is the
explicitly-selected layer.

This guard is a **no-op until J2-3** creates the first consensus row (``origin``
is ``NOT NULL DEFAULT 'human'``, so every existing application is non-consensus),
but it must be in place across the count surfaces BEFORE consensus can exist —
landing it after would mean every surface silently inflates in the gap.

``non_consensus_filter()`` returns a clause, mirroring ``visible_segment_filter()``
so it splats into an existing ``.filter(...)``; it keeps every real coder layer
(human AND machine) and drops only the derived consensus layer.

**The machine layer (#989).** A MACHINE coder (``coder_type='ai'``) holds labels a
model produced elsewhere and a researcher loaded in. It is a THIRD layer: excluded
from the human default exactly as consensus is, selectable on its own, and never
part of a reliability aggregate (that exclusion lives at the voter/roster queries —
see ``auth.reliability_coder_clause``). 🔴 **The two reserved AI markers in this
schema are DIFFERENT FACTS and must not be conflated.** ``User.coder_type`` says
*what kind of agent this coder is*; ``CodeApplication.origin``'s reserved
"ai-suggested" value says *how this row was produced*. They coincide for an
imported machine coder and DIVERGE for a future assist mode, where a HUMAN coder
accepts a model's suggestion (``coder_type='human'``, ``origin='ai'``). **The
LAYER keys on the coder**, because a layer is the set of codings attributable to
an agent and every reliability statement is over coders; ``origin`` stays free for
per-row provenance. Overloading either would be the #780/#806 shape.
"""
from sqlalchemy import and_, func, or_, select
from sqlalchemy.orm import Session

from ..auth import CODER_TYPE_MACHINE
from ..models.code_application import CodeApplication
from ..models.code import Code
from ..models.code_equivalence_group import CodeEquivalenceGroup
from ..models.segment import Segment
from ..models.user import User

# Provenance value marking the derived consensus layer (see CodeApplication.origin).
CONSENSUS_ORIGIN = "consensus"

# Layer-selection values (Track J · J2-3 Slab 7 — the J2-C single policy point;
# the machine layer added by #989). Per-coder ("show just Alice") and union
# ("everyone combined") selection ride on the existing J1 `coder_ids`, not on
# this axis.
LAYER_HUMAN = "human"
LAYER_CONSENSUS = "consensus"
LAYER_MACHINE = "machine"
VALID_LAYER_SCOPES = (LAYER_HUMAN, LAYER_CONSENSUS, LAYER_MACHINE)

#: Regex the routers declare their `layer_scope` query parameter with. Built
#: from the tuple, never restated: it was hardcoded as `^(human|consensus)$` at
#: TEN sites across three routers, so adding a third value by hand would have
#: left whichever site was missed answering 422 for that value alone — one
#: endpoint's worth of silent breakage, with every other surface working.
LAYER_SCOPE_PATTERN = f"^({'|'.join(VALID_LAYER_SCOPES)})$"


def build_effective_code_map(db: Session, project_id: int) -> dict[int, int]:
    """code_id → effective_code_id for one project (Track J · J2-D, the D3 seam).

    The SINGLE place agreement, consensus materialization, and IRR read the
    "effective code": v1 is identity for ungrouped codes; for a grouped code it
    is the group's canonical code — `canonical_code_id` when that is still a live
    member, else the lowest member `code_id` (deterministic, robust to a stale
    canonical). Build ONCE per analysis pass; look up O(1) via
    `resolve_effective_code` (a per-row DB hit would N+1). Codes not in the map
    resolve to themselves, so callers never special-case ungrouped codes.
    """
    rows = (
        db.query(Code.id, Code.code_equivalence_group_id)
        .filter(
            Code.project_id == project_id,
            Code.code_equivalence_group_id.isnot(None),
        )
        .all()
    )
    if not rows:
        return {}

    members: dict[int, list[int]] = {}
    for code_id, gid in rows:
        members.setdefault(gid, []).append(code_id)

    canonical_by_group = dict(
        db.query(CodeEquivalenceGroup.id, CodeEquivalenceGroup.canonical_code_id)
        .filter(CodeEquivalenceGroup.id.in_(members.keys()))
        .all()
    )

    effective: dict[int, int] = {}
    for gid, member_ids in members.items():
        canonical = canonical_by_group.get(gid)
        if canonical not in set(member_ids):  # null or stale → lowest member id
            canonical = min(member_ids)
        for code_id in member_ids:
            effective[code_id] = canonical
    return effective


def resolve_effective_code(effective_map: dict[int, int], code_id: int) -> int:
    """O(1) effective-code lookup against a prebuilt map; identity by default."""
    return effective_map.get(code_id, code_id)


def code_usage_count_expr():
    """A code's usage count = distinct TARGETS it is applied to, not raw rows.

    Track J · J2: under per-coder layers (J2-1) two coders applying one code to
    one segment/value are two `CodeApplication` rows, so a raw `COUNT(*)` would
    multiply by the number of coders. A `CodeApplication` targets exactly one of
    `segment_id` / `dataset_value_id`, so the sum of the two distinct-counts is
    the true number of coded targets (DISTINCT skips NULLs). Single-coder data is
    unchanged (one row per (target, code) → sum == COUNT). Returns a fresh
    expression per call so it composes in any query. The single source for every
    "N uses" surface (codes list, codebook exports). Pair with
    `non_consensus_filter()` in the query to keep consensus out of the count.
    """
    return (
        func.count(func.distinct(CodeApplication.segment_id))
        + func.count(func.distinct(CodeApplication.dataset_value_id))
    )


def visible_target_filter():
    """Clause: keep applications whose TARGET is visible (#500).

    Dataset-value targets always pass; segment targets pass only when the
    segment is not merged/split-away (`visible_segment_filter()` semantics).
    A hidden original's codings are unreachable anywhere in the UI, so they
    must not count toward "N uses" — pre-#500 the deactivate dialog warned
    about applications the coder could never find.

    REQUIRES the query to ``outerjoin(Segment, CodeApplication.segment_id ==
    Segment.id)`` — the NULL-safe first arm keeps dataset-value applications
    (whose joined Segment row is all-NULL) from being dropped.
    """
    return CodeApplication.segment_id.is_(None) | (
        Segment.merged_into_id.is_(None) & Segment.split_into_id.is_(None)
    )


def non_consensus_filter():
    """Clause: keep only non-consensus applications (the J2-B default guard).

    AND/splat into any ``CodeApplication`` aggregate's ``.filter(...)`` so the
    derived consensus layer never inflates an all-coder count. Keeps real coder
    layers (human + ai); drops only ``origin='consensus'``. No-op until J2-3.
    """
    return CodeApplication.origin != CONSENSUS_ORIGIN


def machine_coder_ids():
    """Scalar subquery of every MACHINE coder's ``User.id`` (#989).

    A SUBQUERY rather than a fetched id list on purpose: these clauses splat into
    aggregates that do not join ``User``, and the users table is tiny (coders, not
    respondents), so SQLite evaluates it once.
    """
    return select(User.id).where(User.coder_type == CODER_TYPE_MACHINE)


def without_machine_filter():
    """Clause: drop MACHINE coders' applications, keeping everything else (#989).

    🔴 **The ``user_id IS NULL`` arm is load-bearing and its absence is SILENT.**
    ``CodeApplication.user_id`` is nullable — legacy pre-J1 rows and the merged
    "Unattributed" bucket carry NULL — and SQL's ``NULL NOT IN (1, 2)`` evaluates
    to NULL, i.e. the row is DROPPED. Worse, ``x NOT IN (<empty set>)`` is TRUE,
    so a bare ``notin_`` passes every test on an install with no machine coder and
    starts deleting every unattributed coding from every count the moment one
    exists. Written as an explicit OR for that reason.
    """
    return or_(
        CodeApplication.user_id.is_(None),
        CodeApplication.user_id.notin_(machine_coder_ids()),
    )


def only_machine_filter():
    """Clause: keep ONLY machine coders' applications (#989).

    No NULL arm, and that asymmetry is correct rather than an oversight: an
    unattributed row is not a machine's, so ``IN`` excluding NULL is the answer
    this question wants.
    """
    return CodeApplication.user_id.in_(machine_coder_ids())


def layer_scope_filter(layer_scope: str | None = None):
    """The clause for a ``layer_scope`` (Track J · J2-3 Slab 7 — the J2-C policy
    point; the machine arm from #989).

    * ``'consensus'`` → ONLY the derived consensus layer.
    * ``'machine'``   → ONLY machine coders' applications.
    * anything else (the ``'human'`` default, or ``None``) → the HUMAN layer:
      exclude consensus (the J2-B guard) AND exclude the machine.

    Per-coder / union selection rides on the existing ``coder_ids``, not on this
    clause. Single-source this everywhere a count / frequency / usage surface
    needs to honor the selected layer; pair with a ``coder_ids`` restriction for
    the human case.

    🔴 **Renamed from ``layer_origin_filter`` by #989 and the old name is GONE, not
    aliased.** Two of the three arms no longer test ``origin`` at all, so the old
    name was a claim the function had stopped meeting — and an alias would have
    let a new call site keep asking for an origin filter and receive a coder one.

    ⚠️ **The default arm's machine exclusion is why a machine coder cannot inflate
    a coverage gauge.** `services/coding_counts.py` routes every gauge and card
    count through here, so "how much of this corpus is coded" keeps meaning *by
    people* unless the machine layer is explicitly selected.
    """
    if layer_scope == LAYER_CONSENSUS:
        return CodeApplication.origin == CONSENSUS_ORIGIN
    if layer_scope == LAYER_MACHINE:
        return and_(non_consensus_filter(), only_machine_filter())
    return and_(non_consensus_filter(), without_machine_filter())


def layer_scope_filter_for_targets(layer_scope: str | None = None):
    """`layer_scope_filter`'s rows, spelled for a read ALREADY NARROWED TO ITS TARGETS — a
    loader's ``segment_id IN (…)`` / ``dataset_value_id IN (…)``, or an EXISTS correlated to one
    target (#1808).

    🔴 **The consensus arm is a plan trap there.** ``origin = 'consensus'`` matches the WHERE of
    the partial index ``ix_code_applications_consensus``, and SQLite (no statistics here) prefers
    it to the target's own index — so the Quote Board's chips read under the Consensus layer
    walked EVERY consensus row on the install once per 500 quotes (38–40 ms a chunk on 169,337
    consensus rows, against 1 ms by the target). ``origin || ''`` names exactly the same rows, and
    no index on ``origin`` can serve an expression, so the target's index is the way in.
    ⚠️ Only for a target-scoped read: a project-wide consensus aggregate is what that partial
    index is FOR (Track J · J2-5) — keep `layer_scope_filter` there. The other two arms do not
    match the index's WHERE, so they are `layer_scope_filter`'s own.
    """
    if layer_scope == LAYER_CONSENSUS:
        return CodeApplication.origin.concat("") == CONSENSUS_ORIGIN
    return layer_scope_filter(layer_scope)


def coder_scope_clause(coder_ids):
    """The ONE clause narrowing ``CodeApplication`` rows to a set of coders (J1).

    INCLUDE-list semantics: an application by a coder outside the set — and one
    with NO coder (the merged-legacy *Unattributed* rows, ``user_id IS NULL``) —
    is left out, exactly as the analysis page's charts leave it out
    (`multicoder.md`, the Timeline note). Orthogonal to the LAYER: pair it with
    ``layer_scope_filter`` or ``non_consensus_filter``, whichever the caller
    already applies — this clause never changes which layer a surface reads.

    🔴 **#1530 D98 (1.5.9): the files a blind coder downloads narrow through this
    clause, so a file and the screen it mirrors cannot spell "her coding" two
    ways.** `code_analysis._coder_filter` is built on it; ``in_coder_scope`` is its
    Python twin for a surface that filters rows it already loaded.
    """
    return CodeApplication.user_id.in_(list(coder_ids))


def narrow_to_coders(query, coder_ids):
    """``query`` narrowed by `coder_scope_clause`, or unchanged when no scope was
    asked (``None`` or empty = every coder, the convention of every
    ``coder_ids`` parameter)."""
    return query.filter(coder_scope_clause(coder_ids)) if coder_ids else query


def in_coder_scope(user_id, coder_ids) -> bool:
    """`coder_scope_clause`'s Python twin: is an application by ``user_id`` inside
    the scope? No scope (``None`` or empty) = every coder; with one, a ``None``
    coder is OUT, as SQL's ``IN`` leaves a NULL out (no coder id is ``None``)."""
    return not coder_ids or user_id in coder_ids


# ── Consensus eligibility (D18: unit provenance, not parent type) ───────────


def consensus_eligible_segment_clause():
    """Which segments can carry a consensus layer — usable on ANY Segment-joined
    query, no extra join required.

    Eligibility is decided by **unit provenance**, NOT by parent type (D18 —
    supersedes D2, which excluded every Observation outright):

      * conversation + document segments — the MATERIAL dictates the units
        (turns, paragraphs), so every coder codes the same ones.
      * FROZEN observation clips — the TEAM agreed the units before coding, so
        again every coder codes the same ones. CONSENSUS works here unchanged:
        `_decide_consensus` is per-target and does not care whether a target is
        a transcript turn or a slice of video.
        (Slab 6b-B SHIPPED 2026-07-19, `1ba9ad6` — #988. This note used to say
        reconciliation and ordinary kappa did "not reach a frozen clip yet";
        `irr.py`'s gather routes pass 1 through `consensus_scoped_segments` and
        keys sources with the raising `_segment_source_key` map, and
        `reconciliation.py` gained `obs` entries in all four maps. It was the
        last surviving copy of the pre-fix state, in the module a reader opens
        to learn the D18 rule, and it named the exact remedy that was applied —
        so a reader trusting it would conclude the work was still owed.)
      * UNFROZEN observation clips — each coder marks their OWN time ranges, so a
        clip has exactly one voter and `_decide_consensus` returns nothing anyway
        (`n_voters < 2`). Excluded explicitly: the reliability question there is
        "did we agree on the BOUNDARIES", which is unitizing-alpha's job, not a
        per-target majority vote's.

    Frozen-ness is read live rather than denormalized onto Segment, so freezing an
    observation cannot leave its clips carrying a stale eligibility flag.
    """
    from ..models.observation import Observation  # local: avoids an import cycle

    return or_(
        Segment.observation_id.is_(None),
        Segment.observation_id.in_(
            select(Observation.id).where(Observation.segmentation_frozen_at.isnot(None))
        ),
    )


def _join_all_segment_parents(query):
    """Outerjoin Segment's three parents. Every scope below builds on this."""
    from ..models.conversation import Conversation
    from ..models.document import Document
    from ..models.observation import Observation

    return (
        query
        .outerjoin(Conversation, Segment.conversation_id == Conversation.id)
        .outerjoin(Document, Segment.document_id == Document.id)
        .outerjoin(Observation, Segment.observation_id == Observation.id)
    )


def project_scoped_segments(query, project_id: int):
    """ALL of `project_id`'s segments, whatever their parent — the CLEANER's scope.

    ⚠️ This is deliberately BROADER than `consensus_scoped_segments`, and the
    asymmetry is load-bearing:

        the cleaner must see EVERYTHING the writer can ever have written.

    Consensus eligibility can be REVOKED (unfreezing an observation re-opens its
    clips). If the rebuild's DELETE were scoped to eligible-only segments, then the
    moment a team unfroze, the rebuild would stop producing that clip's consensus
    row AND lose the ability to SEE the existing one — stranding it forever as an
    invisible orphan no rebuild could ever reclaim. That is exactly the trap that
    made D2 exclude observations wholesale; it is closed by scoping the WRITER
    narrowly and the CLEANER widely, not by refusing to write at all.
    """
    from ..models.conversation import Conversation
    from ..models.document import Document
    from ..models.observation import Observation

    return _join_all_segment_parents(query).filter(
        or_(
            Conversation.project_id == project_id,
            Document.project_id == project_id,
            Observation.project_id == project_id,
        )
    )


def consensus_scoped_segments(query, project_id: int):
    """`project_id`'s CONSENSUS-ELIGIBLE segments — the WRITER's scope.

    Eligible = conversation/document segments (the material dictates the units) +
    FROZEN observation clips (the team agreed the units). See
    `consensus_eligible_segment_clause` for the reasoning.

    Pair with `project_scoped_segments` for any DELETE/cleanup — never scope a
    cleaner by this, or a revoked eligibility strands rows (see that docstring).

    Composed as project-scope AND the eligibility clause, deliberately: the rule
    for "which segments can carry consensus" then lives in exactly ONE place
    (`consensus_eligible_segment_clause`), so the per-target write gate, the
    staleness marker, and this gather can never drift apart.
    """
    return project_scoped_segments(query, project_id).filter(
        consensus_eligible_segment_clause()
    )
