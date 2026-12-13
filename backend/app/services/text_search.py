"""A text search that compares what the researcher SEES, spacing and quote style aside
(#1920, #1941).

The screens draw a stored answer in normal white-space, so every line break, tab,
run of spaces and non-breaking space in it shows as ONE space — and copies as one
plain space. A search box is a single line and cannot hold a line break at all. So
a phrase copied from the screen and pasted into a search never equalled the stored
characters wherever the answer held any of those, and `LIKE` found nothing while the
words sat on screen. Measured on a scratch install (2026-12-09f): of nine answers
copied from Text Coding and pasted into its search, the seven with a line break, a
tab, a double space, a non-breaking space or a Windows line ending found nothing;
Cmd+K's answer search missed the same seven.

**The rule:** both sides are compared with every run of spacing folded to one space,
and the term trimmed. Spacing is what Python's `str.isspace` says it is — Unicode's
`White_Space` property plus U+001C–U+001F — because `str.split()` folds it in C at a
quarter of a regex's cost (measured: 4.0 against 17.2 µs an answer). The client's
snippet folds the same set (`frontend/src/lib/search-text.ts`). Case is compared as
`ilike` always did here — on SQLite ASCII letters fold and others do not (#1920 (d),
not changed).

**Quote marks (#1941).** Word, Outlook and phone keyboards write ’ for an apostrophe
and “ ” for quotation marks; a keyboard types ' and ". On screen they look alike, so a
typed `didn't mind` found nothing in an answer holding `didn’t mind` — measured on
`/ux-audit`'s text-shapes fixture (row R11): Text Coding and Cmd+K both 0, the curly
spelling 1. So both sides also fold `QUOTE_MARKS` to the keyboard's two — the eight
apostrophe look-alikes (the six `missing_values._APOSTROPHES` already folds for a
"Don´t know", and the two low and reversed single marks) to ', the five double ones
to ". Each mark is ONE character for one character, which is what keeps the
pre-check below a necessary condition. Guillemets « » are left alone: they do not
look like ", so a researcher can tell them apart.

**The shape, and why it stays fast.** The stored side is folded by the term's own
functions, registered on the session's SQLite connection (`mm_fold_search` =
`fold_search_text`, `mm_fold_quotes` = `fold_quotes`; the `linkable_rows.mm_casefold`
precedent), so the term and the answer are folded by the same code. A fold runs only
where it can change the answer:
- a term of one word with no quote mark cannot be affected by either fold (spacing
  folding changes only runs of spacing, and the quote fold only marks the word does
  not hold, so the word occurs in the folded text exactly where it occurs in the
  stored text), and is the plain `ilike` it always was;
- any other term first asks `ilike` for its words IN ORDER (`%w1%w2%…%`), each quote
  mark in them read as `_`, any ONE character — a necessary condition, by the same
  argument, since a fold changes a mark into a mark — and folds only the answers that
  pass: through `mm_fold_quotes` alone for one word (spacing cannot change where a
  word occurs), through `mm_fold_search` for several.
Measured on 75,699 scratch answers (a 54-word vocabulary, so nearly every answer
holds every common word — the worst case for the pre-check): `test_text_search_1920`'s
docstring carries the spacing figures, `test_text_search_quotes_1941`'s
`TestTheShapeStaysCheap` the quote ones.

⚠️ **Not a chain of SQL `replace()` calls.** That was built first (one call per
spacing character, 27 deep) and SQLite refused it with *parser stack overflow* as
soon as Cmd+K wrapped the query in its `count()` subquery — a limit set when SQLite
is compiled, so a build that passes here could fail in the shipped SQLCipher.
"""

from sqlalchemy import and_, func
from sqlalchemy.orm import Session
from sqlalchemy.sql.elements import ColumnElement

#: The SQL name of the fold. Registered on the session's connection on each use.
FOLD_FUNCTION = "mm_fold_search"
#: The quote fold alone, for a term of ONE word (spacing cannot matter there).
FOLD_QUOTES_FUNCTION = "mm_fold_quotes"

#: The quote marks a word processor, a phone or a habit writes where a keyboard types
#: ' or " (#1941), by the keyboard mark each folds to. `frontend/src/lib/search-text.ts`
#: folds the same list for Cmd+K's snippet and highlight; the two tests hold one
#: written list of thirteen. Code points, because the marks look alike on the page.
QUOTE_MARKS: dict[str, str] = {
    # grave accent, acute accent, modifier letter apostrophe, the four single
    # quotation marks (left, right, low, reversed), prime
    "'": "".join(map(chr, (0x0060, 0x00B4, 0x02BC, 0x2018, 0x2019, 0x201A, 0x201B, 0x2032))),
    # the four double quotation marks (left, right, low, reversed), double prime
    '"': "".join(map(chr, (0x201C, 0x201D, 0x201E, 0x201F, 0x2033))),
}
_QUOTE_REPLACEMENTS = tuple((mark, keyboard) for keyboard, marks in QUOTE_MARKS.items() for mark in marks)


def fold_spacing(text: str) -> str:
    """`text` with every run of spacing (`str.isspace`) as one space, none at either end."""
    return " ".join(text.split())


def fold_quotes(text: str) -> str:
    """`text` with every mark in `QUOTE_MARKS` as the keyboard's; the same length.

    Thirteen `str.replace` calls, NOT `str.translate`: measured on 75,699 answers
    (mean 343 characters, most holding a curly mark), the fold costs 6.0 µs an answer
    this way against 5.3 for spacing alone — and 46.3 through `translate` with a
    mapping, which looks every character up one at a time. The fold runs on every
    answer the pre-check passes, so that was 0.74 → 4.3 s for a two-word search.
    """
    for mark, keyboard in _QUOTE_REPLACEMENTS:
        text = text.replace(mark, keyboard)
    return text


def fold_search_text(text: str) -> str:
    """`text` as a search compares it: quote marks as the keyboard's, spacing folded."""
    return " ".join(fold_quotes(text).split())


def _fold_sql(text: str | None) -> str | None:
    """The fold as SQL calls it; NULL stays NULL."""
    return fold_search_text(text) if text is not None else None


def _fold_quotes_sql(text: str | None) -> str | None:
    """The quote fold alone as SQL calls it; NULL stays NULL."""
    return fold_quotes(text) if text is not None else None


def _register_fold(db: Session) -> None:
    """Make ``mm_fold_search`` and ``mm_fold_quotes`` callable on the session's connection.

    Registered on the DBAPI connection the session is using, every time a term that
    needs a fold arrives — `linkable_rows._register_casefold`'s reasoning: cheap,
    idempotent, and it reaches whichever engine built that connection (the app's,
    SQLCipher's, a test's), where a connect hook in `database.py` would miss the last.
    """
    dbapi = db.connection().connection.dbapi_connection
    dbapi.create_function(FOLD_FUNCTION, 1, _fold_sql, deterministic=True)
    dbapi.create_function(FOLD_QUOTES_FUNCTION, 1, _fold_quotes_sql, deterministic=True)


def escape_like(term: str) -> str:
    """`term` as a LIKE pattern that matches only itself, under `escape="\\\\"`.

    The backslash is escaped first — Text Coding's search escaped `%` and `_` but not
    the escape character itself, so a typed backslash swallowed the character after it.
    """
    return term.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")


def _like_word(word: str) -> str:
    """A folded word as a LIKE piece: literal, but any ONE character at a quote mark.

    Escaped first, so the `_` put in for a mark is the only unescaped one.
    """
    return "".join("_" if ch in QUOTE_MARKS else ch for ch in escape_like(word))


def text_contains(db: Session, expr, term: str) -> ColumnElement | None:
    """Whether the text `expr` holds `term`, spacing and quote style aside.

    None = nothing to search for: a term that is all spacing folds to nothing, and the
    caller decides what an empty search means on its surface (Text Coding: no filter;
    Cmd+K: no answer).
    """
    needle = fold_search_text(term)
    if not needle:
        return None
    words = needle.split(" ")
    in_order = expr.ilike("%" + "%".join(_like_word(w) for w in words) + "%", escape="\\")
    if len(words) > 1:
        fold = FOLD_FUNCTION
    elif any(keyboard in needle for keyboard in QUOTE_MARKS):
        # One word: spacing cannot change where it occurs, so only its marks need
        # folding — 0.7 of the full fold's 6.0 µs an answer (`fold_quotes`).
        fold = FOLD_QUOTES_FUNCTION
    else:
        return in_order
    _register_fold(db)
    phrase = getattr(func, fold)(expr).ilike(f"%{escape_like(needle)}%", escape="\\")
    return and_(in_order, phrase)
