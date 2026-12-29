"""Ratings → one number per person per rated code (row 45 (i) step 2).

A rating lives on one coded passage. This rolls a participant's ratings up into
a single score per code, so it can be charted, compared across groups and
exported like any other variable.

🔴 **TWO STEPS, NEVER ONE, AND THEY MUST NOT SHARE A NAME** (design note §2.2).

  1. **Across CODERS, on one passage → the MEDIAN.** A *reliability* act: one
     true value, coder noise discarded. **Already built** — `consensus.py::
     _decide_magnitude`. Called here the **target rating**.
  2. **Across TARGETS, for one participant → the MEAN.** A *scoring* act. This
     module's only new arithmetic. Called here the **participant score**.

  Mean and not median at step 2 deliberately: the median exists at step 1 to
  discard coder noise, and that job is done. Naming both "average magnitude" is
  how a researcher ends up reporting one as the other.

  ⚠️ Aggregating to the participant FIRST is also the design note's prescribed
  remedy for the clustering hazard (§2.4): segment-level ratings are not
  independent observations, but the resulting per-person score is an ordinary
  respondent-level measure with no nesting left in it.

🔴 **WHOSE RATINGS — decided per TARGET, on the consensus layer's own voter
rule** (Decision 3, and the sole place this module departs from "read what
consensus stored"):

  * **≥2 voters on the target** — the consensus layer governs. A code that
    reached consensus contributes its rating; a code that did NOT is EXCLUDED
    and disclosed as `no_code_consensus`, because the coders did not agree the
    code applies and scoring it would quote a judgement the team rejected.
  * **exactly 1 voter** — no consensus is possible, so the sole coder's
    judgement IS the target rating. Without this arm a single-coder project
    (the common case) would produce no scores at all.

  A "voter" is a coder who applied any non-universal code to that target —
  `_decide_consensus`'s own definition, at its own grain. Do not invent a third
  voter model; the reconciliation grid and the IRR gather already use two
  (target-level and source-level) for stated reasons.

  🔴 **"Reached consensus" is `consensus.decide_target`'s answer, the one the
  stored layer is written from — never `_decide_consensus` alone (#1018).** A
  code-set member is decided as a set VALUE, whose electorate drops a coder with
  no answer on the variable; the unsplit rule counted them, so a member could be
  unanimous in the stored layer and excluded here as `no_code_consensus`.
  ⚠️ **Deliberately NOT changed with it:** a lone VOTER still has their
  judgement stand even when they hold two members of one set (a contradiction),
  and several voters of whom only ONE chose a member of an exhaustive set still
  exclude that rating. Both are Decision-3 questions, recorded open as #1019.

  🔴 **This is derived LIVE rather than read from the stored consensus layer,
  and that is forced rather than preferred:** an absent consensus row cannot say
  whether it is absent because only one coder looked or because the code was a
  minority — and those two states must produce opposite outcomes here. Live
  derivation is also the `build_reconciliation` precedent, and it is always
  fresh (the stored layer trails a sweep loop).

🔴 **A SCORE STATES ITS *n*, AND THE *n* IS THE DANGEROUS HALF** (#693's rule).
One participant may rest on 8 rated passages and another on 1. Worse, a target
rating can rest on a SINGLE coder even where two voted (`magnitude-coding.md`
§6c) — so `min_raters_per_target` is carried precisely so "two coders agreed"
and "one coder said so" cannot look alike.

⚠️ **NULL IS NOT ZERO, HERE TOO.** A participant with no usable rating produces
NO ROW; a consumer materialising this as a column must write NULL, never 0
(#35 §2). `participants_coded_unrated` names the ones who were coded and could
still be rated — a different fact from a participant with no coding at all, who
is simply absent.

⚠️ **Never pooled across scales.** Rows are keyed per (participant, EFFECTIVE
code) and each carries the canonical code's declared instrument. Two codes'
scores are two variables; a consumer that averages them has invented a number.
Ratings enter only from applications of the canonical code itself — a grouped
sibling's rating was given on the sibling's own scale.

🔴 **A SCORE CARRIES AN INTERVAL, AND THE INTERVAL SAYS WHAT IT IS OVER** (row 45
(iii), the B9 obligation). Two intervals exist in this pipeline and they answer
different questions — the design note's warning about the two averages, one
level up:

  * **Across CODERS on one passage** — a *reliability* question. Its
    uncertainty is α's interval (`reliability_intervals`, #43) and the
    per-passage `flag` (spread > step). A t-interval over two or three coders'
    ratings would be a number nobody should quote, so the target rating
    deliberately carries NONE.
  * **Across a participant's PASSAGES** — a *descriptive* question: how
    consistent was this person's expressed level across what they said? THIS
    is the interval a score carries — `passage_level_t`, a t-interval over the
    step-1 target ratings with n = `n_targets`.

  It is NOT a sampling interval over people. Once the score is a variable in
  the participant table, the analysis view computes THAT one from the scores
  themselves (`t_interval`, n = participants). Rendering this one as a bare
  "95% CI" beside it would claim the two are the same kind of statement — the
  exact false claim `ci_method` exists to prevent, and why this is a NEW value
  rather than `t_interval`. Fewer than three rated passages ⇒ no interval, and
  the score SAYS so (`insufficient_passages`) rather than leaving a blank that
  reads as an oversight beside a neighbour that has one.
"""
from __future__ import annotations

from dataclasses import dataclass, field
from itertools import batched
from statistics import fmean, stdev

from sqlalchemy.orm import Session

from ..models.code import Code
from ..models.segment import Segment
from .coding_layers import project_scoped_segments
from .consensus import (
    GATHER_STREAM_BATCH,
    SEGMENT_SCOPE_PROJECT,
    TARGET_SEGMENT,
    TARGET_VALUE,
    TargetBallot,
    _decide_magnitude,
    _rating_values,
    decide_target,
    gather_target_votes,
)
from .metrics import _ci_mean
from .participant_resolution import (
    UNRESOLVED_NO_SPEAKER, UNRESOLVED_SPEAKER_UNLINKED, ParticipantRoute, resolve_participants,
)
from .segment_groups import (
    GROUP_RATING_CONFLICT,
    UNIT_TAG_GROUP,
    merge_unit_rating,
)

# ── The stated basis ─────────────────────────────────────────────────────────
#
# The stated-basis family's rule: the server states HOW a number was produced
# and the client displays that rather than inferring it. A future variant —
# a median at step 2, or a rating-weighted mean — must take a NEW value here.
#
# ⚠️ OWED AT STEP 4: the `lib/` mirror + the Python-reads-TypeScript contract
# test every member of the family needs. There is no client for this payload
# yet, and a mirror nothing imports is the "built but never consumed" shape
# #855 exists to catch — so the vocabulary lands here first, on purpose.

MAGNITUDE_ROLLUP_BASIS_MEAN_OF_TARGET_RATINGS = "mean_of_target_ratings"

MAGNITUDE_ROLLUP_BASES = frozenset({MAGNITUDE_ROLLUP_BASIS_MEAN_OF_TARGET_RATINGS})

# ── The interval's stated kind (the `ci_method` family — `lib/ci-label.ts`) ──
#
# 🔴 **A THIRD module now mints a `CI_METHOD_*`.** `metrics.py` holds the
# dataset ones, `reliability_intervals.py` the coefficient ones, and this one
# the participant score's. `test_ci_method_contract.py` walks all three
# (`_VOCABULARY_MODULES`) — a value minted here without a descriptor in
# `ci-label.ts` would otherwise fall through to a bare "95% CI", which is the
# exact false statement that module exists to prevent (the ROADMAP recorded
# this trap before the module existed; adding the module to the walk is what
# closes it).

#: A t-interval over ONE participant's per-passage target ratings
#: (n = `n_targets`). Deliberately not `t_interval`: that value means "over
#: respondents", and the analysis view will produce exactly that interval from
#: the score column — the two must never render alike.
CI_METHOD_PASSAGE_LEVEL_T = "passage_level_t"

#: Fewer than three rated passages. `_ci_mean`'s own floor — an interval over
#: two values has one degree of freedom and a critical value of 12.7, which is
#: a number that describes nothing. Distinct from `reliability_intervals`'
#: `insufficient_units` because the remedy differs: rate more of THIS person's
#: passages, not double-code more material.
CI_UNAVAILABLE_INSUFFICIENT_PASSAGES = "insufficient_passages"

# ── Why a rating did not reach a score ───────────────────────────────────────
#
# Decision 4 obliges the rollup to SAY what it excluded rather than drop it
# silently. These three are this module's own; the five route reasons come from
# `participant_resolution` and are merged into the same dict, so a consumer
# renders one list. ⚠️ Counted at the RATING grain — one coder judgement each —
# because "we excluded 2 ratings on video clips" is the sentence a researcher
# needs, and it differs from the resolver's own TARGET-grained count.

#: The target has ≥2 voters and this code did not reach consensus among them.
EXCLUDED_NO_CODE_CONSENSUS = "no_code_consensus"

#: A facilitator's own turn. Every participant count in the codebase excludes
#: these; the link is real, so `participant_resolution` reports it and this is
#: where the decision is taken.
EXCLUDED_FACILITATOR_TURN = "facilitator_turn"

#: A rating on a code that declares no scale — reachable because clearing a
#: scale is allowed and KEEPS the stored ratings (`magnitude.py` §5). A number
#: with no declared range is not interpretable, so it scores nothing.
EXCLUDED_NO_DECLARED_SCALE = "no_declared_scale"

EXCLUSION_REASONS = (
    EXCLUDED_NO_CODE_CONSENSUS,
    EXCLUDED_FACILITATOR_TURN,
    EXCLUDED_NO_DECLARED_SCALE,
)


@dataclass(frozen=True)
class ParticipantCodeScore:
    """One participant's score on one rated code — the row 45 variable's cell."""

    participant_id: int
    #: The EFFECTIVE (canonical) code. A grouped code scores under its canonical.
    code_id: int
    code_name: str
    #: Step 2: the MEAN of the target ratings. Never called an "average
    #: magnitude" — see the module docstring on why the two steps need two names.
    mean: float
    #: The step-1 values this mean is over, in a stable target order.
    target_ratings: tuple[float, ...]
    #: How many rated passages. THE denominator of `mean` — not people, not
    #: ratings.
    n_targets: int
    #: How many individual coder judgements sit underneath those targets.
    n_ratings: int
    #: The thinnest and thickest target. `min_raters_per_target == 1` means at
    #: least one target rests on ONE coder's rating even if others agreed.
    min_raters_per_target: int
    max_raters_per_target: int
    #: Targets whose coders differed by more than one declared step
    #: (`_decide_magnitude`'s `flag`). A score built from flagged passages is
    #: weaker evidence, and the flag is already computed at step 1.
    n_flagged_targets: int
    #: The canonical code's declared instrument. Two codes' scores are two
    #: variables; this is what makes that checkable.
    scale: dict
    #: Sample SD of `target_ratings` — how consistently this person was rated
    #: across their passages. None below two passages, where it is undefined.
    target_sd: float | None
    #: The interval over this person's passages (module docstring). Both bounds
    #: None when it is unavailable, in which case `ci_unavailable_reason` says
    #: why; `ci_method` is stated EITHER way, so a consumer that renders the
    #: reason still knows what kind of interval is missing.
    ci_lower: float | None
    ci_upper: float | None
    ci_level: float
    ci_method: str
    ci_unavailable_reason: str | None
    basis: str = MAGNITUDE_ROLLUP_BASIS_MEAN_OF_TARGET_RATINGS


#: #2164 — why a conversation's turn counts for nobody.
_TURN_OF_NOBODY = frozenset({UNRESOLVED_NO_SPEAKER, UNRESOLVED_SPEAKER_UNLINKED})


@dataclass(frozen=True)
class CodeScope:
    """Row 62 — what the participant table's CODE columns ask of this same scan.

    One scan, never a second gather (D405): the code a passage carries is decided here by
    the line that decides it for the scores, so a code column and a score column cannot
    disagree about the same passage.
    """

    #: The EFFECTIVE codes wanted. Only these are kept.
    codes: frozenset[int]
    #: The open-text questions that count as a person's material (D406). Coding on any other
    #: question is left out: it would show *Applied* for material nobody is asked to finish.
    question_ids: frozenset[int]
    #: None = the team's decision. An id = that coder's own codes, read from the same ballots.
    coder_id: int | None = None


@dataclass(frozen=True)
class MagnitudeRollup:
    """Every participant score in one project, plus what was left out and why."""

    scores: tuple[ParticipantCodeScore, ...]
    #: ``{reason: coder judgements not used}``. Merges this module's three
    #: reasons with `participant_resolution`'s five. Empty when nothing was
    #: dropped; a reason is absent rather than zero.
    excluded_ratings: dict[str, int] = field(default_factory=dict)
    #: Participants with no score and a passage where a code that has a scale stands
    #: unrated — "you can still rate these" (#2120). Distinct from a participant with
    #: no such coding, who is absent entirely; from one whose ratings were left out,
    #: which ``excluded_ratings`` counts; and from a score of zero, which does not exist.
    participants_coded_unrated: frozenset[int] = frozenset()
    #: #1617 / #1623, D222 — every coder holding a rating (``is not None``: a ZERO
    #: is a rating) in a ballot this rollup READ, collected before any exclusion.
    #: So a SUPERSET of the coders whose ratings reach a score: an excluded rating
    #: counts, and over-counting is the fail-closed direction for what it is for —
    #: the participant table records it at the refresh, so a blind reader is kept
    #: from a snapshot by WHOSE ratings it holds, never by who rates now. Taken
    #: from the ballots themselves, never a second query, which would race the
    #: gather (seconds long; a rating added or removed in between would put the
    #: two out of step). 🔴 It names which colleagues rated, so it never rides
    #: the wire (#964's fail-closed rule).
    rater_ids: frozenset[int] = frozenset()
    #: Row 62 — effective code → the people whose material carries it, for a ``code_scope``'s
    #: codes. Empty without one. ⚠️ A person missing here was NOT FOUND to carry the code;
    #: *not applied* is a claim only a finished person supports (`services/code_variables.py`).
    people_by_code: dict[int, set[int]] = field(default_factory=dict)
    #: #2164 — effective code → the turns that carry it and count for nobody: a turn joined with
    #: another person's, or one whose speaker is linked to nobody. Decided by the line that
    #: decides ``people_by_code``. Whose words a joined one holds is
    #: `combined_speakers.people_joined_in`'s to say.
    nobodys_turns_by_code: dict[int, set[int]] = field(default_factory=dict)
    #: Row 62 (D409) — every coder who voted in a ballot this rollup READ, `rater_ids`' rule
    #: for codings and under its wire rule too. Empty without a ``code_scope``.
    coder_ids: frozenset[int] = frozenset()

    def for_participant(self, participant_id: int) -> tuple[ParticipantCodeScore, ...]:
        return tuple(s for s in self.scores if s.participant_id == participant_id)


def _exclude(counts: dict[str, int], reason: str, n: int = 1) -> None:
    if n:
        counts[reason] = counts.get(reason, 0) + n


def _passage_interval(target_ratings: tuple[float, ...]) -> dict:
    """The interval over ONE participant's per-passage ratings, or why not.

    ONE t-interval implementation in the codebase — `metrics._ci_mean`, which
    takes the honest label as a parameter precisely so a caller cannot stamp
    it afterwards (#690). It returns None below three values, and that floor
    is the ONLY thing deciding `insufficient_passages` here: a second copy of
    "n < 3" would be the #733 class waiting for the floor to move.

    ⚠️ A sample SD of exactly 0 (every passage rated the same) is a REAL
    measurement and yields a zero-width interval — never shortened to a
    falsy check, and never reported as "unavailable".
    """
    n = len(target_ratings)
    sd = stdev(target_ratings) if n >= 2 else None
    ci = (
        _ci_mean(fmean(target_ratings), sd, n, method=CI_METHOD_PASSAGE_LEVEL_T)
        if sd is not None else None
    )
    if ci is None:
        return {
            "target_sd": sd,
            "ci_lower": None,
            "ci_upper": None,
            "ci_level": 0.95,
            "ci_method": CI_METHOD_PASSAGE_LEVEL_T,
            "ci_unavailable_reason": CI_UNAVAILABLE_INSUFFICIENT_PASSAGES,
        }
    return {"target_sd": sd, **ci, "ci_unavailable_reason": None}


def compute_magnitude_rollup(
    db: Session, project_id: int, *, coder_ids, code_ids=None,
    code_scope: CodeScope | None = None,
) -> MagnitudeRollup:
    """Roll every rating in one project up to a per-participant, per-code score.

    Pure over the database: reads, computes, stores nothing. See the module
    docstring for the two steps, the voter rule and the disclosure.

    🔴 **``coder_ids`` has NO DEFAULT (#1608).** None = every coder's ratings —
    the participant table's refresh, a shared snapshot. A list = only those
    coders vote (`coding_layers.coder_scope_clause`'s INCLUDE list): what a
    BLIND reader must ask for. With the viewer alone every target has one voter,
    so the sole-voter arm returns her own rating and no colleague's reaches the
    score. Exclusions and ``participants_coded_unrated`` follow the same scope.

    **``code_ids`` (D168): None = every code — the participant table's refresh.**
    Code ids = the rollup RESTRICTED to those codes (each resolved to its effective
    code): their scores exactly as the whole rollup gives them, the ratings of those
    codes it left out, and the participants still waiting for a rating on one of
    them. The gather reads only the passages holding an asked code,
    so the cost follows the codes asked for, not the project (the joint display's
    rated cells: 61 s on D12 for one code, every coding read). Both halves of the
    exactness live here: the gather keeps each ballot whole (a passage's other codes
    are its other voters), and this function counts nothing but the asked codes.

    **``code_scope`` (row 62): also say who carries each of its codes** (`people_by_code`),
    rated or not, scaled or not. The participant table's refresh alone asks, over every coder
    and every code, so a narrowed or scoped rollup refuses it: a passage it never read would
    look like one without the code.
    """
    if code_scope is not None and (coder_ids or code_ids is not None):
        raise ValueError("code_scope needs the whole rollup: coder_ids=None and code_ids=None")
    # 🔴 The PROJECT scope, not the consensus writer's. A rollup that must SAY
    # what it excluded has to be able to SEE it: sourcing this from
    # `consensus_eligible` drops an UNFROZEN observation's clips before they
    # arrive, so their ratings vanish with no disclosure — the one failure mode
    # Decision 4 forbids. See `gather_target_votes`' docstring.
    votes = gather_target_votes(
        db, project_id, segment_scope=SEGMENT_SCOPE_PROJECT,
        # 🔴 ONE, never the writer's MIN_CONSENSUS_VOTERS: Decision 3's sole-voter
        # arm scores exactly the targets the writer skips (#958).
        min_voters=1,
        # 🔴 FALSE, never the writer's True (#1334 unit 3, D32): each member turn
        # is routed to ITS participant below (a group spanning two people is one
        # passage of EACH, D21), and the group is folded here, per participant.
        group_units=False,
        coder_ids=coder_ids,
        # D168 — None reads every target; code ids read only the passages holding one.
        target_codes=code_ids,
    )
    # The effective codes this rollup reports on, or None for every code. A passage's
    # OTHER codes still decide whether an asked code reached consensus there (its
    # voters); they are never scored or disclosed by a narrowed rollup.
    asked = votes.target_effective_codes

    def _reported(per_coder) -> set[int]:
        effs = {eff for codes in per_coder.values() for eff in codes}
        return effs if asked is None else effs & asked

    code_names = dict(
        db.query(Code.id, Code.name).filter(Code.project_id == project_id).all()
    )

    excluded: dict[str, int] = {}
    # (participant, effective code) → the step-1 target ratings, in target order.
    collected: dict[tuple[int, int], list[dict]] = {}
    # Participants with a passage where a code with a scale stands and nobody rated it.
    # 🔴 Never everybody a coding reached (#2120): a code with no scale cannot be rated,
    # and somebody whose rating was left out has one, counted in `excluded`.
    waiting: set[int] = set()

    # 🔴 #1334 — A GROUP OF TURNS IS ONE PASSAGE. Its members are coded as one
    # (the apply and the rating fan out), so scoring each member made one
    # judgement count once per turn — a 4-turn group rated 5 beside three single
    # turns rated 2 read 3.714 over 7 passages instead of 2.75 over 4. A grouped
    # turn's ballot is folded into its group's (per PARTICIPANT: a group that
    # spans two people is one passage of each), and the group is decided ONCE
    # after the stream. Groups are few and conversation-scoped, so holding their
    # ballots costs nothing beside the stream's batch.
    group_of = dict(
        project_scoped_segments(db.query(Segment.id, Segment.group_id), project_id)
        .filter(Segment.group_id.isnot(None))
        .all()
    )
    group_ballots: dict[tuple[int, int], tuple[dict, dict]] = {}
    # An excluded group discloses each coder's judgement once, not once per turn.
    excluded_in_groups: set[tuple[str, int, int, int]] = set()

    def _rated_by(ratings, per_coder, eff: int) -> list[int]:
        return [uid for uid in per_coder
                if ratings.get(uid, {}).get(eff) is not None]

    def _exclude_target(ballot: TargetBallot, reason: str) -> None:
        per_coder, ratings = ballot.per_coder, ballot.ratings
        gid = group_of.get(ballot.target_id) if ballot.kind == TARGET_SEGMENT else None
        for eff in _reported(per_coder):
            if gid is None:
                _exclude(excluded, reason, len(_rated_by(ratings, per_coder, eff)))
            else:
                excluded_in_groups.update(
                    (reason, gid, uid, eff) for uid in _rated_by(ratings, per_coder, eff)
                )

    # D222 — whose ratings this rollup read, before anything is excluded.
    raters: set[int] = set()
    # D409 — and whose codings, by the same rule.
    coders: set[int] = set()
    # Row 62 — effective code → the people who carry it. Sets of people per code, never a
    # set of pairs: 122,382 people by 30 codes is 3.7 million of them.
    people_by_code: dict[int, set[int]] = (
        {eff: set() for eff in code_scope.codes} if code_scope is not None else {}
    )
    # #2164 — effective code → the turns it stands on that count for nobody.
    nobodys_turns: dict[int, set[int]] = {}

    def _agreed_on(per_coder) -> set[int]:
        if len(per_coder) >= 2:
            # `decide_target`, never `_decide_consensus` alone: a code-set member
            # is decided as a set VALUE, and the unsplit rule disagreed with the
            # stored layer about it (#1018 — unanimous there, "no code
            # consensus" here, on an exhaustive set).
            return {d.code_id for d in decide_target(per_coder, votes.set_index)}
        # One voter: no consensus is possible, and their judgement stands.
        return {eff for codes in per_coder.values() for eff in codes}

    def _carried(per_coder, agreed: set[int]):
        """Row 62 — the codes a passage carries for the code columns. One chosen coder's own
        come from the same ballot, whatever the others made of the passage."""
        return agreed if code_scope.coder_id is None else per_coder.get(code_scope.coder_id, ())

    def _consume(ballot: TargetBallot, route: ParticipantRoute | None) -> None:
        if code_scope is not None:
            coders.update(ballot.per_coder)
        raters.update(
            uid for uid, by_code in ballot.ratings.items()
            if any(value is not None for value in by_code.values())
        )
        if route is None:
            # Not resolvable at all — a target outside the project cannot be in
            # this project's gather, so this is unreachable rather than a state.
            return
        if route.participant_id is None:
            _exclude_target(ballot, route.unresolved_reason)
            if code_scope is not None and route.unresolved_reason in _TURN_OF_NOBODY:
                for eff in _carried(ballot.per_coder, _agreed_on(ballot.per_coder)):
                    if eff in code_scope.codes:
                        nobodys_turns.setdefault(eff, set()).add(ballot.target_id)
            return
        if route.via_facilitator:
            _exclude_target(ballot, EXCLUDED_FACILITATOR_TURN)
            return
        gid = group_of.get(ballot.target_id) if ballot.kind == TARGET_SEGMENT else None
        if gid is not None:
            per_coder, ratings = group_ballots.setdefault(
                (gid, route.participant_id), ({}, {}),
            )
            for uid, codes in ballot.per_coder.items():
                per_coder.setdefault(uid, set()).update(codes)
            for uid, by_code in ballot.ratings.items():
                mine = ratings.setdefault(uid, {})
                for code_id, value in by_code.items():
                    mine[code_id] = (
                        merge_unit_rating(mine[code_id], value) if code_id in mine else value
                    )
            return
        _decide(ballot.per_coder, ballot.ratings, route.participant_id,
                (ballot.kind, ballot.target_id),
                counts_as_material=(
                    ballot.kind != TARGET_VALUE
                    or (code_scope is not None
                        and route.dataset_column_id in code_scope.question_ids)
                ))

    def _decide(per_coder, ratings, participant_id: int, key: tuple[str, int],
                *, counts_as_material: bool = True) -> None:
        # How many coder judgements does this target carry at all? Counted up
        # front so an excluded target discloses its ratings rather than its
        # applications — the grain the docstring promises.
        def _n_ratings_for(eff: int) -> int:
            return sum(1 for v in _rating_values(ratings, per_coder, eff) if v is not None)

        reported = _reported(per_coder)
        if not reported:
            # Reachable only when narrowed: a group spanning two people is gathered
            # whole, so one person's fold can hold none of the asked codes while the
            # other's does. That person was not reached by an asked code.
            return

        agreed = _agreed_on(per_coder)

        # Row 62 — HERE, after the decision and before the scale: a code needs no rating and
        # no scale to have been applied.
        if code_scope is not None and counts_as_material:
            for eff in _carried(per_coder, agreed):
                if eff in people_by_code:
                    people_by_code[eff].add(participant_id)

        for eff in reported:
            if eff not in agreed:
                _exclude(excluded, EXCLUDED_NO_CODE_CONSENSUS, _n_ratings_for(eff))
                continue
            scale = votes.scales.get(eff)
            if scale is None:
                _exclude(excluded, EXCLUDED_NO_DECLARED_SCALE, _n_ratings_for(eff))
                continue
            # Step 1 — the target rating. ONE implementation, shared with the
            # stored consensus layer, so a score cannot disagree with the median
            # the reconciliation grid shows for the same passage. ⚠️ A segment
            # GROUP is the stated exception (#1334 unit 3, D31): here it is folded
            # per participant without its facilitator turns, while the grid and
            # the stored layer fold every visible turn — so the two differ only
            # where a coder's codings differ between those turns.
            decision = _decide_magnitude(_rating_values(ratings, per_coder, eff), scale)
            if decision is None:
                # Applied and nobody rated it: contributes nothing, and says who waits. A
                # segment group its one coder rated two ways has no rating either (D22).
                waiting.add(participant_id)
                continue
            collected.setdefault((participant_id, eff), []).append(
                {"key": key, "decision": decision}
            )

    # Resolve each BATCH of targets as it streams past (#958). Resolving the
    # whole project up front held a route for every coded target — 843,408 on
    # BES — which `participant_resolution`'s own docstring warns a project-wide
    # consumer against. A batch is one query per grain.
    for batch in batched(votes.ballots(), GATHER_STREAM_BATCH):
        resolution = resolve_participants(
            db, project_id,
            segment_ids=[b.target_id for b in batch if b.kind == TARGET_SEGMENT],
            dataset_value_ids=[b.target_id for b in batch if b.kind == TARGET_VALUE],
        )
        for ballot in batch:
            _consume(ballot, resolution.for_target(**ballot.target()))

    # #1334 — each group decided ONCE, on its members' folded ballot. A coder
    # who gave the group two different ratings gave no rating
    # (`segment_groups.merge_unit_rating`), never a number between them.
    for (gid, participant_id), (per_coder, ratings) in sorted(group_ballots.items()):
        for by_code in ratings.values():
            for code_id, value in by_code.items():
                if value is GROUP_RATING_CONFLICT:
                    by_code[code_id] = None
        _decide(per_coder, ratings, participant_id, (UNIT_TAG_GROUP, gid))
    for reason, *_rest in excluded_in_groups:
        _exclude(excluded, reason)

    scores: list[ParticipantCodeScore] = []
    for (participant_id, eff), entries in sorted(collected.items()):
        entries.sort(key=lambda e: e["key"])
        decisions = [e["decision"] for e in entries]
        medians = tuple(float(d["median"]) for d in decisions)
        rater_counts = [int(d["n_rated"]) for d in decisions]
        scores.append(ParticipantCodeScore(
            participant_id=participant_id,
            code_id=eff,
            code_name=code_names.get(eff, ""),
            # Step 2 — the scoring act, and the only new arithmetic here.
            mean=fmean(medians),
            target_ratings=medians,
            n_targets=len(medians),
            n_ratings=sum(rater_counts),
            min_raters_per_target=min(rater_counts),
            max_raters_per_target=max(rater_counts),
            n_flagged_targets=sum(1 for d in decisions if d["flag"]),
            scale=votes.scales[eff],
            # Row 45 (iii) — over THIS person's passages, stated as such.
            **_passage_interval(medians),
        ))

    scored = {s.participant_id for s in scores}
    return MagnitudeRollup(
        scores=tuple(scores),
        excluded_ratings=excluded,
        participants_coded_unrated=frozenset(waiting - scored),
        rater_ids=frozenset(raters),
        people_by_code=people_by_code,
        nobodys_turns_by_code=nobodys_turns,
        coder_ids=frozenset(coders),
    )
