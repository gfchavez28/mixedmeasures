"""#1235: a survey export's extra heading rows are not people, and no person is taken for one.

The rows are written here in the shapes read from real exports on 2026-12-23 (three SurveyMonkey, two Qualtrics). What
matters most is `test_a_person_is_never_left_out`: a heading row kept is visible, a respondent left out is not.
"""
from __future__ import annotations

import csv
import io
import json

import openpyxl
import pytest
from starlette.testclient import TestClient

from app.database import Base, SessionLocal, engine
from app.main import app
from app.models.dataset import DatasetColumn, DatasetRow, DatasetValue
from app.models.participant import Participant
from app.services.survey_headings import QUALTRICS, SURVEYMONKEY, recognise_heading_rows

AGREE = ["Disagree", "Neither agree nor disagree", "Agree"]
N = 40


def _people(row):
    return [row(i) for i in range(N)]


def _import_ids(*ids):
    return [json.dumps({"ImportId": i}, separators=(",", ":")) for i in ids]


# Each: its headings, the extra rows, the people, and the names its columns should get.
_Q_HEAD = ["StartDate", "EndDate", "ResponseId", "Q1", "Q2", "Q3"]
# In German: the wording row is in the account's language, so nothing may rest on its words.
_Q_WORDS = ["Anfangsdatum", "Enddatum", "Antwort-ID", "What is your\nage?", "I feel supported at work.", "How likely (1-7)?"]
_Q_PEOPLE = _people(lambda i: [
    f"2026-05-01 08:{i:02d}:00", f"2026-05-01 09:{i:02d}:00", f"R_{i}x", str(20 + i), AGREE[i % 3], str(1 + i % 7)])
_Q_NAMES = ["Anfangsdatum", "Enddatum", "Antwort-ID", "What is your age?", "I feel supported at work.", "How likely (1-7)?"]
_Q_IDS = _import_ids("startDate", "endDate", "_recordId", "QID1_TEXT", "QID2", "QID3")

_SM_HEAD = ["Respondent ID", "Collector ID", "Email Address", "What is your age?", "I feel supported at work.",
            "Which do you use? (all that apply)", "", ""]
_SM_WORDS = ["", "", "", "Open-Ended Response", "Response", "Email", "Phone", "Other (please specify)"]
_SM_PEOPLE = _people(lambda i: [
    str(19_000_000 + i), "414754235", "", str(20 + i), AGREE[i % 3], "Email" if i % 2 else "", "Phone", f"Note {i}"])
_SM_NAMES = ["Respondent ID", "Collector ID", "Email Address", "What is your age?", "I feel supported at work.",
             "Which do you use? (all that apply) - Email", "Which do you use? (all that apply) - Phone",
             "Which do you use? (all that apply) - Other (please specify)"]

SHAPES = {
    "qualtrics": (_Q_HEAD, [_Q_WORDS, _Q_IDS], _Q_PEOPLE, _Q_NAMES),
    # Reported of its Excel file: no ImportId row.
    "qualtrics-no-import-ids": (_Q_HEAD, [_Q_WORDS], _Q_PEOPLE, _Q_NAMES),
    "qualtrics-wording-removed": (_Q_HEAD, [_Q_IDS], _Q_PEOPLE, _Q_HEAD),
    "qualtrics-old": (["V1", "V2", "Q1"], [["ResponseID", "Name", "What is your age?"]],
                      _people(lambda i: [f"R_{i}x", "Anonymous", str(20 + i)]),
                      ["ResponseID", "Name", "What is your age?"]),
    # Its last question has several columns, which an Excel file lost (#2108).
    "surveymonkey": (_SM_HEAD, [_SM_WORDS], _SM_PEOPLE, _SM_NAMES),
    # The columns that number and name the person removed before the file was shared.
    "surveymonkey-no-ids": (_SM_HEAD[3:], [_SM_WORDS[3:]], [p[3:] for p in _SM_PEOPLE], _SM_NAMES[3:]),
}
KINDS = ["csv", "xlsx"]


def _file(kind, rows):
    if kind == "csv":
        buf = io.StringIO()
        csv.writer(buf, lineterminator="\r\n").writerows(rows)
        return "survey.csv", buf.getvalue().encode("utf-8"), "text/csv"
    wb = openpyxl.Workbook()
    for row in rows:
        wb.active.append([None if c == "" else int(c) if c.isdigit() else c for c in row])
    out = io.BytesIO()
    wb.save(out)
    return "survey.xlsx", out.getvalue(), "application/octet-stream"


@pytest.fixture(scope="module")
def client():
    Base.metadata.create_all(bind=engine)
    with TestClient(app, raise_server_exceptions=False) as c:
        c.headers["X-CSRF-Token"] = c.get("/api/auth/status").json()["user"]["csrf_token"]
        yield c
    Base.metadata.drop_all(bind=engine)


@pytest.fixture
def door(client):
    """The real requests, in a project of its own."""
    project = client.post("/api/projects", json={"name": "Survey"}).json()["id"]

    def call(path, file, **data):
        answer = client.post(f"/api/projects/{project}/datasets{path}", files={"file": file}, data=data)
        assert answer.status_code == 200, answer.text
        return answer.json()

    call.project = project
    return call


def _import(door, file, preview, *, link=None, **config):
    """What the wizard sends: the preview's own suggestions."""
    return door("/import", file, import_config=json.dumps({
        "name": "Survey", "participant_link_column_index": link, **config,
        "column_configs": [{
            "column_index": c["column_index"], "column_text": c["suggested_column_text"],
            "column_code": c["suggested_column_code"], "column_name": c["suggested_column_name"],
            "column_type": "identifier" if c["column_index"] == link else "open_text",
        } for c in preview["columns"]],
    }))


def _table(dataset_id):
    """The stored cells, one list per record, in the file's column order."""
    with SessionLocal() as db:
        cols = [c.id for c in db.query(DatasetColumn).filter_by(dataset_id=dataset_id).order_by(DatasetColumn.sequence_order)]
        rows = [r.id for r in db.query(DatasetRow).filter_by(dataset_id=dataset_id).order_by(DatasetRow.id)]
        cells = {(v.row_id, v.column_id): v.value_text
                 for v in db.query(DatasetValue).join(DatasetRow).filter(DatasetRow.dataset_id == dataset_id)}
    return [[cells.get((r, c), "") for c in cols] for r in rows]


# -- Every step counts the same people -------------------------------------------------------------------------------------


@pytest.mark.parametrize("kind", KINDS)
@pytest.mark.parametrize("shape", SHAPES)
class TestEveryStep:
    def test_counts_and_stores_the_people_alone(self, door, shape, kind):
        head, extra, people, names = SHAPES[shape]
        file = _file(kind, [head, *extra, *people])

        assert door("/preview-columns", file)["total_rows"] == N
        preview = door("/preview", file)
        assert preview["total_rows"] == N
        assert preview["extra_heading_rows"]["count"] == len(extra)
        assert preview["extra_heading_rows"]["left_out"] is True
        assert preview["extra_heading_rows"]["names_columns"] is (names != head)
        assert [c["suggested_column_text"] for c in preview["columns"]] == names

        imported = _import(door, file, preview)
        assert imported["rows_created"] == N
        assert _table(imported["dataset_id"]) == people

        again = door(f"/{imported['dataset_id']}/append-preview", file)
        assert (again["total_rows"], again["duplicate_count"]) == (N, N)
        # Every file column finds the variable it became, the ones with a blank heading too.
        with SessionLocal() as db:
            place = {c.id: c.sequence_order for c in db.query(DatasetColumn).filter_by(dataset_id=imported["dataset_id"])}
        assert [place[m["column_id"]] for m in again["matched_columns"]] == list(range(len(head)))

        appended = door(f"/{imported['dataset_id']}/append-import", file, import_config=json.dumps({
            "skip_duplicates": False,
            "column_mapping": [{"csv_column_index": m["csv_column_index"], "column_id": m["column_id"]}
                               for m in again["matched_columns"]],
        }))
        assert appended["rows_created"] == N
        assert _table(imported["dataset_id"]) == people + people

    def test_suggests_the_types_the_file_gets_without_them(self, door, shape, kind):
        head, extra, people, _ = SHAPES[shape]
        with_rows = door("/preview", _file(kind, [head, *extra, *people]))["columns"]
        # A plain file's blank headings at the end are trimmed from a workbook, so it is read as CSV.
        without = door("/preview", _file("csv", [head, *people]))["columns"]
        assert [c["suggested_type"] for c in with_rows] == [c["suggested_type"] for c in without]

    def test_puts_the_rows_back_at_every_step_when_asked(self, door, shape, kind):
        head, extra, people, _ = SHAPES[shape]
        file, all_rows = _file(kind, [head, *extra, *people]), N + len(extra)

        preview = door("/preview", file, keep_heading_rows="true")
        assert preview["total_rows"] == all_rows
        # Still reported, so the page can offer to leave them out again.
        assert preview["extra_heading_rows"]["left_out"] is False
        assert preview["extra_heading_rows"]["names_columns"] is False
        assert [c["suggested_column_text"] for c in preview["columns"]] == head

        imported = _import(door, file, preview, keep_heading_rows=True)
        assert imported["rows_created"] == all_rows
        assert _table(imported["dataset_id"])[0] == [" ".join(c.split()) if "\n" not in c else c for c in extra[0]]

        appended = door(f"/{imported['dataset_id']}/append-preview", file, keep_heading_rows="true")
        assert appended["total_rows"] == all_rows


@pytest.mark.parametrize("kind", KINDS)
@pytest.mark.parametrize("shape, column", [("qualtrics", 2), ("surveymonkey", 0)])
def test_linking_makes_no_participant_of_a_heading(door, shape, column, kind):
    head, extra, people, _ = SHAPES[shape]
    file = _file(kind, [head, *extra, *people])
    report = _import(door, file, door("/preview", file), link=column)["participant_link_report"]
    assert (report["created"], report["linked"], report["skipped_missing"]) == (N, N, 0)
    with SessionLocal() as db:
        ids = {p.identifier for p in db.query(Participant).filter_by(project_id=door.project)}
    assert ids == {p[column] for p in people}


@pytest.mark.parametrize("kind", KINDS)
def test_a_selection_that_drops_every_telling_column_still_leaves_the_rows_out(door, kind):
    """#973 c: the rows are recognised on the whole file, before it is narrowed."""
    head, extra, people, names = SHAPES["surveymonkey"]
    file, chosen = _file(kind, [head, *extra, *people]), [6, 4]
    preview = door("/preview", file, column_indices=json.dumps(chosen))
    assert preview["total_rows"] == N
    assert [c["suggested_column_text"] for c in preview["columns"]] == [names[i] for i in chosen]
    imported = _import(door, file, preview, source_column_indices=chosen)
    assert _table(imported["dataset_id"]) == [[p[i] for i in chosen] for p in people]


def test_the_columns_to_choose_from_are_named_by_their_options(door):
    head, extra, people, names = SHAPES["surveymonkey"]
    listed = door("/preview-columns", _file("xlsx", [head, *extra, *people]))["columns"]
    assert [c["column_name"] for c in listed] == head[:6] + names[6:]
    assert listed[6]["sample_values"] == ["Phone"] * 5


def test_a_too_long_row_keeps_its_own_line_and_links_to_its_own_record(door):
    """#985: the line is the FILE's, the record number counts people."""
    people = [["2026-05-01 08:00", "2026-05-01 09:00", f"R_{i}x", str(20 + i), "Agree", "3"] for i in range(4)]
    people[2] += ["surplus"]
    file = _file("csv", [_Q_HEAD, _Q_WORDS, _Q_IDS, *people])
    # Heading 1, wording 2–3 (a line break in a question), ImportId 4, then the third person.
    expected = {"record": 3, "line": 7, "cells": 7}

    preview = door("/preview", file)
    assert preview["overlong_records"]["count"] == 1
    assert expected.items() <= preview["overlong_records"]["examples"][0].items()

    imported = _import(door, file, preview)
    linked = imported["overlong_records"]["examples"][0]["row_id"]
    with SessionLocal() as db:
        cells = {v.value_text for v in db.query(DatasetValue).filter_by(row_id=linked)}
    assert "R_2x" in cells

    path = f"/{imported['dataset_id']}"
    again = door(f"{path}/append-preview", file)
    assert expected.items() <= again["overlong_records"]["examples"][0].items()
    appended = door(f"{path}/append-import", file, import_config=json.dumps({
        "skip_duplicates": False,
        "column_mapping": [{"csv_column_index": m["csv_column_index"], "column_id": m["column_id"]}
                           for m in again["matched_columns"]],
    }))
    with SessionLocal() as db:
        cells = {v.value_text for v in db.query(DatasetValue).filter_by(
            row_id=appended["overlong_records"]["examples"][0]["row_id"])}
    assert "R_2x" in cells


# -- A person is never left out --------------------------------------------------------------------------------------------

_SM_IDS = ["Respondent ID", "Which word came first?", "Which came second?"]

PEOPLE_WHO_LOOK_LIKE_HEADINGS = {
    "answers 'Response' twice, and is numbered": (
        _SM_IDS, [["101", "Response", "Response"], ["102", "Stimulus", "Response"]]),
    "answers 'Open-Ended Response' and 'Response', and is numbered": (
        _SM_IDS, [["101", "Open-Ended Response", "Response"], ["102", "Stimulus", "Cue"]]),
    "answers 'Response' to everything, in a file with no numbers": (
        _SM_IDS[1:], [["Response", "Response"], ["Stimulus", "Cue"]]),
    "a table about questions, with one open-ended": (
        ["Item", "Kind", "Wording"], [["Q1", "Open-Ended Response", "Why?"], ["Q2", "Multiple Choice", "How often?"]]),
    "a table where the words are a category": (
        ["Kind", "Coded as"], [["Open-Ended Response", "Response"], ["Open-Ended Response", "Response"]]),
    "the researcher emptied the number column and removed the heading row": (
        ["Respondent ID", "Which do you use?", ""], [["", "Email", "Phone"], ["", "", "Phone"]]),
    "a paper answer typed in without a number": (
        _SM_IDS, [["", "Dog", "Cat"], ["102", "Cat", "Dog"]]),
    "pastes an ImportId into an answer": (
        ["ResponseId", "Q1", "Q2"], [["R_1", '{"ImportId":"QID1"}', "Yes"], ["R_2", "No", "Yes"]]),
    "the second person pastes one": (
        ["ResponseId", "Q1", "Q2"], [["R_1", "Yes", "Yes"], ["R_2", '{"ImportId":"QID1"}', "Yes"]]),
    "a Qualtrics file with the dates and IDs emptied": (
        ["StartDate", "EndDate", "ResponseId", "Q1"], [["", "", "", "Yes"], ["", "", "", "No"]]),
    "a Qualtrics file with one date column written in words": (
        ["StartDate", "EndDate", "Q1"], [["Monday", "2026-05-01", "Yes"], ["Friday", "2026-05-02", "No"]]),
    "one Qualtrics column alone, in words": (
        ["Progress", "Q1"], [["Good", "Yes"], ["Slow", "No"]]),
    "columns called V1 and V2": (
        ["V1", "V2"], [["R_1", "Yes"], ["R_2", "No"]]),
    # #2173: names anybody's file can have. The first person was left out, and the variables named after them.
    "a job history with StartDate and EndDate": (
        ["Name", "StartDate", "EndDate"], [["Ana", "unknown", "present"], ["Bo", "2020-01-01", "2021-01-01"]]),
    "a task list with StartDate and Progress": (
        ["Name", "StartDate", "Progress"], [["Ana", "TBD", "not started"], ["Bo", "2020-01-01", "50"]]),
    "whose progress is Progress": (
        ["Task", "EndDate", "Progress"], [["Paint", "TBD", "Progress"], ["Sand", "2020-01-01", "Done"]]),
    "whose start is a word that begins like the heading": (
        ["Name", "StartDate", "EndDate"], [["Ana", "Start date unknown", "none"], ["Bo", "2020-01-01", "2021-01-01"]]),
    "has no number yet, and a note in a column with no name": (
        ["Respondent ID", "Age", ""], [["", "34", "call back"], ["2", "35", ""]]),
    "the same, with a date": (
        ["Respondent ID", "Seen", ""], [["", "2026-05-01 08:10", "call back"], ["2", "", ""]]),
    "the only person in the file": (
        _SM_IDS, [["", "Response", "Open-Ended Response"]]),
    "a short row": (
        _SM_IDS, [[""], ["102", "Cat", "Dog"]]),
}


@pytest.mark.parametrize("who", PEOPLE_WHO_LOOK_LIKE_HEADINGS)
def test_a_person_is_never_left_out(who):
    head, people = PEOPLE_WHO_LOOK_LIKE_HEADINGS[who]
    assert recognise_heading_rows(head, people) is None


def test_no_columns_and_no_records_are_no_headings():
    assert recognise_heading_rows([], []) is None
    assert recognise_heading_rows(["Respondent ID"], []) is None


@pytest.mark.parametrize("heading", ["Respondent ID", "RespondentID", "respondent_id"])
def test_the_number_column_is_known_by_every_spelling_seen(heading):
    found = recognise_heading_rows([heading, "Do you smoke?"], [["", "Response"], ["101", "Yes"]])
    assert (found.source, found.count) == (SURVEYMONKEY, 1)


def test_a_survey_of_check_all_questions_alone():
    """No *Response* anywhere: told by the names under blank headings, and the number missing above one that is there."""
    found = recognise_heading_rows(
        ["Respondent ID", "3. Which do you use?", ""], [["", "Email", "Phone"], ["101", "", "Phone"]])
    assert found.source == SURVEYMONKEY
    # A leading "3." is a number, as it is in a plain heading.
    assert found.wording == [None, "Which do you use? - Email", "Which do you use? - Phone"]


@pytest.mark.parametrize("option", ["18-24", "1 - Never", "1st", "Grade 10"])
def test_an_option_may_hold_a_number(option):
    """#2173 reads a plain number or date as a person's answer, never an option that has digits in it."""
    found = recognise_heading_rows(
        ["Respondent ID", "Whom do you teach?", ""], [["", option, "Others"], ["101", "", "Others"]])
    assert (found.source, found.count) == (SURVEYMONKEY, 1)


def test_its_own_words_outweigh_an_option_that_is_a_number():
    found = recognise_heading_rows(
        ["Respondent ID", "Do you teach?", "Which years?", ""], [["", "Response", "1", "2"], ["101", "Yes", "1", ""]])
    assert (found.source, found.count) == (SURVEYMONKEY, 1)


@pytest.mark.parametrize("head, words", [
    # Its identifying columns removed before it was shared: the row spells a heading out.
    (["StartDate", "EndDate", "Progress", "Q1"], ["Start Date", "End Date", "Progress", "How old are you?"]),
    (["StartDate", "Progress", "Q1"], ["Start date", "Progress", "How old are you?"]),
    # In the account's language, by one name only Qualtrics writes.
    (["StartDate", "EndDate", "ResponseId", "Q1"], ["Anfangsdatum", "Enddatum", "Antwort-ID", "Wie alt?"]),
    (["EndDate", "RecordedDate", "Q1"], ["Enddatum", "Aufnahmedatum", "Wie alt?"]),
    (["Progress", "Duration (in seconds)", "Q1"], ["Fortschritt", "Dauer", "Wie alt?"]),
])
def test_a_qualtrics_file_with_no_import_ids_is_known(head, words):
    found = recognise_heading_rows(head, [words, ["2026-05-01"] * len(head)])
    assert (found.source, found.count, found.wording) == (QUALTRICS, 1, words)


def test_a_qualtrics_file_with_neither_keeps_its_row():
    """What #2173 costs, stated: its IDs removed AND its words not in English. A row too many is seen."""
    assert recognise_heading_rows(
        ["StartDate", "EndDate", "Progress", "Q1"],
        [["Anfangsdatum", "Enddatum", "Fortschritt", "Wie alt?"], ["2026-05-01", "2026-05-01", "100", "41"]]) is None


@pytest.mark.parametrize("kind", KINDS)
def test_the_first_person_of_a_job_history_is_imported(door, kind):
    """The whole way, and appended: the append asks the same question."""
    head, people = PEOPLE_WHO_LOOK_LIKE_HEADINGS["a job history with StartDate and EndDate"]
    file = _file(kind, [head, *people])
    preview = door("/preview", file)
    assert preview["total_rows"] == 2 and not preview.get("extra_heading_rows")
    assert [c["suggested_column_text"] for c in preview["columns"]] == head
    imported = _import(door, file, preview)
    assert _table(imported["dataset_id"])[0] == ["Ana", "unknown", "present"]
    assert door(f"/{imported['dataset_id']}/append-preview", file)["total_rows"] == 2


def test_an_import_id_row_an_editor_added_a_note_to():
    """And the spelling with single quotes and a time zone, which older files have."""
    found = recognise_heading_rows(
        ["StartDate", "Q1", "My notes"],
        [["Start Date", "Age?", ""], ["{'ImportId': 'startDate', 'timeZone': 'America/Denver'}", "{'ImportId': 'QID1'}", "check"]])
    assert (found.source, found.count) == (QUALTRICS, 2)


# -- Append finds the right variable ---------------------------------------------------------------------------------------


def _append_places(door, head, people, configs, appended_head=None):
    """Import `people` under `configs`, then the place in the dataset each appended column goes to."""
    imported = door("/import", _file("csv", [head, *people]), import_config=json.dumps({
        "name": "Survey", "column_configs": [
            {"column_index": i, "column_type": "open_text", **c} for i, c in enumerate(configs)]}))
    answer = door(f"/{imported['dataset_id']}/append-preview", _file("csv", [appended_head or head, *people]))
    with SessionLocal() as db:
        place = {c.id: c.sequence_order for c in db.query(DatasetColumn).filter_by(dataset_id=imported["dataset_id"])}
    return {m["csv_column_index"]: place[m["column_id"]] for m in answer["matched_columns"]}


def test_a_blank_heading_goes_to_no_variable(door):
    """#2107: it went to the LAST blank-named one, the first option's answers under the last option."""
    head = ["Name", "Which do you use?", "", ""]
    people = [["Ann", "Email", "Phone", "Post"], ["Bo", "Email", "", "Post"]]
    assert _append_places(door, head, people, [{"column_text": h} for h in head]) == {0: 0, 1: 1}


def test_variables_that_share_a_name_are_matched_in_order(door):
    head = ["Comments", "Age", "Comments"]
    people = [["first", "30", "second"], ["one", "31", "two"]]
    assert _append_places(door, head, people, [{"column_text": h} for h in head]) == {0: 0, 1: 1, 2: 2}


def test_a_plain_heading_finds_the_code_the_first_file_brought(door):
    """A Qualtrics file whose extra rows were deleted by hand, appended to one that was imported whole."""
    configs = [{"column_text": "What is your age?", "column_code": "Q1"}, {"column_text": "Why?", "column_code": "Q2"}]
    assert _append_places(door, ["Q1", "Q2"], [["30", "x"], ["31", "y"]], configs, ["Q2", "Q1"]) == {0: 1, 1: 0}


def test_a_heading_is_not_matched_to_the_importers_own_numbering(door):
    configs = [{"column_text": "Age"}, {"column_text": "C001"}]  # stored as C001 and C002
    assert _append_places(door, ["Age", "C001"], [["30", "x"], ["31", "y"]], configs) == {0: 0, 1: 1}
