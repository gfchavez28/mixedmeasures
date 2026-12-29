"""#2133 — a quote on a Canvas says what its line says now (D449, the developer: "Go with a").

A line corrected in a transcript, a document, a clip's label or the grid reached the Quote Board and
not the Canvas: a name taken out of a turn stayed in the report, in the saved versions and in the
project file. `services/canvas_quote_sources.py::follow_words` has the rule.
"""
from __future__ import annotations

import ast
import json

import pytest

from app.services import canvas_quote_sources as sources
from tests.canvas_quote_support import TIMES, Quoted, display, embed, quotes_in
from tests.guard_support import APP_DIR, app_files
from tests.test_canvas_quote_sources_2128 import sql, start_the_app
from tests.test_merge_brings_back import client, export, ok  # noqa: F401 — the fixture
from tests.test_replaced_names_2052 import _held_in_db, _held_in_file

NAME = "Zelenka"


class Corrected(Quoted):
    """A project whose lines hold a person's name, each quoted on a Canvas and pinned."""

    LINES = {"turn": f"I told {NAME} the pay is low.", "passage": f"{NAME} wrote to us in May.",
             "clip": f"{NAME} waits", "answer": f"Ask {NAME}"}
    FIXED = {"turn": "I told [name] the pay is low.", "passage": "[name] wrote to us in May.",
             "clip": "Someone waits", "answer": "Ask them"}

    def __init__(self, k):
        super().__init__(k, "P01")
        _, self.talk = self.interview("Talk", self.LINES["turn"], "Nobody asks.")
        self.letter, self.paras = self.text_document("Letter", self.LINES["passage"], "It was cold.")
        self.seen = self.post(f"observations/{self.observation}/segments", {
            "start_time": 30.0, "end_time": 40.0, "text": self.LINES["clip"]})["id"]
        self.asked = self.post(f"datasets/{self.dataset}/columns/manual",
                               {"column_text": "Notes", "column_type": "open_text"})["id"]
        ((self.cell,),) = sql("SELECT min(id) FROM dataset_values WHERE column_id = :c", c=self.asked)
        self.correct("answer", self.LINES["answer"])
        self.mine = {
            "turn": self.quote(segment_id=self.talk[0]),
            "passage": self.quote(segment_id=self.paras[0]),
            "clip": self.quote(segment_id=self.seen, start_time=31.0, end_time=33.0),
            "answer": self.quote(dataset_value_id=self.cell)}
        self.copies = {kind: self.copy(q) for kind, q in self.mine.items()}

    @staticmethod
    def copy(q: dict) -> dict:
        clip = q["observation_id"] is not None
        return {"excerptId": q["id"], "displayText": q["excerpt_text"],
                "sourceContext": q["source_name"] + (TIMES if clip else ""),
                "conversationId": q["conversation_id"], "observationId": q["observation_id"],
                "materialTag": None, "tagNote": None}

    def place(self, *kinds: str) -> tuple[dict, ...]:
        copies = [self.copies[k] for k in kinds or self.copies]
        nodes = (*(embed(c) for c in copies), display(*copies))
        self.save(*nodes)
        return nodes

    def words(self) -> list[str]:
        full = self.get(f"canvases/{self.canvas}")
        return [q["displayText"] for t in full["themes"] for q in quotes_in(t["content"])]

    def correct(self, kind: str, text: str, **more) -> None:
        if kind == "answer":
            self.patch(f"datasets/{self.dataset}/values/{self.cell}", {"value_text": text})
        elif kind == "turn":
            conversation = sql("SELECT conversation_id FROM segments WHERE id = :s", s=self.talk[0])[0][0]
            ok(self.k.c.patch(f"/api/conversations/{conversation}/segments/{self.talk[0]}",
                              json={"text": text, **more}, headers=self.k.H))
        elif kind == "passage":
            self.patch(f"documents/{self.letter}/segments/{self.paras[0]}", {"text": text, **more})
        else:
            self.patch(f"observations/{self.observation}/segments/{self.seen}", {"text": text})

    def correct_all(self) -> list[str]:
        for kind, text in self.FIXED.items():
            self.correct(kind, text)
        return list(self.FIXED.values())


KINDS = list(Corrected.LINES)


class TestACorrectedLine:
    @pytest.mark.parametrize("kind", KINDS)
    def test_reaches_its_quote_everywhere_and_no_other(self, client, kind):
        w = Corrected(client)
        w.place()
        w.post(f"canvases/{w.canvas}/snapshots", {"name": "Before"})
        assert w.words() == list(w.LINES.values()) * 2
        w.correct(kind, w.FIXED[kind])
        expected = [w.FIXED[k] if k == kind else w.LINES[k] for k in KINDS]
        assert w.words() == expected * 2
        ((data, searched),) = sql(
            "SELECT s.snapshot_data, t.searchable_text FROM canvas_snapshots s JOIN canvas_themes t "
            "ON t.canvas_id = s.canvas_id WHERE s.canvas_id = :c", c=w.canvas)
        (saved,) = json.loads(data)["themes"]
        assert [q["displayText"] for q in quotes_in(saved["content"])] == expected * 2
        for text in (searched, saved["searchable_text"]):
            assert w.FIXED[kind] in text and w.LINES[kind] not in text

    def test_a_name_taken_out_of_every_line_is_gone(self, client):
        w = Corrected(client)
        w.place()
        w.post(f"canvases/{w.canvas}/snapshots", {"name": "Before"})
        assert {"canvas_themes.content", "canvas_themes.searchable_text",
                "canvas_snapshots.snapshot_data"} <= _held_in_db(NAME)
        w.correct_all()
        assert _held_in_db(NAME) == {"audit_entries.details"}      # kept for a withdrawal (#2093)
        # The project keeps the document as it was imported, and the file carries it.
        assert _held_in_file(export(client, w.pid), NAME) == {f"documents/{w.letter}/original.txt"}

    def test_a_quoted_phrase(self, client):
        w = Corrected(client)
        part = w.quote(segment_id=w.talk[0], start_offset=2, end_offset=14)
        assert part["excerpt_text"] == f"told {NAME}"
        w.save(embed(w.copy(part)), embed(w.copies["turn"]))
        w.correct("turn", w.FIXED["turn"], excerpt_offsets=[
            {"excerpt_id": part["id"], "start_offset": 2, "end_offset": 13}])
        assert w.words() == ["told [name]", w.FIXED["turn"]]

    def test_an_edit_and_its_undo(self, client):
        w = Corrected(client)
        w.place()
        w.correct_all()
        for kind, text in w.LINES.items():
            w.correct(kind, text)
        assert w.words() == list(w.LINES.values()) * 2

    def test_an_edit_beside_the_phrase_changes_no_quote(self, client):
        w = Corrected(client)
        part = w.quote(segment_id=w.talk[0], start_offset=19, end_offset=29)
        w.save(embed(w.copy(part)))
        before = w.words()
        w.correct("turn", w.FIXED["turn"])
        assert w.words() == before == [part["excerpt_text"]]

    def test_the_copy_of_a_quote_the_edit_removes_stays(self, client):
        w = Corrected(client)
        part = w.quote(segment_id=w.talk[0], start_offset=2, end_offset=14)
        w.save(embed(w.copy(part)))
        w.correct("turn", "The pay is low.", remove_excerpt_ids=[part["id"]])
        assert w.words() == [f"told {NAME}"]

    def test_a_clip_with_no_label_shows_its_times(self, client):
        w = Corrected(client)
        w.place("clip")
        w.correct("clip", "")
        times = "Clip 0:05.0–0:09.0"
        assert w.words() == [times] * 2
        w.correct("clip", " Waits ")
        assert w.words() == ["Waits"] * 2

    def test_a_copy_that_says_something_else_is_left(self, client):
        """Its id was another quote's before."""
        w = Corrected(client)
        w.save(embed({**w.copies["turn"], "displayText": "Another turn, long gone."}))
        w.correct("turn", w.FIXED["turn"])
        assert w.words() == ["Another turn, long gone."]

    def test_a_longer_number_is_another_quote(self, client):
        w = Corrected(client)
        other = {**w.copies["turn"], "excerptId": int(f"{w.mine['turn']['id']}7")}
        w.save(embed(other))
        w.correct("turn", w.FIXED["turn"])
        assert w.words() == [w.LINES["turn"]]

    def test_a_line_with_no_quote_reads_no_canvas(self, client, monkeypatch):
        w = Corrected(client)
        w.place()
        monkeypatch.setattr(sources, "_each_section", None)
        conversation = sql("SELECT conversation_id FROM segments WHERE id = :s", s=w.talk[1])[0][0]
        ok(client.c.patch(f"/api/conversations/{conversation}/segments/{w.talk[1]}",
                          json={"text": "Nobody asked."}, headers=client.H))
        with pytest.raises(TypeError):                  # the control
            w.correct("turn", w.FIXED["turn"])


class TestATurnThatWasJoinedOrSplit:
    """The quote stays on the turn it was made on, which is hidden then: no edit reaches it, and the
    Canvas still shows it. The researcher corrects the turn that is on the screen."""

    def talk(self, w: Corrected, path: str, body: dict | None = None) -> dict:
        return ok(w.k.c.post(f"/api/conversations/{self.cid(w)}/segments/{path}", json=body,
                             headers=w.k.H))

    def cid(self, w: Corrected) -> int:
        return sql("SELECT conversation_id FROM segments WHERE id = :s", s=w.talk[0])[0][0]

    def edit(self, w: Corrected, turn: int, old: str, new: str) -> None:
        """As the page sends it: a quote whose edge the edit moves keeps the new words."""
        ((text,),) = sql("SELECT text FROM segments WHERE id = :s", s=turn)
        fixed = text.replace(old, new)
        assert fixed != text
        kept = [{"excerpt_id": i, "start_offset": a, "end_offset": b + len(new) - len(old)}
                for i, a, b in sql("SELECT id, start_offset, end_offset FROM excerpt WHERE "
                                   "segment_id = :s AND start_offset IS NOT NULL", s=turn)]
        ok(w.k.c.patch(f"/api/conversations/{self.cid(w)}/segments/{turn}",
                       json={"text": fixed, "excerpt_offsets": kept}, headers=w.k.H))

    def split(self, w: Corrected) -> list[int]:
        self.talk(w, "split", {"ranges": [
            {"segment_id": w.talk[0], "start_offset": 0, "end_offset": 15}]})
        first = sql("SELECT split_into_id FROM segments WHERE id = :s", s=w.talk[0])[0][0]
        return [first, first + 1]

    def test_split_then_corrected_and_corrected_again(self, client):
        w = Corrected(client)
        part = w.quote(segment_id=w.talk[0], start_offset=2, end_offset=14)
        nodes = [embed(w.copy(part)), display(w.copy(part))]
        w.save(*nodes)
        first, _ = self.split(w)
        self.edit(w, first, NAME, "[name]")
        assert w.words() == ["told [name]"] * 2
        w.save(*nodes)                                      # a page opened before all that
        assert w.words() == ["told [name]"] * 2
        self.edit(w, first, "[name]", "someone")
        assert w.words() == ["told someone"] * 2
        self.edit(w, first, "someone", NAME)
        assert w.words() == [f"told {NAME}"] * 2

    def test_joined_then_corrected(self, client):
        w = Corrected(client)
        part = w.quote(segment_id=w.talk[0], start_offset=2, end_offset=14)
        w.save(embed(w.copy(part)), embed(w.copies["turn"]))
        joined = self.talk(w, "merge", {"segment_ids": w.talk})["merged_segment"]["id"]
        self.edit(w, joined, f"told {NAME} the", "told them the")
        assert w.words() == ["told them", "I told them the pay is low."]

    def test_split_and_a_part_joined_to_the_next_turn(self, client):
        w = Corrected(client)
        w.save(embed(w.copy(w.quote(segment_id=w.talk[0], start_offset=2, end_offset=14))))
        first, second = self.split(w)
        joined = self.talk(w, "merge", {"segment_ids": [first, second]})["merged_segment"]["id"]
        self.edit(w, joined, f"{NAME} the", "[name] the")
        assert w.words() == ["told [name]"]

    def test_words_that_stand_twice_in_the_line_are_left(self, client):
        w = Corrected(client)
        cid, (one, two) = w.interview("Twice", f"Ask {NAME}.", f"Ask {NAME}. Now.")
        q = w.quote(segment_id=one)
        w.save(embed(w.copy(q)))
        joined = ok(client.c.post(f"/api/conversations/{cid}/segments/merge", headers=client.H,
                                  json={"segment_ids": [one, two]}))["merged_segment"]
        ok(client.c.patch(f"/api/conversations/{cid}/segments/{joined['id']}", headers=client.H,
                          json={"text": joined["text"].replace(NAME, "them")}))
        assert w.words() == [f"Ask {NAME}."]

    def test_the_other_part_is_another_line(self, client):
        w = Corrected(client)
        w.save(embed(w.copy(w.quote(segment_id=w.talk[0], start_offset=2, end_offset=14))))
        _, second = self.split(w)
        self.edit(w, second, "low", "poor")
        assert w.words() == [f"told {NAME}"]


class TestTheOldWordsDoNotComeBack:
    def test_from_a_page_opened_before_the_correction(self, client):
        w = Corrected(client)
        nodes = w.place()
        fixed = w.correct_all()
        sql("DELETE FROM audit_entries WHERE project_id = :p", p=w.pid)      # by the section alone
        w.save(*nodes)
        assert w.words() == fixed * 2

    @pytest.mark.parametrize("kind", KINDS)
    def test_from_a_deleted_section_put_back(self, client, kind):
        w = Corrected(client)
        w.save(embed(w.copies[kind]))
        record = w.delete(f"canvases/{w.canvas}/themes/{w.section}")["restore"]
        w.correct(kind, w.FIXED[kind])
        w.post(f"canvases/{w.canvas}/themes/restore", record)
        assert w.words() == [w.FIXED[kind]]

    def test_from_a_deleted_section_a_phrase_of_a_turn_and_of_a_passage(self, client):
        w = Corrected(client)
        part = w.quote(segment_id=w.talk[0], start_offset=2, end_offset=14)
        other = w.quote(segment_id=w.paras[0], start_offset=0, end_offset=13)
        w.save(embed(w.copy(part)), embed(w.copy(other)))
        record = w.delete(f"canvases/{w.canvas}/themes/{w.section}")["restore"]
        w.correct("turn", w.FIXED["turn"], excerpt_offsets=[
            {"excerpt_id": part["id"], "start_offset": 2, "end_offset": 13}])
        w.correct("passage", w.FIXED["passage"], excerpt_offsets=[
            {"excerpt_id": other["id"], "start_offset": 0, "end_offset": 12}])
        w.post(f"canvases/{w.canvas}/themes/restore", record)
        assert w.words() == ["told [name]", "[name] wrote"]

    def test_two_copies_with_one_id_in_one_section(self, client):
        """One of them is from before the id was given out again. The other says the live words, and
        that is no evidence against the first."""
        w = Corrected(client)
        nodes = [embed({**w.copies["turn"], "displayText": "Another turn, long gone."}),
                 embed(w.copies["turn"])]
        w.save(*nodes)
        w.save(*nodes)
        assert w.words() == ["Another turn, long gone.", w.LINES["turn"]]


class TestTheUpgrade:
    def leave(self, w: Corrected, *kinds: str) -> None:
        """As 1.9.0 did: the lines are corrected, and nothing told the Canvas."""
        for kind in kinds or KINDS:
            for table, column in (("canvas_themes", "content"), ("canvas_themes", "searchable_text"),
                                  ("canvas_snapshots", "snapshot_data")):
                sql(f"UPDATE {table} SET {column} = replace({column}, :new, :old)",
                    new=w.FIXED[kind], old=w.LINES[kind])
        sql("PRAGMA user_version = 1")
        assert w.words() == [w.LINES[kind] for kind in kinds or KINDS] * 2

    def test_lines_corrected_before_it(self, client):
        w = Corrected(client)
        w.place()
        w.post(f"canvases/{w.canvas}/snapshots", {"name": "Before"})
        fixed = w.correct_all()
        self.leave(w)
        start_the_app()
        assert w.words() == fixed * 2
        assert _held_in_db(NAME) == {"audit_entries.details"}

    def test_without_a_trail_nearly_the_same_words_are_the_same_quote(self, client):
        """An imported project has no trail. A line that was written anew is not proven."""
        w = Corrected(client)
        w.place("turn", "passage")
        for kind in ("turn", "passage"):
            w.correct(kind, w.FIXED[kind])
        self.leave(w, "turn", "passage")
        w.correct("passage", "They sent a postcard.")
        sql("DELETE FROM audit_entries WHERE project_id = :p", p=w.pid)
        start_the_app()
        assert w.words() == [w.FIXED["turn"], w.LINES["passage"]] * 2

    def test_a_project_file_whose_lines_were_corrected_and_sources_renamed(self, client):
        """Found on a file 1.9.0 wrote: the words no longer agreed, so the name was not believed."""
        w = Corrected(client)
        w.place("turn", "passage")
        w.correct("turn", "Nothing to say.")
        w.correct("passage", w.FIXED["passage"])
        w.patch(f"conversations/{self.talk_of(w)}", {"name": "T1"})
        w.patch(f"documents/{w.letter}", {"name": "L1"})
        for new, old in (("Nothing to say.", w.LINES["turn"]), (w.FIXED["passage"], w.LINES["passage"]),
                         ('"T1"', '"Talk"'), ('"L1"', '"Letter"')):
            sql("UPDATE canvas_themes SET content = replace(content, :new, :old)", new=new, old=old)
        made = client.c.post(
            "/api/projects/import-project", headers=client.H, data={"import_mode": "new"},
            files={"file": ("p.mmproject", export(client, w.pid), "application/zip")}).json()
        ((content,),) = sql("SELECT t.content FROM canvas_themes t JOIN canvases c ON "
                            "c.id = t.canvas_id WHERE c.project_id = :p", p=made["project_id"])
        assert [(q["displayText"], q["sourceContext"]) for q in quotes_in(content)] == [
            (w.LINES["turn"], "T1"), (w.FIXED["passage"], "L1")] * 2

    def talk_of(self, w: Corrected) -> int:
        return sql("SELECT conversation_id FROM segments WHERE id = :s", s=w.talk[0])[0][0]

    @pytest.mark.parametrize("entry,expected", [(0, "An earlier turn."), (10**6, "I told Zelenka the pay is low.")])
    def test_an_edit_of_the_ids_earlier_holder_proves_nothing(self, client, entry, expected):
        """A turn's id is given out again. The import writes its entry after the turns it makes, so an
        edit from before that is another turn's; one from after it is this turn's own. By a save: at
        a start, #1546's repair has already taken the words out of the first."""
        w = Corrected(client)
        sql("INSERT INTO audit_entries (id, project_id, action, entity_type, entity_id, details, "
            "timestamp) VALUES (:i, :p, 'segment_updated', 'segment', :s, :d, '2026-01-01')", i=entry,
            p=w.pid, s=w.talk[0], d=json.dumps({"old_text": "An earlier turn.", "new_text": "x"}))
        w.save(embed({**w.copies["turn"], "displayText": "An earlier turn."}))
        assert w.words() == [expected]


# ── Every place that edits a line ───────────────────────────────────────────

#: What writes a stored answer. `test_segment_text_writers.py` has the same list for a turn, a
#: passage and a clip; the doors among both are the four that call `follow_words`.
ANSWER_WRITERS = {
    ("routers/dataset.py", "update_value"): "follows",
    ("services/computed_columns.py", "evaluate_computed_column"): "a computed value, never quoted",
}
DOORS = {("routers/segments.py", "update_segment"),
         ("routers/documents.py", "update_document_segment"),
         ("routers/observations.py", "update_clip"), ("routers/dataset.py", "update_value")}


def _functions(found_in) -> set[tuple[str, str]]:
    return {(str(p.relative_to(APP_DIR)), f.name)
            for p in app_files(floor=150, sentinels=("routers/dataset.py",))
            for f in ast.walk(ast.parse(p.read_text(encoding="utf-8")))
            if isinstance(f, (ast.FunctionDef, ast.AsyncFunctionDef))
            and any(found_in(n) for n in ast.walk(f))}


def _sets(attribute: str):
    return lambda n: isinstance(n, ast.Assign) and any(
        isinstance(t, ast.Attribute) and t.attr == attribute for t in n.targets)


def _calls(name: str):
    return lambda n: isinstance(n, ast.Call) and isinstance(n.func, ast.Name) and n.func.id == name


def test_every_place_that_writes_an_answer_is_decided():
    assert _functions(_sets("value_text")) == set(ANSWER_WRITERS)


def test_every_edit_of_a_line_carries_its_quotes():
    edits = _functions(_calls("apply_text_edit")) | {("routers/observations.py", "update_clip")} | {
        door for door, decided in ANSWER_WRITERS.items() if decided == "follows"}
    assert edits == DOORS
    assert _functions(_calls("follow_words")) == _functions(_calls("words_on")) - {
        ("services/canvas_quote_sources.py", "follow_words")} == DOORS
