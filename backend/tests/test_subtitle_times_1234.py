"""#1234 (a) — a subtitle whose times lack milliseconds is read, and one whose times cannot be
read is counted and said.

Both formats require milliseconds and the reader did too: a cue without them, among cues with
them, was dropped without a word, and a file made only of such cues was told it had no
"'-->' timestamp lines", which it had.

⚠️ Making the milliseconds optional is only safe with the guards beside the pattern. A time with
frames ("00:01:02:12") or a three-digit hour would otherwise match from its second number on
and be read as a different time, where before it was dropped: `test_…_is_never_read_as_another`.
"""

from __future__ import annotations

import json

import pytest

from app.services.subtitle_import import (
    SubtitleImportError, parse_subtitle_cues, subtitles_to_csv_bytes,
)
from tests.test_merge_brings_back import client, ok  # noqa: F401
from tests.test_replaced_names_2052 import _project, _q


def srt(*cues: tuple[str, str]) -> str:
    return "\n\n".join(f"{i}\n{times}\n{text}" for i, (times, text) in enumerate(cues, 1)) + "\n"


GOOD = ("00:00:01,000 --> 00:00:04,000", "Kept words.")
NO_MS = ("00:00:05 --> 00:00:08", "Words without milliseconds.")
FRAMES = ("00:01:02:12 --> 00:01:05:00", "Words timed in frames.")


class TestReading:
    @pytest.mark.parametrize("times, start, end", [
        ("00:00:05 --> 00:00:08", 5, 8),
        ("00:05 --> 00:08", 5, 8),
        ("01:02:03 --> 01:02:04", 3723, 3724),
        ("00:00:05.250 --> 00:00:08", 5.25, 8),
        ("00:00:05 --> 00:00:08,5", 5, 8.5),
        ("00:00:05.000000 --> 00:00:08.250000", 5, 8.25),
        ("00:00:05 --> 00:00:08 align:start position:0%", 5, 8),
    ])
    def test_a_time_without_milliseconds_is_a_time(self, times, start, end):
        read = parse_subtitle_cues(srt((times, "Hello there.")))
        assert [(c["start"], c["end"], c["text"]) for c in read.cues] == [
            (pytest.approx(start), pytest.approx(end), "Hello there.")]
        assert read.unreadable == 0

    @pytest.mark.parametrize("times", [
        "00:01:02:12 --> 00:01:05:00",       # frames
        "00:01:02 --> 00:01:05:00",          # frames on one side only, which is what tells
        "00:01:02:12 --> 00:01:05",          # the two guards apart
        "100:00:05,000 --> 100:00:08,000",   # a hundred hours, or a typing slip
        "0:5 --> 0:8",
        "start --> end",
    ])
    def test_a_time_it_cannot_read_is_never_read_as_another(self, times):
        read = parse_subtitle_cues(srt((times, "Hello there.")))
        assert read.cues == [] and read.unreadable == 1

    def test_only_a_block_that_claims_a_time_is_counted(self):
        """A header, a note and a stray paragraph are no lost subtitle."""
        read = parse_subtitle_cues(
            "WEBVTT - a title\n\nNOTE made by hand\n\nJust prose.\n\n" + srt(GOOD))
        assert len(read.cues) == 1 and read.unreadable == 0 and read.warnings == []

    def test_the_words_agree_with_the_count(self):
        one = parse_subtitle_cues(srt(GOOD, FRAMES)).warnings
        two = parse_subtitle_cues(srt(GOOD, FRAMES, FRAMES)).warnings
        assert one[0].startswith("1 subtitle was left out, words included, because its times")
        assert two[0].startswith("2 subtitles were left out, words included, because their times")


class TestAFileOfOnlyUnreadableTimes:
    def test_the_refusal_is_about_its_times(self):
        with pytest.raises(SubtitleImportError, match="None of the times in this file"):
            subtitles_to_csv_bytes(srt(FRAMES, FRAMES).encode())

    def test_a_file_with_no_times_keeps_its_own_refusal(self):
        with pytest.raises(SubtitleImportError, match="No transcript cues found"):
            subtitles_to_csv_bytes(b"just some prose")


class TestBothDoors:
    """Entered at the request, where the count has to come out."""

    def _import(self, k, pid, text):
        config = {
            "name": "Interview",
            "column_mapping": {"speaker": "Speaker", "text": "Text",
                               "start_time": "Start", "end_time": "End"},
            "speaker_mappings": [{"original_label": "Speaker 1", "normalized_name": "Speaker 1"}],
        }
        return k.c.post(f"/api/projects/{pid}/conversations/import",
                        data={"import_config": json.dumps(config)},
                        files={"file": ("t.srt", text.encode(), "text/plain")}, headers=k.H)

    def test_a_conversation_keeps_the_words_it_used_to_lose(self, client):  # noqa: F811
        pid = _project(client)
        assert ok(self._import(client, pid, srt(GOOD, NO_MS)))["warnings"] == []
        held = " ".join(t for (t,) in _q("SELECT text FROM segments"))
        assert "Kept words." in held and "Words without milliseconds." in held

    def test_a_conversation_says_what_it_left_out(self, client):  # noqa: F811
        pid = _project(client)
        (warning,) = ok(self._import(client, pid, srt(GOOD, FRAMES)))["warnings"]
        assert warning.startswith("1 subtitle was left out")

    def test_an_observation_says_it_too(self, client):  # noqa: F811
        pid = _project(client)
        base = f"/api/projects/{pid}/observations"
        oid = ok(client.c.post(base, json={"name": "Clinic visit"}, headers=client.H))["id"]

        def preview(text):
            return client.c.post(f"{base}/{oid}/segmentation/preview", data={"mode": "cue_list"},
                                 files={"cue_file": ("c.srt", text.encode(), "text/plain")},
                                 headers=client.H)

        body = ok(preview(srt(GOOD, NO_MS, FRAMES)))
        assert body["total_segments"] == 2
        assert any(w.startswith("1 subtitle was left out") for w in body["warnings"])
        refused = preview(srt(FRAMES))
        assert refused.status_code == 400
        assert "None of the times in this file" in refused.json()["detail"]
