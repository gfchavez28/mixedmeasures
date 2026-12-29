from sqlalchemy import Boolean, Column, Integer, String, DateTime, Text, Float, ForeignKey, Index, Enum
from sqlalchemy.orm import relationship
from sqlalchemy.sql import func
from sqlalchemy import text as _sa_text
from uuid import uuid4
import enum
from ..database import Base


class ColumnType(str, enum.Enum):
    ORDINAL = "ordinal"          # Likert and similar ordered scales
    NOMINAL = "nominal"          # Unordered categories
    BINARY = "binary"            # Yes/No
    MULTI_SELECT = "multi_select"  # Check-all-that-apply
    NUMERIC = "numeric"          # Continuous or count
    PERCENTAGE = "percentage"    # 0-100 percentage
    OPEN_TEXT = "open_text"      # Open-ended text response
    DEMOGRAPHIC = "demographic"  # Routes to participant attributes
    IDENTIFIER = "identifier"    # Participant/row identity code (#414) — links rows
    #                              to Participants; member of NO eligibility set
    #                              (not numeric, not scale, not text, not groupable)
    SKIP = "skip"                # Ignored column


# ── Column-type eligibility sets — single source of truth (invariant I-D, #399) ──
# TWO DISTINCT numeric concepts; do NOT merge them:
#   VALUE_NUMERIC_TYPES        — types whose `value_numeric` is reliably populated,
#                                i.e. usable as a numeric OPERAND (computed-column
#                                formulas; data-quality / MCAR). Binary (0/1) counts.
#   SCALE_SCORE_ELIGIBLE_TYPES — types eligible for scale-score AGGREGATION
#                                (domain_aggregate means). Binary is deliberately
#                                EXCLUDED: averaging yes/no into a Likert-style mean
#                                isn't meaningful, even though 0/1 is a valid operand.
# The ONLY difference between the two is BINARY. Both are frozensets of ColumnType
# members; because ColumnType is a (str, Enum), `hash(ColumnType.ORDINAL) ==
# hash("ordinal")`, so membership works for BOTH enum members AND raw string values.
# That lets string-comparing call sites (computed_columns, data_quality) and
# enum-comparing sites (metrics, equivalence_validators) share one definition.
VALUE_NUMERIC_TYPES = frozenset({
    ColumnType.ORDINAL,
    ColumnType.NUMERIC,
    ColumnType.PERCENTAGE,
    ColumnType.BINARY,
})

SCALE_SCORE_ELIGIBLE_TYPES = frozenset({
    ColumnType.ORDINAL,
    ColumnType.NUMERIC,
    ColumnType.PERCENTAGE,
})

# CATEGORICAL_GROUPING_TYPES — the types a variable may FORM GROUPS by: the axes of
# a group-by and a cross-tab. Categorical only — a continuous `numeric` or
# `percentage` grouped by raw value is one group per value (bin it through a recode
# first); `binary` IS a category. The client offered exactly these since 2026-05-26
# (`lib/dataset-constants.ts::CATEGORICAL_GROUPING_TYPES`) with no server twin, because
# the row-grouped surfaces bucket by `value_text` and gate nothing. The code-by-group
# comparison and the joint display group PARTICIPANTS by a column named by id (D166),
# and that door must refuse a column the picker would never offer — so the set lives
# here now, held to the client's by `tests/test_categorical_grouping_types.py`.
# ⚠️ Not a subset or superset of the two numeric sets above by design: `ordinal` and
# `binary` are in both kinds, `nominal` and `demographic` only here.
CATEGORICAL_GROUPING_TYPES = frozenset({
    ColumnType.ORDINAL,
    ColumnType.NOMINAL,
    ColumnType.BINARY,
    ColumnType.DEMOGRAPHIC,
})

# SHARED_GROUPING_TYPES — the types a variable GROUP's chart pairs across datasets: a *School*
# in each of two surveys groups both surveys' records (`metrics._resolve_grouping_siblings`).
# The charts' *Group by* pairs them from `GET …/analysis-columns`' `demographics`, which holds these
# and no others, and the two read this one set: the server paired DEMOGRAPHIC alone while the menu
# had offered NOMINAL since #371, so the second survey's records were dropped without a word.
SHARED_GROUPING_TYPES = frozenset({
    ColumnType.DEMOGRAPHIC,
    ColumnType.NOMINAL,
})

# PARTICIPANT_PROFILE_TYPES — the types a linked participant's profile panel SHOWS
# (#353): every non-text type a researcher has not opted out of. OPEN_TEXT (verbatim
# comments) and SKIP (ignored at import) would clutter the panel, and IDENTIFIER is the
# link itself. One set, two languages (#1762 DW-2): the server reads it in
# `routers/participants.py`, and `lib/dataset-constants.ts::PARTICIPANT_PROFILE_TYPES`
# decides where the Data view offers *Show in participant profile* — it was offered (ticked)
# on an identifier column, which no profile shows. Held equal by
# `tests/test_participant_profile_types.py`.
PARTICIPANT_PROFILE_TYPES = frozenset({
    ColumnType.ORDINAL,
    ColumnType.NOMINAL,
    ColumnType.BINARY,
    ColumnType.MULTI_SELECT,
    ColumnType.NUMERIC,
    ColumnType.PERCENTAGE,
    ColumnType.DEMOGRAPHIC,
})

# CROSSWALK_INELIGIBLE_TYPES — types that can never be an equivalence-group /
# analysis-domain member (#556b). An EXCLUSION set, unlike the two above, because
# what belongs in a variable group is "a measurement" — an open list — while what
# cannot is a short closed one:
#   SKIP       — discarded data; never analysed.
#   IDENTIFIER — holds row IDENTITY, not a measurement (#414). It carries no
#                `value_numeric`, so an identifier-only group's auto scale-score
#                400s (`non_numeric_domain` → a "failed" Σ badge) and an
#                identifier added to a numeric group contributes NULL silently.
# Consumed by the equivalence find-matches + suggest pools and the analysis-domain
# suggest pool (which excludes DEMOGRAPHIC on top of this — that one is a routing
# concern, not an ineligibility one, so it stays local). Frontend mirror:
# `lib/dataset-constants.ts::CROSSWALK_INELIGIBLE_TYPES`. New crosswalk-eligibility
# gates MUST import this, never re-inline a `!= "skip"` string check (invariant I-D).
CROSSWALK_INELIGIBLE_TYPES = frozenset({
    ColumnType.SKIP,
    ColumnType.IDENTIFIER,
})

# VALUE_LABEL_INELIGIBLE_TYPES — types a declared code→label dictionary must
# never be applied to (#589). An EXCLUSION set for the same reason as the one
# above: "which columns can carry value labels" is an open list, "which cannot"
# is a short closed one.
#   OPEN_TEXT  — free-form responses are not codes; substituting a label into
#                `value_text` would overwrite what the participant wrote.
#   IDENTIFIER — the value IS the identity, and participant linking (#414) runs
#                AFTER the import's value-label post-pass, so it would match on
#                cells already overwritten with labels.
# ⚠️ The two consumers are NOT interchangeable and both are required. The router
# (`recode.py::apply_value_labels_endpoint`) refuses early with a clean 400; the
# SERVICE (`value_labels.py::apply_value_labels`) refuses the operation, because
# the import path calls it directly via `cells_are_codes` and never passes a
# router at all — that gap was #589, and it is the #585 lesson restated: a guard
# at the router is not a guard on the operation.
#
# ⚠️ **Two sibling gates in `routers/recode.py` spell the SAME pair inline today
# and are deliberately NOT routed through this constant** — recode-definition
# creation (#414) and the missing-values declaration. They exclude the same two
# types for related but distinct reasons, and nothing has decided they must move
# together; merging them would assert an agreement no one has verified (the
# `VALUE_NUMERIC_TYPES` / `SCALE_SCORE_ELIGIBLE_TYPES` lesson, which differ by
# exactly one member ON PURPOSE). If a third type ever joins one of the three,
# that is the moment to decide whether they are one set or three.
VALUE_LABEL_INELIGIBLE_TYPES = frozenset({
    ColumnType.OPEN_TEXT,
    ColumnType.IDENTIFIER,
})


# NUMERIC_COERCIBLE_TYPES — a FOURTH set, and it answers a question the three
# above cannot (#823d, 2026-08-25).
#
# 🔴 **The question is not "is this column numeric?" but "may a FORMULA read a
# number out of its cell?"** `_compute_value_numeric` returns None for
# DEMOGRAPHIC, so every demographic cell carries `value_numeric = NULL` — and
# the importer assigns that type itself to `age`, `income`, `sex` and `race`.
# `IF([age] < 45, …)` therefore validated as *"Valid"*, previewed null for every
# row, and raised on save, on precisely the columns a researcher most wants to
# band.
#
# ⚠️ **DEMOGRAPHIC MUST NOT JOIN `VALUE_NUMERIC_TYPES`, and this set exists so
# nobody tries.** MEASURED: that set is read by `data_quality.py` (twice), the
# MCAR loader and `comparisons.py`. Because every demographic cell's
# `value_numeric` is NULL, adding the type there makes `_classify_value` return
# `na_unusable` for every non-empty cell — a class in `_ALWAYS_MISSING`, which
# the UI toggle cannot switch off — so the Data Quality tab would report ~100%
# missing on `age`, `sex` and `race`. That is #819 pointing the other way, one
# round after #819 shipped. It would also not FIX anything: computed columns
# read `value_numeric`, which stays NULL either way.
#
# ⚠️ So the coercion is at READ time, in the formula evaluator alone, and it is
# per CELL: a demographic cell whose text parses as a number is a number, one
# that does not is text, exactly as before. NOMINAL is deliberately absent — its
# `value_text` IS the label (#494) and its `_TXT` fallback is load-bearing for
# `==` comparisons.
NUMERIC_COERCIBLE_TYPES = frozenset({
    ColumnType.DEMOGRAPHIC,
})


# TEXT_CODEABLE_TYPES — the columns Text Coding offers, i.e. the columns whose
# cells a coding can be made on and SEEN. It lived as a router-local list
# (`routers/helpers.py::TEXT_TYPES`, which is now built from this) until the bulk
# coding import needed the same answer from a SERVICE (Batch 6): the import took
# any column id, so a file could code an identifier or a numeric column's cells —
# codings that no screen shows and nothing can remove (#987's UI-unreachable
# class). ⚠️ Deliberately a separate set from `missing_values.FREE_TEXT_TYPES`
# although both hold `open_text` today: "whose non-answers are whole stock
# phrases" and "what Text Coding shows" are different questions.
TEXT_CODEABLE_TYPES = frozenset({
    ColumnType.OPEN_TEXT,
})


class Dataset(Base):
    """A dataset within a project (e.g. 'Board 360 Assessment')."""
    __tablename__ = "datasets"

    id = Column(Integer, primary_key=True, autoincrement=True)
    project_id = Column(Integer, ForeignKey("projects.id", ondelete="CASCADE"), nullable=False, index=True)
    name = Column(String(255), nullable=False)
    description = Column(Text, nullable=True)
    source = Column(String(100), nullable=True)  # e.g. "LimeSurvey", "Qualtrics", "Google Forms"
    rater_group = Column(String(100), nullable=True)  # e.g. "board", "staff", "self"
    import_config = Column(Text, nullable=True)  # JSON: preserved column mapping config for reference
    # User-customizable color override for the dataset's visual identity dot
    # (crosswalk column headers, cell dots, Datasets list, page titles, etc.).
    # Null → use the auto-assigned palette color from `dataset-color.ts`.
    color = Column(String(7), nullable=True)
    # ── Tool-maintained datasets (row 45 (i) step 3) ─────────────────────────
    # NULL = an ordinary dataset the researcher imported. A value names the KIND
    # of spine this table projects — today only "participants", one row per
    # `Participant` in the project.
    #
    # 🔴 The decision this column encodes is "LOCKED SPINE, OPEN COLUMNS": the
    # ROWS are the tool's (they are DERIVED from `Participant`, so deleting a
    # record, appending a file, re-linking a row or deleting the dataset are
    # refused) while the COLUMNS are the researcher's (they may add variables,
    # edit their own cells, rename and export freely). The refusal set follows
    # from that one property rather than a list, which is what stops the next
    # affordance needing a new decision — `services/participant_dataset.py`
    # owns the predicate and `routers/dataset.py` consumes it.
    #
    # ⚠️ A machine-made dataset RENDERS like a hand-made one and inherits every
    # affordance it has (`feedback_entry_points_are_a_population`), so a new
    # row-set-touching endpoint must ask the predicate — pinned by a fail-closed
    # scan in `tests/test_participant_dataset.py`.
    #
    # ⚠️ `.mmproject` `CURRENT_FORMAT_VERSION` deliberately NOT bumped: an older
    # build drops this column and imports an ORDINARY dataset holding exactly
    # the same data, which is that build's own status quo — and re-importing
    # into a newer build restores the marker, with the sync as the repair. The
    # row-46 precedent (2026-09-07).
    managed_kind = Column(String(32), nullable=True)

    # Row 45 (i) step 4 — the freshness PAIR, and they divide the work by what
    # each can honestly claim.
    #
    # `managed_synced_at` is the truth: when the tool last recomputed this
    # table's derived columns. Always displayed, never wrong.
    #
    # `managed_stale` is a POSITIVE signal only — *we know something changed*.
    # 🔴 **Its ABSENCE never means "up to date"**, and that is deliberate rather
    # than a shortfall: MEASURED, a rating score moves when any of EIGHT input
    # classes changes (a rating · a code application appearing or disappearing ·
    # a code's declared scale · code equivalence grouping · any of three
    # participant-link FKs · `Speaker.is_facilitator` · a segment merge/split ·
    # ARCHIVING A CODER, since `gather_target_votes` filters
    # `User.archived == False`). No enumeration of write sites covers that
    # reliably, so a marker whose absence asserted freshness would be a lie the
    # first time one was missed. With the timestamp beside it, a missed trigger
    # degrades to "computed 3 days ago" rather than to a false claim.
    #
    # ⚠️ `services/staleness.py::mark_metrics_stale` CANNOT serve this — it keys
    # on `expression` / `depends_on_column_ids`, and a score column has neither.
    managed_synced_at = Column(DateTime, nullable=True)
    managed_stale = Column(Boolean, nullable=True, default=False, server_default="0")

    # #1617 / #1623, D222–D223 — WHOSE ratings the snapshot holds, beside WHEN it
    # was taken (`managed_synced_at`) and WHETHER something moved since
    # (`managed_stale`). A JSON list of `users.id`, sorted, written by the refresh
    # from the ballots its rollup read (`MagnitudeRollup.rater_ids`) and read by
    # `participant_scores.withheld_rating_column_ids`: a blind reader is kept from
    # the score columns when someone in it is outside their scope. Asking who rates
    # NOW instead missed a colleague whose every rating went after the refresh,
    # while the cells still held them (#1623).
    #
    # NULL = no record — refreshed by an older build, or IMPORTED: the ids are
    # install-global (the JSON-id class), and the coder the set exists for, one whose
    # ratings are all gone, has no codings to travel with, so the import writes NULL.
    # Then the live rule answers until the first refresh here. A malformed value
    # reads as NULL (`parse_managed_rater_ids`). `[]` is a RECORD — nobody's ratings
    # — and is never read as NULL.
    #
    # 🔴 NEVER ON THE WIRE: it names which colleagues rated, which blind mode must
    # not tell (#964). `routers/dataset.py::_dataset_to_response` does not carry it.
    managed_rater_ids = Column(Text, nullable=True)

    # Row 62 — the CODE columns' own two records (`services/code_variables.py`).
    #
    # `managed_settings` (D405, D406): what they were asked for — whose coding they state
    # and which open-text questions count as a person's material. A JSON object holding ids,
    # remapped by a project file; NULL until someone chooses code variables. Read only
    # through `code_variables.parse_settings`.
    #
    # `managed_coder_ids` (D409): whose CODINGS and whose "fully coded" marks the cells hold,
    # `managed_rater_ids`' twin and under all of its rules: written by the refresh, NULL = no
    # record (the live rule answers), never imported. 🔴 NEVER ON THE WIRE. Both are needed:
    # in a project with codings and no ratings the raters' record is `[]`, which withholds
    # nothing (measured, 2026-12-15).
    managed_settings = Column(Text, nullable=True)
    managed_coder_ids = Column(Text, nullable=True)

    # Track J · J3-2-0: stable cross-instance identity for merge matching
    uuid = Column(String(36), unique=True, index=True, nullable=True, default=lambda: str(uuid4()))
    created_at = Column(DateTime, default=func.now(), nullable=False)

    # Relationships
    project = relationship("Project", back_populates="datasets")
    # ⚠️ #802: `passive_deletes=True` on every collection here that can be
    # UNBOUNDED. Without it SQLAlchemy's `delete-orphan` cascade LOADS every
    # child row into the session purely to delete it — MEASURED on a 75,699-row
    # dataset (3,103,659 values): the ORM delete was **abandoned at 664s and
    # 2,770 MB RSS**, still running, while `DELETE FROM datasets WHERE id=?`
    # took **22.0s** at constant memory with no orphans and a clean
    # `PRAGMA foreign_key_check`.
    #
    # Safe because both halves were verified, not assumed: every inbound FK in
    # this tree is `ON DELETE CASCADE` (12 checked; the only two exceptions are
    # `metric_definitions.grouping_column_id{,_2}`, deliberately SET NULL), and
    # `PRAGMA foreign_keys=ON` is set on every connection in `database.py` and
    # confirmed live. Nothing in the codebase de-associates via
    # `collection.remove()`, which is the one case `delete-orphan` still has to
    # handle itself.
    #
    # ⚠️ This also fixes PROJECT delete, which cascades through `Project.
    # datasets` into exactly the same relationships — a surgical fix in
    # `delete_dataset` alone would have left that path broken.
    columns = relationship("DatasetColumn", back_populates="dataset", cascade="all, delete-orphan", passive_deletes=True, order_by="DatasetColumn.display_order, DatasetColumn.sequence_order")
    rows = relationship("DatasetRow", back_populates="dataset", cascade="all, delete-orphan", passive_deletes=True)

    __table_args__ = (
        # Row 45 (i) step 3 — at most ONE managed dataset per kind per project,
        # enforced by an index rather than by a service that remembers to check.
        # Partial (managed_kind IS NOT NULL) so ordinary datasets are unaffected;
        # same shape as `uq_dataset_rows_dataset_participant`.
        Index(
            "uq_datasets_project_managed_kind", "project_id", "managed_kind",
            unique=True, sqlite_where=_sa_text("managed_kind IS NOT NULL"),
        ),
        # #1639 (r2-1): a deleted row's id is never handed to the next row — a joint
        # display (and every other stored reference) names rows by id with no FK.
        # Migration `c3a7e1f9b5d8` makes the same table; `schema_diff_harness` compares.
        {"sqlite_autoincrement": True},
    )


class DatasetColumn(Base):
    """A single column within a dataset."""
    __tablename__ = "dataset_columns"

    id = Column(Integer, primary_key=True, autoincrement=True)
    dataset_id = Column(Integer, ForeignKey("datasets.id", ondelete="CASCADE"), nullable=False, index=True)
    column_code = Column(String(50), nullable=True)  # e.g. "G01Q01" from LimeSurvey
    group_code = Column(String(50), nullable=True)  # e.g. "G01" -- parsed from header
    group_label = Column(String(255), nullable=True)  # e.g. "Vision & Strategy" -- user-assigned
    column_name = Column(String(255), nullable=True)  # Short human-friendly display name
    column_text = Column(Text, nullable=False)
    column_type = Column(Enum(ColumnType, values_callable=lambda x: [e.value for e in x]), nullable=False)
    sequence_order = Column(Integer, nullable=False)
    display_order = Column(Integer, nullable=True)  # User-adjustable column order (defaults to sequence_order)

    # Scale/format metadata (populated based on column_type)
    scale_labels = Column(Text, nullable=True)  # JSON array: ["Poor","Fair","Good","Very Good","Excellent"]
    scale_values = Column(Text, nullable=True)  # JSON array: [1, 2, 3, 4, 5]
    scale_points = Column(Integer, nullable=True)  # Number of scale points (3, 4, 5, 7, 10, etc.)
    numeric_min = Column(Float, nullable=True)
    numeric_max = Column(Float, nullable=True)
    numeric_format = Column(String(20), nullable=True)  # "integer", "decimal", "percentage", "currency"

    # #592: declared missing values — JSON rule list (discrete {"value","label"?}
    # and numeric-range {"lo","hi","label"?} forms; see services/missing_values.py
    # for the shapes + REPLACE semantics). NULL = no declaration = the
    # recognized-N/A defaults apply (the treat_as_empty pattern: no backfill).
    missing_values = Column(Text, nullable=True)

    source = Column(String(20), nullable=False, default="imported", server_default="imported")
    # "imported" (from CSV), "manual" (created in data view), or "computed" (formula-derived)

    # Computed column fields
    expression = Column(Text, nullable=True)
    depends_on_column_ids = Column(Text, nullable=True)  # JSON array of column IDs
    stale = Column(Boolean, nullable=True, default=False, server_default="0")

    # Decision B (2026-08-24) — provenance for a variable derived FROM another
    # by a recode rule. A derived column is `source="manual"`, never
    # `"computed"`: a computed column is refused value labels, missing rules AND
    # recode definitions by three separate endpoints whatever its type (#806),
    # and a derived variable you cannot label is useless.
    #
    # ⚠️ `derived_via` is the rule's NAME, snapshotted — NOT a FK to
    # `recode_definitions`. The column's cells were computed once and never
    # recompute, so a live link would keep resolving to the rule's CURRENT
    # mapping and quietly make the provenance claim false the moment that rule
    # is edited. See the migration for why `depends_on_column_ids` is not reused.
    derived_from_column_id = Column(
        Integer,
        ForeignKey("dataset_columns.id", ondelete="SET NULL"),
        nullable=True,
        index=True,
    )
    derived_via = Column(String(255), nullable=True)

    # Row 45 (i) step 4 — what a TOOL-MAINTAINED column is, as JSON:
    # `{"kind": ..., "code_id": N, "basis": ...}`. NULL for every ordinary
    # column. Owned by `services/participant_scores.py`; never parsed inline.
    #
    # ⚠️ It exists because a score column is NOT identifiable by its name — the
    # researcher may rename it, and a rename must not orphan the cells the
    # refresh has to rewrite.
    #
    # ⚠️ `kind` distinguishes the SCORE from its `n`, which are two columns per
    # rated code on purpose (#693: *the n is the dangerous half* — a mean of
    # 3.64 over one passage and over eight are the same number and not the same
    # evidence, and a `DatasetValue` holds only the number).
    #
    # ⚠️ `basis` is the stated-basis family's field, stored per column so a
    # future variant takes a NEW value rather than changing what an unchanged
    # heading means.
    managed_spec = Column(Text, nullable=True)

    # Demographic subtype (role, race, gender, age, or custom)
    demographic_subtype = Column(String(40), nullable=True)

    # Cross-instrument equivalence (for 360-style comparisons)
    equivalence_group_id = Column(Integer, ForeignKey("equivalence_groups.id", ondelete="SET NULL"), nullable=True, index=True)

    # #353: per-column opt-out for the participant detail panel. Default True
    # so newly imported columns show up in linked participant profiles. The
    # broader "show all non-text columns" filter in routers/participants.py
    # respects this flag so researchers have immediate opt-out for sensitive
    # columns. Manageable from the DatasetView column-edit popover.
    show_in_participant_profile = Column(
        Boolean, nullable=False, default=True, server_default="1",
    )

    # Track J · J3-2-0: stable cross-instance identity for merge matching
    uuid = Column(String(36), unique=True, index=True, nullable=True, default=lambda: str(uuid4()))

    # Relationships
    dataset = relationship("Dataset", back_populates="columns")
    equivalence_group = relationship("EquivalenceGroup", back_populates="columns")
    # #802 — a single column holds one value per row (75,699 on the GSS import).
    values = relationship("DatasetValue", back_populates="column", cascade="all, delete-orphan", passive_deletes=True)
    recode_definitions = relationship(
        "RecodeDefinition",
        back_populates="column",
        cascade="all, delete-orphan",
        order_by="RecodeDefinition.sequence_order",
    )

    __table_args__ = (
        Index("ix_dataset_columns_dataset_sequence", "dataset_id", "sequence_order"),
        Index("ix_dataset_columns_dataset_sequence_unique", "dataset_id", "sequence_order", unique=True),
        Index("ix_dataset_columns_dataset_display_order", "dataset_id", "display_order"),
        # 1:1 column-per-dataset within an equivalence group (see #289).
        # Partial unique index — only applies to columns that belong to a group.
        # Declared here in addition to the baseline migration so that tests using
        # Base.metadata.create_all() get the same enforcement as production DBs.
        Index(
            "ix_equivalence_unique_column_per_dataset",
            "equivalence_group_id",
            "dataset_id",
            unique=True,
            sqlite_where=_sa_text("equivalence_group_id IS NOT NULL"),
            postgresql_where=_sa_text("equivalence_group_id IS NOT NULL"),
        ),
        # #1639 (r2-1): a deleted row's id is never handed to the next row — a joint
        # display (and every other stored reference) names rows by id with no FK.
        # Migration `c3a7e1f9b5d8` makes the same table; `schema_diff_harness` compares.
        {"sqlite_autoincrement": True},
    )


class DatasetRow(Base):
    """One row in a dataset."""
    __tablename__ = "dataset_rows"

    id = Column(Integer, primary_key=True, autoincrement=True)
    dataset_id = Column(Integer, ForeignKey("datasets.id", ondelete="CASCADE"), nullable=False, index=True)
    participant_id = Column(Integer, ForeignKey("participants.id", ondelete="SET NULL"), nullable=True, index=True)
    row_identifier = Column(String(255), nullable=True)  # Original ID from CSV
    import_batch = Column(String(255), nullable=True)  # Batch identifier for append tracking
    submitted_at = Column(DateTime, nullable=True)
    # Track J · J3-2-0: stable cross-instance identity for merge matching
    uuid = Column(String(36), unique=True, index=True, nullable=True, default=lambda: str(uuid4()))
    created_at = Column(DateTime, default=func.now(), nullable=False)

    # Relationships
    dataset = relationship("Dataset", back_populates="rows")
    participant = relationship("Participant", back_populates="dataset_rows")
    # #802 — bounded by column count per row, but unbounded in aggregate when
    # a dataset cascade walks every row.
    values = relationship("DatasetValue", back_populates="row", cascade="all, delete-orphan", passive_deletes=True)
    row_scores = relationship("RowScore", back_populates="dataset_row", cascade="all, delete-orphan", passive_deletes=True)

    __table_args__ = (
        # At most one row per participant per dataset. Partial unique index —
        # only applies to linked rows (participant_id NOT NULL). Declared here so
        # create_all() (tests) matches the production schema (migration-created
        # uq_dataset_rows_dataset_participant).
        Index(
            "uq_dataset_rows_dataset_participant",
            "dataset_id",
            "participant_id",
            unique=True,
            sqlite_where=_sa_text("participant_id IS NOT NULL"),
            postgresql_where=_sa_text("participant_id IS NOT NULL"),
        ),
    )


class DatasetValue(Base):
    """A single value at the intersection of a row and column within a dataset."""
    __tablename__ = "dataset_values"

    id = Column(Integer, primary_key=True, autoincrement=True)
    row_id = Column(Integer, ForeignKey("dataset_rows.id", ondelete="CASCADE"), nullable=False, index=True)
    column_id = Column(Integer, ForeignKey("dataset_columns.id", ondelete="CASCADE"), nullable=False, index=True)
    value_text = Column(Text, nullable=True)  # Raw answer: "Good", or paragraph text
    value_numeric = Column(Float, nullable=True)  # Numeric encoding: 3.0 for "Good" on a 5-point scale
    word_count = Column(Integer, nullable=True)  # Word count for open-ended columns

    # Relationships
    row = relationship("DatasetRow", back_populates="values")
    column = relationship("DatasetColumn", back_populates="values")
    code_applications = relationship("CodeApplication", back_populates="dataset_value",
                                      cascade="all, delete-orphan")
    attached_notes = relationship("Note", back_populates="dataset_value",
                                   cascade="all, delete-orphan")
    excerpts = relationship("Excerpt", back_populates="dataset_value",
                             cascade="all, delete-orphan")

    __table_args__ = (
        Index("ix_dataset_values_row_column", "row_id", "column_id", unique=True),
    )
