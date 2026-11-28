"""#1763 IW-14 — every encoding the Append page offers is one the server accepts.

Found by driving the fix: the page's *Windows-1252* option sent ``windows-1252``,
and ``validate_encoding`` answers 422 to any name outside ``ALLOWED_ENCODINGS``
("Unsupported encoding 'windows-1252'. Allowed: ascii, cp1252, …"). So the option
had read no file since that list arrived (2026-03-14) — a refusal by name, about the
same codec the list holds as ``cp1252``. Nothing compared the two lists. This test reads the page's
``ENCODINGS`` array and holds each value to the server's set.
"""

import re
from pathlib import Path

from app.routers.helpers import ALLOWED_ENCODINGS

PAGE = Path(__file__).resolve().parents[2] / "frontend" / "src" / "pages" / "AppendImport.tsx"


def _offered_encodings() -> list[str]:
    src = PAGE.read_text(encoding="utf-8")
    block = re.search(r"const ENCODINGS = \[(.*?)\n\]", src, re.S)
    assert block, f"no `const ENCODINGS = [` array in {PAGE.name} — the page moved its list"
    return re.findall(r"value:\s*'([^']+)'", block.group(1))


def test_the_page_offers_encodings_at_all():
    # Population: a scan that found nothing would pass the test below vacuously.
    assert len(_offered_encodings()) >= 3


def test_every_offered_encoding_is_one_the_server_accepts():
    refused = [v for v in _offered_encodings() if v.lower().strip() not in ALLOWED_ENCODINGS]
    assert refused == [], (
        f"AppendImport offers {refused}, which routers/helpers.py::ALLOWED_ENCODINGS refuses"
    )


def test_the_check_would_catch_the_old_name():
    # Predicate falsifier: the name the page used to send IS outside the set.
    assert "windows-1252" not in ALLOWED_ENCODINGS
