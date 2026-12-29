"""#2120 — Refresh said *7 coded but not yet rated* where one person was waiting.

It counted everybody whose material has ANY code and who has no score: people whose codes have
no scale, and one whose rating was left out because the coders disagreed, who is counted again
in the message's next part. Waiting is narrower: a code with a scale stands on a passage of
theirs, nobody rated it there, and they have no score. Each test names one way to be coded.
"""
import pytest

from app.models.code import Code
from app.models.code_application import CodeApplication
from app.models.conversation import Conversation
from app.models.participant import Participant
from app.models.project import Project
from app.models.segment import Segment
from app.models.segment_group import SegmentGroup
from app.models.speaker import Speaker
from app.models.user import User
from app.services.magnitude_rollup import EXCLUDED_NO_CODE_CONSENSUS, compute_magnitude_rollup
from app.services.participant_dataset import create_participant_dataset
from app.services.participant_scores import refresh_participant_dataset


class World:
    """Two coders, one code with a scale (its zero is a rating) and one without."""

    def __init__(self, db):
        self.db, self.turns, self.names = db, 0, {}
        db.add(User(id=2, username="Coder B", password_hash=None, coder_type="human"))
        db.add(Project(id=1, name="P", user_id=1))
        db.flush()
        self.talk = Conversation(project_id=1, name="Interview")
        self.scaled = Code(project_id=1, numeric_id=10, name="Adequacy",
                           magnitude_min=-1.0, magnitude_max=1.0, magnitude_step=0.5)
        self.plain = Code(project_id=1, numeric_id=11, name="Barrier")
        db.add_all([self.talk, self.scaled, self.plain])
        db.flush()

    def person(self, name) -> Speaker:
        who = Participant(project_id=1, identifier=name, display_name=name)
        self.db.add(who)
        self.db.flush()
        self.names[who.id] = name
        speaker = Speaker(project_id=1, name=name, participant_id=who.id)
        self.db.add(speaker)
        self.db.flush()
        return speaker

    def turn(self, speaker, *codings, group=None) -> None:
        """One turn; each coding is (code, coder) or (code, coder, rating)."""
        self.turns += 1
        seg = Segment(conversation_id=self.talk.id, speaker_id=speaker.id, text="…",
                      sequence_order=self.turns, group_id=group.id if group else None)
        self.db.add(seg)
        self.db.flush()
        for code, coder, *rating in codings:
            self.db.add(CodeApplication(segment_id=seg.id, code_id=code.id, user_id=coder,
                                        magnitude=rating[0] if rating else None))
        self.db.flush()

    def group(self) -> SegmentGroup:
        group = SegmentGroup(conversation_id=self.talk.id)
        self.db.add(group)
        self.db.flush()
        return group

    def rollup(self, **kw):
        return compute_magnitude_rollup(self.db, 1, **{"coder_ids": None, **kw})

    def waiting(self, **kw) -> set[str]:
        return {self.names[i] for i in self.rollup(**kw).participants_coded_unrated}


@pytest.fixture
def world(db_session):
    return World(db_session)


def test_the_message_counts_one_person_not_everybody_coded(world):
    """The example project's shape, entered where the page enters it."""
    ana, brian, cleo, daniel = map(world.person, ["Ana", "Brian", "Cleo", "Daniel"])
    world.turn(ana, (world.plain, 1))                          # a code nobody can rate
    world.turn(brian, (world.scaled, 1, 0.5), (world.plain, 2))  # rated, and the coders disagree
    world.turn(cleo, (world.scaled, 1, 0.0))                   # scored
    world.turn(daniel, (world.scaled, 1))                      # waiting
    create_participant_dataset(world.db, 1)
    said = refresh_participant_dataset(world.db, 1)
    assert (said.participants_scored, said.participants_coded_unrated) == (1, 1)
    assert said.excluded_ratings == {EXCLUDED_NO_CODE_CONSENSUS: 1}
    assert world.waiting() == {"Daniel"}


def test_a_code_with_no_scale_keeps_nobody_waiting(world):
    ana, dee = world.person("Ana"), world.person("Dee")
    world.turn(ana, (world.plain, 1))
    world.turn(dee, (world.plain, 1), (world.scaled, 1))  # both on one passage
    assert world.waiting() == {"Dee"}


def test_a_rating_left_out_is_said_once(world):
    """Rating again would not help: the coders do not agree that the code applies."""
    brian = world.person("Brian")
    world.turn(brian, (world.scaled, 1, 0.5), (world.plain, 2))
    rollup = world.rollup()
    assert rollup.excluded_ratings == {EXCLUDED_NO_CODE_CONSENSUS: 1}
    assert world.waiting() == set() and rollup.scores == ()


def test_but_another_passage_of_theirs_still_waits(world):
    brian = world.person("Brian")
    world.turn(brian, (world.scaled, 1, 0.5), (world.plain, 2))
    world.turn(brian, (world.scaled, 1), (world.scaled, 2))
    assert world.waiting() == {"Brian"}


def test_a_rating_of_zero_is_a_rating(world):
    cleo = world.person("Cleo")
    world.turn(cleo, (world.scaled, 1, 0.0))
    assert world.waiting() == set() and world.rollup().scores[0].mean == 0


def test_somebody_with_a_score_is_not_waiting_for_another(world):
    """The message gives two groups of people; one person is never in both."""
    cleo = world.person("Cleo")
    second = Code(project_id=1, numeric_id=12, name="Trust",
                  magnitude_min=1.0, magnitude_max=5.0, magnitude_step=1.0)
    world.db.add(second)
    world.db.flush()
    world.turn(cleo, (world.scaled, 1, 1.0))
    world.turn(cleo, (second, 1))
    assert world.waiting() == set()
    assert world.waiting(code_ids=[second.id]) == {"Cleo"}  # asked of that code alone, she is


@pytest.mark.parametrize("ratings, waits", [
    ((0.5, -0.5), True),   # one passage, two answers from one coder: no rating (D22)
    ((None, None), True),
    ((0.5, None), False),
    ((0.5, 0.5), False),
])
def test_a_group_of_turns_waits_as_one_passage(world, ratings, waits):
    ana, group = world.person("Ana"), world.group()
    for rating in ratings:
        world.turn(ana, (world.scaled, 1, rating), group=group)
    assert world.waiting() == ({"Ana"} if waits else set())
    assert bool(world.rollup().scores) is not waits


def test_a_colleagues_rating_does_not_answer_for_a_blind_coder(world):
    """The scope decides whose ratings count, here as in the scores."""
    ana = world.person("Ana")
    world.turn(ana, (world.scaled, 1), (world.scaled, 2, 1.0))
    assert world.waiting() == set()
    assert world.waiting(coder_ids=[1]) == {"Ana"}
