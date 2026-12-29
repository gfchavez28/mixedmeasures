"""The Data grid's LIST: which records it shows, and in which order (#1627, D436–D445); and what a
filter offers for one variable, counted by the same judgement (D439).

The list is made ONCE, as record ids, and the page then asks for its records 200 at a time by id
(`GET …/data?row_ids=`). So a record that is corrected stays in its place until the researcher asks
for the list again (D441), and turning a page costs what it cost before.

🔴 **Every decision here is the app's own function, asked in Python** — what is missing
(`missing_values`), the label an answer counts under (`value_labels`), a cell's number
(`dataset_import._strip_numeric`), the order of labels (`grouping`), the grid's own order
(`dataset_rows`). None of them is written a second time as SQL. One read brings the ids and the
answers of the variables asked about; each DIFFERENT answer is judged once.

⚠️ `withheld` is REQUIRED on everything here that looks through the cells, with no default: a blind
viewer's find must not say, by a count or a mark, what a withheld cell holds (D445). A variable to
sort by, to filter by or to count comes from a caller that has refused a withheld one.

Measured, and the rules of the page that holds the list: the internal design notes.
"""
import math
from collections.abc import Callable, Collection, Iterable
from typing import NamedTuple

from sqlalchemy import and_, exists, func, or_, select
from sqlalchemy.orm import Session, aliased

from ..models.dataset import (
    CATEGORICAL_GROUPING_TYPES, VALUE_NUMERIC_TYPES, DatasetColumn, DatasetRow, DatasetValue,
)
from ..models.participant import Participant
from .dataset_import import _strip_numeric
from .dataset_rows import dataset_row_order
from .grouping import value_label_sort_key
from .missing_values import column_missing_rules, is_missing
from .text_search import fold_search_text, text_contains
from .value_labels import answer_label_resolver, column_label_to_code

#: What a cell holds, in the order the three stand in a sorted grid — in BOTH directions (D438).
ANSWER, MISSING, BLANK = 0, 1, 2


class Judged(NamedTuple):
    kind: int
    #: The label the answer counts under (`answer_label_resolver`); None for a missing or blank cell.
    label: str | None
    key: tuple[int, float, str]


def answer_judge(column: DatasetColumn) -> Callable[[str | None], Judged]:
    """How ``column``'s cells sort: `text -> Judged`, worked out once per different answer.

    A labelled answer sorts by its label's CODE and any other by its number, in one scale: a
    variable with one label only (89 = "89 or older") keeps it after 88. Text comes after numbers.
    A cell's number is read by the rule the import NUMBERS it by, so "1,200" in a number column is
    1,200 and not a text after every number.
    """
    rules = column_missing_rules(column)
    label_for = answer_label_resolver(column)
    code_of = column_label_to_code(column)
    reads_numbers = column.column_type in VALUE_NUMERIC_TYPES
    judged: dict[str | None, Judged] = {}

    def judge(text: str | None) -> Judged:
        found = judged.get(text)
        if found is None:
            if text is None or not text.strip():
                found = Judged(BLANK, None, (0, 0.0, ""))
            elif is_missing(text, rules):
                found = Judged(MISSING, None, value_label_sort_key(text))
            else:
                label = label_for(text)
                number = code_of.get(label)
                if number is None and reads_numbers:
                    number = _strip_numeric(label)
                found = Judged(
                    ANSWER, label,
                    value_label_sort_key(label) if number is None else (0, number, ""),
                )
            judged[text] = found
        return found

    return judge


def _number(judged: Judged) -> float | None:
    """The number an answer is, on the scale the sort uses; None for a text, a missing or a blank."""
    return judged.key[1] if judged.kind == ANSWER and judged.key[0] == 0 else None


def _participant_name():
    """A linked participant as the grid's *Participant* column prints them."""
    return func.coalesce(func.nullif(Participant.display_name, ""), Participant.identifier)


# ── The filters (D439) ───────────────────────────────────────────────────────

#: The *Participant* column, where a filter names a variable by its id.
PARTICIPANT = "participant"
#: SQLite joins at most 64 tables in one query, and each variable filtered by is one.
MAX_FILTERED_VARIABLES = 50


class Filter(NamedTuple):
    """What a record may hold in ONE variable to be shown: any one of these."""
    #: 🔴 Answers AS STORED, those counted as missing among them, never the label they count under:
    #: *Frankin* and *Franklin*, or *agree* under a label *Agree*, are two (D439). Checking such
    #: spellings is what the filter is for.
    texts: frozenset[str] = frozenset()
    blank: bool = False
    not_a_number: bool = False
    lowest: float | None = None
    highest: float | None = None
    #: Compared as the find compares (`text_contains`).
    words: str = ""


class Filters(NamedTuple):
    """Every filter of a list; a record has to pass them all."""
    variables: dict[int, Filter]
    #: Linked to a participant, or not; None where the *Participant* column is not filtered.
    linked: bool | None


def read_filters(raw: Iterable[str]) -> Filters:
    """The filters as an address and a request spell them, one choice to a part: `12.is.Frankin`,
    `12.blank`, `12.from.-7`, `12.to.1.5`, `12.nan`, `12.has.two words`, `participant.linked`.

    The value is all that follows the second dot. ValueError for a part that is none of these.
    """
    texts: dict[int, set[str]] = {}
    rest: dict[int, dict] = {}
    links: set[bool] = set()
    for part in raw:
        of, _, choice = part.partition(".")
        kind, _, value = choice.partition(".")
        if of == PARTICIPANT and kind in ("linked", "unlinked"):
            links.add(kind == "linked")
            continue
        column_id = int(of)
        chosen = rest.setdefault(column_id, {})
        if kind == "is":
            texts.setdefault(column_id, set()).add(value)
        elif kind == "blank":
            chosen["blank"] = True
        elif kind == "nan":
            chosen["not_a_number"] = True
        elif kind in ("from", "to") and math.isfinite(float(value)):
            chosen["lowest" if kind == "from" else "highest"] = float(value)
        elif kind == "has" and fold_search_text(value):
            chosen["words"] = value
        else:
            raise ValueError(part)
    return Filters(
        {column_id: Filter(texts=frozenset(texts.get(column_id, ())), **chosen)
         for column_id, chosen in rest.items()},
        links.pop() if len(links) == 1 else None,
    )


def _passes(column: DatasetColumn, asked: Filter) -> Callable[[str | None, bool | None], bool]:
    """Whether a cell of ``column`` is one ``asked`` shows: `(its text, does it hold the words)`."""
    judge = answer_judge(column)
    ranged = asked.lowest is not None or asked.highest is not None
    lowest = -math.inf if asked.lowest is None else asked.lowest
    highest = math.inf if asked.highest is None else asked.highest
    memo: dict[str | None, bool] = {}

    def by_itself(text: str | None) -> bool:
        if text in asked.texts:
            return True
        judged = judge(text)
        if judged.kind == BLANK:
            return asked.blank
        number = _number(judged)
        if number is None:
            return asked.not_a_number and judged.kind == ANSWER
        return ranged and lowest <= number <= highest

    def passes(text: str | None, holds_the_words: bool | None) -> bool:
        if holds_the_words:
            return True
        if text not in memo:
            memo[text] = by_itself(text)
        return memo[text]

    return passes


# ── The list ─────────────────────────────────────────────────────────────────


def make_record_list(
    db: Session,
    dataset_id: int,
    *,
    sort: DatasetColumn | None = None,
    descending: bool = False,
    find: str | None = None,
    filters: Collection[tuple[DatasetColumn, Filter]] = (),
    linked: bool | None = None,
    withheld: Collection[int],
) -> list[int]:
    """The dataset's record ids, narrowed to ``find`` and to every one of ``filters``, in the asked
    order.

    Answers first, then the answers counted as missing, then the blanks, whichever way the answers
    run; records with the same answer keep the grid's own order (Python's sort is stable, `reverse`
    included).
    """
    # One join for each variable the question names, whatever it is asked for.
    cells = {
        column.id: aliased(DatasetValue)
        for column in (*(column for column, _ in filters), *([sort] if sort is not None else ()))
    }
    held_words = {
        column.id: text_contains(db, cells[column.id].value_text, asked.words)
        for column, asked in filters if asked.words
    }
    rows = db.query(
        DatasetRow.id, *(cell.value_text for cell in cells.values()), *held_words.values(),
    )
    for column_id, cell in cells.items():
        rows = rows.outerjoin(cell, and_(cell.row_id == DatasetRow.id, cell.column_id == column_id))
    rows = rows.filter(DatasetRow.dataset_id == dataset_id)
    if linked is not None:
        rows = rows.filter(
            DatasetRow.participant_id.is_not(None) if linked else DatasetRow.participant_id.is_(None),
        )

    if find and find.strip():
        held = aliased(DatasetValue)
        in_a_cell = [held.row_id == DatasetRow.id, text_contains(db, held.value_text, find)]
        if withheld:
            in_a_cell.append(held.column_id.not_in(withheld))
        rows = rows.outerjoin(Participant, Participant.id == DatasetRow.participant_id).filter(or_(
            text_contains(db, DatasetRow.row_identifier, find),
            text_contains(db, _participant_name(), find),
            exists().where(*in_a_cell),
        ))

    # Where each variable's text, and whether it holds the words, stand in a row; 0 is the id.
    text_at = {column_id: place for place, column_id in enumerate(cells, start=1)}
    words_at = {column_id: place for place, column_id in enumerate(held_words, start=1 + len(cells))}
    tests = [
        (_passes(column, asked), text_at[column.id], words_at.get(column.id))
        for column, asked in filters
    ]
    shown = (
        row for row in rows.order_by(*dataset_row_order())
        if all(
            passes(row[text], None if words is None else row[words])
            for passes, text, words in tests
        )
    )
    if sort is None:
        return [row[0] for row in shown]

    judge, answer = answer_judge(sort), text_at[sort.id]
    parts: tuple[list, list, list] = ([], [], [])
    for row in shown:
        judged = judge(row[answer])
        parts[judged.kind].append((judged.key, row[0]))
    parts[ANSWER].sort(key=lambda entry: entry[0], reverse=descending)
    parts[MISSING].sort(key=lambda entry: entry[0])
    return [row_id for part in parts for _, row_id in part]


# ── What a filter offers for one variable (D439) ─────────────────────────────

#: How many different answers are listed at once; the words typed over the list reach the others.
MAX_LISTED_ANSWERS = 200
#: A number with no more different answers than this is listed; any other gets from–to.
MAX_LISTED_NUMBERS = 20


class AnswerCount(NamedTuple):
    text: str
    count: int


class Offer(NamedTuple):
    """What there is to choose from, each with the records it would show by itself in the whole
    dataset. Where the answers are listed, all the counts add up to the dataset's records."""
    offers: str  # 'answers' · 'range' · 'words'
    #: In the variable's own order, the first `MAX_LISTED_ANSWERS` of ``different``.
    answers: list[AnswerCount]
    different: int
    missing: list[AnswerCount]
    missing_different: int
    blank: int
    #: Answers of a number that are texts, offered beside from–to; 0 where the answers are listed.
    not_a_number: int
    lowest: float | None
    highest: float | None


def filter_offer(db: Session, column: DatasetColumn, *, find: str | None = None) -> Offer:
    """What a filter by ``column`` offers. ``find`` narrows the answers listed, never what is offered.

    The counts come from `answer_judge`, as the list does: a count beside a choice is the number of
    records it shows. The Variables view's own count (`…/frequencies`) is another question's: it has
    no blanks, and a cell of spaces is an answer there.
    """
    cell = aliased(DatasetValue)
    counted = db.query(cell.value_text, func.count(DatasetRow.id)).select_from(DatasetRow).outerjoin(
        cell, and_(cell.row_id == DatasetRow.id, cell.column_id == column.id),
    ).filter(DatasetRow.dataset_id == column.dataset_id).group_by(cell.value_text)

    judge = answer_judge(column)
    parts: tuple[list, list, list] = ([], [], [])
    for text, count in counted:
        judged = judge(text)
        parts[judged.kind].append((judged.key, text, count))
    numbers = [n for key, text, _ in parts[ANSWER] if (n := _number(judge(text))) is not None]

    if column.column_type in CATEGORICAL_GROUPING_TYPES:
        offers = "answers"
    elif column.column_type in VALUE_NUMERIC_TYPES:
        offers = "answers" if len(parts[ANSWER]) <= MAX_LISTED_NUMBERS else "range"
    else:
        offers = "words"

    wanted = fold_search_text(find or "").casefold()

    def listed(part: list) -> tuple[list[AnswerCount], int]:
        # Two spellings under one label have one key: the text settles which comes first.
        found = [
            AnswerCount(text, count) for _, text, count in sorted(part, key=lambda entry: entry[:2])
            if wanted in fold_search_text(text).casefold()
        ]
        return found[:MAX_LISTED_ANSWERS], len(found)

    ranged = offers == "range"
    return Offer(
        offers,
        *(listed(parts[ANSWER]) if offers == "answers" else ([], 0)),
        *listed(parts[MISSING]),
        blank=sum(count for _, _, count in parts[BLANK]),
        not_a_number=sum(
            count for _, text, count in parts[ANSWER] if _number(judge(text)) is None
        ) if ranged else 0,
        lowest=min(numbers) if ranged and numbers else None,
        highest=max(numbers) if ranged and numbers else None,
    )


def link_counts(db: Session, dataset_id: int) -> tuple[int, int]:
    """How many of the dataset's records are linked to a participant, and how many are not."""
    records, linked = db.query(
        func.count(DatasetRow.id), func.count(DatasetRow.participant_id),
    ).filter(DatasetRow.dataset_id == dataset_id).one()
    return linked, records - linked


class Found(NamedTuple):
    """Where in ONE record the words are — what the grid marks (D440)."""
    column_ids: list[int]
    record: bool
    participant: bool


def find_in_records(
    db: Session, row_ids: list[int], find: str, *, withheld: Collection[int],
) -> dict[int, Found]:
    """Where ``find`` is in each of one page's records. The same comparison as the list's own
    (`text_contains`), so a mark and the list cannot disagree. A record holding it nowhere (one
    corrected since the list was made) is not in the answer."""
    if not row_ids or not find.strip():
        return {}
    cells = db.query(DatasetValue.row_id, DatasetValue.column_id).filter(
        DatasetValue.row_id.in_(row_ids), text_contains(db, DatasetValue.value_text, find),
    )
    if withheld:
        cells = cells.filter(DatasetValue.column_id.not_in(withheld))
    columns: dict[int, list[int]] = {}
    for row_id, column_id in cells:
        columns.setdefault(row_id, []).append(column_id)

    names = db.query(
        DatasetRow.id,
        func.coalesce(text_contains(db, DatasetRow.row_identifier, find), False),
        func.coalesce(text_contains(db, _participant_name(), find), False),
    ).outerjoin(Participant, Participant.id == DatasetRow.participant_id).filter(
        DatasetRow.id.in_(row_ids),
    )
    return {
        row_id: Found(sorted(columns.get(row_id, [])), bool(record), bool(participant))
        for row_id, record, participant in names
        if row_id in columns or record or participant
    }


def record_numbers(db: Session, dataset_id: int, row_ids: Collection[int]) -> dict[int, int]:
    """Each record's place in the grid's OWN order, from 1 — what names a record with no ID.

    Asked by id because a sorted, searched or filtered grid no longer knows it: named by its place
    on screen, R1 would be another record after every sort.
    """
    if not row_ids:
        return {}
    placed = select(
        DatasetRow.id, func.row_number().over(order_by=dataset_row_order()).label("place"),
    ).where(DatasetRow.dataset_id == dataset_id).subquery()
    return {row_id: place for row_id, place in db.execute(
        select(placed.c.id, placed.c.place).where(placed.c.id.in_(row_ids))
    )}
