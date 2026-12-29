"""#2196 — a subtitle file made to do harm no longer freezes the app.

The two tag patterns read to the end of the text from every `<` that no `>` follows, holding Python's
lock throughout, so a worker thread did not help: 5 s at 80 KB, and four times that at twice the size.
They are asked now only of what comes before the last `>`, where every `<` finds its end. That must
change no reading, so the old way is kept here and both are run over 20,000 texts.
"""
import random
import re
import time

import pytest

from app.services.subtitle_import import _last_tag_end, _VOICE_RE, _without_tags, parse_subtitle_cues

_CUE = "WEBVTT\n\n00:00:01.000 --> 00:00:04.000\n"


def _old_text(line: str) -> str:
    return re.sub(r"<[^>]+>", "", line)


def _old_voice(text: str) -> str | None:
    found = re.search(r"<v\s+([^>]+)>", text, re.IGNORECASE)
    return found.group(1) if found else None


def test_every_reading_is_the_old_one():
    draw = random.Random(2196)
    tagged = voiced = left = 0
    for _ in range(20_000):
        text = "".join(draw.choices(["<", ">", "<v ", "<V\t", "</v>", "<i>", "a", "Ana", " ", "3 < 4", "é"], k=draw.randint(0, 12)))
        assert _without_tags(text) == _old_text(text), repr(text)
        voice = _VOICE_RE.search(text, 0, _last_tag_end(text))
        assert (voice.group(1) if voice else None) == _old_voice(text), repr(text)
        tagged += _old_text(text) != text
        voiced += _old_voice(text) is not None
        left += "<" in _old_text(text)
    assert min(tagged, voiced, left) > 2_000, "the texts no longer hold the cases that could differ"


@pytest.mark.parametrize("piece", ["<", "<v ", "<v\t<"])
def test_a_file_of_open_tags_is_read_at_once(piece):
    """The old patterns took about 30 s here."""
    words = piece * (200_000 // len(piece))
    began = time.perf_counter()
    read = parse_subtitle_cues(_CUE + words + "\n")
    assert time.perf_counter() - began < 5
    assert len(read.cues) == 1


def test_an_ordinary_file_still_names_its_speakers():
    read = parse_subtitle_cues(_CUE + "<v Ana Ruiz>We were <i>three</i>, so 3 < 4</v>\nand\n")
    # The bare "<" takes the words up to the next ">" with it, as it always has.
    assert [(c["speaker"], c["text"]) for c in read.cues] == [("Ana Ruiz", "We were three, so 3 and")]
