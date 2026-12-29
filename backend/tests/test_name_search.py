"""Row 64: the project search finds people, datasets and variables by what they are called.

`services/name_search.py`, entered at the endpoint. The order is asserted on lists longer than the
page, because that is where it matters: cut at five in the page's own order, the ID that was typed
sits behind every longer ID that holds it.
"""
import asyncio

import pytest

from app.models.dataset import ColumnType, Dataset, DatasetColumn, DatasetRow
from app.models.participant import Participant
from app.models.project import Project
from app.models.user import User
from app.routers.participants import delete_participant
from app.routers.search import search_study
from app.services import name_search

PID = 640
OTHER = 641


def _search(db, q, types="participants,datasets,variables", *, limit=5, full_type=None, pid=PID):
    return asyncio.run(search_study(
        pid, q=q, types=types, limit=limit, full_type=full_type, quoted=None,
        user=db.get(User, 1), db=db,
    ))


@pytest.fixture
def db(db_session):
    db_session.add_all([Project(id=PID, name="P", user_id=1), Project(id=OTHER, name="Q", user_id=1)])
    db_session.flush()
    return db_session


def _person(db, identifier, name=None, role=None, pid=PID):
    p = Participant(project_id=pid, identifier=identifier, display_name=name, role=role)
    db.add(p)
    db.flush()
    return p


def _people(db, q, **kw):
    return [p.identifier for p in _search(db, q, "participants", **kw).participants.items]


def _variable(db, dataset_id, order, text, *, name=None, code=None, type_=ColumnType.ORDINAL, shown=None):
    c = DatasetColumn(dataset_id=dataset_id, column_text=text, column_name=name, column_code=code,
                      column_type=type_, sequence_order=order, display_order=shown)
    db.add(c)
    db.flush()
    return c


class TestPeople:
    def test_found_by_name_by_id_and_by_role(self, db):
        _person(db, "P-07", "Amara Rodriguez", "Principal")
        _person(db, "P-08", "Ben Ito", "Teacher")
        assert _people(db, "rodrig") == ["P-07"]
        assert _people(db, "P-08") == ["P-08"]
        assert _people(db, "teacher") == ["P-08"]
        assert _people(db, "nobody") == []

    def test_the_row_carries_what_it_is_drawn_from(self, db):
        person = _person(db, "P-07", "Amara Rodriguez", "Principal")
        hit = _search(db, "amara").participants
        assert hit.count == 1
        assert hit.items[0].model_dump() == {
            "id": person.id, "identifier": "P-07", "display_name": "Amara Rodriguez", "role": "Principal"}

    def test_the_typed_id_comes_first_then_what_starts_with_it(self, db):
        """By ID alone, 123 would be last of these eight and off a list of five."""
        for i in ("1123", "0123", "11230", "01234", "1239", "1230", "00123", "123"):
            _person(db, i)
        assert _people(db, "123") == ["123", "1230", "1239", "00123", "0123"]
        assert _search(db, "123", "participants").participants.count == 8

    def test_the_best_of_the_three_fields_decides(self, db):
        _person(db, "A1", "Interview with Staffan", None)
        _person(db, "B1", "Zed", "staff")
        assert _people(db, "staff") == ["B1", "A1"]

    @pytest.mark.parametrize("typed, others", [("P_1", ["PX1"]), ("50%", ["500"]), ("a\\b", ["ab"])])
    def test_a_pattern_character_is_itself(self, db, typed, others):
        _person(db, typed)
        for other in others:
            _person(db, other)
        assert _people(db, typed) == [typed]

    def test_case_folds_beyond_ascii_in_both_directions(self, db):
        _person(db, "E1", "Élodie Marchand")
        _person(db, "E2", "élodie petit")
        assert _people(db, "élodie") == ["E1", "E2"]
        assert _people(db, "ÉLODIE P") == ["E2"]

    @pytest.mark.parametrize("stored, typed", [
        ("Siobhan O’Brien", "o'brien"),       # a word processor's mark, a keyboard's
        ("Siobhan O'Brien", "o’brien"),
        ("Ana\u00a0 Ruiz", "ana ruiz"),        # a non-breaking space and a second one
    ])
    def test_spacing_and_quote_style_aside(self, db, stored, typed):
        _person(db, "X1", stored)
        assert _people(db, typed) == ["X1"]

    def test_a_folded_term_is_ranked_too(self, db):
        """The other path through `_match`: two words, so SQLite's own LIKE cannot rank it."""
        _person(db, "A1", "Dr. Ana Ruiz")
        _person(db, "B1", "Ana Ruiz-Vega")
        _person(db, "C1", "Ana Ruiz")
        assert _people(db, "ana ruiz") == ["C1", "B1", "A1"]

    def test_another_project_s_people_are_not_found(self, db):
        _person(db, "P-07", "Amara Rodriguez", pid=OTHER)
        assert _people(db, "amara") == []
        assert _people(db, "amara", pid=OTHER) == ["P-07"]

    def test_somebody_deleted_is_not_found(self, db):
        person = _person(db, "P-07", "Amara Rodriguez")
        assert _people(db, "amara") == ["P-07"]
        delete_participant(PID, person.id, user=db.get(User, 1), db=db)
        assert _people(db, "amara") == []

    def test_a_search_of_nothing_but_spacing_finds_nobody(self, db):
        _person(db, "A B")
        found = _search(db, "  ").participants
        assert (found.count, found.items) == (0, [])

    def test_show_all_is_bounded_and_says_how_many_there_are(self, db, monkeypatch):
        monkeypatch.setattr("app.routers.search.NAME_RESULTS_SHOWN", 3)
        for i in range(5):
            _person(db, f"P{i}")
        found = _search(db, "P0", full_type="participants").participants
        assert (found.count, len(found.items)) == (1, 1)
        db.query(Participant).update({Participant.role: "staff"})
        found = _search(db, "staff", full_type="participants").participants
        assert (found.count, len(found.items)) == (5, 3)


class TestDatasetsAndVariables:
    def test_a_dataset_by_its_name_with_the_datasets_list_s_two_counts(self, db):
        ds = Dataset(project_id=PID, name="Teacher survey 2026")
        db.add_all([ds, Dataset(project_id=OTHER, name="Teacher survey elsewhere")])
        db.flush()
        _variable(db, ds.id, 0, "Age")
        _variable(db, ds.id, 1, "Left out", type_=ColumnType.SKIP)
        db.add_all([DatasetRow(dataset_id=ds.id, row_identifier=f"R{i}") for i in range(3)])
        db.flush()
        found = _search(db, "teacher").datasets
        assert found.count == 1
        assert found.items[0].model_dump() == {
            "id": ds.id, "name": "Teacher survey 2026", "row_count": 3, "column_count": 2}

    @pytest.mark.parametrize("typed", ["workload", "too much work", "G01Q03"])
    def test_a_variable_by_its_name_its_text_or_its_code(self, db, typed):
        ds = Dataset(project_id=PID, name="Survey")
        db.add(ds)
        db.flush()
        c = _variable(db, ds.id, 0, "I have too much work to do well", name="Workload", code="G01Q03")
        _variable(db, ds.id, 1, "Years teaching", name="Experience", code="G01Q04")
        found = _search(db, typed).variables
        assert found.count == 1
        assert found.items[0].model_dump() == {
            "id": c.id, "dataset_id": ds.id, "dataset_name": "Survey", "column_name": "Workload",
            "column_text": "I have too much work to do well", "column_code": "G01Q03"}

    def test_a_column_left_out_at_import_is_no_variable(self, db):
        ds = Dataset(project_id=PID, name="Survey")
        db.add(ds)
        db.flush()
        _variable(db, ds.id, 0, "Response time", type_=ColumnType.SKIP)
        assert _search(db, "response").variables.count == 0

    def test_equal_matches_come_in_their_dataset_s_own_order(self, db):
        ds = Dataset(project_id=PID, name="Survey")
        db.add(ds)
        db.flush()
        texts = ["Trust in leaders", "Trust in peers", "Trust in pupils"]
        for order, text in enumerate(texts):
            _variable(db, ds.id, order, text, shown=[2, 0, 1][order])
        found = _search(db, "trust").variables
        assert [v.column_text for v in found.items] == [texts[1], texts[2], texts[0]]

    def test_only_the_kinds_asked_for_are_answered(self, db):
        answer = _search(db, "anything", "variables")
        assert answer.variables is not None
        assert answer.participants is None and answer.datasets is None


def test_the_plain_path_folds_nothing(db, monkeypatch):
    """One ASCII word is compared by SQLite alone: the fold is Python, and a project can hold 122,382
    people. The positive half: two words do register it."""
    calls = []
    monkeypatch.setattr(name_search, "_register_fold", lambda _db: calls.append(1))
    _person(db, "P-07", "Amara Rodriguez")
    assert _people(db, "amara") == ["P-07"]
    assert calls == []
    monkeypatch.undo()
    monkeypatch.setattr(name_search, "_register_fold",
                        lambda s, real=name_search._register_fold: (calls.append(1), real(s)))
    assert _people(db, "amara rodriguez") == ["P-07"]
    assert calls
