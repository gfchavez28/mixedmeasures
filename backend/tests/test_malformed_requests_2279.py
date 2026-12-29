"""#2279 — no request may be answered with a server error, whatever value it carries.

A test written by hand tries what its author thought of. This one reads the app's own list of
routes (`app.openapi()`), opens the bundled example on an install of its own, and sends each
route a plausible request, then the same request with one value spoiled: null, empty, negative,
huge, repeated, or text where a number goes. A refusal (4xx) is a right answer. A 5xx is not.

A new route is covered on the day it is written, with nothing to add here.

- **`KNOWN`** is what answers 5xx today (#2279, open). The comparison is EXACT, so it fails when a
  route joins the list and when one leaves it: fixing one means taking its line out.
- **What it leaves out** is `LEFT_OUT`, each with its reason, and every DELETE.
- **What it cannot see:** a wrong answer given with a 200; a route the example holds nothing for
  (an observation), which answers 404 before it reads the value; two requests in an order nobody
  tried (`test_unsplit_own_parts_2086.py` does that for split and merge).
- ⚠️ Under pytest every schema forbids undeclared keys (`conftest.py`), so a 5xx here can also be a
  response carrying a key its schema does not declare. That is a defect too (#855).
"""
from __future__ import annotations

import asyncio
import re
import shutil

import httpx
import pytest
from fastapi import FastAPI
from pydantic import BaseModel

from app.config import get_documents_dir
from app.database import Base, get_db
from app.main import app
from tests.test_example_project_1771 import Install

#: Path pattern → why the sweep does not call it.
LEFT_OUT = {
    r"^/api/auth/": "signs the client out, or changes who it is",
    r"^/api/backup/": "works on the backup folder, and can replace the database",
    r"/withdraw$": "blanks a person's words, which the later requests read",
    r"/(duplicate|export-project)$": "copies the whole project on every call",
    r"/restore$": "puts an older version over the one being swept",
}

#: (method, path) → the values that answer 5xx today. #2279.
_P = "/api/projects/{project_id}"
KNOWN: dict[tuple[str, str], set[str]] = {
    ("PATCH", _P): {"name=None", "status=None"},
    ("PATCH", f"{_P}/categories/{{category_id}}"): {"display_order=None", "name=None"},
    ("PATCH", f"{_P}/codes/{{code_id}}"): {"is_active=None", "name=None"},
    ("PATCH", f"{_P}/conversations/{{conversation_id}}"): {"media_offset_seconds=None", "name=None", "status=None"},
    ("PATCH", f"{_P}/datasets/{{dataset_id}}"): {"name=None"},
    ("PATCH", f"{_P}/documents/{{document_id}}"): {"name=None"},
    ("PATCH", f"{_P}/memos/{{memo_id}}"): {"content=None", "is_archived=None"},
    ("PATCH", f"{_P}/participants/{{participant_id}}"): {"identifier=None"},
    ("PATCH", f"{_P}/scratchpad/{{entry_id}}"): {"content=None", "resolved=None"},
    ("PATCH", f"{_P}/text-coding/config"): {"view_mode=None"},
    # Under pytest only: it sends two empty keys that its schema does not declare.
    ("GET", f"{_P}/code-analysis/binned-kappa"): {"a plain request"},
    ("GET", f"{_P}/text-coding/notes"): {"column_ids='abc'"},
    ("POST", f"{_P}/canvases/{{canvas_id}}/themes"): {"parent_theme_id=-1", "parent_theme_id=1000000000000"},
    ("POST", f"{_P}/documents/{{document_id}}/segments/split"): {"ranges=[]"},
}

#: A path parameter → the table whose row it names.
TABLE_OF = {
    "project_id": "projects", "coder_id": "users", "user_id": "users", "speaker_id": "speakers",
    "conversation_id": "conversations", "observation_id": "observations", "document_id": "documents",
    "segment_id": "segments", "code_id": "codes", "source_code_id": "codes", "target_code_id": "codes",
    "category_id": "code_categories", "set_id": "code_sets", "note_id": "notes", "memo_id": "memos",
    "participant_id": "participants", "dataset_id": "datasets", "row_id": "dataset_rows",
    "dataset_row_id": "dataset_rows", "column_id": "dataset_columns", "value_id": "dataset_values",
    "definition_id": "recode_definitions", "group_id": "equivalence_groups", "domain_id": "analysis_domains",
    "metric_id": "metric_definitions", "collection_id": "material_collections", "material_id": "materials",
    "test_id": "statistical_tests", "excerpt_id": "excerpt", "entry_id": "scratchpad_entries",
    "canvas_id": "canvases", "theme_id": "canvas_themes", "rel_id": "canvas_theme_relationships",
    "item_id": "canvas_pending_items", "snapshot_id": "canvas_snapshots",
}

HUGE = 10 ** 12


class _Planted(BaseModel):
    """The falsifier's request body (at module level, or its annotation cannot be resolved)."""
    name: str | None = None
    size: int = 1


def _sender(target, cookies=None, headers=None):
    """``send(method, url, body) -> status`` on ONE event loop. `TestClient` starts a thread for
    every request when its lifespan is not run, which was most of this file's time."""
    loop = asyncio.new_event_loop()
    client = httpx.AsyncClient(
        transport=httpx.ASGITransport(app=target, raise_app_exceptions=False),
        base_url="http://testserver", cookies=cookies, headers=headers, timeout=60)

    def send(method: str, url: str, body) -> int:
        return loop.run_until_complete(client.request(method, url, json=body)).status_code

    def close() -> None:
        loop.run_until_complete(client.aclose())
        loop.run_until_complete(loop.shutdown_default_executor())
        loop.close()

    return send, close


class Sweep:
    """Every operation of one app, each called with one spoiled value at a time."""

    def __init__(self, spec: dict, send, id_of=lambda name: 1, left_out: dict[str, str] | None = None):
        self.schemas = spec.get("components", {}).get("schemas", {})
        self.send, self.id_of = send, id_of
        self.sent = 0
        self.answered: set[tuple[str, str]] = set()
        self.crashed: dict[tuple[str, str], set[str]] = {}
        skip = re.compile("|".join(left_out)) if left_out else None
        self.operations = [
            (method.upper(), path, op)
            for path, methods in spec["paths"].items() if not (skip and skip.search(path))
            for method, op in methods.items() if method in ("get", "post", "put", "patch")
        ]
        # What creates goes first, so that the routes after it have a real row to work on; what
        # removes goes last.
        self.operations.sort(key=lambda o: (o[1].endswith("/remove") or "delete" in o[1], o[0] != "POST"))

    def run(self) -> "Sweep":
        for method, path, op in self.operations:
            query = [p for p in op.get("parameters", []) if p["in"] == "query"]
            needed = [f"{p['name']}={self._as_query(p)}" for p in query if p.get("required")]
            body = op.get("requestBody", {}).get("content", {}).get("application/json")
            if body is None:
                if self._try(method, path, needed, None, "a plain request") >= 500:
                    continue                                  # whatever it is sent: one fault, one line
                for p in query:
                    for value in self._spoiled_text(self._resolve(p["schema"])):
                        self._try(method, path, [*needed, f"{p['name']}={value}"], None, f"{p['name']}={value!r}")
                continue
            schema = self._resolve(body["schema"])
            fields = schema.get("properties", {})
            required = schema.get("required", [])
            whole = {k: self._plausible(k, v) for k, v in fields.items() if k in required}
            self._try(method, path, needed, whole, "a plausible body")
            for name, field in fields.items():
                for value in self._spoiled(self._plausible(name, field)):
                    self._try(method, path, needed, {**whole, name: value}, f"{name}={value!r}"[:40])
        return self

    def _try(self, method, path, query, body, what):
        url = re.sub(r"{(\w+)}", lambda m: str(self.id_of(m[1])), path) + ("?" + "&".join(query) if query else "")
        status = self.send(method, url, body)
        self.sent += 1
        if status < 300:
            self.answered.add((method, path))
        if status >= 500:
            self.crashed.setdefault((method, path), set()).add(what)
        return status

    @staticmethod
    def _spoiled_text(schema: dict):
        """In an address every value is text. FastAPI itself refuses text for a number or a yes/no, so
        those get only what it lets through; a string is read by our own code, so it gets the most."""
        if schema.get("type") in ("integer", "number"):
            return ("-1", str(HUGE))
        if schema.get("type") == "boolean" or "enum" in schema:
            return ()
        return ("", "-1", "abc", "1,,2", "9" * 23)

    @staticmethod
    def _spoiled(good):
        yield None
        if isinstance(good, list):
            yield from ([], good + good)
        elif isinstance(good, str):
            yield from ("", "\x00")
        elif isinstance(good, (int, float)) and not isinstance(good, bool):
            yield from (-1, HUGE)

    def _resolve(self, schema: dict) -> dict:
        while "$ref" in schema:
            schema = self.schemas[schema["$ref"].rsplit("/", 1)[-1]]
        if "anyOf" in schema:
            return self._resolve(next(s for s in schema["anyOf"] if s.get("type") != "null"))
        return schema

    def _as_query(self, parameter: dict):
        value = self._plausible(parameter["name"], parameter["schema"])
        return value[0] if isinstance(value, list) and value else value

    def _plausible(self, name: str, schema: dict, depth: int = 0):
        schema = self._resolve(schema)
        if "enum" in schema:
            return schema["enum"][0]
        if name.endswith("_ids"):
            return [self.id_of(name[:-1])]
        kind = schema.get("type")
        if kind == "integer":
            return self.id_of(name)
        if kind == "number":
            return 1.0
        if kind == "boolean":
            return False
        if kind == "array":
            return [self._plausible(name, schema.get("items", {}), depth + 1)] if depth < 3 else []
        if kind == "object" or "properties" in schema:
            required = schema.get("required", [])
            return {k: self._plausible(k, v, depth + 1) for k, v in schema.get("properties", {}).items()
                    if k in required} if depth < 4 else {}
        return "x"


@pytest.fixture(scope="module")
def swept():
    inst = Install()
    folder = get_documents_dir()
    before = set(folder.iterdir()) if folder.exists() else set()
    try:
        inst.csrf = inst.ok("GET", "/api/auth/status")["user"]["csrf_token"]
        project = inst.open_example()["project_id"]

        def id_of(name: str) -> int:
            """A row of the example's, read when it is asked for: the requests before it made some."""
            if name == "project_id" or name not in TABLE_OF:
                return project if name == "project_id" else 1
            table = Base.metadata.tables[TABLE_OF[name]]
            scope = " WHERE project_id = :p" if "project_id" in table.c else ""
            row = inst.rows(f"SELECT min(id) FROM {table.name}{scope}", **({"p": project} if scope else {}))
            return row[0][0] or 1

        app.dependency_overrides[get_db] = inst._get_db
        send, close = _sender(app, dict(inst.client.cookies), {"X-CSRF-Token": inst.csrf})
        try:
            done = Sweep(app.openapi(), send, id_of, LEFT_OUT).run()
        finally:
            close()
        yield done
    finally:
        app.dependency_overrides.pop(get_db, None)
        inst.client.close()
        inst.engine.dispose()
        for made in (set(folder.iterdir()) if folder.exists() else set()) - before:
            shutil.rmtree(made, ignore_errors=True)


def test_no_request_is_answered_with_a_server_error(swept):
    new = {k: sorted(v) for k, v in swept.crashed.items() if v - KNOWN.get(k, set())}
    gone = {k: sorted(v - swept.crashed.get(k, set())) for k, v in KNOWN.items() if v - swept.crashed.get(k, set())}
    assert not new, f"these answer 5xx and should refuse the value (4xx): {new}"
    assert not gone, f"these no longer answer 5xx, so take them out of KNOWN (#2279): {gone}"


def test_the_sweep_reached_the_app(swept):
    """A sweep that calls nothing, or is refused everywhere, finds nothing. Floors, not counts."""
    assert len(swept.operations) >= 290 and swept.sent >= 2500
    assert len(swept.answered) >= 170


def test_every_id_names_a_table_and_every_reason_still_matches_a_route():
    assert set(TABLE_OF.values()) <= set(Base.metadata.tables)
    paths = list(app.openapi()["paths"])
    assert [p for p in LEFT_OUT if not any(re.search(p, path) for path in paths)] == []


def test_a_planted_crash_is_found_and_a_refusal_is_not():
    """The falsifier: with `KNOWN` empty one day, this is what shows that the sweep still bites."""
    planted = FastAPI()

    @planted.patch("/crashes/{thing_id}")
    def crashes(thing_id: int, body: _Planted):
        return {"n": len(body.name) if "name" in body.model_fields_set else 0}

    @planted.get("/refuses")
    def refuses(ids: int):
        return {"ids": ids}

    send, close = _sender(planted)
    try:
        found = Sweep(planted.openapi(), send).run()
    finally:
        close()
    assert found.crashed == {("PATCH", "/crashes/{thing_id}"): {"name=None"}}
    assert ("GET", "/refuses") in found.answered
