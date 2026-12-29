"""R data export endpoint and helpers — split from export.py for maintainability."""

from fastapi import APIRouter, Depends, HTTPException
from fastapi.responses import StreamingResponse
from sqlalchemy.orm import Session, selectinload, joinedload
from sqlalchemy import func
import io
import csv
import json
import math
import re
import zipfile
from dataclasses import dataclass
from datetime import datetime, timezone
from decimal import Decimal
from collections import defaultdict

from ..database import get_db
from ..models.user import User
from ..models.project import Project
from ..models.dataset import Dataset, DatasetColumn, DatasetRow, DatasetValue, ColumnType
from ..models.recode import RecodeDefinition
from ..models.metric import MetricDefinition
from ..models.row_score import RowScore
from ..models.analysis_domain import AnalysisDomain, AnalysisDomainMember
from ..models.equivalence_group import EquivalenceGroup
from ..models.participant import Participant
from ..models.code import Code
from ..models.code_application import CodeApplication
from ..models.code_category import CodeCategory
from ..models.statistical_test import StatisticalTest
from ..models.materials import MaterialCollection, Material
from ..models.segment import Segment
from ..services.coding_layers import (
    code_usage_count_expr,
    non_consensus_filter,
    visible_target_filter,
)
from ..services.metrics import (
    COMPOSITE_SEPARATOR, VALID_OPERATORS, DecomposeResult, effective_grouping_column_ids, resolve_dataset_column,
    resolve_dataset_domain, resolve_input_source_labels, _apply_decompose_filter,
    _domain_member_column_ids, _resolve_grouping_siblings, decompose_domain_sources,
)
from ..services.scale_scores import scale_score_metrics  # #1177
from ..services.participant_scores import (  # #1608
    RATING_COLUMNS_WITHHELD_NOTE,
    withheld_rating_column_ids,
)
from ..services.rating_withholding import rating_withholding  # #1615
from ..services.statistical_tests import _order_columns_by_domain_sequence  # #1244
from ..services.comparison_basis import CORRECTION_CSV_LABEL
from ..services.comparisons import compared_groups
from ..services.groupings_tried import saved_sentence as groupings_tried_sentence  # #1607 E-2
from ..services.participant_dataset import MANAGED_KIND_PARTICIPANTS
from ..services.people_grouping import left_out_note
from ..services.grouping import MISSING_GROUP_LABEL, order_value_labels
from ..services.missing_values import column_missing_rules, is_missing
from ..services.multiplicity import saved_comparison_correction, saved_list_correction  # #2018, #1859
from ..services.value_labels import answer_label_resolver  # #1332, D56
from ..services.recode import (
    _parse_exclude_values,
    effective_reverse_offset,
    mapping_numeric_values,
)
from ..services.reliability_basis import (
    ALPHA_METRIC_NOMINAL,
    DEFAULT_RELIABILITY_UNIT_BASIS,
    MAGNITUDE_ALPHA_METRIC,
    UNIT_BASIS_SENTENCE,
    unit_basis_excludes_facilitator_turns,
)
from ..services.code_sets import (
    SET_BASIS_EXHAUSTIVE_WITH_MISSING,
    SET_BASIS_INCLUSIVE_WITH_NONE,
)
from ..services.undefined_stats import UNDEFINED_REASONS
from ..auth import get_current_user
from .helpers import (
    _get_project_or_404, coder_scope_filename_suffix, coder_scope_names, in_pieces, parse_int_list,
)
from .export_helpers import _build_category_tree_and_chains, csv_safe

router = APIRouter(tags=["export"])


# ── R Data Export helpers ────────────────────────────────────────────────────


def _slugify(text: str, max_len: int = 60) -> str:
    """Convert text to a valid slug: lowercase, alphanumeric + underscores."""
    s = text.lower()
    s = s.replace(" ", "_")
    s = re.sub(r"[^a-z0-9_]", "", s)
    s = re.sub(r"_+", "_", s)
    s = s.strip("_")
    return s[:max_len]


def _escape_r_string(text: str) -> str:
    """Escape a string for an R string literal OR a `#` comment.

    🔴 #1468: every piece of user text the script carries goes through here —
    a literal and a comment alike. A newline ends a comment, so the next line
    RUNS (R has `system()`); `source()` also reads a lone CR as a line end
    (measured, R 4.3.3), so CR is dropped. No other character ends a comment
    (form feed, VT, NEL, U+2028/9 measured). NUL is dropped too: `source()`
    refuses the whole file over one (`embedded nul in string`).
    """
    s = text.replace("\\", "\\\\")
    s = s.replace('"', '\\"')
    s = s.replace("'", "\\'")
    s = s.replace("\n", "\\n")
    s = s.replace("\r", "")
    s = s.replace("\x00", "")
    return s


def _r_number(value, default: float | None = None) -> str | None:
    """A saved setting as an R numeric literal — or `default`'s, or None.

    🔴 #1468: a chart's `formatting` and a proportion's threshold arrive from
    the material's JSON config, which a `.mmproject` copies verbatim, and were
    interpolated RAW into live code (`base_size = 12); system(…)`). Only a real,
    finite number qualifies: never a string (even a numeric one — the app's
    controls write numbers), never a bool, never NaN or ±Infinity (Python's json
    reads both, and `nan` is an R symbol that does not exist — the script
    halted there). Rendered `12`, not `12.0`, as before.
    """
    for candidate in (value, default):
        if isinstance(candidate, bool) or not isinstance(candidate, (int, float)):
            continue
        try:
            f = float(candidate)
        except OverflowError:  # an int too large for a float
            continue
        if not math.isfinite(f):
            continue
        return str(int(f)) if f.is_integer() and abs(f) < 1e15 else repr(f)
    return None


def _r_reason_vector(reasons: dict[int, str]) -> str:
    """The APP's reasons for reporting no coefficient, as an R named character
    vector keyed by id (#1325, D40) — `c("12" = "no_variance")`.

    🔴 The vocabulary is decided ONCE, by `irr.binary_undefined_reason` and its
    two siblings, and the script READS that decision rather than re-deriving it
    (#995's rule: a second implementation of the vocabulary is the drift). The
    arithmetic is still R's — the script prints irr's own value beside the NA.

    Two of #1468's safe shapes, each CHECKED rather than trusted: a key is an int
    (a database id; never a bool), a value is a member of
    `undefined_stats.UNDEFINED_REASONS`. Empty is `character(0)`, which R indexes
    to NA, so a lookup needs no special case.
    """
    if not reasons:
        return "character(0)"
    parts = []
    for key, reason in sorted(reasons.items()):
        if isinstance(key, bool) or not isinstance(key, int):
            raise ValueError(f"a reason vector key must be an int id, got {key!r}")
        if reason not in UNDEFINED_REASONS:
            raise ValueError(f"not an undefined-statistic reason: {reason!r}")
        parts.append(f'"{key}" = "{reason}"')
    return f"c({', '.join(parts)})"


# The app's proportion operators (`metrics.VALID_OPERATORS`) in R. `=` is the
# app's equality (`metrics._compare`); in R it would NAME AN ARGUMENT —
# `sum(x_valid = 4)` is 4, not a count. Anything else is not emitted (#1468).
_R_PROPORTION_OPERATORS = {
    op: ("==" if op == "=" else op) for op in VALID_OPERATORS
}


# R's reserved words (`?Reserved`, R 4.3.3). None is a syntactic name, so a
# slug equal to one stops the WHOLE script from parsing — `list(function = …)`
# is `unexpected '='`, `data$next` is `unexpected 'next'` — and no line runs
# (#1482). `_slugify` lowercases and drops dots, so only the nine lowercase
# words can come out of it; the rest are listed so this is R's list, not a
# guess about which members the slug can reach.
_R_RESERVED_WORDS = frozenset({
    "if", "else", "repeat", "while", "function", "for", "in", "next", "break",
    "TRUE", "FALSE", "NULL", "Inf", "NaN", "NA",
    "NA_integer_", "NA_real_", "NA_complex_", "NA_character_",
})


def _make_r_identifier(name: str) -> str:
    """Make a syntactic R name from a name.

    🔴 #1482: a reserved word takes a trailing `_` (`function_`, `next_`). The
    suffix is applied HERE, where the name is made, so the CSV header and every
    script line that reads it change together — never backticks at the use
    sites, which are dozens (`data$`, `list()`, dplyr verbs, formulas, composed
    object names like `<name>_valid`). No other slug can end in `_` (`_slugify`
    strips it), so the suffixed form cannot meet a real name's slug.
    """
    s = _slugify(name)
    if not s:
        return "col"
    if s[0].isdigit():
        s = "x_" + s
    if s in _R_RESERVED_WORDS:
        s += "_"
    return s


# ── The names the CSV is written under, and the script reads by (#1371) ──────
# 🔴 A CSV column's name is decided ONCE, where the header is built, and every
# script line that reads the column looks the name up — never re-derives it.
# The script used to rebuild a variable group's score column as
# `_make_r_identifier(name) + "_score"` (60 characters, no collision suffix)
# while the CSV wrote `_slugify(name, 40) + "_score"` plus `x_` and `_2`, so a
# name over 40 characters, a group sharing a slug, or an imported column called
# `<group>_score` made the script HALT on a column that does not exist or, worse,
# READ THE IMPORTED COLUMN in place of the score with no word.


def _unique_r_name(base: str, used_names: set[str]) -> str:
    """`base`, or `base_2`, `base_3`… — the first not in `used_names`, reserved."""
    candidate, counter = base, 2
    while candidate in used_names:
        candidate = f"{base}_{counter}"
        counter += 1
    used_names.add(candidate)
    return candidate


def _dataset_r_prefix(ds_name: str) -> str:
    """The `<prefix>__` before each column of a multi-dataset export, and the
    per-dataset subset objects' names.

    🔴 It must start with a LETTER: `data$2023_survey__q1` is not R — the parser
    refuses the whole script before one line runs (a dataset is named after its
    file by default, so `2023_survey.csv` is the ordinary case), and a wholly
    non-ASCII name slugified to `""`, giving `__q1`.

    ⚠️ #1482: no reserved-word check, ON PURPOSE. The prefix never reaches R
    bare — it is always `<prefix>__<column>`, `<prefix>_subset` or
    `<prefix>_means` — so a dataset named *Function* already parses, and a
    suffix here would rename every column of a working export.
    """
    s = _slugify(ds_name, max_len=20)
    if not s:
        return "ds"
    if s[0].isdigit():
        return "x_" + s
    return s


def _score_column_base(domain_name: str) -> str:
    """THE base name of a variable group's score column, before `_unique_r_name`.

    The CSV's own long-standing form (40 characters, `x_` before a digit), kept
    so a researcher's code against an earlier export still finds its columns;
    the one change is a name that slugifies to nothing, which wrote `_score` —
    not an R name — and now writes `group_score`.
    """
    s = _slugify(domain_name, max_len=40) or "group"
    if s[0].isdigit():
        s = "x_" + s
    return s + "_score"


# ── Which SPACE a column's CSV cell is written in (#765) ─────────────────────
# THE fact the row writer and the factor emitter must agree on. `factor()`
# matches its `levels` against the cell VERBATIM and silently returns NA for
# anything unmatched — so a level list in the wrong space empties the column
# with no error. #494 fixed the CSV half (nominal columns have no
# `value_numeric`, so they must emit `value_text`) and left the level half
# deciding independently from the column's metadata; the two disagreed for
# every labelled nominal column in the app. Keep them reading ONE predicate.
_TEXT_CELL_TYPES = frozenset({ColumnType.NOMINAL, ColumnType.DEMOGRAPHIC})


def _emits_text_cell(col: DatasetColumn) -> bool:
    """True when this column's CSV cell carries `value_text`, not `value_numeric`."""
    return col.column_type in _TEXT_CELL_TYPES


def _without_numbers(db: Session, columns: list[DatasetColumn]) -> set[int]:
    """The columns an analysis of NUMBERS must leave out, as the app does (#2018, #1550 a).

    The app reads ``value_numeric``. A category's cells are text in the script's data, and
    ``.mm_num`` falls back to the 1..K position of each label, so a correlation or a test
    of one is of the alphabet. ⚠️ Asked of the VALUES, never of the type: a category with
    declared codes holds numbers, and the app does compare it."""
    return {
        col.id for col in columns
        if _emits_text_cell(col) and not db.query(DatasetValue.id).filter(
            DatasetValue.column_id == col.id, DatasetValue.value_numeric.isnot(None),
        ).first()
    }


def _fmt_level_number(v):
    """Render a numeric level the way the CSV does — `2`, not `2.0`.

    Cosmetic for R (it compares `as.character()` on both sides, and "2.0"
    parsed by readr is the double 2 whose character form is "2"), but the
    script is read by humans and a scale of `c(1.0, 2.0, 3.0)` reads as a
    different instrument than `c(1, 2, 3)`.
    """
    try:
        return int(v) if float(v) == int(float(v)) else float(v)
    except (TypeError, ValueError):
        return v


def _get_factor_mapping(
    db: Session,
    col: DatasetColumn,
    primary_recode: RecodeDefinition | None,
) -> dict | None:
    """Factor levels + labels + numeric codes for a column, or None.

    Returns ``{"levels": [...], "labels": [...], "codes": [...]}``, all the same
    length and in level order:

    * ``levels`` — what the CSV CELL actually contains, so ``factor()`` matches
      (#765). Text for a `_emits_text_cell` column, the numeric code otherwise —
      and for a REVERSE primary the REFLECTED code, because that is what
      ``apply_definition_to_column`` stored in ``value_numeric`` (#583).
    * ``labels`` — the display label for each level.
    * ``codes`` — the numeric code per level, for the ``.mm_scale_codes``
      registry so ``.mm_num`` recovers real values rather than 1..K positions
      (#537). ``None`` for an observed level that carries no code.

    ⚠️ Callers must emit ``levels`` (quoting strings) and register ``codes``.
    Emitting ``codes`` as levels is exactly the defect this signature exists to
    make hard: on a labelled nominal it empties the column, and on a gapped
    reverse scale it drops every value whose reflection left the forward set.
    """
    # Priority 1: Primary recode mapping — but ONLY for numeric-output recodes
    # (#581). A category_group primary maps {label: group_name_string}; reading it
    # here as {label: numeric} put the group-name STRINGS into the R factor's
    # `levels = c(...)` slot (bare, unquoted → an `object 'Low' not found` runtime
    # error) with levels and labels inverted. Skipping it falls through to the
    # scale_labels metadata (priority 2) or None, both handled gracefully below.
    # Key on recode_type, never output_type — the schema doesn't constrain them to
    # agree (a category_group can carry output_type=numeric).
    _rtype = getattr(primary_recode, "recode_type", None)
    if hasattr(_rtype, "value"):
        _rtype = _rtype.value
    # #592 (C4): a missing value is never a scale point — a mapping or scale
    # metadata pair whose label the column's rule marks missing must not become
    # an R factor level (its CSV cells are blanked as NA by _text_cell, so the
    # level would be structurally empty AND semantically wrong).
    factor_missing_rules = column_missing_rules(col)

    mapping: dict | None = None
    pairs: list[tuple] = []  # (code, label), in declared code order

    if primary_recode and primary_recode.mapping and _rtype in ("scale_map", "reverse"):
        try:
            mapping = (
                json.loads(primary_recode.mapping)
                if isinstance(primary_recode.mapping, str)
                else primary_recode.mapping
            )
            if mapping:
                # mapping is {label: numeric_value, ...}
                # Sort by numeric value for ordinal
                pairs = sorted(
                    (
                        (v, k) for k, v in mapping.items()
                        if not is_missing(str(k), factor_missing_rules)
                    ),
                    key=lambda x: (float(x[0]) if isinstance(x[0], (int, float)) else 0),
                )
        except (json.JSONDecodeError, TypeError):
            mapping = None

    # Priority 2: scale_labels / scale_values
    if not pairs and col.scale_labels:
        try:
            labels = (
                json.loads(col.scale_labels)
                if isinstance(col.scale_labels, str)
                else col.scale_labels
            )
            if labels:
                if col.scale_values:
                    values = (
                        json.loads(col.scale_values)
                        if isinstance(col.scale_values, str)
                        else col.scale_values
                    )
                else:
                    # Generate 1-based sequential values
                    values = list(range(1, len(labels) + 1))
                # Positional codes are assigned BEFORE the missing filter so a
                # skipped pair never shifts its neighbours' codes.
                pairs = [
                    (v, l) for v, l in zip(values, labels)
                    if not is_missing(str(l), factor_missing_rules)
                ]
        except (json.JSONDecodeError, TypeError):
            pairs = []

    if not pairs:
        return None

    codes = [p[0] for p in pairs]
    labels = [p[1] for p in pairs]

    # ── Put the LEVELS in the cell's own space (#765/#583) ───────────────────
    if _emits_text_cell(col):
        # The cell is `value_text` — for a labelled column that IS the label
        # (`value_labels.substitute_code` / the .sav adapter both write it), so
        # the label is the level. Codes still ride the registry, which is how
        # `.mm_num` keeps a text-level factor numerically usable (#537).
        levels = [str(l) for l in labels]
        # Observed values the declaration never named (`unlabeled_codes`) are
        # real categories everywhere else in the app — frequency, cross-tab —
        # so dropping them here would replace one silent NA class with another.
        # `_get_observed_values` is already missing-filtered and canonically
        # ordered (#495b/#495c).
        # Dedup against the LABELS, not `levels` — "a value no declared label
        # already covers" is what this means, and it stays true however levels
        # are rendered. (Measured while mutation-testing: comparing against a
        # non-string `levels` silently matches nothing, appends every observed
        # value again, and hands R a level list with DUPLICATE labels — which R
        # quietly merges, hiding the defect.)
        known = {str(l) for l in labels}
        for extra in _get_observed_values(db, col):
            if extra in known:
                continue
            known.add(extra)
            levels.append(extra)
            labels.append(extra)
            try:
                codes.append(_fmt_level_number(float(extra)))
            except (TypeError, ValueError):
                codes.append(None)  # -> NA in the registry; .mm_num yields NA
        # Same int-when-integral rendering the numeric branch uses, so the
        # registry reads `c(1, 2)` on both paths rather than `c(1.0, 2.0)`.
        codes = [c if c is None else _fmt_level_number(c) for c in codes]
        # 🔴 #2214 — and the cell of an answer that starts like a formula carries `csv_safe`'s
        # quote. Without it here, everybody who answered "@ana" was NA; the label has none.
        levels = [csv_safe(l) for l in levels]
    else:
        # The cell is `value_numeric`. For a REVERSE primary that is the
        # REFLECTED score, not the mapping's forward code (#583) — the offset
        # must come from `effective_reverse_offset`, which excludes the null
        # set, because a re-derived `min + max` reflects about a value the
        # apply path never used (#600). `is None` (never a falsy check): 0.0 is
        # a real offset for a symmetric scale, and `None` means the apply path
        # found no scale points to reflect about and stored the raw code.
        offset = None
        if _rtype == "reverse" and mapping:
            offset = effective_reverse_offset(
                mapping,
                {v.lower() for v in _parse_exclude_values(primary_recode)},
                factor_missing_rules,
            )
        if offset is None:
            levels = [_fmt_level_number(c) for c in codes]
        else:
            reflected = [
                (offset - float(c) if isinstance(c, (int, float)) else c) for c in codes
            ]
            # Re-sort ascending by the STORED score so `ordered = TRUE` encodes
            # the direction the data actually carries: for a reverse-keyed item
            # the highest score is the lowest raw response.
            order = sorted(range(len(reflected)),
                           key=lambda i: (float(reflected[i])
                                          if isinstance(reflected[i], (int, float)) else 0))
            reflected = [reflected[i] for i in order]
            labels = [labels[i] for i in order]
            levels = [_fmt_level_number(v) for v in reflected]
            codes = list(levels)  # what `value_numeric` holds — what .mm_num owes
        codes = [_fmt_level_number(c) for c in codes]
        # 🔴 #1677 D364 — a stored CODE the declaration does not name (a code-cell import, a
        # later value-label dictionary: `substitute_code` keeps both on purpose) is a category
        # everywhere in the app — frequency, groups, the mean — so it is a level here too:
        # #765's rule for nominal columns, reaching the numeric branch. Its level is the
        # STORED number (the cell's own space — for a reverse primary, what the apply wrote,
        # so its reflection is kept), labelled by its stored text, and registered so `.mm_num`
        # recovers it. Before, `factor(levels = <declared>)` made every such cell NA.
        known = {float(v) for v in levels if isinstance(v, (int, float)) and not isinstance(v, bool)}
        named = {str(l) for l in labels}
        for value, text in _observed_numeric_strays(db, col, known):
            label = text if text not in named else f"{text} ({_fmt_level_number(value)})"
            named.add(label)
            levels.append(_fmt_level_number(value))
            labels.append(label)
            codes.append(_fmt_level_number(value))

    return {"levels": levels, "labels": labels, "codes": codes}


def _observed_numeric_strays(
    db: Session, column: DatasetColumn, known: set[float],
) -> list[tuple[float, str]]:
    """#1677 D364 — the stored numbers of a numeric-cell factor column that no declared level
    holds, each with its stored text (the first, canonically labelled), in numeric order.
    A declared-missing cell is never one (its text is judged first, as everywhere)."""
    rules = column_missing_rules(column)
    as_label = answer_label_resolver(column)
    found: dict[float, str] = {}
    for text, number in (
        db.query(DatasetValue.value_text, DatasetValue.value_numeric)
        .filter(DatasetValue.column_id == column.id, DatasetValue.value_numeric != None)  # noqa: E711
        .distinct()
    ):
        if number is None or float(number) in known:
            continue
        if text is not None and is_missing(text, rules):
            continue
        shown = as_label(text) if text and text.strip() else str(_fmt_level_number(number))
        found.setdefault(float(number), shown)
    return sorted(found.items())


def _observed_unnumbered_answers(db: Session, column: DatasetColumn) -> list[tuple[str, int]]:
    """#1677 D365 — answers of a numeric-cell factor column that carry NO number (an
    ordinal CSV cell matching no label, which the import keeps): the app counts each as a
    category, while its CSV cell here is blank, so R cannot. Each answer as the app names
    it (`answer_label_resolver`) with its count, in the app's order; declared-missing and
    blank cells are not answers."""
    rules = column_missing_rules(column)
    as_label = answer_label_resolver(column)
    counts: dict[str, int] = {}
    # Grouped by the stored text, so the read is bounded by DISTINCT answers, not rows: a
    # column whose declared-missing cells hold no number has as many such rows as records.
    for text, n in (
        db.query(DatasetValue.value_text, func.count(DatasetValue.id))
        .filter(DatasetValue.column_id == column.id, DatasetValue.value_numeric == None)  # noqa: E711
        .group_by(DatasetValue.value_text)
    ):
        if text is None or not text.strip() or is_missing(text, rules):
            continue
        label = as_label(text)
        counts[label] = counts.get(label, 0) + n
    return [(a, counts[a]) for a in order_value_labels(set(counts))]


def _unnumbered_answers_note(
    r_name: str, answers: list[tuple[str, int]], *, answers_read: bool = False,
) -> str:
    """#1677 D365 — the one sentence the script says about a column's answers with no number,
    as a comment AND a printed line. ``answers_read``: a saved analysis groups by the answers
    themselves or counts them (`_needs_its_answers`), so there the script does count them."""
    total = sum(n for _, n in answers)
    which = ", ".join(f"“{a}” {n}" for a, n in answers)
    noun = "answer has" if total == 1 else "answers have"
    return (f"{r_name}: {total} {noun} no number ({which}); Mixed Measures counts them as a "
            "category, this script "
            + ("only in the saved analyses below." if answers_read else "cannot."))


def _get_observed_values(db: Session, column: DatasetColumn) -> list[str]:
    """Distinct observed value_text values for a column, in the app's canonical
    display order (#495c: `order_value_labels` — numeric-aware, so "8" < "10";
    the old alphabetical sort gave R factor levels the #406 ordering) and with
    missing values dropped (#495b: they export as missing, so they must not be
    factor levels either; #592: column-aware — the column's declared rules win
    over the recognized-N/A defaults).

    #1332 (D56): each answer as the CSV writes it — under the declared label it
    matches without case (`answer_label_resolver`) — so a case variant is no
    level of its own, exactly as it is no category of its own in the app."""
    rules = column_missing_rules(column)
    as_label = answer_label_resolver(column)
    results = (
        db.query(DatasetValue.value_text)
        .filter(
            DatasetValue.column_id == column.id,
            DatasetValue.value_text != None,
            DatasetValue.value_text != "",
        )
        .distinct()
        .all()
    )
    return order_value_labels(
        {as_label(r[0]) for r in results if not is_missing(r[0], rules)}
    )


def _primary_recode(col: DatasetColumn) -> RecodeDefinition | None:
    return next((rd for rd in col.recode_definitions if rd.is_primary), None)


def _answer_levels(db: Session, col: DatasetColumn) -> list[str]:
    """A variable's answers in the order the app lists them (`compute_frequency_distribution`):
    its declared labels, chosen or not, then every other answer given. Without the space around
    one: the app counts it so, and `read_csv` trims the cell."""
    rules = column_missing_rules(col)
    try:
        declared = json.loads(col.scale_labels) if isinstance(col.scale_labels, str) else col.scale_labels
    except json.JSONDecodeError:
        declared = None
    declared = [str(l) for l in declared if not is_missing(str(l), rules)] if isinstance(declared, list) else []
    return list(dict.fromkeys(v.strip() for v in [*declared, *_get_observed_values(db, col)]))


def _number_as_r_writes_it(number: float) -> str:
    """`as.character()` of a number: 15 digits, and the shorter of the two notations, so 100000
    is `1e+05` in R where the answer in the app is `100000` (checked against R 4.3.3)."""
    d = Decimal(format(float(number), ".15g")).normalize()
    if not d.is_finite() or d == 0:
        return "0" if d == 0 else str(number)
    sign, digits, _ = d.as_tuple()
    rest = "".join(map(str, digits[1:]))
    power = d.adjusted()
    short = "%d%s%se%+03d" % (digits[0], "." if rest else "", rest, power)
    whole = format(abs(d), "f")
    return ("-" if sign else "") + (short if len(short) < len(whole) else whole)


def _needs_its_answers(db: Session, col: DatasetColumn, cells: set[tuple]) -> bool:
    """Whether the script would name this variable's answers differently from the app: as its
    groups (row 62, 3b), and where an analysis counts them, looks for one by its words, or leaves
    one out (#2163 — the share of *Yes* read 0%, and `999.0` stayed in a mean).

    The app names a group by the ANSWER (`answer_label_resolver` over the stored text). A
    yes/no or rating variable's cell in the data file is its NUMBER, and R names that by the
    factor's label, or by the number itself. The two agree for an answer stored as its declared
    label. They do not for digits with labels declared beside them ("1" in the app, "Never" in
    R), or for words with none ("Often" in the app, 2 in R): the script's groups then had other
    names, and since a group is EXCLUDED by its name, the script went on testing one the app had
    left out (p = .655 over four groups, .563 over three), without a word.

    ``cells`` are the column's distinct ``(value_text, value_numeric)`` pairs.
    """
    if _emits_text_cell(col):
        return False
    # A computed variable is given no factor: its cell stays a number.
    mapping = None if col.source == "computed" else _get_factor_mapping(db, col, _primary_recode(col))
    label_of = {float(v): str(l) for v, l in zip(mapping["levels"], mapping["labels"])
                if isinstance(v, (int, float))} if mapping else None
    rules = column_missing_rules(col)
    as_label = answer_label_resolver(col)
    for text, number in cells:
        app = as_label(text) if text and not is_missing(text, rules) else None
        if number is None:
            script = None
        elif label_of is None:
            script = _number_as_r_writes_it(number)
        else:
            script = label_of.get(float(number))
        if app != script:
            return True
    return False


#: Which keys of a saved analysis name the variables that form its groups, by the tab it was saved
#: on. (A cross-tab's two variables are axes, not groups, and have their own levels.)
_GROUPING_KEYS = {
    "comparisons": ("compare_by", "compare_by_2"),
    "descriptives": ("grouping_column_id", "grouping_column_id_2"),
}


def _saved_grouping_ids(db: Session, materials: list[Material], metrics: list[MetricDefinition]) -> list[int]:
    """The variables that form the groups of a saved comparison, chart, metric or test, each once.
    ``metrics``: the saved metrics and those a saved test was run on, whose own siblings in a
    variable group's other datasets form its groups too."""
    ids: dict[int, None] = {}
    for m in materials:
        try:
            cfg = json.loads(m.config) if isinstance(m.config, str) else m.config
        except (json.JSONDecodeError, TypeError):
            continue
        if isinstance(cfg, dict):
            ids.update(dict.fromkeys(
                cid for key in _GROUPING_KEYS.get(m.source_tab, ())
                if isinstance(cid := cfg.get(key), int) and not isinstance(cid, bool)))
    cache: dict = {}
    for metric in metrics:
        ids.update(dict.fromkeys(sorted(effective_grouping_column_ids(db, metric, _cache=cache))))
    return list(ids)


def _answers_a_saved_analysis_reads(
    db: Session, materials: list[Material], metrics: list[MetricDefinition],
) -> dict[int, bool]:
    """#2163 — the variables a saved analysis reads by their WORDS, each once: True where it
    counts them (a frequency, a cross-tab), False where it only looks for some of them (a rule
    over words, the answers left out). ``metrics``: the saved ones and those a saved test was
    run on."""
    read: dict[int, bool] = {}

    def add(ids, counts: bool) -> None:
        for i in ids:
            if isinstance(i, int) and not isinstance(i, bool):
                read[i] = read.get(i, False) or counts

    def listed(cfg: dict, key: str) -> list:
        return value if isinstance(value := cfg.get(key), list) else []

    for m in materials:
        try:
            cfg = json.loads(m.config) if isinstance(m.config, str) else m.config
        except (json.JSONDecodeError, TypeError):
            continue
        if not isinstance(cfg, dict):
            continue
        if cfg.get("cross_tab_column_id"):
            add([*listed(cfg, "column_ids")[:1], cfg["cross_tab_column_id"]], True)
        if m.source_tab != "descriptives":
            continue
        rule = cfg.get("proportion_config")
        by_words = (cfg.get("metric_type") == "proportion" and isinstance(rule, dict)
                    and rule.get("mode", "numeric") != "numeric")
        counts = cfg.get("metric_type") == "frequency_distribution"
        if counts or by_words or listed(cfg, "exclude_values"):
            add(listed(cfg, "column_ids"), counts)
            for did in listed(cfg, "domain_ids"):
                if isinstance(did, int):
                    add(sorted(_domain_member_column_ids(db, did)), counts)
    for metric in metrics:
        counts = metric.metric_type == "frequency_distribution"
        if counts or _parse_exclude_values(metric):
            add([metric.input_source_id] if metric.input_source_type == "dataset_column" else
                sorted(_domain_member_column_ids(db, metric.input_source_id)), counts)
    return read


class _AnswerColumns:
    """Where the script reads a variable's ANSWERS (#2163): its own column, or the one beside it
    that holds the app's words when the two differ (`_needs_its_answers`). A variable group, and a
    part of one, is a reference to several R names, so its answers are several names as well."""

    def __init__(self, names: dict[str, str]):
        self._names = names                          # R name -> the R name of its answers
        self._members: dict[str, list[str]] = {}     # a group's reference -> its variables

    def know_group(self, ref: str, members: list[str]) -> None:
        self._members[ref] = members

    def of(self, r_name: str) -> str:
        """The R name, or the group's reference, to read the answers from."""
        if not _is_domain_ref(r_name):
            return self._names.get(r_name, r_name)
        members = self._members[r_name]      # a group nobody named here is a mistake, never a guess
        if not any(m in self._names for m in members):
            return r_name
        return _r_string_vector([self._names.get(m, m) for m in members])


# Qualifying column types for R export
_R_EXPORT_TYPES = {
    ColumnType.ORDINAL,
    ColumnType.NOMINAL,
    ColumnType.BINARY,
    ColumnType.NUMERIC,
    ColumnType.PERCENTAGE,
    ColumnType.DEMOGRAPHIC,
}


# #1636: `metrics.COMPOSITE_SEPARATOR` as the body of an R string literal, its
# non-ASCII characters written as `\uXXXX` escapes — a fixed vocabulary, never
# user text. `.mm_group_key` names a two-variable group with it, as the app does.
_R_COMPOSITE_SEPARATOR = "".join(
    c if ord(c) < 128 else f"\\u{ord(c):04x}" for c in COMPOSITE_SEPARATOR
)


def _r_string_vector(values: list[str]) -> str:
    """User text as an R `c("…", …)` literal, every value through `_escape_r_string` (#1468)."""
    return "c(" + ", ".join(f'"{_escape_r_string(v)}"' for v in values) + ")"


#: A saved chart or metric grouped by a variable the script has no column for.
_NOT_CARRIED_R = "# Skipped: grouped in Mixed Measures by a variable this export does not carry."

#: Why the app makes no groups of a variable group, where the script would (`PEOPLE_COUNTED_TWICE`).
_COUNTED_TWICE_R = ("its datasets share participants, so one person would count more than once"
                    " (as in Mixed Measures).")


@dataclass(frozen=True)
class _AppGroups:
    """The groups the app makes of a saved metric, for the script that must reproduce them."""

    #: In the app's order.
    values: list[str]
    #: `people_grouping.records_left_out`, when the groups are read through participants.
    left_out: dict | None = None
    #: Why the app makes none (`PEOPLE_COUNTED_TWICE`).
    refused: str | None = None


def _groups_in_the_app(db: Session, metric_def) -> _AppGroups:
    """The groups the app shows for a metric, saved or only described by a saved chart (#1636).

    Asked of the app's own resolvers (the grouping column's missing rules, #384; a record missing
    either variable of a two-variable grouping is in no group; a participant's answer for a
    variable of the participant table, D410), and the app shows every group but the no-group
    bucket, ordered by `order_value_labels` (#406). Asked rather than re-derived, so the script's
    groups cannot drift from the app's: the grouping column read alone is not the set a metric's
    results hold.
    """
    if metric_def.input_source_type == "dataset_domain":
        resolved = resolve_dataset_domain(metric_def, db)
        found = {g for by_group in resolved.values() for g in by_group}
    else:
        resolved = resolve_dataset_column(metric_def, db)
        found = set(resolved)
    return _AppGroups(
        values=order_value_labels(found - {None}),
        left_out=resolved.left_out,
        refused=resolved.refused,
    )


def _is_domain_ref(r_name: str) -> bool:
    """`domains$X` names a LIST ENTRY holding column names, not a data column.

    🔴 **`data$domains$X` is not a thing, and it is silent (#821b).** `domains`
    is a top-level `list()` the script declares ~20 lines above the metric
    section, so `data$domains` is NULL, `NULL$X` is NULL, and R answers with an
    *"Unknown or uninitialised column"* WARNING plus `NA` — the script runs
    green and the number is simply absent. Reproduced on a real export.

    Every emission that interpolates a metric input as `data$<name>` has to ask
    this question; the two helpers below answer it once each.

    #2047: so does one PART of a group a chart splits by item — its variables as a
    `c("…")` of R names (`_r_string_vector`), pooled as the whole group's are. An R
    name never starts with `c(` (the slug family: letters, digits, `_`).
    """
    return r_name.startswith(("domains$", "c("))


def _numeric_vector_r(r_name: str) -> str:
    """The R expression yielding this metric input's values as NUMBERS.

    For a domain the app POOLS every member column's values into one flat list
    and computes over that (`metrics.py::compute_metric`, the non-aggregate
    domain branch) — so this is `unlist`, **not** `colMeans`. A mean-of-means
    would be the `domain_aggregate` metric, which is a different statistic and
    has its own emitter.

    ⚠️ `drop = FALSE` is load-bearing: `data[, c("one_column")]` returns a
    VECTOR, and the matrix-shaped helpers then fail on it.
    """
    if _is_domain_ref(r_name):
        return f"unlist(.mm_num(data[, {r_name}, drop = FALSE]), use.names = FALSE)"
    return f'.mm_num(data${r_name}, "{r_name}")'


def _text_vector_r(r_name: str, answers: _AnswerColumns) -> str:
    """The R expression yielding this metric input's values as TEXT (levels).

    The frequency/proportion emissions count LABELS, so they must not go
    through `.mm_num`. ⚠️ `unlist` on a data.frame of factors returns the
    integer level positions — factors lose their class — so the columns are
    coerced with `as.character` first.

    🔴 #2163: ``answers`` has no default. A yes/no or number variable's own column holds numbers,
    so *Yes* and `999.0` are looked for in the column of its answers.
    """
    r_name = answers.of(r_name)
    if _is_domain_ref(r_name):
        return (
            f"unlist(lapply(data[, {r_name}, drop = FALSE], as.character),"
            " use.names = FALSE)"
        )
    return f"data${r_name}"


def _items_text_r(r_name: str, items: str, answers: _AnswerColumns) -> str:
    """A group's items to read as text, a column each: ``items``, the frame already made of them,
    or the frame of their answers where one of them holds numbers for words (#2163)."""
    read_from = answers.of(r_name)
    return items if read_from == r_name else f"data[, {read_from}, drop = FALSE]"


def _exclusion_vector_r(exclude_values) -> str | None:
    """An analysis's exclusion list as an R `c(...)` literal, or None if empty.

    #1326 STAT-07 (D57): the emitted `.mm_is_excluded` compares an answer
    trimmed and lower-cased against this list lower-cased — the app's rule
    (`metrics._parse_exclude_values`: `str(v).lower()`; the answer:
    `value_text.strip().lower()`). Every value is user text, so it goes through
    `_escape_r_string` (#1468); a stored value that is not a string is the app's
    `str(v)` of it. A list holding no usable value is no list.
    """
    if not isinstance(exclude_values, (list, tuple)):  # a list, never a set: the order is emitted
        return None
    vals = [
        str(v) for v in exclude_values
        if v is not None and not isinstance(v, (dict, list, tuple, set, bool))
    ]
    if not vals:
        return None
    return "c(" + ", ".join(f'"{_escape_r_string(v)}"' for v in vals) + ")"


def _values_kept_r(r_name: str, excl_r: str | None, answers: _AnswerColumns, *, numbers: bool) -> str:
    """This input's values as NUMBERS or as TEXT, less the answers the analysis leaves out —
    judged by the answer's TEXT (a factor's label), the numbers kept in the same order. What a
    saved mean or proportion computes over, and what a chart of one draws (#2043)."""
    text_src = _text_vector_r(r_name, answers)
    src = _numeric_vector_r(r_name) if numbers else text_src
    if excl_r:
        src = f".mm_drop_excluded({src}, {excl_r}, by = {text_src})"
    return src


def _emit_domain_aggregate_r_lines(
    members_by_dataset: dict[str, list[str]] | None,
    r_name_for_full_set: str,
    item_values: dict[str, str] | None = None,
) -> list[str]:
    """Emit R lines for a domain_aggregate metric, with a #293 cross-dataset
    transparency block when members span 2+ datasets.

    For single-dataset (or unknown) domains, emit the original
    `mean(colMeans(data[, domains$X], na.rm = TRUE))` form. For cross-dataset
    domains, ALSO emit a comment explaining that the all-up aggregate
    equally-weights per-item means coming from disjoint respondent populations,
    plus per-dataset breakdowns so the researcher can read the dataset-level
    means side-by-side.

    Args:
        members_by_dataset: dataset_name → list of R column names. Empty/None
            falls back to the original behavior.
        r_name_for_full_set: the R variable already declared for the full
            flattened member list (e.g., "domains$wellness").
        item_values: item R name → the R expression for the values it counts, where
            that is not simply its column: an analysis that leaves answers out, or a
            group with an item that has no numbers, which is not in it (#2171).

    ``na.rm``: an item nobody answered has no mean, and the app leaves it out.
    """
    lines: list[str] = []
    full_set = [
        f"domain_means <- colMeans(.mm_num(data[, {r_name_for_full_set}, drop = FALSE]), na.rm = TRUE)"
    ] if item_values is None else [
        "domain_means <- c(",
        ",\n".join(f'  "{n}" = mean({values}, na.rm = TRUE)' for n, values in item_values.items()),
        ")",
    ]
    full_set.append("mean(domain_means, na.rm = TRUE)")
    cross_dataset = members_by_dataset is not None and len(members_by_dataset) > 1
    if not cross_dataset:
        # #693: the equal-weighting caveat is NOT a cross-dataset-only fact. A
        # single-dataset domain averages item means too, so an item answered by
        # 10 people counts as much as one answered by 1000 — and this branch
        # said nothing at all, while the app now labels the same number on
        # screen. The two must not disagree about what they computed.
        lines.append("# Unweighted mean of item means: each item counts equally,")
        lines.append("# regardless of how many respondents answered it.")
        return lines + full_set

    # Cross-dataset: the all-up form mirrors compute_domain_aggregate
    # (mean of per-item means). Make the interpretation explicit.
    lines.append("# Cross-dataset domain. The all-up aggregation below mirrors")
    lines.append("# Mixed Measures' compute_domain_aggregate (mean of per-item means).")
    lines.append("# For cross-dataset domains the per-item means come from disjoint")
    lines.append("# respondent populations (e.g. BQ1 from Board, SQ1 from Staff), so")
    lines.append("# the final mean equally weights each item across datasets.")
    lines.append("# Per-dataset breakdowns follow for transparency.")
    lines.extend(full_set)
    lines.append("")
    # Sort dataset names for deterministic output.
    for ds_name in sorted(members_by_dataset.keys()):
        r_names = [n for n in members_by_dataset[ds_name] if item_values is None or n in item_values]
        if not r_names:
            continue
        slug = _dataset_r_prefix(ds_name)
        members_str = ", ".join(f'"{n}"' for n in r_names)
        ds_name_escaped = _escape_r_string(csv_safe(ds_name))  # as the file's cell has it (#2214)
        lines.append(f"# {_escape_r_string(ds_name)} subset")
        if item_values is not None:
            # An item is in one dataset, so its mean above is its mean there.
            lines.append(f"{slug}_means <- domain_means[c({members_str})]")
            lines.append(f"mean({slug}_means, na.rm = TRUE)")
            continue
        lines.append(
            f"{slug}_subset <- data[data$dataset == \"{ds_name_escaped}\", c({members_str})]"
        )
        lines.append(f"{slug}_means <- colMeans(.mm_num({slug}_subset), na.rm = TRUE)")
        lines.append(f"mean({slug}_means, na.rm = TRUE)")
    return lines


# How every CSV this export ships is read back (#1483): ONLY a blank cell is
# missing. Each writer in `export_r_data` blanks a missing value itself —
# `_text_cell` for a missing or declared-missing answer, `""` for an absent
# number, score, rating, participant or coder engagement — and none writes the
# text `NA` for one. So an `NA` in a cell is a real answer (Namibia, North
# America, an ID), and readr's `na = c("", "NA")` turned it into a missing value
# the app counts. `tests/test_export_r_na_text.py` holds the writers to this.
_READ_CSV_NA = 'na = ""'


def _build_r_script(
    db: Session,
    project,
    project_slug: str,
    qualifying_datasets: list[tuple],
    col_meta: dict[int, dict],
    domain_score_cols: list[dict],
    domain_members_by_dataset_map,
    n_records: int,
    n_variables: int,
    skipped_datasets: list[str],
    is_multi_dataset: bool,
    equiv_groups: list[dict],
    used_names: set[str],
    all_domain_name_map: dict[int, str],
    all_domain_members_map,
    all_domain_members_by_dataset_map,
    human_metrics: list,
    human_metric_labels: dict,
    stat_tests: list,
    quant_materials: list,
    irr_coder_ids: list[int] | None = None,
    irr_per_code: dict | None = None,
    irr_code_names: dict | None = None,
    irr_magnitude: dict | None = None,
    irr_code_sets: dict | None = None,
    irr_unit_basis: str = DEFAULT_RELIABILITY_UNIT_BASIS,
    irr_facilitator_speakers: list[str] | None = None,
    na_blanked_count: int = 0,
    identifier_cols: list[dict] | None = None,
    irr_reasons: dict | None = None,
    agreement_left_out_for: list[str] | None = None,
    ratings_left_out: int = 0,
    rating_groups_left_out: int = 0,
    has_participants: bool = False,
) -> str:
    """Build the R script content. Returns the full script string with UTF-8 BOM.

    ``ratings_left_out`` — how many participant-table rating columns a blind export
    left out of the data CSV (#1608); a comment under *Read data* says so.
    ``rating_groups_left_out`` — the variable groups over them left out with their
    scale scores, and so every analysis reading one (#1615); the same comment says so.

    ``agreement_left_out_for`` — the coders a blind export was scoped to (#1530
    D97): the intercoder agreement sections are not emitted, and a comment stands
    where they would, naming why and how to include them."""
    now_utc = datetime.now(timezone.utc)
    dataset_names = ", ".join(ds.name for ds, _ in qualifying_datasets)

    r_lines: list[str] = []
    toc_sections: list[str] = []

    # Header block
    r_lines.append("# ============================================================")
    r_lines.append("# Mixed Measures R Data Export")
    r_lines.append(f"# Project: {_escape_r_string(project.name)}")
    r_lines.append(f'# Export date: {now_utc.strftime("%Y-%m-%d %H:%M UTC")}')
    r_lines.append(f"# Records: {n_records}")
    r_lines.append(f"# Variables: {n_variables}")
    r_lines.append(f"# Datasets: {_escape_r_string(dataset_names)}")
    r_lines.append("# ============================================================")
    r_lines.append("# Set your working directory to the folder containing this")
    r_lines.append('# script and the CSV, or use setwd("/path/to/folder")')
    r_lines.append("# ============================================================")
    r_lines.append("")
    toc_insert_index = len(r_lines)  # TOC will be inserted here after all sections

    # Packages (package list updated after analysis sections set needs_dplyr/needs_psych)
    required_packages = ["readr"]
    needs_dplyr = False
    needs_psych = False
    needs_ggplot2 = False
    needs_irr = False
    toc_sections.append("Packages")
    r_lines.append("# ---- Packages ----")
    # #363: set a CRAN mirror before install.packages — under non-interactive R
    # (`R -f` / Rscript) repos defaults to "@CRAN@" and install.packages() fails
    # with "trying to use CRAN without setting a mirror".
    r_lines.append('if (is.null(getOption("repos")) || getOption("repos")["CRAN"] == "@CRAN@") {')
    r_lines.append('  options(repos = c(CRAN = "https://cloud.r-project.org"))')
    r_lines.append("}")
    pkg_line_index = len(r_lines)  # save index for later update
    r_lines.append("required_packages <- c(\"readr\")")  # placeholder, updated later
    r_lines.append("for (pkg in required_packages) {")
    r_lines.append("  if (!requireNamespace(pkg, quietly = TRUE)) install.packages(pkg)")
    r_lines.append("  library(pkg, character.only = TRUE)")
    r_lines.append("}")
    r_lines.append("")

    # Read data
    toc_sections.append("Read data")
    r_lines.append("# ---- Read data ----")
    if ratings_left_out:
        # #1608 — what the data CSV does not hold, where its reader looks first.
        r_lines.append(
            f"# {ratings_left_out} participant-table column(s) left out. "
            f"{RATING_COLUMNS_WITHHELD_NOTE}"
        )
        if rating_groups_left_out:
            # #1615 — and what was built from them.
            groups = ("1 variable group over them left out, with its scale score"
                      if rating_groups_left_out == 1 else
                      f"{rating_groups_left_out} variable groups over them left out, "
                      "with their scale scores")
            r_lines.append(f"# {groups}; so is every saved analysis that reads one.")
    # #533: identifier columns are join keys — force character so readr can't
    # numeric-guess "007" into 7 and break joins on external data.
    # #1483 (b): so is every column whose CELL is text (`_emits_text_cell`, the
    # predicate the row writer and the factor levels share, #765). Guessed, a
    # demographic `45,000` became the number 45000, an all-`F` column the
    # logical FALSE and a `1.0` the number 1 — none matches its text level, so
    # `factor()` made every such cell NA, silently.
    # Row 62 (3a): and the participant ID, which `.mm_of_person` matches on. Guessed, an ID
    # unlike the ones readr looked at became NA, and that person's records left their group.
    char_cols = (["participant_id"] if has_participants else []) + [
        m["r_name"] for m in identifier_cols or []] + [
        m["r_name"] for m in col_meta.values() if _emits_text_cell(m["col"])
    ] + [m["answer_r_name"] for m in col_meta.values() if "answer_r_name" in m]
    if char_cols:
        char_spec = ", ".join(f"`{n}` = col_character()" for n in char_cols)
        r_lines.append(f'data <- read_csv("{project_slug}_data.csv", {_READ_CSV_NA},')
        r_lines.append(f"                 col_types = cols(.default = col_guess(), {char_spec}))")
    else:
        r_lines.append(f'data <- read_csv("{project_slug}_data.csv", {_READ_CSV_NA})')
    if identifier_cols:
        id_names = ", ".join(m["r_name"] for m in identifier_cols)
        r_lines.append(f"# Identifier column(s) ({id_names}) are participant/record IDs kept as")
        r_lines.append("# character for joining external data; no statistics are computed on IDs.")
    with_answers = [m for m in col_meta.values() if "answer_r_name" in m]
    words = _AnswerColumns({m["r_name"]: m["answer_r_name"] for m in with_answers})
    if with_answers:
        for m in with_answers:
            r_lines.append(f"# {m['answer_r_name']}: the answers of {m['r_name']} as Mixed Measures names them.")
        r_lines.append("# A saved analysis groups by them, counts them, and finds in them the answers it looks for")
        r_lines.append("# or leaves out (the variable itself holds the numbers).")
    r_lines.append("")

    # Helper: coerce (ordered) factor columns back to numeric for numeric
    # analyses (#363). Ordinal items are converted to ordered factors below for
    # display/tabulation, but Cronbach's alpha, correlations, covariance and
    # scale means need numerics — passing factors to cor()/cov()/colMeans()
    # errors ("'x' must be numeric" / empty matrix). #537: `as.numeric(factor)`
    # returns the 1..K level POSITIONS, never the level values — exact only for
    # 1..N consecutive scales, and wrong for the 0-based / gapped codes that
    # SPSS imports (#28) carry (a 0-based mean shifts +1; a gapped code set is
    # non-affine, so even correlations diverge). `.mm_scale_codes` (filled in
    # the factor sections below) maps each factor column back to its real
    # codes; data.frame recursion threads column names, single-column callers
    # pass the name explicitly, and positional coercion survives only as the
    # fallback for factors with no registered codes (string-level categoricals).
    r_lines.append("# ---- Helpers ----")
    r_lines.append(".mm_scale_codes <- list()  # filled after the factor sections")
    r_lines.append(".mm_num <- function(x, nm = NULL) {")
    r_lines.append("  if (is.data.frame(x)) {")
    r_lines.append("    as.data.frame(Map(function(col, n) .mm_num(col, n), x, names(x)),")
    r_lines.append("                  check.names = FALSE)")
    r_lines.append("  } else if (is.factor(x)) {")
    r_lines.append("    codes <- if (is.null(nm)) NULL else .mm_scale_codes[[nm]]")
    r_lines.append("    if (is.null(codes)) as.numeric(x) else codes[as.integer(x)]")
    r_lines.append("  } else x")
    r_lines.append("}")
    r_lines.append("# First non-NA across equivalent columns (one item per record —")
    r_lines.append("# mirrors Mixed Measures' equivalence-group collapse).")
    r_lines.append(".mm_coalesce <- function(df) {")
    r_lines.append("  m <- as.matrix(.mm_num(as.data.frame(df)))")
    r_lines.append('  pick <- max.col(!is.na(m), ties.method = "first")')
    r_lines.append("  v <- m[cbind(seq_len(nrow(m)), pick)]")
    r_lines.append("  v[rowSums(!is.na(m)) == 0] <- NA")
    r_lines.append("  v")
    r_lines.append("}")
    # Frequency distribution WITH the per-category margin of error the app shows
    # (queue #42). Without this the script would report bare percentages while
    # the tool reports intervals — the tool and its own reproducibility script
    # disagreeing, each half individually correct (the #732 / "two halves of one
    # fact" class).
    #
    # `prop.test(..., correct = FALSE)` is the UNCORRECTED Wilson score
    # interval, which is exactly what `services/metrics.py::_ci_wilson`
    # computes — verified against it case by case in
    # `tests/test_wilson_ci_oracle.py`. `correct = TRUE` (R's default) applies a
    # continuity correction the app does not, and would disagree by more than
    # rounding.
    r_lines.append("# Frequency distribution with per-category 95% CI (Wilson score).")
    r_lines.append("# Each interval is binomial for ONE category against the rest —")
    r_lines.append("# they are not simultaneous across categories.")
    r_lines.append(".mm_freq <- function(x) {")
    r_lines.append("  tab <- table(x)")
    r_lines.append("  n <- sum(tab)")
    r_lines.append("  if (n < 2) return(data.frame(level = names(tab), count = as.integer(tab)))")
    r_lines.append("  ci <- t(sapply(as.integer(tab), function(k)")
    r_lines.append("    prop.test(k, n, correct = FALSE)$conf.int * 100))")
    r_lines.append("  data.frame(level = names(tab), count = as.integer(tab),")
    r_lines.append("             pct = as.numeric(tab) / n * 100,")
    r_lines.append("             ci_lower = ci[, 1], ci_upper = ci[, 2],")
    r_lines.append("             row.names = NULL)")
    r_lines.append("}")
    # #2170: a chart of a variable nobody answered stopped the script, and nothing after it ran: an
    # empty table has no column of answers to name, and `prop.test` over nobody is an error. ⚠️
    # Decided when the script RUNS, over the values it is about to draw: a variable is also left
    # with none when its every answer is excluded, or was given by people in no group.
    r_lines.append("# Whether there is an answer to draw or compute. With none it says so, and the script")
    r_lines.append("# carries on to the next variable, as Mixed Measures does.")
    r_lines.append('.mm_answered <- function(n, name, what = "Not drawn:") {')
    r_lines.append('  if (n == 0) cat(what, "nobody answered", name, "(or every answer is left out).\\n")')
    r_lines.append("  n > 0")
    r_lines.append("}")
    r_lines.append("# A table of answers as a data frame, a row per answer. An empty one keeps its columns.")
    r_lines.append(".mm_rows <- function(tab) {")
    r_lines.append('  cols <- c(if (length(dim(tab)) > 1) "group", "value", "count")')
    r_lines.append("  if (length(tab) == 0)")
    r_lines.append("    return(data.frame(group = factor(), value = factor(), count = integer())[cols])")
    r_lines.append("  setNames(as.data.frame(tab), cols)")
    r_lines.append("}")
    # #1326 STAT-07 (1.5.9, D57): the app leaves out an answer whose text,
    # trimmed and lower-cased, is in the analysis's exclusion list
    # (`metrics.py`: `val_text.strip().lower() in excludes`). The script's
    # descriptives never read that list, so a mean could print 3.25 over 12
    # where the app showed 3.375 over 8; the charts filtered by EXACT label.
    # A labelled factor is compared by its label — `as.character`.
    r_lines.append("# Answers left out of an analysis, by Mixed Measures' rule: an answer whose")
    r_lines.append("# text, trimmed and lower-cased, is in the analysis's exclusion list.")
    r_lines.append(".mm_is_excluded <- function(x, excl) {")
    r_lines.append("  tolower(trimws(as.character(x))) %in% tolower(excl)")
    r_lines.append("}")
    r_lines.append(".mm_drop_excluded <- function(x, excl, by = x) x[!.mm_is_excluded(by, excl)]")
    # #1330 (1.5.9, D54/D55): a variable group's pooled answers come several to
    # a record, and the app's interval over them counts each RECORD once — a
    # Wilson interval on a Korn–Graubard effective n (`metrics.effective_n`).
    # The pooled `prop.test` / `.mm_freq` printed the interval that treats every
    # answer as a different person, which the app no longer shows. Base R only:
    # the items frame's rows ARE the records, so each row's count and hits give
    # the CR1 variance (`metrics.record_cluster_variance`).
    r_lines.append("# Intervals over a variable group's POOLED answers count each record once:")
    r_lines.append("# a Wilson interval on an effective sample size,")
    r_lines.append("#   n* = p(1 - p) / v * (qnorm(.975) / qt(.975, G - 1))^2, capped at n,")
    r_lines.append("# where v is the variance of the pooled proportion with the G records as")
    r_lines.append("# clusters (CR1). `hit` and `ok` are record x item logical matrices: the")
    r_lines.append("# answer meets the rule / the answer counts.")
    r_lines.append(".mm_wilson <- function(p, n) {")
    r_lines.append("  z <- qnorm(0.975)")
    r_lines.append("  den <- 1 + z^2 / n")
    r_lines.append("  ctr <- (p + z^2 / (2 * n)) / den")
    r_lines.append("  hw <- z / den * sqrt(p * (1 - p) / n + z^2 / (4 * n^2))")
    r_lines.append("  c(max(0, ctr - hw), min(1, ctr + hw)) * 100")
    r_lines.append("}")
    r_lines.append(".mm_record_prop <- function(hit, ok) {")
    r_lines.append("  hit <- !is.na(hit) & hit & ok")
    r_lines.append("  m <- rowSums(ok)")
    r_lines.append("  k <- rowSums(hit)[m > 0]")
    r_lines.append("  m <- m[m > 0]")
    r_lines.append("  G <- length(m)")
    r_lines.append("  n <- sum(m)")
    r_lines.append("  p <- if (n > 0) sum(k) / n else NA_real_")
    r_lines.append("  ci <- c(NA_real_, NA_real_)")
    r_lines.append("  if (n >= 2 && G >= 2) {")
    r_lines.append("    v <- G / (G - 1) * sum((k - p * m)^2) / n^2")
    r_lines.append("    ne <- if (p <= 0 || p >= 1 || v <= 0) n else")
    r_lines.append("      min(n, p * (1 - p) / v * (qnorm(0.975) / qt(0.975, G - 1))^2)")
    r_lines.append("    ci <- .mm_wilson(p, ne)")
    r_lines.append("  }")
    r_lines.append("  data.frame(count = sum(k), n = n, records = G, pct = p * 100,")
    r_lines.append("             ci_lower = ci[1], ci_upper = ci[2])")
    r_lines.append("}")
    # #2048 (e): a chart of a group's pooled MEAN draws the app's interval over records —
    # `metrics._ci_mean_by_record`: t on G - 1 df over the same CR1 variance, none below 3.
    r_lines.append("# A pooled MEAN's interval counts each record once too: t on G - 1 df over the")
    r_lines.append("# same variance, and none below three records. `y` is the items' numbers.")
    r_lines.append(".mm_record_mean <- function(y, ok) {")
    r_lines.append("  ok <- ok & !is.na(y)")
    r_lines.append("  m <- rowSums(ok)")
    r_lines.append("  t <- rowSums(ifelse(ok, y, 0))[m > 0]")
    r_lines.append("  m <- m[m > 0]")
    r_lines.append("  G <- length(m)")
    r_lines.append("  n <- sum(m)")
    r_lines.append("  est <- if (n > 0) sum(t) / n else NA_real_")
    r_lines.append("  ci <- c(NA_real_, NA_real_)")
    r_lines.append("  if (G >= 3) ci <- est + c(-1, 1) * qt(0.975, G - 1) *")
    r_lines.append("    sqrt(G / (G - 1) * sum((t - est * m)^2) / n^2)")
    r_lines.append("  data.frame(mean = est, n = n, records = G, ci_lower = ci[1], ci_upper = ci[2])")
    r_lines.append("}")
    r_lines.append("# The same, per answer category, over a group's items frame.")
    r_lines.append(".mm_record_freq <- function(items, excl = NULL) {")
    r_lines.append("  tx <- as.matrix(as.data.frame(lapply(items, as.character),")
    r_lines.append("                                stringsAsFactors = FALSE))")
    r_lines.append("  ok <- !is.na(tx) & !matrix(.mm_is_excluded(tx, excl), nrow = nrow(tx))")
    r_lines.append("  lv <- names(table(tx[ok]))")
    r_lines.append("  if (length(lv) == 0) return(data.frame(level = character(), count = integer()))")
    r_lines.append("  out <- do.call(rbind, lapply(lv, function(l) .mm_record_prop(tx == l, ok)))")
    r_lines.append("  data.frame(level = lv, out, row.names = NULL)")
    r_lines.append("}")
    # #2018 (2026-12-16): a saved correlation's tests, ONE form for every project. The
    # p-values were `psych::corr.test`'s when the project also held a saved reliability
    # test (two decimals, and Holm's above the diagonal when nobody had chosen it) and a
    # bare `cor.test` loop otherwise (a chosen Bonferroni only in a comment). Base R, so it
    # needs no package. 🔴 No emitted test may halt the script (#1329's rule): `cor.test`
    # RAISES on fewer than three shared records (two for Spearman), so such a pair is not
    # tested, as in the app, and is therefore not in the family: `p.adjust` drops an NA.
    # ⚠️ `exact = FALSE`: R's Spearman is an EXACT test when nothing is tied, and the app's
    # is the t approximation (scipy's), .0154 against .0102 over eight untied records.
    r_lines.append("# One row per pair of the variables in `df`: r, the records both hold (n), the")
    r_lines.append("# pair's own p-value, and that p allowing for every pair tested (`adjust`, a")
    r_lines.append("# method of p.adjust): the one the stars in Mixed Measures read. A pair that")
    r_lines.append("# shares fewer than 3 records, or whose variable does not vary in them, is not")
    r_lines.append("# tested and says so. Spearman's p is the t approximation, as in Mixed Measures")
    r_lines.append("# (R's default is an exact test when no values are tied).")
    r_lines.append(".mm_cor_tests <- function(df, method, adjust, adjust_name) {")
    r_lines.append("  ij <- utils::combn(ncol(df), 2)")
    r_lines.append("  out <- data.frame(variable = names(df)[ij[1, ]], with = names(df)[ij[2, ]],")
    r_lines.append("                    r = NA_real_, n = 0L, p = NA_real_, p_adjusted = NA_real_,")
    r_lines.append("                    not_computed = \"\", stringsAsFactors = FALSE)")
    r_lines.append("  for (k in seq_len(ncol(ij))) {")
    r_lines.append("    x <- df[[ij[1, k]]]")
    r_lines.append("    y <- df[[ij[2, k]]]")
    r_lines.append("    ok <- !is.na(x) & !is.na(y)")
    r_lines.append("    x <- x[ok]")
    r_lines.append("    y <- y[ok]")
    r_lines.append("    out$n[k] <- length(x)")
    r_lines.append("    if (length(x) < 3) {")
    r_lines.append("      out$not_computed[k] <- \"fewer than 3 shared records\"")
    r_lines.append("    } else if (length(unique(x)) < 2 || length(unique(y)) < 2) {")
    r_lines.append("      out$not_computed[k] <- \"no variation\"")
    r_lines.append("    } else {")
    r_lines.append("      test <- if (method == \"spearman\")")
    r_lines.append("        cor.test(x, y, method = \"spearman\", exact = FALSE) else cor.test(x, y)")
    r_lines.append("      out$r[k] <- unname(test$estimate)")
    r_lines.append("      out$p[k] <- test$p.value")
    r_lines.append("    }")
    r_lines.append("  }")
    r_lines.append("  out$p_adjusted <- p.adjust(out$p, method = adjust)")
    r_lines.append("  print(out[names(out) != \"not_computed\"], row.names = FALSE)")
    r_lines.append("  for (k in which(out$not_computed != \"\"))")
    r_lines.append("    cat(\"Not computed:\", out$variable[k], \"with\", out$with[k],")
    r_lines.append("        paste0(\"(\", out$not_computed[k], \").\\n\"))")
    r_lines.append("  tested <- sum(!is.na(out$p))")
    r_lines.append("  cat(\"p_adjusted: \", adjust_name, \", over the \", tested,")
    r_lines.append("      if (tested == 1) \" pair tested.\\n\" else \" pairs tested.\\n\", sep = \"\")")
    r_lines.append("  invisible(out)")
    r_lines.append("}")
    r_lines.append("# The same r as a matrix, without the pairs that table did not test.")
    r_lines.append(".mm_cor_matrix <- function(df, method) {")
    r_lines.append("  m <- cor(df, use = \"pairwise.complete.obs\", method = method)")
    r_lines.append("  m[crossprod(!is.na(as.matrix(df))) < 3] <- NA")
    r_lines.append("  diag(m) <- 1")
    r_lines.append("  m")
    r_lines.append("}")
    # #1329 (1.5.9, D51/D52): the app leaves a group with too few values out
    # of every test of its row (`services/testable_groups.py`), and the script
    # applies the same rule at RUN time — it cannot know the group sizes at
    # export without recomputing every comparison. No emitted test may halt the
    # script: `t.test` RAISES on a one-person group (executed, R 4.3.3), and
    # everything after a halting line never runs (#821a's class).
    # #1540 (1.6.0): a SAVED t-test or ANOVA also asks the app's own group-count rule
    # (`statistical_tests.compute_independent_t_test` / `compute_one_way_anova`) over
    # the groups that hold a value. A saved test keeps its stored result when its data
    # changes (it is marked stale), so the script meets a grouping that has since
    # gained a group: `t.test` halted on three, and an ANOVA left with two printed an
    # F the app refuses.
    r_lines.append("# Which groups a test may use, by Mixed Measures' rule: a group with fewer")
    r_lines.append("# values than the test needs (2 for a t-test or an ANOVA, 1 for a rank test)")
    r_lines.append("# is left out and named. With fewer than two groups left the reason is printed")
    r_lines.append("# and NULL returned, so the script carries on. A chosen t-test passes")
    r_lines.append("# `most_groups = 2` and its name: with more groups left than that, the app's")
    r_lines.append("# refusal is printed. Where nothing varies (in any group, or for a rank test at")
    r_lines.append("# all) there is no test either. A saved test passes")
    r_lines.append("# `have_groups` (the fewest and most groups holding a value that it accepts)")
    r_lines.append("# and its name, and outside that range prints the app's refusal.")
    r_lines.append("# `order` is Mixed Measures' order of the groups: the frame's groups follow it, so")
    r_lines.append("# a two-group test compares them the same way round as the app (the sign of t")
    r_lines.append("# and its interval, Mann-Whitney's W).")
    r_lines.append(".mm_testable <- function(y, g, min_n = 2, most_groups = NULL,")
    r_lines.append("                         have_groups = NULL, test_name = NULL, order = NULL) {")
    r_lines.append("  as_app <- \"as in Mixed Measures.\"")
    r_lines.append("  ok <- !is.na(y) & !is.na(g)")
    r_lines.append("  lv <- levels(factor(g[ok]))")
    # #1550 (b): R's own level order is the factor's (a declared scale's, else the
    # locale's), the app's is `order_value_labels` — so a two-group t came out with the
    # opposite sign wherever they differ, and #1856 (1.8.1) took away the `groups =`
    # argument that had carried the app's order for the chosen t over 3+ groups. A
    # level the app does not name keeps R's place after the named ones (never dropped).
    r_lines.append("  if (!is.null(order)) lv <- c(intersect(order, lv), setdiff(lv, order))")
    r_lines.append("  y <- y[ok]")
    r_lines.append("  g <- as.character(g[ok])")
    r_lines.append("  n <- table(factor(g, levels = lv))")
    r_lines.append("  if (!is.null(have_groups)) {")
    r_lines.append("    have <- lv[n > 0]")
    r_lines.append("    if (length(have) < have_groups[1] || length(have) > have_groups[2]) {")
    r_lines.append("      want <- if (have_groups[1] == have_groups[2]) \"exactly\" else \"at least\"")
    r_lines.append("      cat(\"Not computed:\", test_name, \"requires\", want, have_groups[1],")
    r_lines.append("          \"groups, got\", length(have), paste0(\"(\", paste(have, collapse = \", \"), \"),\"),")
    r_lines.append("          paste0(as_app, \"\\n\"))")
    r_lines.append("      return(invisible(NULL))")
    r_lines.append("    }")
    r_lines.append("  }")
    r_lines.append("  keep <- lv[n >= min_n]")
    r_lines.append("  out <- lv[n > 0 & n < min_n]")
    r_lines.append("  if (length(out) > 0) cat(\"Left out of this test (fewer than\", min_n,")
    r_lines.append("                           \"values):\", paste(out, collapse = \", \"), \"\\n\")")
    r_lines.append("  if (length(keep) < 2) {")
    r_lines.append("    cat(\"Not computed: fewer than two groups have\", min_n,")
    r_lines.append("        \"or more values,\", paste0(as_app, \"\\n\"))")
    r_lines.append("    return(invisible(NULL))")
    r_lines.append("  }")
    # #1856 (1.8.1): the app refuses a chosen t-test over more than two testable
    # groups (`comparisons._run_test`, after `split_testable` — so the count here
    # is `keep`, after the too-few-values rule, as there). It took the first two.
    r_lines.append("  if (!is.null(most_groups) && length(keep) > most_groups) {")
    r_lines.append("    cat(\"Not computed:\", test_name, \"compares two groups, and\", length(keep),")
    r_lines.append("        \"can be tested here\", paste0(\"(\", paste(keep, collapse = \", \"), \"),\"),")
    r_lines.append("        paste0(as_app, \"\\n\"))")
    r_lines.append("    return(invisible(NULL))")
    r_lines.append("  }")
    r_lines.append("  sel <- g %in% keep")
    r_lines.append("  y <- y[sel]")
    r_lines.append("  g <- g[sel]")
    # #1859's build: the app refuses a test where nothing varies (`no_variance`:
    # `comparisons._run_test`). `t.test` RAISES there, so one item everyone answered alike
    # halted the script, and `aov` prints an F over rounding noise (p = .17) or p = 0.
    r_lines.append("  varies <- function(v) length(unique(v)) > 1")
    r_lines.append("  if (!(if (min_n > 1) any(tapply(y, g, varies)) else varies(y))) {")
    r_lines.append("    cat(\"Not computed:\", if (min_n > 1) \"no group's values vary,\" else \"every value is the same,\",")
    r_lines.append("        paste0(as_app, \"\\n\"))")
    r_lines.append("    return(invisible(NULL))")
    r_lines.append("  }")
    r_lines.append("  data.frame(y = y, g = factor(g, levels = keep))")
    r_lines.append("}")
    # #1191: a comparison by two variables, its groups named as the app names them
    # (`comparisons._load_grouping_map`): a record with no second value is a group of its own.
    r_lines.append("# The groups of a comparison by two variables: one per pair of answers.")
    r_lines.append("# `name_blank = FALSE` where the second answers for a person: a blank is then in no group.")
    r_lines.append(".mm_crossed <- function(g, g2, name_blank = TRUE) {")
    r_lines.append("  g <- as.character(g)")
    r_lines.append("  g2 <- as.character(g2)")
    r_lines.append(
        f'  if (name_blank) g2[is.na(g2)] <- "{MISSING_GROUP_LABEL}"'
    )
    r_lines.append(
        f'  ifelse(is.na(g) | is.na(g2), NA_character_, paste(g, g2, sep = "{_R_COMPOSITE_SEPARATOR}"))'
    )
    r_lines.append("}")
    # Row 62 (3a): `people_grouping.load_values_by_person`, over the data file's own column.
    r_lines.append("# A variable of the participant table answers for a person: each record takes the answer")
    r_lines.append("# in its own participant's row there. One with no participant, or no answer, has none.")
    r_lines.append(".mm_of_person <- function(answer, person) {")
    r_lines.append("  answer <- as.character(answer)")
    r_lines.append("  known <- !is.na(answer) & !is.na(person)")
    r_lines.append("  ifelse(is.na(answer), answer[known][match(person, person[known])], answer)")
    r_lines.append("}")
    # #1859: a comparison of several variables is a list of tests, corrected as the app
    # corrects it. ⚠️ Each p is the one R just printed; a test that did not run stays NA,
    # which `p.adjust` leaves out of the family, as the app does.
    r_lines.append("# Prints a test and gives its p-value, for the table after a comparison's tests.")
    r_lines.append(".mm_p <- function(test) {")
    r_lines.append("  test <- tryCatch(test, error = function(e) {")
    r_lines.append("    cat(\"Not computed:\", conditionMessage(e), \"\\n\")")
    r_lines.append("    NULL")
    r_lines.append("  })")
    r_lines.append("  if (is.null(test)) return(NA_real_)")
    r_lines.append("  print(test)")
    r_lines.append("  if (inherits(test, \"summary.aov\")) test[[1]][[\"Pr(>F)\"]][1] else test$p.value")
    r_lines.append("}")
    r_lines.append("# One row per variable of a comparison: its own p-value, and that p allowing for")
    r_lines.append("# every variable tested (`adjust`, a method of p.adjust): the one the stars in")
    r_lines.append("# Mixed Measures read. Tukey's pairs are adjusted inside their own variable.")
    r_lines.append(".mm_cmp_tests <- function(p, adjust, adjust_name) {")
    r_lines.append("  out <- data.frame(variable = names(p), p = unname(p),")
    r_lines.append("                    p_adjusted = p.adjust(unname(p), method = adjust),")
    r_lines.append("                    stringsAsFactors = FALSE)")
    r_lines.append("  print(out, row.names = FALSE)")
    r_lines.append("  if (anyNA(out$p)) cat(\"Not tested:\",")
    r_lines.append("                        paste(out$variable[is.na(out$p)], collapse = \", \"), \"\\n\")")
    r_lines.append("  tested <- sum(!is.na(out$p))")
    r_lines.append("  if (tested > 0)")
    r_lines.append("    cat(\"p_adjusted: \", adjust_name, \", over the \", tested,")
    r_lines.append("        if (tested == 1) \" variable tested.\\n\" else \" variables tested.\\n\", sep = \"\")")
    r_lines.append("  invisible(out)")
    r_lines.append("}")
    r_lines.append("")
    # #1636: a saved metric GROUPED in the app is computed per group, over the
    # app's own groups in its order (`_groups_in_the_app`) — the loop below
    # wrote the pooled mean under the grouped metric's label. A record whose
    # group is missing, or none of the app's groups, is in no group, as in the
    # app; two grouping variables make one group per pair, named as the app
    # names it (`metrics.COMPOSITE_SEPARATOR`).
    r_lines.append("# A saved metric grouped in Mixed Measures: one row per group, the app's groups")
    r_lines.append("# in its order. A record with no group (or a second variable's value missing)")
    r_lines.append("# is in none, as in the app; `drop` marks the answers the metric excluded.")
    r_lines.append(".mm_group_key <- function(g, g2 = NULL) {")
    r_lines.append("  g <- as.character(g)")
    r_lines.append("  if (is.null(g2)) return(g)")
    r_lines.append("  g2 <- as.character(g2)")
    r_lines.append(
        f'  ifelse(is.na(g) | is.na(g2), NA_character_, paste(g, g2, sep = "{_R_COMPOSITE_SEPARATOR}"))'
    )
    r_lines.append("}")
    r_lines.append("# The first of several variables a record answered: one variable two datasets share.")
    r_lines.append(".mm_first <- function(...) {")
    r_lines.append("  answers <- lapply(list(...), as.character)")
    r_lines.append("  Reduce(function(a, b) ifelse(is.na(a), b, a), answers)")
    r_lines.append("}")
    r_lines.append(".mm_group_summary <- function(y, g, groups, g2 = NULL, drop = NULL) {")
    r_lines.append("  key <- .mm_group_key(g, g2)")
    r_lines.append("  if (!is.null(drop)) y[drop] <- NA")
    r_lines.append("  ok <- !is.na(y) & !is.na(key)")
    r_lines.append("  do.call(rbind, lapply(groups, function(lv) {")
    r_lines.append("    v <- y[ok & key == lv]")
    r_lines.append("    data.frame(group = lv, n = length(v),")
    r_lines.append("               mean = if (length(v) > 0) mean(v) else NA_real_,")
    r_lines.append("               sd = if (length(v) > 1) sd(v) else NA_real_)")
    r_lines.append("  }))")
    r_lines.append("}")
    r_lines.append(".mm_group_table <- function(x, g, groups, g2 = NULL, drop = NULL) {")
    r_lines.append("  key <- .mm_group_key(g, g2)")
    r_lines.append("  keep <- !is.na(x) & !is.na(key) & key %in% groups")
    r_lines.append("  if (!is.null(drop)) keep <- keep & !drop")
    r_lines.append("  table(group = factor(key[keep], levels = groups), value = x[keep])")
    r_lines.append("}")
    r_lines.append("")

    # Build factor calls, labels, reverse notes, excluded values
    ordinal_lines: list[str] = []
    nominal_lines: list[str] = []
    label_lines: list[str] = []
    reverse_lines: list[str] = []
    excluded_values_map: dict[str, list[str]] = {}
    script_notes: list[str] = []
    # (r_name, level codes) for every factor built from NUMERIC codes — feeds
    # the .mm_scale_codes registry so .mm_num recovers values, not positions
    # (#537). Level order must match the factor() levels= emission exactly.
    scale_code_entries: list[tuple[str, list]] = []

    def _register_scale_codes(r_name: str, values: list) -> None:
        # `None` is admitted (rendered `NA`) for an observed level that carries
        # no code — a labelled nominal's undeclared value (#765). At least one
        # real code must remain, or the registry entry says nothing and
        # `.mm_num` is better off with its positional fallback.
        if any(
            isinstance(v, (int, float)) and not isinstance(v, bool) for v in values
        ) and all(
            v is None or (isinstance(v, (int, float)) and not isinstance(v, bool))
            for v in values
        ):
            scale_code_entries.append((r_name, values))

    def _levels_literal(levels: list) -> str:
        """Render a `levels = c(...)` list: numbers bare, everything else quoted.

        A text level emitted bare is not a subtler version of the same bug — R
        parses it as a symbol and the script dies with `object 'Male' not found`
        (the #581 shape). The quoting therefore follows the VALUE's type, never
        the column's.
        """
        return ", ".join(
            str(v) if isinstance(v, (int, float)) and not isinstance(v, bool)
            else f'"{_escape_r_string(str(v))}"'
            for v in levels
        )

    # #1677 D365 — the numeric-cell factor columns holding answers with NO number: the script
    # names them.
    def _unnumbered_lines(r_name: str, col: DatasetColumn) -> list[str]:
        answers = _observed_unnumbered_answers(db, col)
        if not answers:
            return []
        sentence = _unnumbered_answers_note(
            r_name, answers, answers_read="answer_r_name" in col_meta[col.id])
        return [f"# {_escape_r_string(sentence)}", f'cat("{_escape_r_string(sentence)}\\n")']

    def _text_factor_lines(r_name: str, levels: list[str]) -> list[str]:
        """A column of answers as a factor. A cell that starts like a formula carries
        `csv_safe`'s quote, which its label does not (#2163, #2214)."""
        in_file = [csv_safe(v) for v in levels]
        return [f"data${r_name} <- factor(data${r_name},",
                f"  levels = {_r_string_vector(in_file)}"
                + (")" if in_file == levels else f",\n  labels = {_r_string_vector(levels)})")]

    # #2163: the answers an analysis COUNTS, as a factor in the app's order, a declared answer
    # nobody chose included: as plain text a table of them came out in the alphabet's order.
    answer_lines: list[str] = []
    for m in with_answers:
        if levels := m.get("answer_levels"):
            answer_lines += _text_factor_lines(m["answer_r_name"], levels)

    def _number_note(meta: dict, kept_as: str) -> str:
        """How a variable with no declared labels stands in the data, and where its words are."""
        said = f"; its answers are in {meta['answer_r_name']}" if "answer_r_name" in meta else ""
        return f" — included as {kept_as}{said}"

    for cid, meta in col_meta.items():
        col = meta["col"]
        r_name = meta["r_name"]
        col_type = col.column_type

        # Variable labels (all columns including computed)
        if col.column_text:
            label_lines.append(
                f'attr(data${r_name}, "label") <- "{_escape_r_string(col.column_text)}"'
            )

        # Skip computed columns for factor/recode/reverse/excluded processing
        if col.source == "computed":
            continue

        primary_recode = None
        for rd in col.recode_definitions:
            if rd.is_primary:
                primary_recode = rd
                break

        # Excluded values
        if primary_recode and primary_recode.exclude_values:
            try:
                excl = (
                    json.loads(primary_recode.exclude_values)
                    if isinstance(primary_recode.exclude_values, str)
                    else primary_recode.exclude_values
                )
                if excl:
                    excluded_values_map[r_name] = excl
            except (json.JSONDecodeError, TypeError):
                pass

        # Reverse-scored
        if primary_recode and primary_recode.recode_type.value == "reverse":
            scale_min = scale_max = None
            if primary_recode.mapping:
                try:
                    r_mapping = (
                        json.loads(primary_recode.mapping)
                        if isinstance(primary_recode.mapping, str)
                        else primary_recode.mapping
                    )
                    if r_mapping:
                        # #542b shape (#555a): non-floatable mapping values skip
                        # PER VALUE — one stray string must not degrade the
                        # emitted bounds/formula to the vague fallback.
                        all_numeric = mapping_numeric_values(r_mapping)
                        if all_numeric:
                            scale_min = min(all_numeric)
                            scale_max = max(all_numeric)
                except (json.JSONDecodeError, TypeError, ValueError):
                    pass

            if scale_max is not None:
                # These are comments, not executed R — the CSV already carries the
                # reversed values. They must still be TRUE: a scale need not start
                # at 1 (SPSS .sav imports can be 0-based, #28), so quote the real
                # bounds and the general `(min + max) - v` form that the tool uses
                # (`services/recode.py::reverse_offset`), not a hardcoded `(max+1)`.
                def _fmt(x: float):
                    return int(x) if x == int(x) else x

                lo, sm = _fmt(scale_min), _fmt(scale_max)
                reverse_lines.append(f"# {r_name}: reverse-scored (original scale {lo}-{sm})")
                reverse_lines.append("# CSV contains pre-reversed values")
                reverse_lines.append(
                    f"# To recreate from raw: data${r_name}_R <- ({lo}+{sm}) - data${r_name}_raw"
                )
            else:
                reverse_lines.append(
                    f"# {r_name}: reverse-scored (values in data are already reversed)"
                )
            reverse_lines.append("")

        # Factor calls by type
        if col_type == ColumnType.ORDINAL:
            mapping = _get_factor_mapping(db, col, primary_recode)
            if mapping:
                levels_str = _levels_literal(mapping["levels"])
                labels_str = ", ".join(
                    f'"{_escape_r_string(str(l))}"' for l in mapping["labels"]
                )
                ordinal_lines.append(f"data${r_name} <- factor(data${r_name},")
                ordinal_lines.append(f"  levels = c({levels_str}),")
                ordinal_lines.append(f"  labels = c({labels_str}),")
                ordinal_lines.append("  ordered = TRUE)")
                ordinal_lines += _unnumbered_lines(r_name, col)
                ordinal_lines.append("")
                _register_scale_codes(r_name, mapping["codes"])
            else:
                script_notes.append(
                    f"# {r_name}: ordinal type but no scale labels defined"
                    f"{_number_note(meta, 'numeric')}"
                )

        elif col_type == ColumnType.BINARY:
            mapping = _get_factor_mapping(db, col, primary_recode)
            if mapping:
                levels_str = _levels_literal(mapping["levels"])
                labels_str = ", ".join(
                    f'"{_escape_r_string(str(l))}"' for l in mapping["labels"]
                )
                nominal_lines.append(f"data${r_name} <- factor(data${r_name},")
                nominal_lines.append(f"  levels = c({levels_str}),")
                nominal_lines.append(f"  labels = c({labels_str}))")
                nominal_lines += _unnumbered_lines(r_name, col)
                nominal_lines.append("")
                _register_scale_codes(r_name, mapping["codes"])
            else:
                script_notes.append(
                    f"# {r_name}: binary type but no labels defined"
                    f"{_number_note(meta, '0/1 numeric')}"
                )

        elif col_type == ColumnType.NOMINAL:
            mapping = _get_factor_mapping(db, col, primary_recode)
            if mapping:
                levels_str = _levels_literal(mapping["levels"])
                labels_str = ", ".join(
                    f'"{_escape_r_string(str(l))}"' for l in mapping["labels"]
                )
                nominal_lines.append(f"data${r_name} <- factor(data${r_name},")
                nominal_lines.append(f"  levels = c({levels_str}),")
                nominal_lines.append(f"  labels = c({labels_str}))")
                nominal_lines.append("")
                _register_scale_codes(r_name, mapping["codes"])
            else:
                # Try distinct observed values
                observed = _get_observed_values(db, col)
                if observed:
                    nominal_lines += [*_text_factor_lines(r_name, observed), ""]
                else:
                    script_notes.append(
                        f"# {r_name}: nominal type but no levels defined"
                        " — included as character"
                    )

        elif col_type == ColumnType.DEMOGRAPHIC:
            observed = _get_observed_values(db, col)
            if observed:
                nominal_lines += [*_text_factor_lines(r_name, observed), ""]

        # numeric / percentage: no factor calls needed

    # Write R script sections
    if ordinal_lines:
        toc_sections.append("Ordinal items (ordered factors)")
        r_lines.append("# ---- Ordinal items (ordered factors) ----")
        r_lines.extend(ordinal_lines)

    if nominal_lines:
        toc_sections.append("Nominal / demographic / binary items (unordered factors)")
        r_lines.append("# ---- Nominal / demographic / binary items (unordered factors) ----")
        r_lines.extend(nominal_lines)

    if answer_lines:
        toc_sections.append("Answers of the variables a saved analysis counts")
        r_lines.append("# ---- Answers of the variables a saved analysis counts ----")
        r_lines.append("# In Mixed Measures' order: the declared answers, then the others.")
        r_lines.extend(answer_lines)
        r_lines.append("")

    if scale_code_entries:
        r_lines.append("# Level VALUES per factor column — lets .mm_num recover the real")
        r_lines.append("# scale codes instead of 1..K level positions (#537).")
        r_lines.append(".mm_scale_codes <- list(")
        for idx, (entry_name, entry_values) in enumerate(scale_code_entries):
            comma = "," if idx < len(scale_code_entries) - 1 else ""
            vals_str = ", ".join("NA" if v is None else str(v) for v in entry_values)
            r_lines.append(f"  `{entry_name}` = c({vals_str}){comma}")
        r_lines.append(")")
        r_lines.append("")

    if label_lines:
        toc_sections.append("Variable labels")
        r_lines.append("# ---- Variable labels ----")
        r_lines.extend(label_lines)
        r_lines.append("")

    if reverse_lines:
        toc_sections.append("Reverse-scored items")
        r_lines.append("# ---- Reverse-scored items ----")
        r_lines.extend(reverse_lines)
        r_lines.append("")

    # Computed columns — DOCUMENTED, NEVER RE-RUN (#1322).
    #
    # 🔴 The CSV carries each computed variable's STORED values — the ones every
    # analysis in the app reads — and every statistic below reads them from the CSV.
    # Re-running the formula here cannot reproduce them, and is not a translation
    # problem: the app decides each CELL's type on its own (missing → NULL, else
    # `value_numeric`, else a demographic cell parsed as a number, else text —
    # `services/computed_columns.py::_eval`), while an R column holds ONE type, and
    # by this point the frame's categorical columns are factors. Measured on the
    # review's fixture, an executed formula disagreed with the app on most
    # constructs (ordinal and 0-based arithmetic, nominal codes, all-missing SUM,
    # ÷0, the other dataset's rows of a multi-dataset frame), HALTED the script on
    # two (factors with different level sets; a backslash in a string literal), and
    # every assignment dropped the variable label set above it. So the formula is a
    # COMMENT, exactly as the reverse-scored section above documents its reflection.
    # ⚠️ Through `_escape_r_string`: its newline escape and its carriage-return strip
    # are what keep a formula's string literal from ending the comment and running
    # its tail as R (`source()` reads a lone CR as a line end too — measured).
    computed_col_lines: list[str] = []
    computed_col_notes: list[str] = []
    computed_cols = [
        (cid, meta) for cid, meta in col_meta.items()
        if meta["col"].source == "computed" and meta["col"].expression
    ]
    if computed_cols:
        # Topological sort by depends_on_column_ids (Kahn's algorithm) — the
        # comments read in dependency order, so a chained formula follows the
        # variable it reads.
        dep_graph: dict[int, set[int]] = {}
        for cc_id, cc_meta in computed_cols:
            cc_col = cc_meta["col"]
            deps: set[int] = set()
            if cc_col.depends_on_column_ids:
                try:
                    dep_ids = json.loads(cc_col.depends_on_column_ids)
                    deps = {d for d in dep_ids if d in col_meta}
                except (json.JSONDecodeError, TypeError):
                    pass
            dep_graph[cc_id] = deps

        computed_ids_set = {cid for cid, _ in computed_cols}
        in_degree = {cid: 0 for cid in computed_ids_set}
        for cc_id, deps in dep_graph.items():
            for d in deps:
                if d in computed_ids_set:
                    in_degree[cc_id] += 1

        sorted_ids: list[int] = []
        queue = [cid for cid, deg in in_degree.items() if deg == 0]
        while queue:
            node = queue.pop(0)
            sorted_ids.append(node)
            for cc_id, deps in dep_graph.items():
                if node in deps:
                    in_degree[cc_id] -= 1
                    if in_degree[cc_id] == 0:
                        queue.append(cc_id)

        # Any remaining nodes have cycles — append with warning
        for cid in computed_ids_set - set(sorted_ids):
            sorted_ids.append(cid)
            computed_col_notes.append(
                f"# {col_meta[cid]['r_name']}: circular dependency detected"
            )

        for cc_id in sorted_ids:
            cc_meta = col_meta[cc_id]
            computed_col_lines.append(
                f"# {cc_meta['r_name']}: {_escape_r_string(cc_meta['col'].expression)}"
            )

        # #1229's question for a computed variable: the CSV serves the STORED values
        # (nothing is recomputed for an export), so a variable whose inputs changed
        # after it was computed can disagree with the columns beside it in this file.
        # `DatasetColumn.stale` is the column's own flag (`mark_metrics_stale`); the
        # export read it nowhere until #1322.
        out_of_date_cc = sorted(
            _escape_r_string(meta["r_name"])
            for _cid, meta in computed_cols if meta["col"].stale
        )
        if out_of_date_cc:
            computed_col_notes.append(
                "# The following computed variable(s) are out of date: a variable they "
                "are computed from changed after they were computed, so their values in "
                "this file may not agree with it: " + ", ".join(out_of_date_cc)
            )
            computed_col_notes.append(
                "# Recompute them in Mixed Measures (Data view: the column's menu >"
                " Recompute) and export again."
            )

    if computed_col_lines:
        toc_sections.append("Computed columns")
        r_lines.append("# ---- Computed columns ----")
        r_lines.append("# The CSV carries each computed variable's values exactly as Mixed")
        r_lines.append("# Measures computed them, and every analysis below reads those values.")
        r_lines.append("# The formulas are listed for documentation only and are NOT re-run here:")
        r_lines.append("# the app reads each cell by its own type (a coded answer as its number,")
        r_lines.append("# a blank as missing), and an R column has only one type, so running")
        r_lines.append("# them in R would change the values.")
        r_lines.extend(computed_col_lines)
        r_lines.append("")

    # Add computed-column notes (cycles, out-of-date variables) to script_notes
    script_notes.extend(computed_col_notes)

    # #1371 — the two name maps every later line reads, built ONCE here.
    # `score_col_by_domain`: a group's score column in the CSV (absent when the
    # group has no scale score, so there IS no such column). `domain_key_by_id`:
    # its entry in the `domains` list, for EVERY group with members — the list
    # used to hold only the scored ones, so `domains$x` for an unscored group was
    # NULL, or `object 'domains' not found` when none was scored, or — R's `$`
    # partial-matches a list — ANOTHER group's columns (`domains$well` read
    # `wellbeing`'s). Keys are unique, so two groups sharing a slug no longer
    # make two entries of one name.
    score_col_by_domain: dict[int, str] = {
        d["domain_id"]: d["r_name"] for d in domain_score_cols if "domain_id" in d
    }
    domain_key_by_id: dict[int, str] = {}
    _domain_keys: set[str] = set()
    for _did in sorted(all_domain_name_map):
        if all_domain_members_map.get(_did):
            domain_key_by_id[_did] = _unique_r_name(
                _make_r_identifier(all_domain_name_map[_did]), _domain_keys
            )
            words.know_group(f"domains${domain_key_by_id[_did]}", all_domain_members_map[_did])

    # Domain groupings
    if domain_key_by_id:
        toc_sections.append("Domain groupings")
        r_lines.append("# ---- Domain groupings ----")
        if domain_score_cols:
            # #1313 — the `<group>_score` columns' scoring rule, stated nowhere else in the
            # file. The script reads the stored scores and computes none, so this is the
            # reader's only account of why a record's score is NA.
            r_lines.append(
                "# Scale scores: a record is scored when it answered at least half of the"
                " items its own dataset carries; otherwise NA."
            )
        else:
            r_lines.append(
                "# Domain scores not included: metrics have not been computed"
                " for this project"
            )
        r_lines.append("domains <- list(")
        domain_entries = []
        for _did, _key in domain_key_by_id.items():
            members_str = ", ".join(f'"{n}"' for n in all_domain_members_map[_did])
            domain_entries.append(f"  {_key} = c({members_str})")
        r_lines.append(",\n".join(domain_entries))
        r_lines.append(")")
        r_lines.append("")
    elif not domain_score_cols:
        toc_sections.append("Domain groupings")
        r_lines.append("# ---- Domain groupings ----")
        r_lines.append(
            "# Domain scores not included: metrics have not been computed"
            " for this project"
        )
        r_lines.append("")

    # #958 §6 — the columns that ARE emitted and hold nothing. `has_scores` is set at the
    # pivot, where the rows were actually looked for; a metric's `stale` flag is a claim
    # about freshness and would answer a different question. `.get(..., True)` keeps a
    # caller that builds `domain_score_cols` without the key silent rather than wrong.
    unscored = [d for d in domain_score_cols if not d.get("has_scores", True)]
    if unscored:
        script_notes.append(
            "# The following variable-group score column(s) are entirely NA because their "
            "per-record scores have not been computed on this copy of the project: "
            + ", ".join(sorted(_escape_r_string(d["r_name"]) for d in unscored))
        )
        script_notes.append(
            "# Recompute them in Mixed Measures (Analysis > Compute All) and export again."
        )

    # #1229 — the OTHER question: a column that HAS scores, computed before something they
    # are computed from changed. The export serves the stored scores (DEC-C: nothing is
    # recomputed for an export), so the CSV can carry a score that disagrees with the item
    # columns beside it. `stale` is the metric's own flag, set at Step 4; a column with no
    # scores at all is the note above and is not repeated here.
    out_of_date = [
        d for d in domain_score_cols if d.get("stale") and d.get("has_scores", True)
    ]
    if out_of_date:
        script_notes.append(
            "# The following variable-group score column(s) are out of date: something they "
            "are computed from changed after they were computed, so they may not agree with "
            "the item columns in this file: "
            + ", ".join(sorted(_escape_r_string(d["r_name"]) for d in out_of_date))
        )
        script_notes.append(
            "# Recompute them in Mixed Measures (Analysis) and export again."
        )

    # Equivalence groups
    if equiv_groups:
        toc_sections.append("Equivalence groups")
        r_lines.append("# ---- Equivalence groups ----")
        r_lines.append("equivalence_groups <- list(")
        eq_entries = []
        for eg in equiv_groups:
            eq_slug = _make_r_identifier(eg["label"])
            members_str = ", ".join(f'"{n}"' for n in eg["r_names"])
            eq_entries.append(f"  {eq_slug} = c({members_str})")
        r_lines.append(",\n".join(eq_entries))
        r_lines.append(")")
        r_lines.append("")

    # Excluded values
    if excluded_values_map:
        toc_sections.append("Excluded values")
        r_lines.append("# ---- Excluded values ----")
        r_lines.append("excluded_values <- list(")
        excl_entries = []
        for col_name, vals in excluded_values_map.items():
            vals_str = ", ".join(f'"{_escape_r_string(v)}"' for v in vals)
            excl_entries.append(f"  {col_name} = c({vals_str})")
        r_lines.append(",\n".join(excl_entries))
        r_lines.append(")")
        r_lines.append("")

    # ── Analysis sections (from materials, metrics, and tests) ────────────

    # Helper: resolve column IDs to R-names
    def _resolve_ids_to_r(id_list: list | None) -> tuple[list[str], list[int]]:
        resolved, skipped = [], []
        for cid in (id_list or []):
            if cid in col_meta:
                resolved.append(col_meta[cid]["r_name"])
            else:
                skipped.append(cid)
        return resolved, skipped

    # Helper: resolve a single column ID
    def _col_r(cid: int | None) -> str | None:
        if cid is None:
            return None
        meta = col_meta.get(cid)
        return meta["r_name"] if meta else None

    col_id_by_r_name = {m["r_name"]: cid for cid, m in col_meta.items()}

    def _by_person(cid: int | None) -> bool:
        return bool(cid in col_meta and col_meta[cid].get("person_r_name"))

    def _group_r(cid: int | None) -> str | None:
        """The data column holding the app's group NAMES for a saved chart, metric or test: each
        record's participant's answer, the answers themselves, or the variable as it is."""
        meta = col_meta.get(cid) if cid is not None else None
        return meta and (meta.get("person_r_name") or meta.get("answer_r_name") or meta["r_name"])

    def _not_carried(cfg: dict) -> bool:
        """A saved chart grouped by a variable this export does not hold: a code or a rating score
        withheld while blind, or one since deleted. Everyone's number must not stand under the
        grouped chart's name (D3's rule, as for a saved metric)."""
        return cfg.get("grouping_mode") != "dataset" and any(
            cfg.get(key) is not None and cfg.get(key) not in col_meta
            for key in _GROUPING_KEYS["descriptives"])

    def _left_out_lines(metric, in_app: _AppGroups) -> list[str]:
        """Who the app leaves out of this grouped metric, in its own sentence."""
        left_out = in_app.left_out
        columns = [col_meta[c]["col"] for c in (
            metric.grouping_column_id, metric.grouping_column_id_2) if c in col_meta]
        names = [c.column_name or c.column_text or "" for c in columns]
        note = left_out_note(left_out and {**left_out, "variables": names})
        return [f"# {_escape_r_string(note)}"] if note else []

    def _like_the_chart(cfg: dict, mt: str, source_type: str, source_id: int,
                        part: DecomposeResult | None = None) -> MetricDefinition:
        """The metric a saved chart computes, never saved: what the app makes of its groups is
        asked of it (`_groups_in_the_app`). ``part``: the one part of a split group."""
        return MetricDefinition(
            project_id=project.id, metric_type=mt,
            config=json.dumps({
                "mode": (cfg.get("proportion_config") or {}).get("mode", "numeric"),
                **({"decompose_column_ids": sorted(part.column_ids)} if part is not None else {})}),
            input_source_type=source_type, input_source_id=source_id,
            grouping_column_id=cfg.get("grouping_column_id"),
            grouping_column_id_2=cfg.get("grouping_column_id_2"),
            exclude_values=json.dumps(cfg.get("exclude_values") or []),
        )

    def _grouped_args(grp_id: int, grp2_id: int | None, groups: list[str], text_src: str,
                      excl_r: str | None) -> str:
        """What `.mm_group_summary` and `.mm_group_table` take after the values: each record's
        group, the app's groups in its order, the second grouping, and the answers left out —
        judged by the answer's TEXT (a factor's label), as the app does."""
        args = f"data${_group_r(grp_id)}, {_r_string_vector(groups)}"
        if grp2_id is not None:
            args += f", g2 = data${_group_r(grp2_id)}"
        if excl_r:
            args += f", drop = .mm_is_excluded({text_src}, {excl_r})"
        return args

    def _grouping_names(cfg: dict) -> str:
        """What a saved chart is grouped by, in words: its variables' names, or the dataset."""
        if cfg.get("grouping_mode") == "dataset":
            return "dataset"
        columns = [col_meta[c]["col"] for c in (cfg.get("grouping_column_id"),
                                                cfg.get("grouping_column_id_2")) if c in col_meta]
        return " and ".join(c.column_name or c.column_text or "" for c in columns)

    def _not_drawn_r(cfg: dict) -> str:
        """#2031: a grouped chart the script has no grouped form for is not drawn, and says so,
        rather than draw everyone under the grouped chart's name (#1178's rule)."""
        return (f"# Not drawn: this chart is grouped in Mixed Measures (by"
                f" {_escape_r_string(_grouping_names(cfg))}), and the script has no grouped"
                " version of it.")

    def _drawn_groups(cfg: dict, mt: str, col_ids: list[int]) -> tuple[list[str], list[str]]:
        """The groups a grouped chart draws: the app's own over every variable it draws, in the
        app's order (`visibleGroupValues`), less those hidden on the chart; and the comment lines
        to write above it. No groups always comes with a line saying why."""
        found: set[str] = set()
        for cid in col_ids:
            in_app = _groups_in_the_app(db, _like_the_chart(cfg, mt, "dataset_column", cid))
            if in_app.refused:
                return [], [f"# Skipped: {_COUNTED_TWICE_R}"]
            found.update(in_app.values)
        hidden_cfg = cfg.get("hidden_group_values")
        hidden = {v for v in hidden_cfg if isinstance(v, str)} if isinstance(hidden_cfg, list) else set()
        ordered = order_value_labels(found)
        groups = [g for g in ordered if g not in hidden]
        notes = []
        if len(groups) < len(ordered):
            notes.append("# Hidden on this chart in Mixed Measures, so not drawn: " + _escape_r_string(
                "; ".join(g for g in ordered if g in hidden)))
        if not groups:
            notes.append("# Not drawn: no group holds a value, as in Mixed Measures.")
        return groups, notes

    # Row 62 (3c): a participant-table variable's answers sit on the participants' own rows of
    # the data file, so each record takes its participant's first. Once, for every saved chart,
    # metric and test below that is grouped by one.
    people_metas = [m for m in col_meta.values() if m.get("person_r_name")]
    if people_metas:
        toc_sections.append("Groups by participant")
        r_lines.append("# ---- Groups by participant ----")
        r_lines.append("# A variable of the participant table groups a survey's records by their participants.")
        for m in people_metas:
            r_lines.append(
                f"data${m['person_r_name']} <- .mm_of_person("
                f"data${m.get('answer_r_name', m['r_name'])}, data$participant_id)")
        r_lines.append("")

    # #2043: is this a variable a figure of NUMBERS leaves out, as the app does (#2018's
    # question)? Asked only of the variables an analysis reads, once each.
    _no_numbers_memo: dict[str, bool] = {}

    def _has_no_numbers(r: str) -> bool:
        if r not in _no_numbers_memo:
            cid = col_id_by_r_name.get(r)
            _no_numbers_memo[r] = cid is not None and bool(
                _without_numbers(db, [col_meta[cid]["col"]]))
        return _no_numbers_memo[r]

    def _split(cfg: dict, mt: str) -> bool:
        """🔴 #2047, #2171: does this chart show a variable group part by part? As the app reads
        the saved flag (`if (config.decompose)`); it never splits a scale score."""
        return bool(cfg.get("decompose")) and mt != "domain_aggregate"

    def _parts_of(did: int) -> list[tuple[DecomposeResult, str | None, list[str]]]:
        """A split group's parts, the app's own (`decompose_domain_sources`: one per equivalence
        group, else per variable): each with its reference in R and its variables' R names. No
        reference where the script does not carry them all, since the rest are not the app's part."""
        parts = []
        for part in decompose_domain_sources(db, did):
            if not all(cid in col_meta for cid in part.column_ids):
                parts.append((part, None, []))
                continue
            members = [col_meta[cid]["r_name"] for cid in part.column_ids]
            ref = _r_string_vector(members)
            words.know_group(ref, members)
            parts.append((part, ref, members))
        return parts

    def _scale_score_lines(did: int, r_name: str, excl_r: str | None) -> list[str]:
        """A group's scale score, the app's: each item less the answers left out, and no item that
        has no numbers (`compute_domain_aggregate`; the charts' rule, #2048 d, #2171)."""
        members = all_domain_members_map[did]
        items = [m for m in members if not _has_no_numbers(m)]
        by_dataset = all_domain_members_by_dataset_map.get(did)
        if items == list(members) and not excl_r:
            return _emit_domain_aggregate_r_lines(by_dataset, r_name)
        if not items:
            return ["# Not computed: no item of this group has numbers."]
        left_out = [m for m in members if m not in items]
        note = [f"# Left out, as in Mixed Measures: a category with no numbers has no item mean"
                f" ({_escape_r_string(', '.join(left_out))})."] if left_out else []
        return note + _emit_domain_aggregate_r_lines(
            by_dataset, r_name, {m: _values_kept_r(m, excl_r, words, numbers=True) for m in items})

    def _no_number_line(label: str) -> str:
        return (f"# Not computed: {_escape_r_string(label)} — in Mixed Measures a category with"
                " no numbers has no mean or numeric threshold.")

    def _left_out_key(values) -> tuple[str, ...]:
        """What an analysis leaves out, as the app compares it: part of WHICH analysis it is
        (#1663)."""
        return tuple(sorted({str(v).strip().lower() for v in values or [] if v is not None}))

    # Metric computation section
    metric_lines: list[str] = []
    emitted_analyses: set[tuple] = set()  # for deduplication
    metric_objects: set[str] = set()      # the names a saved metric's own table takes

    # Process materials with source_tab="descriptives"
    for pe in quant_materials:
        if pe.source_tab != "descriptives":
            continue
        try:
            pe_cfg = json.loads(pe.config) if isinstance(pe.config, str) else pe.config
            if not isinstance(pe_cfg, dict):
                continue
        except (json.JSONDecodeError, TypeError):
            continue

        mt = pe_cfg.get("metric_type")
        if not mt:
            continue

        col_ids = pe_cfg.get("column_ids") or []
        dom_ids = pe_cfg.get("domain_ids") or []
        grp_id = pe_cfg.get("grouping_column_id")
        grp2_id = pe_cfg.get("grouping_column_id_2")
        grp_mode = pe_cfg.get("grouping_mode")
        pe_name = pe.custom_name or pe.auto_name

        # Resolve grouping
        grp_r = _group_r(grp_id)
        grp2_r = _group_r(grp2_id)
        by_person = grp_mode != "dataset" and (_by_person(grp_id) or _by_person(grp2_id))
        # A record with no answer is in no group, where one answers for a person.
        in_a_group = (
            "filter(" + ", ".join(f"!is.na({g})" for g in (grp_r, grp2_r) if g) + ") %>% "
            if by_person else "")
        has_grouping = bool(grp_r or grp_mode == "dataset")

        # Resolve target columns/domains
        target_r_names, skipped_ids = _resolve_ids_to_r(col_ids)
        # Track which target_r_names came from a domain ref so the
        # domain_aggregate emitter (#293) can look up the domain's
        # per-dataset member breakdown.
        r_name_to_domain_id: dict[str, int] = {}
        members_of: dict[str, list[str]] = {}
        part_of: dict[str, DecomposeResult] = {}   # a split group's parts, by their reference
        object_name: dict[str, str] = {}           # what a proportion of one is kept in
        parts_not_carried: list[str] = []
        for did in dom_ids:
            if did not in domain_key_by_id:
                skipped_ids.append(did)
                continue
            key = domain_key_by_id[did]
            if not _split(pe_cfg, mt):
                r_name = f"domains${key}"
                target_r_names.append(r_name)
                r_name_to_domain_id[r_name] = did
                members_of[r_name] = all_domain_members_map[did]
                object_name[r_name] = _make_r_identifier(key)
                continue
            for i, (part, ref, members) in enumerate(_parts_of(did), start=1):
                if ref is None:
                    parts_not_carried.append(part.label)
                    continue
                target_r_names.append(ref)
                r_name_to_domain_id[ref] = did
                members_of[ref] = members
                part_of[ref] = part
                object_name[ref] = f"{_make_r_identifier(key)}_part{i}"

        if not target_r_names and not dom_ids:
            continue
        if _not_carried(pe_cfg):
            metric_lines.extend([f"# {_escape_r_string(pe_name)}", _NOT_CARRIED_R, ""])
            continue

        # #1326 STAT-07 (D57): the answers this analysis left out, by the app's
        # rule (`.mm_drop_excluded`). `None` when it excluded nothing, so an
        # analysis without exclusions emits exactly what it always did.
        excl_r = _exclusion_vector_r(pe_cfg.get("exclude_values"))

        try:
            metric_lines.append(f"# {_escape_r_string(pe_name)}")
            if skipped_ids:
                metric_lines.append(
                    f"# Note: skipped deleted references: {_escape_r_string(str(skipped_ids))}"
                )
            for label in parts_not_carried:
                metric_lines.append(
                    f"# Not computed: {_escape_r_string(label)} — the script does not carry every"
                    " variable of this part.")
            # #1663: two analyses that leave out different answers, or ask for another share, are two.
            prop_cfg = pe_cfg.get("proportion_config") or {}
            asked = (_left_out_key(pe_cfg.get("exclude_values")),
                     json.dumps(prop_cfg, sort_keys=True) if mt == "proportion" else None)

            for r_name in target_r_names:
                is_domain_ref = _is_domain_ref(r_name)
                # Dedup key
                dedup_key = (mt, r_name, _col_r(grp_id), _col_r(grp2_id), grp_mode, *asked)
                if dedup_key in emitted_analyses:
                    continue
                emitted_analyses.add(dedup_key)

                part = part_of.get(r_name)
                if part is not None:
                    metric_lines.append(f"# {_escape_r_string(part.label)}:")
                # 🔴 #2171: the charts' three questions (#2047, #2048, #2049), asked here too: one
                # file gave two answers for one saved chart.
                needs_numbers = mt == "mean" or (
                    mt == "proportion" and prop_cfg.get("mode", "numeric") == "numeric")
                if needs_numbers and any(_has_no_numbers(m) for m in members_of.get(r_name, [r_name])):
                    metric_lines.extend([_no_number_line(
                        part.label if part is not None
                        else all_domain_name_map[r_name_to_domain_id[r_name]] if is_domain_ref
                        else r_name), ""])
                    continue

                if by_person and mt in ("frequency_distribution", "mean", "proportion"):
                    # What the app makes of it, asked as the metric this chart computes.
                    like_it = _like_the_chart(
                        pe_cfg, mt,
                        "dataset_domain" if is_domain_ref else "dataset_column",
                        r_name_to_domain_id[r_name] if is_domain_ref else col_id_by_r_name[r_name],
                        part)
                    in_app = _groups_in_the_app(db, like_it)
                    if in_app.refused:
                        metric_lines.extend([f"# Skipped: {_COUNTED_TWICE_R}", ""])
                        continue
                    metric_lines.extend(_left_out_lines(like_it, in_app))
                if has_grouping and (mt == "proportion" or (
                        mt == "frequency_distribution" and is_domain_ref)):
                    # The grouped shapes below are a mean's and one variable's frequencies: an
                    # ungrouped number must not pass for the grouped one the researcher saw.
                    metric_lines.append(
                        "# NOTE: this metric is grouped in Mixed Measures; the pooled (ungrouped)"
                        f" {'proportion is' if mt == 'proportion' else 'frequencies are'} emitted here."
                    )

                if excl_r and mt in ("frequency_distribution", "mean", "proportion", "domain_aggregate"):
                    metric_lines.append(
                        f"# Leaves out the answers this analysis excluded: {excl_r}"
                    )
                words_r = words.of(r_name)  # #2163: what is counted, looked for and left out
                # dplyr's filter for the grouped shapes; empty without exclusions.
                excl_filter = (
                    f"filter(!.mm_is_excluded({words_r}, {excl_r})) %>% " if excl_r else ""
                )

                if mt == "frequency_distribution":
                    if has_grouping and not is_domain_ref:
                        needs_dplyr = True
                        if grp_mode == "dataset":
                            metric_lines.append(
                                f"data %>% {excl_filter}group_by(dataset) %>% count({words_r})"
                            )
                        elif grp2_r:
                            metric_lines.append(
                                f"data %>% {excl_filter}{in_a_group}group_by({grp_r}, {grp2_r})"
                                f" %>% count({words_r})"
                            )
                        else:
                            metric_lines.append(
                                f"data %>% {excl_filter}{in_a_group}group_by({grp_r}) %>% count({words_r})"
                            )
                    else:
                        # queue #42: `.mm_freq` carries count, pct AND the
                        # per-category Wilson interval, so the script reproduces
                        # what the app displays. `table`/`prop.table` stayed as
                        # the raw view — dropping them would remove the shape R
                        # users expect for a quick eyeball.
                        freq_src = _text_vector_r(r_name, words)
                        if excl_r:
                            freq_src = f".mm_drop_excluded({freq_src}, {excl_r})"
                        metric_lines.append(f"table({freq_src})")
                        metric_lines.append(f"prop.table(table({freq_src}))")
                        if is_domain_ref:
                            # #1330 (D55): a variable group pools several answers
                            # per record; the app's per-category interval counts
                            # each record once, and so does this one.
                            metric_lines.append(
                                "# Per-category 95% CI counting each record once"
                                " (a Wilson interval on an effective n):"
                            )
                            metric_lines.append(
                                f".mm_record_freq(data[, {words_r}, drop = FALSE]"
                                + (f", {excl_r})" if excl_r else ")")
                            )
                        else:
                            metric_lines.append(f".mm_freq({freq_src})")

                elif mt == "mean":
                    if has_grouping and not is_domain_ref:
                        needs_dplyr = True
                        grp_expr = "dataset" if grp_mode == "dataset" else grp_r
                        if grp2_r and grp_mode != "dataset":
                            grp_expr = f"{grp_r}, {grp2_r}"
                        metric_lines.append(f"data %>%")
                        metric_lines.append(f"  filter(!is.na({r_name})) %>%")
                        if excl_r:
                            metric_lines.append(f"  filter(!.mm_is_excluded({words_r}, {excl_r})) %>%")
                        metric_lines.append(f"  {in_a_group}group_by({grp_expr}) %>%")
                        metric_lines.append(f"  summarise(")
                        metric_lines.append(f'    mean = mean(.mm_num({r_name}, "{r_name}"), na.rm = TRUE),')
                        metric_lines.append(f'    sd = sd(.mm_num({r_name}, "{r_name}"), na.rm = TRUE),')
                        metric_lines.append(f"    n = sum(!is.na({r_name})),")
                        metric_lines.append(
                            f"    ci_lower = mean - qt(0.975, n-1) * sd / sqrt(n),"
                        )
                        metric_lines.append(
                            f"    ci_upper = mean + qt(0.975, n-1) * sd / sqrt(n)"
                        )
                        metric_lines.append(f"  )")
                    else:
                        if has_grouping and is_domain_ref:
                            # The grouped shape below is column-only; say so
                            # rather than letting an ungrouped number pass for
                            # the grouped one the researcher saw.
                            metric_lines.append(
                                "# NOTE: this metric is grouped in Mixed Measures;"
                                " the pooled (ungrouped) mean is emitted here."
                            )
                        mean_src = _values_kept_r(r_name, excl_r, words, numbers=True)
                        metric_lines.append(f"mean({mean_src}, na.rm = TRUE)")
                        metric_lines.append(f"sd({mean_src}, na.rm = TRUE)")

                elif mt == "proportion":
                    p_mode = prop_cfg.get("mode", "numeric")
                    # #821b: a domain input pools its member columns; either way
                    # this is the vector the threshold is applied to. The
                    # `{r_name}_valid` object name is derived from the r_name, so
                    # a domain ref would otherwise emit `domains$X_valid <- …`,
                    # which assigns into the list rather than a fresh variable.
                    prop_src = _values_kept_r(r_name, excl_r, words, numbers=p_mode == "numeric")
                    valid_obj = f"{object_name.get(r_name, r_name)}_valid"
                    if p_mode == "numeric":
                        # 🔴 #1468: both were interpolated raw into live code.
                        # One the app could not compute either is not emitted —
                        # a default would print a number the app never showed.
                        r_op = _R_PROPORTION_OPERATORS.get(prop_cfg.get("operator", ">="))
                        thresh = _r_number(prop_cfg.get("threshold_numeric", 0))
                        if r_op is None or thresh is None:
                            metric_lines.append(
                                "# Skipped: this proportion's operator or threshold"
                                " is not one the app can compute."
                            )
                            metric_lines.append("")
                            continue
                    else:
                        vals = prop_cfg.get("threshold_values", [])
                        vals_str = ", ".join(f'"{_escape_r_string(v)}"' for v in vals)
                    if is_domain_ref:
                        # #1330 (D55): a variable group pools several answers per
                        # record, so the interval the app shows counts each
                        # record once (`.mm_record_prop`) — the pooled
                        # `prop.test` treated every answer as a different person.
                        # Over the items frame, whose rows are the records.
                        metric_lines.append(
                            f"{valid_obj}_items <- data[, {r_name}, drop = FALSE]"
                        )
                        metric_lines.append(
                            f"{valid_obj}_txt <- as.matrix(as.data.frame("
                            f"lapply({_items_text_r(r_name, f'{valid_obj}_items', words)}, as.character),"
                            " stringsAsFactors = FALSE))"
                        )
                        if p_mode == "numeric":
                            metric_lines.append(
                                f"{valid_obj}_num <- as.matrix(.mm_num({valid_obj}_items))"
                            )
                            metric_lines.append(f"{valid_obj}_ok <- !is.na({valid_obj}_num)")
                            pool_hit = f"{valid_obj}_num {r_op} {thresh}"
                        else:
                            # The app's rule: the answer trimmed and lower-cased.
                            metric_lines.append(f"{valid_obj}_ok <- !is.na({valid_obj}_txt)")
                            pool_hit = (
                                f"matrix(tolower(trimws({valid_obj}_txt)) %in% "
                                f"tolower(c({vals_str})), nrow = nrow({valid_obj}_txt))"
                            )
                        if excl_r:
                            metric_lines.append(
                                f"{valid_obj}_ok <- {valid_obj}_ok & !matrix("
                                f".mm_is_excluded({valid_obj}_txt, {excl_r}),"
                                f" nrow = nrow({valid_obj}_txt))"
                            )
                        metric_lines.append(
                            "# 95% CI counting each record once"
                            " (a Wilson interval on an effective n):"
                        )
                        metric_lines.append(f".mm_record_prop({pool_hit}, {valid_obj}_ok)")
                        metric_lines.append("")
                        continue
                    metric_lines.append(
                        f"{valid_obj} <- {prop_src}"
                    )
                    metric_lines.append(
                        f"{valid_obj} <- {valid_obj}[!is.na({valid_obj})]"
                    )
                    if p_mode == "numeric":
                        metric_lines.append(
                            f"count_meeting <- sum({valid_obj} {r_op} {thresh})"
                        )
                    else:
                        # #2048 (b): the app's rule, the answer trimmed and lower-cased
                        # (`compute_proportion`), as the variable-group arm above writes it.
                        metric_lines.append(
                            f"count_meeting <- sum(tolower(trimws({valid_obj})) %in%"
                            f" tolower(c({vals_str})))"
                        )
                    # #2170: `prop.test` over nobody stops the script.
                    metric_lines.append(
                        f'if (.mm_answered(length({valid_obj}), "{_escape_r_string(r_name)}", "Not computed:"))'
                    )
                    metric_lines.append(
                        f"  prop.test(count_meeting, length({valid_obj}), correct = FALSE)"
                    )

                elif mt == "domain_aggregate" and is_domain_ref:
                    # #293: emit a per-dataset breakdown + clarifying comment
                    # for cross-dataset domains.
                    metric_lines.extend(
                        _scale_score_lines(r_name_to_domain_id[r_name], r_name, excl_r))

                metric_lines.append("")
        except Exception as exc:
            metric_lines.append(
                f"# Error generating R code: {_escape_r_string(str(exc))}"
            )
            metric_lines.append("")

    # Supplement with human-origin MetricDefinitions not already covered
    for hm in human_metrics:
        try:
            hm_cfg = json.loads(hm.config) if isinstance(hm.config, str) else hm.config
            if not isinstance(hm_cfg, dict):
                hm_cfg = {}
        except (json.JSONDecodeError, TypeError):
            hm_cfg = {}

        # Resolve input source to R-name
        if hm.input_source_type == "dataset_column":
            hm_r = _col_r(hm.input_source_id)
            if not hm_r:
                continue
        elif hm.input_source_type == "dataset_domain":
            if hm.input_source_id not in domain_key_by_id:
                continue
            hm_r = f"domains${domain_key_by_id[hm.input_source_id]}"
        else:
            continue

        hm_grp_r = _col_r(hm.grouping_column_id)
        hm_grp2_r = _col_r(hm.grouping_column_id_2)
        by_person = any(_by_person(c) for c in (hm.grouping_column_id, hm.grouping_column_id_2))
        dedup_key = (hm.metric_type, hm_r, hm_grp_r, hm_grp2_r, hm.grouping_mode,
                     _left_out_key(_parse_exclude_values(hm)), None)
        # A proportion has no lines in this loop (#1662), so any chart of it covers it.
        if dedup_key in emitted_analyses or (hm.metric_type == "proportion" and any(
                key[:5] == dedup_key[:5] for key in emitted_analyses)):
            continue
        emitted_analyses.add(dedup_key)

        hm_label = human_metric_labels.get(
            (hm.input_source_type, hm.input_source_id), hm.name
        )
        metric_lines.append(f"# Metric: {_escape_r_string(hm_label)}")
        # D57: the metric's own exclusions, by the same rule as the materials'.
        hm_excl_r = _exclusion_vector_r(sorted(_parse_exclude_values(hm)))
        if hm_excl_r and hm.metric_type in ("mean", "frequency_distribution", "domain_aggregate"):
            metric_lines.append(f"# Leaves out the answers this metric excluded: {hm_excl_r}")
        if hm.metric_type == "mean" and any(_has_no_numbers(m) for m in (
                [hm_r] if hm.input_source_type == "dataset_column"
                else all_domain_members_map[hm.input_source_id])):
            metric_lines.extend([_no_number_line(hm_label), ""])   # #2171
            continue
        # #1636: a GROUPED metric is computed per group, never written as the
        # pooled number under its label. The app groups a column metric by its
        # grouping variable(s) only (`metrics.resolve_dataset_column`), and a
        # variable-group metric by those or by dataset.
        hm_is_column = hm.input_source_type == "dataset_column"
        hm_grouped = hm.metric_type in ("mean", "frequency_distribution") and (
            hm.grouping_column_id is not None
            or (not hm_is_column and hm.grouping_mode == "dataset")
        )
        if hm_grouped and hm_is_column:
            if hm_grp_r is None or (hm.grouping_column_id_2 is not None and hm_grp2_r is None):
                # The grouping variable is not in this export (a rating score
                # withheld while blind, #1615, or a type the script does not
                # carry). No pooled number stands in for the groups — D3's rule.
                metric_lines.append(_NOT_CARRIED_R)
                metric_lines.append("")
                continue
            in_app = _groups_in_the_app(db, hm)
            hm_groups = in_app.values
            if by_person:
                metric_lines.extend(_left_out_lines(hm, in_app))
            if not hm_groups:
                metric_lines.append("# Skipped: no group holds a value, as in Mixed Measures.")
                metric_lines.append("")
                continue
            by = hm_grp_r if hm_grp2_r is None else f"{hm_grp_r}_{hm_grp2_r}"
            grp_args = _grouped_args(hm.grouping_column_id, hm.grouping_column_id_2, hm_groups,
                                     _text_vector_r(hm_r, words), hm_excl_r)
            if hm.metric_type == "mean":
                obj = _unique_r_name(f"mean_{hm_r}_by_{by}", metric_objects)
                metric_lines.append(
                    f"{obj} <- .mm_group_summary({_numeric_vector_r(hm_r)}, {grp_args})"
                )
            else:
                obj = _unique_r_name(f"freq_{hm_r}_by_{by}", metric_objects)
                metric_lines.append(
                    f"{obj} <- .mm_group_table({_text_vector_r(hm_r, words)}, {grp_args})"
                )
            metric_lines.append(f"print({obj})")
            metric_lines.append("")
            continue
        if hm_grouped and by_person and _groups_in_the_app(db, hm).refused:
            metric_lines.extend([f"# Skipped: {_COUNTED_TWICE_R}", ""])
            continue
        if hm_grouped:
            # A variable group's grouped metric pools its members per group across
            # datasets; the script has no grouped shape for that, so it says so —
            # the materials path's rule for the same metric (#821b).
            metric_lines.append(
                "# NOTE: this metric is grouped in Mixed Measures;"
                " the pooled (ungrouped) mean is emitted here."
                if hm.metric_type == "mean" else
                "# NOTE: this metric is grouped in Mixed Measures;"
                " the pooled (ungrouped) frequencies are emitted here."
            )
        if hm.metric_type == "mean":
            # #821b: `hm_r` is `domains$X` for a dataset_domain input, so these
            # two lines used to read `data$domains$X` — NULL, warned about, NA.
            hm_src = _values_kept_r(hm_r, hm_excl_r, words, numbers=True)
            metric_lines.append(f"mean({hm_src}, na.rm = TRUE)")
            metric_lines.append(f"sd({hm_src}, na.rm = TRUE)")
        elif hm.metric_type == "frequency_distribution":
            hm_freq = _text_vector_r(hm_r, words)
            if hm_excl_r:
                hm_freq = f".mm_drop_excluded({hm_freq}, {hm_excl_r})"
            metric_lines.append(f"table({hm_freq})")
        elif (
            hm.metric_type == "domain_aggregate"
            and hm.input_source_type == "dataset_domain"
        ):
            # #432: a crosswalk scale-score (domain_aggregate) metric that was
            # never *also* saved as a descriptives Material reaches the export
            # only here. Emit the same colMeans computation the material path
            # uses (round-trip-tested via _emit_domain_aggregate_r_lines)
            # instead of leaving a bare `# Metric:` comment with no code.
            metric_lines.extend(_scale_score_lines(hm.input_source_id, hm_r, hm_excl_r))
        metric_lines.append("")

    if metric_lines:
        toc_sections.append("Metric computation")
        r_lines.append("# ---- Metric computation ----")
        r_lines.append("# Reproduces saved analyses from Mixed Measures.")
        r_lines.extend(metric_lines)

    def _groups_of_a_test_r(metric: MetricDefinition) -> str:
        """Each record's group for a saved test, as an R expression: over a variable group's
        datasets the variable and its siblings, and both variables of a two-variable grouping."""
        members = (
            _apply_decompose_filter(metric, _domain_member_column_ids(db, metric.input_source_id))
            if metric.input_source_type == "dataset_domain" else [])
        each = []
        for anchor in (metric.grouping_column_id, metric.grouping_column_id_2):
            if anchor is None:
                continue
            columns = [f"data${_group_r(c)}" for c in _resolve_grouping_siblings(
                db, anchor, members or [metric.input_source_id]) if c in col_meta]
            each.append(columns[0] if len(columns) == 1 else f".mm_first({', '.join(columns)})")
        return each[0] if len(each) == 1 else f".mm_group_key({', '.join(each)})"

    # Statistical tests section
    test_lines: list[str] = []

    for st in stat_tests:
        try:
            if st.test_type in ("cronbachs_alpha", "split_half"):
                # Target is analysis_domain. #495a: mirror the app's compute
                # (statistical_tests.build_row_item_matrix + EG collapse):
                # equivalence-group members become ONE item per record via
                # coalesce, items in the group's OWN order with EGs at first
                # appearance, then LISTWISE deletion. The old emission
                # ran psych::alpha over the raw stacked columns — on a
                # cross-dataset domain every row is half-NA and R errors
                # ("no complete element pairs") while the tool shows a number.
                #
                # #1244: the order is read through the app's own sort,
                # `_order_columns_by_domain_sequence`. Since #710 the group's
                # order decides split-half's odd/even halves; this sorted by
                # column id, so after a reorder the app showed r = −0.13 and
                # the script printed 1.0.
                dom_name = all_domain_name_map.get(st.target_id)
                member_rows = (
                    db.query(DatasetColumn.id, DatasetColumn.equivalence_group_id)
                    .join(
                        AnalysisDomainMember,
                        AnalysisDomainMember.member_id == DatasetColumn.id,
                    )
                    .filter(
                        AnalysisDomainMember.domain_id == st.target_id,
                        AnalysisDomainMember.member_type == "column",
                    )
                    .all()
                )
                items: list[list[str]] = []  # each item = r_names to coalesce
                eg_slot: dict[int, int] = {}
                eg_of = dict(member_rows)
                for col_id in _order_columns_by_domain_sequence(db, st.target_id, eg_of):
                    eg_id = eg_of[col_id]
                    meta = col_meta.get(col_id)
                    if not meta:
                        continue
                    if eg_id is not None and eg_id in eg_slot:
                        items[eg_slot[eg_id]].append(meta["r_name"])
                        continue
                    if eg_id is not None:
                        eg_slot[eg_id] = len(items)
                    items.append([meta["r_name"]])
                if not dom_name or len(items) < 2:
                    test_lines.append(
                        f"# Skipped {st.test_type}: domain {_escape_r_string(str(st.target_id))} "
                        "not found or has fewer than 2 items"
                    )
                    test_lines.append("")
                    continue
                # #1371: the group's unique key, so two groups sharing a slug
                # get two item frames (#821a's one-object-per-model rule).
                dom_slug = domain_key_by_id.get(st.target_id) or _make_r_identifier(dom_name)
                frame = f"{dom_slug}_items"

                needs_psych = True
                label = (
                    "Cronbach's alpha"
                    if st.test_type == "cronbachs_alpha"
                    else "Split-half reliability"
                )
                test_lines.append(f"# {label}: {_escape_r_string(dom_name)}")
                test_lines.append(
                    "# Items are equivalence groups (one value per record from"
                )
                test_lines.append(
                    "# whichever equivalent column was answered), listwise-complete —"
                )
                test_lines.append("# reproducing Mixed Measures' computation.")
                test_lines.append(f"{frame} <- data.frame(")
                item_exprs = []
                for i, cols in enumerate(items, 1):
                    cols_str = ", ".join(f'"{c}"' for c in cols)
                    item_exprs.append(
                        f"  item_{i} = .mm_coalesce(data[, c({cols_str}), drop = FALSE])"
                    )
                test_lines.append(",\n".join(item_exprs))
                test_lines.append(")")
                test_lines.append(
                    f"{frame} <- {frame}[stats::complete.cases({frame}), ]"
                )
                if st.test_type == "cronbachs_alpha":
                    # #1540: the app's rule (`compute_cronbachs_alpha`: at least 3
                    # complete records). `psych::alpha` RAISES on 0 or 1 complete rows
                    # (executed: "'x' is empty") — reachable when a stored result's data
                    # has since lost its records, and it halted the script.
                    test_lines.append(f"if (nrow({frame}) >= 3) {{")
                    test_lines.append(f"  print(psych::alpha({frame}, check.keys = FALSE))")
                    test_lines.append("} else {")
                    test_lines.append(
                        f'  cat("Not computed: Cronbach\'s alpha requires at least 3 complete '
                        f'records, got", nrow({frame}), "as in Mixed Measures.\\n")'
                    )
                    test_lines.append("}")
                else:  # split_half
                    test_lines.append("# Odd-even split, Spearman-Brown corrected")
                    test_lines.append(
                        f"sh_h1 <- rowMeans({frame}[c(TRUE, FALSE)])"
                    )
                    test_lines.append(
                        f"sh_h2 <- rowMeans({frame}[c(FALSE, TRUE)])"
                    )
                    test_lines.append("sh_r <- cor(sh_h1, sh_h2)")
                    test_lines.append("sh_sb <- (2 * sh_r) / (1 + sh_r)")
                    test_lines.append(
                        'cat("Split-half r:", sh_r, "Spearman-Brown:", sh_sb, "\\n")'
                    )
                test_lines.append("")

            elif st.test_type in ("independent_t_test", "one_way_anova"):
                # Target is metric_definition
                target_metric = db.query(MetricDefinition).get(st.target_id)
                if not target_metric:
                    test_lines.append(
                        f"# Skipped {st.test_type}: metric {_escape_r_string(str(st.target_id))} not found"
                    )
                    test_lines.append("")
                    continue

                # Resolve metric input source to R-name
                if target_metric.input_source_type == "dataset_column":
                    tm_r = _col_r(target_metric.input_source_id)
                elif target_metric.input_source_type == "dataset_domain":
                    # #1371: the CSV's own name for the column, or None when the
                    # group has no score column in this export.
                    tm_r = score_col_by_domain.get(target_metric.input_source_id)
                else:
                    tm_r = None

                tm_grp_r = _col_r(target_metric.grouping_column_id)
                tm_grp2_id = target_metric.grouping_column_id_2
                if tm_grp_r and tm_grp2_id is not None:
                    # #1191's other half: the script tested by the first variable alone.
                    tm_grp2_r = _col_r(tm_grp2_id)
                    tm_grp_r = tm_grp2_r and f"{tm_grp_r} and {tm_grp2_r}"
                if not tm_r or not tm_grp_r:
                    test_lines.append(
                        f"# Skipped {st.test_type}: could not resolve metric/grouping columns"
                    )
                    test_lines.append("")
                    continue

                # #1329 (D52): the groups each test may use are decided at RUN
                # time by the app's rule — a one-person group made `t.test`
                # raise and halt the script, and the saved ANOVA now leaves such
                # a group out rather than refusing (D51).
                st_y = f'.mm_num(data${tm_r}, "{tm_r}")'
                # #2163: the answers the metric leaves out are out of its test too
                # (`_resolve_grouped_values`), blanked in place so that each value keeps its group.
                # A variable group's test reads the stored scale score, which knows none of them.
                st_excl_r = _exclusion_vector_r(sorted(_parse_exclude_values(target_metric)))
                if st_excl_r and target_metric.input_source_type == "dataset_column":
                    test_lines.append(f"# Leaves out the answers this metric excluded: {st_excl_r}")
                    st_y = f"replace({st_y}, .mm_is_excluded({_text_vector_r(tm_r, words)}, {st_excl_r}), NA)"
                elif st_excl_r:
                    test_lines.append(
                        f"# NOTE: Mixed Measures leaves the answers {st_excl_r} out of this test. The scale"
                        " score read here still holds them, so this result differs from the app's.")
                in_app = _groups_in_the_app(db, target_metric)
                if in_app.refused:
                    test_lines.extend([f"# Skipped {st.test_type}: {_COUNTED_TWICE_R}", ""])
                    continue
                test_lines.extend(_left_out_lines(target_metric, in_app))
                st_g = _groups_of_a_test_r(target_metric)
                # #1886: the app's group order (`compute_independent_t_test` and
                # `compute_one_way_anova` order by `order_value_labels`), so the saved
                # t compares its two groups the same way round — #1550 (b)'s fix, one
                # emitter over.
                st_order_r = _r_string_vector(in_app.values)
                if st.stale:
                    # #1540 D-b: the app shows this test's LAST result until it is
                    # recomputed; the script computes it on the data as it is now.
                    test_lines.append(
                        "# Out of date in Mixed Measures: its data changed after it was "
                        "computed, so the app shows"
                    )
                    test_lines.append(
                        "# the last result until it is recomputed there. This computes it "
                        "on the data as it is now."
                    )
                if st.test_type == "independent_t_test":
                    test_lines.append(
                        f"# Independent t-test: {_escape_r_string(tm_r)} by {_escape_r_string(tm_grp_r)}"
                    )
                    test_lines.append(
                        "# Welch's t-test (same as scipy.stats.ttest_ind)"
                    )
                    test_lines.append(
                        f"tt_frame <- .mm_testable({st_y}, {st_g}, have_groups = c(2, 2),"
                        f' test_name = "Independent t-test", order = {st_order_r})'
                    )
                    test_lines.append(
                        "if (!is.null(tt_frame))"
                        " print(t.test(y ~ g, data = tt_frame, var.equal = FALSE))"
                    )
                else:  # one_way_anova
                    test_lines.append(
                        f"# One-way ANOVA: {_escape_r_string(tm_r)} by {_escape_r_string(tm_grp_r)}"
                    )
                    test_lines.append(
                        f"aov_frame <- .mm_testable({st_y}, {st_g}, have_groups = c(3, Inf),"
                        f' test_name = "One-way ANOVA", order = {st_order_r})'
                    )
                    test_lines.append("if (!is.null(aov_frame)) {")
                    test_lines.append("  aov_result <- aov(y ~ g, data = aov_frame)")
                    test_lines.append("  print(summary(aov_result))")
                    test_lines.append("  print(TukeyHSD(aov_result))")
                    test_lines.append("}")
                test_lines.append("")

        except Exception as exc:
            test_lines.append(
                f"# Error generating test code: {_escape_r_string(str(exc))}"
            )
            test_lines.append("")

    if test_lines:
        toc_sections.append("Statistical tests")
        r_lines.append("# ---- Statistical tests ----")
        r_lines.extend(test_lines)

    # Comparisons and correlations section
    rc_lines: list[str] = []

    for pe in quant_materials:
        if pe.source_tab not in ("comparisons", "correlations"):
            continue
        try:
            pe_cfg = json.loads(pe.config) if isinstance(pe.config, str) else pe.config
            if not isinstance(pe_cfg, dict):
                continue
        except (json.JSONDecodeError, TypeError):
            continue

        pe_name = pe.custom_name or pe.auto_name

        if pe.source_tab == "correlations":
            col_ids = pe_cfg.get("column_ids") or []
            dom_ids = pe_cfg.get("domain_ids") or []
            # 🔴 #1468: the saved setting went raw into `method = "…"`. The
            # service's own rule decides (`correlations.py`: Spearman when it
            # says so, otherwise Pearson), so a stray value reproduces the app.
            corr_method = "spearman" if pe_cfg.get("corr_type") == "spearman" else "pearson"
            # The app's own reading of the saved setting: one of three words (#2018).
            corr_adjust = saved_list_correction(pe_cfg)

            var_r_names, skipped = _resolve_ids_to_r(col_ids)
            unscored_names = []
            for did in dom_ids:
                if did in score_col_by_domain:
                    var_r_names.append(score_col_by_domain[did])
                elif did in all_domain_name_map:
                    unscored_names.append(all_domain_name_map[did])

            if len(var_r_names) < 2:
                continue

            rc_lines.append(f"# Correlation: {_escape_r_string(pe_name)}")
            for _uname in unscored_names:
                rc_lines.append(
                    f"# Skipped variable group {_escape_r_string(_uname)}: it has no"
                    " scale score in this export (compute it in Mixed Measures and"
                    " export again)"
                )
            vars_str = ", ".join(f'"{v}"' for v in var_r_names)
            rc_lines.append(f"cor_vars <- c({vars_str})")
            rc_lines.append("cor_data <- .mm_num(data[, cor_vars])")
            # 🔴 A category without numbers is not correlated, as in the app: the script
            # correlated the alphabet and counted those pairs in the family, so every other
            # adjusted p moved. With no answer at all it stays text, which halts `cor()`.
            no_numbers = _without_numbers(
                db, [col_meta[cid]["col"] for cid in col_ids if cid in col_meta])
            unnumbered = [col_meta[cid]["r_name"] for cid in col_ids if cid in no_numbers]
            if unnumbered:
                rc_lines.append(
                    "# Categories with no numbers, so not correlated (as in Mixed Measures):"
                    f" {', '.join(unnumbered)}"
                )
                names_r = ", ".join(f'"{v}"' for v in unnumbered)
                rc_lines.append(f"cor_data[c({names_r})] <- NA_real_")
            rc_lines.append(
                f'cor_tests <- .mm_cor_tests(cor_data, method = "{corr_method}",'
                f' adjust = "{corr_adjust}", adjust_name = "{CORRECTION_CSV_LABEL[corr_adjust]}")'
            )
            rc_lines.append(f'cor_mat <- .mm_cor_matrix(cor_data, method = "{corr_method}")')
            rc_lines.append("print(round(cor_mat, 4))")
            if pe.material_type == "correlation_matrix":
                # #12a: ggplot2 correlation-matrix heatmap (the tile viz the
                # app renders). Reuses cor_vars + corr_type emitted just above;
                # uses literal gradient colors (mm_default_colors isn't defined
                # until the later Charts section).
                needs_ggplot2 = True
                rc_lines.append("# Correlation heatmap")
                rc_lines.append("cor_long <- as.data.frame(as.table(cor_mat))")
                rc_lines.append('names(cor_long) <- c("Var1", "Var2", "r")')
                rc_lines.append(
                    "ggplot(cor_long, aes(x = Var1, y = Var2, fill = r)) +"
                )
                rc_lines.append('  geom_tile(color = "white") +')
                rc_lines.append(
                    '  geom_text(aes(label = sprintf("%.2f", r)), size = 3) +'
                )
                rc_lines.append(
                    '  scale_fill_gradient2(low = "#2563eb", mid = "white",'
                )
                rc_lines.append(
                    '                       high = "#dc2626", midpoint = 0,'
                    " limits = c(-1, 1)) +"
                )
                heat_labs = ["x = NULL", "y = NULL"]
                corr_title = pe_cfg.get("title")
                if corr_title:
                    heat_labs.insert(
                        0, f'title = "{_escape_r_string(corr_title)}"'
                    )
                rc_lines.append(f"  labs({', '.join(heat_labs)}) +")
                rc_lines.append("  theme_minimal() +")
                rc_lines.append(
                    "  theme(axis.text.x = element_text(angle = 45, hjust = 1))"
                )
                corr_slug = _slugify(pe_name, max_len=40)
                rc_lines.append(
                    f'# ggsave("{corr_slug}.pdf", width = 7, height = 6)'
                )
            rc_lines.append("")

        elif pe.source_tab == "comparisons":
            col_ids = pe_cfg.get("column_ids") or []
            dom_ids = pe_cfg.get("domain_ids") or []
            compare_by = pe_cfg.get("compare_by")
            nonparam = pe_cfg.get("nonparametric", False)
            test_type = pe_cfg.get("test_type", "auto")
            exclude_grps = pe_cfg.get("exclude_groups") or []
            # #1859: the app's own reading of the saved setting, one of two words.
            cmp_adjust = saved_comparison_correction(pe_cfg)

            grp_r = _col_r(compare_by)
            if not grp_r:
                rc_lines.append(
                    f"# Skipped comparison: grouping column"
                    f" {_escape_r_string(str(compare_by))} not found"
                )
                rc_lines.append("")
                continue
            # #1191: the second grouping variable, which the script never read.
            compare_by_2 = pe_cfg.get("compare_by_2")
            grp2_r = _col_r(compare_by_2)
            if compare_by_2 and not grp2_r:
                rc_lines.append(
                    f"# Skipped comparison: second grouping column"
                    f" {_escape_r_string(str(compare_by_2))} not found"
                )
                rc_lines.append("")
                continue
            by_names = f"{grp_r} and {grp2_r}" if grp2_r else grp_r
            by_slug = f"{grp_r}_and_{grp2_r}" if grp2_r else grp_r
            # The column whose values ARE the app's group names (`_needs_its_answers`).
            ans_r = col_meta[compare_by].get("answer_r_name", grp_r)
            ans2_r = col_meta[compare_by_2].get("answer_r_name", grp2_r) if grp2_r else None

            var_r_names, skipped = _resolve_ids_to_r(col_ids)
            unscored_names = []
            for did in dom_ids:
                if did in score_col_by_domain:
                    var_r_names.append(score_col_by_domain[did])
                elif did in all_domain_name_map:
                    unscored_names.append(all_domain_name_map[did])

            if not var_r_names and not unscored_names:
                continue

            rc_lines.append(f"# Comparison: {_escape_r_string(pe_name)}")
            # #1607 E-2 (D416): the groupings tried in the visit that saved it, as the Canvas says
            # it. The names are the researcher's text, so a line break in one is escaped (#1468).
            if tried_line := groupings_tried_sentence(pe_cfg.get("groupings_tried"), "variables"):
                rc_lines.append(f"# {_escape_r_string(tried_line)}")
            for _uname in unscored_names:
                rc_lines.append(
                    f"# Skipped variable group {_escape_r_string(_uname)}: it has no"
                    " scale score in this export (compute it in Mixed Measures and"
                    " export again)"
                )
            if not var_r_names:
                rc_lines.append("")
                continue

            def _group_of(frame_name: str) -> str:
                """Each record's group in that data frame, as an R expression."""
                if by_person:
                    return f"{frame_name}$.mm_group"
                if ans2_r:
                    return f".mm_crossed({frame_name}${ans_r}, {frame_name}${ans2_r})"
                return f"{frame_name}${ans_r}"

            # 🔴 The groups the APP compares, asked of the app (`compared_groups`):
            # over the records that hold a value of these variables, since their
            # number chooses the test. The grouping column alone was read until
            # #1859's build, so a question asked of two of three schools was a
            # t-test in the app and an ANOVA here.
            #
            # 🔴 **This used to run only on the NON-parametric path, and that is
            # #821(a).** The parametric arm emitted `t.test` for `test_type` in
            # `("t_test", "auto")` without looking at the data at all, so a
            # five-level grouping variable — where the tool itself auto-picked
            # one-way ANOVA and displayed F = 690.88 — exported as
            # `t.test(y ~ g)`, which R refuses:
            #     Error in t.test.formula(...): grouping factor must have exactly
            #     2 levels. Execution halted.
            # The correct call sat in a COMMENT on the next line, and everything
            # after the failing line — the other comparisons, the stratified
            # comparison, the whole cross-tabulation section — never ran.
            grouping = compared_groups(
                db, project.id,
                [cid for cid in col_ids if cid in col_meta],
                [did for did in dom_ids if did in score_col_by_domain],
                compare_by, compare_by_2, exclude_grps,
            )
            group_values = grouping.groups
            n_groups = len(group_values)

            # Row 62 (3a): a participant-table variable's answers sit on the participants' own
            # rows of the data file, so each record's group is worked out first. ⚠️ Over ALL the
            # data, before any group is excluded: excluding one can drop the very row that
            # holds a person's answer for their other records.
            by_person = grouping.people.column_ids
            data_ref = "data"
            if by_person:
                if note := left_out_note(grouping.left_out):
                    rc_lines.append(f"# {_escape_r_string(note)}")
                answers = [
                    f".mm_of_person(data${r_name}, data$participant_id)" if cid in by_person
                    else f"data${r_name}"
                    for cid, r_name in ((compare_by, ans_r), (compare_by_2, ans2_r)) if r_name
                ]
                blank = ", name_blank = FALSE" if compare_by_2 in by_person else ""
                rc_lines.append("comp_data <- data")
                rc_lines.append("comp_data$.mm_group <- " + (
                    f".mm_crossed({', '.join(answers)}{blank})" if grp2_r else answers[0]))
                data_ref = "comp_data"

            # Subset if exclude_groups (a crossed comparison excludes crossed groups)
            if exclude_grps:
                excl_str = ", ".join(f'"{_escape_r_string(g)}"' for g in exclude_grps)
                rc_lines.append(
                    f"comp_data <- {data_ref}[!({_group_of(data_ref)} %in% c({excl_str})), ]"
                )
                data_ref = "comp_data"

            if n_groups < 2:
                # The app returns no rows at all below two groups; emitting a
                # test here would be a second way to halt the script.
                rc_lines.append(
                    f"# Skipped comparison: {by_names} has fewer than 2 groups with"
                    " values to compare, after exclusions."
                )
                rc_lines.append("")
                continue

            # #1550 (b): every frame takes the app's group order — user text, escaped.
            order_r = _r_string_vector(group_values)

            # #1550 (a): the app does not compare a category that holds no numbers.
            no_numbers = {col_meta[cid]["r_name"] for cid in _without_numbers(
                db, [col_meta[cid]["col"] for cid in col_ids if cid in col_meta])}
            counted_twice = {score_col_by_domain[did] for did in grouping.refused}
            themselves = {col_meta[cid]["r_name"] for cid in grouping.themselves}
            # #1859: each test's p by variable, for the table after them. NA until it runs.
            p_names = ", ".join(f'"{v}"' for v in var_r_names)
            rc_lines.append(
                f"cmp_p <- setNames(rep(NA_real_, {len(var_r_names)}), c({p_names}))"
            )

            for vr in var_r_names:
                if vr in themselves:
                    rc_lines.append(
                        f"# Skipped {vr}: it forms the groups, so it is not compared across them"
                        " (as in Mixed Measures)."
                    )
                    continue
                if vr in no_numbers:
                    rc_lines.append(
                        f"# Skipped {vr}: it holds categories, not numbers, so it cannot be"
                        " compared across groups (as in Mixed Measures)."
                    )
                    continue
                if vr in counted_twice:
                    rc_lines.append(f"# Skipped {vr}: {_COUNTED_TWICE_R}")
                    continue
                # #1329 (D51/D52): every test reads a frame of the groups it may
                # use, decided at RUN time by `.mm_testable` — the app's rule
                # (`testable_groups.split_testable`) over the same values. One
                # frame per model, named for its test, so a rank test and an
                # ANOVA of the same variable never share one.
                wants_t = test_type == "t_test" or (test_type == "auto" and n_groups == 2)
                kind = "rank" if nonparam else ("t" if wants_t else "aov")
                frame = f"cmp_{kind}_{vr}_by_{by_slug}"
                y_expr = f'.mm_num({data_ref}${vr}, "{vr}")'
                # #1677 D365 no longer applies here: an answer with no number has its name in the
                # answers column, so the script counts the groups the app counts.
                g_expr = _group_of(data_ref)
                if nonparam:
                    rc_lines.append(
                        f"# Non-parametric test: {vr} by {by_names}"
                    )
                    # A rank test uses a one-value group; an EMPTY one would
                    # still halt `wilcox.test` ("exactly 2 levels").
                    rc_lines.append(
                        f"{frame} <- .mm_testable({y_expr}, {g_expr}, min_n = 1, order = {order_r})"
                    )
                    if n_groups == 2:
                        # #1326 STAT-12 (D58): the app now takes R's rule, so
                        # the default call IS the app's method.
                        rc_lines.append(
                            "# Mann-Whitney U. R's default is Mixed Measures' rule: an exact p"
                            " when both groups"
                        )
                        rc_lines.append(
                            "# have fewer than 50 values and no value is tied; otherwise the"
                            " normal approximation"
                        )
                        rc_lines.append(
                            "# with a continuity correction (the app's p says which)."
                        )
                        rc_lines.append(
                            f'if (!is.null({frame})) cmp_p["{vr}"] <- .mm_p(wilcox.test(y ~ g, data = {frame}))'
                        )
                    else:
                        rc_lines.append(
                            f'if (!is.null({frame})) cmp_p["{vr}"] <- .mm_p(kruskal.test(y ~ g, data = {frame}))'
                        )
                else:
                    # `wants_t` mirrors `comparisons.py::_resolve_test_type`:
                    # `auto` picks by group count; an explicit choice is honoured.
                    rc_lines.append(f"# Parametric test: {vr} by {by_names}")
                    if wants_t:
                        if n_groups > 2:
                            # #1856 (1.8.1): an explicitly-chosen t-test on 3+
                            # groups. The app refuses it when more than two can
                            # be tested (`comparisons._run_test`) and runs it on
                            # the two when only two can — which only the data
                            # decides, so the frame decides it at run time and
                            # prints the app's refusal. Never a call over 3+
                            # levels, which `t.test.formula` refuses by halting.
                            rc_lines.append(
                                f"# Welch's t-test chosen over {n_groups} groups: Mixed Measures"
                                " runs it only when exactly two can be tested."
                            )
                            rc_lines.append(
                                f"{frame} <- .mm_testable({y_expr}, {g_expr},"
                                ' most_groups = 2, test_name = "Welch\'s t-test",'
                                f" order = {order_r})"
                            )
                        else:
                            rc_lines.append(
                                f"{frame} <- .mm_testable({y_expr}, {g_expr}, order = {order_r})"
                            )
                        rc_lines.append(
                            f'if (!is.null({frame})) cmp_p["{vr}"] <-'
                            f" .mm_p(t.test(y ~ g, data = {frame}, var.equal = FALSE))"
                        )
                    else:
                        # One object per model. A shared `aov_result` is fine
                        # read top-to-bottom but silently overwrites the previous
                        # model, so a reader cannot go back to an earlier one.
                        aov_obj = f"aov_{vr}_by_{by_slug}"
                        rc_lines.append(
                            f"{frame} <- .mm_testable({y_expr}, {g_expr}, order = {order_r})"
                        )
                        rc_lines.append(f"if (!is.null({frame})) {{")
                        rc_lines.append(f"  {aov_obj} <- aov(y ~ g, data = {frame})")
                        rc_lines.append(f'  cmp_p["{vr}"] <- .mm_p(summary({aov_obj}))')
                        rc_lines.append(f"  print(TukeyHSD({aov_obj}))")
                        rc_lines.append("}")
            rc_lines.append(
                f'cmp_tests <- .mm_cmp_tests(cmp_p, adjust = "{cmp_adjust}",'
                f' adjust_name = "{CORRECTION_CSV_LABEL[cmp_adjust]}")'
            )
            rc_lines.append("")

    if rc_lines:
        toc_sections.append("Comparisons and correlations")
        r_lines.append("# ---- Comparisons and correlations ----")
        r_lines.extend(rc_lines)

    # Cross-tabulation section
    xtab_lines: list[str] = []

    for pe in quant_materials:
        try:
            pe_cfg = json.loads(pe.config) if isinstance(pe.config, str) else pe.config
            if not isinstance(pe_cfg, dict):
                continue
        except (json.JSONDecodeError, TypeError):
            continue

        xtab_col_id = pe_cfg.get("cross_tab_column_id")
        if not xtab_col_id:
            continue

        col_ids = pe_cfg.get("column_ids") or []
        if not col_ids:
            continue

        row_r = _col_r(col_ids[0])
        col_r = _col_r(xtab_col_id)
        if not row_r or not col_r:
            xtab_lines.append(
                f"# Skipped cross-tab: column IDs {_escape_r_string(str(col_ids[0]))}"
                f"/{_escape_r_string(str(xtab_col_id))} not found"
            )
            xtab_lines.append("")
            continue

        pe_name = pe.custom_name or pe.auto_name
        xtab_lines.append(f"# Cross-tabulation: {_escape_r_string(pe_name)}")
        xtab_lines.append(f"cross_tab <- table(data${words.of(row_r)}, data${words.of(col_r)})")
        xtab_lines.append("print(cross_tab)")
        # #1326 STAT-06 (D50): the TABLE keeps every declared level; the TEST
        # runs on the observed submatrix, as the app does (#591) — an all-zero
        # row made R print `X-squared = NaN`, and V's `min(dim())` must come from
        # the same submatrix. #1328 (D49): Pearson's χ², uncorrected — R's
        # default `correct = TRUE` applies Yates on a 2×2, which the app no
        # longer does — and V from that statistic. On a 2×2 the app also shows
        # Fisher's exact p, so the script prints it.
        xtab_lines.append("# The test runs on the OBSERVED table: a declared level nobody chose is a")
        xtab_lines.append("# row of the table above, never of the test (as in Mixed Measures).")
        xtab_lines.append(
            "cross_tab_obs <- cross_tab[rowSums(cross_tab) > 0, colSums(cross_tab) > 0,"
            " drop = FALSE]"
        )
        xtab_lines.append("if (min(dim(cross_tab_obs)) >= 2) {")
        xtab_lines.append("  # Pearson's chi-square without Yates's continuity correction.")
        xtab_lines.append("  xt_chisq <- chisq.test(cross_tab_obs, correct = FALSE)")
        xtab_lines.append("  print(xt_chisq)")
        xtab_lines.append("  # Cramer's V from that chi-square; the denominator is the table's own N")
        xtab_lines.append("  # (#495d: nrow(data) counted other datasets' rows and missing pairs)")
        xtab_lines.append(
            "  xt_v <- sqrt(unname(xt_chisq$statistic) /"
            " (sum(cross_tab_obs) * (min(dim(cross_tab_obs)) - 1)))"
        )
        xtab_lines.append("  print(xt_v)")
        xtab_lines.append("  # Fisher's exact p, on a 2 x 2 table only (as in Mixed Measures)")
        xtab_lines.append("  if (all(dim(cross_tab_obs) == 2)) {")
        xtab_lines.append("    xt_fisher_p <- fisher.test(cross_tab_obs)$p.value")
        xtab_lines.append("    print(xt_fisher_p)")
        xtab_lines.append("  }")
        xtab_lines.append("} else {")
        xtab_lines.append(
            "  cat(\"Chi-square not computed: fewer than two observed rows or columns.\\n\")"
        )
        xtab_lines.append("}")
        xtab_lines.append("")

    if xtab_lines:
        toc_sections.append("Cross-tabulation")
        r_lines.append("# ---- Cross-tabulation ----")
        r_lines.extend(xtab_lines)

    # Charts section (ggplot2)
    _VISUAL_CHART_TYPES = {
        "horizontal_bar", "vertical_bar", "heatmap", "dumbbell",
        "stacked_bar", "line",
    }
    _HEATMAP_GRADIENT_HIGH = {
        "green": "#16a34a", "blue": "#2563eb", "red": "#dc2626",
        "purple": "#7c3aed", "amber": "#d97706",
    }
    chart_lines: list[str] = []

    def _no_mean_note(label: str) -> str:
        return (f"# Not drawn: {_escape_r_string(label)} — in Mixed Measures a"
                " category with no numbers has no mean.")

    for pe in quant_materials:
        if pe.material_type not in _VISUAL_CHART_TYPES:
            continue
        if pe.source_tab != "descriptives":
            continue
        try:
            pe_cfg = json.loads(pe.config) if isinstance(pe.config, str) else pe.config
            if not isinstance(pe_cfg, dict):
                continue
        except (json.JSONDecodeError, TypeError):
            continue

        mt = pe_cfg.get("metric_type")
        if not mt:
            continue

        col_ids = pe_cfg.get("column_ids") or []
        dom_ids = pe_cfg.get("domain_ids") or []
        grp_id = pe_cfg.get("grouping_column_id")
        grp2_id = pe_cfg.get("grouping_column_id_2")
        # #2031: grouped is what was ASKED, never how many groups came (`isGroupedMetrics`, #2030).
        grouped = grp_id is not None or pe_cfg.get("grouping_mode") == "dataset"
        pe_name = pe.custom_name or pe.auto_name
        chart_type = pe.material_type
        is_horiz = chart_type == "horizontal_bar"

        # Resolve target columns
        target_r_names, _ = _resolve_ids_to_r(col_ids)
        domain_label: dict[str, str] = {}
        # 🔴 #2047: a group the chart SPLITS by item (`decompose`) is drawn as the app draws it,
        # a bar per part (`_parts_of`), each part's variables pooled as the group's are, under the
        # part's name — never the whole group pooled, a figure the chart never shows.
        parts_not_drawn: list[str] = []
        for did in dom_ids:
            d_members = all_domain_members_map.get(did)
            d_name = all_domain_name_map.get(did)
            if d_members and d_name and did in domain_key_by_id:
                if _split(pe_cfg, mt):
                    for part, p_r, p_members in _parts_of(did):
                        if p_r is None:
                            parts_not_drawn.append(
                                f"# Not drawn: {_escape_r_string(part.label)} — the script does"
                                " not carry every variable of this part.")
                            continue
                        domain_label[p_r] = part.label
                        target_r_names.append(("domain", p_r, p_members))
                    continue
                # #2043: the group's one R name (`domains$<key>`, #1371), which the value
                # helpers read; never a name re-derived from the group's here.
                d_r = f"domains${domain_key_by_id[did]}"
                domain_label[d_r] = d_name
                target_r_names.append(("domain", d_r, d_members))
        # Normalize: plain strings become ("column", r_name, None)
        targets = []
        for t in target_r_names:
            if isinstance(t, tuple):
                targets.append(t)
            else:
                targets.append(("column", t, None))

        if not targets:
            continue
        if _not_carried(pe_cfg):
            chart_lines.extend([f"# ---- Chart: {_escape_r_string(pe_name)} ----", _NOT_CARRIED_R, ""])
            continue
        # 🔴 #2031: a grouped chart draws the app's groups or says it does not — never everyone's
        # figure under the grouped chart's name (#1178's rule), and never a halt (a proportion of
        # a text variable stopped the script). The script has a grouped form for a bar of one
        # variable's frequencies or mean, and for a line or a dumbbell of means.
        draws_groups = (
            pe_cfg.get("grouping_mode") != "dataset"
            and all(t[0] == "column" for t in targets)
            and ((chart_type in ("horizontal_bar", "vertical_bar")
                  and mt in ("frequency_distribution", "mean"))
                 or (chart_type in ("line", "dumbbell") and mt == "mean")))
        chart_groups: list[str] = []
        if grouped:
            chart_lines.append(f"# ---- Chart: {_escape_r_string(pe_name)} ----")
            if not draws_groups:
                chart_lines.extend([_not_drawn_r(pe_cfg), ""])
                continue
            chart_groups, group_notes = _drawn_groups(
                pe_cfg, mt, [col_id_by_r_name[t[1]] for t in targets])
            chart_lines.extend(group_notes)
            if not chart_groups:
                chart_lines.append("")
                continue
            groups_vec = _r_string_vector(chart_groups)

        # Extract formatting
        fmt = pe_cfg.get("formatting") or {}
        palette_name = fmt.get("colorPalette", "default")
        title = pe_cfg.get("title")
        subtitle = pe_cfg.get("subtitle")
        footnote = pe_cfg.get("footnote")
        show_ci = pe_cfg.get("showCI", False)
        show_n = pe_cfg.get("showChartN", False)
        sort_order = pe_cfg.get("sort", "none")
        custom_order = pe_cfg.get("custom_order")
        hidden_responses = pe_cfg.get("hiddenResponseOptions") or []
        exclude_vals = pe_cfg.get("exclude_values") or []
        display = pe_cfg.get("display", "percentage")
        heatmap_preset = fmt.get("heatmapPreset", "green")
        # 🔴 #1468: every number below is interpolated into LIVE code, and the
        # config is JSON a `.mmproject` copies verbatim — so each is a finite
        # number or its default (the client's DEFAULT_FORMATTING), never text.
        base_size = _r_number(fmt.get("axisFontSize"), 12)
        title_size = fmt.get("titleFontSize", 16)
        bar_size = float(_r_number(fmt.get("barSize"), 24))
        point_size = _r_number(fmt.get("pointSize"), 5)
        ref_line = _r_number(fmt.get("referenceLine"))   # None: no line
        x_min = _r_number(fmt.get("xAxisMin"))           # None: automatic
        x_max = _r_number(fmt.get("xAxisMax"))

        try:
            if not grouped:  # a grouped chart's heading is written above, with its groups
                chart_lines.append(f"# ---- Chart: {_escape_r_string(pe_name)} ----")
                chart_lines.extend(parts_not_drawn)   # #2047
            needs_ggplot2 = True
            needs_dplyr = True

            # ---------- HEATMAP ----------
            if chart_type == "heatmap" and mt == "frequency_distribution":
                # 🔴 #2048 (a, c): a row is a variable's answers or a variable group's pooled, as
                # the app pools them (`_text_vector_r`), less the chart's exclusions BEFORE the
                # table, so they leave the percentage base (D57). It read `data[[col]]`: the
                # excluded answers stayed in, and a group was dropped without a word.
                hm_ev_r = _exclusion_vector_r(exclude_vals)
                chart_lines.append("hm_vars <- " + _r_string_vector(
                    [domain_label.get(t[1], t[1]) for t in targets]))
                chart_lines.append("hm_vals <- list(")
                for i, t in enumerate(targets):
                    sep = "," if i < len(targets) - 1 else ""
                    chart_lines.append(f"  {_values_kept_r(t[1], hm_ev_r, words, numbers=False)}{sep}")
                chart_lines.append(")")

                # Filter hidden responses
                if hidden_responses:
                    hr_str = ", ".join(
                        f'"{_escape_r_string(v)}"' for v in hidden_responses
                    )
                    chart_lines.append(f"hm_hide <- c({hr_str})")

                chart_lines.append(
                    "hm_long <- do.call(rbind, lapply(seq_along(hm_vals), function(i) {"
                )
                # #2170: a variable nobody answered gives no rows, and the others are still drawn.
                chart_lines.append("  rows <- .mm_rows(table(hm_vals[[i]]))")
                chart_lines.append(
                    "  rows <- rows[rep(.mm_answered(sum(rows$count), hm_vars[i]), nrow(rows)), ]")
                chart_lines.append("  data.frame(variable = rep(hm_vars[i], nrow(rows)),")
                chart_lines.append("             value = as.character(rows$value),")
                chart_lines.append("             pct = rows$count / sum(rows$count) * 100, stringsAsFactors = FALSE)")
                chart_lines.append("}))")
                if hidden_responses:
                    chart_lines.append(
                        "hm_long <- hm_long[!(hm_long$value %in% hm_hide), ]"
                    )

                # Gradient
                high_color = _HEATMAP_GRADIENT_HIGH.get(heatmap_preset, "#16a34a")
                if heatmap_preset == "diverging_blue_red":
                    fill_scale = (
                        'scale_fill_gradient2(low = "#2563eb", mid = "white",'
                        ' high = "#dc2626", midpoint = 50)'
                    )
                else:
                    fill_scale = (
                        f'scale_fill_gradient(low = "white", high = "{high_color}")'
                    )

                chart_lines.append("")
                chart_lines.append("if (nrow(hm_long) > 0)")
                chart_lines.append(
                    "ggplot(hm_long, aes(x = value, y = variable, fill = pct)) +"
                )
                chart_lines.append('  geom_tile(color = "white") +')
                chart_lines.append(f"  {fill_scale} +")
                chart_lines.append(
                    '  geom_text(aes(label = sprintf("%.0f%%", pct)), size = 3) +'
                )
                labs_parts = ['x = NULL', 'y = NULL', 'fill = "%"']
                if title:
                    labs_parts.insert(
                        0, f'title = "{_escape_r_string(title)}"'
                    )
                if subtitle:
                    labs_parts.append(
                        f'subtitle = "{_escape_r_string(subtitle)}"'
                    )
                if footnote:
                    labs_parts.append(
                        f'caption = "{_escape_r_string(footnote)}"'
                    )
                chart_lines.append(
                    f"  labs({', '.join(labs_parts)}) +"
                )
                chart_lines.append(
                    f"  theme_minimal(base_size = {base_size})"
                )
                slug = _slugify(pe_name, max_len=40)
                chart_lines.append(
                    f'# ggsave("{slug}.pdf", width = 10, height = 6)'
                )
                chart_lines.append("")

            # ---------- DUMBBELL ----------
            elif chart_type == "dumbbell" and grouped:   # a mean: `draws_groups`
                col_r_list = [t[1] for t in targets if t[0] == "column"]
                if not col_r_list:
                    chart_lines.append("# Skipped: no columns resolved")
                    chart_lines.append("")
                    continue

                for cr in col_r_list:
                    if _has_no_numbers(cr):   # #2049
                        chart_lines.append(_no_mean_note(cr))
                        continue
                    # #2031: the app's groups in its order, both groupings, its exclusions.
                    args = _grouped_args(grp_id, grp2_id, chart_groups, _text_vector_r(cr, words),
                                         _exclusion_vector_r(exclude_vals))
                    chart_lines.append(f"db_data <- .mm_group_summary({_numeric_vector_r(cr)}, {args})")
                    chart_lines.append(f"db_data$group <- factor(db_data$group, levels = {groups_vec})")
                    chart_lines.append("")
                    chart_lines.append(
                        f'if (.mm_answered(sum(db_data$n), "{_escape_r_string(cr)}"))')
                    chart_lines.append(
                        "ggplot(db_data, aes(x = mean, y = group)) +"
                    )
                    chart_lines.append(
                        f"  geom_point(size = {point_size},"
                        f" color = mm_default_colors[1]) +"
                    )
                    if ref_line is not None:
                        chart_lines.append(
                            f"  geom_vline(xintercept = {ref_line},"
                            ' linetype = "dashed", color = "#9ca3af") +'
                        )
                    labs_parts = [f'x = "{_escape_r_string(cr)}"', "y = NULL"]
                    if title:
                        labs_parts.insert(
                            0, f'title = "{_escape_r_string(title)}"'
                        )
                    chart_lines.append(
                        f"  labs({', '.join(labs_parts)}) +"
                    )
                    chart_lines.append(
                        f"  theme_minimal(base_size = {base_size})"
                    )
                slug = _slugify(pe_name, max_len=40)
                chart_lines.append(
                    f'# ggsave("{slug}.pdf", width = 8, height = 6)'
                )
                chart_lines.append("")

            # ---------- BAR CHARTS (horizontal_bar / vertical_bar) ----------
            elif chart_type in ("horizontal_bar", "vertical_bar"):
                for ttype, tr_name, dom_members in targets:
                    # #2031: a grouped frequency bar — each group's own percentages (its own
                    # denominator, as the app's), every group over the union of answers.
                    if mt == "frequency_distribution" and grouped:
                        var_name = f"ch_{_slugify(tr_name, max_len=20)}"
                        args = _grouped_args(grp_id, grp2_id, chart_groups, _text_vector_r(tr_name, words),
                                             _exclusion_vector_r(exclude_vals))
                        chart_lines.append(
                            f"{var_name} <- .mm_rows("
                            f".mm_group_table({_text_vector_r(tr_name, words)}, {args}))")
                        chart_lines.append(
                            f"{var_name}$pct <- {var_name}$count /"
                            f" ave({var_name}$count, {var_name}$group, FUN = sum) * 100")
                        chart_lines.append(f"{var_name}_n <- sum({var_name}$count)")
                        if hidden_responses:
                            hr_str = ", ".join(
                                f'"{_escape_r_string(v)}"' for v in hidden_responses
                            )
                            chart_lines.append(
                                f"{var_name} <- {var_name}[!({var_name}$value"
                                f" %in% c({hr_str})), ]"
                            )
                        aes_x = "value"
                        if sort_order in ("desc", "data_desc"):
                            aes_x = "reorder(value, count, FUN = sum)"
                        elif sort_order in ("asc", "data_asc"):
                            aes_x = "reorder(value, -count, FUN = sum)"
                        elif sort_order == "custom" and custom_order:
                            co_str = ", ".join(
                                f'"{_escape_r_string(v)}"' for v in custom_order
                            )
                            chart_lines.append(
                                f'{var_name}$value <- factor({var_name}$value,'
                                f' levels = c({co_str}))'
                            )
                        chart_lines.append("")
                        chart_lines.append(
                            f'if (.mm_answered({var_name}_n, "{_escape_r_string(tr_name)}"))')
                        chart_lines.append(
                            f"ggplot({var_name}, aes(x = {aes_x}, y = pct, fill = group)) +")
                        chart_lines.append(
                            f'  geom_col(position = position_dodge(preserve = "single"),'
                            f" width = {bar_size / 30:.2f}) +")
                        if is_horiz:
                            chart_lines.append("  coord_flip() +")
                        labs_parts = ["x = NULL", 'y = "Percentage"',
                                      f'fill = "{_escape_r_string(_grouping_names(pe_cfg))}"']
                        if title:
                            labs_parts.insert(0, f'title = "{_escape_r_string(title)}"')
                        elif len(targets) == 1:
                            labs_parts.insert(0, f'title = "{_escape_r_string(tr_name)}"')
                        if subtitle:
                            labs_parts.append(f'subtitle = "{_escape_r_string(subtitle)}"')
                        foot = _escape_r_string(footnote) if footnote else ""
                        if show_n:
                            # The chart's N: its shown groups' records added up (`statedChartN`).
                            n_lead = f"{foot} N = " if foot else "N = "
                            labs_parts.append(f'caption = paste0("{n_lead}", {var_name}_n)')
                        elif foot:
                            labs_parts.append(f'caption = "{foot}"')
                        chart_lines.append(f"  labs({', '.join(labs_parts)}) +")
                        chart_lines.append(f"  theme_minimal(base_size = {base_size})")

                    # Frequency distribution bar: a variable's answers, or a variable group's
                    # pooled (`_text_vector_r`, as the app pools them — #2043 c: a group's drew
                    # nothing).
                    elif mt == "frequency_distribution":
                        var_name = f"ch_{_slugify(tr_name, max_len=20)}"
                        # D57: excluded answers leave BEFORE the table, so they
                        # leave the percentage base too, as in the app (its
                        # frequency counts only non-excluded answers). The old
                        # exact-label filter ran after the percentages.
                        ev_r = _exclusion_vector_r(exclude_vals)
                        text_src = _text_vector_r(tr_name, words)
                        tab_src = (
                            f".mm_drop_excluded({text_src}, {ev_r})" if ev_r
                            else text_src
                        )
                        chart_lines.append(
                            f"{var_name} <- .mm_rows(table({tab_src}))"
                        )
                        chart_lines.append(
                            f"{var_name}$pct <- {var_name}$count"
                            f" / sum({var_name}$count) * 100"
                        )
                        # The chart's N: the answers it counts, before any is hidden — the
                        # app's `valid_n` (`statedChartN`). #2043 b: it printed the words.
                        chart_lines.append(f"{var_name}_n <- sum({var_name}$count)")
                        if hidden_responses:
                            hr_str = ", ".join(
                                f'"{_escape_r_string(v)}"' for v in hidden_responses
                            )
                            chart_lines.append(
                                f"{var_name} <- {var_name}[!({var_name}$value"
                                f" %in% c({hr_str})), ]"
                            )

                        # Sort
                        aes_x = "value"
                        if sort_order in ("desc", "data_desc"):
                            aes_x = "reorder(value, pct)"
                        elif sort_order in ("asc", "data_asc"):
                            aes_x = "reorder(value, -pct)"
                        elif sort_order == "custom" and custom_order:
                            co_str = ", ".join(
                                f'"{_escape_r_string(v)}"' for v in custom_order
                            )
                            chart_lines.append(
                                f'{var_name}$value <- factor({var_name}$value,'
                                f' levels = c({co_str}))'
                            )

                        chart_lines.append("")
                        chart_lines.append(
                            f'if (.mm_answered({var_name}_n,'
                            f' "{_escape_r_string(domain_label.get(tr_name, tr_name))}"))')
                        chart_lines.append(
                            f"ggplot({var_name},"
                            f" aes(x = {aes_x}, y = pct)) +"
                        )
                        chart_lines.append(
                            f"  geom_col(fill = mm_default_colors[1],"
                            f" width = {bar_size / 30:.2f}) +"
                        )
                        if is_horiz:
                            chart_lines.append("  coord_flip() +")
                        labs_parts = [f'x = NULL', f'y = "Percentage"']
                        if title:
                            labs_parts.insert(
                                0, f'title = "{_escape_r_string(title)}"'
                            )
                        elif len(targets) == 1:
                            labs_parts.insert(
                                0,
                                f'title = "{_escape_r_string(domain_label.get(tr_name, tr_name))}"',
                            )
                        if subtitle:
                            labs_parts.append(
                                f'subtitle = "{_escape_r_string(subtitle)}"'
                            )
                        foot = _escape_r_string(footnote) if footnote else ""
                        if show_n:
                            n_lead = f"{foot} N = " if foot else "N = "
                            labs_parts.append(f'caption = paste0("{n_lead}", {var_name}_n)')
                        elif foot:
                            labs_parts.append(f'caption = "{foot}"')
                        chart_lines.append(
                            f"  labs({', '.join(labs_parts)}) +"
                        )
                        chart_lines.append(
                            f"  theme_minimal(base_size = {base_size})"
                        )

                    # Scalar bar — a grouped one is a mean of variables (`draws_groups`); an
                    # ungrouped one, a variable's or a group's pooled mean or proportion, or a
                    # group's scale score. Every branch writes `bar_data` and `bar_n` (the N).
                    elif mt in ("mean", "proportion") or (
                            mt == "domain_aggregate" and ttype == "domain"):
                        bar_ev_r = _exclusion_vector_r(exclude_vals)
                        if grouped:   # a mean: `draws_groups`
                            if _has_no_numbers(tr_name):   # #2049
                                chart_lines.append(_no_mean_note(tr_name))
                                continue
                            # #2031: the app's groups in its order, both groupings, its
                            # exclusions; a record with no group is in none (no NA bar).
                            args = _grouped_args(grp_id, grp2_id, chart_groups,
                                                 _text_vector_r(tr_name, words), bar_ev_r)
                            chart_lines.append(
                                f"bar_data <- .mm_group_summary({_numeric_vector_r(tr_name)}, {args})")
                            chart_lines.append('names(bar_data)[names(bar_data) == "mean"] <- "value"')
                            # #2048 (e): none below three values, as the app's (`_ci_mean`).
                            chart_lines.append(
                                "bar_t <- ifelse(bar_data$n >= 3,"
                                " suppressWarnings(qt(0.975, bar_data$n - 1)), NA_real_)")
                            chart_lines.append(
                                "bar_data$ci_lower <- bar_data$value - bar_t * bar_data$sd / sqrt(bar_data$n)")
                            chart_lines.append(
                                "bar_data$ci_upper <- bar_data$value + bar_t * bar_data$sd / sqrt(bar_data$n)")
                            chart_lines.append(
                                f"bar_data$group <- factor(bar_data$group, levels = {groups_vec})")
                            # The chart's N: its shown groups' values added up (`statedChartN`).
                            chart_lines.append("bar_n <- sum(bar_data$n)")
                            aes_x = "group"
                            if sort_order in ("desc", "data_desc"):
                                aes_x = "reorder(group, value)"
                            elif sort_order in ("asc", "data_asc"):
                                aes_x = "reorder(group, -value)"
                        elif mt == "domain_aggregate":
                            # 🔴 #2048 (d): ONE bar, the scale score the app draws — the mean
                            # of the item means (`compute_domain_aggregate`), each item less the
                            # chart's exclusions; an item with no numbers has no mean and is
                            # left out, as there. It drew each item's mean and never the score.
                            items = [m for m in dom_members if not _has_no_numbers(m)]
                            left_out = [m for m in dom_members if _has_no_numbers(m)]
                            if left_out:
                                chart_lines.append(
                                    "# Left out, as in Mixed Measures: a category with no numbers"
                                    f" has no item mean ({_escape_r_string(', '.join(left_out))}).")
                            if not items:
                                chart_lines.append(
                                    "# Not drawn: no item of this group has numbers.")
                                continue
                            chart_lines.append("dom_vals <- list(")
                            for i, m in enumerate(items):
                                sep = "," if i < len(items) - 1 else ""
                                chart_lines.append(
                                    f"  {_values_kept_r(m, bar_ev_r, words, numbers=True)}{sep}")
                            chart_lines.append(")")
                            chart_lines.append("dom_vals <- lapply(dom_vals, function(v) v[!is.na(v)])")
                            chart_lines.append("dom_means <- sapply(dom_vals, mean)")
                            chart_lines.append(
                                "dom_means <- dom_means[!is.na(dom_means)]  # an item no one answered")
                            chart_lines.append("dom_k <- length(dom_means)")
                            # The app's N: every item's values added up (`valid_n`).
                            chart_lines.append("bar_n <- sum(lengths(dom_vals))")
                            chart_lines.append("bar_data <- data.frame(")
                            chart_lines.append(
                                f'  label = "{_escape_r_string(domain_label.get(tr_name, tr_name))}",')
                            chart_lines.append("  value = if (dom_k > 0) mean(dom_means) else NA_real_")
                            chart_lines.append(")")
                            if show_ci:
                                # Over ITEMS, as the app's (`item_level_t`, #690): none below 3.
                                chart_lines.append(
                                    "bar_se <- if (dom_k >= 3) qt(0.975, dom_k - 1) *"
                                    " sd(dom_means) / sqrt(dom_k) else NA_real_")
                                chart_lines.append("bar_data$ci_lower <- bar_data$value - bar_se")
                                chart_lines.append("bar_data$ci_upper <- bar_data$value + bar_se")
                            aes_x = "label"
                        else:
                            # 🔴 #2043: the number the app draws — a proportion is the share
                            # meeting its rule, in percent (it drew `mean()` under "Mean"); a
                            # mean is of the NUMBERS (a coded variable's factor read NA), less
                            # the chart's exclusions. A category with no numbers has neither.
                            members = dom_members or [tr_name]
                            numbers = mt == "mean" or (pe_cfg.get("proportion_config") or {}).get(
                                "mode", "numeric") == "numeric"
                            if numbers and any(_has_no_numbers(m) for m in members):
                                chart_lines.append(
                                    "# Not drawn: in Mixed Measures a category with no numbers"
                                    f" ({_escape_r_string(domain_label.get(tr_name, tr_name))})"
                                    " has no mean or numeric threshold.")
                                continue
                            kept = _values_kept_r(tr_name, bar_ev_r, words, numbers=numbers)
                            prop_cfg = pe_cfg.get("proportion_config") or {}
                            vals_r = _r_string_vector(
                                [str(v) for v in prop_cfg.get("threshold_values") or []])
                            if mt == "mean":
                                chart_lines.append(f"bar_vals <- {kept}")
                            elif numbers:
                                r_op = _R_PROPORTION_OPERATORS.get(prop_cfg.get("operator", ">="))
                                thresh = _r_number(prop_cfg.get("threshold_numeric", 0))
                                if r_op is None or thresh is None:
                                    chart_lines.append(
                                        "# Not drawn: this proportion's operator or threshold"
                                        " is not one the app can compute.")
                                    continue
                                chart_lines.append(f"bar_vals <- {kept}")
                            else:
                                chart_lines.append(f"bar_vals <- as.character({kept})")
                            chart_lines.append("bar_vals <- bar_vals[!is.na(bar_vals)]")
                            # #2048 (e): the chart's N, the answers counted (`valid_n`).
                            chart_lines.append("bar_n <- length(bar_vals)")
                            if mt == "mean":
                                value_r = "mean(bar_vals)"
                            else:
                                # The app's rule: a text answer trimmed and lower-cased.
                                hit_r = (f"bar_vals {r_op} {thresh}" if numbers else
                                         f"tolower(trimws(bar_vals)) %in% tolower({vals_r})")
                                chart_lines.append(f"bar_hit <- sum({hit_r})")
                                value_r = "bar_hit / bar_n * 100"
                            chart_lines.append(
                                f"bar_data <- data.frame("
                            )
                            chart_lines.append(
                                f'  label = "{_escape_r_string(domain_label.get(tr_name, tr_name))}",'
                            )
                            chart_lines.append(
                                f"  value = {value_r}"
                            )
                            chart_lines.append(")")
                            if show_ci and _is_domain_ref(tr_name):
                                # 🔴 #2048 (e): a group's pooled values come several to a record,
                                # and the app's interval counts each record once (#1330) — over
                                # the items frame, whose rows are the records.
                                chart_lines.append(f"bar_items <- data[, {tr_name}, drop = FALSE]")
                                chart_lines.append(
                                    "bar_txt <- as.matrix(as.data.frame("
                                    f"lapply({_items_text_r(tr_name, 'bar_items', words)}, as.character),"
                                    " stringsAsFactors = FALSE))")
                                if numbers:
                                    chart_lines.append("bar_num <- as.matrix(.mm_num(bar_items))")
                                    chart_lines.append("bar_ok <- !is.na(bar_num)")
                                else:
                                    chart_lines.append("bar_ok <- !is.na(bar_txt)")
                                if bar_ev_r:
                                    chart_lines.append(
                                        f"bar_ok <- bar_ok & !matrix(.mm_is_excluded(bar_txt,"
                                        f" {bar_ev_r}), nrow = nrow(bar_txt))")
                                if mt == "mean":
                                    chart_lines.append("bar_ci <- .mm_record_mean(bar_num, bar_ok)")
                                else:
                                    pool_hit = (
                                        f"bar_num {r_op} {thresh}" if numbers else
                                        f"matrix(tolower(trimws(bar_txt)) %in% tolower({vals_r}),"
                                        " nrow = nrow(bar_txt))")
                                    chart_lines.append(
                                        f"bar_ci <- .mm_record_prop({pool_hit}, bar_ok)")
                                chart_lines.append("bar_data$ci_lower <- bar_ci$ci_lower")
                                chart_lines.append("bar_data$ci_upper <- bar_ci$ci_upper")
                            elif show_ci and mt == "mean":
                                # #2048 (e): the t interval, none below three values (`_ci_mean`).
                                chart_lines.append(
                                    "bar_se <- if (bar_n >= 3) qt(0.975, bar_n - 1) *"
                                    " sd(bar_vals) / sqrt(bar_n) else NA_real_")
                                chart_lines.append("bar_data$ci_lower <- bar_data$value - bar_se")
                                chart_lines.append("bar_data$ci_upper <- bar_data$value + bar_se")
                            elif show_ci:
                                # #2048 (e): Wilson's interval, none below two (`_ci_wilson`);
                                # `prop.test` uncorrected is that interval.
                                chart_lines.append(
                                    "bar_ci <- if (bar_n >= 2) suppressWarnings(prop.test("
                                    "bar_hit, bar_n, correct = FALSE))$conf.int * 100"
                                    " else c(NA_real_, NA_real_)")
                                chart_lines.append("bar_data$ci_lower <- bar_ci[1]")
                                chart_lines.append("bar_data$ci_upper <- bar_ci[2]")
                            aes_x = "label"

                        chart_lines.append("")
                        chart_lines.append(
                            'if (.mm_answered(bar_n,'
                            f' "{_escape_r_string(domain_label.get(tr_name, tr_name))}"))')
                        chart_lines.append(
                            f"ggplot(bar_data, aes(x = {aes_x}, y = value)) +"
                        )
                        chart_lines.append(
                            f"  geom_col(fill = mm_default_colors[1],"
                            f" width = {bar_size / 30:.2f}) +"
                        )
                        if show_ci:   # #2048 (e): every branch above writes the app's interval
                            chart_lines.append(
                                "  geom_errorbar(aes(ymin = ci_lower,"
                                " ymax = ci_upper), width = 0.2) +"
                            )
                        if ref_line is not None:
                            chart_lines.append(
                                f"  geom_hline(yintercept = {ref_line},"
                                ' linetype = "dashed", color = "#9ca3af") +'
                            )
                        if is_horiz:
                            chart_lines.append("  coord_flip() +")
                        if x_min is not None or x_max is not None:
                            lo = x_min if x_min is not None else "NA"
                            hi = x_max if x_max is not None else "NA"
                            chart_lines.append(
                                f"  scale_y_continuous(limits = c({lo}, {hi})) +"
                            )
                        y_title = "Percentage" if mt == "proportion" else "Mean"
                        labs_parts = ["x = NULL", f'y = "{y_title}"']
                        if title:
                            labs_parts.insert(
                                0, f'title = "{_escape_r_string(title)}"'
                            )
                        # #2048 (e): the subtitle, footnote and N the app prints with the chart,
                        # as the frequency arm writes them.
                        if subtitle:
                            labs_parts.append(f'subtitle = "{_escape_r_string(subtitle)}"')
                        foot = _escape_r_string(footnote) if footnote else ""
                        if show_n:
                            n_lead = f"{foot} N = " if foot else "N = "
                            labs_parts.append(f'caption = paste0("{n_lead}", bar_n)')
                        elif foot:
                            labs_parts.append(f'caption = "{foot}"')
                        chart_lines.append(
                            f"  labs({', '.join(labs_parts)}) +"
                        )
                        chart_lines.append(
                            f"  theme_minimal(base_size = {base_size})"
                        )

                    # #2043: a bar the script has no form for says so — it wrote only the
                    # `ggsave` comment below, with no plot and no word.
                    else:
                        chart_lines.append("# Not drawn: the script has no version of this chart.")

                slug = _slugify(pe_name, max_len=40)
                chart_lines.append(
                    f'# ggsave("{slug}.pdf", width = 8, height = 6)'
                )
                chart_lines.append("")

            # ---------- STACKED BAR (#12a) ----------
            elif chart_type == "stacked_bar" and mt == "frequency_distribution":
                # D57: excluded answers leave before each bar's table, so they leave its
                # percentage base too, as in the app. 🔴 #2048 (c): a bar is a variable's answers
                # or a variable group's pooled, as the app pools them — a group was dropped
                # ("no columns resolved" when it was the only one).
                sb_ev_r = _exclusion_vector_r(exclude_vals)
                chart_lines.append("sb_vars <- " + _r_string_vector(
                    [domain_label.get(t[1], t[1]) for t in targets]))
                chart_lines.append("sb_vals <- list(")
                for i, t in enumerate(targets):
                    sep = "," if i < len(targets) - 1 else ""
                    chart_lines.append(f"  {_values_kept_r(t[1], sb_ev_r, words, numbers=False)}{sep}")
                chart_lines.append(")")
                chart_lines.append(
                    "sb_long <- do.call(rbind, lapply(seq_along(sb_vals), function(i) {"
                )
                # #2170: as the heatmap's rows above.
                chart_lines.append("  rows <- .mm_rows(table(sb_vals[[i]]))")
                chart_lines.append(
                    "  rows <- rows[rep(.mm_answered(sum(rows$count), sb_vars[i]), nrow(rows)), ]")
                chart_lines.append("  data.frame(variable = rep(sb_vars[i], nrow(rows)),")
                chart_lines.append("             value = as.character(rows$value), count = rows$count,")
                chart_lines.append("             pct = rows$count / sum(rows$count) * 100,")
                chart_lines.append("             stringsAsFactors = FALSE)")
                chart_lines.append("}))")
                if hidden_responses:
                    hr_str = ", ".join(
                        f'"{_escape_r_string(v)}"' for v in hidden_responses
                    )
                    chart_lines.append(
                        f"sb_long <- sb_long[!(sb_long$value %in% c({hr_str})), ]"
                    )
                if sort_order == "custom" and custom_order:
                    co_str = ", ".join(
                        f'"{_escape_r_string(v)}"' for v in custom_order
                    )
                    chart_lines.append(
                        f"sb_long$value <- factor(sb_long$value,"
                        f" levels = c({co_str}))"
                    )
                y_field = "count" if display == "count" else "pct"
                y_label = '"Count"' if display == "count" else '"Percentage"'
                chart_lines.append("")
                chart_lines.append("if (nrow(sb_long) > 0)")
                chart_lines.append(
                    f"ggplot(sb_long, aes(x = variable, y = {y_field},"
                    " fill = value)) +"
                )
                chart_lines.append("  geom_col() +")
                chart_lines.append("  coord_flip() +")
                labs_parts = ["x = NULL", f"y = {y_label}", 'fill = "Response"']
                if title:
                    labs_parts.insert(0, f'title = "{_escape_r_string(title)}"')
                if subtitle:
                    labs_parts.append(f'subtitle = "{_escape_r_string(subtitle)}"')
                if footnote:
                    labs_parts.append(f'caption = "{_escape_r_string(footnote)}"')
                chart_lines.append(f"  labs({', '.join(labs_parts)}) +")
                chart_lines.append(f"  theme_minimal(base_size = {base_size})")
                slug = _slugify(pe_name, max_len=40)
                chart_lines.append(
                    f'# ggsave("{slug}.pdf", width = 8, height = 6)'
                )
                chart_lines.append("")

            # ---------- LINE CHART (#12a) ----------
            elif chart_type == "line":
                if mt != "mean":
                    # A proportion or frequency line falls back to the values already
                    # emitted in the metric section.
                    chart_lines.append(
                        f"# Line chart for metric_type '{_escape_r_string(str(mt))}' not plotted;"
                        " see the metric computation section for the values"
                    )
                    chart_lines.append("")
                    continue
                if grouped:   # every target a variable: `draws_groups`
                    # #2049: a category with no numbers has no mean in any group, so no points.
                    drawn = [t for t in targets if not _has_no_numbers(t[1])]
                    chart_lines.extend(
                        _no_mean_note(t[1]) for t in targets if t not in drawn)
                    if not drawn:
                        chart_lines.append("")
                        continue
                    cols_str = ", ".join(f'"{t[1]}"' for t in drawn)
                    chart_lines.append(f"line_cols <- c({cols_str})")
                    # #2163: the answers left out are looked for among each variable's words.
                    line_words = [words.of(t[1]) for t in drawn]
                    line_text = "data[[col]]"
                    if exclude_vals and line_words != [t[1] for t in drawn]:
                        chart_lines.append(
                            f"line_words <- setNames({_r_string_vector(line_words)}, line_cols)")
                        line_text = "data[[line_words[[col]]]]"
                    # #2031: the app's groups in its order, both groupings, its exclusions.
                    args = _grouped_args(grp_id, grp2_id, chart_groups, line_text,
                                         _exclusion_vector_r(exclude_vals))
                    chart_lines.append(
                        "line_data <- do.call(rbind, lapply(line_cols,"
                        " function(col) {"
                    )
                    chart_lines.append(f"  s <- .mm_group_summary(.mm_num(data[[col]], col), {args})")
                    chart_lines.append(
                        "  data.frame(variable = col, group = s$group,"
                        " value = s$mean, stringsAsFactors = FALSE)"
                    )
                    chart_lines.append("}))")
                    chart_lines.append(
                        "line_data$variable <- factor(line_data$variable,"
                        " levels = line_cols)"
                    )
                    chart_lines.append(
                        f"line_data$group <- factor(line_data$group, levels = {groups_vec})")
                    chart_lines.append("")
                    chart_lines.append(
                        "ggplot(line_data, aes(x = variable, y = value,"
                    )
                    chart_lines.append(
                        "                      color = group,"
                        " group = group)) +"
                    )
                    chart_lines.append("  geom_line() +")
                    chart_lines.append(f"  geom_point(size = {point_size}) +")
                else:
                    # 🔴 #2048 (a): each point is the app's mean — a variable's numbers or a
                    # group's pooled, less the chart's exclusions (`_values_kept_r`, the saved
                    # mean's helper); a category with no numbers has no mean, so no point
                    # (#2018's question). It read every answer, and left a group out unsaid.
                    line_ev_r = _exclusion_vector_r(exclude_vals)
                    labels = [domain_label.get(t[1], t[1]) for t in targets]
                    no_numbers = [any(_has_no_numbers(m) for m in (t[2] or [t[1]]))
                                  for t in targets]
                    for label, none in zip(labels, no_numbers):
                        if none:
                            chart_lines.append(_no_mean_note(label))
                    chart_lines.append("line_vars <- " + _r_string_vector(labels))
                    chart_lines.append("line_data <- data.frame(")
                    chart_lines.append(
                        "  variable = factor(line_vars, levels = unique(line_vars)),"
                    )
                    chart_lines.append("  value = c(")
                    for i, (t, none) in enumerate(zip(targets, no_numbers)):
                        sep = "," if i < len(targets) - 1 else ""
                        point = ("NA_real_" if none else
                                 f"mean({_values_kept_r(t[1], line_ev_r, words, numbers=True)}, na.rm = TRUE)")
                        chart_lines.append(f"    {point}{sep}")
                    chart_lines.append("  )")
                    chart_lines.append(")")
                    chart_lines.append("")
                    chart_lines.append(
                        "ggplot(line_data, aes(x = variable, y = value,"
                        " group = 1)) +"
                    )
                    chart_lines.append(
                        "  geom_line(color = mm_default_colors[1]) +"
                    )
                    chart_lines.append(
                        f"  geom_point(size = {point_size},"
                        " color = mm_default_colors[1]) +"
                    )
                if ref_line is not None:
                    chart_lines.append(
                        f"  geom_hline(yintercept = {ref_line},"
                        ' linetype = "dashed", color = "#9ca3af") +'
                    )
                labs_parts = ["x = NULL", 'y = "Mean"']
                if grouped:   # the legend names the grouping, as the frequency bar's does
                    labs_parts.append(f'color = "{_escape_r_string(_grouping_names(pe_cfg))}"')
                if title:
                    labs_parts.insert(0, f'title = "{_escape_r_string(title)}"')
                if subtitle:
                    labs_parts.append(f'subtitle = "{_escape_r_string(subtitle)}"')
                if footnote:
                    labs_parts.append(f'caption = "{_escape_r_string(footnote)}"')
                chart_lines.append(f"  labs({', '.join(labs_parts)}) +")
                chart_lines.append(f"  theme_minimal(base_size = {base_size})")
                slug = _slugify(pe_name, max_len=40)
                chart_lines.append(
                    f'# ggsave("{slug}.pdf", width = 8, height = 6)'
                )
                chart_lines.append("")

            else:
                chart_lines.append(
                    f"# Chart type '{chart_type}' with metric_type '{_escape_r_string(str(mt))}'"
                    " not yet supported for R export"
                )
                chart_lines.append("")

        except Exception as exc:
            chart_lines.append(
                f"# Error generating chart: {_escape_r_string(str(exc))}"
            )
            chart_lines.append("")

    if chart_lines:
        toc_sections.append("Charts")
        r_lines.append("# ---- Charts ----")
        # Shared color palettes
        r_lines.append("# Color palettes (from Mixed Measures)")
        r_lines.append(
            'mm_default_colors <- c("#3b82f6", "#8b5cf6", "#ec4899",'
            ' "#f97316", "#14b8a6", "#eab308", "#ef4444", "#22c55e",'
            ' "#6366f1", "#06b6d4", "#f43f5e", "#a855f7", "#f59e0b",'
            ' "#0ea5e9", "#84cc16", "#78716c")'
        )
        r_lines.append("")
        r_lines.extend(chart_lines)

    # Precision notes section
    has_analysis = bool(
        metric_lines or test_lines or rc_lines or xtab_lines or chart_lines
    )
    if has_analysis:
        toc_sections.append("Precision notes")
        r_lines.append("# ---- Precision notes ----")
        r_lines.append("# Mixed Measures computes statistics using Python (scipy, numpy).")
        r_lines.append("# Minor differences (typically 4th-6th decimal place) may occur vs R:")
        r_lines.append("#   - Welch's t-test: scipy.stats.ttest_ind vs R's t.test")
        r_lines.append("#   - Cronbach's alpha: custom implementation vs psych::alpha")
        r_lines.append("#   - Split-half: Spearman-Brown formula identical; minor float diffs")
        r_lines.append("#   - MCAR test: pooled pairwise covariance vs R naniar (different algorithm)")
        r_lines.append("#   - Rounding: Python uses banker's rounding; R >= 4.0 round-to-even")
        r_lines.append("# These differences do not affect substantive conclusions.")
        r_lines.append("#")
        r_lines.append(
            "# Only analyses saved as materials or explicitly created are included."
        )
        r_lines.append("# Unsaved ad-hoc analyses are not exported.")
        r_lines.append("#")
        r_lines.append(
            f'# Data exported: {now_utc.strftime("%Y-%m-%d %H:%M UTC")}'
        )
        for ds, _ in qualifying_datasets:
            ds_ts = ds.created_at.strftime("%Y-%m-%d") if ds.created_at else "unknown"
            r_lines.append(
                f"# Dataset '{_escape_r_string(ds.name)}' created: {ds_ts}"
            )
        r_lines.append("")

    # #1530 D95/D97 (1.5.9) — an export asked while blind leaves intercoder
    # agreement out (the Reliability tab is hidden while blind, and agreement is a
    # comparison WITH the colleagues' coding); the script says so where the
    # sections would stand, so an absent block is never mistaken for "no data".
    if agreement_left_out_for:
        r_lines.append("# ---- Inter-rater reliability: left out ----")
        r_lines.append(
            "# This export was made while blind mode was on, for the coding of "
            f"{_escape_r_string(', '.join(agreement_left_out_for))}."
        )
        r_lines.append(
            "# Intercoder agreement compares coders, so its sections are left out, as the"
        )
        r_lines.append(
            "# Reliability tab is hidden while blind. Reveal colleagues' work in the app"
        )
        r_lines.append("# (the reveal is logged) and export again to include them.")
        r_lines.append("")

    # Inter-rater reliability (Track J · J2-5, M-4). The FIRST inferential coding
    # statistic in the R export: per code, re-derive the tool's κ/α/% from a
    # coder×unit matrix CSV via the `irr` package, so the export reproduces the
    # numbers rather than restating them. Self-gated on the SAME condition as
    # compute_irr.available (≥2 roster coders with shared coding). Must precede the
    # package finalization below so `needs_irr` can pull in `irr`.
    if irr_coder_ids and len(irr_coder_ids) >= 2 and irr_per_code:
        needs_irr = True
        coder_cols_r = ", ".join(f'"coder_{cid}"' for cid in irr_coder_ids)
        toc_sections.append("Inter-rater reliability")
        r_lines.append("# ---- Inter-rater reliability (intercoder agreement) ----")
        r_lines.append("# Per code, over the coders who coded shared material (Option B")
        r_lines.append("# source-level engagement). Krippendorff's alpha (any n), plus Cohen's")
        r_lines.append("# kappa + percent agreement when exactly 2 coders. Reproduces the tool's IRR.")
        # #1333 / #1334 — what one UNIT (a row of the CSV) is, stated beside the
        # number it changes. The same coding gives a different alpha under each
        # basis, and a script that reproduces the figure without it reproduces
        # half the claim (the `set_basis` rule, code-sets.md §8).
        r_lines.append(f"# {_escape_r_string(UNIT_BASIS_SENTENCE[irr_unit_basis])}")
        r_lines.append(f"#   (unit_basis = {_escape_r_string(irr_unit_basis)}; the rating and code-set")
        r_lines.append("#   blocks below use the same units.)")
        # D18 — WHO was treated as a facilitator: the flag decides the units, and
        # the import sets it only for an "Interviewer" or "Facilitator" label.
        if irr_facilitator_speakers:
            r_lines.append(
                "#   Turns left out as a facilitator's: "
                f"{_escape_r_string(', '.join(irr_facilitator_speakers))}."
            )
        # #43 — the app reports confidence intervals on these coefficients and
        # this script does NOT recompute them. Said out loud rather than left to
        # inference: a researcher comparing the two would otherwise read the
        # absence as disagreement. Neither is cheap to reproduce faithfully here
        # — the alpha interval is a seeded bootstrap (a re-run under R's RNG
        # gives a DIFFERENT interval, which is worse than none), and the kappa
        # interval needs `psych`, which this section does not otherwise require.
        r_lines.append("# NOTE: the app also reports 95% confidence intervals on these")
        r_lines.append("#   coefficients. They are not recomputed here: alpha's is a seeded")
        r_lines.append("#   bootstrap over units (R's RNG would give a different one), and")
        r_lines.append("#   kappa's needs psych::cohen.kappa. The point estimates below are")
        r_lines.append("#   what this script reproduces.")
        # 🔴 #1325 (D39) — irr's complete-data branch is wrong for 3+ coders.
        # Written at EVERY call site rather than once as a function, because each
        # section is run on its own (by a researcher, and by the round-trip tests).
        r_lines.append("# NOTE: irr's kripp.alpha weights every pair of values 1, instead of")
        r_lines.append("#   1/(m - 1), whenever the matrix has NO missing cell, which is wrong")
        r_lines.append("#   for three or more coders (irr 0.84.1 and 0.85). A column of NA")
        r_lines.append("#   (cbind(t(m), NA)) forces its missing-data branch, which is")
        r_lines.append("#   Krippendorff's own computation; on data with a missing cell it")
        r_lines.append("#   changes nothing.")
        # 🔴 #1325 (D40) — the app's own reasons, read, never re-derived.
        r_lines.append("# NOTE: where the app reports NO coefficient this prints alpha=NA and the")
        r_lines.append("#   app's reason: insufficient_n (fewer than two passages coded by two")
        r_lines.append("#   or more coders; over one, alpha is 0 for any disagreement) or")
        r_lines.append("#   no_variance (nobody, or everybody, applied the code). irr_value is")
        r_lines.append("#   what kripp.alpha itself returns there, shown rather than hidden.")
        r_lines.append(f'irr_raw <- read_csv("{project_slug}_irr.csv", {_READ_CSV_NA})')
        r_lines.append(f"irr_coder_cols <- c({coder_cols_r})")
        r_lines.append(f"irr_reason <- {_r_reason_vector((irr_reasons or {}).get('per_code', {}))}")
        r_lines.append("for (cid in unique(irr_raw$code_id)) {")
        r_lines.append('  ckey <- sprintf("%.0f", cid)')
        r_lines.append("  rows_c <- irr_raw[irr_raw$code_id == cid, , drop = FALSE]")
        r_lines.append("  cname <- as.character(rows_c$code_name[1])")
        r_lines.append("  m <- as.matrix(rows_c[, irr_coder_cols, drop = FALSE])")
        r_lines.append('  storage.mode(m) <- "numeric"')
        r_lines.append("  why <- unname(irr_reason[ckey])")
        # The metric is the constant the app scored with, never a restated
        # literal — the rating block below uses a DIFFERENT one on purpose.
        r_lines.append(f'  a_irr <- kripp.alpha(cbind(t(m), NA), method = "{ALPHA_METRIC_NOMINAL}")$value')
        r_lines.append("  a <- if (is.na(why)) a_irr else NA")
        r_lines.append("  k <- NA; ag <- NA")
        r_lines.append("  if (ncol(m) == 2) {")
        r_lines.append("    dc <- m[stats::complete.cases(m), , drop = FALSE]")
        r_lines.append("    if (nrow(dc) > 0) {")
        r_lines.append("      if (is.na(why)) k <- kappa2(dc)$value")
        r_lines.append("      ag <- agree(dc)$value / 100")
        r_lines.append("    }")
        r_lines.append("  }")
        r_lines.append('  cat(sprintf("IRR\\tcode=%s\\talpha=%s\\tkappa=%s\\tagree=%s\\treason=%s\\tirr_value=%.6f\\tname=%s\\n",')
        r_lines.append('              ckey, ifelse(is.na(a), "NA", sprintf("%.6f", a)),')
        r_lines.append('              ifelse(is.na(k), "NA", sprintf("%.6f", k)),')
        r_lines.append('              ifelse(is.na(ag), "NA", sprintf("%.6f", ag)),')
        r_lines.append('              ifelse(is.na(why), "", why), a_irr, cname))')
        r_lines.append("}")
        r_lines.append("")

    # #35 — rating agreement. Per code that declares a scale, the coders' RATINGS
    # as a coder×unit matrix, scored on the INTERVAL metric (the declared scale
    # is an interval instrument — `services/reliability_basis.py`). Its own CSV
    # and its own loop: a rating matrix holds numbers on the code's scale, not
    # 0/1, and `kripp.alpha`'s `method` differs — the two must never share a
    # call. Gated on the same predicate as its CSV (`irr_magnitude` is already
    # narrowed to rated codes by the caller) so the file and the read_csv agree.
    if irr_coder_ids and len(irr_coder_ids) >= 2 and irr_magnitude:
        needs_irr = True
        coder_cols_r = ", ".join(f'"coder_{cid}"' for cid in irr_coder_ids)
        toc_sections.append("Rating agreement (magnitude coding)")
        r_lines.append("# ---- Rating agreement (magnitude coding) ----")
        r_lines.append("# Per code that declares a rating scale: Krippendorff's alpha over the")
        r_lines.append(f"# coders' RATINGS, scored on the {MAGNITUDE_ALPHA_METRIC} metric (a 3 and a 4")
        r_lines.append("# disagree less than a 3 and a 9). A blank cell means that coder did not")
        r_lines.append("# apply the code on that unit, or applied it unrated — neither is a")
        r_lines.append("# rating, so alpha is over units two or more coders both applied AND")
        r_lines.append("# rated. One alpha per code, never pooled: each code is its own")
        r_lines.append("# instrument with its own range. Reproduces the app's Reliability tab.")
        r_lines.append("# NOTE: as above, the app's confidence intervals are not recomputed here.")
        r_lines.append("# NOTE: as above, kripp.alpha is called through its missing-data branch")
        r_lines.append("#   (cbind(t(m), NA)), and alpha=NA carries the app's reason —")
        r_lines.append("#   insufficient_n (fewer than two passages rated by two or more coders)")
        r_lines.append("#   or no_variance (every compared rating identical) — beside irr_value.")
        r_lines.append(f'irr_mag_raw <- read_csv("{project_slug}_irr_magnitude.csv", {_READ_CSV_NA})')
        r_lines.append(f"irr_mag_coder_cols <- c({coder_cols_r})")
        r_lines.append(f"irr_mag_reason <- {_r_reason_vector((irr_reasons or {}).get('magnitude', {}))}")
        r_lines.append("for (cid in unique(irr_mag_raw$code_id)) {")
        r_lines.append('  ckey <- sprintf("%.0f", cid)')
        r_lines.append("  rows_c <- irr_mag_raw[irr_mag_raw$code_id == cid, , drop = FALSE]")
        r_lines.append("  cname <- as.character(rows_c$code_name[1])")
        r_lines.append("  m <- as.matrix(rows_c[, irr_mag_coder_cols, drop = FALSE])")
        r_lines.append('  storage.mode(m) <- "numeric"')
        r_lines.append("  why <- unname(irr_mag_reason[ckey])")
        r_lines.append(f'  a_irr <- kripp.alpha(cbind(t(m), NA), method = "{MAGNITUDE_ALPHA_METRIC}")$value')
        r_lines.append("  a <- if (is.na(why)) a_irr else NA")
        r_lines.append('  cat(sprintf("IRR_MAGNITUDE\\tcode=%s\\talpha=%s\\treason=%s\\tirr_value=%.6f\\tname=%s\\n",')
        r_lines.append('              ckey, ifelse(is.na(a), "NA", sprintf("%.6f", a)),')
        r_lines.append('              ifelse(is.na(why), "", why), a_irr, cname))')
        r_lines.append("}")
        r_lines.append("")

    # Row 48 / #995 — code-set agreement. One α per SET: the k-valued nominal
    # figure a content analyst came for, where the per-code block above reports
    # each member as a separate 0/1 indicator.
    #
    # 🔴 **THE CELLS ARE CODE IDS AND THERE IS NO `factor()` — the filed entry
    # assumed one and that premise is REFUTED BY MEASUREMENT.** #995 reads "a set
    # is a FACTOR in R, and #402's rule is that a factor's `levels` must live in
    # the same space as the CSV cell", and concluded that the level space and the
    # sentinel's spelling both had to be decided first. Measured against R 4.3.3 /
    # irr 0.85 on a three-value set with `SET_NONE` present: `kripp.alpha` scores
    # NOMINALLY by value IDENTITY, so a numeric matrix reproduces the app exactly
    # (0.3624161074 both sides; κ and % agreement likewise), and the factor route
    # returns the SAME number — it is not wrong, it is unnecessary, and it would
    # import #402's silent-NA hazard for nothing. The two IRR blocks above already
    # do exactly this; this is the third instance of one pattern, not a new one.
    # ⚠️ **`SET_NONE` (-1) needs no escaping either**, because `codes.id` is a
    # positive autoincrement — which is the documented reason the sentinel is
    # negative (the internal design notes), so it can never collide.
    if irr_coder_ids and len(irr_coder_ids) >= 2 and irr_code_sets:
        needs_irr = True
        coder_cols_r = ", ".join(f'"coder_{cid}"' for cid in irr_coder_ids)
        toc_sections.append("Code-set agreement (one variable, k values)")
        r_lines.append("# ---- Code-set agreement (one variable, k values) ----")
        r_lines.append("# A code SET is a mutually exclusive group of codes read as ONE")
        r_lines.append("# nominal variable, so it gets ONE k-valued alpha rather than k binary")
        r_lines.append("# ones. Cells are the chosen member's code id; -1 is the real value")
        r_lines.append('# "none of these"; a blank is no comparable choice by that coder (they')
        r_lines.append("# never engaged the source, or hold two values of the set at once,")
        r_lines.append("# which is a contradiction this tool counts rather than resolves).")
        # 🔴 The BASIS rides the export because the flag changes the DENOMINATOR:
        # the same coders on the same coding give a different alpha under the two
        # readings, and nothing in the figure says which. The twelfth stated-basis
        # member (the internal design notes) — a script that reproduces the
        # number and drops the basis has reproduced only half the claim.
        r_lines.append("# `set_basis` states what a blank MEANS for that set, and it changes")
        r_lines.append(f"#   the number: {SET_BASIS_EXHAUSTIVE_WITH_MISSING} = a blank is missing data")
        r_lines.append(f"#   (dropped), {SET_BASIS_INCLUSIVE_WITH_NONE} = -1 is a value and counts.")
        r_lines.append("# NEVER pooled into the overall alpha above: two instruments, one")
        r_lines.append("# coefficient is dishonest. The app shows this as its own table.")
        r_lines.append("# NOTE: as above, the app's confidence intervals are not recomputed here.")
        # 🔴 #1325 (D40) — this block used to SAY it diverged (it printed
        # kripp.alpha's 1.0 where the app declines a set with no variance, with a
        # note that the app's reason was the honest one). It now prints the app's
        # reason, READ from `irr.set_undefined_reason`'s decision — still never a
        # second implementation of the vocabulary (#995's rule) — with irr's own
        # value beside it.
        r_lines.append("# NOTE: as above, kripp.alpha is called through its missing-data branch")
        r_lines.append("#   (cbind(t(m), NA)), and alpha=NA carries the app's reason —")
        r_lines.append("#   insufficient_n (fewer than two comparable passages) or no_variance")
        r_lines.append("#   (every comparable passage took one value) — beside irr_value.")
        r_lines.append(f'irr_set_raw <- read_csv("{project_slug}_irr_code_sets.csv", {_READ_CSV_NA})')
        r_lines.append(f"irr_set_coder_cols <- c({coder_cols_r})")
        r_lines.append(f"irr_set_reason <- {_r_reason_vector((irr_reasons or {}).get('sets', {}))}")
        r_lines.append("for (sid in unique(irr_set_raw$set_id)) {")
        r_lines.append('  skey <- sprintf("%.0f", sid)')
        r_lines.append("  rows_s <- irr_set_raw[irr_set_raw$set_id == sid, , drop = FALSE]")
        r_lines.append("  sname <- as.character(rows_s$set_label[1])")
        r_lines.append("  sbasis <- as.character(rows_s$set_basis[1])")
        r_lines.append("  m <- as.matrix(rows_s[, irr_set_coder_cols, drop = FALSE])")
        r_lines.append('  storage.mode(m) <- "numeric"')
        r_lines.append("  why <- unname(irr_set_reason[skey])")
        # The metric is the constant the app scored with, never a restated literal
        # — and a set α must stay NOMINAL: an ordered metric would sort "none of
        # these" below every code id as though the identifiers meant something.
        r_lines.append(f'  a_irr <- kripp.alpha(cbind(t(m), NA), method = "{ALPHA_METRIC_NOMINAL}")$value')
        r_lines.append("  a <- if (is.na(why)) a_irr else NA")
        r_lines.append("  k <- NA; ag <- NA")
        r_lines.append("  if (ncol(m) == 2) {")
        r_lines.append("    dc <- m[stats::complete.cases(m), , drop = FALSE]")
        r_lines.append("    if (nrow(dc) > 0) {")
        r_lines.append("      if (is.na(why)) k <- kappa2(dc)$value")
        r_lines.append("      ag <- agree(dc)$value / 100")
        r_lines.append("    }")
        r_lines.append("  }")
        r_lines.append('  cat(sprintf("IRR_CODE_SET\\tset=%s\\talpha=%s\\tkappa=%s\\tagree=%s\\treason=%s\\tirr_value=%.6f\\tbasis=%s\\tname=%s\\n",')
        r_lines.append('              skey, ifelse(is.na(a), "NA", sprintf("%.6f", a)),')
        r_lines.append('              ifelse(is.na(k), "NA", sprintf("%.6f", k)),')
        r_lines.append('              ifelse(is.na(ag), "NA", sprintf("%.6f", ag)),')
        r_lines.append('              ifelse(is.na(why), "", why), a_irr, sbasis, sname))')
        r_lines.append("}")
        r_lines.append("")

    # Update required_packages based on analysis section flags
    if needs_dplyr:
        required_packages.append("dplyr")
    if needs_psych:
        required_packages.append("psych")
    if needs_ggplot2:
        required_packages.append("ggplot2")
    if needs_irr:
        required_packages.append("irr")
    pkgs_str = ", ".join(f'"{p}"' for p in required_packages)
    r_lines[pkg_line_index] = f"required_packages <- c({pkgs_str})"

    # Notes
    all_notes = []
    for ds_name in skipped_datasets:
        all_notes.append(
            f"# Dataset '{_escape_r_string(ds_name)}' skipped: no qualifying columns"
        )
    all_notes.extend(script_notes)
    if na_blanked_count:
        all_notes.append(
            f"# {na_blanked_count} recognized non-response value(s) "
            '("N/A", "Don\'t know", refusal labels) exported as missing — '
            "matching how the app's analyses treat them (#381/#384)"
        )

    if all_notes:
        toc_sections.append("Notes")
        r_lines.append("# ---- Notes ----")
        r_lines.extend(all_notes)
        r_lines.append("")

    # Codebook (qualitative codes & categories)
    qual_codes = db.query(Code).filter(Code.project_id == project.id).order_by(Code.numeric_id).all()
    if qual_codes:
        r_chain_map, _, r_categories = _build_category_tree_and_chains(db, project.id)

        # Build code counts per category
        code_seg_counts: dict[int, int] = {}
        if qual_codes:
            seg_count_rows = db.query(
                CodeApplication.code_id, code_usage_count_expr()
            ).outerjoin(
                Segment, CodeApplication.segment_id == Segment.id
            ).filter(
                CodeApplication.code_id.in_([c.id for c in qual_codes]),
                non_consensus_filter(),
                visible_target_filter(),  # #500
            ).group_by(CodeApplication.code_id).all()
            code_seg_counts = dict(seg_count_rows)

        toc_sections.append("Codebook (qualitative codes & categories)")
        r_lines.append("# ---- Codebook (qualitative codes & categories) ----")

        if r_categories:
            # Build children map for hierarchical display
            r_children_map: dict[int | None, list] = defaultdict(list)
            for cat in r_categories:
                r_children_map[cat.parent_id].append(cat)

            # Build cat→codes map
            cat_codes_map: dict[int | None, list] = defaultdict(list)
            for code in qual_codes:
                if not code.is_universal:
                    cat_codes_map[code.category_id].append(code)

            def write_category_tree(parent_id, indent_level):
                for cat in r_children_map.get(parent_id, []):
                    indent = "#   " + "    " * indent_level
                    cat_total = sum(
                        code_seg_counts.get(c.id, 0)
                        for c in cat_codes_map.get(cat.id, [])
                    )
                    # #511: these are USAGE counts (facilitator-included, and
                    # dataset-value/response targets count) — label them per
                    # the #500 wording, never "seg"/"segments", which is the
                    # Codebook view's different (facilitator-excluded) figure.
                    # 🔴 #1468: a name is text from a file (`.qdc` keeps `&#10;`
                    # as a real newline) — a newline here ended the comment.
                    r_lines.append(f"{indent}{_escape_r_string(cat.name)} ({cat_total} uses)")
                    for code in cat_codes_map.get(cat.id, []):
                        uses = code_seg_counts.get(code.id, 0)
                        r_lines.append(
                            f"{indent}    - {_escape_r_string(code.name)} ({uses} uses)"
                        )
                    write_category_tree(cat.id, indent_level + 1)

            write_category_tree(None, 0)

        # Universal codes
        universals = [c for c in qual_codes if c.is_universal]
        if universals:
            r_lines.append("#   Universal Codes:")
            for code in universals:
                uses = code_seg_counts.get(code.id, 0)
                r_lines.append(f"#       - {_escape_r_string(code.name)} ({uses} uses)")

        # Uncategorized codes
        uncategorized = [c for c in qual_codes if not c.is_universal and c.category_id is None]
        if uncategorized:
            r_lines.append("#   Uncategorized:")
            for code in uncategorized:
                uses = code_seg_counts.get(code.id, 0)
                r_lines.append(f"#       - {_escape_r_string(code.name)} ({uses} uses)")

        r_lines.append("")

    # Insert TOC after header block
    if toc_sections:
        toc_block = ["# Table of contents:"]
        for sec_name in toc_sections:
            toc_block.append(f"#   - {sec_name}")
        toc_block.append("#")
        toc_block.append("")
        for i, line in enumerate(toc_block):
            r_lines.insert(toc_insert_index + i, line)

    # Assemble R script. NO UTF-8 BOM (#363): a leading BOM makes R fail to
    # parse the script ("unexpected input in '\ufeff'") under `R -f script.R`
    # / Rscript. (The BOM is still written on the companion .csv, where Excel
    # benefits from it and R's read_csv strips it.)
    r_script = "\n".join(r_lines) + "\n"

    return r_script


@router.get("/r-data")
def export_r_data(
    project_id: int,
    # #1530 D98 (1.5.9) — bare default; the Export dialog sends it while blind.
    coder_ids: str | None = None,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Export analysis-ready data as a ZIP containing a CSV data matrix and
    a companion R script with factor levels, variable labels, and domain groupings.

    #1530 D95/D97: with ``coder_ids`` narrower than the coders who engaged the
    shared material, the three intercoder-agreement files and their R sections are
    left out (`setup.R` says so where they stand) and the archive's NAME ends
    ``_coder-<name>``. The data CSV holds no coding, but the participant table's
    rating columns combine every coder's ratings, so a scope that leaves out a
    coder whose ratings the table can carry leaves them out too, and `setup.R`
    says how many (#1608, D198); the codebook comment keeps every coder's usage
    counts, as the Codebook page does (#454)."""

    # ── Step 1: Validate & load metadata ─────────────────────────────────
    project = _get_project_or_404(db, project_id, user.id)
    scope = parse_int_list(coder_ids)

    datasets = (
        db.query(Dataset)
        .filter(Dataset.project_id == project_id)
        .options(
            selectinload(Dataset.columns).selectinload(DatasetColumn.recode_definitions),
            selectinload(Dataset.columns).joinedload(DatasetColumn.equivalence_group),
        )
        .order_by(Dataset.name)
        .all()
    )

    if not datasets:
        raise HTTPException(status_code=400, detail="No datasets found for this project.")

    # Filter qualifying columns per dataset
    qualifying_datasets: list[tuple] = []
    skipped_datasets: list[str] = []
    ratings_left_out = 0
    withheld_all: set[int] = set()  # #1615
    for ds in datasets:
        # #1608 — while blind, the participant table's rating columns stay out.
        withheld = withheld_rating_column_ids(db, ds, scope)
        ratings_left_out += len(withheld)
        withheld_all |= withheld
        qual_cols = [c for c in ds.columns
                     if c.column_type in _R_EXPORT_TYPES and c.id not in withheld]
        if qual_cols:
            qual_cols.sort(key=lambda c: (c.display_order or 999999, c.sequence_order))
            qualifying_datasets.append((ds, qual_cols))
        else:
            skipped_datasets.append(ds.name)

    if not qualifying_datasets:
        raise HTTPException(
            status_code=400,
            detail="No exportable data found. Project must have at least one dataset "
                   "with ordinal, nominal, binary, numeric, percentage, or demographic columns.",
        )

    # ── Step 2: Detect participant linkage ────────────────────────────────
    has_participants = (
        db.query(DatasetRow.id)
        .join(Dataset, DatasetRow.dataset_id == Dataset.id)
        .filter(Dataset.project_id == project_id, DatasetRow.participant_id != None)
        .limit(1)
        .first()
    ) is not None

    # ── Step 3: Build column name map ────────────────────────────────────
    is_multi_dataset = len(qualifying_datasets) > 1
    # #556c: seed the uniqueness pool with the CSV's fixed headers (written at
    # `header = ["record_id", "dataset"]` + the participant pair below). Without
    # this, a column whose code/name slugifies to one of them emits a DUPLICATE
    # header — and R then attaches the `col_character()` read spec to the wrong
    # column, silently voiding #533's leading-zeros guarantee for the join key.
    # Seeded unconditionally (not gated on `has_participants`) so a column's R
    # name doesn't change identity depending on whether participants happen to
    # be linked. Needs a hand-edited column code to collide — CSV/xlsx
    # auto-assign C00N and .sav puts the SPSS name in column_name — so this is a
    # pre-existing hole #533 pointed at, not a live bug on shipped imports.
    used_names: set[str] = {"record_id", "dataset", "participant_id", "participant_role"}

    col_meta: dict[int, dict] = {}  # col_id → {r_name, col, dataset, is_demographic}
    demographic_col_ids: list[int] = []
    item_col_ids: list[int] = []

    for ds, cols in qualifying_datasets:
        ds_slug = _dataset_r_prefix(ds.name)
        for col in cols:
            if col.column_code:
                base = _make_r_identifier(col.column_code)
            elif col.column_name:
                base = _make_r_identifier(col.column_name)
            else:
                base = _make_r_identifier(col.column_text)

            if is_multi_dataset:
                r_name = f"{ds_slug}__{base}"
            else:
                r_name = base

            r_name = _unique_r_name(r_name, used_names)

            is_demo = col.column_type == ColumnType.DEMOGRAPHIC
            col_meta[col.id] = {
                "r_name": r_name,
                "col": col,
                "dataset": ds,
                "is_demographic": is_demo,
            }
            if is_demo:
                demographic_col_ids.append(col.id)
            else:
                item_col_ids.append(col.id)

    all_qualifying_col_ids = demographic_col_ids + item_col_ids

    # #533: identifier columns ride along as plain character ID columns (join
    # keys for external data). Deliberately NOT in _R_EXPORT_TYPES / col_meta —
    # nothing downstream (factor conversion, labels, stats, domain membership)
    # can reference them; the export emits their raw values plus a
    # col_character() read spec so R can't numeric-guess "007" into 7.
    identifier_cols: list[dict] = []
    for ds, _cols in qualifying_datasets:
        ds_slug = _dataset_r_prefix(ds.name)
        id_cols = [c for c in ds.columns if c.column_type == ColumnType.IDENTIFIER]
        id_cols.sort(key=lambda c: (c.display_order or 999999, c.sequence_order))
        for col in id_cols:
            if col.column_code:
                base = _make_r_identifier(col.column_code)
            elif col.column_name:
                base = _make_r_identifier(col.column_name)
            else:
                base = _make_r_identifier(col.column_text)
            r_name = f"{ds_slug}__{base}" if is_multi_dataset else base
            r_name = _unique_r_name(r_name, used_names)
            identifier_cols.append({"r_name": r_name, "col": col})

    # ── Step 4: Load domain metrics & scores ─────────────────────────────
    # Each group's scale score, ONE per group (#1177). Every ungrouped aggregate
    # used to qualify, so a lookalike (the aggregate with some answers excluded)
    # was written as `<group>_score_2` — a second "score" for the same group.
    domain_metrics = sorted(
        scale_score_metrics(db, project_id).values(), key=lambda m: m.id,
    )
    # #1615 — a variable group holding a withheld rating column: its stored scale score
    # was computed over every coder's ratings, so it leaves the data CSV with them, and
    # the script does not rebuild it over the items that remain (the app's number and
    # the script's would silently differ). Every saved analysis reading one goes too.
    # Judged by the analysis doors' ONE rule (`rating_withholding.domain`: any member).
    withholding = rating_withholding(db, project_id, scope) if withheld_all else None
    rating_groups = frozenset(
        did for (did,) in db.query(AnalysisDomain.id).filter(AnalysisDomain.project_id == project_id)
        if withholding is not None and withholding.domain(db, did)
    ) if withholding else frozenset()
    domain_metrics = [m for m in domain_metrics if m.input_source_id not in rating_groups]

    domain_score_cols: list[dict] = []
    domain_metric_ids: list[int] = []

    if domain_metrics:
        domain_ids = [m.input_source_id for m in domain_metrics]
        domain_rows = (
            db.query(AnalysisDomain.id, AnalysisDomain.name)
            .filter(AnalysisDomain.id.in_(domain_ids))
            .all()
        )
        domain_name_map = {did: dname for did, dname in domain_rows}

        for m in domain_metrics:
            dname = domain_name_map.get(m.input_source_id, f"domain_{m.input_source_id}")
            r_name = _unique_r_name(_score_column_base(dname), used_names)

            domain_score_cols.append({
                "metric_id": m.id,
                # #1371: the script finds a group's score column by THIS, never
                # by re-deriving a name from the group's.
                "domain_id": m.input_source_id,
                "r_name": r_name,
                "domain_name": dname,
                # #1229: read here, where the metric is in hand, for the script's notes.
                "stale": bool(m.stale),
            })
            domain_metric_ids.append(m.id)

    # Batch-load row scores
    score_pivot: dict[int, dict[int, float | None]] = defaultdict(dict)
    if domain_metric_ids:
        scores = (
            db.query(
                RowScore.dataset_row_id,
                RowScore.metric_definition_id,
                RowScore.score,
            )
            .filter(RowScore.metric_definition_id.in_(domain_metric_ids))
            .all()
        )
        for row_id, metric_id, score in scores:
            score_pivot[row_id][metric_id] = score

    # 🔴 **A SCORE COLUMN WITH NO `RowScore` ROWS EMITS AN ALL-`NA` VARIABLE, SILENTLY
    # (#958 §6).** `factor()`'s NA trap one layer up (#765): the script runs green, the
    # column is present, and the variable is simply absent from every analysis built on
    # it. The section below already says so when there are no domain metrics AT ALL; this
    # is the other case, and it is the NORMAL state of a freshly imported project now that
    # the archive no longer carries derived per-record scores.
    #
    # ⚠️ The column is still emitted. Dropping it would change the data frame's SHAPE
    # between two exports of the same project, which is worse for reproducibility than an
    # NA column the notes explain.
    scored_metric_ids = {mid for cols in score_pivot.values() for mid in cols}
    for dsc in domain_score_cols:
        dsc["has_scores"] = dsc["metric_id"] in scored_metric_ids

    # ── Step 5: Load row data ────────────────────────────────────────────
    qualifying_ds_ids = [ds.id for ds, _ in qualifying_datasets]

    if has_participants:
        rows = (
            db.query(DatasetRow, Participant.identifier, Participant.role)
            .outerjoin(Participant, DatasetRow.participant_id == Participant.id)
            .filter(DatasetRow.dataset_id.in_(qualifying_ds_ids))
            .order_by(DatasetRow.dataset_id, DatasetRow.id)
            .all()
        )
        row_data = [(r, pid, prole) for r, pid, prole in rows]
    else:
        rows_q = (
            db.query(DatasetRow)
            .filter(DatasetRow.dataset_id.in_(qualifying_ds_ids))
            .order_by(DatasetRow.dataset_id, DatasetRow.id)
            .all()
        )
        row_data = [(r, None, None) for r in rows_q]

    ds_by_id = {ds.id: ds for ds, _ in qualifying_datasets}

    # Batch-load all values for qualifying columns (+ #533 identifier columns)
    value_load_col_ids = all_qualifying_col_ids + [m["col"].id for m in identifier_cols]
    value_pivot: dict[int, dict[int, tuple]] = defaultdict(dict)
    if value_load_col_ids:
        values = (
            db.query(
                DatasetValue.row_id,
                DatasetValue.column_id,
                DatasetValue.value_text,
                DatasetValue.value_numeric,
            )
            .filter(DatasetValue.column_id.in_(value_load_col_ids))
            .all()
        )
        for resp_id, col_id, vtext, vnum in values:
            value_pivot[resp_id][col_id] = (vtext, vnum)

    # ── Step 6: Load domain member mappings ──────────────────────────────
    # `domain_members_map` is the flat list (dom_id → [r_name, ...]) used by
    # the all-up colMeans aggregation. `domain_members_by_dataset_map` (#293)
    # is a parallel structure grouped by dataset name so cross-dataset
    # aggregations can emit a per-dataset breakdown alongside the all-up
    # aggregate. Single-dataset domains have a single entry in the grouped map.
    domain_members_map: dict[int, list[str]] = defaultdict(list)
    domain_members_by_dataset_map: dict[int, dict[str, list[str]]] = defaultdict(
        lambda: defaultdict(list)
    )
    if domain_metrics:
        metric_domain_ids = [m.input_source_id for m in domain_metrics]
        if metric_domain_ids:
            members = (
                db.query(AnalysisDomainMember.domain_id, AnalysisDomainMember.member_id)
                .filter(
                    AnalysisDomainMember.domain_id.in_(metric_domain_ids),
                    AnalysisDomainMember.member_type == "column",
                )
                .all()
            )
            for dom_id, member_id in members:
                if member_id in col_meta and dom_id not in rating_groups:  # #1615
                    meta = col_meta[member_id]
                    domain_members_map[dom_id].append(meta["r_name"])
                    domain_members_by_dataset_map[dom_id][meta["dataset"].name].append(
                        meta["r_name"]
                    )

    # ── Step 7: Load equivalence group data (multi-dataset only) ─────────
    equiv_groups: list[dict] = []
    if is_multi_dataset:
        eq_groups = (
            db.query(EquivalenceGroup)
            .filter(EquivalenceGroup.project_id == project_id)
            .options(selectinload(EquivalenceGroup.columns))
            .all()
        )
        for eg in eq_groups:
            r_names = []
            for q in eg.columns:
                if q.id in col_meta:
                    r_names.append(col_meta[q.id]["r_name"])
            if len(r_names) > 1:
                equiv_groups.append({"label": eg.label, "r_names": r_names})

    # ── Step 7.5: Load analysis data for R export ──────────────────────
    # Broaden domain lookup to all domains (not just metric-referenced)
    all_domain_rows = (
        db.query(AnalysisDomain.id, AnalysisDomain.name)
        .filter(AnalysisDomain.project_id == project_id)
        .all()
    )
    all_domain_name_map: dict[int, str] = {did: dname for did, dname in all_domain_rows}
    all_domain_ids = [did for did, _ in all_domain_rows]

    all_domain_members_map: dict[int, list[str]] = defaultdict(list)
    all_domain_members_by_dataset_map: dict[int, dict[str, list[str]]] = defaultdict(
        lambda: defaultdict(list)
    )
    if all_domain_ids:
        all_dom_member_rows = (
            db.query(AnalysisDomainMember.domain_id, AnalysisDomainMember.member_id)
            .filter(
                AnalysisDomainMember.domain_id.in_(all_domain_ids),
                AnalysisDomainMember.member_type == "column",
            )
            .all()
        )
        for adm_dom_id, adm_member_id in all_dom_member_rows:
            if adm_member_id in col_meta and adm_dom_id not in rating_groups:  # #1615
                meta = col_meta[adm_member_id]
                all_domain_members_map[adm_dom_id].append(meta["r_name"])
                all_domain_members_by_dataset_map[adm_dom_id][meta["dataset"].name].append(
                    meta["r_name"]
                )

    # Human-origin metrics (explicitly created, not auto quick-compute)
    human_metrics = (
        db.query(MetricDefinition)
        .filter(
            MetricDefinition.project_id == project_id,
            MetricDefinition.origin == "human",
        )
        .all()
    )
    human_metric_labels = (
        resolve_input_source_labels(db, human_metrics) if human_metrics else {}
    )

    # Statistical tests with computed results
    stat_tests = (
        db.query(StatisticalTest)
        .filter(
            StatisticalTest.project_id == project_id,
            StatisticalTest.result_data != None,  # noqa: E711
        )
        .all()
    )
    # #1615 — α over a rating group's REMAINING items is not the app's α (the section
    # reads its members itself). A test over a metric needs the metric's columns, so the
    # withheld ones already skip it below ("could not resolve").
    stat_tests = [st for st in stat_tests
                  if not (st.test_type in ("cronbachs_alpha", "split_half")
                          and st.target_id in rating_groups)]

    # Quantitative materials (skip qual_ prefixed)
    r_materials = (
        db.query(Material)
        .join(MaterialCollection, Material.collection_id == MaterialCollection.id)
        .filter(MaterialCollection.project_id == project_id)
        .order_by(Material.display_order)
        .all()
    )
    quant_materials = [
        m for m in r_materials if not m.material_type.startswith("qual_")
    ]

    # Inter-rater reliability matrices (Track J · J2-5, M-4) — no `coder_ids`
    # filter (a visibility filter must never change a reliability statistic); the
    # exported R re-derives κ/α/% from these. Gated below on the same condition as
    # compute_irr.available.
    from ..services.irr import (
        binary_undefined_reason,
        build_irr_matrices,
        facilitator_turn_disclosure,
        set_undefined_reason,
        valued_undefined_reason,
    )
    # ⚠️ #829 added two trailing values (the selectable source set and the scope's
    # engaged coders). The export is deliberately POOLED — it emits what it has
    # always emitted (#402, test_export_r_irr.py) — so it takes no `source` and
    # discards the first. #35 added a sixth: the per-scaled-code RATING matrices.
    #
    # ⚠️ Row 48 added a SEVENTH — the code-set matrices — emitted since #995.
    #
    # ✅ **A set member's binary matrix is STILL in `irr_per_code` and must stay
    # there.** `build_irr_matrices` reports every code and `compute_irr` decides
    # what its TABLE shows, so the app's screen narrowed and this export did not;
    # the set block is an ADDITION beside them, never a replacement.
    #
    # #1333 / #1334 — the export counts the units the Reliability tab counts by
    # default, and the script SAYS which (`irr_unit_basis` reaches the R block),
    # and — D18 — whose turns were left out as a facilitator's.
    irr_unit_basis = DEFAULT_RELIABILITY_UNIT_BASIS
    (
        irr_roster, irr_code_names, irr_per_code_all, irr_selectable, irr_scope_coders,
        irr_magnitude_all, irr_code_sets_all,
    ) = build_irr_matrices(db, project_id, unit_basis=irr_unit_basis)
    irr_facilitator_speakers = (
        facilitator_turn_disclosure(db, project_id, irr_roster, irr_selectable).speakers
        if unit_basis_excludes_facilitator_turns(irr_unit_basis) else None
    )
    # 🔴 #1039 (h) — ONE COLUMN PER CODER WHO WORKED THE SHARED MATERIAL, never one
    # per coder on the install. The matrices are as wide as the roster, and the
    # roster is the INSTALL's people (`gather_coder_applications`), so a third
    # person who never opened this project made every matrix three wide: the R
    # block's `ncol(m) == 2` was false and it printed NA for κ and % agreement
    # where the app — which asks how many coders the SCOPE engaged
    # (`compute_irr`'s `pair_idx`) — showed both. Dropping those columns is
    # LOSSLESS: a coder outside the scope engaged no source in it, so Option B gave
    # them a blank in every cell (`test_export_r_irr.py` asserts it). With this,
    # `ncol(m) == 2` asks exactly what the app asks.
    keep = [i for i, cid in enumerate(irr_roster) if cid in irr_scope_coders]
    irr_coder_ids = [irr_roster[i] for i in keep]
    # #1530 D98 — a blind export's scope is narrower than the coders the agreement
    # would compare: every agreement file and section then goes. An empty column set
    # closes all three gates below (`len(irr_coder_ids) >= 2`) at once, so no file
    # can be emitted while its section is not, or the reverse.
    agreement_left_out_for = None
    if scope and not set(irr_coder_ids) <= set(scope):
        agreement_left_out_for = coder_scope_names(db, scope)
        irr_coder_ids = []

    def _scope_columns(rows):
        return [[row[i] for i in keep] for row in rows]

    irr_per_code = {code_id: _scope_columns(rows) for code_id, rows in irr_per_code_all.items()}
    # A scaled code nobody has rated yet has an all-blank matrix, which is not
    # a coefficient R can compute; the app reports it as coverage (0 rated).
    # Narrowed ONCE, here, so the CSV and the R block that reads it agree.
    irr_magnitude = {
        code_id: {**entry, "rows": _scope_columns(entry["rows"])}
        for code_id, entry in irr_magnitude_all.items() if entry["n_rated"] > 0
    }
    # A one-value set is a binary code wearing a costume — `compute_irr` refuses
    # it as `degenerate`, and a reproducibility script emitting a coefficient over
    # a single-valued "variable" would be emitting a non-statistic. Narrowed ONCE,
    # here, for the same reason as the ratings above: so the CSV and the R block
    # that reads it cannot disagree about which sets exist.
    # ⚠️ This is the ONLY definedness question answered here. `no_variance` and
    # `insufficient_n` are `compute_irr`'s to report and are deliberately NOT
    # re-derived — a second implementation of that vocabulary is the drift.
    irr_code_sets = {
        set_id: {**entry, "rows": _scope_columns(entry["rows"])}
        for set_id, entry in irr_code_sets_all.items()
        if len(entry["members"]) >= 2
    }
    # #1325 (D40) — …which is why they are ASKED here, of the very functions
    # `compute_irr` decides with, on the same matrices: the script then prints the
    # app's reason beside irr's raw value instead of a number the app declines.
    # (Dropping the unengaged coders' all-blank columns changes no comparable
    # count and no value, so the answer is the app's.)
    irr_reasons = {
        "per_code": {
            cid: r for cid, rows in irr_per_code.items()
            if (r := binary_undefined_reason(rows)) is not None
        },
        "magnitude": {
            cid: r for cid, e in irr_magnitude.items()
            if (r := valued_undefined_reason(e["rows"])) is not None
        },
        "sets": {
            sid: r for sid, e in irr_code_sets.items()
            if (r := set_undefined_reason(e["rows"], len(e["members"]))) is not None
        },
    }

    # ── Step 8: Assemble CSV ─────────────────────────────────────────────
    csv_output = io.StringIO()
    csv_output.write("\ufeff")  # UTF-8 BOM

    demo_cols = [col_meta[cid] for cid in demographic_col_ids]
    item_cols = [col_meta[cid] for cid in item_col_ids]

    header = ["record_id", "dataset"]
    if has_participants:
        header += ["participant_id", "participant_role"]
    header += [m["r_name"] for m in identifier_cols]
    header += [m["r_name"] for m in demo_cols]
    header += [m["r_name"] for m in item_cols]
    header += [d["r_name"] for d in domain_score_cols]

    # Row 62 (3b, 3c): a saved analysis's groups by the app's names, where the number in the file
    # would give them others. Last in the file, so no other column moves.
    answer_cols = []
    tested = db.query(MetricDefinition).filter(MetricDefinition.id.in_(
        [st.target_id for st in stat_tests if st.target_type == "metric_definition"])).all()
    people_id = next((d.id for d in ds_by_id.values()
                      if d.managed_kind == MANAGED_KIND_PARTICIPANTS), None)
    charted_by = set(_saved_grouping_ids(
        db, [m for m in quant_materials if m.source_tab != "comparisons"], [*human_metrics, *tested]))
    grouped_by = _saved_grouping_ids(db, quant_materials, [*human_metrics, *tested])
    # #2163: and the variables an analysis counts, or looks for some of the answers of.
    read_by_words = _answers_a_saved_analysis_reads(db, quant_materials, [*human_metrics, *tested])
    for cid in dict.fromkeys([*grouped_by, *read_by_words]):
        meta = col_meta.get(cid)
        if meta is None:
            continue
        if cid in charted_by and meta["col"].dataset_id == people_id and has_participants:
            # The script's own column: each record's participant's answer (a comparison makes its
            # own, over the groups it leaves in).
            meta["person_r_name"] = _unique_r_name(f"{meta['r_name']}_of_person", used_names)
        cells = {row[cid] for row in value_pivot.values() if cid in row}
        if _needs_its_answers(db, meta["col"], cells):
            meta["answer_r_name"] = _unique_r_name(f"{meta['r_name']}_answer", used_names)
            if read_by_words.get(cid):   # counted, so its answers have an order
                meta["answer_levels"] = _answer_levels(db, meta["col"])
            answer_cols.append(meta)
    header += [m["answer_r_name"] for m in answer_cols]

    writer = csv.writer(csv_output, lineterminator="\n")
    writer.writerow(header)

    n_records = 0
    na_blanked_count = 0
    fallback_counters: dict[int, int] = defaultdict(int)

    # #592: per-column missing rules for the CSV text emission (parsed once,
    # not per cell). None = the recognized-N/A defaults.
    _cell_rules_by_col = {
        m["col"].id: column_missing_rules(m["col"])
        for m in demo_cols + item_cols
    }
    # #1332 (D56): the app counts an answer under the declared label it matches
    # without case, so the script's cell must carry that label — or R's factor
    # keeps "Strongly Agree" as a level of its own and every frequency, cross-tab
    # and group the script prints disagrees with the app's.
    _cell_label_by_col = {
        m["col"].id: answer_label_resolver(m["col"]) for m in demo_cols + item_cols
    }

    def _text_cell(vals, col_id):
        """Text emission with #495b semantics: missing values ("N/A",
        "Don't know", refusals — or the column's DECLARED missing set, #592)
        are missing EVERYWHERE in the app (#381/#384), so they export as empty
        cells — otherwise R would keep them as factor groups the tool's
        analyses exclude. Any other answer is written under its declared label
        (#1332)."""
        nonlocal na_blanked_count
        if not vals or vals[0] is None:
            return ""
        if is_missing(vals[0], _cell_rules_by_col.get(col_id)):
            na_blanked_count += 1
            return ""
        return csv_safe(_cell_label_by_col[col_id](vals[0]))

    for row_obj, p_identifier, p_role in row_data:
        n_records += 1
        ds = ds_by_id.get(row_obj.dataset_id)
        if ds is None:
            continue

        resp_id = row_obj.row_identifier
        if not resp_id:
            ds_slug = _slugify(ds.name, max_len=20)
            fallback_counters[row_obj.dataset_id] += 1
            resp_id = f"{ds_slug}_{fallback_counters[row_obj.dataset_id]}"

        csv_row: list = [csv_safe(resp_id), csv_safe(ds.name)]
        if has_participants:
            csv_row += [csv_safe(p_identifier or ""), csv_safe(p_role or "")]

        row_values = value_pivot.get(row_obj.id, {})

        for m in identifier_cols:
            # Raw, not _text_cell: an ID is a join key, not an analysis value —
            # never blank an "N/A"-looking identifier (#533).
            vals = row_values.get(m["col"].id)
            csv_row.append(csv_safe(vals[0]) if vals and vals[0] is not None else "")

        for m in demo_cols:
            # Demographic value_text is free-form respondent input; defang.
            csv_row.append(_text_cell(row_values.get(m["col"].id), m["col"].id))

        for m in item_cols:
            vals = row_values.get(m["col"].id)
            if _emits_text_cell(m["col"]):
                # #494: nominal columns are TEXT-valued (value_numeric is None)
                # — the numeric-only emission wrote an all-empty column while
                # the script defined its text factor levels, so every R
                # analysis on the column errored or silently lost it.
                # #765: the SAME predicate now decides the factor's levels, so
                # the cell and the level list cannot drift into two spaces
                # again. Behaviour here is unchanged (demographic columns are
                # split into their own list upstream and never reach this loop).
                csv_row.append(_text_cell(vals, m["col"].id))
            elif vals and vals[1] is not None:
                csv_row.append(vals[1])
            else:
                csv_row.append("")

        row_scores = score_pivot.get(row_obj.id, {})
        for d in domain_score_cols:
            score = row_scores.get(d["metric_id"])
            if score is not None:
                csv_row.append(round(score, 4))
            else:
                csv_row.append("")

        for m in answer_cols:
            # The answer as the app groups by it. Not `_text_cell`: that one COUNTS the missing
            # answers it blanks, and this variable's own cell is in the row already.
            text = (row_values.get(m["col"].id) or (None,))[0]
            named = text and not is_missing(text, _cell_rules_by_col.get(m["col"].id))
            csv_row.append(csv_safe(_cell_label_by_col[m["col"].id](text)) if named else "")

        writer.writerow(csv_row)

    # IRR matrices CSV (Track J · J2-5, M-4) — long format the R block loops over:
    # one row per (code, in-play unit); coder columns hold 0/1, blank = NA. Gated
    # identically to the R section emission so the file and the read_csv agree.
    irr_csv_content = None
    if len(irr_coder_ids) >= 2 and irr_per_code:
        irr_io = io.StringIO()
        irr_io.write("\ufeff")  # UTF-8 BOM (readr strips it)
        irr_writer = csv.writer(irr_io, lineterminator="\n")
        irr_writer.writerow(["code_id", "code_name"] + [f"coder_{cid}" for cid in irr_coder_ids])
        for code_id, rows in irr_per_code.items():
            cname = irr_code_names.get(code_id, str(code_id))
            for row in rows:
                irr_writer.writerow([code_id, csv_safe(cname)] + ["" if v is None else v for v in row])
        irr_csv_content = irr_io.getvalue()

    # #35 — the rating matrices, same long format, its OWN file: the cells are
    # ratings on the code's declared scale, not 0/1, and the reading R block
    # scores them on a different metric. The scale's bounds ride each row so a
    # reader of the CSV alone can interpret a 7 (out of 10? of 100?).
    irr_magnitude_csv_content = None
    if len(irr_coder_ids) >= 2 and irr_magnitude:
        mag_io = io.StringIO()
        mag_io.write("\ufeff")  # UTF-8 BOM (readr strips it)
        mag_writer = csv.writer(mag_io, lineterminator="\n")
        mag_writer.writerow(
            ["code_id", "code_name", "scale_min", "scale_max"]
            + [f"coder_{cid}" for cid in irr_coder_ids]
        )
        for code_id, entry in irr_magnitude.items():
            cname = csv_safe(entry["code_name"])
            lo, hi = entry["scale"]["min"], entry["scale"]["max"]
            for row in entry["rows"]:
                mag_writer.writerow(
                    [code_id, cname, lo, hi] + ["" if v is None else v for v in row]
                )
        irr_magnitude_csv_content = mag_io.getvalue()

    # Row 48 / #995 — the code-set matrices, same long format, its OWN file. A
    # set's cells are member code ids and the `SET_NONE` sentinel, not 0/1, so
    # folding them into `_irr.csv` would put two different variables under one
    # `code_id` column. The BASIS rides every row: it decides whether a blank is
    # missing data or the value "none of these", and therefore the number.
    irr_code_sets_csv_content = None
    if len(irr_coder_ids) >= 2 and irr_code_sets:
        set_io = io.StringIO()
        set_io.write("﻿")  # UTF-8 BOM (readr strips it)
        set_writer = csv.writer(set_io, lineterminator="\n")
        set_writer.writerow(
            ["set_id", "set_label", "set_basis"]
            + [f"coder_{cid}" for cid in irr_coder_ids]
        )
        for set_id, entry in irr_code_sets.items():
            label = csv_safe(entry["label"])
            basis = entry["basis"]
            for row in entry["rows"]:
                set_writer.writerow(
                    [set_id, label, basis] + ["" if v is None else v for v in row]
                )
        irr_code_sets_csv_content = set_io.getvalue()

    # ── Step 9: Generate R script ────────────────────────────────────────
    project_slug = _slugify(project.name, max_len=40)
    n_variables = len(header) - 2  # exclude record_id and dataset
    r_script = _build_r_script(
        db=db,
        project=project,
        project_slug=project_slug,
        qualifying_datasets=qualifying_datasets,
        col_meta=col_meta,
        domain_score_cols=domain_score_cols,
        domain_members_by_dataset_map=domain_members_by_dataset_map,
        n_records=n_records,
        n_variables=n_variables,
        skipped_datasets=skipped_datasets,
        is_multi_dataset=is_multi_dataset,
        equiv_groups=equiv_groups,
        used_names=used_names,
        all_domain_name_map=all_domain_name_map,
        all_domain_members_map=all_domain_members_map,
        all_domain_members_by_dataset_map=all_domain_members_by_dataset_map,
        human_metrics=human_metrics,
        human_metric_labels=human_metric_labels,
        stat_tests=stat_tests,
        quant_materials=quant_materials,
        irr_coder_ids=irr_coder_ids,
        irr_per_code=irr_per_code,
        irr_code_names=irr_code_names,
        irr_magnitude=irr_magnitude,
        irr_code_sets=irr_code_sets,
        irr_unit_basis=irr_unit_basis,
        irr_facilitator_speakers=irr_facilitator_speakers,
        na_blanked_count=na_blanked_count,
        identifier_cols=identifier_cols,
        irr_reasons=irr_reasons,
        agreement_left_out_for=agreement_left_out_for,
        ratings_left_out=ratings_left_out,
        rating_groups_left_out=len(rating_groups),
        has_participants=has_participants,
    )

    # ── Step 10: ZIP & stream ────────────────────────────────────────────
    zip_buffer = io.BytesIO()
    with zipfile.ZipFile(zip_buffer, "w", zipfile.ZIP_DEFLATED) as zf:
        zf.writestr(f"{project_slug}_data.csv", csv_output.getvalue())
        zf.writestr(f"{project_slug}_setup.R", r_script)
        if irr_csv_content is not None:
            zf.writestr(f"{project_slug}_irr.csv", irr_csv_content)
        if irr_magnitude_csv_content is not None:
            zf.writestr(f"{project_slug}_irr_magnitude.csv", irr_magnitude_csv_content)
        if irr_code_sets_csv_content is not None:
            zf.writestr(f"{project_slug}_irr_code_sets.csv", irr_code_sets_csv_content)
    zip_buffer.seek(0)

    date_str = datetime.now(timezone.utc).strftime("%Y%m%d")
    filename = (
        f"{project_slug}_r_export_{date_str}{coder_scope_filename_suffix(db, scope)}.zip"
    ).replace('"', "_")

    return StreamingResponse(
        in_pieces(zip_buffer),
        media_type="application/zip",
        headers={"Content-Disposition": f'attachment; filename="{filename}"'},
    )
