"""#1899 — a chart's CAPTION is printed under its image as well as its table, in Word.

A blind Timeline's on-screen notice ("…only your own coding…") is left out of the Canvas
export's image — in a shared file "your" would be whoever exported it — and the client sends
the scope for a reader as `chart_tables[mid].caption` (`canvas-export.ts::blindTimelineCaption`).
A table's `note` is printed under a TABLE only (a captured image carries its own); the caption
is what the image no longer carries, so Word prints it either way.
"""
import io
import json

from docx import Document

from app.database import SessionLocal
from app.routers.canvas import _MAX_TABLE_NOTE_CHARS, _decode_chart_tables
from app.services.canvas import create_canvas, create_theme
from app.services.canvas_export import ChartTable, export_canvas_docx
from tests.test_canvas_export import _PNG, _canvas_with_chart, client  # noqa: F401 (fixture)

CAPTION = "Shows only Alice’s coding: colleagues’ coding was hidden when this was exported."
TABLE = {"headers": ["Observation", "Code", "Marks"], "rows": [["Morning", "Rapport", "1"]]}


def _paragraphs(doc) -> list[str]:
    return [p.text for p in doc.paragraphs]


class TestTheRouterKeepsTheCaption:
    def test_a_valid_caption_is_kept_and_an_absent_one_reads_as_none(self):
        out = _decode_chart_tables({"5": {**TABLE, "caption": CAPTION}, "6": TABLE})
        assert out[5].caption == CAPTION
        assert out[6].caption == "" and out[6].rows == TABLE["rows"]     # control

    def test_a_non_string_caption_drops_the_entry(self):
        assert _decode_chart_tables({"5": {**TABLE, "caption": 3}, "6": {**TABLE, "caption": None}}) == {}

    def test_a_caption_over_the_cap_is_dropped_never_cut_and_the_table_stays(self):
        out = _decode_chart_tables({"5": {**TABLE, "caption": "x" * (_MAX_TABLE_NOTE_CHARS + 1)}})
        assert out[5].caption == "" and out[5].rows == TABLE["rows"] and not out[5].too_large

    def test_a_table_too_large_for_word_keeps_its_caption(self):
        wide = {"headers": ["h"] * 101, "rows": [], "caption": CAPTION}
        out = _decode_chart_tables({"5": wide})
        assert out[5].too_large and out[5].caption == CAPTION


class TestTheDocumentPrintsIt:
    def test_under_a_captured_image(self, db_session):
        p, canvas = _canvas_with_chart(db_session)
        doc = Document(export_canvas_docx(
            canvas, p.id, {5: _PNG}, {5: ChartTable(TABLE["headers"], TABLE["rows"], caption=CAPTION)},
        ))
        assert len(doc.inline_shapes) == 1
        assert CAPTION in _paragraphs(doc)
        assert not doc.tables                                            # the image, not the table

    def test_under_the_fallback_table_after_its_note(self, db_session):
        p, canvas = _canvas_with_chart(db_session)
        doc = Document(export_canvas_docx(
            canvas, p.id, None, {5: ChartTable(TABLE["headers"], TABLE["rows"], note="A note.", caption=CAPTION)},
        ))
        texts = _paragraphs(doc)
        assert texts.index("A note.") < texts.index(CAPTION)

    def test_no_caption_adds_nothing_under_an_image(self, db_session):
        p, canvas = _canvas_with_chart(db_session)
        bare = _paragraphs(Document(export_canvas_docx(
            canvas, p.id, {5: _PNG}, {5: ChartTable(TABLE["headers"], TABLE["rows"], note="A note.")},
        )))
        assert "A note." not in bare and CAPTION not in bare             # control: the note stays off an image


def test_the_posted_caption_reaches_the_document(client):  # noqa: F811
    """The pipeline's MOUTH: a `chart_tables` entry's `caption` reaches the Word file, under the image."""
    headers = {"X-CSRF-Token": client.get("/api/auth/status").json()["user"]["csrf_token"]}
    pid = client.post("/api/projects", json={"name": "P"}, headers=headers).json()["id"]
    db = SessionLocal()
    try:
        c = create_canvas(db, pid, "C")
        t = create_theme(db, c.id, "Findings")
        t.content = json.dumps({"type": "doc", "content": [
            {"type": "chart-embed", "attrs": {"materialId": 5, "title": "Timeline", "config": "{}"}},
        ]})
        db.commit()
        cid = c.id
    finally:
        db.close()
    import base64
    body = {
        "chart_images": {"5": base64.b64encode(_PNG).decode()},
        "chart_tables": {"5": {**TABLE, "caption": CAPTION}},
    }
    resp = client.post(f"/api/projects/{pid}/canvases/{cid}/export-docx", json=body, headers=headers)
    assert resp.status_code == 200, resp.text
    doc = Document(io.BytesIO(resp.content))
    assert len(doc.inline_shapes) == 1 and CAPTION in _paragraphs(doc)
