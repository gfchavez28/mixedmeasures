"""#1941 — a search typed with the keyboard's quote marks finds an answer written with
typographic ones.

Word, Outlook and phone keyboards write ’ for an apostrophe and “ ” for quotation marks by
default; a keyboard types ' and ". On screen the two look alike, so a researcher who typed
`didn't` to ask whether anyone said it read "no one" while answers held `didn’t`.

Measured before the fix (2026-12-10g, `/ux-audit`'s text-shapes fixture, row R11, on a
scratch install): Text Coding `didn't mind` → 0 texts, `didn’t mind` → 1, `it's fine` → 0;
Cmd+K's survey answers `didn't mind` → 0, `didn’t mind` → 1. A phrase COPIED from the screen
carried the curly form and was found; a TYPED one was not.

**The oracle is written here, not imported.** `QUOTE_MARKS` below is the list by hand, and
`_oracle_fold` folds with it and `re` — never with `text_search`'s own table — so a test
that agrees with the module is evidence, not a mirror. `frontend/src/lib/search-text.test.ts`
holds the same written list for the client's snippet and highlight.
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
from app.services.text_search import fold_search_text, text_contains

PROJECT = 19410
DATASET = 19411
COLUMN = 19412

# The marks a keyboard does not type and a word processor, a phone or a habit writes in
# place of ' and " — written out by hand, the same list as the client's test.
QUOTE_MARKS = {
    "'": [0x0060, 0x00B4, 0x02BC, 0x2018, 0x2019, 0x201A, 0x201B, 0x2032],
    '"': [0x201C, 0x201D, 0x201E, 0x201F, 0x2033],
}
_ORACLE_TABLE = {c: keyboard for keyboard, codes in QUOTE_MARKS.items() for c in codes}


def _oracle_fold(s: str) -> str:
    """The search's fold, spelled independently: quote marks, then `re`'s `\\s` (= isspace)."""
    return re.sub(r"\s+", " ", s.translate(_ORACLE_TABLE)).strip()


ANSWERS = {
    # R11 of the text-shapes fixture, verbatim.
    1: "She said “it’s fine to leave early” and the facilitator didn’t mind.",
    2: "I don´t think the bus was ever on time.",            # an acute accent as apostrophe
    3: "We couldn`t get childcare on Tuesdays.",             # a backtick as apostrophe
    4: "„Das war gut“, sagte sie über das Programm.",         # German quotation marks
    5: "The board‘s decision surprised everyone.",          # a left mark where an apostrophe goes
    6: "The staff didn't call back and it's \"fine\" now.",  # the keyboard's own marks
    7: "Weʼre moving to the evening slot.",                 # the modifier letter apostrophe
    8: "The word didnxt is a typo, not a contraction.",      # passes a wildcard, not the fold
    9: "She said “yes”\n\nand left before the end.",          # a curly pair before a blank line
}


def _value_id(i: int) -> int:
    return 1941000 + i


@pytest.fixture
def answers(db_session):
    db = db_session
    db.add_all([
        Project(id=PROJECT, user_id=1, name="Quotes"),
        Dataset(id=DATASET, project_id=PROJECT, name="Survey"),
        DatasetColumn(
            id=COLUMN, dataset_id=DATASET, column_code="Q1", column_name="Q1",
            column_text="What did you think?", column_type=ColumnType.OPEN_TEXT,
            sequence_order=0, display_order=0,
        ),
    ])
    db.flush()
    for i, text in ANSWERS.items():
        db.add(DatasetRow(id=194100 + i, dataset_id=DATASET, row_identifier=f"R{i:03d}"))
        db.add(DatasetValue(id=_value_id(i), row_id=194100 + i, column_id=COLUMN, value_text=text))
    db.flush()
    return db


def _found(db, search) -> set[int]:
    res = list_texts(
        project_id=PROJECT, column_ids=str(COLUMN), dataset_ids=None,
        hide_empty=True, record_id=None, search=search, sort_by="column_asc",
        random_seed=None, quoted_only=False, limit=TEXT_PAGE_SIZE, offset=0,
        user=db.get(User, 1), db=db,
    )
    ids = {t.dataset_value_id for t in res.texts}
    assert res.total_texts == len(ids), "the total and the page disagree"
    return ids


def _cmdk(db, q) -> set[int]:
    res = asyncio.run(search_study(
        PROJECT, q=q, types="text", limit=50, full_type=None, quoted=None,
        user=db.get(User, 1), db=db,
    ))
    ids = {item.id for item in res.text.items}
    assert res.text.count == len(ids)
    return ids


def _ids(*i: int) -> set[int]:
    return {_value_id(n) for n in i}


# A typed search, and the answers it must find. Every term here holds only the keyboard's
# ' and " (or none), as a search box typed on a keyboard does.
TYPED = [
    ("didn't mind", _ids(1)),          # the entry's measurement
    ("it's fine", _ids(1)),            # not 6: a " stands between its words there
    ('"it\'s fine to leave early"', _ids(1)),
    ("didn't", _ids(1, 6)),            # ONE word with a mark: the fold runs here too
    ("don't think", _ids(2)),
    ("couldn't get", _ids(3)),
    ('"Das war gut"', _ids(4)),
    ("board's decision", _ids(5)),
    ("we're moving", _ids(7)),
    ('"yes" and left', _ids(9)),       # a quote mark AND a blank line between the words
]


class TestATypedSearchFindsTypographicMarks:
    @pytest.mark.parametrize("term, expected", TYPED)
    def test_text_coding(self, answers, term, expected):
        assert _found(answers, term) == expected

    @pytest.mark.parametrize("term, expected", TYPED)
    def test_cmd_k(self, answers, term, expected):
        assert _cmdk(answers, term) == expected

    def test_the_fixture_discriminates(self, answers):
        # Before the fix a typed term found only answers holding it character for
        # character. Each case above must find an answer it could NOT have found that
        # way, or the case certifies nothing.
        for term, expected in TYPED:
            exact = {_value_id(i) for i, text in ANSWERS.items() if term.lower() in text.lower()}
            assert exact < expected, term

    def test_a_copied_curly_phrase_still_finds_its_answer(self, answers):
        assert _found(answers, "didn’t mind") == _ids(1)
        assert _cmdk(answers, "didn’t mind") == _ids(1)

    def test_a_curly_term_finds_the_keyboards_marks(self, answers):
        # The fold is on BOTH sides: a phrase copied from Word finds an answer typed
        # on a keyboard.
        assert _found(answers, "didn’t call back and it’s “fine”") == _ids(6)

    def test_a_mark_matches_a_mark_never_another_character(self, answers):
        # The pre-check reads a mark as any one character; the folded comparison
        # decides, so `didnxt` is not `didn't`.
        assert _value_id(8) not in _found(answers, "didn't")
        assert _found(answers, "didnxt") == _ids(8)

    def test_a_search_with_no_mark_is_unchanged(self, answers):
        assert _found(answers, "facilitator") == _ids(1)
        assert _found(answers, "the bus was") == _ids(2)


class TestTheShapeStaysCheap:
    """Each fold runs only where it can change the answer (`text_search`'s docstring).

    Measured (2026-12-11, `list_texts` on ONE column of 75,699 scratch answers — #1920's
    corpus plus five words holding marks, so `didn't` or `didn’t` is in nine answers of
    ten, the worst case for the pre-check; best of three, HEAD's clause → this one):
    no search 0.31 → 0.31 s · `staff` 0.37 → 0.37 · `kind every` 0.72 → 0.70 ·
    `didn't` 0.36 → 0.93 (finding 67,891 answers where the exact match found 53,689) ·
    `don't` 0.36 → 0.80 · `didn't mind` 0.72 → 0.90 (4,716 against 2,401) ·
    `it's fine` 0.18 → 0.69. The first build folded with `str.translate`: 4.3 s for
    `kind every` and 8.9 s for `didn't`; then the full fold for one word: 1.55 s.
    """

    def _sql(self, db, term) -> str:
        return str(text_contains(db, DatasetValue.value_text, term).compile(dialect=db.get_bind().dialect))

    def test_one_word_without_a_mark_is_the_plain_ilike(self, db_session):
        sql = self._sql(db_session, "staff")
        assert "mm_fold" not in sql and "LIKE" in sql

    @pytest.mark.parametrize("term", ["didn't", 'say"', "didn’t"])
    def test_one_word_with_a_mark_folds_only_the_marks(self, db_session, term):
        sql = self._sql(db_session, term)
        assert text_search.FOLD_QUOTES_FUNCTION in sql
        assert f"{text_search.FOLD_FUNCTION}(" not in sql

    @pytest.mark.parametrize("term", ["two words", "didn't mind"])
    def test_a_space_brings_the_whole_fold(self, db_session, term):
        assert text_search.FOLD_FUNCTION in self._sql(db_session, term)


class TestTheMarksAreTheListedSet:
    def test_the_fold_folds_exactly_the_list(self):
        folded = {}
        for c in range(0x110000):
            if chr(c) in "'\"":
                continue
            out = fold_search_text(f"a{chr(c)}b")
            if out in ("a'b", 'a"b'):
                folded[c] = out[1]
        assert folded == {c: keyboard for keyboard, codes in QUOTE_MARKS.items() for c in codes}

    def test_the_keyboards_marks_stay(self):
        assert fold_search_text("'\"") == "'\""


class TestTheSqlFoldsAreThePythonFolds:
    def test_seeded_random_strings(self, db_session):
        text_search._register_fold(db_session)
        fold = getattr(func, text_search.FOLD_FUNCTION)
        fold_quotes = getattr(func, text_search.FOLD_QUOTES_FUNCTION)
        rng = random.Random(1941)
        marks = [chr(c) for codes in QUOTE_MARKS.values() for c in codes]
        alphabet = ["a", "b", "'", '"', " ", "\n", " ", *marks]
        for _ in range(300):
            s = "".join(rng.choice(alphabet) for _ in range(rng.randint(0, 16)))
            assert db_session.execute(select(fold(literal(s)))).scalar_one() == _oracle_fold(s), repr(s)
            assert db_session.execute(select(fold_quotes(literal(s)))).scalar_one() == s.translate(_ORACLE_TABLE)

    def test_null_stays_null(self, db_session):
        text_search._register_fold(db_session)
        for name in (text_search.FOLD_FUNCTION, text_search.FOLD_QUOTES_FUNCTION):
            assert db_session.execute(select(getattr(func, name)(literal(None)))).scalar_one() is None


class TestTheWholeClauseAgreesWithTheOracle:
    """`text_contains` through SQLite, against `needle in haystack` on the oracle's folds.

    The pre-check is a NECESSARY condition only (`text-coding-read-path.md` §10): a
    pre-check that refused a curly answer for a straight term would drop it here, and
    one that let a wrong answer through is caught by the folded comparison after it.
    Terms are mostly cut from the answer itself, with marks and spacing swapped for
    look-alikes, so most cases SHOULD match — a test of nothing but misses would pass
    against a clause that never matches.
    """

    ALPHABET = ["a", "b", "c", " ", "\n", "\t", "'", '"', "%", "_", "\\",
                *[chr(c) for codes in QUOTE_MARKS.values() for c in codes]]

    def _variant(self, rng, s: str) -> str:
        out = []
        for ch in s:
            if ch in _ORACLE_TABLE or ch in "'\"":
                keyboard = _ORACLE_TABLE.get(ch, ch)
                out.append(rng.choice([keyboard, *map(chr, QUOTE_MARKS[keyboard])]))
            elif ch.isspace():
                out.append(rng.choice([" ", "  ", "\t", "\n"]))
            else:
                out.append(ch)
        return "".join(out)

    def test_seeded_random_pairs(self, db_session):
        rng = random.Random(19410)
        matched = checked = through_a_fold = 0
        for _ in range(600):
            stored = "".join(rng.choice(self.ALPHABET) for _ in range(rng.randint(1, 18)))
            if rng.random() < 0.8:
                a = rng.randint(0, len(stored))
                term = self._variant(rng, stored[a:rng.randint(a, len(stored))])
            else:
                term = "".join(rng.choice(self.ALPHABET) for _ in range(rng.randint(1, 5)))
            needle = _oracle_fold(term)
            if not needle:
                continue
            expected = needle in _oracle_fold(stored)
            clause = text_contains(db_session, literal(stored), term)
            got = bool(db_session.execute(select(clause)).scalar_one())
            assert got == expected, (stored, term)
            checked += 1
            matched += expected
            through_a_fold += expected and term.lower() not in stored.lower()
        # The population (measured at seed 19410: 411 checked, 317 matches, 129 of them
        # findable only through a fold): enough cases ran, enough matched, and enough of
        # the matches are ones a plain substring search misses.
        assert checked >= 350 and matched >= 250 and through_a_fold >= 100, (
            checked, matched, through_a_fold)
