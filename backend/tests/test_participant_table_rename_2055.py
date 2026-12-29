"""#2055 — changing a person's ID changes it in the participant table, in the same act.

The table (`Dataset.managed_kind`) names each record by the participant's identifier, in the
record's own label and in its *Participant ID* cell. Only a refresh rewrote them, so a name
replaced by an ID stayed in the Data view, every dataset export and the project file, and
nothing said to refresh. MEASURED on 1.9.0's code (2026-12-21).

⚠️ The rename must not mark the table out of date: no code or score moved, and that mark puts
a line on every result that reads one (#1149).
"""

from __future__ import annotations

import pytest

from app.database import SessionLocal
from app.models.dataset import ColumnType, Dataset, DatasetColumn, DatasetRow, DatasetValue
from tests.test_merge_brings_back import client, export, ok  # noqa: F401 — the fixture
from tests.test_replaced_names_2052 import (
    NAME, _held_in_db, _held_in_file, _import, _project, _q, _rename,
)


def _table(k, pid: int) -> int:
    return ok(k.c.post(f"/api/projects/{pid}/datasets/participants", headers=k.H))["id"]


def _records(did: int) -> dict[str, str]:
    """Each record's label → its *Participant ID* cell."""
    return dict(_q(
        "SELECT r.row_identifier, v.value_text FROM dataset_rows r "
        "JOIN dataset_values v ON v.row_id = r.id JOIN dataset_columns c ON c.id = v.column_id "
        "WHERE r.dataset_id=:d AND c.source='managed' AND c.column_type='identifier'", d=did))


def _stale(did: int) -> int:
    return _q("SELECT managed_stale FROM datasets WHERE id=:d", d=did)[0][0]


@pytest.fixture
def world(client):  # noqa: F811
    pid = _project(client)
    _import(client, pid, speakers=(NAME, "Sam"))
    return client, pid, _table(client, pid)


class TestTheRecordFollowsTheID:
    def test_the_name_is_gone_from_the_table_the_file_and_the_exports(self, world):
        k, pid, did = world
        assert _records(did) == {NAME: NAME, "Sam": "Sam"}                 # precondition
        assert "dataset_rows.jsonl" in _held_in_file(export(k, pid), NAME)  # and in the file
        before = _stale(did)
        _rename(k, pid, NAME, "P01")
        assert _records(did) == {"P01": "P01", "Sam": "Sam"}
        assert _held_in_db(NAME) == set()
        assert _held_in_file(export(k, pid), NAME) == set()
        data = k.c.get(f"/api/projects/{pid}/datasets/{did}/data")
        assert data.status_code == 200 and "P01" in data.text and NAME not in data.text
        assert _stale(did) == before == 0

    def test_a_refresh_afterwards_finds_nothing_to_relabel(self, world):
        """One rule, two callers: what the rename wrote is what a refresh would have."""
        k, pid, did = world
        _rename(k, pid, NAME, "P01")
        rows = _q("SELECT id, row_identifier FROM dataset_rows ORDER BY id")
        ok(k.c.post(f"/api/projects/{pid}/datasets/participants/refresh", headers=k.H))
        assert _q("SELECT id, row_identifier FROM dataset_rows ORDER BY id") == rows
        assert _records(did) == {"P01": "P01", "Sam": "Sam"}

    def test_only_this_table_is_touched(self, world):
        """An imported survey's record keeps the label its file gave it, though it is linked
        to the same person and has an ID column of its own."""
        k, pid, did = world
        db = SessionLocal()
        ds = Dataset(project_id=pid, name="Survey")
        db.add(ds); db.flush()
        column = DatasetColumn(dataset_id=ds.id, column_text="ID", source="imported",
                               column_type=ColumnType.IDENTIFIER, sequence_order=0)
        row = DatasetRow(dataset_id=ds.id, row_identifier=NAME)
        db.add_all([column, row]); db.flush()
        db.add(DatasetValue(row_id=row.id, column_id=column.id, value_text=NAME))
        db.commit()
        survey, column_id = ds.id, column.id
        db.close()
        ok(k.c.post(f"/api/projects/{pid}/datasets/{survey}/link-by-column", headers=k.H,
                    json={"column_id": column_id}))

        def theirs():
            return _q("SELECT r.participant_id, r.row_identifier, v.value_text "
                      "FROM dataset_rows r JOIN dataset_values v ON v.row_id = r.id "
                      "WHERE r.dataset_id=:d", d=survey)

        before = theirs()
        assert before[0][0] is not None and before[0][1:] == (NAME, NAME)    # precondition
        _rename(k, pid, NAME, "P01")
        assert theirs() == before
        assert _records(did) == {"P01": "P01", "Sam": "Sam"}

    def test_a_person_who_joined_since_the_last_refresh(self, world):
        """They have no record yet: the rename makes none, and the next refresh does."""
        k, pid, did = world
        _import(k, pid, name="Interview two", speakers=("Kai",))
        _rename(k, pid, "Kai", "P09")
        assert _records(did) == {NAME: NAME, "Sam": "Sam"}
        ok(k.c.post(f"/api/projects/{pid}/datasets/participants/refresh", headers=k.H))
        assert _records(did) == {NAME: NAME, "Sam": "Sam", "P09": "P09"}

    def test_a_display_name_alone_moves_nothing(self, world):
        k, pid, did = world
        ((sam,),) = _q("SELECT id FROM participants WHERE project_id=:p AND identifier='Sam'", p=pid)
        ok(k.c.patch(f"/api/projects/{pid}/participants/{sam}",
                     json={"display_name": "Samuel"}, headers=k.H))
        assert _records(did) == {NAME: NAME, "Sam": "Sam"}
        (details,) = _q("SELECT details FROM audit_entries WHERE entity_type='participant' "
                        "AND action='updated'")
        assert "participant_table_relabelled" not in details[0]


class TestAVariableBuiltOnTheID:
    def test_it_is_marked_out_of_date_and_one_that_is_not_built_on_it_is_not(self, world):
        k, pid, did = world
        url = f"/api/projects/{pid}/datasets/{did}/columns/computed"
        for name, expression in (("Is her", f'[Participant ID] == "{NAME}"'), ("Two", "1 + 1")):
            ok(k.c.post(url, headers=k.H, json={"column_text": name, "expression": expression}))
        _rename(k, pid, NAME, "P01")
        assert dict(_q("SELECT column_text, stale FROM dataset_columns "
                       "WHERE dataset_id=:d AND source='computed'", d=did)) == {
            "Is her": 1, "Two": 0}
