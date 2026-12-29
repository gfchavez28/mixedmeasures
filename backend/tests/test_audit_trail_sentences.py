"""The audit-trail page has a sentence for every kind of entry the server writes (ROADMAP row 65, D423).

The sentences are the client's (`frontend/src/lib/audit-trail-sentences.ts`) and the entries are the
server's, so nothing but a test across the two can say that one is missing: a kind with none is drawn as
its action's name, and a detail misspelled is a detail left out, neither with an error. The entries are
read from the `log_action(…)` and `AuditEntry(…)` calls (`_calls`), so a new one fails here until it has
a sentence.
"""

from __future__ import annotations

import ast
import re
from pathlib import Path
from typing import get_args

from app.schemas.audit_trail import TrailThing
from app.services import audit
from app.services import audit_trail_page as trail
from tests.guard_support import APP_DIR, app_files
from tests.test_audit_trail_page import VARIABLE_TYPES
from tests.test_trail_words_2093 import _calls

SRC = Path(__file__).resolve().parents[2] / "frontend/src/lib"
SENTENCES = (SRC / "audit-trail-sentences.ts").read_text()
API = (SRC / "api/audit-trail.ts").read_text()


def _constants(node) -> set[str]:
    if isinstance(node, ast.IfExp):
        return _constants(node.body) | _constants(node.orelse)
    return {node.value} if isinstance(node, ast.Constant) else set()


def _actions(where: str, node) -> set[str]:
    """What an entry's action can be: a word, one of two, a constant of `audit`, or a name its function sets."""
    found = _constants(node)
    if found:
        return found
    name = ast.unparse(node)
    if hasattr(audit, name):
        return {getattr(audit, name)}
    holders = [f for f in ast.walk(ast.parse((APP_DIR / where).read_text()))
               if isinstance(f, (ast.FunctionDef, ast.AsyncFunctionDef)) and f.lineno <= node.lineno <= f.end_lineno]
    return {word for f in holders for n in ast.walk(f) if isinstance(n, ast.Assign)
            and any(ast.unparse(t) == name for t in n.targets) for word in _constants(n.value)}


def _written() -> set[str]:
    out = set()
    for where, kw in _calls():
        project = kw.get("project_id")
        if project is None or (isinstance(project, ast.Constant) and project.value is None):
            continue                                                # no project's: the page never reads it
        node = kw["entity_type"]
        types = (node.value,) if isinstance(node, ast.Constant) else VARIABLE_TYPES[ast.unparse(node)]
        actions = _actions(where, kw["action"])
        assert actions, f"{where}:{kw['action'].lineno} writes an action this test cannot read"
        out |= {f"{t}.{a}" for t in types for a in actions}
    return out


def _said() -> set[str]:
    return set(re.findall(r"^  '([a-z_]+\.[a-z_]+)': \[", SENTENCES, re.M))


def test_every_kind_of_entry_has_a_sentence_and_every_sentence_an_entry():
    written = _written()
    # The walk saw the app, and each way an action is spelled: a word, one of two, a constant, a name.
    assert len(written) > 160 and {"code.created", "code_application.code_removed", "blind_mode.reveal_codes",
                                   "note.deleted", "codebook.codebook_froze", "project.project_export"} <= written
    said = _said()
    # A variable's type is wider than what is written: marks are kept on three things, a recording on two.
    impossible = {"observation.media_offset_change"}
    assert written - said - impossible == set(), "Add a sentence to lib/audit-trail-sentences.ts"
    assert said - written == set(), "The server no longer writes these: remove their sentences"


def test_every_act_the_server_tells_apart_has_a_sentence_and_no_other():
    """#2235: the server joins like acts by these words and the client picks the sentence by them. A word the
    client lacks is said by the action's plain sentence, which tells another act than the one done."""
    table = re.search(r"^export const ACTS: .*? = \{\n(.*?)^\}", SENTENCES, re.S | re.M).group(1)
    blocks = re.split(r"^  '([a-z_]+\.[a-z_]+)': ", table, flags=re.M)[1:]
    said = {kind: set(re.findall(r"\b([a-z]+): \[", text)) for kind, text in zip(blocks[::2], blocks[1::2])}
    assert said == {kind: set(words) for kind, (words, _) in trail.ACTS.items()}
    assert set(said) <= _said()
    # A sentence chosen in the client alone, which the server cannot keep out of a run. A quote of a turn and
    # one of a part of it are one act.
    chosen_there = re.findall(r"^  '([a-z_.]+)': \[d =>", SENTENCES, re.M)
    assert chosen_there == ["excerpt.created"], "Make it an act: audit_trail_page.ACTS and ACTS here"


def test_every_detail_a_sentence_reads_is_one_the_server_writes():
    """A count's key is the server's, or `x_count` for its list `x_ids` (`audit_trail_page._travels`)."""
    read = set(re.findall(r"\bd, '([a-z_]+)'", SENTENCES)) | set(re.findall(r"\{[#@]([a-z_]+)", SENTENCES))
    read |= set(re.findall(r"\bd\.([a-z_]+)\b", SENTENCES))
    assert len(read) > 50 and {"rows_created", "segment_count", "include_media"} <= read
    server = "\n".join(p.read_text() for p in app_files(floor=150, sentinels=("services/audit_trail_page.py",)))

    def written(key: str) -> bool:
        spellings = {key, f"{key.removesuffix('_count')}_ids", key.removesuffix("_count")}
        return any(f'"{s}"' in server or re.search(rf"^    {s}: ", server, re.M) for s in spellings)

    assert {key for key in read if not written(key)} == set()
    assert not written("rows_creatd_count")                         # the check can fail


def test_the_filter_and_the_links_know_the_same_words_as_the_server():
    kinds = re.search(r"AUDIT_TRAIL_KINDS = \[(.*?)\]", API, re.S).group(1)
    assert tuple(re.findall(r"'([a-z]+)'", kinds)) == trail.KINDS
    things = re.search(r"type TrailThingType =(.*?)\n\n", API, re.S).group(1)
    assert set(re.findall(r"'([a-z_]+)'", things)) == set(get_args(TrailThing.model_fields["type"].annotation))
