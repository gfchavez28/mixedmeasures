"""#1799: the missing-value rules 1.7.0 wrote onto the participant table's score
columns are cleared — at startup, after a restore, and when a project file carries
them in.

1.7.0's bulk missing-values door did not ask the managed-column gate (#1745), so a
sentinel such as `1` landed on a score column. Nothing removed it: a refresh
rewrites cells, never rules; the single door refuses even a clear; and every read
still applied it, so the app's mean left out each participant scoring 1 while the R
CSV kept them. The state is made here exactly as that door made it — through
`apply_missing_declaration` — on a column holding the scores 1, 1, 4.
"""
import json

from sqlalchemy import event
from sqlalchemy.orm import Session

from app.models.code import Code
from app.models.dataset import ColumnType, Dataset, DatasetColumn, DatasetRow, DatasetValue
from app.models.metric import MetricDefinition
from app.models.participant import Participant
from app.models.project import Project
from app.services.metrics import compute_metric
from app.services.missing_declaration import apply_missing_declaration
from app.services.participant_dataset import (
    ACTION_MISSING_VALUES,
    MANAGED_COLUMN_SOURCE,
    create_participant_dataset,
    managed_column_refusal,
)

RULE = [{"kind": "discrete", "value": "1"}]


def _session_factory(db):
    return lambda: Session(bind=db.get_bind())


def _score_column(db, pid, scores=(("1", 1.0), ("1", 1.0), ("4", 4.0))):
    db.add(Project(id=pid, name=f"p{pid}", user_id=1))
    db.flush()
    for i in range(len(scores)):
        db.add(Participant(project_id=pid, identifier=f"E-{pid}-{i}"))
    db.flush()
    ds = create_participant_dataset(db, pid)
    # A real rated code: an import does not bring in a score column whose code
    # did not travel (#922).
    code = Code(project_id=pid, numeric_id=10, name="Fidelity",
                magnitude_min=1.0, magnitude_max=5.0, magnitude_step=1.0)
    db.add(code)
    db.flush()
    col = DatasetColumn(
        dataset_id=ds.id, column_text="Fidelity (score)", column_type=ColumnType.NUMERIC,
        sequence_order=2, display_order=2, source=MANAGED_COLUMN_SOURCE,
        managed_spec=json.dumps({"kind": "magnitude_score", "code_id": code.id}),
    )
    db.add(col)
    db.flush()
    rows = (db.query(DatasetRow).filter(DatasetRow.dataset_id == ds.id)
            .order_by(DatasetRow.id).all())
    for r, (t, n) in zip(rows, scores):
        db.add(DatasetValue(row_id=r.id, column_id=col.id, value_text=t, value_numeric=n))
    db.flush()
    return ds, col


def _mean(db, col_id, pid):
    m = MetricDefinition(project_id=pid, name="mean", metric_type="mean",
                         input_source_type="dataset_column", input_source_id=col_id,
                         config="{}")
    db.add(m)
    db.flush()
    (result,) = compute_metric(db, m)
    return m, json.loads(result.result_data)["mean"], result.valid_n


def _as_1_7_0_wrote_it(db, col):
    apply_missing_declaration(db, col, RULE)
    db.flush()


def _cells(db, col_id):
    return sorted((v.value_text, v.value_numeric)
                  for v in db.query(DatasetValue).filter_by(column_id=col_id))


def test_startup_clears_the_rule_and_the_scores_count_again(db_session):
    """Entered at `run_data_repairs`, the ONE list startup and a restore call."""
    from app.services.data_repairs import run_data_repairs

    db = db_session
    ds, col = _score_column(db, 17991)
    _as_1_7_0_wrote_it(db, col)
    metric, mean, n = _mean(db, col.id, 17991)
    assert (mean, n) == (4.0, 1), "precondition: the rule leaves the two 1s out"
    db.commit()

    run_data_repairs(_session_factory(db))

    db.expire_all()
    assert db.get(DatasetColumn, col.id).missing_values is None
    # The un-declare gives back the number the rule had taken.
    assert _cells(db, col.id) == [("1", 1.0), ("1", 1.0), ("4", 4.0)]
    metric = db.get(MetricDefinition, metric.id)
    assert metric.stale is True, "a saved mean must not keep reading 4.0 as current"
    (result,) = compute_metric(db, metric)
    assert (json.loads(result.result_data)["mean"], result.valid_n) == (2.0, 3)


def test_it_leaves_an_ordinary_columns_rule_alone(db_session):
    """Two-sided: only the tool's own columns lose their rules. A researcher's
    declaration on their own variable is theirs."""
    from app.services.data_repairs import repair_tool_column_rules

    db = db_session
    ds, col = _score_column(db, 17992)
    _as_1_7_0_wrote_it(db, col)
    mine = DatasetColumn(
        dataset_id=ds.id, column_text="Mine", column_type=ColumnType.NUMERIC,
        sequence_order=3, display_order=3, source="manual",
    )
    db.add(mine)
    db.flush()
    apply_missing_declaration(db, mine, [{"kind": "discrete", "value": "99"}])
    db.commit()

    repair_tool_column_rules(_session_factory(db))

    db.expire_all()
    assert db.get(DatasetColumn, col.id).missing_values is None
    assert json.loads(db.get(DatasetColumn, mine.id).missing_values) == [
        {"kind": "discrete", "value": "99"}]


def test_a_settled_install_pays_exactly_one_query(db_session):
    from app.services.data_repairs import repair_tool_column_rules

    db = db_session
    _score_column(db, 17993)  # a score column with no rule
    db.commit()

    statements: list[str] = []
    engine = db.get_bind()

    def spy(conn, cursor, statement, *args):
        statements.append(statement.lstrip().split(None, 1)[0].upper())

    event.listen(engine, "before_cursor_execute", spy)
    try:
        repair_tool_column_rules(_session_factory(db))
    finally:
        event.remove(engine, "before_cursor_execute", spy)
    assert statements == ["SELECT"], statements


def test_a_file_from_1_7_0_does_not_bring_the_rule_back(db_session, tmp_path):
    """Entered at `import_project`: the archive carries the rule, and
    `_build_entity` copies `missing_values` verbatim."""
    from app.services.project_portability import export_project, import_project

    db = db_session
    ds, col = _score_column(db, 17994)
    _as_1_7_0_wrote_it(db, col)
    db.commit()

    docs = tmp_path / "docs"
    docs.mkdir()
    archive = tmp_path / "old.mmproject"
    archive.write_bytes(export_project(db, 17994, docs).getvalue())
    # Precondition: the file really does carry the rule.
    import zipfile
    with zipfile.ZipFile(archive) as zf:
        cols = json.loads(zf.read("project.json"))["dataset_columns"]
    assert any(c.get("source") == MANAGED_COLUMN_SOURCE and c.get("missing_values")
               for c in cols)

    new_pid, _ = import_project(db, archive, tmp_path / "idocs", media_dir=None,
                                user_id=1, import_mode="new")
    db.flush()
    new_col = (
        db.query(DatasetColumn).join(Dataset)
        .filter(Dataset.project_id == new_pid,
                DatasetColumn.column_text == "Fidelity (score)")
        .one()
    )
    assert new_col.missing_values is None
    assert _cells(db, new_col.id) == [("1", 1.0), ("1", 1.0), ("4", 4.0)]


def test_the_refusal_no_longer_promises_a_refresh_clears_it():
    """The single door's sentence said the next refresh would overwrite a rule
    declared here; a refresh never touches rules."""
    col = DatasetColumn(source=MANAGED_COLUMN_SOURCE)
    sentence = managed_column_refusal(col, ACTION_MISSING_VALUES)
    assert "refresh" not in sentence and "overwrite" not in sentence
