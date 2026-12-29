"""Pydantic schemas for project portability (export/import) endpoints."""

from typing import Literal

from pydantic import BaseModel


class ProjectSummary(BaseModel):
    conversation_count: int
    dataset_count: int
    document_count: int
    code_count: int
    category_count: int
    memo_count: int
    participant_count: int
    excerpt_count: int
    # Observations (format v3+). DEFAULTED, not omitted — and the distinction is
    # the whole point (#639). The exporter writes this key, but a schema that
    # does not DECLARE it drops it on the way out: this model is reached through
    # `ImportValidationResult`, and a response_model silently discards undeclared
    # fields. So the count sat in every v3+ archive and could never reach the
    # import preview, which went on showing "0 datasets, 0 documents" for a file
    # full of observations.
    #
    # A REQUIRED field would indeed fail to parse every v1/v2 manifest ever
    # exported (they predate observations) — which is why this carries a default
    # instead. Old manifests parse and read 0; new ones carry the real count.
    # Any future additive summary field belongs here on the same terms.
    observation_count: int = 0
    # Written by every exporter since the canvas shipped and dropped at the
    # wire until 2026-09-04 — the exporter's own comment said "declare them the
    # same way if that changes". The test-time `extra='forbid'` detector
    # (#855, `tests/test_schema_extra_forbid.py`) is what changed it: a key the
    # service writes and the schema does not declare is a failure now, not a
    # comment.
    canvas_count: int = 0
    canvas_theme_count: int = 0


class ProjectExportManifest(BaseModel):
    format_version: int
    format_type: str
    app_version: str
    created_at: str
    project_name: str
    project_summary: ProjectSummary
    # Track J · J3-1: stable cross-instance identity. Optional — files exported before
    # J3-1 lack it (None → import-as-new, the legacy behavior).
    project_uuid: str | None = None


class ExistingProjectInfo(BaseModel):
    """Track J · J3-1: a local project that shares the incoming file's project_uuid."""
    id: int
    name: str


class MergeCoderMatch(BaseModel):
    """A local roster coder the merge could map an incoming coder onto."""
    id: int
    username: str
    archived: bool
    local_app_count: int
    # #1352 — "identity": the same coder (`users.uuid`), pre-selected; "name": a coder
    # who only shares the name, which the confirm step leaves for the researcher to answer.
    basis: Literal["identity", "name"]


class MergeCoderOption(BaseModel):
    """A local coder an incoming coder MAY be mapped onto (#1034) — same kind and, for
    a machine, the same configuration. The confirm screen's list, decided by the
    predicate the import enforces."""
    id: int
    username: str
    archived: bool


class MergeCoderNameInUse(BaseModel):
    """A local coder holds the file coder's NAME but may not receive its codings
    (#1034) — another kind of coder, or another configuration of the model. The file's
    coder is added under ``new_username`` instead, and the screen says why."""
    username: str
    coder_type: str
    #: ``kind`` · ``configuration`` (`project_portability.CODER_MISMATCH_*`).
    reason: str
    new_username: str


class MergeCoderPreview(BaseModel):
    """Track J · J3-2: one coder in an incoming merge file, with its local
    name-match candidate (if any) so the UI can confirm/override the mapping
    before committing (D8). System coders (Unattributed/Consensus) are excluded.

    #1034: ``local_match`` is offered only when the file's coder may land on it;
    ``name_in_use`` says when the name is taken by a coder it may not;
    ``match_options`` is every local coder it may be mapped onto; and
    ``machine_provenance`` is the file machine's configuration, for the screen."""
    original_id: int
    username: str
    coder_type: str
    archived: bool
    file_app_count: int
    # #2017 — the "fully coded" marks this person brings (0 from a file written before).
    file_mark_count: int
    local_match: MergeCoderMatch | None = None
    name_in_use: MergeCoderNameInUse | None = None
    match_options: list[MergeCoderOption] = []
    machine_provenance: dict | None = None
    # #1246 — the name *Add as new coder* gives this coder unless renamed.
    create_username: str


class MergeCodeCandidate(BaseModel):
    """A local code the reconcile UI could collapse-onto / link-with, ranked by
    name similarity to a divergent file code. ``confident`` flags similarity ≥ 0.70."""
    code_id: int
    name: str
    description: str | None = None
    usage: int
    similarity: float
    confident: bool
    # #869: the local code's declared rating scale (`magnitude.read_scale` shape),
    # so the reconcile step can SAY when it differs from the file code's before
    # the merge runs — a collapse across scales flags out-of-range ratings rather
    # than importing them.
    magnitude_scale: dict | None = None


class MergeCodePreview(BaseModel):
    """Track J · J3-2b: one DIVERGENT code in an incoming merge file (its uuid is not
    in the local codebook), with file-side usage + ranked local candidates so the
    reconcile step can map it to collapse / link / new. Populated only when a merge is
    possible (existing_project set) AND the codebook diverges; empty when shared-frozen.
    ``category_name`` is shown for context only (R5: categories are never matched on)."""
    uuid: str
    name: str
    description: str | None = None
    color: str | None = None
    category_name: str | None = None
    file_app_count: int
    candidates: list[MergeCodeCandidate] = []
    # #869: the FILE code's declared rating scale, read off its exported columns.
    magnitude_scale: dict | None = None


class MergeAdditionSourceItem(BaseModel):
    """#1190 (D15) — a source the file holds that the target does not."""
    kind: Literal["conversation", "document", "observation"]
    name: str


class MergeAdditionDatasetItem(BaseModel):
    """#1190 (D15) — a dataset the target does not have, with the records it brings."""
    name: str
    records: int


class MergeAdditionRecordsItem(BaseModel):
    """#1190 (D15) — records added to a dataset the target ALREADY has."""
    dataset: str
    count: int


class MergeWithdrawnHereItem(BaseModel):
    """#1470 (D70/D71) — a participant THIS project still holds whom the file records as
    withdrawn, named by this project's own ID (never the file's words)."""
    participant_id: int
    identifier: str


class MergeAdditions(BaseModel):
    """#1190 (D15) — what a merge would ADD that the target does not hold
    (`services/merge_additions.py`). A file-only item is the colleague's new work or
    something deleted here since the copy was made, and no plain delete is recorded until
    1.5.9, so names are given where a researcher would recognise them — each list capped
    at `MERGE_ADDITIONS_NAME_CAP`, its `*_count` the true total — and the rest counted.
    🔴 A withdrawn person is never named FROM THE FILE: `withdrawn_participants` /
    `withdrawn_items` count what the merge will LEAVE OUT. `withdrawn_here` (#1470) is
    the merge's REFUSAL predicted — non-empty means the merge will be refused until each
    is withdrawn in this project — and names them by this project's own ID."""
    sources: list[MergeAdditionSourceItem]
    source_count: int
    participants: list[str]
    participant_count: int
    datasets: list[MergeAdditionDatasetItem]
    dataset_count: int
    records: list[MergeAdditionRecordsItem]
    record_count: int
    quotes: int
    notes: int
    memos: int
    withdrawn_participants: int
    withdrawn_items: int
    withdrawn_here: list[MergeWithdrawnHereItem]


class ImportValidationResult(BaseModel):
    manifest: ProjectExportManifest
    warnings: list[str]
    # Track J · J3-1: set when an existing local project matches the file's
    # project_uuid, so the import UI can offer "overwrite" vs "import as new copy".
    existing_project: ExistingProjectInfo | None = None
    # Track J · J3-2: the incoming file's coders + their local match candidates,
    # populated only when a merge is possible (existing_project set). Drives the
    # coder-confirm step.
    merge_coders: list[MergeCoderPreview] | None = None
    # Track J · J3-2b: divergent codes in the incoming file (uuid not local) + ranked
    # local reconcile candidates. Populated by validate-import (B3) when a merge is
    # possible AND the codebook diverges; None/[] when shared-frozen (the common case).
    # Drives the code-reconcile step.
    merge_codes_preview: list[MergeCodePreview] | None = None
    # #1321: the file's coders and the local coder each would land on, populated only
    # when NO local project shares the identity (a coding copy is then on offer; the
    # dialog asks which of these people is you, D2). Same rows as `merge_coders`; a different
    # question, so a different field — `merge_coders` still means "a merge is possible".
    file_coders: list[MergeCoderPreview] | None = None
    # #1190 (D15): what the merge would also ADD, populated only when a merge is possible
    # (existing_project set). Shown on the Merge page's Review step, before the merge.
    merge_additions: MergeAdditions | None = None


class MergeReport(BaseModel):
    """Track J · J3-2: what a merge actually did (returned on import_mode='merge')."""
    sources_matched: int
    applications_added: int
    duplicates_skipped: int
    coders_created: int
    coders_matched: int
    # Track J · J3-2b: divergent-code reconciliation outcomes.
    codes_collapsed: int = 0
    codes_linked: int = 0
    codes_created: int = 0
    # #35 — matched applications whose copy carried a DIFFERENT rating (the merge
    # disagreement flag, `CodeApplication.magnitude_conflict`). ⚠️ #855's
    # fourteenth: the service wrote this key and the client read it for a full
    # release cycle while this schema did not declare it — Pydantic's default
    # `extra='ignore'` dropped it at the wire, silently, with every test asserting
    # on the SERVICE dict. `test_trackj_j3_roundtrip.py::TestMergeReport` now pins
    # that every key the service writes is a field here.
    magnitude_conflicts: int = 0
    # #869 (c): NEW (unmatched) applications whose incoming rating fell outside
    # the target code's declared scale — imported UNRATED with the number kept as
    # the row's `magnitude_conflict`, so nothing is lost and the grid can show it.
    ratings_out_of_range: int = 0
    # #1190 — what the file held of a withdrawn person, NOT brought back: the
    # people (a count, never a name) and what was theirs (records, answers' quotes,
    # notes and codings, deleted speakers, new quotes of a blanked turn, memos the copy
    # added on her records).
    withdrawn_participants_skipped: int = 0
    withdrawn_items_skipped: int = 0
    # #1190 D13 — records the copy holds that were deleted here, whose person is now
    # linked to ANOTHER record of the same dataset: re-inserted LINKED TO NOBODY (one
    # record per person per dataset), so the researcher decides which is theirs.
    records_reinserted_unlinked: int = 0
    # #1629 — "fully coded" marks, each counted once by what it did here (#2038,
    # `coding_marks.ImportedMarks`): new here; joined to the same person's mark here, which
    # then says more; or already said by it. And the marks on open-text questions NOT kept
    # (this project's and the copy's), because the two copies hold different answers and each
    # coder had only read their own.
    coding_marks_added: int = 0
    coding_marks_updated: int = 0
    coding_marks_duplicates_skipped: int = 0
    question_marks_dropped: int = 0


class ProjectImportResult(BaseModel):
    project_id: int
    project_name: str
    # Track J · J3-2: populated only for import_mode='merge'.
    merge_report: MergeReport | None = None
    # The recovery snapshot taken before an IN-PLACE import (merge / overwrite), by
    # name. It has always been written and was never NAMED to anyone: the file sits in
    # the backup folder, the Settings backup list only ever globs `*.mmbackup` so it
    # does not appear there, and both call sites discarded the path the writer
    # returned. A recovery net nobody can find is not one. None = no snapshot was
    # taken, which is correct for a plain import and for a duplicate.
    safety_backup_filename: str | None = None
    # #958 §6: how many of the imported project's saved results were declared out of date
    # because their per-record scores are DERIVED and are no longer carried in the archive.
    # 0 on a merge (which imports no metrics) and on a project that saved none. Defaulted
    # rather than required so a caller that passes no `import_report` still validates — the
    # same bargain `ProjectSummary`'s counts make for older manifests (#639).
    metrics_marked_stale: int = 0
    # #1039 (a): the saved STATISTICAL TESTS the import marked out of date — every one it
    # brought in that the file said was current. A test's result is a number another build
    # computed; this one cannot vouch for it until it is run again. Same default, same
    # reason as the line above.
    tests_marked_stale: int = 0


class CodebookImportResult(BaseModel):
    categories_created: int
    categories_skipped: int
    codes_created: int
    codes_skipped: int
    codes_uncategorized: int
    # #869 (d): codes created WITH their declared rating scale.
    scales_imported: int = 0
    # #1222: the native import has counted the code sets it creates since row 48
    # (2026-09-21) and this model never declared it — production dropped it in
    # silence, and under pytest's `extra='forbid'` every successful native import
    # through the ENDPOINT answered 500 (none was tested there until #1203's).
    code_sets_created: int = 0
