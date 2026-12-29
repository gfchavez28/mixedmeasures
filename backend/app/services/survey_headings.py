"""The heading rows a survey platform writes UNDER the column names (#1235).

Qualtrics writes two (the question wording, then its own ``{"ImportId": …}`` codes) and SurveyMonkey one (what each
column holds). Read as records they are people who do not exist: they move every n and response rate, turn numeric columns
into text, and make participants when records are linked.

🔴 **A row is left out only on evidence no respondent can produce, and a doubtful row stays a record.** A heading row kept is
visible, and can be deleted; a respondent left out is gone without a word. The tests hold the controls.

🔴 **Decided once per file, at the format seam** (`routers/dataset.py::_upload_to_csv_text`), on the file's FULL width and
before a column selection narrows it. Every later step reads a text without the rows, so the steps cannot count different
people.

What real files hold (three SurveyMonkey exports and two Qualtrics samples read 2026-12-23; the vendors' pages say little):

- Qualtrics' wording row is in the account's language, so no word in it can be matched; ``ImportId`` is the same everywhere.
- Its Excel file is reported, by a user and not by Qualtrics, to have no ``ImportId`` row. That one is told by the columns
  Qualtrics fills itself: a date or an ID with no digit in it is a heading, IF the file is Qualtrics'. *StartDate*, *EndDate*
  and *Progress* head a job history too, where *unknown* and *present* are a person's (#2173). So one of the names is one
  only Qualtrics writes, or the row spells one out (*Start Date* under *StartDate*). A file with neither (its IDs removed
  before it was shared, its words not in English) keeps the row: doubt.
- SurveyMonkey names a question over its FIRST column only. The other columns have a blank heading, and their only name
  (*Email*, *Phone*) is in the second row, so the row's words go into the column names and are not thrown away.
"""
from __future__ import annotations

import re
from collections.abc import Sequence
from dataclasses import dataclass, replace

QUALTRICS = "qualtrics"
SURVEYMONKEY = "surveymonkey"

#: How many records after the column names `recognise_heading_rows` reads.
RECORDS_READ = 2

#: The longest code a variable may hold (`DatasetColumn.column_code`).
_MAX_CODE = 50

#: A few words from the first left-out row, so the researcher can see which row it is.
_SAMPLE_WORDS = 3

_IMPORT_ID_RE = re.compile(r"""^\{\s*["']+ImportId["']+\s*:""")

#: The columns Qualtrics fills for every response with a date, a number or an ID, spelled as it spells them.
_QUALTRICS_FILLED = {
    "StartDate", "EndDate", "RecordedDate", "Progress", "Duration (in seconds)", "ResponseId",
}
#: Of those, the names other people's files do not have.
_ONLY_QUALTRICS = {"RecordedDate", "Duration (in seconds)", "ResponseId"}
#: And the ones whose wording cannot be an answer. *Progress* can be: it is one word, and the heading and the wording agree.
_SPELLED_OUT = _QUALTRICS_FILLED - {"Progress"}

#: SurveyMonkey's words for a question with one column. "Response" alone is a word a person may answer.
_SM_OPEN_ENDED = "Open-Ended Response"
_SM_WORDS = {"Response", _SM_OPEN_ENDED}
#: A whole cell that is a number, an address of numbers, or a date: an answer. An option can hold digits (*18-24*).
_ANSWER_RE = re.compile(r"-?\d+(?:[.,]\d+)*%?|\d{1,4}[-/.]\d{1,2}[-/.]\d{1,4}(?:[ T].*)?")


@dataclass(frozen=True)
class HeadingRows:
    """The extra heading rows of one file, and what they say about its columns."""

    source: str
    #: Rows under the column names. They are always the first ones.
    count: int
    #: Per column: the wording to show and store, or None when the rows add nothing to the heading.
    wording: list[str | None]
    #: Per column: the file's own short name for it (Qualtrics' ``Q1``), kept as the variable's code. None elsewhere.
    codes: list[str | None]
    sample: list[str]

    def narrowed(self, columns: Sequence[int]) -> "HeadingRows":
        """The same rows, for a file narrowed to `columns` (#973 c)."""
        return replace(
            self,
            wording=[self.wording[i] for i in columns],
            codes=[self.codes[i] for i in columns],
        )

    def as_payload(self, *, left_out: bool) -> dict:
        return {
            "source": self.source, "count": self.count,
            "left_out": left_out, "sample": list(self.sample),
            "names_columns": left_out and any(self.wording),
        }


def recognise_heading_rows(
    header: Sequence[str], records: Sequence[Sequence[str]],
) -> HeadingRows | None:
    """The heading rows at the top of `records` (the first `RECORDS_READ` of the file), or None.

    `header` is the whole row, trailing blank headings included: a question's last options sit under them.
    """
    width = len(header)
    head = _cells(header, width)
    rows = [_cells(r, width) for r in records[:RECORDS_READ]]
    if not rows or not head:
        return None
    return _qualtrics(head, rows) or _surveymonkey(head, rows)


def apply_to_columns(columns: list[dict], headings: HeadingRows) -> None:
    """Put the wording on a preview's columns, in place, as `apply_sav_metadata` does for SPSS.

    After the types are suggested, so a file with the extra rows gets the types the same file gets without them.
    """
    for col in columns:
        i = col["column_index"]
        if headings.wording[i]:
            col["suggested_column_text"] = headings.wording[i]
        if headings.codes[i]:
            col["suggested_column_code"] = headings.codes[i]


def _cells(row: Sequence[str], width: int) -> list[str]:
    cells = [str(c).strip() for c in row[:width]]
    return cells + [""] * (width - len(cells))


def _one_line(text: str) -> str:
    return " ".join(text.split())


def _sample(row: Sequence[str]) -> list[str]:
    return [_one_line(c) for c in row if c][:_SAMPLE_WORDS]


# -- Qualtrics -------------------------------------------------------------------------------------------------------------


def _is_import_id_row(row: Sequence[str]) -> bool:
    """Most of its cells, not one: a respondent can paste ``{"ImportId": …}`` into an answer box."""
    filled = [c for c in row if c]
    return bool(filled) and 2 * sum(bool(_IMPORT_ID_RE.match(c)) for c in filled) > len(filled)


def _words_where_qualtrics_writes_data(head: Sequence[str], row: Sequence[str]) -> bool:
    """Two or more of the columns Qualtrics fills itself, every one of them holding words with no digit, in a file that is
    Qualtrics' by one of its names or by what the row says."""
    under = [(name, row[i]) for i, name in enumerate(head) if name in _QUALTRICS_FILLED]
    if len(under) < 2 or not all(c and not any(ch.isdigit() for ch in c) for _, c in under):
        return False
    return any(name in _ONLY_QUALTRICS or (name in _SPELLED_OUT and _letters(c) == _letters(name)) for name, c in under)


def _letters(text: str) -> str:
    return "".join(ch for ch in text.lower() if ch.isalpha())


def _is_old_qualtrics(head: Sequence[str], row: Sequence[str]) -> bool:
    """The exporter Qualtrics retired: columns ``V1, V2, …``, and one row of names under them."""
    return head[0] == "V1" and row[0] == "ResponseID"


def _qualtrics(head: list[str], rows: list[list[str]]) -> HeadingRows | None:
    if _is_import_id_row(rows[0]):
        count, words = 1, None  # the wording row was removed by hand
    elif len(rows) > 1 and _is_import_id_row(rows[1]):
        count, words = 2, rows[0]
    elif _words_where_qualtrics_writes_data(head, rows[0]) or _is_old_qualtrics(head, rows[0]):
        count, words = 1, rows[0]
    else:
        return None
    return HeadingRows(
        source=QUALTRICS,
        count=count,
        wording=[_one_line(w) or None for w in words] if words else [None] * len(head),
        codes=[h if h and len(h) <= _MAX_CODE else None for h in head],
        sample=_sample(rows[0]),
    )


# -- SurveyMonkey ----------------------------------------------------------------------------------------------------------


def _is_respondent_id(name: str) -> bool:
    """*Respondent ID*, *RespondentID* and *respondent_id* are all in real exports."""
    return re.sub(r"[\s_]+", "", name).lower() == "respondentid"


def _is_surveymonkey_row(head: Sequence[str], rows: Sequence[Sequence[str]]) -> bool:
    row = rows[0]
    if len(rows) < 2:
        return False
    after = rows[1]
    words = [i for i, c in enumerate(row) if c in _SM_WORDS]
    names_a_blank_heading = any(c and not h for h, c in zip(head, row))

    # SurveyMonkey numbers every respondent. So a first row with no number, above a row that has one, is not a person.
    # The row after is asked too: a researcher may have emptied the whole column to protect the people in it.
    ids = [i for i, name in enumerate(head) if _is_respondent_id(name)]
    if ids and not any(row[i] for i in ids) and all(after[i] for i in ids):
        # Without one of its words, the names under blank headings are all there is, and a person whose number is missing
        # may have a note beside the last column. One plain number or date under a heading is a person's answer (#2173).
        answers = any(h and _ANSWER_RE.fullmatch(c) for h, c in zip(head, row))
        return bool(words) or (names_a_blank_heading and not answers)
    if any(row[i] for i in ids):
        return False

    # No number to go by. A table ABOUT questions may hold *Open-Ended Response* once, as a kind of question; a second of
    # the words beside it, and neither repeated in the next row, is SurveyMonkey's heading.
    return (
        len(words) >= 2
        and any(row[i] == _SM_OPEN_ENDED for i in words)
        and not any(after[i] in _SM_WORDS for i in words)
    )


def _surveymonkey(head: list[str], rows: list[list[str]]) -> HeadingRows | None:
    if not _is_surveymonkey_row(head, rows):
        return None
    from .dataset_import import parse_header  # it imports this module

    wording: list[str | None] = []
    question = ""
    for name, says in zip(head, rows[0]):
        question = name or question
        if not says or (name and says in _SM_WORDS):
            wording.append(None)
        else:
            # The heading's own rule (a leading "3." is a number, not wording) applies to the joined name too.
            joined = f"{question} - {says}" if question else says
            wording.append(_one_line(parse_header(joined)["column_text"]))
    return HeadingRows(
        source=SURVEYMONKEY,
        count=1,
        wording=wording,
        codes=[None] * len(head),
        sample=_sample(rows[0]),
    )
