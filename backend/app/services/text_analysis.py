"""Comment analysis frequency computation service.

Counts code applications on comment (open-ended) columns,
optionally filtered by row IDs.
"""

from sqlalchemy import and_, func
from sqlalchemy.orm import Session

from ..models.dataset import Dataset, DatasetColumn, DatasetValue
from ..models.code_application import CodeApplication
from ..models.code import Code
from ..models.text_coding_config import TextCodingConfig, is_empty_text, parse_treat_as_empty
from ..routers.helpers import TEXT_TYPES
from .coding_layers import LAYER_CONSENSUS, layer_scope_filter
from .id_set import in_id_set


def _validate_text_columns(
    db: Session, project_id: int, column_ids: list[int],
) -> list[DatasetColumn]:
    """Validate column_ids belong to project and are comment types.

    Raises ValueError if any column is missing or not a comment type.
    """
    column_ids = list(dict.fromkeys(column_ids))  # deduplicate preserving order
    columns = (
        db.query(DatasetColumn)
        .join(Dataset, DatasetColumn.dataset_id == Dataset.id)
        .filter(
            DatasetColumn.id.in_(column_ids),
            Dataset.project_id == project_id,
            DatasetColumn.column_type.in_(TEXT_TYPES),
        )
        .all()
    )
    if len(columns) != len(column_ids):
        found_ids = {c.id for c in columns}
        missing = [cid for cid in column_ids if cid not in found_ids]
        raise ValueError(
            f"Column IDs {missing} not found or not text columns in this project"
        )
    return columns


def treat_as_empty_for_project(db: Session, project_id: int) -> list[str]:
    """The project's treat-as-empty strings (defaults when no config row).

    Read-only on purpose: no GET may create a TextCodingConfig row — the
    workbench's reads take this too since #1726, and its get-or-create
    `_get_config` belongs to `update_config` alone.
    """
    raw = (
        db.query(TextCodingConfig.treat_as_empty)
        .filter(TextCodingConfig.project_id == project_id)
        .scalar()
    )
    return parse_treat_as_empty(raw)


# The whitespace `str.strip()` removes by default. SQLite's 2-arg TRIM(X, Y)
# strips any character in Y from both ends, so naming the set explicitly is what
# makes the SQL agree with Python — a bare TRIM(X) strips SPACES ONLY and would
# leave "N/A\n" counted here while `is_empty_text` drops it.
_STRIP_CHARS = " \t\n\r\v\f"


def substantive_text_clause(treat_as_empty: list[str]):
    """The SQL half of `models/text_coding_config.py::is_empty_text` (#840).

    Returns a clause selecting the `DatasetValue` rows a researcher can actually
    code — non-NULL, not blank, and not one of the project's recognized
    non-substantive strings.

    **Why this exists rather than routing through `get_non_empty_comment_values`
    (#519's instruction).** That function materialises every matching
    `DatasetValue` and filters in Python. An open-text column can hold 75,699
    rows (#844 measured exactly that), and the callers here are aggregate
    COUNT/SUM queries reached by the qualitative analysis surfaces — so loading
    the rows to count them would reintroduce #844's own defect one release after
    it was fixed. The single-sourcing #519 asks for is preserved by making this
    the SQL *expression* of the same rule, pinned against `is_empty_text` by
    `test_text_analysis_denominators.py::TestSubstantiveTextClauseAgreement`.

    ⚠️ Two implementations of one predicate, in two languages. Only that
    agreement test keeps them from drifting into the bug they exist to prevent —
    do not add a third (there were two before this: the Python one and
    `text_coding.py`'s untrimmed `!= val` chain, which already disagreed with it
    on padded values).
    """
    trimmed = func.trim(DatasetValue.value_text, _STRIP_CHARS)
    clause = and_(
        DatasetValue.value_text.isnot(None),
        trimmed != "",
    )
    if treat_as_empty:
        clause = and_(clause, trimmed.notin_(treat_as_empty))
    return clause


def get_non_empty_comment_values(
    db: Session, column_ids: list[int], treat_as_empty: list[str],
    row_ids: list[int] | None = None,
) -> list:
    """Get substantive DatasetValues for text columns, optionally filtered by row IDs.

    `treat_as_empty` is required (#519): every text-analysis denominator must match
    the coding-progress gauge, which drops blank AND recognized non-substantive
    strings ("N/A", …) — a NULL/''-only filter over-counted by the N/A values.
    This is the single place the "which texts count" decision lives; new
    text-analysis surfaces must route through it, never hand-roll the filter.

    ⚠️ **Returns ROWS carrying `id`, `row_id`, `column_id` and `value_text` —
    not ORM `DatasetValue` instances (#956).** Once the bind-parameter ceiling
    stopped refusing these requests they ran to completion over every text of
    the selection, and ORM identity-mapped instances were the measured memory:
    #842 put them at ~3× a plain row. The four fields are everything a caller
    reads; a new caller needing another column adds it here, never a second
    query.
    """
    q = (
        db.query(
            DatasetValue.id, DatasetValue.row_id, DatasetValue.column_id, DatasetValue.value_text,
        )
        .filter(
            DatasetValue.column_id.in_(column_ids),
            DatasetValue.value_text.isnot(None),
            DatasetValue.value_text != "",
        )
    )
    if row_ids is not None:
        # #956: a subgroup filter's row set is every row of an unfiltered focal
        # dataset, so it is dataset-scaled — never a bound list.
        q = q.filter(in_id_set(DatasetValue.row_id, row_ids))
    return [v for v in q.all() if not is_empty_text(v.value_text, treat_as_empty)]


def compute_comment_frequencies(
    db: Session,
    project_id: int,
    column_ids: list[int],
    row_ids: list[int] | None = None,
    coder_ids: list[int] | None = None,
    layer_scope: str | None = None,
) -> dict:
    """Count code applications on comment columns, optionally filtered by row IDs.

    Loads active codes for the project internally. Inactive codes are excluded.

    `coder_ids` None/empty → all coders (Track J · J1). `layer_scope` selects the
    coder layer (Track J · J2 slab 3b): None/'human' (default) excludes the derived
    consensus layer; 'consensus' shows ONLY it (then `coder_ids` is moot — consensus
    is one synthetic coder). This is the single live frequency core: the
    `filtered-frequencies` endpoint + the CSV export both call it.

    Returns:
        {
            "row_count": int,
            "text_count": int,
            "frequencies": [
                {
                    "code_id": int,
                    "code_name": str,
                    "code_color": str,
                    "count": int,
                    "percentage": float,
                }
            ],
        }
    """
    _validate_text_columns(db, project_id, column_ids)

    # Load active codes for the project
    codes = (
        db.query(Code)
        .filter(Code.project_id == project_id, Code.is_active == True)  # noqa: E712
        .order_by(Code.is_universal.desc(), Code.numeric_id)
        .all()
    )

    treat_as_empty = treat_as_empty_for_project(db, project_id)
    comment_values = get_non_empty_comment_values(db, column_ids, treat_as_empty, row_ids)
    value_ids = [v.id for v in comment_values]

    if not value_ids:
        return {
            "row_count": 0,
            "text_count": 0,
            "frequencies": [
                {
                    "code_id": c.id, "code_name": c.name, "code_color": c.color,
                    "count": 0, "percentage": 0.0,
                }
                for c in codes
            ],
        }

    # Count coded comments per code. Track J · J2: distinct dataset values, not
    # raw rows — under per-coder layers two coders coding one value with one code
    # are two rows and would otherwise push the percentage past 100%.
    code_counts_q = (
        db.query(CodeApplication.code_id, func.count(func.distinct(CodeApplication.dataset_value_id)))
        .filter(in_id_set(CodeApplication.dataset_value_id, value_ids), layer_scope_filter(layer_scope))
    )
    if coder_ids and layer_scope != LAYER_CONSENSUS:
        code_counts_q = code_counts_q.filter(CodeApplication.user_id.in_(coder_ids))
    count_map = dict(code_counts_q.group_by(CodeApplication.code_id).all())

    row_ids = {v.row_id for v in comment_values}
    comment_count = len(comment_values)

    freqs = []
    for c in codes:
        cnt = count_map.get(c.id, 0)
        pct = round(cnt / comment_count * 100, 1) if comment_count else 0.0
        freqs.append({
            "code_id": c.id,
            "code_name": c.name,
            "code_color": c.color,
            "count": cnt,
            "percentage": pct,
        })

    return {
        "row_count": len(row_ids),
        "text_count": comment_count,
        "frequencies": freqs,
    }
