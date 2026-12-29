"""#2165 — a merge that brings something to work the participant table out from says so.

A colleague's coding arrived and the table went on saying *Not applied*, with nothing on any
screen to say it was old: the merge marked the table only where it brought back an archived
coder or a "fully coded" mark. `test_participant_table_doors.py` passed it, because it accepts a
door that marks on ANY branch. So each test here pins the state a merge leaves: one thing comes,
and the table is out of date, or is not.

The world is `test_code_variables.Study`: people, a focus group, a diary, a survey with two
open-text questions, and the code variable *Trust*.
"""

from __future__ import annotations

import pytest

from app.models.code import Code
from app.models.code_application import CodeApplication
from app.models.conversation import Conversation
from app.models.dataset import ColumnType, Dataset, DatasetColumn, DatasetRow, DatasetValue
from app.models.document import Document
from app.models.memo import Memo
from app.models.observation import Observation
from app.models.participant import Participant
from app.models.segment import Segment
from app.services import project_portability as pp
from tests.test_code_variables import SAM, Study, _export

QUIET, OLD = False, True


@pytest.fixture
def study(db_session):
    study = Study(db_session)
    study.score = study.add(DatasetColumn(
        dataset_id=study.survey.id, column_name="Score", column_text="Score",
        column_type=ColumnType.NUMERIC, sequence_order=2, display_order=2))
    study.put(study.trust, questions=[study.why])
    return study


def _theirs(study, tmp_path, made: list) -> dict:
    """The colleague's copy: this project with `made` in it. Then those are taken out again here,
    past every door, so nothing but the merge can bring them back."""
    db = study.db
    path = _export(study, tmp_path)
    for obj in reversed(made):
        db.delete(obj)
        db.flush()
    db.expire_all()
    study.refresh()
    assert study.table.managed_stale is False
    return path


def _merge(study, path, tmp_path, **kw) -> dict:
    report: dict = {}
    pp.import_project(study.db, path, tmp_path / "docs", user_id=1, import_mode="merge",
                      target_project_id=study.pid, report=report, **kw)
    study.db.flush()
    study.db.expire_all()
    return report


# ── What can come ────────────────────────────────────────────────────────────


def _coding(study):
    return [study.apply(study.trust, study.turns["Ana"], user=SAM)]


def _coding_of_an_answer(study):
    return [study.apply(study.trust, study.cal_why, user=SAM)]


def _person(study):
    return [study.add(Participant(project_id=study.pid, identifier="Eve"))]


def _interview(study):
    """Ana, heard once more, and nobody has coded it: her material is finished no longer."""
    talk = study.add(Conversation(project_id=study.pid, name="Second talk"))
    return [talk, study.add(Segment(conversation_id=talk.id, sequence_order=0, text="Again.",
                                    speaker_id=study.speakers["Ana"].id))]


def _document(study, person):
    doc = study.add(Document(project_id=study.pid, name="Plan", source_filename="p.txt",
                             source_format="txt", participant_id=person))
    return [doc, study.add(Segment(document_id=doc.id, sequence_order=0, text="A plan."))]


def _their_document(study):
    return _document(study, study.people["Cal"].id)


def _nobodys_document(study):
    return _document(study, None)


def _clip(study):
    seen = study.add(Observation(project_id=study.pid, name="Lesson", media_duration_seconds=60.0))
    return [seen, study.add(Segment(observation_id=seen.id, sequence_order=0, text="clip",
                                    start_time=0.0, end_time=5.0))]


def _cell(study, column, words, number=None):
    row = study.add(DatasetRow(dataset_id=study.survey.id, participant_id=study.people["Dee"].id))
    return [row, study.add(DatasetValue(row_id=row.id, column_id=column.id, value_text=words,
                                        value_numeric=number))]


def _answer(study):
    return _cell(study, study.why, "Because of Dee.")


def _number(study):
    return _cell(study, study.score, "12", 12.0)


def _another_survey(study):
    data = study.add(Dataset(project_id=study.pid, name="Attendance"))
    days = study.add(DatasetColumn(dataset_id=data.id, column_name="Days", column_text="Days",
                                   column_type=ColumnType.NUMERIC, sequence_order=0, display_order=0))
    row = study.add(DatasetRow(dataset_id=data.id, participant_id=study.people["Ana"].id))
    return [data, days, row, study.add(DatasetValue(row_id=row.id, column_id=days.id,
                                                    value_text="9", value_numeric=9.0))]


def _memo(study):
    return [study.add(Memo(project_id=study.pid, numeric_id=1, entity_type="project",
                           entity_id=study.pid, content="A thought."))]


def _nothing(study):
    return []


@pytest.mark.parametrize("comes, table_is", [
    (_coding, OLD), (_coding_of_an_answer, OLD), (_person, OLD), (_interview, OLD),
    (_their_document, OLD), (_answer, OLD),
    # And what no score or code variable is worked out from: no warning beside a number that
    # cannot have moved (#1149).
    (_nobodys_document, QUIET), (_clip, QUIET), (_number, QUIET), (_another_survey, QUIET),
    (_memo, QUIET), (_nothing, QUIET),
])
def test_what_comes_decides(study, tmp_path, comes, table_is):
    made = comes(study)
    before = {type(o): study.db.query(type(o)).count() for o in made}
    path = _theirs(study, tmp_path, made)
    _merge(study, path, tmp_path)
    assert {k: study.db.query(k).count() for k in before} == before, "the merge brought nothing"
    assert study.table.managed_stale is table_is


# ── The case as it was filed ─────────────────────────────────────────────────


def test_the_cell_says_not_applied_until_the_table_is_refreshed(study, tmp_path):
    path = _theirs(study, tmp_path, _coding(study))
    study.mark(study.group, study.diary, study.why)
    study.refresh()
    assert study.column("Trust (code)")["Ana"] == "Not applied"
    report = _merge(study, path, tmp_path)
    assert (report["applications_added"], report["coding_marks_added"]) == (1, 0)
    assert study.column("Trust (code)")["Ana"] == "Not applied"
    assert study.table.managed_stale is True
    study.refresh()
    assert study.column("Trust (code)")["Ana"] == "Applied"


def test_merged_a_second_time_it_brings_nothing(study, tmp_path):
    path = _theirs(study, tmp_path, _coding(study))
    _merge(study, path, tmp_path)
    study.refresh()
    assert _merge(study, path, tmp_path)["duplicates_skipped"] == 1
    assert study.table.managed_stale is False


# ── A code of theirs, on nothing yet ─────────────────────────────────────────


@pytest.mark.parametrize("decision, table_is", [("collapse", OLD), ("link", OLD), ("new", QUIET)])
def test_their_code_made_one_with_ours(study, tmp_path, decision, table_is):
    """*Trust* now stands for *Belief* too, which nobody here looked for, so a finished
    interview is not finished for it. As a code of its own it changes nothing."""
    belief = study.code("Belief")
    uuid = belief.uuid
    path = _theirs(study, tmp_path, [belief])
    choice = {"action": decision}
    if decision != "new":
        choice["target_code_id"] = study.trust.id
    _merge(study, path, tmp_path, code_mapping={uuid: choice})
    assert study.db.query(CodeApplication).count() == 0
    assert (study.db.query(Code).filter(Code.name == "Belief").count() == 0) == (decision == "collapse")
    assert study.table.managed_stale is table_is


# ── Their table, where there was none ────────────────────────────────────────


def test_their_table_was_worked_out_from_their_copy_alone(study, tmp_path):
    """Here is a coding theirs does not hold, and no table: the one that arrives says nothing
    of it."""
    path = _export(study, tmp_path)
    study.db.delete(study.table)
    study.db.flush()
    study.db.expire_all()
    study.apply(study.trust, study.turns["Ben"])
    assert study.table is None
    _merge(study, path, tmp_path)
    assert study.table.managed_stale is True
