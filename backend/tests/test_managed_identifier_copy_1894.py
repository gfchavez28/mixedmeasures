"""#1894 — the participant table's ID column is refused in words about IDs, not scores.

Every refusal for a tool-maintained column was written for the SCORE columns ("its
values are recomputed from your coding", "computed scores", "no usable rating"), and the
identifier column — also `source == "managed"` — got the same sentences: the Variables
view told a researcher their column of participant IDs held scores. The server now
answers the identifier column in its own words, found by `_identifier_column`'s rule
(managed + the identifier type); the client's note says the same (`VariableActions.tsx`,
`lib/dataset-constants.ts::variableRulesRefusal`'s `managed_identifier` arm).
"""
import pytest
from fastapi import HTTPException

from app.models.dataset import ColumnType, DatasetColumn
from app.models.participant import Participant
from app.models.project import Project
from app.models.user import User
from app.routers.recode import bulk_type_update
from app.schemas.recode import BulkTypeUpdateRequest
from app.services import participant_dataset as pd
from app.services.participant_dataset import (
    MANAGED_COLUMN_ACTIONS,
    MANAGED_COLUMN_SOURCE,
    create_participant_dataset,
    managed_column_refusal,
)

_SCORE_WORDS = ("recomputed from your coding", "computed scores", "no usable rating", "score")


@pytest.fixture
def project(db_session):
    db = db_session
    db.add(Project(id=1, name="PD audit", user_id=1))
    db.flush()
    for ident in ("E-01", "E-02"):
        db.add(Participant(project_id=1, identifier=ident))
    db.flush()
    return db


def _tables(db):
    dataset = create_participant_dataset(db, 1)
    identifier = pd._identifier_column(db, dataset)
    assert identifier is not None and identifier.source == MANAGED_COLUMN_SOURCE
    score = DatasetColumn(
        dataset_id=dataset.id, column_text="Fidelity (score)",
        column_type=ColumnType.NUMERIC, sequence_order=2, display_order=2,
        source=MANAGED_COLUMN_SOURCE,
        managed_spec='{"kind": "magnitude_score", "code_id": 1}',
    )
    db.add(score)
    db.flush()
    return dataset, identifier, score


def test_the_identifier_column_is_refused_in_words_about_ids(project):
    _, identifier, _ = _tables(project)
    for action in MANAGED_COLUMN_ACTIONS:
        sentence = managed_column_refusal(identifier, action)
        assert sentence is not None, action
        assert "participant’s ID" in sentence, (action, sentence)
        assert "Participants page" in sentence, (action, sentence)
        for word in _SCORE_WORDS:
            assert word not in sentence, (action, word, sentence)


def test_a_score_column_keeps_its_own_sentences(project):
    """The positive control: the score columns' refusals are unchanged."""
    _, _, score = _tables(project)
    for action in MANAGED_COLUMN_ACTIONS:
        assert managed_column_refusal(score, action) == pd._COLUMN_REFUSALS[action]
        assert "participant’s ID" not in managed_column_refusal(score, action)


def test_the_two_vocabularies_answer_the_same_actions():
    assert pd._IDENTIFIER_REFUSALS.keys() == pd._COLUMN_REFUSALS.keys()


def test_the_door_says_it(project):
    """Through a real door: the type change on the identifier column is refused with
    the identifier's sentence, never the score's."""
    dataset, identifier, _ = _tables(project)
    user = project.query(User).filter(User.id == 1).one()
    with pytest.raises(HTTPException) as exc:
        bulk_type_update(
            1, dataset.id,
            BulkTypeUpdateRequest(column_ids=[identifier.id], column_type="open_text"),
            user, project,
        )
    assert exc.value.status_code == 409
    # This door refuses ALL-OR-NOTHING and answers a structured 409 (`backend-invariants-datasets.md` §5b).
    message = exc.value.detail["message"]
    assert "participant’s ID" in message
    assert "recomputed from your coding" not in message
