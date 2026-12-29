"""Row 63, D422 — a project's speakers say which participant each one is.

A turn's right-click opens the page of the person speaking (*About <name>*). The list of speakers
is where the page learns who that is, so it has to say it for everybody who has somebody, and stop
saying it the moment they have nobody: a link to a person who is gone is worse than none.
"""

from __future__ import annotations

import pytest
from sqlalchemy import event

from app.database import engine
from tests.test_merge_brings_back import client, ok  # noqa: F401
from tests.test_replaced_names_2052 import _import, _join, _project, _rename, _turns
from tests.test_withdrawal_names_1472 import _withdraw


def _speakers(k, pid) -> dict[str, dict]:
    return {s["name"]: s for s in ok(k.c.get(f"/api/projects/{pid}/speakers", headers=k.H))}


@pytest.fixture
def world(client):  # noqa: F811
    """Interviewer (facilitator), Ana and Sam; three turns."""
    pid = _project(client)
    cid = _import(client, pid, speakers=("Ana", "Sam"))
    return client, pid, cid


def test_each_speaker_names_the_participant_they_are(world):
    k, pid, _cid = world
    people = {p["identifier"]: p["id"] for p in ok(
        k.c.get(f"/api/projects/{pid}/participants", headers=k.H))["participants"]}
    listed = _speakers(k, pid)
    assert {n: s["participant"] for n, s in listed.items()} == {
        "Interviewer": None,  # a facilitator is nobody's participant
        "Ana": {"id": people["Ana"], "identifier": "Ana", "display_name": "Ana"},
        "Sam": {"id": people["Sam"], "identifier": "Sam", "display_name": "Sam"},
    }


def test_a_joined_turns_speaker_is_nobody(world):
    k, pid, cid = world
    _join(k, cid, *_turns(cid)[1:3])
    joined = [s for n, s in _speakers(k, pid).items() if n not in ("Interviewer", "Ana", "Sam")]
    assert [s["participant"] for s in joined] == [None]


def test_an_id_typed_over_the_name_is_the_name_given(world):
    k, pid, _cid = world
    _rename(k, pid, "Ana", "P01")
    assert "Ana" not in str(_speakers(k, pid))
    assert _speakers(k, pid)["P01"]["participant"]["identifier"] == "P01"


@pytest.mark.parametrize("act", ["delete", "withdraw"])
def test_somebody_gone_is_nobody(world, act):
    k, pid, _cid = world
    ana = _speakers(k, pid)["Ana"]["participant"]["id"]
    if act == "withdraw":
        _withdraw(k, pid, ana)
    else:
        ok(k.c.delete(f"/api/projects/{pid}/participants/{ana}", headers=k.H))
    named = [s["participant"]["identifier"] for s in _speakers(k, pid).values() if s["participant"]]
    assert named == ["Sam"]


def test_the_other_two_speaker_routes_say_it_too(world):
    """A colour change and *New speaker…* answer with the same speaker the list holds."""
    k, pid, _cid = world
    ana = _speakers(k, pid)["Ana"]
    recoloured = ok(k.c.patch(f"/api/projects/{pid}/speakers/{ana['id']}",
                              json={"color": "#3b82f6"}, headers=k.H))
    assert recoloured == {**ana, "color": "#3b82f6"}
    noor = ok(k.c.post(f"/api/projects/{pid}/speakers", json={"name": "Noor"}, headers=k.H))
    assert noor["participant"]["id"] == noor["participant_id"]
    assert _speakers(k, pid)["Noor"]["participant"] == noor["participant"]


def test_the_people_are_read_with_the_list_not_one_by_one(world):
    k, pid, cid = world

    def statements() -> int:
        seen: list[str] = []

        def count(_c, _cur, sql, *_rest):
            seen.append(sql)

        event.listen(engine, "before_cursor_execute", count)
        try:
            _speakers(k, pid)
        finally:
            event.remove(engine, "before_cursor_execute", count)
        return len(seen)

    few = statements()
    for i in range(6):
        ok(k.c.post(f"/api/projects/{pid}/speakers", json={"name": f"P{i:02d}"}, headers=k.H))
    assert statements() == few
