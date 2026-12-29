"""#2195 — a recording made of tiny pieces cannot hold up the app's start, or the app.

Looking for a recording's length visits its pieces one by one. 96 MB of 8-byte ones, 150 KB in a project
file, made every start 18 s longer; past Electron's 60 s the app could not be opened, nor the project
reached to delete it. Attaching 24 MB of them stopped the whole app for 6 s. Two halves: every reader of
a length stops after `MAX_READS`, and the start does not wait for the pass that fills lengths in.
"""
from __future__ import annotations

import builtins
import threading
import time
from collections import Counter

import pytest
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from starlette.testclient import TestClient

from app.database import Base, SessionLocal, engine
from app.main import app
from app.models.observation import Observation
from app.models.project import Project
from app.models.user import User
from app.routers import media
from app.services import media_backfill, media_duration, media_storage
from app.services.data_repairs import run_data_repairs
from app.services.media_backfill import fill_beside_the_app
from app.services.media_duration import MAX_READS, _extract_duration
from app.services.restore_gate import db_gate
from tests.test_media import _box, _ftyp, _moov, _moov_with_duration

TINY = _box(b"free")


# ── Every reader stops ──────────────────────────────────────────────────────


def _made_of_tiny_pieces(fmt: str, size: int) -> bytes:
    if fmt == "wav":
        return b"RIFF" + (size + 4).to_bytes(4, "little") + b"WAVE" + b"junk\0\0\0\0" * (size // 8)
    if fmt == "mp3":
        return b"\xff\xfb\x90\x00" + b"\xff" * size         # every byte could begin a frame
    return _ftyp({"mp4": b"isom", "mov": b"qt  ", "m4a": b"M4A "}[fmt]) + TINY * (size // 8)


@pytest.fixture
def reads(monkeypatch):
    """How often a recording is read, by whoever reads it, under a limit of 2,000."""
    counted = [0]

    class Counting:
        def __init__(self, f):
            self._f = f

        def read(self, size=-1):
            counted[0] += 1
            return self._f.read(size)

        def __getattr__(self, name):
            return getattr(self._f, name)

        def __enter__(self):
            return self

        def __exit__(self, *_):
            self._f.close()

    monkeypatch.setattr(media_duration, "MAX_READS", 2_000)
    really = builtins.open
    monkeypatch.setattr(builtins, "open", lambda *a, **k: Counting(really(*a, **k)))
    return counted


@pytest.mark.parametrize("fmt", ["mp4", "mov", "m4a", "mp3", "wav"])
def test_the_look_for_a_length_stops(tmp_path, reads, fmt):
    """One each for our walk, tinytag and `wave`. An `.m4a` goes to tinytag after our walk, but not one
    that our walk gave up."""
    path = tmp_path / f"r.{fmt}"
    path.write_bytes(_made_of_tiny_pieces(fmt, 64_000))
    assert _extract_duration(path, fmt) is None
    assert 1_990 <= reads[0] <= 2_010


def test_an_m4a_our_walk_can_read_through_is_bounded_in_tinytag_too(tmp_path, reads):
    """The `moov` is found at once and holds no length; the tiny pieces come after it."""
    path = tmp_path / "r.m4a"
    path.write_bytes(_ftyp(b"M4A ") + _moov(b"soun") + TINY * 8_000)
    assert _extract_duration(path, "m4a") is None
    assert 1_990 <= reads[0] <= 2_020


def test_telling_video_from_audio_stops_and_keeps_what_it_saw(tmp_path, reads):
    path = tmp_path / "r"
    path.write_bytes(_ftyp(b"isom") + _moov(b"vide") + TINY * 8_000)
    assert media._refine_mp4_family(path) == "mp4"
    path.write_bytes(_ftyp(b"isom") + TINY * 8_000)
    assert media._refine_mp4_family(path) == "m4a"
    assert reads[0] <= 4_020


def test_a_real_recording_is_nowhere_near_the_limit(tmp_path):
    """The control, with the limit as it is: eight hours in one-second fragments, as a camera or a
    browser writes them, is two boxes a second. Its `moov` comes first; here the length is asked of
    one where it comes last as well."""
    fragments = (_box(b"moof", b"\0" * 8) + _box(b"mdat", b"\0" * 8)) * (8 * 3600)
    path = tmp_path / "r.mp4"
    for body in (_moov_with_duration(600, 6_000) + fragments, fragments + _moov_with_duration(600, 6_000)):
        path.write_bytes(_ftyp(b"isom") + body)
        assert _extract_duration(path, "mp4") == pytest.approx(10.0)
    path.write_bytes(_ftyp(b"isom") + _moov(b"soun") + fragments)
    assert media._refine_mp4_family(path) == "m4a"
    assert 4 * 2 * 8 * 3600 < MAX_READS


# ── The start does not wait ─────────────────────────────────────────────────


def _recording(db, tmp_path, name: str = "o") -> Observation:
    """An observation with a recording and no length, as an older version or a project file left it."""
    if db.get(User, 1) is None:
        db.add(User(id=1, username="t", password_hash="x"))
        db.flush()
    project = Project(name=name, user_id=1)
    db.add(project)
    db.flush()
    made = Observation(project_id=project.id, name=name, media_filename="o.mp4", media_format="mp4",
                       media_type="video")
    db.add(made)
    db.commit()
    folder = media_storage.media_owner_dir(project.id, "observation", made.id)
    folder.mkdir(parents=True)
    (folder / "original.mp4").write_bytes(_ftyp(b"isom") + _moov_with_duration(600, 6_000))
    return made


@pytest.fixture
def install(tmp_path, monkeypatch):
    """A database file of its own, so that a second thread has a connection of its own."""
    monkeypatch.setattr(media_storage, "get_media_dir", lambda: tmp_path / "media")
    own = create_engine(f"sqlite:///{tmp_path}/x.db")
    Base.metadata.create_all(own)
    sessions = sessionmaker(bind=own, autoflush=False)
    yield sessions
    own.dispose()


def _length(sessions, made_id: int) -> float | None:
    with sessions() as db:
        return db.get(Observation, made_id).media_duration_seconds


def _until(true, seconds: float = 10) -> bool:
    end = time.monotonic() + seconds
    while not (done := true()) and time.monotonic() < end:
        time.sleep(0.01)
    return done


class Held:
    """A look for a length that takes as long as the test wants, ten seconds at most."""

    def __init__(self, monkeypatch, then=lambda path: None):
        self.began, self.go, self.slots = threading.Event(), threading.Event(), []

        def probe(path, fmt):
            self.slots.append(db_gate.active)
            self.began.set()
            self.go.wait(10)
            then(path)
            return _extract_duration(path, fmt)
        monkeypatch.setattr(media_backfill, "_extract_duration", probe)


def test_the_app_answers_while_a_length_is_still_looked_for(tmp_path, monkeypatch):
    monkeypatch.setattr(media_storage, "get_media_dir", lambda: tmp_path / "media")
    Base.metadata.create_all(engine)
    try:
        with SessionLocal() as db:
            users = {u for (u,) in db.query(User.id)}
            made = _recording(db, tmp_path).id
        held = Held(monkeypatch)
        with TestClient(app) as client:
            assert client.get("/health").status_code == 200
            assert held.began.wait(10) and not held.go.is_set()
            (thread,) = [t for t in threading.enumerate() if t.name == "media-lengths"]
            held.go.set()
            thread.join(10)         # this database has one connection: nothing asks it meanwhile
            assert _length(SessionLocal, made) == pytest.approx(10.0)
    finally:
        with SessionLocal() as db:
            for table in ("audit_entries", "sessions", "projects"):
                db.execute(Base.metadata.tables[table].delete())
            db.query(User).filter(User.id.notin_(users)).delete()
            db.commit()
        Base.metadata.drop_all(engine)


def test_a_quit_ends_the_pass(install, tmp_path, monkeypatch):
    with install() as db:
        made = [_recording(db, tmp_path, n).id for n in "ab"]
    held = Held(monkeypatch)
    stop = fill_beside_the_app(install)
    assert held.began.wait(10)
    threading.Timer(0.1, held.go.set).start()
    stop()
    assert len(held.slots) == 1
    assert _length(install, made[1]) is None            # the next start does it


class TestARestore:
    def test_fills_the_lengths_in_itself(self, install, tmp_path):
        with install() as db:
            made = _recording(db, tmp_path).id
        run_data_repairs(install)
        assert _length(install, made) is None           # at a start this list leaves it
        with db_gate.exclusive():
            run_data_repairs(install)
        assert _length(install, made) == pytest.approx(10.0)

    def test_waits_for_one_recording_and_the_pass_ends(self, install, tmp_path, monkeypatch):
        with install() as db:
            made = [_recording(db, tmp_path, n).id for n in "ab"]
        held = Held(monkeypatch)
        before = db_gate.active
        stop = fill_beside_the_app(install)
        assert held.began.wait(10)
        assert held.slots == [before + 1]
        threading.Timer(0.2, held.go.set).start()
        with db_gate.exclusive(timeout=5):
            assert _length(install, made[0]) == pytest.approx(10.0)
            stop()
        assert _length(install, made[1]) is None and len(held.slots) == 1


class TestBesideOtherPeople:
    @pytest.mark.parametrize("meanwhile", ["another file", "another format", "a length", "it is gone"])
    def test_what_changed_meanwhile_is_left(self, install, tmp_path, monkeypatch, meanwhile):
        with install() as db:
            made = _recording(db, tmp_path).id

        def change(path):
            with install() as db:                       # nothing is locked while the file is read
                row = db.get(Observation, made)
                if meanwhile == "a length":
                    row.media_duration_seconds = 7.0
                elif meanwhile == "another format":
                    row.media_format = "webm"
                elif meanwhile == "it is gone":
                    row.media_filename = None
                else:
                    path.write_bytes(path.read_bytes() + TINY)
                    row.name = "saved beside it"
                db.commit()
        held = Held(monkeypatch, change)
        held.go.set()
        with install() as db:
            if meanwhile == "another file":             # read as it was, then replaced
                real = media_backfill._extract_duration
                monkeypatch.setattr(media_backfill, "_extract_duration", lambda p, f: (real(p, f), 10.0)[1])
            assert +media_backfill.backfill_media_durations(db) == Counter(changed=1)
        assert _length(install, made) == (7.0 if meanwhile == "a length" else None)

    def test_one_that_fails_does_not_end_the_pass(self, install, tmp_path, monkeypatch):
        with install() as db:
            made = [_recording(db, tmp_path, n).id for n in "ab"]
        asked = []

        def probe(path, fmt):
            asked.append(path)
            if len(asked) == 1:
                raise RuntimeError("simulated")
            return 10.0
        monkeypatch.setattr(media_backfill, "_extract_duration", probe)
        fill_beside_the_app(install)
        assert _until(lambda: _length(install, made[1]) == 10.0)
        assert _length(install, made[0]) is None

    def test_nothing_to_do_starts_no_thread(self, install, monkeypatch):
        monkeypatch.setattr(media_backfill.threading, "Thread", None)
        fill_beside_the_app(install)()

    def test_a_database_that_cannot_be_read_does_not_stop_the_start(self):
        def broken():
            raise RuntimeError("simulated")
        fill_beside_the_app(broken)()
