"""Shared safety checks for every archive we ingest — `.mmproject` and `.mmbackup`.

TWO surfaces accept a ZIP from outside this install (`project_portability.py` for
`.mmproject`, `backup.py` for `.mmbackup`), and both are files researchers routinely
mail each other, drop in shared drives, and hand to a colleague to code. They had
drifted: a bypassable path guard in one, no guard at all in the other, and no
expansion cap in either.

Keeping the two checks HERE, rather than inline at each call site, is the point of
the module — the policy has to mean the same thing on both surfaces, and the next
ingest surface should not have to rediscover it.

── Why containment, not pattern-matching (#688) ────────────────────────────────
`project_portability.py` guarded with::

    if name.startswith("/") or ".." in name:   # bypassable

That passes ``documents/1/C:/evil.txt``, and ``pathlib`` DROPS THE BASE when joined
onto a drive-qualified or UNC segment::

    PureWindowsPath('C:/Users/me/AppData/MixedMeasures/documents/7') / 'C:/evil.txt'
      -> WindowsPath('C:/evil.txt')                  <-- base discarded
    PurePosixPath('/home/me/.mm/documents/7')        / 'C:/evil.txt'
      -> PosixPath('/home/me/.mm/documents/7/C:/evil.txt')   <-- POSIX is fine

So on Windows a crafted `.mmproject` was a write-anywhere primitive. UNC
(``//server/share/...``) escapes the same way. The guard was genuinely load-bearing
there because extraction uses ``zf.open()`` + a manual join, which bypasses CPython's
own member sanitisation (``zf.extract`` applies it; ``zf.open`` does not).

Resolving both sides and asking "is the target still under the base?" subsumes the
old checks, covers drive letters, UNC, symlink-ish tricks and normalisation quirks in
one place — and stops rejecting legitimate names that merely CONTAIN ``..``
(``interview..final.wav`` was refused before).

⚠️ The check must run against the SAME path that gets opened for writing. That is why
`project_portability._extract_zip_member` calls it internally rather than each of its
three call sites doing so — a fourth call site cannot forget what it never has to
remember.

── Why an expansion cap (#696) ────────────────────────────────────────────────
``MAX_UPLOAD_SIZE`` caps the ARCHIVE, not what it expands to. Extraction streams in
1 MiB chunks so MEMORY is bounded (#567 made that deliberate), but disk is not: a
modest archive can expand to fill the volume. `.mmbackup` restore had no cap of any
kind. The `#550` staging design is careful about failure ATOMICITY — an ENOSPC
aborts with the install untouched — but "aborts cleanly after filling the disk" is
still exhaustion.

The cap reads the ZIP's own declared sizes, so it refuses BEFORE writing a byte.
That is deliberately advisory-input: a lying header cannot make us write MORE than
the real content, only less, so trusting it fails safe.
"""

from __future__ import annotations

from pathlib import Path
import zipfile

# Generous enough that no honest project or backup hits it, small enough that a
# zip bomb cannot fill a research laptop. `.mmproject`/`.mmbackup` payloads are
# dominated by media, which is already capped at 4 GB per recording upstream.
MAX_ARCHIVE_EXPANDED_BYTES = 20 * 1024 * 1024 * 1024  # 20 GB


class ArchiveMemberEscapesError(ValueError):
    """A member would be written outside the directory it was meant to land in."""


class ArchiveTooLargeError(ValueError):
    """The archive's declared expanded size exceeds the cap."""


# ── Memory: a limit per entry that is READ WHOLE (#1724) ────────────────────────────
# The 20 GB cap above protects the DISK, and extraction streams, so memory is bounded
# THERE. It is not bounded where an entry is read into memory in one piece —
# `json.loads(zf.read("manifest.json"))` — or handed to a library that does the same
# (python-docx reads every part of a Word file; openpyxl reads a whole cell's text).
# MEASURED (the 2026-11-20 audit's probe): a 1 MB `.mmproject` declaring a 1 GB
# manifest took validation from 71 MB to 2,122 MB, merely by being chosen; a 1 MB Word
# file and a 1 MB workbook did the same.
#
# Each limit below is checked against the entry's DECLARED size before a byte is read,
# and then against the bytes the read actually PRODUCES.
#
# 🔴 #1797 — the declared size is the FILE's own claim, and `zipfile` does NOT stop at
# it. This comment said it did; measured on CPython 3.12, `zf.read()` asks the
# decompressor for up to 1 GiB per call (`MAX_N`) and only then cuts the result to the
# declared size, so a 612 KB DEFLATE member declaring 100 bytes cost 1.2 GB before its
# CRC check failed — and a BZIP2 or LZMA member decompresses with no bound at all
# (1,403 bytes, the same 1.2 GB). Three changes make the limits real:
#   - a member compressed any way but STORED or DEFLATED is refused before any read
#     (`refuse_unsupported_compression`) — this app and Office write only those two;
#   - a whole entry is read as `zf.open(name).read(limit + 1)`, which hands the
#     decompressor a bound, and the REAL length is checked (`read_entry_bounded`);
#   - an Office file's parts are measured by decompressing them in bounded chunks
#     before the library opens the file (`oversized_part`), never by their headers.
#
# The numbers, and the largest honest entry measured on 2026-11-20 across this repo's
# 2,004 project files, 38 Word files and 4 workbooks:
#   manifest.json        1 MB    (largest real: 1.2 KB, a backup's)
#   merge_preview.json  64 MB    (a codebook and its coders; largest real: under 0.1 MB)
#   project.json         1 GB    (largest real: 494 MB — GSS in the pre-v7 format,
#                                 where every data-scaled entity sat inside it)
#   a Word file's parts 256 MB each (largest real: 0.4 MB; the upload limit is 50 MB)
#   a workbook's parts  512 MB each (largest real: a 102 MB sheet — GSS, near the
#                                 4,000,000-cell cap)
MAX_MANIFEST_ENTRY_BYTES = 1 * 1024 * 1024
MAX_MERGE_PREVIEW_ENTRY_BYTES = 64 * 1024 * 1024
MAX_PROJECT_JSON_ENTRY_BYTES = 1024 * 1024 * 1024
MAX_WORD_PART_BYTES = 256 * 1024 * 1024
MAX_WORKBOOK_PART_BYTES = 512 * 1024 * 1024


class ArchiveEntryTooLargeError(ArchiveTooLargeError):
    """One entry declares more than may be read into memory at once."""


class ArchiveCompressionError(ValueError):
    """A member is compressed a way this app never writes (#1797)."""


#: The compression methods this app writes (`ZIP_DEFLATED`, and `ZIP_STORED` for a
#: member the writer chose not to compress) and the ones Office uses. Python's
#: `zipfile` also reads BZIP2 and LZMA, and decompresses them without a bound.
SUPPORTED_COMPRESSION = frozenset({zipfile.ZIP_STORED, zipfile.ZIP_DEFLATED})

#: How much one bounded read asks the decompressor for while a part is measured.
_MEASURE_CHUNK = 1 << 20


def _size_words(n: int) -> str:
    if n >= 1024 ** 3:
        return f"{n / 1024 ** 3:.1f} GB"
    return f"{n / 1024 ** 2:.0f} MB" if n >= 1024 ** 2 else f"{n / 1024:.0f} KB"


def unsupported_compression(zf: zipfile.ZipFile) -> str | None:
    """The first member compressed a way outside ``SUPPORTED_COMPRESSION``, or None.

    Reads only the central directory, which `zipfile` has already parsed on open.
    """
    for info in zf.infolist():
        if info.compress_type not in SUPPORTED_COMPRESSION:
            return info.filename
    return None


def refuse_unsupported_compression(zf: zipfile.ZipFile) -> None:
    """Raise ``ArchiveCompressionError`` before any member of ``zf`` is read (#1797).

    Asked where an archive from outside is OPENED — every member read afterwards goes
    through the same ``zf``, so one check covers the whole reads, the streamed
    `.jsonl` members and the extraction. ``tests/test_archive_reads_bounded_1797.py``
    holds every reading ``zipfile.ZipFile(`` in the app to asking it.
    """
    name = unsupported_compression(zf)
    if name is not None:
        raise ArchiveCompressionError(
            f"This file can't be read: its part {name} is compressed in a way Mixed "
            "Measures never writes. The file may be damaged or not one Mixed Measures "
            "made. Nothing was read from it."
        )


def _too_large(name: str, size_words: str, limit: int) -> ArchiveEntryTooLargeError:
    return ArchiveEntryTooLargeError(
        f"This file can't be read: its {name} would take {size_words} of memory, and "
        f"the most this version reads is {_size_words(limit)}. The file may be damaged "
        "or not one Mixed Measures made. Nothing was imported."
    )


def read_entry_bounded(zf: zipfile.ZipFile, name: str, *, limit: int) -> bytes:
    """An entry read WHOLE, never decompressing past its declared size.

    The one way an archive entry is read whole into memory. Refused when the entry
    DECLARES more than ``limit`` or is compressed a way this app never writes; then
    read as ``open().read(file_size + 1)``. That bound is the point (#1797):
    `zipfile` returns no more than the declared size, but a bare ``read()`` asks the
    decompressor for up to 1 GiB first; given a bound it decompresses no more than it
    was asked for. A header that UNDERSTATES its entry therefore costs at most the
    size it declared: it ends in `zipfile`'s CRC refusal (a ``BadZipFile``, which every
    caller already answers) — or, when the header carries the CRC of that short prefix,
    in the prefix alone, which the caller's own parser then reads as it would any
    damaged entry. The cost is bounded either way; the content is the file's word. A
    ``KeyError`` for a missing entry passes through unchanged, as ``zf.read`` raises it.
    """
    info = zf.getinfo(name)
    if info.compress_type not in SUPPORTED_COMPRESSION:
        refuse_unsupported_compression(zf)
    if info.file_size > limit:
        raise _too_large(name, _size_words(info.file_size), limit)
    with zf.open(info) as fh:
        return fh.read(info.file_size + 1)


#: ``oversized_part``'s size for a part that cannot be read safely: compressed a way
#: Office never writes, or one whose content does not match its header.
UNREADABLE_PART = -1


#: The input slice fed to the decompressor while a part is proven (keeps each
#: ``unconsumed_tail`` copy small, whatever the compression ratio).
_PROVE_INPUT_CHUNK = 1 << 16


def _stream_ends_at(content: bytes, info: zipfile.ZipInfo) -> bool:
    """Does ``info``'s compressed stream hold EXACTLY its declared size, no more?

    #1797: a header can understate a part AND carry the CRC of the short prefix it
    declares, which `zipfile`'s own read then accepts — so the proof is made on the
    member's RAW bytes: a STORED part's compressed size must equal its declared size;
    a DEFLATE part is decompressed in bounded steps, refused the moment it produces
    more than it declared, and must reach its end-of-stream with exactly that many
    bytes. Encrypted parts are refused. Costs at most the declared size in CPU and one
    output step in memory.
    """
    import struct
    import zlib

    if info.flag_bits & 0x1:
        return False
    start = info.header_offset
    if content[start:start + 4] != b"PK\x03\x04":
        return False
    name_len, extra_len = struct.unpack_from("<HH", content, start + 26)
    data_start = start + 30 + name_len + extra_len
    raw = memoryview(content)[data_start:data_start + info.compress_size]
    if len(raw) != info.compress_size:
        return False
    if info.compress_type == zipfile.ZIP_STORED:
        return info.compress_size == info.file_size
    decompressor = zlib.decompressobj(-zlib.MAX_WBITS)
    produced = 0
    try:
        for offset in range(0, len(raw), _PROVE_INPUT_CHUNK):
            pending = raw[offset:offset + _PROVE_INPUT_CHUNK]
            while pending:
                produced += len(decompressor.decompress(pending, _MEASURE_CHUNK))
                if produced > info.file_size:
                    return False
                pending = decompressor.unconsumed_tail
            if decompressor.eof:
                break
        # #1879: a step capped at `_MEASURE_CHUNK` can consume the last input while
        # zlib still HOLDS output, so `eof` is not reached until it is asked again —
        # with no input, in bounded steps, until the stream ends or yields nothing.
        # Without this drain an honest, highly compressible part just past a MiB
        # boundary read as one that does not end where it says.
        while not decompressor.eof:
            held = decompressor.decompress(b"", _MEASURE_CHUNK)
            if not held:
                break
            produced += len(held)
            if produced > info.file_size:
                return False
    except zlib.error:
        return False
    return decompressor.eof and produced == info.file_size


def oversized_part(content: bytes, *, limit: int) -> tuple[str, int] | None:
    """The first part of an Office file (a ZIP) too large or unsafe to open, or None.

    For the files a LIBRARY opens (python-docx, openpyxl), whose own read of a part is
    a bare ``read()`` — up to 1 GiB decompressed per call however small the part
    claims to be (#1797). Asked before the library sees the bytes, so each part is
    checked three ways: compressed STORED or DEFLATED (else ``UNREADABLE_PART``); a
    declared size within ``limit``; and its compressed stream PROVEN to hold exactly
    the declared size (``_stream_ends_at`` — a header that understates its part is
    ``UNREADABLE_PART``, even when it carries the CRC of the prefix it declares).
    Content that is not a ZIP at all answers None, so the library's own refusal still
    speaks for it. ⚠️ Every part is decompressed once, those the library never opens
    included; the cost is bounded by the declared sizes, which are not summed against
    a cap of their own (#1797's open (b)).
    """
    import io

    try:
        zf = zipfile.ZipFile(io.BytesIO(content))
        infos = zf.infolist()
    except (zipfile.BadZipFile, OSError, ValueError, EOFError):
        return None
    for info in infos:
        if info.compress_type not in SUPPORTED_COMPRESSION:
            return info.filename, UNREADABLE_PART
        if info.file_size > limit:
            return info.filename, info.file_size
        if not _stream_ends_at(content, info):
            return info.filename, UNREADABLE_PART
    return None


def oversized_part_sentence(kind: str, found: tuple[str, int], limit: int) -> str:
    """The refusal for ``oversized_part``'s answer, naming the part and both sizes."""
    name, size = found
    if size == UNREADABLE_PART:
        return (
            f"This {kind} can't be imported: its part {name} is damaged or compressed in "
            "a way this version doesn't read. Open it in the program that made it and "
            "save it again, then import the new copy."
        )
    return (
        f"This {kind} can't be imported: its part {name} would take {_size_words(size)} "
        f"of memory, and the most this version reads is {_size_words(limit)}. The file "
        "may be damaged or built to look larger than it is."
    )


def assert_member_within(base_dir: Path, target_path: Path, member: str) -> None:
    """Refuse a member whose resolved target escapes ``base_dir`` (#688).

    ``base_dir`` is the directory the member is supposed to land inside;
    ``target_path`` is where the caller is about to write. Both are resolved before
    comparison so ``..`` segments, drive letters, UNC prefixes and symlinked parents
    are all judged on the real destination rather than on the string.

    Raises ``ArchiveMemberEscapesError`` (a ``ValueError``, so the existing
    ``except ValueError`` paths in both importers keep catching it).
    """
    # strict=False: neither the target nor its parents exist yet at check time —
    # we are deciding whether we are ALLOWED to create them.
    base_resolved = Path(base_dir).resolve(strict=False)
    target_resolved = Path(target_path).resolve(strict=False)

    if not target_resolved.is_relative_to(base_resolved):
        raise ArchiveMemberEscapesError(
            f"Invalid archive: member {member!r} would be written outside the "
            f"project directory (resolved to {target_resolved}). The file is "
            f"malformed or crafted; nothing was extracted."
        )


def assert_expanded_size_within_limit(
    zf: zipfile.ZipFile,
    *,
    limit: int = MAX_ARCHIVE_EXPANDED_BYTES,
    members: list[str] | None = None,
) -> int:
    """Refuse an archive whose members declare more than ``limit`` bytes (#696).

    Pass ``members`` to scope the check to the subset actually being extracted
    (restore stages `documents/` and `media/` separately); omit it to sum the whole
    archive. Returns the declared total so callers can log it.
    """
    infos = zf.infolist()
    if members is not None:
        wanted = set(members)
        infos = [i for i in infos if i.filename in wanted]

    total = sum(i.file_size for i in infos)
    if total > limit:
        raise ArchiveTooLargeError(
            f"Invalid archive: contents expand to {total / 1024 ** 3:.1f} GB, over "
            f"the {limit / 1024 ** 3:.0f} GB limit. Nothing was extracted."
        )
    return total
