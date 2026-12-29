"""#2086 — undoing a split takes back that split, and nothing of its neighbour's.

A split hides its turn and points it at the FIRST part only (`split_into_id`), so the other
parts have to be found. Up to and including 1.9.0 the undo took an unbroken run of shown parts, by
position, as one split. Two neighbouring turns, each split, are such a run: one Ctrl+Z
undid both, and moved the first turn's code and note onto the second turn, another person's
words. Every earlier test made ONE split, which the wrong rule gets right.

`services/split_parts.py` is the one rule now. The random walk at the end is the test that
does not depend on knowing the shapes: after every step no word is shown twice or lost and
the positions run 0…n, and whatever order the splits and merges are undone in, the source
ends exactly as it began.
"""
import json
import random
import tempfile
from pathlib import Path
from types import SimpleNamespace

import pytest
from fastapi import HTTPException

from app.models.audit import AuditEntry
from app.models.code import Code
from app.models.code_application import CodeApplication
from app.models.conversation import Conversation
from app.models.document import Document
from app.models.excerpt import Excerpt
from app.models.note import Note
from app.models.project import Project
from app.models.segment import Segment
from app.models.speaker import Speaker
from app.routers.helpers import visible_segment_filter
from app.schemas.segment import SegmentSplitRange
from app.services.combined_speakers import history_speakers
from app.services.project_portability import export_project, import_project
from app.services.segment_operations import (
    UNDO_OF_HIDDEN_SEGMENT_MESSAGE,
    UNDO_WITH_CHANGED_PART_MESSAGE,
    merge_segments,
    split_segment,
    unmerge_segment,
    unsplit_segment,
)
from app.services.split_parts import first_part_id, parts_by_first

TURNS = [
    ("Ana", "one two three four"),
    ("Ben", "five six seven eight"),
    ("Cat", "nine ten eleven twelve"),
    ("Dee", "thirteen fourteen fifteen sixteen"),
    ("Eli", "seventeen eighteen nineteen twenty"),
]


class Source:
    """One conversation or document of five passages, and the acts a page performs on it."""

    def __init__(self, db, kind: str):
        self.db, self.kind = db, kind
        project = Project(name="P", user_id=1)
        db.add(project)
        db.flush()
        self.project_id = project.id
        if kind == "conversation":
            parent = Conversation(project_id=project.id, name="Interview")
        else:
            parent = Document(project_id=project.id, name="Report", source_filename="r.txt",
                              source_format="txt")
        db.add(parent)
        db.flush()
        self.parent_id = parent.id
        self.fk = f"{kind}_id"
        self.turns: list[int] = []
        for i, (who, words) in enumerate(TURNS):
            speaker_id = None
            if kind == "conversation":
                sp = Speaker(project_id=project.id, name=who, color_index=i)
                db.add(sp)
                db.flush()
                speaker_id = sp.id
            seg = Segment(sequence_order=i, text=words, word_count=4, speaker_id=speaker_id,
                          **{self.fk: parent.id})
            db.add(seg)
            db.flush()
            self.turns.append(seg.id)
        self._codes = 0
        db.commit()

    @property
    def _where(self):
        return dict(parent_type=self.kind, parent_id=self.parent_id,
                    project_id=self.project_id, user_id=1)

    def split(self, *ranges: tuple[int, int, int]) -> list[int]:
        made, _ = split_segment(self.db, ranges=[
            SegmentSplitRange(segment_id=s, start_offset=a, end_offset=b) for s, a, b in ranges
        ], **self._where)
        return [s.id for s in made]

    def cut(self, segment_id: int, words: int = 2) -> list[int]:
        """Split one passage in two after its first `words` words: [before, after]."""
        text = self.get(segment_id).text
        return self.split((segment_id, 0, len(" ".join(text.split()[:words]))))

    def rejoin(self, segment_id: int) -> tuple[int, int]:
        restored, deleted = unsplit_segment(self.db, segment_id=segment_id, **self._where)
        return restored.id, deleted

    def merge(self, *ids: int) -> int:
        return merge_segments(self.db, segment_ids=list(ids), **self._where)[0].id

    def unmerge(self, segment_id: int) -> None:
        unmerge_segment(self.db, segment_id=segment_id, **self._where)

    def get(self, segment_id: int) -> Segment:
        self.db.expire_all()
        return self.db.get(Segment, segment_id)

    def code(self, segment_id: int, name: str | None = None) -> int:
        self._codes += 1
        code = Code(project_id=self.project_id, numeric_id=self._codes,
                    name=name or f"Code {self._codes}")
        self.db.add(code)
        self.db.flush()
        self.db.add(CodeApplication(segment_id=segment_id, code_id=code.id, user_id=1))
        self.db.commit()
        return code.id

    def note(self, segment_id: int, words: str = "a note", excerpt_id: int | None = None) -> int:
        note = Note(segment_id=segment_id, content=words, sequence_number=1,
                    excerpt_id=excerpt_id, **{self.fk: self.parent_id})
        self.db.add(note)
        self.db.commit()
        return note.id

    def quote(self, segment_id: int, start: int | None = None, end: int | None = None) -> int:
        ex = Excerpt(project_id=self.project_id, segment_id=segment_id,
                     start_offset=start, end_offset=end)
        self.db.add(ex)
        self.db.commit()
        return ex.id

    def shown(self) -> list[Segment]:
        self.db.expire_all()
        return (
            self.db.query(Segment)
            .filter(getattr(Segment, self.fk) == self.parent_id, *visible_segment_filter())
            .order_by(Segment.sequence_order, Segment.id).all()
        )

    def state(self) -> list[tuple]:
        """Everything a researcher can see, passage by passage."""
        return [
            (
                s.id, s.sequence_order, s.text,
                sorted((a.code_id, a.user_id) for a in s.code_applications),
                sorted(n.id for n in s.attached_notes),
                sorted((e.start_offset, e.end_offset) for e in s.excerpts if e.start_offset is not None),
                sum(1 for e in s.excerpts if e.start_offset is None),
            )
            for s in self.shown()
        ]

    def codes_on(self, segment_id: int) -> list[int]:
        return sorted(a.code_id for a in self.get(segment_id).code_applications)

    def notes_on(self, segment_id: int) -> list[int]:
        return sorted(n.id for n in self.get(segment_id).attached_notes)

    def assert_whole(self) -> None:
        """No word shown twice or lost, and the positions run 0…n."""
        shown = self.shown()
        assert " ".join(s.text for s in shown).split() == " ".join(w for _, w in TURNS).split()
        assert [s.sequence_order for s in shown] == list(range(len(shown)))


@pytest.fixture(params=["conversation", "document"])
def source(request, db_session):
    return Source(db_session, request.param)


def refused(act, *args) -> HTTPException:
    with pytest.raises(HTTPException) as e:
        act(*args)
    return e.value


class TestTwoNeighbouringSplits:
    """Shape A, the entry's own."""

    def test_one_undo_leaves_the_other_split_and_its_work_alone(self, source):
        first = source.cut(source.turns[1])
        code, note = source.code(first[0]), source.note(first[0])
        source.quote(first[0], 0, 4)
        before = source.state()

        second = source.cut(source.turns[2])
        restored, deleted = source.rejoin(second[0])     # what Ctrl+Z sends

        assert (restored, deleted) == (source.turns[2], 2)
        assert source.state() == before
        assert source.codes_on(first[0]) == [code]
        assert source.notes_on(first[0]) == [note]
        assert source.codes_on(source.turns[2]) == []
        source.assert_whole()

    @pytest.mark.parametrize("which", [0, 1])
    def test_rejoin_on_either_part_of_the_first_keeps_the_seconds_code(self, source, which):
        first, second = source.cut(source.turns[1]), source.cut(source.turns[2])
        code = source.code(second[1])

        restored, deleted = source.rejoin(first[which])

        assert (restored, deleted) == (source.turns[1], 2)
        assert source.codes_on(second[1]) == [code]
        assert source.codes_on(source.turns[1]) == []
        source.assert_whole()

    @pytest.mark.parametrize("order", [(0, 1, 2), (2, 1, 0), (1, 0, 2), (1, 2, 0)])
    def test_three_in_a_row_are_undone_in_any_order(self, source, order):
        start = source.state()
        text = [source.get(t).text for t in source.turns]
        # Three parts, two parts, three parts: a run a fixed step could not count through.
        made = [
            source.split((source.turns[1], 5, 8)),
            source.cut(source.turns[2]),
            source.split((source.turns[3], 9, 17)),
        ]
        assert [len(m) for m in made] == [3, 2, 3]
        for i in order:
            restored, deleted = source.rejoin(made[i][-1])
            assert (restored, deleted) == (source.turns[i + 1], len(made[i]))
            source.assert_whole()
        assert source.state() == start
        assert [source.get(t).text for t in source.turns] == text


class TestAPartChangedSince:
    """Shapes B and D: one part of the split was split again, or merged with its neighbour."""

    def test_an_undo_of_the_second_split_gives_the_part_back(self, source):
        first = source.cut(source.turns[1])
        before = source.state()
        second = source.cut(first[1], words=1)

        restored, deleted = source.rejoin(second[0])

        assert (restored, deleted) == (first[1], 2)
        assert source.state() == before
        source.rejoin(first[0])
        source.assert_whole()
        assert len(source.shown()) == len(TURNS)

    def test_rejoin_is_refused_while_another_part_is_split_again(self, source):
        first = source.cut(source.turns[1])
        source.cut(first[1], words=1)
        before = source.state()

        e = refused(source.rejoin, first[0])

        assert (e.status_code, e.detail) == (409, UNDO_WITH_CHANGED_PART_MESSAGE)
        source.db.rollback()
        assert source.state() == before

    def test_rejoin_is_refused_while_another_part_is_merged(self, source):
        first = source.cut(source.turns[1])
        joined = source.merge(first[1], source.turns[2])
        before = source.state()

        e = refused(source.rejoin, first[0])

        assert (e.status_code, e.detail) == (409, UNDO_WITH_CHANGED_PART_MESSAGE)
        source.db.rollback()
        assert source.state() == before
        # The way out the sentence names.
        source.unmerge(joined)
        assert source.rejoin(first[0]) == (source.turns[1], 2)
        source.assert_whole()

    def test_the_part_that_was_changed_keeps_its_own_sentence(self, source):
        first = source.cut(source.turns[1])
        source.cut(first[1], words=1)
        e = refused(source.rejoin, first[1])
        assert (e.status_code, e.detail) == (409, UNDO_OF_HIDDEN_SEGMENT_MESSAGE)


class TestOneSelectionAcrossTurns:
    """Shape C: several turns hidden under one split. Only the first used to be put back; the
    others reappeared because deleting the part cleared their link, at their old position."""

    def _across(self, source) -> list[int]:
        """'five | six seven eight nine ten | eleven twelve'"""
        return source.split((source.turns[1], 5, 20), (source.turns[2], 0, 8))

    def test_every_turn_comes_back_in_its_place(self, source):
        source.code(source.turns[2])
        source.quote(source.turns[2], 0, 4)
        start = source.state()
        parts = self._across(source)
        assert len(parts) == 3

        restored, deleted = source.rejoin(parts[0])

        assert (restored, deleted) == (source.turns[1], 3)
        assert source.state() == start
        # Turns 3 and 4 shared a position, so this was refused as "not adjacent".
        source.unmerge(source.merge(source.turns[2], source.turns[3]))
        assert source.state() == start

    def test_two_turns_joined_whole_by_one_selection(self, source):
        """Fewer parts than turns, so what follows moves DOWN on the undo."""
        start = source.state()
        parts = source.split(*(
            (t, 0, len(source.get(t).text)) for t in source.turns[1:4]
        ))
        assert len(parts) == 1
        source.assert_whole()
        source.rejoin(parts[0])
        assert source.state() == start

    def test_a_note_goes_back_to_the_turn_it_was_written_on(self, source):
        notes = {t: source.note(t, f"about {t}") for t in source.turns[1:3]}
        quote = source.quote(source.turns[2], 0, 4)
        on_quote = source.note(source.turns[2], "why this matters", excerpt_id=quote)
        parts = self._across(source)
        assert source.notes_on(parts[1]) == sorted([*notes.values(), on_quote])

        source.rejoin(parts[1])

        assert source.notes_on(source.turns[1]) == [notes[source.turns[1]]]
        assert source.notes_on(source.turns[2]) == sorted([notes[source.turns[2]], on_quote])

    def test_without_the_record_a_quotes_note_still_finds_its_turn(self, source):
        """A split made by an earlier version, or in a copy that arrived in a project file:
        the audit trail does not say where each note was. A quote's note does not need it."""
        plain = source.note(source.turns[2])
        quote = source.quote(source.turns[2], 0, 4)
        on_quote = source.note(source.turns[2], "why this matters", excerpt_id=quote)
        parts = self._across(source)
        source.db.query(AuditEntry).delete()
        source.db.commit()

        source.rejoin(parts[0])

        assert source.notes_on(source.turns[2]) == [on_quote]
        # The stated residual: nothing says it was the second turn's.
        assert source.notes_on(source.turns[1]) == [plain]

    def test_work_done_on_a_part_goes_to_the_turn_whose_words_it_holds(self, source):
        parts = self._across(source)
        codes = [source.code(p) for p in parts]
        notes = [source.note(p) for p in parts]

        source.rejoin(parts[0])

        # 'five' is the first turn's; the selection joined both, so it goes to the first, as
        # an Unmerge's does; 'eleven twelve' is the second turn's alone.
        assert source.codes_on(source.turns[1]) == codes[:2]
        assert source.codes_on(source.turns[2]) == codes[2:]
        assert source.notes_on(source.turns[1]) == notes[:2]
        assert source.notes_on(source.turns[2]) == notes[2:]

    def test_a_corrected_part_still_goes_home(self, source):
        """The words no longer say whose it is, but three parts are always before · selected ·
        after."""
        parts = self._across(source)
        source.get(parts[2]).text = "ELEVEN, twelve."
        source.db.commit()
        code = source.code(parts[2])
        source.rejoin(parts[0])
        assert source.codes_on(source.turns[2]) == [code]

    def test_the_latest_split_with_these_ids_is_the_one_read(self, source):
        """`segments` hands a deleted id out again, so two splits can have made the same ids."""
        first = self._across(source)
        source.rejoin(first[0])
        note = source.note(source.turns[2])
        again = self._across(source)
        assert again == first, "the fixture must reuse the ids"
        source.rejoin(again[0])
        assert source.notes_on(source.turns[2]) == [note]

    def test_the_same_with_no_part_before_the_selection(self, source):
        """Two parts, so which is the 'after' has to be read from its words."""
        parts = source.split((source.turns[1], 0, 20), (source.turns[2], 0, 8))
        assert [source.get(p).text for p in parts][1] == "eleven twelve"
        code = source.code(parts[1])
        source.rejoin(parts[0])
        assert source.codes_on(source.turns[2]) == [code]
        assert source.codes_on(source.turns[1]) == []

    def test_a_code_a_part_was_given_by_the_split_is_not_new_work(self, source):
        """Every part carries both turns' codes; none may land on the turn that lacked it."""
        code = source.code(source.turns[2])
        parts = self._across(source)
        assert all(source.codes_on(p) == [code] for p in parts)
        source.rejoin(parts[0])
        assert source.codes_on(source.turns[1]) == []
        assert source.codes_on(source.turns[2]) == [code]

    def test_the_audit_entries_hold_ids_and_no_words(self, source):
        source.note(source.turns[2], "SECRET WORDS")
        source.rejoin(self._across(source)[0])
        entries = {
            a: json.loads(d) for a, d in
            source.db.query(AuditEntry.action, AuditEntry.details)
            .filter(AuditEntry.action.in_(("split", "unsplit")))
        }
        assert entries["unsplit"]["restored_segment_ids"] == source.turns[1:3]
        assert "SECRET" not in json.dumps(entries)


class TestALeftOverPart:
    """What 1.9.0 and earlier could leave: a part still shown beside its whole turn, its split
    gone. *Rejoin* on it answered 400 and nothing could remove it."""

    def _left_over(self, source) -> int:
        """Shape B as the old undo left it: turn 2 shown again, its second half still there."""
        first = source.cut(source.turns[1])
        source.db.delete(source.get(first[0]))       # clears the turn's link: it is shown
        source.db.commit()
        self._place(source, {first[1]: 1, **{t: i for i, t in enumerate(source.turns)}})
        assert [s.sequence_order for s in source.shown()] == [0, 1, 1, 2, 3, 4]
        return first[1]

    def _place(self, source, positions: dict[int, int]) -> None:
        for sid, at in positions.items():
            source.db.query(Segment).filter(Segment.id == sid).update({"sequence_order": at})
        source.db.commit()

    def test_rejoin_removes_it_and_keeps_its_work(self, source):
        left = self._left_over(source)
        code, note = source.code(left), source.note(left)

        assert source.rejoin(left) == (source.turns[1], 1)

        source.assert_whole()
        assert source.codes_on(source.turns[1]) == [code]
        assert source.notes_on(source.turns[1]) == [note]

    def test_with_a_position_of_its_own_the_gap_is_closed(self, source):
        """Shape D after the later merge is undone: the part stands beside its turn."""
        left = self._left_over(source)
        self._place(source, {left: 2, **{t: i + 3 for i, t in enumerate(source.turns[2:])}})
        assert [s.sequence_order for s in source.shown()] == [0, 1, 2, 3, 4, 5]
        source.rejoin(left)
        source.assert_whole()

    @pytest.mark.parametrize("words,at", [
        ("the same words said again: seven eight", 1),   # two hold them: the one beside it
        (None, 4),                                        # only its own turn does, far away
    ])
    def test_which_turn_it_belongs_to(self, source, words, at):
        left = self._left_over(source)
        if words:
            source.get(source.turns[4]).text = words
            source.db.commit()
        self._place(source, {left: at})
        code = source.code(left)
        assert source.rejoin(left) == (source.turns[1], 1)
        assert source.codes_on(source.turns[1]) == [code]
        assert source.codes_on(source.turns[4]) == []

    def test_it_is_refused_when_no_shown_turn_holds_its_words(self, source):
        left = self._left_over(source)
        source.get(left).text = "words nobody said"
        source.db.commit()
        before = source.state()
        assert refused(source.rejoin, left).status_code == 400
        source.db.rollback()
        assert source.state() == before


class TestTheRuleItself:
    """`split_parts` — the first part, then the rows made straight after it."""

    def test_a_first_part_ends_the_one_before(self, source):
        a, b = source.cut(source.turns[1]), source.cut(source.turns[2])
        assert b[0] == a[-1] + 1, "the fixture must be neighbours by id as well as by place"
        found = parts_by_first(source.db, [a[0], b[0]])
        assert {k: [p.id for p in v] for k, v in found.items()} == {a[0]: a, b[0]: b}
        assert [first_part_id(source.db, p) for p in a + b] == [a[0]] * 2 + [b[0]] * 2

    def test_a_part_of_another_source_is_not_taken(self, db_session):
        """Ids run on across sources; only the place tells them apart once a link is gone."""
        one, two = Source(db_session, "conversation"), Source(db_session, "document")
        a, b = one.cut(one.turns[1]), two.cut(two.turns[1])
        two.get(two.turns[1]).split_into_id = None
        db_session.commit()
        assert b[0] == a[-1] + 1
        assert [p.id for p in parts_by_first(db_session, [a[0]])[a[0]]] == a

    def test_a_turn_no_split_made_has_no_first_part(self, source):
        a = source.cut(source.turns[4])
        assert a[0] == source.turns[4] + 1
        assert first_part_id(source.db, source.turns[4]) is None
        joined = source.merge(source.turns[0], source.turns[1])
        assert joined == a[-1] + 1
        assert first_part_id(source.db, joined) is None


def test_a_joined_name_is_read_from_its_own_split(db_session):
    """`history_speakers` reads the same rule: two neighbouring selections, each across two
    people's turns, and each part says who ITS split joined."""
    src = Source(db_session, "conversation")
    who = [src.get(t).speaker_id for t in src.turns]
    a = src.split((src.turns[0], 4, 18), (src.turns[1], 0, 4))
    b = src.split((src.turns[2], 5, 22), (src.turns[3], 0, 8))
    assert (len(a), len(b), b[0]) == (3, 3, a[-1] + 1)
    for part in a:
        assert history_speakers(db_session, [src.get(part)]) == who[0:2]
    for part in b:
        assert history_speakers(db_session, [src.get(part)]) == who[2:4]


def test_the_rule_holds_in_an_imported_copy(db_session, tmp_path):
    """The rule reads ids, and an import gives every turn a new one: the file lists them in id
    order, so the parts of a split stay together."""
    db = db_session
    src = Source(db, "conversation")
    # A deleted row first, so the ids in the file have a gap the copy will not have.
    gone = src.merge(src.turns[3], src.turns[4])
    src.cut(src.turns[1])
    src.unmerge(gone)
    second = src.cut(src.turns[2])
    code = src.code(src.shown()[1].id)
    blob = export_project(db, src.project_id, tmp_path)
    with tempfile.NamedTemporaryFile(suffix=".mmproject") as f:
        f.write(blob.getvalue())
        f.flush()
        new_id, _ = import_project(db, Path(f.name), tmp_path, user_id=1)
    db.commit()

    copy = object.__new__(Source)
    copy.db, copy.kind, copy.fk, copy.project_id = db, "conversation", "conversation_id", new_id
    copy.parent_id = db.query(Conversation.id).filter(Conversation.project_id == new_id).scalar()
    shown = copy.shown()
    assert [s.text for s in shown][1:5] == ["five six", "seven eight", "nine ten", "eleven twelve"]
    assert shown[3].id != second[0]

    copy.rejoin(shown[3].id)

    copy.assert_whole()
    assert [s.text for s in copy.shown()][1:4] == ["five six", "seven eight", TURNS[2][1]]
    [app] = copy.shown()[1].code_applications
    assert db.get(Code, app.code_id).name == db.get(Code, code).name


def _step(rng, source, seen) -> None:
    """One random split or merge of what is shown."""
    shown = source.shown()
    i = rng.randrange(len(shown))
    run = shown[i:i + rng.choice([1, 1, 1, 2, 3])]
    if len(run) > 1 and rng.random() < 0.5:
        source.merge(*(s.id for s in run))
        seen["merged"] += 1
        return
    cuts = [j for j, ch in enumerate(run[0].text) if ch == " "]
    if len(run) == 1:
        if not cuts:
            return
        a, b = sorted(rng.sample([0, *cuts, len(run[0].text)], 2))
        if (a, b) == (0, len(run[0].text)):
            return
        ranges = [(run[0].id, a, b)]
    else:
        ends = [j for j, ch in enumerate(run[-1].text) if ch == " "]
        ranges = [(s.id, 0, len(s.text)) for s in run]
        ranges[0] = (run[0].id, rng.choice([0, *cuts]), len(run[0].text))
        ranges[-1] = (run[-1].id, 0, rng.choice([*ends, len(run[-1].text)]))
        seen["across"] += 1
    source.split(*ranges)


def _undo_one(rng, source, seen) -> bool:
    """Undo a randomly chosen shown result. False when there is none left to undo."""
    results = [s for s in source.shown() if s.is_split_result or s.is_merge_result]
    rng.shuffle(results)
    for s in results:
        order = {x.sequence_order: x for x in source.shown()}
        sid, was_merge, at = s.id, s.is_merge_result, s.sequence_order
        before = source.state()
        try:
            if was_merge:
                source.unmerge(sid)
            else:
                family = first_part_id(source.db, sid)
                neighbour = any(
                    (n := order.get(at + d)) is not None and n.is_split_result
                    and first_part_id(source.db, n.id) != family
                    for d in (-3, -2, -1, 1, 2, 3)
                )
                source.rejoin(sid)
                seen["beside another split"] += neighbour
        except HTTPException as e:
            assert (e.status_code, e.detail) == (409, UNDO_WITH_CHANGED_PART_MESSAGE)
            source.db.rollback()
            assert source.state() == before, "a refusal changed something"
            seen["refused"] += 1
            continue
        source.assert_whole()
        return True
    assert not results, "every result left is refused: the researcher is stuck"
    return False


@pytest.mark.parametrize("kind", ["conversation", "document"])
def test_whatever_is_split_and_merged_can_be_undone_in_any_order(db_session, kind):
    seen = dict.fromkeys(("merged", "across", "refused", "beside another split"), 0)
    # Different walks for the two kinds: the operations are one function for both.
    for seed in range(16) if kind == "conversation" else range(100, 116):
        rng = random.Random(seed)
        source = Source(db_session, kind)
        for t in source.turns:
            source.code(t)
            source.note(t)
            source.quote(t, 0, 4)
        start = source.state()
        for _ in range(7):
            if rng.random() < 0.25:
                _undo_one(rng, source, seen)
            else:
                _step(rng, source, seen)
            source.assert_whole()
        while _undo_one(rng, source, seen):
            pass
        assert source.state() == start, f"seed {seed}"
    # The walk has to have met what it is here for.
    assert all(n >= 3 for n in seen.values()), seen


def test_the_fixture_ids_run_on(db_session):
    """What makes shape A a trap: the two splits' parts are neighbours by id AND by place, so
    neither alone tells them apart. If ids ever stop running on, the rule needs another look."""
    source = Source(db_session, "conversation")
    a, b = source.cut(source.turns[1]), source.cut(source.turns[2])
    rows = [SimpleNamespace(id=s.id, at=s.sequence_order) for s in source.shown() if s.id in a + b]
    assert [r.id for r in rows] == list(range(a[0], a[0] + 4))
    assert [r.at for r in rows] == [1, 2, 3, 4]
