"""#1797 (a): an archive member that LIES about its size costs no more than it declares.

#1724's limits compared an entry's DECLARED size, on the premise (written in
`archive_safety.py`) that `zipfile` stops decompressing there. It does not: CPython
3.12's bare ``read()`` asks the decompressor for up to 1 GiB per call before cutting to
the declared size, and BZIP2/LZMA decompress with no bound at all. The audit measured
+1.2 GB for a 612 KB DEFLATE archive and for a 1,403-byte BZIP2 one, merely by being
chosen. The fixtures here are small versions — 64 MB of real content declared as 100
bytes — measured with `tracemalloc`: the old read allocates the 64 MB, the new one a
few KB before `zipfile`'s CRC check refuses it.
"""
import ast
import io
import json
import struct
import tracemalloc
import uuid
import zipfile
import zlib
from pathlib import Path

import pytest

from app.services import archive_safety as asafe
from tests.guard_support import app_files

DECLARED = 100
REAL_MB = 64
PEAK_CEILING = 8 * 1024 * 1024  # an eighth of the real content


def _lie_about(blob: bytearray, member: bytes, declared: int = DECLARED,
               crc: int | None = None) -> bytearray:
    """Patch ``member``'s uncompressed size (and, given ``crc``, its CRC) in its local
    header and its central entry."""
    i = blob.find(b"PK\x03\x04")
    while i != -1:
        name_len, extra_len = struct.unpack_from("<HH", blob, i + 26)
        if bytes(blob[i + 30:i + 30 + name_len]) == member:
            struct.pack_into("<I", blob, i + 22, declared)
            if crc is not None:
                struct.pack_into("<I", blob, i + 14, crc)
        i = blob.find(b"PK\x03\x04", i + 4)
    i = blob.find(b"PK\x01\x02")
    while i != -1:
        name_len = struct.unpack_from("<H", blob, i + 28)[0]
        if bytes(blob[i + 46:i + 46 + name_len]) == member:
            struct.pack_into("<I", blob, i + 24, declared)
            if crc is not None:
                struct.pack_into("<I", blob, i + 16, crc)
        i = blob.find(b"PK\x01\x02", i + 4)
    return blob


#: The first DECLARED bytes of `_archive`'s big member, whose CRC a careful liar
#: writes so that `zipfile`'s own check passes on the prefix (the 11-26c review).
_PREFIX = (b'{"pad":"' + b" " * DECLARED)[:DECLARED]


def _archive(members: dict[str, bytes], *, big: str, method=zipfile.ZIP_DEFLATED,
             lie: bool = True, prefix_crc: bool = False) -> bytes:
    """A ZIP whose member ``big`` holds REAL_MB of spaces, compressed with ``method``."""
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as zf:
        info = zipfile.ZipInfo(big)
        info.compress_type = method
        with zf.open(info, "w") as fh:
            fh.write(b'{"pad":"')
            chunk = b" " * (1 << 20)
            for _ in range(REAL_MB):
                fh.write(chunk)
            fh.write(b'"}')
        for name, data in members.items():
            zf.writestr(name, data)
    blob = bytearray(buf.getvalue())
    if not lie:
        return bytes(blob)
    crc = zlib.crc32(_PREFIX) if prefix_crc else None
    return bytes(_lie_about(blob, big.encode(), crc=crc))


def _peak(fn):
    tracemalloc.start()
    try:
        try:
            fn()
        except Exception as e:  # noqa: BLE001 — the refusal is asserted by the caller
            outcome = e
        else:
            outcome = None
        return tracemalloc.get_traced_memory()[1], outcome
    finally:
        tracemalloc.stop()


def _mmproject_members() -> dict[str, bytes]:
    out = {"project.json": json.dumps(
        {"project": {"name": "p", "project_uuid": str(uuid.uuid4())}}).encode()}
    for k in ("segments", "code_applications", "dataset_rows", "dataset_values", "row_scores"):
        out[f"{k}.jsonl"] = b""
    return out


# ── The whole-entry read ─────────────────────────────────────────────────────


def test_a_deflate_entry_that_understates_costs_only_what_it_declares():
    blob = _archive({}, big="manifest.json")
    zf = zipfile.ZipFile(io.BytesIO(blob))
    assert zf.getinfo("manifest.json").file_size == DECLARED

    peak, outcome = _peak(lambda: asafe.read_entry_bounded(
        zf, "manifest.json", limit=asafe.MAX_MANIFEST_ENTRY_BYTES))
    assert isinstance(outcome, zipfile.BadZipFile), outcome  # the CRC refusal
    assert peak < PEAK_CEILING, f"{peak / 2**20:.1f} MB for a {DECLARED}-byte entry"


def test_the_fixture_discriminates():
    """The same entry read the old way DOES allocate the real content — so the
    ceiling above is a measurement of the fix, not of the fixture."""
    zf = zipfile.ZipFile(io.BytesIO(_archive({}, big="manifest.json")))
    peak, outcome = _peak(lambda: zf.read("manifest.json"))
    assert isinstance(outcome, zipfile.BadZipFile)
    assert peak > REAL_MB * 2**20 // 2, f"only {peak / 2**20:.1f} MB — the fixture is too small"


def test_an_honest_entry_still_reads():
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as zf:
        zf.writestr("manifest.json", b'{"a": 1}')
    zf = zipfile.ZipFile(io.BytesIO(buf.getvalue()))
    assert asafe.read_entry_bounded(zf, "manifest.json", limit=1024) == b'{"a": 1}'


# ── Compression this app never writes ───────────────────────────────────────


@pytest.mark.parametrize("method", [zipfile.ZIP_BZIP2, zipfile.ZIP_LZMA])
def test_validating_a_project_file_refuses_bzip2_and_lzma(tmp_path, method):
    from app.services.project_portability import validate_project_file

    path = tmp_path / "liar.mmproject"
    path.write_bytes(_archive(_mmproject_members(), big="manifest.json", method=method))
    peak, outcome = _peak(lambda: validate_project_file(path))
    assert isinstance(outcome, asafe.ArchiveCompressionError) or (
        isinstance(outcome, ValueError) and "compressed in a way" in str(outcome)), outcome
    assert peak < PEAK_CEILING, f"{peak / 2**20:.1f} MB"


def test_importing_one_refuses_before_anything_is_read(db_session, tmp_path):
    from app.services.project_portability import import_project

    path = tmp_path / "liar.mmproject"
    members = {k: v for k, v in _mmproject_members().items() if k != "project.json"}
    members["manifest.json"] = json.dumps(
        {"format_type": "mmproject", "format_version": 8}).encode()
    path.write_bytes(_archive(members, big="project.json", method=zipfile.ZIP_BZIP2, lie=False))
    with pytest.raises(ValueError, match="compressed in a way"):
        import_project(db_session, path, tmp_path / "d", tmp_path / "m", user_id=1)


def test_a_streamed_member_is_covered_by_the_check_at_opening(db_session, tmp_path):
    """A `.jsonl` member is never read whole — `_ArchiveRows` streams it — so only the
    check where the archive is OPENED reaches it."""
    from app.services.project_portability import import_project

    members = {k: v for k, v in _mmproject_members().items() if k != "segments.jsonl"}
    members["manifest.json"] = json.dumps(
        {"format_type": "mmproject", "format_version": 8}).encode()
    path = tmp_path / "liar.mmproject"
    path.write_bytes(_archive(members, big="segments.jsonl", method=zipfile.ZIP_BZIP2,
                              lie=False))
    with pytest.raises(ValueError, match="segments.jsonl is compressed in a way"):
        import_project(db_session, path, tmp_path / "d", tmp_path / "m", user_id=1)


def test_a_backup_with_a_bzip2_member_is_damaged(tmp_path):
    from app.services.backup import BackupDamaged, validate_backup

    path = tmp_path / "auto_20260101_000000.mmbackup"
    path.write_bytes(_archive({"database.db": b""}, big="manifest.json",
                              method=zipfile.ZIP_BZIP2))
    peak, outcome = _peak(lambda: validate_backup(path))
    assert isinstance(outcome, BackupDamaged), outcome
    assert "compressed" in str(outcome)
    assert peak < PEAK_CEILING


# ── An Office file's parts ──────────────────────────────────────────────────


def test_a_word_part_that_understates_is_refused_before_python_docx_reads_it():
    from app.services.document_import import DOCX_UNREADABLE_MESSAGE, extract_text_from_docx

    blob = _archive({"[Content_Types].xml": b"<Types/>"}, big="word/document.xml")
    found = asafe.oversized_part(blob, limit=asafe.MAX_WORD_PART_BYTES)
    assert found == ("word/document.xml", asafe.UNREADABLE_PART)

    peak, outcome = _peak(lambda: extract_text_from_docx(blob))
    assert isinstance(outcome, ValueError) and str(outcome) == DOCX_UNREADABLE_MESSAGE
    assert peak < PEAK_CEILING, f"{peak / 2**20:.1f} MB"


@pytest.mark.parametrize("part", ["word/document.xml", "xl/sharedStrings.xml"])
def test_a_part_whose_crc_matches_the_prefix_it_declares_is_still_refused(part):
    """The careful liar: size AND CRC patched to describe the short prefix, so
    `zipfile`'s own read of it passes — and the library's bare read would decompress
    the whole 64 MB. The raw stream is proven instead (`_stream_ends_at`)."""
    blob = _archive({"[Content_Types].xml": b"<Types/>"}, big=part, prefix_crc=True)
    zf = zipfile.ZipFile(io.BytesIO(blob))
    assert zf.read(part) == _PREFIX, "precondition: the CRC really does pass on the prefix"
    answers: list = []
    peak, outcome = _peak(lambda: answers.append(
        asafe.oversized_part(blob, limit=asafe.MAX_WORKBOOK_PART_BYTES)))
    assert outcome is None, outcome
    assert answers == [(part, asafe.UNREADABLE_PART)]
    assert peak < PEAK_CEILING, f"{peak / 2**20:.1f} MB"


def test_the_proof_accepts_every_part_of_a_real_office_file(tmp_path):
    """Positive control for `_stream_ends_at` on files real libraries write."""
    import docx
    import openpyxl

    d = docx.Document()
    for i in range(200):
        d.add_paragraph(f"Paragraph {i} " * 20)
    out = io.BytesIO()
    d.save(out)
    wb = openpyxl.Workbook()
    for r in range(500):
        wb.active.append([f"text {r}", r, r * 1.5])
    xl = io.BytesIO()
    wb.save(xl)
    for blob in (out.getvalue(), xl.getvalue()):
        zf = zipfile.ZipFile(io.BytesIO(blob))
        assert all(asafe._stream_ends_at(blob, i) for i in zf.infolist())


# ── #1879: both directions of "ends at exactly its declared size" ────────────


def _one_part(payload: bytes, name: str = "word/document.xml") -> bytes:
    out = io.BytesIO()
    with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as zf:
        zf.writestr(name, payload)
    return out.getvalue()


def _raw_deflate_part(stream: bytes, payload: bytes, name: str = "word/document.xml") -> bytes:
    """A ZIP whose one DEFLATE member's raw stream is ``stream``, declaring ``payload``'s
    size and CRC — `zipfile` cannot write a stream of our choosing, so the member is
    written STORED and its headers are patched to say DEFLATE."""
    out = io.BytesIO()
    with zipfile.ZipFile(out, "w", zipfile.ZIP_STORED) as zf:
        zf.writestr(name, stream)
    blob = bytearray(out.getvalue())
    i = blob.find(b"PK\x03\x04")
    struct.pack_into("<H", blob, i + 8, zipfile.ZIP_DEFLATED)
    j = blob.find(b"PK\x01\x02")
    struct.pack_into("<H", blob, j + 10, zipfile.ZIP_DEFLATED)
    return bytes(_lie_about(blob, name.encode(), declared=len(payload),
                            crc=zlib.crc32(payload)))


@pytest.mark.parametrize("size", [2**20 + 8, 2 * 2**20 + 8, 3 * 2**20 + 40])
def test_an_honest_part_just_past_a_mib_boundary_is_proven(size):
    """#1879: the last capped step can consume the last input while zlib still HOLDS
    output, so the stream's end is reached only by asking again with no input. These
    sizes were refused before the drain (the audit: 421 of 3,606 sizes within ±300
    bytes of 1, 2 and 3 MiB) — the researcher was told an honest file was damaged."""
    blob = _one_part(b"\0" * size)
    info = zipfile.ZipFile(io.BytesIO(blob)).infolist()[0]
    assert info.file_size == size
    assert asafe._stream_ends_at(blob, info)
    assert asafe.oversized_part(blob, limit=asafe.MAX_WORD_PART_BYTES) is None


def test_a_part_that_declares_more_than_it_holds_is_refused():
    """The other direction of ``produced == file_size``: a header OVERSTATING its part
    (the audit's surviving mutant M7, ``produced <= file_size``, accepted this)."""
    payload = b"<w:document>" + b"x" * 5000 + b"</w:document>"
    blob = bytes(_lie_about(bytearray(_one_part(payload)), b"word/document.xml",
                            declared=len(payload) + 1000))
    info = zipfile.ZipFile(io.BytesIO(blob)).infolist()[0]
    assert info.file_size == len(payload) + 1000, "precondition: the header overstates"
    assert not asafe._stream_ends_at(blob, info)
    assert asafe.oversized_part(blob, limit=asafe.MAX_WORD_PART_BYTES) == (
        "word/document.xml", asafe.UNREADABLE_PART)


def test_a_stream_cut_short_is_refused():
    """A truncated stream never reaches its end, and the drain must not pretend it did."""
    payload = bytes(range(256)) * 4000
    comp = zlib.compressobj(9, zlib.DEFLATED, -zlib.MAX_WBITS)
    stream = comp.compress(payload) + comp.flush()
    blob = _raw_deflate_part(stream[: len(stream) // 2], payload)
    info = zipfile.ZipFile(io.BytesIO(blob)).infolist()[0]
    assert not asafe._stream_ends_at(blob, info)


def test_a_stream_holding_every_byte_but_no_end_is_refused():
    """Every declared byte is there but the final block never comes (a SYNC flush, not
    a FINISH): ``produced == file_size`` alone would accept it — ``eof`` is the half
    that refuses."""
    payload = b"<w:document>" + b"y" * 5000 + b"</w:document>"
    comp = zlib.compressobj(9, zlib.DEFLATED, -zlib.MAX_WBITS)
    stream = comp.compress(payload) + comp.flush(zlib.Z_SYNC_FLUSH)
    probe = zlib.decompressobj(-zlib.MAX_WBITS)
    assert probe.decompress(stream) == payload and not probe.eof, "precondition"
    blob = _raw_deflate_part(stream, payload)
    info = zipfile.ZipFile(io.BytesIO(blob)).infolist()[0]
    assert (info.file_size, info.compress_type) == (len(payload), zipfile.ZIP_DEFLATED)
    assert not asafe._stream_ends_at(blob, info)


def test_the_raw_member_builder_round_trips_a_whole_stream():
    """Positive control for ``_raw_deflate_part``: given a stream that DOES end, the
    proof accepts it — so the two refusals above are about their streams, not the builder."""
    payload = bytes(range(256)) * 4000
    comp = zlib.compressobj(9, zlib.DEFLATED, -zlib.MAX_WBITS)
    blob = _raw_deflate_part(comp.compress(payload) + comp.flush(), payload)
    info = zipfile.ZipFile(io.BytesIO(blob)).infolist()[0]
    assert zipfile.ZipFile(io.BytesIO(blob)).read(info) == payload
    assert asafe._stream_ends_at(blob, info)


def test_a_workbook_part_compressed_as_bzip2_is_refused():
    blob = _archive({}, big="xl/sharedStrings.xml", method=zipfile.ZIP_BZIP2, lie=False)
    assert asafe.oversized_part(blob, limit=asafe.MAX_WORKBOOK_PART_BYTES) == (
        "xl/sharedStrings.xml", asafe.UNREADABLE_PART)


def test_an_honest_office_file_passes(tmp_path):
    import docx

    d = docx.Document()
    d.add_paragraph("An honest paragraph.")
    out = io.BytesIO()
    d.save(out)
    assert asafe.oversized_part(out.getvalue(), limit=asafe.MAX_WORD_PART_BYTES) is None


# ── Every reading `zipfile.ZipFile(` asks the compression question ──────────


_ASKS = {"refuse_unsupported_compression", "unsupported_compression"}
#: Openers that need no question, each with its reason.
_EXEMPT = {
    # The question's own home: `oversized_part` asks it per part, inline.
    ("services/archive_safety.py", "oversized_part"),
}


def _opens_for_reading(call: ast.Call) -> bool:
    mode = call.args[1] if len(call.args) > 1 else next(
        (k.value for k in call.keywords if k.arg == "mode"), None)
    if mode is None:
        return True
    return not (isinstance(mode, ast.Constant) and mode.value in ("w", "a", "x"))


def _openers(tree: ast.AST):
    for fn in ast.walk(tree):
        if not isinstance(fn, (ast.FunctionDef, ast.AsyncFunctionDef)):
            continue
        opens = [
            n for n in ast.walk(fn)
            if isinstance(n, ast.Call) and isinstance(n.func, ast.Attribute)
            and n.func.attr == "ZipFile" and _opens_for_reading(n)
        ]
        if opens:
            asks = any(
                isinstance(n, ast.Call) and getattr(n.func, "id", getattr(n.func, "attr", None))
                in _ASKS for n in ast.walk(fn)
            )
            yield fn.name, asks


def test_every_archive_opened_for_reading_asks_the_compression_question():
    root = Path(app_files(floor=150)[0]).parents[0]
    while root.name != "app":
        root = root.parent
    found: dict[tuple[str, str], bool] = {}
    for path in app_files(floor=150):
        rel = path.relative_to(root).as_posix()
        for name, asks in _openers(ast.parse(path.read_text())):
            found[(rel, name)] = asks
    assert len(found) >= 8, sorted(found)  # the walk sees the openers
    assert ("services/project_portability.py", "import_project") in found
    missing = sorted(k for k, asks in found.items() if not asks and k not in _EXEMPT)
    assert not missing, (
        f"these functions open an archive for reading without asking "
        f"`refuse_unsupported_compression`: {missing}")


def test_the_scan_discriminates():
    planted = ast.parse(
        "def a(p):\n    with zipfile.ZipFile(p) as zf:\n        zf.read('x')\n"
        "def b(p):\n    with zipfile.ZipFile(p, 'r') as zf:\n"
        "        refuse_unsupported_compression(zf)\n"
        "def c(p):\n    with zipfile.ZipFile(p, 'w') as zf:\n        pass\n"
    )
    assert dict(_openers(planted)) == {"a": False, "b": True}
