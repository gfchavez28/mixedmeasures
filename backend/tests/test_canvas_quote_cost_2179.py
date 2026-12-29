"""#2179 — a project file made to do harm cannot hold up the app's start.

`settle_older_projects` runs over every Canvas while the start waits, and Electron stops waiting after
60 seconds. Three things grew faster than the file: comparing a copy's words with its quote's (one word
written 500 times: a second each), looking for a copy's words in the conversation it names (20 MB of
text zips to nothing: half a second each), and looking for its line among the sources' names.
"""
from __future__ import annotations

import json
import random
import time
from difflib import SequenceMatcher

import pytest
from sqlalchemy import event

from app.models.canvas import Canvas, CanvasTheme
from app.models.conversation import Conversation
from app.models.document import Document
from app.models.project import Project
from app.models.segment import Segment
from app.services import canvas_quote_sources as sources
from app.services.canvas_quote_sources import _Budget, _in_common


def _longest(a: list[str], b: list[str]) -> int:
    """The textbook table, which is what the bits stand for."""
    row = [0] * (len(b) + 1)
    for x in a:
        before = row[:]
        for j, y in enumerate(b):
            row[j + 1] = before[j] + 1 if x == y else max(before[j + 1], row[j])
    return row[-1]


class TestTheComparison:
    def test_counts_the_words_in_common_in_order(self):
        rng = random.Random(2179)
        counted = set()
        for _ in range(400):
            a, b = ([rng.choice("the and I no we".split()) for _ in range(rng.randint(1, 90))]
                    for _ in range(2))
            assert _in_common(a, b) == _longest(a, b)
            counted.add(_in_common(a, b))
        assert len(counted) > 20        # the pairs differ, past one machine word

    def test_never_says_less_than_the_rule_it_replaced(self):
        """`difflib` finds a run of blocks in order; this finds the longest there is."""
        rng = random.Random(1)
        for _ in range(300):
            a = [rng.choice("the and I no we pay is low".split()) for _ in range(rng.randint(3, 40))]
            b = [w if rng.random() > 0.3 else rng.choice(a) for w in a]
            assert 2 * _in_common(a, b) >= round(
                SequenceMatcher(None, a, b, autojunk=False).ratio() * (len(a) + len(b)))

    @pytest.mark.parametrize("copy", [
        ["no" if i % 2 else f"x{i}" for i in range(500)],       # the audit's: every other word
        ["no" if i % 4 else f"x{i}" for i in range(500)],       # a check of the counts lets it past
        ["no", "yes"] * 250,
    ])
    def test_costs_the_same_whatever_the_words_are(self, copy):
        """200 took minutes, and now a tenth of a second. The bound is wide: the machine may be busy."""
        began = time.perf_counter()
        for _ in range(200):
            _in_common(copy, ["no"] * 500)
        assert time.perf_counter() - began < 5


# ── The whole pass ──────────────────────────────────────────────────────────


def _project(db, quotes: list[dict], turns: int = 0, name: str = "P") -> CanvasTheme:
    """A project whose Canvas holds these quotes, as a file brings them."""
    project = Project(name=name, user_id=1)
    db.add(project)
    db.flush()
    talk = Conversation(project_id=project.id, name="Talk")
    db.add(talk)
    db.flush()
    db.add_all(Segment(conversation_id=talk.id, text="a" * 980, sequence_order=i)
               for i in range(turns))
    canvas = Canvas(project_id=project.id, name="C")
    db.add(canvas)
    db.flush()
    theme = CanvasTheme(canvas_id=canvas.id, name="T", content=json.dumps({
        "type": "doc", "content": [{"type": "excerpt-embed", "attrs": {
            "excerptId": None, "conversationId": talk.id, "observationId": None, **q}}
            for q in quotes]}))
    db.add(theme)
    db.flush()
    return theme


def _lines(theme: CanvasTheme) -> list[str]:
    return [n["attrs"]["sourceContext"] for n in json.loads(theme.content)["content"]]


@pytest.fixture
def looked(db_session):
    """Every search for a copy's words that reaches the database."""
    seen: list[str] = []
    engine = db_session.get_bind()

    def watch(_conn, _cursor, statement, *_):
        if "segments.text LIKE" in statement:
            seen.append(statement)
    event.listen(engine, "before_cursor_execute", watch)
    yield seen
    event.remove(engine, "before_cursor_execute", watch)


def _asks_for(words: str) -> list[dict]:
    return [{"displayText": f"{words}{i}", "sourceContext": f"Old {i}"} for i in range(20)]


def test_the_search_stops_at_its_budget_for_all_projects_together(db_session, looked, monkeypatch):
    """Each search here is 10 turns of 1,000 characters. The rest are left, and it is done once."""
    monkeypatch.setattr(_Budget, "WHOLE", 30 * 10_000)
    themes = [_project(db_session, _asks_for("nowhere"), turns=10, name=n) for n in "AB"]
    sources.settle_older_projects(db_session)
    assert len(looked) == 30
    assert [_lines(t) for t in themes] == [[f"Old {i}" for i in range(20)]] * 2
    sources.settle_older_projects(db_session)
    assert len(looked) == 30


def test_an_ordinary_project_never_meets_it(db_session, looked):
    """The control, with the budget as it is: the words are found, and the line follows."""
    theme = _project(db_session, _asks_for("nowhere") + [
        {"displayText": "aaa", "sourceContext": "Talk before"}], turns=10)
    sources.settle_older_projects(db_session)
    assert len(looked) == 21
    assert _lines(theme)[-1] == "Talk"


def test_a_line_is_not_looked_for_among_every_name(db_session, monkeypatch):
    """20,000 documents and 20,000 quotes took 14 s: each quote read every name there is."""
    read = []

    class Counted(dict):
        def values(self):
            read.append(len(self))
            return super().values()

    theme = _project(db_session, [
        {"displayText": "x", "sourceContext": f"L{i}", "conversationId": None} for i in range(50)])
    project_id = db_session.get(Canvas, theme.canvas_id).project_id
    db_session.add_all(Document(project_id=project_id, name=f"D{i}", source_filename="d.txt",
                                source_format="txt") for i in range(50))
    db_session.flush()
    names_of = sources.QuoteSources._names_of
    monkeypatch.setattr(sources.QuoteSources, "_names_of", lambda self, k: Counted(names_of(self, k)))
    sources.settle_older_projects(db_session)
    assert read == []
