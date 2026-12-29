"""#2110 — answers under a blank heading at the end of an Excel sheet were dropped without a word.

The width of a sheet was its last heading, so a last column nobody had named went, answers and
all, and no step showed it; the same rows as a CSV kept it. A column goes now only when every row
is blank there (Excel reports empty ones where formatting was left behind). Entered at the real
requests, the CSV beside the workbook, because the promise is that the two say the same.
"""
import csv
import io
import json
import re
import zipfile

import openpyxl
import pytest
from openpyxl.styles import Font
from openpyxl.worksheet._reader import WorkSheetParser
from sqlalchemy import text
from starlette.testclient import TestClient

from app.database import Base, SessionLocal, engine
from app.main import app
from app.services.dataset_import import (
    DESCRIBE_SAMPLE_ROWS, convert_xlsx, describe_xlsx, xlsx_to_csv_text,
)

ROWS = [["ID", "Age", ""], ["P1", "30", "yes"], ["P2", "41", "no"], ["P3", "52", "yes"]]


def as_csv(rows) -> tuple:
    out = io.StringIO()
    csv.writer(out).writerows(rows)
    return "survey.csv", out.getvalue().encode(), "text/csv"


def workbook(rows, *, bold_beyond=0, states_its_size=True) -> bytes:
    """`bold_beyond`: heading cells past the table with formatting and nothing in them."""
    wb = openpyxl.Workbook()
    for row in rows:
        wb.active.append([v or None for v in row])
    for i in range(bold_beyond):
        wb.active.cell(row=1, column=len(rows[0]) + 1 + i).font = Font(bold=True)
    out = io.BytesIO()
    wb.save(out)
    if states_its_size:
        return out.getvalue()
    bare = io.BytesIO()
    with zipfile.ZipFile(out) as src, zipfile.ZipFile(bare, "w") as dst:
        for name in src.namelist():
            part = src.read(name)
            if name.endswith("sheet1.xml"):
                part, found = re.subn(rb'<dimension ref="[^"]*"\s*/>', b"", part)
                assert found == 1
            dst.writestr(name, part)
    return bare.getvalue()


def as_xlsx(rows, **kw) -> tuple:
    return "survey.xlsx", workbook(rows, **kw), "application/octet-stream"


def both_steps(content: bytes) -> tuple[list[str], list[str]]:
    """The headings the first step lists, and the ones the import reads."""
    converted, _ = xlsx_to_csv_text(content)
    return describe_xlsx(content)["headers"], next(csv.reader(io.StringIO(converted)))


@pytest.fixture(scope="module")
def client():
    Base.metadata.create_all(bind=engine)
    with TestClient(app) as c:
        c.headers["X-CSRF-Token"] = c.get("/api/auth/status").json()["user"]["csrf_token"]
        yield c
    Base.metadata.drop_all(bind=engine)


@pytest.fixture
def post(client):
    pid = client.post("/api/projects", json={"name": "Survey"}).json()["id"]

    def send(path, file, status=200, **data):
        r = client.post(f"/api/projects/{pid}/datasets{path}", files={"file": file}, data=data)
        assert r.status_code == status, r.text
        return r.json()
    yield send
    with SessionLocal() as db:
        for table in ("projects", "audit_entries"):
            db.execute(text(f"DELETE FROM {table}"))
        db.commit()


def everything(post, file) -> dict:
    """What each step says of one file, and what was stored."""
    listed = post("/preview-columns", file)
    preview = post("/preview", file)
    config = {"name": file[0], "column_configs": [
        {"column_index": c["column_index"], "column_code": f"c{i}", "column_name": c["column_name"] or f"c{i}",
         "column_text": c["column_name"] or f"c{i}", "column_type": "open_text"}
        for i, c in enumerate(preview["columns"])]}
    dataset = post("/import", file, import_config=json.dumps(config))["dataset_id"]
    appended = post(f"/{dataset}/append-preview", file)
    with SessionLocal() as db:
        answers = [v for (v,) in db.execute(text("SELECT value_text FROM dataset_values ORDER BY id"))]
    return {
        "listed": [(c["column_name"], c["sample_values"]) for c in listed["columns"]],
        "records": listed["total_rows"],
        "preview": [(c["column_index"], c["column_name"], c["suggested_type"]) for c in preview["columns"]],
        "answers": sorted(answers),
        "matched": len(appended["matched_columns"]),
        "not matched": [c["csv_column_name"] for c in appended["unmatched_csv_columns"]],
    }


class TestAWorkbookSaysWhatItsCsvSays:
    def test_at_every_step(self, post):
        said = everything(post, as_xlsx(ROWS))
        assert len(said["answers"]) == 9 and said["listed"][2] == ("", ["yes", "no", "yes"])
        assert said["not matched"] == [""]
        with SessionLocal() as db:
            db.execute(text("DELETE FROM datasets"))
            db.commit()
        assert said == everything(post, as_csv(ROWS))

    def test_and_so_does_a_sheet_that_does_not_state_its_size(self, post):
        """Some programs leave it out. The first step called it a sheet of no records."""
        said = everything(post, as_xlsx(ROWS, states_its_size=False))
        assert (said["records"], len(said["answers"]), len(said["listed"])) == (3, 9, 3)

    @pytest.mark.parametrize("states_its_size", [True, False])
    def test_the_column_can_be_chosen(self, post, states_its_size):
        file = as_xlsx(ROWS, states_its_size=states_its_size)
        chosen = post("/preview", file, column_indices="[0, 2]")
        assert [c["column_name"] for c in chosen["columns"]] == ["ID", ""]
        refused = post("/preview", file, 400, column_indices="[0, 3]")
        assert "column 4, but this file has 3 columns" in refused["detail"]


class TestWhichColumnsASheetHas:
    def test_one_answer_far_down_is_enough(self):
        rows = [["ID", "Age", None]] + [[f"P{i}", "30", None] for i in range(40)] + [["P40", "31", "late"]]
        assert both_steps(workbook(rows)) == (["ID", "Age", ""],) * 2

    def test_formatting_left_behind_is_not_a_column(self):
        assert both_steps(workbook([["ID", "Age"], ["P1", "30"]], bold_beyond=3)) == (["ID", "Age"],) * 2

    def test_nor_is_a_cell_holding_a_space(self):
        assert both_steps(workbook([["ID", "Age", None], ["P1", "30", "  "]])) == (["ID", "Age"],) * 2

    def test_only_what_stands_past_the_last_answer_goes(self):
        rows = [["ID", None, None, None], ["P1", None, "x", None]]
        assert both_steps(workbook(rows, bold_beyond=2)) == (["ID", "", ""],) * 2

    @pytest.mark.parametrize("states_its_size", [True, False])
    def test_a_surveymonkey_question_keeps_its_options(self, states_its_size):
        """#2108: the last question's options are named by the second heading row alone."""
        rows = [["Respondent ID", "Which do you use?", None, None], [None, "Bus", "Train", "Bike"],
                ["1", "Bus", None, None], ["2", None, "Train", None]]
        content = workbook(rows, states_its_size=states_its_size)
        listed = describe_xlsx(content)["headers"]
        assert [name.split(" - ")[-1] for name in listed[2:]] == ["Train", "Bike"]
        read = convert_xlsx(content)
        assert read.headings.wording[2:] == listed[2:]
        assert read.text.splitlines()[1:] == ["1,Bus,,", "2,,Train,"]


class TestTheFirstStepStaysShort:
    """It reads on only while the sheet says it is wider than what has been found."""

    TOP = 1 + 2 + DESCRIBE_SAMPLE_ROWS  # the headings, a survey export's extra two, the samples

    @pytest.fixture
    def rows_read(self, monkeypatch):
        read = []
        parse = WorkSheetParser.parse_row
        monkeypatch.setattr(WorkSheetParser, "parse_row", lambda self, row: read.append(1) or parse(self, row))
        return read

    @pytest.mark.parametrize("rows, reads_on", [
        ([["ID", "Age"]] + [["P", "30"]] * 200, False),
        ([["ID", None]] + [["P", "30"]] * 200, False),  # found in the first record
        ([["ID", None]] + [["P", None]] * 199 + [["P", "30"]], True),
    ])
    def test_it_stops_where_the_sheet_says_it_ends(self, rows_read, rows, reads_on):
        content = workbook(rows)
        rows_read.clear()
        assert len(describe_xlsx(content)["headers"]) == 2
        assert (len(rows_read) > self.TOP + 1) is reads_on, len(rows_read)
