"""#1819 — no coding is written onto, or taken off, a passage a merge or split HID.

Measured 2026-11-26f (install B): a note on turn 37; turns 37 + 38 merged into 47; the note's
jump selected 37 — the status bar read *1 selected* with no row highlighted — and the chord
2, 3 wrote *Barrier noted* on turn 37, where nobody could see it. The client no longer selects
a hidden passage (`lib/note-passage-hidden.ts`); these pin the server's half: every segment
coding door refuses a hidden passage (409, `HIDDEN_SEGMENT_CODING_MESSAGE`), and the bulk door
fails it like a missing one. A REMOVE is refused too — a chord on a hidden turn that already
holds the code would take it off unseen — and the hidden turn's own codings are kept, because
the merge's or split's undo brings them back.
"""
import ast
import asyncio
from pathlib import Path

import pytest
from fastapi import HTTPException

from app.models.code import Code
from app.models.code_application import CodeApplication
from app.models.code_set import CodeSet
from app.models.conversation import Conversation
from app.models.project import Project
from app.models.segment import Segment
from app.models.user import User
from app.routers.coding import HIDDEN_SEGMENT_CODING_MESSAGE
from app.schemas.code_set import CodeSetSelectionRequest
from app.schemas.coding import BulkCodeRequest, MagnitudeValueUpdate

SCALE = dict(magnitude_min=-1.0, magnitude_max=1.0, magnitude_step=0.5)


def _corpus(db):
    """A conversation whose turns 37 + 38 were merged into 47, and whose turn 40 was split
    into 41 + 42; turn 50 is an ordinary visible turn. Codes: Barrier (scaled) and the two
    members of a code set."""
    db.add(Project(id=1, name="p", user_id=1))
    db.flush()
    db.add(Conversation(id=1, project_id=1, name="c"))
    db.flush()
    db.add_all([
        Segment(id=47, conversation_id=1, sequence_order=0, text="AB", is_merge_result=1),
        Segment(id=41, conversation_id=1, sequence_order=2, text="C", is_split_result=True),
        Segment(id=42, conversation_id=1, sequence_order=3, text="D", is_split_result=True),
        Segment(id=50, conversation_id=1, sequence_order=4, text="E"),
    ])
    db.flush()
    db.add_all([
        Segment(id=37, conversation_id=1, sequence_order=0, text="A", merged_into_id=47),
        Segment(id=38, conversation_id=1, sequence_order=1, text="B", merged_into_id=47),
        Segment(id=40, conversation_id=1, sequence_order=2, text="CD", split_into_id=41),
    ])
    db.add(CodeSet(id=1, project_id=1, label="Stance"))
    db.flush()
    db.add_all([
        Code(id=10, project_id=1, numeric_id=1, name="Barrier", **SCALE),
        Code(id=11, project_id=1, numeric_id=2, name="Positive", code_set_id=1),
        Code(id=12, project_id=1, numeric_id=3, name="Negative", code_set_id=1),
    ])
    db.flush()


def _user(db):
    return db.get(User, 1)


def _apply(db, seg, code_id=10):
    from app.routers.coding import apply_code
    return asyncio.run(apply_code(seg, code_id, None, user=_user(db), db=db))


def _remove(db, seg, code_id=10):
    from app.routers.coding import remove_code
    return asyncio.run(remove_code(seg, code_id, user=_user(db), db=db))


def _rate(db, seg, value, code_id=10):
    from app.routers.coding import set_code_magnitude
    return set_code_magnitude(seg, code_id, MagnitudeValueUpdate(magnitude=value), user=_user(db), db=db)


def _choose(db, seg, code_id):
    from app.routers.coding import set_segment_code_set_selection
    return set_segment_code_set_selection(seg, 1, CodeSetSelectionRequest(code_id=code_id), user=_user(db), db=db)


def _bulk(db, segs, action, code_id=10):
    from app.routers.coding import bulk_code
    return asyncio.run(bulk_code(
        BulkCodeRequest(segment_ids=segs, code_id=code_id, action=action), user=_user(db), db=db,
    ))


def _held(db, seg):
    return sorted(
        (r.code_id, r.magnitude) for r in db.query(CodeApplication).filter(CodeApplication.segment_id == seg)
    )


def _refused(call):
    with pytest.raises(HTTPException) as exc:
        call()
    assert exc.value.status_code == 409
    assert exc.value.detail == HIDDEN_SEGMENT_CODING_MESSAGE


class TestEveryDoorRefusesAHiddenPassage:
    def test_CONTROL_a_visible_turn_is_coded_rated_and_uncoded(self, db_session):
        _corpus(db_session)
        assert _apply(db_session, 50).applied is True
        _rate(db_session, 50, 0.5)
        assert _held(db_session, 50) == [(10, 0.5)]
        _remove(db_session, 50)
        assert _held(db_session, 50) == []

    @pytest.mark.parametrize("hidden", [37, 40], ids=["merged away", "split away"])
    def test_an_apply_on_a_hidden_turn_is_refused_and_writes_nothing(self, db_session, hidden):
        _corpus(db_session)
        _refused(lambda: _apply(db_session, hidden))
        assert _held(db_session, hidden) == []

    def test_a_remove_on_a_hidden_turn_is_refused_and_its_coding_is_kept(self, db_session):
        # The coding it held before the merge — what the merge's undo brings back.
        _corpus(db_session)
        db_session.add(CodeApplication(segment_id=37, code_id=10, user_id=1, magnitude=0.0))
        db_session.flush()
        _refused(lambda: _remove(db_session, 37))
        assert _held(db_session, 37) == [(10, 0.0)]

    def test_a_rating_on_a_hidden_turn_is_refused_and_the_rating_is_unchanged(self, db_session):
        _corpus(db_session)
        db_session.add(CodeApplication(segment_id=38, code_id=10, user_id=1, magnitude=-0.5))
        db_session.flush()
        _refused(lambda: _rate(db_session, 38, 1.0))
        assert _held(db_session, 38) == [(10, -0.5)]

    def test_a_code_set_choice_on_a_hidden_turn_is_refused(self, db_session):
        _corpus(db_session)
        db_session.add(CodeApplication(segment_id=40, code_id=11, user_id=1))
        db_session.flush()
        _refused(lambda: _choose(db_session, 40, 12))
        assert _held(db_session, 40) == [(11, None)]


class TestTheBulkDoorFailsAHiddenPassage:
    def test_apply_codes_the_shown_turn_and_fails_the_hidden_one(self, db_session):
        _corpus(db_session)
        out = _bulk(db_session, [50, 37], "apply")
        assert out.failed_segment_ids == [37]
        assert _held(db_session, 50) == [(10, None)]
        assert _held(db_session, 37) == []

    def test_remove_leaves_the_hidden_turns_coding(self, db_session):
        _corpus(db_session)
        db_session.add_all([
            CodeApplication(segment_id=50, code_id=10, user_id=1),
            CodeApplication(segment_id=40, code_id=10, user_id=1),
        ])
        db_session.flush()
        out = _bulk(db_session, [50, 40], "remove")
        assert out.failed_segment_ids == [40]
        assert _held(db_session, 50) == []
        assert _held(db_session, 40) == [(10, None)]


class TestEverySegmentCodingRouteAsksTheRule:
    """A POPULATION check: every write route in `routers/coding.py` addressed by one
    `{segment_id}` calls `_refuse_hidden_segment` — a new door fails here until it decides."""

    SOURCE = Path(__file__).resolve().parents[1] / "app" / "routers" / "coding.py"

    def _write_routes(self):
        tree = ast.parse(self.SOURCE.read_text())
        routes = []
        for node in tree.body:
            if not isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
                continue
            for dec in node.decorator_list:
                if (isinstance(dec, ast.Call) and isinstance(dec.func, ast.Attribute)
                        and dec.func.attr in ("post", "patch", "put", "delete")
                        and dec.args and isinstance(dec.args[0], ast.Constant)
                        and "{segment_id}" in str(dec.args[0].value)):
                    routes.append(node)
        return routes

    def test_the_population_is_the_four_doors_at_least(self):
        names = {r.name for r in self._write_routes()}
        assert {"apply_code", "remove_code", "set_code_magnitude", "set_segment_code_set_selection"} <= names

    def test_each_calls_the_refusal(self):
        for route in self._write_routes():
            calls = {
                n.func.id for n in ast.walk(route)
                if isinstance(n, ast.Call) and isinstance(n.func, ast.Name)
            }
            assert "_refuse_hidden_segment" in calls, (
                f"{route.name} writes a segment's coding without asking `_refuse_hidden_segment` (#1819)"
            )
