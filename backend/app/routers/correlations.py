"""Correlation endpoints for the Relationships & Comparisons tab."""

import csv
import io
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, Query
from fastapi.responses import StreamingResponse
from sqlalchemy.orm import Session

from ..database import get_db
from ..models.user import User
from ..auth import get_current_user
from .helpers import (
    _get_project_or_404, _parse_ids, _fmt_p, coder_scope_filename_suffix, parse_int_list,
    sanitize_content_disposition,
)
from ..services.participant_scores import RATING_COLUMNS_WITHHELD_NOTE
from ..services.participant_table_freshness import reads_out_of_date_table
from ..services.rating_withholding import rating_withholding
from .export_helpers import csv_safe
from ..schemas.correlation import (
    LIST_CORRECTION_PATTERN,
    CorrelationMatrixRequest,
    CorrelationMatrixResponse,
    ScatterDataRequest,
    ScatterDataResponse,
    ScatterMatrixRequest,
    ScatterMatrixResponse,
)
from ..services.comparison_basis import CORRECTION_CSV_LABEL
from ..services.correlations import (
    UNDEFINED_PAIR_CSV_TEXT,
    compute_correlation_matrix,
    compute_scatter_data,
    compute_scatter_matrix,
    correlation_method_note,
)
from ..services.multiplicity import CORRECTION_NONE, DEFAULT_LIST_CORRECTION

router = APIRouter(tags=["correlations"])


@router.post(
    "/api/projects/{project_id}/metrics/correlation-matrix",
    response_model=CorrelationMatrixResponse,
)
async def correlation_matrix(
    project_id: int,
    body: CorrelationMatrixRequest,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
    # #1615 — bare default, LAST (direct-call tests); the client sends it while blind.
    coder_ids: str | None = None,
):
    """Compute a correlation matrix for selected columns or domains.

    #1615: while blind, a rating score (or a group holding one) is left out of the
    matrix and counted — each pair's r is over people's every-coder scores.
    """
    _get_project_or_404(db, project_id, user.id)

    if not body.column_ids and not body.domain_ids:
        raise HTTPException(status_code=400, detail="Provide column_ids or domain_ids")
    if body.column_ids and body.domain_ids:
        raise HTTPException(status_code=400, detail="Provide column_ids or domain_ids, not both")

    cols, doms, withheld = rating_withholding(
        db, project_id, parse_int_list(coder_ids)).split_sources(db, body.column_ids, body.domain_ids)
    if withheld and not cols and not doms:
        return {"labels": [], "full_labels": [], "matrix": [],
                "correction": body.correction, "family_size": 0,
                "withheld_rating_variables": withheld}
    result = compute_correlation_matrix(
        db=db,
        project_id=project_id,
        column_ids=cols,
        domain_ids=doms,
        correlation_type=body.correlation_type,
        correction=body.correction,
    )
    # #2036 — asked of what was READ: what blind mode left out is not.
    return {**result, "withheld_rating_variables": withheld,
            "participant_table_out_of_date": reads_out_of_date_table(
                db, project_id, column_ids=cols, domain_ids=doms)}


@router.post(
    "/api/projects/{project_id}/metrics/scatter-data",
    response_model=ScatterDataResponse,
)
async def scatter_data(
    project_id: int,
    body: ScatterDataRequest,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
    # #1615 — bare default, LAST (direct-call tests); the client sends it while blind.
    coder_ids: str | None = None,
):
    """Compute scatter data for a single pair of variables.

    #1615: every point is one person, so while blind a rating score on either axis
    gives no points (409, with the reason); as the COLOUR it is dropped and counted.
    """
    _get_project_or_404(db, project_id, user.id)
    withholding = rating_withholding(db, project_id, parse_int_list(coder_ids))
    is_withheld = (
        withholding.column if body.id_type == "column" else (lambda i: withholding.domain(db, i))
    )
    if is_withheld(body.x_id) or is_withheld(body.y_id):
        raise HTTPException(status_code=409, detail=RATING_COLUMNS_WITHHELD_NOTE)
    group_withheld = withholding.column(body.group_column_id)

    result = compute_scatter_data(
        db=db,
        project_id=project_id,
        x_id=body.x_id,
        y_id=body.y_id,
        id_type=body.id_type,
        group_column_id=None if group_withheld else body.group_column_id,
    )
    # #2036 — the two axes and the colour, as read.
    axes = [body.x_id, body.y_id]
    out_of_date = reads_out_of_date_table(
        db, project_id,
        column_ids=[*(axes if body.id_type == "column" else []),
                    None if group_withheld else body.group_column_id],
        domain_ids=axes if body.id_type != "column" else [])
    return {**result, "withheld_rating_variables": int(group_withheld),
            "participant_table_out_of_date": out_of_date}


@router.post(
    "/api/projects/{project_id}/metrics/scatter-matrix",
    response_model=ScatterMatrixResponse,
)
async def scatter_matrix_endpoint(
    project_id: int,
    body: ScatterMatrixRequest,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
    # #1615 — bare default, LAST (direct-call tests); the client sends it while blind.
    coder_ids: str | None = None,
):
    """Compute scatter data for all lower-triangle pairs of selected variables.

    #1615: while blind, rating scores are left out (and the colour, if it is one)
    and counted; if fewer than two variables remain, 409 with the reason.
    """
    _get_project_or_404(db, project_id, user.id)

    source_ids = body.column_ids if body.id_type == "column" else body.domain_ids
    if len(source_ids) < 2:
        raise HTTPException(status_code=400, detail="Need at least 2 variables")

    withholding = rating_withholding(db, project_id, parse_int_list(coder_ids))
    cols, doms, withheld = withholding.split_sources(db, body.column_ids, body.domain_ids)
    if len(cols if body.id_type == "column" else doms) < 2:
        raise HTTPException(status_code=409, detail=RATING_COLUMNS_WITHHELD_NOTE)
    group_withheld = withholding.column(body.group_column_id)

    result = compute_scatter_matrix(
        db=db,
        project_id=project_id,
        column_ids=cols,
        domain_ids=doms,
        id_type=body.id_type,
        group_column_id=None if group_withheld else body.group_column_id,
        max_variables=body.max_variables,
    )
    # #2036 — the variables drawn (the first `max_variables`, as the service takes them) and
    # the colour.
    drawn = (cols if body.id_type == "column" else doms)[:body.max_variables]
    out_of_date = reads_out_of_date_table(
        db, project_id,
        column_ids=[*(drawn if body.id_type == "column" else []),
                    None if group_withheld else body.group_column_id],
        domain_ids=drawn if body.id_type != "column" else [])
    return {**result, "withheld_rating_variables": withheld + int(group_withheld),
            "participant_table_out_of_date": out_of_date}


# ── CSV Exports ──────────────────────────────────────────────────────────────


def _fmt_r(r: float | None) -> str:
    """Format r value: remove leading zero. ``None`` (a pair that could not be computed)
    is an empty cell, as `_fmt_p` writes it: it raised here, so ONE such pair made the
    whole file a 500 from #689 (2026-08-10) until 2026-12-16."""
    if r is None:
        return ""
    if r == 1.0:
        return "1"
    if r == -1.0:
        return "-1"
    s = f"{r:.2f}"
    if s.startswith("0."):
        return s[1:]
    if s.startswith("-0."):
        return "-" + s[2:]
    return s


@router.get("/api/projects/{project_id}/metrics/correlation-matrix/csv")
async def correlation_matrix_csv(
    project_id: int,
    column_ids: Optional[str] = Query(None),
    domain_ids: Optional[str] = Query(None),
    correlation_type: str = Query("pearson"),
    correction: str = Query(DEFAULT_LIST_CORRECTION, pattern=LIST_CORRECTION_PATTERN),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
    # #1615 — bare default, LAST (direct-call tests); the client sends it while blind.
    coder_ids: str | None = None,
):
    """Export the correlation matrix as CSV, in stacked sections: r with the p the stars
    read, r, each p-value, n where it varies, and the pairs that could not be computed
    (blank above) with the reason. The second line names the correction and its family."""
    _get_project_or_404(db, project_id, user.id)

    col_ids = _parse_ids(column_ids)
    dom_ids = _parse_ids(domain_ids)
    if not col_ids and not dom_ids:
        raise HTTPException(status_code=400, detail="Provide column_ids or domain_ids")
    # #1615: the screen's own rule — rating scores left out while blind, counted.
    scope = parse_int_list(coder_ids)
    col_ids, dom_ids, withheld = rating_withholding(db, project_id, scope).split_sources(
        db, col_ids, dom_ids)
    if withheld and len(col_ids) + len(dom_ids) < 2:
        raise HTTPException(status_code=409, detail=RATING_COLUMNS_WITHHELD_NOTE)

    result = compute_correlation_matrix(
        db=db, project_id=project_id,
        column_ids=col_ids, domain_ids=dom_ids,
        correlation_type=correlation_type, correction=correction,
    )

    labels = result["labels"]
    matrix = result["matrix"]
    k = len(labels)

    if k < 2:
        raise HTTPException(status_code=400, detail="Need at least 2 variables")

    # Detect varying N
    ns = set()
    for i in range(k):
        for j in range(i + 1, k):
            cell = matrix[i][j]
            if cell:
                ns.add(cell["n"])
    varying_n = len(ns) > 1

    output = io.StringIO()
    writer = csv.writer(output)

    # `labels` originate from user-typed column/domain names; defang once.
    safe_labels = [csv_safe(l) for l in labels]

    family_size = result["family_size"]
    # One test, or none corrected: there is a single p, and no second section to read.
    adjusted = correction != CORRECTION_NONE and family_size > 1

    def triangle(title: str | None, text, diagonal: str | None = "") -> None:
        """One section: the lower triangle, `text(cell)` per pair. `diagonal` None writes
        the diagonal's own cell."""
        if title:
            writer.writerow([])
            writer.writerow([title])
        writer.writerow([""] + safe_labels)
        for i in range(k):
            own = text(matrix[i][i]) if diagonal is None else diagonal
            writer.writerow([safe_labels[i]] + [text(matrix[i][j]) for j in range(i)]
                            + [own] + [""] * (k - 1 - i))

    writer.writerow([f"Correlation Matrix ({correlation_type.title()})"])
    if note := correlation_method_note(correction, family_size):
        writer.writerow([note])
    if withheld:
        writer.writerow([csv_safe(
            f"Scope: {withheld} variable(s) left out. {RATING_COLUMNS_WITHHELD_NOTE}")])
    triangle(None, lambda c: "" if c["r"] is None else
             f"{_fmt_r(c['r'])} ({_fmt_p(c['p_adjusted'])})", "1")
    triangle("r values", lambda c: _fmt_r(c["r"]), "1")
    triangle("p values (not adjusted)", lambda c: _fmt_p(c["p"]))
    if adjusted:
        triangle(f"adjusted p values ({CORRECTION_CSV_LABEL[correction]})",
                 lambda c: _fmt_p(c["p_adjusted"]))
    if varying_n:
        triangle("n per pair", lambda c: str(c["n"]), None)

    not_computed = [(i, j) for i in range(k) for j in range(i) if matrix[i][j]["r"] is None]
    if not_computed:
        writer.writerow([])
        writer.writerow(["Not computed"])
        writer.writerow(["variable", "with", "n", "why"])
        for i, j in not_computed:
            cell = matrix[i][j]
            writer.writerow([safe_labels[i], safe_labels[j], cell["n"],
                             UNDEFINED_PAIR_CSV_TEXT.get(cell["undefined_reason"], "Not computed.")])

    output.seek(0)
    # #389: correlation_type is a raw query param (the service only branches on
    # == "spearman", so any string passes through) — sanitize before it lands
    # in the Content-Disposition header.
    filename = (
        f"correlation_matrix_{sanitize_content_disposition(correlation_type)}"
        f"{coder_scope_filename_suffix(db, scope)}.csv"   # #1615, #1530 D97
    )

    return StreamingResponse(
        iter([output.getvalue()]),
        media_type="text/csv",
        headers={"Content-Disposition": f'attachment; filename="{filename}"'},
    )


@router.get("/api/projects/{project_id}/metrics/scatter-data/csv")
async def scatter_data_csv(
    project_id: int,
    column_ids: Optional[str] = Query(None),
    domain_ids: Optional[str] = Query(None),
    id_type: str = Query("column"),
    group_column_id: Optional[int] = Query(None),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
    # #1615 — bare default, LAST (direct-call tests); the client sends it while blind.
    coder_ids: str | None = None,
):
    """Export scatter data for all pairs as CSV."""
    _get_project_or_404(db, project_id, user.id)

    col_ids = _parse_ids(column_ids)
    dom_ids = _parse_ids(domain_ids)
    source_ids = col_ids if id_type == "column" else dom_ids
    if len(source_ids) < 2:
        raise HTTPException(status_code=400, detail="Need at least 2 variables")
    # #1615: each row is a person's values, so a rating score (and a colour that is
    # one) is left out while blind; fewer than two left is a 409 with the reason.
    scope = parse_int_list(coder_ids)
    withholding = rating_withholding(db, project_id, scope)
    col_ids, dom_ids, _withheld = withholding.split_sources(db, col_ids, dom_ids)
    if len(col_ids if id_type == "column" else dom_ids) < 2:
        raise HTTPException(status_code=409, detail=RATING_COLUMNS_WITHHELD_NOTE)
    if withholding.column(group_column_id):
        group_column_id = None

    result = compute_scatter_matrix(
        db=db, project_id=project_id,
        column_ids=col_ids, domain_ids=dom_ids,
        id_type=id_type, group_column_id=group_column_id,
        max_variables=20,
    )

    output = io.StringIO()
    writer = csv.writer(output)
    has_groups = any(p.get("groups") for p in result["pairs"])

    header = ["record_id", "x_variable", "x_value", "y_variable", "y_value"]
    if has_groups:
        header.append("group")
    writer.writerow(header)

    for pair in result["pairs"]:
        groups = pair.get("groups") or []
        x_label = csv_safe(pair["x_label"])
        y_label = csv_safe(pair["y_label"])
        for idx in range(len(pair["x"])):
            row = [
                csv_safe(pair["record_ids"][idx]),
                x_label,
                pair["x"][idx],
                y_label,
                pair["y"][idx],
            ]
            if has_groups:
                row.append(csv_safe(groups[idx]) if idx < len(groups) else "")
            writer.writerow(row)

    output.seek(0)
    filename = f"scatter_data{coder_scope_filename_suffix(db, scope)}.csv"   # #1615

    return StreamingResponse(
        iter([output.getvalue()]),
        media_type="text/csv",
        headers={"Content-Disposition": f'attachment; filename="{filename}"'},
    )
