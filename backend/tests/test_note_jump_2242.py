"""#2242 — where a note's link and its jump go once its turn was joined or split.

RUN on 1.9.0's code, and in Chrome on `1103ddf4`: a note on a turn, the turn joined to the next, a name edited
out of the joined turn. Every way from the note to its words went to the hidden turn: nothing was selected, and
the page advised *Undo the merge or split to see it*, which gives the name back. Six ways, one id.

The words beside the note are `test_note_passage_2184.py`'s; the passage asked for here is the one that says them.
"""

from __future__ import annotations

import random
from types import SimpleNamespace

import pytest

from app.database import SessionLocal
from app.models.note import Note
from app.models.segment import Segment
from app.services.note_passage import NotePassages
from tests.guard_support import app_files
from tests.test_merge_brings_back import client, ok  # noqa: F401 — the fixture
from tests.test_note_passage_2184 import MARIA, SAM, Talk
from tests.test_replaced_names_2052 import _join, _project, _turns

#: The readers that print a note's words where nothing can be pressed.
NO_LINK = {"export_excel.py"}


@pytest.fixture
def talk(client):  # noqa: F811
    return Talk(client)


def _goes_to(talk: Talk, words: str = "Pinot") -> int | None:
    """Where the three lists that hold a conversation's note send the reader. They have to agree."""
    k, p = talk.k, f"/api/projects/{talk.pid}"
    speakers = ok(k.c.get(f"{p}/all-notes"))["conversations"][0]
    listed = [n for s in speakers["speakers"] for n in s["notes"]] + speakers["general_notes"]
    found = ok(k.c.get(f"{p}/search", params={"q": words, "types": "notes"}))["notes"]["items"]
    panel = ok(k.c.get(f"/api/conversations/{talk.cid}/notes"))["notes"]
    (to,) = {n["shown_segment_id"] for rows in (listed, found, panel) for n in rows if n["content"] == words}
    return to


class TestAConversation:
    def test_a_turn_that_stands_is_its_own(self, talk):
        talk.note(talk.turns[1])
        assert _goes_to(talk) == talk.turns[1]

    def test_a_note_on_the_whole_conversation_goes_to_no_turn(self, talk):
        talk.post(f"/api/conversations/{talk.cid}/notes", {"content": "Pinot"})
        assert _goes_to(talk) is None

    def test_the_joined_turn_and_after_an_edit(self, talk):
        talk.note(talk.turns[0])
        joined = _join(talk.k, talk.cid, *talk.turns[:2])
        assert _goes_to(talk) == joined
        talk.edit(joined, f"I work with [name] every day. {SAM}")
        assert _goes_to(talk) == joined

    def test_joined_twice(self, talk):
        talk.note(talk.turns[0])
        whole = _join(talk.k, talk.cid, _join(talk.k, talk.cid, *talk.turns[:2]), talk.turns[2])
        assert _goes_to(talk) == whole

    def test_an_unmerge_brings_it_home(self, talk):
        talk.note(talk.turns[0])
        joined = _join(talk.k, talk.cid, *talk.turns[:2])
        talk.post(f"{talk.url}/{joined}/unmerge")
        assert _goes_to(talk) == talk.turns[0]

    def test_joined_then_split_each_note_goes_to_the_part_with_its_words(self, talk):
        """The second turn's words are in the LAST part: the first part is another person's sentence."""
        talk.note(talk.turns[0], "Merlot")
        talk.note(talk.turns[1])
        joined = _join(talk.k, talk.cid, *talk.turns[:2])
        parts = talk.split((joined, 0, len(MARIA)))[1:3]
        assert [_text(p) for p in parts] == [MARIA, SAM]
        assert (_goes_to(talk, "Merlot"), _goes_to(talk)) == tuple(parts)

    def test_none_of_its_words_are_left(self, talk):
        """The words beside it are gone; the turn that stands where it stood is still the place."""
        talk.note(talk.turns[0])
        talk.edit(talk.turns[1], "You know that too.")
        joined = _join(talk.k, talk.cid, *talk.turns[:2])
        talk.edit(joined, "You know that too.")
        assert not any(talk.said().values())
        assert _goes_to(talk) == joined

    def test_a_note_that_a_split_left_behind(self, talk):
        """A split moves its notes to a part, but not an archived one, nor one on a quote."""
        talk.note(talk.turns[0])
        (note,) = ok(talk.k.c.get(f"/api/conversations/{talk.cid}/notes"))["notes"]
        url = f"/api/projects/{talk.pid}/notes/{note['id']}"
        ok(talk.k.c.delete(url, headers=talk.k.H))
        first = talk.split((talk.turns[0], 0, len("I work with")))[1]
        ok(talk.k.c.patch(url, headers=talk.k.H, json={"is_archived": False}))
        (now,) = ok(talk.k.c.get(f"/api/conversations/{talk.cid}/notes"))["notes"]
        assert (now["segment_id"], now["shown_segment_id"]) == (talk.turns[0], first)

    def test_two_hidden_turns_that_name_each_other(self, talk):
        """Only a file made by hand holds this. The list has to answer, with nowhere to go."""
        talk.note(talk.turns[0])
        db = SessionLocal()
        try:
            a, b = (db.get(Segment, t) for t in talk.turns[:2])
            a.merged_into_id, b.merged_into_id = b.id, a.id
            a.text = b.text = ""
            db.commit()
        finally:
            db.close()
        assert _goes_to(talk) is None


def _text(segment_id: int) -> str:
    db = SessionLocal()
    try:
        return db.query(Segment.text).filter(Segment.id == segment_id).scalar()
    finally:
        db.close()


@pytest.mark.parametrize("labels", [("Zelenka waits", "Kai talks"), ("", "")], ids=["labelled", "no label"])
def test_a_document_and_a_recording(client, labels):  # noqa: F811
    """A clip often has no label, so there are no words to look for."""
    w = SimpleNamespace(p=f"/api/projects/{_project(client)}")

    def send(verb: str, path: str, body: dict | None = None):
        return ok(client.c.request(verb, w.p + path, headers=client.H, json=body))

    doc = ok(client.c.post(f"{w.p}/documents/import", headers=client.H, files={
        "file": ("a.txt", b"Zelenka wrote this.\n\nSo did Kai.", "text/plain")}))["document_id"]
    lines = [s["id"] for s in send("GET", f"/documents/{doc}")["segments"]]
    send("POST", f"/documents/{doc}/notes", {"content": "Pinot", "segment_id": lines[0]})
    joined = send("POST", f"/documents/{doc}/segments/merge", {"segment_ids": lines})["merged_segment"]["id"]

    obs = send("POST", "/observations", {"name": "Class"})["id"]
    clips = [send("POST", f"/observations/{obs}/segments",
                  {"start_time": a, "end_time": a + 5.0, "text": label})["id"]
             for a, label in zip((0.0, 5.0), labels)]
    made = send("POST", f"/observations/{obs}/notes", {"content": "Pinot", "segment_id": clips[0]})
    assert made["shown_segment_id"] == clips[0]
    merged = send("POST", f"/observations/{obs}/segments/merge", {"segment_ids": clips})["id"]

    page = send("GET", "/all-notes")
    hits = send("GET", "/search?q=Pinot&types=notes")["notes"]["items"]
    assert {
        "document": send("GET", f"/documents/{doc}/notes")[0]["shown_segment_id"],
        "document page": page["documents"][0]["notes"][0]["shown_segment_id"],
        "recording": send("GET", f"/observations/{obs}/notes")[0]["shown_segment_id"],
        "recording page": page["observations"][0]["notes"][0]["shown_segment_id"],
        **{f"search {h['source_kind']}": h["shown_segment_id"] for h in hits},
    } == {"document": joined, "document page": joined, "search document": joined,
          "recording": merged, "recording page": merged, "search observation": merged}


class TestTheRule:
    @pytest.mark.parametrize("seed", range(3))
    def test_a_random_history(self, talk, seed):
        """Each word says whose turn it began in: the passage a note goes to is always on the screen, and
        begins what is printed beside the note."""
        rng, moved = random.Random(seed), 0
        for n, turn in enumerate(talk.turns):
            talk.edit(turn, " ".join(f"{'abc'[n]}{i}" for i in range(8)))
            talk.note(turn, f"note {n}")
        for _ in range(16):
            shown = _turns(talk.cid)
            at = rng.randrange(1, len(shown))
            if rng.random() < 0.5 and at + 1 < len(shown):
                _join(talk.k, talk.cid, shown[at], shown[at + 1])
            elif " " in (words := _text(shown[at])):
                talk.split((shown[at], 0, words.index(" ")))
            db = SessionLocal()
            try:
                on_screen = dict(db.query(Segment.id, Segment.text).filter(Segment.id.in_(_turns(talk.cid))))
                notes = db.query(Note).filter(Note.conversation_id == talk.cid).all()
                passages = NotePassages(db, notes)
                for note in notes:
                    to = passages.shown(note)
                    assert passages.words(note).split()[0] in on_screen[to].split()
                    moved += to != note.segment_id
            finally:
                db.close()
        assert moved > 5, moved

    def test_every_list_of_notes_says_where_its_jump_goes(self):
        """As often as it prints a note's words it says the place too. The Excel sheet has no link."""
        silent, asking = set(), 0
        for path in app_files("routers", floor=30, sentinels=("routers/all_notes.py",)):
            source = path.read_text()
            if "NotePassages(db" in source:
                asking += 1
                if source.count(".shown(") < max(1, source.count(".words(")):
                    silent.add(path.name)
        assert silent == NO_LINK
        assert asking > 4
