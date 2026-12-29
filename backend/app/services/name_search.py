"""Finding a person, a dataset or a variable by what it is CALLED (ROADMAP row 64).

The project search (Cmd+K) reaches three kinds through here. Each is found by its own names and
nothing else: no value of a dataset, no memo, and never the withdrawal record, which holds one-way
codes and is no source of names (`removal-tombstones.md`).

## What a match is

- **A participant:** the display name, the ID or the role, the three fields every participant search
  in the app reads (`frontend/src/lib/participant-search.ts`, #1092).
- **A dataset:** its name.
- **A variable:** its short name, its label or question text, or its code, the three
  `ColumnPicker` searches.

Compared as the researcher SEES it: spacing and quote style aside, through `text_search`'s folds (a
typed `O'Brien` finds `O’Brien`), and `%`, `_` and a backslash are themselves, never wildcards (an ID
is where `P_1` is ordinary). Case beyond ASCII folds too, as the record picker's search does
(`linkable_rows`): a name is where `É` is ordinary.

## The order

Exact, then *starts with*, then *contains*, the best of the kind's fields; then people by ID, datasets
by name, variables as their dataset orders them. A list cut at five needs one: without it the ID that was
typed sits behind every longer ID that holds it (`participant-search.ts`'s reasoning, on 122,382 people).
"""
from __future__ import annotations

from sqlalchemy import case, func, or_
from sqlalchemy.orm import Session

from ..models.dataset import ColumnType, Dataset, DatasetColumn
from ..models.participant import Participant
from .text_search import QUOTE_MARKS, escape_like, fold_search_text, text_contains

#: The most of one kind the *Show all* view draws (#1045: a project's people have no natural size).
#: `PARTICIPANT_LIST_LIMIT` on the client; the view says when there are more.
NAME_RESULTS_SHOWN = 200

#: The SQL name of the fold for a term `LIKE` cannot compare. Registered on each use.
FOLD_NAME_FUNCTION = "mm_fold_name"


def fold_name(text: str) -> str:
    """`text` as a name search compares it: quote marks and spacing folded, and every case."""
    return fold_search_text(text).casefold()


def _fold_name_sql(text: str | None) -> str | None:
    return fold_name(text) if text is not None else None


def _register_fold(db: Session) -> None:
    """Make ``mm_fold_name`` callable on the session's connection (`text_search._register_fold`)."""
    dbapi = db.connection().connection.dbapi_connection
    dbapi.create_function(FOLD_NAME_FUNCTION, 1, _fold_name_sql, deterministic=True)


def _match(db: Session, expr, term: str, needle: str):
    """``(contains, tier)`` for one name field; tier 0 exact, 1 starts with, 2 contains, 3 neither.

    A plain term (ASCII, one word, no quote mark) is compared by SQLite alone, which folds ASCII case
    itself; any other goes through the fold. A tier is worked out only for rows that match.
    """
    if needle.isascii() and " " not in needle and not any(mark in needle for mark in QUOTE_MARKS):
        name = func.trim(expr)
        contains = text_contains(db, expr, term)
        exact, starts = func.lower(name) == needle, name.like(f"{escape_like(needle)}%", escape="\\")
    else:
        _register_fold(db)
        folded = getattr(func, FOLD_NAME_FUNCTION)(expr)
        at = func.instr(folded, needle)
        # `text_contains` asks a cheap LIKE before it folds, and that LIKE cannot fold É.
        contains = text_contains(db, expr, term) if needle.isascii() else at > 0
        exact, starts = folded == needle, at == 1
    return contains, case((exact, 0), (starts, 1), (contains, 2), else_=3)


def _named(db: Session, query, fields, term: str, then_by, limit: int):
    """The best `limit` rows of `query` with a name holding `term`, and how many there are."""
    needle = fold_name(term)
    if not needle:
        return 0, []
    matches = [_match(db, field, term, needle) for field in fields]
    query = query.filter(or_(*(contains for contains, _ in matches)))
    tiers = [tier for _, tier in matches]
    # SQLite's scalar min() takes two or more; with one argument it is the aggregate.
    best = func.min(*tiers) if len(tiers) > 1 else tiers[0]
    return query.order_by(None).count(), query.order_by(best, *then_by).limit(limit).all()


def find_participants(db: Session, project_id: int, term: str, limit: int) -> tuple[int, list[Participant]]:
    return _named(
        db, db.query(Participant).filter(Participant.project_id == project_id),
        (Participant.display_name, Participant.identifier, Participant.role),
        term, (Participant.identifier, Participant.id), limit,
    )


def find_datasets(db: Session, project_id: int, term: str, limit: int) -> tuple[int, list[Dataset]]:
    return _named(
        db, db.query(Dataset).filter(Dataset.project_id == project_id),
        (Dataset.name,),
        term, (Dataset.name, Dataset.id), limit,
    )


def find_variables(db: Session, project_id: int, term: str, limit: int) -> tuple[int, list[tuple[DatasetColumn, str]]]:
    """``(variable, its dataset's name)`` pairs. A column left out at import is no variable."""
    return _named(
        db,
        db.query(DatasetColumn, Dataset.name)
        .join(Dataset, DatasetColumn.dataset_id == Dataset.id)
        .filter(Dataset.project_id == project_id, DatasetColumn.column_type != ColumnType.SKIP),
        (DatasetColumn.column_name, DatasetColumn.column_text, DatasetColumn.column_code),
        term,
        # The Variables view's order (`routers/dataset.py`), within each dataset.
        (Dataset.name, Dataset.id, DatasetColumn.display_order.asc().nulls_last(),
         DatasetColumn.sequence_order, DatasetColumn.id),
        limit,
    )
