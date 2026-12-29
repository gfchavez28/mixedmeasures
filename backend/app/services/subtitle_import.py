"""VTT/SRT subtitle → conversation-CSV adapter (#524).

Zoom and Teams export meeting transcripts as WebVTT (.vtt); SubRip (.srt) is the
older sibling. This module converts either into the CSV shape the existing
conversation import pipeline consumes (``preview_csv`` / ``import_csv_to_segments``
run unchanged downstream) — the same adapter-at-the-boundary pattern as the .xlsx
dataset import (#523). Ported from the audio-sync fixture script
``transcript_to_csv.py`` (git-ignored), with Zoom-specific additions.

Speaker sources, in priority order:
- WebVTT voice tags: ``<v Alice Rivera>text</v>``
- Zoom-style name prefixes on the cue text: ``Alice Rivera: text``, where most of the
  file's cues have one. In any other file "So basically: we went home." is speech, so the
  words stay in the text and the file's candidates are reported for the researcher to say
  which are names (#1234: they became speakers, and left the text, without a word).
- Otherwise a single default speaker (SRT has no speaker concept).

Subtitle cues are caption-length fragments, while the coding workbench segments by
conversational turn, so cues are joined into TURNS (`merge_same_speaker_cues`): a named
speaker's cues in a row are one turn; unnamed cues, where nothing says who is speaking, are
joined into passages by the rules under *From cues to turns*.
"""

import csv
import io
import re
from collections.abc import Collection, Iterator
from dataclasses import dataclass, field

from .uploaded_text import TextFile, UnreadableTextError, read_uploaded_text, windows_text_note

# Hours are optional (Zoom emits MM:SS.mmm for meetings under an hour), and so are the
# milliseconds: both formats require them, and a file without them was dropped in silence
# (#1234). ⚠️ The guards on each side are what makes that safe: without them a time with
# frames ("00:01:02:12") or a three-digit hour matches from its second number on, and reads
# as another time altogether.
_TS = r"(?:(\d{1,2}):)?(\d{2}):(\d{2})(?:[.,](\d{1,9}))?"
_TS_RE = re.compile(rf"(?<![\d:.,]){_TS}\s*-->\s*{_TS}(?![\d:.,])")
_VOICE_RE = re.compile(r"<v\s+([^>]+)>", re.IGNORECASE)
_TAG_RE = re.compile(r"<[^>]+>")


def _last_tag_end(text: str) -> int:
    """Where ``text``'s last tag can end. ⚠️ Both patterns above are asked only of what comes
    before it: past the last ``>``, every ``<`` reads to the end of the text and fails, so a file
    of nothing but ``<`` held Python's lock for 5 s at 80 KB, and longer by its square (#2196)."""
    return text.rfind(">") + 1


def _without_tags(line: str) -> str:
    end = _last_tag_end(line)
    return _TAG_RE.sub("", line[:end]) + line[end:]


# Zoom-style "Name: text" prefix — bounded so sentence colons don't read as names:
# ≤ 40 chars before the colon, no sentence punctuation, at least 2 characters.
_NAME_PREFIX_RE = re.compile(r"^([^:.!?\n]{2,40}):\s+(.+)$", re.DOTALL)

# A line that opens with a dash, where two people share one subtitle: "-You came. / -I did."
# Not a minus sign, and not a double dash, which carries a broken-off sentence on.
_DASH_RE = re.compile(r"^[-–]\s*(?=[^\s\d\-–—])")

DEFAULT_SPEAKER = "Speaker 1"

SUBTITLE_EXTENSIONS = (".vtt", ".srt")


class SubtitleImportError(ValueError):
    """User-facing subtitle parse failure (surfaced as HTTP 400)."""


@dataclass
class SubtitleCues:
    """What a subtitle file held.

    A cue is ``{speaker, text, start, end, named}``, and ``parts`` when two people share it.
    ``unreadable`` counts the cues whose times this reader could not read (#1234); both doors,
    conversations and observations, say it. ``possible_names`` are the words found before a
    colon in a file that does not name its speakers throughout, each with how many cues have
    it, one of them, and whether it is being read as a name. ``words_to_check`` and
    ``windows_text_note`` are filled when the file was read as Windows text (#1233).
    """
    cues: list[dict]
    unreadable: int = 0
    possible_names: list[dict] = field(default_factory=list)
    words_to_check: list[str] = field(default_factory=list)
    windows_text_note: str | None = None

    @property
    def warnings(self) -> list[str]:
        """Everything to say, for a page with one list (an observation's cues)."""
        return [*([self.windows_text_note] if self.windows_text_note else []), *self.left_out]

    @property
    def left_out(self) -> list[str]:
        """The part the transcript page says here: it shows `words_to_check` in its own place."""
        n = self.unreadable
        if not n:
            return []
        return [
            f"{n:,} subtitle{'' if n == 1 else 's'} {'was' if n == 1 else 'were'} left out, "
            f"words included, because {'its' if n == 1 else 'their'} times could not be read. "
            f"{_TIMES_LOOK_LIKE}"
        ]

    def refuse_if_no_times_could_be_read(self) -> None:
        """The file HAS timed subtitles, so "no cues found" would be false."""
        if self.unreadable and not self.cues:
            raise SubtitleImportError(
                f"None of the times in this file could be read. {_TIMES_LOOK_LIKE}")


_TIMES_LOOK_LIKE = "Times should look like 00:01:05.000 --> 00:01:08.000."


@dataclass
class SubtitleCsv:
    """A transcript converted for the CSV import, and what was read on the way."""
    csv: bytes
    read: SubtitleCues


def is_subtitle_upload(filename: str | None) -> bool:
    return bool(filename) and filename.lower().endswith(SUBTITLE_EXTENSIONS)


def _group_to_sec(h: str | None, m: str, s: str, ms: str | None) -> float:
    fraction = int(ms) / (10 ** len(ms)) if ms else 0
    return int(h or 0) * 3600 + int(m) * 60 + int(s) + fraction


def _fmt_ts(seconds: float) -> str:
    """Seconds → HH:MM:SS.mmm (what services/timestamp.parse_timestamp accepts)."""
    seconds = max(0.0, float(seconds))
    h = int(seconds // 3600)
    m = int((seconds % 3600) // 60)
    s = seconds % 60
    return f"{h:02d}:{m:02d}:{s:06.3f}"


def _dashed_parts(lines: list[str]) -> list[str]:
    """The words of each person in a cue two people share, or [] when one speaks. Some
    languages dash only the second line, so any later line with a dash starts a part."""
    parts: list[str] = []
    for line in lines:
        if not parts or _DASH_RE.match(line):
            parts.append(_DASH_RE.sub("", line))
        else:
            parts[-1] += " " + line
    return parts if len(parts) > 1 else []


def parse_subtitle_cues(
    raw: str, default_speaker: str = DEFAULT_SPEAKER, names: Collection[str] = (),
) -> SubtitleCues:
    """Parse VTT/SRT text into cues (`SubtitleCues`).

    Cue-identifier lines (SRT indices, Zoom's UUID lines) are skipped by
    anchoring each block on its ``-->`` timestamp line. A block with an arrow and
    no readable times is counted, never dropped in silence.

    ``names`` are the words before a colon the researcher said are names. They are asked only
    of a file that does not name its speakers throughout, and such a file names someone when
    the speaker CHANGES, so a cue without a name continues the speaker before it.
    """
    cues: list[dict] = []
    prefixes: list[tuple[str, str] | None] = []  # each cue's (words before the colon, rest)
    unreadable = 0
    blocks = re.split(r"\r?\n\r?\n+", raw.strip())
    for block in blocks:
        lines = [ln for ln in block.splitlines() if ln.strip()]
        if not lines:
            continue
        cue_line = next((ln for ln in lines if _TS_RE.search(ln)), None)
        if not cue_line:
            unreadable += any("-->" in ln for ln in lines)
            continue
        m = _TS_RE.search(cue_line)
        body = lines[lines.index(cue_line) + 1:]
        if " ".join(body).strip().upper() == "WEBVTT":
            continue
        whole = " ".join(body)
        voice = _VOICE_RE.search(whole, 0, _last_tag_end(whole))
        body = [ln for ln in (_without_tags(ln).strip() for ln in body) if ln]
        text = " ".join(body)
        if not text:
            continue
        cue = {
            "speaker": voice.group(1).strip() if voice else default_speaker,
            "text": text,
            "start": _group_to_sec(*m.group(1, 2, 3, 4)),
            "end": _group_to_sec(*m.group(5, 6, 7, 8)),
            "named": bool(voice),
        }
        prefix = None
        if not voice:
            if parts := _dashed_parts(body):
                cue["parts"] = parts
            if found := _NAME_PREFIX_RE.match(text):
                prefix = (found.group(1).strip(), found.group(2).strip())
        cues.append(cue)
        prefixes.append(prefix)

    prefixed = sum(p is not None for p in prefixes)
    if prefixed * 2 > len(cues):
        accepted, possible = {p[0] for p in prefixes if p}, []
    else:
        possible = _possible_names(cues, prefixes)
        accepted = {p["name"] for p in possible} & {n.strip() for n in names}
        for p in possible:
            p["used"] = p["name"] in accepted
    speaker_before = None
    for cue, prefix in zip(cues, prefixes):
        if prefix and prefix[0] in accepted:
            cue["speaker"], cue["text"] = prefix
            cue["named"] = True
            cue.pop("parts", None)
        elif not cue["named"] and speaker_before is not None:
            cue["speaker"], cue["named"] = speaker_before, True
        if possible and accepted and cue["named"]:
            speaker_before = cue["speaker"]
    return SubtitleCues(cues, unreadable, possible)


def _possible_names(cues: list[dict], prefixes: list[tuple[str, str] | None]) -> list[dict]:
    """The words found before a colon, the most frequent first."""
    found: dict[str, dict] = {}
    for cue, prefix in zip(cues, prefixes):
        if prefix:
            entry = found.setdefault(
                prefix[0], {"name": prefix[0], "lines": 0, "example": cue["text"][:120]})
            entry["lines"] += 1
    return sorted(found.values(), key=lambda e: -e["lines"])


# ── From cues to turns ──────────────────────────────────────────────────────
#
# Joining a file's unnamed cues by speaker made the whole recording ONE turn, and refused a
# recording past about 2.4 hours (#1234); leaving each cue its own turn gives 500 or more an
# hour, most of them part of a sentence (aTrain writes at most 7 seconds in one). So unnamed
# cues are joined into sentences and the sentences into passages. A new passage starts
#   - at a question and after it, the likeliest places for the speaker to change (questions in
#     a row stay together). ⚠️ After it alone left every question at the end of the answer
#     BEFORE it: two people in nearly every turn of an interview;
#   - once the passage has TURN_WORDS;
#   - after SILENCE_SECONDS without speech;
#   - where one cue holds two people's words (dashes).
# So a sentence is kept whole — unless the file has no punctuation to say where one ends, when
# any cue's end will do. ⚠️ The two figures are judgements, not measurements.
TURN_WORDS = 60
SILENCE_SECONDS = 2.0
#: Speech recognition can lose its punctuation for a stretch of a punctuated file. No spoken
#: sentence is this long, so past it a passage ends at the next cue.
RUN_ON_WORDS = 150
#: Under the CSV reader's field limit (131,072), which a single speaker can otherwise pass.
MAX_TURN_CHARS = 100_000

_CLOSERS = "\"'”’»)]」』"
_QUESTION = ("?", "？", "؟")
_SENTENCE_END = (*_QUESTION, ".", "!", "…", "。", "！", "।", "۔")
#: These end in a period and come before a name, whose capital reads as a new sentence.
_TITLES = {"mr.", "mrs.", "ms.", "dr.", "prof.", "st.", "sr.", "sra."}
# Scripts written without spaces between words; two characters count as about one word.
_UNSPACED_RE = re.compile(
    "[\u0e00-\u0eff\u1000-\u109f\u1780-\u17ff\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff]")


def _word_count(text: str) -> int:
    return len(text.split()) + len(_UNSPACED_RE.findall(text)) // 2


def _ends_with(text: str, following: str, marks: tuple[str, ...]) -> bool:
    """Whether ``text`` ends in one of ``marks`` and the words after it start afresh: a small
    letter means the sentence goes on ("I was… thinking", "e.g. the schedule")."""
    if not text.rstrip(_CLOSERS).endswith(marks) or following[:1].islower():
        return False
    return text.rsplit(None, 1)[-1].lower() not in _TITLES


def _has_punctuation(cues: list[dict]) -> bool:
    ends = sum(c["text"].rstrip(_CLOSERS).endswith(_SENTENCE_END) for c in cues)
    return ends * 10 >= len(cues)


def _cue_parts(cue: dict) -> list[dict]:
    """A cue as one piece, or as one for each person who shares it. Nothing says when the
    second began, so the cue's time is shared out by the length of what each said."""
    texts = cue.get("parts")
    if not texts:
        return [cue]
    total, at, pieces = sum(map(len, texts)), cue["start"], []
    for text in texts:
        until = at + (cue["end"] - cue["start"]) * len(text) / total
        pieces.append({**cue, "text": text, "start": at, "end": until})
        at = until
    return pieces


def _extend(whole: dict, part: dict) -> None:
    whole["text"] += " " + part["text"]
    whole["end"] = part["end"]
    whole["words"] += part["words"]


def _sentences(cues: list[dict]) -> Iterator[dict]:
    """The cues' sentences, each with its ``words`` counted, whether it is a ``question`` and
    whether a ``new_person`` starts it. A named speaker's cue is given as it is: nothing about
    where their turn ends depends on its sentences."""
    punctuated = _has_punctuation([c for c in cues if not c["named"]])

    def is_over(sentence: dict, piece: dict) -> bool:
        return (piece["new_person"] or sentence["named"] or piece["named"] or not punctuated
                or _ends_with(sentence["text"], piece["text"], _SENTENCE_END)
                or sentence["words"] >= RUN_ON_WORDS)

    def finished(sentence: dict) -> dict:
        asks = sentence["text"].rstrip(_CLOSERS).endswith(_QUESTION)
        return {**sentence, "question": asks and not sentence["named"]}

    sentence = None
    for cue in cues:
        for i, part in enumerate(_cue_parts(cue)):
            piece = {**part, "words": _word_count(part["text"]), "new_person": i > 0}
            if sentence is None:
                sentence = piece
            elif is_over(sentence, piece):
                yield finished(sentence)
                sentence = piece
            else:
                _extend(sentence, piece)
    if sentence is not None:
        yield finished(sentence)


def merge_same_speaker_cues(cues: list[dict]) -> list[dict]:
    """Join cues into turns: a named speaker's cues in a row, and unnamed ones by the rules
    above."""
    def continues(turn: dict, sentence: dict) -> bool:
        if (sentence["new_person"] or turn["speaker"] != sentence["speaker"]
                or len(turn["text"]) + len(sentence["text"]) >= MAX_TURN_CHARS):
            return False
        if sentence["named"]:
            return True
        return (turn["question"] == sentence["question"] and turn["words"] < TURN_WORDS
                and sentence["start"] - turn["end"] < SILENCE_SECONDS)

    turns: list[dict] = []
    for sentence in _sentences(cues):
        if turns and continues(turns[-1], sentence):
            _extend(turns[-1], sentence)
        else:
            turns.append(sentence)
    return turns


def parse_cue_bytes(content: bytes, names: Collection[str] = ()) -> SubtitleCues:
    """Read a VTT/SRT upload's letters (`uploaded_text`, #1233) and parse it to cues.

    Extracted so the observation cue-list importer and the conversation CSV
    adapter share one decode and one error type. Note the cue list is returned
    RAW: `merge_same_speaker_cues` is conversation turn-merging and must not run
    here — an observation's clips are cue in/out points, not speaker turns.
    """
    try:
        uploaded = read_uploaded_text(content, TextFile.TEXT)
    except UnreadableTextError as e:
        raise SubtitleImportError(str(e)) from e
    read = parse_subtitle_cues(uploaded.text, names=names)
    read.refuse_if_no_times_could_be_read()
    read.words_to_check = uploaded.words_to_check
    read.windows_text_note = windows_text_note(uploaded, TextFile.TEXT)
    return read


def subtitles_to_csv_bytes(content: bytes, names: Collection[str] = ()) -> SubtitleCsv:
    """Convert a VTT/SRT upload into conversation-CSV bytes (UTF-8), with what was read.

    Headers ``Speaker,Text,Start,End`` match the conversation wizard's column
    auto-detection keywords, so the mapping step arrives pre-mapped. The caller
    must pass the same ``names`` to the preview and the import, or they divide the
    file differently.
    """
    read = parse_cue_bytes(content, names)
    turns = merge_same_speaker_cues(read.cues)
    if not turns:
        raise SubtitleImportError(
            "No transcript cues found. Expected a WebVTT (.vtt) or SubRip (.srt) "
            "file with '-->' timestamp lines."
        )

    out = io.StringIO()
    writer = csv.writer(out, lineterminator="\n")
    writer.writerow(["Speaker", "Text", "Start", "End"])
    for t in turns:
        writer.writerow([t["speaker"], t["text"], _fmt_ts(t["start"]), _fmt_ts(t["end"])])
    return SubtitleCsv(out.getvalue().encode("utf-8"), read)
