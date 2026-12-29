"""#2183 and #2185 — a replaced name in the places a researcher cannot correct.

RUN on 1.9.0's code (the 2026-12-24f audit): a document imported from *Exit Zelenka.txt* and renamed
to an ID kept the file's name in the project file, and *Download Original* gave it back. A jotting kept
the page it was made on, *Conversations › Exit Zelenka*, and one made into a memo stayed whole, on no
screen, after the memo was corrected and even after it was deleted.

`test_replaced_names_2052.py` searches every text column and every member of the exported file, and saw
none of it: its document came from `letter.txt`, and no project there had a jotting.
"""

from __future__ import annotations

import io
import json
import re
import zipfile
from datetime import datetime
from pathlib import Path

import pytest

from app.database import SessionLocal
from app.models.canvas import Canvas
from app.models.conversation import Conversation
from app.models.dataset import Dataset
from app.models.document import Document
from app.models.memo import Memo
from app.models.observation import Observation
from app.models.scratchpad import ScratchpadEntry
from app.services import kept_names
from app.services.data_repairs import run_data_repairs
from tests.archive_support import archive_payload
from tests.test_merge_brings_back import client, export, ok  # noqa: F401 — the fixture
from tests.test_replaced_names_2052 import NAME, _held_in_db, _held_in_file, _project

LAYOUTS = Path(__file__).resolve().parents[2] / "frontend/src/layouts/breadcrumbs.ts"
#: The audit trail keeps a title that was changed, and shows it to no reader (#2093).
TRAIL = {"audit_entries.details"}


def _document(k, pid: int, filename: str, name: str | None = None) -> int:
    return ok(k.c.post(
        f"/api/projects/{pid}/documents/import", headers=k.H,
        data={"segmentation_mode": "paragraph", **({"name": name} if name else {})},
        files={"file": (filename, b"Dear all.\n\nThank you.", "text/plain")}))["document_id"]


def _jot(k, pid: int, place: str | None, content: str = "Think about pay") -> int:
    return ok(k.c.post(f"/api/projects/{pid}/scratchpad", headers=k.H,
                       json={"content": content, "context_hint": place}))["id"]


def _places(pid: int) -> list[str | None]:
    db = SessionLocal()
    try:
        return [p for (p,) in db.query(ScratchpadEntry.context_hint).filter(
            ScratchpadEntry.project_id == pid).order_by(ScratchpadEntry.id)]
    finally:
        db.close()


def _add(*rows) -> list[int]:
    db = SessionLocal()
    try:
        db.add_all(rows)
        db.commit()
        return [r.id for r in rows]
    finally:
        db.close()


def _import_as_new(k, blob: bytes) -> int:
    return ok(k.c.post("/api/projects/import-project", headers=k.H, data={"import_mode": "new"},
                       files={"file": ("p.mmproject", blob, "application/zip")}))["project_id"]


class TestADocumentsFileName:
    def test_an_ID_typed_at_the_import(self, client):  # noqa: F811
        pid = _project(client)
        _document(client, pid, f"Exit {NAME}.txt", "Exit P01")
        assert _held_in_db(NAME) == set()
        assert _held_in_file(export(client, pid), NAME) == set()

    def test_an_ID_typed_afterwards_and_the_download(self, client):  # noqa: F811
        pid = _project(client)
        doc = _document(client, pid, f"Exit {NAME}.txt")
        assert _held_in_file(export(client, pid), NAME) == {"project.json"}       # the control
        ok(client.c.patch(f"/api/projects/{pid}/documents/{doc}", headers=client.H,
                          json={"name": "Exit P01"}))
        assert _held_in_db(NAME) == TRAIL
        assert _held_in_file(export(client, pid), NAME) == set()
        r = client.c.get(f"/api/projects/{pid}/documents/{doc}/original")
        assert r.status_code == 200 and "Exit_P01.txt" in r.headers["content-disposition"]
        assert NAME not in str(r.headers)


#: What each kind of source is made with, and the door that renames it.
SOURCES = {
    "Conversations": (lambda pid, name: Conversation(project_id=pid, name=name), "conversations"),
    "Documents": (lambda pid, name: Document(project_id=pid, name=name, source_filename=f"{name}.txt",
                                             source_format="txt"), "documents"),
    "Observations": (lambda pid, name: Observation(project_id=pid, name=name), "observations"),
    "Datasets": (lambda pid, name: Dataset(project_id=pid, name=name), "datasets"),
    "Analysis › Canvas": (lambda pid, name: Canvas(project_id=pid, name=name), "canvases"),
}
OLD_FORMS = {"Conversations": "Conversation", "Datasets": "Dataset", "Analysis › Canvas": "Canvas"}


class TestWhereAJottingWasMade:
    @pytest.mark.parametrize("page", SOURCES)
    def test_a_rename_reaches_it(self, client, page):  # noqa: F811
        pid = _project(client)
        make, route = SOURCES[page]
        (source_id,) = _add(make(pid, f"Exit {NAME}"))
        said = [f"{page} › Exit {NAME}"]
        if page == "Datasets":
            said += [f"{page} › Exit {NAME} › Variables", f"{page} › Exit {NAME} › Append"]
        if page in OLD_FORMS:
            said.append(f"{OLD_FORMS[page]}: Exit {NAME}")
        # Not this source's: another's name that begins the same, another page, another list.
        others = [f"{page} › Exit {NAME}son", page, "Project overview", None]
        for place in said + others:
            _jot(client, pid, place)
        ok(client.c.patch(f"/api/projects/{pid}/{route}/{source_id}", headers=client.H,
                          json={"name": "Exit P01"}))
        assert _places(pid) == [p.replace(NAME, "P01") for p in said] + others

    def test_a_name_too_long_for_the_trail(self, client):  # noqa: F811
        pid = _project(client)
        long = f"{NAME} " + "x" * 245
        (cid,) = _add(Conversation(project_id=pid, name=long))
        _jot(client, pid, f"Conversations › {long}"[:254] + "…")
        ok(client.c.patch(f"/api/projects/{pid}/conversations/{cid}", headers=client.H,
                          json={"name": "P01"}))
        assert _places(pid) == ["Conversations › P01"]

    def test_two_of_one_name_and_only_one_renamed(self, client):  # noqa: F811
        """Nothing says which of them it was made on, and a guess would name the wrong person."""
        pid = _project(client)
        first, _ = _add(*(Conversation(project_id=pid, name=NAME) for _ in range(2)))
        _jot(client, pid, f"Conversations › {NAME}")
        ok(client.c.patch(f"/api/projects/{pid}/conversations/{first}", headers=client.H,
                          json={"name": "P01"}))
        assert _places(pid) == ["Conversations"]

    def test_a_source_called_as_a_page_is(self, client):  # noqa: F811
        pid = _project(client)
        (cid,) = _add(Conversation(project_id=pid, name="Import"))
        _jot(client, pid, "Conversations › Import")
        ok(client.c.patch(f"/api/projects/{pid}/conversations/{cid}", headers=client.H,
                          json={"name": "P01"}))
        assert _places(pid) == ["Conversations › Import"]

    def test_another_projects_jotting_is_left(self, client):  # noqa: F811
        pid, other = _project(client), _project(client)
        cid, _ = _add(*(Conversation(project_id=p, name=NAME) for p in (pid, other)))
        _jot(client, other, f"Conversations › {NAME}")
        ok(client.c.patch(f"/api/projects/{pid}/conversations/{cid}", headers=client.H,
                          json={"name": "P01"}))
        assert _places(other) == [f"Conversations › {NAME}"]

    def test_the_pages_are_the_ones_the_app_writes(self):
        """The lists' own pages come from `breadcrumbs.ts`: a new one there would read here as a
        source that is gone, and lose its name at the next start."""
        code = LAYOUTS.read_text()
        subs = dict(re.findall(r"sub === '([\w-]+)'\) \{\s*(?://[^\n]*\n\s*)*crumbs\.push\(\{ label: '([^']+)'",
                               code))
        assert {"import", "variable-groups", "text-coding"} <= subs.keys(), subs
        analysis = {"Qualitative", "Quantitative", "Canvas", "Codebook", "Ratings"}
        pages = {label for label in subs.values() if label not in analysis}
        assert pages == {p.split(" › ")[1] for p in kept_names._PAGES}
        assert set(re.findall(r"'(Variables|Append)'\]?", code)) == {
            v.removeprefix(" › ") for v in kept_names._VIEWS if v}


class TestAJottingMadeIntoAMemo:
    def test_only_the_memo_has_the_words(self, client):  # noqa: F811
        pid = _project(client)
        jot = _jot(client, pid, None, f"{NAME} is paid little")
        kept = _jot(client, pid, None, "Another thought")
        made = ok(client.c.post(f"/api/projects/{pid}/scratchpad/{jot}/convert", headers=client.H,
                                json={"target_type": "memo", "entity_type": "project",
                                      "entity_id": pid}))
        assert (made["resolved"], made["resolved_into_type"]) == (True, "memo")
        assert _held_in_db(NAME) == {"memos.content"}
        ok(client.c.patch(f"/api/projects/{pid}/memos/{made['resolved_into_id']}", headers=client.H,
                          json={"content": "P01 is paid little"}))
        assert _held_in_db(NAME) == set()
        assert _held_in_file(export(client, pid), NAME) == set()
        left = ok(client.c.get(f"/api/projects/{pid}/scratchpad"))["entries"]
        assert [e["id"] for e in left] == [kept]


def _as_1_9_0_left_it(pid: int) -> None:
    """A document renamed, a conversation renamed, a jotting converted and its memo corrected."""
    db = SessionLocal()
    try:
        memo = Memo(project_id=pid, numeric_id=1, entity_type="project", entity_id=pid,
                    content="P01 is paid little")
        db.add_all([
            memo, Conversation(project_id=pid, name="Exit P01"),
            Conversation(project_id=pid, name="Exit Kai"),
            Document(project_id=pid, name="Letter P01", source_filename=f"{NAME}.docx",
                     source_format="docx", updated_at=datetime(2026, 5, 1))])
        db.flush()
        for n, (content, place, into) in enumerate([
            (f"{NAME} is paid little", f"Conversations › Exit {NAME}", memo.id),
            ("Ask about pay", f"Conversations › Exit {NAME}", None),
            ("And this", f"Dataset: {NAME}s survey", None),
            ("Ask about hours", "Conversations › Exit Kai", None),
            ("Three kinds", "Datasets › Variable Groups", None),
        ], 1):
            db.add(ScratchpadEntry(
                project_id=pid, numeric_id=n, content=content, context_hint=place,
                resolved=into is not None, resolved_into_type="memo" if into else None,
                resolved_into_id=into))
        db.commit()
    finally:
        db.close()


SETTLED = [("Ask about pay", "Conversations"), ("And this", "Dataset"),
           ("Ask about hours", "Conversations › Exit Kai"),
           ("Three kinds", "Datasets › Variable Groups")]


def _jottings(pid: int) -> list[tuple]:
    db = SessionLocal()
    try:
        return db.query(ScratchpadEntry.content, ScratchpadEntry.context_hint).filter(
            ScratchpadEntry.project_id == pid).order_by(ScratchpadEntry.numeric_id).all()
    finally:
        db.close()


class TestWhatAnEarlierVersionLeft:
    def test_the_first_start_and_a_second(self, client):  # noqa: F811
        pid = _project(client)
        _as_1_9_0_left_it(pid)
        assert _held_in_db(NAME) == {"documents.source_filename", "scratchpad_entries.content",
                                     "scratchpad_entries.context_hint"}
        run_data_repairs(SessionLocal)
        assert _held_in_db(NAME) == set()
        assert _jottings(pid) == SETTLED
        db = SessionLocal()
        try:
            doc = db.query(Document).filter(Document.project_id == pid).one()
            assert (doc.source_filename, doc.updated_at) == ("Letter P01.docx", datetime(2026, 5, 1))
            assert db.query(Memo).filter(Memo.project_id == pid).one().content == "P01 is paid little"
            again = kept_names.settle(db)
            assert (again.file_names, again.places, again.converted) == (0, 0, 0)
        finally:
            db.close()

    def test_a_project_file(self, client):  # noqa: F811
        pid = _project(client)
        _as_1_9_0_left_it(pid)
        blob = export(client, pid)
        assert _held_in_file(blob, NAME) == {"project.json"}                       # the control
        new = _import_as_new(client, blob)
        assert _jottings(new) == SETTLED
        again = export(client, new)
        assert _held_in_file(again, NAME) == set()
        assert [d["source_filename"] for d in archive_payload(again)["documents"]] == [
            "Letter P01.docx"]

    def test_a_file_with_no_jottings_at_all(self, client):  # noqa: F811
        pid = _project(client)
        blob, out = export(client, pid), io.BytesIO()
        with zipfile.ZipFile(io.BytesIO(blob)) as src, zipfile.ZipFile(out, "w") as dst:
            for member in src.namelist():
                body = src.read(member)
                if member == "project.json":
                    data = json.loads(body)
                    del data["scratchpad_entries"]
                    body = json.dumps(data).encode()
                dst.writestr(member, body)
        assert _jottings(_import_as_new(client, out.getvalue())) == []
