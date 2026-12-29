"""#2053 — a speaker can be added by hand, from a turn's list of speakers.

A turn's speaker could be changed only to a speaker the project already had, so a first
project's transcript without names had nobody to choose. `POST /projects/{id}/speakers` adds
one, by the conversation import's own rule for who a speaker is.

The withdrawal arms are the ones that must not be quiet: the import SKIPS a remembered name and
says so in a warning, where nobody can be asked; here the researcher typed it, so they are
asked, and nothing is written until they answer.
"""

from __future__ import annotations

import json

import pytest

from app.services import tombstones
from tests.test_merge_brings_back import build_world, client, export, merge, ok  # noqa: F401
from tests.test_replaced_names_2052 import _held_in_file, _import, _join, _project, _q, _turns
from tests.test_withdrawal_names_1472 import _participants, _speaker_links, _withdraw


def _add(k, pid, name, **more):
    return k.c.post(f"/api/projects/{pid}/speakers", json={"name": name, **more}, headers=k.H)


def _counts(pid):
    return tuple(_q(f"SELECT COUNT(*) FROM {t} WHERE project_id=:p", p=pid)[0][0]
                 for t in ("speakers", "participants"))


@pytest.fixture
def world(client):  # noqa: F811
    """Interviewer (facilitator), Ana and Sam; three turns."""
    pid = _project(client)
    cid = _import(client, pid, speakers=("Ana", "Sam"))
    return client, pid, cid


class TestWhoTheSpeakerIs:
    def test_a_new_name_makes_the_speaker_and_the_participant(self, world):
        k, pid, cid = world
        body = ok(_add(k, pid, "  Noor "))
        assert body["name"] == "Noor" and body["is_facilitator"] is False
        assert body["participant_created"] is True and body["participant_id"]
        assert _speaker_links(pid)["Noor"] == "Noor"
        listed = ok(k.c.get(f"/api/projects/{pid}/speakers", headers=k.H))
        assert "Noor" in [s["name"] for s in listed]

    def test_a_turn_can_be_given_to_them(self, world):
        k, pid, cid = world
        turn = _turns(cid)[1]
        new = ok(_add(k, pid, "Noor"))["id"]
        seg = ok(k.c.patch(f"/api/conversations/{cid}/segments/{turn}",
                           json={"speaker_id": new}, headers=k.H))
        assert (seg["speaker_id"], seg["speaker_name"]) == (new, "Noor")

    def test_the_id_of_someone_already_in_the_project_links_to_them(self, world):
        """A person added on the Participants page was in no list of speakers."""
        k, pid, cid = world
        there = ok(k.c.post(f"/api/projects/{pid}/participants",
                            json={"identifier": "P07"}, headers=k.H))["id"]
        body = ok(_add(k, pid, "P07"))
        assert body["participant_id"] == there and body["participant_created"] is False
        assert _participants(pid).count("P07") == 1

    def test_a_facilitator_is_nobodys_participant(self, world):
        k, pid, cid = world
        before = _participants(pid)
        body = ok(_add(k, pid, "Dr Lee", is_facilitator=True))
        assert body["is_facilitator"] is True
        assert body["participant_id"] is None and body["participant_created"] is False
        assert _participants(pid) == before

    def test_each_new_speaker_gets_a_colour_of_its_own(self, world):
        k, pid, cid = world
        used = {i for (i,) in _q("SELECT color_index FROM speakers WHERE project_id=:p", p=pid)}
        first, second = ok(_add(k, pid, "Noor")), ok(_add(k, pid, "Kai"))
        assert first["color_index"] not in used
        assert second["color_index"] not in used | {first["color_index"]}


class TestWhatIsRefused:
    def test_a_name_already_in_the_list(self, world):
        k, pid, cid = world
        before = _counts(pid)
        r = _add(k, pid, " Ana ")
        assert r.status_code == 409
        assert "already a speaker" in r.json()["detail"]
        assert _counts(pid) == before

    def test_the_same_name_in_ANOTHER_project_is_no_obstacle(self, world):
        k, pid, cid = world
        other = _project(k)
        assert _add(k, other, "Ana").status_code == 200

    @pytest.mark.parametrize("name", ["", "   ", "x" * 101])
    def test_a_name_that_could_not_be_an_id(self, world, name):
        k, pid, cid = world
        assert _add(k, pid, name).status_code == 422

    def test_another_projects_speaker_is_not_reachable_through_a_missing_project(self, world):
        k, pid, cid = world
        assert _add(k, 999_999, "Noor").status_code == 404


class TestSomeoneWhoWithdrew:
    """`removal-tombstones.md` §3: a typed name takes D12's question, never a silent skip."""

    @pytest.fixture
    def gone(self, client):  # noqa: F811
        ids = build_world(client)
        pid = ids["pid"]
        _withdraw(client, pid, ids["P"]["M01"])  # ID M01, known as "Maria"
        return client, pid

    @pytest.mark.parametrize("typed, folded", [("M01", False), ("Maria", False), ("MARIA", True)])
    def test_the_researcher_is_asked_and_nothing_is_written(self, gone, typed, folded):
        k, pid = gone
        before = _counts(pid)
        r = _add(k, pid, typed)
        assert r.status_code == 409
        detail = r.json()["detail"]
        assert detail["error"] == tombstones.WITHDRAWN_IDENTIFIER_ERROR
        assert ("different capitals or spacing" in detail["message"]) is folded
        assert "M01" not in detail["message"] and "Maria" not in detail["message"]
        assert _counts(pid) == before

    def test_confirmed_it_is_someone_new_and_later_merges_know_it(self, gone):
        """Without D12's marker the ID's hash would skip this person at every merge and refuse
        every copy of the project."""
        k, pid = gone
        body = ok(_add(k, pid, "M01", confirm_withdrawn=True))
        assert body["participant_created"] is True
        assert _speaker_links(pid)["M01"] == "M01"
        assert _q("SELECT COUNT(*) FROM removal_tombstones "
                  "WHERE entity_type='participant_reinstated'")[0][0] == 1
        copy = k.c.post(f"/api/projects/{pid}/duplicate", headers=k.H)
        assert copy.status_code == 200, copy.text

    def test_confirmed_under_one_of_her_names_needs_no_marker(self, gone):
        k, pid = gone
        assert ok(_add(k, pid, "Maria", confirm_withdrawn=True))["participant_created"] is True
        assert _q("SELECT COUNT(*) FROM removal_tombstones "
                  "WHERE entity_type='participant_reinstated'")[0][0] == 0

    def test_a_facilitator_is_not_asked_about(self, gone):
        """The import asks nothing of one either: a facilitator is nobody's participant."""
        k, pid = gone
        assert _add(k, pid, "Maria", is_facilitator=True).status_code == 200


class TestWhatFollows:
    def test_a_withdrawal_reaches_the_turn_given_to_them(self, world):
        k, pid, cid = world
        turn = _turns(cid)[1]
        body = ok(_add(k, pid, "Noor"))
        ok(k.c.patch(f"/api/conversations/{cid}/segments/{turn}",
                     json={"speaker_id": body["id"]}, headers=k.H))
        ((words,),) = _q("SELECT text FROM segments WHERE id=:s", s=turn)
        assert words
        _withdraw(k, pid, body["participant_id"])
        ((after,),) = _q("SELECT text FROM segments WHERE id=:s", s=turn)
        assert after != words
        assert _held_in_file(export(k, pid), "Noor") == set()

    def test_the_audit_entry_holds_no_name(self, world):
        """It would outlive an ID typed over the name later (#2052)."""
        k, pid, cid = world
        body = ok(_add(k, pid, "Noor"))
        ((details,),) = _q("SELECT details FROM audit_entries WHERE entity_type='speaker' "
                           "AND action='created' AND entity_id=:i", i=body["id"])
        held = json.loads(details) if isinstance(details, str) else details
        assert held == {"participant_id": body["participant_id"], "participant_created": True}

    def test_the_participant_table_is_out_of_date_only_when_someone_was_added(self, world):
        k, pid, cid = world
        ok(k.c.post(f"/api/projects/{pid}/datasets/participants", headers=k.H))

        def stale():
            return bool(_q("SELECT managed_stale FROM datasets WHERE project_id=:p", p=pid)[0][0])

        ok(_add(k, pid, "Dr Lee", is_facilitator=True))
        assert stale() is False
        ok(_add(k, pid, "Noor"))
        assert stale() is True
