"""#2180 — joined speakers inside joined speakers: a rename and a withdrawal stay quick, and right.

A turn that is itself a joined turn can be joined again, so a joined speaker ("Maria & Sam &
Kai") can stand for another joined speaker. The rename walked down from each of them along every
path, and remembered nothing: a project file made by hand, two joined speakers on each level each
made of the two below, took 2.5 s at 17 levels and doubled with every one after. The whole app
waits meanwhile.

Remembering the answers is not enough, because the NAME doubles as well: 22 levels saved one of
46 MB. A withdrawal composes names too, so it had that half of the fault. Hence `LONGEST_NAME`.

⚠️ The old code does not end at 40 levels. Every test that could meet it runs under `within`.
"""

from __future__ import annotations

import signal
from contextlib import contextmanager

import pytest

from app.models.conversation import Conversation
from app.models.participant import Participant
from app.models.project import Project
from app.models.segment import Segment
from app.models.speaker import Speaker
from app.services import combined_speakers
from app.services.combined_speakers import LONGEST_NAME, rename_combined_speakers
from app.services.withdrawal_redaction import apply_withdrawal

MARIA, SAM, KAI = 1, 2, 3


@contextmanager
def within(seconds: int):
    def too_slow(*_):
        raise AssertionError(f"still running after {seconds} s")

    before = signal.signal(signal.SIGALRM, too_slow)
    signal.alarm(seconds)
    try:
        yield
    finally:
        signal.alarm(0)
        signal.signal(signal.SIGALRM, before)


class World:
    """Maria, Sam and Kai, and joined speakers written straight into the tables, as a project
    file brings them. `joined(name, parts)` is a speaker with one joined turn made of `parts`."""

    def __init__(self, db):
        self.db, self._segment = db, 0
        self._whole: dict[int, int] = {}       # joined speaker → a turn of its, not joined yet
        db.add(Project(id=1, name="p", user_id=1)); db.flush()
        db.add(Conversation(id=1, project_id=1, name="c")); db.flush()
        for i, name in ((MARIA, "Maria"), (SAM, "Sam"), (KAI, "Kai")):
            db.add(Participant(id=i, project_id=1, identifier=f"I{i}", display_name=name)); db.flush()
            db.add(Speaker(id=i, project_id=1, name=name, participant_id=i))
        db.flush()
        self._speaker = KAI

    def _turn(self, speaker: int, **fields) -> int:
        self._segment += 1
        self.db.add(Segment(id=self._segment, conversation_id=1, speaker_id=speaker, text="words",
                            sequence_order=self._segment, **fields))
        return self._segment

    def joined(self, name: str, parts=()) -> int:
        self._speaker += 1
        self.db.add(Speaker(id=self._speaker, project_id=1, name=name)); self.db.flush()
        if parts:
            self.turn_of(self._speaker, parts)
        return self._speaker

    def turn_of(self, speaker: int, parts) -> int:
        """One more joined turn that wears `speaker`. The first part is that speaker's own joined
        turn, joined again, so a withdrawal reaches all the way up."""
        whole = self._turn(speaker, is_merge_result=1); self.db.flush()
        for part in parts:
            if part == parts[0] and part in self._whole:
                self.db.get(Segment, self._whole.pop(part)).merged_into_id = whole
            else:
                self._turn(part, merged_into_id=whole, is_merge_result=int(part > KAI))
        self.db.flush()
        self._whole[speaker] = whole
        return whole

    def pyramid(self, levels: int) -> list[int]:
        """Two joined speakers on each level, each made of the two below. Their names say
        nothing, as in the file that was made to do harm. ⚠️ One of the two takes them in the
        other order: with one name between them a withdrawal makes them one speaker, and
        nothing doubles."""
        pair, made = (MARIA, SAM), []
        for level in range(levels):
            pair = tuple(self.joined(f"{side}{level}a & {side}{level}b", parts)
                         for side, parts in (("l", pair), ("r", pair[::-1])))
            made += pair
        return made

    def name(self, speaker: int) -> str:
        return self.db.get(Speaker, speaker).name

    def rename_maria(self, new: str = "P01") -> int:
        self.db.get(Speaker, MARIA).name = new
        return rename_combined_speakers(self.db, 1, {MARIA: "Maria"})


@pytest.fixture
def world(db_session) -> World:
    return World(db_session)


class TestTwoInTwo:
    def test_forty_levels(self, world):
        made = world.pyramid(40)
        with within(10):
            world.rename_maria()
        names = [world.name(s) for s in made]
        assert names[:4] == ["P01 & Sam", "Sam & P01",
                             "P01 & Sam & Sam & P01", "Sam & P01 & P01 & Sam"]
        assert max(map(len, names)) <= LONGEST_NAME
        # Ten levels fit. The next one's name stands as it was, since nothing in it was hers, and
        # the levels above are composed from that.
        assert [len(n) for n in names[18:20]] == [12 * 2 ** 9 - 3] * 2
        assert names[20:24] == ["l10a & l10b", "r10a & r10b", "l10a & l10b & r10a & r10b",
                                "r10a & r10b & l10a & l10b"]

    def test_the_limit_is_reached_by_composing_and_not_by_a_short_cut(self, world):
        """The names below it are composed in full, up to the last one that fits."""
        made = world.pyramid(16)
        world.rename_maria()
        longest = max(len(world.name(s)) for s in made)
        assert LONGEST_NAME / 2 < longest <= LONGEST_NAME

    def test_a_withdrawal_composes_no_longer_name(self, world):
        """18 levels, where the names came to 4 MB, and never 40: before the fix that is the
        machine's memory."""
        made = world.pyramid(18)
        with within(60):
            apply_withdrawal(world.db, world.db.get(Participant, MARIA))
        world.db.flush(); world.db.expire_all()
        left = [s.name for s in world.db.query(Speaker).filter(Speaker.id.in_(made))]
        assert left and max(map(len, left)) <= LONGEST_NAME
        assert "Withdrawn participant 1 & Sam" in left


class TestManyJoinsInARow:
    def test_a_turn_joined_to_the_next_six_hundred_times(self, world):
        """Maria and Sam in turn, one more turn joined each time: the names hold every step,
        and nobody made this file to do harm."""
        inner, name = MARIA, "Maria"
        made = []
        for step in range(600):
            other, theirs = (SAM, "Sam") if step % 2 == 0 else (MARIA, "Maria")
            name = f"{name} & {theirs}"
            inner = world.joined(name, (inner, other))
            made.append(inner)
        with within(20):
            assert world.rename_maria() == 600
        assert world.name(made[-1]) == name.replace("Maria", "P01")
        assert not [s for s in made if "Maria" in world.name(s)]


class TestWhereTheComposedNameIsTooLong:
    def test_her_name_still_goes_from_the_one_that_is_there(self, world, monkeypatch):
        """The history cannot be used, so the name's own parts are read, as where a history
        decides nothing. Left alone, it would go on saying Maria."""
        monkeypatch.setattr(combined_speakers, "LONGEST_NAME", 20)
        long = world.joined("Sam & Kai & Sam & Kai", (SAM, KAI))
        outer = world.joined("Maria & L", (MARIA, long))
        world.rename_maria("P01 of the second school")
        assert world.name(outer) == "Maria & L"                 # that does not fit either
        world.rename_maria("P01")
        assert world.name(outer) == "P01 & L"

    def test_a_long_name_with_no_history_is_read_part_by_part(self, world):
        """A thousand parts are no deeper than two."""
        name = " & ".join(["Maria", "Sam"] * 500)
        left = world.joined(name)
        assert len(name) < LONGEST_NAME
        world.rename_maria()
        assert world.name(left) == name.replace("Maria", "P01")

    def test_a_name_already_past_the_limit_is_left(self, world):
        """Three million characters, which only a file made by hand holds. Reading them part by
        part would not end."""
        name = " & ".join(["Maria", "Sam"] * 200_000)
        left = world.joined(name)
        with within(10):
            assert world.rename_maria() == 0
        assert world.name(left) == name


class TestWhatIsInsideWhat:
    def test_an_inner_name_read_from_its_parts_reaches_the_outer_one(self, world):
        """Two joined turns wear "Maria & Sam", an old name, and disagree about who was joined,
        so its parts are read. The speaker made of IT is not one of hers by id, and kept
        "Maria" while the inner one lost it."""
        inner = world.joined("Maria & Sam", (KAI, SAM))
        world.turn_of(inner, (KAI, MARIA, SAM))
        outer = world.joined("Maria & Sam & Kai", (inner, KAI))
        assert world.rename_maria() == 2
        assert (world.name(inner), world.name(outer)) == ("P01 & Sam", "P01 & Sam & Kai")

    def test_a_pair_in_a_name_of_three(self, world):
        pair = world.joined("Maria & Sam", (MARIA, SAM))
        lee = world.joined("Lee")
        three = world.joined("Maria & Sam, Kai, & Lee", (pair, KAI, lee))
        left = world.joined("Kai, Maria & Sam, & Lee")          # nothing says what was joined
        world.rename_maria()
        assert world.name(three) == "P01 & Sam, Kai, & Lee"
        assert world.name(left) == "Kai, P01 & Sam, & Lee"

    def test_a_circle_ends(self, world):
        """No join makes one; a file can. Each is made of the other, and of her."""
        one = world.joined("Maria & x1")
        two = world.joined("Maria & x2", (MARIA, one))
        world.turn_of(one, (MARIA, two))
        with within(10):
            world.rename_maria()
        assert (world.name(one), world.name(two)) == ("P01 & x1", "P01 & x2")

    def test_a_person_whose_own_name_holds_an_and(self, world):
        """One speaker of the transcript was "Maria & Co", and is one person."""
        left = world.joined("Maria & Co & Sam")
        world.db.get(Speaker, MARIA).name = "P01"
        assert rename_combined_speakers(world.db, 1, {MARIA: "Maria & Co"}) == 1
        assert world.name(left) == "P01 & Sam"

    def test_nobody_of_hers_inside(self, world):
        """Control: Sam and Kai's, and what was made of it, stay as they are."""
        pair = world.joined("Sam & Kai", (SAM, KAI))
        outer = world.joined("Sam & Kai & Sam", (pair, SAM))
        assert world.rename_maria() == 0
        assert (world.name(pair), world.name(outer)) == ("Sam & Kai", "Sam & Kai & Sam")
