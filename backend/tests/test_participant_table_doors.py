"""Every door that moves what the participant table is computed from says so (D408, row 62).

The table holds each person's rating scores and code variables as a SNAPSHOT, with a warning
when something under it changed. Until 2026-12-15c a merge, a split, a deleted interview and
eight other acts moved its numbers and raised no warning: each had been written by someone who
did not know the rule. So the doors are derived from what they WRITE, as
`test_metric_staleness_doors.py` derives the saved statistics' — its call graph, asked a
different question.

⚠️ Per door, not per branch, and it reads names: what a door marks FOR is pinned below by
running it.
"""
import ast
import asyncio

import pytest

from app.models.code_equivalence_group import CodeEquivalenceGroup
from app.models.dataset import ColumnType
from app.models.segment import Segment
from app.models.user import User
from app.routers import codes, conversations, dataset as datasets, documents, participants
from app.routers import recode, segments, text_coding
from app.schemas.code import CodeUpdate
from app.schemas.dataset import (
    BulkLinkItem, BulkLinkRequest, LinkParticipantRequest, ValueUpdate,
)
from app.schemas.participant import ParticipantCreate
from app.schemas.recode import BulkTypeUpdateRequest
from app.schemas.segment import SegmentSplitRange, SegmentUpdateRequest
from app.schemas.text_coding import TextCodingConfigUpdate
from app.services import segment_operations as ops
from tests.guard_support import APP_DIR, app_files
from tests.test_code_variables import DANA, Study
from tests.test_metric_staleness_doors import _call_name, _Graph, _root_name

#: What a score or a code variable is worked out from.
CONSTRUCTED = {"Segment", "DatasetRow", "Participant", "CodeApplication", "CodingMark"}
DELETED = CONSTRUCTED | {"Conversation", "Document", "Dataset", "DatasetColumn", "Speaker", "Code"}
#: Whose a passage is, whether it is seen, and what an answer says or is.
ATTRS = {"participant_id", "speaker_id", "is_facilitator", "merged_into_id", "split_into_id",
         "value_text", "column_type", "treat_as_empty", "is_active", "magnitude"}
#: A bulk UPDATE of these three touches headings, order and categories far more often than
#: anything read here; what does matter about them is in ATTRS or is run below.
BULK = DELETED - {"DatasetColumn", "Dataset", "Code"}
#: Columns of those nothing here is worked out from: a bulk UPDATE of these alone moves nothing
#: (`kept_names.settle` corrects a document's stored file name). Any other column is flagged.
UNREAD = {"source_filename", "updated_at"}
MARKERS = {"mark_participant_scores_stale", "mark_stale_if_question"}


def _writes_only_unread(call: ast.Call) -> bool:
    """True only for ``.update({Model.column: …})`` whose every column can be read here and is UNREAD."""
    if not call.args or not isinstance(call.args[0], ast.Dict) or not call.args[0].keys:
        return False
    return all((k.attr if isinstance(k, ast.Attribute) else getattr(k, "value", None)) in UNREAD
               for k in call.args[0].keys)


def _queried(node) -> str | None:
    """The model a `db.query(Model)…` chain reads."""
    while isinstance(node, (ast.Call, ast.Attribute)):
        if isinstance(node, ast.Call):
            f = node.func
            if (isinstance(f, ast.Attribute) and f.attr == "query" and node.args
                    and isinstance(node.args[0], ast.Name)):
                return node.args[0].id
            node = f
        else:
            node = node.value
    return None


def moves_an_input(fn) -> list[str]:
    why: list[str] = []
    names = {n.id for n in ast.walk(fn) if isinstance(n, ast.Name)}
    for n in ast.walk(fn):
        if isinstance(n, (ast.Assign, ast.AugAssign)):
            for t in (n.targets if isinstance(n, ast.Assign) else [n.target]):
                if isinstance(t, ast.Attribute) and t.attr in ATTRS:
                    why.append(f"assigns .{t.attr}")
        if not isinstance(n, ast.Call):
            continue
        name, f = _call_name(n), n.func
        if name in CONSTRUCTED:
            why.append(f"constructs {name}")
        if (name in {"insert", "sa_insert", "sqlite_insert", "update", "sa_update", "delete",
                     "sa_delete"} and n.args and isinstance(n.args[0], ast.Name)
                and n.args[0].id in BULK):
            why.append(f"core {name} {n.args[0].id}")
        if (isinstance(f, ast.Attribute) and f.attr in {"update", "delete"}
                and _queried(f.value) in BULK
                and not (f.attr == "update" and _writes_only_unread(n))):
            why.append(f"query({_queried(f.value)}).{f.attr}")
        if (isinstance(f, ast.Attribute) and f.attr == "delete" and len(n.args) == 1
                and not n.keywords and _root_name(f.value) == "db" and names & DELETED):
            why.append(f"db.delete({ast.unparse(n.args[0])})")
    return why


_A_CLIP = "a clip belongs to no participant, so nothing done to one moves the table"
_NO_ANSWER = "writes the cells or the header of a variable that holds no open-text answer"
_A_GROUP = "deletes a variable GROUP, or a code's category: no passage, answer or code"

#: Doors that write one of these and need not mark, each with its reason.
ALLOWLIST: dict[str, str] = {
    "routers/projects.py::delete_project": "removes the whole project, the table with it",
    "routers/codes.py::delete_category": _A_GROUP,
    "routers/crosswalk.py::move_members": _A_GROUP,
    "routers/equivalence.py::delete_group": _A_GROUP,
    "routers/equivalence.py::remove_columns": _A_GROUP,
    "routers/documents.py::update_document_segment":
        "corrects a paragraph's words and drops quotes: its codings and its person stay",
    # `VALUE_LABEL_INELIGIBLE_TYPES` refuses an open-text variable, and nothing here makes one.
    "routers/recode.py::apply_value_labels_endpoint": _NO_ANSWER,
    "routers/recode.py::derive_column_endpoint": _NO_ANSWER,
    "routers/code_analysis.py::recompute_consensus":
        "rewrites the agreed codings, which are worked out from the same votes the table reads",
    "routers/dataset.py::create_computed_column": _NO_ANSWER,
    "routers/dataset.py::recompute_column": _NO_ANSWER,
    "routers/dataset.py::update_computed_column": _NO_ANSWER,
    "routers/dataset.py::delete_computed_column": _NO_ANSWER,
    "routers/dataset.py::create_row": "an empty record, linked to nobody",
    "routers/documents.py::import_document": "a new document is linked to nobody yet",
    "routers/observations.py::create_clip": _A_CLIP,
    "routers/observations.py::cut_segmentation": _A_CLIP,
    "routers/observations.py::delete_clip": _A_CLIP,
    "routers/observations.py::update_clip": _A_CLIP,
    "routers/observations.py::unfreeze_segmentation": _A_CLIP,
    "routers/observations.py::split_clip": _A_CLIP,
    "routers/observations.py::merge_observation_clips": _A_CLIP,
    "routers/observations.py::unsplit_observation_clip": _A_CLIP,
}


def _graph_of(modules: dict[str, str]) -> _Graph:
    return _Graph(modules, writes=moves_an_input, markers=MARKERS)


@pytest.fixture(scope="module")
def graph() -> _Graph:
    files = app_files(floor=150, sentinels=("routers/dataset.py", "services/segment_operations.py"))
    return _graph_of(
        {p.relative_to(APP_DIR).as_posix(): p.read_text(encoding="utf-8") for p in files})


#: Names a `participant_id` is written on that are not a dataset's record.
NOT_A_RECORD = {"speaker", "sp", "doc", "document"}


def moves_a_link(fn) -> list[str]:
    """Row 62 (3c): what puts a survey's record with a person, or takes it away. A saved chart
    grouped through participants moves with it though no cell did."""
    why: list[str] = []
    for n in ast.walk(fn):
        if isinstance(n, ast.Assign):
            why += [f"assigns {t.value.id}.participant_id" for t in n.targets
                    if isinstance(t, ast.Attribute) and t.attr == "participant_id"
                    and isinstance(t.value, ast.Name) and t.value.id not in NOT_A_RECORD]
        if (isinstance(n, ast.Constant) and isinstance(n.value, str)
                and "UPDATE dataset_rows SET participant_id" in n.value):
            why.append("raw SQL")
        # The record stays and the database clears its link (ON DELETE SET NULL).
        if (isinstance(n, ast.Call) and isinstance(n.func, ast.Attribute) and n.func.attr == "delete"
                and n.args and isinstance(n.args[0], ast.Name) and n.args[0].id == "participant"):
            why.append("deletes a Participant")
    return why


class TestALinkMarksTheChartsGroupedByPerson:
    """Run, door by door, in `test_charts_by_person_d410.py`."""

    #: A withdrawal deletes the person's records with them, so `mark_metrics_stale` over their
    #: columns reaches every chart that read one (run there too).
    BY_THEIR_CELLS = {"routers/participants.py::withdraw_participant"}

    @pytest.fixture(scope="class")
    def graph(self):
        return _Graph(
            {p.relative_to(APP_DIR).as_posix(): p.read_text(encoding="utf-8") for p in app_files(
                floor=150, sentinels=("routers/participants.py", "services/participant_linking.py"))},
            writes=moves_a_link, markers={"mark_person_grouped_metrics_stale"})

    def test_the_writers_are_the_ones_read_by_hand(self, graph):
        assert {unit for unit, fn in graph.units.items() if moves_a_link(fn)} == {
            "routers/dataset.py::link_participant", "routers/dataset.py::bulk_link_participants",
            "routers/participants.py::link_dataset_row", "routers/participants.py::unlink_dataset_row",
            "routers/participants.py::delete_participant",
            "services/participant_linking.py::apply_identifier_links",
            "services/withdrawal_redaction.py::apply_withdrawal"}

    def test_every_door_that_reaches_one_marks(self, graph):
        assert len(graph.writing_doors()) >= 8, graph.writing_doors()
        assert set(graph.unmarked_doors()) == self.BY_THEIR_CELLS


class TestThePopulation:
    def test_the_scan_still_sees_the_known_doors(self, graph):
        doors = graph.writing_doors()
        for known in (
            "routers/segments.py::merge_segments_endpoint",
            "routers/documents.py::unsplit_document_segment",
            "routers/conversations.py::delete_conversation",
            "routers/dataset.py::bulk_link_participants",
            "routers/recode.py::bulk_type_update",
            "routers/coding_marks.py::set_coding_marks",
            "routers/text_coding.py::update_config",
        ):
            assert known in doors, f"the scan no longer sees {known}"
        assert len(doors) >= 50, len(doors)

    def test_a_planted_door_is_told_from_its_marking_twin(self):
        planted = _graph_of({"routers/planted.py": (
            "@router.post('/a')\n"
            "def forgets(db):\n"
            "    _helper(db)\n"
            "def _helper(db, row):\n"
            "    row.participant_id = 4\n"
            "@router.post('/b')\n"
            "def marks(db):\n"
            "    _helper(db)\n"
            "    mark_participant_scores_stale(db, 1)\n"
            "@router.post('/c')\n"
            "def renames(db, row):\n"
            "    row.name = 'x'\n"
        )})
        assert planted.unmarked_doors() == {
            "routers/planted.py::forgets": "routers/planted.py::_helper"}
        assert "routers/planted.py::renames" not in planted.writing_doors()

    @pytest.mark.parametrize("values, flagged", [
        ("{Document.source_filename: right, Document.updated_at: Document.updated_at}", False),
        ("{'source_filename': right}", False),
        ("{Document.source_filename: right, Document.participant_id: 4}", True),
        ("{Document.source_filename: right, column: 4}", True),
        ("{Document.source_filename: right, **more}", True),
        ("{}", True),
        ("values", True),
    ])
    def test_a_bulk_update_is_let_through_only_when_every_column_is_read_and_unread(self, values, flagged):
        fn = ast.parse(f"def f(db):\n    db.query(Document).filter(x).update({values})").body[0]
        assert bool(moves_an_input(fn)) is flagged

    def test_every_door_that_moves_an_input_marks_the_table(self, graph):
        missing = {d: (w, sorted(set(graph.writer[w])))
                   for d, w in graph.unmarked_doors().items() if d not in ALLOWLIST}
        assert not missing, (
            "These doors change what the participant table is worked out from and never say the "
            "table is out of date (D408):\n"
            + "\n".join(f"  {d}  through {w}: {why}" for d, (w, why) in sorted(missing.items()))
            + "\nCall `mark_participant_scores_stale(db, project_id)`, or allowlist the door "
            "with the reason no score and no code variable can move."
        )

    def test_the_allowlist_has_no_stale_entries(self, graph):
        unmarked = graph.unmarked_doors()
        assert [d for d in ALLOWLIST if d not in unmarked] == []


# ── Each door, run ───────────────────────────────────────────────────────────


@pytest.fixture
def study(db_session):
    study = Study(db_session)
    study.put(study.trust)
    assert study.table.managed_stale is False
    return study


def _stale(study) -> bool:
    study.db.expire_all()
    return bool(study.table.managed_stale)


def _run(study, endpoint, *args, **kw):
    result = endpoint(*args, user=study.db.get(User, DANA), db=study.db, **kw)
    return asyncio.run(result) if asyncio.iscoroutine(result) else result


class TestEachDoorMarks:
    def test_merging_and_splitting_turns_and_undoing_either(self, study):
        where = ("conversation", study.group.id, study.pid, DANA)
        first = study.turns["Ana"]
        for n in ("Ben", "Host"):
            study.turns[n].sequence_order += 1
        second = study.add(Segment(
            conversation_id=study.group.id, speaker_id=first.speaker_id, text="and more of it",
            sequence_order=1))
        study.db.commit()

        def after(act):
            study.refresh()
            assert not _stale(study)
            out = act()
            assert _stale(study), act
            return out

        merged, _n = after(lambda: ops.merge_segments(study.db, [first.id, second.id], *where))
        after(lambda: ops.unmerge_segment(study.db, merged.id, *where))
        cut = [SegmentSplitRange(segment_id=second.id, start_offset=0, end_offset=3)]
        halves, _ids = after(lambda: ops.split_segment(study.db, cut, *where))
        after(lambda: ops.unsplit_segment(study.db, halves[0].id, *where))

    def test_a_turn_given_to_another_speaker(self, study):
        _run(study, segments.update_segment, study.group.id, study.turns["Ana"].id,
             SegmentUpdateRequest(speaker_id=study.speakers["Ben"].id))
        assert _stale(study)

    def test_deleting_a_conversation(self, study):
        _run(study, conversations.delete_conversation, study.pid, study.group.id)
        assert _stale(study)

    @pytest.mark.parametrize("linked", [True, False])
    def test_deleting_a_document_only_if_it_was_somebodys(self, study, linked):
        if not linked:
            study.diary.participant_id = None
            study.db.commit()
        _run(study, documents.delete_document, study.pid, study.diary.id)
        assert _stale(study) is linked

    def test_deleting_a_dataset_and_a_persons_record(self, study):
        _run(study, datasets.delete_row, study.pid, study.survey.id, study.rows["Cal"].id)
        assert _stale(study)
        study.refresh()
        _run(study, datasets.delete_dataset, study.pid, study.survey.id)
        assert _stale(study)

    @pytest.mark.parametrize("many", [False, True])
    def test_the_data_views_two_person_links(self, study, many):
        row, person = study.rows["Cal"], study.people["Dee"]
        if many:
            _run(study, datasets.bulk_link_participants, study.pid, study.survey.id,
                 BulkLinkRequest(links=[BulkLinkItem(row_id=row.id, participant_id=person.id)]))
        else:
            _run(study, datasets.link_participant, study.pid, study.survey.id, row.id,
                 LinkParticipantRequest(participant_id=person.id))
        assert _stale(study)

    def test_a_link_that_was_refused_says_nothing(self, study):
        _run(study, datasets.bulk_link_participants, study.pid, study.survey.id,
             BulkLinkRequest(links=[BulkLinkItem(row_id=999_999, participant_id=None)]))
        assert not _stale(study)

    def test_an_added_participant_has_no_record_yet(self, study):
        _run(study, participants.create_participant, study.pid, ParticipantCreate(identifier="Eve"))
        assert _stale(study)

    def test_a_deleted_participants_record_is_left_behind(self, study):
        _run(study, participants.delete_participant, study.pid, study.people["Cal"].id)
        assert _stale(study)

    @pytest.mark.parametrize("kind, moves", [(ColumnType.OPEN_TEXT, True),
                                             (ColumnType.NUMERIC, False)])
    def test_a_typed_cell_only_if_it_is_an_open_text_answer(self, study, kind, moves):
        cell = study.answer("Cal", study.question("Typed", 7), "12")
        cell.column.column_type, cell.column.source = kind, "manual"
        study.db.commit()
        _run(study, datasets.update_value, study.pid, study.survey.id, cell.id,
             ValueUpdate(value_text="13"))
        assert _stale(study) is moves

    def test_a_question_retyped_and_a_variable_that_was_none(self, study):
        score = study.question("Score", 8)
        score.column_type = ColumnType.NUMERIC
        study.db.commit()
        _retype(study, score, "nominal")
        assert not _stale(study)
        _retype(study, study.why, "open_text")
        assert not _stale(study), "the type it already was"
        _retype(study, study.why, "nominal")
        assert _stale(study)

    def test_retiring_a_code_and_bringing_it_back(self, study):
        group = study.add(CodeEquivalenceGroup(project_id=study.pid, label="Both"))
        study.trust.code_equivalence_group_id = study.workload.code_equivalence_group_id = group.id
        study.refresh()
        _run(study, codes.update_code, study.pid, study.workload.id, CodeUpdate(is_active=False))
        assert _stale(study)
        study.refresh()
        _run(study, codes.update_code, study.pid, study.workload.id, CodeUpdate(description="d"))
        assert not _stale(study), "a description moves nobody's answer"

    def test_the_list_of_non_answers(self, study):
        same = text_coding._get_treat_as_empty(text_coding._get_config(study.db, study.pid))
        _run(study, text_coding.update_config, study.pid, TextCodingConfigUpdate(treat_as_empty=same))
        assert not _stale(study), "the same list again"
        _run(study, text_coding.update_config, study.pid,
             TextCodingConfigUpdate(treat_as_empty=["no comment"]))
        assert _stale(study)


def _retype(study, column, kind):
    _run(study, recode.bulk_type_update, study.pid, column.dataset_id,
         BulkTypeUpdateRequest(column_ids=[column.id], column_type=kind))
