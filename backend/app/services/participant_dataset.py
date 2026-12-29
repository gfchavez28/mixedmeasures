"""The tool-maintained participant dataset (row 45 (i) step 3).

One dataset per project whose ROWS ARE the project's participants, so a
per-person number — a rating score, a hand-entered case attribute — can be an
ordinary `DatasetColumn` and reach every consumer with no change to any of them.

🔴 **"LOCKED SPINE, OPEN COLUMNS" (developer, 2026-09-08).** The rows are the
tool's; the columns are the researcher's.

  REFUSED — delete a record · append a file · re-link a row to a participant ·
  delete the dataset. All four touch the row set, which is DERIVED from
  `Participant`, so allowing them would let the table disagree with the thing it
  is a projection of.

  ALLOWED — rename / describe / recolour · add a variable · edit a cell in a
  column the researcher made · export.

**The refusal set follows from ONE PROPERTY rather than a list**, which is what
stops the next affordance needing a new decision: *does this change the row set?*
`managed_dataset_refusal` is the only place that question is answered, and
`tests/test_participant_dataset.py` fails the suite for a row-set endpoint that
does not ask it — because a machine-made dataset RENDERS like a hand-made one
and inherits every affordance it has.

🔴 **THE TOOL'S OWN COLUMNS NEEDED A GUARD AFTER ALL — #926, 2026-09-10, and
this paragraph used to say the opposite.** What it said was true and was not the
whole population: `update_manual_column`, `delete_manual_column` and
`update_value` (the cell edit) do refuse anything whose `source != "manual"`, so
renaming through the manual PATCH, deleting, and typing into a cell were all
covered. **The four doors in `routers/recode.py` ask a different question — they
refuse `source == "computed"` — and `managed` is not `computed`.** So the type,
the value-label dictionary, the missing declaration and a recode rule were all
writable on a participant score column. MEASURED live: a score column retyped
`numeric` → `open_text` from the Data view persisted, SURVIVED a refresh, and
turned the toolbar's *Code Text* button on.

`managed_column_refusal` below is the predicate; `routers/recode.py` calls it at
five doors (the fifth is `copy_to`, which reaches a target column's cells without
`create_definition`). ⚠️ **The rule is `source == "managed"`, never
`!= "manual"`** — retyping an IMPORTED column is a shipped feature.

`"managed"` is still deliberately not `"computed"`: that value carries the #806
refusals AND a recompute path this column does not have, and a score column must
stay an ordinary numeric variable to every reader.

⚠️ **`Participant.role` is NOT mirrored into a column, deliberately.**
`code_analysis._build_participant_group_map` reads it directly for
`subtype == "role"` and needs no dataset at all, so a column would be a second
source for one fact — free to disagree with the first.

## The sync reconciles; it does not listen

Six sites create or delete a `Participant` (three routers, the linking service,
and `project_portability` — which builds them by REFLECTION and so is invisible
to a `Participant(` grep), and a seventh could appear tomorrow. Hooking all of
them is the enumeration debt this codebase keeps paying down, so `sync_rows`
compares the two SETS instead: every participant gets a row, every row without a
live participant goes. Idempotent, bounded by participant count, and immune to a
new participant-creating path.

⚠️ **Reaping is not optional.** `DatasetRow.participant_id` is `SET NULL`, and
`withdrawal_redaction.apply_withdrawal` deletes the participant outright — so without the
reap a withdrawal leaves an orphan row that the refusals above make undeletable.
"""
from __future__ import annotations

from dataclasses import dataclass

from sqlalchemy import (
    Integer, and_, bindparam, delete, exists, insert, literal, or_, select, update,
)
from sqlalchemy.orm import Session

from ..models.dataset import ColumnType, Dataset, DatasetColumn, DatasetRow, DatasetValue
from ..models.participant import Participant
from .dataset_rows import materialise_manual_cells
from .managed_spec import CODE_SPEC_KINDS, parse_managed_spec
from .staleness import mark_metrics_stale

#: The only managed kind today. A second would be a new value here plus its own
#: builder — never a boolean, which could not tell two spines apart.
MANAGED_KIND_PARTICIPANTS = "participants"

MANAGED_KINDS = frozenset({MANAGED_KIND_PARTICIPANTS})

#: `DatasetColumn.source` for a column the TOOL maintains. Not an enum anywhere —
#: `source` is a plain `String(20)` — and this value is read-only for free
#: through the three `source != "manual"` gates (see the module docstring).
MANAGED_COLUMN_SOURCE = "managed"

#: The default name. The researcher may rename it — renaming does not touch the
#: row set, so it is on the allowed side of the line.
DEFAULT_PARTICIPANT_DATASET_NAME = "Participants"

#: The identifier column's heading. `ColumnType.IDENTIFIER` is a member of NO
#: eligibility frozenset (#414), so this column can never pollute an analysis,
#: and it makes the table self-describing in the grid and in every export.
#:
#: 🔴 **"Participant ID", not "Participant" (#928, 2026-09-11).** The grid also
#: renders its own built-in participant-link column, headed *Participant*, so the
#: table showed two adjacent columns with ONE string on the surface a researcher
#: reads to check who is in the study. The two say different things — the link
#: column shows the person's NAME, this one shows the identifier they are matched
#: by — so the fix is for each heading to say which.
#:
#: ⚠️ **Nothing MATCHES on this string**, checked before changing it:
#: `_identifier_column` finds the column by `source` + `column_type`, and
#: `participant_linking.link_rows_by_identifier_column` takes a column id. The
#: entry's own warning ("the heading is no longer the constant the linking code
#: matches on") describes a coupling that does not exist.
PARTICIPANT_IDENTIFIER_COLUMN = "Participant ID"

#: Headings this module has written itself in the past, and may therefore
#: correct in place. **Membership is a claim that WE wrote it**, which is what
#: makes the repair safe: a researcher's own rename never appears here, so it is
#: never clobbered (#924's rule, reached from the other side — the tool may
#: re-derive a heading only while the heading is still the one it last wrote).
_LEGACY_IDENTIFIER_HEADINGS = frozenset({"Participant"})

# ── The refusal vocabulary ───────────────────────────────────────────────────
#
# One action per QUESTION, not per endpoint: `append` covers two endpoints and
# `link_participants` three, because a refusal is about what the caller is trying
# to do to the row set, not about which door they came through.

ACTION_DELETE_DATASET = "delete_dataset"
ACTION_DELETE_ROW = "delete_row"
ACTION_ADD_ROW = "add_row"
ACTION_APPEND = "append"
ACTION_LINK_PARTICIPANTS = "link_participants"

MANAGED_ACTIONS = (
    ACTION_DELETE_DATASET,
    ACTION_DELETE_ROW,
    ACTION_ADD_ROW,
    ACTION_APPEND,
    ACTION_LINK_PARTICIPANTS,
)

#: Written to be shown verbatim. Each says what the tool maintains and what the
#: researcher can do instead — a refusal that only forbids teaches nothing.
_REFUSALS: dict[str, str] = {
    ACTION_DELETE_DATASET: (
        "This table's records are your project's participants, so it is kept in "
        "step with them rather than deleted here. Remove a participant on the "
        "Participants page and their record goes with them."
    ),
    ACTION_DELETE_ROW: (
        "This record is a participant, so it is removed by deleting that "
        "participant on the Participants page — not from this table. You can "
        "still delete a variable you added here."
    ),
    # Row 47 — the fifth action, and it arrived exactly as the design predicted
    # a new affordance would: the fail-closed route scan matched `POST
    # …/{id}/rows` on its PATH and required an answer here, rather than anyone
    # remembering that a new record-creating door existed.
    ACTION_ADD_ROW: (
        "Records here are your project's participants, so a record is added by "
        "adding a participant on the Participants page. You can add a variable "
        "to this table and fill it in for everyone."
    ),
    ACTION_APPEND: (
        "Records here come from your project's participants, so a file cannot "
        "add to them. Import the file as its own dataset, or add a variable to "
        "this one and fill it in."
    ),
    ACTION_LINK_PARTICIPANTS: (
        "Every record here is already one participant, so links are maintained "
        "for you and cannot be changed by hand."
    ),
}


def managed_dataset_refusal(dataset: Dataset | None, action: str) -> str | None:
    """The sentence refusing ``action`` on ``dataset``, or None to allow it.

    THE predicate. An ordinary dataset (``managed_kind`` is None) allows
    everything, so a call site can ask unconditionally and needs no branch of
    its own. Fails closed on an unknown action, because that is a wiring bug
    rather than user input.
    """
    return managed_kind_refusal(dataset.managed_kind if dataset is not None else None, action)


def managed_kind_refusal(managed_kind: str | None, action: str) -> str | None:
    """`managed_dataset_refusal`, asked of a dataset's ``managed_kind`` alone.

    For a reader that has the kind from a set-based query and no `Dataset` object —
    the participant list's own builder (#1157), which answers for every linked row
    of every participant and must not load a dataset per row to do it. ONE rule:
    the object form above is a call to this.
    """
    if action not in _REFUSALS:
        raise ValueError(
            f"unknown managed-dataset action {action!r}; expected one of "
            f"{sorted(_REFUSALS)}"
        )
    if managed_kind is None:
        return None
    return _REFUSALS[action]


# ── The tool's own COLUMNS (#926) ────────────────────────────────────────────
#
# 🔴 The sibling of the row-set vocabulary above, and it exists because this
# module's own docstring was WRONG. It said a managed column "is read-only
# through gates that already exist", naming `update_manual_column`,
# `delete_manual_column` and `update_value` — all three of which do refuse
# anything whose `source != "manual"`. What nobody checked is that the FOUR
# doors in `routers/recode.py` ask a different question: they refuse
# `source == "computed"`, and `managed` is not `computed`.
#
# MEASURED live on the pd_audit corpus (2026-09-10 ux-audit): a score column
# was retyped `numeric` → `open_text` from the Data view's header popover. It
# persisted, SURVIVED a refresh, and turned the toolbar's *Code Text* button on
# — the tool's own participant scores offered to Text Coding as codeable text,
# and gone from every numeric consumer (`VALUE_NUMERIC_TYPES`), i.e. from the
# pickers, comparisons, charts and the R export. A `missing_values` declaration
# was written to the same column through the Variables view.
#
# 🔴 THE PREDICATE IS `source == "managed"` AND NOTHING WIDER. The obvious
# `!= "manual"` would also refuse `imported`, and retyping an imported column is
# a shipped feature (the import wizard's per-column override and the Variables
# view's type control both depend on it). `test_participant_dataset.py` pins that
# an imported column can still be retyped, so the wider predicate fails loudly.

ACTION_CHANGE_TYPE = "change_type"
ACTION_VALUE_LABELS = "value_labels"
ACTION_MISSING_VALUES = "missing_values"
ACTION_RECODE = "recode"

MANAGED_COLUMN_ACTIONS = (
    ACTION_CHANGE_TYPE,
    ACTION_VALUE_LABELS,
    ACTION_MISSING_VALUES,
    ACTION_RECODE,
)

#: Shown verbatim, and each names what the researcher CAN do instead — the same
#: standard the row-set refusals are held to. All four say *this column is
#: derived*, because that is the one fact that makes the refusal make sense.
#: These are a SCORE column's; the identifier column has its own (#1894, below).
_COLUMN_REFUSALS: dict[str, str] = {
    ACTION_CHANGE_TYPE: (
        "This variable is maintained by the tool — its values are recomputed "
        "from your coding — so its type is part of what it is. Add a variable "
        "of your own if you need one of a different type."
    ),
    ACTION_VALUE_LABELS: (
        "This variable is maintained by the tool, and its values are computed "
        "scores rather than codes, so there is nothing to label. Refresh the "
        "table to bring the scores up to date."
    ),
    # #1799: this said "the next refresh would overwrite anything declared
    # here", which was false — a refresh rewrites cells and never a column's
    # rules. Rules 1.7.0's bulk door wrote are cleared by
    # `clear_tool_column_rules` instead.
    ACTION_MISSING_VALUES: (
        "This variable is maintained by the tool. An empty cell already means "
        "“no usable rating”, so it takes no missing values of its own."
    ),
    ACTION_RECODE: (
        "This variable is maintained by the tool, so a rule applied to it "
        "would be overwritten by the next refresh. Derive a new variable from "
        "it instead — the derived one is yours to recode."
    ),
}

# Row 62 — a CODE column's own sentences (*Applied / Not applied*, *Fully coded*), where a
# score's would be false: it holds no computed score, it does carry labels, and its empty
# cell means something else. Told apart by its `managed_spec` kind. Keys as above.
_CODE_REFUSALS: dict[str, str] = {
    **_COLUMN_REFUSALS,
    ACTION_VALUE_LABELS: (
        "This variable is maintained by the tool, and its two answers are part "
        "of what it says, so they cannot be relabelled. Add a computed variable "
        "that uses it if you need other words."
    ),
    ACTION_MISSING_VALUES: (
        "This variable is maintained by the tool. An empty cell already means "
        "that the person’s material is not fully coded, or that they have none, "
        "so it takes no missing values of its own."
    ),
    # #2019: a derived variable needs a saved rule, and making that rule is what is refused.
    ACTION_RECODE: (
        "This variable is maintained by the tool, so a rule applied to it "
        "would be overwritten by the next refresh. Add a computed variable that "
        "uses it if you need its answers grouped another way."
    ),
}

# #1894 — the participant table's IDENTIFIER column is `source == "managed"` too,
# and every sentence above is about a SCORE ("recomputed from your coding",
# "computed scores", "no usable rating") — false of a column of participant IDs.
# It is told apart by the rule `_identifier_column` and the sync use (managed +
# the identifier type); its sentences say what it is and where an ID is changed.
# The keys must stay `_COLUMN_REFUSALS`' keys (`test_managed_identifier_copy_1894.py`).
_IDENTIFIER_LEAD = (
    "This column is maintained by the tool: it holds each participant’s ID, "
    "kept in step with the Participants page"
)
_IDENTIFIER_REFUSALS: dict[str, str] = {
    ACTION_CHANGE_TYPE: (
        _IDENTIFIER_LEAD + ", so its type is part of what it is. Add a variable "
        "of your own if you need one of a different type."
    ),
    ACTION_VALUE_LABELS: (
        _IDENTIFIER_LEAD + ", so there is nothing to label. Change an ID on the "
        "Participants page."
    ),
    ACTION_MISSING_VALUES: (
        _IDENTIFIER_LEAD + ", so every record has one. Change an ID on the "
        "Participants page."
    ),
    ACTION_RECODE: (
        _IDENTIFIER_LEAD + ", so a rule applied to it would be overwritten by "
        "the next refresh. Derive a new variable from it instead — the derived "
        "one is yours to recode."
    ),
}


def managed_column_refusal(column: DatasetColumn | None, action: str) -> str | None:
    """The sentence refusing ``action`` on ``column``, or None to allow it.

    THE predicate for the tool's own columns, mirroring
    :func:`managed_dataset_refusal` for the tool's own rows. An ordinary column
    allows everything, so a call site asks unconditionally.

    ⚠️ **RENAMING IS DELIBERATELY NOT HERE.** "Locked spine, open columns" puts
    rename/describe/recolour on the allowed side, and `managed_spec` exists so
    that a rename cannot orphan the cells a refresh rewrites — the column is
    found by its spec, never by its name. `update_column_header` is therefore
    correctly ungated, which is also what lets a researcher correct a heading
    left stale by a code rename (#924's entry says they cannot; measured
    2026-09-10, they can).
    """
    if action not in _COLUMN_REFUSALS:
        raise ValueError(
            f"unknown managed-column action {action!r}; expected one of "
            f"{sorted(_COLUMN_REFUSALS)}"
        )
    if column is None or column.source != MANAGED_COLUMN_SOURCE:
        return None
    if column.column_type == ColumnType.IDENTIFIER:
        return _IDENTIFIER_REFUSALS[action]
    spec = parse_managed_spec(column.managed_spec)
    if spec is not None and spec["kind"] in CODE_SPEC_KINDS:
        return _CODE_REFUSALS[action]
    return _COLUMN_REFUSALS[action]


def clear_tool_column_rules(db: Session, column_ids=None) -> list[int]:
    """#1799 — take away the missing-value rules a tool-maintained column holds.

    The gate above refuses every rule on a managed column, but 1.7.0's bulk
    missing-values door did not ask it (#1745), so installs that used it carry
    rules on the participant table's score columns. Nothing else removes them: a
    refresh rewrites the CELLS and never ``missing_values``, the single door
    refuses even a clear, and every read still applies them — the app's mean
    leaves the matching scores out while the R CSV keeps them (#822's class).

    Cleared through ``apply_missing_declaration(…, None)``, the un-declare every
    other column gets, so a cell the rule had taken the number from regains it
    (J-D3's recovery) — never by nulling the field. ``column_ids`` narrows it to
    columns a caller just wrote (a ``.mmproject`` import); ``None`` is every
    project (startup and a restore). Returns the ids it cleared; marks nothing
    stale (the caller knows its scope) and flushes, never commits.

    ⚠️ One query whatever the install's size: managed columns holding a rule are
    the leftovers alone, and none exist once this has run.
    """
    from .missing_declaration import apply_missing_declaration

    columns = (
        db.query(DatasetColumn)
        .filter(
            DatasetColumn.source == MANAGED_COLUMN_SOURCE,
            DatasetColumn.missing_values.isnot(None),
        )
        .order_by(DatasetColumn.id)
        .all()
    )
    if column_ids is not None:
        wanted = set(column_ids)
        columns = [c for c in columns if c.id in wanted]
    for column in columns:
        apply_missing_declaration(db, column, None)
    return [c.id for c in columns]


@dataclass(frozen=True)
class SyncReport:
    """What one reconcile actually changed."""

    added: int = 0
    removed: int = 0
    relabelled: int = 0

    @property
    def changed(self) -> bool:
        return bool(self.added or self.removed or self.relabelled)


def get_participant_dataset(db: Session, project_id: int) -> Dataset | None:
    """The project's participant dataset, or None. At most one can exist —
    `uq_datasets_project_managed_kind` makes that structural."""
    return (
        db.query(Dataset)
        .filter(
            Dataset.project_id == project_id,
            Dataset.managed_kind == MANAGED_KIND_PARTICIPANTS,
        )
        .first()
    )


def _identifier_column(db: Session, dataset: Dataset) -> DatasetColumn | None:
    return (
        db.query(DatasetColumn)
        .filter(
            DatasetColumn.dataset_id == dataset.id,
            DatasetColumn.source == MANAGED_COLUMN_SOURCE,
            DatasetColumn.column_type == ColumnType.IDENTIFIER,
        )
        .first()
    )


def create_participant_dataset(
    db: Session,
    project_id: int,
    *,
    name: str = DEFAULT_PARTICIPANT_DATASET_NAME,
) -> Dataset:
    """Build the participant dataset and fill it. Idempotent by the index.

    🔴 **The first `Dataset` in this codebase constructed without a FILE.**
    `services/dataset_import.py` was the only constructor, which is why queue
    row 47 ("author a dataset by hand") wants this path too — a researcher
    creating an empty table needs exactly this minus the participant spine.

    Flushes; the caller owns the transaction.
    """
    existing = get_participant_dataset(db, project_id)
    if existing is not None:
        return existing

    dataset = Dataset(
        project_id=project_id,
        name=name,
        description=(
            "One record per participant, kept in step with your project's "
            "participants. Add variables here to hold what you know about each "
            "person."
        ),
        managed_kind=MANAGED_KIND_PARTICIPANTS,
        # `source` here is IMPORT PROVENANCE ("LimeSurvey", "Qualtrics") and is a
        # different column from `DatasetColumn.source`. Nothing was imported.
        source=None,
    )
    db.add(dataset)
    db.flush()

    db.add(DatasetColumn(
        dataset_id=dataset.id,
        column_text=PARTICIPANT_IDENTIFIER_COLUMN,
        column_type=ColumnType.IDENTIFIER,
        sequence_order=0,
        display_order=0,
        source=MANAGED_COLUMN_SOURCE,
    ))
    db.flush()

    sync_rows(db, dataset)
    return dataset


@dataclass(frozen=True)
class _OldLabels:
    """The records and ID cells that no longer carry their participant's identifier."""

    rows: list[dict]
    cells: list[dict]
    #: How many records are affected, and whether one of them has no ID cell at all.
    records: int
    cell_missing: bool


def _read_old_labels(
    db: Session, dataset: Dataset, column_id: int | None, participant_id: int | None = None,
) -> _OldLabels:
    """THE rule for an edited identifier: the row label and the cell both follow it, or the
    table names people by a stale code. Reads only, as tuples, so a caller takes no write
    lock to find nothing to do. Of this project's participants' existing rows, or of one's."""
    rows_t = DatasetRow.__table__
    values_t = DatasetValue.__table__
    current = select(
        rows_t.c.id, rows_t.c.row_identifier, Participant.identifier,
    ).join(
        Participant,
        and_(Participant.id == rows_t.c.participant_id,
             Participant.project_id == dataset.project_id),
    ).where(rows_t.c.dataset_id == dataset.id)
    if participant_id is not None:
        current = current.where(rows_t.c.participant_id == participant_id)
    if column_id is not None:
        current = current.add_columns(values_t.c.id, values_t.c.value_text).outerjoin(
            values_t,
            and_(values_t.c.row_id == rows_t.c.id, values_t.c.column_id == column_id),
        )
    rows: list[dict] = []
    cells: list[dict] = []
    records = 0
    cell_missing = False
    for row_id, row_identifier, identifier, *cell in db.execute(current):
        touched = False
        if row_identifier != identifier:
            rows.append({"b_id": row_id, "b_text": identifier})
            touched = True
        if column_id is not None:
            cell_id, cell_text = cell
            if cell_id is None:
                cell_missing = touched = True
            elif cell_text != identifier:
                cells.append({"b_id": cell_id, "b_text": identifier})
                touched = True
        records += touched
    return _OldLabels(rows, cells, records, cell_missing)


def _write_labels(db: Session, old: _OldLabels) -> None:
    """Write what `_read_old_labels` found, around the identity map: the caller expires it."""
    rows_t = DatasetRow.__table__
    values_t = DatasetValue.__table__
    if old.rows:
        db.execute(
            update(rows_t)
            .where(rows_t.c.id == bindparam("b_id"))
            .values(row_identifier=bindparam("b_text")),
            old.rows,
        )
    if old.cells:
        db.execute(
            update(values_t)
            .where(values_t.c.id == bindparam("b_id"))
            .values(value_text=bindparam("b_text")),
            old.cells,
        )


def relabel_participant(db: Session, participant: Participant) -> bool:
    """Bring one person's record in the participant table up to their identifier (#2055).

    For the rename itself: left to the next refresh, a name replaced by an ID stayed in the
    Data view, the dataset exports and the project file, and nothing said to refresh. Returns
    whether the record moved; a project with no table, or a person who joined it since the
    last refresh, has nothing to move.

    ⚠️ It does NOT mark the table out of date: no code or score moved, and that mark puts a
    line on every result that reads one (#1149). It marks what reads the ID column itself,
    which is a computed variable built on it, and nothing where there is none.

    Flushes; the caller owns the transaction.
    """
    db.flush()
    dataset = get_participant_dataset(db, participant.project_id)
    if dataset is None:
        return False
    column = _identifier_column(db, dataset)
    old = _read_old_labels(
        db, dataset, column.id if column is not None else None, participant.id)
    if not (old.rows or old.cells):
        return False
    _write_labels(db, old)
    if old.cells:
        mark_metrics_stale(db, participant.project_id, column_ids=[column.id])
    db.flush()
    db.expire_all()  # the writes went around the identity map, as `sync_rows`' do
    return True


def sync_rows(db: Session, dataset: Dataset) -> SyncReport:
    """Reconcile the row set against `Participant`. Idempotent.

    Three things happen, and the second is the one that is easy to forget:

      1. every participant with no row gets one;
      2. every row whose participant is GONE is deleted — `participant_id` is
         `SET NULL`, so a deleted or withdrawn participant leaves an orphan that
         the refusals would otherwise make permanent;
      3. the identifier cell follows `Participant.identifier` when it is edited.

    ⚠️ Deliberately NOT called from a GET. A recompute on read risks the SQLite
    lock races DEC-C refused for consensus, and `GET …/data` is the endpoint that
    was paginated for scale (#800). The row set is a snapshot refreshed
    deliberately, exactly as the scores are.

    🔴 **SET-BASED, because it runs inside the refresh's WRITE transaction
    (#1033).** Once a refresh has written, SQLite holds its write lock until the
    commit, and every other writer gives up after the 5 s busy timeout. This used
    to load every participant and every row as an ORM object, flush once PER
    inserted row, and bind every row id into one `IN (…)` — MEASURED on 122,382
    participants: 105 s to build a new table and 6.5 s to find nothing to do, all
    of it inside the lock. Each step is now one statement over the whole dataset
    (or one `executemany`), and nothing here binds a list that grows with the
    participants (the internal design notes).
    """
    if dataset.managed_kind != MANAGED_KIND_PARTICIPANTS:
        raise ValueError(
            f"sync_rows expects the participants dataset, got "
            f"managed_kind={dataset.managed_kind!r}"
        )

    # Push the caller's pending work before the statements below read around
    # the ORM (`autoflush=False`) — and before `expire_all` at the end, which
    # would otherwise discard it.
    db.flush()

    dataset_id = dataset.id
    project_id = dataset.project_id
    rows_t = DatasetRow.__table__
    values_t = DatasetValue.__table__
    column = _identifier_column(db, dataset)
    column_id = column.id if column is not None else None

    # ── READ first: every question below is answered before anything is written.
    # 🔴 A statement that WRITES takes SQLite's lock even when it changes nothing
    # — a `DELETE` or an `INSERT … SELECT` matching no row still begins a write
    # transaction — so each write is issued only when these reads found work for
    # it. A table where nothing changed takes no lock here at all (#1033).

    # (2) reap: a row whose participant is gone, and any row the FK's SET NULL
    # has already orphaned.
    in_project = select(Participant.id).where(Participant.project_id == project_id)
    orphaned = and_(
        rows_t.c.dataset_id == dataset_id,
        or_(
            rows_t.c.participant_id.is_(None),
            rows_t.c.participant_id.not_in(in_project),
        ),
    )
    reap = db.execute(select(exists().where(orphaned))).scalar()

    # (3) an identifier edited on the Participants page. The rename brings the record with
    # it since #2055; a file or an older version can still leave one behind. A row (1) adds
    # is born correct, and a row the reap removes is not relabelled first.
    old_labels = _read_old_labels(db, dataset, column_id)

    # (1) the missing, in a stable order so record identifiers are deterministic
    # across a rebuild.
    missing = db.execute(
        select(Participant.id, Participant.identifier)
        .where(
            Participant.project_id == project_id,
            ~exists().where(
                rows_t.c.dataset_id == dataset_id,
                rows_t.c.participant_id == Participant.id,
            ),
        )
        .order_by(Participant.id)
    ).all()

    # ── WRITE only what the reads found.

    # #928 — repair a table built before the heading was disambiguated. Scoped to
    # headings THIS module wrote, so a researcher who renamed the column keeps
    # their name; a fix that only changed the constant would leave every existing
    # table showing the duplicate it was filed for.
    if column is not None and column.column_text in _LEGACY_IDENTIFIER_HEADINGS:
        column.column_text = PARTICIPANT_IDENTIFIER_COLUMN
        db.flush()

    # Reap BEFORE inserting, so a participant that somehow held two rows cannot
    # collide on the unique index. The row's cells go with it by
    # `ON DELETE CASCADE`, as they did under the ORM delete (`DatasetRow.values`
    # is `passive_deletes`, #802).
    if reap:
        # #1546 (D157) — the reaped records' answers take their edit wording out of
        # the audit trail with them (a column the researcher added here is edited by
        # hand). Read first; it writes only when it finds an entry (#1033). Imported
        # here: the withdrawal modules it reaches import this one.
        from .deleted_source_audit import strip_deleted_answer_words

        strip_deleted_answer_words(
            db, project_id,
            row_ids=[r for (r,) in db.execute(select(rows_t.c.id).where(orphaned))],
        )
    removed = (db.execute(delete(rows_t).where(orphaned)).rowcount or 0) if reap else 0

    _write_labels(db, old_labels)

    # (1) ONE `executemany`: the Table's Python-side defaults (`uuid`,
    # `created_at`) are applied per row, as the ORM applied them.
    if missing:
        db.execute(insert(rows_t), [
            {"dataset_id": dataset_id, "participant_id": pid, "row_identifier": ident}
            for pid, ident in missing
        ])

    # The identifier cell of every row that lacks one — a row (1) just added, or
    # an older row missing it (counted by (3)). One `INSERT … SELECT`, so it
    # binds no row ids, and the unique `(row_id, column_id)` index is never
    # offered a duplicate.
    if column_id is not None and (missing or old_labels.cell_missing):
        db.execute(
            insert(values_t).from_select(
                ["row_id", "column_id", "value_text"],
                select(rows_t.c.id, literal(column_id, Integer), Participant.identifier)
                .join(Participant, Participant.id == rows_t.c.participant_id)
                .where(
                    rows_t.c.dataset_id == dataset_id,
                    ~exists().where(
                        values_t.c.row_id == rows_t.c.id,
                        values_t.c.column_id == column_id,
                    ),
                ),
            )
        )

    # (4) #897 — a row the researcher can type into. A variable they added here
    # is `source="manual"`, and `create_manual_column` only ever gives a cell to
    # the rows that existed AT THAT MOMENT — so before this, a participant who
    # joined afterwards had no cell for it and the grid discarded every edit
    # silently (`update_value` is addressed by an existing `DatasetValue.id`).
    #
    # ⚠️ Deliberately scoped to EVERY row, not the ones just added: this is a
    # RECONCILE like the three steps above it, so it also repairs a table that
    # already carries the gap. Bounded by the participant count.
    materialise_manual_cells(db, dataset_id)

    # ⚠️ LOAD-BEARING. The statements above went around the identity map, so a
    # row or cell the caller had already loaded would keep reading its old value
    # for the rest of the session — and under `autoflush=False` a later query
    # returns that stale object rather than the row it just changed. Everything
    # pending was flushed at the top, so expiring discards nothing.
    db.expire_all()

    return SyncReport(added=len(missing), removed=removed, relabelled=old_labels.records)
