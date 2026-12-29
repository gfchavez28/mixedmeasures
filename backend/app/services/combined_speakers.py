"""Combined speakers ("Maria & Sam"): what their name is made of, and keeping it in step.

A merge or a split across two people's turns gives the result a speaker of its own, NAMED
from theirs (`segment_operations._build_combined_speaker`). That row has no participant
link, so whatever changes a person's name has to find it another way. Two callers do:

- a withdrawal (`withdrawal_redaction._recompose_combined_speakers`, #1320);
- a rename (`rename_combined_speakers`, #1376): typing an ID over a name renamed the
  person's own speakers and left "Maria & Sam" on every joined turn, in every export.

Both read the turns' HISTORY first (which speakers were joined, by id) and split the name
into its parts only where the history does not say: two people can share a name, never an id.

🔴 A joined turn's history says who was JOINED, never who the turn now says spoke: its speaker
can be set by hand (`PATCH …/segments/{id}`). `JoinedNames.speakers_of` is the one place a
history is believed, and both callers ask it (#2056: a withdrawal that did not renamed the
speaker of everyone the turn had been corrected to). `people_joined_in` asks it too, for the
participant table: whose words a turn that counts for nobody could be (#2164).

Separating the turns again leaves the combined speaker behind, worn by nobody. Where 1.9.0
had replaced one of its names, neither caller can tell whose it was, so
`delete_unused_combined_speakers` removes it instead (#2057).
"""

from collections.abc import Collection

from sqlalchemy import or_
from sqlalchemy.orm import Session

from ..models.segment import Segment
from ..models.speaker import Speaker
from .id_set import in_id_set
from .split_parts import first_part_id


def combined_speaker_name(names: list[str]) -> str:
    """The name a merge gives a turn spoken by several people.

    ⚠️ The same rule as `segment_operations._build_combined_speaker`, which builds it
    inline; `test_withdrawal_census.py` pins the two to one answer, so a change to
    the merge's naming fails there rather than leaving a recomposed name that no
    later merge would find.
    """
    if len(names) == 2:
        return f"{names[0]} & {names[1]}"
    return ", ".join(names[:-1]) + f", & {names[-1]}"


#: The longest name a rename or a withdrawal composes, in characters. A joined turn can be joined
#: again, so a joined speaker can stand for another, and its name holds theirs. Joining one more
#: turn at a time adds a name each time (300 joins of two people with 15-letter names: 5,400).
#: A file can be made whose names DOUBLE at each step: 22 steps composed one of 46 MB (#2180).
LONGEST_NAME = 10_000


def name_within_limit(names: list[str]) -> str | None:
    """`combined_speaker_name`, or None where it would be longer than `LONGEST_NAME`."""
    # What stands between two names is never longer than three characters for each.
    if sum(len(n) + 3 for n in names) > LONGEST_NAME:
        return None
    return combined_speaker_name(names)


def name_parts(name: str) -> list[str]:
    """`combined_speaker_name` read backwards — best effort, for a name with no
    turns left to read its history from."""
    if ", & " in name:
        head, last = name.rsplit(", & ", 1)
        return head.split(", ") + [last]
    if " & " in name:
        return name.rsplit(" & ", 1)
    return [name]


def history_speakers(db: Session, turns: list[Segment]) -> list[int] | None:
    """The speakers a combined speaker was composed of, from a turn's history.

    A merge result's originals (`merged_into_id`), or the originals of a split
    across several turns (`split_into_id` → its first part, `split_parts`). Unique,
    in turn order — `_build_combined_speaker`'s order. None when no turn here
    records two or more speakers.
    """
    for turn in turns:
        seen: list[int] = []
        for original in _originals(db, turn):
            if original.speaker_id is not None and original.speaker_id not in seen:
                seen.append(original.speaker_id)
        if len(seen) >= 2:
            return seen
    return None


def _originals(db: Session, turn) -> list:
    """The turns this one was made of by a merge or a split, in turn order; [] for any other."""
    if turn.is_merge_result:
        made_of = Segment.merged_into_id == turn.id
    elif turn.is_split_result and (first := first_part_id(db, turn.id)) is not None:
        made_of = Segment.split_into_id == first
    else:
        return []
    return (
        db.query(Segment.id, Segment.speaker_id, Segment.is_merge_result, Segment.is_split_result)
        .filter(made_of).order_by(Segment.sequence_order).all()
    )


def people_joined_in(
    db: Session, project_id: int, turn_ids: Collection[int],
) -> dict[int, frozenset[int]]:
    """Turn → the participants whose words were joined in it, for turns that count for nobody
    (#2164). An interviewer is left out, and so is a turn that holds no participant's words.

    A joined turn is nobody's: which of them a code on it is about, nothing says. This says only
    whose it COULD be, so that nobody is told a code was not applied to them while it stands here.

    Who the turn SAYS spoke comes first (`JoinedNames.speakers_of`): a speaker set by hand is
    the researcher's word. Where that says nothing, a name whose every part is somebody here is
    read, and last the turn's own history, which is also all there is for a turn whose first
    part had no speaker.
    """
    if not turn_ids:
        return {}
    joined = JoinedNames(db, project_id, {})
    by_name: dict[str, list[int]] = {}
    for sp_id, sp in joined.rows.items():
        by_name.setdefault(sp.name, []).append(sp_id)
    stands_for: dict[int, list[int] | None] = {}

    def parts_of(sp: Speaker) -> list[int] | None:
        if sp.id not in stands_for:
            parts = joined.speakers_of(sp)
            if parts is None:
                named = [by_name.get(p) for p in name_parts(sp.name)]
                parts = [i for ids in named for i in ids] if all(named) else None
            stands_for[sp.id] = parts
        return stands_for[sp.id]

    whose: dict[int, frozenset[int] | None] = {}

    def people_of(speaker_id: int) -> frozenset[int] | None:
        """None where the speaker's name and its history both say nothing."""
        if speaker_id in whose:
            return whose[speaker_id]
        found: set[int] = set()
        todo, seen = [speaker_id], {speaker_id}
        while todo:
            sp = joined.rows.get(todo.pop())
            if sp is None or sp.is_facilitator:
                continue
            if sp.participant_id is not None:
                found.add(sp.participant_id)
            elif len(name_parts(sp.name)) > 1:
                parts = parts_of(sp)
                if parts is None and sp.id == speaker_id:
                    whose[speaker_id] = None
                    return None
                todo += [i for i in parts or () if i not in seen]
                seen.update(parts or ())
        whose[speaker_id] = frozenset(found)
        return whose[speaker_id]

    out: dict[int, frozenset[int]] = {}
    for turn in db.query(
        Segment.id, Segment.speaker_id, Segment.is_merge_result, Segment.is_split_result,
    ).filter(in_id_set(Segment.id, set(turn_ids))):
        people: set[int] = set()
        todo, seen = [turn], {turn.id}
        while todo:
            held = todo.pop()
            theirs = people_of(held.speaker_id) if held.speaker_id is not None else None
            if theirs is not None:
                people |= theirs
                continue
            inner = [o for o in _originals(db, held) if o.id not in seen]
            seen.update(o.id for o in inner)
            todo += inner
        if people:
            out[turn.id] = frozenset(people)
    return out


class JoinedNames:
    """Which speakers each combined speaker of a project stands for.

    `before` is the name, as it was, of each speaker the caller has just renamed: a combined
    name was composed from those. Build it before any COMBINED speaker is renamed.
    """

    def __init__(self, db: Session, project_id: int, before: dict[int, str]):
        self._db = db
        self._before = before
        self.rows = {
            sp.id: sp for sp in db.query(Speaker).filter(Speaker.project_id == project_id)
        }
        #: Every name a speaker of the project has, or had until this act.
        self.names = {n for i, sp in self.rows.items() for n in (sp.name, self.name_before(i)) if n}

    def name_before(self, sp_id: int) -> str:
        return self._before.get(sp_id, self.rows[sp_id].name)

    def speakers_of(self, sp: Speaker) -> list[int] | None:
        """The speakers this combined name stands for, or None when nothing says.

        A history that composes to the name decides it. Otherwise the name may be one an
        earlier version left behind when it renamed the people (#1376), and the history is
        believed when every joined turn of this speaker agrees on it, and each part of the
        name is either still in its place or the name of nobody here. A part that is somebody
        ELSE's name means the speaker was set by hand.

        With no part in its place (both people renamed since), the name could also be one the
        researcher typed for a speaker of its own ("Dr Lee & Assistant"): then turns that were
        never joined wear it too, and nothing is believed.
        """
        turns = (
            self._db.query(Segment)
            .filter(
                Segment.speaker_id == sp.id,
                or_(Segment.is_merge_result == 1, Segment.is_split_result == 1),
            )
            .order_by(Segment.id).all()
        )
        histories = set()
        for turn in turns:
            h = history_speakers(self._db, [turn])
            if not h or any(c not in self.rows or c == sp.id for c in h):
                continue
            if combined_speaker_name([self.name_before(c) for c in h]) == sp.name:
                return h
            histories.add(tuple(h))
        if len(histories) != 1:
            return None
        h, parts = list(histories.pop()), name_parts(sp.name)
        if len(parts) != len(h):
            return None
        in_place = [p in (self.name_before(c), self.rows[c].name) for p, c in zip(parts, h)]
        if not all(ok or p not in self.names for ok, p in zip(in_place, parts)):
            return None
        if not any(in_place) and self._db.query(Segment.id).filter(
            Segment.speaker_id == sp.id,
            Segment.is_merge_result == 0, Segment.is_split_result == 0,
        ).first() is not None:
            return None
        return h


def unused_combined_speakers(db: Session, project_id: int | None = None) -> list[Speaker]:
    """The speakers with a combined name that no turn wears and no participant is linked to.

    One project's, or every project's. A turn hidden under a join or a split still wears its
    speaker, and its undo brings it back, so hidden turns count. `segments.speaker_id` is the
    only reference to a speaker, and it is indexed: one probe per candidate, never a scan of
    the turns.
    """
    q = db.query(Speaker).filter(
        Speaker.participant_id.is_(None),
        Speaker.name.contains(" & "),  # what `name_parts` splits on
        ~db.query(Segment.id).filter(Segment.speaker_id == Speaker.id).exists(),
    )
    if project_id is not None:
        q = q.filter(Speaker.project_id == project_id)
    return q.order_by(Speaker.id).all()


def delete_unused_combined_speakers(
    db: Session, project_id: int | None = None, *, only: Collection[int] | None = None,
) -> list[int]:
    """Delete them (#2057), or those of them whose id is in `only`; return the ids. No commit.

    Nothing says whose name a left-over combined speaker holds once 1.9.0 has renamed its
    people, so nobody is looked for. The developer's decision (2026-12-22): a name the
    researcher TYPED with an "&" ("Dr Lee & Assistant") goes too once nothing uses it. An
    interviewer mark does not save it: a joined speaker can be marked by hand, and would keep
    a real name nobody could remove. Importing the transcript again makes the speaker again.

    ⚠️ Called where no page holds a list of speakers (start, restore, import), never from
    Unmerge or Unsplit: `speakers` hands a freed id to the next new speaker, so a turn given
    to "Maria & Sam" from a list read before the delete would go to whoever got the id.

    No removal record is written. A merge of an older copy brings the row in again, and the
    import's own call takes it out again, because no turn it brought wears it.
    """
    db.flush()
    gone = [
        sp for sp in unused_combined_speakers(db, project_id) if only is None or sp.id in only
    ]
    ids = [sp.id for sp in gone]
    for sp in gone:
        db.delete(sp)
    if gone:
        db.flush()
    return ids


def _with_new_names(name: str, new_name_of: dict[str, str]) -> str:
    """`name` with each part that has a new name replaced, nested parts included
    ("Maria & Sam & Kai" is a merge of "Maria & Sam" with Kai)."""
    if name in new_name_of:
        return new_name_of[name]
    if ", & " in name:  # its parts hold pairs at most, so this goes one step down
        return combined_speaker_name([_with_new_names(p, new_name_of) for p in name_parts(name)])
    # Pairs inside pairs, from the right. A loop: a call for each would be too deep (#2180).
    tail: list[str] = []
    while name not in new_name_of and " & " in name:
        name, last = name.rsplit(" & ", 1)
        tail.append(new_name_of.get(last, last))
    return " & ".join([new_name_of.get(name, name), *reversed(tail)])


def rename_combined_speakers(db: Session, project_id: int, before: dict[int, str]) -> int:
    """Bring the combined speakers that include these people up to their new name (#1376).

    Called AFTER their own speakers are renamed; `before` is each of those speakers' name as
    it was. Returns how many combined speakers moved. One is recomposed from its turns'
    history with its components' current names, so a person's next rename also corrects a name
    an earlier version left behind.

    ⚠️ Where the history does not decide (`JoinedNames.speakers_of`), the name's own parts are
    read, unless another speaker of the project still has the old name, when nothing says whose
    it is and the row is left as it stands. The same where the history's name would be longer
    than `LONGEST_NAME`; a row whose own name is, is left.

    🔴 Each speaker is composed ONCE, after everyone it is made of (#2180). Walking down from
    each of them took twice as long for every level of joined turns inside joined turns, with
    the whole app waiting; 600 joins in a row, which is only patience, took over 20 s.

    🔴 The row is renamed where it stands, never re-pointed to a namesake and deleted, which
    is what a withdrawal does: that writes a removal record for the deleted row and a rename
    does not, so a merge of an older copy would insert the old name again. Kept, the row is
    matched by its uuid and keeps this name. Two people may also share a display name, and
    their combined speakers are not one.
    """
    db.flush()
    joined = JoinedNames(db, project_id, before)
    rows = joined.rows
    combined = {
        sp_id: sp for sp_id, sp in rows.items()
        if sp.participant_id is None and len(name_parts(sp.name or "")) > 1
    }
    if not combined:
        return 0

    components = {sp_id: joined.speakers_of(sp) for sp_id, sp in combined.items()}

    still_used = {sp.name for sp_id, sp in rows.items() if sp_id not in before}
    new_name_of = {
        old: rows[sp_id].name for sp_id, old in before.items()
        if old and old != rows[sp_id].name and old not in still_used
    }

    def from_its_parts(sp_id: int) -> str:
        old = rows[sp_id].name
        if len(old) > LONGEST_NAME:
            return old
        new = _with_new_names(old, new_name_of)
        return new if len(new) <= LONGEST_NAME else old

    #: Speaker → the joined speakers made of it.
    made_of: dict[int, list[int]] = {}
    for sp_id, parts in components.items():
        for c in parts or ():
            made_of.setdefault(c, []).append(sp_id)

    # Names are read here and written at the end. First those no history decides…
    wanted = {sp_id: from_its_parts(sp_id) for sp_id, parts in components.items() if not parts}
    # …then whoever is made of one that changed, however far up.
    changed = [*before, *(sp_id for sp_id, name in wanted.items() if name != rows[sp_id].name)]
    reached: set[int] = set()
    while changed:
        for outer in made_of.get(changed.pop(), ()):
            if outer not in reached:
                reached.add(outer)
                changed.append(outer)
    waits_for = {sp_id: sum(c in reached for c in components[sp_id]) for sp_id in reached}
    ready = [sp_id for sp_id, n in waits_for.items() if n == 0]
    while ready:
        sp_id = ready.pop()
        composed = name_within_limit([wanted.get(c, rows[c].name) for c in components[sp_id]])
        wanted[sp_id] = from_its_parts(sp_id) if composed is None else composed
        for outer in made_of.get(sp_id, ()):
            waits_for[outer] -= 1
            if waits_for[outer] == 0:
                ready.append(outer)
    # Left waiting: made of themselves, which no join does and a file can say.
    wanted |= {sp_id: from_its_parts(sp_id) for sp_id in reached - wanted.keys()}

    moved = {sp_id: name for sp_id, name in wanted.items() if name != combined[sp_id].name}
    for sp_id, name in moved.items():
        combined[sp_id].name = name
    if moved:
        db.flush()
    return len(moved)
