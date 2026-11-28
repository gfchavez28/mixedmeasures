"""#1780 / #1781 — what a formula error SAYS (the 2026-11-20 full audit, CB-8 and CB-9).

The formula engine's errors reach the researcher verbatim: the formula box's status
line, and since #1776 any refused save that shows the engine's reason. They were the
parser's own words — "Expected RPAREN but got '' at position 47", "Arithmetic '+'
requires numeric operands", 0-based offsets — and a single ``=`` (the commonest slip,
and what the help's ligatures drew ``==`` as) answered "Unexpected character '='".

Three kinds of assertion:
- the cases the audit named, each with the sentence it should get;
- a POPULATION over every error path the parser and evaluator have, asserting no
  parser vocabulary survives (token names, "position", "operand", "boolean",
  "argument") — with a self-check that every case DID raise, so a formula that
  stopped failing cannot thin the population silently;
- the preview no longer prints "Valid" above "could not be evaluated" (CB-9's second
  half): a formula that cannot run says so in its own field.
"""
import asyncio
import os
os.environ["MM_DATABASE_PATH"] = ":memory:"

import re

import pytest

from app.models.project import Project
from app.models.user import User
from app.routers.dataset import preview_computed_column
from app.schemas.dataset import ComputedColumnCreate
from app.services.computed_columns import ExpressionError, evaluate, parse
from app.services.dataset_import import import_dataset_csv


def _message(expression: str) -> str:
    with pytest.raises(ExpressionError) as exc:
        parse(expression)
    return str(exc.value)


# ── The audit's cases, and the sentence each gets ─────────────────────────────

def test_a_single_equals_sign_says_use_double_equals():
    """CB-8: `[Grade] = 3` answered "Unexpected character '=' at position 8"."""
    m = _message("[Grade] = 3")
    # 1-based: the = is the ninth character; the place sits inside the sentence.
    assert m == "The single = at character 9 does not compare values: use == (for example [Grade] == 3)."


def test_an_unclosed_bracket_names_the_bracket():
    m = _message("MEAN([Q1], [Q2)")
    assert "The [ at character 12 is not closed" in m


def test_a_missing_closing_paren_says_add_the_missing_paren_and_shows_the_shape():
    """CB-9's own example: "Expected RPAREN but got '' at position 47"."""
    m = _message('IF([Score] >= 3, "High", "Low"')
    assert m.startswith("The formula ends before every ( is closed: add the missing ).")
    assert "IF(condition, value if true, value if false)" in m


def test_a_missing_comma_in_IF_shows_IFs_shape():
    m = _message('IF([Score] >= 3 "High", "Low")')
    assert 'Expected a comma at character 17, but found "High".' in m
    assert "IF(condition, value if true, value if false)" in m


def test_an_extra_closing_paren_says_it_has_no_opening_one():
    assert _message("[A] + 1)") == "The ) at character 8 has no ( before it."


def test_two_values_with_nothing_between_them_ask_for_an_operator():
    m = _message("[A] [B]")
    assert "Something is missing before [B] at character 5" in m
    assert "+ or ==" in m


def test_a_dangling_operator_says_a_value_is_missing():
    assert "a value is missing after the last operator" in _message("[A] +")
    assert _message("MEAN([A], )") == "A value is missing before the ) at character 11."


def test_an_unknown_function_lists_the_ones_there_are():
    m = _message("AVERAGE([A], [B])")
    assert "Unknown function 'AVERAGE' at character 1." in m
    assert "MEAN" in m and "COALESCE" in m


def test_a_chained_comparison_says_join_them_with_AND():
    """The review's find: the banding shape read "two values need an operator"."""
    m = _message("18 <= [Age] <= 65")
    assert "The <= at character 13 starts a second comparison" in m
    assert "AND" in m
    assert "starts a second comparison" in _message("[A] == 1 == 2")


def test_the_common_slips_each_get_their_own_sentence():
    assert "is written != in a formula" in _message("[A] <> 3")
    assert "The => at character 5 is written >= in a formula" in _message("[A] => 3")
    assert "The =< at character 5 is written <= in a formula" in _message("[A] =< 3")
    bare = _message("Age > 18")
    assert "'Age' at character 1 is not a function" in bare and "[Age]" in bare
    assert "is empty" in _message("[] + 1")
    assert "is outside any function" in _message("[A], [B]")
    assert "invisible character U+200B (character 4)" in _message("[A]​+ 1")


@pytest.mark.parametrize("typed, says", [
    ("≠", "use != instead"), ("≤", "use <= instead"), ("≥", "use >= instead"),
    ("“", "use straight ones"), ("'", "double quotation marks"),
])
def test_a_typographic_symbol_says_what_to_type_instead(typed, says):
    m = _message(f"[A] {typed} 3")
    assert says in m
    assert "at character 5" in m


# ── The population: no parser vocabulary on any error path ────────────────────

#: The tokenizer's and the parser's error paths, one formula each (the review added the
#: three this list missed: `_expect` at the end where a `(` or a comma is needed, and
#: `_primary`'s comma branch).
PARSE_ERRORS = [
    "[A] @ [B]", "[A] = 3", "[A] ! [B]", "[A", "[A]]", '"open', "[A] ≠ 3",
    "([A] + [B]", "[A] + 1)", "[A] [B]", "[A] +", "* 3", "MEAN([A], )", "()",
    "IF [A]", "IF([A] > 1 2, 3)", "IF([A] > 1, 2, 3", "MEAN [A]", "MEAN([A]",
    "AVERAGE([A], [B])", "MEAN([A])", "ABS([A], [B])", "",
    "IF", "IF([A] > 1", "MEAN(, [A])",
    "18 <= [A] <= 65", "[A] <> 3", "[A] => 3", "Age > 18", "[] + 1", "[A], [B]", "[A]​+ 1",
]

#: Words that belong to the parser, never to a researcher. "argument" is in the
#: list because the arity messages used it ("requires at least 2 argument(s)").
#: The token NAMES match in capitals only: "a comma" is how a person says it.
PARSER_WORDS = re.compile(
    r"RPAREN|LPAREN|COMMA|EOF|COLREF|IDENT|(?i:position|token|operand|boolean|argument)"
)


def test_no_parse_error_speaks_the_parsers_language():
    messages = [_message(e) for e in PARSE_ERRORS]
    # Self-check: every case raised (pytest.raises above), and the population is
    # what this test claims — a formula that stopped failing would be caught there.
    assert len(messages) == len(PARSE_ERRORS) >= 30
    offenders = {e: m for e, m in zip(PARSE_ERRORS, messages) if PARSER_WORDS.search(m)}
    assert offenders == {}


def test_the_population_check_can_fail():
    """Falsifier: the old wording trips the predicate."""
    assert PARSER_WORDS.search("Expected RPAREN but got '' at position 47")
    assert PARSER_WORDS.search("Arithmetic '+' requires numeric operands")
    assert PARSER_WORDS.search("MEAN requires at least 2 argument(s), got 1")


#: Every evaluation-time refusal (the save raises these per row), on literals.
def _eval_message(expression: str) -> str:
    with pytest.raises(ExpressionError) as exc:
        evaluate(parse(expression), {})
    return str(exc.value)


@pytest.mark.parametrize("expression", [
    '"a" + 1', '"a" < 1', '-"a"', 'NOT 1', 'IF(1, 2, 3)', '1 AND 2', '1 OR 2',
    'ABS("a")', 'ROUND("a", 1)', 'ROUND(1, "a")', 'SUM(1 > 0, 2)',
])
def test_no_evaluation_error_speaks_the_parsers_language(expression):
    m = _eval_message(expression)
    assert not PARSER_WORDS.search(m), m


# ── CB-9's second half: "Valid" above "could not be evaluated" ────────────────

CONFIGS = [{"column_index": 0, "column_type": "nominal", "column_text": "School",
            "column_code": "school"}]
CSV = "School\nNorth\nSouth\nNorth\n"


def _preview(db, expression):
    p = Project(name="P", user_id=1)
    db.add(p)
    db.flush()
    dsid = import_dataset_csv(db, p.id, "D", CONFIGS, CSV)["dataset_id"]
    return asyncio.run(preview_computed_column(
        p.id, dsid, ComputedColumnCreate(column_text="X", expression=expression),
        db.get(User, 1), db,
    ))


def test_a_formula_that_cannot_run_says_so_in_its_own_field(db_session):
    """`[School] + 1` showed a green "Valid" above "could not be evaluated": the
    sentence rode `warnings`, which the dialog lists UNDER the status."""
    preview = _preview(db_session, "[School] + 1")
    assert preview["valid"] is True   # written correctly — the R form still renders
    assert preview["evaluation_error"].startswith(
        "The formula is written correctly but cannot run on the first rows:"
    )
    assert "needs a number on each side" in preview["evaluation_error"]
    assert not any("cannot run" in w or "could not be evaluated" in w for w in preview["warnings"])


def test_a_formula_that_runs_has_no_evaluation_error(db_session):
    preview = _preview(db_session, '[School] == "North"')
    assert preview["valid"] is True
    assert preview["evaluation_error"] is None


# ── The SAVE says it the same way (the review: "Expression error: " prefixed all seven) ──

def _create(db, expression):
    from fastapi import HTTPException
    from app.routers.dataset import create_computed_column
    p = Project(name="P", user_id=1)
    db.add(p)
    db.flush()
    dsid = import_dataset_csv(db, p.id, "D", CONFIGS, CSV)["dataset_id"]
    with pytest.raises(HTTPException) as exc:
        asyncio.run(create_computed_column(
            p.id, dsid, ComputedColumnCreate(column_text="X", expression=expression), db.get(User, 1), db,
        ))
    assert exc.value.status_code == 400
    return exc.value.detail


def test_a_save_that_cannot_run_says_so_in_the_previews_words(db_session):
    detail = _create(db_session, "[School] + 1")
    assert detail.startswith("The formula cannot run on this data: + needs a number on each side")
    assert "Expression error" not in detail


def test_a_save_whose_formula_is_not_written_right_says_the_sentence_alone(db_session):
    detail = _create(db_session, "[School] = 1")
    assert detail.startswith("The single = at character 10")
    assert "Expression error" not in detail
