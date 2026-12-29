"""#2056 — a withdrawal renames the speaker of a joined turn only when it is THEIR speaker.

A joined turn ("Maria & Sam") wears a speaker of its own, and a withdrawal recomposes that
speaker's name from what was joined. But a turn's speaker can be set by hand afterwards, so
what was joined and who the turn now says spoke are two questions. The step answered only
the first, and renamed whatever row the turn wore. MEASURED on 1.9.0's code (2026-12-21):

- set to someone else's combined speaker ("Kai & Ola", as filed): every turn Kai and Ola
  joined read "Withdrawn participant 1 & Sam";
- set to ONE person (wider than filed, and the ordinary correction): that person's own
  speaker was renamed, so every turn of theirs in the project read so.

⚠️ The other direction is worse, so both are held here: a name an earlier version left on a
joined turn is still the withdrawn person's, and must go.
"""

from __future__ import annotations

import pytest
from sqlalchemy import text

from app.database import SessionLocal
from app.services.withdrawal_redaction import BLANKED_SEGMENT_TEXT
from tests.test_merge_brings_back import client, export, ok  # noqa: F401 — the fixture
from tests.test_replaced_names_2052 import (
    NAME, _held_in_db, _held_in_file, _import, _join, _project, _q, _rename, _speaker_of,
    _speakers, _turns,
)

GONE = "Withdrawn participant 1"


def _withdraw(k, pid: int, identifier: str) -> dict:
    ((participant_id,),) = _q(
        "SELECT id FROM participants WHERE project_id=:p AND identifier=:i", p=pid, i=identifier)
    return ok(k.c.post(f"/api/projects/{pid}/participants/{participant_id}/withdraw",
                       headers=k.H))


def _set_speaker(k, cid: int, segment_id: int, name: str) -> None:
    ((speaker_id,),) = _q("SELECT s.id FROM speakers s JOIN conversations c "
                          "ON c.project_id = s.project_id WHERE c.id=:c AND s.name=:n",
                          c=cid, n=name)
    ok(k.c.patch(f"/api/conversations/{cid}/segments/{segment_id}",
                 json={"speaker_id": speaker_id}, headers=k.H))


def _text(segment_id: int) -> str:
    return _q("SELECT text FROM segments WHERE id=:s", s=segment_id)[0][0]


def _sql(statement: str, **params) -> None:
    """One row, written past the app's own doors: a state only an older version makes."""
    db = SessionLocal()
    moved = db.execute(text(statement), params).rowcount
    db.commit(); db.close()
    assert moved == 1, (statement, params)


def _left_behind(pid: int, now: str, before: str) -> None:
    """A combined speaker as 1.9.0 left it: its people renamed, its own name not."""
    _sql("UPDATE speakers SET name=:b WHERE project_id=:p AND name=:n", b=before, p=pid, n=now)


class TestASpeakerSetByHandIsNotRenamed:
    def test_someone_elses_combined_speaker(self, client):
        """As filed. Both turns say Kai & Ola; only one of them joined her words."""
        pid = _project(client)
        cid = _import(client, pid, speakers=(NAME, "Sam", "Kai", "Ola"))
        t = _turns(cid)
        hers, theirs = _join(client, cid, t[1], t[2]), _join(client, cid, t[3], t[4])
        _set_speaker(client, cid, hers, "Kai & Ola")
        out = _withdraw(client, pid, NAME)
        assert (_speaker_of(hers), _speaker_of(theirs)) == ("Kai & Ola", "Kai & Ola")
        assert _text(hers) == BLANKED_SEGMENT_TEXT
        assert _text(theirs) != BLANKED_SEGMENT_TEXT
        assert out["combined_speakers_renamed"] == 1     # "Zelenka & Sam", which nothing wears
        assert _held_in_db(NAME) == set(), _speakers(pid)

    def test_someone_elses_combined_speaker_whose_own_turn_was_separated_again(self, client):
        """Now no history composes to "Kai & Ola", and what was joined here is Zelenka and
        Sam. Both parts name people whose words were not joined here, so it was set by hand."""
        pid = _project(client)
        cid = _import(client, pid, speakers=(NAME, "Sam", "Kai", "Ola"))
        t = _turns(cid)
        made = _join(client, cid, t[3], t[4])
        ok(client.c.post(f"/api/conversations/{cid}/segments/{made}/unmerge", headers=client.H))
        hers = _join(client, cid, t[1], t[2])
        _set_speaker(client, cid, hers, "Kai & Ola")
        _withdraw(client, pid, NAME)
        assert _speaker_of(hers) == "Kai & Ola"
        assert _held_in_db(NAME) == set(), _speakers(pid)

    @pytest.mark.parametrize("who", ["Sam", "Kai", "Interviewer"])
    def test_one_person(self, client, who):
        """The ordinary correction: the turn was really one person's. Sam is half of what was
        joined, Kai is neither half, and the interviewer has no participant."""
        pid = _project(client)
        cid = _import(client, pid, speakers=(NAME, "Sam", "Kai", "Sam", "Kai"))
        t = _turns(cid)
        hers = _join(client, cid, t[1], t[2])
        _set_speaker(client, cid, hers, who)
        before = {s: _speaker_of(s) for s in _turns(cid)}
        _withdraw(client, pid, NAME)
        assert {s: _speaker_of(s) for s in _turns(cid)} == before
        assert _text(hers) == BLANKED_SEGMENT_TEXT
        assert _held_in_db(NAME) == set(), _speakers(pid)


class TestTheirNameStillGoes:
    def test_a_joined_turn_nobody_touched(self, client):
        pid = _project(client)
        cid = _import(client, pid, speakers=(NAME, "Sam", "Kai"))
        t = _turns(cid)
        outer = _join(client, cid, _join(client, cid, t[1], t[2]), t[3])
        _withdraw(client, pid, NAME)
        assert _speaker_of(outer) == f"{GONE} & Sam & Kai"
        assert _held_in_db(NAME) == set(), _speakers(pid)
        assert _held_in_file(export(client, pid), NAME) == set()

    @pytest.mark.parametrize("sam_too", [False, True])
    def test_a_name_an_earlier_version_left_behind(self, client, sam_too):
        """1.9.0 renamed the people and not the joined turn. With BOTH of them renamed since,
        nothing in the row's name matches anyone, and only the history says whose it is."""
        pid = _project(client)
        cid = _import(client, pid)
        t = _turns(cid)
        joined = _join(client, cid, t[1], t[2])
        _rename(client, pid, NAME, "P01")
        if sam_too:
            _rename(client, pid, "Sam", "P02")
        sam = "P02" if sam_too else "Sam"
        _left_behind(pid, f"P01 & {sam}", f"{NAME} & Sam")
        _withdraw(client, pid, "P01")
        assert _speaker_of(joined) == f"{GONE} & {sam}"
        assert _held_in_db(NAME) == set(), _speakers(pid)


    def test_a_joined_speaker_linked_to_the_other_person(self, client):
        """The Participants page can link "Zelenka & Sam" to Sam. It still names both."""
        pid = _project(client)
        cid = _import(client, pid)
        t = _turns(cid)
        joined = _join(client, cid, t[1], t[2])
        _sql("UPDATE speakers SET participant_id = (SELECT id FROM participants "
             "WHERE project_id=:p AND identifier='Sam') WHERE project_id=:p AND name=:n",
             p=pid, n=f"{NAME} & Sam")
        _withdraw(client, pid, NAME)
        assert _speaker_of(joined) == f"{GONE} & Sam"
        assert _held_in_db(NAME) == set(), _speakers(pid)


class TestWhenNothingSaysWhoseNameItIs:
    """Their own blanked turn is given to their renamed speaker; the row they shared is
    never renamed, because other people's turns can wear it."""

    def test_an_old_name_that_is_now_partly_someone_elses(self, client):
        """Left behind by 1.9.0, and a new Sam has joined the project since."""
        pid = _project(client)
        cid = _import(client, pid)
        t = _turns(cid)
        joined = _join(client, cid, t[1], t[2])
        _rename(client, pid, NAME, "P01")
        _rename(client, pid, "Sam", "P02")
        _left_behind(pid, "P01 & P02", f"{NAME} & Sam")
        other = _import(client, pid, name="Interview two", speakers=("Sam",))
        _withdraw(client, pid, "P01")
        assert _speaker_of(joined) == GONE
        assert _speaker_of(_turns(other)[1]) == "Sam"
        assert _held_in_db(NAME) == set(), _speakers(pid)
        assert _held_in_file(export(client, pid), NAME) == set()

    @pytest.mark.parametrize("linked", [False, True])
    def test_an_old_name_somebody_new_has_beside_a_person_who_kept_theirs(self, client, linked):
        """Both halves are names people have now, and Sam's words WERE joined here, so nobody
        set it by hand. The row stays when it is linked to a person: it is their speaker."""
        pid = _project(client)
        cid = _import(client, pid)
        t = _turns(cid)
        joined = _join(client, cid, t[1], t[2])
        _rename(client, pid, NAME, "P01")
        _left_behind(pid, "P01 & Sam", f"{NAME} & Sam")
        if linked:
            _sql("UPDATE speakers SET participant_id = (SELECT id FROM participants "
                 "WHERE project_id=:p AND identifier='Sam') WHERE project_id=:p AND name=:n",
                 p=pid, n=f"{NAME} & Sam")
        other = _import(client, pid, name="Interview two", speakers=(NAME,))
        _withdraw(client, pid, "P01")
        assert (_speaker_of(joined), _speaker_of(_turns(other)[1])) == (GONE, NAME)
        assert (f"{NAME} & Sam" in _speakers(pid)) == linked

    def test_a_joined_turn_that_was_joined_again(self, client):
        """The outer turn's name is made of the inner one's, which is no longer worn."""
        pid = _project(client)
        cid = _import(client, pid, speakers=(NAME, "Sam", "Kai"))
        t = _turns(cid)
        inner = _join(client, cid, t[1], t[2])
        outer = _join(client, cid, inner, t[3])
        _rename(client, pid, NAME, "P01")
        _rename(client, pid, "Sam", "P02")
        _left_behind(pid, "P01 & P02", f"{NAME} & Sam")
        _left_behind(pid, "P01 & P02 & Kai", f"{NAME} & Sam & Kai")
        _import(client, pid, name="Interview two", speakers=("Sam",))
        _withdraw(client, pid, "P01")
        assert _speaker_of(outer) == f"{GONE} & Kai"
        assert _held_in_db(NAME) == set(), _speakers(pid)

    def test_a_speaker_the_researcher_named_for_two_people(self, client):
        """"Dr Lee & Assistant" spoke turns that were never joined. One joined turn is set to
        them by hand: neither a rename nor a withdrawal may take their name."""
        pid = _project(client)
        cid = _import(client, pid)
        t = _turns(cid)
        _sql("UPDATE speakers SET name='Dr Lee & Assistant' "
             "WHERE project_id=:p AND name='Interviewer'", p=pid)
        hers = _join(client, cid, t[1], t[2])
        _set_speaker(client, cid, hers, "Dr Lee & Assistant")
        _rename(client, pid, NAME, "P01")
        assert (_speaker_of(t[0]), _speaker_of(hers)) == ("Dr Lee & Assistant",) * 2
        _withdraw(client, pid, "P01")
        assert (_speaker_of(t[0]), _speaker_of(hers)) == ("Dr Lee & Assistant", GONE)


class TestANameThatIsHalfTheirs:
    """Set by hand to "Zelenka & Kai", though what was joined was Zelenka and Sam. The turn
    that made that name was separated again, so no history composes to it."""

    @pytest.mark.parametrize("act, expected", [
        (lambda k, pid: _rename(k, pid, NAME, "P01"), "P01 & Kai"),
        (lambda k, pid: _withdraw(k, pid, NAME), f"{GONE} & Kai"),
    ], ids=["rename", "withdrawal"])
    def test_the_other_half_is_kept_as_set(self, client, act, expected):
        pid = _project(client)
        cid = _import(client, pid, speakers=(NAME, "Sam", NAME, "Kai"))
        t = _turns(cid)
        made = _join(client, cid, t[3], t[4])
        ok(client.c.post(f"/api/conversations/{cid}/segments/{made}/unmerge", headers=client.H))
        hers = _join(client, cid, t[1], t[2])
        _set_speaker(client, cid, hers, f"{NAME} & Kai")
        act(client, pid)
        assert _speaker_of(hers) == expected
        assert _held_in_db(NAME) == set(), _speakers(pid)


class TestTheNextRenameCorrectsAnOldName:
    def test_when_both_people_were_renamed(self, client):
        """The upgrade note says changing the person's name again corrects the joined turn."""
        pid = _project(client)
        cid = _import(client, pid)
        t = _turns(cid)
        joined = _join(client, cid, t[1], t[2])
        _rename(client, pid, NAME, "P01")
        _rename(client, pid, "Sam", "P02")
        _left_behind(pid, "P01 & P02", f"{NAME} & Sam")
        _rename(client, pid, "P01", "P11")
        assert _speaker_of(joined) == "P11 & P02"
        assert _held_in_db(NAME) == set(), _speakers(pid)
