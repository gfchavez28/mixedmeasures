"""The weekly clean-up of the measures quick compute makes for itself (`origin="auto"`).

A chart asks for its numbers and quick compute stores them, one `MetricDefinition` per variable, grouping
and set of exclusions ever looked at. One that nobody has read for a week is EMPTIED: its stored results
(`ComputedResult`, `RowScore`) go, and the next chart that asks computes them again.

🔴 **The row itself STAYS, because its id is remembered outside this table (#2071, #2081).** A saved chart's
*Custom* order lists these ids, and a Canvas chart's figure baseline is keyed by them. 1.9.0 and earlier
deleted the row: after a week away the order was lost, or fell on other variables (SQLite hands a freed id to
the next row), and 18 of 24 charts on a Canvas said their figures had changed when nothing had. No foreign key
says who holds an id, so do not delete these rows on the grounds that nothing points at them.

An emptied row is not a measure anyone has, so what lists or recomputes a project's measures leaves it out
through `emptied_metric_ids`: the measures list, *Recompute*, and the two crosswalk recomputes. It is marked
stale, which is true and keeps it out of every count of newly outdated results (they count what was current).
"""

import logging
from datetime import datetime, timedelta, timezone

from sqlalchemy import or_
from sqlalchemy.orm import Session

from ..models.metric import ComputedResult, MetricDefinition
from ..models.row_score import RowScore
from ..models.statistical_test import StatisticalTest
from .scale_scores import is_scale_score

logger = logging.getLogger(__name__)

_RETENTION_DAYS = 7

# Throttle: track last cleanup time per project to avoid running on every request
_last_cleanup: dict[int, datetime] = {}
_CLEANUP_INTERVAL = timedelta(minutes=5)


def _unread_for_a_week(db: Session, project_id: int):
    """The project's quick-compute measures nobody has read within the retention period."""
    # SQLite stores naive datetimes, so strip tzinfo for DB comparison
    cutoff = datetime.now(timezone.utc).replace(tzinfo=None) - timedelta(days=_RETENTION_DAYS)
    return db.query(MetricDefinition).filter(
        MetricDefinition.project_id == project_id,
        MetricDefinition.origin == "auto",
        or_(MetricDefinition.last_accessed_at.is_(None), MetricDefinition.last_accessed_at < cutoff),
    )


def emptied_metric_ids(db: Session, project_id: int) -> set[int]:
    """The measures the clean-up emptied and no chart has asked for since."""
    rows = _unread_for_a_week(db, project_id).filter(~MetricDefinition.results.any()).all()
    # A group's scale score is never emptied, so one with no results is waiting to be computed.
    return {m.id for m in rows if not is_scale_score(m)}


def cleanup_auto_metrics(db: Session, project_id: int) -> int:
    """Empty the quick-compute measures nobody has read for a week; returns how many.

    Left whole: one a saved test targets, and a variable group's scale score. That score is read as the
    group's own (the Data view, correlations, the exports), where an emptied one would read as never computed.

    Throttled to run at most once per 5 minutes per project (0 when skipped).
    """
    # Throttle is safe under single-process asyncio. Timestamp is set before
    # cleanup queries, so worst case of concurrent access is idempotent
    # duplicate cleanup. Add a threading.Lock if multi-worker deployment.
    now = datetime.now(timezone.utc)
    last = _last_cleanup.get(project_id)
    if last and (now - last) < _CLEANUP_INTERVAL:
        return 0
    _last_cleanup[project_id] = now

    tested = db.query(StatisticalTest.target_id).filter(
        StatisticalTest.target_type == "metric_definition",
        StatisticalTest.project_id == project_id,
    )
    unread = _unread_for_a_week(db, project_id).filter(
        MetricDefinition.id.not_in(tested),
        or_(MetricDefinition.results.any(), MetricDefinition.row_scores.any()),
    ).all()

    emptied = 0
    for metric in unread:
        if is_scale_score(metric):
            continue
        # A measure holds a score per record, so never "fetch": it would read 75,000 ids to delete them.
        for stored in (ComputedResult, RowScore):
            db.query(stored).filter(stored.metric_definition_id == metric.id).delete(synchronize_session=False)
        metric.stale = True
        db.flush()
        db.expire(metric)
        emptied += 1

    if emptied:
        logger.info("Emptied %d unread auto-created metrics for project %d", emptied, project_id)

    return emptied
