"""#1627 — the Data grid's list: sort and find (D436–D445).

The list is made ONCE as record ids (`GET …/record-list`) and the page then reads its records by id
(`GET …/data?row_ids=`). What can go wrong is silent: a record out of its place, a blank among the
answers, a mark on a cell the reader may not see. So every order here is written out by hand, from
the fixture's own answers, and never read back from the code.
"""
from __future__ import annotations

import asyncio
import json
from datetime import datetime

import pytest
from fastapi import HTTPException

from app.models.dataset import ColumnType, Dataset, DatasetColumn, DatasetRow, DatasetValue
from app.models.participant import Participant
from app.models.project import Project
from app.models.user import User
from app.routers.dataset import MAX_DATASET_PAGE_SIZE, get_dataset_data, get_record_list
from tests.test_blind_file_scope_1530 import (  # noqa: F401
    ALICE, BOB, PID, _user, blind_project, scored_project,
)
from tests.test_blind_rating_analysis_1615 import analysed  # noqa: F401

P = 960


def _run(coro):
    return asyncio.run(coro)


class Kit:
    """One dataset built from a table written in the test: a record per line, named by its letter."""

    def __init__(self, db, dataset_id: int = P):
        self.db = db
        if db.get(Project, P) is None:
            db.add(Project(id=P, name="P", user_id=1))
            db.flush()
        self.ds = Dataset(id=dataset_id, project_id=P, name=f"D{dataset_id}")
        db.add(self.ds)
        db.flush()
        self.user = db.get(User, 1)
        self.columns: dict[str, DatasetColumn] = {}
        self.rows: dict[str, DatasetRow] = {}

    def column(self, name, kind=ColumnType.NOMINAL, *, labels=None, codes=None, missing=None):
        column = DatasetColumn(
            dataset_id=self.ds.id, column_code=name, column_name=name, column_text=name,
            column_type=kind, sequence_order=len(self.columns), display_order=len(self.columns),
            scale_labels=json.dumps(labels) if labels else None,
            scale_values=json.dumps(codes) if codes else None,
            missing_values=json.dumps(missing) if missing is not None else None,
        )
        self.db.add(column)
        self.db.flush()
        self.columns[name] = column
        return column

    def record(self, letter, *, identifier=True, submitted=None, person=None, **answers):
        """`identifier=True` names the record by its letter; None leaves it without an ID."""
        row = DatasetRow(
            dataset_id=self.ds.id, submitted_at=submitted,
            row_identifier=letter if identifier is True else identifier,
            participant_id=person.id if person else None,
        )
        self.db.add(row)
        self.db.flush()
        self.rows[letter] = row
        for name, text in answers.items():
            self.db.add(DatasetValue(row_id=row.id, column_id=self.columns[name].id, value_text=text))
        self.db.flush()
        return row

    def person(self, identifier, display_name=None):
        person = Participant(project_id=P, identifier=identifier, display_name=display_name)
        self.db.add(person)
        self.db.flush()
        return person

    def letters(self, ids):
        name = {row.id: letter for letter, row in self.rows.items()}
        return "".join(name[i] for i in ids)

    def list(self, sort=None, **asked):
        answer = get_record_list(
            project_id=P, dataset_id=self.ds.id, user=self.user, db=self.db,
            sort=self.columns[sort].id if sort else None, **asked,
        )
        return self.letters(answer.row_ids)

    def page(self, letters=None, **asked):
        return _run(get_dataset_data(
            project_id=P, dataset_id=self.ds.id, user=self.user, db=self.db,
            row_ids=None if letters is None else ",".join(str(self.rows[x].id) for x in letters),
            **asked,
        ))


@pytest.fixture
def kit(db_session):
    return Kit(db_session)


# ── The order (D438) ─────────────────────────────────────────────────────────


class TestTheOrder:
    def test_a_labelled_variable_sorts_in_its_labels_order_then_missing_then_blank(self, kit):
        """No label's alphabetical place is its place on the scale, so a sort by text fails."""
        kit.column("agree", ColumnType.ORDINAL, labels=["Strongly disagree", "Neither", "Agree"],
                   codes=[1, 2, 3], missing=[{"value": "Refused"}])
        kit.record("a", agree="Agree")
        kit.record("b", agree="Refused")
        kit.record("c")                                   # no cell at all
        kit.record("d", agree="Strongly disagree")
        kit.record("e", agree="   ")                      # a cell of spaces
        kit.record("f", agree="Neither")
        kit.record("g", agree="agree")                    # counts under "Agree" (#1332)
        kit.record("h", agree=None)
        assert kit.list("agree") == "dfagbceh"
        assert kit.list("agree", descending=True) == "agfdbceh", (
            "the answers turn round; missing and blank stay last, in the grid's own order"
        )

    def test_numbers_sort_by_size(self, kit):
        kit.column("score", ColumnType.NUMERIC)
        for letter, text in zip("abcdefg", ("9", "10", "-2", "100", "2.5", "about 5", "10")):
            kit.record(letter, score=text)
        assert kit.list("score") == "ceabgdf", "text after every number; the two tens keep their order"
        assert kit.list("score", descending=True) == "fdbgaec", "and still keep it turned round"

    def test_a_number_written_with_a_sign_or_a_comma_is_that_number(self, kit):
        """The extremes are what a sort is for: "$1,200" at the end as text hides the largest."""
        kit.column("income", ColumnType.NUMERIC)
        for letter, text in zip("abcd", ("900", "$1,200", "15%", "1,000")):
            kit.record(letter, income=text)
        assert kit.list("income") == "cadb"

    def test_the_same_text_in_a_category_is_text(self, kit):
        kit.column("code", ColumnType.NOMINAL)
        for letter, text in zip("abc", ("900", "$1,200", "15%")):
            kit.record(letter, code=text)
        assert kit.list("code") == "abc", "900 is a number, then the two texts in letter order"

    def test_one_labelled_number_takes_its_code_s_place_among_the_others(self, kit):
        """89 = "89 or older", the usual shape of a survey's age: after 88, not before 18."""
        kit.column("age", ColumnType.NUMERIC, labels=["89 or older"], codes=[89])
        for letter, text in zip("abcd", ("88", "89 or older", "18", "100")):
            kit.record(letter, age=text)
        assert kit.list("age") == "cabd"

    def test_missing_answers_stand_in_one_order_both_ways(self, kit):
        kit.column("q", ColumnType.NUMERIC, missing=[{"value": "-99"}, {"value": "-8"}])
        for letter, text in zip("abcde", ("-8", "5", "-99", "3", "-8")):
            kit.record(letter, q=text)
        assert kit.list("q") == "dbcae"
        assert kit.list("q", descending=True) == "bdcae"

    def test_ties_keep_the_grid_s_own_order_which_is_not_id_order(self, kit):
        """`dataset_row_order` puts dated records first, by date (#834)."""
        kit.column("sex")
        kit.record("a", sex="M")
        kit.record("b", sex="M", submitted=datetime(2024, 5, 2))
        kit.record("c", sex="F", submitted=datetime(2024, 5, 3))
        kit.record("d", sex="M", submitted=datetime(2024, 5, 1))
        assert kit.list() == "dbca"
        assert kit.list("sex") == "cdba"
        assert kit.list("sex", descending=True) == "dbac"

    def test_the_stored_answer_is_what_is_sorted_not_its_number(self, kit):
        """A reversed or recoded number lives in `value_numeric`; the sort does not read it (D438)."""
        kit.column("q", ColumnType.ORDINAL)
        for letter, text, number in (("a", "2", 1.0), ("b", "1", 5.0)):
            kit.record(letter, q=text)
            kit.db.query(DatasetValue).filter_by(row_id=kit.rows[letter].id).update({"value_numeric": number})
        assert kit.list("q") == "ba"

    def test_only_this_dataset(self, db_session):
        one, other = Kit(db_session), Kit(db_session, P + 1)
        for kit, letters in ((one, "ab"), (other, "xy")):
            kit.column("q")
            for letter in letters:
                kit.record(letter, q=letter)
        assert one.list("q") == "ab" and one.list() == "ab" and one.list(find="x") == ""


# ── Find (D440) ──────────────────────────────────────────────────────────────


@pytest.fixture
def people(kit):
    kit.column("school")
    kit.column("note", ColumnType.OPEN_TEXT)
    dana, sam = kit.person("P-07", "Dana Okafor"), kit.person("sam07")
    kit.record("a", school="Franklin", note="Late twice", person=dana)
    kit.record("b", school="Frankin", note="from Franklin")
    kit.record("c", school="Lincoln", identifier="S-frank", person=sam)
    kit.record("d", school="Lincoln", note="didn’t  say", identifier=None)
    return kit


class TestFind:
    @pytest.mark.parametrize("words, expected", [
        ("frankin", "b"),            # a cell, whatever its capitals
        ("Franklin", "ab"),          # in one variable or another, each record once
        ("s-frank", "c"),            # the record's ID
        ("okafor", "a"),             # the participant's name
        ("sam07", "c"),              # …or their identifier, where that is what the grid prints
        ("P-07", ""),                # but not an identifier the grid does not show
        ("didn't say", "d"),         # a curly quote and a double space (#1920, #1941)
        ("%", ""), ("_", ""),        # typed characters, never wildcards
        ("nowhere", ""),
        ("   ", "abcd"), ("", "abcd"),
    ])
    def test_which_records(self, people, words, expected):
        assert people.list(find=words) == expected

    def test_with_a_sort(self, people):
        assert people.list("school", find="franklin") == "ba"
        assert people.list("school", find="franklin", descending=True) == "ab"

    def test_what_the_page_marks(self, people):
        marks = {
            people.letters([row.id]): (row.found.column_ids, row.found.record, row.found.participant)
            for row in people.page("abcd", find="frank").rows if row.found
        }
        school, note = people.columns["school"].id, people.columns["note"].id
        assert marks == {
            "a": ([school], False, False),
            "b": ([school, note], False, False),
            "c": ([], True, False),
        }
        [row] = people.page("a", find="dana").rows
        assert row.found.participant and not row.found.record and row.found.column_ids == []

    def test_a_record_corrected_since_is_still_on_the_page_without_a_mark(self, people):
        """D441: it stays where it is until the list is made again."""
        held = people.list(find="frankin")
        people.db.query(DatasetValue).filter_by(value_text="Frankin").update({"value_text": "Franklin"})
        [row] = people.page(held, find="frankin").rows
        assert row.id == people.rows["b"].id and row.found is None
        assert people.list(find="frankin") == ""

    def test_nothing_is_marked_when_nothing_is_searched(self, people):
        assert [row.found for row in people.page().rows] == [None] * 4
        assert [row.found for row in people.page("ab", find="  ").rows] == [None] * 2


# ── A page asked for by id ───────────────────────────────────────────────────


class TestAPageById:
    def test_the_asked_records_in_the_asked_order(self, people):
        answer = people.page("dba", offset=200, limit=200)
        assert people.letters(row.id for row in answer.rows) == "dba"
        assert answer.offset == 200, "the offset is said back: the pager's label is read from it"
        assert answer.total_rows == 4, "and the count is the dataset's, never the list's"
        assert answer.rows[1].values[str(people.columns["school"].id)].value_text == "Frankin"

    def test_a_record_that_has_gone_is_left_out(self, people):
        ids = f"{people.rows['a'].id},999999,{people.rows['b'].id}"
        answer = _run(get_dataset_data(P, people.ds.id, user=people.user, db=people.db, row_ids=ids))
        assert people.letters(row.id for row in answer.rows) == "ab"

    def test_a_record_of_another_dataset_is_never_shown(self, people, db_session):
        other = Kit(db_session, P + 1)
        foreign = other.record("x")
        answer = _run(get_dataset_data(
            P, people.ds.id, user=people.user, db=people.db, row_ids=f"{foreign.id}",
        ))
        assert answer.rows == []

    def test_an_empty_list_is_an_empty_page_never_every_record(self, people):
        answer = people.page("")
        assert answer.rows == [] and answer.total_rows == 4 and len(answer.columns) == 2

    @pytest.mark.parametrize("raw", ["1,x", ",".join(["1"] * (MAX_DATASET_PAGE_SIZE + 1))])
    def test_what_is_not_a_page_of_ids_is_refused(self, people, raw):
        with pytest.raises(HTTPException) as refused:
            _run(get_dataset_data(P, people.ds.id, user=people.user, db=people.db, row_ids=raw))
        assert refused.value.status_code == 400

    def test_a_record_without_an_id_keeps_its_number_wherever_it_stands(self, people):
        """It is labelled `R4`; named by its place on screen a sort would rename it."""
        assert [row.record_number for row in people.page().rows] == [None, None, None, 4]
        assert [row.record_number for row in people.page("dcab").rows] == [4, None, None, None]
        assert [row.record_number for row in people.page(offset=3).rows] == [4]


# ── What may not be asked, and by whom ───────────────────────────────────────


class TestRefusals:
    def _refusal(self, **asked):
        with pytest.raises(HTTPException) as refused:
            get_record_list(**asked)
        assert refused.value.detail["variables"] == [asked["sort"]]
        return refused.value.status_code, refused.value.detail["message"]

    def test_a_withheld_column_is_refused_in_the_words_of_one_that_is_not_there(self, analysed):
        """D445. The precondition first: unscoped, the same column sorts."""
        db, ds = analysed["db"], analysed["dataset"]
        everything = _run(get_dataset_data(PID, ds.id, user=_user(db), db=db))
        blind = _run(get_dataset_data(PID, ds.id, user=_user(db), db=db, coder_ids=str(ALICE)))
        withheld = {c.id for c in everything.columns} - {c.id for c in blind.columns}
        assert withheld
        asked = dict(project_id=PID, dataset_id=ds.id, user=_user(db), db=db)
        for column_id in withheld:
            assert get_record_list(**asked, sort=column_id).row_ids
            assert self._refusal(**asked, sort=column_id, coder_ids=str(ALICE)) == \
                self._refusal(**asked, sort=999_999, coder_ids=str(ALICE)) == \
                (404, "That variable is not in this dataset.")

    def test_find_does_not_look_in_a_withheld_cell(self, analysed):
        """Ana's score, 3.5, is in one cell of the table: a count of one would say it."""
        db, ds = analysed["db"], analysed["dataset"]
        asked = dict(project_id=PID, dataset_id=ds.id, user=_user(db), db=db, find="3.5")
        [ana] = get_record_list(**asked).row_ids
        assert get_record_list(**asked, coder_ids=str(ALICE)).row_ids == []
        page = dict(row_ids=str(ana), find="3.5", user=_user(db), db=db)
        [seen] = _run(get_dataset_data(PID, ds.id, **page)).rows
        [blind] = _run(get_dataset_data(PID, ds.id, **page, coder_ids=str(ALICE))).rows
        assert seen.found.column_ids and blind.found is None

    def test_a_scope_that_withholds_nothing_finds_it(self, analysed):
        db, ds = analysed["db"], analysed["dataset"]
        assert len(get_record_list(
            project_id=PID, dataset_id=ds.id, user=_user(db), db=db, find="3.5",
            coder_ids=f"{ALICE},{BOB}",
        ).row_ids) == 1

    def test_a_variable_of_another_dataset_is_not_in_this_one(self, people, db_session):
        foreign = Kit(db_session, P + 1).column("elsewhere")
        assert self._refusal(
            project_id=P, dataset_id=people.ds.id, user=people.user, db=people.db, sort=foreign.id,
        )[0] == 404
