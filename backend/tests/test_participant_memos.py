"""Memos about a person (ROADMAP row 63, D421) — through every door that could lose or keep one.

- A WITHDRAWAL removes the memo and every copy of its words: canvas sections, snapshots, the
  inbox, the jotting it came from, a copy left by a memo already deleted. Nothing of it may be
  left in ANY text column, and no merge brings it back.
- A plain DELETE keeps it, moved to the project's own memos.
- Its words never enter the audit trail, which outlives it and is printed in the workbook.

The sweep below reads every text column the database has, so a new place that copies a memo's
words fails here without being listed.
"""
from __future__ import annotations

import ast
import io
import json
import zipfile
from datetime import timedelta

import pytest
from fastapi import HTTPException
from sqlalchemy import String, Text, select

from app.database import Base, SessionLocal
from app.models.audit import AuditEntry
from app.models.canvas import Canvas, CanvasPendingItem, CanvasSnapshot, CanvasTheme
from app.models.memo import Memo
from app.models.participant import Participant
from app.models.project import Project
from app.models.scratchpad import ScratchpadEntry
from app.routers.memos import _validate_memo_entity
from app.services import participant_memos as pm
from app.services.canvas import create_snapshot, update_theme_content
from app.services.withdrawal_redaction import BLANKED_SEGMENT_TEXT
from app.services.withdrawal_report import build_withdrawal_report
from tests.archive_support import archive_extras, archive_payload, write_archive
from tests.guard_support import app_files
from tests.test_merge_additions import build_world, client, export, merge, ok, validate  # noqa: F401
from tests.test_withdrawal_deleted_history import _project, _withdraw

WORDS = "Quagga"          # in everything written about the person who withdraws
OTHER = "Okapi"           # in everything written about someone else


def _memo(db, about, content, mid=None, **kw):
    m = Memo(id=mid, project_id=1, numeric_id=mid or 1, entity_type="participant",
             entity_id=about, content=content, **kw)
    db.add(m); db.flush()
    return m


def _embed(memo_id, text, number=1):
    return {"type": "memo-embed", "attrs": {
        "memoId": memo_id, "numericId": number, "title": f"{text} title", "preview": f"{text} words",
        "materialTag": None, "tagNote": f"{text} beside it"}}


def _canvas(db, *embeds, pending=()):
    canvas = Canvas(project_id=1, name="Findings"); db.add(canvas); db.flush()
    theme = CanvasTheme(canvas_id=canvas.id, name="People", doc_order=0); db.add(theme); db.flush()
    update_theme_content(db, theme, {"type": "doc", "content": list(embeds)})
    for source_id in pending:
        db.add(CanvasPendingItem(canvas_id=canvas.id, item_type="memo", source_id=source_id))
    db.flush()
    create_snapshot(db, canvas.id, "Before")
    return canvas, theme


def _columns_holding(db, word) -> set[str]:
    db.flush()
    found = set()
    for table in Base.metadata.sorted_tables:
        for col in table.columns:
            if isinstance(col.type, (String, Text)):
                if any(word in str(v) for (v,) in db.execute(select(col).where(col.isnot(None)))):
                    found.add(f"{table.name}.{col.name}")
    return found


def _logged(db, memo_id, action, about=None):
    db.add(AuditEntry(project_id=1, entity_type="memo", entity_id=memo_id, action=action,
                      details=json.dumps({"entity_type": "participant", "entity_id": about})
                      if about else None))
    db.flush()


class TestAWithdrawalRemovesIt:
    def test_no_word_of_it_is_left_anywhere_and_the_report_said_so(self, db_session):
        db = db_session
        _project(db)
        mine = _memo(db, 1, f"{WORDS} one", 11, title=f"{WORDS} title")
        _memo(db, 1, f"{WORDS} archived", 12, is_archived=True)
        theirs = _memo(db, 2, f"{OTHER} one", 13)
        _logged(db, 90, "created", about=1); _logged(db, 90, "deleted")   # gone, its copy is not
        db.add(ScratchpadEntry(project_id=1, numeric_id=1, content=f"{WORDS} jotted", resolved=True,
                               resolved_into_type="memo", resolved_into_id=mine.id))
        _, theme = _canvas(db, _embed(11, WORDS), _embed(90, WORDS, 9), _embed(13, OTHER, 3),
                           pending=(11, 13))
        before = _columns_holding(db, WORDS)
        assert {"memos.content", "memos.title", "canvas_themes.content", "canvas_themes.searchable_text",
                "canvas_snapshots.snapshot_data", "scratchpad_entries.content"} <= before, "planted"

        report = build_withdrawal_report(db, db.get(Participant, 1))
        assert (report.memos_about, report.canvas_memo_copies) == (2, 4)
        out = _withdraw(db)

        assert _columns_holding(db, WORDS) == set()
        assert (out.memos_deleted, out.canvas_memo_copies_cleared) == (2, 4), "the report's own counts"
        cleared, leftover, other = json.loads(db.get(CanvasTheme, theme.id).content)["content"]
        for node in (cleared, leftover):
            assert node["attrs"]["preview"] == BLANKED_SEGMENT_TEXT
            assert node["attrs"]["memoId"] is None and node["attrs"]["numericId"] is None
        assert other["attrs"]["preview"] == f"{OTHER} words", "CONTROL: someone else's stays"
        assert db.get(Memo, theirs.id).content == f"{OTHER} one"
        assert [p.source_id for p in db.query(CanvasPendingItem)] == [13]
        (snap,) = db.query(CanvasSnapshot)
        assert [p["source_id"] for p in json.loads(snap.snapshot_data)["pending_items"]] == [13]

    def test_the_memo_is_counted_in_the_headline(self, db_session):
        db = db_session
        _project(db)
        without = build_withdrawal_report(db, db.get(Participant, 1)).total_items
        _memo(db, 1, "x", 11)
        assert build_withdrawal_report(db, db.get(Participant, 1)).total_items == without + 1

    @pytest.mark.parametrize("case", ["held by another memo now", "ended twice", "about someone else"])
    def test_a_copy_that_may_be_another_memos_is_left(self, db_session, case):
        db = db_session
        _project(db)
        _logged(db, 90, "created", about=2 if case == "about someone else" else 1)
        _logged(db, 90, "deleted")
        if case == "held by another memo now":
            db.add(Memo(id=90, project_id=1, numeric_id=5, entity_type="project", entity_id=1,
                        content=OTHER))
        if case == "ended twice":     # a memo made with no entry (a jotting, an import) held the id
            _logged(db, 90, "deleted")
        _, theme = _canvas(db, _embed(90, OTHER))
        assert build_withdrawal_report(db, db.get(Participant, 1)).canvas_memo_copies == 0
        _withdraw(db)
        assert json.loads(db.get(CanvasTheme, theme.id).content)["content"][0]["attrs"]["memoId"] == 90

    def test_an_older_jotting_pointing_at_the_same_number_stays(self, db_session):
        db = db_session
        _project(db)
        memo = _memo(db, 1, WORDS, 11)
        earlier = memo.created_at - timedelta(days=1)
        db.add(ScratchpadEntry(project_id=1, numeric_id=1, content=OTHER, resolved=True,
                               resolved_into_type="memo", resolved_into_id=11,
                               created_at=earlier, updated_at=earlier))
        db.flush()
        _withdraw(db)
        assert db.query(ScratchpadEntry).one().content == OTHER


class TestADeleteKeepsIt:
    def test_moved_to_the_project_and_saying_who_it_was_about(self, client):  # noqa: F811
        ids = build_world(client)
        pid, maria = ids["pid"], ids["P"]["M01"]
        memo = ok(client.c.post(f"/api/projects/{pid}/memos", headers=client.H, json={
            "entity_type": "participant", "entity_id": maria, "content": "Keeps to planning time."}))
        assert memo["entity_name"] == "Maria"
        ok(client.c.delete(f"/api/projects/{pid}/participants/{maria}", headers=client.H))
        (kept,) = [m for m in ok(client.c.get(f"/api/projects/{pid}/memos"))["memos"]
                   if m["id"] == memo["id"]]
        assert (kept["entity_type"], kept["entity_id"]) == ("project", pid)
        assert kept["content"] == "About Maria\n\nKeeps to planning time."

    def test_every_door_that_deletes_a_participant_decides_about_their_memos(self):
        decided = {"keep_memos_of_deleted_person", "remove_memos_about"}

        def undecided(tree):
            hits = []
            for fn in ast.walk(tree):
                if not isinstance(fn, (ast.FunctionDef, ast.AsyncFunctionDef)):
                    continue
                calls = [c for c in ast.walk(fn) if isinstance(c, ast.Call)]
                deletes = any(isinstance(c.func, ast.Attribute) and c.func.attr == "delete" and c.args
                              and isinstance(c.args[0], ast.Name) and c.args[0].id == "participant"
                              for c in calls)
                if deletes:
                    names = {c.func.id for c in calls if isinstance(c.func, ast.Name)}
                    hits.append((fn.name, bool(names & decided)))
            return hits

        found = [h for f in app_files(floor=150) for h in undecided(ast.parse(f.read_text()))]
        assert {name for name, _ in found} >= {"delete_participant", "apply_withdrawal"}, "population"
        assert all(ok_ for _, ok_ in found), found
        assert undecided(ast.parse("def d(db, participant):\n    db.delete(participant)")) == [("d", False)]


class TestItsWordsAreNeverLogged:
    def test_not_when_made_edited_or_deleted(self, client):  # noqa: F811
        ids = build_world(client)
        base = f"/api/projects/{ids['pid']}/memos"
        memo = ok(client.c.post(base, headers=client.H, json={
            "entity_type": "participant", "entity_id": ids["P"]["M01"], "title": WORDS, "content": WORDS}))
        ok(client.c.patch(f"{base}/{memo['id']}", headers=client.H, json={"content": f"{WORDS} again"}))
        ok(client.c.delete(f"{base}/{memo['id']}", params={"permanent": "true"}, headers=client.H))
        db = SessionLocal()
        try:
            entries = db.query(AuditEntry).filter(AuditEntry.entity_type == "memo",
                                                  AuditEntry.entity_id == memo["id"]).all()
            assert [e.action for e in entries] == ["created", "updated", "deleted"]
            assert not any(WORDS in (e.details or "") for e in entries)
            assert json.loads(entries[1].details)["changed"] == ["content"], "what changed is still said"
        finally:
            db.close()
        import openpyxl
        book = client.c.get(f"/api/projects/{ids['pid']}/export/excel")
        assert book.status_code == 200
        cells = [str(c.value) for ws in openpyxl.load_workbook(io.BytesIO(book.content))
                 for row in ws.iter_rows() for c in row if c.value is not None]
        assert len(cells) > 20 and not any(WORDS in c for c in cells)


class TestOwnershipAndNames:
    def test_another_projects_participant_is_refused(self, db_session):
        db = db_session
        _project(db)
        db.add(Project(id=2, name="Other", user_id=1)); db.flush()
        _validate_memo_entity(db, 1, "participant", 1)
        with pytest.raises(HTTPException) as refused:
            _validate_memo_entity(db, 2, "participant", 1)
        assert refused.value.status_code == 400

    def test_search_and_the_workbook_name_the_person(self, client):  # noqa: F811
        import openpyxl
        ids = build_world(client)
        ok(client.c.post(f"/api/projects/{ids['pid']}/memos", headers=client.H, json={
            "entity_type": "participant", "entity_id": ids["P"]["M01"], "content": WORDS}))
        found = ok(client.c.get(f"/api/projects/{ids['pid']}/search",
                                params={"q": WORDS, "types": "memos"}))
        assert [m["entity_name"] for m in found["memos"]["items"]] == ["Maria"]
        book = client.c.get(f"/api/projects/{ids['pid']}/export/excel")
        ws = openpyxl.load_workbook(io.BytesIO(book.content))["Memos"]
        assert ("Participant", "Maria") in {(r[2].value, r[3].value) for r in ws.iter_rows()}


def _imported_memo(pid, word):
    db = SessionLocal()
    try:
        return [(m.entity_type, m.entity_id) for m in db.query(Memo).filter(
            Memo.project_id == pid, Memo.content.contains(word))]
    finally:
        db.close()


class TestAProjectFile:
    def _world_with_memo(self, k):
        ids = build_world(k)
        ok(k.c.post(f"/api/projects/{ids['pid']}/memos", headers=k.H, json={
            "entity_type": "participant", "entity_id": ids["P"]["P07"], "content": WORDS}))
        return ids

    def test_duplicate_puts_it_on_the_same_person(self, client):  # noqa: F811
        ids = self._world_with_memo(client)
        copy = ok(client.c.post(f"/api/projects/{ids['pid']}/duplicate", headers=client.H))["project_id"]
        db = SessionLocal()
        try:
            pat = db.query(Participant).filter_by(project_id=copy, identifier="P07").one().id
        finally:
            db.close()
        assert pat != ids["P"]["P07"], "the copy's ids differ, or this proves nothing"
        assert _imported_memo(copy, WORDS) == [("participant", pat)]

    @pytest.mark.parametrize("in_the_copy", ["the same", "moved to its project", "a colleague's own"])
    def test_a_merge_does_not_bring_a_withdrawn_persons_memo_back(
        self, client, in_the_copy, tmp_path,  # noqa: F811
    ):
        ids = self._world_with_memo(client)
        blob = export(client, ids["pid"])
        if in_the_copy != "the same":
            payload = archive_payload(blob)
            (memo,) = [m for m in payload["memos"] if m["content"] == WORDS]
            if in_the_copy == "moved to its project":     # their record was deleted there
                memo.update(entity_type="project", entity_id=payload["project"]["_original_id"])
            else:   # written there, so no uuid here knows it: only its person says to leave it out
                memo["uuid"] = "11111111-2222-4333-8444-555555555555"
            with zipfile.ZipFile(io.BytesIO(blob)) as zf:
                manifest = json.loads(zf.read("manifest.json"))
            blob = write_archive(tmp_path / "copy.mmproject", manifest, payload,
                                 archive_extras(blob)).read_bytes()
        ok(client.c.post(f"/api/projects/{ids['pid']}/participants/{ids['P']['P07']}/withdraw",
                         headers=client.H))
        assert validate(client, blob)["merge_additions"]["memos"] == 0, "the preview says so first"
        ok(merge(client, blob, ids["pid"]))
        assert _imported_memo(ids["pid"], WORDS) == []


def test_the_name_is_read_once_for_a_list(db_session):
    db = db_session
    _project(db)
    memos = [_memo(db, 1, "a", 11), _memo(db, 2, "b", 12), _memo(db, 2, "c", 13)]
    assert pm.subject_names(db, memos) == {1: "Wren", 2: "Ola"}
    assert pm.subject_names(db, []) == {}
