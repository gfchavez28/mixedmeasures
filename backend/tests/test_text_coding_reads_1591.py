"""A Text Coding READ writes nothing, so a first visit cannot lock itself out — #1726 (filed as #1591 b).

## What broke

`routers/text_coding.py::_get_config` CREATES the project's `TextCodingConfig` row
when none exists, and every read in the router called it. A plain-`def` read
flushed that INSERT — taking SQLite's write lock — and then ran its whole query
without committing, so it held the lock until the request ended. A first visit
fires several of these reads at once (`config`, `text-columns`,
`coding-progress`, …); the others waited up to the 5 s busy timeout and then
raised. Measured on a scratch engine with no other writer
(the internal design notes, 30 fresh copies of
the Ferncrest example): **11–12 of 30 first visits got a 500**, both as
"database is locked" and as `UNIQUE constraint failed:
text_coding_configs.project_id` when two inserts raced. The page retried and
recovered silently, so the user saw a stall of up to ~5 s.

## The rule this file holds

Reads take `_read_config` (the stored row, or an UNSAVED one carrying the
column defaults) or `treat_as_empty_for_project`; only `update_config` creates
the row. Four checks, each failing on the old code:

1. `TestNoReadCreatesTheRow` — the reads leave no row behind.
2. `TestReadsAnswerWhileTheWriteLockIsHeld` — the property itself: with another
   connection holding the write lock, every read still answers. On the old code
   each one waits out the busy timeout and raises "database is locked". It runs
   on a FILE-backed WAL engine (production's journal mode), because the suite's
   in-memory engine has one connection and nothing could hold a lock against it.
3. `TestTheAbsentRowReadsAsTheDefaults` — a project with no row answers exactly
   what a newly created row stores. A bare `TextCodingConfig(project_id=…)`
   would read `hide_empty` as False: a column `default=` applies only at INSERT.
4. `TestEveryGetHandlerIsReadOnly` — a structural scan: no `@router.get`
   handler in the router calls `_get_config`. It has a population floor and a
   predicate falsifier (`update_config` must still be seen calling it), so it
   cannot pass by finding nothing.
"""
import ast
import asyncio
import sqlite3
from pathlib import Path

import pytest
from sqlalchemy import create_engine, event
from sqlalchemy.exc import OperationalError
from sqlalchemy.orm import sessionmaker

from app.database import Base
from app.models.dataset import (
    ColumnType, Dataset, DatasetColumn, DatasetRow, DatasetValue,
)
from app.models.project import Project
from app.models.text_coding_config import TextCodingConfig
from app.models.user import User
from app.routers.text_coding import (
    TEXT_PAGE_SIZE,
    coding_progress,
    export_coded_texts,
    get_config_endpoint,
    list_records,
    list_texts,
    text_columns,
    update_config,
)
from app.schemas.text_coding import TextCodingConfigUpdate

PROJECT = 15910
DATASET = 15911
COLUMN = 15912

ROUTER_FILE = Path(__file__).resolve().parents[1] / "app" / "routers" / "text_coding.py"


def _seed(db):
    """One project, one open-text column, three answers (one a non-response)."""
    if db.get(User, 1) is None:
        db.add(User(id=1, username="testuser", password_hash="x", is_admin=True))
    db.add(Project(id=PROJECT, name="#1591", user_id=1))
    db.add(Dataset(id=DATASET, project_id=PROJECT, name="Survey"))
    db.add(DatasetColumn(
        id=COLUMN, dataset_id=DATASET, column_code="q1", column_text="Why?",
        column_type=ColumnType.OPEN_TEXT, sequence_order=0, display_order=0,
    ))
    for i, text in enumerate(["Because of the bus", "N/A", "Too far to walk"]):
        row_id = DATASET * 10 + i
        db.add(DatasetRow(id=row_id, dataset_id=DATASET, row_identifier=f"R{i:03d}"))
        db.add(DatasetValue(row_id=row_id, column_id=COLUMN, value_text=text))
    db.flush()


def _reads(db):
    """Every Text Coding read a first visit can fire, by name → a zero-argument call.

    Arguments are passed explicitly: a direct call would otherwise receive a
    `Query(...)` default as the sentinel OBJECT, not its value.
    """
    user = db.get(User, 1)
    return {
        "texts": lambda: list_texts(
            project_id=PROJECT, column_ids=str(COLUMN), dataset_ids=None,
            hide_empty=True, record_id=None, search=None, sort_by="column_asc",
            random_seed=None, quoted_only=False, limit=TEXT_PAGE_SIZE, offset=0,
            user=user, db=db,
        ),
        "records": lambda: list_records(
            project_id=PROJECT, column_ids=str(COLUMN), dataset_ids=None,
            hide_empty=True, user=user, db=db,
        ),
        "text-columns": lambda: asyncio.run(
            text_columns(project_id=PROJECT, user=user, db=db)
        ),
        "config": lambda: asyncio.run(
            get_config_endpoint(project_id=PROJECT, user=user, db=db)
        ),
        "coding-progress": lambda: coding_progress(
            project_id=PROJECT, column_ids=None, user=user, db=db, coder_id=None,
        ),
        "export": lambda: export_coded_texts(
            project_id=PROJECT, coded_only=False, column_ids=None, coder_ids=None,
            user=user, db=db,
        ),
    }


READS = ("texts", "records", "text-columns", "config", "coding-progress", "export")


def _config_rows(db) -> int:
    return db.query(TextCodingConfig).filter(TextCodingConfig.project_id == PROJECT).count()


class TestNoReadCreatesTheRow:
    def test_each_read_leaves_no_config_row(self, db_session):
        _seed(db_session)
        created = []
        for name, read in _reads(db_session).items():
            read()
            if _config_rows(db_session) or db_session.new:
                created.append(name)
        assert created == [], (
            f"these Text Coding reads created the config row: {created}. A read must "
            "use _read_config / treat_as_empty_for_project; only update_config "
            "creates it (#1726)."
        )


@pytest.fixture
def file_engine(tmp_path):
    """A file-backed engine with production's WAL journal and a SHORT busy timeout.

    The short timeout keeps the old code's failure to half a second per read
    instead of production's 5 s; the property under test does not depend on it.
    """
    path = tmp_path / "reads_1591.db"
    engine = create_engine(f"sqlite:///{path}", connect_args={"timeout": 0.5})

    @event.listens_for(engine, "connect")
    def _pragmas(dbapi_conn, _):
        dbapi_conn.execute("PRAGMA foreign_keys=ON")
        dbapi_conn.execute("PRAGMA journal_mode=WAL")

    Base.metadata.create_all(engine)
    Session = sessionmaker(bind=engine, autoflush=False)
    with Session() as seed:
        _seed(seed)
        seed.commit()
    yield path, Session
    engine.dispose()


class TestReadsAnswerWhileTheWriteLockIsHeld:
    def test_every_read_answers_while_another_connection_holds_the_write_lock(self, file_engine):
        path, Session = file_engine
        holder = sqlite3.connect(path, isolation_level=None)
        holder.execute("BEGIN IMMEDIATE")  # another writer, mid-transaction
        try:
            failed = {}
            for name in READS:
                with Session() as db:
                    try:
                        _reads(db)[name]()
                    except OperationalError as exc:
                        failed[name] = str(exc.orig)
        finally:
            holder.execute("ROLLBACK")
            holder.close()
        assert failed == {}, (
            f"these reads needed the write lock: {failed}. A first visit fires them "
            "together, so one waits on another's INSERT until the busy timeout (#1726)."
        )

    def test_the_lock_is_really_held(self, file_engine):
        """Falsifier: the held lock must block a WRITE, or the test above proves nothing."""
        path, Session = file_engine
        holder = sqlite3.connect(path, isolation_level=None)
        holder.execute("BEGIN IMMEDIATE")
        try:
            with Session() as db:
                db.add(TextCodingConfig(project_id=PROJECT))
                with pytest.raises(OperationalError, match="locked"):
                    db.flush()
        finally:
            holder.execute("ROLLBACK")
            holder.close()


class TestTheAbsentRowReadsAsTheDefaults:
    def test_no_row_answers_what_a_new_row_stores(self, db_session):
        _seed(db_session)
        user = db_session.get(User, 1)
        before = asyncio.run(get_config_endpoint(project_id=PROJECT, user=user, db=db_session))
        assert _config_rows(db_session) == 0
        # An empty PATCH creates the row with nothing but the column defaults.
        asyncio.run(update_config(
            project_id=PROJECT, data=TextCodingConfigUpdate(), user=user, db=db_session,
        ))
        assert _config_rows(db_session) == 1
        after = asyncio.run(get_config_endpoint(project_id=PROJECT, user=user, db=db_session))
        assert before.model_dump() == after.model_dump()
        # The discriminating field: a column default applies only at INSERT.
        assert before.hide_empty is True


def _get_handlers_and_calls():
    """{handler name: (HTTP verbs it is routed under, names it calls)} for the router."""
    tree = ast.parse(ROUTER_FILE.read_text(encoding="utf-8"))
    out = {}
    for node in tree.body:
        if not isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
            continue
        verbs = {
            dec.func.attr
            for dec in node.decorator_list
            if isinstance(dec, ast.Call) and isinstance(dec.func, ast.Attribute)
            and isinstance(dec.func.value, ast.Name) and dec.func.value.id == "router"
        }
        if not verbs:
            continue
        calls = {
            n.func.id for n in ast.walk(node)
            if isinstance(n, ast.Call) and isinstance(n.func, ast.Name)
        }
        out[node.name] = (verbs, calls)
    return out


class TestEveryGetHandlerIsReadOnly:
    def test_no_get_handler_calls_the_get_or_create(self):
        handlers = _get_handlers_and_calls()
        gets = {name for name, (verbs, _) in handlers.items() if "get" in verbs}
        # Population floor: the router has eight GET handlers today.
        assert len(gets) >= 8, f"the scan found only {sorted(gets)} — is it blind?"
        offenders = sorted(name for name in gets if "_get_config" in handlers[name][1])
        assert offenders == [], (
            f"GET handlers creating the config row: {offenders}. Use _read_config "
            "or treat_as_empty_for_project (#1726)."
        )

    def test_the_scan_sees_a_real_call(self):
        """Predicate falsifier: the write path still calls it, and the scan must see that."""
        handlers = _get_handlers_and_calls()
        assert "patch" in handlers["update_config"][0]
        assert "_get_config" in handlers["update_config"][1]
