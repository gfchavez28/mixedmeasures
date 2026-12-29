"""The codes on one person's words, and how many people each code was applied to (row 63, D420).

The participant page's two reads (`services/participant_codes.py`). The page says "3 of 8" beside
a code; the code-by-group comparison says it too, so the first class asks BOTH and holds them
equal. The figures in the other classes are worked out by hand from `world`:

                 material                    coded with
  Ana  Teacher   1 turn                      Trust (Dana and Sam); Workload by a MODEL, not counted
  Ben  Teacher   1 turn, 1 diary entry       Trust on both, Workload on the turn (Dana)
  Cal  Principal 2 answers                   Workload on one (Sam), "Unclear" on the other
  Dee  Teacher   only ever the interviewer   nothing: an interviewer's turns are nobody's material
"""
from __future__ import annotations

import pytest
from fastapi import HTTPException

from app.models.dataset import Dataset
from app.models.participant import Participant
from app.models.project import Project
from app.models.segment import Segment
from app.models.user import User
from app.routers import participants as router
from app.schemas.participant import ParticipantCodeCountsResponse, ParticipantCodesResponse
from app.services import participant_codes as pc
from app.services.code_analysis import (
    GroupingColumnError, gather_participant_codes, get_demographic_comparison,
)
from app.services.code_variables import read_material
from tests.test_code_variables import DANA, ROBOT, SAM, study  # noqa: F401


@pytest.fixture
def world(study):  # noqa: F811
    for name, role in (("Ana", "Teacher"), ("Ben", "Teacher"), ("Cal", "Principal"),
                       ("Dee", "Teacher")):
        study.people[name].role = role
    study.apply(study.trust, study.turns["Ana"], DANA)
    study.apply(study.trust, study.turns["Ana"], SAM)
    study.apply(study.workload, study.turns["Ana"], ROBOT)
    study.apply(study.trust, study.turns["Ben"], DANA)
    study.apply(study.workload, study.turns["Ben"], DANA)
    study.apply(study.trust, study.entry, DANA)
    study.apply(study.workload, study.cal_why, SAM)
    study.apply(study.unclear, study.cal_other, SAM)
    study.apply(study.trust, study.turns["Host"], DANA)
    study.db.commit()
    return study


def _person(world, name, coder_ids=None) -> dict:
    out = pc.person_codes(world.db, world.pid, world.people[name].id, coder_ids=coder_ids)
    ParticipantCodesResponse(**out)
    return out


def _counts(world, coder_ids=None) -> dict:
    return pc.codes_by_group(world.db, world.pid, coder_ids=coder_ids)


def _by_name(world, group) -> dict[str, int]:
    names = {world.trust.id: "Trust", world.workload.id: "Workload"}
    return {names[c["code_id"]]: c["people"] for c in group["codes"]}


def _role(counts, role):
    return next((g for g in counts["roles"] if g["role"] == role), None)


def _passages(turns=0, document_segments=0, answers=0):
    return {"turns": turns, "document_segments": document_segments, "answers": answers}


class TestOneAnswerWithTheComparison:
    @pytest.mark.parametrize("coder_ids", [None, [DANA], [SAM]])
    def test_each_role_has_the_comparisons_people_and_counts(self, world, coder_ids):
        world.people["Cal"].role = "Teacher"          # so that both roles have two people
        world.people["Ben"].role = world.people["Dee"].role = "Principal"
        world.answer("Dee", world.why, "I could not say.")
        world.db.flush()
        theirs = get_demographic_comparison(
            world.db, world.pid, group_by_subtype="role", coder_ids=coder_ids)
        mine = _counts(world, coder_ids)
        assert theirs["groups"] == ["Principal", "Teacher"]
        for role in theirs["groups"]:
            group, total = _role(mine, role), theirs["group_totals"][role]
            assert group["people"] == total["participants"] == 2
            assert group["without_coding"] == total["without_coding"]
            here = {c["code_id"]: c["people"] for c in group["codes"]}
            assert here == {
                c["code_id"]: c["by_group"][role]["count"] for c in theirs["codes"]
                if c["by_group"][role]["count"] and c["code_name"] != "Unclear"}

    def test_the_fixture_can_tell_the_scopes_apart(self, world):
        assert len({str(_counts(world, s)["everyone"]) for s in (None, [DANA], [SAM])}) == 3

    def test_a_persons_own_codes_are_the_gathers(self, world):
        gathered = gather_participant_codes(
            world.db, world.pid, conversation_ids=None, document_ids=None, text_column_ids=None,
            exclude_facilitator=True, participant_ids=None, code_ids=None, coder_ids=None,
            layer_scope=None)
        for name, person in world.people.items():
            mine = _person(world, name)
            assert sum(mine["material"].values()) == gathered.person_passages.get(person.id, 0)
            assert {c["code_id"]: sum(c["applied_to"].values()) for c in mine["codes"]} == {
                code: sum(n for p, c, n in gathered.person_codes if (p, c) == (person.id, code))
                for p, code, _n in gathered.person_codes
                if p == person.id and code != world.unclear.id}


class TestOnePerson:
    def test_ben_was_coded_in_two_kinds_of_source(self, world):
        ben = _person(world, "Ben")
        assert ben["material"] == ben["coded"] == _passages(turns=1, document_segments=1)
        assert [(c["code_name"], c["applied_to"]) for c in ben["codes"]] == [
            ("Trust", _passages(turns=1, document_segments=1)),
            ("Workload", _passages(turns=1))]
        assert ben["role"] == "Teacher"

    def test_two_coders_on_one_turn_are_one_turn_and_a_model_is_nobody(self, world):
        ana = _person(world, "Ana")
        assert [(c["code_name"], c["applied_to"]) for c in ana["codes"]] == [
            ("Trust", _passages(turns=1))]

    def test_a_universal_code_is_neither_listed_nor_coding(self, world):
        cal = _person(world, "Cal")
        assert (cal["material"], cal["coded"]) == (_passages(answers=2), _passages(answers=1))
        assert [c["code_name"] for c in cal["codes"]] == ["Workload"]

    def test_the_interviewer_said_nothing_of_their_own(self, world):
        dee = _person(world, "Dee")
        assert (dee["material"], dee["codes"]) == (_passages(), [])

    def test_a_tie_is_in_codebook_order(self, world):
        world.apply(world.trust, world.cal_other, SAM)
        assert [c["code_name"] for c in _person(world, "Cal")["codes"]] == ["Trust", "Workload"]

    def test_a_retired_code_is_not_listed(self, world):
        world.trust.is_active = False
        world.db.flush()
        assert [c["code_name"] for c in _person(world, "Ben")["codes"]] == ["Workload"]
        assert _by_name(world, _counts(world)["everyone"]) == {"Workload": 2}

    def test_a_merged_away_turn_and_a_non_answer_are_not_material(self, world):
        kept = world.add(Segment(conversation_id=world.group.id, sequence_order=9, text="Joined.",
                                 speaker_id=world.speakers["Host"].id))
        world.turns["Ana"].merged_into_id = kept.id
        world.cal_why.value_text = "N/A"
        world.db.flush()
        assert _person(world, "Ana")["material"] == _passages()
        assert _person(world, "Cal")["material"] == _passages(answers=1)


class TestTheGroups:
    def test_everyone_and_the_roles_with_two_people_or_more(self, world):
        counts = _counts(world)
        assert counts["everyone"]["people"] == 3                    # Dee has nothing to code
        assert _by_name(world, counts["everyone"]) == {"Trust": 2, "Workload": 2}
        assert [g["role"] for g in counts["roles"]] == ["Teacher"]  # one principal: no group
        assert _role(counts, "Teacher")["people"] == 2
        assert _by_name(world, _role(counts, "Teacher")) == {"Trust": 2, "Workload": 1}
        assert [c["code_name"] for c in counts["codes"]] == ["Trust", "Workload"]

    def test_one_person_with_material_is_nobody_to_compare_with(self, world):
        for name in ("Ana", "Ben"):
            world.speakers[name].participant_id = None
        world.diary.participant_id = None
        world.db.flush()
        counts = _counts(world)
        assert (counts["everyone"], counts["roles"]) == (None, [])

    def test_a_code_on_a_turn_and_a_document_is_one_person(self, world):
        """Ben has Trust in both: counted per kind of source it would be 3 of 3."""
        assert _by_name(world, _counts(world)["everyone"])["Trust"] == 2


class TestWhileColleaguesCodingIsHidden:
    def test_the_codes_are_the_viewers_and_the_material_is_not_narrowed(self, world):
        sam = _person(world, "Ben", [SAM])
        assert (sam["material"], sam["coded"], sam["codes"]) == (
            _passages(turns=1, document_segments=1), _passages(), [])
        assert [c["code_name"] for c in _person(world, "Ben", [DANA])["codes"]] == [
            "Trust", "Workload"]

    def test_the_counts_are_the_viewers_and_say_who_is_uncoded(self, world):
        everyone = _counts(world, [DANA])["everyone"]
        assert (everyone["people"], everyone["without_coding"]) == (3, 1)     # Cal
        assert _by_name(world, everyone) == {"Trust": 2, "Workload": 1}
        assert _counts(world)["everyone"]["without_coding"] == 0

    def test_a_role_worked_out_from_ratings_is_withheld(self, world, monkeypatch):
        asked = []

        def refuse(_db, _pid, subtype, *, blind_scope):
            asked.append((subtype, blind_scope))
            raise GroupingColumnError("hidden", 409)

        monkeypatch.setattr(pc, "_build_participant_group_map", refuse)
        assert _person(world, "Ben", [SAM])["role"] is None
        assert _counts(world, [SAM])["roles"] == []
        assert asked == [("role", [SAM])] * 2


class TestWhatIsFinished:
    def test_nothing_is_until_every_source_is_marked(self, world):
        assert _person(world, "Ben")["finished_code_ids"] == []
        world.mark(world.group)
        assert _person(world, "Ana")["finished_code_ids"] == [world.trust.id, world.workload.id]
        assert _person(world, "Ben")["finished_code_ids"] == []        # the diary is not
        world.mark(world.diary)
        assert _person(world, "Ben")["finished_code_ids"] == [world.trust.id, world.workload.id]

    def test_a_code_made_after_the_marks_is_not(self, world):
        world.mark(world.group)
        late = world.code("Late")
        assert late.id not in _person(world, "Ana")["finished_code_ids"]
        assert world.trust.id in _person(world, "Ana")["finished_code_ids"]

    def test_a_colleagues_mark_is_not_told_to_a_blind_viewer(self, world):
        world.mark(world.group, user=DANA)
        assert _person(world, "Ana", [SAM])["finished_code_ids"] == []
        assert _person(world, "Ana", [DANA])["finished_code_ids"] != []
        assert _person(world, "Ana", [SAM, DANA])["finished_code_ids"] == []

    def test_the_sources_asked_about_are_the_participant_tables(self, world, monkeypatch):
        """`read_material` is what *Fully coded* is asked of; this read finds its own."""
        seen = {}
        monkeypatch.setattr(pc, "_finished", lambda _db, _pid, who, sources, *_a: (
            seen.__setitem__(who, frozenset(sources)) or []))
        world.answer("Ben", world.why, "Also this.")
        for name in world.people:
            _person(world, name)
        table = read_material(world.db, world.pid, [world.why.id, world.other.id])
        assert {who: s for who, s in seen.items() if s} == table
        assert len(table) == 3


class TestTheRoutes:
    def _user(self, world):
        return world.db.get(User, 1)

    def test_a_person_of_another_project_is_not_found(self, world):
        other = world.add(Project(name="Other", user_id=1))
        stranger = world.add(Participant(project_id=other.id, identifier="X"))
        with pytest.raises(HTTPException) as refused:
            router.get_participant_codes(world.pid, stranger.id, self._user(world), world.db)
        assert refused.value.status_code == 404

    def test_the_scope_reaches_both_reads(self, world):
        person = world.people["Ben"].id
        args = (self._user(world), world.db)
        assert router.get_participant_codes(world.pid, person, *args)["codes"]
        assert not router.get_participant_codes(
            world.pid, person, *args, coder_ids=str(SAM))["codes"]
        counts = router.get_participant_code_counts(world.pid, *args, coder_ids=str(SAM))
        assert ParticipantCodeCountsResponse(**counts).everyone.without_coding == 1   # Ben

    def test_it_says_when_the_roles_come_from_an_out_of_date_table(self, world, monkeypatch):
        """#2036: asked of the columns the roles are read from, and of those alone."""
        role = world.question("Role", 5)
        asked = []
        monkeypatch.setattr(router, "comparison_grouping_columns", lambda *a: [role])
        monkeypatch.setattr(router, "reads_out_of_date_table",
                            lambda _db, _pid, *, column_ids: asked.append(column_ids) or True)
        out = router.get_participant_code_counts(world.pid, self._user(world), world.db)
        assert out["participant_table_out_of_date"] is True
        assert asked == [[role.id]]


def test_one_persons_read_does_not_grow_with_everybody_elses_turns(world):
    """Asked each time somebody is opened: it seeks from the person's own speakers
    (0.015 s on 600,300 turns, 2026-12-22). Counted in SQLite's steps, never in seconds."""
    connection = world.db.connection().connection.driver_connection

    def steps() -> int:
        world.db.flush()
        n = 0

        def tick():
            nonlocal n
            n += 1

        connection.set_progress_handler(tick, 10)
        try:
            _person(world, "Ana")
        finally:
            connection.set_progress_handler(None, 0)
        return n

    before = steps()
    world.db.add_all([
        Segment(conversation_id=world.group.id, sequence_order=100 + i, text="More.",
                speaker_id=world.speakers["Ben"].id) for i in range(3000)])
    assert before > 0
    assert steps() < before * 2
    assert world.db.query(Dataset).count() == 1
