"""An MP3 with tens of thousands of tag fields cannot hang the duration probe
(tinytag GHSA-w2xj-hq5x-4xjr, fixed in 2.3.4).

tinytag 2.3.0 to 2.3.3 compared each new field with every earlier one of its type, so the
time grew with the square of their number: on 2026-12-28 this file's 80,000 fields (1.4 MB)
were still being read after 50 seconds under 2.3.2, and took 0.3 seconds under 2.3.4.
`BoundedReads` does not stop it, because the reads are few; the comparing is the cost.

The attach route calls the probe on the event loop, so while it runs nothing else in the app
answers. No advisory database carried this one when the version was taken, so the dependency
audit cannot hold the floor; this test does.

A child process with a timeout, as in `test_media_duration_hostile_m4a.py`: in-process, a
regression would stall the suite for minutes instead of failing it.
"""
from __future__ import annotations

import os
import subprocess
import sys
from pathlib import Path

BACKEND = Path(__file__).resolve().parents[1]
TIMEOUT_SECONDS = 30
FIELDS = 80_000


def _syncsafe(n: int) -> bytes:
    """ID3v2.4's four bytes of seven bits each."""
    return bytes(((n >> 21) & 127, (n >> 14) & 127, (n >> 7) & 127, n & 127))


def _many_fields_mp3(path: Path) -> Path:
    """An ID3v2.4 tag of `FIELDS` distinct performer fields, then 200 frames of silence."""
    fields = bytearray()
    for i in range(FIELDS):
        text = b"\x03performer %d" % i
        fields += b"TPE1" + _syncsafe(len(text)) + b"\x00\x00" + text
    frame = b"\xff\xfb\x90\x00" + b"\x00" * 413  # MPEG-1 layer III, 128 kbit/s, 44.1 kHz
    path.write_bytes(b"ID3\x04\x00\x00" + _syncsafe(len(fields)) + bytes(fields) + frame * 200)
    return path


def test_an_mp3_with_many_tag_fields_answers_its_length_promptly(tmp_path):
    hostile = _many_fields_mp3(tmp_path / "many-fields.mp3")
    env = {
        **os.environ,
        "MM_DATABASE_PATH": ":memory:",
        "MM_DATA_DIR": str(tmp_path / "data"),
        "MM_BACKUP_DIR": str(tmp_path / "backups"),
    }
    code = (
        "import sys; from pathlib import Path; "
        "from app.services.media_duration import _extract_duration; "
        "print(_extract_duration(Path(sys.argv[1]), 'mp3'))"
    )
    try:
        done = subprocess.run(
            [sys.executable, "-c", code, str(hostile)],
            cwd=BACKEND, env=env, capture_output=True, text=True,
            timeout=TIMEOUT_SECONDS,
        )
    except subprocess.TimeoutExpired:
        raise AssertionError(
            f"the duration probe did not return within {TIMEOUT_SECONDS} s on an MP3 with "
            f"{FIELDS:,} tag fields — tinytag is below 2.3.4 (GHSA-w2xj-hq5x-4xjr)"
        ) from None
    assert done.returncode == 0, done.stderr
    # The length itself, not just an answer: a reader that gave up on the tag would print None,
    # and this fixture would then prove nothing about reading it. 200 frames of 1,152 samples.
    assert abs(float(done.stdout.strip()) - 200 * 1152 / 44100) < 0.1
