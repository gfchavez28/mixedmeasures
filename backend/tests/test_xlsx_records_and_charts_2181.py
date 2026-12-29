"""#2181 and #2182 — an Excel import that lost records, and one that could not start.

#2181: with chosen columns, the empty rows at the end were trimmed after each row had been cut to
the choice, so the last respondents who were not asked the chosen questions were left out: 60
records of 100, where the first step says 100 and the same file as CSV gives 100. The base of every
rate is the records.

#2182: a chart on a tab of its own is a sheet with no cells. As the first tab it made the preview a
500, and the list of sheets is drawn only after a preview, so nothing in the app led round it.
"""
import io
import json

import openpyxl
import pytest
from openpyxl.chart import BarChart, Reference
from openpyxl.styles import Font
from sqlalchemy import text

from app.database import SessionLocal
from app.services import dataset_import
from app.services.dataset_import import XlsxImportError, convert_xlsx, describe_xlsx, narrow_csv_columns
from tests.test_xlsx_stated_size_2118 import client, imported, post, workbook  # noqa: F401 — the fixtures

HEAD = ["ID", "Region", "Mood", "Why"]


def survey(asked: int, not_asked: int) -> list[list]:
    """Everybody has an ID and a region; the last ``not_asked`` were not asked the two questions."""
    return ([HEAD]
            + [[f"R{i}", "North", i % 5 + 1, "Because."] for i in range(asked)]
            + [[f"R{asked + i}", "South", None, None] for i in range(not_asked)])


def saved(wb) -> bytes:
    out = io.BytesIO()
    wb.save(out)
    return out.getvalue()


def book(rows, formatted_below=0) -> bytes:
    wb = openpyxl.Workbook()
    for row in rows:
        wb.active.append(row)
    for n in range(formatted_below):
        wb.active.cell(row=len(rows) + 1 + n, column=1).font = Font(bold=True)
    return saved(wb)


class TestTheLastRespondentsStay:
    CHOSEN = [2, 3]

    @pytest.mark.parametrize("chosen", [[2, 3], [2]])
    def test_as_many_records_as_the_first_step_counted(self, chosen):
        content = book(survey(6, 4))
        head, *records = imported(content, columns=chosen)
        assert describe_xlsx(content)["row_count"] == len(records) == 10
        assert head == [HEAD[c] for c in chosen]
        assert records[-4:] == [[""] * len(chosen)] * 4

    def test_as_the_same_file_does_as_csv(self):
        content = book(survey(6, 4))
        whole = convert_xlsx(content).text
        assert narrow_csv_columns(whole, self.CHOSEN)[0] == convert_xlsx(content, columns=self.CHOSEN).text

    def test_rows_that_hold_only_formatting_still_go(self):
        content = book(survey(6, 4), formatted_below=5)
        assert len(imported(content, columns=self.CHOSEN)) == len(imported(content)) == 11

    def test_the_records_in_the_middle_were_never_in_doubt(self):
        rows = survey(2, 1) + [["R9", "East", 3, "Later."]]
        assert imported(book(rows), columns=self.CHOSEN)[-2:] == [["", ""], ["3", "Later."]]

    def test_they_count_toward_the_limit(self, monkeypatch):
        """The limit counts what would be stored as records, so a record it now keeps is one. The
        sheet states no size, or the check made before reading would answer first."""
        monkeypatch.setattr(dataset_import, "MAX_DATASET_CELLS", 18)
        assert len(imported(workbook(survey(6, 3), "A1"), columns=self.CHOSEN)) == 10
        with pytest.raises(XlsxImportError, match="over the 18 limit"):
            convert_xlsx(workbook(survey(6, 4), "A1"), columns=self.CHOSEN)

    def test_all_of_them_are_imported(self, post):
        content = book(survey(6, 4))
        chosen = json.dumps(self.CHOSEN)
        preview = post("/preview", content, column_indices=chosen)
        config = {"name": "Mood", "source_column_indices": self.CHOSEN, "column_configs": [
            {"column_index": c["column_index"], "column_name": c["column_name"],
             "column_text": c["column_name"], "column_type": c["suggested_type"]}
            for c in preview["columns"]]}
        done = post("/import", content, import_config=json.dumps(config))
        with SessionLocal() as db:
            stored = db.execute(text("SELECT count(*) FROM dataset_rows WHERE dataset_id = :d"),
                                {"d": done["dataset_id"]}).scalar()
        assert (preview["total_rows"], stored) == (10, 10)


def book_with_charts(*tabs) -> bytes:
    """``tabs``: a name with "chart" in it is a chart sheet, any other holds the survey."""
    wb = openpyxl.Workbook()
    wb.remove(wb.active)
    data = None
    for name in tabs:
        if "chart" in name:
            continue
        ws = wb.create_sheet(name)
        for row in survey(3, 0):
            ws.append(row)
        data = data or ws
    for at, name in enumerate(tabs):
        if "chart" in name:
            drawn = BarChart()
            if data is not None:
                drawn.add_data(Reference(data, min_col=3, min_row=1, max_row=4), titles_from_data=True)
            wb.create_chartsheet(name, at).add_chart(drawn)
    assert wb.sheetnames == list(tabs)
    return saved(wb)


class TestAChartOnItsOwnTab:
    @pytest.mark.parametrize("tabs", [
        ("A chart", "Answers"), ("Answers", "A chart"), ("A chart", "Another chart", "Answers"),
    ])
    def test_the_first_sheet_with_cells_is_read_and_no_chart_is_offered(self, post, tabs):
        content = book_with_charts(*tabs)
        listed, preview = post("/preview-columns", content), post("/preview", content)
        assert [c["column_name"] for c in listed["columns"]] == HEAD
        assert listed["sheet_names"] == preview["sheet_names"] == ["Answers"]
        assert (listed["total_rows"], preview["total_rows"]) == (3, 3)

    def test_a_file_of_charts_alone_is_refused_in_words(self, post):
        for path in ("/preview-columns", "/preview"):
            said = post(path, book_with_charts("A chart"), 400)["detail"]
            assert said == "The Excel workbook contains no worksheets."

    def test_a_chart_asked_for_by_name_is_refused_in_words(self, post):
        said = post("/preview", book_with_charts("Answers", "A chart"), 400, sheet_name="A chart")["detail"]
        assert "“A chart”" in said or '"A chart"' in said
