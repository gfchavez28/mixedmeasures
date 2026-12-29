"""*Compare scores by this code* (ROADMAP row 62, session 4; D407): the way in from a code.

Two reads the pages decide on. For ONE code: the variable that answers for it, whether that is out
of date, and who has an answer. For a grouping variable: which datasets' scores it can compare, its
groups in each, and why not. Each claim is held to the comparison itself, which is the oracle.
"""
import pytest
from fastapi import HTTPException

from app.models.code_application import CodeApplication
from app.models.code_equivalence_group import CodeEquivalenceGroup
from app.models.dataset import ColumnType
from app.models.segment import Segment
from app.models.user import User
from app.routers.code_variables import preview_code_variables, set_code_variables
from app.routers.comparisons import group_comparison_datasets
from app.schemas.code_variable import CodeVariablesUpdate
from app.services import code_variables as cv
from app.services import comparable_scores as cs
from app.services import participant_scores as ps
from app.services.comparisons import compute_group_comparison
from tests.test_code_variables import DANA, SAM, Study
from tests.test_people_grouping_d410 import Interviews


@pytest.fixture
def study(db_session):
    return Study(db_session)


def _for(study, code, *chosen, door=preview_code_variables, user=DANA, include_team=True, **choice):
    return door(
        study.pid, CodeVariablesUpdate(code_ids=[c.id for c in chosen], question_ids=[], **choice),
        user=study.db.get(User, user), db=study.db, include_team=include_team,
        for_code=code if isinstance(code, int) else code.id)


def _all_marked(study, codes=None):
    study.mark(study.group, study.diary, codes=codes)


class TestOneCode:
    def test_a_code_with_no_variable_joins_the_choice_and_says_who_has_an_answer(self, study):
        _all_marked(study)
        said = _for(study, study.trust)
        assert (said.column_id, said.columns_added) == (None, 2)       # with *Fully coded*
        assert said.code_ids == [study.trust.id]
        assert (said.progress.fully_coded, said.progress.unfinished) == (2, 0)

    def test_saving_gives_its_variable_and_keeps_the_codes_already_chosen(self, study):
        _all_marked(study)
        study.put(study.workload)
        saved = _for(study, study.trust, study.workload, door=set_code_variables)
        assert saved.column_id == study.columns()["Trust (code)"].id
        assert "Workload (code)" in study.columns()
        assert _for(study, study.trust, study.workload, study.trust).column_id == saved.column_id

    def test_a_code_newer_than_the_marks_has_nobody_while_the_others_keep_theirs(self, study):
        """The plan asked only when NOTHING was marked, which would have landed on an empty page."""
        _all_marked(study)
        study.put(study.trust)
        late = study.code("Late")
        said = _for(study, late, study.trust)
        assert (said.progress.fully_coded, said.progress.partly, said.progress.unfinished) == (0, 0, 2)
        assert {(s.source_type, s.source_id) for s in said.unfinished} == {
            ("conversation", study.group.id), ("document", study.diary.id)}

    def test_and_a_newer_code_beside_it_does_not_hold_this_one_back(self, study):
        _all_marked(study)
        late = study.code("Late")
        study.put(study.trust, late)
        assert study.preview(study.trust, late).progress.fully_coded == 0      # every chosen code
        assert _for(study, study.trust, study.trust, late).progress.fully_coded == 2

    @pytest.mark.parametrize("asked", ["Trust", "Faith"])
    def test_a_synonym_is_answered_by_its_groups_variable_and_gains_no_second(self, study, asked):
        faith = study.code("Faith")
        _all_marked(study, [study.trust, study.workload, faith])
        study.put(study.trust)
        group = study.add(CodeEquivalenceGroup(project_id=study.pid, label="Trust",
                                               canonical_code_id=faith.id))
        study.trust.code_equivalence_group_id = faith.code_equivalence_group_id = group.id
        study.db.commit()
        said = _for(study, {"Trust": study.trust, "Faith": faith}[asked], study.trust)
        assert said.column_id == study.columns()["Trust (code)"].id
        assert (said.columns_added, said.code_ids) == (0, [study.trust.id])

    def test_each_of_two_synonyms_keeps_the_variable_it_had_before_they_were_grouped(self, study):
        faith = study.code("Faith")
        study.put(study.trust, faith)
        group = study.add(CodeEquivalenceGroup(project_id=study.pid, label="Trust"))
        study.trust.code_equivalence_group_id = faith.code_equivalence_group_id = group.id
        study.db.commit()
        for code in (study.trust, faith):
            assert (_for(study, code, study.trust, faith).column_id
                    == study.columns()[f"{code.name} (code)"].id)

    def test_coding_since_the_refresh_is_said_and_saving_again_brings_it_in(self, study):
        _all_marked(study)
        study.put(study.trust)
        assert _for(study, study.trust, study.trust).out_of_date is False
        study.apply(study.trust, study.turns["Ana"])
        ps.mark_participant_scores_stale(study.db, study.pid)
        study.db.commit()
        assert _for(study, study.trust, study.trust).out_of_date is True
        assert study.column("Trust (code)")["Ana"] == "Not applied"
        _for(study, study.trust, study.trust, door=set_code_variables)
        assert study.column("Trust (code)")["Ana"] == "Applied"
        assert _for(study, study.trust, study.trust).out_of_date is False

    def test_a_universal_and_an_inactive_code_are_refused_in_the_windows_words(self, study):
        assert "cannot be a variable" in _for(study, study.unclear).refusal
        study.trust.is_active = False
        study.db.commit()
        assert "is inactive" in _for(study, study.trust).refusal

    @pytest.mark.parametrize("door", [preview_code_variables, set_code_variables])
    def test_another_projects_code_is_not_found(self, study, db_session, door):
        other = Study(db_session, name="Other")
        with pytest.raises(HTTPException) as refused:
            _for(study, other.trust, door=door)
        assert refused.value.status_code == 404

    def test_a_blind_viewer_is_not_told_who_has_an_answer(self, study):
        _all_marked(study)
        said = _for(study, study.trust, include_team=False, user=SAM)
        assert (said.progress, said.unfinished, said.partly_finished) == (None, None, None)


def _ask(talks, grouping, second=None, **kw):
    said = group_comparison_datasets(
        talks.pid, grouping, user=talks.db.get(User, DANA), db=talks.db,
        grouping_column_id_2=second, **kw)
    return {d.dataset_id: d for d in said.datasets}


def _compared(talks, column, grouping):
    """What the comparison itself says: {group: n}, and how many rows it tested."""
    found = compute_group_comparison(talks.db, talks.pid, [column.id], [], grouping, None, "auto", False)
    sizes = {s["group"]: s["n"] for row in found["rows"] for s in row["group_stats"]}
    return sizes, sum(row["test"] is not None for row in found["rows"])


class TestWhichScores:
    def test_the_groups_are_the_comparisons_own(self, db_session):
        talks = Interviews(db_session, n=20, unfinished=4)
        survey = talks.sheet("Survey", strangers=3)
        said = _ask(talks, talks.by_trust)[survey.id]
        sizes, tested = _compared(talks, survey.score, talks.by_trust)
        assert {g.name: g.records for g in said.groups} == sizes == {"Applied": 8, "Not applied": 8}
        assert (said.reason, said.single, said.score_ids) == (None, [], [survey.score.id])
        assert tested == 1

    def test_a_group_of_one_is_named_because_nothing_will_be_tested(self, db_session):
        talks = Interviews(db_session, n=20)
        survey = talks.sheet("Survey", who=[0, 2, 4, 6, 1])
        said = _ask(talks, talks.by_trust)[survey.id]
        assert (said.reason, said.single) == (None, ["Applied"])
        assert _compared(talks, survey.score, talks.by_trust)[1] == 0

    @pytest.mark.parametrize("who,strangers,reason", [
        ([0, 2, 4], 0, cs.ONE_GROUP), ([], 5, cs.NOT_LINKED), ([0, 1], 4, cs.NO_ANSWER)])
    def test_each_reason_is_the_one_that_is_true(self, db_session, who, strangers, reason):
        talks = Interviews(db_session, n=20, unfinished=2 if reason == cs.NO_ANSWER else 0)
        survey = talks.sheet("Survey", who=who, strangers=strangers)
        assert _ask(talks, talks.by_trust)[survey.id].reason == reason

    def test_a_surveys_own_variable_compares_its_own_scores_alone(self, db_session):
        talks = Interviews(db_session, n=12)
        spring, autumn = talks.sheet("Spring"), talks.sheet("Autumn")
        grade = talks.words(spring, "Grade", lambda k: str(8 + k % 5))
        said = _ask(talks, grade)
        assert said[autumn.id].reason == cs.OTHER_DATASET
        assert said[spring.id].reason is None
        # Numbers in their own order (#406), a few named and all counted.
        assert [g.name for g in said[spring.id].groups] == ["8", "9", "10", "11"]
        assert said[spring.id].group_count == 5

    def test_scores_only_and_never_the_grouping_variable(self, db_session):
        talks = Interviews(db_session, n=12)
        survey = talks.sheet("Survey")
        talks.column(survey, "Returned", ColumnType.BINARY)
        rating = talks.column(survey, "How often", ColumnType.ORDINAL)
        talks.db.commit()
        assert _ask(talks, talks.by_trust)[survey.id].score_ids == [survey.score.id, rating.id]
        assert _ask(talks, rating.id)[survey.id].score_ids == [survey.score.id]

    def test_a_codes_own_rating_is_not_offered_by_that_code(self, db_session):
        """It exists only for people the code was applied to: one group, whatever is chosen."""
        talks = Interviews(db_session, n=12)
        for code in (talks.trust, talks.workload):
            code.magnitude_min, code.magnitude_max = 1, 5
        for application in talks.db.query(CodeApplication).filter_by(code_id=talks.trust.id):
            application.magnitude = 2 + application.id % 3
        for i, (_, talk) in enumerate(talks.folk):
            turn = talks.db.query(Segment).filter_by(conversation_id=talk.id).one()
            talks.apply(talks.workload, turn, magnitude=1 + i % 4)
        talks.refresh()
        columns = talks.columns()
        own, other = columns["Trust (score)"], columns["Workload (score)"]
        offered = _ask(talks, talks.by_trust)[talks.people_table.id].score_ids
        assert other.id in offered and own.id not in offered
        assert _compared(talks, own, talks.by_trust)[1] == 0
        assert _compared(talks, other, talks.by_trust)[1] == 1

    def test_a_second_variable_is_asked_with_the_first(self, db_session):
        talks = Interviews(db_session, n=12)
        survey = talks.sheet("Survey")
        shift = talks.words(survey, "Shift", lambda k: ("Day", "Night")[(k // 2) % 2])
        assert _ask(talks, talks.by_trust, shift)[survey.id].group_count == 4

    def test_a_blind_viewer_is_told_nothing_of_a_colleagues_coding(self, db_session):
        talks = Interviews(db_session, n=12)
        talks.sheet("Survey")
        said = group_comparison_datasets(
            talks.pid, talks.by_trust, user=talks.db.get(User, SAM), db=talks.db, coder_ids=str(SAM))
        assert (said.withheld, said.datasets) == (True, [])

    def test_nor_offered_a_score_that_holds_it(self, db_session):
        talks = Interviews(db_session, n=12)
        talks.trust.magnitude_min, talks.trust.magnitude_max = 1, 5
        for application in talks.db.query(CodeApplication).filter_by(code_id=talks.trust.id):
            application.magnitude = 2
        talks.refresh()
        role = talks.role(lambda who: "Lead" if who < "P06" else "Staff")
        score = talks.columns()["Trust (score)"].id
        assert score in _ask(talks, role)[talks.people_table.id].score_ids
        blind = group_comparison_datasets(
            talks.pid, role, user=talks.db.get(User, SAM), db=talks.db, coder_ids=str(SAM))
        assert not blind.withheld
        assert score not in {s for d in blind.datasets for s in d.score_ids}

    def test_a_small_group_beside_two_big_ones_stops_no_test(self, db_session):
        talks = Interviews(db_session, n=12)
        survey = talks.sheet("Survey")
        shift = talks.words(survey, "Shift", lambda k: "Night" if k == 0 else ("Day", "Late")[k % 2])
        assert _ask(talks, shift)[survey.id].single == []
        assert _compared(talks, survey.score, shift)[1] == 1

    def test_another_projects_variable_is_not_found(self, db_session):
        talks, other = Interviews(db_session, n=4), Interviews(db_session, n=4)
        with pytest.raises(HTTPException) as refused:
            _ask(talks, other.by_trust)
        assert refused.value.status_code == 404

    def test_the_client_has_words_for_every_reason(self):
        from pathlib import Path
        words = (Path(__file__).resolve().parents[2] / "frontend/src/lib/comparable-scores.ts").read_text()
        declared = words.split("export type NotComparable =")[1].split("\n\n")[0]
        assert {w.strip(" '\n") for w in declared.split("|") if w.strip()} == set(cs.REASONS)
