"""#2057 — a joined speaker that no turn uses is deleted, whoever it was named after.

Joining Zelenka's and Sam's turns makes a speaker "Zelenka & Sam". Separating them leaves it,
linked to nobody. 1.9.0 renamed people and not these, so the left-over one can hold a name the
researcher replaced; nothing says whose it was, and neither a rename nor a withdrawal reached
it (measured 2026-12-21, and again here: `test_neither_door_reaches_it`).

The developer's decision (2026-12-22, "yes your recommendation on the '&' works"): delete every
speaker with an "&" in the name that is on no turn, hidden turns included, and is linked to no
participant. What else has that shape goes with it, and what has not stays:
`TestWhatGoesAndWhatStays` holds one speaker per line of that decision.

It runs when the app starts, after a restore (`run_data_repairs`, both) and at an import. Not
at the Unmerge itself: see `test_separating_the_turns_leaves_it_until_the_next_start`.
"""

from __future__ import annotations

import logging

import pytest
from sqlalchemy import event, text

from app.database import SessionLocal
from app.models.conversation import Conversation
from app.models.project import Project
from app.models.segment import Segment
from app.models.speaker import Speaker
from app.services import combined_speakers
from app.services.data_repairs import run_data_repairs
from tests.test_merge_brings_back import client, export, merge, ok  # noqa: F401 — the fixture
from tests.test_replaced_names_2052 import (
    NAME, _held_in_db, _held_in_file, _import, _join, _project, _q, _rename, _speaker_of,
    _speakers, _turns,
)
from tests.test_withdrawal_combined_speaker_2056 import _left_behind, _sql, _withdraw

LEFT = f"{NAME} & Sam"
PEOPLE = ["Interviewer", "P01", "Sam"]


def _unmerge(k, cid: int, joined: int) -> None:
    ok(k.c.post(f"/api/conversations/{cid}/segments/{joined}/unmerge", headers=k.H))


def _left_by_1_9_0(k) -> tuple[int, int]:
    """Joined, separated, and Zelenka then given an ID by a version that renamed only her."""
    pid = _project(k)
    cid = _import(k, pid)
    t = _turns(cid)
    _unmerge(k, cid, _join(k, cid, t[1], t[2]))
    _rename(k, pid, NAME, "P01")
    _left_behind(pid, "P01 & Sam", LEFT)
    assert _speakers(pid) == sorted([*PEOPLE, LEFT])
    return pid, cid


def _import_as_new(k, blob: bytes) -> int:
    return ok(k.c.post("/api/projects/import-project", headers=k.H, data={"import_mode": "new"},
                       files={"file": ("p.mmproject", blob, "application/zip")}))["project_id"]


class TestTheNameIsGone:
    def test_neither_door_reaches_it(self, client):
        """Why it is deleted rather than corrected: the measured state."""
        pid, _ = _left_by_1_9_0(client)
        _rename(client, pid, "P01", "P02")
        assert LEFT in _speakers(pid)
        _withdraw(client, pid, "P02")
        assert LEFT in _speakers(pid)
        assert _held_in_file(export(client, pid), NAME) == {"project.json"}

    def test_the_next_start_removes_it(self, client, caplog):
        pid, _ = _left_by_1_9_0(client)
        with caplog.at_level(logging.INFO, logger="app.services.data_repairs"):
            run_data_repairs(SessionLocal)
        assert _speakers(pid) == PEOPLE
        assert _held_in_db(NAME) == set()
        assert _held_in_file(export(client, pid), NAME) == set()
        said = [r.getMessage() for r in caplog.records if "#2057" in r.getMessage()]
        assert said == ["Speaker repair (#2057): removed 1 unused joined speaker(s)"]

    def test_a_file_that_carries_it_does_not_bring_it_in(self, client):
        pid, _ = _left_by_1_9_0(client)
        blob = export(client, pid)
        assert _held_in_file(blob, NAME) == {"project.json"}                 # precondition
        new = _import_as_new(client, blob)
        assert _speakers(new) == PEOPLE
        assert LEFT in _speakers(pid)  # an import cleans what it brought, and nothing else

    def test_a_merge_of_an_older_copy_does_not_bring_it_back(self, client):
        """No removal record is written, so the merge does insert it again."""
        pid, _ = _left_by_1_9_0(client)
        older = export(client, pid)
        run_data_repairs(SessionLocal)
        assert merge(client, older, pid, code_mapping={}).status_code == 200
        assert _speakers(pid) == PEOPLE

    def test_a_merge_leaves_the_targets_own_for_the_next_start(self, client):
        """`only`: the import's rows, never the ones the project already had (#714)."""
        pid, _ = _left_by_1_9_0(client)
        assert merge(client, export(client, pid), pid, code_mapping={}).status_code == 200
        assert LEFT in _speakers(pid)


class TestWhatGoesAndWhatStays:
    def _add(self, k, pid: int, name: str, *, facilitator: bool = False, linked: bool = False):
        if facilitator or linked:  # typed by the researcher: the import's rule for who they are
            ok(k.c.post(f"/api/projects/{pid}/speakers", headers=k.H,
                        json={"name": name, "is_facilitator": facilitator}))
        else:
            _sql("INSERT INTO speakers (project_id, name, is_facilitator, color_index, "
                 "created_at, uuid) VALUES (:p, :n, 0, 9, CURRENT_TIMESTAMP, :u)",
                 p=pid, n=name, u=f"s-{name}")
        assert _q("SELECT participant_id IS NOT NULL FROM speakers WHERE name=:n",
                  n=name) == [(int(linked),)]

    @pytest.mark.parametrize("name, how, stays", [
        ("Maria & Sam", {}, False),
        ("Maria, Sam, & Kai", {}, False),
        # The decision's cost, said to the developer: a pair of interviewers typed for a
        # transcript since deleted. An interviewer mark can be put on a joined speaker too.
        ("Dr Lee & Assistant", {"facilitator": True}, False),
        ("Ana & Luis", {"linked": True}, True),   # a couple imported as one participant
        ("Interviewer 2", {"facilitator": True}, True),
        ("Maria", {}, True),
        ("R&D lead", {}, True),                   # an "&" no join wrote: nothing to take apart
    ])
    def test_a_speaker_on_no_turn(self, client, name, how, stays):
        pid = _project(client)
        self._add(client, pid, name, **how)
        run_data_repairs(SessionLocal)
        assert _speakers(pid) == ([name] if stays else [])

    def test_a_joined_speaker_a_turn_wears(self, client):
        pid = _project(client)
        cid = _import(client, pid)
        t = _turns(cid)
        joined = _join(client, cid, t[1], t[2])
        run_data_repairs(SessionLocal)
        assert _speaker_of(joined) == LEFT

    def test_one_that_only_HIDDEN_turns_wear(self, client):
        """A join of a joined turn hides it. Its undo gives the turn back, so it needs its
        speaker: deleted, the turn would come back with nobody (`ON DELETE SET NULL`)."""
        pid = _project(client)
        cid = _import(client, pid, speakers=(NAME, "Sam", "Kai"))
        t = _turns(cid)
        inner = _join(client, cid, t[1], t[2])
        outer = _join(client, cid, inner, t[3])
        assert _q("SELECT count(*) FROM segments g JOIN speakers s ON s.id = g.speaker_id "
                  "WHERE s.name=:n AND g.merged_into_id IS NULL", n=LEFT) == [(0,)]
        run_data_repairs(SessionLocal)
        _unmerge(client, cid, outer)
        assert _speaker_of(inner) == LEFT

    def test_a_turn_not_written_yet(self, db_session):
        """Sessions run `autoflush=False`, so an import's own turns could be invisible to the
        question, and a speaker they wear deleted under them."""
        db = db_session
        db.add(Project(id=1, name="p", user_id=1))
        db.flush()
        conv, sp = Conversation(project_id=1, name="c"), Speaker(project_id=1, name=LEFT)
        db.add_all([conv, sp])
        db.flush()
        db.add(Segment(conversation_id=conv.id, speaker_id=sp.id, sequence_order=0, text="x"))
        assert combined_speakers.delete_unused_combined_speakers(db, 1) == []

    def test_a_transcript_deleted_since(self, client):
        """The people stay, as they always did (`backend-invariants-withdrawal.md` §5)."""
        pid = _project(client)
        cid = _import(client, pid)
        t = _turns(cid)
        _join(client, cid, t[1], t[2])
        ok(client.c.delete(f"/api/projects/{pid}/conversations/{cid}", headers=client.H))
        run_data_repairs(SessionLocal)
        assert _speakers(pid) == sorted(["Interviewer", NAME, "Sam"])


class TestWhenItRuns:
    def test_separating_the_turns_leaves_it_until_the_next_start(self, client):
        """`speakers` hands a deleted id to the next new speaker, and an open page keeps its
        list of speakers. Deleted at the Unmerge, "Zelenka & Sam" picked from that list would
        have given the turn to "Kai & Ola"."""
        pid = _project(client)
        cid = _import(client, pid, speakers=(NAME, "Sam", "Kai", "Ola"))
        t = _turns(cid)
        _unmerge(client, cid, _join(client, cid, t[1], t[2]))
        ((held,),) = _q("SELECT id FROM speakers WHERE name=:n", n=LEFT)
        _join(client, cid, t[3], t[4])
        assert _q("SELECT id FROM speakers WHERE name='Kai & Ola'") != [(held,)]
        ok(client.c.patch(f"/api/conversations/{cid}/segments/{t[0]}",
                          json={"speaker_id": held}, headers=client.H))
        assert _speaker_of(t[0]) == LEFT

    def test_a_failure_does_not_stop_the_start(self, client, monkeypatch, caplog):
        def broken(*a, **k):
            raise RuntimeError("no")
        monkeypatch.setattr(combined_speakers, "delete_unused_combined_speakers", broken)
        run_data_repairs(SessionLocal)
        assert "Speaker repair (#2057) failed; skipping" in caplog.text

    def test_a_settled_start_reads_once_and_never_the_turns(self, client):
        """Every start pays this. The turns are reached by their speaker index, one probe per
        candidate: a scan of them would grow with the transcripts."""
        pid = _project(client)
        _import(client, pid)
        db, seen = SessionLocal(), []

        def note(conn, cursor, statement, params, *_):
            seen.append((statement, params))
        event.listen(db.get_bind(), "before_cursor_execute", note)
        try:
            assert combined_speakers.delete_unused_combined_speakers(db) == []
        finally:
            event.remove(db.get_bind(), "before_cursor_execute", note)
        ((statement, params),) = seen
        plan = [r[3] for r in db.connection().exec_driver_sql(
            f"EXPLAIN QUERY PLAN {statement}", params)]
        db.close()
        turns = [step for step in plan if "segments" in step]
        assert turns and all("ix_segments_speaker_id" in step for step in turns), plan


def test_the_searches_can_see_it(client):
    """The falsifier: `_held_in_db` and `_speakers` do find a left-over one."""
    pid, _ = _left_by_1_9_0(client)
    assert _held_in_db(NAME) == {"speakers.name"}
    db = SessionLocal()
    assert db.execute(text("SELECT count(*) FROM segments g JOIN speakers s "
                           "ON s.id = g.speaker_id WHERE s.name=:n"), {"n": LEFT}).scalar() == 0
    db.close()
