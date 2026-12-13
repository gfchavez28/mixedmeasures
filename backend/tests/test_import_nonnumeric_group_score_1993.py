"""#1993 — an imported variable group of non-numeric columns gets no scale score.

The bundled example's equivalence groups (School across three datasets, Teacher_ID across two)
sat in no variable group, so Variable Groups hid five columns; the rebuilt example puts them in
one group, *Linking variables*. The `.mmproject` import then backfills a scale score for every
imported group (Tier 3, GAP 3.12) — and that backfill asked nothing about the members, while the
crosswalk's own door refuses a score over all-non-numeric members (#350,
`equivalence_validators.assert_domain_members_numeric_eligible`). Measured on a scratch install
before the fix: the rebuilt example opened with *"Linking variables Score"*, stale, and the group's
Σ badge read *"out of date, recompute in Analysis"* — a `domain_aggregate` over no numbers.

The backfill now asks the door's own check. Entered at the pipeline's mouth (export → import,
`backend/tests/the internal design notes's #747 rule), with a numeric group in the same file as the positive
control, so a fix that stopped the backfill altogether fails here.
"""
from __future__ import annotations

import os
import tempfile
from pathlib import Path

from app.models import (
    AnalysisDomain,
    AnalysisDomainMember,
    Dataset,
    DatasetColumn,
    DatasetRow,
    DatasetValue,
    MetricDefinition,
    Project,
)
from app.models.dataset import ColumnType
from app.services.project_portability import export_project, import_project


def _scale_scores(db, project_id: int) -> dict[str, MetricDefinition]:
    rows = (
        db.query(AnalysisDomain.name, MetricDefinition)
        .join(MetricDefinition, MetricDefinition.input_source_id == AnalysisDomain.id)
        .filter(
            AnalysisDomain.project_id == project_id,
            MetricDefinition.project_id == project_id,
            MetricDefinition.input_source_type == "dataset_domain",
            MetricDefinition.metric_type == "domain_aggregate",
            MetricDefinition.grouping_column_id.is_(None),
        )
        .all()
    )
    return {name: metric for name, metric in rows}


def test_a_group_of_identifiers_arrives_with_no_scale_score_and_a_numeric_group_with_one(db_session):
    db = db_session
    project = Project(name="Linking", status="active", user_id=1)
    db.add(project)
    db.flush()
    ds = Dataset(project_id=project.id, name="Survey")
    db.add(ds)
    db.flush()
    school = DatasetColumn(dataset_id=ds.id, column_name="School", column_text="School",
                           column_type=ColumnType.NOMINAL, sequence_order=0, display_order=0)
    teacher = DatasetColumn(dataset_id=ds.id, column_name="Teacher_ID", column_text="Teacher_ID",
                            column_type=ColumnType.NOMINAL, sequence_order=1, display_order=1)
    score = DatasetColumn(dataset_id=ds.id, column_name="Score", column_text="Score",
                          column_type=ColumnType.NUMERIC, sequence_order=2, display_order=2)
    db.add_all([school, teacher, score])
    db.flush()
    row = DatasetRow(dataset_id=ds.id, row_identifier="R001")
    db.add(row)
    db.flush()
    db.add_all([
        DatasetValue(row_id=row.id, column_id=school.id, value_text="Lincoln"),
        DatasetValue(row_id=row.id, column_id=teacher.id, value_text="T01"),
        DatasetValue(row_id=row.id, column_id=score.id, value_text="7", value_numeric=7.0),
    ])
    linking = AnalysisDomain(project_id=project.id, name="Linking variables", sequence_order=1)
    outcome = AnalysisDomain(project_id=project.id, name="Outcome", sequence_order=2)
    db.add_all([linking, outcome])
    db.flush()
    db.add_all([
        AnalysisDomainMember(domain_id=linking.id, member_type="column", member_id=school.id, sequence_order=0),
        AnalysisDomainMember(domain_id=linking.id, member_type="column", member_id=teacher.id, sequence_order=1),
        AnalysisDomainMember(domain_id=outcome.id, member_type="column", member_id=score.id, sequence_order=0),
    ])
    db.flush()
    assert _scale_scores(db, project.id) == {}, "the source carries no metric — the backfill's premise"

    buf = export_project(db, project.id, Path("/nonexistent"))
    tmp = tempfile.NamedTemporaryFile(suffix=".mmproject", delete=False)
    try:
        tmp.write(buf.getvalue())
        tmp.close()
        new_pid, _ = import_project(db, Path(tmp.name), Path(tempfile.mkdtemp()), user_id=1)
        db.flush()
    finally:
        os.unlink(tmp.name)

    scores = _scale_scores(db, new_pid)
    assert "Linking variables" not in scores, (
        "a group of non-numeric columns has no scale score — the crosswalk door refuses one (#350)")
    # Positive control: the backfill still runs for a group it can score.
    assert "Outcome" in scores
    assert scores["Outcome"].origin_context == "crosswalk_auto"
