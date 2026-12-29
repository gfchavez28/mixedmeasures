"""#1763 IW-14, ended by #1233 — no import asks how a file's letters were written down.

The Append page had a *File Encoding* list, and its *Windows-1252* option sent a name the server
refused, so it had read no file since 2026-03-14. This file compared the two lists. #1233 took
the list away: the app works out the encoding itself (`services/uploaded_text.py`), one way at
every door, and shows words to check where it had to guess.

So an `encoding` sent or accepted again is a second way to read a file. ⚠️ Nothing else would
notice: FastAPI ignores a form field a route does not declare, and `request-contract.test.ts`
checks query and JSON names, not form fields.
"""

import re

from app.main import app
from tests.guard_support import BACKEND_DIR

CLIENT = BACKEND_DIR.parent / "frontend" / "src" / "lib" / "api"


def _upload_forms() -> dict[str, set[str]]:
    """Every request body that carries a file, with its field names."""
    schemas = app.openapi()["components"]["schemas"]
    forms = {name: set(s.get("properties", {})) for name, s in schemas.items()
             if name.startswith("Body_")}
    return {name: fields for name, fields in forms.items() if fields & {"file", "cue_file"}}


def _sent_form_fields() -> dict[str, set[str]]:
    return {p.name: set(re.findall(r"\.append\(\s*'([^']+)'", p.read_text(encoding="utf-8")))
            for p in sorted(CLIENT.glob("*.ts")) if ".test." not in p.name}


def test_no_upload_route_takes_an_encoding():
    forms = _upload_forms()
    # Population: the five dataset doors, two each for transcripts, documents, codings and cues.
    assert len(forms) >= 13, sorted(forms)
    assert [name for name, fields in forms.items() if "encoding" in fields] == []


def test_the_client_sends_none():
    sent = _sent_form_fields()
    assert {"file", "import_config"} <= sent["datasets.ts"]  # the scan sees the uploads
    assert "file" in sent["conversations.ts"]
    assert [name for name, fields in sent.items() if "encoding" in fields] == []
