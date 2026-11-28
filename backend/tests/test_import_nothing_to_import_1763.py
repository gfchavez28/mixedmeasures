"""#1763 IW-11 — an import with every column skipped is refused, in words.

The wizard's *Import Dataset* stayed enabled with every column skipped
("0 columns from 3 columns (3 skipped)"), and the import then created a
dataset of N records and no variables. The wizard now refuses first; this is
the operation's own guard, for a caller that skips the wizard (#589), and its
sentence reaches the 400 verbatim rather than the generic "Check the file
format" arm (#797's class).
"""

import asyncio
import io
import json

import pytest
from fastapi import HTTPException
from starlette.datastructures import UploadFile as StarletteUploadFile

from app.models.dataset import Dataset
from app.models.project import Project
from app.models.user import User
from app.routers.dataset import import_dataset
from app.services.dataset_import import (
    NOTHING_TO_IMPORT_MESSAGE,
    NothingToImportError,
    import_dataset_csv,
)

PROJECT_ID = 1763
CSV = "a,b,c\n1,2,3\n4,5,6\n"


def _project(db) -> Project:
    project = Project(id=PROJECT_ID, name="Skip everything", user_id=1)
    db.add(project)
    db.flush()
    return project


def _configs(*, skip: tuple[bool, bool, bool], type_skip: tuple[bool, bool, bool] = (False, False, False)):
    return [
        {
            "column_index": i,
            "skip": skip[i],
            "column_type": "skip" if type_skip[i] else "numeric",
            "column_text": name,
        }
        for i, name in enumerate(["a", "b", "c"])
    ]


@pytest.mark.parametrize("skip,type_skip", [
    ((True, True, True), (False, False, False)),   # every Skip ticked
    ((False, False, False), (True, True, True)),   # every column typed Skip
    ((True, False, True), (False, True, False)),   # a mixture of the two
])
def test_every_column_skipped_is_refused_and_nothing_is_written(db_session, skip, type_skip):
    db = db_session
    _project(db)
    with pytest.raises(NothingToImportError) as exc:
        import_dataset_csv(
            db=db, project_id=PROJECT_ID, name="Empty", column_configs=_configs(skip=skip, type_skip=type_skip),
            file_contents=CSV,
        )
    assert str(exc.value) == NOTHING_TO_IMPORT_MESSAGE
    db.flush()
    assert db.query(Dataset).filter_by(project_id=PROJECT_ID).count() == 0


def test_a_request_naming_no_column_at_all_is_refused_in_words_true_of_it(db_session):
    """The review's catch: an API caller's `column_configs: []` skips nothing, so the
    sentence speaks of what is SET to be imported, not of skipping."""
    db = db_session
    _project(db)
    with pytest.raises(NothingToImportError) as exc:
        import_dataset_csv(db=db, project_id=PROJECT_ID, name="None", column_configs=[], file_contents=CSV)
    assert "skipped" not in str(exc.value)
    assert db.query(Dataset).filter_by(project_id=PROJECT_ID).count() == 0


def test_one_kept_column_imports(db_session):
    """The positive control: the refusal is about NOTHING kept, not about skips."""
    db = db_session
    _project(db)
    result = import_dataset_csv(
        db=db, project_id=PROJECT_ID, name="One kept", column_configs=_configs(skip=(True, False, True)),
        file_contents=CSV,
    )
    assert result["columns_created"] == 1
    assert result["rows_created"] == 2


def test_the_endpoint_says_the_sentence_not_check_the_file_format(db_session):
    db = db_session
    _project(db)
    user = db.get(User, 1)
    config = {"name": "Empty", "column_configs": _configs(skip=(True, True, True))}
    upload = StarletteUploadFile(filename="small.csv", file=io.BytesIO(CSV.encode()))
    with pytest.raises(HTTPException) as exc:
        asyncio.run(import_dataset(
            project_id=PROJECT_ID, file=upload, import_config=json.dumps(config),
            encoding="utf-8", user=user, db=db,
        ))
    assert exc.value.status_code == 400
    assert exc.value.detail == NOTHING_TO_IMPORT_MESSAGE
    assert db.query(Dataset).filter_by(project_id=PROJECT_ID).count() == 0
