"""#2118 — an Excel sheet that states a smaller size than it has lost columns and records silently.

A sheet carries its own size (`<dimension ref="A1:C4"/>`), and openpyxl's read-only sheet stops
there. Some programs write it wrongly: one that writes row by row states `A1` whatever follows.
The columns and records past it were never read, and no step said so. Entered at the real
requests, the same rows with the right size beside them, because that is the promise.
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
from app.services import dataset_import
from app.services.dataset_import import (
    XlsxImportError, _last_row_written, _open_xlsx, _sheet_rows, convert_xlsx, describe_xlsx,
)

ROWS = [["ID", "Age", "Sex"], [1, 30, "f"], [2, 41, "m"], [3, 52, "f"]]
#: The size an honest file states for ROWS is A1:C4. Each of these leaves something out.
TOO_SMALL = ["A1", "A1:B4", "A1:C2", "A1:A4", "A1:B2"]


def people(n, first=1):
    return [["ID", "Age", "Sex"]] + [[first + i, 20 + i % 50, "fm"[i % 2]] for i in range(n)]


def workbook(rows, states=None, formatted=(), edit=None) -> bytes:
    """`states`: the size written in the file, None for the right one. `formatted`: (row, column)
    cells with formatting and nothing in them. `edit`: a last change to the sheet's own text."""
    wb = openpyxl.Workbook()
    for row in rows:
        wb.active.append(row)
    for row, column in formatted:
        wb.active.cell(row=row, column=column).font = Font(bold=True)
    honest = io.BytesIO()
    wb.save(honest)
    out = io.BytesIO()
    with zipfile.ZipFile(honest) as src, zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as dst:
        for name in src.namelist():
            part = src.read(name)
            if name.endswith("sheet1.xml"):
                if states:
                    part, found = re.subn(rb'<dimension ref="[^"]*"', b'<dimension ref="' + states.encode() + b'"', part)
                    assert found == 1
                part = edit(part) if edit else part
            dst.writestr(name, part)
    return out.getvalue()


def as_xlsx(content: bytes) -> tuple:
    return "sizes.xlsx", content, "application/octet-stream"


def imported(content: bytes, **kw) -> list[list[str]]:
    return list(csv.reader(io.StringIO(convert_xlsx(content, **kw).text)))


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

    def send(path, content, status=200, **data):
        r = client.post(f"/api/projects/{pid}/datasets{path}", files={"file": as_xlsx(content)}, data=data)
        assert r.status_code == status, r.text
        return r.json()
    yield send
    with SessionLocal() as db:
        for table in ("projects", "audit_entries"):
            db.execute(text(f"DELETE FROM {table}"))
        db.commit()


@pytest.fixture
def rows_read(monkeypatch):
    read = []
    parse = WorkSheetParser.parse_row
    monkeypatch.setattr(WorkSheetParser, "parse_row", lambda self, row: read.append(1) or parse(self, row))
    return read


def every_step(post, first: bytes, more: bytes) -> dict:
    """What each step says of one file and stores of it, then of a second one appended to it."""
    listed = post("/preview-columns", first)
    preview = post("/preview", first)
    config = {"name": "People", "column_configs": [
        {"column_index": c["column_index"], "column_code": f"c{i}", "column_name": c["column_name"],
         "column_text": c["column_name"], "column_type": "open_text"}
        for i, c in enumerate(preview["columns"])]}
    dataset = post("/import", first, import_config=json.dumps(config))["dataset_id"]
    seen = post(f"/{dataset}/append-preview", more)
    mapping = [{"csv_column_index": c["csv_column_index"], "column_id": c["column_id"]}
               for c in seen["matched_columns"]]
    added = post(f"/{dataset}/append-import", more, import_config=json.dumps({"column_mapping": mapping}))
    with SessionLocal() as db:
        answers = [v for (v,) in db.execute(text("SELECT value_text FROM dataset_values ORDER BY id"))]
        db.execute(text("DELETE FROM datasets"))
        db.commit()
    return {
        "listed": [(c["column_name"], c["sample_values"]) for c in listed["columns"]],
        "records": (listed["total_rows"], preview["total_rows"], seen["total_rows"], added["rows_created"]),
        "matched": len(mapping),
        "answers": answers,
    }


class TestEveryStepReadsTheWholeSheet:
    @pytest.mark.parametrize("states", TOO_SMALL)
    def test_as_it_reads_the_one_that_states_its_size(self, post, states):
        more = people(2, first=10)
        said = every_step(post, workbook(ROWS, states), workbook(more, states))
        assert said["records"] == (3, 3, 2, 2) and said["matched"] == 3
        assert len(said["answers"]) == (3 + 2) * 3
        assert said == every_step(post, workbook(ROWS), workbook(more))

    def test_a_column_past_the_stated_width_can_be_chosen(self, post):
        """The stated width refused it: *this file has 2 columns*."""
        content = workbook(ROWS, "A1:B4")
        chosen = post("/preview", content, column_indices="[0, 2]")
        assert [c["column_name"] for c in chosen["columns"]] == ["ID", "Sex"]
        refused = post("/preview", content, 400, column_indices="[0, 3]")
        assert "column 4, but this file has 3 columns" in refused["detail"]

    def test_records_far_past_the_stated_size_are_counted_by_the_first_step(self, post):
        """Its top rows show nothing wrong: only the sheet's last row does."""
        content = workbook(people(200), "A1:C50")
        assert post("/preview-columns", content)["total_rows"] == 200
        assert post("/preview", content)["total_rows"] == 200


    def test_so_is_a_column_with_no_heading_past_the_stated_width(self, post):
        """Its headings fill the width the sheet states: only a record reaches past it (#2110)."""
        content = workbook([["ID", "Age", None], [1, 30, "yes"], [2, 41, None]], "A1:B3")
        for step in ("/preview-columns", "/preview"):
            assert [c["column_name"] for c in post(step, content)["columns"]] == ["ID", "Age", ""], step


class TestWhatStandsPastTheStatedSize:
    """Formatting left there with nothing in it was never read, and must not count now."""

    @pytest.mark.parametrize("formatted", [
        [(1, 700)],                                           # past MAX_XLSX_COLS
        [(3, 5)],
        [(dataset_import.MAX_XLSX_ROWS + 50, 1)],             # past MAX_XLSX_ROWS
        [(9, 1), (9, 700), (40, 2)],
    ])
    def test_formatting_alone_is_neither_a_column_nor_a_record(self, formatted):
        content = workbook(ROWS, "A1:C4", formatted)
        assert imported(content) == imported(workbook(ROWS))
        said = describe_xlsx(content)
        assert (said["headers"], said["row_count"]) == (["ID", "Age", "Sex"], 3)

    def test_nor_does_it_widen_a_row_that_holds_something_there(self):
        assert imported(workbook(ROWS, "A1", [(1, 700), (3, 700)])) == imported(workbook(ROWS))

    def test_a_blank_row_between_two_records_stays_one(self):
        """As it does inside the stated size, or the records under it would not be where they were."""
        rows = [*ROWS, [None] * 3, [None] * 3, [5, 60, "m"]]
        read = imported(workbook(rows, "A1:C2"))
        assert read == imported(workbook(rows)) and len(read) == 7
        assert read[4:] == [["", "", ""], ["", "", ""], ["5", "60", "m"]]
        assert describe_xlsx(workbook(rows, "A1:C2"))["row_count"] == 6


class TestASheetThatStatesItsSizeReadsAsBefore:
    @pytest.mark.parametrize("rows, formatted", [
        (ROWS, []),
        ([["ID", "Age", None], [1, None, None], [None, None, None], [3, None, "x"]], []),
        (ROWS, [(2, 6), (9, 1)]),  # Excel counts formatting in the size it states
    ])
    def test_row_for_row(self, rows, formatted):
        content = workbook(rows, formatted=formatted)
        as_openpyxl_reads_it = [tuple(r) for r in _open_xlsx(content).active.iter_rows(values_only=True)]
        assert [tuple(r) for r in _sheet_rows(_open_xlsx(content).active)] == as_openpyxl_reads_it

    def test_the_first_step_reads_no_more_of_it(self, rows_read):
        content = workbook(people(300))
        rows_read.clear()
        assert describe_xlsx(content)["row_count"] == 300
        assert len(rows_read) < 15
        rows_read.clear()
        assert describe_xlsx(workbook(people(300), "A1"))["row_count"] == 300
        assert len(rows_read) > 300


class TestTheLastRowIsReadOffTheEnd:
    def last(self, content):
        return _last_row_written(_open_xlsx(content).active)

    def test_wherever_the_last_piece_begins(self, monkeypatch):
        content = workbook(people(300), "A1")
        for size in (200, 997, 1024 * 1024):
            monkeypatch.setattr(dataset_import, "_TAIL_BYTES", size)
            assert self.last(content) == 301, size

    def test_whatever_the_rows_are_called(self):
        """Some programs put a prefix on every name, or an attribute before the number."""
        prefixed = workbook(ROWS, edit=lambda part: part.replace(b"<row r=", b'<x:row spans="1:3" r='))
        assert self.last(prefixed) == 4

    def test_a_sheet_that_numbers_no_row_is_believed(self):
        bare = workbook(ROWS, edit=lambda part: re.sub(rb'<row r="\d+"', b"<row", part))
        assert self.last(bare) == 0
        assert describe_xlsx(bare)["row_count"] == 3


class TestTheSizeLimitStillHolds:
    """The refusal before reading asks the stated size, so a sheet that states less gets past it."""

    @pytest.fixture(autouse=True)
    def small_limit(self, monkeypatch):
        monkeypatch.setattr(dataset_import, "MAX_DATASET_CELLS", 300)

    def test_one_that_states_too_much_is_refused_unread(self, rows_read):
        content = workbook(people(400))
        rows_read.clear()
        with pytest.raises(XlsxImportError, match="401 rows x 3 columns"):
            convert_xlsx(content)
        assert rows_read == []

    @pytest.mark.parametrize("columns, by", [(None, 110), ([0, 2], 160)])
    def test_one_that_states_too_little_is_refused_where_it_crosses(self, rows_read, columns, by):
        content = workbook(people(400), "A1")
        rows_read.clear()
        with pytest.raises(XlsxImportError, match="over the 300-value limit at"):
            convert_xlsx(content, columns=columns)
        assert len(rows_read) < by

    def test_one_that_just_fits_is_imported(self):
        assert len(imported(workbook(people(100), "A1"))) == 101
        with pytest.raises(XlsxImportError, match="limit"):
            convert_xlsx(workbook(people(101), "A1"))

    @pytest.mark.parametrize("edit", [None, lambda part: re.sub(rb"<dimension [^>]*>", b"", part)])
    def test_blank_rows_after_the_last_record_do_not_count(self, edit):
        """Nor in a sheet that states no size, where nothing says they stand past it."""
        blanks = [(r, 1) for r in range(102, 250)]
        assert len(imported(workbook(people(100), "A1", blanks, edit))) == 101
