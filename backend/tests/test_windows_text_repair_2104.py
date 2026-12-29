"""#2104 (D446) — the quotation marks and dashes 1.9.0 lost from a Windows text document.

1.9.0 read a `.txt` that is not UTF-8 as latin-1, where Windows' marks are invisible control
characters. `services/windows_text_repair.py` owns the rule. Here: every door that brings such a
document in, entered where the product enters it (the start's list of repairs, which a restore
runs too, and each way of opening a project file); every place that holds a copy of the words;
and what must be left as it is. Every document here is imported through the real page's request,
then given the text 1.9.0 stored for it: Windows' bytes read as latin-1.
"""
import json

import pytest
from sqlalchemy import event, text
from starlette.testclient import TestClient

from app.config import get_documents_dir
from app.database import Base, SessionLocal, engine
from app.main import app
from app.models.canvas import CanvasSnapshot, CanvasTheme
from app.models.document import Document
from app.models.excerpt import Excerpt
from app.models.segment import Segment
from app.services import windows_text_repair
from app.services.data_repairs import run_data_repairs
from tests.archive_support import rewrite_as_v6

FIRST = "\u201cIt\u2019s fine\u201d \u2014 she said."
#: Four words as 1.9.0 counted them (its ellipsis was a space), three as written.
SECOND = "wait\u2026then we left"
PLAIN = "Nothing to repair here."
QUOTE = FIRST[:11]


def old(words: str) -> str:
    """What 1.9.0 stored for these words."""
    return words.encode("cp1252").decode("latin-1")


assert old(FIRST) != FIRST and len(old(FIRST)) == len(FIRST) and len(old(SECOND).split()) == 4


@pytest.fixture(scope="module")
def client():
    Base.metadata.create_all(bind=engine)
    with TestClient(app) as c:
        c.headers["X-CSRF-Token"] = c.get("/api/auth/status").json()["user"]["csrf_token"]
        yield c
    Base.metadata.drop_all(bind=engine)


@pytest.fixture
def k(client):
    """The repair reads every project, so each test starts with none."""
    yield client
    with SessionLocal() as db:
        for table in ("projects", "audit_entries"):
            db.execute(text(f"DELETE FROM {table}"))
        db.commit()


def _embed(quote_id, words, **attrs):
    return {"type": "excerpt-embed", "attrs": {
        "excerptId": quote_id, "displayText": words, "sourceContext": "memo",
        "conversationId": None, "observationId": None, **attrs}}


#: A drift stamp: the figures a row printed when its inference was saved.
STAMP = {"hash": "abc", "cells": {"code:1:High": "3 of 9"}, "stamped_at": "2026-11-01T00:00:00Z"}


def _pinned(quote_id, words):
    return {"type": "joint-display", "attrs": {"displayKey": "d", "figureEpoch": 1, "display": {"rows": [
        {"key": "r", "construct": "Trust", "baseline": STAMP, "pins": [_embed(quote_id, words)["attrs"]]}]}}}


class Old:
    """A project as 1.9.0 left it."""

    def __init__(self, k, name="Study"):
        self.k = k
        self.pid = k.post("/api/projects", json={"name": name}).json()["id"]
        self.at = f"/api/projects/{self.pid}"

    def document(self, *paragraphs, name="memo", raw=None) -> list[int]:
        """Import the paragraphs as Windows text, then store them as 1.9.0 did."""
        body = "\n\n".join(paragraphs).encode("cp1252") if raw is None else raw
        r = self.k.post(f"{self.at}/documents/import", files={"file": (f"{name}.txt", body, "text/plain")})
        assert r.status_code == 200 and not r.json().get("error"), r.text
        with SessionLocal() as db:
            doc = db.query(Document).filter_by(project_id=self.pid).order_by(Document.id.desc()).first()
            segments = db.query(Segment).filter_by(document_id=doc.id).order_by(Segment.sequence_order).all()
            assert [s.text for s in segments] == list(paragraphs)
            for s in segments:
                if raw is None:
                    s.text = old(s.text)
                    s.word_count = len(s.text.split())
            db.commit()
            return [s.id for s in segments]

    def quote(self, segment_id, start=None, end=None) -> int:
        r = self.k.post(f"{self.at}/excerpts", json={
            "segment_id": segment_id, "start_offset": start, "end_offset": end})
        assert r.status_code < 300, r.text
        return r.json()["id"]

    def section(self, *nodes) -> int:
        """A Canvas section holding these, with a saved version of the Canvas taken after it."""
        cid = self.k.post(f"{self.at}/canvases", json={"name": "Findings"}).json()["id"]
        tid = self.k.post(f"{self.at}/canvases/{cid}/themes", json={"name": "One"}).json()["id"]
        r = self.k.patch(f"{self.at}/canvases/{cid}/themes/{tid}",
                         json={"content": {"type": "doc", "content": list(nodes)}})
        assert r.status_code < 300, r.text
        assert self.k.post(f"{self.at}/canvases/{cid}/snapshots", json={"name": "Before"}).status_code == 201
        return tid

    def exported(self) -> bytes:
        return self.k.get(f"{self.at}/export-project").content

    def opened(self, blob, mode="new", **data):
        r = self.k.post("/api/projects/import-project", data={"import_mode": mode, **data},
                        files={"file": ("copy.mmproject", blob, "application/zip")})
        return r


def start():
    """What the app's start and a restore both run."""
    run_data_repairs(SessionLocal)


def words_of(segment_ids) -> list[tuple[str, int]]:
    with SessionLocal() as db:
        return [(s.text, s.word_count) for s in (db.get(Segment, i) for i in segment_ids)]


def passages(pid) -> list[str]:
    with SessionLocal() as db:
        return [t for (t,) in db.query(Segment.text).join(Document).filter(Document.project_id == pid)
                .order_by(Segment.id)]


def canvas_words(pid) -> list[str]:
    """Every copy a project's Canvases hold, as one text each: a section's content and its search
    text, and the same two in each saved version."""
    out = []
    with SessionLocal() as db:
        for theme in db.query(CanvasTheme).join(CanvasTheme.canvas).filter_by(project_id=pid):
            out += [json.dumps(json.loads(theme.content), ensure_ascii=False), theme.searchable_text]
        for version in db.query(CanvasSnapshot).join(CanvasSnapshot.canvas).filter_by(project_id=pid):
            for t in json.loads(version.snapshot_data)["themes"]:
                content = t["content"]
                content = json.loads(content) if isinstance(content, str) else content
                out += [json.dumps(content, ensure_ascii=False), t["searchable_text"]]
    return out


class TestTheStart:
    def test_the_words_come_back_and_are_counted_again(self, k):
        ids = Old(k).document(FIRST, SECOND, PLAIN)
        assert words_of(ids)[1] == (old(SECOND), 4)
        start()
        assert words_of(ids) == [(FIRST, 5), (SECOND, 3), (PLAIN, 4)]

    def test_every_windows_mark_becomes_its_own_letter(self, k):
        letters = "".join(bytes([b]).decode("cp1252", "ignore") for b in range(0x80, 0xA0))
        assert len(letters) == 27
        ids = Old(k).document(f"a{letters}z")
        start()
        assert words_of(ids)[0][0] == f"a{letters}z"

    def test_a_hidden_passage_too_since_an_undo_brings_it_back(self, k):
        ids = Old(k).document(FIRST, SECOND)
        with SessionLocal() as db:
            db.get(Segment, ids[0]).merged_into_id = ids[1]
            db.commit()
        start()
        assert words_of(ids)[0][0] == FIRST

    def test_a_quote_keeps_its_place_and_reads_right(self, k):
        project = Old(k)
        [sid] = project.document(FIRST)
        project.quote(sid, 0, len(QUOTE))
        start()
        [quote] = k.get(f"{project.at}/excerpts").json()["excerpts"]
        assert (quote["start_offset"], quote["end_offset"], quote["excerpt_text"]) == (0, len(QUOTE), QUOTE)

    def test_a_second_start_writes_nothing(self, k):
        project = Old(k)
        [sid] = project.document(FIRST)
        project.section(_embed(project.quote(sid, 0, len(QUOTE)), old(QUOTE)))
        start()
        writes = []

        def seen(conn, cursor, statement, *rest):
            if statement.lstrip().upper().startswith(("UPDATE", "INSERT", "DELETE")):
                writes.append(statement)
        event.listen(engine, "before_cursor_execute", seen)
        try:
            with SessionLocal() as db:
                assert windows_text_repair.repair_text_documents(db) == windows_text_repair.TextRepair()
        finally:
            event.remove(engine, "before_cursor_execute", seen)
        assert writes == []

    def test_the_question_every_start_asks_goes_in_by_the_documents(self, k):
        """Asked from the segments it would read every turn of every conversation."""
        sql = windows_text_repair._held().compile(engine)
        with SessionLocal() as db:
            plan = [r[3] for r in db.connection().exec_driver_sql(
                f"EXPLAIN QUERY PLAN {sql}", tuple(sql.params[p] for p in sql.positiontup))]
        assert plan[0].startswith("SCAN documents") and "ix_segments_document" in plan[1], plan

    def test_a_failure_does_not_stop_the_start(self, k, monkeypatch):
        ids = Old(k).document(FIRST)

        def fails(*_):
            raise RuntimeError("no")
        monkeypatch.setattr(windows_text_repair, "_repair_canvases", fails)
        start()
        assert words_of(ids)[0][0] == old(FIRST)  # all or nothing: never the words without their quotes


class TestQuotesOnACanvas:
    def test_a_section_its_search_text_and_a_saved_version(self, k):
        project = Old(k)
        [sid] = project.document(FIRST)
        project.section(_embed(project.quote(sid, 0, len(QUOTE)), old(QUOTE)))
        assert all(old(QUOTE) in held for held in canvas_words(project.pid))
        start()
        held = canvas_words(project.pid)
        assert len(held) == 4 and all(QUOTE in h and old(QUOTE) not in h for h in held)

    def test_a_pinned_quote_and_the_row_does_not_say_changed(self, k):
        project = Old(k)
        [sid] = project.document(FIRST)
        tid = project.section(_pinned(project.quote(sid, 0, len(QUOTE)), old(QUOTE)))
        start()
        assert all(QUOTE in h and old(QUOTE) not in h for h in canvas_words(project.pid))
        with SessionLocal() as db:
            [row] = json.loads(db.get(CanvasTheme, tid).content)["content"][0]["attrs"]["display"]["rows"]
        assert row["baseline"] == STAMP

    def test_a_quote_of_a_passage_edited_since(self, k):
        """The embed is a copy from before the edit, so only its id says whose it is."""
        project = Old(k)
        [sid, _] = project.document(FIRST, SECOND)
        project.section(_embed(project.quote(sid), old(FIRST)))
        with SessionLocal() as db:
            db.get(Segment, sid).text = "It was fine, she said."
            db.commit()
        start()
        assert all(FIRST in h for h in canvas_words(project.pid))

    def test_a_deleted_quote_by_its_words(self, k):
        project = Old(k)
        project.document(FIRST)
        project.section(_embed(None, old(QUOTE)), _embed(987_654, old(QUOTE)))
        start()
        assert all(old(QUOTE) not in h and h.count(QUOTE) == 2 for h in canvas_words(project.pid))

    @pytest.mark.parametrize("attrs", [{"conversationId": 5}, {"observationId": 5}])
    def test_CONTROL_a_deleted_quote_from_somewhere_else_stays(self, k, attrs):
        project = Old(k)
        project.document(FIRST)
        project.section(_embed(None, old(QUOTE), **attrs), _embed(None, old("\u201cElsewhere\u201d")))
        start()
        assert all(old(QUOTE) in h and old("\u201cElsewhere\u201d") in h for h in canvas_words(project.pid))

    def test_CONTROL_a_survey_answers_quote_stays_with_its_answer(self, k):
        """A withdrawal finds an answer's quote by its exact words, and answers are not repaired."""
        project = Old(k)
        project.document(FIRST)
        r = k.post(f"{project.at}/datasets/import", files={"file": ("s.csv", b"ID,Why\n1,x\n", "text/csv")},
                   data={"import_config": json.dumps({"name": "S", "column_configs": [
                       {"column_index": 0, "column_name": "ID", "column_text": "ID", "column_type": "skip"},
                       {"column_index": 1, "column_name": "Why", "column_text": "Why", "column_type": "open_text"}]})})
        assert r.status_code == 200, r.text
        with SessionLocal() as db:
            db.execute(text("UPDATE dataset_values SET value_text = :t"), {"t": old(QUOTE)})
            vid = db.execute(text("SELECT id FROM dataset_values")).scalar_one()
            db.commit()
        quote = k.post(f"{project.at}/excerpts", json={"dataset_value_id": vid}).json()["id"]
        project.section(_embed(quote, old(QUOTE)))
        start()
        assert all(old(QUOTE) in h for h in canvas_words(project.pid))
        with SessionLocal() as db:
            assert db.execute(text("SELECT value_text FROM dataset_values")).scalar_one() == old(QUOTE)

    def test_another_projects_canvas_is_its_own(self, k):
        Old(k, "One").document(FIRST)
        other = Old(k, "Two")
        other.document(SECOND)
        other.section(_embed(None, old(QUOTE)))
        start()
        assert all(old(QUOTE) in h for h in canvas_words(other.pid))

    def test_a_section_that_cannot_be_read_stops_nothing_else(self, k):
        project = Old(k)
        [sid] = project.document(FIRST)
        quote = project.quote(sid, 0, len(QUOTE))
        broken, good = (project.section(_embed(quote, old(QUOTE))) for _ in range(2))
        with SessionLocal() as db:
            db.execute(text("UPDATE canvas_themes SET content = '{broken' WHERE id = :i"), {"i": broken})
            db.commit()
        start()
        with SessionLocal() as db:
            assert db.get(CanvasTheme, broken).content == "{broken"
            assert QUOTE in db.get(CanvasTheme, good).searchable_text
        assert words_of([sid])[0][0] == FIRST


class TestWhatIsLeftAsItIs:
    @pytest.mark.parametrize("source_format", ["docx", "pdf"])
    def test_a_word_or_pdf_document(self, k, source_format):
        ids = Old(k).document(FIRST)
        with SessionLocal() as db:
            db.query(Document).update({Document.source_format: source_format})
            db.commit()
        start()
        assert words_of(ids)[0][0] == old(FIRST)

    def test_a_document_with_a_letter_windows_text_does_not_have(self, k):
        """All of it, the passages that could be read included."""
        project = Old(k)
        ids = project.document(FIRST, PLAIN)
        with SessionLocal() as db:
            db.get(Segment, ids[1]).text = "\x8d\x93"
            db.commit()
        beside = project.document(FIRST, name="beside")
        start()
        assert [t for t, _ in words_of(ids)] == [old(FIRST), "\x8d\x93"]
        assert words_of(beside)[0][0] == FIRST

    def test_a_document_whose_own_file_is_utf_8(self, k):
        """1.9.0 read it as it stands, so the character was in the file: U+0085 ends a line on
        some systems, and would come out as an ellipsis nobody wrote."""
        words = "one line\x85the next"
        ids = Old(k).document(words, raw=words.encode("utf-8"))
        start()
        assert words_of(ids)[0][0] == words

    def test_a_document_whose_file_was_not_kept_is_repaired(self, k):
        project = Old(k)
        ids = project.document(FIRST)
        with SessionLocal() as db:
            doc_id = db.get(Segment, ids[0]).document_id
        (get_documents_dir() / str(project.pid) / str(doc_id) / "original.txt").unlink()
        start()
        assert words_of(ids)[0][0] == FIRST


@pytest.fixture
def older(k):
    """A project of 1.9.0's, with a quote on a Canvas, and the copy exported from it."""
    project = Old(k)
    project.ids = project.document(FIRST, SECOND, PLAIN)
    project.section(_embed(project.quote(project.ids[0], 0, len(QUOTE)), old(QUOTE)),
                    _pinned(None, old(QUOTE)))
    project.copy = project.exported()
    assert old(FIRST) in passages(project.pid)
    return project


class TestAProjectFile:
    def _right(self, pid):
        assert passages(pid) == [FIRST, SECOND, PLAIN]
        with SessionLocal() as db:
            assert [w for (w,) in db.query(Segment.word_count).join(Document)
                    .filter(Document.project_id == pid).order_by(Segment.id)] == [5, 3, 4]
        held = canvas_words(pid)
        assert held and all(QUOTE in h and old(QUOTE) not in h for h in held)

    @pytest.mark.parametrize("shape", ["today's", "before the .jsonl members"])
    def test_opened_as_a_new_project(self, older, shape, tmp_path):
        if shape != "today's":
            (tmp_path / "a").write_bytes(older.copy)
            older.copy = rewrite_as_v6(tmp_path / "a", tmp_path / "b").read_bytes()
        r = older.opened(older.copy)
        assert r.status_code == 200, r.text
        self._right(r.json()["project_id"])

    def test_opened_over_the_project_it_came_from(self, older):
        r = older.opened(older.copy, "overwrite", target_project_id=str(older.pid))
        assert r.status_code == 200, r.text
        self._right(r.json()["project_id"])

    def test_merged_into_the_repaired_project(self, older):
        start()
        with SessionLocal() as db:
            before = db.execute(text("SELECT id, text, word_count FROM segments ORDER BY id")).all()
        r = older.opened(older.copy, "merge", target_project_id=str(older.pid))
        assert r.status_code == 200, r.text
        with SessionLocal() as db:
            assert db.execute(text("SELECT id, text, word_count FROM segments ORDER BY id")).all() == before

    def test_a_merge_brings_a_new_document_in_repaired(self, older, k):
        """The colleague's own document, in a copy that also holds the shared one."""
        extra = older.document(SECOND, name="theirs")
        copy = older.exported()
        with SessionLocal() as db:
            doc_id = db.get(Segment, extra[0]).document_id
        assert k.delete(f"{older.at}/documents/{doc_id}").status_code < 300
        start()
        r = older.opened(copy, "merge", target_project_id=str(older.pid))
        assert r.status_code == 200, r.text
        assert passages(older.pid) == [FIRST, SECOND, PLAIN, SECOND]

    def test_CONTROL_a_merge_still_refuses_words_that_differ(self, older):
        start()
        with SessionLocal() as db:
            db.get(Segment, older.ids[2]).text = "Something else."
            db.commit()
        r = older.opened(older.copy, "merge", target_project_id=str(older.pid))
        assert r.status_code == 409 and r.json()["detail"]["kind"] == "segment_text", r.text
        assert r.json()["detail"]["diverged_sources"] == [
            {"name": "memo", "changed_segments": 1, "total_segments": 3}]

    def test_a_document_left_alone_at_the_start_still_merges(self, k):
        """The file answers the question the way the database did: from the same original."""
        words = "one line\x85the next"
        project = Old(k)
        ids = project.document(words, raw=words.encode("utf-8"))
        copy = project.exported()
        start()
        r = project.opened(copy, "merge", target_project_id=str(project.pid))
        assert r.status_code == 200, r.text
        new = project.opened(copy).json()["project_id"]
        assert words_of(ids)[0][0] == words and passages(new) == [words]

    def test_a_quote_in_the_file_is_known_by_its_id_there(self, k):
        """The embed's words are from before an edit, so its id is all there is to go by."""
        project = Old(k)
        [sid, _] = project.document(FIRST, SECOND)
        project.section(_embed(project.quote(sid), old(FIRST)))
        with SessionLocal() as db:
            db.get(Segment, sid).text = "It was fine, she said."
            db.commit()
        new = project.opened(project.exported()).json()["project_id"]
        held = canvas_words(new)
        assert held and all(FIRST in h for h in held)
        with SessionLocal() as db:
            assert db.query(Excerpt).filter_by(project_id=new).count() == 1
