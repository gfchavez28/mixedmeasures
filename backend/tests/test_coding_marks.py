"""#1629 (ROADMAP row 62, D403/D404/D412) — the "fully coded" mark.

A mark is what will let a participant variable say *Not applied*, so every test here asks one
question: does it ever claim more than somebody did? What a mark covers, what happens to it
when the codebook changes, and what two copies of a project may tell each other.

⚠️ **The caller is the HIGHER user id wherever two coders share a source** — the unique index
is `(source, user_id)`, so a query that lost its coder filter still finds the lowest id's row
by luck (`magnitude-coding.md` §4).
"""
import asyncio
import json
from datetime import datetime, timedelta

import pytest
from fastapi import HTTPException
from sqlalchemy import text

from app.models.audit import AuditEntry
from app.models.code import Code
from app.models.code_application import CodeApplication
from app.models.code_equivalence_group import CodeEquivalenceGroup
from app.models.coding_mark import CodingMark
from app.models.conversation import Conversation
from app.models.dataset import ColumnType, Dataset, DatasetColumn, DatasetRow, DatasetValue
from app.models.document import Document
from app.models.project import Project
from app.models.segment import Segment
from app.models.user import User
from app.routers.codes import merge_codes
from app.routers.coding_marks import list_coding_marks, set_coding_marks
from app.schemas.coding_mark import CodingMarkSourceType, CodingMarksUpdate
from app.services import coding_marks as cm
from app.services import project_portability as pp
from tests.archive_support import archive_extras, archive_payload, drop_file_coders, write_archive

MARK_DAY = datetime(2026, 12, 15, 10, 0, 0)


# ── Fixture helpers ──────────────────────────────────────────────────────────


def _coder(db, uid, name):
    if db.get(User, uid) is None:
        db.add(User(id=uid, username=name, password_hash=None, coder_type="human"))
        db.flush()
    return db.get(User, uid)


def _code(db, pid, numeric, name, **kw):
    code = Code(project_id=pid, numeric_id=numeric, name=name, **kw)
    db.add(code)
    db.flush()
    return code


class Study:
    """One project: an interview, a report, a survey question with two answers, and four codes
    (one universal, one retired)."""

    def __init__(self, db, name="Study"):
        self.db = db
        _coder(db, 1, "testuser")
        self.me = _coder(db, 7, "Dana")
        self.colleague = _coder(db, 3, "Sam")
        p = Project(name=name, user_id=1)
        db.add(p)
        db.flush()
        self.pid = p.id
        self.unclear = _code(db, p.id, 1, "Unclear", is_universal=True)
        self.trust = _code(db, p.id, 2, "Trust")
        self.workload = _code(db, p.id, 3, "Workload")
        self.retired = _code(db, p.id, 4, "Retired", is_active=False)
        self.interview = Conversation(project_id=p.id, name="Interview")
        self.report = Document(project_id=p.id, name="Report", source_filename="r.txt", source_format="txt")
        self.survey = Dataset(project_id=p.id, name="Survey")
        db.add_all([self.interview, self.report, self.survey])
        db.flush()
        self.turn = Segment(conversation_id=self.interview.id, sequence_order=0, text="I trust them.")
        self.question = DatasetColumn(
            dataset_id=self.survey.id, column_code="Q1", column_name="Why?", column_text="Why?",
            column_type=ColumnType.OPEN_TEXT, sequence_order=0, display_order=0, source="manual")
        self.score = DatasetColumn(
            dataset_id=self.survey.id, column_code="Q2", column_name="Score", column_text="Score",
            column_type=ColumnType.NUMERIC, sequence_order=1, display_order=1)
        db.add_all([self.turn, self.question, self.score])
        db.flush()
        self.first = self.answer("Because it helps.", MARK_DAY - timedelta(days=2))
        self.second = self.answer("It was fine.", MARK_DAY - timedelta(days=1))

    def answer(self, words, created_at, question=None):
        row = DatasetRow(dataset_id=self.survey.id, created_at=created_at)
        self.db.add(row)
        self.db.flush()
        self.db.add(DatasetValue(row_id=row.id, column_id=(question or self.question).id, value_text=words))
        self.db.flush()
        return row

    def apply(self, code, user, segment=None):
        self.db.add(CodeApplication(
            segment_id=(segment or self.turn).id, code_id=code.id, user_id=user.id, origin="human"))
        self.db.flush()

    def mark(self, source, *, user=None, codes=None, at=MARK_DAY):
        """A mark made at a known moment. Through the service's own writer, so the stored form
        is the one the app writes."""
        codes = [self.trust, self.workload] if codes is None else codes
        cm._write(self.db, self.pid, (user or self.me).id, self.source(source), at, [c.id for c in codes])

    def source(self, obj) -> cm.Source:
        return cm.Source({Conversation: cm.CONVERSATION, Document: cm.DOCUMENT,
                          DatasetColumn: cm.QUESTION}[type(obj)], obj.id)

    def view(self, source, user=None) -> cm.MarkView | None:
        found = cm.marks_of_coder(self.db, self.pid, (user or self.me).id, [self.source(source)])
        assert len(found) <= 1
        return found[0] if found else None

    def to_check(self, source, user=None) -> list[str]:
        return [c.name for c in self.view(source, user).codes_to_check]


@pytest.fixture
def study(db_session):
    return Study(db_session)


def _press(study, *sources, marked=True, user=None):
    return set_coding_marks(
        study.pid,
        CodingMarksUpdate(
            sources=[{"source_type": study.source(s).type, "source_id": s.id} for s in sources],
            marked=marked),
        user=user or study.me, db=study.db)


def _listed(db, mark_source_column, source_id, user_id):
    raw = db.query(CodingMark.code_ids).filter(
        mark_source_column == source_id, CodingMark.user_id == user_id).scalar()
    return None if raw is None else set(json.loads(raw))


# ── What a mark covers ───────────────────────────────────────────────────────


class TestCodes:
    def test_marking_lists_the_codes_in_use_and_no_universal_or_retired_one(self, study):
        _press(study, study.interview)
        assert _listed(study.db, CodingMark.conversation_id, study.interview.id, study.me.id) == {
            study.trust.id, study.workload.id}
        assert study.view(study.interview).code_count == 2
        assert study.to_check(study.interview) == []

    def test_a_code_made_later_is_to_check_whatever_date_it_carries(self, study):
        """🔴 A merge keeps the date a code had in the other copy, so one nobody here has seen
        can look older than the mark. The list decides, never `created_at`."""
        study.mark(study.interview)
        _code(study.db, study.pid, 9, "Grading", created_at=MARK_DAY - timedelta(days=300))
        assert study.to_check(study.interview) == ["Grading"]

    def test_a_code_brought_back_is_to_check_only_if_it_was_away_when_the_mark_was_made(self, study):
        study.mark(study.interview)
        study.retired.is_active = True
        study.workload.is_active = False
        study.db.flush()
        assert study.to_check(study.interview) == ["Retired"]
        study.workload.is_active = True
        study.db.flush()
        assert study.to_check(study.interview) == ["Retired"], "Workload was listed; being away changes nothing"

    def test_marking_again_covers_what_is_here_now(self, study):
        study.mark(study.interview)
        _code(study.db, study.pid, 9, "Grading")
        assert study.to_check(study.interview) == ["Grading"], "precondition"
        _press(study, study.interview)
        assert study.to_check(study.interview) == []
        assert study.db.query(CodingMark).count() == 1

    @pytest.mark.parametrize("raw", ["not json", "null", "{}", '["2"]', "[true]", "[Infinity]", ""])
    def test_an_unreadable_list_covers_nothing(self, study, raw):
        study.mark(study.interview)
        study.db.query(CodingMark).update({"code_ids": raw})
        assert study.to_check(study.interview) == ["Trust", "Workload"]

    def test_nothing_to_look_for_is_not_covered(self):
        assert cm.covers(frozenset({1, 2}), []) is False
        assert cm.covers(frozenset({1, 2}), [2, 1]) is True
        assert cm.covers(frozenset({1}), [1, 2]) is False


class TestSynonyms:
    def _group(self, study, *codes):
        group = CodeEquivalenceGroup(project_id=study.pid, label="Same")
        study.db.add(group)
        study.db.flush()
        for code in codes:
            code.code_equivalence_group_id = group.id
        study.db.flush()

    def test_every_member_must_be_listed(self, study):
        study.mark(study.interview)
        listed = cm.parse_code_ids(study.db.query(CodingMark.code_ids).scalar())
        assert cm.covers(listed, cm.codes_needed(study.db, study.pid)[study.trust.id]), "ungrouped"
        later = _code(study.db, study.pid, 9, "Confidence")
        self._group(study, study.trust, later)
        needed = cm.codes_needed(study.db, study.pid)
        assert needed[study.trust.id] == {study.trust.id, later.id}
        assert not cm.covers(listed, needed[study.trust.id])
        assert cm.covers(listed, needed[study.workload.id]), "the control"

    def test_a_retired_synonym_is_not_needed_or_the_group_could_never_be_covered(self, study):
        """A mark lists codes in use, so marking again would not add the retired one."""
        self._group(study, study.trust, study.retired)
        assert cm.codes_needed(study.db, study.pid)[study.trust.id] == {study.trust.id}

    def test_a_code_that_is_itself_retired_needs_itself(self, study):
        needed = cm.codes_needed(study.db, study.pid)
        assert needed[study.retired.id] == {study.retired.id}
        assert study.unclear.id not in needed


class TestMergingCodes:
    def _merge(self, study, source, target, **kw):
        asyncio.run(merge_codes(study.pid, source.id, target.id, user=study.me, db=study.db, **{
            "delete_source": False, **kw}))

    @pytest.mark.parametrize("delete_source", [False, True])
    def test_both_listed_keeps_the_target(self, study, delete_source):
        study.mark(study.interview)
        source_id = study.workload.id
        self._merge(study, study.workload, study.trust, delete_source=delete_source)
        assert study.to_check(study.interview) == []
        assert source_id not in _listed(
            study.db, CodingMark.conversation_id, study.interview.id, study.me.id)

    def test_a_code_nobody_looked_for_takes_the_target_off(self, study):
        """*Trust* now means *Trust* or *Grading*, and nobody read this interview for Grading."""
        study.mark(study.interview)
        later = _code(study.db, study.pid, 9, "Grading")
        self._merge(study, later, study.trust)
        assert study.to_check(study.interview) == ["Trust"]

    def test_the_other_way_round(self, study):
        study.mark(study.interview)
        later = _code(study.db, study.pid, 9, "Grading")
        self._merge(study, study.trust, later)
        assert study.to_check(study.interview) == ["Grading"]

    def test_it_reaches_every_coders_mark_and_no_other_project(self, study):
        other = Study(study.db, "Elsewhere")
        study.mark(study.interview, user=study.colleague)
        # An id of THIS project's in the other's list, which no door writes: code ids are
        # unique across projects, so without it the filter could go and nothing would show.
        other.mark(other.interview, codes=[other.trust, other.workload, study.trust])
        later = _code(study.db, study.pid, 9, "Grading")
        self._merge(study, later, study.trust)
        assert study.to_check(study.interview, study.colleague) == ["Trust"]
        assert _listed(study.db, CodingMark.conversation_id, other.interview.id, other.me.id) == {
            other.trust.id, other.workload.id, study.trust.id}


class TestAnswers:
    def test_an_answer_added_after_is_new_and_one_from_before_is_not(self, study):
        study.mark(study.question)
        assert study.view(study.question).new_answers == 0
        study.answer("Too late.", MARK_DAY + timedelta(hours=1))
        assert study.view(study.question).new_answers == 1

    @pytest.mark.parametrize("stored", ["2026-12-15 10:00:00", "2026-12-15 10:00:00.000000",
                                        "2026-12-15 10:00:00.700000"])
    def test_one_in_the_marks_own_second_is_new(self, study, stored):
        """🔴 A record's default date is SQLite's `CURRENT_TIMESTAMP`, stored without a
        fraction, and dates compare as text: the plain `created_at >= marked_at` reads
        '10:00:00' as BEFORE '10:00:00.000000'."""
        study.mark(study.question)
        row = study.answer("Same second.", MARK_DAY)
        study.db.execute(text("UPDATE dataset_rows SET created_at = :d WHERE id = :i"),
                         {"d": stored, "i": row.id})
        assert study.view(study.question).new_answers == 1

    def test_the_second_before_is_covered(self, study):
        study.mark(study.question)
        row = study.answer("Just in time.", MARK_DAY)
        study.db.execute(text("UPDATE dataset_rows SET created_at = '2026-12-15 09:59:59' WHERE id = :i"),
                         {"i": row.id})
        assert study.view(study.question).new_answers == 0

    @pytest.mark.parametrize("words", ["", "   ", "N/A", None])
    def test_a_record_with_nothing_to_read_is_not_new(self, study, words):
        study.mark(study.question)
        study.answer(words, MARK_DAY + timedelta(hours=1))
        assert study.view(study.question).new_answers == 0

    def test_an_answer_to_another_question_is_not_this_ones(self, study):
        other = DatasetColumn(
            dataset_id=study.survey.id, column_code="Q3", column_name="Other", column_text="Other",
            column_type=ColumnType.OPEN_TEXT, sequence_order=2, display_order=2)
        study.db.add(other)
        study.db.flush()
        study.mark(study.question)
        study.answer("Elsewhere.", MARK_DAY + timedelta(hours=1), question=other)
        assert study.view(study.question).new_answers == 0

    def test_a_press_is_stored_at_a_whole_second(self, study):
        _press(study, study.question)
        assert study.db.query(CodingMark).one().marked_at.microsecond == 0


# ── The endpoints ────────────────────────────────────────────────────────────


class TestTheDoor:
    def test_the_three_kinds_of_source(self, study):
        got = _press(study, study.interview, study.report, study.question)
        assert {(m.source_type, m.source_id) for m in got.marks} == {
            ("conversation", study.interview.id), ("document", study.report.id),
            ("dataset_column", study.question.id)}
        assert CodingMarkSourceType.__args__ == cm.SOURCE_TYPES

    def test_a_mark_is_the_callers_own(self, study):
        study.mark(study.interview, user=study.colleague, codes=[study.trust])
        assert study.view(study.interview) is None
        _press(study, study.interview)
        _press(study, study.interview, marked=False)
        assert study.view(study.interview) is None
        assert study.view(study.interview, study.colleague).code_count == 1, "the colleague's stays"

    def test_a_colleagues_progress_is_sent_only_when_asked_for(self, study):
        """🔴 Blind mode withholds it, so a request that forgets to ask learns nothing."""
        study.mark(study.interview, user=study.colleague)
        quiet = list_coding_marks(study.pid, user=study.me, db=study.db)
        assert quiet.others is None
        assert quiet.marks == []
        asked = list_coding_marks(study.pid, user=study.me, db=study.db, include_others=True)
        assert [(o.source_type, o.source_id, o.coders) for o in asked.others] == [
            ("conversation", study.interview.id, 1)]
        assert set(type(asked.others[0]).model_fields) == {"source_type", "source_id", "coders"}, (
            "a count, never who")
        assert _press(study, study.interview).others is None
        # My own mark is not a colleague's.
        _press(study, study.report)
        again = list_coding_marks(study.pid, user=study.me, db=study.db, include_others=True)
        assert again.others == asked.others

    def test_narrowing_to_a_source(self, study):
        _press(study, study.interview, study.report, study.question)
        def kinds(**kw):
            return [m.source_type for m in list_coding_marks(study.pid, user=study.me, db=study.db, **kw).marks]
        assert kinds() == ["conversation", "document", "dataset_column"]
        assert kinds(conversation_id=study.interview.id) == ["conversation"]
        assert kinds(document_id=study.report.id) == ["document"]
        assert kinds(text_column_ids=f"{study.question.id},{study.score.id}") == ["dataset_column"]
        assert kinds(text_column_ids="") == [], "no question chosen is none, not all"

    @pytest.mark.parametrize("kind", ["interview", "report", "question"])
    @pytest.mark.parametrize("marked", [True, False])
    def test_another_projects_source_is_not_found_and_nothing_is_written(self, study, kind, marked):
        """#782 — the project gate says nothing about the ids beside it."""
        other = Study(study.db, "Elsewhere")
        other.mark(getattr(other, kind))
        with pytest.raises(HTTPException) as refused:
            _press(study, study.interview, getattr(other, kind), marked=marked)
        assert refused.value.status_code == 404
        assert study.view(study.interview) is None
        assert other.view(getattr(other, kind)) is not None

    def test_only_an_open_text_variable_can_be_marked_but_a_mark_can_come_off(self, study):
        with pytest.raises(HTTPException) as refused:
            _press(study, study.score)
        assert refused.value.status_code == 400
        assert refused.value.detail.startswith("“Score” is not an open-text variable")
        study.mark(study.question)
        study.question.column_type = ColumnType.NOMINAL
        study.db.flush()
        _press(study, study.question, marked=False)
        assert study.db.query(CodingMark).count() == 0

    def test_the_audit_trail_has_ids_and_no_words(self, study):
        _press(study, study.interview)
        _press(study, study.interview, marked=False)
        entries = study.db.query(AuditEntry).filter(AuditEntry.project_id == study.pid).order_by(AuditEntry.id).all()
        assert [(e.action, e.entity_type, e.entity_id, e.user_id, e.details) for e in entries] == [
            ("marked_fully_coded", "conversation", study.interview.id, study.me.id, '{"code_count": 2}'),
            ("unmarked_fully_coded", "conversation", study.interview.id, study.me.id, None)]

    @pytest.mark.parametrize("marked", [True, False])
    def test_it_flags_the_participant_table(self, study, marked):
        table = Dataset(project_id=study.pid, name="Participants", managed_kind="participants", managed_stale=False)
        study.db.add(table)
        study.db.flush()
        _press(study, study.interview, marked=marked)
        study.db.refresh(table)
        assert table.managed_stale is True

    def test_deleting_a_source_takes_its_marks(self, study):
        _press(study, study.interview, study.report, study.question)
        for gone in (study.interview, study.report, study.survey):
            study.db.delete(gone)
            study.db.flush()
        assert study.db.query(CodingMark).count() == 0


# ── Project files ────────────────────────────────────────────────────────────


def _export(study, tmp_path, name="copy.mmproject"):
    study.db.flush()
    dest = tmp_path / name
    dest.write_bytes(pp.export_project(study.db, study.pid, tmp_path / "docs").getvalue())
    return dest


def _import(study, path, tmp_path, mode="new", **kw):
    report = {}
    study.db.flush()  # autoflush is off: what the test deleted must be gone first
    pid, _ = pp.import_project(
        study.db, path, tmp_path / "docs", user_id=1, import_mode=mode, report=report,
        **({"target_project_id": study.pid} if mode in ("merge", "overwrite") else {}), **kw)
    study.db.flush()
    study.db.expire_all()
    return pid, report


def _said(report) -> tuple[int, int, int]:
    """#2038 — the merge report's marks: brought in, updated, duplicates skipped."""
    return (report["coding_marks_added"], report["coding_marks_updated"],
            report["coding_marks_duplicates_skipped"])


def _doctor(path, edit):
    """Hand-edit a file's `project.json`, in place."""
    payload, extras = archive_payload(path), archive_extras(path)
    import zipfile
    manifest = json.loads(zipfile.ZipFile(path).read("manifest.json"))
    edit(payload)
    return write_archive(path, manifest, payload, extras)


class TestRoundTrip:
    @pytest.fixture
    def file(self, study, tmp_path):
        # Two coders with codings, so both travel; the mark's codes are not the first ids.
        study.apply(study.trust, study.me)
        study.apply(study.trust, study.colleague)
        study.mark(study.interview)
        study.mark(study.report, codes=[study.workload])
        study.mark(study.question, user=study.colleague, codes=[study.trust])
        return _export(study, tmp_path)

    def test_every_mark_lands_on_the_new_projects_own_rows(self, study, file, tmp_path):
        pid, _ = _import(study, file, tmp_path)
        db = study.db
        code = {c.name: c.id for c in db.query(Code).filter(Code.project_id == pid)}
        assert code["Trust"] != study.trust.id, "precondition: new ids"
        marks = {(m.conversation_id, m.document_id, m.dataset_column_id): m
                 for m in db.query(CodingMark).filter(CodingMark.project_id == pid)}
        conv = db.query(Conversation.id).filter_by(project_id=pid).scalar()
        doc = db.query(Document.id).filter_by(project_id=pid).scalar()
        col = db.query(DatasetColumn.id).join(Dataset).filter(
            Dataset.project_id == pid, DatasetColumn.column_code == "Q1").scalar()
        assert set(marks) == {(conv, None, None), (None, doc, None), (None, None, col)}
        assert json.loads(marks[conv, None, None].code_ids) == sorted([code["Trust"], code["Workload"]])
        assert json.loads(marks[None, doc, None].code_ids) == [code["Workload"]]
        assert marks[None, None, col].user_id == study.colleague.id
        assert {m.marked_at for m in marks.values()} == {MARK_DAY}

    def test_a_code_that_did_not_travel_is_dropped_never_kept(self, study, file, tmp_path):
        """🔴 A kept id could name another code here and claim it was looked for."""
        def lose_workload(payload):
            payload["codes"] = [c for c in payload["codes"] if c["name"] != "Workload"]
        _doctor(file, lose_workload)
        assert study.db.get(Code, study.workload.id) is not None, "precondition: the id names a live code"
        pid, _ = _import(study, file, tmp_path)
        trust = study.db.query(Code.id).filter_by(project_id=pid, name="Trust").scalar()
        assert sorted(json.loads(raw) for (raw,) in study.db.query(CodingMark.code_ids).filter_by(
            project_id=pid)) == [[], [trust], [trust]]

    def test_a_coder_who_only_marked_travels_and_the_mark_lands(self, study, tmp_path):
        """#2017 — the file names everyone who made a mark, not only those who coded: Sam
        coded nothing, and the code variables' setup window lets one person tick every
        source, so a lead who codes nothing is an ordinary marker."""
        study.apply(study.trust, study.me)
        study.mark(study.interview)
        study.mark(study.report, user=study.colleague)
        pid, _ = _import(study, _export(study, tmp_path), tmp_path)
        assert sorted(u for (u,) in study.db.query(CodingMark.user_id).filter_by(project_id=pid)) == \
            sorted([study.me.id, study.colleague.id])

    def test_a_mark_whose_coder_is_not_in_the_file_is_not_imported(self, study, tmp_path):
        """A file from before #2017 lists only the people who coded: an unresolved coder
        would name someone else here, so the mark is left out."""
        study.apply(study.trust, study.me)
        study.mark(study.interview)
        study.mark(study.report, user=study.colleague)
        path = drop_file_coders(_export(study, tmp_path), [study.colleague.id])
        pid, _ = _import(study, path, tmp_path)
        assert [u for (u,) in study.db.query(CodingMark.user_id).filter_by(project_id=pid)] == [study.me.id]

    def test_two_coders_who_become_one_leave_one_mark(self, study, file, tmp_path):
        def same_interview(payload):
            for m in payload["coding_marks"]:
                m.update(conversation_id=study.interview.id, document_id=None, dataset_column_id=None)
        _doctor(file, same_interview)
        onto_me = {str(study.colleague.id): {"action": "match", "target_user_id": study.me.id}}
        # One coding each on the one turn would collide; that is the application import's rule.
        study.db.query(CodeApplication).filter_by(user_id=study.colleague.id).delete()
        def one_coding(payload):
            payload["code_applications"] = payload["code_applications"][:1]
        _doctor(file, one_coding)
        pid, _ = _import(study, file, tmp_path, coder_mapping=onto_me)
        (raw,) = study.db.query(CodingMark.code_ids).filter_by(project_id=pid).one()
        assert len(json.loads(raw)) == 2

    def test_an_app_that_knows_only_v8_refuses_the_file(self, study, file, tmp_path, monkeypatch):
        monkeypatch.setattr(pp, "CURRENT_FORMAT_VERSION", 8)
        with pytest.raises(ValueError, match="newer version"):
            _import(study, file, tmp_path)

    def test_a_file_from_before_marks_imports(self, study, file, tmp_path):
        _doctor(file, lambda payload: payload.pop("coding_marks"))
        pid, _ = _import(study, file, tmp_path)
        assert study.db.query(CodingMark).filter_by(project_id=pid).count() == 0


class TestMerge:
    """The file is this project as it stood when it was exported; what follows changes one
    copy or the other."""

    @pytest.fixture(autouse=True)
    def _backups(self, tmp_path, monkeypatch):
        (tmp_path / "backups").mkdir()
        monkeypatch.setattr(pp, "get_backup_dir", lambda: tmp_path / "backups")

    @pytest.fixture(autouse=True)
    def _both_travel(self, study):
        study.apply(study.trust, study.me)
        study.apply(study.trust, study.colleague)

    def test_a_colleagues_marks_come_in(self, study, tmp_path):
        study.mark(study.interview, user=study.colleague)
        file = _export(study, tmp_path)
        study.db.query(CodingMark).delete()
        _, report = _import(study, file, tmp_path, "merge")
        assert study.view(study.interview, study.colleague).code_count == 2
        assert study.view(study.interview) is None
        assert (report["coding_marks_added"], report["question_marks_dropped"]) == (1, 0)
        assert _said(report) == (1, 0, 0)

    def test_the_same_coders_two_marks_join(self, study, tmp_path):
        study.mark(study.interview, codes=[study.trust], at=MARK_DAY + timedelta(days=1))
        file = _export(study, tmp_path)
        study.mark(study.interview, codes=[study.workload], at=MARK_DAY)
        _, report = _import(study, file, tmp_path, "merge")
        view = study.view(study.interview)
        assert (view.code_count, view.marked_at) == (2, MARK_DAY + timedelta(days=1))
        assert _said(report) == (0, 1, 0), "#2038: one mark here, which now says more"

    def test_replacing_the_project_leaves_the_files_marks_and_no_others(self, study, tmp_path):
        study.mark(study.interview, codes=[study.trust])
        file = _export(study, tmp_path)
        study.mark(study.interview, at=MARK_DAY + timedelta(days=1))
        study.mark(study.report)
        study.db.expunge_all()  # as in the app: the session holds none of the rows replaced
        pid, _ = _import(study, file, tmp_path, "overwrite")
        (mark,) = study.db.query(CodingMark).all()
        trust = study.db.query(Code.id).filter_by(project_id=pid, name="Trust").scalar()
        assert (mark.project_id, mark.marked_at, json.loads(mark.code_ids)) == (pid, MARK_DAY, [trust])

    def test_merging_the_same_file_twice_changes_nothing(self, study, tmp_path):
        study.mark(study.interview)
        study.mark(study.question)
        file = _export(study, tmp_path)
        before = study.db.query(CodingMark.code_ids, CodingMark.marked_at).order_by(CodingMark.id).all()
        _, report = _import(study, file, tmp_path, "merge")
        assert study.db.query(CodingMark.code_ids, CodingMark.marked_at).order_by(CodingMark.id).all() == before
        assert _said(report) == (0, 0, 2), "#2038: nothing brought in, as no coding is"
        _, again = _import(study, file, tmp_path, "merge")
        assert _said(again) == (0, 0, 2)

    # ── #2038: the report counts each mark once, by what it did here ──────────────────────────

    def test_a_mark_this_project_already_had_is_a_duplicate_not_brought_in(self, study, tmp_path):
        """The drive that found it: my mark went out in the copy, the colleague marked the same
        interview there, and both came back. One was brought in."""
        study.mark(study.interview)
        study.mark(study.interview, user=study.colleague)
        file = _export(study, tmp_path)
        study.db.query(CodingMark).filter_by(user_id=study.colleague.id).delete()
        mine = study.db.query(CodingMark.id, CodingMark.marked_at, CodingMark.code_ids).one()
        _, report = _import(study, file, tmp_path, "merge")
        assert _said(report) == (1, 0, 1)
        assert study.db.query(CodingMark.id, CodingMark.marked_at, CodingMark.code_ids).filter_by(
            user_id=study.me.id).one() == mine
        assert study.view(study.interview, study.colleague) is not None

    @pytest.mark.parametrize("theirs, said", [
        pytest.param([], (0, 0, 1), id="an-earlier-mark-of-codes-listed-here-says-nothing-new"),
        pytest.param(["workload"], (0, 1, 0), id="an-earlier-mark-of-another-code-adds-it"),
    ])
    def test_an_earlier_mark_counts_by_whether_it_adds_a_code(self, study, tmp_path, theirs, said):
        study.mark(study.interview, codes=[study.trust] + [getattr(study, c) for c in theirs], at=MARK_DAY)
        file = _export(study, tmp_path)
        study.mark(study.interview, codes=[study.trust], at=MARK_DAY + timedelta(days=1))
        _, report = _import(study, file, tmp_path, "merge")
        assert _said(report) == said
        assert study.view(study.interview).marked_at == MARK_DAY + timedelta(days=1), "the later date stands"

    def test_a_later_mark_of_the_same_codes_moves_the_date(self, study, tmp_path):
        study.mark(study.interview, at=MARK_DAY + timedelta(days=1))
        file = _export(study, tmp_path)
        study.mark(study.interview, at=MARK_DAY)
        _, report = _import(study, file, tmp_path, "merge")
        assert _said(report) == (0, 1, 0)

    def test_a_question_mark_the_later_one_replaces_is_updated(self, study, tmp_path):
        """An answer between the two marks: the later one stands alone, whatever it lists."""
        study.answer("In between.", MARK_DAY + timedelta(days=1))
        study.mark(study.question, codes=[study.trust], at=MARK_DAY + timedelta(days=2))
        file = _export(study, tmp_path)
        study.mark(study.question, codes=[study.trust, study.workload], at=MARK_DAY)
        _, report = _import(study, file, tmp_path, "merge")
        assert _said(report) == (0, 1, 0)
        assert study.to_check(study.question) == ["Workload"]

    @pytest.mark.parametrize("here", [None, "older"])
    def test_two_of_the_files_marks_on_one_persons_source_count_once(self, study, here):
        """Two of the file's coders became one person here: their two marks are one mark."""
        if here:
            study.mark(study.interview, codes=[study.trust], at=MARK_DAY - timedelta(days=1))
        fk, table = cm._SOURCES[cm.CONVERSATION]
        items = [{fk.key: 501, "user_id": user, "marked_at": MARK_DAY.isoformat(), "code_ids": json.dumps(codes)}
                 for user, codes in ((90, [20]), (91, [20, 21]))]
        remap = {"codes": {20: study.trust.id, 21: study.workload.id},
                 "coders": {90: study.me.id, 91: study.me.id}, table: {501: study.interview.id}}
        got = cm.import_marks(study.db, study.pid, items, remap=remap, merging=True, answers=cm.MarkedAnswers())
        assert (got.added, got.updated, got.duplicates) == ((0, 1, 0) if here else (1, 0, 0))
        assert study.view(study.interview).code_count == 2

    def test_an_answer_the_merge_brings_takes_the_question_mark_off(self, study, tmp_path):
        """The record keeps the date it had in the other copy, here older than the mark, so
        the mark's own date cannot see it."""
        added = study.answer("Written on paper.", MARK_DAY - timedelta(days=30))
        file = _export(study, tmp_path)
        study.db.delete(added)
        study.mark(study.question)
        study.mark(study.interview)
        _, report = _import(study, file, tmp_path, "merge")
        assert study.db.query(DatasetRow).filter_by(dataset_id=study.survey.id).count() == 3, "precondition"
        assert study.view(study.question) is None
        assert study.view(study.interview) is not None, "a source that gained nothing keeps its mark"
        assert report["question_marks_dropped"] == 1

    #: Blank by the project's own rule, not by SQLite's `TRIM`, which strips spaces only.
    NOTHING_TO_READ = pytest.mark.parametrize("words", ["", " \n\t", "N/A\n"])

    @NOTHING_TO_READ
    def test_one_only_here_with_nothing_to_read_keeps_the_colleagues_mark(self, study, tmp_path, words):
        study.mark(study.question, user=study.colleague)
        file = _export(study, tmp_path)
        study.db.query(CodingMark).delete()
        study.answer(words, MARK_DAY - timedelta(hours=1))
        _, report = _import(study, file, tmp_path, "merge")
        assert study.view(study.question, study.colleague) is not None
        assert report["question_marks_dropped"] == 0

    @NOTHING_TO_READ
    def test_one_between_two_marks_with_nothing_to_read_lets_them_join(self, study, tmp_path, words):
        study.answer(words, MARK_DAY + timedelta(days=1))
        study.mark(study.question, codes=[study.trust], at=MARK_DAY + timedelta(days=2))
        file = _export(study, tmp_path)
        study.mark(study.question, codes=[study.workload], at=MARK_DAY)
        _import(study, file, tmp_path, "merge")
        assert study.to_check(study.question) == []

    @NOTHING_TO_READ
    def test_a_record_with_no_answer_takes_nothing_off(self, study, tmp_path, words):
        added = study.answer(words, MARK_DAY - timedelta(days=30))
        file = _export(study, tmp_path)
        study.db.delete(added)
        study.mark(study.question)
        _, report = _import(study, file, tmp_path, "merge")
        assert study.db.query(DatasetRow).filter_by(dataset_id=study.survey.id).count() == 3, "precondition"
        assert study.view(study.question) is not None
        assert report["question_marks_dropped"] == 0

    def test_a_colleagues_question_mark_is_not_kept_over_answers_they_never_had(self, study, tmp_path):
        """🔴 The other direction, and the one a date test would pass: the record was added
        HERE before the colleague pressed the button THERE."""
        study.mark(study.question, user=study.colleague)
        study.mark(study.report, user=study.colleague)
        file = _export(study, tmp_path)
        study.db.query(CodingMark).delete()
        study.answer("Added to this copy only.", MARK_DAY - timedelta(hours=1))
        _, report = _import(study, file, tmp_path, "merge")
        assert study.view(study.question, study.colleague) is None
        assert study.view(study.report, study.colleague) is not None
        assert (report["coding_marks_added"], report["question_marks_dropped"]) == (1, 1)

    @pytest.mark.parametrize("gained, marked, not_kept", [
        # The report said "1 not kept, mark the question again" about a question that is marked.
        pytest.param("there", "me", 0, id="mine-goes-and-the-files-comes-in-its-place"),
        pytest.param("there", "both", 0, id="and-the-colleagues-is-brought-in"),
        pytest.param("here", "me", 0, id="the-files-is-refused-and-mine-stands"),
        pytest.param("here", "both", 1, id="the-colleagues-is-refused-and-nothing-of-theirs-stands"),
        # One person's one question, lost on both sides, was two.
        pytest.param("both", "me", 1, id="mine-is-lost-on-both-sides"),
        pytest.param("both", "both", 2, id="two-people-each-lost-one"),
    ])
    def test_a_mark_is_not_kept_only_where_none_of_that_persons_stands(self, study, tmp_path, gained, marked, not_kept):
        """#2236: my mark went out with the copy, so both hold it."""
        people = [study.me, study.colleague] if marked == "both" else [study.me]
        for person in people:
            study.mark(study.question, user=person)
        there = study.answer("Added there.", MARK_DAY + timedelta(days=1)) if gained in ("there", "both") else None
        file = _export(study, tmp_path)
        if there is not None:
            study.db.delete(there)
        study.db.query(CodingMark).filter_by(user_id=study.colleague.id).delete()
        if gained in ("here", "both"):
            study.answer("Added here.", MARK_DAY + timedelta(days=1))
        _, report = _import(study, file, tmp_path, "merge")
        standing = [p for p in people if study.view(study.question, p) is not None]
        assert report["question_marks_dropped"] == not_kept == len(people) - len(standing)

    def test_an_answer_between_the_two_marks_keeps_only_the_later(self, study, tmp_path):
        """*Workload* was looked for before the answer existed, and one date cannot say so."""
        study.answer("In between.", MARK_DAY + timedelta(days=1))
        study.mark(study.question, codes=[study.trust], at=MARK_DAY + timedelta(days=2))
        file = _export(study, tmp_path)
        study.mark(study.question, codes=[study.workload], at=MARK_DAY)
        _import(study, file, tmp_path, "merge")
        assert study.to_check(study.question) == ["Workload"]

    def test_with_no_answer_between_them_the_question_marks_join(self, study, tmp_path):
        study.mark(study.question, codes=[study.trust], at=MARK_DAY + timedelta(days=2))
        file = _export(study, tmp_path)
        study.mark(study.question, codes=[study.workload], at=MARK_DAY)
        _import(study, file, tmp_path, "merge")
        assert study.to_check(study.question) == []

    def test_the_table_is_flagged(self, study, tmp_path):
        study.mark(study.interview, user=study.colleague)
        file = _export(study, tmp_path)
        study.db.query(CodingMark).delete()
        table = Dataset(project_id=study.pid, name="Participants", managed_kind="participants", managed_stale=False)
        study.db.add(table)
        study.db.flush()
        _import(study, file, tmp_path, "merge")
        assert study.db.get(Dataset, table.id).managed_stale is True

    @pytest.mark.parametrize("looked_for_theirs", [True, False])
    def test_collapsing_a_colleagues_code_is_merging_it(self, study, tmp_path, looked_for_theirs):
        """Insert *Faith*, then merge it into *Trust*, and *Trust* leaves every list without
        *Faith* (`TestMergingCodes`). Collapsing does both at once, so it answers the same:
        mine never had it; the colleague's counts only if they looked for both."""
        theirs = _code(study.db, study.pid, 9, "Faith")
        study.apply(theirs, study.colleague)
        looked_for = [study.trust, study.workload] + ([theirs] if looked_for_theirs else [])
        study.mark(study.interview, user=study.colleague, codes=looked_for)
        file, uuid = _export(study, tmp_path), theirs.uuid
        study.db.query(CodingMark).delete()
        study.db.delete(theirs)
        study.mark(study.interview)
        _import(study, file, tmp_path, "merge",
                code_mapping={uuid: {"action": "collapse", "target_code_id": study.trust.id}})
        assert study.to_check(study.interview) == ["Trust"]
        assert study.to_check(study.interview, study.colleague) == ([] if looked_for_theirs else ["Trust"])

    def test_a_colleagues_new_code_is_to_check_here_and_covered_there(self, study, tmp_path):
        theirs = _code(study.db, study.pid, 9, "Faith")
        study.mark(study.interview, user=study.colleague, codes=[study.trust, study.workload, theirs])
        file, uuid = _export(study, tmp_path), theirs.uuid
        study.db.query(CodingMark).delete()
        study.db.delete(theirs)
        study.mark(study.interview)
        _import(study, file, tmp_path, "merge", code_mapping={uuid: {"action": "new"}})
        assert study.to_check(study.interview) == ["Faith"]
        assert study.to_check(study.interview, study.colleague) == []
