"""#2248 — the name the app gave a saved chart, after its dataset or its variable is renamed.

RUN on `1103ddf4`, in Chrome: a chart saved as *Mean · Pay records: Pay, Pay records: Trust*, the dataset
renamed to *D3*. The page's heading, the list of saved charts, the title on a Canvas and an older version of
that Canvas all kept *Pay records* over axes that said *D3*, after a reload too.
"""

from __future__ import annotations

import io
import json
import zipfile
from pathlib import Path

import pytest

from app.database import SessionLocal
from app.models.canvas import CanvasSnapshot, CanvasTheme
from app.models.materials import Material
from app.services import chart_names
from app.services.data_repairs import run_data_repairs
from tests.test_merge_brings_back import client, export, ok  # noqa: F401 — the fixture
from tests.test_replaced_names_2052 import _project

CASES = json.loads((Path(__file__).resolve().parents[2]
                    / "frontend/src/lib/material-auto-name.cases.json").read_text())
VARIABLES = {int(i): tuple(v) for i, v in CASES["variables"].items()}
NOW = {i: ("D3" if dataset == "Pay records" else dataset, *words) for i, (dataset, *words) in VARIABLES.items()}


# ── The rule ────────────────────────────────────────────────────────────────

class TestReadingAName:
    @pytest.mark.parametrize("case", CASES["cases"], ids=[c["what"] for c in CASES["cases"]])
    def test_a_name_as_the_page_writes_it(self, case):
        """`material-auto-name.test.ts` writes the same names from the same list."""
        assert chart_names.renamed(case["name"], case["config"], VARIABLES) == case["name"]
        assert chart_names.renamed(case["name"], case["config"], NOW) == case["after"]
        assert chart_names.renamed(case["after"], case["config"], NOW) == case["after"]      # and again

    @pytest.mark.parametrize("name, config", [
        ("Pay", {"column_ids": [1]}),                                               # not the page's
        ("Mean · Pay", {"column_ids": [1]}),                                        # no dataset in it
        ("Mean · Pay records: Wages", {"column_ids": [1]}),                         # a variable renamed since
        ("Mean · Pay records: Payment", {"column_ids": [1]}),                       # begins the same
        ("Mean · Pay records: Pay, Pay records: Trust", {"column_ids": [1]}),       # more than it draws
        ("Mean · Pay records: Pay", {"column_ids": [1, 99]}),                       # one that is gone
        ("Mean · Pay records: Pay", {}),
        ("Mean · Pay records: Pay", {"column_ids": "1"}),
        ("Mean · Pay records: Pay", {"column_ids": [True, None, "1", [1]]}),
        ("Mean · " + "x" * 500 + ": Pay", {"column_ids": [1]}),
    ])
    def test_a_name_it_cannot_read_is_left(self, name, config):
        assert chart_names.renamed(name, config, NOW) == name

    def test_the_older_spelling_of_the_setting(self):
        assert chart_names.renamed("Mean · Pay records: Pay", {"selected_columns": [1]}, NOW) == "Mean · D3: Pay"

    def test_a_chart_named_by_the_full_wording(self):
        """Before a variable's short name was used, or before it had one: the words stay as they are."""
        assert chart_names.renamed("Mean · Pay records: What are you paid?", {"column_ids": [1]}, NOW) == (
            "Mean · D3: What are you paid?")

    def test_a_name_that_grows_past_the_limit_is_cut_as_the_page_cuts_it(self):
        long = {1: ("D" * 510, "Pay", "Pay")}
        name = chart_names.renamed("Mean · Pay records: Pay", {"column_ids": [1]}, long)
        assert len(name) == 500 and name.endswith("D…")

    def test_a_variable(self):
        """Its own words, and the ones after *by* and *×*. Another's that begin the same are left."""
        now = {**VARIABLES, 6: ("Pay records", "Crew", "Team")}
        config = {"column_ids": [6, 1], "compare_by": 6, "compare_by_2": 7}
        assert chart_names.renamed("Comparison · Pay records: Team, Pay records: Pay by Team × Site",
                                   config, now, 6, "Team") == (
            "Comparison · Pay records: Crew, Pay records: Pay by Crew × Site")
        alone = {"domain_ids": [9], "compare_by": 7, "compare_by_2": 6}
        assert chart_names.renamed("Comparison · Team by Site × Team", alone, now, 6, "Team") == (
            "Comparison · Team by Site × Crew")
        assert chart_names.renamed("Comparison · Team by Teamwork", {"compare_by": 6}, now, 6, "Team") == (
            "Comparison · Team by Teamwork")


# ── The doors ───────────────────────────────────────────────────────────────

class Charts:
    """A project with two datasets of the same variables, three saved charts, and a Canvas that shows them."""

    def __init__(self, k):
        self.k, self.pid = k, _project(k)
        self.P = f"/api/projects/{self.pid}"
        self.pay, self.columns = self.dataset("Pay records")
        self.other, others = self.dataset("Wave 2")
        self.collection = self.send("POST", "material-collections", {"name": "Materials"})["id"]
        pay, trust, team = (self.columns[c] for c in ("Pay", "Trust", "Team"))
        self.charts = [
            self.chart("Mean · Pay records: Pay, Pay records: Trust", {"column_ids": [pay, trust]}),
            self.chart("Mean · Wave 2: Pay, Pay records: Pay by Team",
                       {"column_ids": [others["Pay"], pay], "grouping_column_id": team}),
            self.chart("Mean · Pay records: Pay", {"column_ids": [pay]}, "Pay records, my way")]
        self.canvas = self.send("POST", "canvases", {"name": "Report"})["id"]
        section = self.send("POST", f"canvases/{self.canvas}/themes", {"name": "Findings"})["id"]
        self.send("PATCH", f"canvases/{self.canvas}/themes/{section}", {"content": {
            "type": "doc", "content": [{"type": "blockquote", "content": [
                {"type": "chart-embed", "attrs": {"materialId": m["id"], "config": json.dumps(m["config"]),
                                                  "title": m["custom_name"] or m["auto_name"]}}
                for m in self.charts]}]}})
        self.send("POST", f"canvases/{self.canvas}/snapshots", {"name": "Before"})

    def send(self, verb: str, path: str, body: dict | None = None):
        return ok(self.k.c.request(verb, f"{self.P}/{path}", headers=self.k.H, json=body))

    def dataset(self, name: str) -> tuple[int, dict[str, int]]:
        columns = ["ID", "Pay", "Trust", "Team"]
        made = ok(self.k.c.post(
            f"{self.P}/datasets/import", headers=self.k.H,
            files={"file": ("s.csv", ",".join(columns) + "\nP1,1,2,a\nP2,3,4,b\n", "text/csv")},
            data={"import_config": json.dumps({"name": name, "column_configs": [
                {"column_index": i, "column_type": t, "column_text": c}
                for i, (c, t) in enumerate(zip(columns, ("identifier", "numeric", "numeric", "nominal")))]})}))
        found = self.send("GET", f"datasets/columns?dataset_id={made['dataset_id']}")
        return made["dataset_id"], {c["column_text"]: c["id"] for c in found["columns"]}

    def chart(self, name: str, config: dict, custom: str | None = None) -> dict:
        return self.send("POST", f"material-collections/{self.collection}/materials", {
            "material_type": "horizontal_bar", "auto_name": name, "custom_name": custom,
            "config": {**config, "metric_type": "mean", "chart_type": "horizontal_bar"}})

    def names(self) -> list[str]:
        return [m["auto_name"] for m in self.send("GET", f"material-collections/{self.collection}")["materials"]]

    def titles(self) -> list[str]:
        """On the Canvas, then in its saved version."""
        db = SessionLocal()
        try:
            now = [t.content for t in db.query(CanvasTheme).filter(CanvasTheme.canvas_id == self.canvas)]
            (then,) = db.query(CanvasSnapshot.snapshot_data).filter(CanvasSnapshot.canvas_id == self.canvas).one()
            now += [t["content"] for t in json.loads(then)["themes"]]
        finally:
            db.close()
        docs = [json.loads(c) if isinstance(c, str) else c for c in now]
        return [n["attrs"]["title"] for d in docs for n in d["content"][0]["content"]]

    def as_1_9_0_left_it(self) -> None:
        """The dataset was renamed, and nothing followed."""
        db = SessionLocal()
        try:
            for model, column in ((Material, "auto_name"), (CanvasTheme, "content"),
                                  (CanvasSnapshot, "snapshot_data")):
                for row in db.query(model):
                    setattr(row, column, getattr(row, column).replace("D3", "Pay records"))
            db.commit()
        finally:
            db.close()


BEFORE = ["Mean · Pay records: Pay, Pay records: Trust", "Mean · Wave 2: Pay, Pay records: Pay by Team",
          "Mean · Pay records: Pay"]
AFTER = ["Mean · D3: Pay, D3: Trust", "Mean · Wave 2: Pay, D3: Pay by Team", "Mean · D3: Pay"]


def _shown(names: list[str]) -> list[str]:
    """The researcher's own title is what stands over the third, before and after."""
    return [*names[:2], "Pay records, my way"] * 2


@pytest.fixture
def charts(client):  # noqa: F811
    w = Charts(client)
    assert w.names() == BEFORE and w.titles() == _shown(BEFORE)
    return w


class TestTheDoors:
    def test_a_dataset_renamed(self, charts):
        charts.send("PATCH", f"datasets/{charts.pay}", {"name": "D3"})
        assert charts.names() == AFTER and charts.titles() == _shown(AFTER)

    def test_a_dataset_renamed_and_nothing_else(self, charts):
        charts.send("PATCH", f"datasets/{charts.pay}", {"description": "D3"})
        assert charts.names() == BEFORE

    def test_two_datasets_of_one_name(self, charts):
        """The chart's settings say which variable is which, so only the renamed one's part changes."""
        charts.send("PATCH", f"datasets/{charts.other}", {"name": "Pay records"})
        assert charts.names()[1] == "Mean · Pay records: Pay, Pay records: Pay by Team"
        charts.send("PATCH", f"datasets/{charts.pay}", {"name": "D3"})
        assert charts.names()[1] == "Mean · Pay records: Pay, D3: Pay by Team"

    def test_a_variable_renamed_and_then_its_dataset(self, charts):
        """Were the variable not followed, the name could not be read any more and would keep *Pay records*."""
        for was, now in (("Trust", "Faith"), ("Team", "Crew")):
            charts.send("PATCH", f"datasets/{charts.pay}/columns/{charts.columns[was]}/header",
                        {"column_name": now})
        charts.send("PATCH", f"datasets/{charts.pay}", {"name": "D3"})
        names = ["Mean · D3: Pay, D3: Faith", "Mean · Wave 2: Pay, D3: Pay by Crew", "Mean · D3: Pay"]
        assert charts.names() == names and charts.titles() == _shown(names)

    def test_another_projects_charts_are_left(self, charts, client):  # noqa: F811
        other = Charts(client)
        charts.send("PATCH", f"datasets/{charts.pay}", {"name": "D3"})
        assert other.names() == BEFORE and other.titles() == _shown(BEFORE)

    def test_a_variable_of_another_project(self, charts, client):  # noqa: F811
        """An imported chart keeps an id that did not come along (#1620), and here it can be somebody else's
        variable. That dataset's name must not appear in this project."""
        other = Charts(client)
        other.send("PATCH", f"datasets/{other.pay}", {"name": "Zelenka"})
        charts.chart("Mean · Pay records: Pay", {"column_ids": [other.columns["Pay"]]})
        charts.send("PATCH", f"datasets/{charts.pay}", {"name": "D3"})
        assert charts.names() == [*AFTER, "Mean · Pay records: Pay"]

    def test_an_older_database_at_the_start(self, charts):
        charts.send("PATCH", f"datasets/{charts.pay}", {"name": "D3"})
        charts.as_1_9_0_left_it()
        assert charts.names() == BEFORE and charts.titles() == _shown(BEFORE)
        run_data_repairs(SessionLocal)
        assert charts.names() == AFTER and charts.titles() == _shown(AFTER)

    def test_an_older_project_file(self, charts):
        k = charts.k
        charts.send("PATCH", f"datasets/{charts.pay}", {"name": "D3"})
        charts.as_1_9_0_left_it()
        blob = export(k, charts.pid)
        assert b"Mean \\u00b7 Pay records" in _document(blob)
        pid = ok(k.c.post("/api/projects/import-project", headers=k.H, data={"import_mode": "new"},
                          files={"file": ("p.mmproject", blob, "application/zip")}))["project_id"]
        copy = _document(export(k, pid))
        assert b"Mean \\u00b7 D3: Pay, D3: Trust" in copy and b"Pay records: " not in copy
        assert charts.names() == BEFORE       # the project it came from is nobody's business here

    def test_a_chart_that_cannot_be_read_stops_nothing(self, charts):
        db = SessionLocal()
        try:
            db.query(Material).filter(Material.id == charts.charts[0]["id"]).update({"config": "[1, 2"})
            db.commit()
        finally:
            db.close()
        charts.k.c.patch(f"{charts.P}/datasets/{charts.pay}", headers=charts.k.H, json={"name": "D3"})
        db = SessionLocal()
        try:
            names = [n for (n,) in db.query(Material.auto_name).filter(
                Material.collection_id == charts.collection).order_by(Material.id)]
        finally:
            db.close()
        assert names == [BEFORE[0], *AFTER[1:]]


def _document(blob: bytes) -> bytes:
    with zipfile.ZipFile(io.BytesIO(blob)) as z:
        return z.read("project.json")
