"""#2184 — the words beside a note whose turn was joined or split since.

RUN on 1.9.0's code (the 2026-12-24f audit): a note on a turn, the turn joined to the next, a name edited
out of the joined turn. *Memos & Notes* and the workbook's *Notes* sheet still printed the hidden turn's own
words, name and all, and so did Search, a document's notes and a recording's: eight readers, one shape.
"""

from __future__ import annotations

import ast
import io
import random
from types import SimpleNamespace

import openpyxl
import pytest

from app.database import SessionLocal
from app.models.note import Note
from app.models.segment import Segment
from app.services.note_passage import NotePassages
from tests.guard_support import app_files
from tests.test_merge_brings_back import client, export, ok  # noqa: F401 — the fixture
from tests.test_replaced_names_2052 import _held_in_file, _import, _join, _project, _turns

MARIA, SAM, LATER = "I work with Zelenka every day.", "I know that too.", "Pay is the problem."


class Talk:
    """A conversation of three turns, and what each list prints beside a note of it."""

    def __init__(self, k):
        self.k, self.pid = k, _project(k)
        self.cid = _import(k, self.pid, speakers=("Maria", "Sam", "Maria"))
        self.turns = _turns(self.cid)[1:]
        self.url = f"/api/conversations/{self.cid}/segments"
        for turn, words in zip(self.turns, (MARIA, SAM, LATER)):
            self.edit(turn, words)

    def post(self, path: str, body: dict | None = None):
        return ok(self.k.c.post(path, headers=self.k.H, json=body))

    def edit(self, turn: int, words: str) -> None:
        ok(self.k.c.patch(f"{self.url}/{turn}", headers=self.k.H, json={"text": words}))

    def note(self, turn: int, words: str = "Pinot") -> None:
        self.post(f"/api/conversations/{self.cid}/notes", {"content": words, "segment_id": turn})

    def split(self, *ranges: tuple[int, int, int]) -> list[int]:
        self.post(f"{self.url}/split", {"ranges": [
            {"segment_id": s, "start_offset": a, "end_offset": b} for s, a, b in ranges]})
        return _turns(self.cid)

    def said(self) -> dict[str, str]:
        """By the reader: the words beside the one note, and who the page files it under."""
        k, p = self.k, f"/api/projects/{self.pid}"
        (speaker,) = ok(k.c.get(f"{p}/all-notes"))["conversations"][0]["speakers"]
        (hit,) = ok(k.c.get(f"{p}/search", params={"q": "Pinot", "types": "notes"}))["notes"]["items"]
        book = openpyxl.load_workbook(io.BytesIO(k.c.get(f"{p}/export/excel").content))
        rows = [r for r in book["Notes"].iter_rows(min_row=2, values_only=True) if r[1] == "Pinot"]
        assert speaker["speaker_name"] == "Maria"
        return {"page": speaker["notes"][0]["segment_text"], "search": hit["segment_text_preview"],
                "sheet": rows[0][5]}


@pytest.fixture
def talk(client):  # noqa: F811
    return Talk(client)


def _all(words: str) -> dict[str, str]:
    return dict.fromkeys(("page", "search", "sheet"), words)


class TestATurnThatWasJoined:
    def test_a_name_edited_out_of_the_joined_turn(self, talk):
        talk.note(talk.turns[0])
        joined = _join(talk.k, talk.cid, *talk.turns[:2])
        assert talk.said() == _all(MARIA)                       # nothing edited: its own words, not Sam's
        talk.edit(joined, f"I work with [name] every day. {SAM}")
        assert talk.said() == _all("I work with [name] every day.")

    def test_the_other_persons_words_were_edited(self, talk):
        talk.note(talk.turns[0])
        joined = _join(talk.k, talk.cid, *talk.turns[:2])
        talk.edit(joined, f"{MARIA} I did not know that.")
        assert talk.said() == _all(MARIA)

    def test_joined_twice_and_edited_each_time(self, talk):
        talk.note(talk.turns[0])
        joined = _join(talk.k, talk.cid, *talk.turns[:2])
        talk.edit(joined, f"I work with [name] every day. {SAM}")
        whole = _join(talk.k, talk.cid, joined, talk.turns[2])
        assert talk.said() == _all("I work with [name] every day.")
        talk.edit(whole, f"I work with [name] on some days. {SAM} {LATER}")
        assert talk.said() == _all("I work with [name] on some days.")

    def test_joined_then_split_and_a_part_edited(self, talk):
        talk.note(talk.turns[0])
        joined = _join(talk.k, talk.cid, *talk.turns[:2])
        parts = talk.split((joined, 0, len("I work with Zelenka")))
        assert talk.said() == _all(MARIA)
        talk.edit(parts[1], "I work with [name]")
        assert talk.said() == _all("I work with [name] every day.")

    def test_none_of_its_words_are_left(self, talk):
        talk.note(talk.turns[0])
        talk.edit(talk.turns[1], "You know that too.")
        talk.edit(_join(talk.k, talk.cid, *talk.turns[:2]), "You know that too.")
        said = talk.said()
        assert not any(said.values()), said

    def test_an_unmerge_shows_the_turn_again(self, talk):
        talk.note(talk.turns[0])
        joined = _join(talk.k, talk.cid, *talk.turns[:2])
        talk.edit(joined, f"I work with [name] every day. {SAM}")
        talk.post(f"{talk.url}/{joined}/unmerge")
        assert talk.said() == _all(MARIA)       # #1370: what the turn says now, name and all


class TestWhatTheProjectFileKeeps:
    """An Unmerge and a Rejoin need the hidden turn's words, so the file has them (#1370). The upgrade
    note and `guide/import-transcripts.md` say so, and say how to take a name out: this is that way."""

    @pytest.mark.parametrize("act", ["merge", "split"])
    def test_until_the_turn_is_put_back_corrected_and_changed_again(self, talk, act):
        k, first, clean = talk.k, talk.turns[0], "I work with [name] every day."

        def change() -> int:
            if act == "merge":
                return _join(k, talk.cid, *talk.turns[:2])
            return talk.split((first, 0, len("I work with")))[1]

        def held() -> set[str]:
            return _held_in_file(export(k, talk.pid), "Zelenka")

        changed = change()
        for turn in _turns(talk.cid)[1:3]:
            talk.edit(turn, _text(turn).replace("Zelenka", "[name]"))
        assert held() == {"segments.jsonl"}
        talk.post(f"{talk.url}/{changed}/{'unmerge' if act == 'merge' else 'unsplit'}")
        talk.edit(first, clean)
        change()
        assert held() == set()


def _text(segment_id: int) -> str:
    db = SessionLocal()
    try:
        return db.query(Segment.text).filter(Segment.id == segment_id).scalar()
    finally:
        db.close()


class TestTheOtherSources:
    def test_a_document_and_a_recording(self, client):  # noqa: F811
        w = SimpleNamespace(pid=_project(client))
        p = f"/api/projects/{w.pid}"

        def send(verb: str, path: str, body: dict | None = None):
            return ok(client.c.request(verb, p + path, headers=client.H, json=body))

        doc = ok(client.c.post(f"{p}/documents/import", headers=client.H, files={
            "file": ("a.txt", b"Zelenka wrote this.\n\nSo did Kai.", "text/plain")}))["document_id"]
        lines = [s["id"] for s in send("GET", f"/documents/{doc}")["segments"]]
        send("POST", f"/documents/{doc}/notes", {"content": "Pinot", "segment_id": lines[0]})
        joined = send("POST", f"/documents/{doc}/segments/merge",
                      {"segment_ids": lines})["merged_segment"]["id"]
        send("PATCH", f"/documents/{doc}/segments/{joined}", {"text": "[name] wrote this. So did Kai."})

        obs = send("POST", "/observations", {"name": "Class"})["id"]
        clips = [send("POST", f"/observations/{obs}/segments",
                      {"start_time": a, "end_time": a + 5.0, "text": label})["id"]
                 for a, label in ((0.0, "Zelenka waits"), (5.0, "Kai talks"))]
        send("POST", f"/observations/{obs}/notes", {"content": "Pinot", "segment_id": clips[0]})
        merged = send("POST", f"/observations/{obs}/segments/merge", {"segment_ids": clips})
        send("PATCH", f"/observations/{obs}/segments/{merged['id']}", {"text": "[name] waits / Kai talks"})

        page = send("GET", "/all-notes")
        hits = send("GET", "/search?q=Pinot&types=notes")["notes"]["items"]
        said = {
            "document": send("GET", f"/documents/{doc}/notes")[0]["segment_text_snippet"],
            "document page": page["documents"][0]["notes"][0]["segment_text"],
            "recording": send("GET", f"/observations/{obs}/notes")[0]["segment_text_snippet"],
            "recording page": page["observations"][0]["notes"][0]["segment_text"],
            **{f"search {h['source_kind']}": h["segment_text_preview"] for h in hits}}
        assert said == {
            "document": "[name] wrote this.", "document page": "[name] wrote this.",
            "recording": "[name] waits", "recording page": "[name] waits",
            "search document": "[name] wrote this.", "search observation": "[name] waits"}


class TestTheRule:
    @pytest.mark.parametrize("seed", range(4))
    def test_every_turn_of_a_random_history_says_its_own_words(self, talk, seed):
        """Each word says whose turn it began in, so a walk that lands on another turn's shows it. Never
        an old word; and another turn's only next to a join whose two sides were both edited."""
        rng, exact, wide = random.Random(seed), 0, 0
        origins = {}
        for n, turn in enumerate(talk.turns):
            talk.edit(turn, " ".join(f"{'abc'[n]}{i}" for i in range(8)))
            talk.note(turn, f"note {n}")
            origins[turn] = "abc"[n]
        edits = joins = 0
        for _ in range(25):
            shown = _turns(talk.cid)
            db = SessionLocal()
            texts = dict(db.query(Segment.id, Segment.text).filter(Segment.id.in_(shown)))
            db.close()
            act = rng.choice(("join", "join", "split", "split", "edit", "edit", "edit"))
            at = rng.randrange(1, len(shown))
            if act == "join" and at + 1 < len(shown):
                _join(talk.k, talk.cid, shown[at], shown[at + 1])
                joins += 1
            elif act == "split" and " " in texts[shown[at]]:
                talk.split((shown[at], 0, texts[shown[at]].index(" ")))
            elif act == "edit":
                words = texts[shown[at]].split()
                words[rng.randrange(len(words))] += "x"
                talk.edit(shown[at], " ".join(words))
                edits += 1
            db = SessionLocal()
            try:
                now = " ".join(t for (t,) in db.query(Segment.text).filter(
                    Segment.id.in_(_turns(talk.cid)[1:])).order_by(Segment.sequence_order)).split()
                notes = db.query(Note).filter(Note.conversation_id == talk.cid).all()
                passages = NotePassages(db, notes)
                for note in notes:
                    if note.segment_id in origins:      # a split gives its notes to a part
                        letter, said = origins[note.segment_id], passages.words(note).split()
                        assert [w for w in said if w[0] == letter] == [w for w in now if w[0] == letter]
                        others = [w for w in said if w[0] != letter]
                        assert all(w in now and w.endswith("x") for w in others), said
                        exact, wide = exact + (not others), wide + bool(others)
            finally:
                db.close()
        assert edits > 5 and joins > 1 and exact > wide, (edits, joins, exact, wide)

    def test_a_word_that_only_begins_the_same(self, talk):
        talk.edit(talk.turns[0], "It was Zelenka")
        talk.note(talk.turns[0])
        joined = _join(talk.k, talk.cid, *talk.turns[:2])
        talk.edit(joined, f"It was Zelenkas {SAM}")
        assert talk.said() == _all("It was Zelenkas")

    def test_no_reader_prints_the_turn_itself(self):
        """`<note>.segment.text` anywhere in `app/` but the module that decides."""
        def bare(tree: ast.AST) -> list[int]:
            return [n.lineno for n in ast.walk(tree) if isinstance(n, ast.Attribute) and n.attr == "text"
                    and isinstance(n.value, ast.Attribute) and n.value.attr == "segment"
                    and isinstance(n.value.value, ast.Name) and n.value.value.id in ("note", "n")]

        assert bare(ast.parse("x = n.segment.text[:9]")) == [1]                    # the falsifier
        found, asking = {}, set()
        for path in app_files("", floor=150, sentinels=("routers/all_notes.py",)):
            source = path.read_text()
            if lines := bare(ast.parse(source)):
                found[path.name] = lines
            if "NotePassages(db" in source:
                asking.add(path.name)
        assert found == {}
        assert asking == {"all_notes.py", "documents.py", "export_excel.py", "notes.py", "observations.py",
                          "search.py"}
