"""#2093 + #2094 — the *Audit Trail* sheet says what was done, never the words that were changed.

Taking a name out of a line, an answer or a title is ordinary de-identification, and the Full
Export printed both the old wording and the new one. A memo's and a note's text outlived the memo
and the note. MEASURED on `6978fd9c` (2026-12-23), one test per door below: the turn, the answer,
the clip's label, the title of a conversation, document, observation and dataset, a conversation's
subject ID, a document's description, a recording's file name, a memo and a note.

The developer's decision (2026-12-23, "Yes your recommendation on the audit trail works"), in two
halves, because the log has a reader the sheet does not:

- **An edited line, answer, label or title stays in the LOG and out of the SHEET.** A withdrawal
  reads a line's and an answer's old wording to find the person's quotes on a Canvas (#1473, #1552).
  `services/audit_trail.py` is the one place that says what a reader is shown. A title or a file
  name is shown while something in the project is still called that, which is when the rest of the
  workbook prints it too.
- **A memo's and a note's words are not logged at all**, and the ones already there are cleared at
  the next start. Nothing reads them, and *Delete* says permanently.
"""

from __future__ import annotations

import ast
import io
import json
import wave

import openpyxl
import pytest
from sqlalchemy import event
from sqlalchemy.orm import Session

from app.database import SessionLocal
from app.models.audit import AuditEntry
from app.models.dataset import ColumnType, Dataset, DatasetColumn, DatasetRow, DatasetValue
from app.models.observation import Observation
from app.models.project import Project
from app.models.segment import Segment
from app.services.audit import (
    LOGGED_PROSE,
    WORDS_NOT_KEPT_MARK,
    clear_logged_prose,
    log_action,
    stripped_details,
)
from app.services.audit_trail import EDITED_WORDS, NAMES_IN_USE, NEVER_SHOWN, TrailReader
from app.services.data_repairs import run_data_repairs
from tests.guard_support import APP_DIR, app_files
from tests.test_merge_brings_back import client, ok  # noqa: F401 — the fixture
from tests.test_replaced_names_2052 import _import, _project, _q, _turns

NAME = "Zelenka"


def _sheet(k, pid: int) -> list[tuple]:
    r = k.c.get(f"/api/projects/{pid}/export/excel")
    assert r.status_code == 200, r.text[:300]
    rows = openpyxl.load_workbook(io.BytesIO(r.content))["Audit Trail"].iter_rows(values_only=True)
    return list(rows)[1:]


def _shown(k, pid: int, entity_type: str, action: str) -> list[dict]:
    """The Details cells of one kind of entry, oldest first."""
    return [json.loads(row[4]) for row in reversed(_sheet(k, pid))
            if (row[2], row[1]) == (entity_type, action)]


def _page(k, pid: int) -> str:
    """The audit-trail page's answer, every entry on a line of its own (row 65)."""
    r = k.c.get(f"/api/projects/{pid}/audit-trail", params={"fold": False, "lines": 200})
    assert r.status_code == 200 and r.json()["next_before"] is None, r.text[:300]
    assert len(r.json()["lines"]) == len(_sheet(k, pid))
    return json.dumps(r.json(), ensure_ascii=False)


def _holds(k, pid: int, word: str = NAME) -> bool:
    """In either reader of the log: the sheet or the page."""
    return (any(word in str(v) for row in _sheet(k, pid) for v in row if v is not None)
            or word in _page(k, pid))


def _logged(entity_type: str, action: str) -> list[dict]:
    return [json.loads(d) for (d,) in _q(
        "SELECT details FROM audit_entries WHERE entity_type=:e AND action=:a ORDER BY id",
        e=entity_type, a=action)]


def _seed(*things) -> list[int]:
    db = SessionLocal()
    try:
        for t in things:
            db.add(t)
            db.flush()
        ids = [t.id for t in things]
        db.commit()
        return ids
    finally:
        db.close()


def _wav() -> bytes:
    out = io.BytesIO()
    with wave.open(out, "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(8000)
        w.writeframes(b"\0\0" * 800)
    return out.getvalue()


# ── what an edit's entry says in the workbook ────────────────────────────────


class TestAnEditedLineAnswerOrLabel:
    def test_a_name_taken_out_of_a_turn(self, client):
        pid = _project(client)
        cid = _import(client, pid, "P01")
        turn = _turns(cid)[1]
        door = f"/api/conversations/{cid}/segments/{turn}"
        ok(client.c.patch(door, json={"text": f"I told {NAME} so."}, headers=client.H))
        ok(client.c.patch(door, json={"text": "I told [name] so."}, headers=client.H))
        assert not _holds(client, pid)
        assert _shown(client, pid, "segment", "segment_updated") == [
            {"old_length": 8, "new_length": 18, "quote_rebase": []},
            {"old_length": 18, "new_length": 17, "quote_rebase": []}]
        # The log keeps it: a withdrawal looks for the person's quotes by it (#1473, #1552).
        assert _logged("segment", "segment_updated")[1]["old_text"] == f"I told {NAME} so."

    def test_a_name_taken_out_of_an_answer(self, client):
        pid = _project(client)
        ds, col, row, val = self._answer(pid)
        door = f"/api/projects/{pid}/datasets/{ds}/values/{val}"
        ok(client.c.patch(door, json={"value_text": f"Ask {NAME}"}, headers=client.H))
        ok(client.c.patch(door, json={"value_text": "Ask [name]"}, headers=client.H))
        ok(client.c.patch(door, json={"value_text": None}, headers=client.H))
        assert not _holds(client, pid)
        # No lengths: "Male" and "Female" differ by theirs. An empty answer is still said.
        where = {"dataset_id": ds, "column_id": col}
        assert _shown(client, pid, "dataset_value", "value_updated") == [
            {**where, "old_value": None, "not_shown": ["new_value"]},
            {**where, "not_shown": ["old_value", "new_value"]},
            {**where, "new_value": None, "not_shown": ["old_value"]}]
        assert _logged("dataset_value", "value_updated")[1]["old_value"] == f"Ask {NAME}"

    @staticmethod
    def _answer(pid: int) -> tuple[int, int, int, int]:
        (ds,) = _seed(Dataset(project_id=pid, name="Survey"))
        col, row = _seed(
            DatasetColumn(dataset_id=ds, column_code="Q", column_text="Q", column_name="Q",
                          column_type=ColumnType.OPEN_TEXT, sequence_order=0, display_order=0,
                          source="manual"),
            DatasetRow(dataset_id=ds, row_identifier="1"))
        (val,) = _seed(DatasetValue(row_id=row, column_id=col, value_text=None))
        return ds, col, row, val

    def test_a_name_taken_out_of_a_clips_label(self, client):
        pid = _project(client)
        (obs,) = _seed(Observation(project_id=pid, name="Lesson"))
        (clip,) = _seed(Segment(observation_id=obs, sequence_order=0, start_time=0.0, end_time=4.0,
                                text=f"{NAME} speaks", word_count=2))
        ok(client.c.patch(f"/api/projects/{pid}/observations/{obs}/segments/{clip}",
                          json={"text": "A teacher speaks"}, headers=client.H))
        assert _logged("segment", "clip_update")[0]["old"]["text"] == f"{NAME} speaks"  # control
        assert not _holds(client, pid)
        times = {"start_time": 0.0, "end_time": 4.0}
        assert _shown(client, pid, "segment", "clip_update") == [
            {"observation_id": obs, "old": times, "new": times,
             "not_shown": ["old.text", "new.text"]}]

    def test_a_withdrawn_or_deleted_sources_entry_reads_as_before(self, client):
        """Its words are already null: nothing to leave out, and the mark says why."""
        pid = _project(client)
        db = SessionLocal()
        raw = {}
        for kind, details in ((("segment", "segment_updated"), {"old_text": "a", "new_text": "b"}),
                              (("dataset_value", "value_updated"),
                               {"dataset_id": 1, "column_id": 2, "old_value": "a", "new_value": "b"})):
            raw[kind] = json.loads(stripped_details(json.dumps(details), "withdrawal"))
            log_action(db, action=kind[1], entity_type=kind[0], entity_id=1, project_id=pid,
                       details=raw[kind])
        db.commit()
        db.close()
        for kind, details in raw.items():
            assert _shown(client, pid, *kind) == [details]


class TestATitle:
    """Shown while something in the project is called that; left out once nothing is."""

    def test_a_conversation_renamed(self, client):
        pid = _project(client)
        cid = _import(client, pid, "P01", name=f"Interview with {NAME}")
        assert _shown(client, pid, "conversation", "imported") == [
            {"name": f"Interview with {NAME}", "segment_count": 4}]     # still its title
        door = f"/api/projects/{pid}/conversations/{cid}"
        ok(client.c.patch(door, json={"name": "Interview with P01", "subject_id": NAME},
                          headers=client.H))
        ok(client.c.patch(door, json={"subject_id": "P01"}, headers=client.H))
        assert not _holds(client, pid)
        assert _shown(client, pid, "conversation", "imported") == [
            {"segment_count": 4, "not_shown": ["name"]}]
        assert _shown(client, pid, "conversation", "updated") == [
            {"name": "Interview with P01", "not_shown": ["subject_id"]}, {"subject_id": "P01"}]

    def test_a_document_renamed_and_its_description(self, client):
        pid = _project(client)
        made = ok(client.c.post(
            f"/api/projects/{pid}/documents/import", headers=client.H,
            data={"name": f"Letter from {NAME}"},
            files={"file": ("d.txt", b"One paragraph.\n\nAnother.", "text/plain")}))
        (doc,) = _q("SELECT id FROM documents")[0]
        assert made["error"] is None
        door = f"/api/projects/{pid}/documents/{doc}"
        ok(client.c.patch(door, json={"description": f"About {NAME}"}, headers=client.H))
        ok(client.c.patch(door, json={"name": "Letter from P01", "description": ""},
                          headers=client.H))
        assert not _holds(client, pid)
        (imported,) = _shown(client, pid, "document", "imported")
        assert imported == {"format": "txt", "segments": 2, "not_shown": ["name"]}
        assert _shown(client, pid, "document", "updated") == [
            {"not_shown": ["description"]},
            {"name": "Letter from P01", "not_shown": ["description"]}]

    def test_an_observations_title_and_description(self, client):
        """#2105: neither edit wrote an entry. The description is prose, so it is never logged."""
        pid = _project(client)
        door = f"/api/projects/{pid}/observations"
        obs = ok(client.c.post(door, headers=client.H, json={"name": "Lesson 1"}))["id"]

        def edit(**body):
            ok(client.c.patch(f"{door}/{obs}", json=body, headers=client.H))
            return _logged("observation", "observation_update")
        assert edit(name="Lesson 1") == edit(description=None) == []          # nothing changed
        assert edit(description=f"About {NAME}") == [{"changed": ["description"]}]
        assert edit(name=f"{NAME} teaching", description="")[1:] == [
            {"name": f"{NAME} teaching", "changed": ["description"]}]
        assert _holds(client, pid)                                            # the control: in use
        edit(name="Lesson 2")
        assert not _holds(client, pid)
        assert _shown(client, pid, "observation", "observation_update") == [
            {"changed": ["description"]}, {"changed": ["description"], "not_shown": ["name"]},
            {"name": "Lesson 2"}]

    def test_an_observation_and_a_dataset_are_no_longer_called_that(self, client):
        pid = _project(client)
        obs = ok(client.c.post(f"/api/projects/{pid}/observations", headers=client.H,
                               json={"name": f"{NAME} teaching"}))["id"]
        ds = ok(client.c.post(f"/api/projects/{pid}/datasets", headers=client.H,
                              json={"name": f"{NAME}'s answers"}))["id"]
        kinds = (("observation", "observation_create"), ("dataset", "dataset_created"))
        assert all("name" in _shown(client, pid, *kind)[0] for kind in kinds)      # the control
        ok(client.c.patch(f"/api/projects/{pid}/observations/{obs}", json={"name": "Lesson 1"},
                          headers=client.H))
        ok(client.c.patch(f"/api/projects/{pid}/datasets/{ds}", json={"name": "Survey"},
                          headers=client.H))
        assert not _holds(client, pid)
        assert all(_shown(client, pid, *kind)[0]["not_shown"] == ["name"] for kind in kinds)

    def test_a_recordings_file_name(self, client):
        """A file cannot be renamed in the app, so removing it and adding it again is how a
        name comes out of one: neither entry may keep it."""
        pid = _project(client)
        cid = _import(client, pid, "P01")
        door = f"/api/projects/{pid}/conversations/{cid}/media"

        def upload(filename):
            ok(client.c.post(door, headers=client.H,
                             files={"file": (filename, _wav(), "audio/wav")}))
        upload(f"{NAME}.wav")
        assert _shown(client, pid, "conversation", "media_upload")[0]["filename"] == f"{NAME}.wav"
        ok(client.c.delete(door, headers=client.H))
        upload("P01.wav")
        assert not _holds(client, pid)
        assert _shown(client, pid, "conversation", "media_delete") == [{"not_shown": ["filename"]}]
        assert _shown(client, pid, "conversation", "media_upload")[1]["filename"] == "P01.wav"

    def test_DECIDED_a_deleted_sources_entry_keeps_the_title_it_had(self, client):
        """As a deleted participant's does (#2091): what it was called then, and nothing else
        says which it was. A title changed before the delete is the changed one."""
        pid = _project(client)
        cid = _import(client, pid, "P01", name=f"Interview with {NAME}")
        ok(client.c.patch(f"/api/projects/{pid}/conversations/{cid}", json={"name": "P01's"},
                          headers=client.H))
        ok(client.c.delete(f"/api/projects/{pid}/conversations/{cid}", headers=client.H))
        assert _shown(client, pid, "conversation", "deleted") == [{"name": "P01's"}]
        assert not _holds(client, pid)

    def test_another_projects_title_does_not_count_as_in_use(self, client):
        pid, other = _project(client), _project(client)
        cid = _import(client, pid, "P01", name=f"Interview with {NAME}")
        _import(client, other, "P01", name=f"Interview with {NAME}")
        ok(client.c.patch(f"/api/projects/{pid}/conversations/{cid}", json={"name": "One"},
                          headers=client.H))
        assert not _holds(client, pid)


class TestTheReader:
    def test_a_damaged_entry_of_a_kind_that_holds_words_shows_nothing(self, db_session):
        """What it holds cannot be read, so it cannot be judged. Another kind's is as it was."""
        show = TrailReader(db_session, 1).details
        for entity_type, action in [*EDITED_WORDS, *NAMES_IN_USE, *NEVER_SHOWN]:
            for raw in ("{oops " + NAME, json.dumps(NAME)):
                assert show(AuditEntry(entity_type=entity_type, action=action, details=raw)) == ""
        assert show(AuditEntry(entity_type="code", action="created", details="{oops")) == "{oops"
        assert show(AuditEntry(entity_type="code", action="created", details=None)) == ""

    def test_the_titles_are_read_once_and_only_when_asked(self, db_session):
        db = db_session
        db.add(Project(id=1, name="p", user_id=1))
        db.commit()
        ran: list[str] = []
        event.listen(db.get_bind(), "before_cursor_execute",
                     lambda c, cu, statement, *a: ran.append(statement))
        reader = TrailReader(db, 1)
        code = AuditEntry(entity_type="code", action="created", details='{"name": "x"}')
        titled = AuditEntry(entity_type="conversation", action="imported", details='{"name": "x"}')
        for _ in range(3):
            assert reader.details(code) == '{"name": "x"}'
        assert ran == []
        for _ in range(3):
            assert json.loads(reader.details(titled)) == {"not_shown": ["name"]}
        assert len(ran) == 1


# ── a memo's and a note's words are not logged ───────────────────────────────


class TestAMemoOrANote:
    @pytest.mark.parametrize("about", ["project", "conversation"])
    def test_a_memo_deleted_for_good(self, client, about):
        pid = _project(client)
        cid = _import(client, pid, "P01")
        subject = {"project": pid, "conversation": cid}[about]
        door = f"/api/projects/{pid}/memos"
        memo = ok(client.c.post(door, headers=client.H, json={
            "entity_type": about, "entity_id": subject, "title": f"On {NAME}",
            "content": f"{NAME} was upset."}))["id"]
        ok(client.c.patch(f"{door}/{memo}", headers=client.H,
                          json={"title": f"On {NAME}", "content": f"{NAME} was very upset."}))
        ok(client.c.patch(f"{door}/{memo}", headers=client.H, json={"is_archived": True}))
        ok(client.c.delete(f"{door}/{memo}?permanent=true", headers=client.H))
        assert _q("SELECT count(*) FROM memos") == [(0,)]                       # precondition
        assert not any(NAME in (d or "") for (d,) in _q("SELECT details FROM audit_entries"))
        assert not _holds(client, pid)
        # What it was about, and what was changed, are still said.
        it = {"entity_type": about, "entity_id": subject}
        assert _shown(client, pid, "memo", "created") == [{**it, "changed": ["title"]}]
        assert _shown(client, pid, "memo", "updated") == [
            {**it, "changed": ["title", "content"]}, {**it, "is_archived": True}]

    def test_a_note_on_a_turn(self, client):
        pid = _project(client)
        cid = _import(client, pid, "P01")
        note = ok(client.c.post(f"/api/conversations/{cid}/notes", headers=client.H, json={
            "content": f"Ask {NAME}", "segment_id": _turns(cid)[1]}))["id"]
        door = f"/api/projects/{pid}/notes/{note}"
        ok(client.c.patch(door, json={"content": f"Ask {NAME} again"}, headers=client.H))
        ok(client.c.patch(door, json={"content": "Ask P01", "segment_id": 0}, headers=client.H))
        assert not any(NAME in (d or "") for (d,) in _q("SELECT details FROM audit_entries"))
        assert not _holds(client, pid)
        assert _shown(client, pid, "note", "updated") == [
            {"changed": ["content"]}, {"segment_id": 0, "changed": ["content"]}]


#: Each entry 1.9.0 wrote with a memo's or a note's words, and what is left of it.
OLD = [
    ("memo", "created", {"entity_type": "code", "entity_id": 3, "title": NAME},
     {"entity_type": "code", "entity_id": 3, "title": None}),
    ("memo", "updated", {"title": NAME, "content": NAME}, {"title": None, "content": None}),
    ("memo", "updated", {"content": NAME, "is_archived": False},
     {"content": None, "is_archived": False}),
    ("note", "updated", {"content": NAME, "segment_id": 4}, {"content": None, "segment_id": 4}),
]
#: What the repair must not touch.
KEPT = [
    ("memo", "created", {"entity_type": "code", "entity_id": 3, "title": None}),
    ("memo", "updated", {"entity_type": "code", "entity_id": 3, "changed": ["content"]}),
    ("note", "updated", {"dataset_value_id": 4}),
    ("note", "created", {"conversation_id": 1, "segment_id": 4}),
    # Read by a withdrawal: the reader leaves them out, and the log keeps them.
    ("segment", "segment_updated", {"old_text": NAME, "new_text": "x"}),
    ("conversation", "updated", {"name": NAME}),
]


def _seed_log(db) -> None:
    db.add(Project(id=1, name="p", user_id=1))
    db.flush()
    from app.models.conversation import Conversation
    db.add(Conversation(id=1, project_id=1, name="c"))
    db.flush()
    db.add(Segment(id=1, conversation_id=1, sequence_order=0, text="x", word_count=1))
    for entity_type, action, details, *_ in [*OLD, *KEPT]:
        log_action(db, action=action, entity_type=entity_type, entity_id=1, user_id=1,
                   project_id=1, details=details)
    # A damaged row must not stop the others: `json_type` raises on it.
    db.add(AuditEntry(action="updated", entity_type="memo", entity_id=1, project_id=1,
                      details="{oops"))
    db.commit()


class TestTheOnesAlreadyWritten:
    def test_the_next_start_clears_the_words_and_nothing_else(self, db_session):
        """Entered at the list the start and a restore both run (`app-lifespan.md`)."""
        db = db_session
        _seed_log(db)
        run_data_repairs(lambda: Session(bind=db.get_bind()))
        db.expire_all()
        rows = [d for (d,) in db.query(AuditEntry.details).order_by(AuditEntry.id)]
        assert rows.pop() == "{oops"
        assert [json.loads(d) for d in rows] == [
            *({**after, "redacted": WORDS_NOT_KEPT_MARK} for *_, after in OLD),
            *(details for *_, details in KEPT)]

    def test_a_settled_install_pays_one_read(self, db_session):
        db = db_session
        _seed_log(db)
        assert clear_logged_prose(db) == len(OLD)                 # precondition: it had work
        db.commit()
        ran: list[str] = []

        def spy(conn, cursor, statement, *args):
            ran.append(statement.split(None, 1)[0].upper())

        event.listen(db.get_bind(), "before_cursor_execute", spy)
        try:
            assert clear_logged_prose(db) == 0
            db.commit()
        finally:
            event.remove(db.get_bind(), "before_cursor_execute", spy)
        assert ran == ["SELECT"]

    def test_the_log_line_says_how_many_and_no_word(self, db_session, monkeypatch):
        from app.services import data_repairs
        said: list[str] = []
        monkeypatch.setattr(data_repairs.logger, "info", lambda msg, *a: said.append(msg % a))
        _seed_log(db_session)
        run_data_repairs(lambda: Session(bind=db_session.get_bind()))
        assert [s for s in said if "#2094" in s] == [
            f"Audit repair (#2094): cleared a memo's or a note's words from {len(OLD)} entries"]

    def test_the_repair_covers_what_the_released_version_wrote(self):
        assert {(e, a) for e, a, *_ in OLD} == set(LOGGED_PROSE)


# ── the next entry somebody adds ─────────────────────────────────────────────

#: The kinds of thing whose entry can hold a person's words, the researcher's prose, or the name
#: of a source. A kind written as a variable is one of these or a coding target.
KINDS = {"segment", "dataset_value", "excerpt", "note", "memo",
         "conversation", "document", "observation", "dataset"}

#: Every entry about one of them that carries details, and why a reader may see it:
#: `ids` — ids, counts, times and settings only · `reader` — `services/audit_trail.py` leaves its
#: words out · `wordless` — the writer does · `deleted` — decided: the title it had then.
CENSUS = {
    ("routers/coding_marks.py", "source.type", "'marked_fully_coded' if marked else 'unmarked_fully_coded'"): "ids",
    ("routers/code_variables.py", "dataset", "code_variables_set"): "ids",
    ("routers/conversations.py", "conversation", "imported"): "reader",
    ("routers/conversations.py", "conversation", "updated"): "reader",
    ("routers/conversations.py", "conversation", "deleted"): "deleted",
    ("routers/dataset.py", "dataset", "imported"): "reader",
    ("routers/dataset.py", "dataset", "dataset_created"): "reader",
    ("routers/dataset.py", "dataset", "deleted"): "deleted",
    ("routers/dataset.py", "dataset", "bulk_linked_participants"): "ids",
    ("routers/dataset.py", "dataset", "participants_linked_by_column"): "ids",
    # The added file's own name: nothing in the app changes it, so nothing was taken out of it.
    ("routers/dataset.py", "dataset", "dataset_append_imported"): "ids",
    ("routers/dataset.py", "dataset_value", "value_updated"): "reader",
    ("routers/recode.py", "dataset", "bulk_set_missing_values"): "ids",
    ("routers/documents.py", "document", "imported"): "reader",
    ("routers/documents.py", "document", "updated"): "reader",
    ("routers/documents.py", "document", "deleted"): "deleted",
    ("routers/documents.py", "note", "created"): "ids",
    ("routers/documents.py", "segment", "segment_updated"): "ids",            # lengths (D6)
    ("routers/excerpts.py", "excerpt", "created"): "ids",
    ("routers/excerpts.py", "excerpt", "deleted"): "ids",
    ("routers/media.py", "conversation", "media_offset_change"): "ids",
    ("routers/media.py", "owner_kind", "media_upload"): "reader",
    ("routers/media.py", "owner_kind", "media_delete"): "reader",
    ("routers/media.py", "target_kind", "media_copy"): "reader",
    ("routers/memos.py", "memo", "created"): "wordless",
    ("routers/memos.py", "memo", "updated"): "wordless",
    ("routers/notes.py", "note", "created"): "ids",
    ("routers/notes.py", "note", "updated"): "wordless",
    ("routers/observations.py", "media_storage.OBSERVATION", "segmentation_cut"): "ids",
    ("routers/observations.py", "note", "created"): "ids",
    ("routers/observations.py", "observation", "observation_create"): "reader",
    ("routers/observations.py", "observation", "observation_update"): "reader",
    ("routers/observations.py", "observation", "observation_delete"): "deleted",
    ("routers/observations.py", "observation", "segmentation_freeze"): "reader",
    ("routers/observations.py", "observation", "segmentation_unfreeze"): "reader",
    ("routers/observations.py", "segment", "clip_create"): "ids",
    ("routers/observations.py", "segment", "clip_delete"): "ids",
    ("routers/observations.py", "segment", "clip_update"): "reader",
    ("routers/segments.py", "segment", "segment_updated"): "reader",
    ("routers/text_coding.py", "note", "created"): "ids",
    ("routers/text_coding.py", "note", "updated"): "ids",
    **{("services/segment_operations.py", "segment", a): "ids" for a in (
        "clip_merge", "clip_split", "clip_unsplit", "merged", "split", "unmerged", "unsplit")},
}
#: What each owner variable of `routers/media.py` can be.
MEDIA_OWNERS = ("conversation", "observation")


def _calls():
    for path in app_files(floor=150, sentinels=("routers/memos.py",)):
        if path == APP_DIR / "services/audit.py":
            continue                                              # the writer itself
        for n in ast.walk(ast.parse(path.read_text())):
            if (isinstance(n, ast.Call)
                    and getattr(n.func, "id", getattr(n.func, "attr", None)) in ("log_action", "AuditEntry")):
                kw = {k.arg: k.value for k in n.keywords}
                yield path.relative_to(APP_DIR).as_posix(), kw


def _word(node) -> str:
    return node.value if isinstance(node, ast.Constant) else ast.unparse(node)


class TestTheNextOne:
    def test_every_entry_about_a_thing_that_can_hold_words_is_known(self):
        found, total = set(), 0
        for where, kw in _calls():
            total += 1
            kind, details = kw.get("entity_type"), kw.get("details")
            if kind is None or details is None:
                continue
            if not isinstance(kind, ast.Constant) or kind.value in KINDS:
                found.add((where, _word(kind), _word(kw["action"])))
        assert total > 150                                        # the walk saw the app
        assert found == set(CENSUS), (
            "An audit entry about a source, a passage, an answer, a memo or a note is new, or gone. "
            "Decide what a reader of the Audit Trail sheet is shown (#2093): ids only, or a rule in "
            "services/audit_trail.py. A memo's or a note's words are never logged. Then change CENSUS.")

    def test_the_reader_has_a_rule_for_exactly_the_ones_that_need_it(self):
        needs = set()
        for (_, kind, action), why in CENSUS.items():
            if why == "reader":
                needs |= {(k, action) for k in (MEDIA_OWNERS if kind.endswith("_kind") else (kind,))}
        assert needs == {*EDITED_WORDS, *NAMES_IN_USE, *NEVER_SHOWN}
