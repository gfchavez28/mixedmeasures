"""The weekly clean-up EMPTIES a measure quick compute made; the row, and so its id, stays (#2071, #2081).

It deleted the row until 1.9.0. A saved chart's *Custom* order and a Canvas chart's figure baseline remember
that id, so a week away lost the order (or handed it to other variables) and made unchanged charts say their
figures had changed. The other half: a row kept for its id is not a measure anyone has, so nothing may list,
recompute or count it.
"""
import asyncio
import json
from datetime import datetime, timedelta, timezone

import pytest

from app.models.dataset import DatasetColumn, DatasetValue
from app.models.equivalence_group import EquivalenceGroup
from app.models.materials import Material, MaterialCollection
from app.models.metric import ComputedResult, MetricDefinition
from app.models.row_score import RowScore
from app.models.statistical_test import StatisticalTest
from app.models.user import User
from app.services.metric_cleanup import (
    _RETENTION_DAYS, _last_cleanup, cleanup_auto_metrics, emptied_metric_ids,
)
from tests.conftest import mock_request
from tests.test_scale_score_identity import A, B, D, LOCAL, LONELY, PID, ROLE, _world

AGGREGATE = {"child_metric_type": "mean", "child_config": {}, "aggregation": "mean"}
#: What a mean over the four records stores: its one result, and a score per record.
WHOLE = (1, 4)


@pytest.fixture(autouse=True)
def reset_throttle():
    """Clear the module-level throttle dict between tests."""
    _last_cleanup.clear()
    yield
    _last_cleanup.clear()


@pytest.fixture
def db(db_session):
    _world(db_session, scale_scores=False, lookalike=False)
    return db_session


def _ask(db, sources, metric_type="mean", **more):
    """What opening a chart does: the page's own request."""
    from app.routers.metrics import quick_compute
    from app.schemas.metric import QuickComputeRequest, QuickComputeSource

    kind = "dataset_domain" if metric_type == "domain_aggregate" else "dataset_column"
    return asyncio.run(quick_compute(PID, QuickComputeRequest(
        sources=[QuickComputeSource(source_type=kind, source_id=s) for s in sources],
        metric_type=metric_type, config=AGGREGATE if kind == "dataset_domain" else {}, **more,
    ), user=db.get(User, 1), db=db)).metrics


def _ids(db, columns):
    return {m.input_source_id: m.id for m in _ask(db, columns)}


def _days_pass(db, days=_RETENTION_DAYS + 1):
    read = datetime.now(timezone.utc).replace(tzinfo=None) - timedelta(days=days)
    db.query(MetricDefinition).update({"last_accessed_at": read})
    db.commit()
    _last_cleanup.clear()


def _stored(db, metric_id):
    """How many results and how many records' scores a measure holds."""
    return tuple(db.query(t).filter(t.metric_definition_id == metric_id).count() for t in (ComputedResult, RowScore))


def _listed(db):
    from app.routers.metrics import list_metrics
    return {m.id for m in asyncio.run(list_metrics(PID, user=db.get(User, 1), db=db)).metrics}


class TestWhatIsEmptied:
    def test_an_unread_measure_loses_its_results_and_keeps_its_row(self, db):
        [m] = _ask(db, [A])
        assert _stored(db, m.id) == WHOLE
        _days_pass(db)

        assert cleanup_auto_metrics(db, PID) == 1
        assert _stored(db, m.id) == (0, 0)
        assert db.get(MetricDefinition, m.id).stale is True
        assert emptied_metric_ids(db, PID) == {m.id}

    def test_a_groups_aggregate_with_an_answer_left_out_is_one(self, db):
        """A chart's own measure, not the group's scale score."""
        [m] = _ask(db, [LOCAL], "domain_aggregate", exclude_values=["4"])
        assert _stored(db, m.id) == WHOLE
        _days_pass(db)
        assert cleanup_auto_metrics(db, PID) == 1
        assert _stored(db, m.id) == (0, 0)

    def test_one_with_no_reading_date_counts_as_unread(self, db):
        [m] = _ask(db, [A])
        _days_pass(db)
        db.query(MetricDefinition).update({"last_accessed_at": None})
        assert cleanup_auto_metrics(db, PID) == 1
        assert emptied_metric_ids(db, PID) == {m.id}

    def test_it_empties_each_once(self, db):
        _ask(db, [A, B, D])
        _days_pass(db)
        assert cleanup_auto_metrics(db, PID) == 3
        _last_cleanup.clear()
        assert cleanup_auto_metrics(db, PID) == 0

    def test_not_one_read_this_week(self, db):
        [m] = _ask(db, [A])
        _days_pass(db, days=_RETENTION_DAYS - 1)
        assert cleanup_auto_metrics(db, PID) == 0
        assert _stored(db, m.id) == WHOLE and emptied_metric_ids(db, PID) == set()

    def test_not_one_the_researcher_made(self, db):
        [m] = _ask(db, [A])
        db.query(MetricDefinition).update({"origin": "human"})
        _days_pass(db)
        assert cleanup_auto_metrics(db, PID) == 0
        assert _stored(db, m.id) == WHOLE and emptied_metric_ids(db, PID) == set()

    def test_not_one_a_saved_test_targets(self, db):
        kept, other = _ask(db, [A, B])
        db.add(StatisticalTest(project_id=PID, test_type="independent_t_test", config="{}",
                               target_type="metric_definition", target_id=kept.id, stale=False))
        _days_pass(db)
        assert cleanup_auto_metrics(db, PID) == 1
        assert _stored(db, kept.id) == WHOLE and _stored(db, other.id) == (0, 0)
        # Unread just as long, and still a measure: the test window lists it by name.
        assert emptied_metric_ids(db, PID) == {other.id} and _listed(db) == {kept.id}

    def test_a_test_on_a_variable_group_protects_no_measure(self, db):
        """`target_id` is a group's id there, and it can be a measure's number too."""
        [m] = _ask(db, [A])
        db.add(StatisticalTest(project_id=PID, test_type="cronbachs_alpha", config="{}",
                               target_type="analysis_domain", target_id=m.id, stale=False))
        _days_pass(db)
        assert cleanup_auto_metrics(db, PID) == 1

    def test_not_a_groups_scale_score(self, db):
        """Read as the group's own score by the Data view, correlations and the exports."""
        [score] = _ask(db, [LOCAL], "domain_aggregate")
        _days_pass(db)
        assert cleanup_auto_metrics(db, PID) == 0
        assert _stored(db, score.id) == WHOLE
        # Even with its results gone (a withdrawal takes them) it is a score waiting, not an emptied measure.
        db.query(ComputedResult).delete()
        assert emptied_metric_ids(db, PID) == set() and score.id in _listed(db)

    def test_not_another_projects(self, db):
        [m] = _ask(db, [A])
        _days_pass(db)
        assert cleanup_auto_metrics(db, PID + 1) == 0
        assert _stored(db, m.id) == WHOLE and emptied_metric_ids(db, PID + 1) == set()

    def test_at_most_once_in_five_minutes(self, db):
        _ask(db, [A])
        _days_pass(db)
        _last_cleanup[PID] = datetime.now(timezone.utc)
        assert cleanup_auto_metrics(db, PID) == 0


class TestTheIdOutlivesTheWeek:
    @pytest.mark.parametrize("first", [[A], [D], [ROLE]])
    def test_whichever_chart_is_opened_first(self, db, first):
        """Deleted, the measures came back numbered in the order the charts were next opened."""
        before = _ids(db, [A, B, D])
        _days_pass(db)
        _ids(db, first)
        assert _ids(db, [A, B, D]) == before

    def test_and_the_numbers_are_todays(self, db):
        [before] = _ask(db, [A])
        _days_pass(db)
        cleanup_auto_metrics(db, PID)
        db.query(DatasetValue).filter_by(row_id=1, column_id=A).update({"value_text": "9", "value_numeric": 9.0})
        db.commit()

        [after] = _ask(db, [A])
        assert (before.id, before.results[0].result_data["mean"]) == (after.id, 2.5)
        assert after.results[0].result_data["mean"] == 4.5
        assert after.stale is False and emptied_metric_ids(db, PID) == set()


class TestAnEmptiedMeasureIsNobodys:
    """Kept for its id alone: nothing offers it, spends work on it or counts it."""

    @pytest.fixture
    def emptied(self, db):
        """A group's aggregate with "4" left out, unread for a week; the group's own score beside it."""
        from app.models.analysis_domain import AnalysisDomain
        from app.services.metrics import create_scale_score_metric

        score, _ = create_scale_score_metric(db, db.get(AnalysisDomain, LOCAL))
        [m] = _ask(db, [LOCAL], "domain_aggregate", exclude_values=["4"])
        _days_pass(db)
        assert cleanup_auto_metrics(db, PID) == 1
        db.commit()
        return m.id, score.id

    def test_the_measures_list_leaves_it_out_until_a_chart_asks_again(self, db, emptied):
        gone, score = emptied
        assert _listed(db) == {score}
        _ask(db, [LOCAL], "domain_aggregate", exclude_values=["4"])
        assert _listed(db) == {gone, score}

    def test_a_measure_with_no_results_yet_is_still_listed(self, db):
        """One that could not be computed, or is withheld from a blind coder, was asked for this week."""
        [m] = _ask(db, [A])
        db.query(ComputedResult).delete()
        db.commit()
        assert _listed(db) == {m.id}

    @pytest.mark.parametrize("stale_only", [True, False])
    def test_recompute_passes_it_by(self, db, emptied, stale_only):
        from app.services.metrics import compute_all_for_project

        gone, score = emptied
        db.query(MetricDefinition).filter_by(id=score).update({"stale": True})
        assert compute_all_for_project(db, PID, stale_only=stale_only) == {"computed": 1, "errors": []}
        assert _stored(db, gone) == (0, 0)

    def test_so_does_moving_a_variable_between_groups(self, db, emptied):
        from app.routers.crosswalk import move_members
        from app.schemas.crosswalk import MoveMembersRequest

        gone, score = emptied
        done = asyncio.run(move_members(request=mock_request(), project_id=PID, data=MoveMembersRequest(
            column_ids=[D], source_domain_id=LONELY, target_domain_id=LOCAL, target_mode="strip",
        ), user=db.get(User, 1), db=db))
        assert done.recomputed_metric_ids == [score]
        assert _stored(db, gone) == (0, 0)

    def test_and_swapping_two_variables(self, db, emptied):
        from app.routers.equivalence import swap_columns
        from app.schemas.equivalence import ColumnSwap, EquivalenceGroupSwapRequest

        gone, score = emptied
        for n, column in enumerate((A, D), start=1):
            db.add(EquivalenceGroup(id=n, project_id=PID, label=f"G{n}"))
            db.flush()
            db.get(DatasetColumn, column).equivalence_group_id = n
        db.commit()
        done = asyncio.run(swap_columns(request=mock_request(), project_id=PID, data=EquivalenceGroupSwapRequest(
            swaps=[ColumnSwap(column_id_a=A, column_id_b=D)],
        ), user=db.get(User, 1), db=db))
        assert done.recomputed_metric_ids == [score]
        assert _stored(db, gone) == (0, 0)

    def test_a_change_to_the_data_does_not_count_it(self, db, emptied):
        """The count is told to the researcher: results that were current and no longer are."""
        from app.services.staleness import mark_metrics_stale

        assert mark_metrics_stale(db, PID, column_ids=[A]) == 1  # the group's score alone


def test_a_copy_of_the_project_keeps_the_saved_order(db, tmp_path):
    """The order names measures by id, and the import can only carry an id whose row is in the file."""
    from app.services import project_portability as pp

    ids = _ids(db, [A, B, D])
    shelf = MaterialCollection(project_id=PID, name="Shelf")
    db.add(shelf)
    db.flush()
    db.add(Material(collection_id=shelf.id, material_type="horizontal_bar", source_tab="descriptives", auto_name="Means",
                    config=json.dumps({"column_ids": [A, B, D], "metric_type": "mean", "sort": "custom",
                                       "custom_order": [ids[D], ids[A], ids[B]]})))
    _days_pass(db)
    read = _ask(db, [ROLE], "frequency_distribution")
    assert emptied_metric_ids(db, PID) == set(ids.values()) and read

    out = tmp_path / "p.mmproject"
    out.write_bytes(pp.export_project(db, PID, tmp_path / "docs", include_media=False).getvalue())
    report: dict = {}
    copy, _ = pp.import_project(db, out, tmp_path / "copied", user_id=1, import_report=report)
    db.flush()

    config = json.loads(db.query(Material).join(MaterialCollection).filter(MaterialCollection.project_id == copy).one().config)
    named = [db.get(DatasetColumn, db.get(MetricDefinition, i).input_source_id).column_code for i in config["custom_order"]]
    assert named == ["D", "A", "B"]
    # "1 result is out of date", never four: three had none to be out of date.
    assert report["metrics_marked_stale"] == 1
