"""#2166 and #2177 — a quote on a Canvas never takes another source's name, nor another person's words.

A deleted source could not make a name ambiguous: its quote took the new name of a namesake that was
renamed, on the Canvas, in the saved versions and in the reports. And a copy whose quote's id a later
quote had been given took that quote's words, under the first person's name. The first start after
the update did both by itself. `services/canvas_quote_sources.py` has the rule.

Why no test saw it: every fixture had one source of a name, or both alive.
"""
from __future__ import annotations

import json

import pytest

from tests.canvas_quote_support import KINDS, TIMES, Quoted, attrs, embed
from tests.test_canvas_quote_sources_2128 import sql, start_the_app, versions
from tests.test_merge_brings_back import client, export, ok  # noqa: F401 — the fixture

PATH = {"conversation": "conversations", "document": "documents", "observation": "observations",
        "answer": "datasets"}
GOOD, BAD = "It got better.", "It got worse."


class Twins(Quoted):
    """A project with more sources: ``make`` gives one of a kind, and a quote of its first line."""

    def __init__(self, k):
        super().__init__(k, "Zelenka")

    def make(self, kind: str, name: str, words: str) -> tuple[int, dict]:
        if kind == "conversation":
            made, (line, *_) = self.interview(name, words, "Nobody asks.")
        elif kind == "document":
            made, (line, *_) = self.text_document(name, words, "It was cold.")
        elif kind == "observation":
            made = self.post("observations", {"name": name})["id"]
            line = self.post(f"observations/{made}/segments", {
                "start_time": 0.0, "end_time": 20.0, "text": words})["id"]
            return made, attrs(self.quote(segment_id=line, start_time=5.0, end_time=9.0))
        else:
            made, _, (cell, *_) = self.survey(name, words, "Too many forms")
            return made, attrs(self.quote(dataset_value_id=cell))
        return made, attrs(self.quote(segment_id=line))

    def call(self, kind: str, source: int, name: str) -> None:
        self.patch(f"{PATH[kind]}/{source}", {"name": name})

    def drop(self, kind: str, source: int) -> None:
        self.delete(f"{PATH[kind]}/{source}")

    def unplace(self, copy: dict) -> None:
        """Its quote is deleted; the copy on the Canvas stays."""
        self.delete(f"excerpts/{copy['excerptId']}")

    def shown(self) -> list[tuple[str, str]]:
        ((content,),) = sql("SELECT content FROM canvas_themes WHERE id = :i", i=self.section)
        return [(n["attrs"]["displayText"], n["attrs"]["sourceContext"])
                for n in json.loads(content)["content"] if n["type"] == "excerpt-embed"]

    def had_the_id_first(self, talk: int, name: str) -> None:
        """The trail as 1.6 left it: a conversation was deleted, and the next one took its id."""
        for at, action in ((-2, "imported"), (-1, "deleted")):
            sql("INSERT INTO audit_entries (id, project_id, action, entity_type, entity_id, details, "
                "timestamp) VALUES (:i, :p, :a, 'conversation', :e, :d, '2026-01-01')",
                i=at, p=self.pid, a=action, e=talk, d=json.dumps({"name": name}))


# ── #2166: a namesake ───────────────────────────────────────────────────────

class TestADeletedNamesake:
    @pytest.mark.parametrize("kind", KINDS)
    def test_its_quote_keeps_its_name(self, client, kind):
        w = Twins(client)
        first, quoted = w.make(kind, "Wave", BAD)
        second, _ = w.make(kind, "Wave", GOOD)
        w.save(embed(quoted))
        w.post(f"canvases/{w.canvas}/snapshots", {"name": "Before"})
        w.drop(kind, first)
        w.call(kind, second, "Wave 2")
        assert w.lines() == versions(w) == [quoted["sourceContext"]]
        w.save()
        w.save(embed(quoted))               # and from a page opened before: the trail is asked
        assert w.lines() == [quoted["sourceContext"]]

    @pytest.mark.parametrize("kind", KINDS)
    def test_the_first_start_after_the_update_leaves_it(self, client, kind):
        """Nobody touches anything: the older version renamed the namesake, and the app starts."""
        w = Twins(client)
        first, quoted = w.make(kind, "Wave", BAD)
        second, _ = w.make(kind, "Wave", GOOD)
        w.drop(kind, first)
        w.call(kind, second, "Wave 2")
        w.save(embed(quoted))
        w.post(f"canvases/{w.canvas}/snapshots", {"name": "Before"})
        assert w.lines() == [quoted["sourceContext"]]
        sql("PRAGMA user_version = 0")
        start_the_app()
        assert sql("PRAGMA user_version") == [(2,)]
        assert w.lines() == versions(w) == [quoted["sourceContext"]]

    @pytest.mark.parametrize("kind", ["conversation", "document", "answer"])
    def test_in_an_imported_project(self, client, kind):
        """It has no entry for where a source came from. The deletion made here says its name."""
        w = Twins(client)
        first, quoted = w.make(kind, "Wave", BAD)
        second, _ = w.make(kind, "Wave", GOOD)
        sql("DELETE FROM audit_entries WHERE project_id = :p", p=w.pid)
        w.save(embed(quoted))
        w.drop(kind, first)
        w.call(kind, second, "Wave 2")
        assert w.lines() == [quoted["sourceContext"]]

    @pytest.mark.parametrize("kind", ["document", "answer"])
    def test_that_said_the_same(self, client, kind):
        """*No* is an answer in every survey. The entry that made the quote is from before the second
        source was here."""
        w = Twins(client)
        first, quoted = w.make(kind, "Wave", "No")
        w.save(embed(quoted))
        w.drop(kind, first)
        second, _ = w.make(kind, "Wave", "No")
        w.call(kind, second, "Wave 2")
        assert w.lines() == [quoted["sourceContext"]]

    @pytest.mark.parametrize("kind", KINDS)
    def test_the_other_ones_own_quote_follows(self, client, kind):
        """The control: a file imported wrongly, deleted, and imported again. Its quote was deleted
        from the board, and the name it was given leaves the report all the same."""
        w = Twins(client)
        first, _ = w.make(kind, "Wave", BAD)
        w.drop(kind, first)
        second, quoted = w.make(kind, "Wave", BAD)
        w.save(embed(quoted))
        w.unplace(quoted)
        w.call(kind, second, "Wave 2")
        assert w.lines() == [quoted["sourceContext"].replace("Wave", "Wave 2")]

    def test_a_variable_added_by_hand(self, client):
        w = Twins(client)
        copies, columns = [], []
        for _ in range(2):
            made = w.post(f"datasets/{w.dataset}/columns/manual",
                          {"column_text": "Notes", "column_type": "open_text"})["id"]
            ((cell,),) = sql("SELECT min(id) FROM dataset_values WHERE column_id = :c", c=made)
            w.patch(f"datasets/{w.dataset}/values/{cell}", {"value_text": f"Note {made}"})
            copies.append(attrs(w.quote(dataset_value_id=cell)))
            columns.append(made)
        w.save(embed(copies[0]))
        w.delete(f"datasets/{w.dataset}/columns/{columns[0]}/manual")
        w.patch(f"datasets/{w.dataset}/columns/{columns[1]}/header", {"column_text": "Remarks"})
        assert w.lines() == [copies[0]["sourceContext"]] == ["Survey of Zelenka › Notes"]

    def test_an_id_given_out_again_under_the_same_name(self, client):
        """Before 1.7.0 the next conversation took the deleted one's id. Both were *Talk*."""
        w = Twins(client)
        talk, quoted = w.make("conversation", "Talk", GOOD)
        w.had_the_id_first(talk, "Talk")
        gone = {**quoted, "excerptId": 99999, "displayText": "A sentence long gone."}
        w.save(embed(gone), embed(quoted))
        w.unplace(quoted)
        w.call("conversation", talk, "T1")
        assert w.shown() == [("A sentence long gone.", "Talk"), (GOOD, "T1")]

    def test_an_id_given_out_again_under_another_name(self, client):
        """The words are in the one that has the id now, and the line is the earlier one's."""
        w = Twins(client)
        talk, quoted = w.make("conversation", "Talk", "No")
        w.had_the_id_first(talk, "Interview")
        w.save(embed({**quoted, "excerptId": 99999, "sourceContext": "Interview"}))
        assert w.lines() == ["Interview"]
        w.save()
        sql("DELETE FROM audit_entries WHERE id < 0")       # the control: no earlier one
        w.save(embed({**quoted, "excerptId": 99999, "sourceContext": "Interview"}))
        assert w.lines() == ["Talk"]


class TestALivingNamesake:
    """The last to have a name does not get every line with it."""

    def test_two_headings_that_were_one(self, client):
        """A survey asks *Other* twice, and the researcher tells them apart afterwards. Nobody logs
        what a heading was at the import: the words decide."""
        w = Twins(client)
        w.dataset, columns, cells = self.two_columns(w)
        a, b = (attrs(w.quote(dataset_value_id=c)) for c in cells)
        w.save(embed(a), embed(b))
        w.unplace(a)
        w.unplace(b)
        w.patch(f"datasets/{w.dataset}/columns/{columns[0]}/header", {"column_text": "Other job"})
        w.patch(f"datasets/{w.dataset}/columns/{columns[1]}/header", {"column_text": "Other home"})
        assert w.shown() == [("Baker", "S › Other"), ("Boat", "S › Other home")]

    @staticmethod
    def two_columns(w: Twins) -> tuple[int, list[int], list[int]]:
        config = {"name": "S", "column_configs": [
            {"column_index": i, "column_type": "open_text", "column_text": "Other"} for i in (0, 1)]}
        made = ok(w.k.c.post(
            f"{w.P}/datasets/import", data={"import_config": json.dumps(config)},
            files={"file": ("s.csv", b"Other,Other.1\nBaker,Boat", "text/csv")},
            headers=w.k.H))["dataset_id"]
        grid = w.get(f"datasets/{made}/data")
        columns = [c["id"] for c in grid["columns"]]
        return made, columns, [grid["rows"][0]["values"][str(c)]["id"] for c in columns]

    def test_a_dataset_that_had_the_name_between_two_others(self, client):
        """A dataset's rename is logged without the name. So one renamed twice may have had it."""
        w = Twins(client)
        first, quoted = w.make("answer", "A", BAD)
        second, _ = w.make("answer", "B", GOOD)
        w.call("answer", first, "Wave")
        w.save(embed({**quoted, "sourceContext": "Wave › Why"}))
        w.unplace(quoted)
        w.save()                            # the page has it still, and no line here follows
        w.call("answer", first, "Wave 1")
        w.call("answer", second, "Wave")
        w.call("answer", second, "Wave 2")
        w.call("answer", second, "Wave")
        w.save(embed({**quoted, "sourceContext": "Wave › Why"}))
        w.call("answer", second, "Wave 2")
        assert w.lines() == ["Wave › Why"]


class TestStillFollows:
    """What #2128 built. Nothing here had another holder of its name."""

    def test_a_conversation_id_from_another_project(self, client):
        """An import left it before #1068. It was never here, so it is no deleted source."""
        w = Twins(client)
        talk, quoted = w.make("conversation", "Wave", GOOD)
        w.save(embed({**quoted, "conversationId": 99999}))
        w.unplace(quoted)
        w.call("conversation", talk, "Wave 2")
        assert w.lines() == ["Wave 2"]

    def test_after_a_file_took_the_projects_place(self, client):
        """The trail goes with the project: what it says of before is of sources that are gone, and
        the file brought the same names. The line was corrected since, so its words decide nothing."""
        w = Twins(client)
        letter, quoted = w.make("document", "Wave", GOOD)
        w.save(embed({**quoted, "displayText": "As it was before a correction."}))
        w.unplace(quoted)
        done = ok(client.c.post(
            "/api/projects/import-project", headers=client.H,
            data={"import_mode": "overwrite", "target_project_id": str(w.pid)},
            files={"file": ("p.mmproject", export(client, w.pid), "application/zip")}))
        w.P = f"/api/projects/{done['project_id']}"
        letter = next(d["id"] for d in w.get("documents") if d["name"] == "Wave")
        canvas = w.get("canvases")
        w.canvas = (canvas if isinstance(canvas, list) else canvas["canvases"])[0]["id"]
        w.call("document", letter, "Wave 2")
        assert w.lines() == ["Wave 2"]


# ── #2177: another person's words ───────────────────────────────────────────

ANNS, BOBS = "No I do not trust the new manager", "Yes I do trust the new manager"


class TestAnotherQuotesWords:
    """A copy of a DELETED quote whose id a later quote was given, as it could be before 1.7.0. The
    two are alike enough to be one quote before and after a correction."""

    @pytest.mark.parametrize("anns_talk", ["is there", "was renamed", "was deleted"])
    @pytest.mark.parametrize("kind", ["conversation", "observation"])
    def test_it_names_her_conversation(self, client, kind, anns_talk):
        w = Twins(client)
        ann, her = w.make(kind, "Ann talk", ANNS)
        _, his = w.make(kind, "Bob talk", BOBS)
        if anns_talk == "was renamed":
            w.call(kind, ann, "E201")
        elif anns_talk == "was deleted":
            w.drop(kind, ann)
        w.save(embed({**her, "excerptId": his["excerptId"]}), embed(his))
        name = "E201" if anns_talk == "was renamed" else "Ann talk"
        times = TIMES if kind == "observation" else ""
        assert w.shown() == [(ANNS, name + times), (BOBS, "Bob talk" + times)]

    @pytest.mark.parametrize("anns_letter", ["is there", "was deleted"])
    @pytest.mark.parametrize("kind", ["document", "answer"])
    def test_its_line_is_her_letters(self, client, kind, anns_letter):
        """A document's quote names no source. Its line does."""
        w = Twins(client)
        ann, her = w.make(kind, "Ann", ANNS)
        _, his = w.make(kind, "Bob", BOBS)
        if anns_letter == "was deleted":
            w.drop(kind, ann)
        w.save(embed({**her, "excerptId": his["excerptId"]}))
        assert w.shown() == [(ANNS, her["sourceContext"])]

    @pytest.mark.parametrize("kind", ["document", "answer"])
    def test_her_letter_is_renamed_and_both_had_said_the_same(self, client, kind):
        """His quote has the id and the words. Her letter has the name."""
        w = Twins(client)
        ann, her = w.make(kind, "Ann", "Yes.")
        _, his = w.make(kind, "Bob", "Yes.")
        w.save(embed({**her, "excerptId": his["excerptId"]}), embed(his))
        w.call(kind, ann, "L1")
        assert [line for _, line in w.shown()] == [
            her["sourceContext"].replace("Ann", "L1"), his["sourceContext"]]

    def test_both_ids_were_given_out_again(self, client):
        w = Twins(client)
        talk, his = w.make("conversation", "Bob talk", BOBS)
        w.had_the_id_first(talk, "Ann talk")
        w.save(embed({**his, "displayText": ANNS, "sourceContext": "Ann talk"}))
        assert w.shown() == [(ANNS, "Ann talk")]

    def test_the_first_start_leaves_it(self, client):
        w = Twins(client)
        _, her = w.make("conversation", "Ann talk", ANNS)
        _, his = w.make("conversation", "Bob talk", BOBS)
        w.save(embed({**her, "excerptId": his["excerptId"]}))
        sql("PRAGMA user_version = 0")
        start_the_app()
        assert w.shown() == [(ANNS, "Ann talk")]

    def test_his_line_is_corrected_and_both_had_said_the_same(self, client):
        w = Twins(client)
        _, her = w.make("conversation", "Ann talk", "Yes.")
        talk, his = w.make("conversation", "Bob talk", "Yes.")
        w.save(embed({**her, "excerptId": his["excerptId"]}), embed(his))
        turn = sql("SELECT min(id) FROM segments WHERE conversation_id = :c", c=talk)[0][0]
        ok(client.c.patch(f"/api/conversations/{talk}/segments/{turn}",
                          json={"text": "Yes, always."}, headers=client.H))
        assert w.shown() == [("Yes.", "Ann talk"), ("Yes, always.", "Bob talk")]

    @pytest.mark.parametrize("kind", KINDS)
    def test_a_copy_from_before_a_correction_follows(self, client, kind):
        """The control: what #2133 built."""
        w = Twins(client)
        source, his = w.make(kind, "Bob", BOBS)
        before = embed({**his, "displayText": "Yes I do trust the manager"})
        w.save(before)
        assert w.shown() == [(BOBS, his["sourceContext"])]
        w.save()
        w.call(kind, source, "B1")          # and from before a rename as well
        w.save(before)
        assert w.shown() == [(BOBS, his["sourceContext"].replace("Bob", "B1"))]
