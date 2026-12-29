"""The audit-trail page's request (ROADMAP row 65; D423–D427, accepted 2026-12-23).

What can go wrong here is quiet: a line that names the wrong interview reads as well as a right one, a
folded run that swallows an entry leaves no gap, and a blind coder's page that holds a colleague's act
looks like any other. So the tests ask for PROPERTIES over a log built to hold the hard cases: every
entry is on exactly one line whatever the page size (`TestEveryEntryIsSomewhere`), and a number that
changed hands names nothing (`TestANumberThatChangedHands`, one test per way a number is freed).

The words an edit replaced are `test_trail_words_2093.py`'s: its every door reads this page too.
"""

from __future__ import annotations

import ast
import json
import random
import time as clock
from datetime import datetime, timedelta

import pytest

from app.models.audit import AuditEntry
from app.models.code import Code
from app.models.conversation import Conversation
from app.models.dataset import ColumnType, Dataset, DatasetColumn
from app.models.document import Document
from app.models.excerpt import Excerpt
from app.models.observation import Observation
from app.models.participant import Participant
from app.models.project import Project
from app.models.segment import Segment
from app.models.user import User
from app.services import audit_trail_page as trail
from app.services.withdrawal_history import history_starts
from tests.guard_support import APP_DIR, app_files
from tests.test_merge_brings_back import client, ok  # noqa: F401 — the fixture
from tests.test_replaced_names_2052 import _import, _join, _project, _turns
from tests.test_trail_words_2093 import _calls

NOON = datetime(2026, 12, 1, 17, 0, 0)


@pytest.fixture
def log(db_session):
    """A project with one of each thing, and a writer of entries. `log.add` returns the entry's id."""
    db = db_session
    me, sam = User(username="Dana"), User(username="Sam")
    db.add_all([me, sam])
    db.flush()
    project, other = Project(name="P", user_id=me.id), Project(name="Other", user_id=me.id)
    db.add_all([project, other])
    db.flush()

    class Log:
        pass

    at = Log()
    at.db, at.pid, at.other, at.me, at.sam, at.t = db, project.id, other.id, me.id, sam.id, NOON

    def put(thing):
        db.add(thing)
        db.flush()
        return thing.id

    def add(action, entity_type, entity_id=None, /, *, user="me", at_=None, pid=None, **details):
        at.t = at_ or at.t + timedelta(seconds=1)
        return put(AuditEntry(
            timestamp=at.t, user_id={"me": at.me, "sam": at.sam, None: None}[user], action=action,
            entity_type=entity_type, entity_id=entity_id, project_id=pid or at.pid,
            details=json.dumps(details) if details else None))

    def interview(name, pid=None, **kw):
        return put(Conversation(name=name, project_id=pid or at.pid, **kw))

    def turn(cid=None, **kw):
        return put(Segment(conversation_id=cid, text="words", sequence_order=0, **kw))

    def code(name="Burnout", **kw):
        n = db.query(Code).count() + 1
        return put(Code(name=name, numeric_id=n, project_id=kw.pop("pid", at.pid), color="#112233", **kw))

    at.put, at.add, at.interview, at.turn, at.code = put, add, interview, turn, code
    at.page = lambda **kw: trail.read_page(db, at.pid, **kw)
    at.lines = lambda **kw: at.page(**kw).lines
    return at


def _source(line) -> str | None:
    thing = line.things.get("source")
    return thing and thing.name


# ── folding (D423) ───────────────────────────────────────────────────────────


class TestALongRunIsOneLine:
    def _coded(self, log, n, cid, **kw):
        turn, code = log.turn(cid), log.code()
        return [log.add("code_applied", "code_application", 1, segment_id=turn, code_id=code, **kw)
                for _ in range(n)]

    def test_three_acts_in_one_place_are_one_line_and_two_are_two(self, log):
        a, b = log.interview("One"), log.interview("Two")
        two, three = self._coded(log, 2, a), self._coded(log, 3, b)
        run, *singles = log.lines()
        assert (run.count, run.newest_id, run.oldest_id) == (3, three[-1], three[0])
        assert _source(run) == "Two" and run.details is None and run.since < run.at
        assert [(s.newest_id, s.count, _source(s)) for s in singles] == [
            (two[1], 1, "One"), (two[0], 1, "One")]

    @pytest.mark.parametrize("break_it", ["person", "action", "place", "day"])
    def test_a_run_ends_where_the_act_changes(self, log, break_it):
        a, b = log.interview("One"), log.interview("Two")
        turns, code = {c: log.turn(c) for c in (a, b)}, log.code()

        def act(second):
            changed = second and break_it
            log.add("code_removed" if changed == "action" else "code_applied", "code_application", 1,
                    user="sam" if changed == "person" else "me",
                    at_=log.t + timedelta(days=2) if changed == "day" and log.t < NOON + timedelta(days=1) else None,
                    segment_id=turns[b if changed == "place" else a], code_id=code)
        for second in (False, False, False, True, True, True):
            act(second)
        assert [line.count for line in log.lines()] == [3, 3]

    def test_a_day_is_the_readers_and_not_utcs(self, log, monkeypatch):
        """9 PM and 11 PM in New York are one evening, on either side of midnight UTC."""
        monkeypatch.setenv("TZ", "America/New_York")
        clock.tzset()
        try:
            for at in (datetime(2026, 12, 2, 2), datetime(2026, 12, 2, 4), datetime(2026, 12, 2, 4, 30)):
                log.add("created", "note", 1, at_=at)
            assert [line.count for line in log.lines()] == [3]
            log.add("created", "note", 1, at_=datetime(2026, 12, 2, 5, 1))        # 12:01 AM
            assert [line.count for line in log.lines()] == [1, 3]
        finally:
            monkeypatch.undo()
            clock.tzset()

    def test_a_run_says_only_what_every_act_in_it_shares(self, log):
        turn, one, two = log.turn(log.interview("One")), log.code("Burnout"), log.code("Pay")
        for code in (one, one, one):
            log.add("code_applied", "code_application", 1, segment_id=turn, code_id=code)
        assert log.lines()[0].things["code"].name == "Burnout"
        log.add("code_applied", "code_application", 1, segment_id=turn, code_id=two)
        (run,) = log.lines()
        assert "code" not in run.things and _source(run) == "One"

    def test_a_bulk_act_counts_its_codings(self, log):
        turns, code = [log.turn(log.interview("One"))], log.code()
        for _ in range(2):
            log.add("code_applied", "code_application", segment_id=turns[0], code_id=code)
        log.add("code_applied", "code_application", segment_ids=turns * 40, code_id=code, bulk=True)
        (run,) = log.lines()
        assert (run.count, run.codings) == (3, 42)
        assert log.lines(fold=False)[0].codings == 40


#: Every act of every action that has several, and one entry of its plain sentence, as the app writes them.
ACT_SAMPLES: dict[str, list[tuple[str | None, dict]]] = {
    "code.updated": [("renamed", {"name": "Pay"}), (None, {"name": "Pay", "color": "#112233"})],
    "code_category.updated": [("renamed", {"name": "Work"}), (None, {"color": "#112233"})],
    "conversation.updated": [("renamed", {"name": "One"}), (None, {"name": "One", "subject_id": "P01"})],
    "document.updated": [("renamed", {"name": "Letter"}), ("linked", {"participant_id": 7}),
                         ("unlinked", {"participant_id": None}), (None, {"name": "Letter", "participant_id": 7})],
    "observation.observation_update": [("renamed", {"name": "Lesson"}), (None, {"changed": ["description"]})],
    "segment.segment_updated": [
        ("speaker", {"old_speaker_id": 1, "new_speaker_id": 2}),
        (None, {"old_text": "a", "new_text": "b", "old_speaker_id": 1, "new_speaker_id": 2})],
    "speaker.speaker_role_updated": [("facilitator", {"is_facilitator": True}),
                                     ("participant", {"is_facilitator": False}), (None, {})],
    "memo.updated": [("restored", {"is_archived": False, "entity_type": "project", "entity_id": 1}),
                     (None, {"entity_type": "project", "entity_id": 1, "changed": ["content"]})],
    "metric_definition.computed": [("every", {"computed": 4, "error_count": 0}),
                                   (None, {"name": "Mean of Q4", "result_count": 1})],
    "dataset_column.set_missing_values": [("automatic", {"rules": None, "nulled_rows": 0}),
                                          ("none", {"rules": 0, "nulled_rows": 0}), (None, {"rules": 2})],
    "dataset.bulk_set_missing_values": [("automatic", {"columns": 3, "rules": None}),
                                        ("none", {"columns": 3, "rules": 0}), (None, {"columns": 3, "rules": 1})],
    "analysis_domain.moved_members": [
        ("added", {"source_domain_id": None, "target_domain_id": 5}),
        ("removed", {"source_domain_id": 5, "target_domain_id": None}),
        ("matching", {"source_domain_id": 5, "target_domain_id": 5}),
        (None, {"source_domain_id": 5, "target_domain_id": 6})],
    "project.project_import": [("merged", {"import_mode": "merge"}), ("replaced", {"import_mode": "overwrite"}),
                               (None, {"import_mode": "create_new"})],
}


class TestUnlikeActsAreNotOneLine:
    """#2235: a merge, an overwrite and a merge were "Imported project files 3 times"."""

    def test_the_samples_hold_every_act(self):
        assert {kind: {act for act, _ in samples if act} for kind, samples in ACT_SAMPLES.items()} == {
            kind: set(words) for kind, (words, _) in trail.ACTS.items()}

    @pytest.mark.parametrize("kind", ACT_SAMPLES)
    def test_three_of_each_are_a_line_each_and_say_which(self, log, kind):
        entity_type, action = kind.split(".")
        for _, details in ACT_SAMPLES[kind]:
            for _ in range(3):
                log.add(action, entity_type, **details)
        assert [(line.act, line.count) for line in reversed(log.lines())] == [
            (act, 3) for act, _ in ACT_SAMPLES[kind]]
        assert {line.details is None for line in log.lines()} == {True}      # the word is all a run says

    @pytest.mark.parametrize("kind", ACT_SAMPLES)
    def test_taking_turns_they_are_never_joined(self, log, kind):
        entity_type, action = kind.split(".")
        for _, details in ACT_SAMPLES[kind] * 3:
            log.add(action, entity_type, **details)
        assert [(line.act, line.count) for line in reversed(log.lines())] == [
            (act, 1) for act, _ in ACT_SAMPLES[kind] * 3]

    def test_an_entry_that_cannot_be_read_has_its_plain_sentence(self, log):
        for kind in ACT_SAMPLES:
            entity_type, action = kind.split(".")
            log.add(action, entity_type)
        assert {line.act for line in log.lines()} == {None}

    def test_five_imported_interviews_are_one_line_and_none_is_its_place(self, log):
        for n in range(5):
            cid = log.interview(f"Interview {n}")
            log.add("imported", "conversation", cid, name=f"Interview {n}")
        (run,) = log.lines()
        assert run.count == 5 and run.things == {}


class TestEveryEntryIsSomewhere:
    """Whatever the page size and wherever the reading stops, each entry is on exactly one line, in
    order; and opening a line gives exactly the entries it counts."""

    @pytest.fixture
    def busy(self, log):
        rng = random.Random(65)
        turns = [log.turn(log.interview(f"I{n}")) for n in range(3)]
        codes = [log.code(f"C{n}") for n in range(2)]
        ids = []
        while len(ids) < 700:
            user, turn, code = rng.choice(["me", "sam"]), rng.choice(turns), rng.choice(codes)
            action, kind = rng.choice([("code_applied", "code_application"), ("created", "note"),
                                       ("updated", "memo")])
            for _ in range(rng.choice([1, 1, 2, 3, 40])):
                ids.append(log.add(action, kind, 1, user=user, segment_id=turn, code_id=code))
        return log, ids

    @pytest.mark.parametrize("sizes", [
        {"lines": 50}, {"lines": 1}, {"lines": 7, "max_read": 10}, {"lines": 200, "max_read": 300},
        {"lines": 5, "fold": False}, {"lines": 9, "kind": "coding"},
    ], ids=str)
    def test_the_pages_hold_every_entry_once(self, busy, sizes):
        log, ids = busy
        if sizes.get("kind"):
            ids = [i for (i,) in log.db.query(AuditEntry.id).filter(
                AuditEntry.entity_type == "code_application").order_by(AuditEntry.id)]
        lines, before, pages = [], None, 0
        while True:
            page = log.page(before=before, **sizes)
            lines += page.lines
            pages += 1
            if page.next_before is None:
                break
            assert before is None or page.next_before < before
            before = page.next_before
        assert sum(line.count for line in lines) == len(ids)
        assert pages > 1 or sizes["lines"] >= 50
        edges = [i for line in lines for i in (line.newest_id, line.oldest_id)]
        assert edges == sorted(edges, reverse=True) and edges[0] == ids[-1] and edges[-1] == ids[0]

    def test_opening_a_line_gives_its_entries(self, busy):
        log, _ = busy
        run = max(log.lines(coder_ids=[log.me], kind="coding"), key=lambda line: line.count)
        assert run.count >= 40
        opened = log.page(coder_ids=[log.me], kind="coding", fold=False, lines=200,
                          before=run.newest_id + 1, since_id=run.oldest_id)
        assert [line.count for line in opened.lines] == [1] * run.count
        assert (opened.lines[0].newest_id, opened.lines[-1].oldest_id) == (run.newest_id, run.oldest_id)
        assert opened.next_before is None

    def test_a_last_page_that_ends_exactly_offers_no_empty_one(self, log):
        for _ in range(6):
            log.add("updated", "memo", 1, user="me")
            log.add("updated", "memo", 1, user="sam")
        assert log.page(lines=12, max_read=12).next_before is None


# ── what a line may name (D425) ──────────────────────────────────────────────


class TestANumberThatChangedHands:
    """`segments` gives a freed number to the next passage. In each, the number is one turn's when the
    first act is written and another's when the page is read."""

    def _two_acts(self, log, between):
        """An act on a passage in *Mara's interview*; ``between`` frees its number and gives it to a
        passage of *Lee's interview*; a second act. Returns the two lines' sources, older first."""
        mara = log.interview("Mara's interview")
        log.add("imported", "conversation", mara)
        turn = log.turn(mara)
        first = log.add("code_applied", "code_application", 1, segment_id=turn)
        assert _source(log.lines()[0]) == "Mara's interview"             # the control: it is sure now
        log.db.query(Segment).filter(Segment.id == turn).delete()
        between(log, mara, turn)
        assert log.db.get(Segment, turn) is not None, "the number was not handed on"
        log.db.expire_all()
        second = log.add("code_applied", "code_application", 1, segment_id=turn)
        by_id = {line.newest_id: _source(line) for line in log.lines()}
        return by_id[first], by_id[second]

    def test_by_an_import_after_a_delete(self, log):
        def between(log, mara, turn):
            log.add("deleted", "conversation", mara, name="Mara's interview")
            lee = log.interview("Lee's interview")
            log.turn(lee, id=turn)
            log.add("imported", "conversation", lee)
        assert self._two_acts(log, between) == (None, "Lee's interview")

    def test_by_an_undone_merge_and_a_new_one(self, log):
        def between(log, mara, turn):
            log.add("unmerged", "segment", turn, restored_segment_ids=[901])
            lee = log.interview("Lee's interview")
            log.turn(lee, id=turn)
            log.add("merged", "segment", turn, merged_segment_ids=[902, 903])
        assert self._two_acts(log, between) == (None, "Lee's interview")

    def test_by_a_project_file_merged_in_after_a_delete(self, log):
        """What a merge brings in has no entry of its own here. `history_starts` lets the older entry
        through, on purpose (a withdrawal must miss nothing), so the page asks for more."""
        def between(log, mara, turn):
            log.add("deleted", "conversation", mara, name="Mara's interview")
            lee = log.interview("Lee's interview")
            log.turn(lee, id=turn)
            log.add("project_import", "project", log.pid, import_mode="merge")
            assert history_starts(log.db, log.pid, {turn: lee}) == {turn: 0}       # not enough alone
        assert self._two_acts(log, between) == (None, "Lee's interview")

    def test_a_merge_with_nothing_deleted_before_it_costs_no_name(self, log):
        turn = log.turn(log.interview("One"))
        log.add("code_applied", "code_application", 1, segment_id=turn)
        log.add("project_import", "project", log.pid, import_mode="merge")
        log.add("deleted", "conversation", log.interview("Later"), name="Later")
        assert _source(log.lines()[-1]) == "One"

    def test_another_projects_deletes_and_merges_cost_no_name(self, log):
        turn = log.turn(log.interview("One"))
        log.add("code_applied", "code_application", 1, segment_id=turn)
        log.add("deleted", "conversation", 900, name="Theirs", pid=log.other)
        log.add("project_import", "project", log.other, import_mode="merge", pid=log.other)
        log.add("clip_delete", "segment", turn, pid=log.other)
        assert [_source(line) for line in log.lines()] == ["One"]

    @pytest.mark.parametrize("parent", ["document", "observation"])
    def test_by_a_paragraph_or_a_clip(self, log, parent):
        def between(log, mara, turn):
            log.add("deleted", "conversation", mara, name="Mara's interview")
            if parent == "document":
                owner = log.put(Document(
                    name="Policy", project_id=log.pid, source_filename="p.txt", source_format="txt"))
                log.put(Segment(id=turn, document_id=owner, text="p", sequence_order=0))
                log.add("imported", "document", owner)
            else:
                owner = log.put(Observation(name="Policy", project_id=log.pid))
                log.add("observation_create", "observation", owner)
                log.put(Segment(id=turn, observation_id=owner, text="", sequence_order=0,
                                start_time=0, end_time=1))
                log.add("clip_create", "segment", turn, observation_id=owner)
        assert self._two_acts(log, between) == (None, "Policy")

    def test_a_clip_taken_by_another_observations_clip(self, log):
        one, two = (log.put(Observation(name=n, project_id=log.pid)) for n in ("Lesson 1", "Lesson 2"))
        for o in (one, two):
            log.add("observation_create", "observation", o)
        clip = log.put(Segment(observation_id=two, text="", sequence_order=0, start_time=0, end_time=1))
        log.add("clip_create", "segment", clip, observation_id=one)
        was = log.add("code_applied", "code_application", 1, segment_id=clip)
        log.add("clip_delete", "segment", clip, observation_id=one)
        log.add("clip_create", "segment", clip, observation_id=two)
        now = log.add("code_applied", "code_application", 1, segment_id=clip)
        by_id = {line.newest_id: _source(line) for line in log.lines()}
        assert (by_id[was], by_id[now]) == (None, "Lesson 2")

    @pytest.mark.parametrize("freed_by", ["observation_delete", "clip_delete"])
    @pytest.mark.parametrize("made_by", ["cut", "hand"])
    def test_a_clip_taken_by_an_older_observation(self, log, freed_by, made_by):
        """*Lesson 2* is the older observation, so its own beginning says nothing about when it got the
        number. Slicing a recording makes its clips with ONE entry, about the observation."""
        two, one = (log.put(Observation(name=n, project_id=log.pid)) for n in ("Lesson 2", "Lesson 1"))
        for o in (two, one):
            log.add("observation_create", "observation", o)
        clip = log.put(Segment(observation_id=two, text="", sequence_order=0, start_time=0, end_time=1))
        log.add("clip_create", "segment", clip, observation_id=one)
        was = log.add("code_applied", "code_application", 1, segment_id=clip)
        if freed_by == "clip_delete":
            log.add("clip_delete", "segment", clip, observation_id=one)
        else:
            log.add("observation_delete", "observation", one, name="Lesson 1")
        between = log.add("code_applied", "code_application", 1, segment_id=clip)
        if made_by == "cut":
            log.add("segmentation_cut", "observation", two, mode="interval", clips=1)
        else:
            log.add("clip_create", "segment", clip, observation_id=two)
        now = log.add("code_applied", "code_application", 1, segment_id=clip)
        by_id = {line.newest_id: _source(line) for line in log.lines()}
        # `between` was written after the first clip went and before *Lesson 2* had one: it is about neither.
        assert (by_id[was], by_id[between], by_id[now]) == (None, None, "Lesson 2")

    def test_a_clip_whose_number_was_freed_and_came_back_without_a_word(self, log):
        """By a merged project file, which writes no entry for a clip it brings."""
        one = log.put(Observation(name="Lesson 1", project_id=log.pid))
        clip = log.put(Segment(observation_id=one, text="", sequence_order=0, start_time=0, end_time=1))
        was = log.add("code_applied", "code_application", 1, segment_id=clip)
        log.add("clip_delete", "segment", clip, observation_id=one)
        now = log.add("code_applied", "code_application", 1, segment_id=clip)
        by_id = {line.newest_id: _source(line) for line in log.lines()}
        assert (by_id[was], by_id[now]) == (None, "Lesson 1")

    def test_slicing_an_observation_takes_no_name_from_an_interview_with_its_number(self, log):
        cid = log.interview("One")
        log.add("code_applied", "code_application", 1, segment_id=log.turn(cid))
        log.put(Observation(id=cid, name="Lesson 1", project_id=log.pid))
        log.add("segmentation_cut", "observation", cid, mode="interval", clips=1)
        assert _source(log.lines()[-1]) == "One"

    def test_a_clip_whose_number_came_back_as_a_turn(self, log):
        one = log.put(Observation(name="Lesson 1", project_id=log.pid))
        turn = log.turn(log.interview("Lee's interview"))
        was = log.add("code_applied", "code_application", 1, segment_id=turn)
        log.add("clip_delete", "segment", turn, observation_id=one)
        log.add("project_import", "project", log.pid, import_mode="merge")
        now = log.add("code_applied", "code_application", 1, segment_id=turn)
        by_id = {line.newest_id: _source(line) for line in log.lines()}
        assert (by_id[was], by_id[now]) == (None, "Lee's interview")

    def test_a_person_whose_number_went_to_one_an_import_made(self, log):
        """A dataset import makes people with no entry of their own, so only the delete says it."""
        person = log.put(Participant(project_id=log.pid, identifier="P09"))
        was = log.add("updated", "participant", person)
        log.add("deleted", "participant", person, identifier="P01")
        now = log.add("updated", "participant", person)
        named = {line.newest_id: "subject" in line.things for line in log.lines()}
        assert (named[was], named[now]) == (False, True)

    def test_a_source_whose_number_an_older_version_handed_on(self, log):
        """Until migration `c3a7e1f9b5d8` a deleted interview's number went to the next import, and
        the entries written then are still in the log."""
        cid = log.interview("Lee's interview")
        log.add("imported", "conversation", cid, name="Mara's interview")
        was = log.add("updated", "conversation", cid)
        gone = log.add("deleted", "conversation", cid, name="Mara's interview")
        log.add("imported", "conversation", cid, name="Lee's interview")
        now = log.add("updated", "conversation", cid)
        named = {line.newest_id: "subject" in line.things for line in log.lines(fold=False)}
        assert (named[was], named[gone], named[now]) == (False, False, True)

    @pytest.mark.parametrize("says_its_dataset", [False, True])
    def test_a_variable_an_import_brought_under_a_number_a_deleted_dataset_freed(self, log, says_its_dataset):
        """#2178. An imported variable has no *created* entry, and deleting a dataset says nothing of
        its variables: an old edit of *Gender* read *Edited … of Salary*. Its dataset's own first
        entry is the bound. The dataset's number was handed on too, so the entry agrees about that."""
        wave = log.put(Dataset(name="Pay", project_id=log.pid))
        col = log.put(DatasetColumn(dataset_id=wave, column_text="Salary", column_type=ColumnType.NUMERIC,
                                    sequence_order=0, display_order=0))
        about = {"dataset_id": wave} if says_its_dataset else {}
        log.add("imported", "dataset", wave, name="People")
        edits = [log.add("manual_column_updated", "dataset_column", col, **about),
                 log.add("value_updated", "dataset_value", 1, column_id=col, **about)]
        log.add("deleted", "dataset", wave, name="People")
        log.add("imported", "dataset", wave, name="Pay")
        edits += [log.add("manual_column_updated", "dataset_column", col, **about),
                  log.add("value_updated", "dataset_value", 1, column_id=col, **about)]
        lines = {line.newest_id: line.things for line in log.lines(fold=False)}
        named = [(lines[e].get("subject") or lines[e].get("column")) for e in edits]
        assert [n and n.name for n in named] == [None, None, "Salary", "Salary"]
        assert ["dataset" in lines[e] for e in edits] == [False, False, True, True]

    def test_a_variable_made_after_its_dataset_keeps_its_own_first_entry(self, log):
        """The dataset's is a bound beside the variable's own, never in its place: the number of a
        deleted hand-made variable went to the next one made in the same dataset."""
        wave = log.put(Dataset(name="Pay", project_id=log.pid))
        col = log.put(DatasetColumn(dataset_id=wave, column_text="Salary", column_type=ColumnType.NUMERIC,
                                    sequence_order=0, display_order=0))
        log.add("imported", "dataset", wave, name="Pay")
        was = log.add("manual_column_updated", "dataset_column", col, dataset_id=wave)
        log.add("manual_column_created", "dataset_column", col, dataset_id=wave)
        now = log.add("manual_column_updated", "dataset_column", col, dataset_id=wave)
        named = {line.newest_id: "subject" in line.things for line in log.lines(fold=False)}
        assert (named[was], named[now]) == (False, True)

    def test_a_code_whose_number_a_merge_freed(self, log):
        code = log.code("Pay")
        was = log.add("updated", "code", code)
        log.add("merged", "code", log.code("Burnout"), source_code_id=code, source_action="deleted")
        now = log.add("updated", "code", code)
        named = {line.newest_id: "subject" in line.things for line in log.lines()}
        assert (named[was], named[now]) == (False, True)


class TestWhatALineMayName:
    def test_each_thing_by_what_the_app_calls_it(self, log):
        cid, ds = log.interview("One"), log.put(Dataset(name="Survey", project_id=log.pid))
        turn, code = log.turn(cid), log.code()
        col = log.put(DatasetColumn(
            dataset_id=ds, column_text="How are you?", column_name="Mood", column_code="q1",
            column_type=ColumnType.OPEN_TEXT, sequence_order=0, display_order=0))
        person = log.put(Participant(project_id=log.pid, identifier="P01", display_name="Teacher A"))
        quote = log.put(Excerpt(project_id=log.pid, segment_id=turn))
        cases = [
            (("created", "excerpt", quote), {"segment_id": turn},
             {"subject": ("excerpt", None), "source": ("conversation", "One")}),
            (("set_missing_values", "dataset_column", col), {},
             {"subject": ("dataset_column", "Mood"), "dataset": ("dataset", "Survey")}),
            (("value_updated", "dataset_value", 9), {"dataset_id": ds, "column_id": col},
             {"column": ("dataset_column", "Mood"), "dataset": ("dataset", "Survey")}),
            (("bulk_type_update", "dataset_column", ds), {"column_ids": [col]},
             {"dataset": ("dataset", "Survey")}),
            (("linked_participant", "dataset_row", 3), {"dataset_id": ds, "participant_id": person},
             {"participant": ("participant", "Teacher A"), "dataset": ("dataset", "Survey")}),
            (("created", "memo", 4), {"entity_type": "code", "entity_id": code},
             {"about": ("code", "Burnout")}),
            (("created", "note", 5), {"conversation_id": cid}, {"source": ("conversation", "One")}),
            (("merged", "segment", 777), {"merged_segment_ids": [turn, 778]},
             {"source": ("conversation", "One")}),
        ]
        for (action, entity_type, entity_id), details, expected in cases:
            log.add(action, entity_type, entity_id, **details)
            line = log.lines(lines=1)[0]
            assert {r: (t.type, t.name) for r, t in line.things.items()} == expected, (entity_type, action)

    def test_not_a_thing_of_another_project_nor_a_code_merged_away(self, log):
        away = log.interview("Elsewhere", pid=log.other)
        log.add("updated", "conversation", away)
        log.add("code_applied", "code_application", 1, segment_id=log.turn(away),
                code_id=log.code("Gone", is_active=False))
        log.add("updated", "code", log.code("Theirs", pid=log.other))
        assert [line.things for line in log.lines()] == [{}, {}, {}]

    def test_not_a_column_the_entry_puts_in_another_dataset(self, log):
        a, b = (log.put(Dataset(name=n, project_id=log.pid)) for n in "AB")
        col = log.put(DatasetColumn(dataset_id=b, column_text="Q", column_type=ColumnType.OPEN_TEXT,
                                    sequence_order=0, display_order=0))
        log.add("value_updated", "dataset_value", 1, dataset_id=a, column_id=col)
        (line,) = log.lines()
        assert {r: t.name for r, t in line.things.items()} == {"dataset": "A"}

    def test_a_bulk_act_across_two_interviews_or_with_one_unknown_has_no_place(self, log):
        a, b = log.turn(log.interview("One")), log.turn(log.interview("Two"))
        for turns, expected in (([a, a], "One"), ([a, b], None), ([a, 999], None)):
            log.add("code_applied", "code_application", segment_ids=turns, bulk=True)
            assert _source(log.lines(lines=1)[0]) == expected

    def test_an_act_on_very_many_passages_is_not_looked_up(self, log):
        turn = log.turn(log.interview("One"))
        for n, expected in ((trail._MAX_PASSAGES, "One"), (trail._MAX_PASSAGES + 1, None)):
            log.add("code_applied", "code_application", segment_ids=[turn] * n, bulk=True)
            line = log.lines(lines=1)[0]
            assert (_source(line), line.codings) == (expected, n)

    def test_no_number_travels_but_as_a_count(self, log):
        turn, code = log.turn(log.interview("One")), log.code()
        log.add("code_applied", "code_application", 1, code_id=code, segment_ids=[turn] * 30, bulk=True,
                replaced_code_ids_by_segment={str(turn): [code]})
        log.add("merged", "code_equivalence_group", 3, merged_from=8, codes_moved=2)
        log.add("category_merged", "code_category", 3, source_ids=[5], source_names=["Pay", "Hours"])
        log.add("code_variables_set", "dataset", 3, code_ids=[1, 2], question_ids=[], basis="team")
        by = {line.action: line.details for line in log.lines()}
        assert by["code_variables_set"] == {"code_count": 2, "question_count": 0, "basis": "team"}
        assert by["code_applied"] == {
            "segment_count": 30, "bulk": True, "replaced_code_ids_by_segment_count": 1}
        assert by["merged"] == {"codes_moved": 2}
        assert by["category_merged"] == {"source_count": 1, "source_names": ["Pay", "Hours"]}


# ── over HTTP: the real doors, the filters, whose entries ────────────────────


def _get(k, pid, path="", **params):
    return ok(k.c.get(f"/api/projects/{pid}/audit-trail{path}", params=params))


class TestTheRequest:
    def test_a_day_of_work(self, client):
        pid = _project(client)
        cid = _import(client, pid, "P01", name="Interview with P01")
        a, b, c = _turns(cid)[1:4]
        code = ok(client.c.post(f"/api/projects/{pid}/codes", headers=client.H,
                                json={"name": "Burnout"}))["id"]
        for turn in (a, b, c):
            ok(client.c.post(f"/api/segments/{turn}/codes/{code}", headers=client.H))
        joined = _join(client, cid, a, b)
        page = _get(client, pid)
        got = [(line["entity_type"], line["action"], line["count"],
                {r: t["name"] for r, t in line["things"].items()}) for line in page["lines"]]
        assert got == [
            ("segment", "merged", 1, {"source": "Interview with P01"}),
            ("code_application", "code_applied", 3, {"source": "Interview with P01", "code": "Burnout"}),
            ("code", "created", 1, {"subject": "Burnout"}),
            ("conversation", "imported", 1, {"subject": "Interview with P01"}),
            ("project", "created", 1, {}),
        ]
        assert page["next_before"] is None and page["start"]["how"] == "created"
        assert page["start"]["at"] == page["lines"][-1]["at"] and page["start"]["at"].endswith("+00:00")
        assert {line["user_id"] for line in page["lines"]} == {client.user_id}
        # An id is on the wire only where the thing is certain (D425).
        assert str(joined) not in json.dumps(page["lines"][0]["details"])

    def test_the_real_doors_write_what_tells_the_acts_apart(self, client):
        """#2235: by the app's own requests, since the page reads which act it was out of what they log."""
        pid = _project(client)
        cid = _import(client, pid, "P01", name="Talk")
        a, b, c = _turns(cid)[1:4]
        speaker = {s["id"]: s["speaker_id"] for s in ok(client.c.get(f"/api/conversations/{cid}/segments"))["segments"]}
        ana = next(p["id"] for p in ok(client.c.get(f"/api/projects/{pid}/participants"))["participants"])
        letter = ok(client.c.post(f"/api/projects/{pid}/documents/import", headers=client.H,
                                  files={"file": ("Letter.txt", b"A letter.", "text/plain")}))["document_id"]

        def edit(path, **body):
            ok(client.c.patch(path, json=body, headers=client.H))

        for turn in (a, b, c):
            edit(f"/api/conversations/{cid}/segments/{turn}", speaker_id=speaker[b if turn != b else a])
        edit(f"/api/conversations/{cid}/segments/{a}", text="Other words.")
        for person in (ana, None):
            edit(f"/api/projects/{pid}/documents/{letter}", participant_id=person)
        edit(f"/api/projects/{pid}/documents/{letter}", name="A letter home")
        saved = client.c.get(f"/api/projects/{pid}/export-project").content
        for mode in ("merge", "overwrite", "merge"):
            ok(client.c.post("/api/projects/import-project", headers=client.H,
                             data={"import_mode": mode, "target_project_id": str(pid)},
                             files={"file": ("p.mmproject", saved, "application/zip")}))
        got = [(line["action"], line["act"], line["count"]) for line in _get(client, pid)["lines"]
               if line["action"] in ("segment_updated", "updated", "project_import")]
        assert got == [
            ("project_import", "merged", 1), ("project_import", "replaced", 1), ("project_import", "merged", 1),
            ("updated", "renamed", 1), ("updated", "unlinked", 1), ("updated", "linked", 1),
            ("segment_updated", None, 1), ("segment_updated", "speaker", 3),
        ]

    def test_an_opened_run_does_not_say_where_the_record_begins(self, client):
        pid = _project(client)
        (only,) = _get(client, pid)["lines"]
        opened = _get(client, pid, fold=False, before=only["newest_id"] + 1, since_id=only["oldest_id"])
        assert len(opened["lines"]) == 1 and opened["start"] is None

    def test_a_copied_project_begins_at_its_copy(self, client):
        pid = _project(client)
        _import(client, pid, "P01")
        copy = ok(client.c.post(f"/api/projects/{pid}/duplicate", headers=client.H))["project_id"]
        page = _get(client, copy)
        assert [line["action"] for line in page["lines"]] == ["project_duplicate"]
        assert page["start"]["how"] == "duplicated"

    @pytest.mark.parametrize("bad", [
        {"kind": "everything"}, {"lines": 0}, {"lines": 201}, {"before": 0}, {"date_from": "tomorrow"}])
    def test_a_request_it_cannot_read_is_refused(self, client, bad):
        assert client.c.get(f"/api/projects/{_project(client)}/audit-trail",
                            params=bad).status_code == 422


class TestWhoseEntries:
    """D424: while colleagues' work is hidden the client asks for the viewer's own (#1530)."""

    def test_one_coders_entries_and_nobodys(self, client):
        pid = _project(client)
        me = client.user_id
        _import(client, pid, "P01")
        sam = ok(client.c.post("/api/auth/coders", json={"username": "Sam"}, headers=client.H))["id"]
        ok(client.c.post("/api/auth/switch-coder", json={"coder_id": sam}, headers=client.H))
        H = {"X-CSRF-Token": client.c.get("/api/auth/status").json()["user"]["csrf_token"]}
        ok(client.c.post(f"/api/projects/{pid}/codes", json={"name": "Pay"}, headers=H))

        assert {line["user_id"] for line in _get(client, pid)["lines"]} == {me, sam}
        own = _get(client, pid, coder_ids=str(sam))
        assert [(line["action"], line["user_name"]) for line in own["lines"]] == [("created", "Sam")]
        assert own["start"]["how"] == "created"          # the record's own beginning, not Sam's
        assert [p["id"] for p in _get(client, pid, "/people")] == [
            i for _, i in sorted([(_name(client, me).casefold(), me), ("sam", sam)])]
        assert _get(client, pid, "/people", coder_ids=str(sam)) == [{"id": sam, "name": "Sam"}]
        # A list that holds no id is nobody: read as everyone, it would show a colleague's work.
        for nobody in ("", "x", ","):
            assert _get(client, pid, coder_ids=nobody)["lines"] == []
            assert _get(client, pid, "/people", coder_ids=nobody) == []


def _name(k, user_id):
    return next(c["username"] for c in k.c.get("/api/auth/coders").json() if c["id"] == user_id)


class TestTheFilters:
    def test_the_kinds_divide_the_log(self, log):
        """Each entry is of one kind: the one its line says is the one filter that finds it."""
        expected = {}
        for t in trail.KIND_OF_TYPE:
            for action in ("created", "marked_fully_coded"):
                expected[log.add(action, t, 1)] = trail.kind_of(t, action)
        assert set(expected.values()) == set(trail.KINDS)
        found = [(line.newest_id, kind) for kind in trail.KINDS
                 for line in log.lines(kind=kind, fold=False, lines=200)]
        assert sorted(found) == sorted(expected.items())
        assert {line.newest_id: line.kind for line in log.lines(fold=False, lines=200)} == expected

    def test_a_day_runs_from_its_midnight_to_the_next_here(self, log, monkeypatch):
        monkeypatch.setenv("TZ", "America/New_York")
        clock.tzset()
        try:
            at = [datetime(2026, 12, 1, 4, 59), datetime(2026, 12, 1, 5), datetime(2026, 12, 2, 4, 59),
                  datetime(2026, 12, 2, 5)]
            ids = [log.add("created", "note", 1, at_=t) for t in at]
            day = at[1].date()
            got = lambda **kw: [line.newest_id for line in reversed(log.lines(fold=False, **kw))]  # noqa: E731
            assert got(date_from=day, date_to=day) == ids[1:3]
            assert got(date_from=day) == ids[1:] and got(date_to=day) == ids[:3]
        finally:
            monkeypatch.undo()
            clock.tzset()


# ── the next entry somebody adds ─────────────────────────────────────────────

#: What an entry about a type a line can NAME gives as its number. Anything else fails: a number that
#: is not that thing's own would be drawn as a link to another one.
OWN_NUMBER = {
    "conversation": {"conversation.id"},
    "document": {"document.id"},
    "observation": {"observation.id", "observation_id"},
    "dataset": {"dataset.id", "dataset_id", "ds.id", "result['dataset_id']"},
    "dataset_column": {"column_id", "new_col.id"},
    "code": {"code.id", "code_id", "target_code_id"},
    "participant": {"participant.id", "participant_id"},
    "excerpt": {"excerpt.id", "excerpt_id"},
}
#: Written through a variable: what it can be, read at each site.
VARIABLE_TYPES = {
    "source.type": ("conversation", "document", "dataset_column"),
    "owner_kind": ("conversation", "observation"), "target_kind": ("conversation", "observation"),
    "media_storage.OBSERVATION": ("observation",),
}


class TestTheNextOne:
    def _entries(self):
        for where, kw in _calls():
            project = kw.get("project_id")
            if project is None or (isinstance(project, ast.Constant) and project.value is None):
                continue                                            # no project's: the page never reads it
            node = kw["entity_type"]
            types = (node.value,) if isinstance(node, ast.Constant) else VARIABLE_TYPES[ast.unparse(node)]
            action = kw["action"]
            yield where, types, action.value if isinstance(action, ast.Constant) else None, kw

    def test_every_type_the_app_writes_has_a_kind(self):
        types = {t for _, ts, _, _ in self._entries() for t in ts}
        assert len(types) > 25                                      # the walk saw the app
        assert types == set(trail.KIND_OF_TYPE), (
            "An audit entry's type is new, or gone. Give it a kind in `KIND_OF_TYPE`, or the page's "
            "What filter never finds it.")

    def test_an_entry_about_a_thing_a_line_names_gives_that_things_number(self):
        odd = set()
        for where, types, action, kw in self._entries():
            number = ast.unparse(kw["entity_id"]) if "entity_id" in kw else "None"
            for t in set(types) & set(OWN_NUMBER):
                generic = number in {"source.id", "owner.id", "target_owner.id"} and len(types) > 1
                if not generic and number not in OWN_NUMBER[t]:
                    odd.add((t, action))
        assert odd == trail._NOT_ITS_SUBJECT, (
            "An entry about a source, a dataset, a variable, a code, a participant or a quote gives a "
            "number that is not plainly that thing's own. Add the spelling to OWN_NUMBER, or the entry "
            "to `_NOT_ITS_SUBJECT`.")

    def test_every_type_a_line_can_name_never_hands_its_number_on(self):
        from app.database import Base
        tables = {m.__table__.name: m for m in (
            Conversation, Document, Observation, Dataset, DatasetColumn, Code, Participant, Excerpt)}
        assert len(tables) == len(trail._LIFE) == len(OWN_NUMBER)
        assert all(Base.metadata.tables[t].dialect_options["sqlite"]["autoincrement"] for t in tables)

    def test_what_makes_and_ends_a_thing_is_still_written(self):
        written = {(t, a) for _, ts, a, _ in self._entries() for t in ts if a}
        for t, (made, gone) in trail._LIFE.items():
            assert {(t, a) for a in made | gone} <= written, t
        cuts = (APP_DIR / "services/segment_operations.py").read_text()
        for action, key in {**trail._CLIP_MADE, **trail._CLIP_FREED}.items():
            assert ("segment", action) in written and (key is None or f'"{key}"' in cuts)
        assert ("observation", trail._CLIPS_CUT) in written

    def test_every_way_a_passage_is_made_or_freed_is_known(self):
        """The proof is a list of the app's doors. A passage made or deleted anywhere else would take or
        free a number with nothing here to say so."""
        made, freed = {}, {}
        for path in app_files(floor=150, sentinels=("services/segment_operations.py",)):
            for f in ast.walk(ast.parse(path.read_text())):
                if isinstance(f, (ast.FunctionDef, ast.AsyncFunctionDef)):
                    calls = [ast.unparse(c.func) for c in ast.walk(f) if isinstance(c, ast.Call)]
                    deletes = [ast.unparse(c) for c in ast.walk(f) if isinstance(c, ast.Call)
                               and ast.unparse(c.func) == "db.delete" and ast.unparse(c.args[0]) in ("segment", "seg")]
                    where = path.relative_to(APP_DIR).as_posix()
                    if "Segment" in calls:
                        made.setdefault(where, set()).add(f.name)
                    if deletes:
                        freed.setdefault(where, set()).add(f.name)
        ops = "services/segment_operations.py"
        assert made == {
            "routers/conversations.py": {"import_csv"},                         # its `imported` entry
            "routers/documents.py": {"import_document"},
            "routers/observations.py": {"create_clip", "cut_segmentation"},      # clip_create, the cut
            ops: {"merge_segments", "_split_single", "_split_multi", "split_clip_at_time", "merge_clips"},
        }
        assert freed == {"routers/observations.py": {"delete_clip"},
                         ops: {"unmerge_segment", "unsplit_clip",
                              "_give_back_and_delete_parts"}}          # `unsplit_segment`'s
