"""A project whose Canvas quotes one source of each kind, every source named for a person (#2128).

Built through the app's own requests, so the audit trail holds what a real project's does. Used by
`test_canvas_quote_sources_2128.py` and `test_replaced_names_2052.py`.
"""
from __future__ import annotations

import json
import uuid
from types import SimpleNamespace

from tests.test_merge_brings_back import ok

#: The clip's line ends with its times: what `lib/canvas-excerpt.ts::excerptAttributionLine` writes.
TIMES = " · 0:05.0–0:09.0"
KINDS = ("conversation", "document", "observation", "answer")


def attrs(quote: dict) -> dict:
    """`lib/canvas-excerpt.ts::excerptEmbedAttrs`, for a quote as the server returns it."""
    clip = quote["observation_id"] is not None
    return {
        "excerptId": quote["id"], "displayText": quote["excerpt_text"],
        "sourceContext": quote["source_name"] + (TIMES if clip else ""),
        "conversationId": quote["conversation_id"], "observationId": quote["observation_id"],
        "materialTag": None, "tagNote": None,
    }


def embed(a: dict) -> dict:
    return {"type": "excerpt-embed", "attrs": dict(a)}


def display(*pins: dict) -> dict:
    return {"type": "joint-display", "attrs": {
        "displayKey": str(uuid.uuid4()), "figureEpoch": 3, "display": {
            "title": "Pay", "group_by_column_id": None, "strands": [], "attribution": {},
            "settings": {}, "rows": [{
                "key": str(uuid.uuid4()), "construct": "Pay", "bindings": {},
                "result_material_ids": [], "results_marked_formed": False, "fits": [],
                "status": {}, "meta_inference": None, "implication": "",
                "pins": [dict(p) for p in pins]}]}}}


def section(*nodes: dict) -> dict:
    return {"type": "doc", "content": [*nodes, {"type": "paragraph"}]}


def quotes_in(content) -> list[dict]:
    """Every quote's attributes in a section, embeds first and then pins."""
    content = json.loads(content) if isinstance(content, str) else content
    nodes = (content or {}).get("content", [])
    return [n["attrs"] for n in nodes if n["type"] == "excerpt-embed"] + [
        p for n in nodes if n["type"] == "joint-display"
        for row in n["attrs"]["display"]["rows"] for p in row["pins"]]


class Quoted:
    """The project, and the requests a test makes of it."""

    def __init__(self, k, name: str, pid: int | None = None):
        self.k, self.name = k, name
        self.pid = pid or ok(k.c.post("/api/projects", json={"name": "Quoted"}, headers=k.H))["id"]
        self.P = f"/api/projects/{self.pid}"
        self.called = {
            "conversation": f"Exit - {name}", "document": f"Letter from {name}",
            "observation": f"Visit to {name}", "answer": f"Survey of {name} › Why"}
        self._sources()
        self.quotes = {
            "conversation": self.quote(segment_id=self.turns[0], start_offset=0, end_offset=9),
            "document": self.quote(segment_id=self.passages[0]),
            "observation": self.quote(segment_id=self.clip, start_time=5.0, end_time=9.0),
            "answer": self.quote(dataset_value_id=self.answers[0]),
        }
        self.placed = {kind: attrs(q) for kind, q in self.quotes.items()}
        assert {kind: a["sourceContext"].removesuffix(TIMES) for kind, a in self.placed.items()
                } == self.called
        self.canvas = self.post("canvases", {"name": "Report"})["id"]
        self.section = self.post(f"canvases/{self.canvas}/themes", {"name": "Findings"})["id"]

    # ── requests ──

    def post(self, path: str, body: dict | None = None):
        return ok(self.k.c.post(f"{self.P}/{path}", json=body, headers=self.k.H))

    def patch(self, path: str, body: dict):
        return ok(self.k.c.patch(f"{self.P}/{path}", json=body, headers=self.k.H))

    def get(self, path: str):
        return ok(self.k.c.get(f"{self.P}/{path}"))

    def delete(self, path: str):
        return ok(self.k.c.delete(f"{self.P}/{path}", headers=self.k.H))

    def quote(self, **target) -> dict:
        return self.post("excerpts", target)

    def unquote(self, kind: str) -> None:
        self.delete(f"excerpts/{self.quotes[kind]['id']}")

    def save(self, *nodes: dict, section_id: int | None = None) -> None:
        """What the page sends when a section is edited."""
        self.patch(f"canvases/{self.canvas}/themes/{section_id or self.section}",
                   {"content": section(*nodes)})

    def place_all(self) -> tuple[dict, ...]:
        """One quote of each kind in the text, and the same four pinned in a joint display."""
        nodes = (*(embed(a) for a in self.placed.values()), display(*self.placed.values()))
        self.save(*nodes)
        return nodes

    def lines(self, section_id: int | None = None, canvas_id: int | None = None) -> list[str]:
        """Every quote's source line in a section, as the page is given it."""
        full = self.get(f"canvases/{canvas_id or self.canvas}")
        (content,) = [t["content"] for t in full["themes"]
                      if section_id is None or t["id"] == section_id]
        return [q["sourceContext"] for q in quotes_in(content)]

    def rename(self, kind: str, new: str) -> None:
        if kind == "answer":
            self.patch(f"datasets/{self.dataset}", {"name": new})
        else:
            path = {"conversation": "conversations", "document": "documents",
                    "observation": "observations"}[kind]
            self.patch(f"{path}/{getattr(self, kind)}", {"name": new})

    def rename_all(self, new: str) -> dict[str, str]:
        """Every source called for ``new`` instead. Returns the lines their quotes should have."""
        named = {"conversation": f"Exit - {new}", "document": f"Letter from {new}",
                 "observation": f"Visit to {new}", "answer": f"Survey of {new}"}
        for kind, name in named.items():
            self.rename(kind, name)
        named["observation"] += TIMES
        named["answer"] += " › Why"
        return named

    # ── the sources ──

    def _sources(self) -> None:
        self.conversation, self.turns = self.interview(
            self.called["conversation"], "They pay me little.", "Nobody asks.")
        self.document, self.passages = self.text_document(
            self.called["document"], "The office is cold.", "The lift is slow.")
        self.observation = self.post("observations", {"name": self.called["observation"]})["id"]
        self.clip = self.post(f"observations/{self.observation}/segments", {
            "start_time": 0.0, "end_time": 20.0, "text": "Waits at the desk"})["id"]
        self.dataset, self.column, self.answers = self.survey(
            f"Survey of {self.name}", "Too many forms", "No")

    def interview(self, name: str, *lines: str) -> tuple[int, list[int]]:
        config = {"name": name, "column_mapping": {"speaker": "Speaker", "text": "Text"},
                  "speaker_mappings": [{"original_label": "P01", "normalized_name": "P01"}]}
        made = ok(self.k.c.post(
            f"{self.P}/conversations/import", data={"import_config": json.dumps(config)},
            files={"file": ("t.csv", "\n".join(["Speaker,Text", *(f"P01,{x}" for x in lines)]).encode(),
                            "text/csv")}, headers=self.k.H))["conversation"]["id"]
        turns = ok(self.k.c.get(f"/api/conversations/{made}/segments"))["segments"]
        return made, [t["id"] for t in turns]

    def text_document(self, name: str, *passages: str) -> tuple[int, list[int]]:
        ok(self.k.c.post(
            f"{self.P}/documents/import",
            data={"import_config": json.dumps({"name": name, "segmentation_mode": "paragraph"})},
            files={"file": ("letter.txt", "\n\n".join(passages).encode(), "text/plain")},
            headers=self.k.H))
        made = max(d["id"] for d in self.get("documents"))
        self.patch(f"documents/{made}", {"name": name})   # the import names it for its file
        return made, [s["id"] for s in self.get(f"documents/{made}")["segments"]]

    def survey(self, name: str, *answers: str) -> tuple[int, int, list[int]]:
        config = {"name": name, "column_configs": [
            {"column_index": 0, "column_type": "open_text", "column_text": "Why"}]}
        made = ok(self.k.c.post(
            f"{self.P}/datasets/import", data={"import_config": json.dumps(config)},
            files={"file": ("s.csv", "\n".join(["Why", *answers]).encode(), "text/csv")},
            headers=self.k.H))["dataset_id"]
        grid = self.get(f"datasets/{made}/data")
        return made, grid["columns"][0]["id"], [
            next(iter(row["values"].values()))["id"] for row in grid["rows"]]


def bare(**given) -> SimpleNamespace:
    return SimpleNamespace(**given)
