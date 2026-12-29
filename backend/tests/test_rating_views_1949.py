"""The Ratings page's three views (#1949), and #2112's half-rated group.

`test_rating_queue.py` owns WHAT may reach the page (the five filters, the grain,
the order). This file owns what each view then says: which entries are rated, what
an entry shows, the counts, the search, the second looks and the next page.

🔴 **The caller sits BETWEEN two colleagues' ids** (`magnitude-coding.md` §4, and its
mirror): the unique index is keyed `(segment, code, user)`, so a read that lost its
coder clause meets the lowest id first and the highest last. A `.first()` is right by
luck for a caller who is the lowest; a dict built from the rows, which keeps the LAST,
is right by luck for one who is the highest — a mutant survived this file that way.

🔴 **The scale is −1…+1, so ZERO is interior:** "holds a rating" and "has another
number" are both questions a truthiness test answers wrongly about 0.
"""

from itertools import product

import pytest
from fastapi import HTTPException

from app.models.code import Code
from app.models.code_application import CodeApplication
from app.models.conversation import Conversation
from app.models.dataset import ColumnType, Dataset, DatasetColumn, DatasetRow, DatasetValue
from app.models.document import Document
from app.models.project import Project
from app.models.segment import Segment
from app.models.segment_group import SegmentGroup
from app.models.user import User
from app.routers.coding import get_rating_queue, set_code_magnitude
from app.schemas.coding import MagnitudeValueUpdate
from app.services.coding_layers import CONSENSUS_ORIGIN
from app.services.rating_queue import (
    RATING_VIEW_PATTERN, RATING_VIEWS, RatingQueueError, build_rating_queue,
)
from app.services.segment_groups import GROUP_RATING_CONFLICT, merge_unit_rating

PID = 970
COLLEAGUE = 11
CODER = 12
LATER_COLLEAGUE = 13

SUPPORT = 971
PACING = 972
RETIRED = 973    # scaled, inactive
CLEARED = 974    # active, its scale taken off
UNIVERSAL = 975

ALONE = 9700
FIRST, SECOND = 9701, 9702        # a group of two
PARA = 9710


def _code(cid, name, numeric, *, scale=True, active=True, universal=False):
    return Code(
        id=cid, project_id=PID, name=name, numeric_id=numeric,
        is_active=active, is_universal=universal,
        magnitude_min=-1.0 if scale else None, magnitude_max=1.0 if scale else None,
        magnitude_step=0.5 if scale else None,
    )


@pytest.fixture
def corpus(db_session):
    db = db_session
    db.add_all([
        User(id=COLLEAGUE, username="colleague", password_hash=None),
        User(id=CODER, username="coder", password_hash=None),
        User(id=LATER_COLLEAGUE, username="later", password_hash=None),
        Project(id=PID, name="Ratings", user_id=1),
    ])
    db.flush()
    db.add_all([
        Conversation(id=PID, project_id=PID, name="Interview one"),
        Document(id=PID, project_id=PID, name="Workplan",
                 source_filename="workplan.docx", source_format="docx"),
        Dataset(id=PID, project_id=PID, name="Staff survey"),
    ])
    db.flush()
    db.add_all([
        SegmentGroup(id=PID, conversation_id=PID),
        DatasetColumn(id=PID, dataset_id=PID, column_text="What changed?", column_name="changed",
                      column_type=ColumnType.OPEN_TEXT, sequence_order=0),
        *[DatasetRow(id=PID + i, dataset_id=PID, row_identifier=f"R{i:04d}") for i in range(3)],
    ])
    db.flush()
    db.add_all([
        Segment(id=ALONE, conversation_id=PID, sequence_order=0, text="alone here"),
        Segment(id=FIRST, conversation_id=PID, sequence_order=1, text="the first half",
                group_id=PID, start_time=10.0, end_time=14.0),
        Segment(id=SECOND, conversation_id=PID, sequence_order=2, text="a mentor’s second\nhalf",
                group_id=PID, start_time=14.0, end_time=21.0),
        # Hidden, and still in the group: a merge leaves its originals there.
        Segment(id=9703, conversation_id=PID, sequence_order=3, text="gone away",
                group_id=PID, merged_into_id=ALONE),
        Segment(id=PARA, document_id=PID, sequence_order=0, text="a paragraph"),
        _code(SUPPORT, "Support", 2), _code(PACING, "Pacing", 3),
        _code(RETIRED, "Retired", 4, active=False), _code(CLEARED, "Cleared", 5, scale=False),
        _code(UNIVERSAL, "Unclear", 1, scale=False, universal=True),
        *[DatasetValue(id=PID + i, row_id=PID + i, column_id=PID, value_text=f"answer {i}")
          for i in range(3)],
    ])
    db.flush()
    return db


def _apply(db, *, segment=None, value=None, code=SUPPORT, user=CODER,
           rating=None, conflict=None, origin="human"):
    db.add(CodeApplication(
        segment_id=segment, dataset_value_id=value, code_id=code, user_id=user,
        magnitude=rating, magnitude_conflict=conflict, origin=origin,
    ))
    db.flush()


def _ask(db, view="all", **kw):
    return build_rating_queue(db, PID, CODER, view=view, **kw)


def _ids(queue):
    return [e.segment_id or e.dataset_value_id for e in queue.entries]


def _rate(db, segment_id, value, code=SUPPORT):
    set_code_magnitude(
        segment_id, code, MagnitudeValueUpdate(magnitude=value), user=db.get(User, CODER), db=db,
    )


def _mixed(db):
    """Unrated and rated entries in both arms, two codes: 4 unrated, 4 rated."""
    _apply(db, segment=ALONE)
    _apply(db, segment=ALONE, code=PACING, rating=1.0)
    _apply(db, segment=FIRST, rating=0.0)
    _apply(db, segment=SECOND)
    _apply(db, segment=PARA, rating=-1.0)
    _apply(db, segment=PARA, code=PACING)
    _apply(db, value=PID)
    _apply(db, value=PID + 1, rating=0.5)
    _apply(db, value=PID + 2, code=PACING)


# ───────────────────────── 1. #2112: a group is rated when any member is ───────


class TestAHalfRatedGroup:
    @pytest.mark.parametrize("rated, unrated", [(FIRST, SECOND), (SECOND, FIRST)])
    def test_it_is_rated_and_shown_whole(self, corpus, rated, unrated):
        """🔴 The rating is 0: a truthiness test would call this group unrated."""
        _apply(corpus, segment=rated, rating=0.0)
        _apply(corpus, segment=unrated)
        assert _ask(corpus, "unrated").entries == ()
        (entry,) = _ask(corpus, "rated").entries
        assert (entry.rated, entry.rating) == (True, 0.0)
        assert entry.n_targets == 2, "the rating reaches the unrated member too"
        assert entry.text == "the first half\na mentor’s second\nhalf"
        assert (entry.start_time, entry.end_time) == (10.0, 21.0)
        assert entry.segment_id == FIRST, "named by the group, not by which member is rated"

    def test_a_group_with_ONE_coded_member_is_shown_whole_and_can_be_rated(self, corpus):
        """The words are the group's, the reach is the coder's own codings — and
        the name on the entry has to be an address the commit door accepts."""
        _apply(corpus, segment=SECOND)
        (entry,) = _ask(corpus, "unrated").entries
        assert entry.segment_id == FIRST
        assert entry.text.startswith("the first half\n")
        assert entry.n_targets == 1
        _rate(corpus, entry.segment_id, 0.5)
        (after,) = _ask(corpus, "rated").entries
        assert (after.segment_id, after.rating) == (FIRST, 0.5)

    def test_rating_it_keeps_one_entry_with_one_name(self, corpus):
        _apply(corpus, segment=FIRST)
        _apply(corpus, segment=SECOND)
        (before,) = _ask(corpus, "unrated").entries
        _rate(corpus, before.segment_id, 1.0)
        (after,) = _ask(corpus, "rated").entries
        assert (before.segment_id, before.n_targets) == (after.segment_id, after.n_targets)

    def test_an_entry_carries_ALL_its_words(self, corpus):
        """#2116 — cut at 400 characters a segment, with no sign of it: a coder rated what they
        had not seen the end of. The long one is a group's FIRST segment, so the later one's words
        have to survive it too."""
        long = "a sentence about support. " * 60
        corpus.get(Segment, FIRST).text = long
        corpus.get(DatasetValue, PID).value_text = long
        _apply(corpus, segment=FIRST)
        _apply(corpus, value=PID)
        segment, answer = _ask(corpus).entries
        assert segment.text == f"{long}\na mentor’s second\nhalf"
        assert answer.text == long

    def test_the_SQL_and_merge_unit_rating_agree_on_every_group_of_three(self, corpus):
        """🔴 The page's queries restate `merge_unit_rating` as SQL (rated, two
        different numbers), so the two are held equal over EVERY combination of
        three members' ratings — unrated, −1, 0 and +1 — not over examples."""
        db = corpus
        combos = list(product([None, -1.0, 0.0, 1.0], repeat=3))
        for g, combo in enumerate(combos):
            gid = 20_000 + g
            db.add(SegmentGroup(id=gid, conversation_id=PID))
            db.flush()
            for k, rating in enumerate(combo):
                sid = 30_000 + g * 3 + k
                db.add(Segment(id=sid, conversation_id=PID, sequence_order=100 + g * 3 + k,
                               text="t", group_id=gid))
                db.flush()
                _apply(db, segment=sid, rating=rating)

        def folded(combo):
            unit = None
            for rating in combo:
                unit = merge_unit_rating(unit, rating)
            return unit

        expected = [folded(c) for c in combos]
        everything = _ask(db, limit=200)
        assert [e.rated for e in everything.entries] == [u is not None for u in expected]
        assert [e.rating for e in everything.entries] == [
            None if u is GROUP_RATING_CONFLICT else u for u in expected]
        flagged = {30_000 + g * 3 for g, u in enumerate(expected) if u is GROUP_RATING_CONFLICT}
        assert set(_ids(_ask(db, second_look=True, limit=200))) == flagged
        assert len(flagged) == everything.second_looks.all > 0


# ───────────────────────── 2. the views and their counts ───────────────────────


class TestTheViewsAndTheirCounts:
    def test_unrated_and_rated_are_the_two_halves_of_all(self, corpus):
        _mixed(corpus)
        unrated, rated, everything = (_ask(corpus, v) for v in RATING_VIEWS)

        def keys(queue):
            return [(e.target_kind, e.segment_id or e.dataset_value_id, e.code_id)
                    for e in queue.entries]
        assert len(keys(unrated)) == len(keys(rated)) == 4
        assert not set(keys(unrated)) & set(keys(rated))
        assert set(keys(everything)) == set(keys(unrated)) | set(keys(rated))
        assert (unrated.total, rated.total, everything.total) == (4, 4, 8)
        assert not any(e.rated for e in unrated.entries) and all(e.rated for e in rated.entries)

    def test_every_view_answers_the_same_counts(self, corpus):
        _mixed(corpus)
        for view in RATING_VIEWS:
            queue = _ask(corpus, view)
            assert vars(queue.counts) == {"unrated": 4, "rated": 4, "all": 8}

    def test_the_counts_follow_the_CODE_and_the_menu_does_not(self, corpus):
        _mixed(corpus)
        queue = _ask(corpus, "rated", code_id=PACING)
        assert vars(queue.counts) == {"unrated": 2, "rated": 1, "all": 3}
        assert queue.total == 1
        assert queue.per_code == _ask(corpus, "unrated").per_code
        assert [(c.code_name, c.outstanding, c.rated) for c in queue.per_code] == [
            ("Pacing", 2, 1), ("Support", 2, 3)]

    def test_the_menu_lists_a_code_with_NOTHING_waiting(self, corpus):
        _apply(corpus, segment=ALONE)
        _apply(corpus, segment=ALONE, code=PACING, rating=0.0)
        assert [(c.code_name, c.outstanding, c.rated) for c in _ask(corpus, "unrated").per_code] == [
            ("Support", 1, 0), ("Pacing", 0, 1)]

    def test_a_search_moves_the_menus_numbers_and_never_its_codes(self, corpus):
        _mixed(corpus)
        queue = _ask(corpus, search="paragraph")
        assert vars(queue.counts) == {"unrated": 1, "rated": 1, "all": 2}
        assert {(c.code_name, c.outstanding, c.rated) for c in queue.per_code} == {
            ("Pacing", 1, 0), ("Support", 0, 1)}
        nothing = _ask(corpus, search="zebra")
        assert (nothing.total, nothing.entries) == (0, ())
        assert {c.code_name for c in nothing.per_code} == {"Pacing", "Support"}

    def test_the_route_accepts_exactly_the_three_views(self, corpus):
        import re
        assert all(re.search(RATING_VIEW_PATTERN, v) for v in RATING_VIEWS)
        assert not re.search(RATING_VIEW_PATTERN, "unrated!")
        with pytest.raises(RatingQueueError):
            _ask(corpus, "everything")


# ───────────────────────── 3. the search ───────────────────────────────────────


class TestTheSearch:
    @pytest.mark.parametrize("term, found", [
        ("second half", [FIRST]),        # across the stored line break
        ("mentor's", [FIRST]),           # a typed apostrophe, a curly one stored
        ("first", [FIRST]),              # in the segment this coder did NOT code
        ("gone", []),                    # in a hidden segment of the group
        ("ALONE", [ALONE]),
        ("answer 1", [PID + 1]),         # the other arm
        ("%", []),                       # a character, never a wildcard
        ("   ", [ALONE, FIRST, PID + 1]),  # nothing typed is no search
    ])
    def test_it_reads_every_word_an_entry_shows(self, corpus, term, found):
        _apply(corpus, segment=ALONE)
        _apply(corpus, segment=SECOND)
        _apply(corpus, value=PID + 1)
        queue = _ask(corpus, search=term)
        assert _ids(queue) == found
        assert queue.total == len(found)


# ───────────────────────── 4. ratings that need a second look (D432) ───────────


class TestSecondLooks:
    def _plant(self, db):
        _apply(db, segment=FIRST, rating=1.0)
        _apply(db, segment=SECOND, rating=0.0)              # two numbers on one group
        _apply(db, segment=ALONE, rating=1.0, conflict=0.0)  # a merged copy said 0
        _apply(db, segment=PARA, conflict=0.0)               # …and here nothing is rated
        _apply(db, value=PID, rating=0.5, conflict=-1.0)
        _apply(db, value=PID + 1, rating=0.5)                # nothing to look at

    def test_each_kind_says_which_it_is(self, corpus):
        self._plant(corpus)
        said = {
            (e.segment_id or e.dataset_value_id):
                (e.rated, e.rating, e.group_ratings, e.other_copy_ratings)
            for e in _ask(corpus).entries
        }
        assert said == {
            FIRST: (True, None, (0.0, 1.0), ()),
            ALONE: (True, 1.0, (), (0.0,)),
            PARA: (False, None, (), (0.0,)),
            PID: (True, 0.5, (), (-1.0,)),
            PID + 1: (True, 0.5, (), ()),
        }

    def test_they_are_counted_by_view_and_can_be_asked_for_alone(self, corpus):
        self._plant(corpus)
        for view, ids in (("rated", [ALONE, FIRST, PID]), ("unrated", [PARA]),
                          ("all", [ALONE, FIRST, PARA, PID])):
            queue = _ask(corpus, view, second_look=True)
            assert _ids(queue) == ids
            assert queue.total == len(ids)
            assert vars(queue.second_looks) == {"unrated": 1, "rated": 3, "all": 4}
            assert vars(queue.counts) == {"unrated": 1, "rated": 4, "all": 5}, "not narrowed"

    def test_choosing_a_number_settles_both_kinds(self, corpus):
        self._plant(corpus)
        _rate(corpus, FIRST, 1.0)
        _rate(corpus, ALONE, 1.0)      # the same number again
        assert _ids(_ask(corpus, "rated", second_look=True)) == [PID]


# ───────────────────────── 5. ratings that are counted, not listed (D433) ──────


class TestNotRatable:
    def test_ratings_on_a_retired_or_unscaled_code_are_counted_by_code(self, corpus):
        _apply(corpus, segment=ALONE, code=RETIRED, rating=0.0)
        _apply(corpus, value=PID, code=RETIRED, rating=1.0)
        _apply(corpus, segment=PARA, code=RETIRED)             # unrated: nothing kept
        _apply(corpus, segment=FIRST, code=CLEARED, rating=1.0)
        _apply(corpus, segment=SECOND, code=CLEARED, rating=1.0)   # the same act
        _apply(corpus, segment=PARA, code=CLEARED, rating=1.0, user=COLLEAGUE)
        _apply(corpus, segment=ALONE, code=UNIVERSAL, rating=1.0)
        _apply(corpus, segment=9703, code=CLEARED, rating=1.0)     # a hidden segment
        for ask in ({}, {"code_id": SUPPORT}, {"search": "zebra"}):
            queue = _ask(corpus, **ask)
            assert queue.entries == () and queue.per_code == ()
            assert [vars(c) for c in queue.not_ratable] == [
                {"code_id": CLEARED, "code_name": "Cleared", "ratings": 1,
                 "is_active": True, "has_scale": False},
                {"code_id": RETIRED, "code_name": "Retired", "ratings": 2,
                 "is_active": False, "has_scale": True},
            ]

    def test_a_ratable_code_is_never_among_them(self, corpus):
        _mixed(corpus)
        assert _ask(corpus).not_ratable == ()


# ───────────────────────── 6. the next page ────────────────────────────────────


class TestTheNextPage:
    def _walk(self, db, limit, **kw):
        """Every page in turn, through the ENDPOINT, by the token each hands out."""
        pages, after = [], None
        while True:
            out = get_rating_queue(PID, limit=limit, after=after, user=db.get(User, CODER),
                                   db=db, **kw)
            pages.append([(e.target_kind, e.segment_id or e.dataset_value_id, e.code_id)
                          for e in out.entries])
            assert out.truncated is (out.next_after is not None)
            if out.next_after is None:
                return pages
            after = out.next_after
            assert len(pages) < 20

    @pytest.mark.parametrize("view, n", [("all", 8), ("rated", 4)])
    @pytest.mark.parametrize("limit", [1, 2, 3, 5, 8, 50])
    def test_the_pages_are_the_list_cut_up(self, corpus, view, n, limit):
        """Every size: a page can end inside an arm, between the two, and between
        two codes on one segment."""
        _mixed(corpus)
        (whole,) = self._walk(corpus, 50, view=view)
        pages = self._walk(corpus, limit, view=view)
        assert sum(pages, []) == whole
        assert len(whole) == n
        assert all(len(p) == limit for p in pages[:-1])

    def test_segments_sharing_a_position_are_not_skipped(self, corpus):
        """Nothing in the schema makes `sequence_order` unique, so the order
        carries the ids: without them a page starting after one skips its equal."""
        for sid in (9721, 9722, 9723):
            corpus.add(Segment(id=sid, conversation_id=PID, sequence_order=50, text="t"))
            corpus.flush()
            _apply(corpus, segment=sid, rating=1.0)
        assert [p[0][1] for p in self._walk(corpus, 1, view="rated")] == [9721, 9722, 9723]

    def test_an_entry_that_leaves_the_list_shifts_nothing(self, corpus):
        """By position, clearing the first rating would skip the third entry."""
        for sid in (ALONE, FIRST, PARA):
            _apply(corpus, segment=sid, rating=1.0)
        first = _ask(corpus, "rated", limit=2)
        assert _ids(first) == [ALONE, FIRST]
        _rate(corpus, FIRST, None)
        assert _ids(_ask(corpus, "rated", limit=2, after=first.next_after)) == [PARA]

    def test_the_unrated_view_has_no_next_page(self, corpus):
        _mixed(corpus)
        queue = _ask(corpus, "unrated", limit=1)
        assert queue.truncated is True
        assert queue.next_after is None
        with pytest.raises(RatingQueueError):
            _ask(corpus, "unrated", after=_ask(corpus, limit=1).next_after)

    @pytest.mark.parametrize("token", ["", "x.1.2.3", "s.1.2", "v.1.2.x", "s.1.2.3.4.5.6"])
    def test_a_token_that_is_not_a_place_is_refused(self, corpus, token):
        with pytest.raises(HTTPException) as exc:
            get_rating_queue(PID, view="all", after=token, user=corpus.get(User, CODER), db=corpus)
        assert exc.value.status_code == 400


# ───────────────────────── 7. your own only ────────────────────────────────────


def test_a_colleagues_codings_change_NOTHING_in_the_answer(corpus):
    """🔴 The whole answer, before and after two colleagues and the consensus layer
    rate everything: entries, words, counts, menu, second looks, not-ratable."""
    db = corpus
    _mixed(db)
    _apply(db, segment=ALONE, code=CLEARED, rating=1.0)

    def answers():
        return [
            get_rating_queue(PID, view=v, second_look=s, user=db.get(User, CODER), db=db).model_dump()
            for v in RATING_VIEWS for s in (False, True)
        ]
    before = answers()
    for user, origin in (
        (COLLEAGUE, "human"), (LATER_COLLEAGUE, "human"), (1, CONSENSUS_ORIGIN),
    ):
        for code in (SUPPORT, PACING, RETIRED, CLEARED):
            for sid in (ALONE, FIRST, SECOND, PARA):
                _apply(db, segment=sid, code=code, user=user, origin=origin,
                       rating=-0.5, conflict=0.5)
            for vid in range(PID, PID + 3):
                _apply(db, value=vid, code=code, user=user, origin=origin,
                       rating=-0.5, conflict=0.5)
    assert answers() == before


def test_the_counts_do_not_read_the_projects_other_answers(corpus):
    """🔴 Scoped through the dataset, the answers' counts walked every cell of the
    project and every coder's codings of it (1.6 s against 0.7 s on 600,000).
    SQLite's own work is counted, so a machine's speed cannot pass or fail it."""
    db = corpus
    _mixed(db)

    def work():
        conn = db.connection().connection.driver_connection
        ticks = [0]

        def tick():
            ticks[0] += 1
            return 0
        conn.set_progress_handler(tick, 100)
        try:
            assert _ask(db, "unrated").total == 4
        finally:
            conn.set_progress_handler(None, 100)
        return ticks[0]

    before = work()
    db.add_all([DatasetRow(id=5000 + i, dataset_id=PID, row_identifier=f"X{i}") for i in range(3000)])
    db.flush()
    db.add_all([DatasetValue(id=5000 + i, row_id=5000 + i, column_id=PID, value_text="x")
                for i in range(3000)])
    db.flush()
    db.add_all([CodeApplication(dataset_value_id=5000 + i, code_id=SUPPORT, user_id=COLLEAGUE,
                                origin="human") for i in range(3000)])
    db.flush()
    assert work() < before * 2
