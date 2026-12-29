"""#2091 — the audit trail does not keep a person's name after an ID is typed over it.

#2052 took a replaced name out of every table and out of the project file. The audit trail kept
it, and the Excel export prints the trail. MEASURED on `b99bb186` (2026-12-22): the name stood in
a speaker's role change, in *created* for a person added by hand, and in *updated*, which logged
every field the request carried — the entry the issue had not named.

The developer's decision (2026-12-22, "Yes, go ahead with 2091 and clear the old names"): these
entries say which person by id and never by name, and the ones already written lose theirs at the
next start. *Deleted* keeps the name: it is what the person was called when they were deleted, not
a name an ID replaced, and nothing else says who it was.

`test_replaced_names_2052.py`'s search of every text column reads the trail too since this, so
that file, #2055's and #2057's are the wide guard. This one holds each door, the repair, and a
census: a new entry about a person or a speaker fails here until somebody decides what it says.
"""

from __future__ import annotations

import ast
import io
import json

import openpyxl
import pytest
from sqlalchemy import event
from sqlalchemy.orm import Session

from app.database import SessionLocal
from app.models.audit import AuditEntry
from app.models.project import Project
from app.services.audit import LOGGED_NAMES, NAMES_NOT_KEPT_MARK, clear_logged_names, log_action
from app.services.data_repairs import run_data_repairs
from tests.guard_support import APP_DIR, app_files
from tests.test_merge_brings_back import client, ok  # noqa: F401 — the fixture
from tests.test_replaced_names_2052 import NAME, _held_in_db, _import, _project, _q, _rename, _turns


def _trail(k, pid: int) -> str:
    """The *Audit Trail* sheet of the Full Export, as text."""
    r = k.c.get(f"/api/projects/{pid}/export/excel")
    assert r.status_code == 200, r.text[:300]
    sheet = openpyxl.load_workbook(io.BytesIO(r.content))["Audit Trail"]
    return "\n".join(str(v) for row in sheet.iter_rows(values_only=True) for v in row if v)


def _entries(entity_type: str, action: str) -> list:
    return [json.loads(d) if d else None for (d,) in _q(
        "SELECT details FROM audit_entries WHERE entity_type=:e AND action=:a ORDER BY id",
        e=entity_type, a=action)]


def _add_person(k, pid: int, identifier: str, **more) -> int:
    return ok(k.c.post(f"/api/projects/{pid}/participants", headers=k.H,
                       json={"identifier": identifier, **more}))["id"]


def _edit(k, pid: int, participant_id: int, **fields) -> None:
    ok(k.c.patch(f"/api/projects/{pid}/participants/{participant_id}", json=fields, headers=k.H))


class TestTheDoors:
    def test_a_speakers_role_changed_before_the_ID_was_typed(self, client):
        pid = _project(client)
        cid = _import(client, pid)
        turn = _turns(cid)[1]
        for role in (True, False):
            ok(client.c.patch(f"/api/conversations/{cid}/segments/{turn}/speaker",
                              json={"is_facilitator": role}, headers=client.H))
        _rename(client, pid, NAME, "P01")
        assert _held_in_db(NAME) == set()
        assert NAME not in _trail(client, pid)
        # What was done is still there, and the entry's own id says to whom.
        assert _entries("speaker", "speaker_role_updated") == [
            {"is_facilitator": True}, {"is_facilitator": False}]
        ((speaker_id,),) = _q("SELECT speaker_id FROM segments WHERE id=:i", i=turn)
        assert _q("SELECT DISTINCT entity_id FROM audit_entries WHERE entity_type='speaker'"
                  ) == [(speaker_id,)]

    def test_a_person_added_by_hand_and_given_an_ID_later(self, client):
        pid = _project(client)
        person = _add_person(client, pid, NAME, display_name=NAME, role="Teacher")
        assert _held_in_db(NAME) == {"participants.identifier", "participants.display_name"}
        _edit(client, pid, person, identifier="P01", display_name="P01")
        assert _held_in_db(NAME) == set()
        assert NAME not in _trail(client, pid)

    @pytest.mark.parametrize("field", ["identifier", "display_name", "demographics"])
    def test_a_name_typed_in_an_edit_and_then_replaced(self, client, field):
        """The one the issue missed: *updated* held the NEW value of every field sent."""
        pid = _project(client)
        person = _add_person(client, pid, "P01")
        _edit(client, pid, person, **{field: NAME})
        assert _held_in_db(NAME) == {f"participants.{field}"}
        _edit(client, pid, person, **{field: "P02"})
        assert _held_in_db(NAME) == set()
        assert NAME not in _trail(client, pid)
        assert _entries("participant", "updated") == [{"changed": [field]}] * 2

    def test_an_edit_says_which_fields_changed_and_the_role(self, client):
        """The page sends all three fields every time, so what was SENT says nothing."""
        pid = _project(client)
        person = _add_person(client, pid, "P01", display_name="P01", role="Teacher")
        _edit(client, pid, person, identifier="P01", display_name="Kim", role="Principal")
        _edit(client, pid, person, identifier="P01", display_name="Kim", role="Principal")
        assert _entries("participant", "updated") == [
            {"changed": ["display_name", "role"], "role": "Principal"}, {"changed": []}]

    def test_DECIDED_a_deleted_persons_entry_keeps_what_they_were_called(self, client):
        pid = _project(client)
        person = _add_person(client, pid, "P01")
        ok(client.c.delete(f"/api/projects/{pid}/participants/{person}", headers=client.H))
        assert _entries("participant", "deleted") == [{"identifier": "P01"}]


# ── the entries already written ──────────────────────────────────────────────

#: Each entry 1.9.0 wrote with a name, and what is left of it.
OLD = [
    ("speaker", "speaker_role_updated", {"speaker_name": NAME, "is_facilitator": True},
     {"speaker_name": None, "is_facilitator": True}),
    ("participant", "created", {"identifier": NAME, "reinstated_withdrawn_identifier": True},
     {"identifier": None, "reinstated_withdrawn_identifier": True}),
    ("participant", "updated",
     {"identifier": NAME, "display_name": NAME, "role": "Teacher", "combined_speakers_renamed": 2},
     {"identifier": None, "display_name": None, "role": "Teacher", "combined_speakers_renamed": 2}),
    ("participant", "updated", {"display_name": NAME}, {"display_name": None}),
]
#: What the repair must not touch, each for its own reason.
KEPT = [
    ("participant", "deleted", {"identifier": NAME}),             # decided: see the header
    ("participant", "withdrawn", {"identifier": NAME}),           # D9: the withdrawal's record
    ("participant", "updated", {"role": "Teacher"}),              # no name in it
    ("participant", "updated", {"display_name": None}),           # a display name cleared
    ("participant", "created", {"identifier": None, "redacted": "withdrawal"}),
    ("participant", "updated", {"changed": ["identifier"]}),      # this version's own
    ("code", "created", {"name": NAME, "identifier": NAME}),      # another kind of thing
]


def _seed(db) -> None:
    db.add(Project(id=1, name="p", user_id=1))    # the #1230 repair takes a gone project's entries
    db.flush()
    for entity_type, action, details, *_ in [*OLD, *KEPT]:
        log_action(db, action=action, entity_type=entity_type, entity_id=1, user_id=1,
                   project_id=1, details=details)
    # A damaged row must not stop the others: `json_type` raises on it.
    db.add(AuditEntry(action="updated", entity_type="participant", entity_id=1, details="{oops"))
    db.commit()


def _left(db) -> list[dict]:
    db.expire_all()
    rows = db.query(AuditEntry.details).order_by(AuditEntry.id).all()
    assert rows.pop() == ("{oops",)
    return [json.loads(d) for (d,) in rows]


class TestTheOnesAlreadyWritten:
    def test_the_next_start_clears_the_names_and_nothing_else(self, db_session):
        """Entered at the list the start and a restore both run (`app-lifespan.md`)."""
        db = db_session
        _seed(db)
        run_data_repairs(lambda: Session(bind=db.get_bind()))
        assert _left(db) == [
            *({**after, "redacted": NAMES_NOT_KEPT_MARK} for *_, after in OLD),
            *(details for *_, details in KEPT)]

    def test_a_settled_install_pays_one_read(self, db_session):
        db = db_session
        _seed(db)
        assert clear_logged_names(db) == len(OLD)                 # precondition: it had work
        db.commit()
        ran: list[str] = []

        def spy(conn, cursor, statement, *args):
            ran.append(statement.split(None, 1)[0].upper())

        event.listen(db.get_bind(), "before_cursor_execute", spy)
        try:
            assert clear_logged_names(db) == 0
            db.commit()
        finally:
            event.remove(db.get_bind(), "before_cursor_execute", spy)
        assert ran == ["SELECT"]

    def test_the_log_line_says_how_many_and_no_name(self, db_session, monkeypatch):
        from app.services import data_repairs
        said: list[str] = []
        monkeypatch.setattr(data_repairs.logger, "info", lambda msg, *a: said.append(msg % a))
        _seed(db_session)
        run_data_repairs(lambda: Session(bind=db_session.get_bind()))
        assert [s for s in said if "#2091" in s] == [
            f"Audit repair (#2091): cleared the names from {len(OLD)} entries"]

    def test_the_export_of_a_1_9_0_project_after_the_start(self, client):
        pid = _project(client)
        _import(client, pid, "P01")
        db = SessionLocal()
        try:
            for entity_type, action, details, _ in OLD:
                log_action(db, action=action, entity_type=entity_type, entity_id=1,
                           project_id=pid, details=details)
            db.commit()
        finally:
            db.close()
        assert _trail(client, pid).count(NAME) == 5               # the control
        run_data_repairs(SessionLocal)
        assert NAME not in _trail(client, pid)
        assert _held_in_db(NAME) == set()


# ── the next entry somebody adds ─────────────────────────────────────────────

#: Every `log_action` about a person or a speaker, and why it holds no name an ID can replace.
CENSUS = {
    ("routers/participants.py", "participant", "created"),        # a flag, or nothing
    ("routers/participants.py", "participant", "updated"),        # which fields, and the role
    ("routers/participants.py", "participant", "deleted"),        # decided: see the header
    ("routers/participants.py", "participant", "withdrawn"),      # D9
    ("routers/projects.py", "speaker", "created"),                # ids only (#2053)
    ("routers/segments.py", "speaker", "speaker_role_updated"),   # the role
}
#: The words the app calls a person's name by, as a key, an attribute or a variable.
NAME_WORDS = {"identifier", "display_name", "speaker_name", "participant_name",
              "participant_identifier"}


def _log_calls(source: str) -> list[ast.Call]:
    return [n for n in ast.walk(ast.parse(source)) if isinstance(n, ast.Call)
            and getattr(n.func, "id", getattr(n.func, "attr", None)) in ("log_action", "AuditEntry")]


def _keyword(call: ast.Call, name: str):
    return next((k.value for k in call.keywords if k.arg == name), None)


def _names_in(details: ast.AST | None) -> set[str]:
    """The name-holding words an entry's `details` expression mentions, however spelled."""
    if details is None:
        return set()
    found = {n.value for n in ast.walk(details) if isinstance(n, ast.Constant)
             and n.value in NAME_WORDS}
    for n in ast.walk(details):
        if isinstance(n, ast.Attribute):
            owner = ast.unparse(n.value)
            if n.attr in NAME_WORDS or (n.attr == "name" and "speaker" in owner):
                found.add(ast.unparse(n))
        elif isinstance(n, ast.Name) and n.id in NAME_WORDS:
            found.add(n.id)
    return found


class TestTheNextOne:
    def _calls(self):
        for path in app_files(floor=150, sentinels=("routers/participants.py",)):
            for call in _log_calls(path.read_text()):
                yield path.relative_to(APP_DIR).as_posix(), call

    def test_every_entry_about_a_person_or_a_speaker_is_known(self):
        found, total = set(), 0
        for where, call in self._calls():
            total += 1
            kind, action = _keyword(call, "entity_type"), _keyword(call, "action")
            if isinstance(kind, ast.Constant) and kind.value in ("participant", "speaker"):
                found.add((where, kind.value, ast.literal_eval(action)))
        assert total > 150                                        # the walk saw the app
        assert found == CENSUS, (
            "An audit entry about a person or a speaker is new, or gone. It must not hold a name: "
            "one typed over by an ID later would stay in the Excel Audit Trail (#2091). Write ids, "
            "then change CENSUS.")

    def test_no_entry_names_a_person(self):
        """Any kind of entry, not only the two above: the role change's was a turn's door."""
        holders = {(w, _keyword(c, "action").value) for w, c in self._calls()
                   if _names_in(_keyword(c, "details"))}
        assert holders == {("routers/participants.py", "deleted")}

    @pytest.mark.parametrize("details", [
        '{"speaker_name": segment.speaker.name}', '{"who": segment.speaker.name}',
        '{"who": p.display_name}', 'dict(identifier=x, a={"identifier": 1})',
        '{"x": participant_identifier}'])
    def test_FALSIFIER_the_scan_sees_each_spelling(self, details):
        (call,) = _log_calls(f"log_action(db, action='a', details={details})")
        assert _names_in(_keyword(call, "details"))

    def test_the_repair_covers_what_the_released_version_wrote(self):
        assert {(e, a) for e, a, *_ in OLD} == set(LOGGED_NAMES)
