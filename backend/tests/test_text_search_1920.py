"""#1920 — a phrase copied from an answer on screen finds that answer.

The screens draw an answer in normal white-space, so a line break, a tab, a run of
spaces or a non-breaking space shows — and copies — as ONE plain space, and a search
box cannot hold a line break at all. Text Coding's search (and Cmd+K's over the same
answers) compared the stored characters exactly, so the phrase never matched.

**The oracle is the browser, not this code.** Every `SHOWN` phrase below is the exact
string Chrome put on the clipboard when the answer was selected in Text Coding's
table and copied (Ctrl+C, a scratch install, 2026-12-09f), and the exact string the
search box then held after Ctrl+V. None of them is computed by `fold_spacing`.
Before the fix seven of these nine found nothing; the two that did are the answers
with no spacing to fold (the controls).

**What it costs (measured 2026-12-09f, `list_texts` on ONE column of 75,699 scratch
answers, 20–90 words each from a 54-word vocabulary, every third with a blank line —
so nearly every answer holds every common word, the worst case for the in-order
pre-check; best of three):** no search 0.27 → 0.28 s · one word 0.33 → 0.34 s · a
rare phrase 0.13 → 0.14 s · three common words 0.17 → 0.35 s · two common words
0.15 → 0.55 s (finding 3,181 answers where the exact match found 2,650 — the other
531 hold the phrase across a line break). A first version folded with a regex
(17 µs an answer against `str.split`'s 4) and checked each word separately: up to
1.8 s on the same corpus.
"""

import asyncio
import random
import re

import pytest
from sqlalchemy import func, literal, select

from app.models.dataset import Dataset, DatasetColumn, DatasetRow, DatasetValue, ColumnType
from app.models.project import Project
from app.models.user import User
from app.routers.search import search_study
from app.routers.text_coding import list_texts, TEXT_PAGE_SIZE
from app.services import text_search
from app.services.text_search import fold_spacing, text_contains

PROJECT = 19200
DATASET = 19201
COLUMN = 19202

NBSP = "\u00a0"
NNBSP = "\u202f"  # narrow no-break space: Word's French spacing before "!" "?" ":"

# id -> (stored, as the screen showed and copied it)
ANSWERS = {
    1: ("The first paragraph is about the program.\n\nThe staff were helpful and kind every week.",
        "The first paragraph is about the program. The staff were helpful and kind every week."),
    2: ("We met on Tuesdays.\nThe sessions\nran long but nobody minded at all.",
        "We met on Tuesdays. The sessions ran long but nobody minded at all."),
    3: ("Columns\tof text\twere pasted from a table into this answer.",
        "Columns of text were pasted from a table into this answer."),
    4: ("Two  spaces  after  each  word, as some people still type them.",
        "Two spaces after each word, as some people still type them."),
    5: (f"Text from Word often has a non{NBSP}breaking space between words.",
        "Text from Word often has a non breaking space between words."),
    6: ("Windows line endings\r\nmay survive the trip into a spreadsheet cell.",
        "Windows line endings may survive the trip into a spreadsheet cell."),
    7: ("A plain one-line answer with nothing unusual in it whatsoever.",
        "A plain one-line answer with nothing unusual in it whatsoever."),
    9: ("The last phrase of this answer is the one to search for",
        "The last phrase of this answer is the one to search for"),
    10: ("Mixed:\n \t trailing and leading spaces on a second line.",
         "Mixed: trailing and leading spaces on a second line."),
}
# Answers with nothing for the search to stumble on, which matched before the fix.
CONTROLS = {7, 9}

# Answers that test the pattern's own characters, not spacing.
LITERALS = {
    20: "Over 50% agreed with the change.",
    21: "Over 500 agreed with the change.",
    22: r"The file sat in C:\temp\new on the shared drive.",
    23: "The column was named row_id in the export.",
    24: "The column was named rowXid in the export.",
    25: f"Bonjour{NNBSP}! Le programme était utile.",
}


def _value_id(i: int) -> int:
    return 1920000 + i


@pytest.fixture
def answers(db_session):
    db = db_session
    db.add_all([
        Project(id=PROJECT, user_id=1, name="Spacing"),
        Dataset(id=DATASET, project_id=PROJECT, name="Survey"),
        DatasetColumn(
            id=COLUMN, dataset_id=DATASET, column_code="Q1", column_name="Q1",
            column_text="What did you think?", column_type=ColumnType.OPEN_TEXT,
            sequence_order=0, display_order=0,
        ),
    ])
    db.flush()
    stored = {i: s for i, (s, _shown) in ANSWERS.items()} | LITERALS
    for i, text in stored.items():
        db.add(DatasetRow(id=192000 + i, dataset_id=DATASET, row_identifier=f"R{i:03d}"))
        db.add(DatasetValue(id=_value_id(i), row_id=192000 + i, column_id=COLUMN, value_text=text))
    db.flush()
    return db


def _texts(db, search):
    return list_texts(
        project_id=PROJECT, column_ids=str(COLUMN), dataset_ids=None,
        hide_empty=True, record_id=None, search=search, sort_by="column_asc",
        random_seed=None, quoted_only=False, limit=TEXT_PAGE_SIZE, offset=0,
        user=db.get(User, 1), db=db,
    )


def _found(db, search) -> set[int]:
    res = _texts(db, search)
    ids = {t.dataset_value_id for t in res.texts}
    assert res.total_texts == len(ids), "the total and the page disagree"
    return ids


def _cmdk(db, q):
    return asyncio.run(search_study(
        PROJECT, q=q, types="text", limit=50, full_type=None, quoted=None,
        user=db.get(User, 1), db=db,
    ))


# The 29 characters Python's `str.isspace` calls spacing — Unicode's White_Space
# property plus the four information separators U+001C–U+001F. Written out by hand:
# `frontend/src/lib/search-text.test.ts` holds the SAME literal ranges for the
# client's fold, so the two sides are pinned to one list rather than to each other.
SPACING_RANGES = [(0x09, 0x0D), (0x1C, 0x20), (0x85, 0x85), (0xA0, 0xA0), (0x1680, 0x1680),
                  (0x2000, 0x200A), (0x2028, 0x2029), (0x202F, 0x202F), (0x205F, 0x205F),
                  (0x3000, 0x3000)]
SPACING = {chr(c) for lo, hi in SPACING_RANGES for c in range(lo, hi + 1)}


class TestTheSpacingIsTheListedSet:
    def test_the_list_is_what_python_calls_spacing(self):
        assert len(SPACING) == 29
        assert {chr(c) for c in range(0x110000) if chr(c).isspace()} == SPACING

    def test_the_fold_folds_exactly_the_list(self):
        folded = {chr(c) for c in range(0x110000) if fold_spacing(f"a{chr(c)}b") == "a b"}
        assert folded == SPACING


class TestTheSqlFoldIsThePythonFold:
    """The registered function, called THROUGH SQLite, against an independent regex."""

    def _sql(self, db, s):
        text_search._register_fold(db)
        fold = getattr(func, text_search.FOLD_FUNCTION)
        return db.execute(select(fold(literal(s)))).scalar_one()

    @staticmethod
    def _python(s):
        # An independent spelling of the fold: `re`'s `\s` on a str is `isspace`.
        return re.sub(r"\s+", " ", s).strip()

    def test_null_stays_null(self, db_session):
        text_search._register_fold(db_session)
        fold = getattr(func, text_search.FOLD_FUNCTION)
        assert db_session.execute(select(fold(literal(None)))).scalar_one() is None

    # The hand-written list, plus characters that LOOK like spacing and are not
    # (zero-width space, word joiner, the byte-order mark), which must survive.
    ISSPACE = sorted(SPACING) + ["​", "⁠", "﻿"]

    def test_every_whitespace_character_alone_and_in_a_run(self, db_session):
        for ch in self.ISSPACE:
            for s in (f"a{ch}b", f"a{ch}{ch} {ch}b", f"{ch}a", f"a{ch}"):
                assert self._sql(db_session, s) == self._python(s), repr(s)

    def test_seeded_random_strings(self, db_session):
        rng = random.Random(1920)
        alphabet = ["a", "b", "é", "\\", "%", "_", *self.ISSPACE]
        checked = 0
        for _ in range(400):
            s = "".join(rng.choice(alphabet) for _ in range(rng.randint(0, 24)))
            assert self._sql(db_session, s) == self._python(s), repr(s)
            checked += 1
        assert checked == 400


class TestACopiedPhraseFindsItsAnswer:
    @pytest.mark.parametrize("i", sorted(ANSWERS))
    def test_the_whole_answer_as_copied(self, answers, i):
        assert _found(answers, ANSWERS[i][1]) == {_value_id(i)}

    @pytest.mark.parametrize("phrase, i", [
        ("the program. The staff", 1),
        ("Tuesdays. The sessions ran", 2),
        ("Columns of text", 3),
        ("spaces after each", 4),
        ("non breaking space", 5),
        ("endings may survive", 6),
        ("Mixed: trailing", 10),
    ])
    def test_a_phrase_across_the_spacing(self, answers, phrase, i):
        assert _found(answers, phrase) == {_value_id(i)}

    def test_the_fixture_discriminates(self, answers):
        # Every non-control answer must hold spacing a plain-space phrase cannot
        # equal, or the cases above certify nothing.
        for i, (stored, shown) in ANSWERS.items():
            assert (shown in stored) == (i in CONTROLS), i

    def test_a_trailing_space_picked_up_by_the_selection(self, answers):
        assert _found(answers, "the one to search for ") == {_value_id(9)}
        assert _found(answers, "  the one to search for") == {_value_id(9)}

    def test_words_in_order_but_not_together_do_not_match(self, answers):
        # Each phrase's words occur in answer 1 IN THIS ORDER, so they pass the
        # in-order pre-check; the phrase itself is not there. The pre-check is a
        # necessary condition only — the folded phrase decides.
        assert _found(answers, "first paragraph program") == set()
        assert _found(answers, "staff kind") == set()

    def test_words_out_of_order_do_not_match(self, answers):
        assert _found(answers, "staff program") == set()
        assert _found(answers, "kind helpful") == set()

    def test_a_narrow_no_break_space_typed_as_a_space(self, answers):
        assert _found(answers, "Bonjour !") == {_value_id(25)}

    def test_ascii_case_still_folds(self, answers):
        assert _found(answers, "THE STAFF WERE") == {_value_id(1)}

    def test_a_search_of_nothing_but_spacing_narrows_nothing(self, answers):
        everything = _found(answers, None)
        assert len(everything) == len(ANSWERS) + len(LITERALS)
        assert _found(answers, " \t ") == everything


class TestThePatternCharactersAreLiteral:
    def test_percent(self, answers):
        assert _found(answers, "50%") == {_value_id(20)}

    def test_underscore(self, answers):
        assert _found(answers, "row_id") == {_value_id(23)}

    def test_backslash(self, answers):
        # Before #1920 the backslash was not escaped, so `\t` here meant a literal
        # "t" and the path was never found.
        assert _found(answers, r"C:\temp") == {_value_id(22)}
        assert _found(answers, r"in C:\temp\new on") == {_value_id(22)}


class TestCmdKFindsTheSameAnswers:
    @pytest.mark.parametrize("i", sorted(ANSWERS))
    def test_the_whole_answer_as_copied(self, answers, i):
        res = _cmdk(answers, ANSWERS[i][1])
        assert res.text.count == 1
        assert [item.id for item in res.text.items] == [_value_id(i)]

    def test_a_query_of_nothing_but_spacing_finds_no_answer(self, answers):
        assert _cmdk(answers, "   ").text.count == 0

    def test_a_percent_is_literal_here_too(self, answers):
        assert [item.id for item in _cmdk(answers, "50%").text.items] == [_value_id(20)]


class TestTheHelper:
    def test_an_empty_term_is_no_clause(self, db_session):
        assert text_contains(db_session, DatasetValue.value_text, "") is None
        assert text_contains(db_session, DatasetValue.value_text, f" {NBSP}\n") is None

    def test_fold_spacing(self):
        assert fold_spacing(f"  a\n\n b{NBSP}\tc ") == "a b c"
