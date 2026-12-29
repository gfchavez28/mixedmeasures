"""#2128 — the line under a Canvas quote follows its source's name.

A name the researcher had replaced with an ID stayed under every quote on a Canvas, in its saved
versions, in the reports and in the project file. `services/canvas_quote_sources.py` has the rule.

Everything goes in through the app's own requests (`canvas_quote_support.Quoted`). What only an
older version could leave behind is written into the database, and says so.
"""
from __future__ import annotations

import ast
import io
import json
import zipfile

import pytest
from sqlalchemy import event, text

from app.database import SessionLocal, engine
from app.models.canvas import CanvasTheme
from app.services import canvas_quote_sources as sources
from app.services.data_repairs import run_data_repairs
from tests.canvas_quote_support import KINDS, TIMES, Quoted, display, embed, quotes_in, section
from tests.guard_support import APP_DIR, app_files
from tests.test_merge_brings_back import client, export, ok  # noqa: F401 — the fixture

NAME, ID = "Zelenka", "E201"


def sql(statement: str, **params):
    db = SessionLocal()
    try:
        result = db.execute(text(statement), params)
        rows = result.fetchall() if result.returns_rows else None
        db.commit()
        return rows
    finally:
        db.close()


def as_an_older_version_left_it(w: Quoted) -> None:
    """Every Canvas copy of the project holds the old name again, and nothing has looked since."""
    for table, column in (("canvas_themes", "content"), ("canvas_snapshots", "snapshot_data")):
        sql(f"UPDATE {table} SET {column} = replace({column}, :new, :old) WHERE canvas_id IN "
            "(SELECT id FROM canvases WHERE project_id = :p)", new=ID, old=NAME, p=w.pid)
    sql("PRAGMA user_version = 0")


def start_the_app() -> None:
    run_data_repairs(SessionLocal)


def versions(w: Quoted) -> list[str]:
    """Every source line in every saved version."""
    return [q["sourceContext"] for (data,) in sql(
        "SELECT snapshot_data FROM canvas_snapshots WHERE canvas_id = :c ORDER BY id", c=w.canvas)
        for theme in json.loads(data)["themes"] for q in quotes_in(theme["content"])]


# ── A rename ────────────────────────────────────────────────────────────────

class TestARename:
    @pytest.mark.parametrize("kind", KINDS)
    def test_reaches_its_quotes_and_no_others(self, client, kind):
        w = Quoted(client, NAME)
        w.place_all()
        w.post(f"canvases/{w.canvas}/snapshots", {"name": "Before"})
        before = [w.placed[k]["sourceContext"] for k in KINDS]
        assert w.lines() == before * 2 and versions(w) == before * 2

        w.rename(kind, ID)
        after = [
            {"observation": ID + TIMES, "answer": f"{ID} › Why"}.get(kind, ID) if k == kind else line
            for k, line in zip(KINDS, before, strict=True)]
        assert w.lines() == after * 2       # in the text, then pinned in the joint display
        assert versions(w) == after * 2

    @pytest.mark.parametrize("header", [
        {"column_text": "Reason"}, {"column_name": "Reason"}])
    def test_of_a_variable(self, client, header):
        w = Quoted(client, NAME)
        w.place_all()
        w.patch(f"datasets/{w.dataset}/columns/{w.column}/header", header)
        assert w.lines().count(f"Survey of {NAME} › Reason") == 2

    def test_of_a_variable_added_by_hand(self, client):
        w = Quoted(client, NAME)
        made = w.post(f"datasets/{w.dataset}/columns/manual",
                      {"column_text": f"Said by {NAME}", "column_type": "open_text"})["id"]
        row = w.get(f"datasets/{w.dataset}/data")["rows"][0]["id"]
        sql("UPDATE dataset_values SET value_text = 'Yes' WHERE column_id = :c AND row_id = :r",
            c=made, r=row)
        ((cell,),) = sql("SELECT id FROM dataset_values WHERE column_id = :c AND row_id = :r",
                         c=made, r=row)
        quote = w.quote(dataset_value_id=cell)
        w.save(embed({**w.placed["answer"], "excerptId": quote["id"], "displayText": "Yes",
                      "sourceContext": quote["source_name"]}))
        assert w.lines() == [f"Survey of {NAME} › Said by {NAME}"]
        w.patch(f"datasets/{w.dataset}/columns/{made}/manual", {"column_text": "Said"})
        assert w.lines() == [f"Survey of {NAME} › Said"]

    @pytest.mark.parametrize("kind", KINDS)
    def test_reaches_the_copy_of_a_deleted_quote(self, client, kind):
        w = Quoted(client, NAME)
        w.place_all()
        w.unquote(kind)
        expected = w.rename_all(ID)
        assert w.lines() == [expected[k] for k in KINDS] * 2

    def test_reaches_a_quote_whose_line_was_corrected(self, client):
        """#2133 leaves the old words on the Canvas; the name under them follows all the same."""
        w = Quoted(client, NAME)
        w.place_all()
        ok(client.c.patch(f"/api/conversations/{w.conversation}/segments/{w.turns[0]}",
                          json={"text": "We are paid little.", "excerpt_offsets": [
                              {"excerpt_id": w.quotes["conversation"]["id"],
                               "start_offset": 0, "end_offset": 11}]}, headers=client.H))
        w.patch(f"documents/{w.document}/segments/{w.passages[0]}", {"text": "It is cold here."})
        expected = w.rename_all(ID)
        assert w.lines() == [expected[k] for k in KINDS] * 2

    def test_leaves_another_projects_canvas_alone(self, client):
        other, w = Quoted(client, NAME), Quoted(client, NAME)
        other.place_all()
        w.place_all()
        w.rename_all(ID)
        assert other.lines() == [other.placed[k]["sourceContext"] for k in KINDS] * 2

    def test_the_same_name_reads_no_canvas(self, client, monkeypatch):
        w = Quoted(client, NAME)
        w.place_all()
        monkeypatch.setattr(sources, "_each_section", None)
        w.patch(f"conversations/{w.conversation}",
                {"name": w.called["conversation"], "subject_id": "7"})
        with pytest.raises(TypeError):      # the control: a new name would have
            w.rename("conversation", ID)

    def test_a_section_that_cannot_be_read_stops_nothing(self, client):
        w = Quoted(client, NAME)
        w.place_all()
        broken = w.post(f"canvases/{w.canvas}/themes", {"name": "Broken"})["id"]
        sql("UPDATE canvas_themes SET content = '{\"excerpt-embed' WHERE id = :i", i=broken)
        w.rename("conversation", ID)
        ((content,),) = sql("SELECT content FROM canvas_themes WHERE id = :i", i=w.section)
        assert [q["sourceContext"] for q in quotes_in(content)][0] == ID


# ── A section is written ────────────────────────────────────────────────────

class TestAnOldNameDoesNotComeBack:
    def test_from_a_page_opened_before_the_rename(self, client):
        w = Quoted(client, NAME)
        nodes = w.place_all()
        for kind in KINDS:
            w.unquote(kind) if kind in ("conversation", "document") else None
        expected = w.rename_all(ID)
        w.save(*nodes)
        assert w.lines() == [expected[k] for k in KINDS] * 2

    def test_from_such_a_page_where_the_trail_says_nothing(self, client):
        """An imported project has no audit trail. The section as stored already has the line."""
        w = Quoted(client, NAME)
        nodes = w.place_all()
        w.unquote("document")
        w.unquote("answer")
        sql("DELETE FROM audit_entries WHERE project_id = :p", p=w.pid)
        expected = w.rename_all(ID)
        w.save(*nodes)
        assert w.lines() == [expected[k] for k in KINDS] * 2

    @pytest.mark.parametrize("kind", KINDS)
    def test_from_a_deleted_section_put_back(self, client, kind):
        """The record lives in the page: nothing reached it. A deleted quote's copy too: the audit
        trail says what its source was called."""
        w = Quoted(client, NAME)
        w.save(embed(w.placed[kind]))
        w.unquote(kind)
        record = w.delete(f"canvases/{w.canvas}/themes/{w.section}")["restore"]
        expected = w.rename_all(ID)
        assert quotes_in(record["content"])[0]["sourceContext"] == w.placed[kind]["sourceContext"]
        w.post(f"canvases/{w.canvas}/themes/restore", record)
        assert w.lines() == [expected[kind]]

    def test_from_a_saved_version_or_a_copy(self, client):
        w = Quoted(client, NAME)
        w.place_all()
        w.unquote("document")
        version = w.post(f"canvases/{w.canvas}/snapshots", {"name": "Before"})["id"]
        expected = [*w.rename_all(ID).values()] * 2
        w.save()
        w.post(f"canvases/{w.canvas}/snapshots/{version}/restore")
        assert w.lines() == expected
        copy = w.post(f"canvases/{w.canvas}/duplicate")["id"]
        assert w.lines(canvas_id=copy) == expected

    def test_the_page_does_not_say_what_a_source_is_called(self, client):
        w = Quoted(client, NAME)
        w.save(embed({**w.placed["conversation"], "sourceContext": "Somebody else"}))
        assert w.lines() == [w.called["conversation"]]

    def test_a_section_with_no_quote_asks_nothing(self, client):
        w = Quoted(client, NAME)
        db, asked = SessionLocal(), []
        theme = db.get(CanvasTheme, w.section)
        event.listen(engine, "before_cursor_execute", watch := lambda *a: asked.append(a[2]))
        try:
            sources.settle_section(db, theme, section())
            assert asked == []
            sources.settle_section(db, theme, section(*(embed(a) for a in w.placed.values())))
        finally:
            event.remove(engine, "before_cursor_execute", watch)
            db.close()
        assert len(asked) == 2, asked           # which project, and its quotes in one


# ── Whose name ──────────────────────────────────────────────────────────────

class TestWhoseName:
    """Settled as a section is saved: one door, the rule every door asks."""

    def settle(self, w: Quoted, **changed) -> str:
        kind = changed.pop("kind", "conversation")
        w.save()                                # nothing stored to take a line from
        w.save(embed({**w.placed[kind], **changed}))
        (line,) = w.lines()
        return line

    def test_an_id_given_to_another_quote_is_not_believed(self, client):
        """Until November an id was given out again: the words differ and so does the source."""
        w = Quoted(client, NAME)
        assert self.settle(w, kind="document", displayText="Another letter, long gone.",
                           sourceContext="Letter 9") == "Letter 9"
        assert self.settle(w, displayText="Another talk, long gone.", conversationId=99999,
                           sourceContext="Talk 9") == "Talk 9"

    def test_both_ids_given_to_others_are_not_believed_where_the_trail_would_know(self, client):
        """A conversation deleted and another imported: the quote's id and the conversation's can both
        be the new ones'. The trail has every name this one had, and this is none of them."""
        w = Quoted(client, NAME)
        gone = {"displayText": "Another talk, long gone.", "sourceContext": "Talk 9"}
        assert self.settle(w, **gone) == "Talk 9"
        sql("DELETE FROM audit_entries WHERE project_id = :p", p=w.pid)     # an imported project's
        assert self.settle(w, **gone) == w.called["conversation"]

    def test_a_conversations_id_given_to_another_is_not_believed(self, client):
        w = Quoted(client, NAME)
        gone = {"excerptId": 99999, "sourceContext": "Talk 9"}
        assert self.settle(w, displayText="Another talk, long gone.", **gone) == "Talk 9"
        # The control: words it does hold.
        assert self.settle(w, displayText="Nobody asks.", **gone) == w.called["conversation"]

    def test_an_import_from_before_1068_left_another_projects_conversation_id(self, client):
        w = Quoted(client, NAME)
        assert self.settle(w, conversationId=99999, sourceContext="Old") == w.called["conversation"]

    def test_a_quote_that_agrees_with_its_conversation_stays_there(self, client):
        """The quote's id is another's now, with the same words; the conversation's own id and
        name agree with the line."""
        w = Quoted(client, NAME)
        talk, _ = w.interview("Talk 2", "They pay me little.")
        assert self.settle(w, conversationId=talk, sourceContext="Talk 2") == "Talk 2"

    def test_another_projects_quote_is_not_this_ones(self, client):
        other, w = Quoted(client, "Someone"), Quoted(client, NAME)
        assert self.settle(w, kind="document", sourceContext="Letter 9",
                           excerptId=other.quotes["document"]["id"]) == "Letter 9"

    def test_a_clip_keeps_its_times_and_one_with_no_label_is_known(self, client):
        w = Quoted(client, NAME)
        w.rename("observation", ID)
        assert self.settle(w, kind="observation") == ID + TIMES
        w.patch(f"observations/{w.observation}/segments/{w.clip}", {"text": ""})
        assert self.settle(w, kind="observation", displayText="Clip 0:05.0–0:09.0",
                           sourceContext="Any" + TIMES) == ID + TIMES

    def test_a_deleted_sources_title_stays(self, client):
        w = Quoted(client, NAME)
        w.save(*(embed(w.placed[k]) for k in KINDS))
        for path in (f"conversations/{w.conversation}", f"documents/{w.document}",
                     f"observations/{w.observation}", f"datasets/{w.dataset}"):
            w.delete(path)
        w.interview("Exit - Someone", "They pay me little.")
        w.save(*(embed(w.placed[k]) for k in KINDS))
        assert w.lines() == [w.placed[k]["sourceContext"] for k in KINDS]

    def test_an_empty_line_stays_empty(self, client):
        """A document's quote had none before #736. Nothing is added to a finished report."""
        w = Quoted(client, NAME)
        assert self.settle(w, kind="document", sourceContext="") == ""

    def test_two_documents_that_had_one_name(self, client):
        """A deleted quote names no document. While either still has the name nothing says it is
        old; after that the words decide, and where they do not, nothing is guessed."""
        w = Quoted(client, NAME)
        second, passages = w.text_document(w.called["document"], "The office is cold.", "Only here.")
        only_here = w.quote(segment_id=passages[1])
        nodes = [embed(w.placed["document"]), embed({
            **w.placed["document"], "excerptId": only_here["id"], "displayText": "Only here."})]
        w.save(*nodes)
        w.unquote("document")
        w.delete(f"excerpts/{only_here['id']}")
        w.rename("document", "Letter 1")
        assert w.lines() == [w.called["document"]] * 2
        w.patch(f"documents/{second}", {"name": "Letter 2"})
        # Both documents hold the first one's words, and the trail has the quote on the first. Until
        # #2166 the rename of the second gave it *Letter 2*: the last to have a name got them all.
        assert w.lines() == ["Letter 1", "Letter 2"]
        w.save()
        w.save(*nodes)                                      # and from a page opened before
        assert w.lines() == ["Letter 1", "Letter 2"]
        # With no entry for the quote the words alone decide, and both have them.
        w.save()
        sql("DELETE FROM audit_entries WHERE project_id = :p AND entity_type = 'excerpt'", p=w.pid)
        w.save(*nodes)
        assert w.lines() == [w.called["document"], "Letter 2"]

    def test_an_earlier_holder_of_the_id_does_not_lend_its_name(self, client):
        """The trail keeps the entries of a source that is gone, under an id given out again."""
        w = Quoted(client, NAME)
        sql("INSERT INTO audit_entries (project_id, user_id, action, entity_type, entity_id, "
            "details, timestamp) SELECT project_id, user_id, 'imported', 'document', entity_id, "
            "'{\"name\": \"Letter 9\"}', timestamp FROM audit_entries WHERE entity_type = "
            "'document' AND action = 'imported'")
        sql("UPDATE audit_entries SET id = id + 100000 WHERE project_id = :p AND NOT "
            "(details = '{\"name\": \"Letter 9\"}')", p=w.pid)
        w.unquote("document")
        assert self.settle(w, kind="document", displayText="Long gone.",
                           sourceContext="Letter 9") == "Letter 9"

    def test_blanked_quotes_are_never_told_apart_by_their_looks(self, client):
        """A withdrawal takes a quote's id and its words, so two of them look the same."""
        w = Quoted(client, NAME)
        blank = {"excerptId": None, "displayText": "[withdrawn]", "conversationId": None}
        nodes = [embed({**w.placed["document"], **blank, "sourceContext": x}) for x in ("A", "B")]
        w.save(*nodes)
        w.save(*nodes)
        assert w.lines() == ["A", "B"]


# ── What older versions left ────────────────────────────────────────────────

class TestTheUpgrade:
    def test_an_older_database_is_put_right_once(self, client, monkeypatch):
        w = Quoted(client, NAME)
        w.place_all()
        w.unquote("conversation")
        w.unquote("document")
        w.post(f"canvases/{w.canvas}/snapshots", {"name": "Before"})
        expected = [*w.rename_all(ID).values()] * 2
        as_an_older_version_left_it(w)
        old = [w.placed[k]["sourceContext"] for k in KINDS] * 2
        assert w.lines() == old and versions(w) == old

        start_the_app()
        assert w.lines() == expected and versions(w) == expected
        assert sql("PRAGMA user_version") == [(2,)]
        monkeypatch.setattr(sources, "_each_section", None)
        db = SessionLocal()
        assert sources.settle_older_projects(db) == sources.Settled()   # and reads no Canvas again
        db.close()

    def test_a_failure_is_tried_again_and_does_not_stop_the_app(self, client, monkeypatch):
        w = Quoted(client, NAME)
        w.place_all()
        expected = [*w.rename_all(ID).values()] * 2
        as_an_older_version_left_it(w)
        with monkeypatch.context() as m:
            m.setattr(sources, "_each_section", None)
            start_the_app()
        assert sql("PRAGMA user_version") == [(0,)]
        start_the_app()
        assert w.lines() == expected

    def test_a_project_file_that_holds_the_old_name(self, client):
        w = Quoted(client, NAME)
        w.place_all()
        w.unquote("conversation")
        expected = [*w.rename_all(ID).values()] * 2
        as_an_older_version_left_it(w)
        blob = export(client, w.pid)
        with zipfile.ZipFile(io.BytesIO(blob)) as z:
            assert NAME.encode() in z.read("project.json")
        made = client.c.post(
            "/api/projects/import-project", headers=client.H, data={"import_mode": "new"},
            files={"file": ("p.mmproject", blob, "application/zip")})
        assert made.status_code == 200, made.text
        pid = made.json()["project_id"]
        ((copy,),) = sql("SELECT id FROM canvases WHERE project_id = :p", p=pid)
        w.P = f"/api/projects/{pid}"
        assert w.lines(canvas_id=copy) == expected
        assert NAME.encode() not in b"".join(
            z.read(n) for z in [zipfile.ZipFile(io.BytesIO(export(client, pid)))]
            for n in z.namelist())


# ── Every place that renames a source ───────────────────────────────────────

#: Every function that sets a `name`, a `column_name` or a `column_text`, or sets whatever a request
#: names, and what it means for a quote on a Canvas. A new one fails `test_every_place…` until
#: somebody decides: does it rename a conversation, a document, an observation, a dataset or a
#: variable? Then it calls `follow_rename`.
FOLLOWS = "follows"
RENAMES = {
    ("routers/conversations.py", "update_conversation"): FOLLOWS,
    ("routers/documents.py", "update_document"): FOLLOWS,
    ("routers/observations.py", "update_observation"): FOLLOWS,
    ("routers/dataset.py", "update_dataset"): FOLLOWS,
    ("routers/dataset.py", "update_column_header"): FOLLOWS,
    ("routers/dataset.py", "update_manual_column"): FOLLOWS,
    # The participant table's own columns: an ID or a score, never a quoted answer.
    ("services/participant_dataset.py", "sync_rows"): "the heading of the participants' IDs",
    ("services/participant_scores.py", "relabel_code_columns"): "the heading of a code's scores",
    # No source of a quote.
    ("routers/analysis_domains.py", "update_domain"): "a variable group",
    ("routers/codes.py", "update_category"): "a code category",
    ("routers/codes.py", "update_code"): "a code",
    ("routers/materials.py", "update_collection"): "a collection of charts",
    ("routers/memos.py", "update_memo"): "a memo",
    ("routers/metrics.py", "update_metric"): "a metric",
    ("routers/participants.py", "update_participant"): "a participant, and their speakers",
    ("routers/project_portability.py", "duplicate_project_endpoint"): "the copied project",
    ("routers/projects.py", "update_project"): "the project",
    ("routers/recode.py", "update_definition"): "a recode rule, not its variable",
    ("routers/scratchpad.py", "update_entry"): "a scratchpad entry",
    ("services/canvas.py", "update_canvas"): "a Canvas",
    ("services/canvas.py", "update_theme"): "a Canvas section",
    ("services/combined_speakers.py", "rename_combined_speakers"): "a speaker",
    ("services/withdrawal_redaction.py", "_recompose_combined_speakers"): "a speaker",
    ("services/withdrawal_redaction.py", "apply_withdrawal"): "a speaker",
}


def _renames(path) -> set[str]:
    """The functions of a module that set one of the names, or a field named by a variable."""
    found = set()
    for function in ast.walk(ast.parse(path.read_text(encoding="utf-8"))):
        if not isinstance(function, (ast.FunctionDef, ast.AsyncFunctionDef)):
            continue
        for node in ast.walk(function):
            targets = node.targets if isinstance(node, ast.Assign) else [
                node.target] if isinstance(node, (ast.AugAssign, ast.AnnAssign)) else []
            if any(isinstance(t, ast.Attribute) and t.attr in ("name", "column_name", "column_text")
                   and not (isinstance(t.value, ast.Name) and t.value.id == "self")
                   for t in targets):
                found.add(function.name)
            if isinstance(node, ast.Call) and isinstance(node.func, ast.Name) and (
                    node.func.id == "setattr") and not isinstance(node.args[1], ast.Constant):
                found.add(function.name)
            if isinstance(node, ast.Call) and isinstance(node.func, ast.Attribute) and (
                    node.func.attr in ("update", "values")):
                keys = {k.value for a in node.args if isinstance(a, ast.Dict)
                        for k in a.keys if isinstance(k, ast.Constant)}
                keys |= {k.arg for k in node.keywords}
                if keys & {"name", "column_name", "column_text"}:
                    found.add(function.name)
    return found


def test_every_place_that_renames_a_source_is_decided():
    found = {(str(p.relative_to(APP_DIR)), f)
             for p in app_files(floor=150, sentinels=("routers/dataset.py",)) for f in _renames(p)}
    assert found == set(RENAMES), {
        "not decided": sorted(found - set(RENAMES)), "gone": sorted(set(RENAMES) - found)}


def test_every_one_that_follows_calls_it():
    for (module, function), decided in RENAMES.items():
        if decided != FOLLOWS:
            continue
        tree = ast.parse((APP_DIR / module).read_text(encoding="utf-8"))
        (body,) = [n for n in ast.walk(tree) if getattr(n, "name", None) == function]
        assert "follow_rename" in {
            n.func.id for n in ast.walk(body)
            if isinstance(n, ast.Call) and isinstance(n.func, ast.Name)}, (module, function)
