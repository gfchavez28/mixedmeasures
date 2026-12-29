"""#1826 — the Variables view's note on a tool-maintained column says what the server says.

#1799 found the server's missing-values refusal false ("the next refresh would overwrite
anything declared here": a refresh rewrites cells, never a column's rules) and corrected it;
the client's copy of the claim, `VariableActions.tsx`'s `managed` note, was left saying it.
The client now quotes the server's sentence as `MANAGED_NO_MISSING_VALUES`; this holds the
two equal, so a change to either fails here (one sentence, two languages).
"""
import re
from pathlib import Path

from app.services.participant_dataset import (
    ACTION_MISSING_VALUES, _CODE_REFUSALS, _COLUMN_REFUSALS,
)

_TS = Path(__file__).resolve().parents[2] / "frontend" / "src" / "components" / "VariableActions.tsx"
_LEAD = "This variable is maintained by the tool. "


def _client_sentence(name: str = "MANAGED_NO_MISSING_VALUES") -> str:
    match = re.search(rf"export const {name} =\s*'([^']*)'\n", _TS.read_text(encoding="utf-8"))
    assert match, f"{name} is no longer one single-quoted literal in VariableActions.tsx"
    return match.group(1)


def test_the_client_quotes_the_servers_missing_values_sentence():
    server = _COLUMN_REFUSALS[ACTION_MISSING_VALUES]
    assert server.startswith(_LEAD), server
    assert _client_sentence() == server[len(_LEAD):]


def test_and_for_a_code_variable_whose_blank_means_something_else():
    """#2019 (b): *Applied / Not applied* took the score columns' sentence, "no usable rating"."""
    server = _CODE_REFUSALS[ACTION_MISSING_VALUES]
    assert server.startswith(_LEAD), server
    assert _client_sentence("MANAGED_CODE_NO_MISSING_VALUES") == server[len(_LEAD):]


def test_the_managed_note_says_it_and_no_longer_claims_a_refresh_overwrites_declarations():
    source = _TS.read_text(encoding="utf-8")
    managed = source[source.index("  managed: () => ({"):source.index("  ineligible_type:")]
    assert "MANAGED_NO_MISSING_VALUES" in managed
    assert "anything declared here" not in managed
