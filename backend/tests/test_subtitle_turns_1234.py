"""#1234 — a transcript that names no speaker becomes turns, not one turn.

Its lines were all "Speaker 1", and lines in a row by one speaker are joined: a whole interview
was one turn, and one past about 2.4 hours was refused with a sentence about quotation marks.
Left apart, an hour is 500 fragments or more. The rules in `subtitle_import` (accepted
2026-12-21) join unnamed lines into passages; each has a test here, on a file where the rule
beside it would have said something else.

The second half is names: "So basically: we went home." made a speaker called "So basically"
and took the words out of the text.
"""

from __future__ import annotations

import json
import random

import pytest

from app.services.csv_import import preview_csv
from app.services.subtitle_import import (
    MAX_TURN_CHARS, RUN_ON_WORDS, SILENCE_SECONDS, TURN_WORDS,
    merge_same_speaker_cues, parse_cue_bytes, parse_subtitle_cues, subtitles_to_csv_bytes,
)
from tests.test_merge_brings_back import client, ok  # noqa: F401
from tests.test_replaced_names_2052 import _project, _q


def _time(s: float) -> str:
    ms = round(s * 1000)
    return f"{ms // 3600000:02d}:{ms // 60000 % 60:02d}:{ms // 1000 % 60:02d},{ms % 1000:03d}"


def srt(*lines, gap: float = 0.1, each: float = 3.0) -> str:
    """A subtitle per line, `gap` seconds apart; a (line, gap) pair waits longer before it."""
    at, out = 0.0, []
    for i, line in enumerate(lines, 1):
        text, wait = line if isinstance(line, tuple) else (line, gap)
        at += wait if i > 1 else 0
        out.append(f"{i}\n{_time(at)} --> {_time(at + each)}\n{text}\n")
        at += each
    return "\n".join(out)


def turns(text: str, names=()) -> list[tuple[str, str]]:
    read = parse_subtitle_cues(text, names=names)
    return [(t["speaker"], t["text"]) for t in merge_same_speaker_cues(read.cues)]


def texts(text: str) -> list[str]:
    return [t for _, t in turns(text)]


def words(n: int, end: str = "") -> str:
    return "Word " + " ".join(["word"] * (n - 1)) + end


class TestUnnamedLinesBecomeTurns:
    def test_short_lines_are_joined(self):
        assert texts(srt("The new schedule made", "planning harder.", "We lost an hour.")) == [
            "The new schedule made planning harder. We lost an hour."]

    def test_a_question_ends_a_turn(self):
        assert texts(srt("What changed", "this year?", "The schedule.", "It got harder.")) == [
            "What changed this year?", "The schedule. It got harder."]

    def test_a_question_does_not_end_the_answer_before_it(self):
        """Seen on the page 2026-12-21: with a new turn only AFTER a question, an interview's
        every question sat at the end of the last answer."""
        assert texts(srt("What changed?", "The schedule.", "Did anyone", "push back?", "A few.")) == [
            "What changed?", "The schedule.", "Did anyone push back?", "A few."]

    def test_questions_in_a_row_stay_together_unless_a_silence_parts_them(self):
        assert texts(srt("It was hard.", "Why?", "Was it new?", "Yes.")) == [
            "It was hard.", "Why? Was it new?", "Yes."]
        assert len(texts(srt("Why?", ("Was it new?", 5)))) == 2

    def test_a_question_that_starts_inside_a_line_takes_the_sentence_it_starts_in(self):
        """A line is never cut, so what shares it comes along: back to a line that opens one."""
        assert texts(srt("Yes.", "Thanks, it is", "a busy week. What changed?", "A lot.")) == [
            "Yes.", "Thanks, it is a busy week. What changed?", "A lot."]

    @pytest.mark.parametrize("question", ["Is it “fair?”", "公平吗？", "هل هذا عادل؟"])
    def test_a_question_in_quotes_or_another_script(self, question):
        assert len(texts(srt(question, "Yes."))) == 2

    def test_a_long_answer_is_divided_where_a_sentence_ends(self):
        first = words(TURN_WORDS - 1, ".")
        assert texts(srt(first, "One more.", "And this one.")) == [
            f"{first} One more.", "And this one."]

    def test_a_silence_ends_a_turn_and_a_shorter_one_does_not(self):
        long, short = SILENCE_SECONDS, SILENCE_SECONDS - 0.1
        assert len(texts(srt("Yes.", ("Next topic.", long)))) == 2
        assert len(texts(srt("Yes.", ("Next topic.", short)))) == 1

    def test_two_people_in_one_line_are_two_turns(self):
        assert texts(srt("We asked them.", "-You came.\n-I did.", "Twice, in fact.")) == [
            "We asked them. You came.", "I did. Twice, in fact."]
        # The first is cut off: no full stop says their words are over, and they are.
        assert texts(srt("It was late.", "-You mean\n-No.")) == ["It was late. You mean", "No."]
        # Some languages dash only the second line.
        assert texts(srt("Tulitko?\n-Tulin.")) == ["Tulitko?", "Tulin."]

    @pytest.mark.parametrize("line", ["It fell to\n-5 degrees.", "I wanted to\n--but no."])
    def test_a_minus_sign_and_a_broken_off_sentence_are_not_a_second_person(self, line):
        assert texts(srt(line)) == [line.replace("\n", " ")]

    def test_the_two_share_the_lines_time_in_order(self):
        read = parse_subtitle_cues(srt("-Yes.\n-Four times as long.", each=5.0))
        a, b = merge_same_speaker_cues(read.cues)
        assert a["start"] == 0 and b["end"] == pytest.approx(5)
        assert a["end"] == b["start"] == pytest.approx(5 * 4 / 23)

    def test_every_turn_keeps_its_own_times(self):
        read = parse_subtitle_cues(srt("What changed?", "The schedule.", "A lot.", gap=1.0))
        assert [(t["start"], t["end"]) for t in merge_same_speaker_cues(read.cues)] == [
            (0, 3), (4, 11)]


class TestASentenceIsKeptWhole:
    def test_a_pause_inside_a_sentence_does_not_divide_it(self):
        assert texts(srt("We lost the", ("shared hour.", 9), "Yes.")) == [
            "We lost the shared hour. Yes."]

    def test_nor_does_the_length(self):
        assert len(texts(srt(words(TURN_WORDS + 5), "and it ends here.", "Next."))) == 2

    @pytest.mark.parametrize("line", ["So I was thinking...", "Right?", "Some things, e.g."])
    def test_a_small_letter_after_it_carries_the_sentence_on(self, line):
        assert len(texts(srt(words(TURN_WORDS) + ".", line, "and then we left."))) == 2

    def test_a_title_is_not_the_end_of_one(self):
        (_, second) = texts(srt("Who was it?", words(TURN_WORDS) + " Dr.", "Lee said so."))
        assert second.endswith("Dr. Lee said so.")

    def test_a_stretch_that_lost_its_punctuation_is_still_divided(self):
        """Recognition drops it for minutes at a time; the rest of the file has it."""
        lost = [words(10) for _ in range(40)]
        got = texts(srt("It began.", *lost, "It ended.", "Yes.", "No.", "Fine.", "Good."))
        assert max(len(t.split()) for t in got) <= TURN_WORDS + RUN_ON_WORDS + 10

    def test_a_file_with_no_punctuation_uses_length_and_silence(self):
        lines = [words(10) for _ in range(12)]
        got = texts(srt(*lines))
        assert [len(t.split()) for t in got] == [TURN_WORDS, TURN_WORDS]
        assert len(texts(srt("we went", ("then home", 3)))) == 2


class TestScriptsWithoutSpaces:
    def test_length_counts_characters_where_words_have_no_spaces(self):
        got = texts(srt(*["新しい予定で計画が難しくなりました。"] * 40))
        assert len(got) > 3

    def test_their_full_stop_keeps_a_sentence_whole(self):
        assert len(texts(srt("新しい予定が", ("始まりました。", 9), "はい。"))) == 1


class TestWhatIsNeverLost:
    @pytest.mark.parametrize("seed", range(40))
    def test_the_words_the_order_and_the_times_survive(self, seed):
        """Whatever the rules decide, they only divide."""
        rng = random.Random(seed)
        ends = ["", "", ".", "?", "…", ",", "!"]
        lines = [(words(rng.randint(1, 30), rng.choice(ends)), rng.choice([0.1, 1.0, 4.0]))
                 for _ in range(rng.randint(1, 120))]
        read = parse_subtitle_cues(srt(*lines))
        got = merge_same_speaker_cues(read.cues)
        assert " ".join(t["text"] for t in got).split() == " ".join(t for t, _ in lines).split()
        starts = [c["start"] for c in read.cues]
        assert all(t["start"] in starts and t["start"] <= t["end"] for t in got)
        assert all(a["end"] <= b["start"] for a, b in zip(got, got[1:]))

    def test_the_seeds_do_divide(self):
        """A floor for the test above: turns that are never divided keep their words too."""
        assert len(texts(srt(*[words(20, ".")] * 60))) > 10


class TestALongRecording:
    def test_three_hours_without_names_is_imported(self, client):  # noqa: F811
        """MEASURED before: 2,700 lines answered 400, "Line 2 holds a value longer than …
        usually a quotation mark that opens a value and is never closed"."""
        blob = srt(*["This is a line of an ordinary length, spoken in about four seconds."] * 2700,
                   each=3.9)
        assert len(blob) > 131_072
        previewed = ok(_preview(client, _project(client), blob))
        assert previewed["total_rows"] > 100

    def test_one_named_speaker_for_hours_is_divided_only_at_the_limit(self):
        line = "Maria: " + words(15, ".")
        got = turns(srt(*[line] * 2500))
        assert {who for who, _ in got} == {"Maria"}
        assert len(got) == 2 and all(len(t) < MAX_TURN_CHARS + 200 for _, t in got)
        assert preview_csv(subtitles_to_csv_bytes(srt(*[line] * 2500).encode()).csv).total_rows == 2

    def test_a_named_speaker_is_otherwise_never_divided(self):
        """What a file with names always did: a question, a silence and the length are theirs."""
        lines = ["Maria: Is that so?", ("Maria: " + words(TURN_WORDS, "."), 9), "Maria: Yes."]
        assert len(turns(srt(*lines))) == 1


STRAY = srt("The new schedule came.", "So basically: we went home.", "Nobody minded.", "Good.")


class TestWhichWordsAreNames:
    def test_words_before_a_stray_colon_stay_in_the_text(self):
        assert turns(STRAY) == [("Speaker 1",
                                 "The new schedule came. So basically: we went home. "
                                 "Nobody minded. Good.")]

    def test_and_are_reported(self):
        (found,) = parse_subtitle_cues(STRAY).possible_names
        assert found == {"name": "So basically", "lines": 1, "used": False,
                         "example": "So basically: we went home."}

    def test_a_file_that_names_its_speakers_is_read_as_before_and_asks_nothing(self):
        text = srt("Maria: Thanks for coming.", "Maria: Shall we start?", "Sam: Happy to.")
        assert turns(text) == [("Maria", "Thanks for coming. Shall we start?"), ("Sam", "Happy to.")]
        assert parse_subtitle_cues(text).possible_names == []

    def test_exactly_half_is_not_most(self):
        assert len(parse_subtitle_cues(srt("Note: a.", "Hello there.")).possible_names) == 1
        assert parse_subtitle_cues(srt("Ann: a.", "Bo: b.", "Hello there.")).possible_names == []

    def test_a_voice_tag_is_always_a_name_and_a_colon_beside_it_is_speech(self):
        read = parse_subtitle_cues("WEBVTT\n\n" + srt("<v Ana>One thing: the hour.</v>", "Hm."))
        assert (read.cues[0]["speaker"], read.cues[0]["text"]) == ("Ana", "One thing: the hour.")
        assert read.possible_names == []

    def test_the_researchers_names_are_used_and_the_others_stay_speech(self):
        """A file that names a speaker where the speaker changes: the lines after are theirs."""
        text = srt("Welcome.", "Maria: Thanks for coming.", "It is good to be here.",
                   "So basically: we went home.", "Sam: I agree.", "It was late.", "Very late.",
                   "Yes.")
        read = parse_subtitle_cues(text, names=["Maria", "Sam", "Nobody"])
        assert {p["name"]: p["used"] for p in read.possible_names} == {
            "Maria": True, "So basically": False, "Sam": True}
        assert turns(text, ["Maria", "Sam"]) == [
            ("Speaker 1", "Welcome."),
            ("Maria", "Thanks for coming. It is good to be here. So basically: we went home."),
            ("Sam", "I agree. It was late. Very late. Yes."),
        ]

    def test_the_most_frequent_is_first(self):
        text = srt("Once: a.", *["Ana: b.", "Then more.", "And more."] * 3)
        assert [p["name"] for p in parse_subtitle_cues(text).possible_names] == ["Ana", "Once"]

    def test_a_clips_label_keeps_its_words_and_its_line(self):
        """Observations read the same cues and never join or divide them."""
        read = parse_cue_bytes(srt("Bell rings.", "Note: two children leave.", "-Come!\n-No.",
                                   "Quiet.").encode())
        assert [c["text"] for c in read.cues] == [
            "Bell rings.", "Note: two children leave.", "-Come! -No.", "Quiet."]


def _preview(k, pid, text, names=()):
    return k.c.post(f"/api/projects/{pid}/conversations/preview",
                    data={"subtitle_names": list(names)},
                    files={"file": ("t.srt", text.encode(), "text/plain")}, headers=k.H)


class TestTheTwoDoorsAgree:
    TEXT = srt("Welcome.", "Maria: What changed?", "The hour.", "So basically: less time.", "Yes.")

    def test_the_import_makes_the_turns_the_preview_counted(self, client):  # noqa: F811
        for names in ([], ["Maria"]):
            pid = _project(client)
            shown = ok(_preview(client, pid, self.TEXT, names))
            config = {
                "name": f"Interview {len(names)}", "column_mapping": shown["detected_columns"],
                "speaker_mappings": [{"original_label": s, "normalized_name": s}
                                     for s in shown["unique_speakers"]],
                "subtitle_names": names,
            }
            made = ok(client.c.post(
                f"/api/projects/{pid}/conversations/import",
                data={"import_config": json.dumps(config)},
                files={"file": ("t.srt", self.TEXT.encode(), "text/plain")}, headers=client.H))
            rows = _q("SELECT s.name, g.text FROM segments g JOIN speakers s ON s.id=g.speaker_id "
                      "WHERE g.conversation_id=:c ORDER BY g.sequence_order",
                      c=made["conversation"]["id"])
            assert len(rows) == shown["total_rows"]
            assert [tuple(r) for r in rows] == turns(self.TEXT, names)
            assert ("Maria" in {r[0] for r in rows}) is bool(names)

    def test_what_the_preview_says(self, client):  # noqa: F811
        pid = _project(client)
        said = ok(_preview(client, pid, self.TEXT))["subtitle"]
        assert (said["lines"], said["unnamed_lines"], said["warnings"]) == (5, 5, [])
        assert [(p["name"], p["used"]) for p in said["possible_names"]] == [
            ("Maria", False), ("So basically", False)]
        after = ok(_preview(client, pid, self.TEXT, ["Maria"]))["subtitle"]
        assert after["unnamed_lines"] == 1  # "Welcome.", said before anyone is named

    def test_a_csv_says_nothing_of_the_kind(self, client):  # noqa: F811
        r = client.c.post(f"/api/projects/{_project(client)}/conversations/preview",
                          files={"file": ("t.csv", b"Speaker,Text\nAna,Hi\n", "text/csv")},
                          headers=client.H)
        assert ok(r)["subtitle"] is None
