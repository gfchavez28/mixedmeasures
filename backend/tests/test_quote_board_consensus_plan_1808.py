"""#1808 — under the Consensus layer the Quote Board's chips are read by their TARGET, never by
the install-wide consensus index.

`GET …/excerpts/starred?layer_scope=consensus` loads each quote's codes with
`selectinload(Segment|DatasetValue.code_applications.and_(in_layer))`. With `in_layer` spelled
`origin = 'consensus'`, the predicate matched the WHERE of the partial index
`ix_code_applications_consensus`, and SQLite (no statistics here) planned the chunk FROM it —
every consensus row on the install, once per 500 quotes: 38–40 ms a chunk on a migrated
`scale_review` copy (169,337 consensus rows) against 1 ms by the target's own index (the
2026-11-26b `/codebase-audit`, R2). `coding_layers.layer_scope_filter_for_targets` names the same
rows as an expression no index on `origin` can serve.

What this file holds, by asking SQLite for its own plan of every statement the route runs over
`code_applications` (EXPLAIN QUERY PLAN, captured as the route executes them):
  1. under Consensus no read uses `ix_code_applications_consensus` — the chips' two loaders and
     the code filter's correlated EXISTS alike. ⚠️ Only the LOADERS were the trap (mutation-
     measured: the old spelling fails the board case and passes the code-filter one, whose
     EXISTS seeks `(segment_id, code_id)` / `(dataset_value_id, code_id)` either way) — the
     EXISTS case is kept as the population for the clause they share, not as a defect's guard;
  2. each chips loader seeks its targets by their own index (a positive form, so a plan that
     fell back to a full SCAN would fail too);
  3. the human and machine layers keep their plans (they never matched the index's WHERE).
The chips' CONTENT under each layer is `test_quote_board_layer_1758.py`'s, which this fixture
comes from.
"""
import pytest
from sqlalchemy import event
from sqlalchemy.engine import Engine

from app.services.coding_layers import (
    LAYER_CONSENSUS, layer_scope_filter, layer_scope_filter_for_targets,
)
from tests.test_quote_board_layer_1758 import PID, SHARED, http  # noqa: F401  (fixture reuse)

CONSENSUS_INDEX = "ix_code_applications_consensus"


@pytest.fixture
def plans():
    """Every executed statement that reads `code_applications`, with SQLite's plan for it."""
    captured: list[tuple[str, list[str]]] = []

    def _listen(conn, cursor, statement, parameters, context, executemany):
        s = statement.lower()
        if "code_applications" not in s or not s.lstrip().startswith("select"):
            return
        raw = conn.connection.dbapi_connection
        rows = raw.execute("EXPLAIN QUERY PLAN " + statement, parameters).fetchall()
        captured.append((statement, [r[-1] for r in rows]))

    event.listen(Engine, "before_cursor_execute", _listen)
    try:
        yield captured
    finally:
        event.remove(Engine, "before_cursor_execute", _listen)


def _board(http, query: str):
    r = http.get(f"/api/projects/{PID}/excerpts/starred?source=all{query}")
    assert r.status_code == 200, r.text
    return r.json()["excerpts"]


def _chips_loaders(plans):
    """The two selectinload reads: `code_applications.<target> IN (…)` with the layer."""
    return [(s, p) for s, p in plans
            if ("code_applications.segment_id in" in s.lower()
                or "code_applications.dataset_value_id in" in s.lower())]


@pytest.mark.parametrize("query", ["", "&code_ids=%d" % SHARED], ids=["board", "code-filter"])
def test_no_consensus_read_is_planned_from_the_install_wide_index(http, plans, query):
    quotes = _board(http, "&layer_scope=consensus" + query)
    assert quotes, "precondition: the board lists quotes"
    assert any(e["applied_code_details"] for e in quotes), "precondition: a consensus chip shows"
    used = [(s[:120], p) for s, p in plans if any(CONSENSUS_INDEX in line for line in p)]
    assert not used, used
    # Population: the reads this asks about were captured. Unfiltered, both chips loaders (two
    # quoted turns and one answer); with the code filter only T1 holds a consensus "Shared", so
    # one loader — and the correlated EXISTS in BOTH quote reads, the turns' and the answers'.
    loaders = _chips_loaders(plans)
    if query:
        assert len(loaders) == 1, [s[:120] for s, _ in plans]
        assert sum("exists (select" in s.lower() for s, _ in plans) == 2, [s[-200:] for s, _ in plans]
    else:
        assert len(loaders) == 2, [s[:120] for s, _ in plans]


@pytest.mark.parametrize("layer", ["consensus", "human", "machine"])
def test_each_chips_loader_seeks_its_targets_by_their_own_index(http, plans, layer):
    _board(http, f"&layer_scope={layer}")
    loaders = _chips_loaders(plans)
    assert len(loaders) == 2, [s[:120] for s, _ in plans]
    for statement, plan in loaders:
        target = "segment_id" if "segment_id in" in statement.lower() else "dataset_value_id"
        assert any(line.startswith("SEARCH code_applications") and f"({target}=?)" in line
                   for line in plan), (layer, statement[:160], plan)


def test_the_two_spellings_name_the_same_rows():
    """The consensus arm changes its SPELLING only; the other two arms are the same clause."""
    from sqlalchemy.dialects import sqlite

    def sql(clause):
        return str(clause.compile(dialect=sqlite.dialect(), compile_kwargs={"literal_binds": True}))

    consensus = sql(layer_scope_filter_for_targets(LAYER_CONSENSUS))
    assert "||" in consensus and "'consensus'" in consensus, consensus
    for layer in (None, "human", "machine"):
        assert sql(layer_scope_filter_for_targets(layer)) == sql(layer_scope_filter(layer))
