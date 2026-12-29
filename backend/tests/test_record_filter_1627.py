"""#1627, session 2 — the Data grid's filter (D439, D445), and what it offers.

What can go wrong is silent here too: a count beside a choice that is not the number of records the
choice shows; two spellings joined, when finding the odd one is what the filter is for; a blank that
is nowhere. So every answer below is written out by hand from the fixture's own table, and one test
ticks EVERY choice a filter offers and holds its count to the list it makes.
"""
from __future__ import annotations

import asyncio

import pytest
from fastapi import HTTPException

from app.models.dataset import ColumnType
from app.routers.dataset import get_dataset_data, get_record_filter, get_record_list
from app.services.record_list import (
    MAX_FILTERED_VARIABLES, MAX_LISTED_ANSWERS, MAX_LISTED_NUMBERS, Filter, Filters, read_filters,
)
from tests.test_blind_file_scope_1530 import (  # noqa: F401
    ALICE, PID, _user, blind_project, scored_project,
)
from tests.test_blind_rating_analysis_1615 import analysed  # noqa: F401
from tests.test_record_list_1627 import P, Kit


class FilterKit(Kit):
    """`Kit`, asked by a filter written `"school.is.Frankin"`, the variable by its name."""

    def shows(self, *choices, **asked):
        def spelled(choice):
            of, _, rest = choice.partition(".")
            return choice if of == "participant" else f"{self.columns[of].id}.{rest}"
        return self.list(filters=[spelled(choice) for choice in choices], **asked)

    def offer(self, name=None, **asked):
        return get_record_filter(
            project_id=P, dataset_id=self.ds.id, user=self.user, db=self.db,
            variable=None if name is None else self.columns[name].id, **asked,
        )


@pytest.fixture
def kit(db_session):
    return FilterKit(db_session)


@pytest.fixture
def survey(kit):
    """One of each: a category typed two ways, a declared scale, a number and a text."""
    kit.column("school")
    kit.column("agree", ColumnType.ORDINAL, labels=["Disagree", "Neither", "Agree"], codes=[1, 2, 3],
               missing=[{"value": "Refused"}])
    kit.column("gain", ColumnType.NUMERIC, missing=[{"value": "-99"}])
    kit.column("note", ColumnType.OPEN_TEXT)
    dana = kit.person("P-07", "Dana Okafor")
    kit.record("a", school="Franklin", agree="Agree", gain="-7", note="Late, twice", person=dana)
    kit.record("b", school="Frankin", agree="agree", gain="-1", note="didn’t  say")
    kit.record("c", school="Franklin", agree="Refused", gain="0")
    kit.record("d", school="Garfield", agree="Disagree", gain="-99", note="N/A")
    kit.record("e", school="  ", agree="Neither", gain="12.5", note="late again")
    kit.record("f", school="Garfield", agree="Agree", gain="about 5")
    kit.record("g", gain="$1,200")
    return kit


# ── Which records (D439) ─────────────────────────────────────────────────────


class TestWhichRecords:
    @pytest.mark.parametrize("choices, expected", [
        (["school.is.Frankin"], "b"),                  # as typed: the odd spelling alone
        (["school.is.Franklin"], "ac"),
        (["school.is.franklin"], ""),                  # nor another way of writing it
        (["agree.is.Agree"], "af"),                    # "agree" counts under this label, and is not it
        (["agree.is.agree"], "b"),
        (["agree.is.Refused"], "c"),                   # a missing answer, by its name
        (["school.is.Frankin", "school.is.Franklin"], "abc"),  # any choice in one variable
        (["school.blank"], "eg"),                      # a cell of spaces, and no cell at all
        (["school.is.Garfield", "agree.is.Agree"], "f"),       # every variable
        (["school.is.Garfield", "agree.is.Neither"], ""),
        (["gain.to.-1"], "ab"),
        (["gain.from.0", "gain.to.12.5"], "ce"),       # both ends belong
        (["gain.from.100"], "g"),                      # "$1,200" is 1,200
        (["gain.nan"], "f"),
        (["gain.is.-99"], "d"),
        (["gain.from.-100"], "abceg"),                 # -99 is missing here, not a low score
        (["gain.to.-1", "gain.nan", "gain.is.-99"], "abdf"),
        (["gain.blank"], ""),
        (["note.has.late"], "ae"),
        (["note.has.didn't say"], "b"),                # as the find compares (#1920, #1941)
        (["note.has.late", "note.blank"], "acefg"),
        (["note.has.%"], ""),
        (["participant.linked"], "a"),
        (["participant.unlinked"], "bcdefg"),
        (["participant.linked", "participant.unlinked"], "abcdefg"),
        (["participant.unlinked", "school.is.Franklin"], "c"),
    ])
    def test_which_records(self, survey, choices, expected):
        assert survey.shows(*choices) == expected

    def test_an_answer_that_holds_a_dot_a_comma_or_a_colon(self, kit):
        kit.column("q")
        for letter, text in zip("abcd", ("St. Mary, no. 2", "St", "a:b", ".")):
            kit.record(letter, q=text)
        assert [kit.shows(f"q.is.{text}") for text in ("St. Mary, no. 2", "St", "a:b", ".")] == list("abcd")

    def test_a_label_on_a_number_is_in_the_range_by_its_code(self, kit):
        """89 = "89 or older": from 80 has to show those people."""
        kit.column("age", ColumnType.NUMERIC, labels=["89 or older"], codes=[89])
        for letter, text in zip("abc", ("88", "89 or older", "18")):
            kit.record(letter, age=text)
        assert kit.shows("age.from.80") == "ab"
        assert kit.shows("age.nan") == ""

    def test_with_a_find_and_a_sort(self, survey):
        assert survey.shows("school.is.Franklin", "school.is.Garfield", find="agree") == "adf"
        assert survey.shows("school.is.Franklin", "school.is.Garfield", sort="gain") == "acfd"
        assert survey.shows(
            "school.is.Franklin", "school.is.Garfield", sort="gain", descending=True) == "fcad"

    def test_sorted_by_the_variable_it_is_filtered_by(self, survey):
        assert survey.shows("gain.to.0", "gain.blank", "gain.is.-99", sort="gain") == "abcd"

    def test_two_variables_asked_for_their_words(self, survey):
        """Each one's words are read at its own place in the row. *Blank* tells the two apart: with only
        the words asked of both, a record needs both, and reading them crossed over would not show."""
        assert survey.shows("note.has.late", "note.blank", "school.has.frank") == "ac"
        assert survey.shows("school.has.frank", "note.has.late", "note.blank", sort="agree") == "ac"

    def test_only_this_dataset(self, survey, db_session):
        other = FilterKit(db_session, P + 1)
        other.column("school")
        other.record("x", school="Frankin")
        assert survey.shows("school.is.Frankin") == "b" and other.shows("school.is.Frankin") == "x"
        assert survey.offer("school").blank == 2 and other.offer("school").blank == 0, (
            "a record of another dataset has no answer to this variable, and is not a blank of it"
        )


# ── What is offered, and how many (D439) ─────────────────────────────────────


def _counts(answers):
    return [(answer.text, answer.count) for answer in answers]


class TestWhatIsOffered:
    def test_a_category_lists_its_answers_as_typed(self, survey):
        offer = survey.offer("school")
        assert offer.offers == "answers"
        assert _counts(offer.answers) == [("Frankin", 1), ("Franklin", 2), ("Garfield", 2)]
        assert (offer.different, offer.blank, offer.missing) == (3, 2, [])

    def test_a_scale_lists_them_in_its_labels_order_a_second_spelling_beside_its_own(self, survey):
        offer = survey.offer("agree")
        assert _counts(offer.answers) == [("Disagree", 1), ("Neither", 1), ("Agree", 2), ("agree", 1)]
        assert _counts(offer.missing) == [("Refused", 1)] and offer.blank == 1

    def test_a_number_with_few_different_answers_lists_them(self, survey):
        offer = survey.offer("gain")
        assert offer.offers == "answers"
        assert _counts(offer.answers) == [
            ("-7", 1), ("-1", 1), ("0", 1), ("12.5", 1), ("$1,200", 1), ("about 5", 1)]
        assert _counts(offer.missing) == [("-99", 1)]
        assert (offer.not_a_number, offer.lowest, offer.highest) == (0, None, None), (
            "listed by name already: offered twice, the counts would not add up"
        )

    @pytest.mark.parametrize("different, offers", [
        (MAX_LISTED_NUMBERS, "answers"), (MAX_LISTED_NUMBERS + 1, "range"),
    ])
    def test_a_number_with_more_gets_from_and_to(self, kit, different, offers):
        kit.column("score", ColumnType.PERCENTAGE, missing=[{"value": "-9"}])
        for i in range(different):
            kit.record(f"r{i}", score=str(i + 3))
        kit.record("m", score="-9")
        kit.record("b")
        offer = kit.offer("score")
        assert offer.offers == offers and offer.blank == 1 and _counts(offer.missing) == [("-9", 1)]
        if offers == "range":
            assert (offer.lowest, offer.highest) == (3, different + 2) and offer.answers == []

    def test_a_range_offers_not_a_number_only_where_there_is_one(self, kit):
        kit.column("score", ColumnType.NUMERIC)
        for i in range(MAX_LISTED_NUMBERS + 1):
            kit.record(f"r{i}", score=str(i))
        kit.record("m", score="N/A")
        assert kit.offer("score").not_a_number == 0, "a missing answer has its own line"
        kit.record("x", score="about 5")
        kit.record("y", score="about 5")
        offer = kit.offer("score")
        assert offer.not_a_number == 2 == len(kit.shows("score.nan")) and offer.highest == MAX_LISTED_NUMBERS

    @pytest.mark.parametrize("kind", [
        ColumnType.OPEN_TEXT, ColumnType.MULTI_SELECT, ColumnType.IDENTIFIER, ColumnType.SKIP])
    def test_a_text_is_asked_for_its_words(self, kit, kind):
        kit.column("q", kind)
        kit.record("a", q="N/A")
        kit.record("b", q="two words")
        kit.record("c")
        offer = kit.offer("q")
        assert offer.offers == "words" and offer.answers == [] and offer.blank == 1
        assert _counts(offer.missing) == [("N/A", 1)]

    @pytest.mark.parametrize("kind", [
        ColumnType.NOMINAL, ColumnType.BINARY, ColumnType.DEMOGRAPHIC, ColumnType.ORDINAL])
    def test_every_other_type_lists_its_answers_however_many(self, kit, kind):
        kit.column("q", kind)
        for i in range(MAX_LISTED_NUMBERS + 1):
            kit.record(f"r{i}", q=str(i))
        assert kit.offer("q").offers == "answers"

    def test_a_long_list_is_cut_says_so_and_the_words_reach_the_rest(self, kit):
        kit.column("q")
        for i in range(MAX_LISTED_ANSWERS + 5):
            kit.record(f"r{i}", q=f"Site {i:03d}")
        kit.record("m", q="N/A")
        kit.record("b")
        offer = kit.offer("q")
        assert len(offer.answers) == MAX_LISTED_ANSWERS and offer.different == MAX_LISTED_ANSWERS + 5
        assert _counts(offer.missing) == [("N/A", 1)] and offer.blank == 1, "always in reach"
        assert _counts(kit.offer("q", find="site  204").answers) == [("Site 204", 1)]

    def test_the_words_never_change_what_kind_of_filter_it_is(self, kit):
        kit.column("score", ColumnType.NUMERIC)
        for i in range(MAX_LISTED_NUMBERS + 1):
            kit.record(f"r{i}", score=str(i))
        assert kit.offer("score", find="7").offers == "range"

    def test_the_participant_column(self, survey):
        offer = survey.offer()
        assert (offer.offers, offer.linked, offer.not_linked) == ("participant", 1, 6)

    def test_every_count_is_the_number_of_records_its_choice_shows(self, survey):
        """The promise beside each tick, over every choice of every variable."""
        ticked = 0
        for name in ("school", "agree", "gain", "note"):
            offer = survey.offer(name)
            for answer in (*offer.answers, *offer.missing):
                assert len(survey.shows(f"{name}.is.{answer.text}")) == answer.count, (name, answer)
                ticked += 1
            assert len(survey.shows(f"{name}.blank")) == offer.blank, name
            if offer.offers == "answers":
                counted = sum(answer.count for answer in (*offer.answers, *offer.missing))
                assert counted + offer.blank == 7, f"{name}: every record is behind one of them"
        assert ticked == 3 + 5 + 7 + 1


# ── How it is asked ──────────────────────────────────────────────────────────


class TestHowItIsAsked:
    def test_what_an_address_says(self):
        assert read_filters([
            "12.is.a.b", "12.blank", "12.from.-7", "12.to.1.5", "12.nan", "7.has. two  words ", "participant.linked",
        ]) == Filters({
            12: Filter(texts=frozenset({"a.b"}), blank=True, not_a_number=True, lowest=-7, highest=1.5),
            7: Filter(words=" two  words "),
        }, linked=True)

    @pytest.mark.parametrize("part", [
        "", "12", "12.", "12.are.x", "x.is.y", "1.5", "²3.blank", "participant.is.x",
        "12.from.", "12.from.x", "12.to.nan", "12.to.inf", "12.has.", "12.has.  ",
    ])
    def test_what_is_not_a_filter_is_refused(self, survey, part):
        """Dropped in silence, the grid would show every record under a filter's name."""
        with pytest.raises(HTTPException) as refused:
            survey.list(filters=[part])
        assert refused.value.status_code == 400

    def test_more_variables_than_one_query_joins_is_a_refusal_not_a_crash(self, kit):
        for i in range(MAX_FILTERED_VARIABLES + 1):
            kit.column(f"q{i}")
        kit.record("a")
        every = [f"q{i}.blank" for i in range(MAX_FILTERED_VARIABLES + 1)]
        assert kit.shows(*every[:-1], sort="q50", find="a") == "a"
        with pytest.raises(HTTPException) as refused:
            kit.shows(*every)
        assert refused.value.status_code == 400


# ── What may not be asked, and by whom (D445) ────────────────────────────────


class TestRefusals:
    def _refusal(self, ask, **asked):
        with pytest.raises(HTTPException) as refused:
            ask(**asked)
        return refused.value.status_code, refused.value.detail

    def test_every_variable_that_is_not_there_is_named_and_only_those(self, survey, db_session):
        foreign = FilterKit(db_session, P + 1).column("elsewhere").id
        school = survey.columns["school"].id
        status, detail = self._refusal(
            get_record_list, project_id=P, dataset_id=survey.ds.id, user=survey.user, db=survey.db,
            sort=999_999, filters=[f"{foreign}.blank", f"{school}.blank"],
        )
        assert status == 404
        assert detail == {
            "message": "That variable is not in this dataset.", "variables": [foreign, 999_999]}

    def test_a_withheld_variable_is_neither_filtered_by_nor_counted(self, analysed):
        """The precondition first: unscoped, the same variable does both."""
        db, ds = analysed["db"], analysed["dataset"]
        asked = dict(project_id=PID, dataset_id=ds.id, user=_user(db), db=db)
        everything = asyncio.run(get_dataset_data(PID, ds.id, user=_user(db), db=db))
        blind = asyncio.run(get_dataset_data(PID, ds.id, user=_user(db), db=db, coder_ids=str(ALICE)))
        withheld = {c.id for c in everything.columns} - {c.id for c in blind.columns}
        assert withheld
        words = "That variable is not in this dataset."
        for column_id in withheld:
            assert get_record_list(**asked, filters=[f"{column_id}.from.0"]).row_ids
            assert get_record_filter(**asked, variable=column_id).offers
            for not_there in (column_id, 999_999):
                refused = (404, {"message": words, "variables": [not_there]})
                assert self._refusal(
                    get_record_list, **asked, filters=[f"{not_there}.from.0"], coder_ids=str(ALICE),
                ) == refused
                assert self._refusal(
                    get_record_filter, **asked, variable=not_there, coder_ids=str(ALICE),
                ) == refused
