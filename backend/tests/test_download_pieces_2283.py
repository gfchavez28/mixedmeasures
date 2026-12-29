"""#2283 — a download is sent in pieces of 1 MB, never line by line.

`StreamingResponse` iterates what it is given, and iterating a file gives its LINES. In a recording a
line is about 256 bytes, each sent on its own: 31 MB took 80 seconds, and the app stops waiting after
15 minutes. The file's bytes were right all along, so only the pieces can show the fault.
"""
import ast
import asyncio
import io
import random

import pytest

from app.models.project import Project
from app.models.user import User
from app.routers import project_portability
from app.routers.helpers import DOWNLOAD_PIECE, in_pieces
from tests.guard_support import app_files


async def _pieces(response) -> list[bytes]:
    return [piece async for piece in response.body_iterator]


def _recording(size: int) -> bytes:
    """Bytes with a line break about every 256, as a recording has."""
    return random.Random(2283).randbytes(size)


class TestTheProjectFile:
    def test_it_arrives_whole_in_pieces_of_1_mb_and_is_closed(self, db_session, monkeypatch):
        content = _recording(3 * DOWNLOAD_PIECE + 17)
        built = io.BytesIO(content)
        monkeypatch.setattr(project_portability, "export_project", lambda *a, **k: built)
        project = Project(name="Study", user_id=1)
        db_session.add(project)
        db_session.commit()

        response = project_portability.export_project_endpoint(
            project.id, db=db_session, user=db_session.get(User, 1))
        pieces = asyncio.run(_pieces(response))

        assert b"".join(pieces) == content
        assert [len(p) for p in pieces] == [DOWNLOAD_PIECE] * 3 + [17]
        assert built.closed

    def test_the_fixture_could_have_shown_the_fault(self):
        """Handed over as it is, the same file comes in thousands of lines."""
        assert sum(1 for _ in io.BytesIO(_recording(3 * DOWNLOAD_PIECE))) > 10_000


class TestInPieces:
    def test_text_too(self):
        assert "".join(in_pieces(io.StringIO("Code,Avg Words\r\nTrust,4.0\r\n"))) == "Code,Avg Words\r\nTrust,4.0\r\n"

    def test_an_empty_file_sends_nothing(self):
        assert list(in_pieces(io.BytesIO())) == []

    def test_a_download_given_up_half_way_closes_its_file(self):
        built = io.BytesIO(b"x" * (2 * DOWNLOAD_PIECE))
        sending = in_pieces(built)
        next(sending)
        assert not built.closed
        sending.close()
        assert built.closed


# ── No other download is handed over line by line ──────────────────────────────────────


def _handed_over_as_they_are(source: str) -> tuple[int, list[str]]:
    """How many `StreamingResponse`s there are, and the first arguments that are not a call.

    A bare name is a file object or a buffer. `iter([…])` sends one piece, `in_pieces(…)` its pieces.
    """
    found, bare = 0, []
    for node in ast.walk(ast.parse(source)):
        if isinstance(node, ast.Call) and getattr(node.func, "id", None) == "StreamingResponse":
            found += 1
            sent = node.args[0] if node.args else next(
                (k.value for k in node.keywords if k.arg == "content"), None)
            if not isinstance(sent, ast.Call):
                bare.append(f"line {node.lineno}")
    return found, bare


def test_no_download_hands_over_a_file_object():
    total, wrong = 0, []
    for path in app_files("routers", floor=25, sentinels=("routers/project_portability.py",)):
        found, bare = _handed_over_as_they_are(path.read_text(encoding="utf-8"))
        total += found
        wrong += [f"{path.name} {where}" for where in bare]
    assert total >= 15, "the scan no longer sees the downloads"
    assert not wrong, f"wrap the file in helpers.in_pieces (#2283): {wrong}"


@pytest.mark.parametrize("sent, bare", [
    ("buf", 1), ("content=buf", 1), ("iter([buf.getvalue()])", 0), ("in_pieces(buf)", 0),
])
def test_the_scan_tells_them_apart(sent, bare):
    found, wrong = _handed_over_as_they_are(f"StreamingResponse({sent}, media_type='x')")
    assert (found, len(wrong)) == (1, bare)
