"""#2194 — a Canvas picture's name is a name, never a path.

The Word export joined whatever the section said to the project's folder, so a full path or `../` put
a picture from anywhere on the disk into the report. No crafted file was needed: a section saved by a
request did it too. One function makes the path now, for the export and for the page's own request.
"""
from __future__ import annotations

import io
import re
import struct
import zipfile
import zlib
from pathlib import Path

import pytest
from docx import Document

from app.config import get_media_dir
from app.services import canvas_export
from app.services.canvas_export import _render_tiptap_content, canvas_image_path
from tests.guard_support import app_files

REPO = Path(__file__).resolve().parents[2]


def png() -> bytes:
    def part(kind: bytes, data: bytes) -> bytes:
        return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data))
    return b"\x89PNG\r\n\x1a\n" + part(b"IHDR", struct.pack(">IIBBBBB", 1, 1, 8, 2, 0, 0, 0)) + part(
        b"IDAT", zlib.compress(b"\0\x0a\x0b\x0c")) + part(b"IEND", b"")


@pytest.fixture
def folder(tmp_path, monkeypatch):
    """Project 1's pictures, another project's, and one outside the app's folders."""
    monkeypatch.setattr(canvas_export, "get_media_dir", lambda: tmp_path / "media")
    for at in ("media/1/canvas/mine.png", "media/2/canvas/theirs.png", "private.png"):
        (tmp_path / at).parent.mkdir(parents=True, exist_ok=True)
        (tmp_path / at).write_bytes(png())
    return tmp_path


def report(name) -> tuple[int, list[str]]:
    """How many pictures the Word file holds, and its lines."""
    doc = Document()
    _render_tiptap_content(
        doc, {"type": "doc", "content": [{"type": "image-embed", "attrs": {"imageId": name}}]}, 1)
    held = io.BytesIO()
    doc.save(held)
    media = [n for n in zipfile.ZipFile(held).namelist() if n.startswith("word/media/")]
    return len(media), [p.text for p in doc.paragraphs if p.text]


def test_its_own_picture_is_in_the_report(folder):
    assert report("mine.png") == (1, [])
    assert report("gone.png") == (0, ["Image unavailable"])


def test_a_way_out_of_the_folder_is_not_followed(folder):
    for name in (str(folder / "private.png"), "../../2/canvas/theirs.png", "../../../private.png",
                 "../canvas/mine.png", "./mine.png"):
        assert (folder / "media/1/canvas" / name).is_file(), name    # each does lead to a picture
        assert report(name) == (0, ["Image unavailable"]), name


@pytest.mark.parametrize("name", [
    "//computer/share/x.png", "\\\\computer\\share\\x.png", "C:x.png", "C:\\x.png", "a/b.png", "..",
    "x.png\n", "x.PNG", "x", ".png", "x.png.", "x.png:stream", 7, ["x.png"], {"a": 1}, True])
def test_the_disk_is_not_asked_about_anything_else(folder, monkeypatch, name):
    """Only to look whether `//computer/share/x.png` is there makes Windows contact that computer."""
    asked = []
    monkeypatch.setattr(Path, "is_file", lambda self: asked.append(self) or False)
    assert canvas_image_path(1, name) is None
    assert report(name) == (0, ["Image unavailable"])
    assert asked == []
    report("gone.png")
    assert asked                    # the control: it is asked about a picture's name


def test_every_name_the_upload_makes_is_one():
    from app.routers.canvas import IMAGE_MIME_MAP
    for kind in IMAGE_MIME_MAP:
        name = f"3f2a9c1e-7b1d-4a53-9f0e-2c64d1a0b7aa.{kind}"
        assert canvas_image_path(1, name) == get_media_dir() / "1" / "canvas" / name


def test_nothing_else_makes_the_path():
    """The folder is named at the upload, which makes its own name, and in the one function."""
    found = {(p.name, line.strip()) for p in app_files(floor=150, sentinels=("routers/canvas.py",))
             for line in p.read_text(encoding="utf-8").splitlines() if re.search(r'/ "canvas"', line)}
    assert found == {
        ("canvas.py", 'canvas_media = get_media_dir() / str(project_id) / "canvas"'),
        ("canvas_export.py", 'return get_media_dir() / str(project_id) / "canvas" / image_id')}


def test_the_page_has_the_same_pattern():
    view = REPO / "frontend/src/components/canvas/extensions/ImageEmbedView.tsx"
    (pattern,) = re.findall(r"const IMAGE_NAME = /\^(.+)\$/", view.read_text(encoding="utf-8"))
    assert pattern == canvas_export.IMAGE_NAME.pattern
