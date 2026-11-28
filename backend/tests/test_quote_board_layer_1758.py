"""#1758 (AL-1, AL-2) — the Quote Board follows the page's coding LAYER and its coder filter.

The board's read (`GET …/excerpts/starred`) declared no `layer_scope`, so the page's *Coding
layer* picker never reached it: the board was identical under Coders and Consensus (driven, the
2026-11-22 controls round, P1). Worse than inert, its default read every application on a
quoted passage — the consensus layer's rows and a model's beside people's — where every other
surface's default arm is people's coding (`coding_layers.layer_scope_filter`). The coder filter
reached the board only while blind (#1531 D99); the client half of AL-2 is in
`QualitativeAnalysisView.quote-board-scope-1758.test.tsx`.

What this file holds the route to, over HTTP (so the query string is parsed and
`response_model` runs):
  1. a quote's chips are its applications IN THE LAYER — the human default leaves the
     consensus row and the model's row out; Consensus shows only the consensus layer; Machine
     only the model;
  2. a coder scope narrows the chips within the human or machine layer and is MOOT under
     Consensus (one synthetic coder — `code_analysis._coder_filter`'s rule);
  3. the `code_ids` filter finds what the chips show: a code only the model applied does not
     find the passage under the human layer;
  4. every quote stays, whatever the scope (an excerpt has no author — D99): a quote with no
     coding in scope lists with no codes, under *Uncoded excerpts*.

Fixture (#1592's): coders Alice (2) and Bob (3), a model (4); the session is user 1. T1: Alice
and Bob both "Shared", the consensus layer "Shared", the model "Bob theme". T2: Bob "Bob theme".
Answer R1: Alice "Shared", Bob "Bob theme", the model "Shared". Quotes on T1, T2 and R1.
"""
import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, event
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app.auth import get_current_user, get_or_create_consensus_user
from app.database import Base, get_db
from app.main import app
from app.models import Code, CodeApplication, Conversation, Project, Segment, User
from app.models.dataset import ColumnType, Dataset, DatasetColumn, DatasetRow, DatasetValue
from app.models.excerpt import Excerpt
from app.models.speaker import Speaker

PID = 1758
ALICE, BOB, MODEL = 2, 3, 4
SHARED, BOB_THEME = 17581, 17582
T1, T2 = 17591, 17592
R1 = 17593
TEXT_COL = 17594


@pytest.fixture
def http():
    engine = create_engine(
        "sqlite:///:memory:", connect_args={"check_same_thread": False}, poolclass=StaticPool,
    )

    @event.listens_for(engine, "connect")
    def _fk(dbapi_conn, _):
        dbapi_conn.execute("PRAGMA foreign_keys=ON")

    Base.metadata.create_all(engine)
    Session = sessionmaker(bind=engine, autocommit=False, autoflush=False)
    db = Session()
    db.add_all([
        User(id=1, username="coder", password_hash="x", is_admin=True),
        User(id=ALICE, username="Alice", password_hash=None, coder_type="human"),
        User(id=BOB, username="Bob", password_hash=None, coder_type="human"),
        User(id=MODEL, username="Model", password_hash=None, coder_type="ai"),
    ])
    db.flush()
    db.add(Project(id=PID, name="1758", user_id=1))
    db.flush()
    db.add_all([
        Code(id=SHARED, project_id=PID, numeric_id=1, name="Shared", is_universal=False, is_active=True),
        Code(id=BOB_THEME, project_id=PID, numeric_id=2, name="Bob theme", is_universal=False, is_active=True),
        Conversation(id=PID, project_id=PID, name="Interview 1"),
        Speaker(id=PID, project_id=PID, name="Ana", is_facilitator=0, color_index=1),
    ])
    db.flush()
    db.add_all([
        Segment(id=T1, conversation_id=PID, sequence_order=0, text="turn one", speaker_id=PID),
        Segment(id=T2, conversation_id=PID, sequence_order=1, text="turn two", speaker_id=PID),
    ])
    db.add(Dataset(id=PID, project_id=PID, name="Survey"))
    db.flush()
    db.add_all([
        DatasetColumn(id=TEXT_COL, dataset_id=PID, column_code="q1", column_name="q1",
                      column_text="What did you think?", column_type=ColumnType.OPEN_TEXT,
                      sequence_order=0, display_order=0),
        DatasetRow(id=17595, dataset_id=PID, row_identifier="R001"),
    ])
    db.flush()
    db.add(DatasetValue(id=R1, row_id=17595, column_id=TEXT_COL, value_text="an answer"))
    db.flush()
    consensus = get_or_create_consensus_user(db)
    db.add_all([
        CodeApplication(segment_id=T1, code_id=SHARED, user_id=ALICE),
        CodeApplication(segment_id=T1, code_id=SHARED, user_id=BOB),
        CodeApplication(segment_id=T1, code_id=SHARED, user_id=consensus.id, origin="consensus"),
        CodeApplication(segment_id=T1, code_id=BOB_THEME, user_id=MODEL),
        CodeApplication(segment_id=T2, code_id=BOB_THEME, user_id=BOB),
        CodeApplication(dataset_value_id=R1, code_id=SHARED, user_id=ALICE),
        CodeApplication(dataset_value_id=R1, code_id=BOB_THEME, user_id=BOB),
        # The answer arm's own model row, so its layer is discriminated too (mutant M2).
        CodeApplication(dataset_value_id=R1, code_id=SHARED, user_id=MODEL),
    ])
    db.add_all([
        Excerpt(project_id=PID, segment_id=T1),
        Excerpt(project_id=PID, segment_id=T2),
        Excerpt(project_id=PID, dataset_value_id=R1),
    ])
    db.commit()
    user = db.get(User, 1)
    consensus_id = consensus.id

    def _get_db():
        s = Session()
        try:
            yield s
        finally:
            s.close()

    app.dependency_overrides[get_db] = _get_db
    app.dependency_overrides[get_current_user] = lambda: user
    client = TestClient(app, raise_server_exceptions=False)  # no `with`: no lifespan
    client.consensus_id = consensus_id
    try:
        yield client
    finally:
        app.dependency_overrides.pop(get_db, None)
        app.dependency_overrides.pop(get_current_user, None)
        client.close()
        db.close()
        engine.dispose()


def _board(http, query: str = "") -> dict[int, dict]:
    r = http.get(f"/api/projects/{PID}/excerpts/starred?source=all{query}")
    assert r.status_code == 200, r.text
    return {(e.get("dataset_value_id") or e["segment_id"]): e for e in r.json()["excerpts"]}


def _who(quote) -> set[tuple[int, int | None]]:
    """The chips' applications, and a check that the three chip fields say the same thing."""
    who = {(d["code_id"], d["user_id"]) for d in quote["applied_code_details"]}
    assert sorted(quote["applied_code_ids"]) == sorted(d["code_id"] for d in quote["applied_code_details"])
    assert {c["id"] for c in quote["applied_codes"]} == set(quote["applied_code_ids"])
    return who


class TestTheChipsAreTheLayersCoding:
    def test_the_default_is_peoples_coding_alone(self, http):
        board = _board(http)
        assert _who(board[T1]) == {(SHARED, ALICE), (SHARED, BOB)}
        assert _who(board[T2]) == {(BOB_THEME, BOB)}
        assert _who(board[R1]) == {(SHARED, ALICE), (BOB_THEME, BOB)}

    def test_the_human_layer_named_reads_as_the_default(self, http):
        assert _who(_board(http, "&layer_scope=human")[T1]) == {(SHARED, ALICE), (SHARED, BOB)}

    def test_consensus_shows_only_the_consensus_layer(self, http):
        board = _board(http, "&layer_scope=consensus")
        assert _who(board[T1]) == {(SHARED, http.consensus_id)}

    def test_machine_shows_only_the_model(self, http):
        board = _board(http, "&layer_scope=machine")
        assert _who(board[T1]) == {(BOB_THEME, MODEL)}
        assert _who(board[R1]) == {(SHARED, MODEL)}

    def test_an_unknown_layer_is_refused(self, http):
        r = http.get(f"/api/projects/{PID}/excerpts/starred?layer_scope=everyone")
        assert r.status_code == 422


class TestEveryQuoteStays:
    @pytest.mark.parametrize("query", ["", "&layer_scope=consensus", "&layer_scope=machine",
                                       f"&coder_ids={ALICE}"])
    def test_a_quote_with_no_coding_in_scope_still_lists(self, http, query):
        board = _board(http, query)
        assert set(board) == {T1, T2, R1}

    def test_under_consensus_the_other_quotes_carry_no_codes(self, http):
        board = _board(http, "&layer_scope=consensus")
        assert _who(board[T2]) == set() and board[T2]["applied_code_ids"] == []
        assert _who(board[R1]) == set()


class TestTheCoderScope:
    def test_a_coder_scope_narrows_peoples_coding(self, http):
        board = _board(http, f"&coder_ids={ALICE}")
        assert _who(board[T1]) == {(SHARED, ALICE)}
        assert _who(board[T2]) == set()
        assert _who(board[R1]) == {(SHARED, ALICE)}

    def test_a_coder_scope_is_moot_under_consensus(self, http):
        """The consensus layer is one synthetic coder, so a people filter would empty it."""
        board = _board(http, f"&layer_scope=consensus&coder_ids={ALICE}")
        assert _who(board[T1]) == {(SHARED, http.consensus_id)}

    def test_a_coder_scope_narrows_within_the_machine_layer(self, http):
        assert _who(_board(http, f"&layer_scope=machine&coder_ids={MODEL}")[T1]) == {(BOB_THEME, MODEL)}
        assert _who(_board(http, f"&layer_scope=machine&coder_ids={ALICE}")[T1]) == set()


class TestTheCodeFilterFindsWhatTheChipsShow:
    def test_a_code_only_the_model_applied_does_not_find_the_passage_by_default(self, http):
        board = _board(http, f"&code_ids={BOB_THEME}")
        assert T1 not in board
        assert {T2, R1} <= set(board)

    def test_under_the_machine_layer_it_does(self, http):
        assert set(_board(http, f"&code_ids={BOB_THEME}&layer_scope=machine")) == {T1}

    def test_under_consensus_only_the_layers_codes_find(self, http):
        assert set(_board(http, f"&code_ids={SHARED}&layer_scope=consensus")) == {T1}
        assert set(_board(http, f"&code_ids={BOB_THEME}&layer_scope=consensus")) == set()
