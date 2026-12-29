"""#2017 / #2037 — a project file names every person it holds a reference to, not only those
who coded.

The file's list of people was the owners of its codings, so five other places that name a
person lost them whenever that person had coded nothing: a "fully coded" mark (dropped), the
code variables' chosen coder (forgotten, the columns blank at the next refresh), a chart's
coder filter (emptied — and a chart that showed no coding then showed everyone's), a joint
display's meta-inference author (*"A coder not on this install"*, false after *Duplicate
project*) and its drift stamp's coder (dropped, so the drift warning stopped).

The export now runs the IMPORT's own walkers with a lookup that writes down every coder they
ask for (`project_portability._CoderLookups`), and records why each person is there
(`named_by`). A merge brings in codings and marks only, so it takes only the people they name
(`merge_takes_coder`).
"""
import json

import pytest

from app.database import Base
from app.models import (
    Canvas, CanvasTheme, CodingMark, Dataset, Material, MaterialCollection, User,
)
from app.routers.project_portability import duplicate_project_endpoint
from app.services import code_variables as cv
from app.services import joint_display_node as node
from app.services import material_config
from app.services import project_portability as pp
from app.services.canvas import update_theme_content
from app.services.participant_dataset import create_participant_dataset
from tests.archive_support import archive_payload, write_archive, archive_extras
from tests.test_coding_marks import _coder, _export, _import, study  # noqa: F401

#: One person per carrier, none of whom codes. Each name is unique, so a reference that
#: arrives can be checked by WHO it names on an install where every id differs.
MARKER, CHARTER, EMBEDDER, AUTHOR, WATCHER, CHOSEN = (
    (31, "Marker"), (32, "Charter"), (33, "Embedder"), (34, "Author"), (35, "Watcher"),
    (36, "Chosen"))
PEOPLE = (MARKER, CHARTER, EMBEDDER, AUTHOR, WATCHER, CHOSEN)


def _chart(study, coder_ids):
    coll = MaterialCollection(project_id=study.pid, name="Charts")
    study.db.add(coll)
    study.db.flush()
    study.db.add(Material(collection_id=coll.id, material_type="chart", auto_name="x",
                          config=json.dumps({"coder_ids": coder_ids})))
    study.db.flush()


def _canvas(study, *, embed_coders, author, scope):
    canvas = Canvas(project_id=study.pid, name="C")
    study.db.add(canvas)
    study.db.flush()
    theme = CanvasTheme(canvas_id=canvas.id, name="Findings")
    study.db.add(theme)
    study.db.flush()
    display = {"rows": [{"key": "r1", "construct": "P", "code_ids": [], "column_ids": [],
                         "meta_inference": {"text": "…", "author_id": author},
                         "baseline": {"scope": scope, "cells": {}}, "pins": []}]}
    update_theme_content(study.db, theme, {"type": "doc", "content": [
        {"type": "joint-display", "attrs": {"displayKey": "k", "figureEpoch": 1, "display": display}},
        {"type": "chart-embed", "attrs": {"materialId": 999_999, "config": {"coder_ids": embed_coders}}},
    ]})
    study.db.flush()


def _chosen(study, coder_id):
    table = create_participant_dataset(study.db, study.pid)
    table.managed_settings = cv.settings_text(cv.Settings(cv.CODE_BASIS_ONE_CODER, coder_id, frozenset()))
    study.db.flush()


@pytest.fixture
def named(study):
    """Dana codes; each of the six others is named by one carrier and codes nothing."""
    for uid, name in PEOPLE:
        _coder(study.db, uid, name)
    study.apply(study.trust, study.me)
    study.mark(study.report, user=study.db.get(User, MARKER[0]))
    _chart(study, [CHARTER[0]])
    _canvas(study, embed_coders=[EMBEDDER[0]], author=AUTHOR[0], scope=WATCHER[0])
    _chosen(study, CHOSEN[0])
    return study


def _another_install(db, people):
    """Make these people strangers here, as on another install: a new identity and a new
    name, so the import can find them neither way and must bring them from the file."""
    import uuid
    for uid, name in people:
        person = db.get(User, uid)
        person.uuid = str(uuid.uuid4())
        person.username = f"{name} (this install)"
    db.flush()


def _arrived(db, pid) -> dict[str, str | None]:
    """Who each carrier names in project ``pid``, by NAME."""
    def name(uid):
        return db.get(User, uid).username if uid is not None else None
    marks = db.query(CodingMark.user_id).filter_by(project_id=pid, document_id=db.query(
        CodingMark.document_id).filter(CodingMark.project_id == pid).scalar_subquery()).all()
    chart = json.loads(db.query(Material.config).join(MaterialCollection).filter(
        MaterialCollection.project_id == pid).scalar())
    content = json.loads(db.query(CanvasTheme.content).join(Canvas).filter(
        Canvas.project_id == pid).scalar())
    row = content["content"][0]["attrs"]["display"]["rows"][0]
    embed = content["content"][1]["attrs"]["config"]
    settings = cv.parse_settings(db.query(Dataset.managed_settings).filter(
        Dataset.project_id == pid, Dataset.managed_kind.isnot(None)).scalar())
    return {
        "mark": name(marks[0][0]) if marks else None,
        "chart": name(chart["coder_ids"][0]) if chart["coder_ids"] else None,
        "embed": name(embed["coder_ids"][0]) if embed["coder_ids"] else None,
        "author": name(row["meta_inference"]["author_id"]),
        "watcher": name(row["baseline"].get("scope")),
        "chosen": name(settings.coder_id),
    }


EVERYONE_ARRIVES = {"mark": "Marker", "chart": "Charter", "embed": "Embedder",
                    "author": "Author", "watcher": "Watcher", "chosen": "Chosen"}


class TestEveryCarrierTravels:
    def test_the_file_names_each_person_and_why(self, named, tmp_path):
        coders = {c["username"]: c[pp.NAMED_BY_KEY] for c in archive_payload(
            _export(named, tmp_path))["coders"]}
        assert coders == {
            "Dana": [pp.NAMED_BY_CODINGS], "Marker": [pp.NAMED_BY_MARKS],
            "Charter": [pp.NAMED_BY_CHARTS], "Embedder": [pp.NAMED_BY_CANVAS],
            "Author": [pp.NAMED_BY_CANVAS], "Watcher": [pp.NAMED_BY_CANVAS],
            "Chosen": [pp.NAMED_BY_PARTICIPANT_TABLE],
        }
        # The fixture plants every carrier there is: a reason added to the list and not
        # planted here fails, so the next carrier is tested as these are.
        assert {r for rs in coders.values() for r in rs} == pp.NAMED_BY_REASONS

    def test_on_another_install_each_reference_names_its_own_person(self, named, tmp_path):
        path = _export(named, tmp_path)
        _another_install(named.db, PEOPLE)
        pid, _ = _import(named, path, tmp_path)
        assert _arrived(named.db, pid) == EVERYONE_ARRIVES

    def test_duplicate_project_keeps_every_reference(self, named):
        """The door #2017 was found through: an export read back on the same install."""
        new = duplicate_project_endpoint(named.pid, db=named.db, user=named.db.get(User, 1))
        named.db.expire_all()
        assert _arrived(named.db, new.project_id) == EVERYONE_ARRIVES

    def test_a_file_from_before_names_only_who_coded_and_the_rest_drop(self, named, tmp_path):
        """A file without `named_by` (v≤8, or this build before #2017) still imports, and a
        reference to someone it does not list is dropped or nulled, never kept."""
        path = _export(named, tmp_path)
        payload, extras = archive_payload(path), archive_extras(path)
        manifest = json.loads(__import__("zipfile").ZipFile(path).read("manifest.json"))
        payload["coders"] = [{k: v for k, v in c.items() if k != pp.NAMED_BY_KEY}
                             for c in payload["coders"] if c["username"] == "Dana"]
        write_archive(path, manifest, payload, extras)
        _another_install(named.db, PEOPLE)
        pid, _ = _import(named, path, tmp_path)
        assert _arrived(named.db, pid) == dict.fromkeys(EVERYONE_ARRIVES)


class TestSystemCoders:
    def test_a_consensus_id_in_a_chart_stays_out_and_the_file_imports(self, study, tmp_path):
        """🔴 A file listing the consensus layer refuses itself (#1039 d); a chart naming it
        must not put it on the list."""
        from app.auth import get_or_create_consensus_user
        consensus = get_or_create_consensus_user(study.db)
        study.apply(study.trust, study.me)
        _chart(study, [consensus.id, study.me.id])
        path = _export(study, tmp_path)
        assert [c["username"] for c in archive_payload(path)["coders"]] == ["Dana"]
        pid, _ = _import(study, path, tmp_path)
        chart = json.loads(study.db.query(Material.config).join(MaterialCollection).filter(
            MaterialCollection.project_id == pid).scalar())
        assert chart["coder_ids"] == [study.me.id]


class TestAMerge:
    """A merge brings in codings and marks; it blanks the charts and the Canvas and keeps this
    project's participant table. So it takes only the people codings and marks name."""

    @pytest.fixture(autouse=True)
    def _backups(self, tmp_path, monkeypatch):
        (tmp_path / "backups").mkdir()
        monkeypatch.setattr(pp, "get_backup_dir", lambda: tmp_path / "backups")

    def test_it_takes_a_marker_and_leaves_out_who_only_a_chart_names(self, named, tmp_path):
        path = _export(named, tmp_path)
        named.db.query(CodingMark).delete()
        _another_install(named.db, PEOPLE)
        merge = {p["username"]: (p["file_app_count"], p["file_mark_count"])
                 for p in pp.build_merge_coder_preview(named.db, path)}
        copy = {p["username"] for p in pp.build_file_coder_preview(named.db, path)}
        # Session 2 — the confirm step says each person's marks beside their codings.
        assert merge == {"Dana": (1, 0), "Marker": (0, 1)}
        assert copy == {"Dana", "Marker", "Charter", "Embedder", "Author", "Watcher", "Chosen"}
        before = {u for (u,) in named.db.query(User.username)}
        _import(named, path, tmp_path, "merge")
        # Nobody else is created (the merge's consensus rebuild makes its own system coder).
        created = {u for (u,) in named.db.query(User.username).filter(
            User.coder_type.notin_(("consensus", "unattributed")))} - before
        assert created == {"Marker"}
        (owner,) = named.db.query(CodingMark.user_id).filter_by(project_id=named.pid).one()
        assert named.db.get(User, owner).username == "Marker"

    @pytest.mark.parametrize("who, what", [("Dana", "codings"), ("Marker", "marks")])
    def test_a_file_that_says_a_person_brings_neither_but_holds_theirs_is_refused(
            self, named, tmp_path, who, what):
        """A hand edit: left out, their codings would arrive Unattributed and their marks
        not at all, without a word."""
        path = _export(named, tmp_path)
        payload, extras = archive_payload(path), archive_extras(path)
        manifest = json.loads(__import__("zipfile").ZipFile(path).read("manifest.json"))
        for c in payload["coders"]:
            if c["username"] == who:
                c[pp.NAMED_BY_KEY] = [pp.NAMED_BY_CHARTS]
        write_archive(path, manifest, payload, extras)
        with pytest.raises(ValueError, match="edited by hand"):
            _import(named, path, tmp_path, "merge")

    def test_the_preview_block_counts_marks_and_says_why_on_both_paths(self, named, tmp_path):
        """The block the confirm step reads, as the export writes it and as an archive
        without it is projected (`_merge_preview_inputs`), agree."""
        import zipfile
        path = _export(named, tmp_path)
        written = json.loads(zipfile.ZipFile(path).read("merge_preview.json"))
        extras = archive_extras(path)
        del extras["merge_preview.json"]
        payload = archive_payload(path)
        manifest = json.loads(zipfile.ZipFile(path).read("manifest.json"))
        bare = write_archive(tmp_path / "bare.mmproject", manifest, payload, extras)
        with zipfile.ZipFile(bare) as zf:
            projected = pp._merge_preview_inputs(zf)
        for block in (written, projected):
            marker = next(c for c in block["coders"] if c["username"] == "Marker")
            assert (marker["app_count"], marker["mark_count"], marker[pp.NAMED_BY_KEY]) == \
                (0, 1, [pp.NAMED_BY_MARKS])

    def test_a_block_written_before_counts_no_marks_and_still_previews(self, named, tmp_path):
        """A block from a build between the marks and #2017 has no `mark_count` (and all
        its people coded): the row says 0 marks, which says nothing more than it did."""
        import zipfile
        path = _export(named, tmp_path)
        extras = archive_extras(path)
        block = json.loads(extras["merge_preview.json"])
        for c in block["coders"]:
            c.pop("mark_count")
        extras["merge_preview.json"] = json.dumps(block).encode()
        manifest = json.loads(zipfile.ZipFile(path).read("manifest.json"))
        old = write_archive(tmp_path / "old.mmproject", manifest, archive_payload(path), extras)
        rows = pp.build_merge_coder_preview(named.db, old)
        assert {r["username"]: r["file_mark_count"] for r in rows} == {"Dana": 0, "Marker": 0}

    def test_a_file_from_before_named_by_takes_everyone_it_lists(self):
        assert pp.merge_takes_coder({"_original_id": 1, "username": "Dana"})
        assert pp.merge_takes_coder({pp.NAMED_BY_KEY: [pp.NAMED_BY_CANVAS, pp.NAMED_BY_MARKS]})
        assert not pp.merge_takes_coder({pp.NAMED_BY_KEY: [pp.NAMED_BY_CANVAS]})


class TestTheCensus:
    """Every place a file holds a `users.id` is a carrier `_people_the_file_names` asks.
    Derived from where a new one must be declared: a foreign key to `users`, or a coder key
    in an import key space. A new one fails here until it has a carrier and a person in
    `named` above."""

    FOREIGN_KEYS = {
        ("code_applications", "user_id"): pp.NAMED_BY_CODINGS,
        ("coding_marks", "user_id"): pp.NAMED_BY_MARKS,
        ("projects", "user_id"): "the owner: the import makes the importer the owner",
        ("sessions", "user_id"): "never in a file",
    }
    KEY_SPACES = {
        ("material_config.ID_KEYS", "coder_ids"): (pp.NAMED_BY_CHARTS, pp.NAMED_BY_CANVAS),
        ("joint_display_node.META_INFERENCE_ID_KEYS", "author_id"): (pp.NAMED_BY_CANVAS,),
        ("joint_display_node.BASELINE_SCOPE_TABLE", "scope"): (pp.NAMED_BY_CANVAS,),
        ("code_variables.Settings", "coder_id"): (pp.NAMED_BY_PARTICIPANT_TABLE,),
    }

    def test_every_foreign_key_to_a_person_is_decided(self):
        found = {
            (table.name, column.name)
            for table in Base.metadata.tables.values() for column in table.columns
            for fk in column.foreign_keys if fk.column.table.name == "users"
        }
        assert len(found) >= 4, "the walk found too few foreign keys to be looking"
        assert found == set(self.FOREIGN_KEYS), (
            f"a foreign key to `users` is undecided: {sorted(found ^ set(self.FOREIGN_KEYS))} — "
            "if a project file carries it, give it a NAMED_BY_* reason and a person in `named`")

    @staticmethod
    def _coder_keys(module, name) -> set[tuple[str, str]]:
        """Every (key space, key) in ``module`` that resolves through the coders remap."""
        out = set()
        for attr, value in vars(module).items():
            if isinstance(value, dict):
                for key, spec in value.items():
                    if isinstance(spec, tuple) and len(spec) == 2 and spec[0] == "coders":
                        out.add((f"{name}.{attr}", key))
        return out

    def test_every_coder_key_in_an_import_key_space_is_decided(self):
        found = {("material_config.ID_KEYS", k) for k, spec in material_config.ID_KEYS.items()
                 if spec.kind == material_config.CODER}
        found |= self._coder_keys(node, "joint_display_node")
        if node.BASELINE_SCOPE_TABLE == "coders":
            found.add(("joint_display_node.BASELINE_SCOPE_TABLE", "scope"))
        found |= {("code_variables.Settings", f) for f in cv.Settings.__dataclass_fields__
                  if f.endswith("coder_id")}
        # Population: the joint display has many key spaces, so the scan must have read them.
        spaces = [a for a, v in vars(node).items() if a.endswith("_ID_KEYS") and isinstance(v, dict)]
        assert len(spaces) >= 5, "the key-space scan read too few to be looking"
        assert found == set(self.KEY_SPACES), (
            f"a coder key is undecided: {sorted(found ^ set(self.KEY_SPACES))} — give it a "
            "carrier in `_people_the_file_names` and a person in `named`")

    def test_the_scan_sees_a_coder_key(self):
        """The predicate falsifier: a key space holding a coder key is found."""
        class Fake:
            X_ID_KEYS = {"reviewer_id": ("coders", False), "code_ids": ("codes", True)}
        assert self._coder_keys(Fake, "fake") == {("fake.X_ID_KEYS", "reviewer_id")}
