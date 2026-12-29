"""#2106 — coding a survey answer is in the audit trail, as coding a turn is.

Through 1.9.0 the four text-coding acts wrote no entry, so a project coded in *Text Coding* read as one
nobody had coded. Each door is driven through its request, and both readers are asked: the entry, and the
audit-trail page's line. Rules: the internal design notes.

The fixture holds the cases that disagree: an answer coded BEFORE the bulk act (what an entry says was
applied is not what was asked for), two variables and two datasets (where the act has one place, one
dataset, or none), and a colleague's coding of the same answers (a removal is one person's).
"""

from __future__ import annotations

import json
from types import SimpleNamespace

import pytest

from app.database import SessionLocal
from app.models.audit import AuditEntry
from app.models.code_application import CodeApplication
from app.models.user import User
from tests.test_merge_brings_back import client, ok  # noqa: F401 — the fixture

ANSWERS = ("Too many forms", "Nobody listens", "The pay")


@pytest.fixture
def survey(client):  # noqa: F811
    k, c, H = client, client.c, client.H
    pid = ok(c.post("/api/projects", json={"name": "P"}, headers=H))["id"]
    base = f"/api/projects/{pid}"

    def dataset(name, *questions):
        rows = "\n".join([",".join(questions)] + [",".join([a] * len(questions)) for a in ANSWERS])
        config = {"name": name, "column_configs": [
            {"column_index": i, "column_type": "open_text", "column_text": q} for i, q in enumerate(questions)]}
        did = ok(c.post(f"{base}/datasets/import", headers=H, data={"import_config": json.dumps(config)},
                        files={"file": ("d.csv", rows.encode(), "text/csv")}))["dataset_id"]
        with SessionLocal() as db:
            from app.models.dataset import DatasetColumn, DatasetValue
            cols = [i for (i,) in db.query(DatasetColumn.id).filter_by(dataset_id=did).order_by(DatasetColumn.id)]
            return [(col, [v for (v,) in db.query(DatasetValue.id).filter_by(column_id=col).order_by(
                DatasetValue.id)]) for col in cols]

    def code(name, **kw):
        return ok(c.post(f"{base}/codes", json={"name": name, **kw}, headers=H))["id"]

    (leave, stay), (other,) = dataset("Exit survey", "Why leave", "Why stay"), dataset("Pulse", "Comment")
    s = SimpleNamespace(k=k, pid=pid, base=base, leave=leave, stay=stay, other=other, code=code, H=H, c=c)
    s.burnout = code("Burnout")

    def entries(since=0):
        with SessionLocal() as db:
            return [(e.id, e.action, e.entity_id, json.loads(e.details)) for e in
                    db.query(AuditEntry).filter(AuditEntry.project_id == pid, AuditEntry.id > since,
                                                AuditEntry.entity_type == "code_application").order_by(AuditEntry.id)]

    def last():
        return max((e[0] for e in entries()), default=0)

    s.entries, s.last = entries, last
    s.apply = lambda v, code_id=None, **kw: ok(c.post(f"{base}/text-coding/code", headers=H, json={
        "dataset_value_id": v, "code_id": code_id or s.burnout, **kw}))
    s.remove = lambda v: c.delete(f"{base}/text-coding/code", headers=H, params={
        "dataset_value_id": v, "code_id": s.burnout})
    s.bulk = lambda path, vs, code_id=None: ok(c.post(f"{base}/text-coding/{path}", headers=H, json={
        "dataset_value_ids": vs, "code_id": code_id or s.burnout}))
    s.line = lambda: ok(c.get(f"{base}/audit-trail", params={"lines": 1, "kind": "coding", "fold": False}))["lines"][0]
    return s


def _names(line):
    return {role: thing["name"] for role, thing in line["things"].items()}


class TestOneAnswer:
    def test_applied_and_removed(self, survey):
        s = survey
        column, (first, *_) = s.leave
        s.apply(first)
        ((_, action, entity_id, details),) = s.entries()
        with SessionLocal() as db:
            assert db.get(CodeApplication, entity_id).dataset_value_id == first
        assert (action, details) == ("code_applied", {
            "dataset_value_id": first, "column_id": column, "code_id": s.burnout})
        assert _names(s.line()) == {"code": "Burnout", "column": "Why leave", "dataset": "Exit survey"}
        assert s.line()["codings"] == 1

        mark = s.last()
        ok(s.remove(first))
        ((_, action, _, details),) = s.entries(mark)
        assert (action, details["dataset_value_id"], details["column_id"]) == ("code_removed", first, column)

    def test_nothing_done_writes_nothing(self, survey):
        s = survey
        first = s.leave[1][0]
        s.apply(first)
        mark = s.last()
        s.apply(first)                                              # held already
        assert s.remove(s.leave[1][1]).status_code == 404           # never held
        assert s.entries(mark) == []

    def test_a_rating_says_which_variable(self, survey):
        s = survey
        scaled = s.code("Trust")
        ok(s.c.put(f"{s.base}/codes/{scaled}/magnitude-scale", headers=s.H,
                   json={"scale": {"min": -1, "max": 1, "step": 1}}))
        s.apply(s.leave[1][0], scaled)
        ok(s.c.patch(f"{s.base}/text-coding/code/magnitude", headers=s.H, json={
            "dataset_value_id": s.leave[1][0], "code_id": scaled, "magnitude": 0}))
        line = s.line()
        assert line["action"] == "code_magnitude_set" and line["details"]["magnitude"] == 0
        assert _names(line) == {"code": "Trust", "column": "Why leave", "dataset": "Exit survey"}


class TestManyAnswers:
    def test_one_entry_counts_what_it_changed(self, survey):
        """One of the three held the code before, so two were coded; the client is told three."""
        s = survey
        column, values = s.leave
        s.apply(values[1])
        mark = s.last()
        assert s.bulk("bulk-code", values)["success_count"] == 3
        ((_, action, _, details),) = s.entries(mark)
        assert (action, details) == ("code_applied", {
            "code_id": s.burnout, "dataset_value_ids": [values[0], values[2]], "bulk": True, "column_id": column})
        assert s.line()["codings"] == 2 and s.line()["details"]["dataset_value_count"] == 2

        mark = s.last()
        s.bulk("bulk-code", values)                                 # all held: nothing to say
        assert s.entries(mark) == []

    def test_a_removal_is_ones_own_and_counts_what_went(self, survey):
        s = survey
        column, values = s.leave
        s.bulk("bulk-code", values[:2])
        with SessionLocal() as db:
            sam = User(username="Sam", password_hash="x")
            db.add(sam)
            db.flush()
            db.add(CodeApplication(dataset_value_id=values[2], code_id=s.burnout, user_id=sam.id))
            db.commit()
        mark = s.last()
        assert s.bulk("bulk-remove-code", values)["deleted_count"] == 2
        ((_, action, _, details),) = s.entries(mark)
        assert (action, sorted(details["dataset_value_ids"]), details["column_id"]) == (
            "code_removed", sorted(values[:2]), column)

        mark = s.last()
        s.bulk("bulk-remove-code", values)
        assert s.entries(mark) == []

    @pytest.mark.parametrize("where, expected", [
        (("leave", "stay"), {"code": "Burnout", "dataset": "Exit survey"}),
        (("leave", "other"), {"code": "Burnout"}),
    ])
    @pytest.mark.parametrize("act", ["code_applied", "code_removed"])
    def test_an_act_over_several_variables_names_only_what_they_share(self, survey, where, expected, act):
        s = survey
        values = [v for name in where for v in getattr(s, name)[1]]
        s.bulk("bulk-code", values)
        if act == "code_removed":
            s.bulk("bulk-remove-code", values)
        line = s.line()
        assert (line["action"], line["codings"], line["details"]["column_count"]) == (act, 6, 2)
        assert _names(line) == expected


class TestASwapInACodeSet:
    """A code-set value replaces the one held. It was logged as a selection, and still is where nothing
    new was applied; where something was, the entry that says so carries what it replaced."""

    @pytest.fixture
    def stance(self, survey):
        s = survey
        s.yes, s.no = s.code("For"), s.code("Against")
        ok(s.c.post(f"{s.base}/code-sets", headers=s.H, json={"label": "Stance", "code_ids": [s.yes, s.no]}))
        return s

    def _both(self, s, values):
        """The state a merge can leave: one coder holds both values."""
        with SessionLocal() as db:
            db.add_all(CodeApplication(dataset_value_id=v, code_id=code, user_id=s.k.user_id)
                       for v in values for code in (s.yes, s.no))
            db.commit()

    def test_applying_the_other_value_is_one_entry(self, stance):
        s = stance
        first = s.leave[1][0]
        s.apply(first, s.yes)
        mark = s.last()
        s.apply(first, s.no)
        ((_, action, _, details),) = s.entries(mark)
        assert (action, details["code_id"], details["replaced_code_ids"]) == ("code_applied", s.no, [s.yes])

        s.bulk("bulk-code", s.leave[1], s.no)
        mark = s.last()
        s.bulk("bulk-code", s.leave[1], s.yes)
        ((_, action, _, details),) = s.entries(mark)
        assert action == "code_applied" and details["dataset_value_ids"] == s.leave[1]
        assert details["replaced_code_ids_by_value"] == {str(v): [s.no] for v in s.leave[1]}

    def test_choosing_one_of_two_held_is_a_selection(self, stance):
        s = stance
        column, values = s.leave
        self._both(s, values)
        mark = s.last()
        s.apply(values[0], s.yes)
        s.bulk("bulk-code", values[1:], s.yes)
        single, many = s.entries(mark)
        assert single[1:] == ("code_set_selection", values[0], {
            "dataset_value_id": values[0], "column_id": column, "code_id": s.yes, "replaced_code_ids": [s.no]})
        assert many[1] == "code_set_selection" and many[3]["dataset_value_ids"] == values[1:]
        assert s.line()["codings"] is None                          # a selection is not a number of codings
