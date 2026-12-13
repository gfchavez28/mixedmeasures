"""#1771 — the worked example that ships inside the app imports, whole, on a fresh install.

The file is `frontend/public/examples/ferncrest-example.mmproject`: the empty project list's
*Open the example project* fetches it and sends it through the ordinary import, as an
independent project (`import_mode=new`). It is BUILT by a git-ignored script that drives this
checkout's API, so nothing rebuilds it when the app moves on; these tests import the shipped
bytes on every run — on an install of their own (its own database behind the real app, as
`test_coding_copy_round_trip.py` does) — and fail when a change stops the file importing, or
importing as the example says. They ask what a new user would open:

- the import is accepted, marks nothing out of date (a result the file carried would put
  "Recompute them" in the opener's first toast — the build computes none), and its counts are
  the example's;
- the file's two coders arrive as THEMSELVES. A `new` import resolves a file coder by identity,
  then BY NAME (D6, #1352), and every install's first coder is `auth.DEFAULT_CODER_NAME` — so a
  file coder of that name would hand the example's codings to the person opening it;
- the people are linked as the example says (principals to School Profiles, teachers to their
  spring fidelity row, students to nobody);
- the canvas's joint display COMPUTES on an imported copy whose ids all MOVED. On a fresh install
  most of them come back unchanged (#1771's review: only the column ids shifted), so the display
  is read from a SECOND import into the same install, where every id is new.
"""
from __future__ import annotations

import json
import shutil
import zipfile
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, event, text
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app.auth import DEFAULT_CODER_NAME
from app.config import get_documents_dir
from app.database import Base, get_db
from app.main import app

EXAMPLE = Path(__file__).resolve().parents[2] / "frontend" / "public" / "examples" / "ferncrest-example.mmproject"
LEAD, SECOND = "Dana Okafor", "Sam Reyes"


class Install:
    """A fresh install: its own database, cookie jar and CSRF token."""

    def __init__(self):
        self.engine = create_engine("sqlite:///:memory:", connect_args={"check_same_thread": False}, poolclass=StaticPool)

        @event.listens_for(self.engine, "connect")
        def _fk(dbapi_conn, _):
            dbapi_conn.execute("PRAGMA foreign_keys=ON")

        Base.metadata.create_all(self.engine)
        self.Session = sessionmaker(bind=self.engine, autocommit=False, autoflush=False)
        self.client = TestClient(app, raise_server_exceptions=False)
        self.csrf: str | None = None
        #: Document folders this install's imports created in the suite's shared data folder,
        #: under ids the shared engine's projects also use — removed at the end.
        self.created_dirs: list[Path] = []

    def _get_db(self):
        db = self.Session()
        try:
            yield db
        finally:
            db.close()

    def ok(self, method: str, path: str, **kw):
        app.dependency_overrides[get_db] = self._get_db
        headers = kw.pop("headers", {})
        if self.csrf and method in ("POST", "PUT", "PATCH", "DELETE"):
            headers["X-CSRF-Token"] = self.csrf
        r = self.client.request(method, path, headers=headers, **kw)
        assert r.status_code in (200, 201), f"{method} {path}: {r.status_code} {r.text[:500]}"
        return r.json()

    def rows(self, sql: str, **params):
        with self.engine.connect() as c:
            return c.execute(text(sql), params).fetchall()

    def open_example(self) -> dict:
        """The door's request: the shipped bytes, as an independent project."""
        result = self.ok("POST", "/api/projects/import-project",
                         files={"file": (EXAMPLE.name, EXAMPLE.read_bytes(), "application/octet-stream")},
                         data={"import_mode": "new"})
        folder = get_documents_dir() / str(result["project_id"])
        if folder not in self.created_dirs:
            self.created_dirs.append(folder)
        return result


@pytest.fixture(scope="module")
def opened():
    """The example opened on a fresh install, exactly as the empty list's button does."""
    assert EXAMPLE.is_file(), f"the shipped example is missing: {EXAMPLE}"
    inst = Install()
    pre_existing = {p for p in get_documents_dir().iterdir()} if get_documents_dir().exists() else set()
    try:
        status = inst.ok("GET", "/api/auth/status")
        inst.csrf = status["user"]["csrf_token"]
        result = inst.open_example()
        yield inst, status["user"], result
    finally:
        app.dependency_overrides.pop(get_db, None)
        inst.client.close()
        inst.engine.dispose()
        for folder in inst.created_dirs:
            if folder not in pre_existing:
                shutil.rmtree(folder, ignore_errors=True)


def test_the_file_is_not_newer_than_this_app():
    """An older format still imports (the tests below notice if it stops); a NEWER one would be
    refused, which is what a file built on a later checkout and copied back would be."""
    from app.services.project_portability import CURRENT_FORMAT_VERSION
    with zipfile.ZipFile(EXAMPLE) as z:
        manifest = json.loads(z.read("manifest.json"))
    assert manifest["format_type"] == "mmproject"
    assert manifest["format_version"] <= CURRENT_FORMAT_VERSION


def test_the_example_opens_whole_and_marks_nothing_out_of_date(opened):
    inst, _me, result = opened
    assert result["metrics_marked_stale"] == 0 and result["tests_marked_stale"] == 0, (
        "the file carries computed results, so the opener's first toast says to recompute them — "
        "rebuild it with the build script, which computes none")
    pid = result["project_id"]
    count = lambda sql: inst.rows(sql, pid=pid)[0][0]  # noqa: E731
    assert count("SELECT count(*) FROM conversations WHERE project_id = :pid") == 12
    assert count("SELECT count(*) FROM documents WHERE project_id = :pid") == 2
    assert count("SELECT count(*) FROM datasets WHERE project_id = :pid") == 3
    assert count("SELECT count(*) FROM memos WHERE project_id = :pid") == 6
    assert count("SELECT count(*) FROM excerpt WHERE project_id = :pid") == 18
    assert count("SELECT count(*) FROM canvas_themes t JOIN canvases c ON c.id = t.canvas_id WHERE c.project_id = :pid") == 4
    # Codings on passages and paragraphs, by the two coders, none on a facilitator's turn.
    applied = count("SELECT count(*) FROM code_applications a JOIN codes k ON k.id = a.code_id "
                    "WHERE k.project_id = :pid AND a.origin IS NOT 'consensus'")
    assert applied > 400
    on_facilitator = count(
        "SELECT count(*) FROM code_applications a JOIN segments s ON s.id = a.segment_id "
        "JOIN speakers p ON p.id = s.speaker_id JOIN codes k ON k.id = a.code_id "
        "WHERE k.project_id = :pid AND p.is_facilitator = 1")
    assert on_facilitator == 0


def test_the_files_coders_arrive_as_themselves_never_as_you(opened):
    inst, me, result = opened
    assert me["username"] == DEFAULT_CODER_NAME, "the fixture must be an install whose first coder has the default name"
    by_coder = dict(inst.rows(
        "SELECT u.username, count(*) FROM code_applications a JOIN users u ON u.id = a.user_id "
        "JOIN codes k ON k.id = a.code_id WHERE k.project_id = :pid AND a.origin IS NOT 'consensus' "
        "GROUP BY u.username", pid=result["project_id"]))
    assert set(by_coder) == {LEAD, SECOND}, by_coder
    assert by_coder[LEAD] > by_coder[SECOND] > 0
    with zipfile.ZipFile(EXAMPLE) as z:
        file_coders = [c["username"] for c in json.loads(z.read("project.json"))["coders"]]
    assert DEFAULT_CODER_NAME not in file_coders


def test_the_people_are_linked_as_the_example_says(opened):
    inst, _me, result = opened
    pid = result["project_id"]
    linked = dict(inst.rows(
        "SELECT d.name, count(*) FROM dataset_rows r JOIN datasets d ON d.id = r.dataset_id "
        "WHERE d.project_id = :pid AND r.participant_id IS NOT NULL GROUP BY d.name", pid=pid))
    assert linked == {"School Profiles": 8, "Implementation Fidelity": 22}, linked
    roles = dict(inst.rows("SELECT role, count(*) FROM participants WHERE project_id = :pid GROUP BY role", pid=pid))
    assert roles == {"Principal": 8, "Teacher": 22}, roles


def test_every_linked_column_shows_on_variable_groups(opened):
    """#1993 — Variable Groups draws an equivalence group only as a row of a VARIABLE group, and
    leaves every column linked to one out of *Unassigned*. The 1.8 example's two groups (School
    over three datasets, Teacher_ID over two) sat in none, so the first project a new user opens
    hid five columns from that page, and the Data view's *Open School in crosswalk* landed on
    nothing. The build script puts both in *Linking variables*; this holds the shipped file to it.
    And no scale score over identifiers: the import's backfill asks the crosswalk door's #350
    question (`test_import_nonnumeric_group_score_1993.py`)."""
    inst, _me, result = opened
    pid = result["project_id"]
    linked = inst.rows(
        "SELECT c.column_name FROM dataset_columns c JOIN datasets d ON d.id = c.dataset_id "
        "WHERE d.project_id = :pid AND c.equivalence_group_id IS NOT NULL", pid=pid)
    assert len(linked) == 5, "the example's School ×3 and Teacher_ID ×2 — the premise"
    hidden = inst.rows(
        "SELECT d.name, c.column_text FROM dataset_columns c JOIN datasets d ON d.id = c.dataset_id "
        "WHERE d.project_id = :pid AND c.equivalence_group_id IS NOT NULL AND NOT EXISTS ("
        "  SELECT 1 FROM analysis_domain_members m JOIN analysis_domains a ON a.id = m.domain_id "
        "  WHERE a.project_id = :pid AND m.member_type = 'column' AND m.member_id = c.id)", pid=pid)
    assert hidden == [], f"linked columns in no variable group are hidden from Variable Groups: {hidden}"
    scores = inst.rows(
        "SELECT name FROM metric_definitions WHERE project_id = :pid AND metric_type = 'domain_aggregate'", pid=pid)
    assert scores == [], f"a scale score over identifiers: {scores}"


def _display(inst: Install, pid: int) -> dict:
    [(content,)] = inst.rows(
        "SELECT t.content FROM canvas_themes t JOIN canvases c ON c.id = t.canvas_id "
        "WHERE c.project_id = :pid AND t.content LIKE '%joint-display%'", pid=pid)
    doc = json.loads(content) if isinstance(content, str) else content
    [node] = [n for n in doc["content"] if n["type"] == "joint-display"]
    return node["attrs"]["display"]


def test_the_joint_display_computes_on_a_copy_whose_ids_all_moved(opened):
    inst, _me, first = opened
    second = inst.open_example()   # every id the second copy holds is new on this install
    pid = second["project_id"]
    assert pid != first["project_id"]
    display = _display(inst, pid)
    ids = lambda sql: {r[0] for r in inst.rows(sql, pid=pid)}  # noqa: E731
    conversations = ids("SELECT id FROM conversations WHERE project_id = :pid")
    codes = ids("SELECT id FROM codes WHERE project_id = :pid")
    excerpts = ids("SELECT id FROM excerpt WHERE project_id = :pid")
    columns = ids("SELECT c.id FROM dataset_columns c JOIN datasets d ON d.id = c.dataset_id WHERE d.project_id = :pid")
    datasets = ids("SELECT id FROM datasets WHERE project_id = :pid")
    first_conversations = {r[0] for r in inst.rows("SELECT id FROM conversations WHERE project_id = :p", p=first["project_id"])}
    assert conversations.isdisjoint(first_conversations), "the second copy's ids are new — the premise"

    [(outcome_col,)] = inst.rows(
        "SELECT c.id FROM dataset_columns c JOIN datasets d ON d.id = c.dataset_id "
        "WHERE d.project_id = :pid AND c.column_text = 'Outcome group'", pid=pid)
    assert display["group_by_column_id"] == outcome_col
    strands = {s["key"]: s for s in display["strands"]}
    assert len(strands["focus-groups"]["conversation_ids"]) == 4
    assert set(strands["focus-groups"]["conversation_ids"]) <= conversations
    assert strands["fidelity"]["dataset_id"] in datasets
    assert display["attribution"]["column_id"] in columns
    for row in display["rows"]:
        for binding in row["bindings"].values():
            assert set(binding["code_ids"]) <= codes, (row["construct"], binding)
            assert set(binding["column_ids"]) <= columns, (row["construct"], binding)
        assert row["pins"] and {p["excerptId"] for p in row["pins"]} <= excerpts, row["construct"]
        assert {p["conversationId"] for p in row["pins"]} <= conversations, row["construct"]

    keys = ("key", "kind", "conversation_ids", "document_ids", "text_column_ids", "observation_ids", "dataset_id")
    out = inst.ok("POST", f"/api/projects/{pid}/joint-display/compute", json={
        "group_by_column_id": display["group_by_column_id"],
        "strands": [{k: s[k] for k in keys} for s in display["strands"]],
        "rows": [{"key": r["key"], "bindings": {k: {"code_ids": b["code_ids"], "column_ids": b["column_ids"]}
                                                for k, b in r["bindings"].items()}} for r in display["rows"]],
    })
    assert {g["key"] for g in out["groups"]} == {"High gain", "Moderate gain", "Flat", "Declined"}
    assert sum(g["participants"] for g in out["groups"]) == 22
    for row in out["rows"]:
        for strand in row["by_strand"].values():
            assert not strand["missing_code_ids"] and not strand["missing_column_ids"], strand
    training = out["rows"][0]["by_strand"]["fidelity"]["variables"][0]
    assert training["name"] == "Training_Hours"
    assert {c["group"]: round(c["mean"], 1) for c in training["cells"]}["High gain"] == 34.0
