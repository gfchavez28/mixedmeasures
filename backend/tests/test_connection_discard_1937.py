"""#1937 — a pooled connection on which the driver raised an error is never lent again.

SQLCipher keeps a failed page check as the CONNECTION's error: every later statement on
it that reads a page raises `MemoryError`, whatever it reads. The pool lent that
connection to the next request, so one request meeting a damaged page broke Settings'
backup list and status until the app was restarted. `database.discard_connections_after_
errors` marks a connection when the driver raises on it and discards it at its next
checkout; the request that met the error is left alone (`routers/codes.py` retries after
an `IntegrityError` in the same session, and a SAVEPOINT caller must keep its outer work).

Every engine here comes from `database.get_engine()` on a temp file (the
`test_encryption_engine.py` pattern: patch `database.settings`, build our own engine —
conftest pins the module-level one to `:memory:`). What the fix changes is observable as
the IDENTITY of the driver connection the next session borrows.
"""
import pytest
from sqlalchemy import text
from sqlalchemy.exc import DatabaseError, IntegrityError, StatementError
from sqlalchemy.orm import sessionmaker

from app import config, database

KEY = "ab" * 32
PAGE = 4096


def _settings(**overrides):
    base = {"mm_database_path": ":memory:"}
    base.update(overrides)
    return config.Settings(**base)


def _driver_connection(session):
    return session.connection().connection.dbapi_connection


def _seed(engine) -> None:
    """A small table `u`, then a large `t` (so t owns the file's last pages), and a
    unique column to violate. Checkpointed, so every page is in the main file."""
    with engine.begin() as conn:
        conn.execute(text("CREATE TABLE u (id INTEGER PRIMARY KEY, v TEXT UNIQUE)"))
        for i in range(5):
            conn.execute(text("INSERT INTO u (v) VALUES (:v)"), {"v": f"u{i}"})
        conn.execute(text("CREATE TABLE t (id INTEGER PRIMARY KEY, v TEXT)"))
        for _ in range(400):
            conn.execute(text("INSERT INTO t (v) VALUES (:v)"), {"v": "x" * 300})
    with engine.connect() as conn:
        conn.exec_driver_sql("PRAGMA wal_checkpoint(TRUNCATE)")


@pytest.fixture(params=["plaintext", "encrypted"])
def file_engine(request, tmp_path, monkeypatch):
    """`get_engine()` on a fresh file, plaintext and encrypted."""
    encrypted = request.param == "encrypted"
    if encrypted:
        pytest.importorskip("sqlcipher3", reason="sqlcipher3 driver not installed")
        monkeypatch.setenv("MM_ENCRYPTION_KEY", KEY)
    path = tmp_path / f"{request.param}.db"
    monkeypatch.setattr(database, "settings", _settings(
        mm_encryption_enabled=encrypted, mm_database_path=str(path)))
    engine = database.get_engine()
    _seed(engine)
    yield engine
    engine.dispose()


class TestTheNextBorrowerGetsAFreshConnection:
    def test_after_a_driver_error_the_next_session_borrows_another_connection(self, file_engine):
        Session = sessionmaker(bind=file_engine, autoflush=False)
        first = Session()
        failed_on = _driver_connection(first)
        with pytest.raises(IntegrityError):
            first.execute(text("INSERT INTO u (v) VALUES ('u0')"))
        first.close()

        second = Session()
        assert _driver_connection(second) is not failed_on
        assert second.execute(text("SELECT count(*) FROM u")).scalar() == 5
        second.close()

    def test_without_an_error_the_pool_reuses_the_connection(self, file_engine):
        """The control: the pool hands back the same connection when nothing failed, so
        the test above observes the discard and not a pool that never reuses."""
        Session = sessionmaker(bind=file_engine, autoflush=False)
        first = Session()
        used = _driver_connection(first)
        first.execute(text("SELECT count(*) FROM u")).scalar()
        first.close()

        second = Session()
        assert _driver_connection(second) is used
        second.close()

    def test_an_error_sqlalchemy_raises_before_the_driver_marks_nothing(self, file_engine):
        """A value the column type cannot bind fails in SQLAlchemy, not on the connection."""
        from sqlalchemy import Column, DateTime, Integer, MetaData, Table

        stamped = Table("stamped", MetaData(), Column("id", Integer, primary_key=True),
                        Column("at", DateTime))
        stamped.create(file_engine)
        Session = sessionmaker(bind=file_engine, autoflush=False)
        first = Session()
        used = _driver_connection(first)
        with pytest.raises(StatementError) as raised:
            first.execute(stamped.insert().values(at="not a datetime"))
        assert isinstance(raised.value.orig, TypeError)  # the precondition: not a driver error
        first.close()

        second = Session()
        assert _driver_connection(second) is used
        second.close()


class TestTheFailingRequestGoesOnAsBefore:
    """Marked at the error, discarded at the NEXT checkout — never invalidated at once."""

    def test_a_rollback_and_retry_in_the_same_session_works(self, file_engine):
        """`routers/codes.py::create_code`'s shape."""
        Session = sessionmaker(bind=file_engine, autoflush=False)
        s = Session()
        with pytest.raises(IntegrityError):
            s.execute(text("INSERT INTO u (v) VALUES ('u0')"))
        s.rollback()
        s.execute(text("INSERT INTO u (v) VALUES ('retried')"))
        s.commit()
        s.close()

        check = Session()
        assert check.execute(text("SELECT count(*) FROM u WHERE v = 'retried'")).scalar() == 1
        check.close()

    def test_work_outside_a_failed_savepoint_is_kept(self, file_engine):
        Session = sessionmaker(bind=file_engine, autoflush=False)
        s = Session()
        s.execute(text("INSERT INTO u (v) VALUES ('outer')"))
        savepoint = s.begin_nested()
        with pytest.raises(IntegrityError):
            s.execute(text("INSERT INTO u (v) VALUES ('u0')"))
        savepoint.rollback()
        s.commit()
        s.close()

        check = Session()
        assert check.execute(text("SELECT count(*) FROM u WHERE v = 'outer'")).scalar() == 1
        check.close()


class TestAnInMemoryDatabaseIsNeverDiscarded:
    def test_a_driver_error_on_memory_keeps_the_database(self, monkeypatch):
        """Its one connection (StaticPool) IS the database: a discard would empty it."""
        monkeypatch.setattr(database, "settings", _settings(
            mm_encryption_enabled=False, mm_database_path=":memory:"))
        engine = database.get_engine()
        try:
            Session = sessionmaker(bind=engine, autoflush=False)
            s = Session()
            s.execute(text("CREATE TABLE kept (v TEXT UNIQUE)"))
            s.execute(text("INSERT INTO kept VALUES ('a')"))
            s.commit()
            with pytest.raises(IntegrityError):
                s.execute(text("INSERT INTO kept VALUES ('a')"))
            s.close()

            again = Session()
            assert again.execute(text("SELECT count(*) FROM kept")).scalar() == 1
            again.close()
        finally:
            engine.dispose()


# --- The damage itself (SQLCipher) -------------------------------------------------

def _damage_page(path, page: int) -> None:
    """64 bytes inside a page: on SQLCipher any changed byte fails the page's HMAC."""
    data = bytearray(path.read_bytes())
    offset = (page - 1) * PAGE
    data[offset + 8: offset + 72] = b"\xff" * 64
    path.write_bytes(bytes(data))


@pytest.fixture
def damaged_encrypted(tmp_path, monkeypatch):
    """An encrypted file whose table `t` has one damaged page; `u` is whole. Yields the
    damaged page's kind ('root' or 'last') via the parameter."""
    pytest.importorskip("sqlcipher3", reason="sqlcipher3 driver not installed")
    monkeypatch.setenv("MM_ENCRYPTION_KEY", KEY)
    path = tmp_path / "damaged.db"
    monkeypatch.setattr(database, "settings", _settings(
        mm_encryption_enabled=True, mm_database_path=str(path)))
    engine = database.get_engine()
    _seed(engine)
    with engine.connect() as conn:
        root = conn.execute(text("SELECT rootpage FROM sqlite_master WHERE name = 't'")).scalar()
        last = conn.exec_driver_sql("PRAGMA page_count").scalar()
    engine.dispose()
    return path, {"root": root, "last": last}


def _fresh_reads(page_path):
    """On a connection that has met nothing: `u` reads, `t` does not (the precondition)."""
    engine = database.get_engine()
    try:
        with engine.connect() as conn:
            assert conn.execute(text("SELECT count(*) FROM u")).scalar() == 5
        with pytest.raises(DatabaseError):
            with engine.connect() as conn:
                conn.execute(text("SELECT v FROM t")).fetchall()
    finally:
        engine.dispose()


@pytest.mark.parametrize("which", ["root", "last"])
def test_after_a_request_meets_damage_the_next_one_reads_a_whole_table(damaged_encrypted, which):
    """The measured case: the project list meets the damage, then Settings reads.
    `root` fails at the statement's first step, `last` in the middle of the fetch."""
    path, pages = damaged_encrypted
    _damage_page(path, pages[which])
    _fresh_reads(path)

    engine = database.get_engine()
    try:
        Session = sessionmaker(bind=engine, autoflush=False)
        meets_it = Session()
        with pytest.raises(DatabaseError):
            meets_it.execute(text("SELECT v FROM t")).fetchall()
        meets_it.close()

        settings_read = Session()
        assert settings_read.execute(text("SELECT count(*) FROM u")).scalar() == 5
        settings_read.close()
    finally:
        engine.dispose()


def test_the_fixture_reproduces_the_poisoning_without_the_discard(damaged_encrypted):
    """The discrimination assertion: on an engine built WITHOUT the discard (the
    encrypted builder alone, as before #1937), the same two sessions fail exactly as
    measured — so the test above could have failed."""
    path, pages = damaged_encrypted
    _damage_page(path, pages["last"])
    engine = database._get_encrypted_engine({})
    try:
        Session = sessionmaker(bind=engine, autoflush=False)
        meets_it = Session()
        with pytest.raises(DatabaseError):
            meets_it.execute(text("SELECT v FROM t")).fetchall()
        meets_it.close()

        settings_read = Session()
        with pytest.raises(MemoryError):
            settings_read.execute(text("SELECT count(*) FROM u")).scalar()
        settings_read.close()
    finally:
        engine.dispose()


def test_a_connection_poisoned_out_of_sight_is_discarded_at_its_MemoryError(damaged_encrypted):
    """The `MemoryError` arm: a connection poisoned by a read SQLAlchemy never saw (a raw
    cursor on the pooled connection) is marked by the `MemoryError` its next statement
    raises, and the session after that borrows a fresh one."""
    path, pages = damaged_encrypted
    _damage_page(path, pages["last"])
    engine = database.get_engine()
    try:
        Session = sessionmaker(bind=engine, autoflush=False)
        s = Session()
        cursor = _driver_connection(s).cursor()
        with pytest.raises(Exception):  # the driver's own error, unseen by SQLAlchemy
            cursor.execute("SELECT v FROM t").fetchall()
        cursor.close()
        with pytest.raises(MemoryError):
            s.execute(text("SELECT count(*) FROM u")).scalar()
        s.close()

        after = Session()
        assert after.execute(text("SELECT count(*) FROM u")).scalar() == 5
        after.close()
    finally:
        engine.dispose()
