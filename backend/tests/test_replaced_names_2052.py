"""#2052 + #1376 — a name the researcher replaced is not in the project any more.

An ID can be typed over a person's name in two places: *Map Speakers* at the import, and the
Participants page afterwards. MEASURED on 1.9.0's code (2026-12-21), the name survived in
three places no screen named:

- `speakers.original_label`, from both doors;
- `segments.original_speaker_label`, on every turn of theirs, from the second;
- the combined speaker of every joined turn ("Zelenka & Sam", #1376), from the second.

Each travelled in the exported `.mmproject`. So the guard is not a list of columns: it plants
one name through the real import, replaces it, and looks in EVERY text column of the schema
and in every member of the exported file. The two columns are gone, and a new one that kept
the name would be found here.

The participant table (`Dataset.managed_kind`) is a fourth place, and since #2055 a rename
reaches it: `test_participant_table_rename_2055.py` asks this file's two searches of a project
that has one.
"""

from __future__ import annotations

import io
import json
import sqlite3
import zipfile
from pathlib import Path

import pytest
from alembic import command
from sqlalchemy import JSON, Column, Integer, MetaData, String, Table, Text, select, text

from app import config, database
from app.database import Base, SessionLocal, _script_only_alembic_config
from app.models.participant import Participant
from app.models.segment import Segment
from app.models.speaker import Speaker
from app.services.combined_speakers import rename_combined_speakers
from tests.archive_support import archive_payload
from tests.canvas_quote_support import Quoted
from tests.test_merge_brings_back import client, export, merge, ok  # noqa: F401 — the fixture

NAME = "Zelenka"


# ── looking everywhere ──────────────────────────────────────────────────────

def _text_columns(metadata) -> list[tuple[Table, Column]]:
    return [(t, c) for t in metadata.sorted_tables for c in t.columns
            if isinstance(c.type, (String, Text, JSON))]


def _held_in_db(needle: str) -> set[str]:
    """Every `table.column` holding the word. The audit trail too, since #2091: it does not
    travel in a project file, but the Excel export prints it. All of it but the `withdrawn`
    entry, which keeps that person's ID on purpose (D9, and the withdrawal's dialog says so)."""
    def rows(t: Table, c: Column):
        q = select(c)
        return q.where(t.c.action != "withdrawn") if t.name == "audit_entries" else q

    db = SessionLocal()
    try:
        return {
            f"{t.name}.{c.name}" for t, c in _text_columns(Base.metadata)
            for (v,) in db.execute(rows(t, c)) if v is not None
            and needle in (v if isinstance(v, str) else json.dumps(v))
        }
    finally:
        db.close()


def _held_in_file(blob: bytes, needle: str) -> set[str]:
    with zipfile.ZipFile(io.BytesIO(blob)) as z:
        return {n for n in z.namelist() if needle.encode() in z.read(n)}


# ── the two doors ───────────────────────────────────────────────────────────

def _project(k) -> int:
    return ok(k.c.post("/api/projects", json={"name": "Interviews"}, headers=k.H))["id"]


def _import(k, pid: int, typed: str = NAME, *, name: str = "Interview one",
            speakers=(NAME, "Sam", NAME)) -> int:
    lines = ["Speaker,Text", "Interviewer,Hello."]
    lines += [f"{who},Words {i}." for i, who in enumerate(speakers)]
    mapped = {who: typed if who == NAME else who for who in speakers}
    config_ = {
        "name": name,
        "column_mapping": {"speaker": "Speaker", "text": "Text"},
        "speaker_mappings": [
            {"original_label": "Interviewer", "normalized_name": "Interviewer",
             "is_facilitator": True},
            *({"original_label": a, "normalized_name": b} for a, b in mapped.items()),
        ],
    }
    r = ok(k.c.post(f"/api/projects/{pid}/conversations/import",
                    data={"import_config": json.dumps(config_)},
                    files={"file": ("t.csv", "\n".join(lines).encode(), "text/csv")},
                    headers=k.H))
    return r["conversation"]["id"]


def _q(sql: str, **params):
    db = SessionLocal()
    try:
        return db.execute(text(sql), params).fetchall()
    finally:
        db.close()


def _rename(k, pid: int, old: str, new: str) -> None:
    ((participant_id,),) = _q(
        "SELECT id FROM participants WHERE project_id=:p AND identifier=:i", p=pid, i=old)
    ok(k.c.patch(f"/api/projects/{pid}/participants/{participant_id}",
                 json={"identifier": new, "display_name": new}, headers=k.H))


def _turns(cid: int) -> list[int]:
    return [i for (i,) in _q(
        "SELECT id FROM segments WHERE conversation_id=:c AND merged_into_id IS NULL "
        "AND split_into_id IS NULL ORDER BY sequence_order", c=cid)]


def _join(k, cid: int, *segment_ids: int) -> int:
    return ok(k.c.post(f"/api/conversations/{cid}/segments/merge",
                       json={"segment_ids": list(segment_ids)}, headers=k.H)
              )["merged_segment"]["id"]


def _speaker_of(segment_id: int) -> str:
    ((name,),) = _q("SELECT s.name FROM segments g JOIN speakers s ON s.id = g.speaker_id "
                    "WHERE g.id=:g", g=segment_id)
    return name


def _speakers(pid: int) -> list[str]:
    return sorted(n for (n,) in _q("SELECT name FROM speakers WHERE project_id=:p", p=pid))


class TestTheNameIsGoneFromTheProjectAndTheFile:
    def test_the_search_finds_a_name_that_was_NOT_replaced(self, client):
        """The positive control: without it, everything below passes by finding nothing."""
        pid = _project(client)
        _import(client, pid)
        assert _held_in_db(NAME) == {
            "participants.identifier", "participants.display_name", "speakers.name"}
        assert _held_in_file(export(client, pid), NAME) == {"project.json"}

    def test_an_ID_typed_at_the_import(self, client):
        pid = _project(client)
        _import(client, pid, "P01")
        assert "P01" in _speakers(pid)
        assert _held_in_db(NAME) == set()
        assert _held_in_file(export(client, pid), NAME) == set()

    def test_an_ID_typed_on_the_participants_page(self, client):
        pid = _project(client)
        _import(client, pid)
        _rename(client, pid, NAME, "P01")
        assert "P01" in _speakers(pid)
        assert _held_in_db(NAME) == set()
        assert _held_in_file(export(client, pid), NAME) == set()

    def test_after_joining_splitting_and_separating_turns(self, client):
        """Every operation that makes a turn from another one: a merge, a split of one turn,
        a split across two, and an Unmerge, which leaves the combined speaker unused."""
        pid = _project(client)
        cid = _import(client, pid, speakers=(NAME, "Sam", NAME, "Sam", NAME, "Sam", NAME))
        url = f"/api/conversations/{cid}/segments"
        t = _turns(cid)
        _join(client, cid, t[1], t[2])                                       # stays joined
        undone = _join(client, cid, t[3], t[4])
        ok(client.c.post(f"{url}/{undone}/unmerge", headers=client.H))
        ok(client.c.post(f"{url}/split", headers=client.H, json={"ranges": [
            {"segment_id": t[5], "start_offset": 2, "end_offset": 8},
            {"segment_id": t[6], "start_offset": 0, "end_offset": 3}]}))     # across two
        last = _turns(cid)[-1]
        ok(client.c.post(f"{url}/split", headers=client.H, json={"ranges": [
            {"segment_id": last, "start_offset": 0, "end_offset": 2}]}))     # within one
        assert f"{NAME} & Sam" in _speakers(pid)                             # precondition
        _rename(client, pid, NAME, "P01")
        assert _held_in_db(NAME) == set(), _speakers(pid)
        assert _held_in_file(export(client, pid), NAME) == set()

    def test_after_the_only_joined_turn_was_separated_again(self, client):
        """The combined speaker is left with no turn, so no history says whose it is, and no
        screen shows it: only the name as it was before the rename finds it."""
        pid = _project(client)
        cid = _import(client, pid)
        t = _turns(cid)
        joined = _join(client, cid, t[1], t[2])
        ok(client.c.post(f"/api/conversations/{cid}/segments/{joined}/unmerge",
                         headers=client.H))
        assert f"{NAME} & Sam" in _speakers(pid)                             # precondition
        _rename(client, pid, NAME, "P01")
        assert _held_in_db(NAME) == set(), _speakers(pid)
        assert _held_in_file(export(client, pid), NAME) == set()

    def test_the_search_would_find_a_new_column_that_kept_it(self):
        """The falsifier for the walk itself: a column nobody listed is read."""
        t = Table("speakers_v2", MetaData(), Column("id", Integer), Column("label", String(9)))
        assert [(a.name, c.name) for a, c in _text_columns(t.metadata)] == [
            ("speakers_v2", "label")]
        assert len(_text_columns(Base.metadata)) > 150


class TestANameInASourcesTitle:
    """#2128 — the import offers the speaker's name as the conversation's, so a title holds it too,
    and none of the projects above had a Canvas to quote it on."""

    def test_every_title_replaced_with_a_canvas_that_quotes_them_all(self, client):
        w = Quoted(client, NAME)
        w.save(*w.place_all(), {"type": "chart-embed", "attrs": {
            "materialId": None, "title": "Pay by site", "chartType": "bar", "config": "{}"}},
            {"type": "memo-embed", "attrs": {"memoId": None, "title": "Pay", "preview": "Low"}})
        w.post(f"canvases/{w.canvas}/snapshots", {"name": "Before"})
        w.post(f"canvases/{w.canvas}/duplicate")
        w.unquote("document")
        assert _held_in_db(NAME) == {                                         # precondition
            "conversations.name", "documents.name", "observations.name", "datasets.name",
            "documents.source_filename",        # it follows the document's name (#2185)
            "canvas_themes.content", "canvas_snapshots.snapshot_data", "audit_entries.details"}
        w.rename_all("P01")
        # The audit trail keeps a title that was changed, and shows it to no reader (#2093).
        assert _held_in_db(NAME) == {"audit_entries.details"}
        assert _held_in_file(export(client, w.pid), NAME) == set()


class TestAFileFromAnEarlierVersion:
    """Versions through 1.9.0 wrote both labels into the file."""

    def _old_file(self, k, pid: int) -> bytes:
        blob, out = export(k, pid), io.BytesIO()
        with zipfile.ZipFile(io.BytesIO(blob)) as src, zipfile.ZipFile(out, "w") as dst:
            for member in src.namelist():
                body = src.read(member)
                if member == "project.json":
                    data = json.loads(body)
                    for sp in data["speakers"]:
                        sp["original_label"] = NAME
                    body = json.dumps(data).encode()
                elif member == "segments.jsonl":
                    body = b"".join(
                        json.dumps({**json.loads(line), "original_speaker_label": NAME}).encode()
                        + b"\n" for line in body.splitlines() if line.strip())
                dst.writestr(member, body)
        assert _held_in_file(out.getvalue(), NAME) == {"project.json", "segments.jsonl"}
        return out.getvalue()

    def test_a_new_project_and_a_merge_do_not_bring_the_name_in(self, client):
        pid = _project(client)
        _import(client, pid, "P01")
        blob = self._old_file(client, pid)
        r = client.c.post("/api/projects/import-project", headers=client.H,
                          data={"import_mode": "new"},
                          files={"file": ("p.mmproject", blob, "application/zip")})
        assert r.status_code == 200, r.text
        assert len(archive_payload(export(client, r.json()["project_id"]))["segments"]) == 4
        assert merge(client, blob, pid, code_mapping={}).status_code == 200
        assert _held_in_db(NAME) == set()


class TestTheUpgrade:
    """`d6b1e9f4a7c3` — an existing database, and a backup restored from one (a restore
    migrates the backup's copy before it goes in, through this same call)."""

    KEY = "5ca1ab1e" * 8

    @pytest.fixture(params=["plaintext", "sqlcipher"])
    def key(self, request, tmp_path, monkeypatch):
        if request.param == "plaintext":
            return None
        pytest.importorskip("sqlcipher3", reason="sqlcipher3 driver not installed")
        monkeypatch.setenv("MM_ENCRYPTION_KEY", self.KEY)
        monkeypatch.setattr(database, "settings", config.Settings(
            mm_encryption_enabled=True, mm_database_path=str(tmp_path / "x.db")))
        return self.KEY

    def _connect(self, db: Path, key):
        if key is None:
            return sqlite3.connect(str(db))
        import sqlcipher3.dbapi2 as sqlcipher
        conn = sqlcipher.connect(str(db))
        conn.execute(f"PRAGMA key = \"x'{key}'\"")
        return conn

    def _to(self, db: Path, revision: str, step=command.upgrade) -> None:
        cfg = _script_only_alembic_config()
        cfg.attributes["mm_database_path"] = str(db)
        step(cfg, revision)

    def test_the_labels_go_and_every_turn_and_speaker_stays(self, tmp_path, key):
        db, now = tmp_path / "old.db", "2026-12-01 12:00:00"
        self._to(db, "a4f7d2c8e1b6")
        c = self._connect(db, key)
        c.execute("INSERT INTO users (id, username, is_admin, created_at) VALUES (1,'r',1,?)", (now,))
        c.execute("INSERT INTO projects (id, user_id, name, status, created_at, updated_at) "
                  "VALUES (1,1,'p','active',?,?)", (now, now))
        c.execute("INSERT INTO conversations (id, project_id, name, status, created_at, updated_at, "
                  "media_offset_seconds) VALUES (1,1,'c','ready',?,?,0)", (now, now))
        c.execute("INSERT INTO speakers (id, project_id, name, original_label, is_facilitator, "
                  "color_index, color, created_at) VALUES (7,1,'P01',?,0,2,'#3b82f6',?)", (NAME, now))
        c.executemany(
            "INSERT INTO segments (id, conversation_id, speaker_id, sequence_order, text, "
            "word_count, original_speaker_label, created_at, is_starred, is_merge_result, "
            "is_split_result) VALUES (?,1,7,?,?,2,?,?,0,0,0)",
            [(i, i, f"turn {i}", NAME, now) for i in (3, 5, 9)])
        c.commit()

        def rows(table):
            names = [r[1] for r in c.execute(f"PRAGMA table_info({table})")]
            return [dict(zip(names, r)) for r in c.execute(f"SELECT * FROM {table} ORDER BY id")]

        def indexes():
            return set(c.execute("SELECT name, sql FROM sqlite_master WHERE type='index'"))

        before, indexed = {t: rows(t) for t in ("speakers", "segments")}, indexes()
        c.close()
        self._to(db, "head")
        c = self._connect(db, key)
        gone = {"speakers": "original_label", "segments": "original_speaker_label"}
        for table, column in gone.items():
            assert all(r[column] == NAME for r in before[table])            # precondition
            assert rows(table) == [
                {k: v for k, v in r.items() if k != column} for r in before[table]]
        assert indexes() == indexed
        assert c.execute("PRAGMA integrity_check").fetchone() == ("ok",)
        c.close()
        if key is None:
            assert NAME.encode() not in db.read_bytes()
        self._to(db, "a4f7d2c8e1b6", command.downgrade)
        c = self._connect(db, key)
        assert [r["original_label"] for r in rows("speakers")] == [None]
        assert [r["original_speaker_label"] for r in rows("segments")] == [None] * 3
        c.close()


class TestARenameReachesTheCombinedSpeaker:
    """#1376, through the Participants page's own request."""

    def test_both_orders_and_a_merge_of_a_merge(self, client):
        pid = _project(client)
        cid = _import(client, pid, speakers=(NAME, "Sam", "Kai", "Sam", NAME))
        t = _turns(cid)
        inner = _join(client, cid, t[1], t[2])
        outer = _join(client, cid, inner, t[3])
        other_order = _join(client, cid, t[4], t[5])
        assert (_speaker_of(outer), _speaker_of(other_order)) == (
            f"{NAME} & Sam & Kai", f"Sam & {NAME}")
        _rename(client, pid, NAME, "P01")
        assert (_speaker_of(outer), _speaker_of(other_order)) == ("P01 & Sam & Kai", "Sam & P01")
        # The merge that comes after finds the renamed speaker instead of making another.
        assert _speakers(pid).count("P01 & Sam") == 1
        (details,) = _q("SELECT details FROM audit_entries WHERE entity_type='participant' "
                        "AND action='updated'")
        assert json.loads(details[0])["combined_speakers_renamed"] == 3
        assert NAME not in details[0]

    def test_renaming_back_restores_the_names(self, client):
        pid = _project(client)
        cid = _import(client, pid)
        t = _turns(cid)
        joined = _join(client, cid, t[1], t[2])
        _rename(client, pid, NAME, "P01")
        _rename(client, pid, "P01", NAME)
        assert _speaker_of(joined) == f"{NAME} & Sam"

    def test_a_name_an_earlier_version_left_behind_is_corrected_by_the_next_rename(self, client):
        pid = _project(client)
        cid = _import(client, pid, "P01")
        t = _turns(cid)
        joined = _join(client, cid, t[1], t[2])
        db = SessionLocal()
        db.execute(text("UPDATE speakers SET name=:n WHERE name='P01 & Sam'"),
                   {"n": f"{NAME} & Sam"})
        db.commit(); db.close()
        _rename(client, pid, "P01", "P02")
        assert _speaker_of(joined) == "P02 & Sam"

    def test_a_merge_of_an_older_copy_does_not_bring_the_name_back(self, client):
        """Why the row is renamed where it stands: a colleague's file from before the rename
        still says the old name, and matches the row by its identity."""
        pid = _project(client)
        cid = _import(client, pid)
        t = _turns(cid)
        _join(client, cid, t[1], t[2])
        older = export(client, pid)
        _rename(client, pid, NAME, "P01")
        assert merge(client, older, pid, code_mapping={}).status_code == 200
        assert _held_in_db(NAME) == set(), _speakers(pid)


class TestWhoseNameItIs:
    """A combined speaker that is NOT this person's is left alone — the direction that would
    put the wrong name on someone's words."""

    def _world(self, db):
        from app.models.conversation import Conversation
        from app.models.project import Project
        db.add(Project(id=1, name="p", user_id=1)); db.flush()
        db.add(Conversation(id=1, project_id=1, name="c")); db.flush()
        for i, name in enumerate(("Maria", "Sam", "Kai", "Ola"), start=1):
            db.add(Participant(id=i, project_id=1, identifier=f"I{i}", display_name=name))
            db.flush()
            db.add(Speaker(id=i, project_id=1, name=name, participant_id=i))
        db.flush()

    def _joined(self, db, speaker_id: int, *original_speakers: int, first_id: int) -> None:
        db.add(Segment(id=first_id, conversation_id=1, speaker_id=speaker_id, text="joined",
                       sequence_order=first_id, is_merge_result=1)); db.flush()
        for k, sp in enumerate(original_speakers, start=1):
            db.add(Segment(id=first_id + k, conversation_id=1, speaker_id=sp, text="part",
                           sequence_order=first_id + k, merged_into_id=first_id))
        db.flush()

    def _rename_maria(self, db) -> int:
        db.get(Speaker, 1).name = "P01"
        return rename_combined_speakers(db, 1, {1: "Maria"})

    def test_a_speaker_set_by_hand_on_her_joined_turn(self, db_session):
        """The turn joined Maria and Sam; the researcher then said Kai & Ola spoke it."""
        db = db_session
        self._world(db)
        db.add(Speaker(id=9, project_id=1, name="Kai & Ola")); db.flush()
        self._joined(db, 9, 1, 2, first_id=20)
        assert self._rename_maria(db) == 0
        assert db.get(Speaker, 9).name == "Kai & Ola"

    def test_the_history_that_composes_to_the_name_wins_over_an_earlier_one(self, db_session):
        """Two joined turns wear "Maria & Kai": the first by hand (it joined Maria and Sam),
        the second by its merge. Read first-come, the rename would say "P01 & Sam". A second
        Maria in the project means the name alone could not decide it."""
        db = db_session
        self._world(db)
        db.add_all([Speaker(id=9, project_id=1, name="Maria & Kai"),
                    Speaker(id=10, project_id=1, name="Maria")])
        db.flush()
        self._joined(db, 9, 1, 2, first_id=20)
        self._joined(db, 9, 1, 3, first_id=30)
        assert self._rename_maria(db) == 1
        assert db.get(Speaker, 9).name == "P01 & Kai"

    def test_joined_turns_that_disagree_about_an_old_name_decide_nothing(self, db_session):
        """An older rename left "Maria, Sam, & Kai" behind, and it was also set by hand on a
        turn that joined Maria, Sam and Ola. Nothing composes to it, so it is left alone
        rather than given Ola's name."""
        db = db_session
        self._world(db)
        db.add(Speaker(id=9, project_id=1, name="Maria, Sam, & Kai")); db.flush()
        self._joined(db, 9, 1, 2, 4, first_id=20)
        self._joined(db, 9, 1, 2, 3, first_id=30)
        db.get(Speaker, 1).name = "P02"
        assert rename_combined_speakers(db, 1, {1: "P01"}) == 0
        assert db.get(Speaker, 9).name == "Maria, Sam, & Kai"

    @pytest.mark.parametrize("another_maria, expected", [(False, "P01 & Sam"), (True, "Maria & Sam")])
    def test_with_no_history_the_name_is_read_unless_someone_else_has_it(
            self, db_session, another_maria, expected):
        """An Unmerge deleted the joined turn. A second Maria makes the name ambiguous."""
        db = db_session
        self._world(db)
        db.add(Speaker(id=9, project_id=1, name="Maria & Sam"))
        if another_maria:
            db.add(Speaker(id=10, project_id=1, name="Maria"))
        db.flush()
        self._rename_maria(db)
        assert db.get(Speaker, 9).name == expected

    def test_rows_that_are_not_hers(self, db_session):
        """Another pair's (left behind by an older rename of Sam: his to correct, not hers),
        another project's, and a person whose own name reads like a combined one."""
        from app.models.project import Project
        db = db_session
        self._world(db)
        db.add_all([Project(id=2, name="other", user_id=1),
                    Participant(id=8, project_id=1, identifier="Maria & Sam")])
        db.flush()
        names = {9: "Samuel & Kai", 10: "Maria & Sam", 11: "Maria & Sam"}
        db.add_all([Speaker(id=9, project_id=1, name=names[9]),
                    Speaker(id=10, project_id=2, name=names[10]),
                    Speaker(id=11, project_id=1, name=names[11], participant_id=8)])
        db.flush()
        self._joined(db, 9, 2, 3, first_id=20)
        assert self._rename_maria(db) == 0
        assert {i: db.get(Speaker, i).name for i in names} == names

    def test_two_joined_turns_naming_each_other_do_not_loop(self, db_session):
        """Speakers set by hand on the originals can make two combined speakers part of each
        other. A rename still answers."""
        db = db_session
        self._world(db)
        db.add_all([Speaker(id=9, project_id=1, name="Maria & Sam"),
                    Speaker(id=10, project_id=1, name="Kai & Maria")])
        db.flush()
        self._joined(db, 9, 1, 10, first_id=20)
        self._joined(db, 10, 3, 9, first_id=30)
        assert self._rename_maria(db) == 2
        assert "Maria" not in db.get(Speaker, 9).name + db.get(Speaker, 10).name
