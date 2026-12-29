"""#702(2) — what a participant's data actually touches.

The report is an ENUMERATION, which is the shape #515/#676 names as guaranteeing
a next instance: a consumer that knows N of M reachable kinds looks complete and
under-reports. On a withdrawal report under-reporting is the direction that
matters — a researcher acts on the number and believes they are done.

So the fixture below populates **every reachable kind at once** and the headline
test asserts the WHOLE report, not a field at a time. A per-field test passes
happily on a report missing three arms.
"""

import asyncio

import pytest

from app.models.user import User
from app.models.project import Project
from app.models.participant import Participant
from app.models.speaker import Speaker
from app.models.segment import Segment
from app.models.conversation import Conversation
from app.models.document import Document
from app.models.dataset import Dataset, DatasetRow, DatasetValue, DatasetColumn, ColumnType
from app.models.code_application import CodeApplication
from app.models.code import Code
from app.models.excerpt import Excerpt
from app.models.note import Note
from app.models.memo import Memo
from app.models.row_score import RowScore
from app.models.metric import MetricDefinition
from app.config import get_backup_dir
from app.services.withdrawal_report import build_withdrawal_report


def _run(coro):
    return asyncio.run(coro)


@pytest.fixture
def populated(db_session):
    """One participant with EVERY reachable kind of data, plus a decoy.

    The decoy participant matters: a query missing its `participant_id` filter
    still produces plausible non-zero counts, and only a second person in the
    same sources can tell "this participant's data" from "the project's data".
    """
    db = db_session
    db.add(Project(id=1, name="P", user_id=1)); db.flush()

    subject = Participant(project_id=1, identifier="P001", display_name="Jane Doe",
                          role="staff", demographics='{"age": 40}')
    decoy = Participant(project_id=1, identifier="P002", display_name="Other")
    db.add_all([subject, decoy]); db.flush()

    conv = Conversation(project_id=1, name="Interview A"); db.add(conv); db.flush()
    # ⚠️ Speaker is PROJECT-scoped, not conversation-scoped.
    sp = Speaker(project_id=1, name="Jane", participant_id=subject.id)
    sp_decoy = Speaker(project_id=1, name="Sam", participant_id=decoy.id)
    db.add_all([sp, sp_decoy]); db.flush()

    code = Code(project_id=1, numeric_id=1, name="Theme"); db.add(code); db.flush()

    # Two turns for the subject, one for the decoy.
    segs = []
    for i in range(2):
        s = Segment(conversation_id=conv.id, speaker_id=sp.id, sequence_order=i,
                    text=f"subject turn {i}")
        db.add(s); segs.append(s)
    d_seg = Segment(conversation_id=conv.id, speaker_id=sp_decoy.id, sequence_order=9,
                    text="decoy turn")
    db.add(d_seg); db.flush()

    db.add(CodeApplication(segment_id=segs[0].id, code_id=code.id))
    db.add(CodeApplication(segment_id=d_seg.id, code_id=code.id))          # decoy
    db.add(Excerpt(project_id=1, segment_id=segs[0].id))
    db.add(Note(conversation_id=conv.id, segment_id=segs[1].id, content="n", sequence_number=1))
    db.flush()

    # #1320 — a turn reached only by HISTORY: an unattributed turn merged with one
    # of the subject's, so the merge result has NO speaker (the first turn had
    # none — `_build_combined_speaker` returns its speaker). No speaker query finds
    # it; it still holds the subject's words. A note on it is theirs to review.
    unattributed = Segment(conversation_id=conv.id, speaker_id=None, sequence_order=3,
                           text="an unattributed line")
    merged_away = Segment(conversation_id=conv.id, speaker_id=sp.id, sequence_order=4,
                          text="subject words, merged away")
    db.add_all([unattributed, merged_away]); db.flush()
    merge_result = Segment(conversation_id=conv.id, speaker_id=None, sequence_order=3,
                           text="an unattributed line subject words, merged away",
                           is_merge_result=1)
    db.add(merge_result); db.flush()
    unattributed.merged_into_id = merge_result.id
    merged_away.merged_into_id = merge_result.id
    db.add(Note(conversation_id=conv.id, segment_id=merge_result.id, content="n4",
                sequence_number=2))
    db.flush()

    ds = Dataset(project_id=1, name="Survey"); db.add(ds); db.flush()
    col = DatasetColumn(dataset_id=ds.id, column_text="Q1",
                        column_type=ColumnType.OPEN_TEXT, sequence_order=0, display_order=0)
    db.add(col); db.flush()

    row = DatasetRow(dataset_id=ds.id, participant_id=subject.id, row_identifier="r1")
    d_row = DatasetRow(dataset_id=ds.id, participant_id=decoy.id, row_identifier="r2")
    db.add_all([row, d_row]); db.flush()

    val = DatasetValue(row_id=row.id, column_id=col.id, value_text="an answer")
    d_val = DatasetValue(row_id=d_row.id, column_id=col.id, value_text="decoy answer")
    db.add_all([val, d_val]); db.flush()

    db.add(CodeApplication(dataset_value_id=val.id, code_id=code.id))
    db.add(Excerpt(project_id=1, dataset_value_id=val.id))
    db.add(Note(dataset_value_id=val.id, content="n2", sequence_number=1))
    db.add(Memo(project_id=1, numeric_id=1, entity_type="dataset_row",
                entity_id=row.id, title="m", content="c"))
    db.add(Memo(project_id=1, numeric_id=2, entity_type="dataset_row",
                entity_id=d_row.id, title="m2", content="c2"))       # decoy
    # ── The document arm (row 46) ──
    # A decoy document too: `Document.participant_id` carries no unique index,
    # so a missing filter here would pick up every linked document in the
    # project and still look plausible.
    doc = Document(project_id=1, name="Workplan 2026", source_filename="w.docx",
                   source_format="docx", participant_id=subject.id)
    d_doc = Document(project_id=1, name="Other workplan", source_filename="o.docx",
                     source_format="docx", participant_id=decoy.id)
    db.add_all([doc, d_doc]); db.flush()
    doc_seg = Segment(document_id=doc.id, sequence_order=0, text="a goal")
    d_doc_seg = Segment(document_id=d_doc.id, sequence_order=0, text="decoy goal")
    db.add_all([doc_seg, d_doc_seg]); db.flush()
    db.add(CodeApplication(segment_id=doc_seg.id, code_id=code.id))
    db.add(CodeApplication(segment_id=d_doc_seg.id, code_id=code.id))      # decoy
    db.add(Excerpt(project_id=1, segment_id=doc_seg.id))
    db.add(Note(document_id=doc.id, segment_id=doc_seg.id, content="n3", sequence_number=1))
    db.flush()

    md = MetricDefinition(project_id=1, name="score", metric_type="mean", config="{}",
                          input_source_type="dataset_column", input_source_id=col.id)
    db.add(md); db.flush()
    db.add(RowScore(metric_definition_id=md.id, dataset_row_id=row.id, score=1.0))
    db.flush()
    return db, subject, decoy


class TestReachability:
    def test_the_WHOLE_report_at_once(self, populated):
        """🔴 The population assertion. Every reachable kind is non-zero here, so
        an arm dropped from the walk changes this dict — where a per-field test
        would keep passing on a report that had gone silent about three of them.
        """
        db, subject, _ = populated
        got = build_withdrawal_report(db, subject).to_dict()

        assert got == {
            "participant_id": subject.id,
            "identifier": "P001",
            "display_name": "Jane Doe",
            "role": "staff",
            "has_demographics": True,
            "speaker_names": ["Jane"],
            "conversations": [{
                "conversation_id": 1, "name": "Interview A",
                # Their own three (the merged-away original included) and the one
                # merge result their words reached by history (#1320); the note on
                # that merge result counts with theirs.
                "segments": 3, "combined_turns": 1,
                "code_applications": 1, "excerpts": 1, "notes": 2,
            }],
            "datasets": [{
                "dataset_id": 1, "name": "Survey",
                # #896 — an ORDINARY dataset has no managed columns, so the
                # split is byte-identical to the pre-#896 count. That is the
                # regression this line pins: the fix must not move any number a
                # researcher already reads on a real survey.
                "rows": 1, "responses": 1, "tool_maintained_values": 0,
                "managed_kind": None,
                "code_applications": 1, "excerpts": 1,
                "notes": 1, "memos": 1, "row_scores": 1,
            }],
            "documents": [{
                "document_id": 1, "name": "Workplan 2026",
                "segments": 1, "code_applications": 1, "excerpts": 1, "notes": 1,
                # #1702 (D382): its quotes on the canvas — none here; not in `total_items`.
                "canvas_quotes": 0,
            }],
            # 1 participant + (3+1+1+1+2) + (1+1+1+1+1+1+1) + (1+1+1+1)
            "total_items": 20,
            # #1190 D14 — beside the report, never in `total_items`; this fixture's
            # survey has no identifier-typed column (the count's own test is
            # `test_withdrawal_tombstones.py::TestTheReportCountsUnlinkedRecords…`).
            "unlinked_records_with_identifier": 0,
            # #1546 D158 — beside the report too; this fixture has no canvas (the
            # count's own tests are `test_withdrawal_canvas_unplaced_1546.py`).
            "canvas_quotes_unplaced": {"quotes": 0, "sections": [], "snapshots": []},
            # Joint display slice 2 (r3-6) — beside the report too; no canvas here (the
            # count's own tests are `test_joint_display_slice2_cases.py`).
            "canvas_misfit_cases": 0,
            # #1674 D357 — beside the report too; no canvas here (the count's own tests
            # are `test_withdrawal_joint_display_1674.py`).
            "canvas_drift_stamps": 0,
            # Row 63 (D421) — none written about them here (`test_participant_memos.py`).
            "memos_about": 0,
            "canvas_memo_copies": 0,
            # #1606 D234/D235 — beside the report too; one project here, and the
            # suite's own backup folder holds no update copy (their own tests are
            # `test_withdrawal_copies_elsewhere_1606.py`).
            "other_projects_with_identifier": {"projects": [], "total": 0},
            "pre_update_copies": {"count": 0, "folder": str(get_backup_dir().absolute())},
        }

    def test_the_decoys_document_is_excluded(self, populated):
        """Row 46's arm needs its own decoy assertion.

        `Document.participant_id` has no unique index, so an arm that forgot its
        `participant_id` filter would return every linked document in the project
        — one per participant — and each entry would carry real, plausible counts.
        """
        db, _, decoy = populated
        got = build_withdrawal_report(db, decoy)
        assert [d.name for d in got.documents] == ["Other workplan"]

    def test_another_participant_in_the_SAME_sources_is_excluded(self, populated):
        """A missing `participant_id` filter still yields plausible counts."""
        db, _, decoy = populated
        got = build_withdrawal_report(db, decoy)
        assert got.conversations[0].segments == 1          # not 3
        assert got.datasets[0].memos == 1                  # not 2
        assert got.datasets[0].row_scores == 0             # the decoy has none
        assert got.speaker_names == ["Sam"]

    def test_a_participant_with_no_data_reports_only_itself_including_documents(self, db_session):
        db_session.add(Project(id=1, name="P", user_id=1)); db_session.flush()
        p = Participant(project_id=1, identifier="EMPTY")
        db_session.add(p); db_session.flush()
        got = build_withdrawal_report(db_session, p)
        assert got.conversations == [] and got.datasets == [] and got.speaker_names == []
        assert got.documents == []
        # Still 1: the participant record is itself an item to remove, and a
        # headline of 0 would misstate the action the reader is about to take.
        assert got.total_items == 1


class TestEveryParticipantFkHasAnArm:
    """🔴 The report's completeness claim, derived instead of remembered.

    The module docstring says the reachable set was "walked from the schema" —
    but the walk happened ONCE, by hand, and left no artifact. It said "two FKs
    name `participants.id`" and row 46 made that three; nothing in the suite
    would have gone red, and on THIS report a silent under-count is the failure
    that matters, because a researcher reads the number and believes they are
    done.

    So the enumeration is pinned to the schema itself — the artifact any fourth
    link must touch (#515/#676's rule: pin the RELATIONSHIP between the two sets,
    never the variant you just added).
    """

    #: Each FK pointing at `participants.id`, and the report field that covers
    #: it. A new FK must be added here AND given an arm in the service.
    COVERED_BY = {
        ("speakers", "participant_id"): "conversations",
        ("dataset_rows", "participant_id"): "datasets",
        ("documents", "participant_id"): "documents",
    }

    def _participant_fks(self):
        from app.database import Base
        found = set()
        for table in Base.metadata.tables.values():
            for col in table.columns:
                for fk in col.foreign_keys:
                    if fk.column.table.name == "participants":
                        found.add((table.name, col.name))
        return found

    def test_the_walk_finds_the_known_links(self):
        """Population self-check (#729/#730): a walk that resolves to nothing
        passes an `== expected` test only if `expected` is also empty. Assert the
        floor separately so a broken reflection cannot look like success."""
        found = self._participant_fks()
        assert len(found) >= 3, (
            f"the FK walk found {len(found)} links to `participants.id` — it has "
            "gone blind; three are known to exist"
        )

    def test_every_fk_to_participants_has_a_report_arm(self, populated):
        """The gate. A fourth link fails HERE, with instructions."""
        db, subject, _ = populated
        found = self._participant_fks()
        unmapped = found - set(self.COVERED_BY)
        assert not unmapped, (
            f"{sorted(unmapped)} point at `participants.id` and no arm of "
            "`withdrawal_report.build_withdrawal_report` reaches them. A "
            "withdrawal report that cannot see a link UNDER-REPORTS, which is "
            "the direction that matters. Add the arm, add a row to COVERED_BY, "
            "and decide what `withdrawal_redaction.apply_withdrawal` should do "
            "with it — the report and the action must agree."
        )

        # And the arms are not merely declared: each names a field the report
        # actually populates on a fixture where every link is exercised.
        report = build_withdrawal_report(db, subject).to_dict()
        for link, field_name in self.COVERED_BY.items():
            assert report.get(field_name), (
                f"{link} maps to report field {field_name!r}, which is empty on "
                "the fixture that populates every reachable kind"
            )

    #: #1110 — the CLIENT's orphan predicate is a fourth consumer of the same FK
    #: set: it decides who the Participants page lists under "No linked sources",
    #: the list a researcher deletes from. It read two of the three links, so the
    #: subject of a document was offered for deletion. Each FK → the field of the
    #: participant payload that carries it.
    CLIENT_ORPHAN_FIELD = {
        ("speakers", "participant_id"): "linked_speakers",
        ("dataset_rows", "participant_id"): "dataset_rows",
        ("documents", "participant_id"): "linked_documents",
    }

    def test_the_clients_orphan_predicate_reads_every_link(self):
        import re
        from pathlib import Path
        src = (Path(__file__).resolve().parents[2]
               / "frontend/src/lib/conversation-import-utils.ts").read_text()
        match = re.search(
            r"export function isOrphanedParticipant\([\s\S]*?\n\}\n", src)
        assert match, "isOrphanedParticipant was not found — this scan has gone blind"
        body = match.group(0)
        assert set(self.CLIENT_ORPHAN_FIELD) == self._participant_fks(), (
            "a link to `participants.id` has no entry here: add the payload field "
            "that carries it, and make `isOrphanedParticipant` read it"
        )
        missing = [f for f in self.CLIENT_ORPHAN_FIELD.values()
                   if f"{f}.length === 0" not in body]
        assert not missing, (
            f"`isOrphanedParticipant` does not test {missing} — a participant "
            "linked only that way would be listed under 'No linked sources' and "
            "offered for deletion"
        )


class TestWhatItDeliberatelyOmits:
    def test_it_reports_no_text(self, populated):
        """A report reproducing the content is one more copy of the data."""
        db, subject, _ = populated
        blob = repr(build_withdrawal_report(db, subject).to_dict())
        for secret in ("subject turn", "an answer", '{"age": 40}'):
            assert secret not in blob, f"the report leaked content: {secret!r}"
        # The identifying speaker NAME is deliberately present — it survives the
        # delete and is what a reader would recognise in the transcript.
        assert "Jane" in blob

    def test_a_merged_segment_still_counts(self, populated):
        """Segments are NOT filtered by visibility: a merged turn still holds
        the participant's words, and under-reporting is the direction that
        matters on a withdrawal report.

        #1320 — and BOTH sides of the merge count. This used to pin only the
        hidden original, which is exactly how the merge RESULT, the turn a
        reader actually sees, went uncounted."""
        db, subject, _ = populated
        hidden = db.query(Segment).filter(Segment.text == "subject words, merged away").one()
        assert hidden.merged_into_id is not None, "the fixture's original must be hidden"
        tp = build_withdrawal_report(db, subject).conversations[0]
        assert tp.segments == 3, "the hidden original is one of their turns"
        assert tp.combined_turns == 1, "the visible merge result holds their words too"


class TestTheReportReachesTheWire:
    """🔴 #1123 — the document arm was built, tested and DROPPED at the wire.

    Every test above reads the service's dataclass, and `TestEndpoint` calls the
    router function directly, where FastAPI's `response_model` never runs — so
    nothing noticed that `WithdrawalReportResponse` declared no `documents`. In
    production the list was discarded on the way out, and the Participants page
    told a researcher "Nothing else in this project is linked to this
    participant" about someone a document is about.

    Two checks, because they fail differently: the round trip proves the
    populated report SURVIVES the schema (under pytest every schema forbids extra
    keys, so a dropped field raises here rather than vanishing), and the
    field-set comparison holds every report class to its wire twin whether or not
    a fixture happens to populate a field.
    """

    def test_the_whole_report_survives_the_response_model(self, populated):
        from app.schemas.participant import WithdrawalReportResponse
        db, subject, _ = populated
        sent = build_withdrawal_report(db, subject).to_dict()
        assert sent["documents"], "the fixture must populate the document arm"
        received = WithdrawalReportResponse.model_validate(sent).model_dump()
        assert received == sent

    def test_every_report_class_has_the_same_fields_as_its_wire_schema(self):
        from dataclasses import fields
        from app.schemas import participant as wire
        from app.services import canvas_embed_scrub as canvas
        from app.services import withdrawal_report as service

        pairs = [
            (service.WithdrawalReport, wire.WithdrawalReportResponse, {"total_items"}),
            (service.ConversationTouchpoint, wire.WithdrawalConversationTouchpoint, set()),
            (service.DatasetTouchpoint, wire.WithdrawalDatasetTouchpoint, set()),
            (service.DocumentTouchpoint, wire.WithdrawalDocumentTouchpoint, set()),
            # #1546 D158 — the canvas quotes it cannot place, and where they are.
            (canvas.UnplacedCanvasQuotes, wire.WithdrawalUnplacedCanvasQuotes, set()),
            (canvas.UnplacedCanvasPlace, wire.WithdrawalCanvasPlace, set()),
            # #1606 D234/D235 — the other projects holding the ID, and the update copies.
            (service.OtherProjectsWithIdentifier, wire.WithdrawalOtherProjects, set()),
            (service.OtherProject, wire.WithdrawalOtherProject, set()),
            (service.PreUpdateCopies, wire.WithdrawalPreUpdateCopies, set()),
        ]
        for cls, schema, derived in pairs:
            written = {f.name for f in fields(cls)} | derived
            declared = set(schema.model_fields)
            assert written, f"{cls.__name__} has no fields — the comparison went blind"
            assert written == declared, (
                f"{cls.__name__} writes {sorted(written - declared)} that "
                f"{schema.__name__} drops, and {schema.__name__} declares "
                f"{sorted(declared - written)} the service never writes"
            )


class TestEndpoint:
    def test_returns_the_report(self, populated):
        from app.routers.participants import get_withdrawal_report
        db, subject, _ = populated
        user = db.query(User).filter_by(id=1).first()
        # #1676 D362: a plain `def` — direct calls take no `asyncio.run`.
        out = get_withdrawal_report(
            project_id=1, participant_id=subject.id, user=user, db=db)
        assert out["identifier"] == "P001"
        assert out["total_items"] == 20

    def test_404s_for_a_participant_in_another_project(self, populated):
        from fastapi import HTTPException
        from app.routers.participants import get_withdrawal_report
        db, subject, _ = populated
        db.add(Project(id=2, name="Other", user_id=1)); db.flush()
        user = db.query(User).filter_by(id=1).first()
        with pytest.raises(HTTPException) as exc:
            get_withdrawal_report(
                project_id=2, participant_id=subject.id, user=user, db=db)
        assert exc.value.status_code == 404

    def test_changes_nothing(self, populated):
        """⛔ Read-only. The whole argument for building this before a cascade
        delete is that it cannot destroy anything."""
        from app.routers.participants import get_withdrawal_report
        db, subject, _ = populated
        counts = {
            m.__name__: db.query(m).count()
            for m in (Participant, Speaker, Segment, DatasetRow, DatasetValue,
                      CodeApplication, Excerpt, Note, Memo, RowScore)
        }
        user = db.query(User).filter_by(id=1).first()
        get_withdrawal_report(
            project_id=1, participant_id=subject.id, user=user, db=db)
        after = {
            m.__name__: db.query(m).count()
            for m in (Participant, Speaker, Segment, DatasetRow, DatasetValue,
                      CodeApplication, Excerpt, Note, Memo, RowScore)
        }
        assert after == counts
