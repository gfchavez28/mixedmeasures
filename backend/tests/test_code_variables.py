"""ROADMAP row 62 (D401–D409, D412) — codes as participant variables.

*Not applied* is a claim about everything a person said, so every test here asks one question:
does a cell ever say more than somebody did? Who is finished, whose coding is read, what a
blind viewer is kept from, and what a project file may carry.

⚠️ `DANA` (7), the caller, has the HIGHER id and `SAM` (3) the lower, so a read that lost its
coder filter finds Sam's row first.
"""
import asyncio
import json
import re
from datetime import datetime, timedelta
from pathlib import Path
from typing import get_args

import pytest
from fastapi import HTTPException
from sqlalchemy import event

from app.models.audit import AuditEntry
from app.models.code import Code
from app.models.code_application import CodeApplication
from app.models.code_equivalence_group import CodeEquivalenceGroup
from app.models.coding_mark import CodingMark
from app.models.conversation import Conversation
from app.models.dataset import ColumnType, Dataset, DatasetColumn, DatasetRow, DatasetValue
from app.models.document import Document
from app.models.metric import MetricDefinition
from app.models.observation import Observation
from app.models.participant import Participant
from app.models.project import Project
from app.models.segment import Segment
from app.models.speaker import Speaker
from app.models.user import User
from app.routers.code_variables import (
    get_code_variables, preview_code_variables, set_code_variables,
)
from app.routers.dataset import get_dataset_data, refresh_participants_dataset
from app.schemas.code_variable import CodeVariableBasis, CodeVariablesUpdate
from app.services import code_variables as cv
from app.services import coding_marks as cm
from app.services import participant_scores as ps
from app.services import project_portability as pp
from tests.archive_support import drop_file_coders
from app.services.magnitude_rollup import CodeScope, compute_magnitude_rollup
from app.services.participant_dataset import (
    MANAGED_COLUMN_ACTIONS, get_participant_dataset, managed_column_refusal,
)

SAM, DANA, ROBOT = 3, 7, 9
DAY = datetime(2026, 12, 15, 10, 0, 0)


class Study:
    """Ana and Ben share a focus group; Ben also wrote a diary; Cal answered a survey; Dee was
    never heard from. One interviewer. Codes: Trust and Workload, and a universal one."""

    def __init__(self, db, name="Study"):
        self.db = db
        for uid, username, kind in ((1, "testuser", "human"), (SAM, "Sam", "human"),
                                    (DANA, "Dana", "human"), (ROBOT, "Robot", "ai")):
            if db.get(User, uid) is None:
                db.add(User(id=uid, username=username, password_hash=None, coder_type=kind))
        db.flush()
        project = Project(name=name, user_id=1)
        db.add(project)
        db.flush()
        self.pid = project.id
        self.unclear = self.code("Unclear", is_universal=True)
        self.trust = self.code("Trust")
        self.workload = self.code("Workload")
        self.people = {n: self.add(Participant(project_id=self.pid, identifier=n))
                       for n in ("Ana", "Ben", "Cal", "Dee")}
        self.group = self.add(Conversation(project_id=self.pid, name="Focus group"))
        self.speakers = {
            n: self.add(Speaker(project_id=self.pid, name=n, color_index=i,
                                participant_id=self.people[n].id))
            for i, n in enumerate(("Ana", "Ben"))
        }
        self.speakers["Host"] = self.add(Speaker(
            project_id=self.pid, name="Host", is_facilitator=1,
            participant_id=self.people["Dee"].id, color_index=2))
        self.turns = {
            n: self.add(Segment(conversation_id=self.group.id, sequence_order=i, text=f"{n} speaks.",
                                speaker_id=self.speakers[n].id))
            for i, n in enumerate(("Ana", "Ben", "Host"))
        }
        self.diary = self.add(Document(
            project_id=self.pid, name="Diary", source_filename="d.txt", source_format="txt",
            participant_id=self.people["Ben"].id))
        self.entry = self.add(Segment(document_id=self.diary.id, sequence_order=0, text="Dear diary."))
        self.survey = self.add(Dataset(project_id=self.pid, name="Survey"))
        self.why = self.question("Why?", 0)
        self.other = self.question("Anything else?", 1)
        self.rows = {}
        self.cal_why = self.answer("Cal", self.why, "Because it helps.")
        self.cal_other = self.answer("Cal", self.other, "No time.")

    def add(self, obj):
        self.db.add(obj)
        self.db.flush()
        return obj

    def code(self, name, **kw):
        n = self.db.query(Code).filter(Code.project_id == self.pid).count()
        return self.add(Code(project_id=self.pid, numeric_id=n, name=name, **kw))

    def question(self, name, order):
        return self.add(DatasetColumn(
            dataset_id=self.survey.id, column_name=name, column_text=name,
            column_type=ColumnType.OPEN_TEXT, sequence_order=order, display_order=order))

    def answer(self, person, question, words, at=DAY - timedelta(days=3)):
        if person not in self.rows:
            self.rows[person] = self.add(DatasetRow(
                dataset_id=self.survey.id, participant_id=self.people[person].id, created_at=at))
        return self.add(DatasetValue(
            row_id=self.rows[person].id, column_id=question.id, value_text=words))

    def apply(self, code, target, user=DANA, **kw):
        key = "segment_id" if isinstance(target, Segment) else "dataset_value_id"
        return self.add(CodeApplication(
            code_id=code.id, user_id=user, origin="human", **{key: target.id}, **kw))

    def mark(self, *sources, user=DANA, codes=None, at=DAY):
        kinds = {Conversation: cm.CONVERSATION, Document: cm.DOCUMENT, DatasetColumn: cm.QUESTION}
        codes = [self.trust, self.workload] if codes is None else codes
        for s in sources:
            cm._write(self.db, self.pid, user, cm.Source(kinds[type(s)], s.id), at,
                      [c.id for c in codes])

    def put(self, *codes, questions=(), basis=cv.CODE_BASIS_TEAM, coder=None, user=DANA,
            include_team=True, mark=(), unmark=(), door=set_code_variables):
        kinds = {Conversation: "conversation", Document: "document", DatasetColumn: "dataset_column"}
        named = [[{"source_type": kinds[type(s)], "source_id": s.id} for s in ticks]
                 for ticks in (mark, unmark)]
        return door(
            self.pid,
            CodeVariablesUpdate(code_ids=[c.id for c in codes], basis=basis, coder_id=coder,
                                question_ids=[q.id for q in questions],
                                mark=named[0], unmark=named[1]),
            user=self.db.get(User, user), db=self.db, include_team=include_team)

    def preview(self, *codes, **choice):
        return self.put(*codes, door=preview_code_variables, **choice)

    def get(self, user=DANA, include_team=True):
        return get_code_variables(self.pid, user=self.db.get(User, user), db=self.db,
                                  include_team=include_team)

    def refresh(self):
        report = ps.refresh_participant_dataset(self.db, self.pid)
        self.db.commit()
        return report

    @property
    def table(self):
        return get_participant_dataset(self.db, self.pid)

    def columns(self):
        return {c.column_text: c for c in self.db.query(DatasetColumn)
                .filter(DatasetColumn.dataset_id == self.table.id)
                .order_by(DatasetColumn.sequence_order)}

    def column(self, heading):
        """heading → {person: the stored answer}, people with no cell left out."""
        cells = (
            self.db.query(Participant.identifier, DatasetValue.value_text, DatasetValue.value_numeric)
            .join(DatasetRow, DatasetRow.participant_id == Participant.id)
            .join(DatasetValue, DatasetValue.row_id == DatasetRow.id)
            .filter(DatasetValue.column_id == self.columns()[heading].id).all()
        )
        assert all(n == {"Applied": 1, "Yes": 1, "Not applied": 0, "No": 0}[t] for _p, t, n in cells)
        return {p: t for p, t, _n in cells}


@pytest.fixture
def study(db_session):
    return Study(db_session)


def _finish_everything(study, **kw):
    study.mark(study.group, study.diary, study.why, study.other, **kw)


# ── Who is finished (D402, D404) ─────────────────────────────────────────────


class TestBlankUntilFinished:
    def test_a_code_already_found_is_blank_until_the_material_is_finished(self, study):
        """🔴 D402. Writing it early is what reads a true 30% as 64%."""
        study.apply(study.trust, study.turns["Ana"])
        study.put(study.trust, study.workload)
        assert study.column("Trust (code)") == {}
        assert study.column("Fully coded") == {"Ana": "No", "Ben": "No"}
        study.mark(study.group)
        study.refresh()
        assert study.column("Trust (code)") == {"Ana": "Applied"}
        assert study.column("Workload (code)") == {"Ana": "Not applied"}
        assert study.column("Fully coded") == {"Ana": "Yes", "Ben": "No"}

    def test_every_piece_of_a_persons_material_must_be_finished(self, study):
        """Ben spoke in the group AND wrote the diary."""
        study.mark(study.group)
        study.put(study.trust)
        assert study.column("Trust (code)") == {"Ana": "Not applied"}
        study.mark(study.diary)
        study.refresh()
        assert study.column("Trust (code)") == {"Ana": "Not applied", "Ben": "Not applied"}

    def test_coding_in_a_second_source_reaches_the_same_person(self, study):
        study.apply(study.trust, study.entry)
        study.mark(study.group, study.diary)
        study.put(study.trust)
        assert study.column("Trust (code)") == {"Ana": "Not applied", "Ben": "Applied"}

    def test_the_interviewers_turns_are_neither_material_nor_coding(self, study):
        """The host is linked to Dee: her turns finish nobody and apply nothing."""
        study.apply(study.trust, study.turns["Host"])
        _finish_everything(study)
        study.put(study.trust)
        assert "Dee" not in study.column("Trust (code)")
        assert "Dee" not in study.column("Fully coded")

    def test_a_person_with_no_material_is_blank_everywhere(self, study):
        _finish_everything(study)
        report = study.put(study.trust, questions=[study.why])
        assert "Dee" not in study.column("Fully coded")
        assert report.progress.model_dump() == {
            "fully_coded": 3, "partly": 0, "unfinished": 0, "no_material": 1, "on_a_joined_turn": 0}

    def test_a_merged_away_turn_is_not_material(self, study):
        """Everything of Ana's was merged into Ben's turn: nothing of hers is left to read."""
        study.turns["Ana"].merged_into_id = study.turns["Ben"].id
        study.mark(study.group)
        study.put(study.trust)
        assert "Ana" not in study.column("Fully coded")

    def test_a_document_with_nothing_in_it_finishes_nobody(self, study):
        empty = study.add(Document(
            project_id=study.pid, name="Empty", source_filename="e.txt", source_format="txt",
            participant_id=study.people["Ana"].id))
        assert cm.Source(cm.DOCUMENT, empty.id) not in cv.read_material(
            study.db, study.pid, [])[study.people["Ana"].id]

    def test_an_unmark_blanks_the_person_again(self, study):
        study.mark(study.group)
        study.put(study.trust)
        assert study.column("Trust (code)") == {"Ana": "Not applied"}
        cm.set_marks(study.db, study.pid, DANA, [cm.Source(cm.CONVERSATION, study.group.id)],
                     marked=False)
        study.refresh()
        assert study.column("Trust (code)") == {}


class TestWhatAMarkCovers:
    def test_a_code_made_after_the_marks_is_blank_and_the_others_stay(self, study):
        study.mark(study.group)
        study.put(study.trust)
        late = study.code("Late")
        report = study.put(study.trust, late)
        assert study.column("Trust (code)") == {"Ana": "Not applied"}
        assert study.column("Late (code)") == {}
        # *Fully coded* says why: Ana is not finished for every chosen code.
        assert study.column("Fully coded") == {"Ana": "No", "Ben": "No"}
        assert (report.progress.partly, report.progress.unfinished) == (1, 1)

    def test_a_code_nobody_chose_does_not_hold_anybody_back(self, study):
        study.mark(study.group, codes=[study.trust])
        study.put(study.trust)
        assert study.column("Fully coded")["Ana"] == "Yes"

    def test_a_synonym_group_needs_one_mark_that_listed_all_of_it(self, study):
        """Sam looked for Trust, Dana for Faith: nobody looked for both."""
        faith = study.code("Faith")
        group = study.add(CodeEquivalenceGroup(
            project_id=study.pid, label="Trust", canonical_code_id=study.trust.id))
        study.trust.code_equivalence_group_id = faith.code_equivalence_group_id = group.id
        study.db.flush()
        study.mark(study.group, user=SAM, codes=[study.trust])
        study.mark(study.group, user=DANA, codes=[faith])
        study.apply(faith, study.turns["Ana"])
        study.put(study.trust)
        assert study.column("Trust (code)") == {}
        study.mark(study.group, user=DANA, codes=[study.trust, faith])
        study.refresh()
        assert study.column("Trust (code)") == {"Ana": "Applied"}   # a synonym's coding counts

    def test_an_answer_added_after_the_mark_blanks_that_person_alone(self, study):
        study.mark(study.group, study.diary, study.why)
        study.answer("Dee", study.why, "I came late.", at=DAY + timedelta(hours=1))
        study.put(study.trust, questions=[study.why])
        assert study.column("Trust (code)") == {
            "Ana": "Not applied", "Ben": "Not applied", "Cal": "Not applied"}
        assert study.column("Fully coded")["Dee"] == "No"

    def test_a_later_mark_by_someone_else_covers_the_late_answer(self, study):
        study.mark(study.why, user=DANA)
        study.answer("Dee", study.why, "I came late.", at=DAY + timedelta(hours=1))
        study.mark(study.why, user=SAM, at=DAY + timedelta(days=1))
        study.put(study.trust, questions=[study.why])
        assert study.column("Trust (code)") == {"Cal": "Not applied", "Dee": "Not applied"}

    def test_a_late_answer_blanks_a_person_whose_other_material_is_finished(self, study):
        study.mark(study.group, study.why)
        study.answer("Ana", study.why, "One more thing.", at=DAY + timedelta(hours=1))
        study.put(study.trust, questions=[study.why])
        assert study.column("Trust (code)") == {"Cal": "Not applied"}

    def test_an_answer_in_the_marks_own_second_is_not_covered(self, study):
        study.mark(study.why)
        study.answer("Dee", study.why, "Just then.", at=DAY)
        study.put(study.trust, questions=[study.why])
        assert study.column("Trust (code)") == {"Cal": "Not applied"}


# ── Which questions count (D406) ─────────────────────────────────────────────


class TestQuestions:
    def test_an_unticked_question_holds_nobody_back(self, study):
        study.mark(study.why)
        study.put(study.trust, questions=[study.why])
        assert study.column("Trust (code)") == {"Cal": "Not applied"}

    def test_a_ticked_one_does(self, study):
        study.mark(study.why)
        study.put(study.trust, questions=[study.why, study.other])
        assert study.column("Trust (code)") == {}

    def test_coding_on_an_unticked_question_is_not_read(self, study):
        """It would show *Applied* for material nobody is asked to finish — D402's bias, by
        another door."""
        study.apply(study.trust, study.cal_other)
        study.mark(study.why)
        study.put(study.trust, questions=[study.why])
        assert study.column("Trust (code)") == {"Cal": "Not applied"}
        study.mark(study.other)
        study.put(study.trust, questions=[study.why, study.other])
        assert study.column("Trust (code)") == {"Cal": "Applied"}

    def test_an_NA_answer_is_not_material(self, study):
        study.answer("Dee", study.why, " N/A ")
        study.mark(study.why)
        study.put(study.trust, questions=[study.why])
        assert "Dee" not in study.column("Fully coded")

    def test_a_question_retyped_since_stops_counting(self, study):
        study.put(study.trust, questions=[study.why, study.other])
        study.mark(study.why)
        study.other.column_type = ColumnType.NOMINAL
        study.refresh()
        assert study.column("Trust (code)") == {"Cal": "Not applied"}

    def test_an_observation_is_nobodys_material(self, study):
        clip_source = study.add(Observation(project_id=study.pid, name="Lesson"))
        study.add(Segment(observation_id=clip_source.id, sequence_order=0, text="Clip",
                          start_time=0.0, end_time=1.0))
        kinds = {s.type for found in cv.read_material(
            study.db, study.pid, [study.why.id, study.other.id]).values() for s in found}
        assert kinds == {cm.CONVERSATION, cm.DOCUMENT, cm.QUESTION}


# ── Whose coding (D405) ──────────────────────────────────────────────────────


class TestWhoseCoding:
    def _double_coded(self, study):
        """Both coded Ana's turn: agreed on Workload, split on Trust (Sam alone)."""
        study.apply(study.workload, study.turns["Ana"], user=SAM)
        study.apply(study.workload, study.turns["Ana"], user=DANA)
        study.apply(study.trust, study.turns["Ana"], user=SAM)

    def test_the_team_must_agree_where_two_people_coded(self, study):
        self._double_coded(study)
        study.mark(study.group)
        study.put(study.trust, study.workload)
        assert study.column("Trust (code)") == {"Ana": "Not applied"}
        assert study.column("Workload (code)") == {"Ana": "Applied"}

    def test_one_coders_judgement_stands_where_nobody_else_coded(self, study):
        study.apply(study.trust, study.turns["Ana"], user=SAM)
        study.mark(study.group)
        study.put(study.trust)
        assert study.column("Trust (code)") == {"Ana": "Applied"}

    def test_one_chosen_coder_is_read_from_the_same_passages(self, study):
        self._double_coded(study)
        study.mark(study.group, user=SAM)
        study.put(study.trust, study.workload, basis=cv.CODE_BASIS_ONE_CODER, coder=SAM)
        assert study.column("Trust (code)") == {"Ana": "Applied"}
        study.mark(study.group, user=DANA)
        study.put(study.trust, study.workload, basis=cv.CODE_BASIS_ONE_CODER, coder=DANA)
        assert study.column("Trust (code)") == {"Ana": "Not applied"}

    def test_a_colleagues_mark_finishes_nothing_for_one_chosen_coder(self, study):
        study.mark(study.group, user=SAM)
        study.put(study.trust, basis=cv.CODE_BASIS_ONE_CODER, coder=DANA)
        assert study.column("Trust (code)") == {}

    def test_one_persons_mark_is_enough_for_the_team(self, study):
        study.mark(study.group, user=SAM)
        study.put(study.trust)
        assert study.column("Trust (code)") == {"Ana": "Not applied"}

    @pytest.mark.parametrize("who", [SAM, ROBOT])
    def test_an_archived_coders_mark_and_a_machines_never_count(self, study, who):
        if who == SAM:
            study.db.get(User, SAM).archived = True
        study.apply(study.trust, study.turns["Ana"], user=who)
        study.mark(study.group, user=who)
        study.put(study.trust)
        assert study.column("Trust (code)") == {}
        study.mark(study.group, user=DANA)
        study.refresh()
        assert study.column("Trust (code)") == {"Ana": "Not applied"}

    def test_every_column_states_the_basis(self, study):
        study.put(study.trust)
        specs = [ps.parse_managed_spec(c.managed_spec) for c in study.columns().values()]
        assert [s["basis"] for s in specs if s] == [cv.CODE_BASIS_TEAM] * 2
        study.put(study.trust, basis=cv.CODE_BASIS_ONE_CODER, coder=DANA)
        specs = [ps.parse_managed_spec(c.managed_spec) for c in study.columns().values()]
        assert [s["basis"] for s in specs if s] == [cv.CODE_BASIS_ONE_CODER] * 2

    def test_a_group_of_turns_is_one_passage_of_each_person_in_it(self, study):
        """Sam coded Ana's turn and Dana Ben's, grouped: two voters on one passage, split."""
        from app.models.segment_group import SegmentGroup
        group = study.add(SegmentGroup(conversation_id=study.group.id))
        for n in ("Ana", "Ben"):
            study.turns[n].group_id = group.id
        study.apply(study.trust, study.turns["Ana"], user=SAM)
        study.mark(study.group, study.diary)
        study.put(study.trust)
        assert study.column("Trust (code)") == {"Ana": "Applied", "Ben": "Not applied"}


class TestWhatCannotVouch:
    @pytest.mark.parametrize("raw", [
        None, "{", "[]", '{"basis": "anyone", "coder_id": null, "question_ids": []}',
        '{"basis": "team_decision", "coder_id": null, "question_ids": [true]}',
        '{"basis": "team_decision", "coder_id": null}',
        '{"basis": "one_coder", "coder_id": null, "question_ids": []}',
    ])
    def test_settings_that_say_nothing_leave_every_cell_blank(self, study, raw):
        """🔴 Never the team's default: it would decide, unasked, whose coding and which
        questions make *Not applied* true."""
        _finish_everything(study)
        study.put(study.trust)
        assert study.column("Trust (code)")
        study.table.managed_settings = raw
        study.refresh()
        assert study.column("Trust (code)") == {}
        assert set(study.column("Fully coded").values()) == {"No"}

    def test_a_mark_made_while_the_codings_are_read_is_not_believed(self, study, monkeypatch):
        """🔴 The refresh reads the marks FIRST. Dana codes Ana's turn and marks the group
        while the scan runs: the scan missed the coding, so *Not applied* would be false."""
        study.put(study.trust)
        real = ps.compute_magnitude_rollup

        def scan_then_code(db, project_id, **kw):
            rollup = real(db, project_id, **kw)
            study.apply(study.trust, study.turns["Ana"])
            study.mark(study.group)
            return rollup

        monkeypatch.setattr(ps, "compute_magnitude_rollup", scan_then_code)
        study.refresh()
        assert study.column("Trust (code)") == {}

    def test_material_that_arrives_while_the_codings_are_read_blanks_its_person(
            self, study, monkeypatch):
        study.mark(study.group)
        study.put(study.trust)
        real = ps.compute_magnitude_rollup

        def scan_then_import(db, project_id, **kw):
            rollup = real(db, project_id, **kw)
            report = study.add(Document(
                project_id=study.pid, name="New", source_filename="n.txt", source_format="txt",
                participant_id=study.people["Ana"].id))
            study.add(Segment(document_id=report.id, sequence_order=0, text="New words."))
            return rollup

        monkeypatch.setattr(ps, "compute_magnitude_rollup", scan_then_import)
        study.refresh()
        assert study.column("Trust (code)") == {}

    def test_a_narrowed_scan_refuses_the_question(self, study):
        scope = CodeScope(codes=frozenset({study.trust.id}), question_ids=frozenset())
        for kw in ({"coder_ids": [DANA]}, {"coder_ids": None, "code_ids": [study.trust.id]}):
            with pytest.raises(ValueError, match="whole rollup"):
                compute_magnitude_rollup(study.db, study.pid, code_scope=scope, **kw)


# ── The columns ──────────────────────────────────────────────────────────────


class TestTheColumns:
    def test_they_are_ordinary_yes_no_variables(self, study):
        study.put(study.workload, study.trust)
        columns = study.columns()
        assert list(columns) == ["Participant ID", "Fully coded", "Workload (code)", "Trust (code)"]
        trust = columns["Trust (code)"]
        assert (trust.column_type, trust.source) == (ColumnType.BINARY, "managed")
        assert json.loads(trust.scale_labels) == ["Not applied", "Applied"]
        assert json.loads(trust.scale_values) == [0, 1]
        assert ps.parse_managed_spec(columns["Fully coded"].managed_spec) == {
            "kind": "fully_coded", "basis": "team_decision"}

    def test_refreshing_again_changes_nothing(self, study):
        study.apply(study.trust, study.turns["Ana"])
        _finish_everything(study)
        study.put(study.trust, study.workload, questions=[study.why])
        ids = sorted(i for (i,) in study.db.query(DatasetValue.id))
        report = study.refresh()
        assert (report.cells_written, report.cells_cleared, report.columns_added) == (0, 0, 0)
        assert sorted(i for (i,) in study.db.query(DatasetValue.id)) == ids

    def test_a_changed_answer_is_rewritten_in_place(self, study):
        study.mark(study.group)
        study.put(study.trust)
        study.apply(study.trust, study.turns["Ana"])
        assert study.refresh().cells_written == 1
        assert study.column("Trust (code)") == {"Ana": "Applied"}

    def test_unticking_a_code_removes_its_variable_and_says_what_went(self, study):
        study.put(study.trust, study.workload)
        study.add(MetricDefinition(
            project_id=study.pid, name="Share", metric_type="frequency", config="{}",
            input_source_type="dataset_column",
            input_source_id=study.columns()["Trust (code)"].id))
        saved = study.put(study.workload)
        assert (saved.columns_removed, saved.metrics_removed) == (1, 1)
        assert "Trust (code)" not in study.columns()
        assert "Fully coded" in study.columns()

    def test_removing_a_variable_empties_it_in_short_writes_first(self, study, monkeypatch):
        """🔴 #1033: one delete of ten columns held the write lock for 23 s on 225,000 people.
        Every batch must START outside a write transaction, and the column go last, empty."""
        study.mark(study.group, study.diary, study.why)
        study.put(study.trust, study.workload, questions=[study.why])
        going = study.columns()["Trust (code)"].id
        monkeypatch.setattr(ps, "CELL_WRITE_BATCH", 2)
        seen = []

        def before(conn, _cursor, statement, params, _context, _many):
            head = " ".join(statement.split()[:3]).upper()
            if head == "DELETE FROM DATASET_VALUES":
                seen.append(("cells", len(params), conn.connection.dbapi_connection.in_transaction))
            elif head == "DELETE FROM DATASET_COLUMNS":
                seen.append(("column", conn.exec_driver_sql(
                    f"select count(*) from dataset_values where column_id = {going}").scalar()))

        engine = study.db.get_bind()
        event.listen(engine, "before_cursor_execute", before)
        try:
            study.put(study.workload, questions=[study.why])
        finally:
            event.remove(engine, "before_cursor_execute", before)
        # Three people's cells. The first batch shares its transaction with the stale mark.
        assert [s[:2] for s in seen] == [("cells", 2), ("cells", 1), ("column", 0)]
        assert seen[1][2] is False

    def test_a_refused_removal_touches_nothing(self, study, monkeypatch):
        study.mark(study.group)
        study.put(study.trust, study.workload)
        before = study.column("Trust (code)")
        real = cv.plan_column_removal

        def refusing(*args):
            plan = real(*args)
            plan.refusal = HTTPException(status_code=409, detail="A variable group needs it.")
            return plan

        monkeypatch.setattr(cv, "plan_column_removal", refusing)
        with pytest.raises(HTTPException, match="needs it"):
            study.put(study.workload)
        assert study.column("Trust (code)") == before != {}

    def test_unticking_the_last_one_takes_fully_coded_too(self, study):
        study.put(study.trust)
        saved = study.put()
        assert list(study.columns()) == ["Participant ID"]
        assert (saved.columns_removed, saved.progress) == (2, None)
        assert study.table.managed_coder_ids is None

    def test_a_deleted_codes_variable_goes_at_the_next_refresh(self, study):
        study.put(study.trust, study.workload)
        study.db.delete(study.trust)
        study.db.flush()
        assert study.refresh().columns_removed == 1
        assert list(study.columns()) == ["Participant ID", "Fully coded", "Workload (code)"]
        study.db.delete(study.workload)
        study.db.flush()
        study.refresh()
        assert list(study.columns()) == ["Participant ID"]

    def test_a_renamed_column_is_still_found(self, study):
        study.put(study.trust)
        study.columns()["Trust (code)"].column_text = "Trusts the district"
        study.mark(study.group)
        study.refresh()
        assert study.column("Trusts the district") == {"Ana": "Not applied"}

    def test_the_score_columns_beside_them_are_untouched(self, study):
        study.workload.magnitude_min, study.workload.magnitude_max = 1.0, 5.0
        study.apply(study.workload, study.turns["Ana"], magnitude=4.0)
        study.mark(study.group)
        study.put(study.workload)
        score = study.columns()["Workload (score)"]
        assert [v.value_numeric for v in study.db.query(DatasetValue).filter_by(column_id=score.id)] == [4.0]
        assert study.column("Workload (code)") == {"Ana": "Applied"}

    def test_a_moved_variable_marks_the_charts_built_on_it(self, study):
        study.mark(study.group)
        study.put(study.trust, study.workload)
        metrics = {
            name: study.add(MetricDefinition(
                project_id=study.pid, name=name, metric_type="frequency", config="{}", stale=False,
                input_source_type="dataset_column",
                input_source_id=study.columns()[f"{name} (code)"].id))
            for name in ("Trust", "Workload")
        }
        study.apply(study.trust, study.turns["Ana"])
        study.refresh()
        for m in metrics.values():
            study.db.refresh(m)
        assert (metrics["Trust"].stale, metrics["Workload"].stale) == (True, False)

    def test_each_refused_edit_has_words_that_are_true_of_a_code(self, study):
        study.put(study.trust)
        for heading in ("Trust (code)", "Fully coded"):
            for action in MANAGED_COLUMN_ACTIONS:
                said = managed_column_refusal(study.columns()[heading], action)
                assert said and not re.search(r"score|rating", said), (heading, action, said)


# ── Blind (D409) ─────────────────────────────────────────────────────────────


def _withheld(study, *scope):
    ids = ps.withheld_rating_column_ids(study.db, study.table, list(scope))
    return {c.column_text for c in study.columns().values() if c.id in ids}


class TestBlind:
    def test_a_colleagues_coding_is_withheld_in_a_project_with_no_ratings(self, study):
        """🔴 Probe D: the raters' record is empty there, and an empty set is inside every
        scope. Asking it alone showed the column."""
        study.apply(study.trust, study.turns["Ana"], user=SAM)
        study.mark(study.group)
        study.put(study.trust)
        assert ps.parse_managed_rater_ids(study.table.managed_rater_ids) == frozenset()
        assert _withheld(study, DANA) == {"Trust (code)", "Fully coded"}
        assert _withheld(study, DANA, SAM) == set()
        assert _withheld(study) == set()   # nobody is blind

    def test_a_colleague_who_only_marked_counts_too(self, study):
        """Their mark is what turns a blank into *Not applied*, so it shows their progress."""
        study.mark(study.group, user=SAM)
        study.put(study.trust)
        assert _withheld(study, DANA) == {"Trust (code)", "Fully coded"}

    def test_a_table_on_the_viewers_own_coding_stays_readable(self, study):
        study.apply(study.trust, study.turns["Ana"], user=SAM)
        study.mark(study.group, user=SAM)
        study.put(study.trust, basis=cv.CODE_BASIS_ONE_CODER, coder=DANA)
        assert _withheld(study, DANA) == set()
        assert _withheld(study, SAM) == {"Trust (code)", "Fully coded"}

    def test_each_family_is_asked_about_its_own_people(self, study):
        """Sam rated; the code columns state Dana's own coding. Only the scores are withheld."""
        study.workload.magnitude_min, study.workload.magnitude_max = 1.0, 5.0
        study.apply(study.workload, study.turns["Ana"], user=SAM, magnitude=4.0)
        study.put(study.workload, basis=cv.CODE_BASIS_ONE_CODER, coder=DANA)
        assert _withheld(study, DANA) == {"Workload (score)", "Workload (rated passages)"}

    def test_what_is_derived_from_one_goes_with_it(self, study):
        study.apply(study.trust, study.turns["Ana"], user=SAM)
        study.put(study.trust)
        band = study.add(DatasetColumn(
            dataset_id=study.table.id, column_text="Band", column_type=ColumnType.NOMINAL,
            sequence_order=50, display_order=50, source="manual",
            derived_from_column_id=study.columns()["Trust (code)"].id))
        assert band.id in ps.withheld_rating_column_ids(study.db, study.table, [DANA])

    def test_the_data_view_leaves_them_out(self, study):
        study.apply(study.trust, study.turns["Ana"], user=SAM)
        study.mark(study.group)
        study.put(study.trust)
        shown = asyncio.run(get_dataset_data(
            study.pid, study.table.id, offset=0, limit=100, coder_ids=str(DANA),
            user=study.db.get(User, DANA), db=study.db))
        assert [c.column_text for c in shown.columns] == ["Participant ID"]
        assert shown.withheld_rating_columns == 2

    def test_with_no_record_everyone_who_coded_or_marked_is_assumed_to_be_in_it(self, study):
        """An import writes no record. Sam is archived and only marked; he still counts."""
        study.mark(study.group, user=SAM)
        study.put(study.trust, basis=cv.CODE_BASIS_ONE_CODER, coder=DANA)
        study.table.managed_coder_ids = None
        study.db.get(User, SAM).archived = True
        study.db.flush()
        assert ps.code_column_coder_ids(study.db, study.pid) == {SAM}
        assert _withheld(study, DANA) == {"Trust (code)", "Fully coded"}

    def test_while_the_cells_are_rewritten_the_record_holds_both_sets(self, study, monkeypatch):
        """From Sam's coding to Dana's: between two batches the table holds some of each."""
        study.mark(study.group, user=SAM)
        study.mark(study.group, user=DANA)
        study.put(study.trust, basis=cv.CODE_BASIS_ONE_CODER, coder=SAM)
        seen = []
        real = ps._write_cell_plan

        def watching(db, plan):
            seen.append(ps.parse_managed_rater_ids(study.table.managed_coder_ids))
            return real(db, plan)

        monkeypatch.setattr(ps, "_write_cell_plan", watching)
        study.put(study.trust, basis=cv.CODE_BASIS_ONE_CODER, coder=DANA)
        assert set(seen) == {frozenset({SAM, DANA})}
        assert ps.parse_managed_rater_ids(study.table.managed_coder_ids) == {DANA}

    def test_a_new_column_is_withheld_before_its_first_refresh(self, study):
        study.apply(study.trust, study.turns["Ana"], user=SAM)
        dataset = ps.get_participant_dataset(study.db, study.pid)
        assert dataset is None
        from app.services.participant_dataset import create_participant_dataset
        dataset = create_participant_dataset(study.db, study.pid)
        cv.choose(study.db, dataset, [study.trust.id], cv.Settings())
        assert dataset.managed_coder_ids is None
        assert _withheld(study, DANA) == {"Trust (code)", "Fully coded"}


# ── The endpoints ────────────────────────────────────────────────────────────


class TestTheDoor:
    def test_it_says_what_is_there_to_finish_and_what_is_chosen(self, study):
        study.apply(study.trust, study.cal_other)
        study.mark(study.group)
        study.put(study.trust, questions=[study.why])
        state = study.get()
        assert [(s.name, s.dataset_name, s.participants, s.counted, s.has_coding)
                for s in state.sources] == [
            ("Focus group", None, 2, True, None), ("Diary", None, 1, True, None),
            ("Why?", "Survey", 1, True, False), ("Anything else?", "Survey", 1, False, True)]
        assert (state.code_ids, state.basis) == ([study.trust.id], "team_decision")
        assert (state.progress.fully_coded, state.progress.unfinished) == (1, 2)

    def test_only_a_persons_coding_counts_as_a_start_on_a_question(self, study):
        study.apply(study.trust, study.cal_why, user=ROBOT)
        study.apply(study.trust, study.cal_other, user=SAM)
        assert [(s.name, s.has_coding) for s in study.get().sources if s.dataset_name] == [
            ("Why?", False), ("Anything else?", True)]

    @pytest.mark.parametrize("ticked", [(), ("why",), ("why", "other")])
    def test_the_progress_shown_is_the_one_a_refresh_reports(self, study, ticked):
        """The window reads every question once and cuts; the refresh reads the ticked ones."""
        study.mark(study.group, study.why)
        saved = study.put(study.trust, questions=[getattr(study, q) for q in ticked])
        assert study.get().progress == saved.progress

    def test_before_anything_is_chosen(self, study):
        state = study.get()
        assert (state.code_ids, state.progress) == ([], None)
        assert len(state.sources) == 4
        assert study.table is None   # a read makes nothing

    def test_a_blind_viewer_is_not_told_how_far_the_team_has_got(self, study):
        """🔴 Fail closed: the request must SAY the viewer is not blind."""
        study.apply(study.trust, study.cal_other, user=SAM)
        study.mark(study.group, user=SAM)
        saved = study.put(study.trust, include_team=False)
        assert saved.progress is None
        state = study.get(include_team=False)
        assert state.progress is None
        # Sam's coding on the second question is not hers to know of.
        assert [s.has_coding for s in state.sources if s.name == "Anything else?"] == [False]

    @pytest.mark.parametrize("include_team", [True, False])
    def test_the_tables_own_refresh_says_it_too_and_only_when_asked(self, study, include_team):
        study.mark(study.group)
        study.put(study.trust)
        told = refresh_participants_dataset(
            study.pid, user=study.db.get(User, DANA), db=study.db, include_team=include_team)
        assert told.code_progress == (study.get().progress if include_team else None)

    def test_nor_whose_coding_was_chosen(self, study):
        study.put(study.trust, basis=cv.CODE_BASIS_ONE_CODER, coder=SAM)
        state = study.get(include_team=False)
        assert (state.coder_id, state.coder_hidden, state.progress) == (None, True, None)
        # …and she can still change the codes without naming him.
        study.put(study.workload, basis=cv.CODE_BASIS_ONE_CODER, include_team=False)
        assert study.get().coder_id == SAM

    def test_her_own_progress_is_hers(self, study):
        study.mark(study.group)
        saved = study.put(study.trust, basis=cv.CODE_BASIS_ONE_CODER, coder=DANA, include_team=False)
        assert saved.progress.fully_coded == 1
        state = study.get(include_team=False)
        assert (state.coder_id, state.coder_hidden) == (DANA, False)
        assert state.progress.fully_coded == 1

    def test_the_choice_is_recorded_by_id_only(self, study):
        study.put(study.trust, questions=[study.why])
        entry = study.db.query(AuditEntry).filter_by(action="code_variables_set").one()
        details = entry.details if isinstance(entry.details, dict) else json.loads(entry.details)
        assert details == {"code_ids": [study.trust.id], "question_ids": [study.why.id],
                           "basis": "team_decision"}

    def test_another_projects_code_is_refused(self, study):
        theirs = Study(study.db, "Other").trust
        with pytest.raises(HTTPException) as refused:
            study.put(study.trust, theirs)
        assert refused.value.status_code == 404
        assert study.table is None

    def test_another_projects_question_is_refused(self, study):
        theirs = Study(study.db, "Other").why
        with pytest.raises(HTTPException) as refused:
            study.put(study.trust, questions=[theirs])
        assert refused.value.status_code == 400

    def test_a_universal_code_and_a_retired_one_are_refused_in_words(self, study):
        retired = study.code("Old", is_active=False)
        for code, words in ((study.unclear, "set aside"), (retired, "inactive")):
            with pytest.raises(HTTPException, match=words):
                study.put(code)

    def test_a_chosen_code_that_was_retired_stays(self, study):
        study.put(study.trust)
        study.trust.is_active = False
        study.put(study.trust, study.workload)
        assert "Trust (code)" in study.columns()

    @pytest.mark.parametrize("coder", [None, ROBOT, SAM, 999])
    def test_a_coder_whose_marks_cannot_count_is_refused(self, study, coder):
        study.db.get(User, SAM).archived = True
        study.db.flush()
        with pytest.raises(HTTPException) as refused:
            study.put(study.trust, basis=cv.CODE_BASIS_ONE_CODER, coder=coder)
        assert refused.value.status_code == 400

    def test_a_synonym_becomes_its_groups_code_unless_it_has_a_column(self, study):
        faith, hope = study.code("Faith"), study.code("Hope")
        study.put(faith)
        group = study.add(CodeEquivalenceGroup(
            project_id=study.pid, label="Trust", canonical_code_id=study.trust.id))
        for c in (study.trust, faith, hope):
            c.code_equivalence_group_id = group.id
        study.db.flush()
        study.put(faith, hope)
        assert list(study.columns()) == ["Participant ID", "Fully coded", "Faith (code)", "Trust (code)"]

    def test_a_busy_table_is_a_409(self, study, monkeypatch):
        def busy(*_a, **_k):
            raise ps.ParticipantTableBusy("busy")
        monkeypatch.setattr("app.routers.code_variables.refresh_participant_dataset", busy)
        with pytest.raises(HTTPException) as refused:
            study.put(study.trust)
        assert refused.value.status_code == 409

    def test_choosing_nothing_makes_no_table(self, study):
        assert study.put().dataset_id is None
        assert study.table is None


class TestThePreview:
    """The setup window's answer before anything is saved. One question of every test: does it
    say what saving then does?"""

    @pytest.mark.parametrize("ticks, unticks", [
        ((), ()), (("group",), ()), (("group", "diary", "why"), ()), (("group",), ("why",))])
    def test_it_says_what_saving_then_does(self, study, ticks, unticks):
        study.mark(study.why)
        before = _everything(study)
        choice = dict(questions=[study.why], mark=[getattr(study, s) for s in ticks],
                      unmark=[getattr(study, s) for s in unticks])
        said = study.preview(study.trust, **choice)
        assert _everything(study) == before, "a preview writes nothing"
        saved = study.put(study.trust, **choice)
        assert (said.progress, said.columns_added) == (saved.progress, saved.columns_added)
        assert {(s.source_type, s.source_id) for s in said.unfinished} == {
            (s.source_type, s.source_id) for s in study.get().sources
            if s.counted and (s.source_type, s.source_id) not in _marked(study)}

    def test_a_tick_covers_the_codebook_as_it_is_now(self, study):
        study.mark(study.group, study.diary)
        fresh = study.code("Added later")
        assert study.preview(fresh).progress.fully_coded == 0
        said = study.preview(fresh, mark=[study.group])
        assert (said.progress.fully_coded, [s.source_id for s in said.unfinished]) == (
            1, [study.diary.id])

    def test_what_blanks_a_person_is_told_from_what_blanks_one_code(self, study):
        """🔴 A code added since blanks itself alone, so the sources marked before it are not why
        anybody is wholly blank (found in the running app, 2026-12-15)."""
        study.mark(study.group)           # Ana's all; Ben has a diary nobody finished
        fresh = study.code("Added later")
        said = study.preview(study.trust, fresh)
        assert (said.progress.partly, said.progress.unfinished) == (1, 1)
        assert [s.source_id for s in said.partly_finished] == [study.group.id]
        assert {(s.source_type, s.source_id) for s in said.unfinished} == {
            ("conversation", study.group.id), ("document", study.diary.id)}
        alone = study.preview(study.trust)
        assert ([s.source_id for s in alone.unfinished], alone.partly_finished) == (
            [study.diary.id], [])

    def test_unticking_mine_leaves_a_colleagues_mark_standing(self, study):
        study.mark(study.group)
        study.mark(study.group, user=SAM)
        assert study.preview(study.trust, unmark=[study.group]).progress.fully_coded == 1

    def test_my_ticks_say_nothing_about_another_coders_coding(self, study):
        said = study.preview(study.trust, mark=[study.group], basis=cv.CODE_BASIS_ONE_CODER,
                             coder=SAM)
        assert said.progress.fully_coded == 0

    def test_a_question_with_a_late_answer_is_still_to_finish(self, study):
        study.mark(study.why)
        study.answer("Ana", study.why, "I came late.", at=DAY + timedelta(days=1))
        said = study.preview(study.trust, questions=[study.why], mark=[study.group, study.diary])
        assert [s.source_id for s in said.unfinished] == [study.why.id]
        assert said.progress.unfinished == 1

    def test_it_names_the_chart_a_removed_variable_takes_with_it(self, study):
        study.put(study.trust, study.workload)
        study.add(MetricDefinition(
            project_id=study.pid, name="Trust by school", metric_type="frequency", config="{}",
            input_source_type="dataset_column",
            input_source_id=study.columns()["Trust (code)"].id))
        said = study.preview(study.workload)
        assert (said.columns_added, said.columns_removed) == (0, 1)
        assert said.removal.saved_metrics_removed == ["Trust by school"]
        assert study.preview(study.trust, study.workload).removal is None
        # The last one takes *Fully coded* with it, and then nobody is filled in.
        none = study.preview()
        assert (none.columns_removed, none.progress, none.unfinished) == (3, None, None)

    def test_a_synonym_is_shown_as_the_code_it_becomes(self, study):
        group = study.add(CodeEquivalenceGroup(project_id=study.pid, label="Both"))
        study.trust.code_equivalence_group_id = study.workload.code_equivalence_group_id = group.id
        study.db.flush()
        said = study.preview(study.trust, study.workload)
        assert (len(said.code_ids), said.columns_added) == (1, 2)
        assert study.put(study.trust, study.workload).columns_added == 2
        assert study.get().code_ids == said.code_ids

    def test_a_blind_viewer_is_told_which_codes_count_as_one_and_nobodys_progress(self, study):
        """#2233: her window judges her own marks, and a mark covers a synonym group only by listing all of it."""
        assert study.get(include_team=False).synonyms == []
        faith, gone = study.code("Faith"), study.code("Belief")
        group = study.add(CodeEquivalenceGroup(project_id=study.pid, label="Trust"))
        for code in (study.trust, faith, gone):
            code.code_equivalence_group_id = group.id
        gone.is_active = False              # nobody can look for it, so no mark is asked to list it
        study.db.flush()
        said = study.get(include_team=False)
        assert said.synonyms == [sorted([study.trust.id, faith.id])] and said.progress is None

    def test_a_refusal_is_a_sentence_beside_the_choice(self, study):
        said = study.preview(study.unclear)
        assert "cannot be a variable" in said.refusal and said.progress is None
        with pytest.raises(HTTPException) as refused:
            study.put(study.unclear)
        assert refused.value.detail == said.refusal

    def test_a_removal_that_would_break_a_group_says_so(self, study, monkeypatch):
        study.put(study.trust)
        refusal = HTTPException(409, {"error": "cross_dataset_unpaired", "message": "Not that one."})
        real = cv.plan_column_removal

        def broken(*args):
            plan = real(*args)
            plan.refusal = refusal
            return plan
        monkeypatch.setattr("app.routers.code_variables.plan_column_removal", broken)
        assert study.preview().refusal == "Not that one."

    def test_a_blind_viewer_is_told_the_columns_and_not_the_progress(self, study):
        """🔴 Which sources are unfinished is as much a colleague's progress as the count."""
        study.mark(study.group, user=SAM)
        said = study.preview(study.trust, include_team=False)
        assert (said.columns_added, said.progress, said.unfinished, said.partly_finished) == (
            2, None, None, None)
        own = study.preview(study.trust, include_team=False, mark=[study.diary],
                            basis=cv.CODE_BASIS_ONE_CODER, coder=DANA)
        assert own.progress is not None and own.unfinished is not None

    @pytest.mark.parametrize("door", ["preview", "put"])
    @pytest.mark.parametrize("which", ["mark", "unmark"])
    def test_another_projects_source_is_refused(self, study, door, which):
        theirs = Study(study.db, "Other").group
        with pytest.raises(HTTPException) as refused:
            getattr(study, door)(study.trust, **{which: [theirs]})
        assert (refused.value.status_code, refused.value.detail) == (404, "Conversation not found")


class TestTicksSavedWithTheChoice:
    def test_they_are_the_callers_own_and_are_recorded(self, study):
        study.put(study.trust, mark=[study.group, study.diary])
        study.put(study.trust, unmark=[study.diary])
        assert _marked(study) == {("conversation", study.group.id)}
        assert {m.user_id for m in study.db.query(CodingMark)} == {DANA}
        acts = [(e.action, e.entity_type) for e in study.db.query(AuditEntry)
                .filter(AuditEntry.action.like("%marked_fully_coded")).order_by(AuditEntry.id)]
        assert acts == [("marked_fully_coded", "conversation"), ("marked_fully_coded", "document"),
                        ("unmarked_fully_coded", "document")]

    def test_the_refresh_reads_them(self, study):
        assert study.put(study.trust, mark=[study.group]).progress.fully_coded == 1
        assert study.column("Fully coded") == {"Ana": "Yes", "Ben": "No"}

    def test_a_refused_choice_marks_nothing(self, study):
        with pytest.raises(HTTPException):
            study.put(study.unclear, mark=[study.group])
        study.db.rollback()
        assert _marked(study) == set()

    def test_they_are_kept_when_no_code_is_chosen(self, study):
        assert study.put(mark=[study.group]).dataset_id is None
        study.db.rollback()
        assert _marked(study) == {("conversation", study.group.id)}


def _marked(study):
    return {(m.source.type, m.source.id)
            for m in cm.marks_of_coder(study.db, study.pid, DANA)}


def _everything(study):
    study.db.expire_all()
    return (_marked(study), study.table is None, study.db.query(DatasetColumn).count(),
            study.db.query(AuditEntry).count())


class TestTheSizeLimit:
    """4 people. Table cells = people × (others + Fully coded + codes)."""

    def _limits(self, monkeypatch, *, table, project):
        monkeypatch.setattr("app.services.dataset_import.MAX_DATASET_CELLS", table)
        monkeypatch.setattr("app.services.project_portability.MAX_PROJECT_EXPORT_VALUES", project)

    def test_the_table_limit(self, study, monkeypatch):
        self._limits(monkeypatch, table=12, project=10_000)   # ID + Fully coded + 1 code
        assert cv.room_for_codes(study.db, study.pid) == 1
        with pytest.raises(HTTPException, match="room for 1 code as variables, and 2 are chosen"):
            study.put(study.trust, study.workload)
        assert study.table is None
        study.put(study.trust)
        assert cv.room_for_codes(study.db, study.pid) == 1   # its own columns are not counted twice

    def test_the_project_files_limit(self, study, monkeypatch):
        # 2 survey values + 4 IDs the table would add = 6; 8 more hold Fully coded and one code.
        self._limits(monkeypatch, table=10_000, project=14)
        assert cv.room_for_codes(study.db, study.pid) == 1
        self._limits(monkeypatch, table=10_000, project=13)
        assert cv.room_for_codes(study.db, study.pid) == 0

    def test_the_files_limit_counts_every_cell_as_filled(self, study, monkeypatch):
        """Nothing is finished, so the columns are nearly empty today; finishing fills them."""
        self._limits(monkeypatch, table=10_000, project=14)
        study.put(study.trust)
        assert cv.room_for_codes(study.db, study.pid) == 1

    def test_a_table_over_its_limit_can_still_shrink(self, study, monkeypatch):
        study.put(study.trust, study.workload)
        self._limits(monkeypatch, table=4, project=10_000)
        study.put(study.trust)
        assert "Workload (code)" not in study.columns()

    def test_no_people_no_limit(self, study):
        empty = study.add(Project(name="Empty", user_id=1))
        assert cv.room_for_codes(study.db, empty.id) is None


# ── The project file (D412) ──────────────────────────────────────────────────


def _export(study, tmp_path, name="copy.mmproject"):
    study.db.flush()
    dest = tmp_path / name
    dest.write_bytes(pp.export_project(study.db, study.pid, tmp_path / "docs").getvalue())
    return dest


def _import(study, path, tmp_path, mode="new", **kw):
    study.db.flush()
    pid, _ = pp.import_project(
        study.db, path, tmp_path / "docs", user_id=1, import_mode=mode, **kw)
    study.db.flush()
    study.db.expire_all()
    return pid


class TestTheProjectFile:
    def _copy(self, study, tmp_path, *, drop=()):
        """The choice and its columns in a second project, whose ids all differ. ``drop``:
        people the file leaves out, as one from before #2017 did (`drop_file_coders`)."""
        path = _export(study, tmp_path)
        if drop:
            drop_file_coders(path, drop)
        new = _import(study, path, tmp_path)
        table = get_participant_dataset(study.db, new)
        codes = {c.name: c.id for c in study.db.query(Code).filter(Code.project_id == new)}
        return new, table, codes

    def test_the_choice_arrives_in_the_new_projects_ids(self, study, tmp_path):
        study.apply(study.trust, study.turns["Ana"])
        study.mark(study.group)
        study.put(study.trust, questions=[study.why])
        new, table, codes = self._copy(study, tmp_path)
        assert cv.chosen_code_ids(study.db, table) == [codes["Trust"]] != [study.trust.id]
        settings = cv.parse_settings(table.managed_settings)
        names = {i: n for i, (n, _d) in cv.text_questions(study.db, new).items()}
        assert [names[q] for q in settings.question_ids] == ["Why?"]
        assert table.managed_coder_ids is None   # the record is this install's refresh's to make

    def test_and_a_refresh_there_changes_no_cell(self, study, tmp_path):
        study.apply(study.trust, study.turns["Ana"])
        _finish_everything(study)
        study.put(study.trust, study.workload, questions=[study.why])
        new, _table, _codes = self._copy(study, tmp_path)
        report = ps.refresh_participant_dataset(study.db, new)
        assert (report.cells_written, report.cells_cleared, report.columns_added) == (0, 0, 0)

    def test_a_chosen_coder_who_coded_nothing_comes_with_the_choice(self, study, tmp_path):
        """#2017 — the file names the chosen coder, whether or not they coded."""
        study.apply(study.trust, study.turns["Ana"])
        study.mark(study.group, user=DANA)
        study.put(study.trust, basis=cv.CODE_BASIS_ONE_CODER, coder=SAM)
        new, table, _codes = self._copy(study, tmp_path)
        settings = cv.parse_settings(table.managed_settings)
        assert (settings.basis, settings.coder_id) == ("one_coder", SAM)

    def test_a_chosen_coder_who_did_not_come_becomes_nobody(self, study, tmp_path):
        """🔴 A file from before #2017 does not name Sam, who coded nothing. Never the team."""
        study.apply(study.trust, study.turns["Ana"])
        study.mark(study.group, user=SAM)
        study.mark(study.group, user=DANA)
        study.put(study.trust, basis=cv.CODE_BASIS_ONE_CODER, coder=SAM)
        new, table, _codes = self._copy(study, tmp_path, drop=[SAM])
        settings = cv.parse_settings(table.managed_settings)
        assert (settings.basis, settings.coder_id) == ("one_coder", None)
        ps.refresh_participant_dataset(study.db, new)
        column = next(c for c in table.columns if c.column_text == "Trust (code)")
        assert study.db.query(DatasetValue).filter_by(column_id=column.id).count() == 0

    def test_a_merge_keeps_this_projects_own_choice(self, study, tmp_path):
        study.put(study.trust, questions=[study.why])
        path = _export(study, tmp_path)
        study.put(study.workload, questions=[study.other])
        _import(study, path, tmp_path, mode="merge", target_project_id=study.pid)
        assert list(study.columns()) == ["Participant ID", "Fully coded", "Workload (code)"]
        assert cv.parse_settings(study.table.managed_settings).question_ids == {study.other.id}

    def test_remap_drops_a_question_and_never_keeps_an_id_it_cannot_place(self):
        raw = cv.settings_text(cv.Settings("one_coder", 4, frozenset({10, 11})))
        moved = cv.parse_settings(cv.remap_settings(
            raw, {"coders": {4: 40}, "dataset_columns": {10: 100}}))
        assert moved == cv.Settings("one_coder", 40, frozenset({100}))
        assert cv.remap_settings("{", {}) is None


# ── One vocabulary, three places ─────────────────────────────────────────────


class TestTheVocabulary:
    def test_the_basis_is_the_same_in_the_schema_and_the_client(self):
        assert set(get_args(CodeVariableBasis)) == cv.CODE_BASES
        client = (Path(__file__).resolve().parents[2]
                  / "frontend/src/lib/magnitude-rollup-basis.ts").read_text(encoding="utf-8")
        union = re.search(r"export type CodeColumnBasis = (.+)", client).group(1)
        assert set(re.findall(r"'([a-z_]+)'", union)) == cv.CODE_BASES
        assert "satisfies Record<CodeColumnBasis, string>" in client

    def test_a_spec_is_refused_a_code_it_does_not_take(self):
        with pytest.raises(ValueError):
            ps.build_managed_spec("fully_coded", 3)
        with pytest.raises(ValueError):
            ps.build_managed_spec("code_applied", None)
        assert ps.parse_managed_spec('{"kind": "code_applied"}') is None

    def test_every_refused_edit_is_answered_for_every_kind(self):
        from app.services import participant_dataset as pd
        assert set(pd._CODE_REFUSALS) == set(pd._COLUMN_REFUSALS) == set(MANAGED_COLUMN_ACTIONS)

    def test_the_way_out_a_refusal_names_is_one_that_works(self, study):
        """#2019: both said to derive a variable, which needs a saved rule, and making that rule
        is what was refused. A computed variable takes the answers, and keeps a blank blank."""
        from app.routers.dataset import create_computed_column
        from app.schemas.dataset import ComputedColumnCreate
        from app.services import participant_dataset as pd

        for action in (pd.ACTION_RECODE, pd.ACTION_VALUE_LABELS):
            assert "computed variable" in pd._CODE_REFUSALS[action]
            assert "erive" not in pd._CODE_REFUSALS[action]
        study.apply(study.trust, study.turns["Ana"])
        study.mark(study.group)          # Ana is finished; Ben also wrote a diary
        study.put(study.trust)
        assert study.column("Trust (code)") == {"Ana": "Applied"}

        made = asyncio.run(create_computed_column(
            study.pid, study.table.id,
            ComputedColumnCreate(column_text="Raised trust", column_type="nominal",
                                 expression='IF([Trust (code)] == "Applied", "raised it", "did not")'),
            user=study.db.get(User, DANA), db=study.db))
        cells = {p: v for p, v in study.db.query(Participant.identifier, DatasetValue.value_text)
                 .join(DatasetRow, DatasetRow.participant_id == Participant.id)
                 .join(DatasetValue, DatasetValue.row_id == DatasetRow.id)
                 .filter(DatasetValue.column_id == made.id)}
        assert {p: v for p, v in cells.items() if v} == {"Ana": "raised it"}
