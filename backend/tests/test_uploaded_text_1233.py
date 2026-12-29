"""#1233 — every import reads the text files people actually have.

A CSV saved the usual way from Excel on Windows is Windows text (cp1252), not UTF-8. With an
accent or a curly apostrophe in it the dataset and the transcript import refused the file, in
sentences that named neither the fault nor the way out; a `.txt` document in the same encoding
was accepted with its quotation marks and dashes turned into invisible characters.

`services/uploaded_text.py::read_uploaded_text` is now the one place bytes become text. The
first half here is that function; the second enters at every HTTP door, in every encoding, and
asserts on the WORDS that came out — a 200 holding wrong letters is the document door's old
defect, and a status check alone would have passed it.
"""

from __future__ import annotations

import ast
import csv
import io
import json
import re

import pytest

from app.services.uploaded_text import (
    WORDS_TO_CHECK, TextFile, UnreadableTextError, read_uploaded_text, windows_text_note,
)
from tests.guard_support import APP_DIR, BACKEND_DIR, app_files
from tests.test_merge_brings_back import client, ok  # noqa: F401
from tests.test_replaced_names_2052 import _project, _q

WORDS = "Café, it’s – “fine”"
UTF16_LE_MARK, UTF16_BE_MARK = b"\xff\xfe", b"\xfe\xff"


def utf16(text: str, *, big: bool = False, mark: bool = True) -> bytes:
    codec, sign = ("utf-16-be", UTF16_BE_MARK) if big else ("utf-16-le", UTF16_LE_MARK)
    return (sign if mark else b"") + text.encode(codec)


ENCODINGS = {
    "utf-8 CONTROL": lambda t: t.encode("utf-8"),
    "utf-8 with a mark": lambda t: t.encode("utf-8-sig"),
    "windows": lambda t: t.encode("cp1252"),
    "utf-16 little": utf16,
    "utf-16 big": lambda t: utf16(t, big=True),
    "utf-16 without a mark": lambda t: utf16(t, mark=False),
}


def read(raw: bytes, kind: TextFile = TextFile.CSV):
    return read_uploaded_text(raw, kind)


# ── The one reader ───────────────────────────────────────────────────────────


class TestReading:
    @pytest.mark.parametrize("encode", ENCODINGS.values(), ids=ENCODINGS)
    def test_the_words_come_out_as_written(self, encode):
        text = f"Name,Comment\r\nZoë,{WORDS}\r\n"
        assert read(encode(text)).text == text

    @pytest.mark.parametrize("name", [n for n in ENCODINGS if n != "windows"])
    def test_only_a_windows_reading_asks_for_a_check(self, name):
        """The other encodings say what they are, so there is nothing to ask."""
        assert read(ENCODINGS[name](WORDS)).words_to_check == []

    def test_plain_letters_are_nobody_s_question(self):
        assert read(b"Name,Age\nAna,34\n") == read("Name,Age\nAna,34\n".encode("utf-8-sig"))
        assert read(b"").text == ""

    @pytest.mark.parametrize("mark, codec", [
        (b"\xff\xfe\x00\x00", "utf-32-le"), (b"\x00\x00\xfe\xff", "utf-32-be"),
    ])
    def test_utf_32_is_not_taken_for_utf_16(self, mark, codec):
        """Its little-endian mark BEGINS with UTF-16's."""
        assert read(mark + WORDS.encode(codec)).text == WORDS

    def test_a_mac_file_reads_with_wrong_letters_and_the_words_show_it(self):
        """Nearly any bytes read as Windows text, so a file from another system comes in with
        wrong letters and no error. The words are what lets the researcher see that."""
        got = read("Comment\nit’s a résumé\n".encode("mac_roman"))
        assert got.words_to_check == ["itÕs", "rŽsumŽ"]


class TestTheWordsToCheck:
    def test_each_different_letter_first_then_the_next_words(self):
        """"José" is after "señor" though it comes before it: é is shown by "Café" already."""
        raw = "id,said\n1,Café and more café\n2,it’s José\n3,señor\n".encode("cp1252")
        assert read(raw).words_to_check == ["Café", "señor", "it’s", "José"]

    def test_there_are_only_a_few(self):
        raw = " ".join(f"w{c}w" for c in "àáâãäåæçèéêë").encode("cp1252")
        assert len(read(raw).words_to_check) == WORDS_TO_CHECK

    def test_a_late_letter_is_shown_though_the_file_opens_with_many_others(self):
        raw = ("é1 é2 é3 é4 é5 é6 " * 500 + "señor").encode("cp1252")
        assert "señor" in read(raw).words_to_check

    def test_quotation_marks_and_dashes_do_not_crowd_out_the_words(self):
        raw = "The staff were “very kind” – at the café\n".encode("cp1252")
        assert read(raw).words_to_check == ["café"]

    def test_with_nothing_but_marks_the_words_around_one_are_shown(self):
        """"–" on its own is not a word anyone can check."""
        assert read("a,fine – really\n".encode("cp1252")).words_to_check == ["fine – really"]
        assert read("were “very kind”\n".encode("cp1252")).words_to_check == ["were “very kind”"]
        assert read("–\n".encode("cp1252")).words_to_check == ["–"]

    def test_brackets_and_full_stops_are_left_off(self):
        assert read("(at the café).\n".encode("cp1252")).words_to_check == ["café"]

    def test_a_space_that_cannot_be_seen_is_not_a_word_to_check(self):
        """0xA0, the space that does not break, which spreadsheets pick up from web pages."""
        got = read(b"Name,Age\nAna\xa0Maria,34\n")
        assert got.text == "Name,Age\nAna\u00a0Maria,34\n"
        assert got.words_to_check == []

    def test_a_long_run_is_cut_rather_than_filling_the_page(self):
        (word,) = read(("x" * 5000 + "é" + "y" * 5000).encode("cp1252")).words_to_check
        assert "é" in word and len(word) < 100


class TestRefusing:
    @pytest.mark.parametrize("raw", [
        b"Name\n\x81\x8d\n",                               # bytes Windows text has no letter for
        b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1\x00\x00\x00",   # an old Excel workbook, renamed
        "Имя,Возраст\n".encode("utf-16-le"),               # UTF-16, unmarked and not Latin
        b"\xff\xfeN",                                      # half a UTF-16 letter
    ], ids=["no-such-letter", "xls", "utf16-cyrillic-unmarked", "utf16-cut"])
    def test_it_says_what_is_wrong_and_what_to_do(self, raw):
        with pytest.raises(UnreadableTextError) as csv_refusal:
            read(raw)
        assert str(csv_refusal.value) == (
            "The letters in this file could not be read. "
            "Save the original as CSV UTF-8 and choose that file.")
        with pytest.raises(UnreadableTextError) as text_refusal:
            read(raw, TextFile.TEXT)
        assert "Save the original as UTF-8 text" in str(text_refusal.value)

    def test_a_damaged_UTF_8_file_is_not_read_as_Windows_text(self):
        """One bad byte in a UTF-8 file: read as Windows text, EVERY accent in it would come out
        as two wrong letters. The line is what the researcher needs."""
        raw = "Name\nCafé\nZoë\nNiño\n".encode() + b"Jos\xe9\n"
        with pytest.raises(UnreadableTextError, match="Line 5 ") as exc:
            read(raw)
        assert "UTF-8" in str(exc.value)

    @pytest.mark.parametrize("codec", ["utf-8", "cp1252"])
    def test_CONTROL_one_stray_zero_in_a_long_file_still_reads(self, codec):
        """It imported before this reader, and one byte is no reason to refuse a survey."""
        text = "Name,Age\n" + "Zoë,34\n" * 50 + "Bo\0,41\n"
        assert read(text.encode(codec)).text == text

    def test_CONTROL_a_windows_file_that_happens_to_hold_a_UTF_8_pair_is_still_windows(self):
        """"Ã©" typed on purpose, in a file whose other letters are Windows text."""
        raw = "note,said\n1,Ã©\n2,Café\n3,Zoë\n".encode("cp1252")
        assert read(raw).text == "note,said\n1,Ã©\n2,Café\n3,Zoë\n"


def test_the_note_is_said_for_a_windows_reading_and_for_nothing_else():
    note = windows_text_note(read("Café, it’s\n".encode("cp1252")), TextFile.TEXT)
    assert note.startswith("This file was read as Windows text.")
    assert "Café" in note and "it’s" in note and "UTF-8" in note
    assert windows_text_note(read(b"Ana\n"), TextFile.TEXT) is None


def test_the_pages_say_the_same_words_as_the_note():
    """Four pages build the notice themselves, once for all their files; two print this
    sentence. A researcher sees both, so the words are held together here."""
    source = (BACKEND_DIR.parent / "frontend/src/components/WindowsTextNotice.tsx").read_text(
        encoding="utf-8")
    read_as, check = (re.search(rf"const {name} = '([^']+)'", source).group(1)
                      for name in ("READ_AS", "CHECK_THESE"))
    windows = read("Café\n".encode("cp1252"))
    for kind, saved_as in ((TextFile.CSV, "CSV UTF-8"), (TextFile.TEXT, "UTF-8 text")):
        assert windows_text_note(windows, kind) == (
            f"This file was {read_as}. {check}: Café. "
            f"If any are wrong, save the original as {saved_as} and choose that file.")
        assert f"'{saved_as}'" in source
    assert "If any are wrong, save the {plural(read.length, 'original', 'originals')} as" in source


# ── Every door, in every encoding ────────────────────────────────────────────


def _csv(*rows) -> str:
    out = io.StringIO()
    csv.writer(out, lineterminator="\r\n").writerows(rows)
    return out.getvalue()


DATASET = _csv(["Name", "Comment"], ["Zoë", WORDS], ["Ana", "ok"])
TRANSCRIPT = _csv(["Speaker", "Text"], ["Zoë", WORDS], ["Ana", "ok"])
SUBTITLES = f"1\n00:00:01,000 --> 00:00:04,000\nZoë: {WORDS}\n\n2\n00:00:05,000 --> 00:00:08,000\nAna: ok\n"
DOCUMENT = f"First.\n\nZoë said {WORDS}\n"
CODE = "Café – it’s"


class Doors:
    """Each door takes an encoder and returns everything it read, as one string."""

    def __init__(self, k):
        self.k, self.pid = k, _project(k)
        self.base = f"/api/projects/{self.pid}"

    def post(self, path, name, raw, field="file", **data):
        return self.k.c.post(f"{self.base}{path}", data=data, headers=self.k.H,
                             files={field: (name, raw, "application/octet-stream")})

    def dataset_describe(self, enc):
        return self.post("/datasets/preview-columns", "d.csv", enc(DATASET))

    def dataset_preview(self, enc):
        return self.post("/datasets/preview", "d.csv", enc(DATASET))

    def dataset_import(self, enc):
        cfg = {"name": "D", "column_configs": [
            {"column_index": i, "column_type": "open_text", "column_text": t}
            for i, t in enumerate(("Name", "Comment"))]}
        return self.post("/datasets/import", "d.csv", enc(DATASET), import_config=json.dumps(cfg))

    def _target(self):
        """An empty-handed dataset with the file's columns, plus their ids."""
        raw = _csv(["Name", "Comment"], ["Bo", "earlier"]).encode()
        cfg = {"name": "D", "column_configs": [
            {"column_index": i, "column_type": "open_text", "column_text": t}
            for i, t in enumerate(("Name", "Comment"))]}
        did = ok(self.post("/datasets/import", "d.csv", raw, import_config=json.dumps(cfg)))["dataset_id"]
        return did, [i for (i,) in _q(
            f"SELECT id FROM dataset_columns WHERE dataset_id = {did} ORDER BY sequence_order")]

    def append_preview(self, enc):
        did, _ = self._target()
        return self.post(f"/datasets/{did}/append-preview", "d.csv", enc(DATASET))

    def append_import(self, enc):
        did, cols = self._target()
        cfg = {"column_mapping": [{"csv_column_index": i, "column_id": c} for i, c in enumerate(cols)]}
        return self.post(f"/datasets/{did}/append-import", "d.csv", enc(DATASET),
                         import_config=json.dumps(cfg))

    def transcript_preview(self, enc):
        return self.post("/conversations/preview", "t.csv", enc(TRANSCRIPT))

    def _transcript(self, name, raw):
        cfg = {"name": "T", "column_mapping": {"speaker": "Speaker", "text": "Text"},
               "speaker_mappings": [{"original_label": n, "normalized_name": n} for n in ("Zoë", "Ana")]}
        return self.post("/conversations/import", name, raw, import_config=json.dumps(cfg))

    def transcript_import(self, enc):
        return self._transcript("t.csv", enc(TRANSCRIPT))

    def subtitle_preview(self, enc):
        return self.post("/conversations/preview", "t.srt", enc(SUBTITLES))

    def subtitle_import(self, enc):
        return self._transcript("t.srt", enc(SUBTITLES))

    def document_preview(self, enc):
        return self.post("/documents/upload-preview", "d.txt", enc(DOCUMENT))

    def document_import(self, enc):
        return self.post("/documents/import", "d.txt", enc(DOCUMENT))

    def _observation(self):
        return ok(self.k.c.post(f"{self.base}/observations", json={"name": "Visit"},
                                headers=self.k.H))["id"]

    def cues_preview(self, enc):
        return self.post(f"/observations/{self._observation()}/segmentation/preview", "c.srt",
                         enc(SUBTITLES), field="cue_file", mode="cue_list")

    def cues_cut(self, enc):
        return self.post(f"/observations/{self._observation()}/segmentation/cut", "c.srt",
                         enc(SUBTITLES), field="cue_file", mode="cue_list")


# Where each door leaves what it read: its answer, or the table it wrote.
DOORS = {
    "dataset_describe": None,
    "dataset_preview": None,
    "dataset_import": "SELECT value_text FROM dataset_values",
    "append_preview": None,
    "append_import": "SELECT value_text FROM dataset_values",
    "transcript_preview": None,
    "transcript_import": "SELECT text FROM segments",
    "subtitle_preview": None,
    "subtitle_import": "SELECT text FROM segments",
    "document_preview": None,
    "document_import": "SELECT text FROM segments",
    "cues_preview": None,
    "cues_cut": "SELECT text FROM segments",
}


@pytest.mark.parametrize("door", DOORS)
def test_every_door_reads_every_encoding(client, door):  # noqa: F811
    """One app per door, not one per encoding (each start costs over a second), so an import
    must add exactly ONE more passage holding the words: an earlier one cannot stand in."""
    query, wrong = DOORS[door], {}

    def held():
        return sum(WORDS in (t or "") for (t,) in _q(query))

    for name, encode in ENCODINGS.items():
        before = held() if query else 0
        resp = getattr(Doors(client), door)(encode)
        read_right = resp.status_code == 200 and (
            held() == before + 1 if query else WORDS in json.dumps(resp.json(), ensure_ascii=False))
        if not read_right:
            wrong[name] = resp.text[:200]
    assert wrong == {}


#: Where each door says it. The imports whose page has already said it are not here.
SAYS = {
    "dataset_preview": "words_to_check",
    "append_preview": "words_to_check",
    "transcript_preview": "words_to_check",
    "subtitle_preview": "words_to_check",
    "document_preview": "warnings",
    "document_import": "warnings",
    "cues_preview": "warnings",
    "cues_cut": "warnings",
}


def test_a_door_that_read_windows_text_says_so_and_no_other_reading_does(client):  # noqa: F811
    doors = Doors(client)

    def said(door, encoding):
        return any("Zoë" in s for s in ok(getattr(doors, door)(ENCODINGS[encoding]))[SAYS[door]])

    assert {door: said(door, "windows") for door in SAYS} == dict.fromkeys(SAYS, True)
    for encoding in ("utf-8 CONTROL", "utf-16 little"):
        assert {door: said(door, encoding) for door in SAYS} == dict.fromkeys(SAYS, False)


def test_the_subtitle_note_is_said_in_one_place(client):  # noqa: F811
    """The transcript page has a place for it; the subtitle notice must not say it again."""
    body = ok(Doors(client).subtitle_preview(ENCODINGS["windows"]))
    assert body["subtitle"]["warnings"] == []


UNREADABLE = b"\x81\x8d,\x81\n1,2\n"


def test_every_door_refuses_with_what_is_wrong_and_what_to_do(client):  # noqa: F811
    doors, wrong = Doors(client), {}
    for door in DOORS:
        resp = getattr(doors, door)(lambda _t: UNREADABLE)
        # One document per request, so its import answers 200 with the file's own error.
        status, key = (200, "error") if door == "document_import" else (
            422 if door == "document_preview" else 400, "detail")
        said = resp.json().get(key) or ""
        if resp.status_code != status or not (
                "could not be read" in said and "Save the original as" in said and "UTF-8" in said):
            wrong[door] = (resp.status_code, resp.text[:200])
    assert wrong == {}


class TestTheCodingDoor:
    """A coding file names codes and coders; a wrong letter there matches nothing."""

    def _setup(self, k):
        doors = Doors(k)
        ok(k.c.post(f"{doors.base}/codes", json={"name": CODE}, headers=k.H))
        ok(doors.document_import(ENCODINGS["utf-8 CONTROL"]))
        ((unit,),) = _q("SELECT uuid FROM segments WHERE sequence_order = 0")
        return doors, _csv(["unit_id", "coder", "code"], [unit, "Zoë", CODE])

    def test_the_code_is_found_in_every_encoding(self, client):  # noqa: F811
        doors, text = self._setup(client)
        for name, encode in ENCODINGS.items():
            body = ok(doors.post("/code-applications/import/preview", "c.csv", encode(text),
                                 target_kind="segments"))
            assert body["codes_matched"] == 1, name
            assert [c["name"] for c in body["coders"]] == ["Zoë"], name

    def test_it_says_so(self, client):  # noqa: F811
        doors, text = self._setup(client)

        def words(name):
            return ok(doors.post("/code-applications/import/preview", "c.csv",
                                 ENCODINGS[name](text), target_kind="segments"))["words_to_check"]

        assert "Zoë" in words("windows")
        assert words("utf-8 CONTROL") == []


# ── No door decodes for itself ───────────────────────────────────────────────


#: `.decode(` that is not an uploaded text file: the app's own formats and its own headers.
OWN_BYTES = {
    "routers/helpers.py", "routers/project_portability.py", "services/codebook_exchange.py",
    "services/project_portability.py",
    "services/windows_text_repair.py",  # #2104: asks which way 1.9.0 read a kept file; keeps no text
}


def _decoding_modules() -> set[str]:
    return {
        path.relative_to(APP_DIR).as_posix()
        for path in [*app_files("routers", floor=30), *app_files("services", floor=80)]
        for node in ast.walk(ast.parse(path.read_text(encoding="utf-8")))
        if isinstance(node, ast.Call) and isinstance(node.func, ast.Attribute)
        and node.func.attr == "decode"
    }


def test_no_import_turns_bytes_into_text_by_itself():
    found = _decoding_modules()
    assert "services/uploaded_text.py" in found  # the scan sees the one it must
    assert found - OWN_BYTES == {"services/uploaded_text.py"}
