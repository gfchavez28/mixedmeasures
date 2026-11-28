"""#1736 (audit F-3) — no docstring in the engine holds a lone surrogate.

`services/dataset_import.py::_csv_lines`' docstring was written with the escape
``\\ud83d\\udd34`` for 🔴. In a Python string that is NOT the emoji: a surrogate-pair
escape does not combine, so the docstring held two lone surrogate code points. The
external review of 2026-11-19 (E2) reported that the engine does not import on
Python 3.13 because of it — 3.13 cleans docstrings at compile time. NOT reproduced
here (no Python 3.13 on this machine); what is checked is the property that makes
that report moot: no docstring under ``app/`` contains a code point in
U+D800–U+DFFF, which no text can legitimately hold.

⚠️ Docstrings only. ``services/xml_text.py``'s ``_XML_ILLEGAL`` names the surrogate
RANGE in a regex on purpose — XML cannot hold one, so it strips them.
"""
import ast

from tests.guard_support import APP_DIR, app_files


def _surrogates(text: str) -> bool:
    return any(0xD800 <= ord(ch) <= 0xDFFF for ch in text)


def _docstring_hits(source: str, name: str) -> list[str]:
    tree = ast.parse(source, filename=name)
    hits = []
    for node in ast.walk(tree):
        if isinstance(node, (ast.Module, ast.ClassDef, ast.FunctionDef, ast.AsyncFunctionDef)):
            doc = ast.get_docstring(node, clean=False)
            if doc is not None and _surrogates(doc):
                hits.append(f"{name}:{node.body[0].lineno}")
    return hits


def test_no_engine_docstring_holds_a_lone_surrogate():
    files = app_files(floor=150, sentinels=("services/dataset_import.py", "services/xml_text.py"))
    hits = [
        hit
        for f in files
        for hit in _docstring_hits(f.read_text(encoding="utf-8"), str(f.relative_to(APP_DIR)))
    ]
    assert hits == [], (
        "A docstring holds a lone surrogate (an escape like \\ud83d, which does not "
        "combine into an emoji in a Python string). Write the character itself: "
        + ", ".join(hits)
    )


def test_the_reader_finds_a_planted_surrogate_and_ignores_a_regex_range():
    """Falsifier: the escape in a docstring is caught; the same range in an ordinary
    string (`xml_text.py`'s case) and a real emoji are not."""
    planted = (
        'def a():\n    """\\ud83d\\udd34 escaped."""\n\n'
        'def b():\n    """🔴 written."""\n\n'
        'PATTERN = "[\\ud800-\\udfff]"\n'
    )
    assert _docstring_hits(planted, "planted.py") == ["planted.py:2"]
