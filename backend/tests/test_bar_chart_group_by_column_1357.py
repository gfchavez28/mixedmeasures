"""#1357 LIVE-07 — the Qualitative page's bar chart groups by ONE categorical column, named by id.

D166 (the joint display's pre-implementation review) let the code-by-group comparison group
by any categorical column of a participant-linked dataset, named by column id, through ONE
gate (`code_analysis.grouping_column`). The Qualitative page's *Compare By* and the
Descriptives bar chart's *Group by* share one choice, and the bar chart's endpoint
(`POST …/source-frequencies`) took a subtype only — so a column chosen for the comparison
could not group the bar chart beside it. These pin the bar chart's column path:

- a NOMINAL survey column (not demographic, so no subtype reaches it) forms the groups;
- the bar chart's groups are the comparison's groups for the same column (one map);
- the gate's refusals (another project's column, a continuous one) reach this endpoint too;
- a subtype and a column together is refused at the schema and in the service;
- the response says what it was grouped by, and the schema declares it (`extra='forbid'`).

The fixture is built so the two paths DISAGREE: the nominal column `Track` has no subtype at
all, and the demographic subtype `Grade` names a different split of the same people.
"""
import pytest
from pydantic import ValidationError

from app.models.code import Code
from app.models.code_application import CodeApplication
from app.models.conversation import Conversation
from app.models.dataset import ColumnType, Dataset, DatasetColumn, DatasetRow, DatasetValue
from app.models.participant import Participant
from app.models.project import Project
from app.models.segment import Segment
from app.models.speaker import Speaker
from app.models.user import User
from app.schemas.code_analysis import SourceFrequenciesRequest, SourceFrequenciesResponse
from app.services.code_analysis import (
    GroupingColumnError,
    get_demographic_comparison,
    get_source_frequencies,
)
from app.services.managed_spec import MANAGED_SPEC_KIND_CODE_APPLIED, build_managed_spec

PID = 1357
TRACK = 13571   # nominal — no subtype path can reach it
GRADE = 13572   # demographic — the subtype path's kind
HOURS = 13573   # numeric — refused as a grouping
OTHER_PID = 1358
OTHER_COL = 13581


@pytest.fixture
def project(db_session):
    """Three participants, each with one coded turn. `Track` splits them A/A/B; `Grade`
    splits them 8/10/10 — so a chart grouped by the wrong one cannot pass."""
    db = db_session
    db.add_all([Project(id=PID, name="LIVE-07", user_id=1),
                Project(id=OTHER_PID, name="Other", user_id=1)])
    db.flush()
    people = [(13571, "P1", "A", "8"), (13572, "P2", "A", "10"), (13573, "P3", "B", "10")]
    db.add_all([Participant(id=p, project_id=PID, identifier=ident) for p, ident, _, _ in people])
    db.add(Conversation(id=PID, project_id=PID, name="Interview"))
    db.add(Code(id=PID, project_id=PID, numeric_id=1, name="Trust", is_universal=False, is_active=True))
    db.add(Dataset(id=PID, project_id=PID, name="Survey"))
    db.add(Dataset(id=OTHER_PID, project_id=OTHER_PID, name="Elsewhere"))
    db.flush()
    db.add_all([
        DatasetColumn(id=TRACK, dataset_id=PID, column_name="Track", column_text="Track",
                      column_type=ColumnType.NOMINAL, sequence_order=0, display_order=0),
        DatasetColumn(id=GRADE, dataset_id=PID, column_name="Grade", column_text="Grade",
                      column_type=ColumnType.DEMOGRAPHIC, sequence_order=1, display_order=1),
        DatasetColumn(id=HOURS, dataset_id=PID, column_name="Hours", column_text="Hours",
                      column_type=ColumnType.NUMERIC, sequence_order=2, display_order=2),
        DatasetColumn(id=OTHER_COL, dataset_id=OTHER_PID, column_name="Track", column_text="Track",
                      column_type=ColumnType.NOMINAL, sequence_order=0, display_order=0),
    ])
    db.flush()
    for i, (p, _ident, track, grade) in enumerate(people):
        db.add(Speaker(id=p, project_id=PID, name=f"S{i}", is_facilitator=0, color_index=i,
                       participant_id=p))
        db.flush()
        db.add(Segment(id=p, conversation_id=PID, sequence_order=i, text="a b", word_count=2,
                       speaker_id=p))
        row = DatasetRow(id=p, dataset_id=PID, row_identifier=f"R{i}", participant_id=p)
        db.add(row)
        db.flush()
        db.add_all([
            DatasetValue(row_id=row.id, column_id=TRACK, value_text=track),
            DatasetValue(row_id=row.id, column_id=GRADE, value_text=grade),
            DatasetValue(row_id=row.id, column_id=HOURS, value_text=str(10 + i), value_numeric=10.0 + i),
        ])
        db.add(CodeApplication(segment_id=p, code_id=PID, user_id=1))
    db.flush()
    return db.get(User, 1)


def _conversation(result: dict) -> dict:
    return next(s for s in result["sources"] if s["source_type"] == "conversation")


def test_a_nominal_column_groups_the_bar_chart(project, db_session):
    result = get_source_frequencies(db_session, PID, group_by_column_id=TRACK)
    groups = _conversation(result)["groups"]
    assert groups is not None
    assert set(groups) == {"A", "B"}, "grouped by something other than the column asked for"
    assert groups["A"]["code_counts"][str(PID)]["count"] == 2
    assert groups["B"]["code_counts"][str(PID)]["count"] == 1


def test_the_fixture_tells_the_column_from_the_subtype(project, db_session):
    """Discrimination: the subtype path groups the same people differently, so a server that
    ignored the column id (or read it as a subtype) cannot pass the test above."""
    by_grade = _conversation(get_source_frequencies(db_session, PID, group_by_subtype="Grade"))["groups"]
    assert set(by_grade) == {"8", "10"}


def test_the_bar_chart_and_the_comparison_form_the_same_groups(project, db_session):
    bars = _conversation(get_source_frequencies(db_session, PID, group_by_column_id=TRACK))["groups"]
    comparison = get_demographic_comparison(db_session, PID, group_by_column_id=TRACK, blind_scope=None)
    assert set(bars) == set(comparison["groups"]) == {"A", "B"}


def test_the_response_says_what_it_was_grouped_by(project, db_session):
    by_column = get_source_frequencies(db_session, PID, group_by_column_id=TRACK)
    assert (by_column["group_by"], by_column["group_by_column_id"]) == (None, TRACK)
    by_subtype = get_source_frequencies(db_session, PID, group_by_subtype="Grade")
    assert (by_subtype["group_by"], by_subtype["group_by_column_id"]) == ("Grade", None)
    ungrouped = get_source_frequencies(db_session, PID)
    assert (ungrouped["group_by"], ungrouped["group_by_column_id"]) == (None, None)
    # The schema declares the new member (the suite runs `extra='forbid'`, #855).
    SourceFrequenciesResponse(**by_column)
    # #2169: by its name, as the menus show it. No code decides who is in any of these.
    assert [(r["group_by_name"], r["group_by_code"]) for r in (by_column, by_subtype, ungrouped)] == [
        ("Track", False), ("Grade", False), (None, False)]


def test_a_grouping_worked_out_from_a_code_says_so(project, db_session):
    """#2169: under one of these a person whose material is not all marked is in no group, and the
    chart says why. A variable made FROM the code's own counts too, under any name."""
    pay = db_session.get(DatasetColumn, TRACK)
    pay.column_name, pay.managed_spec = "Trust (code)", build_managed_spec(MANAGED_SPEC_KIND_CODE_APPLIED, PID)
    made = DatasetColumn(id=13574, dataset_id=PID, column_name="Trusting", column_text="Trusting",
                         column_type=ColumnType.NOMINAL, sequence_order=3, display_order=3,
                         derived_from_column_id=TRACK)
    db_session.add(made)
    db_session.flush()
    said = [get_source_frequencies(db_session, PID, group_by_column_id=c) for c in (TRACK, 13574)]
    assert [(r["group_by_name"], r["group_by_code"]) for r in said] == [
        ("Trust (code)", True), ("Trusting", True)]


@pytest.mark.parametrize("column_id, status", [(OTHER_COL, 404), (HOURS, 400)])
def test_the_gate_refuses_here_as_it_does_for_the_comparison(project, db_session, column_id, status):
    with pytest.raises(GroupingColumnError) as raised:
        get_source_frequencies(db_session, PID, group_by_column_id=column_id)
    assert raised.value.status_code == status


def test_a_subtype_and_a_column_together_is_refused(project, db_session):
    with pytest.raises(ValidationError):
        SourceFrequenciesRequest(group_by_subtype="Grade", group_by_column_id=TRACK)
    with pytest.raises(ValueError):
        get_source_frequencies(db_session, PID, group_by_subtype="Grade", group_by_column_id=TRACK)
    # Either alone, or neither, is a request.
    SourceFrequenciesRequest(group_by_column_id=TRACK)
    SourceFrequenciesRequest(group_by_subtype="Grade")
    SourceFrequenciesRequest()


def test_the_route_passes_the_column_through(project, db_session):
    """Entered at the route, not the service (#747's rule: a parameter the route drops is a
    feature that never runs)."""
    from app.routers.code_analysis import source_frequencies

    result = source_frequencies(PID, SourceFrequenciesRequest(group_by_column_id=TRACK),
                                user=project, db=db_session)
    assert set(_conversation(result)["groups"]) == {"A", "B"}
