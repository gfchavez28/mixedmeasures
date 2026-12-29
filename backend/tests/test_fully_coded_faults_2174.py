"""#2174, #2175, #2176 — three ways the participant table said something false about a person.

- #2174: a chosen code merged into another, or retired, is in no list a mark makes from then on, so
  *Fully coded* read *No* for everybody and marking again changed nothing.
- #2175: an answer that begins to count when the no-response list is shortened was covered by the
  marks made before it, so its person read *Not applied*.
- #2176: a colleague's older copy still has apart two codes merged here. Its codings landed on the
  retired one while marks went on covering the other, so a person they had coded read *Not applied*.

The world is `test_code_variables.Study`. DANA is the caller; SAM the colleague.
"""
import asyncio
import json
from datetime import timedelta

import pytest

from app.models.audit import AuditEntry
from app.models.code import Code
from app.models.code_application import CodeApplication
from app.models.coding_mark import CodingMark
from app.models.dataset import DatasetValue
from app.models.text_coding_config import DEFAULT_TREAT_AS_EMPTY
from app.models.user import User
from app.routers import codes as codes_router
from app.routers.text_coding import update_config
from app.schemas.code import CodeUpdate
from app.schemas.text_coding import TextCodingConfigUpdate
from app.services import coding_marks as cm
from app.services import project_portability as pp
from app.services.codes_merged_here import survivors
from tests.test_code_variables import DANA, DAY, SAM, Study, _export

YES = {"Ana": "Yes", "Ben": "Yes"}


@pytest.fixture
def study(db_session):
    return Study(db_session)


def merge_codes(study, source, target, *, delete=False):
    asyncio.run(codes_router.merge_codes(
        study.pid, source.id, target.id, delete_source=delete,
        user=study.db.get(User, DANA), db=study.db))


def switch(study, code, on: bool):
    asyncio.run(codes_router.update_code(
        study.pid, code.id, CodeUpdate(is_active=on), user=study.db.get(User, DANA), db=study.db))


def press(study, *sources, user=DANA):
    """The button, today: the codes and the list as they are now."""
    kinds = {"conversations": cm.CONVERSATION, "documents": cm.DOCUMENT, "dataset_columns": cm.QUESTION}
    cm.set_marks(study.db, study.pid, user,
                 [cm.Source(kinds[s.__tablename__], s.id) for s in sources], marked=True)


def no_response(study, words: list[str] | None):
    asyncio.run(update_config(
        study.pid, TextCodingConfigUpdate(treat_as_empty=words),
        user=study.db.get(User, DANA), db=study.db))


# ── #2174 ────────────────────────────────────────────────────────────────────


class TestACodeThatIsNoLongerInUse:
    @pytest.fixture
    def finished(self, study):
        study.apply(study.trust, study.turns["Ana"])
        study.mark(study.group, study.diary)
        study.put(study.trust, study.workload)
        assert study.column("Fully coded") == YES
        return study

    @pytest.mark.parametrize("again", [False, True])
    def test_a_merge_of_two_chosen_codes_keeps_everybody_fully_coded(self, finished, again):
        merge_codes(finished, finished.trust, finished.workload)
        if again:
            press(finished, finished.group, finished.diary)
        finished.refresh()
        assert finished.column("Fully coded") == YES
        assert finished.column("Workload (code)") == {"Ana": "Applied", "Ben": "Not applied"}
        assert finished.column("Trust (code)") == {}, "its coding is the other code's now"

    def test_one_retired_by_hand_does_too_when_the_sources_are_marked_again(self, finished):
        switch(finished, finished.trust, False)
        press(finished, finished.group, finished.diary)
        finished.refresh()
        assert finished.column("Fully coded") == YES
        assert finished.column("Trust (code)") == {}

    def test_and_waits_for_it_again_once_it_is_brought_back(self, finished):
        switch(finished, finished.trust, False)
        press(finished, finished.group, finished.diary)
        switch(finished, finished.trust, True)
        finished.refresh()
        assert finished.column("Fully coded") == {"Ana": "No", "Ben": "No"}

    def test_a_code_in_use_still_holds_everybody_back(self, finished):
        """The other side: only a code nobody CAN look for is not waited for."""
        merge_codes(finished, finished.trust, finished.workload)
        late = finished.code("Late")
        finished.put(finished.trust, finished.workload, late)
        assert finished.column("Fully coded") == {"Ana": "No", "Ben": "No"}

    def test_a_synonym_group_with_a_member_in_use_is_waited_for(self, study):
        """The column names the retired member; the group's other member is still looked for."""
        from app.models.code_equivalence_group import CodeEquivalenceGroup
        faith = study.code("Faith")
        group = study.add(CodeEquivalenceGroup(
            project_id=study.pid, label="Trust", canonical_code_id=study.trust.id))
        study.trust.code_equivalence_group_id = faith.code_equivalence_group_id = group.id
        study.db.flush()
        study.put(study.trust)
        switch(study, study.trust, False)
        study.refresh()
        assert study.column("Fully coded") == {"Ana": "No", "Ben": "No"}
        press(study, study.group, study.diary)
        study.refresh()
        assert study.column("Fully coded") == YES

    def test_when_no_chosen_code_is_in_use_there_is_nothing_to_be_finished_with(self, study):
        study.mark(study.group, study.diary)
        study.put(study.trust)
        merge_codes(study, study.trust, study.workload)
        study.refresh()
        assert study.column("Fully coded") == {} == study.column("Trust (code)")

    def test_the_window_counts_as_the_table_does_and_blames_no_source(self, finished):
        merge_codes(finished, finished.trust, finished.workload)
        press(finished, finished.group, finished.diary)
        said = finished.preview(finished.trust, finished.workload)
        report = finished.refresh()
        assert (said.progress.fully_coded, said.progress.partly, said.progress.unfinished) == (2, 0, 0)
        assert (said.unfinished, said.partly_finished) == ([], [])
        assert finished.get().progress == said.progress
        assert finished.column("Fully coded") == YES and report is not None

    def test_people_left_with_only_the_retired_codes_answer_are_unfinished_not_partly(self, study):
        """An old mark listed Trust alone; Trust is retired, Workload is new to them."""
        study.mark(study.group, study.diary, codes=[study.trust])
        study.put(study.trust, study.workload)
        switch(study, study.trust, False)
        said = study.preview(study.trust, study.workload)
        assert (said.progress.partly, said.progress.unfinished) == (0, 2)
        assert {s.source_id for s in said.unfinished} == {study.group.id, study.diary.id}
        assert said.partly_finished == []


# ── #2175 ────────────────────────────────────────────────────────────────────


@pytest.fixture
def none_said(study):
    """Cal's only answer to *Why?* is "None", which the standard list counts as no answer. Dee
    gave a real one. Ben's "N/A" stays on every list here, so it is never one to check. Dana has
    read the question and marked it."""
    assert {"None", "N/A"} <= set(DEFAULT_TREAT_AS_EMPTY)
    study.db.get(DatasetValue, study.cal_why.id).value_text = " None "
    study.answer("Dee", study.why, "It was fair.")
    study.answer("Ben", study.why, "N/A")
    study.db.flush()
    press(study, study.why)
    study.put(study.trust, questions=[study.why])
    assert study.column("Trust (code)") == {"Dee": "Not applied"}
    return study


class TestAWordTakenOffTheNoResponseList:
    WITHOUT = [w for w in DEFAULT_TREAT_AS_EMPTY if w != "None"]

    def test_the_answer_nobody_read_is_blank_and_the_others_stay(self, none_said):
        no_response(none_said, self.WITHOUT)
        assert none_said.table.managed_stale
        none_said.refresh()
        assert none_said.column("Trust (code)") == {"Dee": "Not applied"}
        assert none_said.column("Fully coded") == {"Ana": "No", "Ben": "No", "Cal": "No", "Dee": "Yes"}

    def test_the_button_says_there_is_an_answer_to_check(self, none_said):
        def to_check():
            return [m.new_answers for m in cm.marks_of_coder(none_said.db, none_said.pid, DANA)]
        assert to_check() == [0]
        no_response(none_said, self.WITHOUT)
        assert to_check() == [1]
        press(none_said, none_said.why)
        assert to_check() == [0]
        none_said.refresh()
        assert none_said.column("Trust (code)") == {"Cal": "Not applied", "Dee": "Not applied"}

    def test_putting_the_word_back_undoes_it(self, none_said):
        no_response(none_said, self.WITHOUT)
        no_response(none_said, None)
        none_said.refresh()
        assert none_said.column("Trust (code)") == {"Dee": "Not applied"}
        assert "Cal" not in none_said.column("Fully coded"), "nothing of theirs to read"
        assert [m.new_answers for m in cm.marks_of_coder(none_said.db, none_said.pid, DANA)] == [0]

    def test_a_longer_list_takes_nothing_from_a_mark(self, none_said):
        no_response(none_said, [*DEFAULT_TREAT_AS_EMPTY, "Nope"])
        none_said.refresh()
        assert none_said.column("Trust (code)") == {"Dee": "Not applied"}
        assert [m.new_answers for m in cm.marks_of_coder(none_said.db, none_said.pid, DANA)] == [0]

    def test_an_answer_added_late_and_newly_counted_is_one_answer(self, none_said):
        none_said.answer("Ana", none_said.why, "None",
                         at=cm.marks_of_coder(none_said.db, none_said.pid, DANA)[0].marked_at + timedelta(hours=1))
        no_response(none_said, self.WITHOUT)
        assert [m.new_answers for m in cm.marks_of_coder(none_said.db, none_said.pid, DANA)] == [2]

    def test_a_colleagues_mark_made_under_the_shorter_list_covers_it(self, none_said):
        no_response(none_said, self.WITHOUT)
        press(none_said, none_said.why, user=SAM)
        none_said.refresh()
        assert none_said.column("Trust (code)") == {"Cal": "Not applied", "Dee": "Not applied"}

    def test_the_window_shows_what_a_tick_would_do(self, none_said):
        no_response(none_said, self.WITHOUT)
        before = none_said.preview(none_said.trust, questions=[none_said.why])
        ticked = none_said.preview(none_said.trust, questions=[none_said.why], mark=[none_said.why])
        assert (before.progress.fully_coded, ticked.progress.fully_coded) == (1, 2)

    def test_a_conversations_mark_keeps_no_list(self, none_said):
        press(none_said, none_said.group)
        held = {m.conversation_id is not None: m.non_answers for m in none_said.db.query(CodingMark)}
        assert held[True] is None and json.loads(held[False]) == DEFAULT_TREAT_AS_EMPTY

    def test_a_mark_with_no_list_is_read_as_the_standard_one(self, none_said):
        none_said.db.query(CodingMark).update({"non_answers": None})
        no_response(none_said, self.WITHOUT)
        none_said.refresh()
        assert "Cal" not in none_said.column("Trust (code)")


class TestTheListTravelsWithTheMark:
    @pytest.fixture(autouse=True)
    def _backups(self, tmp_path, monkeypatch):
        (tmp_path / "backups").mkdir()
        monkeypatch.setattr(pp, "get_backup_dir", lambda: tmp_path / "backups")

    def test_a_colleague_whose_copy_skipped_the_word_has_not_read_it(self, none_said, tmp_path):
        """Their list still has "None"; the one here has lost it since."""
        s = none_said
        s.db.query(CodingMark).delete()
        press(s, s.why, user=SAM)
        path = _export(s, tmp_path)
        s.db.query(CodingMark).delete()
        no_response(s, TestAWordTakenOffTheNoResponseList.WITHOUT)
        merge_file(s, path, tmp_path)
        s.refresh()
        assert s.column("Trust (code)") == {"Dee": "Not applied"}

    @pytest.mark.parametrize("first", ["standard", "shorter"])
    def test_two_marks_of_one_person_join_only_if_the_earlier_read_as_much(self, study, first):
        """The codes of an earlier mark were looked for in the answers ITS list let through."""
        shorter = TestAWordTakenOffTheNoResponseList.WITHOUT
        lists = [DEFAULT_TREAT_AS_EMPTY, shorter] if first == "standard" else [shorter, DEFAULT_TREAT_AS_EMPTY]
        source = cm.Source(cm.QUESTION, study.why.id)
        for codes, at, words in zip(({study.trust.id}, {study.workload.id}), (DAY, DAY + timedelta(days=1)), lists):
            cm._combine(study.db, study.pid, DANA, source, at, frozenset(codes), DEFAULT_TREAT_AS_EMPTY, words)
        mark, = study.db.query(CodingMark)
        joined = {study.trust.id, study.workload.id}
        assert cm.parse_code_ids(mark.code_ids) == ({study.workload.id} if first == "standard" else joined)
        assert json.loads(mark.non_answers) == lists[1]

    def test_the_same_mark_again_is_the_same_mark(self, none_said, tmp_path):
        path = _export(none_said, tmp_path)
        report = merge_file(none_said, path, tmp_path)
        assert (report["coding_marks_added"], report["coding_marks_updated"],
                report["coding_marks_duplicates_skipped"]) == (0, 0, 1)


# ── #2176 ────────────────────────────────────────────────────────────────────


def merge_file(study, path, tmp_path, **kw) -> dict:
    report: dict = {}
    study.db.flush()
    pp.import_project(study.db, path, tmp_path / "docs", user_id=1, import_mode="merge",
                      target_project_id=study.pid, report=report, **kw)
    study.db.flush()
    study.db.expire_all()
    return report


class TestACodeMergedHereAndApartThere:
    @pytest.fixture(autouse=True)
    def _backups(self, tmp_path, monkeypatch):
        (tmp_path / "backups").mkdir()
        monkeypatch.setattr(pp, "get_backup_dir", lambda: tmp_path / "backups")

    @pytest.fixture
    def older(self, study, tmp_path):
        """Sam's copy from before: *Faith* is a code of its own, on Ana's turn; Sam looked for all
        three codes in the group. Here Dana did too, and then merged Faith into Trust."""
        s = study
        s.faith = s.code("Faith")
        coding = s.apply(s.faith, s.turns["Ana"], user=SAM)
        everything = [s.trust, s.workload, s.faith]
        s.mark(s.group, user=SAM, codes=everything)
        path = _export(s, tmp_path)
        s.db.delete(coding)
        s.db.query(CodingMark).delete()
        s.db.flush()
        s.mark(s.group, s.diary, codes=everything)
        merge_codes(s, s.faith, s.trust)
        s.put(s.trust)
        assert s.column("Trust (code)") == {"Ana": "Not applied", "Ben": "Not applied"}
        return path

    def test_the_coding_follows_the_code_and_the_person_reads_applied(self, study, older, tmp_path):
        report = merge_file(study, older, tmp_path)
        assert study.table.managed_stale
        study.refresh()
        assert study.column("Trust (code)") == {"Ana": "Applied", "Ben": "Not applied"}
        assert [(a.code_id, a.user_id) for a in study.db.query(CodeApplication)] == [(study.trust.id, SAM)]
        assert (report["applications_added"], report["codes_collapsed"]) == (1, 1)

    def test_a_file_without_a_mark_does_the_same(self, study, older, tmp_path):
        """Dana's own mark said *Not applied* over Sam's coding, whatever Sam had marked."""
        import zipfile
        from tests.archive_support import archive_extras, archive_payload, write_archive
        payload = archive_payload(older)
        payload["coding_marks"] = []
        manifest = json.loads(zipfile.ZipFile(older).read("manifest.json"))
        write_archive(older, manifest, payload, archive_extras(older))
        merge_file(study, older, tmp_path)
        study.refresh()
        assert study.column("Trust (code)")["Ana"] == "Applied"

    def test_merging_the_same_copy_twice_adds_nothing(self, study, older, tmp_path):
        merge_file(study, older, tmp_path)
        report = merge_file(study, older, tmp_path)
        assert report["applications_added"] == 0
        assert study.db.query(CodeApplication).count() == 1

    def test_the_report_counts_a_code_only_if_a_coding_came_with_it(self, study, tmp_path):
        s = study
        faith, hope = s.code("Faith"), s.code("Hope")
        coding = s.apply(faith, s.turns["Ana"], user=SAM)
        path = _export(s, tmp_path)
        s.db.delete(coding)
        s.db.flush()
        for code in (faith, hope):
            merge_codes(s, code, s.trust)
        assert merge_file(s, path, tmp_path)["codes_collapsed"] == 1

    def test_both_codes_on_one_turn_become_one_coding(self, study, tmp_path):
        s = study
        faith = s.code("Faith")
        made = [s.apply(c, s.turns["Ana"], user=SAM) for c in (s.trust, faith)]
        path = _export(s, tmp_path)
        for coding in made:
            s.db.delete(coding)
        s.db.flush()
        merge_codes(s, faith, s.trust)
        report = merge_file(s, path, tmp_path)
        assert [a.code_id for a in s.db.query(CodeApplication)] == [s.trust.id]
        assert (report["applications_added"], report["codes_collapsed"]) == (1, 1)

    @pytest.mark.parametrize("listed, covered", [
        ("both", True), ("only the one that stayed", False), ("only the one merged away", False),
    ])
    def test_a_mark_in_the_file_covers_the_code_only_if_it_looked_for_both(
        self, study, tmp_path, listed, covered,
    ):
        s = study
        faith = s.code("Faith")
        codes = {"both": [s.trust, faith], "only the one that stayed": [s.trust],
                 "only the one merged away": [faith]}[listed]
        assert self._their_mark(s, tmp_path, codes, lambda: merge_codes(s, faith, s.trust)) == (
            {s.trust.id} if covered else set())

    def _their_mark(self, s, tmp_path, codes, then_here, before_export=lambda: None) -> set[int]:
        """What a mark of Sam's covers here, after ``then_here`` happened in this copy alone."""
        before_export()
        s.mark(s.group, user=SAM, codes=codes)
        path = _export(s, tmp_path)
        s.db.query(CodingMark).delete()
        s.db.flush()
        then_here()
        merge_file(s, path, tmp_path)
        mark, = s.db.query(CodingMark)
        return set(cm.parse_code_ids(mark.code_ids))

    def test_a_copy_made_after_the_merge_is_read_as_it_stands(self, study, tmp_path):
        """🔴 The ordinary order: merge two codes, share the project, take the coding back. The
        file has Faith inactive, so a mark lists only Trust, and it means both there too."""
        s = study
        faith = s.code("Faith")
        assert self._their_mark(s, tmp_path, [s.trust], lambda: None,
                                before_export=lambda: merge_codes(s, faith, s.trust)) == {s.trust.id}

    def test_a_code_their_copy_never_had_is_one_nobody_there_looked_for(self, study, tmp_path):
        s = study
        assert self._their_mark(
            s, tmp_path, [s.trust], lambda: merge_codes(s, s.code("Made later"), s.trust)) == set()

    def test_through_two_merges(self, study, tmp_path):
        s = study
        faith = s.code("Faith")
        coding = s.apply(faith, s.turns["Ana"], user=SAM)
        s.mark(s.group, user=SAM, codes=[faith, s.trust, s.workload])
        path = _export(s, tmp_path)
        s.db.delete(coding)
        s.db.query(CodingMark).delete()
        s.db.flush()
        merge_codes(s, faith, s.trust)
        merge_codes(s, s.trust, s.workload)
        merge_file(s, path, tmp_path)
        assert [a.code_id for a in s.db.query(CodeApplication)] == [s.workload.id]
        assert cm.parse_code_ids(s.db.query(CodingMark).one().code_ids) == {s.workload.id}

    @pytest.mark.parametrize("how", ["retired by hand", "brought back", "brought back, then retired"])
    def test_a_code_that_was_not_merged_away_keeps_its_own_codings(self, study, older, tmp_path, how):
        s = study
        if how == "retired by hand":
            s.db.query(AuditEntry).filter(AuditEntry.action == "merged").delete()
        else:
            switch(s, s.faith, True)
            if how.endswith("retired"):
                switch(s, s.faith, False)
        report = merge_file(s, older, tmp_path)
        assert [a.code_id for a in s.db.query(CodeApplication)] == [s.faith.id]
        assert report["codes_collapsed"] == 0

    def test_a_rating_lands_on_the_scale_of_the_code_it_goes_to(self, study, tmp_path):
        """`merge_codes` refuses to strand a rating; a file's is kept beside, never adjusted."""
        s = study
        faith = s.code("Faith", magnitude_min=0, magnitude_max=10, magnitude_step=1)
        coding = s.apply(faith, s.turns["Ana"], user=SAM, magnitude=9.0)
        path = _export(s, tmp_path)
        s.db.delete(coding)
        s.trust.magnitude_min, s.trust.magnitude_max, s.trust.magnitude_step = 1, 5, 1
        s.db.flush()
        merge_codes(s, faith, s.trust)
        report = merge_file(s, path, tmp_path)
        landed = s.db.query(CodeApplication).one()
        assert (landed.code_id, landed.magnitude, landed.magnitude_conflict) == (s.trust.id, None, 9.0)
        assert report["ratings_out_of_range"] == 1

    def test_another_projects_merge_says_nothing_here(self, study, db_session):
        other = Study(db_session, name="Other")
        merge_codes(other, other.trust, other.workload)
        study.trust.is_active = False
        study.db.flush()
        assert survivors(study.db, study.pid) == {}
        assert survivors(other.db, other.pid) == {other.trust.id: other.workload.id}

    @pytest.mark.parametrize("whose", ["another project's", "a deleted source's"])
    def test_a_number_issued_again_is_not_the_code_that_was_merged_away(self, study, db_session, whose):
        """Before `c3a7e1f9b5d8` a deleted code's number went to the next one made. Trust holds
        such a number, and was retired by hand."""
        here = whose == "a deleted source's"
        details = {"source_code_id": study.trust.id, "source_action": "deleted" if here else "deactivated"}
        study.add(AuditEntry(
            action="merged", entity_type="code", entity_id=study.workload.id, user_id=1,
            project_id=study.pid if here else Study(db_session, name="Other").pid, details=json.dumps(details)))
        switch(study, study.trust, False)
        assert survivors(study.db, study.pid) == {}

    def test_two_codes_merged_into_each_other_in_turn_end_nowhere(self, study):
        """Hand-made: no survivor in use, and the walk stops."""
        for source, target in ((study.trust, study.workload), (study.workload, study.trust)):
            study.add(AuditEntry(action="merged", entity_type="code", entity_id=target.id, user_id=1,
                                 project_id=study.pid, details=json.dumps({"source_code_id": source.id})))
        study.db.query(Code).filter(Code.project_id == study.pid).update({"is_active": False})
        assert survivors(study.db, study.pid) == {}
