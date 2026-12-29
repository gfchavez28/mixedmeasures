"""An uploaded text file's bytes, as text: the ONE place every import reads through (#1233).

A file does not say how its letters were written down, so this asks in the order that can be
trusted: a mark at its start; UTF-16 without one, which shows in where its zero bytes fall;
UTF-8, which Windows text with an accent in it almost never satisfies by chance; and last
Windows text (cp1252), what Excel on Windows writes for its plain "CSV".

🔴 **The last is a guess that cannot fail loudly.** Nearly any bytes read as Windows text, so a
file from a Mac or in another alphabet comes in with wrong letters and no error. That is why the
reading carries `words_to_check`: the page shows them, and the researcher is the check.

Refused instead of guessed: bytes Windows text has no letter for, a file with zero bytes all
through it (a workbook renamed to .csv), and a UTF-8 file with a few bad bytes, where the guess
would turn every accent in it into two wrong letters.
"""

import codecs
import re
from dataclasses import dataclass, field
from enum import Enum
from itertools import chain, islice

#: ⚠️ UTF-32's little-endian mark BEGINS with UTF-16's, so it is asked first.
_MARKS = (
    (codecs.BOM_UTF8, "utf-8-sig"),
    (codecs.BOM_UTF32_LE, "utf-32"),
    (codecs.BOM_UTF32_BE, "utf-32"),
    (codecs.BOM_UTF16_LE, "utf-16"),
    (codecs.BOM_UTF16_BE, "utf-16"),
)
WINDOWS_TEXT = "cp1252"
#: How many words the page shows: few enough to read.
WORDS_TO_CHECK = 5

_ASCII = bytes(range(128))
_ABOVE_ASCII = re.compile(rb"[\x80-\xff]")
#: How many places are looked at for more words once each different letter has one.
_PLACES = 200
_NO_BREAK_SPACE = 0xA0
#: How far to each side of a letter its word is looked for: a cell can be one long run.
_REACH = 40
_WORD = re.compile(r'[^\s,;"]+')
_OUTER_MARKS = ".,:;!?()[]{}<>-–—…'‘’“”„«»‹›"


class TextFile(Enum):
    """What kind of file it is, for the way out a refusal names."""
    CSV = "save the original as CSV UTF-8 and choose that file."
    TEXT = "save the original as UTF-8 text and choose that file."


class UnreadableTextError(ValueError):
    """The bytes are not text this app can read. Its message is shown as written."""


@dataclass(frozen=True)
class UploadedText:
    text: str
    #: Filled only when the file was read as Windows text, so empty means there is nothing to
    #: ask. (Empty too for a Windows file whose only such letter is a space nobody can see.)
    words_to_check: list[str] = field(default_factory=list)


def read_uploaded_text(raw: bytes, kind: TextFile) -> UploadedText:
    """The file's text, or `UnreadableTextError` saying what is wrong and what to do."""
    encoding = next((name for mark, name in _MARKS if raw.startswith(mark)), None)
    encoding = encoding or _utf16_without_a_mark(raw)
    if encoding:
        return UploadedText(_decoded(raw, encoding, kind))
    # A workbook is full of zeros, and so is UTF-16 in another alphabet (often valid UTF-8, with a
    # zero at every space and comma). One stray zero in a long file is neither, and it reads.
    if raw.count(0) * 100 > len(raw):
        raise _unreadable(kind)
    try:
        return UploadedText(raw.decode("utf-8"))
    except UnicodeDecodeError as e:
        if _is_mostly_utf8(raw):
            line = raw.count(b"\n", 0, e.start) + 1
            raise UnreadableTextError(
                f"Line {line:,} of this file has a letter that could not be read. The rest is "
                f"UTF-8. Correct that line, or {kind.value}"
            ) from e
    return UploadedText(_decoded(raw, WINDOWS_TEXT, kind), _words_to_check(raw))


def windows_text_note(read: UploadedText, kind: TextFile) -> str | None:
    """The sentence for a door that reports in sentences (documents, an observation's cues).

    The other pages build the same words from `words_to_check`, once for all their files:
    `frontend/src/components/WindowsTextNotice.tsx`, held to this by
    `tests/test_uploaded_text_1233.py`.
    """
    if not read.words_to_check:
        return None
    return (f"This file was read as Windows text. Check these words: "
            f"{' · '.join(read.words_to_check)}. If any are wrong, {kind.value}")


def _unreadable(kind: TextFile) -> UnreadableTextError:
    way_out = kind.value[0].upper() + kind.value[1:]
    return UnreadableTextError(f"The letters in this file could not be read. {way_out}")


def _decoded(raw: bytes, encoding: str, kind: TextFile) -> str:
    try:
        return raw.decode(encoding)
    except UnicodeDecodeError as e:
        raise _unreadable(kind) from e


def _utf16_without_a_mark(raw: bytes) -> str | None:
    """UTF-16 spends a second, zero byte on every unaccented letter, always on the same side."""
    start = raw[:4096]
    sides = start[0::2], start[1::2]
    if not sides[1]:
        return None
    for zeros, letters, name in ((*sides[::-1], "utf-16-le"), (*sides, "utf-16-be")):
        if 0 not in letters and zeros.count(0) >= 0.7 * len(zeros):
            return name
    return None


def _is_mostly_utf8(raw: bytes) -> bool:
    """More of the bytes above ASCII make UTF-8 letters than do not."""
    above_ascii = len(raw.translate(None, _ASCII))
    valid = len(raw.decode("utf-8", "ignore").encode("utf-8").translate(None, _ASCII))
    return valid > above_ascii - valid


def _words_to_check(raw: bytes) -> list[str]:
    """A few words holding letters the guess was needed for: one for each different letter, in
    the file's order, then the next such words. A file whose only such characters are quotation
    marks and dashes gives the words around the first one.

    `find` and the distinct bytes are C, and the rest looks at a fixed number of places: a 50 MB
    file is not walked."""
    different = sorted(raw.find(byte) for byte in set(raw.translate(None, _ASCII)))
    letters = [at for at in different if raw[at:at + 1].decode(WINDOWS_TEXT).isalpha()]
    next_ones = (m.start() for m in islice(_ABOVE_ASCII.finditer(raw), _PLACES))
    words: dict[str, str] = {}
    for at in chain(letters, next_ones):
        word = _word_at(raw, at)
        if word:
            words.setdefault(word.casefold(), word)
        if len(words) == WORDS_TO_CHECK:
            break
    if not words:
        marks = [at for at in different if raw[at] != _NO_BREAK_SPACE]
        return [_word_at(raw, marks[0], with_neighbours=True)] if marks else []
    return list(words.values())


def _word_at(raw: bytes, at: int, with_neighbours: bool = False) -> str:
    """The word holding one byte, less the marks around it; "" when that leaves nothing the
    guess decided (“very” in its quotation marks, a dash on its own)."""
    before = re.split(rb"[\r\n]", raw[max(0, at - _REACH):at])[-1]
    after = re.split(rb"[\r\n]", raw[at:at + _REACH])[0]
    line, place = (before + after).decode(WINDOWS_TEXT), len(before)
    found = list(_WORD.finditer(line))
    i = next((i for i, m in enumerate(found) if m.start() <= place < m.end()), None)
    if i is None:
        return ""
    if with_neighbours:
        return line[found[max(i - 1, 0)].start():found[min(i + 1, len(found) - 1)].end()]
    word = found[i].group().strip(_OUTER_MARKS)
    return "" if word.isascii() else word
