"""#1764 OT-2 — a study workbook whose chosen sheets all come out empty is refused in words.

The *Code matrix* and *Co-occurrence* sheets are written only when there is something to
put in them (`include_matrix and codes and matrix_sources`, `include_cooccurrence and
codes`), and with *Coded data* off the default sheet is removed. So asking for those two
alone on a project with no codes built a workbook with NO sheet: openpyxl refuses to save
one (``IndexError: At least one sheet must be visible``), a 500 — and while blind, the
appended *Scope* sheet hid it, and the file held nothing else. Found by the 2026-11-22
controls round (D3 drove the blind half; the code pass named the 500).

Now the route refuses with 400 before the *Scope* sheet, so both cases say the same
sentence — worded from the condition that emptied the sheets: no active code
(`NOTHING_TO_EXPORT_NO_CODES`), or codes and no interview, document or clip for the
matrix's axis (`NOTHING_TO_EXPORT_NO_MATRIX_SOURCES`; the review found a first sentence,
"no codes applied", false for a survey-only project).
"""
import io

import pytest
from fastapi import HTTPException
from openpyxl import load_workbook

from app.models.code import Code
from app.models.code_application import CodeApplication
from app.models.conversation import Conversation
from app.models.project import Project
from app.models.segment import Segment
from app.models.user import User
from app.routers.export_excel import (
    NOTHING_TO_EXPORT_NO_CODES,
    NOTHING_TO_EXPORT_NO_MATRIX_SOURCES,
    export_study_excel,
)
from tests.test_export_formula_injection import _stream_to_bytes

PID = 1764

ONLY_CODE_SHEETS = dict(
    include_coded_data=False, include_matrix=True, include_cooccurrence=True,
    include_codebook=False, include_memos=False, include_notes=False,
    include_quotes=False, include_sources=False, include_audit=False,
)


@pytest.fixture
def no_codes(db_session):
    db_session.add(Project(id=PID, name="No codes yet", user_id=1))
    db_session.add(Conversation(id=PID, project_id=PID, name="Interview"))
    db_session.flush()
    db_session.add(Segment(id=17641, conversation_id=PID, text="a turn", sequence_order=0))
    db_session.flush()
    return db_session


def _export(db, coder_ids=None, **opts):
    return export_study_excel(project_id=PID, coder_ids=coder_ids, user=db.get(User, 1), db=db, **opts)


def test_only_the_code_sheets_on_a_project_with_no_codes_is_refused_in_words(no_codes):
    with pytest.raises(HTTPException) as e:
        _export(no_codes, **ONLY_CODE_SHEETS)
    assert e.value.status_code == 400
    assert e.value.detail == NOTHING_TO_EXPORT_NO_CODES


def test_while_blind_the_scope_sheet_no_longer_hides_the_empty_workbook(no_codes):
    # Before the fix this returned a workbook holding only *Scope*.
    with pytest.raises(HTTPException) as e:
        _export(no_codes, coder_ids="1", **ONLY_CODE_SHEETS)
    assert e.value.detail == NOTHING_TO_EXPORT_NO_CODES


def test_a_survey_only_project_with_codes_is_told_the_matrix_axis_is_missing(db_session):
    # The review's case: codes exist (and could be applied to answers), but there is no
    # interview, document or clip, so the matrix alone is empty. "No codes yet" would be false.
    db_session.add(Project(id=PID, name="Survey only", user_id=1))
    db_session.add(Code(id=PID, project_id=PID, name="Cost", numeric_id=1, is_active=True, is_universal=False))
    db_session.flush()
    only_matrix = {**ONLY_CODE_SHEETS, "include_cooccurrence": False}
    with pytest.raises(HTTPException) as e:
        _export(db_session, **only_matrix)
    assert e.value.detail == NOTHING_TO_EXPORT_NO_MATRIX_SOURCES


def test_positive_control_another_sheet_beside_them_exports(no_codes):
    opts = {**ONLY_CODE_SHEETS, "include_sources": True}
    wb = load_workbook(io.BytesIO(_stream_to_bytes(_export(no_codes, **opts))))
    assert wb.sheetnames == ["Sources"]


def test_positive_control_with_a_code_applied_the_two_sheets_export(no_codes):
    db = no_codes
    db.add(Code(id=PID, project_id=PID, name="Belonging", numeric_id=1, is_active=True, is_universal=False))
    db.flush()
    db.add(CodeApplication(code_id=PID, user_id=1, segment_id=17641))
    db.flush()
    wb = load_workbook(io.BytesIO(_stream_to_bytes(_export(db, **ONLY_CODE_SHEETS))))
    assert wb.sheetnames == ["Code-Source Matrix", "Code Co-occurrence"]
