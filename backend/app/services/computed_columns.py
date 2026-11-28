"""Expression engine for computed dataset columns.

Provides a safe, restricted expression language that researchers use to derive
new variables from existing columns.  The engine parses an expression string
into an AST, validates column references, evaluates per-row, and translates
to an R expression for the formula dialog's "R equivalent" line. (The R export
does not run that translation: it writes the evaluated values and lists each
formula as a comment — #1322.)
"""

from __future__ import annotations

import difflib
import enum
import logging
import math
import re
from dataclasses import dataclass, field, replace
from typing import Callable, Union

from ..models.dataset import VALUE_NUMERIC_TYPES, NUMERIC_COERCIBLE_TYPES
from .missing_values import column_missing_rules, is_missing

logger = logging.getLogger(__name__)


# ── Exception ────────────────────────────────────────────────────────────────


class ExpressionError(Exception):
    """Raised for expression parsing, validation, or evaluation errors."""


# ── Token types ──────────────────────────────────────────────────────────────


class TokenType(enum.Enum):
    NUMBER = "NUMBER"
    STRING = "STRING"
    COLREF = "COLREF"
    LPAREN = "LPAREN"
    RPAREN = "RPAREN"
    COMMA = "COMMA"
    PLUS = "PLUS"
    MINUS = "MINUS"
    STAR = "STAR"
    SLASH = "SLASH"
    EQ = "EQ"
    NEQ = "NEQ"
    LTE = "LTE"
    GTE = "GTE"
    LT = "LT"
    GT = "GT"
    AND = "AND"
    OR = "OR"
    NOT = "NOT"
    IF = "IF"
    IDENT = "IDENT"
    EOF = "EOF"


@dataclass
class Token:
    type: TokenType
    value: str
    pos: int


# ── AST nodes ────────────────────────────────────────────────────────────────


@dataclass(frozen=True)
class ColumnRef:
    name: str
    column_id: int | None = None
    #: #823d — may the evaluator parse this cell's TEXT when it has no
    #: ``value_numeric``? Decided ONCE, at validate time, from the column's type
    #: (``NUMERIC_COERCIBLE_TYPES``), because that is the only place the type is
    #: known: ``evaluate`` receives a bare ``{column_id: (text, numeric)}`` row
    #: and threading a type map through every caller would be a second source
    #: for one question. Default False keeps every existing node unchanged.
    coerce_numeric: bool = False
    #: #1368 — the column's own "which answer does this text name?" rule, for
    #: `[col] == "Agree"`. Decided at validate time for the same reason as
    #: `coerce_numeric`. Returns ``(code, is_label)`` or None. Not compared, so
    #: two resolved references to one column still compare equal.
    answer_code: Callable[[str], tuple[float, bool] | None] | None = field(
        default=None, compare=False, repr=False,
    )


@dataclass(frozen=True)
class Literal:
    value: float | str


@dataclass(frozen=True)
class BinaryOp:
    op: str
    left: Expr
    right: Expr


@dataclass(frozen=True)
class UnaryOp:
    op: str
    operand: Expr


@dataclass(frozen=True)
class IfExpr:
    condition: Expr
    then_expr: Expr
    else_expr: Expr


@dataclass(frozen=True)
class FunctionCall:
    name: str
    args: tuple[Expr, ...]


Expr = Union[ColumnRef, Literal, BinaryOp, UnaryOp, IfExpr, FunctionCall]


# ── Tokenizer ────────────────────────────────────────────────────────────────

_KEYWORDS: dict[str, TokenType] = {
    "AND": TokenType.AND,
    "OR": TokenType.OR,
    "NOT": TokenType.NOT,
    "IF": TokenType.IF,
}

_TOKEN_RE = re.compile(
    r"""
    (?P<COLREF>\[[^\]]+\])          |
    (?P<STRING>"[^"]*")             |
    (?P<NUMBER>\d+(?:\.\d+)?)       |
    (?P<EQ>==)                      |
    (?P<NEQ>!=)                     |
    (?P<LTE><=)                     |
    (?P<GTE>>=)                     |
    (?P<LT><)                       |
    (?P<GT>>)                       |
    (?P<PLUS>\+)                    |
    (?P<MINUS>-)                    |
    (?P<STAR>\*)                    |
    (?P<SLASH>/)                    |
    (?P<LPAREN>\()                  |
    (?P<RPAREN>\))                  |
    (?P<COMMA>,)                    |
    (?P<IDENT>[A-Za-z_]\w*)         |
    (?P<SKIP>\s+)
    """,
    re.VERBOSE,
)


# ── What a formula error SAYS (#1781 / #1780, 2026-11-23d) ──────────────────
#
# These sentences reach the researcher verbatim (the formula box's status line,
# and since #1776 any failed save that shows the engine's reason). They used to
# be the parser's own words — "Expected RPAREN but got '' at position 47" — with
# token names and a 0-based offset. They now say what is wrong in the formula's
# terms, and WHERE as a 1-based character count, which is what a person counts.

def _at(pos: int) -> str:
    """A 0-based offset as the 1-based character a person counts to."""
    return f"character {pos + 1}"


def _shown(t: Token) -> str:
    """A token as the researcher typed it."""
    if t.type == TokenType.COLREF:
        return f"[{t.value}]"
    if t.type == TokenType.STRING:
        return f'"{t.value}"'
    return t.value


#: Characters that are not part of the language, but a person reaching for one
#: meant something it HAS — so the sentence names that (#1780: the help once drew
#: `==` as one glyph, and a single `=` is the commonest slip).
_SUBSTITUTES: dict[str, str] = {
    "=": "The single = at {at} does not compare values: use == (for example [Grade] == 3).",
    "!": "The ! at {at} needs an = after it: != means “not equal to” (NOT goes before a condition).",
    "≠": "The ≠ at {at} cannot be used in a formula: use != instead.",
    "≤": "The ≤ at {at} cannot be used in a formula: use <= instead.",
    "≥": "The ≥ at {at} cannot be used in a formula: use >= instead.",
    "'": "The ' at {at} cannot start text: text goes between double quotation marks, for example \"Agree\".",
    "“": "The curly quotation mark at {at} cannot be used: use straight ones, for example \"Agree\".",
    "”": "The curly quotation mark at {at} cannot be used: use straight ones, for example \"Agree\".",
}


def _unexpected_character(expression: str, pos: int) -> str:
    ch = expression[pos]
    after = expression[pos + 1:pos + 2]
    if ch == "=" and after in ("<", ">"):
        # `=>` / `=<` — the operator meant, written the other way round.
        return f"The ={after} at {_at(pos)} is written {after}= in a formula ({after}= means “{'greater' if after == '>' else 'less'} than or equal to”)."
    if ch in _SUBSTITUTES:
        return _SUBSTITUTES[ch].format(at=_at(pos))
    if ch == "[" and after == "]":
        return f"The [ ] at {_at(pos)} is empty: a variable's name goes between them, for example [Score]."
    if not ch.isprintable():
        return f"A formula cannot contain the invisible character U+{ord(ch):04X} ({_at(pos)}); delete it and retype what is around it."
    if ch == "[":
        return (
            f"The [ at {_at(pos)} is not closed: a variable's name goes between "
            "[ and ], for example [Score]."
        )
    if ch == "]":
        return f"The ] at {_at(pos)} has no [ before it."
    if ch == '"':
        return (
            f'The quotation mark at {_at(pos)} is not closed: text goes between two '
            'quotation marks, for example "Agree".'
        )
    return f"A formula cannot contain {ch!r} ({_at(pos)})."


def tokenize(expression: str) -> list[Token]:
    """Lex an expression string into a list of Tokens ending with EOF."""
    tokens: list[Token] = []
    pos = 0
    for m in _TOKEN_RE.finditer(expression):
        if m.start() != pos:
            raise ExpressionError(_unexpected_character(expression, pos))
        pos = m.end()
        kind = m.lastgroup
        if kind == "SKIP":
            continue
        value = m.group()
        if kind == "COLREF":
            tokens.append(Token(TokenType.COLREF, value[1:-1], m.start()))
        elif kind == "STRING":
            tokens.append(Token(TokenType.STRING, value[1:-1], m.start()))
        elif kind == "NUMBER":
            tokens.append(Token(TokenType.NUMBER, value, m.start()))
        elif kind == "IDENT":
            tt = _KEYWORDS.get(value.upper(), TokenType.IDENT)
            tokens.append(Token(tt, value.upper() if tt != TokenType.IDENT else value, m.start()))
        else:
            tt = TokenType[kind]
            tokens.append(Token(tt, value, m.start()))

    if pos != len(expression):
        raise ExpressionError(_unexpected_character(expression, pos))
    tokens.append(Token(TokenType.EOF, "", len(expression)))
    return tokens


# ── Parser ───────────────────────────────────────────────────────────────────

_KNOWN_FUNCTIONS = {
    "MEAN", "SUM", "MIN", "MAX", "COUNT_VALID",
    "ABS", "ROUND", "IS_MISSING", "COALESCE",
}

_FUNC_ARG_COUNTS: dict[str, tuple[int, int | None]] = {
    # name -> (min_args, max_args)  None = unlimited
    "ABS": (1, 1),
    "IS_MISSING": (1, 1),
    "COALESCE": (2, 2),
    "ROUND": (2, 2),
    "MEAN": (2, None),
    "SUM": (2, None),
    "MIN": (2, None),
    "MAX": (2, None),
    "COUNT_VALID": (2, None),
}

_COMPARISON_OPS = {TokenType.EQ, TokenType.NEQ, TokenType.LT, TokenType.GT, TokenType.LTE, TokenType.GTE}


class _Parser:
    def __init__(self, tokens: list[Token]) -> None:
        self._tokens = tokens
        self._pos = 0

    def parse(self) -> Expr:
        expr = self._or_expr()
        if self._peek().type != TokenType.EOF:
            t = self._peek()
            if t.type == TokenType.RPAREN:
                raise ExpressionError(f"The ) at {_at(t.pos)} has no ( before it.")
            if t.type == TokenType.COMMA:
                raise ExpressionError(
                    f"The comma at {_at(t.pos)} is outside any function: a comma separates a "
                    "function's values, as in MEAN([Q1], [Q2])."
                )
            raise ExpressionError(
                f"Something is missing before {_shown(t)} at {_at(t.pos)}: two values "
                "need an operator between them, such as + or ==."
            )
        return expr

    # ── helpers ──

    def _peek(self) -> Token:
        return self._tokens[self._pos]

    def _advance(self) -> Token:
        t = self._tokens[self._pos]
        self._pos += 1
        return t

    #: What `_expect` names, in the formula's own terms (never a token type's name).
    _EXPECTED_WORDS = {
        TokenType.RPAREN: "a )",
        TokenType.LPAREN: "a (",
        TokenType.COMMA: "a comma",
    }

    def _expect(self, tt: TokenType, usage: str | None = None) -> Token:
        """Consume a `tt`, or say what is missing. `usage`, when given, is the
        construct's own shape (``IF(condition, value if true, value if false)``),
        added because "a comma is missing" alone does not say which part."""
        t = self._advance()
        if t.type != tt:
            wanted = self._EXPECTED_WORDS.get(tt, tt.value)
            if t.type == TokenType.EOF:
                if tt == TokenType.RPAREN:
                    message = "The formula ends before every ( is closed: add the missing )."
                else:
                    message = f"The formula ends where {wanted} is needed."
            else:
                message = f"Expected {wanted} at {_at(t.pos)}, but found {_shown(t)}."
            if usage:
                message += f" It is written {usage}."
            raise ExpressionError(message)
        return t

    # ── grammar rules (lowest → highest precedence) ──

    def _or_expr(self) -> Expr:
        left = self._and_expr()
        while self._peek().type == TokenType.OR:
            self._advance()
            right = self._and_expr()
            left = BinaryOp("OR", left, right)
        return left

    def _and_expr(self) -> Expr:
        left = self._not_expr()
        while self._peek().type == TokenType.AND:
            self._advance()
            right = self._not_expr()
            left = BinaryOp("AND", left, right)
        return left

    def _not_expr(self) -> Expr:
        if self._peek().type == TokenType.NOT:
            self._advance()
            operand = self._not_expr()
            return UnaryOp("NOT", operand)
        return self._comparison()

    def _comparison(self) -> Expr:
        left = self._addition()
        if self._peek().type in _COMPARISON_OPS:
            op_token = self._advance()
            nxt = self._peek()
            if op_token.type == TokenType.LT and nxt.type == TokenType.GT and nxt.pos == op_token.pos + 1:
                # Excel's and SPSS's "not equal".
                raise ExpressionError(
                    f"The <> at {_at(op_token.pos)} is written != in a formula (“not equal to”)."
                )
            right = self._addition()
            if self._peek().type in _COMPARISON_OPS:
                # `18 <= [Age] <= 65` — the banding shape, which reads as two comparisons.
                chained = self._peek()
                raise ExpressionError(
                    f"The {chained.value} at {_at(chained.pos)} starts a second comparison: compare "
                    "one pair at a time and join them with AND, as in [Age] >= 18 AND [Age] <= 65."
                )
            return BinaryOp(op_token.value, left, right)
        return left

    def _addition(self) -> Expr:
        left = self._multiplication()
        while self._peek().type in (TokenType.PLUS, TokenType.MINUS):
            op_token = self._advance()
            right = self._multiplication()
            left = BinaryOp(op_token.value, left, right)
        return left

    def _multiplication(self) -> Expr:
        left = self._unary()
        while self._peek().type in (TokenType.STAR, TokenType.SLASH):
            op_token = self._advance()
            right = self._unary()
            left = BinaryOp(op_token.value, left, right)
        return left

    def _unary(self) -> Expr:
        if self._peek().type == TokenType.MINUS:
            self._advance()
            operand = self._unary()
            return UnaryOp("-", operand)
        return self._primary()

    def _primary(self) -> Expr:
        t = self._peek()

        if t.type == TokenType.NUMBER:
            self._advance()
            return Literal(float(t.value))

        if t.type == TokenType.STRING:
            self._advance()
            return Literal(t.value)

        if t.type == TokenType.COLREF:
            self._advance()
            return ColumnRef(t.value)

        if t.type == TokenType.LPAREN:
            self._advance()
            expr = self._or_expr()
            self._expect(TokenType.RPAREN)
            return expr

        if t.type == TokenType.IF:
            return self._parse_if()

        if t.type == TokenType.IDENT:
            return self._parse_function_call()

        if t.type == TokenType.EOF:
            raise ExpressionError(
                "The formula ends too soon: a value is missing after the last operator."
            )
        if t.type in (TokenType.RPAREN, TokenType.COMMA):
            what = "the )" if t.type == TokenType.RPAREN else "the comma"
            raise ExpressionError(f"A value is missing before {what} at {_at(t.pos)}.")
        raise ExpressionError(f"{_shown(t)} at {_at(t.pos)} needs a value before it.")

    _IF_USAGE = "IF(condition, value if true, value if false)"

    def _parse_if(self) -> IfExpr:
        self._advance()  # consume IF
        self._expect(TokenType.LPAREN, self._IF_USAGE)
        condition = self._or_expr()
        self._expect(TokenType.COMMA, self._IF_USAGE)
        then_expr = self._or_expr()
        self._expect(TokenType.COMMA, self._IF_USAGE)
        else_expr = self._or_expr()
        self._expect(TokenType.RPAREN, self._IF_USAGE)
        return IfExpr(condition, then_expr, else_expr)

    def _parse_function_call(self) -> FunctionCall:
        name_token = self._advance()
        name = name_token.value.upper()
        if name not in _KNOWN_FUNCTIONS and self._peek().type != TokenType.LPAREN:
            # A bare word: almost always a variable written without its brackets.
            raise ExpressionError(
                f"'{name_token.value}' at {_at(name_token.pos)} is not a function: a variable's "
                f"name goes between [ and ], for example [{name_token.value}]."
            )
        if name not in _KNOWN_FUNCTIONS:
            raise ExpressionError(
                f"Unknown function '{name_token.value}' at {_at(name_token.pos)}. "
                f"The functions are {', '.join(sorted(_KNOWN_FUNCTIONS))}."
            )
        usage = f"{name}(…)"
        self._expect(TokenType.LPAREN, usage)
        args: list[Expr] = [self._or_expr()]
        while self._peek().type == TokenType.COMMA:
            self._advance()
            args.append(self._or_expr())
        self._expect(TokenType.RPAREN, usage)

        min_args, max_args = _FUNC_ARG_COUNTS[name]
        if len(args) < min_args:
            raise ExpressionError(
                f"{name} needs at least {min_args} values separated by commas; "
                f"it has {len(args)}."
            )
        if max_args is not None and len(args) > max_args:
            raise ExpressionError(
                f"{name} takes at most {max_args} "
                f"{'value' if max_args == 1 else 'values'}; it has {len(args)}."
            )
        return FunctionCall(name, tuple(args))


def parse(expression: str) -> Expr:
    """Parse an expression string into an AST.

    Raises ExpressionError on syntax errors.
    """
    if not expression or not expression.strip():
        raise ExpressionError("The formula is empty.")
    tokens = tokenize(expression)
    return _Parser(tokens).parse()


# ── Validator ────────────────────────────────────────────────────────────────

# Numeric-OPERAND eligibility (formula arithmetic/aggregation). Aliases the single
# source of truth in models/dataset.py (#399). ColumnInfo.column_type is a string,
# but ColumnType is a (str, Enum) so string membership in this frozenset works.
_NUMERIC_TYPES = VALUE_NUMERIC_TYPES
# Types whose cells may hold a number the formula should read, even though the
# import never computed a `value_numeric` for them (#823d). See the set's own
# comment in models/dataset.py for why they are NOT in `_NUMERIC_TYPES`.
_COERCIBLE_TYPES = NUMERIC_COERCIBLE_TYPES


@dataclass
class ColumnInfo:
    """Metadata about an available column for validation."""
    id: int
    code: str | None
    text: str
    column_type: str
    #: #1368 — the column's declared ``{label: code}`` dictionary (``{}`` when it
    #: declares none) and its missing rules, so `==` with a quoted answer can be
    #: judged the way the column's cells were numbered. Built by `column_info`.
    label_to_code: dict[str, float] = field(default_factory=dict)
    missing_rules: object = None


def column_info(col) -> ColumnInfo:
    """THE projection of a `DatasetColumn` the formula validator reads (#1368).

    Four call sites built this by hand (the preview, create and update
    endpoints, and `evaluate_computed_column`); a field added to one and not
    the others is how a preview and a save disagree.
    """
    from .value_labels import column_label_to_code

    return ColumnInfo(
        id=col.id,
        code=col.column_code,
        text=col.column_text,
        column_type=(
            col.column_type.value if hasattr(col.column_type, "value")
            else str(col.column_type)
        ),
        label_to_code=column_label_to_code(col),
        missing_rules=column_missing_rules(col),
    )


def _answer_code_rule(info: ColumnInfo):
    """How a TEXT names an answer on this column — the writers' own rule.

    Labelled column: `value_labels.text_code_resolver` (exact label, then the
    label without case — the import's rule, #1107 — then a bare number). A
    binary column with no labels: the import's yes/no vocabulary
    (`_compute_value_numeric`). Anything else: a bare number only.
    Returns ``(code, is_label)`` — ``is_label`` is True when the text named a
    LABEL (or a binary word), False when it was read as a bare number.
    """
    from .value_labels import text_code_resolver

    if not info.label_to_code and info.column_type == "binary":
        from .dataset_import import _compute_value_numeric

        def binary(text: str):
            code = _compute_value_numeric(text, "binary", None)
            return None if code is None else (code, True)
        return binary

    resolve = text_code_resolver(info.label_to_code)

    def rule(text: str):
        hit = resolve(text)
        return None if hit is None else (hit[0], hit[1] is not None)
    return rule


@dataclass
class ValidationResult:
    """Result of validating an expression against available columns."""
    resolved_ast: Expr
    dependency_ids: list[int]
    warnings: list[str]


def validate(
    ast: Expr,
    columns: list[ColumnInfo],
    self_column_id: int | None = None,
) -> ValidationResult:
    """Validate an AST against available columns.

    Resolves ColumnRef names to column IDs. Checks for self-reference.
    Returns resolved AST, dependency IDs, and warnings.

    Raises ExpressionError if a column reference cannot be resolved.
    """
    code_map: dict[str, list[ColumnInfo]] = {}
    text_map: dict[str, list[ColumnInfo]] = {}
    for c in columns:
        if c.code:
            code_map.setdefault(c.code.lower(), []).append(c)
        text_map.setdefault(c.text.lower(), []).append(c)

    dependency_ids: list[int] = []
    warnings: list[str] = []

    def _resolve(node: Expr) -> Expr:
        if isinstance(node, ColumnRef):
            key = node.name.lower()
            # Try code first
            matches = code_map.get(key, [])
            if not matches:
                matches = text_map.get(key, [])
            if not matches:
                all_names = []
                for c in columns:
                    if c.code:
                        all_names.append(c.code)
                    all_names.append(c.text)
                suggestions = difflib.get_close_matches(node.name, all_names, n=3, cutoff=0.5)
                hint = f" Did you mean: {', '.join(suggestions)}?" if suggestions else ""
                raise ExpressionError(f"Unknown column '{node.name}'.{hint}")
            if len(matches) > 1:
                raise ExpressionError(
                    f"Ambiguous column reference '{node.name}' — "
                    f"matches {len(matches)} columns"
                )
            col = matches[0]
            if col.id not in dependency_ids:
                dependency_ids.append(col.id)
            return replace(
                node,
                column_id=col.id,
                coerce_numeric=col.column_type in NUMERIC_COERCIBLE_TYPES,
                answer_code=_answer_code_rule(col),
            )

        if isinstance(node, Literal):
            return node

        if isinstance(node, BinaryOp):
            left = _resolve(node.left)
            right = _resolve(node.right)
            # #1368 — `[col] == "Agree"` compares the ANSWER. Say so when the
            # quoted text can never be one: a missing value (missing is checked
            # first and is never equal to anything), or, on a column with a
            # dictionary, a word that is none of its labels.
            quoted = _quoted_answer(BinaryOp(node.op, left, right))
            if quoted is not None:
                ref, text = quoted
                col_info = next((c for c in columns if c.id == ref.column_id), None)
                if col_info is not None:
                    hit = ref.answer_code(text) if ref.answer_code else None
                    if is_missing(text, col_info.missing_rules):
                        warnings.append(
                            f"\"{text}\" is a missing value in column "
                            f"'{col_info.text}', and a missing answer equals "
                            f"nothing, so this comparison never matches; to find "
                            f"those answers use IS_MISSING([{ref.name}])."
                        )
                    elif (
                        (col_info.label_to_code or col_info.column_type == "binary")
                        and (hit is None or not hit[1])
                        and _strip_numeric_text(text) is None
                    ):
                        shown = ", ".join(
                            f"\"{label}\"" for label in list(col_info.label_to_code)[:6]
                        )
                        more = " …" if len(col_info.label_to_code) > 6 else ""
                        answers = (
                            f"its answers are {shown}{more}" if shown
                            else "it holds yes/no answers"
                        )
                        warnings.append(
                            f"\"{text}\" is not an answer in column "
                            f"'{col_info.text}' ({answers}), so this comparison "
                            f"never matches."
                        )
            # #823d — an ORDERED comparison requires numbers and RAISES
            # without them, but nothing warned: `IF([sex] < 45, …)` reported
            # "Valid" with no warnings, previewed null for every row, and 400'd
            # on save. Arithmetic had this warning; `<` `>` `<=` `>=` did not,
            # and they are what a banding formula is built from.
            if node.op in ("<", ">", "<=", ">="):
                for side in (left, right):
                    if isinstance(side, ColumnRef):
                        col_info = next(
                            (c for c in columns if c.id == side.column_id), None
                        )
                        if (
                            col_info
                            and col_info.column_type not in _NUMERIC_TYPES
                            and col_info.column_type not in _COERCIBLE_TYPES
                        ):
                            warnings.append(
                                f"Comparison '{node.op}' needs numbers, and column "
                                f"'{col_info.text}' (type: {col_info.column_type}) "
                                f"holds text; this expression will produce no value."
                            )
            # Warn on arithmetic with non-numeric columns
            if node.op in ("+", "-", "*", "/"):
                for side in (left, right):
                    if isinstance(side, ColumnRef):
                        col_info = next(
                            (c for c in columns if c.id == side.column_id), None
                        )
                        if col_info and col_info.column_type not in _NUMERIC_TYPES:
                            warnings.append(
                                f"Arithmetic on non-numeric column '{col_info.text}' "
                                f"(type: {col_info.column_type})"
                            )
            return replace(node, left=left, right=right)

        if isinstance(node, UnaryOp):
            return replace(node, operand=_resolve(node.operand))

        if isinstance(node, IfExpr):
            return replace(
                node,
                condition=_resolve(node.condition),
                then_expr=_resolve(node.then_expr),
                else_expr=_resolve(node.else_expr),
            )

        if isinstance(node, FunctionCall):
            resolved_args = tuple(_resolve(a) for a in node.args)
            # Warn when a row-wise aggregate references a non-numeric column. Its
            # cells contribute no numeric value and are silently treated as
            # missing at eval time (#360), so an all-text column would yield an
            # empty (NULL) result row-by-row. ordinal/numeric/percentage/binary
            # count as numeric (post scale-map, ordinal cells carry value_numeric).
            if node.name in ("MEAN", "SUM", "MIN", "MAX", "COUNT_VALID"):
                for arg in resolved_args:
                    if isinstance(arg, ColumnRef):
                        col_info = next(
                            (c for c in columns if c.id == arg.column_id), None
                        )
                        if col_info and col_info.column_type not in _NUMERIC_TYPES:
                            warnings.append(
                                f"{node.name}() includes non-numeric column "
                                f"'{col_info.text}' (type: {col_info.column_type}); "
                                f"its values are treated as missing."
                            )
            return replace(node, args=resolved_args)

        return node  # pragma: no cover

    resolved = _resolve(ast)

    if self_column_id is not None and self_column_id in dependency_ids:
        raise ExpressionError("A formula cannot use its own column.")

    return ValidationResult(resolved, dependency_ids, warnings)


# ── Evaluator ────────────────────────────────────────────────────────────────

# Internal value tags
_NUM = "numeric"
_TXT = "text"
_BOOL = "bool"
_NULL = "null"

# Internal value type: (tag, payload)
_Val = tuple[str, object]


def _format_number(v: float) -> str:
    """Format a float for value_text — drop trailing .0 for integers."""
    if math.isinf(v) or math.isnan(v):
        return str(v)
    if v == int(v):
        return str(int(v))
    return str(v)


def _strip_numeric_text(text: str) -> float | None:
    """THE cell-to-number rule (`dataset_import._strip_numeric`), lazily imported."""
    from .dataset_import import _strip_numeric
    return _strip_numeric(text)


def _quoted_answer(node: "BinaryOp") -> tuple[ColumnRef, str] | None:
    """`[col] == "text"` / `"text" != [col]` — the column side and the text.

    #1368: only this SHAPE is judged as an answer. A quoted text met by any
    other expression (`IF(…) == "x"`, `COALESCE([a], [b]) == "x"`) keeps the
    plain comparison, because only a direct reference knows its cell's text.
    """
    if node.op not in ("==", "!="):
        return None
    for ref, other in ((node.left, node.right), (node.right, node.left)):
        if (
            isinstance(ref, ColumnRef)
            and isinstance(other, Literal)
            and isinstance(other.value, str)
        ):
            return ref, other.value
    return None


#: #1368 D4 — the first version of Mixed Measures whose STORED computed values
#: read a quoted text as the cell's answer (`_quoted_answer`). A value an
#: earlier version stored can differ (`[q1] == "Agree"` was FALSE on every row
#: of a labelled column), so a `.mmproject` stating an earlier `app_version`
#: has its matching columns marked out of date on import, as migration
#: `b5d1f7a3c9e2` marks those already in a database. A fixed boundary, NOT the
#: current version — it never moves with a release bump; it moves only if the
#: rule ships in a different release than this one.
QUOTED_ANSWER_RULE_VERSION = "1.5.8"


def compares_a_quoted_answer(expression: str | None) -> bool:
    """Does this formula hold the shape #1368 changed — `[col] == "text"` / `!=`?

    Asked by the `.mmproject` import (#1368 D4) through the evaluator's own
    `_quoted_answer`, so what it marks out of date is exactly what the
    evaluator now reads differently, at any depth (`IF(...)`, `NOT`, an
    argument). A formula that does not parse answers False: Recompute could
    not run it, so "out of date" would offer a remedy that fails.
    """
    if not expression:
        return False
    try:
        root = parse(expression)
    except ExpressionError:
        return False
    stack: list[Expr] = [root]
    while stack:
        node = stack.pop()
        if isinstance(node, BinaryOp):
            if _quoted_answer(node) is not None:
                return True
            stack.extend((node.left, node.right))
        elif isinstance(node, UnaryOp):
            stack.append(node.operand)
        elif isinstance(node, IfExpr):
            stack.extend((node.condition, node.then_expr, node.else_expr))
        elif isinstance(node, FunctionCall):
            stack.extend(node.args)
    return False


def _same_answer(ref: ColumnRef, text: str, cell_text: str | None, number: float) -> bool:
    """Does a quoted ``text`` name the answer in a cell that holds a NUMBER?

    #1368. The cell's number is a CODE whenever the column carries labels (the
    label is in ``value_text``, the code in ``value_numeric``), so comparing the
    quoted text with the number's spelling — the pre-fix rule — was false on
    every row of every labelled column. Three readings, in order:

      1. the quoted text is one of the column's LABELS (or a binary yes/no
         word): equal when the cell's TEXT names the same code under the same
         rule. Text against text, so a reverse or flipping primary (which moves
         ``value_numeric`` and leaves the text) cannot change the answer;
      2. otherwise the cell's text, without case or surrounding spaces (the
         writers' `_match_key`) — `[flag] == "TRUE"`, `[inc] == "4.0"`;
      3. otherwise the pre-fix reading, the number's spelling — so a quoted CODE
         (`[q1] == "4"`) still matches what it matched before.
    """
    from .value_labels import _match_key

    rule = ref.answer_code
    if rule is not None and cell_text is not None:
        named = rule(text)
        if named is not None and named[1]:
            cell = rule(cell_text)
            return cell is not None and cell[0] == named[0]
    if cell_text is not None and _match_key(text) == _match_key(cell_text):
        return True
    return text == _format_number(number)


def _eval(
    node: Expr,
    row: dict[int, tuple[str | None, float | None]],
    missing_rules: dict[int, list | None] | None = None,
) -> _Val:
    """Recursively evaluate an AST node against one row of data."""

    if isinstance(node, Literal):
        if isinstance(node.value, str):
            return (_TXT, node.value)
        return (_NUM, node.value)

    if isinstance(node, ColumnRef):
        if node.column_id is None:
            raise ExpressionError("Unresolved column reference (run validator first)")
        pair = row.get(node.column_id)
        if pair is None:
            return (_NULL, None)
        vt, vn = pair
        # #599/#592: missing text is SQL NULL. Missingness is decided by the
        # column's declared rules when present, else the recognized-N/A
        # defaults (`is_missing`), and is checked BEFORE the numeric branch,
        # keyed on value_text (§I.4) — a #594-class writer (recode mapping
        # "N/A" → 99) can leave a numeric on a missing-text cell, and it must
        # not evaluate. Pre-fix, missing text made arithmetic abort the WHOLE
        # recompute on one refusal cell, and IF([Q7] == 3, …) counted the
        # refusal as FALSE. Genuine text keeps the TXT fallback (load-bearing
        # for `==` comparisons on text columns). ⚠️ The R export does NOT re-run
        # this: it writes the values computed here (#1322), because no R column
        # can type its cells one at a time the way this branch does.
        if vt is not None and is_missing(
            vt, missing_rules.get(node.column_id) if missing_rules else None
        ):
            return (_NULL, None)
        if vn is not None:
            return (_NUM, float(vn))
        if vt is not None:
            # #823d — a DEMOGRAPHIC column never gets a `value_numeric`
            # (`_compute_value_numeric` returns None for the type), and the
            # importer assigns it to `age`, `income`, `sex`, `race`. Without
            # this, `[age] < 45` met a `_TXT` operand and RAISED, so the formula
            # a researcher would reach for to band a continuous variable was
            # un-runnable on exactly the columns real survey data arrives in.
            #
            # ⚠️ Per CELL, never per column: a cell that parses is a number, one
            # that does not stays text. So `sex` ("Male") behaves exactly as
            # before, and the `_TXT` fallback that `==` comparisons depend on is
            # untouched for every other type.
            if node.coerce_numeric:
                # THE cell-to-number rule, shared with the importer rather than
                # re-implemented: a demographic "42" and a numeric "42" must
                # parse identically (currency/percent stripping, and the
                # non-finite rejection #689 depends on). Imported inside the
                # branch because `dataset_import` is a heavy module and this is
                # the only site that needs it.
                from .dataset_import import _strip_numeric
                coerced = _strip_numeric(vt)
                if coerced is not None:
                    return (_NUM, coerced)
            return (_TXT, vt)
        return (_NULL, None)

    if isinstance(node, UnaryOp):
        val = _eval(node.operand, row, missing_rules)
        if node.op == "-":
            if val[0] == _NULL:
                return (_NULL, None)
            if val[0] != _NUM:
                raise ExpressionError("A minus sign can only go before a number, and this value is not one.")
            return (_NUM, -val[1])
        if node.op == "NOT":
            if val[0] == _NULL:
                return (_NULL, None)
            if val[0] != _BOOL:
                raise ExpressionError("NOT goes before a condition, such as NOT [Age] > 18.")
            return (_BOOL, not val[1])

    if isinstance(node, BinaryOp):
        return _eval_binary(node, row, missing_rules)

    if isinstance(node, IfExpr):
        cond = _eval(node.condition, row, missing_rules)
        if cond[0] == _NULL:
            return (_NULL, None)
        if cond[0] != _BOOL:
            raise ExpressionError("The first part of IF must be a condition, such as [Age] > 18.")
        if cond[1]:
            return _eval(node.then_expr, row, missing_rules)
        return _eval(node.else_expr, row, missing_rules)

    if isinstance(node, FunctionCall):
        return _eval_function(node, row, missing_rules)

    raise ExpressionError(f"Unknown AST node type: {type(node)}")  # pragma: no cover


def _eval_binary(
    node: BinaryOp, row: dict, missing_rules: dict[int, list | None] | None = None,
) -> _Val:
    quoted = _quoted_answer(node)
    if quoted is not None:
        # #1368 — a quoted text against a column is compared with the ANSWER.
        ref, text = quoted
        cell = _eval(ref, row, missing_rules)
        if cell[0] == _NULL:
            return (_NULL, None)
        if cell[0] == _TXT:
            same = cell[1] == text  # unchanged: a text cell compares exactly
        else:
            pair = row.get(ref.column_id)
            same = _same_answer(ref, text, pair[0] if pair else None, cell[1])
        return (_BOOL, same if node.op == "==" else not same)

    left = _eval(node.left, row, missing_rules)
    right = _eval(node.right, row, missing_rules)

    # Boolean operators
    if node.op == "AND":
        if left[0] == _NULL:
            if right[0] == _BOOL and right[1] is False:
                return (_BOOL, False)
            return (_NULL, None)
        if right[0] == _NULL:
            if left[0] == _BOOL and left[1] is False:
                return (_BOOL, False)
            return (_NULL, None)
        if left[0] != _BOOL or right[0] != _BOOL:
            raise ExpressionError("AND joins two conditions (such as [Age] > 18), and one side here is not a condition.")
        return (_BOOL, left[1] and right[1])

    if node.op == "OR":
        if left[0] == _NULL:
            if right[0] == _BOOL and right[1] is True:
                return (_BOOL, True)
            return (_NULL, None)
        if right[0] == _NULL:
            if left[0] == _BOOL and left[1] is True:
                return (_BOOL, True)
            return (_NULL, None)
        if left[0] != _BOOL or right[0] != _BOOL:
            raise ExpressionError("OR joins two conditions (such as [Age] > 18), and one side here is not a condition.")
        return (_BOOL, left[1] or right[1])

    # Null propagation for all remaining ops
    if left[0] == _NULL or right[0] == _NULL:
        return (_NULL, None)

    # Equality / inequality — work on both text and numeric
    if node.op in ("==", "!="):
        # If either is text, compare as text
        if left[0] == _TXT or right[0] == _TXT:
            lv = left[1] if left[0] == _TXT else _format_number(left[1])
            rv = right[1] if right[0] == _TXT else _format_number(right[1])
            result = lv == rv if node.op == "==" else lv != rv
        else:
            result = left[1] == right[1] if node.op == "==" else left[1] != right[1]
        return (_BOOL, result)

    # Ordered comparison — numeric only
    if node.op in ("<", ">", "<=", ">="):
        if left[0] != _NUM or right[0] != _NUM:
            raise ExpressionError(
                f"{node.op} compares numbers, and one side here is not a number."
            )
        lv, rv = left[1], right[1]
        if node.op == "<":
            return (_BOOL, lv < rv)
        if node.op == ">":
            return (_BOOL, lv > rv)
        if node.op == "<=":
            return (_BOOL, lv <= rv)
        return (_BOOL, lv >= rv)

    # Arithmetic — numeric only
    if node.op in ("+", "-", "*", "/"):
        if left[0] != _NUM or right[0] != _NUM:
            raise ExpressionError(
                f"{node.op} needs a number on each side, and one side here is not a number."
            )
        if node.op == "/" and right[1] == 0:
            return (_NULL, None)
        ops = {"+": lambda a, b: a + b, "-": lambda a, b: a - b,
               "*": lambda a, b: a * b, "/": lambda a, b: a / b}
        return (_NUM, ops[node.op](left[1], right[1]))

    raise ExpressionError(f"Unknown operator '{node.op}'")  # pragma: no cover


def _eval_function(
    node: FunctionCall, row: dict, missing_rules: dict[int, list | None] | None = None,
) -> _Val:
    name = node.name

    if name == "IS_MISSING":
        val = _eval(node.args[0], row, missing_rules)
        return (_BOOL, val[0] == _NULL)

    if name == "COALESCE":
        val = _eval(node.args[0], row, missing_rules)
        if val[0] == _NULL:
            return _eval(node.args[1], row, missing_rules)
        return val

    if name == "ABS":
        val = _eval(node.args[0], row, missing_rules)
        if val[0] == _NULL:
            return (_NULL, None)
        if val[0] != _NUM:
            raise ExpressionError("ABS takes a number, and this value is not one.")
        return (_NUM, abs(val[1]))

    if name == "ROUND":
        val = _eval(node.args[0], row, missing_rules)
        digits_val = _eval(node.args[1], row, missing_rules)
        if val[0] == _NULL:
            return (_NULL, None)
        if val[0] != _NUM:
            raise ExpressionError("ROUND's first value must be a number.")
        if digits_val[0] != _NUM:
            raise ExpressionError("ROUND's second value is the number of decimal places, so it must be a number.")
        return (_NUM, round(val[1], int(digits_val[1])))

    # Row-wise aggregates: MEAN, SUM, MIN, MAX, COUNT_VALID
    if name in ("MEAN", "SUM", "MIN", "MAX", "COUNT_VALID"):
        values: list[float] = []
        for arg in node.args:
            v = _eval(arg, row, missing_rules)
            # Treat a missing cell (_NULL) OR an unmappable text cell (_TXT) as
            # missing and skip it (#360). A _TXT here means a column reference
            # resolved to a value that has value_text but no value_numeric — e.g.
            # an ordinal/Likert column with a single typo'd label ("Srongly
            # Disagree") that never got a numeric value. Raising on it 500'd the
            # whole computed column for one bad cell. ⚠️ This is the evaluator's
            # own rule, and nothing in R reproduces it for a TEXT cell: the R
            # export writes the values computed here and never re-runs the
            # formula (#1322), and the formula dialog's R line (`_to_r_function`)
            # agrees with this on NUMERIC columns only — including the empty
            # case below, which it maps to NA rather than R's 0 / NaN.
            if v[0] == _NULL or v[0] == _TXT:
                continue
            if v[0] != _NUM:
                raise ExpressionError(f"{name} takes numbers only.")
            values.append(v[1])

        if name == "COUNT_VALID":
            return (_NUM, float(len(values)))

        if not values:
            return (_NULL, None)

        if name == "MEAN":
            return (_NUM, sum(values) / len(values))
        if name == "SUM":
            return (_NUM, sum(values))
        if name == "MIN":
            return (_NUM, min(values))
        if name == "MAX":
            return (_NUM, max(values))

    raise ExpressionError(f"Unknown function '{name}'")  # pragma: no cover


def evaluate(
    ast: Expr,
    row_data: dict[int, tuple[str | None, float | None]],
    missing_rules: dict[int, list | None] | None = None,
) -> tuple[str | None, float | None]:
    """Evaluate a validated AST against one row of data.

    Args:
        ast: Validated AST (ColumnRef nodes must have column_id set).
        row_data: {column_id: (value_text, value_numeric)} for this row.
        missing_rules: per-column parsed missing declarations (#592) —
            {column_id: rules-or-None}. Omitted/None = every column uses the
            recognized-N/A defaults (a column absent from the map likewise).

    Returns:
        (value_text, value_numeric) result tuple.
    """
    result = _eval(ast, row_data, missing_rules)
    tag, val = result

    if tag == _NULL:
        return (None, None)
    if tag == _NUM:
        return (_format_number(val), val)
    if tag == _TXT:
        return (val, None)
    if tag == _BOOL:
        return ("TRUE" if val else "FALSE", 1.0 if val else 0.0)
    return (None, None)  # pragma: no cover


# ── R Translator ─────────────────────────────────────────────────────────────

_R_BINARY_OPS = {
    "AND": "&",
    "OR": "|",
}


def to_r_expression(
    ast: Expr,
    column_r_names: dict[int, str],
    df_name: str = "df",
) -> str:
    """Convert a validated AST to an R expression string.

    🔴 **Its one consumer is the formula dialog's "R equivalent" line**
    (`routers/dataset.py`'s preview → `ColumnFormDialog`). The R EXPORT does not
    call it and must not (#1322): an executed translation cannot reproduce the
    evaluator, which types each CELL on its own (`_eval`) where an R column holds
    one type, so the export writes the stored values and lists formulas as
    comments. What this function promises is narrower: on a frame of NUMERIC
    columns, the expression computes what `evaluate` computes, NA where it
    returns NULL — `test_computed_columns_r_translation.py` runs it in R to say
    so. Three rules exist for that promise and each is pinned by a mutant:
    an all-missing SUM/MEAN is NA (R gives 0 / NaN), a zero divisor is NA (R
    gives ±Inf / NaN), and a string literal is escaped (a backslash is otherwise
    an R parse error).

    Args:
        ast: Validated AST (ColumnRef nodes must have column_id set).
        column_r_names: {column_id: "r_safe_name"} mapping.
        df_name: R data frame variable name (default "df").

    Returns:
        R expression string using {df_name}$ column references.
    """
    return _to_r(ast, column_r_names, df_name)


def _r_string_literal(value: str) -> str:
    """A formula's string literal as an R string literal.

    The tokenizer accepts any character but `"` between the quotes, so a
    backslash reaches here verbatim — and `"C:\\d"` written bare into R is a parse
    error (`'\\d' is an unrecognized escape`). A newline or carriage return is
    escaped too, so the expression stays one line.
    """
    s = value.replace("\\", "\\\\").replace('"', '\\"')
    s = s.replace("\n", "\\n").replace("\r", "\\r")
    return f'"{s}"'


def _to_r(node: Expr, names: dict[int, str], df_name: str) -> str:
    if isinstance(node, Literal):
        if isinstance(node.value, str):
            return _r_string_literal(node.value)
        v = node.value
        if v == int(v) and not math.isinf(v):
            return str(int(v))
        return str(v)

    if isinstance(node, ColumnRef):
        r_name = names.get(node.column_id, f"col_{node.column_id}")
        return f"{df_name}${r_name}"

    if isinstance(node, UnaryOp):
        inner = _to_r(node.operand, names, df_name)
        if node.op == "NOT":
            return f"!({inner})"
        return f"-({inner})"

    if isinstance(node, BinaryOp):
        left = _to_r(node.left, names, df_name)
        right = _to_r(node.right, names, df_name)
        if node.op == "/":
            # The evaluator returns NULL for a zero divisor (`_eval_binary`);
            # R returns ±Inf, or NaN for 0/0. The guard sits on the DIVISOR, not
            # around the division: `ifelse(b == 0, NA, a / b)` takes its LENGTH
            # from `b == 0`, so `[a] / 2` would collapse to one value.
            return f"({left} / ifelse({right} == 0, NA, {right}))"
        r_op = _R_BINARY_OPS.get(node.op, node.op)
        return f"({left} {r_op} {right})"

    if isinstance(node, IfExpr):
        cond = _to_r(node.condition, names, df_name)
        then = _to_r(node.then_expr, names, df_name)
        els = _to_r(node.else_expr, names, df_name)
        return f"ifelse({cond}, {then}, {els})"

    if isinstance(node, FunctionCall):
        return _to_r_function(node, names, df_name)

    raise ExpressionError(f"Unknown AST node type: {type(node)}")  # pragma: no cover


def _to_r_function(node: FunctionCall, names: dict[int, str], df_name: str) -> str:
    args_r = [_to_r(a, names, df_name) for a in node.args]

    if node.name in ("MEAN", "SUM"):
        # A row with no value is NULL in the evaluator (`if not values`); R's
        # `na.rm = TRUE` gives 0 for rowSums and NaN for rowMeans there.
        m = f"cbind({', '.join(args_r)})"
        agg = "rowMeans" if node.name == "MEAN" else "rowSums"
        return f"ifelse(rowSums(!is.na({m})) == 0, NA, {agg}({m}, na.rm = TRUE))"

    if node.name == "MIN":
        return f"pmin({', '.join(args_r)}, na.rm = TRUE)"

    if node.name == "MAX":
        return f"pmax({', '.join(args_r)}, na.rm = TRUE)"

    if node.name == "COUNT_VALID":
        return f"rowSums(!is.na(cbind({', '.join(args_r)})))"

    if node.name == "ABS":
        return f"abs({args_r[0]})"

    if node.name == "ROUND":
        return f"round({args_r[0]}, {args_r[1]})"

    if node.name == "IS_MISSING":
        return f"is.na({args_r[0]})"

    if node.name == "COALESCE":
        return f"ifelse(is.na({args_r[0]}), {args_r[1]}, {args_r[0]})"

    raise ExpressionError(f"Unknown function '{node.name}'")  # pragma: no cover


# ── Bulk evaluator (requires DB) ────────────────────────────────────────────


def evaluate_computed_column(
    db,  # Session — typed loosely to avoid circular import
    column,  # DatasetColumn ORM instance
    row_ids: list[int] | None = None,
) -> int:
    """Evaluate a computed column's expression for all (or specified) rows.

    Creates or updates DatasetValue rows with the computed results.
    Returns the number of rows evaluated.
    """
    # Local imports to avoid circular dependency
    from ..models.dataset import DatasetColumn, DatasetRow, DatasetValue

    if not column.expression:
        raise ExpressionError("Column has no expression")

    ast = parse(column.expression)

    # Build ColumnInfo list from sibling columns in the same dataset
    siblings = (
        db.query(DatasetColumn)
        .filter(
            DatasetColumn.dataset_id == column.dataset_id,
            DatasetColumn.id != column.id,
        )
        .all()
    )
    col_infos = [column_info(c) for c in siblings]

    result = validate(ast, col_infos, self_column_id=column.id)
    resolved_ast = result.resolved_ast
    dep_ids = result.dependency_ids

    # #592: per-column missing declarations for the ColumnRef seam, parsed
    # once from the already-loaded siblings (dependency columns are siblings).
    dep_id_set = set(dep_ids)
    missing_rules = {
        c.id: column_missing_rules(c)
        for c in siblings if c.id in dep_id_set
    }

    # Load source values for dependency columns
    value_query = (
        db.query(DatasetValue.row_id, DatasetValue.column_id,
                 DatasetValue.value_text, DatasetValue.value_numeric)
        .filter(DatasetValue.column_id.in_(dep_ids))
    )
    if row_ids is not None:
        value_query = value_query.filter(DatasetValue.row_id.in_(row_ids))

    # Build row_data: {row_id: {column_id: (value_text, value_numeric)}}
    row_data: dict[int, dict[int, tuple]] = {}
    for resp_id, col_id, vt, vn in value_query.all():
        row_data.setdefault(resp_id, {})[col_id] = (vt, vn)

    # Determine which rows to evaluate
    if row_ids is not None:
        target_row_ids = row_ids
    else:
        target_row_ids = [
            r[0] for r in
            db.query(DatasetRow.id)
            .filter(DatasetRow.dataset_id == column.dataset_id)
            .all()
        ]

    # Load existing computed values for upsert
    existing_values: dict[int, DatasetValue] = {}
    existing_query = (
        db.query(DatasetValue)
        .filter(
            DatasetValue.column_id == column.id,
        )
    )
    if row_ids is not None:
        existing_query = existing_query.filter(DatasetValue.row_id.in_(row_ids))
    for dv in existing_query.all():
        existing_values[dv.row_id] = dv

    # Evaluate each row
    count = 0
    for row_id in target_row_ids:
        rd = row_data.get(row_id, {})
        vt, vn = evaluate(resolved_ast, rd, missing_rules)

        if row_id in existing_values:
            dv = existing_values[row_id]
            dv.value_text = vt
            dv.value_numeric = vn
        else:
            dv = DatasetValue(
                row_id=row_id,
                column_id=column.id,
                value_text=vt,
                value_numeric=vn,
            )
            db.add(dv)
        count += 1

    db.flush()
    return count
