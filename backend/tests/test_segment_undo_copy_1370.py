"""#1370 — what *Unmerge* and *Rejoin* say they keep and remove is what they do.

Both windows said that codes are lost, which has not been so since the project-back recovery (J2-0),
and *Rejoin*'s that notes are; neither said that quotes are deleted. The upgrade notes of 1.10.0 send
people to both. The words are the browser's (`lib/segment-undo-copy.ts`); the acts are run here, on a
transcript and on a document, and each clause is held to what is left.

Not changed here, and still open in #1370: that the quotes, the notes and the edit go at all.
"""
import re
from pathlib import Path

import pytest

from app.models.excerpt import Excerpt
from app.models.note import Note
from tests.test_unsplit_own_parts_2086 import Source

COPY = Path(__file__).resolve().parents[2] / "frontend/src/lib/segment-undo-copy.ts"


def _says(name: str) -> dict[str, str]:
    block = re.search(rf"export const {name} = \{{(.*?)\}} as const", COPY.read_text(encoding="utf-8"), re.S)
    assert block, f"{name} is gone from {COPY.name}"
    said = dict(re.findall(r"(\w+): '([^']+)'", block.group(1)))
    assert set(said) == {"keeps", "removes"}
    return said


@pytest.fixture(params=["conversation", "document"])
def source(request, db_session):
    return Source(db_session, request.param)


def _edit(source, segment_id: int) -> None:
    source.get(segment_id).text = "corrected words"
    source.db.commit()


def test_unmerge(source):
    first, second = source.turns[:2]
    before = [source.get(t).text for t in (first, second)]
    merged = source.merge(first, second)
    code = source.code(merged)
    note, quote = source.note(merged), source.quote(merged)
    _edit(source, merged)

    source.unmerge(merged)

    said = _says("UNMERGE_SAYS")
    assert "Codes are kept: any added since the merge go to the first of them." in said["keeps"]
    assert (source.codes_on(first), source.codes_on(second)) == ([code], [])
    assert said["removes"] == ("Any quotes and notes made on the merged segment will be deleted, "
                               "and any change to its text will be lost.")
    assert source.db.get(Excerpt, quote) is None and source.db.get(Note, note) is None
    assert [source.get(t).text for t in (first, second)] == before


def test_rejoin(source):
    turn = source.turns[0]
    before = source.get(turn).text
    _, part = source.cut(turn)
    code = source.code(part)
    note, quote = source.note(part), source.quote(part)
    _edit(source, part)

    source.rejoin(part)

    said = _says("REJOIN_SAYS")
    assert said["keeps"].endswith("Codes and notes are kept.")
    assert (source.codes_on(turn), source.notes_on(turn)) == ([code], [note])
    assert said["removes"] == ("Any quotes made on the parts will be deleted, "
                               "and any change to their text will be lost.")
    assert source.db.get(Excerpt, quote) is None
    assert source.get(turn).text == before
