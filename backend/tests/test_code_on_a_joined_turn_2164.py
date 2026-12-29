"""#2164 — a code on a turn joined with somebody else's is blank for each of them, never *Not applied*.

Joining the interviewer's question to a coded answer is ordinary tidying. The joined turn is
nobody's (its speaker is "Ana & Host", linked to no participant), so the participant table lost the
code: *Applied* became *Not applied*, beside *Fully coded: Yes*. The developer's decision
(2026-12-25): blank, with the reason, and *Fully coded* says *No*.

So a cell has four states here, and `Study.column` sees two of them. `says` below reads all four:
the words, "" for a cell that is there and holds no answer (the joined turn), and the person missing
for no cell at all (not finished, or nothing to code).

⚠️ A turn's speaker can be changed by hand after the join, and that is the researcher's word: it is
also the way out the guide gives.
"""

from __future__ import annotations

import asyncio

import pytest

from app.models.analysis_domain import AnalysisDomain, AnalysisDomainMember
from app.models.conversation import Conversation
from app.models.dataset import DatasetRow, DatasetValue
from app.models.metric import MetricDefinition
from app.models.participant import Participant
from app.models.segment import Segment
from app.models.speaker import Speaker
from app.models.user import User
from app.routers.dataset import get_dataset_data, refresh_participants_dataset
from app.schemas.segment import SegmentSplitRange
from app.services import code_variables as cv
from app.services import segment_operations as ops
from app.services.combined_speakers import people_joined_in
from app.services.comparisons import compute_group_comparison
from app.services.metrics import compute_metric
from tests.test_code_variables import DANA, SAM, Study

EMPTY = ""


class Talk(Study):
    """`Study`, and one more interview: Host asks, Ana answers twice, Ben answers once."""

    def __init__(self, db):
        super().__init__(db)
        self.talk = self.add(Conversation(project_id=self.pid, name="Talk"))
        self.said = [
            self.add(Segment(conversation_id=self.talk.id, sequence_order=i, text=f"{who}, turn {i}",
                             speaker_id=self.speakers[who].id))
            for i, who in enumerate(("Host", "Ana", "Host", "Ana", "Ben"))
        ]
        self.where = ("conversation", self.talk.id, self.pid, DANA)
        self.mark(self.talk, self.group, self.diary)
        self.put(self.trust, self.workload)

    def join(self, *turns: Segment) -> Segment:
        merged, _ = ops.merge_segments(self.db, [t.id for t in turns], *self.where)
        self.refresh()
        return self.db.get(Segment, merged.id)

    def says(self, heading="Trust (code)") -> dict[str, str]:
        rows = (
            self.db.query(Participant.identifier, DatasetValue.value_text, DatasetValue.value_numeric)
            .join(DatasetRow, DatasetRow.participant_id == Participant.id)
            .join(DatasetValue, DatasetValue.row_id == DatasetRow.id)
            .filter(DatasetValue.column_id == self.columns()[heading].id).all())
        for _p, words, number in rows:
            assert (words is None) == (number is None), rows
        return {p: words or EMPTY for p, words, _n in rows}

    def finished(self) -> dict[str, str]:
        return self.says("Fully coded")


@pytest.fixture
def talk(db_session) -> Talk:
    return Talk(db_session)


class TestAnaAndTheInterviewer:
    def test_her_only_coded_turn(self, talk):
        talk.apply(talk.trust, talk.said[1])
        talk.refresh()
        assert talk.says() == {"Ana": "Applied", "Ben": "Not applied"}
        joined = talk.join(talk.said[0], talk.said[1])
        assert talk.says() == {"Ana": EMPTY, "Ben": "Not applied"}
        assert talk.finished() == {"Ana": "No", "Ben": "Yes"}
        # Her other codes keep their answers, and nothing is said of the interviewer's own person.
        assert talk.says("Workload (code)") == {"Ana": "Not applied", "Ben": "Not applied"}
        ops.unmerge_segment(talk.db, joined.id, *talk.where)
        talk.refresh()
        assert talk.says() == {"Ana": "Applied", "Ben": "Not applied"}
        assert talk.finished() == {"Ana": "Yes", "Ben": "Yes"}

    def test_a_cut_from_her_turn_into_the_next(self, talk):
        talk.apply(talk.trust, talk.said[1])
        ops.split_segment(talk.db, [
            SegmentSplitRange(segment_id=talk.said[1].id, start_offset=0,
                              end_offset=len(talk.said[1].text)),
            SegmentSplitRange(segment_id=talk.said[2].id, start_offset=0, end_offset=4)], *talk.where)
        talk.refresh()
        assert talk.says() == {"Ana": EMPTY, "Ben": "Not applied"}

    def test_the_code_stands_on_a_turn_of_her_own_too(self, talk):
        for turn in (talk.said[1], talk.said[3]):
            talk.apply(talk.trust, turn)
        talk.join(talk.said[0], talk.said[1])
        assert talk.says()["Ana"] == "Applied"
        assert talk.finished()["Ana"] == "Yes"

    def test_a_joined_turn_without_the_code_changes_nothing(self, talk):
        talk.apply(talk.workload, talk.said[1])
        talk.join(talk.said[0], talk.said[1])
        assert talk.says()["Ana"] == "Not applied"
        assert talk.says("Workload (code)")["Ana"] == EMPTY

    def test_two_turns_of_her_own_joined(self, talk):
        """Control. Host's turn between them is joined away first."""
        talk.apply(talk.trust, talk.said[3])
        talk.said[2].speaker_id = talk.speakers["Ana"].id
        talk.db.flush()
        talk.join(talk.said[2], talk.said[3])
        assert talk.says()["Ana"] == "Applied"


class TestTheResearcherSaysWhoSpoke:
    @pytest.mark.parametrize("who, trust", [
        ("Ana", {"Ana": "Applied", "Ben": "Not applied"}),
        ("Ben", {"Ana": "Not applied", "Ben": "Applied"}),
        ("Host", {"Ana": "Not applied", "Ben": "Not applied"}),
    ])
    def test_one_person(self, talk, who, trust):
        talk.apply(talk.trust, talk.said[1])
        joined = talk.join(talk.said[0], talk.said[1])
        joined.speaker_id = talk.speakers[who].id
        talk.db.flush()
        talk.refresh()
        assert talk.says() == trust
        assert set(talk.finished().values()) == {"Yes"}

    def test_somebody_linked_to_nobody(self, talk):
        """A new speaker, "Dr Lee": the words are not Ana's, by the researcher's own word."""
        talk.apply(talk.trust, talk.said[1])
        joined = talk.join(talk.said[0], talk.said[1])
        joined.speaker_id = talk.add(Speaker(project_id=talk.pid, name="Dr Lee")).id
        talk.db.flush()
        talk.refresh()
        assert talk.says() == {"Ana": "Not applied", "Ben": "Not applied"}

    def test_the_pair_of_two_others(self, talk):
        """Set to "Ben & Cal", which no turn here was ever joined as: the name is all there is."""
        cal = talk.add(Speaker(project_id=talk.pid, name="Cal", participant_id=talk.people["Cal"].id))
        pair = talk.add(Speaker(project_id=talk.pid, name="Ben & Cal"))
        talk.apply(talk.trust, talk.said[1])
        joined = talk.join(talk.said[0], talk.said[1])
        joined.speaker_id = pair.id
        talk.db.flush()
        assert people_joined_in(talk.db, talk.pid, [joined.id]) == {
            joined.id: {talk.people["Ben"].id, cal.participant_id}}


class TestMoreThanTwo:
    def test_two_participants_are_both_blank(self, talk):
        talk.apply(talk.trust, talk.said[3])
        talk.join(talk.said[3], talk.said[4])
        assert talk.says() == {"Ana": EMPTY, "Ben": EMPTY}
        assert talk.finished() == {"Ana": "No", "Ben": "No"}

    def test_a_joined_turn_joined_again(self, talk):
        talk.apply(talk.trust, talk.said[3])
        inner = talk.join(talk.said[2], talk.said[3])
        assert talk.says() == {"Ana": EMPTY, "Ben": "Not applied"}
        talk.join(inner, talk.said[4])
        assert talk.says() == {"Ana": EMPTY, "Ben": EMPTY}

    def test_a_turn_with_no_speaker_joined_with_hers(self, talk):
        """The result has no speaker at all, so only its history says she is in it."""
        talk.apply(talk.trust, talk.said[1])
        talk.said[0].speaker_id = None
        talk.db.flush()
        joined = talk.join(talk.said[0], talk.said[1])
        assert joined.speaker_id is None
        assert talk.says() == {"Ana": EMPTY, "Ben": "Not applied"}

    def test_a_name_and_a_history_that_say_nothing(self, talk):
        """The people of "Zoe & Yan" are nobody here, and turns that wear it disagree about who
        was joined. Then the turn's own history is what is left."""
        talk.apply(talk.trust, talk.said[1])
        joined = talk.join(talk.said[0], talk.said[1])
        other = talk.join(talk.said[3], talk.said[4])
        odd = talk.add(Speaker(project_id=talk.pid, name="Zoe & Yan"))
        joined.speaker_id = other.speaker_id = odd.id
        talk.db.flush()
        ids = {n: talk.people[n].id for n in ("Ana", "Ben")}
        assert people_joined_in(talk.db, talk.pid, [joined.id, other.id]) == {
            joined.id: {ids["Ana"]}, other.id: {ids["Ana"], ids["Ben"]}}
        talk.refresh()
        assert talk.says() == {"Ana": EMPTY, "Ben": "Not applied"}


class TestWhoseCoding:
    def test_the_teams_code_is_the_agreed_one(self, talk):
        """Two people coded the joined turn and only one saw Trust there: it does not stand."""
        joined = talk.join(talk.said[0], talk.said[1])
        talk.apply(talk.trust, joined, user=DANA)
        talk.apply(talk.workload, joined, user=DANA)
        talk.apply(talk.workload, joined, user=SAM)
        talk.refresh()
        assert talk.says()["Ana"] == "Not applied"
        assert talk.says("Workload (code)")["Ana"] == EMPTY

    @pytest.mark.parametrize("whose, trust", [(DANA, "Not applied"), (SAM, EMPTY)])
    def test_one_chosen_coders_own(self, talk, whose, trust):
        joined = talk.join(talk.said[0], talk.said[1])
        talk.apply(talk.trust, joined, user=SAM)
        talk.mark(talk.talk, talk.group, talk.diary, user=whose)
        talk.put(talk.trust, basis=cv.CODE_BASIS_ONE_CODER, coder=whose, user=whose)
        assert talk.says()["Ana"] == trust


class TestTheOtherBlanks:
    def test_not_finished_comes_first(self, talk):
        """As for a code already found (D402): nothing is said of it until her material is done."""
        talk.apply(talk.trust, talk.said[1])
        talk.join(talk.said[0], talk.said[1])
        assert talk.says()["Ana"] == EMPTY
        later = talk.add(Conversation(project_id=talk.pid, name="Later"))
        talk.add(Segment(conversation_id=later.id, sequence_order=0, text="More.",
                         speaker_id=talk.speakers["Ana"].id))
        report = talk.refresh()
        assert "Ana" not in talk.says()
        assert talk.finished()["Ana"] == "No"
        assert report.code_progress.on_a_joined_turn == 0

    def test_whose_only_words_are_in_the_joined_turn(self, talk):
        """Eve has nothing else to code, so *Fully coded* says nothing of her, as before; the
        code's own cell says where it stands."""
        eve = talk.add(Participant(project_id=talk.pid, identifier="Eve"))
        talk.said[1].speaker_id = talk.add(
            Speaker(project_id=talk.pid, name="Eve", participant_id=eve.id)).id
        talk.db.flush()
        talk.apply(talk.trust, talk.said[1])
        talk.join(talk.said[0], talk.said[1])
        assert talk.says()["Eve"] == EMPTY
        assert "Eve" not in talk.finished() and "Eve" not in talk.says("Workload (code)")


class TestWhatIsSaid:
    def test_the_refresh_counts_them(self, talk):
        talk.apply(talk.trust, talk.said[1])
        talk.join(talk.said[0], talk.said[1])
        said = refresh_participants_dataset(
            talk.pid, user=talk.db.get(User, DANA), db=talk.db, include_team=True).code_progress
        # Cal answered no ticked question and Dee is the interviewer: nothing to code.
        assert (said.fully_coded, said.partly, said.unfinished, said.no_material) == (1, 1, 0, 2)
        assert said.on_a_joined_turn == 1

    def test_the_data_view_is_sent_the_empty_cell(self, talk):
        """The page tells the two blanks apart by it (`blankCodeCells`)."""
        talk.apply(talk.trust, talk.said[1])
        talk.join(talk.said[0], talk.said[1])
        page = asyncio.run(get_dataset_data(
            talk.pid, talk.table.id, user=talk.db.get(User, DANA), db=talk.db))
        trust = str(talk.columns()["Trust (code)"].id)
        cells = {r.row_identifier: r.values.get(trust) for r in page.rows}
        assert (cells["Ana"].value_text, cells["Ana"].value_numeric) == (None, None)
        assert cells["Ben"].value_text == "Not applied"
        assert cells["Cal"] is None

    def test_a_second_refresh_writes_nothing(self, talk):
        talk.apply(talk.trust, talk.said[1])
        talk.join(talk.said[0], talk.said[1])
        before = {v.id for v in talk.db.query(DatasetValue)}
        report = talk.refresh()
        assert (report.cells_written, report.cells_cleared) == (0, 0)
        assert {v.id for v in talk.db.query(DatasetValue)} == before

    def test_an_analysis_reads_it_as_no_answer(self, talk):
        """The same as no cell at all: she is in no group of a comparison by the code."""
        for person in ("Eve", "Fay", "Gus"):
            who = talk.add(Participant(project_id=talk.pid, identifier=person))
            voice = talk.add(Speaker(project_id=talk.pid, name=person, participant_id=who.id))
            turn = talk.add(Segment(conversation_id=talk.talk.id, text=person, speaker_id=voice.id,
                                    sequence_order=10 + who.id))
            if person != "Gus":
                talk.apply(talk.trust, turn)
        talk.apply(talk.trust, talk.said[1])
        talk.join(talk.said[0], talk.said[1])
        columns = talk.columns()

        def groups():
            talk.db.expire_all()
            out = compute_group_comparison(
                talk.db, talk.pid, [columns["Workload (code)"].id], [],
                columns["Trust (code)"].id, None, "auto", False)
            return {g["group"]: g["n"] for g in out["rows"][0]["group_stats"]}

        group = talk.add(AnalysisDomain(project_id=talk.pid, name="Both codes"))
        for heading in ("Trust (code)", "Workload (code)"):
            talk.add(AnalysisDomainMember(domain_id=group.id, member_type="column",
                                          member_id=columns[heading].id))

        def charts():
            """How often each answer was given, of how many: the variable, by itself, a group."""
            out = []
            for source, by in ((columns["Trust (code)"], None),
                               (columns["Trust (code)"], columns["Trust (code)"].id), (group, None)):
                kind = "dataset_domain" if source is group else "dataset_column"
                chart = talk.add(MetricDefinition(
                    project_id=talk.pid, name="Share", metric_type="frequency_distribution",
                    config="{}", input_source_type=kind, input_source_id=source.id,
                    grouping_column_id=by))
                out.append(sorted((r.group_value, r.valid_n, r.total_n)
                                  for r in compute_metric(talk.db, chart)))
            return out

        with_the_cell = groups(), charts()
        assert with_the_cell == ({"Applied": 2, "Not applied": 2}, [
            [(None, 4, 4)], [("Applied", 2, 2), ("Not applied", 2, 2)], [(None, 9, 9)]])
        talk.db.query(DatasetValue).filter(DatasetValue.value_text.is_(None)).delete()
        talk.db.flush()
        assert (groups(), charts()) == with_the_cell
