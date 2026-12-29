"""Project portability service — export and import .mmproject files.

Handles serialization of all project-scoped entities to JSON,
ZIP packaging with document files, and full import with ID remapping.
"""

import enum
import errno
import io
import json
import logging
import math
import os
import re
import shutil
import tempfile
import time
import uuid
import zipfile
import zlib
from datetime import datetime, timezone
from pathlib import Path

from fastapi import HTTPException
from sqlalchemy import (
    event,
    bindparam,
    inspect as sa_inspect,
    func,
    insert as sa_insert,
    or_ as sa_or,
    select as sa_select,
    update as sa_update,
)
from sqlalchemy.orm import Session

from . import magnitude, media_storage
from .archive_safety import (
    MAX_MANIFEST_ENTRY_BYTES,
    MAX_MERGE_PREVIEW_ENTRY_BYTES,
    MAX_PROJECT_JSON_ENTRY_BYTES,
    assert_expanded_size_within_limit,
    assert_member_within,
    read_entry_bounded,
    refuse_unsupported_compression,
)
from .import_vocabulary import (
    LEGACY_ALIASES,
    refuse_non_finite_values,
    refuse_unknown_values,
    refuse_unknown_values_in_file,
)
from .dataset_rows import materialise_manual_cells  # #897
from .code_variables import remap_settings  # row 62
from .codes_merged_here import MergedHere, follow as follow_codes_merged_here  # #2176
from .combined_speakers import delete_unused_combined_speakers  # #2057
from .id_set import in_id_set  # #994
from .managed_spec import CODELESS_SPEC_KINDS  # row 62
from .participant_dataset import MANAGED_COLUMN_SOURCE, clear_tool_column_rules  # #921, #1799
from .participant_scores import (  # #922; the unarchive mark, Batch 6
    build_managed_spec, mark_participant_scores_stale, parse_managed_spec,
)
from .safety_copies import (  # #919, #977
    refusal_for_prefix,
    safety_copy_filename,
    write_safety_copy,
)
from .staleness import mark_metrics_stale  # #1168 door 5
from .text_offsets import has_astral, utf16_to_codepoint
from .text_similarity import similarity_ratio
from . import kept_names  # #2183, #2185
from .canvas_quote_sources import settle_chart_names, settle_imported  # #2248, #2128
from .windows_text_repair import MAX_TEXT_ORIGINAL_BYTES, TEXT_FORMAT, repair_project_file  # #2104
from .media_duration import MAX_MEDIA_OFFSET_SECONDS, sane_duration
from .note_numbering import renumber_imported_notes
from .project_deletion import delete_project_tree  # #1035

from ..models import (
    AnalysisDomain,
    AnalysisDomainMember,
    Canvas,
    CanvasPendingItem,
    CanvasTheme,
    CanvasThemeRelationship,
    Code,
    CodeApplication,
    CodeCategory,
    CodeEquivalenceGroup,
    CodeSet,
    CodingMark,
    TextCodingConfig,
    ComputedResult,
    Conversation,
    Dataset,
    DatasetColumn,
    DatasetRow,
    DatasetValue,
    Document,
    EquivalenceGroup,
    Excerpt,
    Material,
    MaterialCollection,
    Memo,
    MetricDefinition,
    Note,
    Observation,
    Participant,
    Project,
    QuoteBoardConfig,
    RecodeDefinition,
    RowScore,
    ScratchpadEntry,
    Segment,
    SegmentGroup,
    Speaker,
    StatisticalTest,
)
from ..models.dataset import TEXT_CODEABLE_TYPES
from ..models.memo import PARTICIPANT_MEMO
from ..models.user import User
from ..auth import (
    CODER_TYPE_CONSENSUS, CODER_TYPE_MACHINE, SYSTEM_CODER_TYPES, normalize_coder_type,
    unique_username,
)
from . import coding_marks as coding_mark_rules  # #1629
from . import machine_coder
from . import material_config
from ..config import get_backup_dir
from ..services.audit import move_project_audit
from ..services.backup import APP_VERSION, STAGING_SUFFIX, _version_tuple
from ..services.computed_columns import (  # #1368 D4
    QUOTED_ANSWER_RULE_VERSION, compares_a_quoted_answer,
)
from ..services.coding_layers import CONSENSUS_ORIGIN, code_usage_count_expr, non_consensus_filter
from ..services.canvas import (
    CHART_BASELINE_ATTRS,
    EMBED_NODE_TYPES,
    EMBED_TYPE_MAP,
    extract_referenced_source_ids,
    walk_tiptap_nodes,
)
from ..services.joint_display_node import (
    JOINT_DISPLAY_NODE, display_of, rekey_displays, remap_display,
)
from ..services.missing_declaration import realign_undeclared_numbers

logger = logging.getLogger(__name__)

# Version 2 (2026-07-06, #414): ColumnType gained "identifier". Older builds
# constructing ColumnType("identifier") at import would crash mid-write with a
# LookupError, so files exported from ≥2 must be refused cleanly by the gate
# below rather than half-imported. Version-1 files still import (warning only).
#
# Version 3 (2026-07-12, Observations): Segment gained a THIRD parent
# (observation_id). An older build has no such column, so `_build_entity` drops it
# and inserts the segment with all parents NULL — which violates that build's
# two-parent ck_segment_exactly_one_parent and dies mid-write with an opaque
# IntegrityError. Same shape as #414: bump so the gate refuses cleanly instead.
# Version-1 and -2 files still import.
#
# v4 (2026-07-16, #592 slab 3): DatasetColumn.missing_values — a per-column
# declared-missing rule list that DECIDES STATISTICS (which cells are NULL,
# which values form groups). An older build's _build_entity silently DROPS the
# unknown column on import, so the declaration would vanish without a word and
# every analysis on that column silently changes — the silent-wrongness class
# v2 (#414) and v3 (Observations) bumped for. Bumped with the slab-3 endpoint,
# the first production write path (the slab-1 decision: until something could
# WRITE a declaration, refusing old builds bought nothing). v1–v3 files still
# import.
# v5 = #687 — char excerpt offsets are CODE POINTS. v1–v4 archives carry UTF-16
# code units (the browser's basis, unconverted), so an excerpt on a segment with an
# astral character points at the wrong text. Unlike v2/v3/v4 this bump is NOT a
# refusal gate for old files — they import fine, and `_repair_pre_v5_excerpt_offsets`
# converts them on the way in. The version is what makes "is this file's basis
# UTF-16?" answerable at all; without it a re-import would silently reintroduce the
# drift the repair migration just removed.
# v6 = #823(d) — `recode_definitions.ranges`, the band list that lets a rule
# convert a continuous variable without a row per distinct value. THIS IS A
# REFUSAL GATE, unlike v5, and it is the v4 case rather than the Decision B one.
#
# The test is what a DROPPED field does in an older build. Decision B's two
# provenance fields are DESCRIPTIVE, so a v1.3.2 build losing them shows a
# derived column as a plain manual one and computes everything the same — not
# worth blocking a colleague over. A band list is CONSTITUTIVE: `_build_entity`
# copies unknown columns verbatim and drops what the model does not declare, so
# an older build would import a banding rule whose bands are gone. A rule built
# entirely from ranges has an EMPTY `mapping`, so it would import as a rule that
# maps NOTHING and, on the next apply, NULL every cell it was written to band.
# Same silent-wrongness as v4's `missing_values`, which is the precedent.
#
# v6 ALSO CARRIES #35 MAGNITUDE CODING (widened 2026-09-01, NOT a second bump).
# `codes.magnitude_{min,max,step,labels}` + `code_applications.magnitude` — and,
# widened again the same day, `code_applications.magnitude_conflict` (the rating
# a merged copy carried when it differed from ours; per-application state that
# must survive a round trip, or a flagged disagreement vanishes on re-import). The
# release decision of 2026-08-31 is what makes this free: v6 was bumped for range
# bands and has never shipped, so no build in the field knows it, and the wedge's
# field can ride the same refusal boundary instead of forcing a v7 that would
# block the same colleagues twice for one release.
#
# It qualifies on its own merits regardless. A rating is CONSTITUTIVE in the v4
# sense: an older build drops `magnitude` silently (`_build_entity` keeps only
# what its model declares), so a project's ratings — and every reliability figure
# computed from them — would vanish from a round trip with no error. The scale
# declaration on `codes` would go the same way, leaving applications whose numbers
# have no instrument to be read against.
#
# ⚠️ Widening a version's MEANING still obliges the same three documents the pin
# test names (`project_portability.py`, the internal design notes,
# the internal design notes) — a version whose recorded meaning is narrower than its contents is
# how the next reader mis-scopes a compatibility question.
#
# v7 = #958/#860/#962 — THE FIVE DATA-SCALED ENTITIES MOVE OUT OF `project.json` INTO
# THEIR OWN NEWLINE-DELIMITED ENTRIES (`segments.jsonl`, `code_applications.jsonl`,
# `dataset_rows.jsonl`, `dataset_values.jsonl`, `row_scores.jsonl`). See
# `JSONL_ENTITY_KEYS` for the measurement and the rejected alternative.
#
# 🔴 A REFUSAL GATE, and the most consequential one yet. Every earlier bump asked what a
# missing COLUMN does in an older build; this one asks what a missing KEY does. A v6 build
# reads `data.get("dataset_values", [])`, gets `[]`, and imports the dataset with its
# columns, its rows and NOT ONE CELL — reporting success. That is v4's silent-wrongness
# case at the largest scale the tool has, so the gate is what makes the split safe.
#
# ⚠️ AND WIDENING v6 WAS NOT AVAILABLE: `CURRENT_FORMAT_VERSION = 6` landed 2026-08-31
# (`9f7387a4`) and the PUBLIC repo carries it at v1.5.0 AND v1.5.3 — queried, not
# inferred — so builds in the field accept a v6 file without understanding it. The
# "v6 has never shipped" sentence that licensed the #35 widening above was true when
# written and false for thirteen days before anyone corrected it; do not reason from it.
#
# ⚠️ v<=6 files still import, unchanged: `_attach_entity_rows` leaves their inline lists
# alone, and every consumer reads whichever shape it is handed.
#
# v8 = the JOINT DISPLAY (ROADMAP row 56, D164) — a new canvas node, `joint-display`,
# whose attributes carry entity ids NESTED (its rows' codes, variables and saved
# results, the grouping variable, its pinned quotes, a meta-inference's author), which
# `_remap_canvas_content` remaps through `joint_display_node.remap_display`.
# 🔴 A REFUSAL GATE: a v7 build imports the canvas text unchanged, leaves every nested
# id naming the SOURCE install's rows, and its content cleaner then turns the unknown
# node into a paragraph — or DROPS it, having no text — and its theme editor SAVES that
# the first time the canvas is opened (`canvas-utils.ts`; `ThemeEditor.tsx`): v4's
# silent-loss case. The release that ships the node also carries an Alembic revision
# (`e7b3c5a9d2f4`), so a reinstalled older app refuses the DATABASE too (#1476).
# Any other format change in that release rides v8.
#
# v9 = CODES AS PARTICIPANT VARIABLES (ROADMAP row 62, D412) — `coding_marks`, a coder's
# "I have finished coding this source" with the codes it covers (#1629), and the participant
# table's code columns whose values rest on it.
# 🔴 A REFUSAL GATE, and the columns are the reason (measured 2026-12-15 on a v8 build): it
# does not know their `managed_spec` kinds, so it keeps the column with the SOURCE project's
# code id in it — another code's, here — and its cells, which nothing there can refresh; and
# it drops the marks, the only thing that says which people the cells are true of. All of it
# without a word. The release that ships v9 carries an Alembic revision too
# (`c7e2a94d5f16`), so a reinstalled older app refuses the DATABASE (#1476).
# Any other format change in that release rides v9.
CURRENT_FORMAT_VERSION = 9
MAX_UPLOAD_SIZE = 500 * 1024 * 1024  # 500 MB

#: #1321 — every value `import_project` acts on. The mode decides whether the file's
#: identity is KEPT (overwrite · merge · copy_for_coding) or RE-MINTED (new), so an
#: unknown string must be refused rather than fall into `else`: it imported as a project
#: with a FRESH project_uuid and the file's PRESERVED entity uuids, and every later import
#: of the file — a coding copy included — then died on the unique index as a 500.
IMPORT_MODES: tuple[str, ...] = ("new", "overwrite", "merge", "copy_for_coding")


class MergeDivergenceError(ValueError):
    """Track J · J3-2c: a merge was refused because the colleague's copy diverged
    from the target (re-segmentation or a code not in the shared codebook).

    Subclasses ``ValueError`` so the service's existing ``except ValueError`` paths
    (and the direct-call tests that ``pytest.raises(ValueError)``) still catch it,
    while the endpoint can catch it FIRST and surface ``.payload`` as a structured
    409 the UI can render as a per-source diff (the machine-readable half of the
    scope §7 gate; the full visualization is J3-3).
    """

    def __init__(self, message: str, payload: dict):
        super().__init__(message)
        self.payload = payload


# ── Export size bound (#842) ────────────────────────────────────────────

MAX_PROJECT_EXPORT_VALUES = 4_000_000
"""The largest project `.mmproject` will export, in dataset values.

🔴 **RAISED 8x FROM 500,000 ON 2026-08-30, AND THE BINDING CONSTRAINT MOVED.** Both halves
of the round trip were rebuilt together (#842 streaming export + #847 batched import) and
the whole trip was then driven end to end on the real 75,699 x 41 GSS corpus — 3,633,552
values — with a byte-for-byte fidelity check. **Measured, same machine, before and after:**

| | wall | peak RSS |
|---|---|---|
| export before | 118.6 s | 10,479 MB |
| export after  | **80.2 s** | **117 MB** |
| import before | 1,591 s (26:31) | <= 2,485 MB |
| import after  | **149 s** | 2,842 MB |

**The old bound was chosen on TIME and that argument is gone:** 500,000 values now import in
roughly 20 s, and the full 3.6 M round trip is ~230 s against a 15-minute client budget.

🔴 **The constraint was MEMORY and it WAS the FORMAT's. ✅ THAT HALF IS DONE (v7, 2026-09-21,
#958 steps 3–5): the whole-document parse no longer exists and `project.json` is 40 KB.**
The figure this paragraph was built on — `json.loads` of `project.json` at **2,611 MB**, 92%
of the import's total — is history.

🔴 **BUT THE BOUND MUST STILL NOT BE RAISED ON THAT NEWS, AND THE REASON IS THE MEASUREMENT.**
The import's peak fell **2,969 → 1,790 MB on BES and 2,845 → 1,235 MB on GSS** — NOT by the
2,611 MB the parse cost, because `ru_maxrss` is a high-water mark and the parse was HIDING
the next cost rather than stacking on it. The `(row_id, column_id) → id` map was the value
path's (#994 fixed it: GSS 1,235.9 → 100.9 MB). 🔴 **On a coding-heavy import the remaining peak
is the CONSENSUS REBUILD, not the application insert — measured 2026-09-23, and #958 had
guessed otherwise.** The applications insert in batches now (577.5 → 133.5 s on BES) and the
peak did not move (1,846 → 1,907 MB); the same import with `materialize_consensus_for_project`
switched off peaks at **445 MB**. That rebuild gathered every vote of the project into nested
dicts and held one pending ORM row per consensus decision until one final flush. ✅ **Since
2026-09-23 it gathers only targets with ≥2 eligible voters and flushes every 5,000 rows: BES
import 1,907 → 675 MB, byte-identical layer.** ✅ **And since 2026-09-24 that gather STREAMS one
ballot per target (#958's last step): the BES import peaks at 445.0 MB, exactly the consensus-off
floor.** #958 stays open on that floor, which is unattributed (this paragraph called the
streaming "the separable last step" until #1039 c).
**4,000,000 is still set just above the largest round trip actually verified** — do not raise
it on the strength of the time numbers, which are not what binds, nor on the format fix,
which moved the ceiling without removing it.

⚠️ **`MAX_DATASET_CELLS` is also 4,000,000 and this is NOT the same quantity.** That caps
CELLS in ONE dataset; this caps VALUES across the whole PROJECT, and a project may hold
several datasets. The two numbers coinciding is a convenience, not an invariant — quoting
one in the other's unit is exactly how the old 8x gap got reported as a bug.

⚠️ Dependency note (the internal design notes's blue block): the value is still derived from a MEASUREMENT
rather than from the `<256 MB` target, so it does not key on the parked cloud/VPS question.
But note that the measured peak is an order of magnitude over that target, so if the target
is ever reaffirmed, the FORMAT is what has to change.
"""


class ProjectTooLargeError(ValueError):
    """Refused: over `MAX_PROJECT_EXPORT_VALUES` (#842).

    ⚠️ A DISTINCT type, not a bare `ValueError`, for the same reason
    `DatasetTooLargeError` is (#797/#803): `export_project_endpoint` catches
    `ValueError` and re-raises it as **HTTPException(404)**, so a bare ValueError
    would tell the researcher their project was NOT FOUND. Every caller catches this
    one FIRST and shows its message verbatim.
    """


def project_export_size_error(n_values: int) -> str | None:
    """The refusal message for an over-bound project, or None if it fits.

    ONE function so the export endpoint, Duplicate Project and the overwrite
    safety-backup refuse at the same size with the same words — those three call
    `export_project` and all three were breaking with a raw `OperationalError`.

    ⚠️ The message must not offer `include_media=False` as a workaround: media is not
    counted here, so excluding it changes nothing about this limit. Advice that does
    not work is worse than none.
    """
    if n_values <= MAX_PROJECT_EXPORT_VALUES:
        return None
    return (
        f"This project holds {n_values:,} dataset values, over the "
        f"{MAX_PROJECT_EXPORT_VALUES:,} limit for a .mmproject file. "
        "Your data is not at risk and backups are unaffected — Settings → "
        "Backup & Data still covers this project in full, including its datasets. "
        "What this limit blocks is sharing a copy, duplicating the project, and "
        "merging a colleague's coding. A project comes under the limit if its "
        "datasets hold fewer records or fewer variables. A larger limit is planned."
    )


# The share of the limit at which the disclosure stops merely stating the size
# and starts warning (#974). Declared HERE, beside the limit it is a fraction of,
# because a threshold and the number it thresholds are two halves of one fact —
# separated, one gets changed and the other does not.
#
# 0.8 leaves 800,000 values of runway, which on the GSS corpus (75,699 records) is
# ~10 more computed variables. The remedy — removing variables or records — is not
# a five-minute job, so the warning has to arrive while there is still room to act
# rather than at the wall.
PROJECT_EXPORT_WARN_FRACTION = 0.8


def project_export_value_count(db: Session, project_id: int) -> int:
    """The quantity `MAX_PROJECT_EXPORT_VALUES` bounds, for ONE project.

    🔴 **Extracted so the REFUSAL and the DISCLOSURE count the same thing (#974).**
    A warning that predicts a refusal must be computed the way the refusal is, or
    the researcher is warned at one number and stopped at another — and the two
    would drift the first time either is touched.

    ⚠️ **This is the gate's quantity, NOT everything the archive carries, and
    that is now a DECIDED proxy rather than an open gap (#974, 2026-09-20).** The
    export streams `dataset_rows` too, and it is not counted.
    🔴 **Counting the derived rows was measured and REFUSED: it put the real GSS
    corpus at 4,087,746 of 4,000,000 — 102% — so a project that exports today
    would have stopped.** The limit cannot absorb the difference either: it was
    calibrated 2026-08-30 on a round trip carrying ~3.78M objects, and
    `MAX_PROJECT_EXPORT_VALUES`' own docstring forbids raising it while the FORMAT
    is what binds.
    ✅ **THE `row_scores` HALF OF THAT UNDERCOUNT NO LONGER EXISTS (#958 §6,
    2026-09-21): the export does not carry them at all.** The 12.5%-to-66.7% range
    measured across four real projects was tracking how metric-heavy each was —
    the axis that has now gone to zero, so on GSS the archive holds 454,194 fewer
    objects than the day that range was measured. ⚠️ **The remaining undercount is
    `dataset_rows` (plus `segments` and `code_applications` on a coded project) and
    it is real; do not read this as "the proxy is now exact".**
    ⚠️ The disclosure mirrors this deliberately: one that counted MORE than the
    gate would predict a refusal that does not come.

    ⚠️ MEASURED 2026-09-20 at 253 ms on 3,633,552 values. Passing the project's
    dataset ids inline to drop the `Dataset` join was tried and is 245 ms — 3%,
    not worth a second query shape for the same question.
    """
    return db.query(func.count(DatasetValue.id)).join(
        DatasetRow, DatasetValue.row_id == DatasetRow.id
    ).join(
        Dataset, DatasetRow.dataset_id == Dataset.id
    ).filter(Dataset.project_id == project_id).scalar() or 0


def assert_project_exportable(db: Session, project_id: int) -> None:
    """Refuse an over-bound project BEFORE the gather begins.

    ⚠️ Enforced in the SERVICE, not at a router: `export_project` has three callers
    (the export endpoint, `duplicate_project_endpoint`, and
    `_safety_export_before_overwrite`) and a router guard is not a guard on the
    operation (#589). One COUNT — it must not spend the memory it is refusing.
    """
    message = project_export_size_error(project_export_value_count(db, project_id))
    if message:
        raise ProjectTooLargeError(message)


# ── Serialization helpers ───────────────────────────────────────────────

def _get_columns(model) -> list[str]:
    """Get column names for an ORM model class."""
    return list(sa_inspect(model).columns.keys())


def _serialize_row(obj, columns: list[str]) -> dict:
    """Serialize an ORM object to a dict with _original_id."""
    data = {"_original_id": obj.id}
    for col in columns:
        if col == "id":
            continue
        val = getattr(obj, col)
        if isinstance(val, datetime):
            data[col] = val.isoformat()
        elif isinstance(val, enum.Enum):
            data[col] = val.value
        else:
            data[col] = val
    return data


#: #1470 (D72) — a non-merge import (Duplicate, "new", a coding copy) of a file whose OWN
#: withdrawal record names someone it still holds. Counts nothing and names no one: the
#: file may be a colleague's, and the project it came from is where the act belongs.
UNAPPLIED_WITHDRAWAL_MESSAGE = (
    "This project still holds the data of a participant whose withdrawal it records but "
    "never applied — the withdrawal was made in a copy of the project and reached it "
    "through a merge. Withdraw them in the project itself, on its Participants page, then "
    "export or duplicate it again."
)


def _refuse_withdrawn_in_file(data: dict, removed, import_mode: str) -> None:
    """#1190 — a file that holds a withdrawn person, where skipping cannot be enough.

    - Any mode but a merge: the file's rows are INSERTED, so her turns would arrive
      with their words and her speaker with her name. Refused (fail closed, the
      withdrawal's own posture); a copy made after the withdrawal imports.
    - A merge: a turn spoken by her that the withdrawal never blanked — a source the
      copy added. The merge would insert it with her words.
    Counts only in the sentence, never a name.
    """
    from . import tombstones as _tomb
    if not removed:
        return
    hers = {
        p["_original_id"] for p in data.get("participants", [])
        if removed.withdrawn_participant(p.get("uuid"), p.get("identifier"))
    }
    if import_mode != "merge":
        # ⚠️ The blanked-turn arm is NOT redundant with `hers` (r3's M13): a copy whose
        # holder deleted her participant row — an ordinary participant delete, which
        # only orphans — still carries her turns with their words and her speaker
        # with her name, and then nothing else in the file names her.
        from .withdrawal_redaction import BLANKED_SEGMENT_TEXT

        def _still_held(t) -> int:
            """What of hers, as the record ``t`` names it, the file still carries."""
            return sum(
                1 for p in data.get("participants", [])
                if t.withdrawn_participant(p.get("uuid"), p.get("identifier"))
            ) + sum(
                1 for r in data.get("dataset_rows", [])
                if t.has(_tomb.DATASET_ROW, r.get("uuid"))
            ) + sum(
                1 for sg in data.get("segments", [])
                if t.has(_tomb.SEGMENT_BLANKED, sg.get("uuid"))
                and sg.get("text") != BLANKED_SEGMENT_TEXT
            )

        # (A speaker the withdrawal DELETED — an orphan combined "Maria & Sam" — needs no
        # arm: it exists only through merges of her turns, so a file holding it holds
        # those turns unblanked, which the arm above counts.)
        if _still_held(removed):
            # #1470 (D72) — the FILE's OWN record names what the file still holds: the
            # project it came from stored a colleague's withdrawal through a merge and
            # never applied it (possible until 1.5.9). "A copy exported after the
            # withdrawal" would be that project again; withdrawing them there is the
            # remedy (measured). An older copy carries no record naming her, so it keeps
            # the sentence below.
            if _still_held(_tomb.from_file(data.get("tombstones"))):
                raise ValueError(UNAPPLIED_WITHDRAWAL_MESSAGE)
            raise ValueError(
                "This file holds data of a participant who withdrew from this project, "
                "so it cannot be imported here. Import a copy exported after the "
                "withdrawal."
            )
        return
    her_speakers = {
        sp["_original_id"] for sp in data.get("speakers", [])
        if sp.get("participant_id") in hers
    }
    # …and by her TURNS, for a copy that no longer links her speaker to her (its
    # holder deleted her participant row): the speaker of a turn the withdrawal
    # blanked, except a MERGE RESULT, whose speaker may be another person's or a
    # combined one (#1320's history walk reached it through her words, not her voice).
    merge_results = {
        sg.get("merged_into_id") for sg in data.get("segments", []) if sg.get("merged_into_id")
    }
    her_speakers |= {
        sg.get("speaker_id") for sg in data.get("segments", [])
        if sg.get("speaker_id") is not None
        and sg.get("_original_id") not in merge_results
        and removed.has(_tomb.SEGMENT_BLANKED, sg.get("uuid"))
    }
    unseen = sum(
        1 for sg in data.get("segments", [])
        if sg.get("speaker_id") in her_speakers
        and not removed.has(_tomb.SEGMENT_BLANKED, sg.get("uuid"))
    )
    if unseen:
        raise ValueError(
            f"This copy holds {unseen} turn(s) spoken by a participant who withdrew from "
            "this project, in a source this project does not have. Merging would add "
            "their words. Delete that source from the copy and export it again."
        )


def _export_tombstones(db: Session, project_uuid: str | None) -> list[dict]:
    """#1190 — the project's removal tombstones, as the file carries them."""
    from ..models.removal_tombstone import RemovalTombstone
    if not project_uuid:
        return []
    return [
        {"entity_type": t, "entity_uuid": u, "identifier_hash": h, "reason": r}
        for t, u, h, r in db.query(
            RemovalTombstone.entity_type, RemovalTombstone.entity_uuid,
            RemovalTombstone.identifier_hash, RemovalTombstone.reason,
        ).filter(RemovalTombstone.project_uuid == project_uuid)
        .order_by(RemovalTombstone.id)
    ]


def _serialize_all(objects, columns: list[str]) -> list[dict]:
    """Serialize a list of ORM objects."""
    return [_serialize_row(obj, columns) for obj in objects]


# ── Streaming the three entities that scale with the DATA (#842) ────────────
#
# 🔴 **MEASURED 2026-08-30 on the real 75,699 x 41 GSS corpus (3,633,552 values), and the
# baseline was WORSE than #842 projected: 118.6 s at 10,479 MB peak RSS** for a 35.7 MB
# archive. (#842's scoping note projected ~5 GB and expected a crash first; with 19 GB free
# it did not crash, it just took ten gigabytes.) The cost is three copies of the same data
# alive at once — ORM instances, then dicts, then one `json.dumps` string.
#
# Everything else in the export is bounded by the project's STRUCTURE (conversations, codes,
# canvases). These three are bounded by the DATA:
#   dataset_values 3,633,552 · row_scores 454,194 · dataset_rows 75,699
# ⚠️ **`row_scores` is named NOWHERE in #842** and appears the moment a researcher computes
# a scale score — 17 metrics x 75,699 records here. A fix aimed only at `dataset_values`
# leaves half a million rows on the old path.
#
# 🔴 **CORE SELECT, NOT ORM `yield_per`.** An ORM `yield_per` still constructs instances and
# registers them in the Session's identity map, so the peak is unchanged — the streaming has
# to bypass the ORM entirely. `_stream_core_rows` returns plain `Row` mappings, which are
# discarded per partition.
#
# ⚠️ **The serialized dict must be IDENTICAL to the ORM path's**, and that is verified by a
# differential rather than assumed (`tests/test_portability_stream_equivalence.py`): SQLAlchemy
# applies the same result processors to a Core select of the table, so `DateTime` yields
# `datetime` and an `Enum` column yields the Python enum — the two branches below are the same
# two `_serialize_row` has, for the same reason.

#: Rows per streamed partition. Small enough that a partition's dicts are a rounding error
#: against the archive; large enough that the per-partition overhead disappears.
STREAM_PARTITION_ROWS = 5_000


class _StreamedEntity:
    """Placeholder in `project_data` marking a key whose rows are streamed, not materialised.

    It occupies the key's ORIGINAL POSITION so the emitted `project.json` keeps the same key
    order as the pre-streaming export — which is what lets two exports of an unchanged
    project be compared byte for byte.
    """

    __slots__ = ("model", "columns", "whereclause", "order_by")

    def __init__(self, model, columns, whereclause, order_by):
        self.model = model
        self.columns = columns
        self.whereclause = whereclause
        self.order_by = order_by


class _DroppedEntity(_StreamedEntity):
    """A data-scaled entity whose MEMBER is still written and whose ROWS are not (#958 §6).

    🔴 **THE MEMBER IS NOT OPTIONAL AND THE ROWS ARE.** `_read_manifest_and_check_format`
    refuses a v7 archive that is missing an entity member, so "we deliberately carry none
    of these" has to be an EMPTY member — exactly the shape an entity that simply has no
    rows takes. Deleting the key from `JSONL_ENTITY_KEYS` instead would make a fresh export
    and a v7 archive written last week differ in their member SET, which is the one thing
    the presence check exists to make unambiguous.

    ⚠️ **It is a TYPE rather than a `whereclause=None` argument, on purpose.** A null
    predicate already means "this project has nothing to select" (`_stream_core_rows`
    returns immediately on it), and the two facts must not share one value — a reader
    meeting `_StreamedEntity(RowScore, cols, None, …)` sees a bug, and the next person to
    "fix" it restores half a million derived rows to every archive.
    """

    __slots__ = ()

    def __init__(self, model, columns):
        super().__init__(model, columns, None, model.id)


#: Python types a column's values are known to be when its SQL type declares one of
#: them — none can be a `datetime` or an `enum.Enum`, so the per-value conversion check
#: is skipped for such columns (#1015).
_PLAIN_PYTHON_TYPES = (int, str, float, bool)


def _is_plain_column(column) -> bool:
    """True when a column's values can never need `_serialize_row`'s conversions."""
    try:
        return column.type.python_type in _PLAIN_PYTHON_TYPES
    except NotImplementedError:  # e.g. JSON — no declared Python type, so check each value
        return False


def _core_row_serializer(table, columns: list[str]):
    """Build a function serializing one Core result row of `table` (selected whole).

    Mirrors `_serialize_row` — keep the two in step; `test_portability_stream_equivalence.py`
    compares them value for value. ⚠️ **Decided once per entity, not per value (#1015):**
    a column whose declared Python type is plain is copied as-is, and only the others
    take the `datetime` / `Enum` checks. On a 1.2M-value export the per-value `isinstance`
    pair was ~4 s for columns that are integers and text by construction. Values are read
    by POSITION, which is `select(table)`'s column order.
    """
    position = {c.name: i for i, c in enumerate(table.columns)}
    id_at = position["id"]
    fields = [
        (col, position[col], _is_plain_column(table.c[col]))
        for col in columns if col != "id"
    ]

    def serialize(row) -> dict:
        data = {"_original_id": row[id_at]}
        for col, at, plain in fields:
            val = row[at]
            if plain:
                data[col] = val
            elif isinstance(val, datetime):
                data[col] = val.isoformat()
            elif isinstance(val, enum.Enum):
                data[col] = val.value
            else:
                data[col] = val
        return data

    return serialize


def _stream_core_rows(db: Session, spec: "_StreamedEntity"):
    """Yield serialized dicts for one streamed entity, a partition at a time.

    ⚠️ **Through `db.connection()`, not `db.execute` (#1015).** A Core select run through
    the SESSION still passes every row through the ORM loading layer — measured at ~13%
    of a 1.2M-value export for rows that come out as the same `Row` either way. The
    connection is the Session's own, so the read sees the same transaction.
    """
    if spec.whereclause is None:
        return
    table = spec.model.__table__
    serialize = _core_row_serializer(table, spec.columns)
    stmt = (
        sa_select(table)
        .where(spec.whereclause)
        .order_by(spec.order_by)
        .execution_options(yield_per=STREAM_PARTITION_ROWS)
    )
    for partition in db.connection().execute(stmt).partitions():
        for row in partition:
            yield serialize(row)


# ── The data-scaled entities live in their OWN zip entries (format v7) ──────
#
# 🔴 **THE MEASUREMENT THAT DECIDED THIS: on BOTH real corpora the data-scaled arrays are
# 100.0% of `project.json` to one decimal place** (GSS 517,678,259 of 517,777,682 B; BES
# 427,360,177 of 427,398,554 B). Everything else — the project, the codebook, the coders,
# the configs — is 97 KB on GSS and 37 KB on BES. So the document a reader has to parse
# whole is ENTIRELY the part that scales with the researcher's data, and `json.loads` of
# it was **2,611 MB, 92% of the import's peak**.
#
# Splitting those five keys into newline-delimited entries REMOVES that parse rather than
# accelerating it: `for line in entry` is streaming by construction, and it mirrors the
# write side, which has streamed since #842/#958. A streaming JSON parser (`ijson`) was
# the alternative and was rejected — it is a new production dependency, with a C backend
# and PyInstaller implications, solving a problem that stops existing once `project.json`
# is 97 KB. Full evidence: the internal design notes.
#
# ⚠️ **THIS IS THE WHOLE REASON v7 IS A REFUSAL GATE.** A v6 build meeting a v7 file would
# read `data.get("dataset_values", [])` as `[]` and import the dataset with NO VALUES — v4's
# silent-wrongness case at the worst possible scale. The version bump is what turns that
# into a clean "created by a newer version" refusal.
#
# 🔴 **THE SET IS DECLARED ONCE, AND THE EXPORT FAILS CLOSED AGAINST IT.** The writer emits
# an entry for every `_StreamedEntity` in `project_data` and `_assert_entity_entries_match`
# refuses to export if that set and this tuple disagree — in EITHER direction. A sixth
# streamed entity that nobody registered here would otherwise be written to an entry the
# importer never opens (silent loss), and a registered key nobody streams would make every
# v7 archive fail the reader's presence check.
JSONL_ENTITY_KEYS: tuple[str, ...] = (
    "segments",
    "code_applications",
    "dataset_rows",
    "dataset_values",
    "row_scores",
)

#: The first format version that carries per-entity entries. A file at or above this
#: MUST contain every one of them — see `_attach_entity_rows`.
JSONL_FORMAT_VERSION = 7

# ── Who asks `remap["dataset_values"]` a question (#994) ─────────────────────
#
# 🔴 **THE VALUE REMAP IS PARTIAL SINCE #994, AND THESE TWO TUPLES ARE WHY IT IS
# SAFE.** It used to hold every imported value — 3.6 M entries on the GSS corpus,
# of which ZERO were ever read, because that project codes no dataset cells. It
# now holds exactly the ids something downstream asks for, collected from here
# BEFORE the insert loop runs.
#
# 🔴 **SO A NEW CONSUMER THAT IS NOT DECLARED HERE GETS `None` AND LOSES ITS
# TARGET, SILENTLY** — an excerpt, a coding or a note pointing at nothing. That
# is a worse failure than the memory it saves, so it is not left to memory:
# `tests/test_portability_value_remap.py` scans this module for every reader of
# `remap["dataset_values"]` and fails, with instructions, on one these do not
# cover.
#
# ⚠️ **The filed entry said there were THREE readers. There are FOUR** — it
# missed `text_coding_config.starred_value_ids`, which is the JSON-id class this
# file's own §6 rule warns about (an id inside a JSON column is invisible to both
# the FK pass and a grep for the FK's name). Enumerate by what READS the remap.

#: Entity keys whose rows carry a `dataset_value_id` FK.
# #958 — the ORM half. Code applications import through a Core `executemany` in batches
# of this many rows, and a MERGE resolves duplicates one batch at a time. A module
# constant so a test can make a batch boundary fall where it wants one: the per-row loop
# this replaced treated a duplicate of a row inserted MOMENTS earlier as a duplicate, and
# only a boundary INSIDE a small fixture can show that still holds across batches.
CODE_APPLICATION_IMPORT_BATCH = 5_000

_VALUE_REF_FK_ENTITIES: tuple[str, ...] = ("excerpts", "notes", "code_applications")

#: `(entity key, field)` for a JSON ARRAY of dataset-value ids on a singleton entity.
_VALUE_REF_JSON_FIELDS: tuple[tuple[str, str], ...] = (
    ("text_coding_config", "starred_value_ids"),
)


def _referenced_dataset_value_ids(data: dict) -> set[int]:
    """Every ORIGINAL dataset-value id anything downstream of section n will ask for.

    ⚠️ **`code_applications` is a STREAMED entity, so this costs one extra pass over
    that entry** — the trade #994 makes, and the reason both corpus shapes were
    measured rather than one: it is a large win where values outnumber codings and
    roughly neutral where they do not. The other three carriers are inline and small.
    """
    wanted: set[int] = set()
    for key in _VALUE_REF_FK_ENTITIES:
        for item in data.get(key) or ():
            value_id = item.get("dataset_value_id")
            if isinstance(value_id, int) and not isinstance(value_id, bool):
                wanted.add(value_id)
    for key, field in _VALUE_REF_JSON_FIELDS:
        entity = data.get(key)
        if not isinstance(entity, dict):
            continue
        # ⚠️ **A JSON STRING, not a list.** `TextCodingConfig.starred_value_ids` is a
        # `Text` column the router `json.dumps` into, and `_serialize_all` copies the
        # column verbatim — so the archive carries `"[7100]"`. Iterating it as a list
        # yields CHARACTERS, which are not ints, so the collector would have returned
        # an empty set and every starred cell would have kept its SOURCE id
        # (`_remap_json_id_array` falls back to the original when the remap misses).
        raw = entity.get(field)
        if isinstance(raw, str):
            try:
                raw = json.loads(raw)
            except (json.JSONDecodeError, TypeError):
                continue
        if not isinstance(raw, list):
            continue
        for value_id in raw:
            if isinstance(value_id, int) and not isinstance(value_id, bool):
                wanted.add(value_id)
    return wanted


def _entity_entry_name(key: str) -> str:
    """The zip member holding one entity's rows. Flat, so no `documents/`/`media/` clash."""
    return f"{key}.jsonl"


def _assert_entity_entries_match(project_data: dict) -> dict[str, "_StreamedEntity"]:
    """Return the streamed specs, refusing to export if they disagree with the constant."""
    streamed = {
        k: v for k, v in project_data.items() if isinstance(v, _StreamedEntity)
    }
    if set(streamed) != set(JSONL_ENTITY_KEYS):
        raise RuntimeError(
            "The streamed entity set and JSONL_ENTITY_KEYS disagree "
            f"({sorted(streamed)} vs {sorted(JSONL_ENTITY_KEYS)}). A streamed entity that "
            "is not registered would be written to an entry the importer never opens; a "
            "registered key that is not streamed would make every archive fail the "
            "reader's presence check. Register it in JSONL_ENTITY_KEYS."
        )
    return streamed


def _write_project_json(fh, project_data: dict, db: Session) -> None:
    """Write `project.json` incrementally into an open zip entry.

    ⚠️ **Compact separators, not `indent=2`.** Measured on this corpus: pretty-printing the
    same payload is ~34% more bytes and several times the `dumps` time, for a file no human
    reads — it is machine exchange, and `json.tool` is one command away if anyone needs to
    look. This alone is a large share of the peak the old path paid.

    🔴 **A STREAMED ENTITY IS SKIPPED ENTIRELY, NOT WRITTEN AS `[]` (v7).** Its rows are in
    `{key}.jsonl`; writing an empty array here as well would give a reader two answers to
    the same question, and the one it happened to read first would silently be the wrong
    one. The key's ABSENCE from this document is what makes the entry the only source.
    """
    fh.write(b"{")
    first = True
    for key, value in project_data.items():
        if isinstance(value, _StreamedEntity):
            continue
        if not first:
            fh.write(b",")
        first = False
        fh.write(json.dumps(key).encode() + b":")
        fh.write(json.dumps(value, separators=(",", ":")).encode())
    fh.write(b"}")


#: One compact encoder, reused. `json.dumps(..., separators=...)` builds a NEW
#: `JSONEncoder` on every call whenever any argument differs from the defaults, which at
#: one call per row was measurable on its own (#1015). Same settings, same bytes.
_JSONL_ENCODER = json.JSONEncoder(separators=(",", ":"))

#: Rows encoded before one write to the zip entry. Every `fh.write` is a zlib `compress`
#: call plus a CRC update; two per row was 2.36M calls and ~12 s of a 1.2M-value export
#: (#1015). Batching changes when bytes reach the compressor, never which bytes.
_JSONL_WRITE_BATCH = 2_000


def _write_entity_jsonl(fh, spec: "_StreamedEntity", db: Session) -> int:
    """Write one entity's rows as newline-delimited JSON. Returns the row count.

    One encoding per row, exactly as the inline writer did — the bytes of each row are
    unchanged, so the only difference between a v6 and a v7 archive is where the commas
    and the brackets went. Lines are joined and written `_JSONL_WRITE_BATCH` at a time.
    """
    encode = _JSONL_ENCODER.encode
    n = 0
    lines: list[str] = []
    for item in _stream_core_rows(db, spec):
        lines.append(encode(item))
        n += 1
        if len(lines) >= _JSONL_WRITE_BATCH:
            fh.write(("\n".join(lines) + "\n").encode())
            lines.clear()
    if lines:
        fh.write(("\n".join(lines) + "\n").encode())
    return n


#: The reader's twin of `_JSONL_ENCODER`: default settings, i.e. what `json.loads` uses.
_JSONL_DECODER = json.JSONDecoder()


class _ArchiveRows:
    """A RE-ITERABLE view over one entity's rows inside an open archive.

    🔴 **RE-ITERABLE, NOT A GENERATOR, AND THAT IS THE ENTIRE REQUIREMENT.** The import
    makes more than one pass over four of the five: a merge reads `dataset_rows` once for
    its uuids and once to insert; the value loop reads `dataset_values` once to insert and
    again to rebuild the remap; `_assert_merge_compatible` and `import_project` between
    them read `segments` four times. **A one-shot generator yields NOTHING on the second
    pass, silently** — and on the remap rebuild that means every excerpt, note and coding
    attached to a dataset value loses its target. Each `__iter__` opens the member afresh.

    ⚠️ **NO `__len__`, deliberately.** Counting costs a full pass, so a caller that wants a
    count must take one knowingly; without this a stray `len()` would quietly decompress
    half a gigabyte. `bool()` is answered from the zip directory instead (`file_size` is
    the UNCOMPRESSED size, so `> 0` is exactly "at least one row").
    """

    __slots__ = ("_zf", "_name")

    def __init__(self, zf: zipfile.ZipFile, name: str):
        self._zf = zf
        self._name = name

    def __iter__(self):
        # ⚠️ **Two per-line costs removed (#1015), same values out.** A `ZipExtFile`'s own
        # `readline` is Python code — a 1 MB `BufferedReader` splits lines in C. And
        # `json.loads(bytes)` sniffs the encoding on EVERY call; the writer emits UTF-8
        # only, so each line is decoded once and parsed as text (`utf-8-sig` so a BOM a
        # foreign tool might add to the first line is still tolerated, as `loads` did).
        decode = _JSONL_DECODER.decode
        with self._zf.open(self._name) as raw, io.BufferedReader(raw, 1 << 20) as fh:
            for line in fh:
                line = line.strip()
                if not line:
                    # Only the trailing newline can produce one; a blank line in the
                    # middle would be a damaged archive, and skipping it loses nothing
                    # a stricter reader could have recovered.
                    continue
                yield decode(line.decode("utf-8-sig"))

    def __bool__(self) -> bool:
        try:
            return self._zf.getinfo(self._name).file_size > 0
        except KeyError:  # pragma: no cover — presence is checked at attach time
            return False

    def __repr__(self) -> str:  # pragma: no cover — diagnostics only
        return f"<_ArchiveRows {self._name!r}>"


def _entity_rows(zf: zipfile.ZipFile, data: dict, key: str, names: set[str] | None = None):
    """One entity's rows: the v7 entry when present, else the v<=6 inline list.

    TOLERANT by design — this is the form the merge PREVIEW's fallback wants, where a
    missing entry means "an older archive" and nothing worse. `_attach_entity_rows` is the
    strict form the IMPORT uses.
    """
    name = _entity_entry_name(key)
    if name in (names if names is not None else set(zf.namelist())):
        return _ArchiveRows(zf, name)
    return data.get(key, [])


def _attach_entity_rows(zf: zipfile.ZipFile, data: dict, file_version: int) -> None:
    """Point `data`'s data-scaled keys at their archive entries, in place.

    Injecting the readers into the parsed dict under the SAME keys is what lets every
    consumer keep reading `data.get("segments", [])` — the alternative was threading a
    second object through `_assert_merge_compatible` and eleven loops, where the one site
    that kept using `data` would have been a silent no-op.

    🔴 **A v7 ARCHIVE MISSING AN ENTRY IS REFUSED, NEVER READ AS EMPTY** — by
    `_read_manifest_and_check_format`, which both doors call, so the refusal happens
    before the in-place safety copy rather than after it. The arm below is the same
    rule reached from the other side and cannot fire in practice; it stays because a
    caller that reached here with a member missing would otherwise silently import an
    empty entity, which is the one outcome this whole change must not have.
    """
    names = set(zf.namelist())
    for key in JSONL_ENTITY_KEYS:
        name = _entity_entry_name(key)
        if name in names:
            data[key] = _ArchiveRows(zf, name)
        elif file_version >= JSONL_FORMAT_VERSION:  # pragma: no cover — see above
            raise ValueError(
                f"Invalid project file: format version {file_version} carries each "
                f"entity in its own entry and '{name}' is missing. The archive is "
                "incomplete — ask for a fresh export rather than importing it."
            )
        # v<=6: the rows are inline in `project.json` and `data[key]` already holds them.


# ── Coders: which of a coder's fields travel (#1027) ────────────────────
#
# 🔴 A coder is a global `User`, and a `User` row mixes facts about the PERSON with
# facts about the INSTALL that held them. The export used to take every column but
# `password_hash`, and the import built the coder by reflection, so a colleague's
# `last_active_at` ("I last switched to this coder at 14:02") arrived here as if it
# were ours — and `auth.ensure_default_user` picks the newest one whenever a session
# is missing. The next morning the app opened as the colleague, silently, and
# everything coded from then on was attributed to them. Executed, 2026-09-24.
#
# ⚠️ NEITHER DEFAULT IS SAFE, so neither is a default. Travel-by-default is how
# `last_active_at` leaked; stay-by-default would silently drop the next IDENTITY
# field (as `machine_provenance` was). Every column is in exactly one of these two
# sets, and `test_coder_import_identity.py` fails on a column in neither.

#: The fields that describe the coder, and so travel with their coding.
#: `archived` is here on purpose: DEC-F keeps an archived coder out of consensus and
#: reliability, so it is part of the analysis the colleague saw, and the merge
#: preview shows it. `created_at` is descriptive and read by no selection.
CODER_PORTABLE_FIELDS: tuple[str, ...] = (
    "username", "display_color", "coder_type", "archived", "machine_provenance",
    "created_at",
    # #1352 / #1246 — WHO the coder is, minted on the install that created them. Never
    # fresh-stamped by any import mode (a person is the same person in every copy).
    "uuid",
)

#: The fields that belong to the install. Never written into a file, and never read
#: out of one — a file exported before #1027 still carries `last_active_at` and
#: `is_admin`, and the import must not trust them.
CODER_INSTALL_FIELDS: tuple[str, ...] = (
    "id", "password_hash", "is_admin", "last_active_at",
)


def _portable_coder_item(item: dict) -> dict:
    """The part of an archived coder entry the import may use: its remap key and the
    portable fields. Anything else in the entry is ignored, whatever wrote it."""
    kept = {k: item[k] for k in CODER_PORTABLE_FIELDS if k in item}
    kept["_original_id"] = item["_original_id"]
    return kept


# ── Which local coder a file coder may land on (#1034) ─────────────────────────
#
# A name is a string somebody typed. Matching on it ALONE let a file's MACHINE coder
# land on a local PERSON of the same name — whose codings then VOTE in consensus and
# enter reliability — and let two configurations of one model collapse into one coder,
# re-labelling the imported codings with the local configuration. Both were executed
# by the 2026-09-24 audit.

#: A person and a machine are different kinds of coder; neither may stand in for the
#: other (a machine never votes, a person's codings never join the machine layer).
CODER_MISMATCH_KIND = "kind"
#: Two configurations of one model are two coders (`machine_coder.py`).
CODER_MISMATCH_CONFIGURATION = "configuration"


def _file_coder_identity(item: dict) -> tuple[str, dict | None]:
    """A file coder's (kind, configuration), read exactly as the import will land it:
    the kind through `normalize_coder_type` (fail-closed onto `human`), the
    configuration through the ONE parser a local coder's goes through."""
    kind = normalize_coder_type(item.get("coder_type"))
    provenance = (
        machine_coder.parse_stored_provenance(item.get("machine_provenance"))
        if kind == CODER_TYPE_MACHINE else None
    )
    return kind, provenance


def coder_match_refusal(item: dict, local: User) -> str | None:
    """Why this file coder may NOT be mapped onto `local`, or None when it may.

    🔴 **ONE predicate for the preview AND the import** — the name-match the preview
    proposes, the silent name-match an import without a decision falls back to, and an
    explicit `match` decision all ask it. A preview that proposed a match the import
    would refuse (or the reverse) is #974's rule broken in miniature.
    """
    kind, provenance = _file_coder_identity(item)
    if normalize_coder_type(local.coder_type) != kind:
        return CODER_MISMATCH_KIND
    if kind == CODER_TYPE_MACHINE and not machine_coder.same_configuration(
        machine_coder.read_provenance(local), provenance,
    ):
        return CODER_MISMATCH_CONFIGURATION
    return None


def _file_coder_uuid(item: dict) -> str | None:
    """A file coder's identity, or None — read tolerantly: SQLite enforces no length,
    so anything but a short string is treated as no identity, never as one."""
    value = item.get("uuid")
    return value if isinstance(value, str) and 0 < len(value) <= 36 else None


def coder_by_identity(db: Session, item: dict) -> User | None:
    """The local coder this file coder IS (#1352): the same `users.uuid`, and a coder it
    may land on (`coder_match_refusal` — one predicate, as for a name). None when the
    file carries no identity (an older build's file), when no local coder holds it, or
    when the holder is of another kind or configuration (a hand edit or a reconfigured
    model: then the identity is NOT trusted and the name rules decide)."""
    file_uuid = _file_coder_uuid(item)
    if file_uuid is None:
        return None
    local = db.query(User).filter(User.uuid == file_uuid).first()
    if local is None or coder_match_refusal(item, local) is not None:
        return None
    return local


#: Import modes that keep the PROJECT's identity for a colleague to code and merge back.
#: In a coding copy the file's coders are, by the mode's meaning, other people: none of
#: them lands on a local coder by NAME (#1352 — every install's first coder is
#: "Researcher", so the lead's codings landed on the colleague's own coder).
_NEVER_LAND_BY_NAME_MODES = frozenset({"copy_for_coding"})


def _coder_mismatch_sentence(item: dict, local: User, reason: str) -> str:
    """The refusal a direct caller gets for a `match` decision the predicate refuses.
    The confirm screen never sends one — it offers only eligible targets."""
    name = item.get("username") or "this coder"
    if reason == CODER_MISMATCH_KIND:
        file_kind = "a machine coder" if _file_coder_identity(item)[0] == CODER_TYPE_MACHINE else "a person"
        local_kind = "a machine coder" if normalize_coder_type(local.coder_type) == CODER_TYPE_MACHINE else "a person"
        return (
            f"“{name}” in the file is {file_kind} and “{local.username}” here is "
            f"{local_kind}, so one cannot stand in for the other. Add “{name}” as a new "
            "coder instead."
        )
    return (
        f"“{name}” in the file was run with a different configuration from "
        f"“{local.username}” here — two configurations of one model are two coders. "
        f"Add “{name}” as a new coder instead."
    )


# ── Export ──────────────────────────────────────────────────────────────

def export_project(
    db: Session,
    project_id: int,
    docs_dir: Path,
    media_dir: Path | None = None,
    include_media: bool = True,
) -> io.BytesIO:
    """Export a project as an in-memory .mmproject ZIP.

    Returns a BytesIO buffer containing the ZIP. Raises ValueError
    if the project is not found.
    """
    project = db.query(Project).filter(Project.id == project_id).first()
    if not project:
        raise ValueError(f"Project {project_id} not found")

    # #842 — refuse an over-bound project here, before a single entity is loaded.
    assert_project_exportable(db, project_id)

    # Pre-compute column lists once
    cols = {
        m: _get_columns(m)
        for m in [
            Project, Participant, Speaker, Conversation, Document, Observation,
            SegmentGroup, Segment, CodeCategory, Code, CodeEquivalenceGroup,
            CodeSet, CodingMark,
            CodeApplication,
            Note, Memo, Excerpt, Dataset, DatasetColumn, DatasetRow,
            DatasetValue, RecodeDefinition, EquivalenceGroup,
            AnalysisDomain, AnalysisDomainMember, MetricDefinition,
            ComputedResult, RowScore, StatisticalTest,
            MaterialCollection, Material, ScratchpadEntry,
            TextCodingConfig, QuoteBoardConfig,
            Canvas, CanvasTheme,
            CanvasThemeRelationship, CanvasPendingItem,
        ]
    }
    # Coders are global Users (Track J · J1): the portable fields only, by explicit list
    # (#1027) — never "every column but the password".
    cols[User] = list(CODER_PORTABLE_FIELDS)

    # ── Query all entities ──────────────────────────────────────────

    participants = db.query(Participant).filter(
        Participant.project_id == project_id
    ).all()

    speakers = db.query(Speaker).filter(
        Speaker.project_id == project_id
    ).all()

    conversations = db.query(Conversation).filter(
        Conversation.project_id == project_id
    ).all()
    conv_ids = [c.id for c in conversations]

    documents = db.query(Document).filter(
        Document.project_id == project_id
    ).all()
    doc_ids = [d.id for d in documents]

    observations = db.query(Observation).filter(
        Observation.project_id == project_id
    ).all()
    obs_ids = [o.id for o in observations]

    segment_groups = db.query(SegmentGroup).filter(
        SegmentGroup.conversation_id.in_(conv_ids)
    ).all() if conv_ids else []

    # Segment has no project_id — it is gathered through its parents, so EVERY
    # Segment parent needs a branch here. A missing one is silent data loss that
    # cascades: the predicate below is the root of the code_applications and coders
    # chains (notes are gathered by their own parents, excerpts by project).
    # #958 — the parent predicate is built ONCE and reused: the streamed
    # serialization below and the code-application subquery. Copies of an `or_` over
    # three parents is how a fourth parent gets added to one of them and not the
    # other (the §6 rule, from the other side).
    _seg_parent_clauses = []
    if conv_ids:
        _seg_parent_clauses.append(Segment.conversation_id.in_(conv_ids))
    if doc_ids:
        _seg_parent_clauses.append(Segment.document_id.in_(doc_ids))
    if obs_ids:
        _seg_parent_clauses.append(Segment.observation_id.in_(obs_ids))
    segment_parent_clause = sa_or(*_seg_parent_clauses) if _seg_parent_clauses else None

    # STREAMED (#958). Segments used to be materialised as ORM objects purely to be
    # serialized — and a segment carries its TEXT, so a transcript-heavy project paid
    # the whole corpus in memory before a byte was written. `Ferncrest` measured them at
    # 40.3% of its `project.json`, the largest single key, which is why they join the
    # streamed set alongside the three from #842.
    segments = _StreamedEntity(
        Segment, cols[Segment], segment_parent_clause, Segment.id,
    )
    # 🔴 #1039 (c): a `segment_ids` LIST was built here — every segment id of the
    # project, 1.2 million on the BES corpus — "for the note and excerpt chains", and
    # nothing read it: notes are gathered by their parents and excerpts by project.
    # Removed rather than kept as a comment's promise.

    code_categories = db.query(CodeCategory).filter(
        CodeCategory.project_id == project_id
    ).all()

    codes = db.query(Code).filter(
        Code.project_id == project_id
    ).all()

    code_equivalence_groups = db.query(CodeEquivalenceGroup).filter(
        CodeEquivalenceGroup.project_id == project_id
    ).all()

    # Row 48 — code sets. Project-scoped like every other codebook entity, and
    # gathered BEFORE codes matter because `Code.code_set_id` points at these.
    code_sets_rows = db.query(CodeSet).filter(
        CodeSet.project_id == project_id
    ).all()

    # #1629 — who has finished coding what. Every coder's, whoever exports: a blind coder's
    # file is the merge's transport, as their colleagues' codings in it are.
    coding_marks = db.query(CodingMark).filter(
        CodingMark.project_id == project_id
    ).order_by(CodingMark.id).all()

    # CodeApplications: via segments or dataset values
    datasets = db.query(Dataset).filter(
        Dataset.project_id == project_id
    ).all()
    dataset_ids = [d.id for d in datasets]

    dataset_columns = db.query(DatasetColumn).filter(
        DatasetColumn.dataset_id.in_(dataset_ids)
    ).all() if dataset_ids else []
    col_ids = [c.id for c in dataset_columns]

    # STREAMED (#842) — see `_StreamedEntity`. Not materialised; the rows go straight into
    # the zip entry a partition at a time.
    dataset_rows = _StreamedEntity(
        DatasetRow,
        cols[DatasetRow],
        DatasetRow.dataset_id.in_(dataset_ids) if dataset_ids else None,
        DatasetRow.id,
    )

    # #842 — JOIN BACK to the dataset; never materialise a project-wide id list.
    #
    # This used to build `row_ids` and hand it to `.in_()`. SQLAlchemy renders ONE
    # BIND PARAMETER PER ELEMENT and SQLite's SQLITE_MAX_VARIABLE_NUMBER is exactly
    # 250,000 (measured by bisection), so a real survey raised a raw OperationalError
    # that reached the researcher as an unexplained failure — on export, on Duplicate
    # Project, and on the safety backup an overwrite-import takes first.
    #
    # `dataset_ids` is bounded by the project's dataset COUNT, so passing it by value
    # is safe; the row and value sets are not, so they are joined instead. Measured
    # 2026-08-27 on a 3,633,552-value corpus: identical result sets, 0.45 s, no memory
    # growth. `order_by` keeps the archive reproducible so two exports of an unchanged
    # project can be compared — the shape the v1.5.0 round-trip guard needs.
    # STREAMED (#842). The join-back stays exactly as it was — it is what keeps a
    # project-wide id list out of `.in_()`; streaming is a separate concern layered on top.
    dataset_values = _StreamedEntity(
        DatasetValue,
        cols[DatasetValue],
        (
            DatasetValue.row_id.in_(
                sa_select(DatasetRow.id).where(DatasetRow.dataset_id.in_(dataset_ids))
            )
            if dataset_ids else None
        ),
        DatasetValue.id,
    )

    # Exclude the derived consensus layer from export — it is regenerated on
    # import via materialize_consensus_for_project (§8 decision 4 / C2). This also
    # keeps the GLOBAL consensus user out of the coder_ids derived below, so it is
    # never exported/recreated as a roster coder.
    # #958 — ONE predicate for "this project's code applications", expressed as
    # SUBQUERIES rather than id lists, then used twice: the streamed serialization and
    # the coder-roster derivation below.
    #
    # 🔴 **The segment arm was a LATENT #842 site.** It read
    # `CodeApplication.segment_id.in_(<every segment id>)` — one bind parameter per segment,
    # against SQLite's 250,000 ceiling. The dataset arm was converted to a join-back in
    # #842; the segment arm was not, because no corpus here has that many segments.
    # `test_portability_scale_bound.py` could not see it either: its scan is scoped to
    # DATASET-scaled id lists. A subquery removes the ceiling rather than raising it.
    #
    # ⚠️ Exactly-one-target (`ck_code_application_exactly_one_target`) is what makes the
    # `or_` a partition rather than a union with overlap, so a single `order_by(id)`
    # emits each row once. The two arms used to be concatenated segment-first; the
    # archive's ORDER changes here and its CONTENT does not.
    _app_clauses = []
    if segment_parent_clause is not None:
        _app_clauses.append(
            CodeApplication.segment_id.in_(
                sa_select(Segment.id).where(segment_parent_clause)
            )
        )
    if dataset_ids:
        # #842 join-back — the same predicate the id list expressed ("this project's
        # dataset values"), reached through the FK chain instead of 3.6 million binds.
        _app_clauses.append(
            CodeApplication.dataset_value_id.in_(
                sa_select(DatasetValue.id)
                .join(DatasetRow, DatasetValue.row_id == DatasetRow.id)
                .where(DatasetRow.dataset_id.in_(dataset_ids))
            )
        )
    code_application_clause = (
        sa_or(*_app_clauses) & (CodeApplication.origin != CONSENSUS_ORIGIN)
        if _app_clauses else None
    )
    # STREAMED (#958). This is the entity #958 measured as the import's cost on a coded
    # corpus — 285 MB of BES's 427 MB `project.json`, 66.8%, materialised as ORM objects
    # on the way out.
    code_applications = _StreamedEntity(
        CodeApplication, cols[CodeApplication], code_application_clause, CodeApplication.id,
    )

    # Applications per coder and per code, over the SAME predicate the rows are streamed
    # with (#860/#962, 2026-09-20). Both tallies feed `merge_preview.json` — the
    # precomputed inputs the two merge previews read INSTEAD of parsing the whole
    # `project.json`.
    #
    # 🔴 A THIRD consumer of `code_application_clause`, and that is the point. The
    # previews tallied these by walking the EXPORTED `code_applications` array, so a
    # count derived from any other predicate would silently disagree with the file it
    # describes. Reusing the clause makes the agreement structural, not careful.
    #
    # ⚠️ The two tallies filter DIFFERENTLY, and each mirrors the walk it replaces:
    # `build_merge_coder_preview` skipped a NULL `user_id`; `build_merge_code_preview`
    # did not filter on the coder at all. ⚠️ **`user_id.isnot(None)` is NOT observable
    # and is kept anyway — MEASURED, don't re-derive it.** Dropping it adds a `{None: n}`
    # entry that nothing reads (`_merge_preview_block` looks up by `_original_id`, which
    # is never None, and `coder_ids`' None is absorbed by SQL `IN (…, NULL)`): both
    # exports are character-identical, and the mutant SURVIVES the whole suite. It stays
    # because it is what the replaced `DISTINCT` did and because without it `coder_ids`
    # contains a None — a lie about what that variable holds, waiting for a consumer
    # that iterates it instead of passing it to `.in_()`.
    if code_application_clause is not None:
        # ⚠️ Both tallies are genuine ROW counts and say so on the line the grain sweep
        # reads (`test_codeapplication_grain_sweep.py` looks one line up, no further).
        # `file_app_count` means "this colleague brings N applications" / "this code is
        # applied N times in the file" — it reproduces the tally the previews did by
        # walking the exported `code_applications` array, and a merge processes ROWS,
        # not distinct targets. That is the same reason the merge-preview count
        # deliberately skips `visible_target_filter` (#500).
        apps_per_coder = dict(
            # grain-allow: rows per coder, see above.
            db.query(CodeApplication.user_id, func.count(CodeApplication.id))
            .filter(code_application_clause, CodeApplication.user_id.isnot(None))
            .group_by(CodeApplication.user_id).all()
        )
        apps_per_code = dict(
            # grain-allow: rows per code, see above.
            db.query(CodeApplication.code_id, func.count(CodeApplication.id))
            .filter(code_application_clause)
            .group_by(CodeApplication.code_id).all()
        )
    else:
        apps_per_coder, apps_per_code = {}, {}

    # The file's people are decided below, once the materials and the Canvas are read
    # (`_people_the_file_names`, #2017 / #2037): every person the file NAMES, not only those
    # who coded.

    # Note has no project_id either — same rule as segments: every Note parent
    # needs a branch or those notes silently never leave the project.
    notes = []
    if conv_ids:
        notes.extend(
            db.query(Note).filter(Note.conversation_id.in_(conv_ids)).all()
        )
    if dataset_ids:
        # #842 join-back — see the note on `dataset_values` above.
        notes.extend(
            db.query(Note).join(
                DatasetValue, Note.dataset_value_id == DatasetValue.id
            ).join(
                DatasetRow, DatasetValue.row_id == DatasetRow.id
            ).filter(
                DatasetRow.dataset_id.in_(dataset_ids)
            ).order_by(Note.id).all()
        )
    if doc_ids:
        notes.extend(
            db.query(Note).filter(Note.document_id.in_(doc_ids)).all()
        )
    if obs_ids:
        notes.extend(
            db.query(Note).filter(Note.observation_id.in_(obs_ids)).all()
        )

    memos = db.query(Memo).filter(
        Memo.project_id == project_id
    ).all()

    excerpts = db.query(Excerpt).filter(
        Excerpt.project_id == project_id
    ).all()

    recode_definitions = db.query(RecodeDefinition).filter(
        RecodeDefinition.column_id.in_(col_ids)
    ).all() if col_ids else []

    equivalence_groups = db.query(EquivalenceGroup).filter(
        EquivalenceGroup.project_id == project_id
    ).all()

    analysis_domains = db.query(AnalysisDomain).filter(
        AnalysisDomain.project_id == project_id
    ).all()
    domain_ids = [d.id for d in analysis_domains]

    analysis_domain_members = db.query(AnalysisDomainMember).filter(
        AnalysisDomainMember.domain_id.in_(domain_ids)
    ).all() if domain_ids else []

    metric_definitions = db.query(MetricDefinition).filter(
        MetricDefinition.project_id == project_id
    ).all()
    metric_ids = [m.id for m in metric_definitions]

    computed_results = db.query(ComputedResult).filter(
        ComputedResult.metric_definition_id.in_(metric_ids)
    ).all() if metric_ids else []

    # 🔴 **DROPPED, NOT STREAMED (#958 step 6; developer's call 2026-09-20).** A `RowScore`
    # is a DERIVED per-record number: `compute_metric` rebuilds every one of them from the
    # dataset values and the metric definitions that this archive already carries, and a
    # MERGE has blanked them since J3-2.
    #
    # 🔴 **THE REASON IS CORRECTNESS, NOT THE SIZE.** `import_project` did not mark metrics
    # stale, so a score computed by SOME OTHER BUILD — before #767's Cronbach fix, before
    # #689's undefined-statistics rule, before whatever lands next — arrived reading as this
    # build's current answer. Carrying the rows was what made that silence possible; the
    # import marks the metrics stale instead (its §x.6 pass), which is also
    # what makes the existing recovery affordances work — `create_scale_score_metric` only
    # retries a compute on a metric that says it is stale.
    #
    # ⚠️ **`ComputedResult` is deliberately still carried.** It is METRIC-scaled (10 rows on
    # the corpus below, against 454,194 row scores), it is what the charts read, and it
    # travels with its own `computed_at` — so the researcher opens an imported project and
    # sees the numbers their colleague saw, marked out of date, rather than an empty screen.
    #
    # MEASURED on the real GSS corpus (75,699 records x 10 metrics): `row_scores.jsonl` was
    # 58,193,017 B raw / 2,783,905 B compressed — **8.7% of a 32.14 MB archive** — and a full
    # recompute of all ten metrics is 22.29 s behind one button (`POST …/metrics/compute-all`).
    row_scores = _DroppedEntity(RowScore, cols[RowScore])

    statistical_tests = db.query(StatisticalTest).filter(
        StatisticalTest.project_id == project_id
    ).all()

    material_collections = db.query(MaterialCollection).filter(
        MaterialCollection.project_id == project_id
    ).all()
    collection_ids = [c.id for c in material_collections]

    materials_list = db.query(Material).filter(
        Material.collection_id.in_(collection_ids)
    ).all() if collection_ids else []

    canvases = db.query(Canvas).filter(
        Canvas.project_id == project_id
    ).all()
    canvas_ids = [c.id for c in canvases]

    canvas_themes = db.query(CanvasTheme).filter(
        CanvasTheme.canvas_id.in_(canvas_ids)
    ).all() if canvas_ids else []
    canvas_theme_ids = [t.id for t in canvas_themes]

    # #2017 / #2037 — the file's people: everyone it NAMES, each with why (`named_by`). It
    # was the owners of the codings alone (Track J · J1; since #860 the KEY SET of the tally
    # above, so the list and its counts cannot disagree — still true: a person named only
    # elsewhere counts 0), so a mark, a chart's coder filter, a joint display's author or
    # drift stamp, or the code variables' chosen coder lost its person whenever that person
    # had coded nothing.
    named_by = _people_the_file_names(
        apps_per_coder, coding_marks, materials_list, canvas_themes, datasets)
    coders = [
        c for c in (
            db.query(User).filter(User.id.in_(sorted(named_by))).all() if named_by else []
        )
        # 🔴 A system coder travels only as the owner of codings ("Unattributed" does): a
        # consensus id that a chart names would make the file refuse itself (#1039 d), so it
        # stays dropped at the import, as before.
        if NAMED_BY_CODINGS in named_by[c.id] or c.coder_type not in SYSTEM_CODER_TYPES
    ]
    marks_per_coder: dict[int, int] = {}
    for mark in coding_marks:
        marks_per_coder[mark.user_id] = marks_per_coder.get(mark.user_id, 0) + 1

    canvas_theme_relationships = db.query(CanvasThemeRelationship).filter(
        CanvasThemeRelationship.canvas_id.in_(canvas_ids)
    ).all() if canvas_ids else []

    canvas_pending_items = db.query(CanvasPendingItem).filter(
        CanvasPendingItem.canvas_id.in_(canvas_ids)
    ).all() if canvas_ids else []

    scratchpad_entries = db.query(ScratchpadEntry).filter(
        ScratchpadEntry.project_id == project_id
    ).all()

    text_coding_config = db.query(TextCodingConfig).filter(
        TextCodingConfig.project_id == project_id
    ).first()

    quote_board_config = db.query(QuoteBoardConfig).filter(
        QuoteBoardConfig.project_id == project_id
    ).first()

    # ── Serialize ───────────────────────────────────────────────────

    # Hoisted out of `project_data` because `merge_preview.json` projects from the SAME
    # dicts (#860). The reader's fallback arm projects from these three keys as they are
    # read back out of `project.json`, so feeding the block builder anything else here —
    # the ORM objects, say — would make the written block and the fallback two
    # implementations of one shape, which is the drift this entry exists to remove.
    serialized_code_categories = _serialize_all(code_categories, cols[CodeCategory])
    serialized_codes = _serialize_all(codes, cols[Code])
    serialized_coders = _serialize_all(coders, cols[User])
    for item in serialized_coders:
        # Not a `User` column: why this person is in the file. The import keeps only the
        # portable fields (`_portable_coder_item`); a merge reads it (`merge_takes_coder`).
        item[NAMED_BY_KEY] = sorted(named_by[item["_original_id"]])

    project_data = {
        "project": _serialize_row(project, cols[Project]),
        "participants": _serialize_all(participants, cols[Participant]),
        "speakers": _serialize_all(speakers, cols[Speaker]),
        "conversations": _serialize_all(conversations, cols[Conversation]),
        "documents": _serialize_all(documents, cols[Document]),
        "observations": _serialize_all(observations, cols[Observation]),
        "segment_groups": _serialize_all(segment_groups, cols[SegmentGroup]),
        "segments": segments,  # _StreamedEntity (#958)
        "code_categories": serialized_code_categories,
        "codes": serialized_codes,
        "code_equivalence_groups": _serialize_all(code_equivalence_groups, cols[CodeEquivalenceGroup]),
        "code_sets": _serialize_all(code_sets_rows, cols[CodeSet]),
        "coders": serialized_coders,
        "coding_marks": _serialize_all(coding_marks, cols[CodingMark]),
        "code_applications": code_applications,  # _StreamedEntity (#958)
        "notes": _serialize_all(notes, cols[Note]),
        "memos": _serialize_all(memos, cols[Memo]),
        "excerpts": _serialize_all(excerpts, cols[Excerpt]),
        "datasets": _serialize_all(datasets, cols[Dataset]),
        "dataset_columns": _serialize_all(dataset_columns, cols[DatasetColumn]),
        "dataset_rows": dataset_rows,            # _StreamedEntity (#842)
        "dataset_values": dataset_values,        # _StreamedEntity (#842)
        "recode_definitions": _serialize_all(recode_definitions, cols[RecodeDefinition]),
        "equivalence_groups": _serialize_all(equivalence_groups, cols[EquivalenceGroup]),
        "analysis_domains": _serialize_all(analysis_domains, cols[AnalysisDomain]),
        "analysis_domain_members": _serialize_all(analysis_domain_members, cols[AnalysisDomainMember]),
        "metric_definitions": _serialize_all(metric_definitions, cols[MetricDefinition]),
        "computed_results": _serialize_all(computed_results, cols[ComputedResult]),
        "row_scores": row_scores,                # _DroppedEntity — empty member (#958 §6)
        "statistical_tests": _serialize_all(statistical_tests, cols[StatisticalTest]),
        "material_collections": _serialize_all(material_collections, cols[MaterialCollection]),
        "materials": _serialize_all(materials_list, cols[Material]),
        "canvases": _serialize_all(canvases, cols[Canvas]),
        "canvas_themes": _serialize_all(canvas_themes, cols[CanvasTheme]),
        "canvas_theme_relationships": _serialize_all(canvas_theme_relationships, cols[CanvasThemeRelationship]),
        "canvas_pending_items": _serialize_all(canvas_pending_items, cols[CanvasPendingItem]),
        "scratchpad_entries": _serialize_all(scratchpad_entries, cols[ScratchpadEntry]),
        "text_coding_config": (
            _serialize_row(text_coding_config, cols[TextCodingConfig])
            if text_coding_config else None
        ),
        "quote_board_config": (
            _serialize_row(quote_board_config, cols[QuoteBoardConfig])
            if quote_board_config else None
        ),
        # #1190 — what a withdrawal removed travels with every copy, so a copy made
        # from THIS one can refuse the person too. No format bump: an older build
        # ignores the key, which is that build's own status quo (row 46's rule).
        "tombstones": _export_tombstones(db, project.project_uuid),
    }

    # ── Build manifest ──────────────────────────────────────────────

    manifest = {
        "format_version": CURRENT_FORMAT_VERSION,
        "format_type": "mmproject",
        "app_version": APP_VERSION,
        "created_at": datetime.now(timezone.utc).isoformat(),
        "project_name": project.name,
        # Stable cross-instance identity surfaced in the manifest (Track J · J3-1) so
        # /validate-import can detect "this project already exists here" without
        # parsing project.json. Also present in project.json; the manifest copy is the
        # cheap lookup. Backward-compatible — older files lack it (treated as no-match).
        "project_uuid": project.project_uuid,
        "project_summary": {
            "conversation_count": len(conversations),
            "dataset_count": len(datasets),
            "document_count": len(documents),
            # Declared on the ProjectSummary schema WITH A DEFAULT (#639). It was
            # omitted originally on the reasoning that the schema's fields are
            # required, so adding one would fail to parse every v1/v2 manifest —
            # true of a required field, but omission has its own cost: the schema
            # is reached through a response_model, which DROPS undeclared fields,
            # so this count never reached the import preview. A default satisfies
            # both (old manifests read 0; new ones carry the real count).
            # `canvas_count`/`canvas_theme_count` are declared the same way since
            # 2026-09-04 — every key written here must be a field on
            # `ProjectSummary`, or the test-time `extra='forbid'` detector fails.
            "observation_count": len(observations),
            "code_count": len(codes),
            "category_count": len(code_categories),
            "memo_count": len(memos),
            "participant_count": len(participants),
            "excerpt_count": len(excerpts),
            "canvas_count": len(canvases),
            "canvas_theme_count": len(canvas_themes),
        },
    }

    merge_preview = _merge_preview_block(
        serialized_coders, serialized_codes, serialized_code_categories,
        apps_per_coder, apps_per_code, marks_per_coder,
    )

    # ── Write ZIP ───────────────────────────────────────────────────

    # Fail closed BEFORE a byte is written: the entries the reader requires and the
    # entities this function streams are one set, declared in one place.
    streamed_specs = _assert_entity_entries_match(project_data)

    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as zf:
        # The manifest is small and human-read (the import preview shows it), so it keeps
        # `indent=2`. `project.json` is machine exchange and is written incrementally —
        # see `_write_project_json`.
        zf.writestr("manifest.json", json.dumps(manifest, indent=2))
        # The merge previews' inputs (#860/#962). A SIBLING ENTRY rather than a
        # `manifest.json` key, for three reasons, the first two MEASURED: the manifest is
        # 549 B, is human-read and is shown in the import preview, while this block is
        # 4–9 KB on real projects (11–22x growth); it is returned straight into
        # `ImportValidationResult`, so a new key there would have to be declared on
        # `ProjectExportManifest` — which the test session runs under `extra='forbid'`
        # (#855) — and would then ride the wire on every validate-import although the
        # client already receives the COMPUTED previews; and a sibling member needs no
        # format bump, because `_read_manifest_and_check_format` requires only that
        # manifest.json and project.json be PRESENT and every other reader names the
        # members it wants. An older build simply never opens this one.
        #
        # ⚠️ DERIVED data for a PREVIEW. The import must never read it: a disagreement
        # with `project.json` would then be a wrong preview rather than a wrong merge —
        # the same bargain `project_summary` already makes.
        zf.writestr(
            _MERGE_PREVIEW_ENTRY, json.dumps(merge_preview, separators=(",", ":"))
        )
        with zf.open("project.json", "w") as fh:
            _write_project_json(fh, project_data, db)

        # The data-scaled entities, one newline-delimited entry each (v7). Written in
        # `JSONL_ENTITY_KEYS` order rather than `project_data` order so two exports of an
        # unchanged project stay byte-comparable — the property the streamed keys used to
        # get from holding their original slot in `project.json`.
        #
        # ⚠️ **AN ENTITY WITH NO ROWS STILL GETS ITS (EMPTY) MEMBER.** The reader refuses a
        # v7 archive that is missing one, so "we had nothing to write" must not look like
        # "this member was lost". ✅ **That case is live rather than hypothetical since
        # #958's step 6: `row_scores` is a `_DroppedEntity`, so its member is written on
        # EVERY export and is always empty.** A future change that stops exporting another
        # entity takes the same shape, or bumps the version.
        for key in JSONL_ENTITY_KEYS:
            with zf.open(_entity_entry_name(key), "w") as fh:
                _write_entity_jsonl(fh, streamed_specs[key], db)

        # Add document files
        project_docs_dir = docs_dir / str(project_id)
        for doc in documents:
            doc_dir = project_docs_dir / str(doc.id)
            if not doc_dir.is_dir():
                logger.warning(
                    "Document directory not found on disk: %s (doc %d)",
                    doc_dir, doc.id,
                )
                continue
            for root, _dirs, files in os.walk(doc_dir):
                for fname in files:
                    file_path = Path(root) / fname
                    arcname = f"documents/{doc.id}/{file_path.relative_to(doc_dir)}"
                    zf.write(str(file_path), arcname)

        # Add media files. Canvas images (media/{pid}/canvas/) are canvas
        # CONTENT and always travel; RECORDINGS — a conversation's (numeric dir)
        # or an observation's (obs-{id} dir, media_storage.media_owner_segment) —
        # are skipped when include_media=False, the media-less export. The import
        # side clears the orphaned media_* metadata for BOTH owner kinds so the
        # workbench shows a clean re-attach state, not a dead player (§8 of the
        # video scoping doc). Recordings are already-compressed containers, so
        # ZIP_STORED skips a pointless deflate pass.
        #
        # The walk is DIRECTORY-driven, not entity-driven, so a new media owner
        # travels for free — but note the arcname deliberately STRIPS project_id
        # (the importer re-prepends the NEW pid), which is why the owner dir name
        # is the only thing carrying owner identity across the archive.
        if media_dir is not None:
            project_media_dir = media_dir / str(project_id)
            if project_media_dir.is_dir():
                for owner_dir in project_media_dir.iterdir():
                    if not owner_dir.is_dir():
                        continue
                    if owner_dir.name != "canvas" and not include_media:
                        continue
                    for file_path in owner_dir.rglob("*"):
                        if file_path.is_file():
                            arcname = f"media/{owner_dir.name}/{file_path.relative_to(owner_dir)}"
                            zf.write(str(file_path), arcname, compress_type=zipfile.ZIP_STORED)

    buf.seek(0)
    return buf


# ── Validation ──────────────────────────────────────────────────────────

def _read_manifest_and_check_format(zf: zipfile.ZipFile) -> dict:
    """Read manifest.json and enforce the format gate. Returns the manifest.

    Shared by validate_project_file AND import_project: the UI calls
    /validate-import before /import-project, but direct API and script imports
    skip validation, so the import path must refuse a newer-format file
    gracefully on its own — a future format bump only degrades safely on v1.0
    installs if this check ships in them. Raises ValueError for a missing
    manifest/project.json, a non-mmproject format_type (e.g. a .mmbackup posted
    here by mistake), or a file written by a newer app version.
    """
    names = zf.namelist()
    if "manifest.json" not in names:
        raise ValueError("Invalid project file: missing manifest.json")
    if "project.json" not in names:
        raise ValueError("Invalid project file: missing project.json")

    # #1724: read whole, so bounded first — this runs at /validate-import, when the
    # file has merely been CHOSEN.
    manifest = json.loads(read_entry_bounded(zf, "manifest.json", limit=MAX_MANIFEST_ENTRY_BYTES))

    if manifest.get("format_type") != "mmproject":
        raise ValueError(
            f"Invalid format_type: {manifest.get('format_type')} "
            f"(expected 'mmproject')"
        )

    file_version = manifest.get("format_version", 0)
    if file_version > CURRENT_FORMAT_VERSION:
        raise ValueError(
            f"This file was created by a newer version of Mixed Measures "
            f"(format version {file_version}). Please update to import it."
        )

    # 🔴 **A v7 ARCHIVE MUST CARRY EVERY ENTITY ENTRY, AND THE CHECK BELONGS HERE.**
    # From v7 the data-scaled entities live in their own members, so a truncated archive
    # would otherwise import a dataset with its columns, its rows and NOT ONE CELL — and
    # report success. An absent member and an entity with no rows must not look alike, so
    # the export writes an empty member rather than omitting one.
    #
    # ⚠️ Placed in the shared helper on purpose: it runs on `/validate-import` as well as
    # on the import itself, so the researcher is told BEFORE the in-place safety copy is
    # taken rather than after — and, as the docstring above says, the import still
    # refuses on its own for the scripted callers that never validate.
    if int(file_version or 0) >= JSONL_FORMAT_VERSION:
        for key in JSONL_ENTITY_KEYS:
            entry = _entity_entry_name(key)
            if entry not in names:
                raise ValueError(
                    f"Invalid project file: format version {file_version} carries each "
                    f"entity in its own entry and '{entry}' is missing. The archive is "
                    "incomplete — ask for a fresh export rather than importing it."
                )
    return manifest


def validate_project_file(file_path: Path) -> dict:
    """Validate an .mmproject ZIP and return manifest + warnings.

    Returns dict with keys: manifest (dict), warnings (list[str]).
    Raises ValueError for invalid files.
    """
    if not file_path.exists():
        raise ValueError("File not found")

    try:
        with zipfile.ZipFile(str(file_path), "r") as zf:
            # Cheap pre-flight only. The REAL containment check is per-member, inside
            # `_extract_zip_member` (#688) — this pattern scan cannot see a Windows
            # drive-absolute or UNC member, which is what made it bypassable.
            for name in zf.namelist():
                if name.startswith("/") or ".." in name:
                    raise ValueError(f"Invalid project file: suspicious path '{name}'")

            # #696: MAX_UPLOAD_SIZE caps the archive, not what it expands to.
            assert_expanded_size_within_limit(zf)
            # #1797: and no member may be compressed a way that decompresses unbounded.
            refuse_unsupported_compression(zf)

            manifest = _read_manifest_and_check_format(zf)

            # #1117: an OLDER format is not a caution, so it is not a warning. This said
            # "File uses an older format version (N). Some data may not import correctly."
            # for every file from 1.5.3 or earlier, in an amber box — the website's own
            # example among them — while the import's only version branches (the v7
            # members, `_attach_entity_rows`; the pre-v5 offset repair) bring a file
            # forward and drop nothing. A NEWER format is refused above. Which version
            # made the file is a fact, and the confirmation shows it from
            # `manifest.app_version` (`components/ProjectFileOrigin.tsx`). The list stays
            # for a real caution.
            warnings: list[str] = []
            return {"manifest": manifest, "warnings": warnings}

    except zipfile.BadZipFile:
        raise ValueError("Invalid project file: not a valid ZIP file")


#: What a merge does not import (Track J · J3-2) — the frozen structure the target already
#: owns and the colleague's analysis and workspace — emptied by `blank_for_merge`, which
#: `import_project` and #1813 (a)'s validate-time refusal both call.
MERGE_BLANKED_KEYS: tuple[str, ...] = (
    "code_equivalence_groups", "code_sets", "equivalence_groups", "recode_definitions",
    "analysis_domains", "analysis_domain_members", "metric_definitions",
    "computed_results", "row_scores", "statistical_tests",
    "material_collections", "materials", "canvases", "canvas_themes",
    "canvas_theme_relationships", "canvas_pending_items", "scratchpad_entries",
)
MERGE_NULLED_KEYS: tuple[str, ...] = ("text_coding_config", "quote_board_config")

#: #2017 / #2037 — why a person is in a project file (each person's `named_by` there): every
#: place a file holds a `users.id`. `test_people_in_a_project_file_2017.py` holds this list to
#: the foreign keys and the coder key spaces, so a new place fails until it is here.
NAMED_BY_KEY = "named_by"
NAMED_BY_CODINGS = "codings"            # code_applications.user_id
NAMED_BY_MARKS = "marks"                # coding_marks.user_id
NAMED_BY_CHARTS = "charts"              # a material's chart settings: `coder_ids`
NAMED_BY_CANVAS = "canvas"              # a Canvas section: a chart's own copy of its settings,
#                                         a joint display's author and drift stamp
NAMED_BY_PARTICIPANT_TABLE = "participant_table"  # the code variables' chosen coder
NAMED_BY_REASONS: frozenset[str] = frozenset({
    NAMED_BY_CODINGS, NAMED_BY_MARKS, NAMED_BY_CHARTS, NAMED_BY_CANVAS,
    NAMED_BY_PARTICIPANT_TABLE,
})
#: A merge brings in codings and marks; it blanks the materials and the Canvas
#: (`MERGE_BLANKED_KEYS`) and keeps the target's participant table as it is.
MERGE_NAMED_BY: frozenset[str] = frozenset({NAMED_BY_CODINGS, NAMED_BY_MARKS})


_LEFT_OUT_PERSON_REFUSAL = (
    "This file lists a person as named only by its charts or its Canvas, yet it holds their "
    "codings or marks, which no export does, so the file has been edited by hand. Export "
    "the project again."
)


def merge_takes_coder(item: dict) -> bool:
    """Whether a merge takes this person of the file (#2017 / #2037): only someone named by
    what a merge brings in. One named only by a chart, a display or the participant table
    would be listed on the confirm step and created here with nothing of theirs arriving —
    and a person created can turn the install's blind mode on (`useBlindMode`).

    A file without `named_by` (v≤8, or a v9 build before #2017) listed only people who
    coded, so each is taken, as before."""
    named = item.get(NAMED_BY_KEY)
    if not isinstance(named, list):
        return True
    return any(reason in MERGE_NAMED_BY for reason in named)


def blank_for_merge(data: dict) -> frozenset:
    """Empty, in place, the sections a merge does not import (their loops become no-ops),
    and leave out the people it does not take (`merge_takes_coder`) — so the pre-flight,
    the name reservations and the coder loop all read the one list. Returns the ids of the
    people left out, for the import's hand-edit refusals."""
    for key in MERGE_BLANKED_KEYS:
        data[key] = []
    for key in MERGE_NULLED_KEYS:
        data[key] = None
    coders = data.get("coders")
    if not isinstance(coders, list):
        return frozenset()
    left_out = frozenset(
        c.get("_original_id") for c in coders
        if isinstance(c, dict) and not merge_takes_coder(c)
    )
    data["coders"] = [c for c in coders if not (isinstance(c, dict) and not merge_takes_coder(c))]
    return left_out


def read_project_json(file_path: Path) -> dict:
    """The archive's `project.json`, parsed under its #1724/#1797 bounds."""
    with zipfile.ZipFile(str(file_path)) as zf:
        refuse_unsupported_compression(zf)
        data = json.loads(read_entry_bounded(zf, "project.json", limit=MAX_PROJECT_JSON_ENTRY_BYTES))
    if not isinstance(data, dict):
        raise ValueError("Invalid project file: project.json is not a project")
    return data


def streamed_entity_keys(file_path: Path) -> set[str]:
    """The `JSONL_ENTITY_KEYS` whose `.jsonl` member the archive holds — the keys the import
    reads from the member (`_attach_entity_rows`), never from `project.json`."""
    with zipfile.ZipFile(str(file_path)) as zf:
        refuse_unsupported_compression(zf)  # #1797: every opener asks, though this reads names only
        names = set(zf.namelist())
    return {key for key in JSONL_ENTITY_KEYS if _entity_entry_name(key) in names}


def refuse_values_every_import_refuses(data: dict, *, streamed: set[str]) -> None:
    """#1813 (a) — at `/validate-import`, the file-value refusals (#1722's closed values,
    #1798's non-finite numbers) EVERY import mode would give, so a merge or overwrite of a
    refused file stops before its confirm flow instead of at Run.

    `_preflight_import_refusals` asks them after a MERGE has blanked its sections, so a value
    only in a blanked section (a recode rule, a canvas) refuses an overwrite and not a merge —
    and validate does not know the mode yet. So this asks of a merge-blanked COPY: a refusal
    there is one the merge gives, and the overwrite (which checks a superset) and a new import
    give it too. Anything only an overwrite refuses is still refused at Run, before any write.
    ``streamed`` (`streamed_entity_keys`) are dropped from the copy too: the import reads those
    from their `.jsonl` members, never an inline copy in `project.json` (the review's find —
    a hand-edited inline list holding *Infinity* would be refused here and imported there).
    ``data`` is left as it was.
    """
    merged = {k: v for k, v in data.items() if k not in streamed}
    blank_for_merge(merged)
    refuse_unknown_values_in_file(merged)


# ── Import ──────────────────────────────────────────────────────────────

# Polymorphic remap tables for Memo.entity_type → remap dict name
MEMO_ENTITY_REMAP = {
    "project": "projects",
    "conversation": "conversations",
    "document": "documents",
    # Memo.entity_id carries NO ForeignKey, so an entity_type missing from this map
    # is copied verbatim and points at whatever row happens to own that id locally —
    # silent cross-project corruption with no IntegrityError and no warning. Every
    # new memo-able entity MUST be registered here.
    "observation": "observations",
    "code": "codes",
    "code_category": "code_categories",
    "analysis": "materials",
    "dataset": "datasets",
    "dataset_row": "dataset_rows",
    "dataset_column": "dataset_columns",
    "canvas": "canvases",
    PARTICIPANT_MEMO: "participants",
}

# A saved chart's settings name rows by id. WHICH keys, and of what kind, is
# declared once in `services/material_config.py` (#1068) — the broken-reference
# check reads the same declaration. This maps each KIND to its remap table.
MATERIAL_KIND_REMAP = {
    material_config.COLUMN: "dataset_columns",
    material_config.DOMAIN: "analysis_domains",
    material_config.CODE: "codes",
    material_config.CATEGORY: "code_categories",
    material_config.CONVERSATION: "conversations",
    material_config.DOCUMENT: "documents",
    material_config.OBSERVATION: "observations",
    material_config.PARTICIPANT: "participants",
    material_config.CODER: "coders",
    material_config.METRIC: "metric_definitions",
}


def _build_entity(model, item: dict, overrides: dict | None = None, fresh_uuid: bool = False) -> object:
    """Construct an ORM entity from an export dict.

    Only sets fields that exist as columns on the model.
    DateTime columns are parsed from ISO strings.
    The _original_id key is skipped.
    ``overrides`` takes precedence over ``item`` values.
    ``fresh_uuid``: when True and the model has a J3-2-0 ``uuid`` column, stamp a FRESH
    uuid instead of copying the source's (import-as-new — see note below).
    """
    return model(**_entity_kwargs(model, item, overrides, fresh_uuid))


def _entity_kwargs(
    model, item: dict, overrides: dict | None = None, fresh_uuid: bool = False
) -> dict:
    """The column coercion, shared by the ORM and Core insert paths (#847).

    🔴 **Extracted so the two paths CANNOT diverge.** The batched value/score inserts build
    dicts for a Core `executemany` instead of ORM instances, and the first version of that
    change re-derived the payload with a plain comprehension — which silently dropped the
    ISO-string parsing below and failed 33 tests with *"SQLite DateTime type only accepts
    Python datetime"*. It failed LOUDLY there; on a column the suite does not exercise it
    would have written a string into a DateTime column instead.
    """
    columns = sa_inspect(model).columns
    valid_cols = set(columns.keys()) - {"id"}
    kwargs = {}
    for col in valid_cols:
        if overrides and col in overrides:
            kwargs[col] = overrides[col]
        elif col in item:
            val = item[col]
            # Parse datetime strings by COLUMN TYPE, not name suffix. The old
            # `col.endswith("_at")` check missed non-_at DateTime columns
            # (e.g. Conversation.conversation_date), passing a raw ISO string to a
            # DateTime column and crashing import.
            if isinstance(val, str) and _is_datetime_column(columns[col]):
                kwargs[col] = _parse_datetime(val)
            else:
                kwargs[col] = val
    # Track J · J3-2-0: import-as-new gets a FRESH per-entity uuid — never copy the
    # source's (it would collide on the unique index when re-importing into the same
    # instance, exactly like project_uuid). The J3 merge/round-trip path (which MATCHES
    # on uuid) imports with fresh_uuid=False to PRESERVE cross-copy identity.
    if fresh_uuid and "uuid" in valid_cols and not (overrides and "uuid" in overrides):
        kwargs["uuid"] = str(uuid.uuid4())
    # #1722 / #1723: the backstop to the pre-flight's check of closed values — every row
    # either insert path builds passes here, so a model the file check does not list is
    # still refused (inside the transaction, which the caller rolls back). Cached per
    # model; a model with no closed column (the data-scaled ones) costs one dict lookup.
    refuse_unknown_values(model, kwargs)
    # #1798: and every number column is finite. The pre-flight walks only rows already
    # in memory, so this is where a v7 file's `.jsonl` rows (an answer's number, a
    # passage's times) are checked — one lookup per number column of the model.
    refuse_non_finite_values(model, kwargs)
    return kwargs


def _merge_uuid_match(db: Session, model, incoming_uuid: str, project_id: int):
    """Track J · J3-2 / #449(c): build the merge match query for an entity uuid, scoped to
    the target project when the model carries a ``project_id`` column. Defense-in-depth so a
    file entity can never match (and re-point children onto) a row in an UNRELATED local
    project. Models reached only through a parent FK (Segment, DatasetColumn, …) lack a
    ``project_id`` and rely on the global unique uuid index, which already guarantees a
    single match. Returns a Query; the caller does ``.first()``."""
    q = db.query(model).filter(model.uuid == incoming_uuid)
    if "project_id" in sa_inspect(model).columns.keys():
        q = q.filter(model.project_id == project_id)
    return q


def _is_datetime_column(column) -> bool:
    """True if the column maps to a Python datetime/date (parse ISO strings)."""
    from datetime import date

    try:
        return issubclass(column.type.python_type, (datetime, date))
    except (NotImplementedError, AttributeError):
        return False


def _remap_id(remap: dict, table: str, old_id, warn_context: str = "") -> int | None:
    """Remap a single ID, returning None if not found."""
    if old_id is None:
        return None
    table_remap = remap.get(table, {})
    new_id = table_remap.get(old_id)
    if new_id is None and old_id is not None:
        logger.warning("Unmapped ID: %s[%s] %s", table, old_id, warn_context)
    return new_id


def _remap_material_config(config_json: str | None, remap: dict) -> str | None:
    """Remap entity ids inside a saved chart's settings (a Material's `config`, or
    the copy a canvas chart embed carries on its node).

    The key space is `services/material_config.py`'s, and three shapes need more
    than a table lookup (#1068):

    - 🔴 **`coder_ids` are INSTALL-global `users.id`s** (#1027's class through a
      JSON config — every chart saved while blind carries one, #683). An id that
      does not remap names SOMEONE ELSE on this install, so it is DROPPED, never
      kept. Since #2037 the file names every person a chart names
      (`_people_the_file_names`, which runs THIS walker), so an unresolved id is a
      system coder or one from a file written before: dropping it changes what the
      chart shows only when every coder it named is dropped — a chart that showed no
      coding at all, which then shows every coder's. Logged, and stated in
      `backend-invariants-portability.md` §6 as the residual of older files.
    - 🔴 **`custom_order` holds whatever the chart's axis holds** — METRIC ids on a
      quantitative chart, code ids or CATEGORY ids on a qualitative one — so its
      table is decided per config (`material_config.order_kind`). The old map sent
      every chart's order through `codes`, rewriting a metric id that collided
      with a code id into that code's new id.
    - **`content_source` is a tagged id** (`"cc:45"`), remapped by its tag.

    Every other unresolved id is KEPT, as before: they are project-scoped, so a
    stale one names no row of the imported project, and the broken-reference
    check says so.
    """
    if not config_json:
        return config_json
    try:
        config = json.loads(config_json)
    except (json.JSONDecodeError, TypeError):
        return config_json
    if not isinstance(config, dict):
        return config_json

    def _one(kind: str, old):
        new = remap.get(MATERIAL_KIND_REMAP[kind], {}).get(old)
        if new is None and kind == material_config.CODER:
            logger.warning("Material config: dropped unresolved coder id %s", old)
        return new

    for key, spec in material_config.ID_KEYS.items():
        value = config.get(key)
        if value is None:
            continue
        if spec.is_array and isinstance(value, list):
            out = []
            for v in value:
                if not isinstance(v, int) or isinstance(v, bool):
                    continue
                new = _one(spec.kind, v)
                if new is not None:
                    out.append(new)
                elif spec.kind != material_config.CODER:
                    out.append(v)
            config[key] = out
        elif not spec.is_array and isinstance(value, int) and not isinstance(value, bool):
            new = _one(spec.kind, value)
            if new is not None:
                config[key] = new
            else:
                logger.warning("Material config: unmapped %s=%s", key, value)

    order = config.get(material_config.ORDER_KEY)
    if isinstance(order, list):
        table = remap.get(MATERIAL_KIND_REMAP[material_config.order_kind(config)], {})
        config[material_config.ORDER_KEY] = [
            table.get(v, v) for v in order if isinstance(v, int) and not isinstance(v, bool)
        ]

    for key, tags in material_config.TAGGED_KEYS.items():
        parsed = material_config.parse_tagged(config.get(key))
        if parsed is None or parsed[0] not in tags:
            continue
        tag, old = parsed
        new = remap.get(MATERIAL_KIND_REMAP[tags[tag]], {}).get(old)
        if new is not None:
            config[key] = f"{tag}:{new}"

    return json.dumps(config)


# Canvas embed/pending source_type → remap-table name. The embed source_type
# comes from services.canvas.EMBED_TYPE_MAP; pending items use the same vocabulary
# via CanvasPendingItem.item_type ("excerpt" | "material" | "memo").
CANVAS_SOURCE_REMAP = {
    "excerpt": "excerpts",
    "material": "materials",
    "memo": "memos",
}


def _remap_canvas_content(content_json: str | None, remap: dict) -> tuple[str | None, str | None]:
    """Remap embedded entity IDs inside a CanvasTheme.content Tiptap JSON string.

    Walks excerpt-embed/chart-embed/memo-embed nodes and rewrites their
    excerptId/materialId/memoId attrs through the import remaps, then re-derives
    referenced_source_ids from the rewritten content (rather than carrying the
    stale denormalized array). Returns ``(content_json, referenced_source_ids_json)``,
    both serialized strings (or None when empty), mirroring update_theme_content.
    """
    if not content_json:
        return content_json, None
    try:
        content = json.loads(content_json)
    except (json.JSONDecodeError, TypeError):
        return content_json, None

    def _rewrite_embedded_ids(node_type: str, attrs: dict) -> None:
        """🔴 #1068 — the ids an embed carries BESIDE its source id.

        A chart embed renders from its OWN copy of the chart's settings (`config`,
        taken when it was embedded — `ChartEmbedView` reads it so the embed
        survives the material's deletion), so remapping `materialId` alone left
        every canvas chart in an imported or duplicated project asking for the
        SOURCE project's codes, sources and variables. An excerpt embed's
        `conversationId` / `observationId` is its "open the source" link.

        🔴 #2068 — a chart embed's figure baseline is REMOVED, not remapped: it is a
        hash over the source project's ids (`CHART_BASELINE_ATTRS`), so carried over it
        said "The figures have changed" on 21 of the 26 charts of an unchanged copy. The
        copy takes its own the first time each chart is drawn. ⚠️ The cost, accepted: a
        chart whose figures really had moved in the original, and nobody had marked it
        reviewed, says nothing in the copy.
        """
        if node_type == "chart-embed":
            for key in CHART_BASELINE_ATTRS:
                attrs.pop(key, None)
            config = attrs.get("config")
            if isinstance(config, str):
                attrs["config"] = _remap_material_config(config, remap)
            elif isinstance(config, dict):
                attrs["config"] = json.loads(_remap_material_config(json.dumps(config), remap))
        elif node_type == "excerpt-embed":
            for key, table in (("conversationId", "conversations"), ("observationId", "observations")):
                old = attrs.get(key)
                if isinstance(old, int) and not isinstance(old, bool):
                    new = remap.get(table, {}).get(old)
                    if new is not None:
                        attrs[key] = new

    def _rewrite(node: dict) -> None:
        attrs = node.get("attrs")
        if not isinstance(attrs, dict):
            return
        _rewrite_embedded_ids(node["type"], attrs)
        source_type, id_key = EMBED_TYPE_MAP[node["type"]]
        old_id = attrs.get(id_key)
        if not isinstance(old_id, int):
            return
        table = CANVAS_SOURCE_REMAP[source_type]
        new_id = remap.get(table, {}).get(old_id)
        if new_id is not None:
            attrs[id_key] = new_id
        else:
            logger.warning(
                "Canvas embed: unmapped %s %s=%s", node["type"], id_key, old_id
            )

    walk_tiptap_nodes(content, EMBED_NODE_TYPES, _rewrite)

    def _rewrite_display(node: dict) -> None:
        # D164 — a joint display carries its ids NESTED (rows, strands, pins, the
        # grouping variable, a meta-inference's author); `remap_display` knows each
        # key and nulls one that did not travel (D202).
        attrs = node.get("attrs")
        if not isinstance(attrs, dict):
            return
        display = display_of(attrs, strict=False)
        if display is not None:
            remap_display(display, lambda table, old: remap.get(table, {}).get(old))

    walk_tiptap_nodes(content, {JOINT_DISPLAY_NODE}, _rewrite_display)
    # #1670 D349: an imported canvas is a copy — its displays get their own keys, so a
    # page session that also opened the original shares none of their kept state.
    rekey_displays(content)

    refs = extract_referenced_source_ids(content)
    return json.dumps(content), (json.dumps(refs) if refs else None)


class _AskedOf:
    """One table of `_CoderLookups`: answers every id with itself, writing down the coders'."""

    def __init__(self, sink: set | None) -> None:
        self._sink = sink

    def get(self, old, default=None):
        if self._sink is not None and isinstance(old, int) and not isinstance(old, bool):
            self._sink.add(old)
        return old

    __getitem__ = get


class _CoderLookups:
    """Stands in for the import's ``remap`` (#2017 / #2037): every lookup is answered with
    the id it asked for, and each `coders` id asked for is written down (``ids``).

    🔴 The export runs the IMPORT's own walkers with it (`_remap_material_config`,
    `_remap_canvas_content` → `joint_display_node.remap_display`, `remap_settings`), so the
    people a file carries for its JSON are, by construction, the ones the import will look
    up — a coder key added to any of them later is carried without anyone listing it. Every
    lookup "succeeds", so a walker takes the branch it takes for a resolved id; what it
    builds is thrown away."""

    def __init__(self) -> None:
        self.ids: set[int] = set()

    def get(self, table, default=None) -> _AskedOf:
        return _AskedOf(self.ids if table == "coders" else None)

    __getitem__ = get


def _people_the_file_names(
    apps_per_coder: dict[int, int],
    coding_marks: list,
    materials: list,
    canvas_themes: list,
    datasets: list,
) -> dict[int, set[str]]:
    """Every person a project file names, each with why (#2017 / #2037): `users.id` → the
    `NAMED_BY_*` reasons. The import resolves each through the file's list of people, so a
    person left off it is lost: a mark dropped, a chart's coder filter emptied (and a chart
    that showed no coding then shows everyone's), a display's author nulled, its drift stamp
    unscoped, the code variables' chosen coder forgotten."""
    named: dict[int, set[str]] = {}

    def add(ids, reason: str) -> None:
        for uid in ids:
            if uid is not None:
                named.setdefault(uid, set()).add(reason)

    add(apps_per_coder, NAMED_BY_CODINGS)
    add((m.user_id for m in coding_marks), NAMED_BY_MARKS)
    for reason, walk in (
        (NAMED_BY_CHARTS, lambda r: [_remap_material_config(m.config, r) for m in materials]),
        (NAMED_BY_CANVAS, lambda r: [_remap_canvas_content(t.content, r) for t in canvas_themes]),
        (NAMED_BY_PARTICIPANT_TABLE,
         lambda r: [remap_settings(d.managed_settings, r) for d in datasets if d.managed_settings]),
    ):
        lookups = _CoderLookups()
        walk(lookups)
        add(lookups.ids, reason)
    return named


def _remap_json_id_array(
    json_str: str | None, remap: dict, table: str,
) -> str | None:
    """Parse a JSON array of IDs, remap each, re-serialize."""
    if not json_str:
        return json_str
    try:
        ids = json.loads(json_str)
    except (json.JSONDecodeError, TypeError):
        return json_str
    if not isinstance(ids, list):
        return json_str
    table_remap = remap.get(table, {})
    remapped = [table_remap.get(v, v) for v in ids if isinstance(v, int)]
    return json.dumps(remapped)


#: `MetricDefinition.config` JSON keys that hold entity ids (#948).
#: key → (remap_table_name, is_array), and deliberately NOT merged with the
#: material key space (`services/material_config.py`): the two entities have different key
#: spaces, and one map covering both would remap a key on an entity that never
#: carries it (silently, since a missing key is a no-op).
#:
#: **The whole key space was measured (2026-09-11), which is why this map has one
#: entry rather than a guess.** `MetricDefinition.config` is read for
#: `threshold_values` · `threshold_numeric` · `operator` · `mode` ·
#: `exclude_values` · `child_metric_type` · `child_config` · `decompose_label` ·
#: `decompose_column_ids` · `aggregation` · `metric_type`. Only the last-but-two
#: holds ids. `column_ids` / `domain_ids` / `selected_columns` / `selected_domains`
#: look like members of this set but are read by `canvas_export.py` off a MATERIAL
#: config, which `_remap_material_config` already covers. `child_config` is a nested
#: config for a `proportion`/`mean` child metric and carries no ids — checked,
#: because a nested carrier would need recursion rather than this loop.
METRIC_CONFIG_REMAP = {
    "decompose_column_ids": ("dataset_columns", True),
}


def _remap_metric_config(config_json: str | None, remap: dict) -> str | None:
    """Remap entity ids inside a `MetricDefinition.config` JSON string (#948).

    `routers/metrics.py` merges `decompose_column_ids` — a list of
    `DatasetColumn` ids — into the config of each metric a decomposed domain
    expands into. The relational FK pass remaps `input_source_id` and the two
    grouping columns and cannot see inside a JSON text column, so before this the
    ids named columns of the SOURCE project. This is the #387 class (canvas embed
    ids, `depends_on_column_ids`), and the third artifact to acquire it.

    🔴 **An id that does not remap is KEPT, and that is the safe direction here —
    the opposite of what it looks like.** `metrics.py::resolve_dataset_domain`
    reads `if decompose_col_ids:`, so an EMPTY list is falsy and falls through to
    the WHOLE domain: dropping unresolvable ids could silently turn a decomposed
    metric into a whole-domain one, a different number under the same name. A
    kept-but-stale id matches nothing, and that branch returns `{}` — an empty
    result rather than a wrong one. Matches `_remap_json_id_array`'s policy, for a
    reason rather than by imitation.

    In practice every id resolves: the columns travel in the same file. The branch
    is for a hand-edited or truncated archive.
    """
    if not config_json:
        return config_json
    try:
        config = json.loads(config_json)
    except (json.JSONDecodeError, TypeError):
        return config_json
    if not isinstance(config, dict):
        return config_json

    changed = False
    for key, (table, is_array) in METRIC_CONFIG_REMAP.items():
        if key not in config:
            continue
        table_remap = remap.get(table, {})
        value = config[key]
        if is_array and isinstance(value, list):
            config[key] = [
                table_remap.get(v, v) if isinstance(v, int) else v for v in value
            ]
            changed = True
        elif not is_array and isinstance(value, int):
            config[key] = table_remap.get(value, value)
            changed = True
    return json.dumps(config) if changed else config_json


def _remap_managed_spec(
    raw: str | None, remap: dict, *, source: str | None,
) -> tuple[str | None, bool]:
    """Remap `DatasetColumn.managed_spec`'s `code_id`. Returns `(spec, keep)` (#922).

    A participant-table score column records which code it scores in a JSON blob,
    for the reason the internal design notes gives: the column is
    not identifiable by its name, because renaming it is allowed. The FK pass
    cannot see into the blob, so the imported columns arrived naming codes of the
    SOURCE project.

    🔴 **`keep=False` means DO NOT IMPORT the column — not "import it with the key
    dropped", which is what the filed entry proposed and which would strand it
    permanently.** `sync_score_columns` skips any column whose spec does not parse
    (`if spec is None: continue`), so it would never be reaped and never
    recomputed, while `source="managed"` makes it read-only through five
    `routers/recode.py` doors and `delete_manual_column`'s `!= "manual"` refusal:
    a column the researcher can neither fix nor delete. The identifier column is
    deliberately exactly that shape (managed, no spec), which is why the skip in
    `sync_score_columns` exists and why this one must not create a second kind of
    spec-less managed column.

    Nothing is lost by skipping: the cells are DERIVED, and the next refresh
    rebuilds the column set from this project's own scaled codes.

    ⚠️ A spec that does not parse at all is kept verbatim. It was already
    inert in the source, and refusing to import a column on the strength of
    unreadable metadata would destroy the researcher's data over ours.

    🔴 **`source` narrows the DESTRUCTIVE branch to the population the reasoning
    covers.** Everything above is an argument about a `source="managed"` column:
    derived cells, rebuilt by the next refresh, read-only until then. An ORDINARY
    column carrying a stray spec — reachable only by a hand-edited database, but
    reachable — holds the researcher's own data, and dropping it would be a real
    loss to prevent a hypothetical one. Such a column keeps its cells and loses
    only the unresolvable spec.
    """
    if not raw:
        return raw, True
    spec = parse_managed_spec(raw)
    if spec is None or spec["kind"] in CODELESS_SPEC_KINDS:
        # *Fully coded* names no code, so there is nothing to resolve. If every code column
        # beside it stayed behind, the next refresh reaps it.
        return raw, True
    new_code_id = remap.get("codes", {}).get(spec["code_id"])
    if new_code_id is None:
        # Drop the managed column; keep an ordinary one, minus the dead spec.
        return None, source != MANAGED_COLUMN_SOURCE
    # Through the one constructor, so the serialised shape has a single owner.
    return build_managed_spec(spec["kind"], new_code_id, spec.get("basis")), True


def _remap_quote_board_orders(
    json_str: str | None, remap: dict,
) -> str | None:
    """Remap QuoteBoardConfig custom_orders JSON.

    Keys: "code-{id}", "cat-{id}", "all", "code-uncoded",
          "cat-uncategorized", "cat-none", "src-{name}"
    Values: arrays of excerpt IDs
    """
    if not json_str:
        return json_str
    try:
        orders = json.loads(json_str)
    except (json.JSONDecodeError, TypeError):
        return json_str
    if not isinstance(orders, dict):
        return json_str

    code_remap = remap.get("codes", {})
    cat_remap = remap.get("code_categories", {})
    excerpt_remap = remap.get("excerpts", {})
    result = {}

    for key, value in orders.items():
        new_key = key

        # Remap code-{id} keys
        m = re.match(r"^code-(\d+)$", key)
        if m:
            old_id = int(m.group(1))
            new_id = code_remap.get(old_id)
            if new_id is None:
                continue  # drop stale entry
            new_key = f"code-{new_id}"

        # Remap cat-{id} keys
        m = re.match(r"^cat-(\d+)$", key)
        if m:
            old_id = int(m.group(1))
            new_id = cat_remap.get(old_id)
            if new_id is None:
                continue
            new_key = f"cat-{new_id}"

        # Remap excerpt IDs in values
        if isinstance(value, list):
            new_value = []
            for eid in value:
                if isinstance(eid, int):
                    new_eid = excerpt_remap.get(eid)
                    if new_eid is not None:
                        new_value.append(new_eid)
                    # drop unmapped excerpt IDs
            result[new_key] = new_value
        else:
            result[new_key] = value

    return json.dumps(result)


def _parse_datetime(val) -> datetime | None:
    """Parse an ISO datetime string back to a datetime object."""
    if val is None:
        return None
    if isinstance(val, datetime):
        return val
    return datetime.fromisoformat(val)


def _safety_export_before_overwrite(
    db: Session, target: Project, docs_dir: Path, media_dir: Path | None,
    *, prefix: str, safety_report: dict | None = None,
) -> Path:
    """Write a recovery .mmproject of a project about to change IN PLACE (Track J · J3-1).

    Overwrite and merge are the two IN-PLACE destructive imports — overwrite deletes
    an existing populated project, merge writes a colleague's codings into one.
    Mirror the pre-restore safety-backup discipline: snapshot the target to the backup
    dir BEFORE the write. A failure here ABORTS the import (we refuse to destroy data
    we couldn't back up). Returns the backup file path.

    🔴 **`prefix` names the file for the ACT it precedes and has NO DEFAULT**, so a
    third caller has to decide rather than inherit. It was hardcoded `pre-overwrite`
    for both modes — recorded as a harmless nit in `multicoder.md` and in the audit
    overlay on the grounds that nobody reads the filename. **They do now:** the name
    rides `ProjectImportResult.safety_backup_filename` to the researcher (2026-09-09),
    and a recovery instruction that says "pre-overwrite" after a merge contradicts
    what they just did.
    🔴 **#977: the prefix now drives the REFUSALS too, not only the filename.** The
    2026-09-09 fix corrected the name and left the sentences beside it hardcoded to
    the overwrite wording — the same defect, one layer down, and worse, because a
    message saying *"Overwriting was stopped"* after a merge tells a researcher the
    tool may have replaced their project. Both arms now take their words from
    `safety_copies.refusal_for_prefix`.
    ⚠️ This function's NAME is historical and says "overwrite" for both doors; it is
    private with two call sites, and renaming it would sweep four docs (the rename
    blast-radius rule in `import-formats.md`) for no user-visible gain.

    ⚠️ **`safety_report` is written HERE rather than at the call sites** — the writer
    names what it wrote, so a caller cannot save the file and forget to say where it
    went. Set only after a successful write, and only when the caller passed a dict.
    ⚠️ It is NOT called `report`: this module's other out-param owns that name, and
    `test_trackj_j3_roundtrip.py` scans this file's `report[...]` keys against the
    `MergeReport` schema. Two out-params one substring apart is how a scan starts
    reporting one as the other.

    🔴 **Naming and writing belong to `services/safety_copies.py` (#919)** — the module
    the Settings list reads — so the list cannot miss a copy this function writes.
    The name is decided BEFORE the `try`: an unknown prefix is a programming error, and
    inside the `try` it would reach the researcher as "Could not create a safety backup".
    The write is atomic and never replaces an existing copy (see `write_safety_copy`).
    """
    filename = safety_copy_filename(prefix, target.id, datetime.now(timezone.utc))
    # #977: BOTH refusals below name the act, and they get their words from the
    # same module that names the file. Resolved before the `try` alongside the
    # filename, and for the same reason — an unknown prefix is a programming
    # error, and raising inside the `try` would reach the researcher as
    # "Could not create a safety backup", diagnosing the wrong thing entirely.
    refusal = refusal_for_prefix(prefix)
    try:
        buf = export_project(db, target.id, docs_dir, media_dir)
        path = write_safety_copy(get_backup_dir(), filename, buf)
        if safety_report is not None:
            safety_report["filename"] = path.name
        return path
    except ProjectTooLargeError as e:
        # #842 — the abort is CORRECT (never destroy data we could not back up), but
        # the REASON has to survive. Without this arm the generic wrapper below
        # reports "Could not create a safety backup … (too many SQL variables)",
        # which describes neither the cause nor anything the researcher can act on.
        # #977 — and the reason has to be about the act the researcher ASKED for.
        # This said "Overwriting was stopped … the project being replaced …" on
        # both doors: three wrong clauses on a merge, the first of them the
        # destructive word, arriving when they are already blocked. `e` carries
        # the size and the remedy and is act-neutral, so it is appended as-is.
        raise ProjectTooLargeError(f"{refusal.too_large} {e}")
    except Exception as e:
        raise ValueError(f"{refusal.write_failed} ({e}).")


def _validate_merge_code_decisions(
    db: Session, divergent_codes: list[dict], code_mapping: dict, target_project_id: int | None,
) -> None:
    """Track J · J3-2b: validate the reconcile decisions for divergent codes before any
    write. Raises ValueError (→ 400) on a malformed/illegal decision. Decisions for
    non-divergent or unknown codes are ignored (harmless no-ops in the apply loop)."""
    divergent_by_uuid = {c["uuid"]: c for c in divergent_codes}
    for uuid, decision in code_mapping.items():
        file_code = divergent_by_uuid.get(uuid)
        if file_code is None:
            continue  # a decision for an already-local / unknown code — ignore
        if not isinstance(decision, dict):
            raise ValueError(f"Invalid reconcile decision for code '{file_code.get('name', '?')}'.")
        action = decision.get("action")
        if action not in ("collapse", "link", "new"):
            raise ValueError(
                f"Unknown reconcile action '{action}' for code '{file_code.get('name', '?')}'."
            )
        if action in ("collapse", "link"):
            tid = decision.get("target_code_id")
            target = (
                db.query(Code)
                .filter(Code.id == tid, Code.project_id == target_project_id)
                .first()
                if tid is not None else None
            )
            if target is None:
                raise ValueError(
                    f"Reconcile target code {tid} for '{file_code.get('name', '?')}' is not "
                    "a code in your project."
                )
            if not target.is_active:
                raise ValueError(f"Cannot reconcile onto the deleted code '{target.name}'.")
            if target.is_universal:
                raise ValueError(f"Cannot reconcile onto the universal code '{target.name}'.")
            if action == "link" and file_code.get("is_universal"):
                raise ValueError(
                    f"Cannot link the universal code '{file_code.get('name', '?')}' — "
                    "collapse it or add it as new instead."
                )


def _predates_uuid_spine(data: dict) -> bool:
    """A file exported before the J3-2-0 entity uuids (v1.0.x): `project_uuid` present,
    entity uuids absent, and no format bump to tell them apart. ONE predicate, two askers:
    the merge (#449 d) and the coding copy (#1321) — imported preserving identity, such a
    file's entities take FRESH uuids from the column defaults, so the copy keeps the
    project's identity and none of its sources', and its merge back reconciles every code
    as divergent and fails (measured: a 500)."""
    return any(
        any(not item.get("uuid") for item in data.get(key, []))
        for key in ("codes", "segments", "conversations", "documents", "observations")
    )


def _unrecognisable_copy_coders(data: dict, coder_mapping: dict | None) -> list[str]:
    """#1469 — the file's people and models a CODING COPY could not recognise again.

    A build before the coder identity (`users.uuid`, #1352) wrote none, so the copy
    would MINT one for each such coder — an identity the install they came from has
    never seen. The merge back then finds no one by identity, the copy has usually
    renamed them (every install's first coder is "Researcher", so the lead arrives as
    "Researcher (2)"), and the lead's own codings come back as a second coder's:
    counted twice, and reliability computed between the lead and themselves.

    A coder the caller ANSWERED with a match (D2's "this one is me") is not minted, so
    is not listed; a system bucket ("Unattributed") is not a person and keeps its rule.
    """
    names: list[str] = []
    for item in data.get("coders", []):
        if normalize_coder_type(item.get("coder_type")) in SYSTEM_CODER_TYPES:
            continue
        if _file_coder_uuid(item) is not None:
            continue
        decision = (coder_mapping or {}).get(str(item["_original_id"]))
        if decision and decision.get("action") == "match" and decision.get("target_user_id"):
            continue
        names.append(item.get("username") or "a coder")
    return names


def _assert_merge_compatible(
    db: Session, data: dict, code_mapping: dict | None = None,
    target_project_id: int | None = None,
    blanked_segment_uuids: set | None = None,
) -> None:
    """Track J · J3-2c gate (+ J3-2b reconcile): refuse a merge whose source diverged
    from the target, EXCEPT for divergent codes the caller has supplied a reconcile
    decision for.

    A merge matches shared sources by their J3-2-0 uuid, so it requires the colleague's
    copy to be FROZEN against the target:
      - Segmentation: within each shared conversation/document, the VISIBLE segments must
        match 1:1 by uuid. A re-split/merge creates new segment uuids that wouldn't match,
        so the codings would land on overlapping/duplicate segments — refuse instead.
      - Codebook: every code in the file must either exist locally by uuid OR carry a
        J3-2b reconcile decision (collapse/link/new) in ``code_mapping`` (keyed by file
        code uuid). An UNDECIDED divergent code refuses — the gate never assumes the
        reconcile UI ran (scripts/direct calls skip it).
    Raises MergeDivergenceError (segmentation/undecided-codebook) or ValueError (bad
    decision). Runs BEFORE any writes (incl. the safety export), so a refused merge
    changes nothing.
    """
    code_mapping = code_mapping or {}

    # ── #449(d): pre-spine file guard ───────────────────────────────
    # A merge matches shared sources by their J3-2-0 entity uuid. A file exported BEFORE the
    # uuid spine (project_uuid present, entity uuids absent — format_version did NOT bump, so
    # the version gate can't catch it) would skip every match and fall to the insert path,
    # colliding on e.g. ix_codes_project_numeric mid-write AFTER the safety export. Refuse
    # early (before any write) with an actionable message instead.
    if _predates_uuid_spine(data):
        raise ValueError(
            "This file was exported by a version of Mixed Measures that predates merge "
            "support, so its sources can't be matched for merging. Ask your colleague to "
            "re-export the project from an updated copy, then merge that file."
        )

    # ── Codebook gate (DJ3-1a frozen shared codebook + J3-2b reconcile) ──
    file_codes = [c for c in data.get("codes", []) if c.get("uuid")]
    file_code_uuids = {c["uuid"] for c in file_codes}
    if file_code_uuids:
        local_code_uuids = {
            u for (u,) in db.query(Code.uuid).filter(Code.uuid.in_(file_code_uuids)).all()
        }
        divergent = [c for c in file_codes if c["uuid"] not in local_code_uuids]
        undecided = [c.get("name", "?") for c in divergent if c["uuid"] not in code_mapping]
        if undecided:
            shown = ", ".join(f"'{n}'" for n in undecided[:5])
            raise MergeDivergenceError(
                f"This file has {len(undecided)} code(s) not in your codebook ({shown}"
                f"{'…' if len(undecided) > 5 else ''}). Reconcile each divergent code "
                "(collapse / link / add as new) before merging.",
                {
                    "error": "merge_divergence",
                    "kind": "codebook",
                    "diverged_codes": undecided,
                },
            )
        if code_mapping:
            _validate_merge_code_decisions(db, divergent, code_mapping, target_project_id)

    # ── Segmentation gate (§10.2: frozen segmentation) ──────────────
    conv_uuid_by_oldid = {c["_original_id"]: c.get("uuid") for c in data.get("conversations", [])}
    doc_uuid_by_oldid = {d["_original_id"]: d.get("uuid") for d in data.get("documents", [])}
    # D18: an OPEN observation's clips are each coder's own, so their sets legitimately
    # differ and the gate must not compare them. A FROZEN one's clips are the AGREED
    # units — a colleague who re-cut them has diverged exactly as if they had
    # re-segmented a transcript, so it goes through the gate like any other source.
    #
    # #572: the exemption is computed from BOTH sides, not just the file's. Reading
    # only the file (the original shape) meant a lead who froze AFTER distributing
    # copies silently accepted a colleague's still-open clips INTO the frozen local
    # observation — expanding the very unit set the freeze declared agreed. Those
    # clips then have exactly one voter, so `_decide_consensus` yields nothing and
    # they sit permanently unresolved while any κ already reported was computed on a
    # unit set that no longer exists. Nothing downstream catches it: every D22 frozen
    # 409 lives in the observations router, and merge never calls a router.
    file_obs = data.get("observations", [])
    local_frozen_by_uuid: dict[str, bool] = {}
    file_obs_uuids = [o.get("uuid") for o in file_obs if o.get("uuid")]
    if file_obs_uuids:
        local_frozen_by_uuid = {
            uuid: frozen_at is not None
            for uuid, frozen_at in db.query(
                Observation.uuid, Observation.segmentation_frozen_at
            ).filter(Observation.uuid.in_(file_obs_uuids)).all()
        }

    open_obs_oldids: set = set()
    obs_uuid_by_oldid: dict = {}
    freeze_conflicts: list[tuple[str, str]] = []
    for o in file_obs:
        oldid, uuid = o["_original_id"], o.get("uuid")
        file_frozen = bool(o.get("segmentation_frozen_at"))
        # No local counterpart = a new source the colleague added: additive, and the
        # parent lookup below would find nothing anyway.
        local_frozen = local_frozen_by_uuid.get(uuid) if uuid else None
        if local_frozen is None or file_frozen == local_frozen:
            if file_frozen:
                obs_uuid_by_oldid[oldid] = uuid  # both frozen → gate normally
            else:
                open_obs_oldids.add(oldid)       # both open → additive, exempt
            continue
        # The sides disagree. Neither direction can be resolved by comparing clip
        # sets, and each needs its OWN instruction — "re-segment to match" is wrong
        # for both, so these never fall through to the segmentation message.
        freeze_conflicts.append((o.get("name") or "?", "local" if local_frozen else "file"))

    if freeze_conflicts:
        local_side = [n for n, side in freeze_conflicts if side == "local"]
        if local_side:
            detail = ", ".join(f"'{n}'" for n in local_side[:5])
            message = (
                f"Segmentation was frozen here after this copy was shared: {detail}"
                f"{'…' if len(local_side) > 5 else ''}. Merging would add clips that "
                "were cut before the freeze, expanding the unit set the freeze marked "
                "as agreed. Unfreeze to accept their clips as part of an open set, or "
                "ask for a copy re-cut against the frozen clips."
            )
        else:
            file_side = [n for n, side in freeze_conflicts if side == "file"]
            detail = ", ".join(f"'{n}'" for n in file_side[:5])
            message = (
                f"This copy froze its segmentation and yours is still open: {detail}"
                f"{'…' if len(file_side) > 5 else ''}. Their clips are an agreed set "
                "and yours are not, so the two cannot be reconciled by merging. Freeze "
                "to the same clips first, or merge a copy that was cut from yours."
            )
        raise MergeDivergenceError(
            message,
            {
                "error": "merge_divergence",
                "kind": "segmentation_freeze",
                "diverged_sources": [
                    {"name": n, "frozen_side": side} for n, side in freeze_conflicts
                ],
            },
        )
    # File: parent uuid -> set of VISIBLE (non-soft-deleted) segment uuids.
    file_segs: dict[str, set] = {}
    # File: parent uuid -> {segment uuid: text}, for TEXT sources ONLY (#694).
    # Deliberately not populated for observations — see the text gate below.
    file_seg_text: dict[str, dict[str, str]] = {}
    for s in data.get("segments", []):
        if s.get("merged_into_id") is not None or s.get("split_into_id") is not None:
            continue
        if not s.get("uuid"):
            continue
        # Observations: exempt from the frozen-segmentation gate iff the source
        # Observation is UNFROZEN (D18 — the exemption is by UNIT PROVENANCE, not
        # parent type).
        #
        # Frozen segmentation exists because text units PARTITION the material: two
        # coders must agree on the turns, or their codings can't line up. An OPEN
        # observation's clips partition nothing — each coder marks their OWN time
        # ranges, and that divergence is the SUBJECT of the reliability statistic
        # (unitizing-α), not a defect to refuse. Requiring identical clip-uuid sets
        # there would refuse every real multi-coder observation merge, so an open
        # observation merges purely ADDITIVELY: both coders' clips coexist.
        #
        # A FROZEN observation is the opposite: the team AGREED the clips, every
        # coder codes the same ones, and consensus/reconciliation/κ run on them —
        # so a colleague who re-cut them HAS diverged, exactly as if they had
        # re-segmented a transcript, and the gate must refuse. Falling through to
        # the parent lookups below does that (the observation branch resolves its
        # uuid like any other source).
        if s.get("observation_id") is not None and s["observation_id"] in open_obs_oldids:
            continue
        text_parent_uuid = (
            conv_uuid_by_oldid.get(s.get("conversation_id"))
            or doc_uuid_by_oldid.get(s.get("document_id"))
        )
        parent_uuid = text_parent_uuid or obs_uuid_by_oldid.get(s.get("observation_id"))
        if parent_uuid:
            file_segs.setdefault(parent_uuid, set()).add(s["uuid"])
            if text_parent_uuid:
                file_seg_text.setdefault(parent_uuid, {})[s["uuid"]] = s.get("text") or ""

    diverged = []
    text_diverged: list[tuple[str, int, int]] = []
    for parent_uuid, file_set in file_segs.items():
        local_conv = db.query(Conversation).filter(Conversation.uuid == parent_uuid).first()
        local_doc = (
            None if local_conv is not None
            else db.query(Document).filter(Document.uuid == parent_uuid).first()
        )
        local_obs = (
            None if (local_conv is not None or local_doc is not None)
            else db.query(Observation).filter(Observation.uuid == parent_uuid).first()
        )
        local_parent = local_conv or local_doc or local_obs
        if local_parent is None:
            continue  # a NEW source the colleague added — additive, not divergence
        # `text` rides the SAME query the uuid check already runs — one extra column,
        # no extra round trip. It is only READ for text sources (#694, below).
        seg_q = db.query(Segment.uuid, Segment.text).filter(
            Segment.merged_into_id.is_(None), Segment.split_into_id.is_(None)
        )
        # The FK column MUST be chosen by the parent's KIND. The three tables have
        # independent id sequences, so filtering an observation parent by
        # `Segment.document_id == 7` would silently compare against a DIFFERENT
        # source's segments.
        if local_conv is not None:
            seg_q = seg_q.filter(Segment.conversation_id == local_parent.id)
        elif local_doc is not None:
            seg_q = seg_q.filter(Segment.document_id == local_parent.id)
        else:
            seg_q = seg_q.filter(Segment.observation_id == local_parent.id)
        local_rows = [(u, t) for (u, t) in seg_q.all() if u]
        local_set = {u for u, _ in local_rows}
        if file_set != local_set:
            diverged.append((getattr(local_parent, "name", "?"), len(file_set), len(local_set)))
            # Short-circuit ONLY. What makes segmentation win is the raise ORDER below
            # (its block runs first), not this line — verified by mutation: replacing
            # this `continue` with `pass` leaves the whole suite green. It is kept
            # because comparing text across mismatched unit sets is wasted work whose
            # every "difference" is really the uuid mismatch already being reported.
            continue

        # ── Segment-text gate (#694) ────────────────────────────────────
        # The uuid sets match, so the two copies agree on the UNITS. They can still
        # disagree on the WORDS: a colleague who corrects a transcription typo keeps
        # the segment's uuid and the count, so every check above passes — while their
        # codings, and especially their char-range quote offsets, were made against
        # text this project does not have. A merge KEEPS the target's field values
        # (J3-2 trap 2), so their text is discarded and their quotes are re-anchored
        # onto ours, silently pointing at the wrong words. Same class as #687, reached
        # from the other end.
        #
        # ⚠️ TEXT SOURCES ONLY — never observations. A clip's `text` is a LABEL, i.e.
        # annotation rather than material: D22 keeps label edits legal on a frozen
        # observation, and a clip's quotes are TIME-range, so there are no character
        # offsets for an edited label to invalidate. Comparing labels here would refuse
        # a merge for an edit the design explicitly permits. `file_seg_text` is only
        # populated for conv/doc, so this is enforced by construction rather than by a
        # parent check that a later edit could drop.
        #
        # ⚠️ Compared RAW — no whitespace or unicode normalization. Offsets are code
        # points (#687), so ANY edit shifts every offset after it; normalizing would
        # accept exactly the differences that break a quote.
        file_text = file_seg_text.get(parent_uuid)
        if file_text:
            # #1190 — a turn a WITHDRAWAL blanked differs from every older copy by
            # design. Compared, it refused every merge of every copy made before the
            # withdrawal, forever; exempt, the import drops new quotes of it instead.
            _blanked = blanked_segment_uuids or set()
            changed = sum(
                1 for u, t in local_rows
                if u not in _blanked and file_text.get(u, "") != (t or "")
            )
            if changed:
                text_diverged.append(
                    (getattr(local_parent, "name", "?"), changed, len(local_set))
                )

    if diverged:
        detail = "; ".join(f"'{n}' (file {fc} vs local {lc} segments)" for n, fc, lc in diverged[:5])
        raise MergeDivergenceError(
            f"Segmentation diverged in {len(diverged)} source(s): {detail}"
            f"{'…' if len(diverged) > 5 else ''}. Merging requires frozen segmentation so "
            "codings line up; re-segment to match before merging, or divide the work without "
            "re-segmenting.",
            {
                "error": "merge_divergence",
                "kind": "segmentation",
                "diverged_sources": [
                    {"name": n, "file_segments": fc, "local_segments": lc}
                    for n, fc, lc in diverged
                ],
            },
        )

    if text_diverged:
        detail = "; ".join(
            f"'{n}' ({c} of {t} segments)" for n, c, t in text_diverged[:5]
        )
        raise MergeDivergenceError(
            f"The text differs in {len(text_diverged)} source(s): {detail}"
            f"{'…' if len(text_diverged) > 5 else ''}. The segments match, so this copy "
            "was coded against edited words — quotes would be re-anchored onto text "
            "their author never saw. Decide whose text is correct first: re-export from "
            "the copy that has the correction, or ask for a copy re-exported from this "
            "project.",
            {
                "error": "merge_divergence",
                "kind": "segment_text",
                # Counts only — the segment text is research data and this payload
                # reaches a browser and any request log.
                "diverged_sources": [
                    {"name": n, "changed_segments": c, "total_segments": t}
                    for n, c, t in text_diverged
                ],
            },
        )


# ── Merge-preview inputs (#860 / #962, 2026-09-20) ──────────────────────────
#
# Both merge previews used to open `project.json` and parse the WHOLE document to read
# two small arrays and tally applications over them. MEASURED on the real corpora:
# BES 5.49 s / 2,043 MB and GSS 6.89 s / 2,611 MB **per parse**, and `/validate-import`
# runs BOTH previews, so it paid that twice — 10.99 s and 13.79 s of parse alone. That
# is #860, and #962 (a dead "Validating…" button for 19–32 s) is the same cost seen from
# the UI. The GSS case is the sharpest: it holds 0 coders, 0 codes and 0 code
# applications, so 13.79 s and 2.6 GB bought two empty lists.
#
# The export now precomputes exactly what the previews need into a small sibling entry;
# reading it is a 4 KB parse (0.059 ms on BES). Old archives lack the entry and take the
# fallback, so nothing about them changes.

_MERGE_PREVIEW_ENTRY = "merge_preview.json"


def _merge_preview_block(
    coders: list[dict],
    codes: list[dict],
    code_categories: list[dict],
    apps_per_coder: dict[int, int],
    apps_per_code: dict[int, int],
    marks_per_coder: dict[int, int],
) -> dict:
    """The two merge previews' inputs, projected from the exported dicts.

    🔴 **ONE projection with TWO callers, and that is the whole design.** `export_project`
    calls it to WRITE the entry; `_merge_preview_inputs` calls it to project an old
    archive that has none. Both are handed the same three `project.json` keys in the same
    serialized shape, so the written block and the fallback cannot be two implementations
    of one contract — which is what a "read the entry, else do what we did before" arm in
    each of the two builders would have been (four paths, pairwise agreement by care).

    ⚠️ `category_name` is resolved HERE because it is the only thing `code_categories`
    was ever read for — the whole key, for one string per code (R5: categories are shown
    for context and never matched on).
    """
    category_names = {c["_original_id"]: c.get("name") for c in code_categories}
    return {
        "coders": [
            {
                "_original_id": c["_original_id"],
                "username": c.get("username"),
                # Stored RAW. `SYSTEM_CODER_TYPES` is the filter and `"human"` is the
                # display default; both stay at the read side, where they already live.
                "coder_type": c.get("coder_type"),
                "archived": bool(c.get("archived", False)),
                "app_count": apps_per_coder.get(c["_original_id"], 0),
                # #2017 — a person can bring marks and no coding: the confirm step says so.
                "mark_count": marks_per_coder.get(c["_original_id"], 0),
                # #2017 / #2037 — why they are in the file, so the preview lists the people
                # the merge takes (`merge_takes_coder`), as the import does. Copied as it
                # stands: absent in an older block, and the predicate reads absent as
                # "coded", which every person in an older file did.
                **({NAMED_BY_KEY: c[NAMED_BY_KEY]} if NAMED_BY_KEY in c else {}),
                # #1034 — the configuration is a machine coder's IDENTITY, so the
                # preview needs it to say which local coder the file's may land on.
                # The stored column, RAW: `machine_coder.parse_stored_provenance` is
                # the one parser, on this side as on a local coder's.
                "machine_provenance": c.get("machine_provenance"),
                # #1352 — the coder's identity, so the preview proposes the coder the
                # import will land on. An older block has none, and neither has the
                # `project.json` beside it (the field is as new as the block key).
                "uuid": c.get("uuid"),
            }
            for c in coders
        ],
        "codes": [
            {
                "uuid": c.get("uuid"),
                "name": c.get("name"),
                "description": c.get("description"),
                "color": c.get("color"),
                "category_name": category_names.get(c.get("category_id")),
                "app_count": apps_per_code.get(c["_original_id"], 0),
                # The FOUR RAW columns, never a resolved scale: `_file_code_scale` stays
                # the single parser, so a block written by an older build is read with
                # THIS build's understanding of the shape (#869).
                "magnitude_min": c.get("magnitude_min"),
                "magnitude_max": c.get("magnitude_max"),
                "magnitude_step": c.get("magnitude_step"),
                "magnitude_labels": c.get("magnitude_labels"),
            }
            for c in codes
        ],
    }


def _merge_preview_inputs(zf: zipfile.ZipFile) -> dict:
    """Read the precomputed preview inputs, falling back to parsing `project.json`.

    ⚠️ The fallback is not a legacy branch to retire — it is what makes this change
    require no format bump. An archive written before 2026-09-20 has no entry and is
    projected here exactly as `_merge_preview_block` would have written it.

    🔴 **STRICT IN, TOLERANT OUT: an unreadable or wrong-shaped entry falls back rather
    than raising** (`parse_managed_spec`'s rule, #922). The entry is DERIVED data for a
    preview, so a corrupt one must not be worse than not having it — and it would have
    been: `json.JSONDecodeError` subclasses `ValueError`, which `validate_import_endpoint`
    maps to a **400**, so a damaged few kilobytes would have refused an archive that
    imports perfectly well and used to preview perfectly well. The shape check is what
    makes "wrong-shaped" mean the same thing as "absent"; without it `inputs["coders"]`
    raises a `KeyError` no caller expects.
    """
    if _MERGE_PREVIEW_ENTRY in zf.namelist():
        try:
            # An oversized entry is an ArchiveEntryTooLargeError, a ValueError: it falls
            # back like any other unreadable entry (#1724).
            block = json.loads(read_entry_bounded(
                zf, _MERGE_PREVIEW_ENTRY, limit=MAX_MERGE_PREVIEW_ENTRY_BYTES,
            ))
        except (ValueError, OSError, zipfile.BadZipFile):
            block = None
        if (
            isinstance(block, dict)
            and isinstance(block.get("coders"), list)
            and isinstance(block.get("codes"), list)
        ):
            _fill_block_provenance(zf, block)
            return block

    data = json.loads(read_entry_bounded(zf, "project.json", limit=MAX_PROJECT_JSON_ENTRY_BYTES))
    # The two walks the previews used to do, kept together so the fallback's counts and
    # the export's two `GROUP BY`s stay the same two questions. The exported `user_id` /
    # `code_id` are the coder's / code's `_original_id` in the same file.
    #
    # ⚠️ **`code_applications` comes through `_entity_rows`, NOT `data.get`.** On a v7
    # archive the applications are not in this document at all, so a bare `.get` would
    # tally ZERO and this fallback would answer "0 applications" for every coder and every
    # code — the wrong-but-plausible preview the entry's own strictness rule exists to
    # avoid. The fallback is reachable on a v7 file whenever `merge_preview.json` is
    # damaged, which is exactly when it must still be right.
    apps_per_coder: dict[int, int] = {}
    apps_per_code: dict[int, int] = {}
    for app in _entity_rows(zf, data, "code_applications"):
        uid = app.get("user_id")
        if uid is not None:
            apps_per_coder[uid] = apps_per_coder.get(uid, 0) + 1
        cid = app.get("code_id")
        if cid is not None:
            apps_per_code[cid] = apps_per_code.get(cid, 0) + 1
    # #2017 — marks are inline in `project.json` (absent before v9: no marks).
    marks_per_coder: dict[int, int] = {}
    for mark in data.get("coding_marks", []):
        uid = mark.get("user_id") if isinstance(mark, dict) else None
        if uid is not None:
            marks_per_coder[uid] = marks_per_coder.get(uid, 0) + 1
    return _merge_preview_block(
        data.get("coders", []),
        data.get("codes", []),
        data.get("code_categories", []),
        apps_per_coder,
        apps_per_code,
        marks_per_coder,
    )


def _fill_block_provenance(zf: zipfile.ZipFile, block: dict) -> None:
    """Give an OLDER block's machine coders their configuration (#1034), in place.

    `machine_provenance` joined the block on 2026-09-27; every block v1.5.4 wrote
    lacks it. Read as "not recorded" it would make the preview offer to ADD a model
    coder the import then name-matches (both sides recorded, equal) — a preview that
    disagrees with the act. So a machine entry MISSING the key (absence, never a
    stored null) takes it from `project.json`'s coders, the list the import itself
    reads. ⚠️ Only when a machine entry needs it: a file with no model coder never
    opens `project.json` here, and on a v7 archive that document is ~40 KB.
    """
    missing = [
        c for c in block["coders"]
        if normalize_coder_type(c.get("coder_type")) == CODER_TYPE_MACHINE
        and "machine_provenance" not in c
    ]
    if not missing:
        return
    try:
        coders = json.loads(
            read_entry_bounded(zf, "project.json", limit=MAX_PROJECT_JSON_ENTRY_BYTES)
        ).get("coders", [])
    except (ValueError, OSError, KeyError, zipfile.BadZipFile, AttributeError):
        return
    stored = {c.get("_original_id"): c.get("machine_provenance") for c in coders}
    for c in missing:
        c["machine_provenance"] = stored.get(c.get("_original_id"))


def _file_coder_names(db: Session, coders) -> frozenset[str]:
    """The usernames in a file's coder roster that a suffix must not take (#1071). Each
    coder passes the set WITHOUT its own name: a coder may of course be created under
    the name it arrived with.

    #1352 — a coder resolved by IDENTITY is never looked up by name, so its name is not
    reserved: the lead's coder comes back from a coding copy as "Researcher (2)", and
    reserving that made the colleague "Researcher (3)" on the lead's install."""
    return frozenset(
        c.get("username") for c in coders
        if isinstance(c.get("username"), str) and coder_by_identity(db, c) is None
    )


def _coder_preview(db: Session, file_path: Path, *, merge: bool) -> list[dict]:
    """Track J · J3-2 (D8): read-only preview of an incoming merge file's coders, each
    with its local match candidate + application counts, so the confirm UI can
    map/override before committing. #1352: the candidate is the SAME coder by identity
    (`basis: "identity"`, pre-selected) before a same-name one (`basis: "name"`, which
    the confirm step leaves unanswered); `create_username` is the name *Add as new
    coder* writes. Also validate's `file_coders` for a coding copy (#1321), where a
    name-only candidate is NOT where the coder lands — the copy lands nobody by name. System coders (Unattributed/Consensus) are excluded —
    they own data but aren't selectable people. ``local_app_count`` is the local coder's
    total applications (global; on the common single-project install that equals the
    project's count) and stays a LIVE query — it describes this install, not the file.
    Returns rows shaped for ``MergeCoderPreview``.

    🔴 **#1034 — every proposal goes through `coder_match_refusal`, the predicate the
    import asks.** `local_match` is the same-name coder ONLY when the file's may land on
    it; when it may not, `name_in_use` says who holds the name and why they are not
    offered, and the file's coder will be added under a suffixed name. `match_options`
    is every local coder the file's may be mapped onto — the confirm screen's list, so
    it cannot offer a person for a machine or another configuration of the model.
    """
    from ..auth import SYSTEM_CODER_TYPES
    with zipfile.ZipFile(str(file_path), "r") as zf:
        refuse_unsupported_compression(zf)  # #1797
        inputs = _merge_preview_inputs(zf)

    # The install's coders once, for every file coder's options (a roster, never
    # respondents — small by construction). Archived coders are offered only when they
    # hold the name, as before: the confirm screen lists the active roster.
    local_coders = (
        db.query(User).filter(User.coder_type.notin_(SYSTEM_CODER_TYPES)).order_by(User.id).all()
    )

    previews: list[dict] = []
    # #1071 — the import reserves every file coder's name before suffixing any; the
    # preview must too, or `new_username` names a coder the import does not create.
    # #2017 / #2037 — a merge takes only the people named by what it brings in
    # (`merge_takes_coder`), the list `blank_for_merge` leaves the import; a coding copy
    # takes everyone the file names.
    people = [c for c in inputs["coders"] if not merge or merge_takes_coder(c)]
    file_coder_names = _file_coder_names(db, people)
    for c in people:
        if c.get("coder_type") in SYSTEM_CODER_TYPES:
            continue
        name = c.get("username")
        # #1352 — WHO first: a coder who came from this install (or an earlier merge of
        # this one's file) is that coder, whatever name the copy gave them. Only then
        # the NAME, which is a PROPOSAL the researcher must answer (#1193's rule).
        same = coder_by_identity(db, c)
        if same is not None:
            local, match_basis = same, "identity"
        else:
            local = db.query(User).filter(User.username == name).first() if name else None
            match_basis = "name"
        local_match = None
        name_in_use = None
        if local is not None:
            refusal = coder_match_refusal(c, local)
            if refusal is None:
                local_match = {
                    "id": local.id,
                    "username": local.username,
                    "archived": bool(local.archived),
                    "local_app_count": db.query(CodeApplication)
                    .filter(CodeApplication.user_id == local.id)
                    .count(),
                    # "identity" — the same coder (`users.uuid`); "name" — only a coder
                    # with this name, which the confirm step never answers for them.
                    "basis": match_basis,
                }
            else:
                name_in_use = {
                    "username": local.username,
                    "coder_type": normalize_coder_type(local.coder_type),
                    "reason": refusal,
                    # The name the import will give the file's coder instead — computed
                    # by the helper the import calls, with the same reservation, so
                    # the screen can say it.
                    "new_username": unique_username(db, name, file_coder_names - {name}),
                }
        match_options = [
            {"id": u.id, "username": u.username, "archived": bool(u.archived)}
            for u in local_coders
            if (not u.archived or (local_match and u.id == local_match["id"]))
            and coder_match_refusal(c, u) is None
        ]
        # The name-match first: it is the proposal, and the list reads as "this one,
        # or one of these".
        match_options.sort(key=lambda o: 0 if local_match and o["id"] == local_match["id"] else 1)
        _kind, file_provenance = _file_coder_identity(c)
        previews.append({
            "original_id": c["_original_id"],
            "username": name,
            # NORMALIZED, not defaulted (#989). The preview is what the
            # researcher decides the coder mapping from, so it must state the
            # kind the IMPORT will land — a preview computed differently from
            # the act it predicts is #974's rule broken in miniature.
            "coder_type": normalize_coder_type(c.get("coder_type")),
            "archived": bool(c.get("archived", False)),
            "file_app_count": c["app_count"],
            # #2017 — the "fully coded" marks they bring, said beside their codings: a
            # person can bring marks and no coding. A block written before #2017 has no
            # count, and its people all coded, so 0 says nothing more than it did.
            "file_mark_count": c.get("mark_count", 0),
            "local_match": local_match,
            "name_in_use": name_in_use,
            "match_options": match_options,
            # The file coder's configuration as a dict, for the screen to name it —
            # `None` for a person and for an unrecorded model alike.
            "machine_provenance": file_provenance,
            # #1246 (F3) — the name *Add as new coder* writes when it is not renamed:
            # the helper the import calls, with the same reservation, so a taken name
            # is SAID ("joins as Yuki (2)") rather than discovered on the Done step.
            "create_username": unique_username(
                db, (name or "Coder").strip() or "Coder", file_coder_names - {name},
            ),
        })
    return previews


def build_merge_coder_preview(db: Session, file_path: Path) -> list[dict]:
    """The merge's confirm step: the people a MERGE takes (`merge_takes_coder`) —
    validate's `merge_coders`. `_coder_preview` holds the rules."""
    return _coder_preview(db, file_path, merge=True)


def build_file_coder_preview(db: Session, file_path: Path) -> list[dict]:
    """A coding copy's *which of these people is you?*: everyone the file names —
    validate's `file_coders` (#1321). `_coder_preview` holds the rules."""
    return _coder_preview(db, file_path, merge=False)


# Reconcile triage: how many ranked local candidates to surface per divergent code,
# and the similarity at/above which a candidate is flagged "confident" (the crosswalk
# Suggest auto-pair threshold — the internal design notes).
_MERGE_CODE_CANDIDATE_LIMIT = 5
_MERGE_CODE_CONFIDENT_SIMILARITY = 0.70


def build_merge_code_preview(
    db: Session, file_path: Path, target_project_id: int,
) -> list[dict]:
    """Track J · J3-2b: read-only preview of an incoming merge file's DIVERGENT codes
    (uuid not present in the local codebook — the same set `_assert_merge_compatible`
    would refuse), each with file-side usage + the target project's local codes ranked
    by name similarity, so the reconcile UI can map each to collapse / link / new.

    Returns rows shaped for ``MergeCodePreview`` (empty when the codebook is
    shared-frozen — no divergence — which is the common case). Categories are shown
    for context only; they are never matched on (R5). Read-only — no DB writes."""
    with zipfile.ZipFile(str(file_path), "r") as zf:
        refuse_unsupported_compression(zf)  # #1797
        inputs = _merge_preview_inputs(zf)

    file_codes = inputs["codes"]
    file_code_uuids = {c["uuid"] for c in file_codes if c.get("uuid")}
    if not file_code_uuids:
        return []
    # Divergent == file code whose uuid is not local. Mirrors the gate's check exactly
    # (global; uuid is globally unique, so == "not in the matched target project").
    local_uuids = {
        u for (u,) in db.query(Code.uuid).filter(Code.uuid.in_(file_code_uuids)).all()
    }
    divergent = [c for c in file_codes if c.get("uuid") and c["uuid"] not in local_uuids]
    if not divergent:
        return []

    # Local candidate codes (target project, real codes — not universal, not inactive)
    # + their usage, in one grouped query.
    local_codes = (
        db.query(Code)
        .filter(
            Code.project_id == target_project_id,
            Code.is_universal == False,  # noqa: E712 (SQLAlchemy column comparison)
            Code.is_active == True,       # noqa: E712
        )
        .all()
    )
    usage_map: dict[int, int] = {}
    if local_codes:
        local_ids = [lc.id for lc in local_codes]
        for cid, n in (
            db.query(CodeApplication.code_id, code_usage_count_expr())
            .filter(CodeApplication.code_id.in_(local_ids), non_consensus_filter())
            .group_by(CodeApplication.code_id)
            .all()
        ):
            usage_map[cid] = n

    previews: list[dict] = []
    for c in divergent:
        name = c.get("name") or ""
        scored = sorted(
            ((similarity_ratio(name, lc.name or ""), lc) for lc in local_codes),
            key=lambda t: t[0],
            reverse=True,
        )
        candidates = [
            {
                "code_id": lc.id,
                "name": lc.name,
                "description": lc.description,
                "usage": usage_map.get(lc.id, 0),
                "similarity": round(sim, 4),
                "confident": sim >= _MERGE_CODE_CONFIDENT_SIMILARITY,
                # #869: so the reconcile step can say when the scales differ.
                "magnitude_scale": magnitude.read_scale(lc),
            }
            for sim, lc in scored[:_MERGE_CODE_CANDIDATE_LIMIT]
        ]
        previews.append({
            "uuid": c["uuid"],
            "name": c.get("name"),
            "description": c.get("description"),
            "color": c.get("color"),
            "category_name": c.get("category_name"),
            "file_app_count": c["app_count"],
            "candidates": candidates,
            "magnitude_scale": _file_code_scale(c),
        })
    return previews


def _file_code_scale(file_code: dict) -> dict | None:
    """A FILE code's declared scale, read off its exported columns (#869).

    The export copies `magnitude_min/max/step/labels` by reflection, so the dict
    carries the model's column names; `read_scale` reads attributes, so wrap the
    dict as an object rather than re-implementing the parse (and its shape
    re-check) here. Absent columns — a pre-v6 file — read as no scale.

    ⚠️ Since #860 the dict usually comes from `merge_preview.json` rather than from
    `project.json`, and **that block stores the four RAW columns under these same
    names precisely so this stays the only parser** — a resolved scale written at
    export time would freeze the exporting build's reading of the shape into every
    archive. Keep the names in step if the model's ever change.
    """
    from types import SimpleNamespace

    return magnitude.read_scale(SimpleNamespace(
        magnitude_min=file_code.get("magnitude_min"),
        magnitude_max=file_code.get("magnitude_max"),
        magnitude_step=file_code.get("magnitude_step"),
        magnitude_labels=file_code.get("magnitude_labels"),
    ))


def _repair_pre_v5_excerpt_offsets(
    db: Session, data: dict, remap: dict, inserted_excerpt_ids: set[int],
    *, format_version: int,
) -> int:
    """Convert an old archive's UTF-16 excerpt offsets to code points (#687).

    Format v5 is the first to write code-point offsets. Anything earlier carries the
    browser's UTF-16 basis unconverted, so an excerpt on a segment containing an
    astral character (emoji, CJK Ext-B, ZWJ sequence, flag, skin-tone modifier)
    points at the wrong text — the same defect the repair migration fixed in place,
    arriving through the other door.

    Scoped to segments whose text actually contains an astral character: every BMP
    character is one unit in BOTH bases, so for everything else the stored number is
    already correct and rewriting it would be a no-op at best. That is what keeps
    this safe to run over an entire archive.

    ⚠️ ``inserted_excerpt_ids`` is REQUIRED, and it is the whole correctness argument
    (#714). The conversion is only valid on rows whose offsets CAME OUT OF THIS FILE.
    Under ``import_mode="merge"`` the excerpt remap also points at rows that already
    existed locally — matched by uuid, which is the designed multi-coder flow, so
    those are exactly the shared quotes both copies carry. Those rows already hold
    code points (the repair migration converted them, or a post-fix build wrote
    them), so converting again shifts them one place per preceding astral character:
    silent, permanent, and on data this import never wrote. Reading `remap` here
    instead of the inserted set is what caused that, so the parameter has no default
    — a future caller has to answer the question rather than inherit a wrong answer.

    🔴 **``format_version`` IS KEYWORD-ONLY AND REQUIRED, AND THAT IS THE FIX FOR A LIVE
    DEFECT (confirmed by execution 2026-09-21).** It used to be read as
    ``data.get("format_version")`` — off the parsed ``project.json``, which has never
    carried that key; it lives in ``manifest.json``. So the guard below saw ``0`` on every
    import, never fired, and this repair ran against v5 and v6 archives whose offsets were
    ALREADY code points: an excerpt exported at offset 16 came back at 15, one place per
    preceding astral character, compounding on every re-import. Three unit tests passed
    throughout because each passed a hand-built ``data`` dict containing the key the real
    caller never supplies, and the wiring test deliberately spies on the CALL rather than
    asserting offsets. A parameter with no default is what makes the caller answer the
    question — the same reasoning as ``inserted_excerpt_ids`` above.

    Returns the number of excerpts rewritten (for the import report / tests).
    """
    if format_version >= 5:
        return 0

    excerpt_remap = remap.get("excerpts", {})
    # No `or not inserted_excerpt_ids` short-circuit here on purpose: the filter
    # below already yields nothing against an empty set, so the extra clause could
    # not be killed by mutation — and it actively HID a broken filter, because a
    # merge where every excerpt matches leaves the set empty and returns here before
    # the filter ever runs.
    if not excerpt_remap:
        return 0

    # Only char-range excerpts can be affected; time ranges are seconds (D29) and
    # whole-segment excerpts carry no offsets at all.
    char_range_old_ids = {
        it.get("_original_id")
        for it in data.get("excerpts", [])
        if it.get("start_offset") is not None
    }
    new_ids = [
        nid for old_id, nid in excerpt_remap.items()
        if old_id in char_range_old_ids and nid in inserted_excerpt_ids
    ]
    if not new_ids:
        return 0

    repaired = 0
    rows = (
        db.query(Excerpt, Segment.text)
        .join(Segment, Excerpt.segment_id == Segment.id)
        .filter(Excerpt.id.in_(new_ids), Excerpt.start_offset.isnot(None))
        .all()
    )
    for excerpt, text in rows:
        if not text or not has_astral(text):
            continue
        new_start = utf16_to_codepoint(text, excerpt.start_offset)
        new_end = utf16_to_codepoint(text, excerpt.end_offset)
        # ck_excerpt_offsets_valid_range needs end > start STRICTLY; a range that
        # collapses under conversion was already degenerate, so leave it be rather
        # than fail the whole import over one malformed row.
        if new_end <= new_start or (new_start == excerpt.start_offset and new_end == excerpt.end_offset):
            continue
        excerpt.start_offset = new_start
        excerpt.end_offset = new_end
        repaired += 1

    if repaired:
        db.flush()
    return repaired


def _extract_zip_member(
    zf: zipfile.ZipFile, member: str, target_path: Path, base_dir: Path
) -> None:
    """Stream one archive member to target_path in fixed-size chunks.

    #567: media files can be up to 4 GB (MAX_MEDIA_SIZE) against a <256 MB
    backend memory target, so NEVER buffer the whole member in RAM
    (``dst.write(src.read())`` would). ``shutil.copyfileobj`` reads in 1 MiB
    slices — matching the upload path's streaming (``_stream_upload_to_temp``).

    #688: the containment check lives HERE, not at the call sites, and ``base_dir``
    is REQUIRED for that reason. This function opens the member with ``zf.open()``
    and writes through a manually-joined path — which bypasses the member
    sanitisation CPython applies inside ``zf.extract`` — so it is the last place the
    destination can be judged, and the only place all three call sites pass through.
    The old top-of-import name scan is retained as a cheap pre-flight, but it is no
    longer what makes extraction safe: it matched patterns (``startswith("/")``,
    ``".." in name``) and a Windows drive-absolute member defeated both.
    """
    assert_member_within(base_dir, target_path, member)
    target_path.parent.mkdir(parents=True, exist_ok=True)
    with zf.open(member) as src, open(target_path, "wb") as dst:
        shutil.copyfileobj(src, dst, length=1024 * 1024)


#: #1225 — every file an import writes is STAGED here first: a hidden `.partial` folder
#: BESIDE the data folders (`documents/` and `media/` share a parent), never inside them —
#: a backup walks both, and a restore preserves every video under `media/`. Being
#: `.`-led and `.partial`-ended makes it `backup.is_staging_name`'s, so the startup sweep
#: removes one an interrupted import left (narrowed by this prefix).
IMPORT_STAGING_PREFIX = ".import-"

#: A damaged member, in the words the import refuses it with. `zipfile` raises
#: `BadZipFile` for a CRC mismatch at the end of a member and `zlib.error` / `EOFError`
#: for a damaged or cut-short deflate stream (the same three `backup.py` maps).
_DAMAGED_MEMBER_ERRORS = (zipfile.BadZipFile, zlib.error, EOFError)


def _damaged_archive_message(member: str) -> str:
    return (
        f"This project file is damaged: '{member}' does not read back as it was written "
        "(an interrupted download or copy, or a failing disk). Nothing was changed. "
        "Export or download the project again and import the new file."
    )


#: #1225 — Windows refuses to rename a folder while a file inside it is open (a recording
#: being streamed to the player, an antivirus scan), and such an open usually ends within
#: seconds. POSIX renames a folder whatever is open in it, so a refusal there is a real
#: one and is not retried.
_RENAME_RETRY_DELAYS: tuple[float, ...] = (0.1, 0.25, 0.5, 1.0, 2.0) if os.name == "nt" else ()


def _move(src: Path, dst: Path) -> None:
    """Rename ``src`` to ``dst``, which must not exist — the one way an import's files move.

    A data folder that is a mount point or a link to another disk cannot take a rename from
    beside it (``EXDEV``); that falls back to a copy and a removal, which is slower and lands
    the same tree. A refusal is retried on Windows (`_RENAME_RETRY_DELAYS`), then raised.
    """
    for delay in (*_RENAME_RETRY_DELAYS, None):
        try:
            os.replace(src, dst)
            return
        except PermissionError:
            if delay is None:
                raise
            time.sleep(delay)
        except OSError as e:
            if e.errno != errno.EXDEV:
                raise
            shutil.move(str(src), str(dst))
            return


class _StagedImportFiles:
    """The files one `.mmproject` import writes, held back until its transaction commits.

    🔴 **#1225: a rollback covers the database, not the disk.** The import extracted every
    member onto its FINAL path inside the transaction. SQLite reuses the newest rows' ids
    (#1206), so an overwrite of the newest project extracted onto the replaced project's
    own paths, and a merge always writes into the target's own folder: a damaged member or
    a full disk left the kept project's recording empty or cut short, under a project the
    rollback had restored.

    Three phases, and only the last touches a final path:

    1. **stage** (before the mode branch — before the safety copy and before the first
       database write): each member wanted is read IN FULL into ``<root>/<kind>/in/<the
       archive's owner key>/``. Reading a member to its end is what verifies its CRC, so a
       damaged file is refused here, having written nothing anywhere else; and the copy —
       gigabytes for a video project — runs outside SQLite's write lock (#1033).
    2. **assign** (after the inserts, still inside the transaction): an owner this import
       INSERTED moves ``in/<old key>`` → ``out/<new key>`` (a rename inside the staging
       folder). ``inserted_ids``, never ``remap`` (#714): a merge remaps a uuid-matched
       source onto the TARGET's row, whose fields it keeps — and so its bytes too.
    3. **place** — on the session's ``after_commit`` — renames the staged tree into
       ``documents/<pid>`` and ``media/<pid>``, after setting aside whatever is there (the
       replaced project's folder, or what a deleted project left under a reused id). Then,
       best-effort, it sets aside the replaced project's folder when the overwrite gave it a
       new id, and removes the staging folder. Every move goes through `_move` (a copy across
       disks, a retry on Windows). A rollback (``after_transaction_end`` without a commit)
       or an exception out of ``import_project`` DISCARDS the staging instead.

    ⚠️ **Bound to the SESSION, not to a caller's call**, so no caller can commit the rows
    and forget the files: the import endpoint, Duplicate and every direct-call test get the
    same behaviour. The listeners are class-level, so every commit in the app pays a dict
    pop — the price of not editing every caller of ``import_project`` (an out-param the two
    endpoints placed would leave each test that commits on its own silently unplaced).
    ``place`` never raises — the database has committed; a failure is logged and the
    staging is left for the startup sweep (the imported ``.mmproject`` and the safety copy
    still hold every byte; saying so on screen is 1.5.8's, decision D3). A process killed
    between the commit and the renames leaves the same state.
    """

    def __init__(self, docs_dir: Path, media_dir: Path | None):
        self._bases: dict[str, Path] = {"documents": Path(docs_dir)}
        if media_dir is not None:
            self._bases["media"] = Path(media_dir)
        self._roots: dict[Path, Path] = {}
        self.state = "staging"
        self._pid: int | None = None
        self._mode = "new"
        self._replaced_id: int | None = None

    # ── layout ──
    def _area(self, kind: str, *, create: bool = True) -> Path | None:
        if kind not in self._bases:
            return None  # `media_dir=None`: the caller places no media at all
        parent = self._bases[kind].parent
        root = self._roots.get(parent)
        if root is None:
            if not create:
                return None
            parent.mkdir(parents=True, exist_ok=True)
            root = Path(tempfile.mkdtemp(
                prefix=IMPORT_STAGING_PREFIX, suffix=STAGING_SUFFIX, dir=str(parent),
            ))
            self._roots[parent] = root
        return root / kind

    # ── phase 1 ──
    def stage(self, zf: zipfile.ZipFile, member: str, kind: str, key: str, relative: str) -> None:
        stage_in = self._area(kind) / "in"
        try:
            _extract_zip_member(zf, member, stage_in / key / relative, stage_in)
        except _DAMAGED_MEMBER_ERRORS as e:
            raise ValueError(_damaged_archive_message(member)) from e

    # ── phase 2 ──
    def assign(self, kind: str, old_key: str, new_key: str) -> None:
        area = self._area(kind, create=False)
        if area is None:
            return
        src = area / "in" / old_key
        if not src.is_dir():
            return
        dst = area / "out" / new_key
        dst.parent.mkdir(parents=True, exist_ok=True)
        os.replace(src, dst)

    def lands_at(self, kind: str, key: str) -> Path | None:
        """Where an assigned owner's files sit until the commit (None: nothing staged)."""
        area = self._area(kind, create=False)
        return None if area is None else area / "out" / key

    def ready(self, db: Session, pid: int, mode: str, replaced_id: int | None) -> None:
        """Hand the outcome to the session: `_place_staged_import_files` on its commit,
        `_discard_staged_import_files` when its root transaction ends without one."""
        self._pid, self._mode, self._replaced_id = pid, mode, replaced_id
        self.state = "ready"
        db.info.setdefault(_STAGED_IMPORT_FILES_KEY, []).append(self)

    # ── phase 3 ──
    def place(self) -> None:
        if self.state != "ready":
            return
        self.state = "placing"
        try:
            for kind, base in self._bases.items():
                area = self._area(kind, create=False)
                out = None if area is None else area / "out"
                final = base / str(self._pid)
                if self._mode == "merge":
                    # Only the owners this merge INSERTED were staged; the target's own
                    # folder and every matched source's files stay as they are.
                    if out is None or not out.is_dir():
                        continue
                    final.mkdir(parents=True, exist_ok=True)
                    for entry in sorted(out.iterdir()):
                        dest = final / entry.name
                        self._set_aside(kind, dest)
                        _move(entry, dest)
                    continue
                # new / copy_for_coding / overwrite: the project's folder IS the staged tree,
                # so whatever holds its path now (the replaced project, when the overwrite
                # reused its id; or what a deleted project left there) is set aside first.
                self._set_aside(kind, final)
                if out is not None and out.is_dir():
                    base.mkdir(parents=True, exist_ok=True)
                    _move(out, final)
            self.state = "placed"
        except Exception:
            self.state = "failed"
            logger.exception(
                "An import committed but its files could not be moved into place; "
                "they are left in %s", [str(r) for r in self._roots.values()],
            )
            return
        # The replaced project's own folders, when the overwrite gave it a NEW id: only
        # AFTER the import's files are in place, and only logged if refused, so a folder
        # another program holds open costs a leftover — never the imported files.
        if self._replaced_id is not None and self._replaced_id != self._pid:
            for kind, base in self._bases.items():
                try:
                    self._set_aside(kind, base / str(self._replaced_id))
                except OSError:
                    logger.warning(
                        "The replaced project's folder %s could not be removed",
                        base / str(self._replaced_id), exc_info=True,
                    )
        self._remove_roots()

    def _set_aside(self, kind: str, path: Path) -> None:
        if not (path.exists() or path.is_symlink()):
            return
        area = self._area(kind)
        area.mkdir(parents=True, exist_ok=True)  # a kind with nothing staged has no folder yet
        aside = area / f"replaced-{path.name}"
        n = 1
        while aside.exists():
            n += 1
            aside = area / f"replaced-{path.name}-{n}"
        _move(path, aside)

    def discard(self) -> None:
        if self.state in ("placed", "failed", "discarded"):
            return
        self.state = "discarded"
        self._remove_roots()

    def _remove_roots(self) -> None:
        for root in list(self._roots.values()):
            shutil.rmtree(root, ignore_errors=True)
        self._roots.clear()

    # ``with … as files:`` — an exception out of the import discards; a clean exit leaves
    # the outcome to the session (bound by ``ready``).
    def __enter__(self) -> "_StagedImportFiles":
        return self

    def __exit__(self, exc_type, exc, tb) -> bool:
        if exc_type is not None:
            self.discard()
        return False


#: `Session.info` key: the staged imports waiting on that session's transaction.
_STAGED_IMPORT_FILES_KEY = "mm_staged_import_files"


@event.listens_for(Session, "after_commit")
def _place_staged_import_files(session) -> None:
    """#1225: a committed import's files land now. Popped first, so the transaction-end
    listener below finds nothing and a later commit on the same session cannot replay it.
    Class-level on purpose: a per-session listener removed from inside its own dispatch
    raises ("deque mutated during iteration")."""
    for staged in session.info.pop(_STAGED_IMPORT_FILES_KEY, ()):
        staged.place()


@event.listens_for(Session, "after_transaction_end")
def _discard_staged_import_files(session, transaction) -> None:
    """The ROOT transaction ended and `after_commit` did not take the staged files: a
    rollback (or a close). A savepoint ending is not the import's outcome."""
    if transaction.parent is not None:
        return
    for staged in session.info.pop(_STAGED_IMPORT_FILES_KEY, ()):
        staged.discard()


def _read_entity_members_through(zf: zipfile.ZipFile, file_version: int) -> None:
    """#1241 (a), the import's half: a v7 archive's entity members are read LAZILY, during
    the database phase — after the safety copy — so a damaged one used to be met there,
    as a 500, with one more unrotated copy written. Read each to its end once (which is
    what verifies its CRC) before the mode branch. MEASURED (warm cache): a 315 MB member
    deflated to 52 MB reads through in 1.06 s. ``project.json`` is already read whole."""
    if file_version < JSONL_FORMAT_VERSION:
        return
    for key in JSONL_ENTITY_KEYS:
        member = _entity_entry_name(key)
        try:
            with zf.open(member) as src:
                while src.read(1024 * 1024):
                    pass
        except _DAMAGED_MEMBER_ERRORS as e:
            raise ValueError(_damaged_archive_message(member)) from e


def _original_text_file(zf: zipfile.ZipFile, document_id: int) -> bytes | None:
    """#2104: a text document's own file, as the archive holds it; None when it cannot say."""
    try:
        return read_entry_bounded(
            zf, f"documents/{document_id}/original.{TEXT_FORMAT}", limit=MAX_TEXT_ORIGINAL_BYTES)
    except (KeyError, ValueError, *_DAMAGED_MEMBER_ERRORS):
        return None


def _stage_archive_files(
    db: Session, zf: zipfile.ZipFile, data: dict, files: _StagedImportFiles,
    import_mode: str, target_project_id: int | None,
) -> None:
    """Phase 1 of `_StagedImportFiles`: read every document and media member this import
    will place into the staging folder, BEFORE the mode branch (#1225).

    Skipped, and so never read: a member whose owner the file does not carry (the old
    loops skipped it after the inserts, through ``remap``), and on a MERGE every member of
    a source matched by uuid — a merge keeps the target's fields for a matched source, so
    it keeps the target's bytes — and every canvas image (a merge blanks ``canvases``).
    The matched set is asked the way ``_add`` asks it (`_merge_uuid_match`, scoped to the
    target), read-only; ``assign`` then keys on what was actually inserted.
    """
    # ⚠️ Spelled `merging`, not as a bare `if` on the mode: `test_code_sets.py` anchors
    # on the module's FIRST such `if`, which must stay `import_project`'s blanking block.
    merging = import_mode == "merge"
    owners: dict[str, set[int]] = {}
    for table, model in (("documents", Document), ("conversations", Conversation),
                         ("observations", Observation)):
        ids = set()
        for item in data.get(table, []) or []:
            oid = item.get("_original_id")
            if oid is None:
                continue
            if merging:
                incoming = item.get("uuid")
                if incoming and _merge_uuid_match(db, model, incoming, target_project_id).first():
                    continue
            ids.add(oid)
        owners[table] = ids

    for member in zf.namelist():
        parts = member.split("/", 2)
        if len(parts) < 3 or not parts[2]:
            continue  # not a file under an owner folder
        if parts[0] == "documents":
            try:
                old_doc_id = int(parts[1])
            except ValueError:
                continue
            if old_doc_id in owners["documents"]:
                files.stage(zf, member, "documents", str(old_doc_id), parts[2])
        elif parts[0] == "media" and "media" in files._bases:
            if parts[1] == "canvas":
                if not merging:
                    files.stage(zf, member, "media", "canvas", parts[2])
                continue
            owner = media_storage.parse_media_owner_segment(parts[1])
            if owner is None:
                continue
            owner_kind, old_owner_id = owner
            table = "conversations" if owner_kind == media_storage.CONVERSATION else "observations"
            if old_owner_id in owners[table]:
                key = media_storage.media_owner_segment(owner_kind, old_owner_id)
                files.stage(zf, member, "media", key, parts[2])


def _file_entity_id(item: dict):
    """An entity's id in the FILE. `_serialize_row` writes ``_original_id`` and never
    ``id``; ``id`` is read only as a fallback for a hand-written file."""
    return item.get("_original_id", item.get("id"))


def _mark_quoted_answer_columns_stale(
    db: Session, column_ids: set[int], file_app_version: str | None,
) -> None:
    """#1368 D4 — a computed column of the shape `[col] == "text"` from an older file.

    Since `QUOTED_ANSWER_RULE_VERSION` the evaluator compares a quoted text with the
    cell's ANSWER; a file written by an earlier version carries the values ITS
    evaluator stored, copied verbatim (`[q1] == "Agree"`: FALSE on every row of a
    labelled column). So the column arrives marked out of date and Recompute replaces
    them — the same mark migration `b5d1f7a3c9e2` makes in a database. It over-marks
    by design (D4): a text column's values do not move.

    ⚠️ ``column_ids`` is what the import WROTE (#714) — the columns it inserted, and a
    matched column that received cells from the file — never ``remap``.
    ⚠️ The version is compared as NUMBERS (`backup._version_tuple`: "1.5.10" is later
    than "1.5.8", which a string comparison denies), and a missing or unreadable one
    reads as earlier, so the doubt marks.
    """
    if not column_ids:
        return
    if _version_tuple(file_app_version or "") >= _version_tuple(QUOTED_ANSWER_RULE_VERSION):
        return
    marked = [
        col_id
        for col_id, expression in (
            db.query(DatasetColumn.id, DatasetColumn.expression)
            .filter(
                DatasetColumn.id.in_(sorted(column_ids)),
                DatasetColumn.source == "computed",
                DatasetColumn.expression.isnot(None),
            )
        )
        if compares_a_quoted_answer(expression)
    ]
    if marked:
        db.query(DatasetColumn).filter(DatasetColumn.id.in_(marked)).update(
            {"stale": True}, synchronize_session="fetch",
        )


def _merge_moves_participant_table(
    db: Session, inserted_ids: dict[str, set[int]], *, codings_arrived: bool,
    codes_regrouped: bool, value_columns: set[int],
) -> bool:
    """#2165 — did this merge bring anything a person's score or code variable is worked out
    from? The doors' question (D408, `code-variables.md` §6), asked of what the merge WROTE
    (#714), so a merge that brought nothing puts no warning on a table it cannot have moved
    (#1149). Marks are `coding_marks.import_marks`' to answer, and an unarchived coder's codings
    are marked where they are unarchived.

    ``codes_regrouped``: a file code collapsed onto, or linked with, one of ours. A "fully coded"
    mark then no longer covers it, though not one coding came.
    """
    if codings_arrived or codes_regrouped or inserted_ids.get("participants"):
        return True
    if turns := inserted_ids.get("segments"):
        # Somebody's words. A clip is nobody's, and so is a document linked to nobody.
        if db.query(Segment.id).outerjoin(Document, Segment.document_id == Document.id).filter(
            in_id_set(Segment.id, turns),
            sa_or(Segment.conversation_id.isnot(None), Document.participant_id.isnot(None)),
        ).first() is not None:
            return True
    if value_columns and db.query(DatasetColumn.id).filter(
        in_id_set(DatasetColumn.id, value_columns),
        DatasetColumn.column_type.in_(tuple(TEXT_CODEABLE_TYPES)),
    ).first() is not None:
        return True
    # Their whole table, into a project that had none: worked out from their copy alone.
    return bool(inserted_ids.get("datasets")) and db.query(Dataset.id).filter(
        in_id_set(Dataset.id, inserted_ids["datasets"]), Dataset.managed_kind.isnot(None),
    ).first() is not None


def _preflight_import_refusals(
    db: Session, data: dict, coder_mapping: dict | None, *, import_mode: str,
    left_out_coder_ids: frozenset,
) -> None:
    """Every refusal an import can make from the FILE and the caller's coder decisions —
    raised BEFORE anything is written (#1150 a).

    🔴 **Before the safety copy, which is the point.** A merge or an overwrite writes a
    full `.mmproject` of the target first (`_safety_export_before_overwrite`) and
    nothing rotates those (#919). These five refusals ran AFTER it, so each refused
    attempt left one more copy behind for a file that changed nothing — while the merge
    branch promised *"no safety backup is written for a merge that's going to be
    refused"*. They read only ``data`` (after a merge's blanking) and the decisions, so
    nothing they need is written first. A new refusal that reads only the file belongs
    HERE.

    ⚠️ **Not in `/validate-import`, deliberately**: these need `project.json` parsed, and
    on a v≤6 file that is the whole-document parse `merge_preview.json` exists to avoid.
    All five are hand-edited, legacy or stale-screen states — and so is the sixth, a
    coding copy of a file whose coders carry no identity (#1469, an older build's file).
    🔴 **EXCEPT the file-value check below, for a file with a local copy (#1813 (a)):** there
    the additions preview parses `project.json` anyway, so validate asks
    `refuse_values_every_import_refuses` of that one parse — merge-blanked, never stricter
    than a merge — and a merge or overwrite of a refused file stops before its confirm flow.
    """
    # 🔴 #1722 / #1723: a value outside a closed column's list refuses the whole file,
    # naming it — an unreadable status made the project LIST answer 500 and the project
    # undeletable; a format string became a path outside the data folder. The same
    # check runs on every row `_entity_kwargs` builds, for a row this list misses.
    refuse_unknown_values_in_file(data)

    # 🔴 #1039 (d): a coder of the CONSENSUS kind is refused, and the whole file with
    # it. No export writes one — the consensus layer's rows are filtered out
    # (`CONSENSUS_ORIGIN`), so its owner never reaches `coders` — and
    # `normalize_coder_type` accepts the system kinds, so a hand-edited file could
    # otherwise mint one on an install that has none, which
    # `get_or_create_consensus_user` would then adopt as THE layer, or name-match the
    # real one and write the file's codings into it.
    # #2017 / #2037: a merge left out the people named only by what it does not bring in
    # (`merge_takes_coder`). The export names everyone who made a mark, so a mark of one of
    # them is a hand edit — and it would be dropped without a word.
    if left_out_coder_ids:
        for mark in data.get("coding_marks", []):
            if isinstance(mark, dict) and mark.get("user_id") in left_out_coder_ids:
                raise ValueError(_LEFT_OUT_PERSON_REFUSAL)

    # ⚠️ ONLY consensus: an `unattributed` coder is exported legitimately (every owner of
    # a non-consensus application travels), and mapping this one to a person instead
    # would make a forged layer a voter.
    for item in data.get("coders", []):
        if item.get("coder_type") == CODER_TYPE_CONSENSUS:
            raise ValueError(
                f"This file lists “{item.get('username') or 'a coder'}” as the "
                "consensus layer. No export includes that layer — the app rebuilds "
                "it from the coders' own codings — so the file has been edited by "
                "hand. Export the project again, or remove that coder from the file."
            )

    # #1352: one identity is one coder. No export writes two file coders with the same
    # `uuid` (it is the `users` row's unique key), so two are a hand edit — and the
    # second would land on the row the first just created or matched.
    seen_identities: dict[str, str] = {}
    for item in data.get("coders", []):
        ident = _file_coder_uuid(item)
        if ident is None:
            continue
        if ident in seen_identities:
            raise ValueError(
                f"This file lists “{seen_identities[ident]}” and “{item.get('username') or 'a coder'}” "
                "as the same coder, which no export does, so the file has been edited by "
                "hand. Export the project again."
            )
        seen_identities[ident] = item.get("username") or "a coder"

    # A decision to MATCH a file coder onto a local one (the merge's confirm screen):
    # the local coder must still exist, and #1034 — be of the same kind and, for a
    # model, the same configuration. The screen offers only eligible targets, so this
    # is the net for a script or a stale screen, and it names the way out.
    for item in data.get("coders", []):
        decision = (coder_mapping or {}).get(str(item["_original_id"]))
        if not (decision and decision.get("action") == "match" and decision.get("target_user_id")):
            continue
        target_coder = db.query(User).filter(User.id == decision["target_user_id"]).first()
        if target_coder is None:
            raise ValueError(
                f"Coder mapping points at a local coder (id {decision['target_user_id']}) "
                "that no longer exists. Re-validate the import before merging."
            )
        refusal = coder_match_refusal(item, target_coder)
        if refusal is not None:
            raise ValueError(_coder_mismatch_sentence(item, target_coder, refusal))

    # 🔴 #1469 — a coding copy of a file whose coders carry no identity (a build before
    # it wrote none) would mint one the original install has never seen, and the merge
    # back would count those coders' codings twice. Refused unless each such coder is
    # the caller's own "this one is me" answer — before the files are staged.
    if import_mode == "copy_for_coding":
        unrecognisable = _unrecognisable_copy_coders(data, coder_mapping)
        if unrecognisable:
            shown = ", ".join(f"“{n}”" for n in unrecognisable[:3])
            if len(unrecognisable) > 3:
                shown += f" and {len(unrecognisable) - 3} more"
            raise ValueError(
                "This file was exported by an older version of Mixed Measures, which did "
                f"not record who its coders are, so the coding of {shown} would come back "
                "to the original project as a second coder's when this copy is merged. Ask "
                "for a new export from an updated copy, or import it as an independent "
                "project."
            )

    # #289: 1:1 column-per-dataset on incoming equivalence group memberships. A valid
    # export never carries a violation, but a legacy or hand-edited file could. Fail
    # loudly rather than letting the partial unique index raise a confusing
    # IntegrityError mid-import. A merge keeps `dataset_columns`, so it reaches this.
    eg_dataset_seen: dict[tuple[int, int], int] = {}  # (eg_id, ds_id) -> the file's column id
    eg_violations: list[dict] = []
    for item in data.get("dataset_columns", []):
        eg_id = item.get("equivalence_group_id")
        ds_id = item.get("dataset_id")
        col_id = _file_entity_id(item)
        if eg_id is not None and ds_id is not None:
            key = (eg_id, ds_id)
            if key in eg_dataset_seen:
                eg_violations.append({
                    "equivalence_group_id": eg_id,
                    "dataset_id": ds_id,
                    "column_ids": [eg_dataset_seen[key], col_id],
                })
            else:
                eg_dataset_seen[key] = col_id
    if eg_violations:
        raise ValueError(
            "Cannot import project: equivalence groups must contain at most "
            "one column per dataset, but the incoming file has "
            f"{len(eg_violations)} violation(s): {eg_violations}. "
            "This usually means the project was exported from an older "
            "version of Mixed Measures before the 1:1 constraint was "
            "enforced. Repair the source project (unlink the conflicting "
            "columns, or consolidate them into a computed column) and "
            "re-export before importing."
        )

    # #290: a cross-dataset domain must have every member linked via an equivalence
    # group that bridges to another dataset in the same domain. Legacy projects from the
    # pre-migration-025 era or hand-edited files could carry a violation; fail loudly
    # rather than letting the runtime assertion in `resolve_dataset_domain` surprise the
    # researcher later with an opaque error. A merge blanks the domains, so it never
    # reaches this.
    # 🔴 **The columns are keyed by `_file_entity_id` (#1150 a).** This read `"id"`,
    # which no export writes, so every column landed under one `None` key, no member
    # resolved, and the pre-flight never fired on a real file — the violation imported
    # and met the runtime assertion instead.
    col_to_ds_eg: dict[int, tuple[int | None, int | None]] = {}
    for col in data.get("dataset_columns", []):
        col_to_ds_eg[_file_entity_id(col)] = (
            col.get("dataset_id"),
            col.get("equivalence_group_id"),
        )
    domain_to_col_ids: dict[int, list[int]] = {}
    for member in data.get("analysis_domain_members", []):
        if member.get("member_type", "column") != "column":
            continue
        did = member.get("domain_id")
        mid = member.get("member_id")
        if did is None or mid is None:
            continue
        domain_to_col_ids.setdefault(did, []).append(mid)
    domain_violations: list[dict] = []
    for did, col_ids in domain_to_col_ids.items():
        ds_set: set[int] = set()
        eg_to_ds: dict[int, set[int]] = {}
        member_info: list[tuple[int, int | None, int | None]] = []
        for cid in col_ids:
            meta = col_to_ds_eg.get(cid)
            if meta is None:
                continue
            ds, eg = meta
            if ds is not None:
                ds_set.add(ds)
                member_info.append((cid, ds, eg))
                if eg is not None:
                    eg_to_ds.setdefault(eg, set()).add(ds)
        if len(ds_set) < 2:
            continue  # single-dataset domain — constraint doesn't apply
        for cid, ds, eg in member_info:
            if eg is None or not (eg_to_ds.get(eg, set()) - {ds}):
                domain_violations.append({"domain_id": did, "column_id": cid, "dataset_id": ds})
    if domain_violations:
        raise ValueError(
            "Cannot import project: cross-dataset analysis domain members "
            "must be linked via equivalence groups, but the incoming file "
            f"has {len(domain_violations)} violation(s): {domain_violations}. "
            "This usually means the project was exported from an older "
            "version of Mixed Measures (before April 2026) when the "
            "constraint wasn't enforced. Repair the source project by "
            "pairing the unpaired columns via the mapping dialog, or "
            "remove them from the analysis domain."
        )


def import_project(
    db: Session,
    file_path: Path,
    docs_dir: Path,
    media_dir: Path | None = None,
    user_id: int | None = None,
    import_mode: str = "new",
    target_project_id: int | None = None,
    coder_mapping: dict | None = None,
    code_mapping: dict | None = None,
    report: dict | None = None,
    safety_report: dict | None = None,
    import_report: dict | None = None,
) -> tuple[int, str]:
    """Import an .mmproject ZIP.

    import_mode="new" (default): always create a NEW project with a fresh project_uuid
    (and fresh J3-2-0 entity uuids).
    import_mode="overwrite" (Track J · J3-1): replace `target_project_id` — an existing
    local project that shares the file's stable project_uuid — preserving that uuid so
    the project keeps its identity across the round-trip. Takes a safety export first,
    then deletes the target (freeing the unique uuid) before re-inserting.
    import_mode="copy_for_coding" (Track J · J3-2): import a co-coder's working copy that
    PRESERVES identity (project_uuid + entity uuids) so it can be merged back later.
    Creates a new project; refuses if that identity already exists locally (merge instead).
    import_mode="merge" (Track J · J3-2): merge a colleague's codings/annotations on SHARED
    sources INTO `target_project_id` (matched by project_uuid). Refuses divergent
    segmentation/codebook (raises MergeDivergenceError BEFORE any write).

    `coder_mapping` (any mode; sent by the merge's confirm step and, with at most one
    entry, by a coding copy's "which of these is you" — #1352 D2): {file_coder_original_id
    (str) -> {"action": "match"|"create", "target_user_id"?: int, "new_username"?: str,
    "unarchive"?: bool}}. Decides how each incoming coder maps to a local roster coder.
    A coder with no entry takes the no-answer rule — identity first, then the mode's name
    rule (see the coder loop, a2).
    `code_mapping` (merge only, J3-2b): {file_code_uuid(str) -> {"action": "collapse"|"link"|
    "new", "target_code_id"?: int, "combined_label"?: str}}. Reconciles each DIVERGENT code
    (uuid not local): collapse → remap its codings onto an existing local code (no new code);
    link → insert it + group it with a local code (one effective code); new → insert it
    standalone. Every divergent code MUST have a decision or the merge is refused.
    `report` (merge only): a dict the caller passes in; populated in-place with the merge
    counts (sources_matched / applications_added / duplicates_skipped / coders_created /
    coders_matched).
    `safety_report` (merge + overwrite): a second caller-passed dict, populated in-place
    with `{"filename": ...}` for the recovery snapshot taken before the in-place write.
    Deliberately SEPARATE from `report`, which is merge-only and whose keys are the merge
    counts — overwrite takes a snapshot too and has no merge report to carry it. Absent
    key = no snapshot was taken (import_mode "new" / "copy_for_coding").
    `import_report` (every mode): a THIRD caller-passed dict, populated in-place with
    `{"metrics_marked_stale": int, "tests_marked_stale": int}` — what §x.6 declared out of
    date because its per-record scores were not carried (#958 §6), and the saved tests §y
    marked because their results are another build's claim (#1039 a). Separate from
    `report` for the same reason
    `safety_report` is: `report` is merge-only and its keys are pinned, field for field,
    against `MergeReport` by `test_trackj_j3_roundtrip.py`, while this applies to the three
    modes that import metrics at all and to no merge.

    Returns (new_project_id, project_name).
    Wraps everything in the caller's transaction — caller commits or rolls back.
    """
    if import_mode not in IMPORT_MODES:
        # In the SERVICE, not the router: `import_project` has callers besides the
        # endpoint (Duplicate, the seed scripts), and a router check is not a check on
        # the operation (#589).
        raise ValueError(
            f"Unknown import mode {import_mode!r}. This file was not imported."
        )
    if report is not None:
        report.setdefault("sources_matched", 0)
        report.setdefault("applications_added", 0)
        report.setdefault("duplicates_skipped", 0)
        report.setdefault("coders_created", 0)
        report.setdefault("coders_matched", 0)
        report.setdefault("codes_collapsed", 0)
        report.setdefault("codes_linked", 0)
        report.setdefault("codes_created", 0)
        # #35 — matched applications whose copy carried a DIFFERENT rating.
        report.setdefault("magnitude_conflicts", 0)
        report.setdefault("ratings_out_of_range", 0)
    with zipfile.ZipFile(str(file_path), "r") as zf, \
            _StagedImportFiles(docs_dir, media_dir) as staged_files:
        # Cheap pre-flight (matches validate_project_file). Per-member containment
        # is enforced inside `_extract_zip_member`; the expansion cap is #696.
        # Both run HERE too rather than trusting /validate-import — same reasoning
        # as the format gate three lines down (see its helper docstring).
        for name in zf.namelist():
            if name.startswith("/") or ".." in name:
                raise ValueError(f"Invalid project file: suspicious path '{name}'")
        assert_expanded_size_within_limit(zf)
        refuse_unsupported_compression(zf)  # #1797, as in validate_project_file

        # Format gate — must run here too, not just in /validate-import (see helper docstring)
        manifest = _read_manifest_and_check_format(zf)
        # 🔴 **THE FILE'S VERSION IS READ FROM THE MANIFEST, WHICH IS THE ONLY PLACE IT IS
        # WRITTEN.** It is not a key of `project.json` and never has been —
        # `_repair_pre_v5_excerpt_offsets` read it off the parsed document for a month and
        # therefore saw `0` on EVERY import, so its `>= 5` guard could not fire and it
        # converted already-code-point offsets on every archive carrying astral text
        # (reproduced by execution: an excerpt exported at offset 16 imported at 15).
        file_version = int(manifest.get("format_version", 0) or 0)

        data = json.loads(read_entry_bounded(zf, "project.json", limit=MAX_PROJECT_JSON_ENTRY_BYTES))
        # v7: the five data-scaled entities are their own entries; v<=6 leaves the inline
        # lists in place. Every `data.get(<entity>)` below reads whichever it is.
        _attach_entity_rows(zf, data, file_version)

        if import_mode == "merge":
            # Track J · J3-2: a merge imports a colleague's CODINGS + annotations on
            # SHARED sources only. The frozen dataset/codebook structure the target
            # already owns, and the colleague's analysis + workspace artifacts, are NOT
            # merged — blank those sections so their import loops are no-ops (no per-loop
            # guards). DatasetValue + CodeApplication are handled specially below
            # (transitive-match / dedup); equivalence-group reconciliation is J3-2b.
            # #2017 / #2037: and the people it does not take, named only by those sections.
            left_out_coder_ids = blank_for_merge(data)
        else:
            left_out_coder_ids = frozenset()

        # #1150 (a): every refusal the file or the coder decisions can earn, BEFORE the
        # mode branch below writes the safety copy (merge, overwrite) or anything else.
        _preflight_import_refusals(
            db, data, coder_mapping, import_mode=import_mode,
            left_out_coder_ids=left_out_coder_ids,
        )

        # #1190 — what a withdrawal removed, by this install AND by whoever made the
        # file, under the FILE's identity. Consulted in EVERY mode: an old copy brings
        # a withdrawn person back as surely through "new" as through "merge".
        from . import tombstones as _tomb
        file_project_uuid = (data.get("project") or {}).get("project_uuid")
        removed = _tomb.union(
            _tomb.load(db, file_project_uuid), _tomb.from_file(data.get("tombstones")),
        )
        withdrawn_skipped = {"participants": 0, "dataset_rows": 0, "excerpts": 0,
                             "notes": 0, "speakers": 0, "memos": 0, "code_applications": 0}
        # The FILE ids (`_original_id`) of what a merge skipped, per kind — every child
        # loop below asks these, never "did my parent fail to remap?", which a
        # malformed file answers too. `dataset_values` holds only her answers' ids
        # (small), and is NOT `remap["dataset_values"]` (#994's partial map).
        skipped_file_ids: dict[str, set] = {
            k: set() for k in (*withdrawn_skipped, "dataset_values")
        }
        # #1470 (D69) — a withdrawal made in the COLLEAGUE'S copy names someone THIS
        # project still holds. Storing the record and merging on left her data here and
        # every later Duplicate refused; the remedy that works is to withdraw her here
        # first (measured both orders), so the merge says that and changes nothing —
        # before the staging and the safety copy below.
        if import_mode == "merge" and target_project_id is not None:
            held = _tomb.withdrawn_but_held(db, target_project_id, removed)
            if held:
                raise MergeDivergenceError(
                    _tomb.withdrawn_but_held_message(held),
                    {
                        "error": "merge_divergence",
                        "kind": _tomb.WITHDRAWAL_DIVERGENCE_KIND,
                        "withdrawn_here": held,
                    },
                )
        _refuse_withdrawn_in_file(data, removed, import_mode)
        # Only a merge SKIPS: its target already holds the redacted project, and a
        # matched row keeps the target's fields. Every other mode inserts the file's
        # own rows — her words, her speaker's name, canvas copies — so it refuses.
        carried = removed   # every mode stores them under the project it produces
        if import_mode != "merge":
            removed = _tomb.Tombstones()

        # #1225: every document and recording is read IN FULL into a staging folder now —
        # before the safety copy (a damaged member is refused having written nothing) and
        # before the first database write (the copy is outside SQLite's write lock). The
        # final paths are touched only when the session commits.
        _read_entity_members_through(zf, file_version)
        # #2104: an older copy's Windows text documents are repaired here, in the parsed file:
        # before `_assert_merge_compatible` compares its words with this project's.
        repair_project_file(data, lambda doc_id: _original_text_file(zf, doc_id))
        _stage_archive_files(db, zf, data, staged_files, import_mode, target_project_id)

        remap: dict[str, dict[int, int]] = {
            "projects": {}, "participants": {}, "speakers": {},
            "conversations": {}, "documents": {}, "observations": {},
            "segment_groups": {},
            "segments": {}, "code_categories": {}, "codes": {},
            "code_equivalence_groups": {}, "code_sets": {},
            "datasets": {}, "equivalence_groups": {}, "dataset_columns": {},
            "dataset_rows": {}, "dataset_values": {}, "recode_definitions": {},
            "excerpts": {}, "notes": {}, "memos": {}, "analysis_domains": {},
            "metric_definitions": {}, "material_collections": {},
            "materials": {}, "scratchpad_entries": {},
            "canvases": {}, "canvas_themes": {},
            "canvas_pending_items": {}, "coders": {},
        }

        # #714: which rows this import actually INSERTED, per remap key.
        #
        # `remap` alone cannot answer that. A MERGE remaps a matched entity onto a
        # row that ALREADY EXISTED in the target, so every value in `remap` is
        # either "we wrote this" or "this was already here" with nothing to tell
        # them apart — and a post-pass that rewrites the second kind is editing the
        # user's own data, which `_add`'s match branch deliberately never does.
        # Any post-pass that MUTATES imported rows must read this, not `remap`.
        inserted_ids: dict[str, set[int]] = {}

        def _add(model, item, overrides=None, remap_key=None):
            """Build entity from export dict, add to session, track in remap.

            Track J · J3-2 merge: when import_mode == "merge", first try to MATCH an
            existing local entity by its stable J3-2-0 uuid (it already lives in the
            target) and record the remap to it instead of inserting a duplicate —
            children re-point at the matched row transparently through `remap`. Matched
            entities keep the TARGET's field values (a frozen merge never overwrites the
            shared sources with the colleague's copy — nor, since #1225, their files:
            `_stage_archive_files` never reads a matched source's members).
            """
            if import_mode == "merge" and remap_key:
                incoming_uuid = item.get("uuid")
                if incoming_uuid and "uuid" in sa_inspect(model).columns.keys():
                    # #449(c): scope the match to the target project (defense-in-depth) so a
                    # file entity can never match a row in an UNRELATED local project.
                    existing = _merge_uuid_match(db, model, incoming_uuid, pid).first()
                    if existing is not None:
                        remap[remap_key][item["_original_id"]] = existing.id
                        if report is not None and remap_key in (
                            "conversations", "documents", "observations",
                        ):
                            report["sources_matched"] += 1
                        return existing
            obj = _build_entity(model, item, overrides, fresh_uuid=(import_mode == "new"))
            db.add(obj)
            db.flush()
            if remap_key:
                remap[remap_key][item["_original_id"]] = obj.id
                inserted_ids.setdefault(remap_key, set()).add(obj.id)
            return obj

        # ── a. Project ──────────────────────────────────────────────
        pdata = data["project"]
        incoming_uuid = pdata.get("project_uuid")

        if import_mode == "merge":
            # Track J · J3-2: merge a colleague's copy INTO an existing project. Match the
            # target by project_uuid (never create one); the entity loop below matches
            # shared sources by their J3-2-0 uuid and only inserts new codings/annotations.
            # Safety-export the target first (pre-merge backup, §10.1; reuses the J3-1 helper).
            if target_project_id is None or not incoming_uuid:
                raise ValueError(
                    "Merge requires a target project and a file that carries a project_uuid."
                )
            target = db.query(Project).filter(Project.id == target_project_id).first()
            if target is None:
                raise ValueError("Target project for merge not found.")
            if target.project_uuid != incoming_uuid:
                raise ValueError(
                    "Target project identity does not match the file. Re-validate the "
                    "import before merging."
                )
            # J3-2c gate (+ J3-2b reconcile): refuse a divergent merge BEFORE any writes
            # (no safety backup is written for a merge that's going to be refused) —
            # EXCEPT divergent codes the caller reconciled via code_mapping.
            _assert_merge_compatible(
                db, data, code_mapping=code_mapping, target_project_id=target.id,
                blanked_segment_uuids=removed.uuids.get(_tomb.SEGMENT_BLANKED, set()),
            )
            _safety_export_before_overwrite(
                db, target, docs_dir, media_dir,
                prefix="pre-merge", safety_report=safety_report,
            )
            new_project = target
            pid = target.id
            project_name = target.name
            remap["projects"][pdata["_original_id"]] = pid
        elif import_mode == "overwrite":
            # Track J · J3-1 round-trip: replace an existing local project that shares
            # this file's stable identity, PRESERVING its project_uuid. Validate the
            # target matches the incoming uuid (never overwrite a different project),
            # safety-export it (recovery net), then delete it so the preserved uuid is
            # free before re-insert (`delete_project_tree` flushes, so the cascade +
            # unique-index release apply within this txn — autoflush is OFF, see
            # database.py). It is the project delete's own path (#1035): `db.delete`
            # loaded every child as an ORM object, 86.7 s of a BES overwrite.
            if target_project_id is None or not incoming_uuid:
                raise ValueError(
                    "Overwrite import requires a target project and a file that carries "
                    "a project_uuid."
                )
            target = db.query(Project).filter(Project.id == target_project_id).first()
            if target is None:
                raise ValueError("Target project for overwrite not found.")
            # Ownership is gated by the caller (the endpoint mirrors list_projects'
            # multiuser-aware visibility). The identity check below is the service's
            # own safety: never overwrite a project whose uuid doesn't match the file.
            if target.project_uuid != incoming_uuid:
                raise ValueError(
                    "Target project identity does not match the file. Re-validate the "
                    "import before overwriting."
                )
            _safety_export_before_overwrite(
                db, target, docs_dir, media_dir,
                prefix="pre-overwrite", safety_report=safety_report,
            )
            delete_project_tree(db, target)
            project_name = pdata["name"]
            project_uuid_override = incoming_uuid
        elif import_mode == "copy_for_coding":
            # Track J · J3-2: import a co-coder's WORKING COPY that PRESERVES identity
            # (project_uuid + the J3-2-0 entity uuids, via fresh_uuid=False below) so it
            # can be merged back later. Creates a new project; refuse if this identity
            # already exists locally — you should MERGE the file into it, not import a
            # second copy.
            if not incoming_uuid or _predates_uuid_spine(data):
                raise ValueError(
                    "This file was exported by a version of Mixed Measures that predates "
                    "merging, so a copy coded from it could not be merged back. Import it as "
                    "an independent project, or ask for a new export from an updated copy."
                )
            # (#1469's refusal of coders with no identity runs in the pre-flight.)
            clash = db.query(Project).filter(Project.project_uuid == incoming_uuid).first()
            if clash is not None:
                raise ValueError(
                    "You already have this project here — merge the file into it instead "
                    "of importing another coding copy."
                )
            project_name = pdata["name"]
            existing = db.query(Project).filter(Project.name == project_name).first()
            if existing:
                # #1321 — "(imported)", as a new import says: this is the dialog's DEFAULT
                # *Import* now (D1), for a colleague's copy and for your own project moved
                # to another computer alike, so "(coding copy)" named one use of it. Only
                # a same-name project here adds it (one that shares the IDENTITY was
                # refused above).
                project_name = f"{project_name} (imported)"
            project_uuid_override = incoming_uuid
        else:
            # import_mode == "new": always a NEW project with a FRESH stable identity —
            # never copy the source's project_uuid (it would collide on the unique
            # index when re-importing into the same instance).
            project_name = pdata["name"]
            existing = db.query(Project).filter(Project.name == project_name).first()
            if existing:
                project_name = f"{project_name} (imported)"
            project_uuid_override = str(uuid.uuid4())

        if import_mode != "merge":
            # merge matched the target above; every other mode creates the project here.
            project_overrides = {"name": project_name, "project_uuid": project_uuid_override}
            if user_id is not None:
                project_overrides["user_id"] = user_id
            new_project = _add(Project, pdata, project_overrides, "projects")
            pid = new_project.id
            if import_mode == "overwrite" and pid != target_project_id:
                # #1230: an overwrite REPLACES this project (its identity is kept), so its
                # history follows it to the new id. Left on the old one, the entries would
                # reach whichever project is next given that id. Rolls back with the import.
                move_project_audit(db, target_project_id, pid)

        # ── a2. Coders (Track J · J1/J3-2): map each incoming coder to a local roster
        #     coder so the code_applications user_id remap below preserves attribution.
        #     A caller can send an explicit `coder_mapping`: "match" onto a chosen local
        #     coder, or "create" a new one (suffix-on-collision) — the merge's confirm
        #     step answers every coder, a coding copy's import dialog at most one ("which
        #     of these is you", #1352 D2). A coder with no decision takes the NO-ANSWER
        #     rule: WHO first (`coder_by_identity`), then the name — never in a coding
        #     copy, and in a merge only when the file carries no identity (D5); `new` and
        #     `overwrite` keep the name rule (D6).
        #
        # 🔴 #1071 — every name in the FILE is reserved before any coder is suffixed.
        # A coder whose name is refused (#1034) is created under a suffix, and the
        # suffix could equal ANOTHER file coder's name — which the silent name-match
        # then looked up and found: the row this import had just created. Two runs of
        # a model became one coder, or the insert died on the per-coder unique index.
        # `_file_coder_names` is shared with the merge preview, so the name the
        # confirm screen shows is the name the import writes.
        file_coder_names = _file_coder_names(db, data.get("coders", []))

        def _create_coder(item: dict, overrides: dict) -> User:
            """Insert a file coder as a NEW local coder, keeping its identity (#1352).

            🔴 Not through `_add`: `User` carries a `uuid` column now, and `_add` would
            uuid-MATCH it on a merge (an explicit *create* turned silently into a match)
            and FRESH-STAMP it on a new import (a person re-minted on every copy). The
            identity is kept unless a local coder already holds it — an explicit
            "these are different people" over an identity match (a cloned database) —
            and then the new coder gets one of its own.

            ⚠️ A file with NO identity (an older build's) passes `uuid=None`, and the
            column default mints one: SQLAlchemy fills an explicit None from a Python
            default (measured, 2.0.49). A separate mint for that arm survived its mutant
            — redundant, so it is gone (#941); the outcome is pinned by
            `test_an_older_builds_file_imported_as_new_mints_an_identity`. A coding copy
            never reaches this for such a coder (#1469: refused, or answered as a match)."""
            file_uuid = _file_coder_uuid(item)
            held = (
                file_uuid is not None
                and db.query(User.id).filter(User.uuid == file_uuid).first() is not None
            )
            obj = _build_entity(
                User, _portable_coder_item(item),
                {**overrides, "uuid": str(uuid.uuid4()) if held else file_uuid},
            )
            db.add(obj)
            db.flush()
            remap["coders"][item["_original_id"]] = obj.id
            inserted_ids.setdefault("coders", set()).add(obj.id)
            return obj

        # 🔴 #1352 — a local coder whose identity is IN THE FILE is that file coder, so
        # never a DIFFERENT file coder's by name. A colleague's copy holds the lead
        # (recognised by identity) and the colleague, who is often also "Researcher", so
        # in `new` / `overwrite` (D6's name rule) both landed on the lead — two people one
        # coder, and where both had coded one passage with one code the per-coder unique
        # index refused the import (a 500). Whatever the caller decided for the coder
        # whose identity it is (D7's explicit create included): the namesake is still
        # someone else. Computed before the loop — the file's order is not the order
        # that matters.
        claimed_coder_ids: set[int] = {
            same.id for same in (coder_by_identity(db, c) for c in data.get("coders", []))
            if same is not None
        }

        # #1039 (d)'s consensus-coder refusal and #1034's decision refusals run in
        # `_preflight_import_refusals`, before anything is written (#1150 a).
        for item in data.get("coders", []):
            oid = item["_original_id"]
            name = item.get("username")
            reserved = file_coder_names - {name}
            decision = (coder_mapping or {}).get(str(oid)) if coder_mapping else None

            if decision and decision.get("action") == "match" and decision.get("target_user_id"):
                # The pre-flight checked it exists and is of this coder's kind and
                # configuration (#1034, #1150 a).
                target_coder = db.query(User).filter(User.id == decision["target_user_id"]).one()
                remap["coders"][oid] = target_coder.id
                if decision.get("unarchive") and target_coder.archived:
                    target_coder.archived = False  # DEC-F: bring a colleague back into voting
                    # …which moves the participant scores of EVERY project they
                    # coded in, as archiving them did (Batch 6: all three unarchive
                    # doors — this, the endpoint and the coding import — mark now).
                    mark_participant_scores_stale(db)
                    # 🔴 #1074 — and the consensus of every OTHER project they
                    # coded in: the post-pass below rebuilds only THIS project's
                    # layer, so this one is left out of the marking (a marker here
                    # would make the fresh rebuild read as stale until the sweep).
                    from .consensus_staleness import mark_consensus_stale_for_coder
                    mark_consensus_stale_for_coder(db, target_coder.id, except_project_id=pid)
                if report is not None:
                    report["coders_matched"] += 1
            elif decision and decision.get("action") == "create":
                base = (decision.get("new_username") or name or "Coder").strip() or "Coder"
                _create_coder(
                    item,
                    {
                        "username": unique_username(db, base, reserved),
                        "password_hash": None,
                        "is_admin": False,
                        "coder_type": normalize_coder_type(item.get("coder_type")),
                    },
                )
                if report is not None:
                    report["coders_created"] += 1
            else:
                # 🔴 #1352 — WHO before WHAT NAME. A coder who came from this install, or
                # who an earlier import created here, IS that coder: the lead's coder
                # comes back from a coding copy, and a repeat merge finds the coder the
                # first one created (#1246) — whatever name the copy gave them.
                same = coder_by_identity(db, item)
                if same is not None:
                    remap["coders"][oid] = same.id
                    if report is not None:
                        report["coders_matched"] += 1
                    continue
                existing_coder = (
                    db.query(User).filter(User.username == name).first() if name else None
                )
                # 🔴 #1034: the silent name-match lands only on a coder of the SAME kind
                # — and, for a machine, the same configuration. A coder with no decision
                # reaches it in every mode. Below, a coding copy drops the match, and a
                # merge drops it between two KNOWN identities (D5); `new`/`overwrite`
                # keep it (D6).
                name_taken = existing_coder is not None
                if existing_coder is not None and coder_match_refusal(item, existing_coder):
                    existing_coder = None
                # 🔴 #1352 — another file coder already IS this local coder (above).
                if existing_coder is not None and existing_coder.id in claimed_coder_ids:
                    existing_coder = None
                # 🔴 #1352 — a CODING COPY lands nobody by name: its coders are, by the
                # mode's meaning, other people than the one importing it, and every
                # install's first coder is "Researcher". A system bucket ("Unattributed")
                # is not a person and keeps its rule.
                if (
                    existing_coder is not None
                    and import_mode in _NEVER_LAND_BY_NAME_MODES
                    and normalize_coder_type(item.get("coder_type")) not in SYSTEM_CODER_TYPES
                ):
                    existing_coder = None
                # 🔴 #1352 (D3) — a merge with no decision for this coder: two KNOWN and
                # DIFFERENT identities are two coders. Only a file with no identity (an
                # older build's) is still name-matched, as before.
                if (
                    existing_coder is not None
                    and import_mode == "merge"
                    and _file_coder_uuid(item) is not None
                    and existing_coder.uuid is not None
                    and existing_coder.uuid != _file_coder_uuid(item)
                ):
                    existing_coder = None
                if existing_coder:
                    remap["coders"][oid] = existing_coder.id
                    if report is not None:
                        report["coders_matched"] += 1
                else:
                    # 🔴 `coder_type` is NORMALIZED, never copied (#989). `_build_entity`
                    # copies any column the import does not override, so before this
                    # the archive's raw string landed in the column — and a hand-edited
                    # file could mint a kind that sits in NO tuple: off the roster,
                    # unselectable, in no layer, yet still holding codings and still
                    # occupying the per-coder unique index. Fail-closed onto `human`.
                    # ⚠️ A legitimate MACHINE coder (`ai`) survives this and SHOULD —
                    # it is how a colleague's model-coded work arrives — it simply
                    # lands in the machine layer rather than voting.
                    # 🔴 `_portable_coder_item`: only the fields that describe the
                    # coder (#1027) — a file's `last_active_at` would otherwise make
                    # this colleague the install's default coder.
                    # ⚠️ #1034: when the name IS taken — by a coder of the other kind or
                    # another configuration — the new coder is suffixed, or the insert
                    # would collide on `users.username`'s unique index. Before #1034 this
                    # branch was reached only when the name was free.
                    overrides = {
                        "password_hash": None,
                        "is_admin": False,
                        "coder_type": normalize_coder_type(item.get("coder_type")),
                    }
                    if name_taken:
                        overrides["username"] = unique_username(db, name, reserved)
                    _create_coder(item, overrides)
                    if report is not None:
                        report["coders_created"] += 1

        # ── b–e. Simple FK-to-project entities ─────────────────────
        for item in data.get("participants", []):
            # By the uuid the withdrawal removed, or by her identifier — unless the
            # researcher reinstated THIS participant under it (D12).
            if removed.withdrawn_participant(item.get("uuid"), item.get("identifier")):
                skipped_file_ids["participants"].add(item["_original_id"])
                withdrawn_skipped["participants"] += 1
                continue
            if import_mode == "merge" and item.get("uuid"):
                # #1190 — a person deleted here and created again (by hand, a link, a
                # conversation import) holds the identifier under a NEW uuid. The
                # identifier is unique per project and is what linking matches people
                # on, so it is the same person: match, never insert (it was a 500).
                if _merge_uuid_match(db, Participant, item["uuid"], pid).first() is None:
                    same = db.query(Participant).filter(
                        Participant.project_id == pid,
                        Participant.identifier == item.get("identifier"),
                    ).first()
                    if same is not None:
                        remap["participants"][item["_original_id"]] = same.id
                        continue
            _add(Participant, item, {"project_id": pid}, "participants")

        for item in data.get("speakers", []):
            if removed.has(_tomb.SPEAKER, item.get("uuid")):
                skipped_file_ids["speakers"].add(item["_original_id"])
                withdrawn_skipped["speakers"] += 1
                continue
            _add(Speaker, item, {
                "project_id": pid,
                "participant_id": _remap_id(remap, "participants", item.get("participant_id")),
            }, "speakers")

        for item in data.get("conversations", []):
            _add(Conversation, item, {"project_id": pid}, "conversations")

        for item in data.get("documents", []):
            # Row 46 — `participant_id` is a REAL FK on a portable model, so it
            # is remapped here like `Speaker`'s above, never in a post-pass.
            # Leaving it unmapped would write the SOURCE instance's raw id into
            # this database (`_build_entity` copies any column the import does
            # not explicitly remap) — a cross-project attach, not a NULL.
            # Participants are imported at (b) above, so the remap exists by now.
            _add(Document, item, {
                "project_id": pid,
                "participant_id": _remap_id(remap, "participants", item.get("participant_id")),
                # #2185: a file from before holds the name the original came with.
                "source_filename": kept_names.file_name_of(
                    item.get("name"), item.get("source_format")),
            }, "documents")

        # ── e2. Observations (the third Segment parent) ────────────
        # MUST precede segments (g), notes (r) and memos (s) — they all remap
        # through remap["observations"]. A merge matches them by uuid like any
        # other source, so a colleague's clips land on the shared Observation.
        for item in data.get("observations", []):
            _add(Observation, item, {"project_id": pid}, "observations")

        # ── f. SegmentGroups ───────────────────────────────────────
        for item in data.get("segment_groups", []):
            _add(SegmentGroup, item, {
                "conversation_id": _remap_id(remap, "conversations", item.get("conversation_id")),
            }, "segment_groups")

        # ── g. Segments (two-pass for self-refs) ───────────────────
        # #449(b): a merge matches existing local segments by uuid. Capture which file
        # segments ALREADY exist locally (snapshot BEFORE the insert loop) so the self-ref
        # pass below never rewrites a matched segment — the target owns the frozen structure
        # and already carries the correct merged_into_id/split_into_id.
        pre_existing_seg_uuids: set = set()
        if import_mode == "merge":
            _file_seg_uuids = {s["uuid"] for s in data.get("segments", []) if s.get("uuid")}
            if _file_seg_uuids:
                pre_existing_seg_uuids = {
                    u for (u,) in db.query(Segment.uuid)
                    .filter(Segment.uuid.in_(_file_seg_uuids)).all()
                }

        segment_self_refs = []
        for item in data.get("segments", []):
            # EVERY parent FK must be remapped here. `_build_entity` copies any column
            # NOT in this overrides dict verbatim from the file, so a missing parent
            # is not a null — it is the SOURCE instance's raw id written into this
            # database. With PRAGMA foreign_keys=ON that either attaches the segment
            # to an unrelated project's row (silent cross-project corruption) or dies
            # on an opaque IntegrityError. It can never be a harmless NULL, because
            # ck_segment_exactly_one_parent forbids all-three-NULL.
            _add(Segment, item, {
                "conversation_id": _remap_id(remap, "conversations", item.get("conversation_id")),
                "document_id": _remap_id(remap, "documents", item.get("document_id")),
                "observation_id": _remap_id(remap, "observations", item.get("observation_id")),
                "speaker_id": _remap_id(remap, "speakers", item.get("speaker_id")),
                "group_id": _remap_id(remap, "segment_groups", item.get("group_id")),
                "merged_into_id": None,
                "split_into_id": None,
            }, "segments")
            if item.get("merged_into_id") or item.get("split_into_id"):
                segment_self_refs.append(item)

        for item in segment_self_refs:
            # #449(b): never touch a segment that matched an existing local row — it already
            # carries correct self-refs; rewriting it could un-soft-delete a target segment.
            if import_mode == "merge" and item.get("uuid") in pre_existing_seg_uuids:
                continue
            new_id = remap["segments"][item["_original_id"]]
            updates = {}
            # #449(b): only set a self-ref when its target actually remapped. A malformed or
            # hand-edited file whose merged_into_id/split_into_id points at a non-exported
            # segment would otherwise NULL the ref (un-soft-deleting the segment) — skip it.
            # (Hardens every import mode, not just merge.)
            if item.get("merged_into_id"):
                tgt = remap["segments"].get(item["merged_into_id"])
                if tgt is not None:
                    updates["merged_into_id"] = tgt
                else:
                    logger.warning(
                        "Segment %s merged_into_id target not in import; leaving unset",
                        item["_original_id"],
                    )
            if item.get("split_into_id"):
                tgt = remap["segments"].get(item["split_into_id"])
                if tgt is not None:
                    updates["split_into_id"] = tgt
                else:
                    logger.warning(
                        "Segment %s split_into_id target not in import; leaving unset",
                        item["_original_id"],
                    )
            if updates:
                db.query(Segment).filter(Segment.id == new_id).update(updates)
        if segment_self_refs:
            db.flush()

        # ── h. CodeCategories (topological order) ──────────────────
        _import_categories_topological(
            db, data.get("code_categories", []), pid, remap,
            import_mode=import_mode,
        )

        # ── h.5. CodeEquivalenceGroups (BEFORE codes — codes carry the
        # code_equivalence_group_id FK; opposite order from dataset EGs, which
        # import after their columns). canonical_code_id is a PLAIN int (not a
        # FK), so _build_entity would copy the stale source id — null it here and
        # remap it in a post-pass once remap["codes"] is populated (ADJ-4/C1).
        for item in data.get("code_equivalence_groups", []):
            _add(CodeEquivalenceGroup, item, {
                "project_id": pid,
                "canonical_code_id": None,
            }, "code_equivalence_groups")

        # ── h.6. CodeSets (BEFORE codes — codes carry the code_set_id FK,
        # the same ordering and the same reason as the equivalence groups above).
        # Row 48. Unlike those, a set has no plain-int back-reference to remap in
        # a post-pass: membership lives entirely on `Code.code_set_id`.
        for item in data.get("code_sets", []):
            _add(CodeSet, item, {"project_id": pid}, "code_sets")

        # ── i. Codes ───────────────────────────────────────────────
        # Track J · J3-2b: in a merge, a code either MATCHES locally by uuid (handled by
        # _add, keeps the target's copy) or is DIVERGENT and carries a reconcile decision
        # (the gate guaranteed every divergent code is decided). Apply the decision here:
        #   collapse → seed remap["codes"] onto the chosen local code, skip the insert
        #              (its codings re-point + dedup downstream — no new code, no merge_codes);
        #   link/new → insert with a FRESH numeric_id (a verbatim copy collides on
        #              ix_codes_project_numeric, untested in frozen merge), link → queue a
        #              CodeEquivalenceGroup so both resolve to one effective code.
        merge_link_requests: list[tuple[int, int, str | None]] = []  # (new_id, target_id, label)
        collapsed_onto: set[int] = set()  # local codes a file code became (#1629's marks)
        local_code_uuids_for_merge: set = set()
        merge_next_numeric = [0]
        if import_mode == "merge":
            _file_uuids = {c["uuid"] for c in data.get("codes", []) if c.get("uuid")}
            if _file_uuids:
                local_code_uuids_for_merge = {
                    u for (u,) in db.query(Code.uuid).filter(Code.uuid.in_(_file_uuids)).all()
                }
            # NOT `(max or -1)` — a legitimate max of 0 (a project with one code) is falsy
            # and would wrap back to 0, colliding on ix_codes_project_numeric.
            _max_numeric = db.query(func.max(Code.numeric_id)).filter(Code.project_id == pid).scalar()
            merge_next_numeric[0] = (_max_numeric + 1) if _max_numeric is not None else 0

        for item in data.get("codes", []):
            if import_mode == "merge":
                _uuid = item.get("uuid")
                decision = (code_mapping or {}).get(_uuid) if _uuid else None
                is_divergent = bool(_uuid) and _uuid not in local_code_uuids_for_merge
                if is_divergent and decision:
                    action = decision.get("action")
                    if action == "collapse":
                        remap["codes"][item["_original_id"]] = decision["target_code_id"]
                        collapsed_onto.add(decision["target_code_id"])
                        if report is not None:
                            report["codes_collapsed"] += 1
                        continue
                    # link / new: insert with a fresh numeric_id (not the file's).
                    obj = _add(Code, item, {
                        "project_id": pid,
                        "numeric_id": merge_next_numeric[0],
                        "category_id": _remap_id(remap, "code_categories", item.get("category_id")),
                        "code_equivalence_group_id": None,
                        "code_set_id": None,
                    }, "codes")
                    merge_next_numeric[0] += 1
                    if action == "link":
                        merge_link_requests.append(
                            (obj.id, decision["target_code_id"], decision.get("combined_label"))
                        )
                        if report is not None:
                            report["codes_linked"] += 1
                    elif report is not None:
                        report["codes_created"] += 1
                    continue
            _add(Code, item, {
                "project_id": pid,
                "category_id": _remap_id(remap, "code_categories", item.get("category_id")),
                "code_equivalence_group_id": _remap_id(
                    remap, "code_equivalence_groups", item.get("code_equivalence_group_id")
                ),
                # Row 48 — an un-remapped FK writes the SOURCE instance's raw id
                # into this database, which under `PRAGMA foreign_keys=ON` is a
                # cross-project attach or an opaque IntegrityError, never a
                # harmless NULL. A MERGE blanks `code_sets` entirely (a merge
                # imports codings, not codebook structure), so `_remap_id`
                # answers None there, which is the intended result.
                "code_set_id": _remap_id(remap, "code_sets", item.get("code_set_id")),
            }, "codes")

        # #2176: a code merged into another here takes an older copy's codings there too. Before
        # anything below reads `remap["codes"]`.
        merged_here = MergedHere()
        if import_mode == "merge":
            merged_here = follow_codes_merged_here(db, pid, data.get("codes", []), remap["codes"])

        # ── j–k. Datasets & EquivalenceGroups ─────────────────────
        #
        # 🔴 **A MANAGED dataset matches on WHAT IT IS, never on its uuid (#921).**
        # Two collaborators who each pressed *Add participant table* hold two tables
        # that MEAN the same thing and carry different uuids. A merge does not blank
        # `datasets` (dataset-value codings need them), so the incoming one used to be
        # INSERTED — straight into `uq_datasets_project_managed_kind`, whose
        # `IntegrityError` is neither `MergeDivergenceError` nor `ValueError` and so
        # reached the researcher as a bare 500 naming nothing.
        #
        # `managed_kind` is the identity here BECAUSE the table is DERIVED: its rows
        # come from `Participant` and its own columns are rebuilt by the refresh, so
        # there is nothing in it a merge should be preserving from the file. That also
        # makes this general — the predicate is "has a non-null `managed_kind`", not
        # "is the participants table", so a future per-project-unique dataset inherits
        # the fix rather than the bug.
        #
        # ⚠️ **The match is only half of it.** Matching the dataset moves the collision
        # DOWN a level rather than removing it: measured, the next failure is
        # `ix_dataset_columns_dataset_sequence_unique` and the one after that is
        # `uq_dataset_rows_dataset_participant`. Both are handled below, keyed on
        # `matched_managed_dataset_ids` — do not treat any of the three as separable.
        matched_managed_dataset_ids: set[int] = set()
        for item in data.get("datasets", []):
            managed_kind = item.get("managed_kind")
            if import_mode == "merge" and managed_kind:
                local = (
                    db.query(Dataset)
                    .filter(
                        Dataset.project_id == pid,
                        Dataset.managed_kind == managed_kind,
                    )
                    .first()
                )
                if local is not None:
                    # Matched entities keep the TARGET's field values, exactly as
                    # `_add`'s uuid branch does.
                    remap["datasets"][item["_original_id"]] = local.id
                    matched_managed_dataset_ids.add(local.id)
                    continue
            _add(Dataset, item, {
                "project_id": pid,
                # #1617 / #1623, D223 — the record of whose ratings a participant
                # table's snapshot holds is NOT imported. Its ids are install-global
                # (the JSON-id class), and remapping cannot serve it: the coder it
                # exists for — one whose ratings are all gone — has no codings, and the
                # file's coder roster is the key set of its codings, so exactly that
                # coder would not travel. With no record, the live rule answers until
                # the first refresh here.
                "managed_rater_ids": None,
                # Row 62 — its twin, for whose codings and marks the code columns hold.
                "managed_coder_ids": None,
                # …and what those columns were asked for: it names questions, which are
                # imported below, so it is put back there (l-ter).
                "managed_settings": None,
            }, "datasets")

        for item in data.get("equivalence_groups", []):
            _add(EquivalenceGroup, item, {"project_id": pid}, "equivalence_groups")

        # ── l. DatasetColumns ──────────────────────────────────────
        # The #289 1:1 pre-flight runs in `_preflight_import_refusals` (#1150 a).

        # #921, part 2 of 3 — the columns of a MATCHED managed dataset.
        #
        # 🔴 **The tool's own columns are SKIPPED, and their cells with them.** A
        # `source="managed"` column is derived: `sync_score_columns` rebuilds the set
        # from THIS project's scaled codes, and `sync_rows` rewrites the identifier
        # cells. Importing the colleague's copies would leave the target holding TWO
        # columns per rated code, both read-only through the #926 gates, with the
        # reconcile keeping only the later one (`existing[(kind, code_id)]` is
        # last-wins) and the earlier stranded permanently. Their `managed_spec` also
        # names a code of the SOURCE project until #922 lands, so the duplicate would
        # be wrong as well as redundant.
        #
        # ⚠️ **Scoped to a MATCHED managed dataset, deliberately.** When the target has
        # no such table the dataset is INSERTED and its managed columns must come with
        # it — `sync_rows` does NOT recreate the identifier column, only
        # `create_participant_dataset` does, so skipping there would land a table
        # nothing can ever label.
        #
        # ⚠️ Nothing hangs off the dropped cells: a `CodeApplication`, `Note` or
        # `Excerpt` on a dataset value needs a codeable column, and the two managed
        # kinds are `identifier` (a member of no eligibility set) and the numeric
        # scores. If a managed column ever becomes text-codeable, this skip needs a
        # remap onto the target's equivalent rather than a drop.
        skipped_column_ids: set[int] = set()
        next_sequence_order: dict[int, int] = {}
        # A column `_add` will MATCH by uuid keeps the target's values and must not
        # consume a sequence number. (Missing one costs only an unused number —
        # `sequence_order` is unique, never contiguous — so this errs safely.)
        _matched_managed_column_uuids: set[str] = set()
        if import_mode == "merge" and matched_managed_dataset_ids:
            _matched_managed_column_uuids = {
                u
                for (u,) in db.query(DatasetColumn.uuid).filter(
                    DatasetColumn.dataset_id.in_(matched_managed_dataset_ids)
                )
                if u
            }

        def _appended_sequence_order(dataset_id: int) -> int:
            """The next free `sequence_order` in a table this import did not build.

            ⚠️ **`0` is a legitimate maximum** — the participant table's identifier
            column is `sequence_order=0` — so the reduction is an explicit `is None`
            test. `(max or -1) + 1` wraps back to 0 and collides on the unique index,
            which is exactly the falsy-zero bug J3-2b hit on `Code.numeric_id`.
            """
            if dataset_id not in next_sequence_order:
                current = (
                    db.query(func.max(DatasetColumn.sequence_order))
                    .filter(DatasetColumn.dataset_id == dataset_id)
                    .scalar()
                )
                next_sequence_order[dataset_id] = 0 if current is None else current + 1
            value = next_sequence_order[dataset_id]
            next_sequence_order[dataset_id] = value + 1
            return value

        # The legacy spellings live in `import_vocabulary.LEGACY_ALIASES`, which the
        # pre-flight's check of closed values also reads (#1722) — one list, so a value
        # translated here is never one the check refused.
        _LEGACY_COLUMN_TYPE = LEGACY_ALIASES[(DatasetColumn, "column_type")]
        for item in data.get("dataset_columns", []):
            ct = item.get("column_type")
            if ct in _LEGACY_COLUMN_TYPE:
                item["column_type"] = _LEGACY_COLUMN_TYPE[ct]
            _column_dataset_id = _remap_id(remap, "datasets", item.get("dataset_id"))
            _sequence_overrides: dict = {}
            if _column_dataset_id in matched_managed_dataset_ids:
                if item.get("source") == MANAGED_COLUMN_SOURCE:
                    skipped_column_ids.add(item["_original_id"])
                    continue
                # The researcher's OWN column, arriving in a table this import did not
                # build. Its `sequence_order` is meaningful only in the file's copy, and
                # the index is unique per dataset — so it is appended, not honoured.
                if item.get("uuid") not in _matched_managed_column_uuids:
                    _sequence_overrides["sequence_order"] = _appended_sequence_order(
                        _column_dataset_id
                    )
                    if item.get("display_order") is not None:
                        _sequence_overrides["display_order"] = (
                            _sequence_overrides["sequence_order"]
                        )
            # #922 — the score column's `managed_spec.code_id` is an id inside a
            # JSON blob, so the relational FK pass cannot reach it.
            #
            # 🔴 **Done HERE rather than in a post-pass, and the placement is what
            # gives it the #714 scoping for free.** Codes are imported at section i
            # and columns at section l, so `remap["codes"]` is already populated;
            # and `_add` applies overrides only to entities it CONSTRUCTS — a
            # merge-matched column returns before `_build_entity` — so an override
            # can never rewrite a row that already existed locally. A post-pass
            # would be a second walk over the same list and a second chance to
            # write through `remap` instead of `inserted_ids`.
            _managed_spec, _keep_column = _remap_managed_spec(
                item.get("managed_spec"), remap, source=item.get("source"),
            )
            if not _keep_column:
                # Its code did not come with the file. Skipping takes its cells
                # with it (the `dataset_values` loops read `skipped_column_ids`),
                # and the next refresh rebuilds the column from THIS project's
                # scaled codes. See `_remap_managed_spec` for why importing it with
                # the key dropped would be worse than not importing it.
                skipped_column_ids.add(item["_original_id"])
                continue
            _add(DatasetColumn, item, {
                **_sequence_overrides,
                "managed_spec": _managed_spec,
                "dataset_id": _column_dataset_id,
                "equivalence_group_id": _remap_id(remap, "equivalence_groups", item.get("equivalence_group_id")),
                "depends_on_column_ids": _remap_json_id_array(
                    item.get("depends_on_column_ids"), remap, "dataset_columns"
                ),
                # 🔴 SELF-REFERENCING FK (Decision B) — nulled here, resolved in the
                # post-pass below. It cannot be remapped in this loop: it points at
                # another row of the table currently being inserted, which may not
                # exist yet. Leaving it OUT of the overrides is not neutral either —
                # `_build_entity` copies any column the import does not explicitly
                # remap, so the SOURCE instance's raw id would be written into this
                # database, which is the exact hazard `backend-invariants.md` §6
                # names for un-remapped parent FKs.
                "derived_from_column_id": None,
            }, "dataset_columns")

        # ── l-bis. Derived-column provenance (Decision B) ──────────
        # The self-reference resolved once every column of this import exists.
        #
        # 🔴 Scoped to `inserted_ids`, NEVER `remap` (#714). On a MERGE, `remap`
        # maps a uuid-matched file column onto a row that ALREADY EXISTED locally,
        # and a merge deliberately keeps the target's field values — so writing
        # through `remap` would overwrite the target's own correct provenance with
        # the colleague's. This is the trap `_repair_pre_v5_excerpt_offsets`
        # documents, and it is silent.
        #
        # ⚠️ An all-matched merge leaves the inserted set EMPTY. Do not add an
        # early return on it: that is what let a mutant survive during #714's fix.
        _inserted_cols = inserted_ids.get("dataset_columns", set())
        for item in data.get("dataset_columns", []):
            src = item.get("derived_from_column_id")
            if src is None:
                continue
            new_id = remap["dataset_columns"].get(item["_original_id"])
            if new_id is None or new_id not in _inserted_cols:
                continue
            resolved = _remap_id(remap, "dataset_columns", src)
            if resolved is not None:
                db.query(DatasetColumn).filter(DatasetColumn.id == new_id).update(
                    {"derived_from_column_id": resolved}, synchronize_session=False,
                )
        # ⚠️ NO `CURRENT_FORMAT_VERSION` bump, and this is a decision rather than
        # an omission. The gate REFUSES a file whose version exceeds the reader's,
        # so bumping would stop a colleague on v1.3.2 importing this build's
        # projects at all. `derived_from_column_id` and `derived_via` are purely
        # descriptive — an older build drops both and keeps the column, its cells,
        # its value labels and its missing declaration intact. That is the opposite
        # of v4's case (`missing_values`), which was bumped because losing it
        # changed every statistic on the column, silently.

        # ── l-ter. What the code columns were asked for (row 62) ───
        # Two id lists inside a JSON blob, resolvable only now. Scoped to `inserted_ids`
        # like l-bis: a table this project already had keeps its own choices.
        for item in data.get("datasets", []):
            new_id = remap["datasets"].get(item["_original_id"])
            if item.get("managed_settings") and new_id in inserted_ids.get("datasets", set()):
                db.query(Dataset).filter(Dataset.id == new_id).update(
                    {"managed_settings": remap_settings(item["managed_settings"], remap)},
                    synchronize_session=False,
                )

        # ── m. DatasetRows ─────────────────────────────────────────
        #
        # 🔴 **BATCHED (#847).** `_add` flushes once PER ENTITY, because it needs `obj.id`
        # back to populate `remap` before children can re-point at it. On the measured GSS
        # corpus that is 75,699 + 3,633,552 round trips — **linear at 0.376–0.433 s per
        # 1,000 values across a 15x range, so ~26 minutes**, against a client that gives up
        # at five. This is #796b's defect on the path #796b never touched.
        #
        # Rows keep the ORM and batch only the FLUSH: there are tens of thousands of them,
        # and `DatasetRow` carries Python-side `uuid` and `created_at` defaults that a Core
        # insert would have to re-spell here, where they would silently diverge the day the
        # model changes. That is #796b's own measured call, and it applies unchanged.
        _ROW_FLUSH_BATCH = 2_000
        pending_rows: list[tuple[int, DatasetRow]] = []

        def _drain_rows() -> None:
            """One flush per batch; ids are assigned to the whole pending set at once."""
            if not pending_rows:
                return
            db.flush()
            for original_id, obj in pending_rows:
                remap["dataset_rows"][original_id] = obj.id
                inserted_ids.setdefault("dataset_rows", set()).add(obj.id)
            pending_rows.clear()

        # ⚠️ A merge matches each row by its Track J uuid, and `DatasetRow` has no
        # `project_id`, so `_merge_uuid_match` falls back to the GLOBAL unique index. Doing
        # that per item is another 75,699 queries; the incoming uuids are known up front, so
        # they are resolved in CHUNKS. The chunk size also keeps the `.in_()` far below
        # SQLite's 250,000 bind-parameter ceiling — the #842 trap, one door over.
        _UUID_LOOKUP_CHUNK = 5_000
        row_items = data.get("dataset_rows", [])
        matched_row_ids: dict[str, int] = {}
        if import_mode == "merge" and row_items:
            incoming = [it["uuid"] for it in row_items if it.get("uuid")]
            for i in range(0, len(incoming), _UUID_LOOKUP_CHUNK):
                chunk = incoming[i:i + _UUID_LOOKUP_CHUNK]
                matched_row_ids.update(
                    db.execute(
                        sa_select(DatasetRow.uuid, DatasetRow.id)
                        .where(DatasetRow.uuid.in_(chunk))
                    ).all()
                )

        # #921, part 3 of 3 — the rows of a MATCHED managed dataset match on their
        # PARTICIPANT, which is the identity the table is derived from.
        #
        # The merge already matches `Participant` by uuid, so both copies' rows resolve
        # to the same local person — and `uq_dataset_rows_dataset_participant` then
        # refuses the second one. Matching here is also what keeps the colleague's
        # cells reachable: `DatasetValue` has no uuid and transitive-matches on
        # `(row_id, column_id)`, so a row that matches lets their hand-made column's
        # values land on the right person instead of on a duplicate row.
        managed_row_by_participant: dict[tuple[int, int], int] = {}
        if import_mode == "merge" and matched_managed_dataset_ids:
            managed_row_by_participant = {
                (d, p): i
                for i, d, p in db.execute(
                    sa_select(DatasetRow.id, DatasetRow.dataset_id, DatasetRow.participant_id)
                    .where(
                        DatasetRow.dataset_id.in_(matched_managed_dataset_ids),
                        DatasetRow.participant_id.isnot(None),
                    )
                ).all()
            }

        # #1190 D13 — the people each MATCHED (pre-existing) dataset already holds a
        # record for. A record deleted here comes back from an older copy (plain deletes
        # have no tombstone, D15) still linked to its person; if that person is linked to
        # ANOTHER record of the dataset now, `uq_dataset_rows_dataset_participant` made
        # the merge a bare 500. Bounded by the target's rows in those datasets, which
        # `managed_row_by_participant` above already reads for the managed kind.
        occupied_links: set[tuple[int, int]] = set()
        if import_mode == "merge" and row_items:
            _matched_datasets = set(remap["datasets"].values()) - inserted_ids.get(
                "datasets", set())
            if _matched_datasets:
                occupied_links = {
                    (d, p) for d, p in db.execute(
                        sa_select(DatasetRow.dataset_id, DatasetRow.participant_id)
                        .where(
                            DatasetRow.dataset_id.in_(_matched_datasets),
                            DatasetRow.participant_id.isnot(None),
                        )
                    )
                }
        records_reinserted_unlinked = 0

        for item in row_items:
            incoming_uuid = item.get("uuid")
            if removed.has(_tomb.DATASET_ROW, incoming_uuid) or (
                item.get("participant_id") in skipped_file_ids["participants"]
            ):
                # #1190 — her record, by its own identity or by whose it is (a row the
                # colleague made for her after the copy has a new uuid).
                skipped_file_ids["dataset_rows"].add(item["_original_id"])
                withdrawn_skipped["dataset_rows"] += 1
                continue
            new_dataset_id = _remap_id(remap, "datasets", item.get("dataset_id"))
            new_participant_id = _remap_id(remap, "participants", item.get("participant_id"))
            if import_mode == "merge" and incoming_uuid in matched_row_ids:
                # Matched entities keep the TARGET's field values — a merge never
                # overwrites shared sources with the colleague's copy (`_add`'s rule).
                remap["dataset_rows"][item["_original_id"]] = matched_row_ids[incoming_uuid]
                continue
            if new_dataset_id in matched_managed_dataset_ids and new_participant_id is not None:
                existing_row_id = managed_row_by_participant.get(
                    (new_dataset_id, new_participant_id)
                )
                if existing_row_id is not None:
                    remap["dataset_rows"][item["_original_id"]] = existing_row_id
                    continue
                # A participant this merge INSERTED has no row here yet, so the file's
                # row is inserted for them. It cannot collide: the file's own index
                # allows one row per participant, so at most one reaches this branch.
            if import_mode == "merge" and new_participant_id is not None:
                if (new_dataset_id, new_participant_id) in occupied_links:
                    # D13 — re-inserted UNLINKED, and said: which of the two records is
                    # the person's is the researcher's call, never this merge's.
                    new_participant_id = None
                    records_reinserted_unlinked += 1
                else:
                    occupied_links.add((new_dataset_id, new_participant_id))
            obj = _build_entity(DatasetRow, item, {
                "dataset_id": new_dataset_id,
                "participant_id": new_participant_id,
            }, fresh_uuid=(import_mode == "new"))
            db.add(obj)
            pending_rows.append((item["_original_id"], obj))
            if len(pending_rows) >= _ROW_FLUSH_BATCH:
                _drain_rows()
        _drain_rows()

        # ── n. DatasetValues ───────────────────────────────────────
        #
        # 🔴 **CORE `executemany`, then ONE read-back to rebuild the remap (#847).**
        # `DatasetValue` has no Python-side defaults and no uuid, so nothing needs ORM
        # instances — and at 3.6 million rows the instances are the memory, exactly as the
        # export measurement showed. The remap `_add` flushed per entity to obtain is
        # rebuilt afterwards from `(row_id, column_id)`, which is UNIQUE
        # (`uq_dataset_values_row_column`) — the same transitive match the MERGE path below
        # already used, applied to the whole set at once.
        #
        # 🔴 **The read-back JOINS BACK to `dataset_id`; it must never be
        # `.in_(row_ids)`.** That is #842's own 250,000 bind-parameter ceiling, and this is
        # precisely the shape that would reintroduce it — a project-wide id list handed to
        # `.in_()`. `new_dataset_ids` is bounded by the project's dataset COUNT.
        _VALUE_INSERT_BATCH = 10_000
        value_items = data.get("dataset_values", [])
        new_dataset_ids = list(remap["datasets"].values())

        # A merge re-points at values that already exist in the target rather than
        # inserting duplicates, so it has to know which (row, column) cells exist.
        #
        # 🔴 **#1015 — it records WHICH cells exist, not their ids: one int bitmask per row,
        # a bit per column.** The old `(row, column) -> id` dict was ~412 MB of a no-op
        # merge's 1.1 GB peak on a 2.95M-value target (measured), and almost none of its ids
        # were ever read: an id is needed only for a value something REFERENCES (a coding,
        # quote or note on the cell), and those are resolved by the read-back below, which
        # already looks ids up by (row, column) — a matched cell's key finds the TARGET's
        # value there, because nothing was inserted at it. ~6 MB instead.
        existing_cells: dict[int, int] = {}      # row_id -> bitmask over column bits
        column_bit: dict[int, int] = {}          # column_id -> bit position
        if import_mode == "merge" and new_dataset_ids:
            conn = db.connection()
            column_bit = {
                cid: bit for bit, (cid,) in enumerate(conn.execute(
                    sa_select(DatasetColumn.id)
                    .where(DatasetColumn.dataset_id.in_(new_dataset_ids))
                    .order_by(DatasetColumn.id)
                ))
            }
            # Through the connection, and streamed: the Session's ORM result layer and an
            # `.all()` list both cost more than the query at this size.
            result = conn.execute(
                sa_select(DatasetValue.row_id, DatasetValue.column_id)
                .join(DatasetRow, DatasetValue.row_id == DatasetRow.id)
                .where(DatasetRow.dataset_id.in_(new_dataset_ids))
            )
            while batch := result.fetchmany(_VALUE_INSERT_BATCH):
                for r, c in batch:
                    existing_cells[r] = existing_cells.get(r, 0) | (1 << column_bit[c])

        # #994 — the remap is built for the ids something ASKS for, and nothing else.
        # Collected BEFORE the insert loop so the loop can record a key as it goes;
        # see `_referenced_dataset_value_ids` for why a new consumer must be declared.
        referenced_value_ids = _referenced_dataset_value_ids(data)
        # The rows and columns those values live in — two small SETS, never a
        # per-value dict. See the resolution block below for the measurement that
        # refuted the dict.
        wanted_rows: set[int] = set()
        wanted_cols: set[int] = set()

        # #1629 — which answers to MARKED questions each copy holds, noted as the cells go by.
        marked_answers = coding_mark_rules.marked_answers(
            db, pid, data.get("coding_marks", []), remap)

        pending_values: list[dict] = []
        n_inserted_values = 0
        # #1069 — the columns this import wrote a value into. A column id, never a
        # value id (`inserted_ids["dataset_values"]` stays unpopulated, below).
        inserted_value_columns: set[int] = set()

        def _drain_values() -> None:
            if pending_values:
                db.execute(sa_insert(DatasetValue), pending_values)
                pending_values.clear()

        for item in value_items:
            if item.get("row_id") in skipped_file_ids["dataset_rows"]:
                # #1190 — a withdrawn person's answer. Its id is kept so the codings,
                # quotes and notes on it are skipped BY NAME below.
                skipped_file_ids["dataset_values"].add(item["_original_id"])
                continue
            if item.get("column_id") in skipped_column_ids:
                # #921 — the column was not imported (a matched managed dataset owns
                # its own), so its cells have nowhere to land. Dropping them is the
                # POINT rather than a loss: `sync_rows` rewrites the identifier cells
                # and the score refresh recomputes the rest from this project's data.
                # Without this the value would insert with a NULL `column_id`.
                continue
            row_id = _remap_id(remap, "dataset_rows", item.get("row_id"))
            column_id = _remap_id(remap, "dataset_columns", item.get("column_id"))
            if import_mode == "merge" and row_id is not None and column_id is not None:
                bit = column_bit.get(column_id)
                held = bit is not None and bool((existing_cells.get(row_id, 0) >> bit) & 1)
                marked_answers.see(column_id, row_id, item.get("value_text"), inserted=not held)
                if held:
                    # The target already holds this cell: keep it (a merge never
                    # overwrites shared data) and, only if something references the
                    # value, have the read-back resolve its id (#994's rule, which this
                    # branch did not follow until #1015 — 2.95M remap entries on a no-op
                    # merge, of which none were read).
                    if item["_original_id"] in referenced_value_ids:
                        wanted_rows.add(row_id)
                        wanted_cols.add(column_id)
                    continue
            payload = _entity_kwargs(DatasetValue, item, {
                "row_id": row_id,
                "column_id": column_id,
            }, fresh_uuid=(import_mode == "new"))
            pending_values.append(payload)
            n_inserted_values += 1
            if column_id is not None:
                inserted_value_columns.add(column_id)
            # Narrow the read-back to the rows and columns something will look up.
            # Both halves must be real: a value whose row or column did not remap
            # contributes nothing, exactly as the old whole-map lookup returned
            # `None` for it.
            if (
                item["_original_id"] in referenced_value_ids
                and row_id is not None
                and column_id is not None
            ):
                wanted_rows.add(row_id)
                wanted_cols.add(column_id)
            if len(pending_values) >= _VALUE_INSERT_BATCH:
                _drain_values()
        _drain_values()

        # Resolve the remap for the values something will ASK for, and no others (#994).
        # ⚠️ Must run AFTER the final drain.
        #
        # 🔴 **WHAT THIS REPLACED.** Until #994 the block read EVERY value of every
        # imported dataset into a `(row_id, column_id) -> id` map, unconditionally. On a
        # survey with no coded cells not one entry of it was ever read.
        #
        # **MEASURED on the two real corpora, one case per process, v7 archives:**
        #
        # | | values | referenced | peak before | peak after | wall before | after |
        # |---|---|---|---|---|---|---|
        # | GSS | 3,633,552 | **0** | 1,235.9 MB | **100.9 MB (−92%)** | 149.6 s | **109.6 s** |
        # | BES | 965,917 | **843,408 (87%)** | 1,789.5 MB | **1,846.4 MB (+3.2%)** | 570.8 s | **564.0 s** |
        #
        # 🔴 **THE TWO CORPORA ARE THE TWO EXTREMES — 0% referenced and 87% — AND THE
        # FIRST DESIGN WAS REFUTED BY THE SECOND.** A per-value
        # `{original_id: (row, col)}` dict alongside the referenced SET is THREE
        # structures where the old code held one, and on BES that measured **1,937.7 MB,
        # 8.3% WORSE than doing nothing at all.** So the dict is gone: the loop above
        # collects only the rows and columns (two small sets — BES's coded dataset has
        # ~23k rows and a handful of columns), and the pass below re-reads `value_items`
        # for the referenced ids alone. One structure again, bounded by what is
        # REFERENCED rather than by what EXISTS.
        #
        # ⚠️ **The +3.2% on BES is the honest residual and is stated rather than hidden:**
        # the referenced set is ~843k ints the old code never held, and the collector's
        # pass over `code_applications` is time it never spent. That is the price of the
        # GSS row. **Do not "optimise" it away by skipping the collection when the set
        # looks large — the size is not knowable until it is built**, and a second code
        # path in this function is a worse trade than 57 MB.
        #
        # ⚠️ **The read-back still JOINS BACK to `dataset_id` rather than binding row ids,
        # and additionally narrows with `in_id_set`** — #842's 250,000-bind ceiling is the
        # hazard a "just filter by the ids we want" rewrite walks straight into, and
        # `in_id_set` is this codebase's answer (one bound parameter, any number of ids).
        # The pair is deliberate: the join bounds the scan to this import's datasets, the
        # two id sets narrow it to the rows and columns actually referenced.
        if wanted_rows:
            db.flush()
            key_to_id = {
                (r, c): i for i, r, c in db.execute(
                    sa_select(DatasetValue.id, DatasetValue.row_id, DatasetValue.column_id)
                    .join(DatasetRow, DatasetValue.row_id == DatasetRow.id)
                    .where(
                        DatasetRow.dataset_id.in_(new_dataset_ids),
                        in_id_set(DatasetValue.row_id, wanted_rows),
                        in_id_set(DatasetValue.column_id, wanted_cols),
                    )
                ).all()
            }
            value_remap = remap["dataset_values"]
            for item in value_items:
                original_id = item["_original_id"]
                if original_id not in referenced_value_ids:
                    continue  # #994 — nothing downstream asks about this value
                # A merge-matched value is NOT skipped here (#1015): it is resolved by the
                # same (row, column) key, which finds the TARGET's value, because nothing
                # was inserted at a cell the target already held.
                if item.get("column_id") in skipped_column_ids:
                    continue  # #921 — never inserted; keep the two passes in step
                key = (
                    _remap_id(remap, "dataset_rows", item.get("row_id")),
                    _remap_id(remap, "dataset_columns", item.get("column_id")),
                )
                new_id = key_to_id.get(key)
                if new_id is not None:
                    value_remap[original_id] = new_id
            del key_to_id
        elif n_inserted_values:
            # Nothing downstream asks about these values, but the inserts must still be
            # visible to `materialise_manual_cells` below and to every later section.
            db.flush()

        # #897 — a row this import created needs a cell for every hand-editable
        # column, and THIS PATH IS INVISIBLE to the AST scan that guards the
        # other three: rows are built by REFLECTION here, so there is no
        # `DatasetRow(` to find. The same blindness `participant_dataset`'s
        # docstring records for `Participant(`.
        #
        # 🔴 **The reachable case is a MERGE.** A plain import carries its own
        # `dataset_values`, so it is fed. A merge into a project whose dataset
        # already holds a manual variable the incoming file knows nothing about
        # inserts rows with no cell for it — and that cell can then never be
        # created, because `PATCH …/values/{value_id}` is addressed by one that
        # exists.
        #
        # Run for every mode rather than gated on `merge`: it is idempotent, it
        # is one statement per dataset, and the merge path above has already
        # loaded every value in these datasets, so it cannot be the expensive
        # part of this function.
        for _ds_id in new_dataset_ids:
            materialise_manual_cells(db, _ds_id)

        # ⚠️ **`inserted_ids["dataset_values"]` is deliberately NOT populated, and this is a
        # DECISION rather than an omission (#714's class).** Nothing reads it, and at 3.6 M
        # values the set costs ~200 MB for information no post-pass wants. 🔴 **If you add a
        # post-pass that MUTATES imported dataset values, populate it in the loop above
        # FIRST:** a post-pass reading `inserted_ids.get("dataset_values", set())` gets an
        # empty set and silently does nothing, which is exactly how `renumber_imported_notes`
        # renumbered nothing on every import while all three of its guards passed.
        #
        # ⚠️ **`remap["dataset_values"]` is now PARTIAL for the same reason (#994) and the
        # failure is different: a post-pass looking up a value nothing else referenced gets
        # `None` rather than an empty collection.** Declare the new reader in
        # `_VALUE_REF_FK_ENTITIES` / `_VALUE_REF_JSON_FIELDS`; the guard names it for you.

        # ── o. RecodeDefinitions (topological) ─────────────────────
        _import_recodes_topological(
            db, data.get("recode_definitions", []), remap, import_mode=import_mode
        )

        # 🔴 #1069 — the file's stored numbers were computed by the build that WROTE
        # it, under that build's missing rule, and are copied verbatim above; a v1.5.4
        # file carries a number on a cell this build calls missing. Re-aligned here —
        # after the recode definitions, because a reverse primary's reflection is part
        # of what re-aligning means — over the columns that RECEIVED a value, never
        # `remap` (#714): on a merge a matched column is the target's, and only the
        # cells written into it can be out of step (startup re-aligned the rest).
        if inserted_value_columns:
            db.flush()
            realign_undeclared_numbers(db, column_ids=inserted_value_columns)

        # 🔴 #1799 — a file 1.7.0 wrote can carry missing-value rules on the
        # participant table's score columns (its bulk door did not ask the gate,
        # #1745), and `_build_entity` copies `missing_values` verbatim. The columns
        # this import INSERTED (#714) are cleared as startup clears an install's;
        # a merge skips an incoming managed column, so it inserts none. Every
        # metric the import inserted is marked out of date below (§x.6).
        db.flush()
        clear_tool_column_rules(db, column_ids=inserted_ids.get("dataset_columns", set()))

        # 🔴 #1368 D4 — a computed column of the shape `[col] == "text"` that an OLDER
        # version computed holds that version's values; it arrives marked out of date.
        # The columns this import WROTE (#714): those it inserted, and a matched one
        # that received cells from the file. The version is the MANIFEST's — the only
        # place a file states it (the format version above does not move for this).
        db.flush()
        _mark_quoted_answer_columns_stale(
            db,
            set(inserted_ids.get("dataset_columns", set())) | inserted_value_columns,
            manifest.get("app_version"),
        )

        # ── p. Excerpts ────────────────────────────────────────────
        # #1190 — a quote she withdrew, a NEW quote of a turn the withdrawal blanked
        # (the colleague quoted her after the copy was made: its offsets point into
        # words this project no longer has), or a quote of an answer of hers.
        _blanked_file_seg_ids = {
            sg["_original_id"] for sg in data.get("segments", [])
            if removed.has(_tomb.SEGMENT_BLANKED, sg.get("uuid"))
        } if removed.uuids.get(_tomb.SEGMENT_BLANKED) else set()
        for item in data.get("excerpts", []):
            _seg = _remap_id(remap, "segments", item.get("segment_id"))
            _val = _remap_id(remap, "dataset_values", item.get("dataset_value_id"))
            if (
                removed.has(_tomb.EXCERPT, item.get("uuid"))
                or item.get("segment_id") in _blanked_file_seg_ids
                or item.get("dataset_value_id") in skipped_file_ids["dataset_values"]
            ):
                skipped_file_ids["excerpts"].add(item["_original_id"])
                withdrawn_skipped["excerpts"] += 1
                continue
            if import_mode == "merge" and _seg is not None and (
                _merge_uuid_match(db, Excerpt, item.get("uuid"), pid).first() is None
                if item.get("uuid") else True
            ):
                # #1190 — the same quote, deleted here and made again under a new uuid:
                # the shape's unique index says it is ONE quote, so it is a duplicate
                # (it was an IntegrityError, a 500), as a coding is.
                _same = db.query(Excerpt.id).filter(
                    Excerpt.segment_id == _seg,
                    Excerpt.start_offset.is_(None) if item.get("start_offset") is None
                    else Excerpt.start_offset == item.get("start_offset"),
                    Excerpt.end_offset.is_(None) if item.get("end_offset") is None
                    else Excerpt.end_offset == item.get("end_offset"),
                    Excerpt.start_time.is_(None) if item.get("start_time") is None
                    else Excerpt.start_time == item.get("start_time"),
                    Excerpt.end_time.is_(None) if item.get("end_time") is None
                    else Excerpt.end_time == item.get("end_time"),
                ).first()
                if _same is not None:
                    remap["excerpts"][item["_original_id"]] = _same[0]
                    continue
            _add(Excerpt, item, {
                "project_id": pid,
                "segment_id": _seg,
                "dataset_value_id": _val,
            }, "excerpts")

        # #687: a pre-v5 archive carries UTF-16 offsets. Repair AFTER the excerpts
        # land, because the conversion needs each one's segment TEXT, which is only
        # addressable once both rows exist and the FK has been remapped. #714: only
        # the rows THIS import inserted — a merge-matched row is the target's own
        # data and already speaks code points.
        _repair_pre_v5_excerpt_offsets(
            db, data, remap, inserted_ids.get("excerpts", set()),
            format_version=file_version,
        )

        # ── q. CodeApplications ────────────────────────────────────
        # #869 (c): the target code per remapped id, for the rating range check.
        # A merge can land a file code on a DIFFERENTLY-scaled local one (a
        # uuid match whose scale was edited on one side, or a J3-2b collapse),
        # and a hand-edited file can carry anything — so every rating is checked
        # against the code it actually lands on, in every import mode.
        _target_codes: dict[int, Code] = {}

        def _target_code(cid: int) -> Code | None:
            if cid not in _target_codes:
                _target_codes[cid] = db.get(Code, cid)
            return _target_codes[cid]

        # 🔴 **BATCHED THROUGH CORE, NOT ONE `_add` PER ROW (#958's ORM half).** `_add`
        # built an ORM instance and FLUSHED for every application — 1,208,742 round
        # trips on the BES corpus — and in a merge it ran a SECOND query per row for the
        # duplicate check. Nothing downstream needs these rows as ORM objects: they carry
        # no remap key (nothing references an application id), and the consensus
        # rebuild below re-reads them with its own query. So they insert through a
        # Core `executemany` in batches, the `dataset_values` shape (#847).
        #
        # ⚠️ **ONE flush first — DEFENSIVE, and it says so.** `_add` flushed the whole
        # session before each insert, so every coder, segment and code created above was
        # in the database before the first application referenced it. A bulk insert does
        # not flush, and with `PRAGMA foreign_keys=ON` an application naming a
        # still-PENDING row would fail its FK check. Today every section above happens to
        # end in an `_add` (which flushes), so removing this line fails no test — measured
        # as a mutant, 2026-09-23. It stays so the insert does not depend on that.
        db.flush()
        app_batch_size = CODE_APPLICATION_IMPORT_BATCH
        app_payloads: list[dict] = []

        def _drain_apps() -> None:
            # ⚠️ Rows need not share a key set: an ORM-enabled bulk insert
            # (`sa_insert` of the MAPPED class) batches by key set itself, so a
            # hand-edited row that omits `origin` or `created_at` takes that column's
            # default. Pinned by `test_a_row_missing_a_column_still_imports…`; a
            # hand-rolled grouping here was mutation-tested as redundant and removed.
            if app_payloads:
                db.execute(sa_insert(CodeApplication), app_payloads)
                app_payloads.clear()

        def _new_app_payload(item, seg_id, dv_id, code_id, app_user_id) -> dict:
            # #869 (c): a NEW row's rating must fit the scale of the code it lands
            # on. One that does not is imported UNRATED with the number kept as the
            # row's conflict — the §6d shape (never lose the number, never store a
            # value the instrument cannot hold) — and counted for the report. A
            # scale-less target keeps the rating as a rating (§5's clearing rule).
            # Non-finite values (JSON's bare `Infinity`, the #625 door) drop to None
            # in `finite_rating`, for both columns.
            rating = magnitude.finite_rating(item.get("magnitude"))
            conflict = magnitude.finite_rating(item.get("magnitude_conflict"))
            landing = _target_code(code_id) if code_id is not None else None
            if landing is not None and magnitude.value_outside_scale(landing, rating):
                conflict = rating
                rating = None
                if report is not None:
                    report["ratings_out_of_range"] += 1
            return _entity_kwargs(CodeApplication, item, {
                "segment_id": seg_id,
                "dataset_value_id": dv_id,
                "code_id": code_id,
                "user_id": app_user_id,
                "magnitude": rating,
                "magnitude_conflict": conflict,
            })

        def _apply_duplicate(item, match: dict) -> None:
            """A matched application: count it, and settle its rating disagreement.

            #35 — a matched application whose copy carries a DIFFERENT rating: keep
            the TARGET's value, flag the disagreement with the incoming number
            (decided 2026-09-01; never block the merge). The same coder's own two
            copies disagree — the match is on (target, code, coder) — so nothing
            about a colleague rides the flag. An equal rating, or a copy with no
            rating, has nothing to say and CLEARS a stale flag from an earlier merge
            rather than leaving it standing. An out-of-range incoming rating is STILL
            the other number (#869 c) — the flag holds a fact to adjudicate, not a
            value any statistic reads, so no range check applies to it.

            `match` is either a row already in the database or one inserted earlier
            in this same batch; both carry `magnitude` and `magnitude_conflict`.
            """
            if report is not None:
                report["duplicates_skipped"] += 1
            incoming = magnitude.finite_rating(item.get("magnitude"))
            if incoming is not None and incoming != match["magnitude"]:
                match["magnitude_conflict"] = incoming
                if report is not None:
                    report["magnitude_conflicts"] += 1
            else:
                match["magnitude_conflict"] = None

        # A MERGE resolves duplicates per BATCH: one query for every existing row on
        # the batch's targets, instead of one query per incoming row. The semantics
        # are the per-row loop's exactly — a row already in the database, OR one this
        # import inserted earlier (a previous batch is already in the database; the
        # current batch is `pending`), is a duplicate, and the LOWEST id wins when
        # legacy NULL-coder rows share a key (the old `.first()`).
        merge_batch: list[tuple] = []
        codings_arrived = False  # #2165 — a merge brought one this project did not hold
        folded_with_codings: set[int] = set()  # #2176 — the file's codes merged away here, with codings

        def _app_key(seg_id, dv_id, code_id, app_user_id) -> tuple:
            return (
                ("seg", seg_id) if seg_id is not None else ("val", dv_id),
                code_id,
                app_user_id,
            )

        def _flush_merge_batch() -> None:
            nonlocal codings_arrived
            if not merge_batch:
                return
            seg_ids = {row[1] for row in merge_batch if row[1] is not None}
            dv_ids = {row[2] for row in merge_batch if row[2] is not None}
            target_clauses = []
            if seg_ids:
                target_clauses.append(in_id_set(CodeApplication.segment_id, seg_ids))
            if dv_ids:
                target_clauses.append(in_id_set(CodeApplication.dataset_value_id, dv_ids))
            existing: dict[tuple, dict] = {}
            for row in db.execute(
                sa_select(
                    CodeApplication.id,
                    CodeApplication.segment_id,
                    CodeApplication.dataset_value_id,
                    CodeApplication.code_id,
                    CodeApplication.user_id,
                    CodeApplication.magnitude,
                    CodeApplication.magnitude_conflict,
                )
                .where(sa_or(*target_clauses))
                .order_by(CodeApplication.id)
            ):
                key = _app_key(row.segment_id, row.dataset_value_id, row.code_id, row.user_id)
                existing.setdefault(key, {
                    "id": row.id,
                    "magnitude": row.magnitude,
                    "magnitude_conflict": row.magnitude_conflict,
                    "stored_conflict": row.magnitude_conflict,
                })
            pending: dict[tuple, dict] = {}
            for item, seg_id, dv_id, code_id, app_user_id in merge_batch:
                key = _app_key(seg_id, dv_id, code_id, app_user_id)
                match = existing.get(key) or pending.get(key)
                if match is not None:
                    _apply_duplicate(item, match)
                    continue
                payload = _new_app_payload(item, seg_id, dv_id, code_id, app_user_id)
                app_payloads.append(payload)
                pending[key] = payload
                codings_arrived = True
                if report is not None:
                    report["applications_added"] += 1
            changed = [
                {"_ca_id": m["id"], "_ca_conflict": m["magnitude_conflict"]}
                for m in existing.values()
                if m["magnitude_conflict"] != m["stored_conflict"]
            ]
            if changed:
                # The TABLE, not the mapped class: an ORM `update()` handed a list of
                # parameter sets switches to "bulk UPDATE by primary key", which does
                # not take a WHERE clause of its own.
                ca_table = CodeApplication.__table__
                db.execute(
                    sa_update(ca_table)
                    .where(ca_table.c.id == bindparam("_ca_id"))
                    .values(magnitude_conflict=bindparam("_ca_conflict")),
                    changed,
                )
            _drain_apps()
            merge_batch.clear()

        for item in data.get("code_applications", []):
            seg_id = _remap_id(remap, "segments", item.get("segment_id"))
            dv_id = _remap_id(remap, "dataset_values", item.get("dataset_value_id"))
            if item.get("dataset_value_id") in skipped_file_ids["dataset_values"]:
                # #1190 — a coding of a withdrawn person's answer: the withdrawal deletes
                # those with the answer, so it is one of her items not brought back.
                withdrawn_skipped["code_applications"] += 1
                continue
            code_id = _remap_id(remap, "codes", item.get("code_id"))
            # Track J · J1: remap through the coders table so attribution survives (raw
            # user IDs are meaningless across instances; the coders section maps old->new).
            app_user_id = _remap_id(remap, "coders", item.get("user_id"))
            if item.get("user_id") in left_out_coder_ids:
                # #2017 / #2037: never Unattributed in silence — see the pre-flight's twin.
                raise ValueError(_LEFT_OUT_PERSON_REFUSAL)
            if import_mode == "merge":
                # Skip applications whose target/code didn't resolve — a divergent source
                # (the J3-2c gate refuses these up front; here we never mis-attach).
                if code_id is None or (seg_id is None and dv_id is None):
                    continue
                if item.get("code_id") in merged_here.followed:
                    folded_with_codings.add(item["code_id"])
                # DEDUP on the effective (target, code, coder): a colleague may share
                # codings already present (re-merge, or both coded a unit identically).
                # The J2-0 per-coder unique indexes would IntegrityError on a duplicate,
                # so PRE-CHECK (this also catches NULL-user_id legacy rows, which the
                # unique index does not) — per batch, in `_flush_merge_batch`.
                merge_batch.append((item, seg_id, dv_id, code_id, app_user_id))
                if len(merge_batch) >= app_batch_size:
                    _flush_merge_batch()
                continue
            app_payloads.append(_new_app_payload(item, seg_id, dv_id, code_id, app_user_id))
            if len(app_payloads) >= app_batch_size:
                _drain_apps()
        _flush_merge_batch()
        _drain_apps()
        if report is not None and folded_with_codings:
            report["codes_collapsed"] += len(folded_with_codings)
        if import_mode == "merge" and _merge_moves_participant_table(
            db, inserted_ids, codings_arrived=codings_arrived,
            codes_regrouped=bool(collapsed_onto or merge_link_requests),
            value_columns=inserted_value_columns,
        ):
            mark_participant_scores_stale(db, pid)

        # ── q-bis. Coding marks (#1629) ────────────────────────────
        # After the sources, codes, coders and answers they name.
        imported_marks = coding_mark_rules.import_marks(
            db, pid, data.get("coding_marks", []), remap=remap,
            merging=import_mode == "merge", answers=marked_answers,
            collapsed_onto=collapsed_onto, merged_here=merged_here,
        )

        # ── r. Notes ───────────────────────────────────────────────
        for item in data.get("notes", []):
            _note_val = _remap_id(remap, "dataset_values", item.get("dataset_value_id"))
            if removed.has(_tomb.NOTE, item.get("uuid")) or (
                item.get("dataset_value_id") in skipped_file_ids["dataset_values"]
            ):
                skipped_file_ids["notes"].add(item["_original_id"])
                withdrawn_skipped["notes"] += 1
                continue
            # Same verbatim-copy rule as segments above — every Note parent remaps.
            _add(Note, item, {
                "conversation_id": _remap_id(remap, "conversations", item.get("conversation_id")),
                "segment_id": _remap_id(remap, "segments", item.get("segment_id")),
                "dataset_value_id": _note_val,
                "document_id": _remap_id(remap, "documents", item.get("document_id")),
                "observation_id": _remap_id(remap, "observations", item.get("observation_id")),
                "excerpt_id": _remap_id(remap, "excerpts", item.get("excerpt_id")),
            }, "notes")

        # #747: give imported notes numbers that do not collide with the target's
        # own. This is NOT version-gated — the collision predates the fix, because
        # `sequence_number` rides the wire as a plain column, so a merge into an
        # existing conversation has always brought a second `1..n` run into the
        # same parent. Same #714 rule as `_repair_pre_v5_excerpt_offsets` above:
        # the INSERTED set, never `remap`, or the target's own labels get rewritten.
        #
        # ⚠️ It must run AFTER the loop that inserts them. It originally sat beside
        # the excerpt repair, ~50 lines earlier, where `inserted_ids["notes"]` is
        # still empty — so it returned 0 on its first line and renumbered nothing,
        # on every import. The unit tests could not see it: they call the service
        # directly with a hand-built id set, so 14 of 16 stayed green under the
        # mutant. `tests/test_note_numbering.py::TestImportRenumberingIsWired`
        # drives a real `import_project` for exactly that reason.
        renumber_imported_notes(db, inserted_ids.get("notes", set()))

        # ── s. Memos (defer "analysis" and "canvas" types until their targets exist)
        deferred_memos = []
        for item in data.get("memos", []):
            entity_type = item.get("entity_type", "project")
            if entity_type in ("analysis", "canvas"):
                deferred_memos.append(item)
                continue
            entity_id = item.get("entity_id")
            if removed.has(_tomb.MEMO, item.get("uuid")) or (
                entity_type == PARTICIPANT_MEMO
                and entity_id in skipped_file_ids["participants"]
            ):
                # Row 63 (D421) — a memo about a withdrawn person. The withdrawal deleted it, so
                # there is none here to match; by uuid too, for a copy that moved it to its project.
                skipped_file_ids["memos"].add(item["_original_id"])
                withdrawn_skipped["memos"] += 1
                continue
            if entity_type == "dataset_row" and entity_id in skipped_file_ids["dataset_rows"]:
                # #1190 — a memo the copy holds on a withdrawn person's record. Her
                # record is not brought back, so the memo would land on nothing
                # (`entity_id or 0` below). A memo the target already holds is
                # matched by uuid and kept, as the withdrawal keeps it (reported).
                if import_mode == "merge" and item.get("uuid") and _merge_uuid_match(
                    db, Memo, item["uuid"], pid,
                ).first() is not None:
                    _add(Memo, item, {"project_id": pid}, "memos")
                    continue
                skipped_file_ids["memos"].add(item["_original_id"])
                withdrawn_skipped["memos"] += 1
                continue
            remap_table = MEMO_ENTITY_REMAP.get(entity_type)
            if remap_table and entity_id is not None:
                entity_id = _remap_id(remap, remap_table, entity_id, f"memo entity_type={entity_type}")
            _add(Memo, item, {
                "project_id": pid,
                "entity_id": entity_id or 0,
            }, "memos")

        # ── t–u. AnalysisDomains & Members ────────────────────────
        # The #290 cross-dataset pre-flight runs in `_preflight_import_refusals`
        # (#1150 a).
        for item in data.get("analysis_domains", []):
            _add(AnalysisDomain, item, {"project_id": pid}, "analysis_domains")

        for item in data.get("analysis_domain_members", []):
            member_type = item.get("member_type", "column")
            member_id = item.get("member_id")
            if member_type == "column" and member_id is not None:
                member_id = _remap_id(remap, "dataset_columns", member_id)
            _add(AnalysisDomainMember, item, {
                "domain_id": _remap_id(remap, "analysis_domains", item.get("domain_id")),
                "member_id": member_id or 0,
            })

        # ── v. MetricDefinitions ───────────────────────────────────
        for item in data.get("metric_definitions", []):
            ist = item.get("input_source_type", "dataset_column")
            isid = item.get("input_source_id")
            if ist == "dataset_column":
                isid = _remap_id(remap, "dataset_columns", isid)
            elif ist == "dataset_domain":
                isid = _remap_id(remap, "analysis_domains", isid)
            _add(MetricDefinition, item, {
                "project_id": pid,
                "input_source_id": isid or 0,
                "grouping_column_id": _remap_id(remap, "dataset_columns", item.get("grouping_column_id")),
                "grouping_column_id_2": _remap_id(remap, "dataset_columns", item.get("grouping_column_id_2")),
                # #948 — `decompose_column_ids` are `DatasetColumn` ids inside the
                # config's JSON. Three FK-shaped fields were remapped above and the
                # blob travelled verbatim.
                "config": _remap_metric_config(item.get("config"), remap),
            }, "metric_definitions")

        # ── w. ComputedResults ─────────────────────────────────────
        for item in data.get("computed_results", []):
            _add(ComputedResult, item, {
                "metric_definition_id": _remap_id(remap, "metric_definitions", item.get("metric_definition_id")),
            })

        # ── x. RowScores — NOT IMPORTED, FOR ANY FORMAT VERSION (#958 §6) ──
        #
        # 🔴 **The rule is about the KIND of row, not about which build wrote the file.**
        # A v7 archive carries an empty `row_scores.jsonl` (`_DroppedEntity`), but every
        # v<=6 archive — four years of them, and a `.mmproject` is a backup as much as an
        # exchange file — still holds the full inline list. Importing those while a fresh
        # export carries none would make the same project behave differently depending on
        # which build produced its file, and would land numbers of unknown provenance that
        # §x.6 below then has to declare stale anyway.
        #
        # ⚠️ **Nothing is lost that the archive does not already carry.** A `RowScore` is
        # `compute_metric`'s output over the dataset values and metric definitions in this
        # same file; `POST …/metrics/compute-all` rebuilds the set (22.29 s for 454,194
        # scores on the GSS corpus). The rows the researcher AUTHORED — values, codings,
        # quotes, notes — are untouched by this.
        #
        # ⚠️ The loop that used to sit here batched through a Core `executemany` (#847) and
        # is deliberately gone rather than gated: a gated loop invites "just re-enable it
        # for old files", which is the behaviour the first paragraph rules out.

        # Every metric THIS import inserted. ⚠️ `inserted_ids`, never `remap` (#714) — see
        # §x.6 below, which is the pass that acts on it.
        _imported_metric_ids_all = inserted_ids.get("metric_definitions", set())

        #: Of those, the ones that arrived already stale — which is exactly the condition
        #: under which the Tier 3 backfill below RECOMPUTES rather than no-ops.
        #:
        #: 🔴 **"`create_scale_score_metric` returned `computed=True`" is NOT that question,
        #: and reading it as one was a live defect in this change's first draft.** Its
        #: fresh-existing branch returns `(existing, True)` having computed NOTHING — the
        #: claim is inherited from the file, and since #958 §6 such a metric arrives with no
        #: `RowScore` rows behind it at all. Excluding it from §x.6 on that return value
        #: would leave an imported scale score saying it is current with nothing under it:
        #: precisely the silence this change exists to remove.
        _stale_before_backfill: set[int] = set()
        if _imported_metric_ids_all:
            _stale_before_backfill = {
                row[0] for row in db.query(MetricDefinition.id).filter(
                    MetricDefinition.id.in_(_imported_metric_ids_all),
                    MetricDefinition.stale == True,  # noqa: E712
                ).all()
            }

        #: Metrics the backfill genuinely recomputed HERE, from the rows that just landed.
        #: Declared outside the backfill's `else:` so §x.6 can read it whichever branch ran.
        _freshly_computed_metric_ids: set[int] = set()

        # ── x.5 Tier 3 backfill: auto scale-score metrics for legacy domains ──
        # Projects exported before the crosswalk (pre-Apr 2026) have
        # AnalysisDomain rows but no auto-created ungrouped domain_aggregate
        # MetricDefinitions. After import, run the same service function the
        # crosswalk endpoint uses to backfill any missing scale-score metrics,
        # so legacy projects render correctly in the new crosswalk UI without
        # requiring manual researcher action.
        #
        # Placement rationale: runs AFTER all metric-adjacent imports complete
        # (metric_definitions, computed_results, row_scores) so the idempotency
        # check inside create_scale_score_metric correctly skips domains whose
        # scale-score metrics were already imported from the source file.
        # Runs BEFORE StatisticalTests so new backfilled metrics are available
        # for any imported statistical test that targets them — though in
        # practice statistical tests reference metrics by remap ID, which
        # won't match new backfilled metrics anyway. No ordering hazard.
        #
        # See directive Revision 5 Phase 1.9 and GAP 3.12 for the full rationale.
        try:
            from .equivalence_validators import (
                assert_domain_members_numeric_eligible as _assert_numeric_members,
                assert_equivalence_group_types_consistent,
            )
            from .metrics import create_scale_score_metric as _create_scale_score_metric
        except ImportError as _backfill_exc:
            logger.warning(
                "Tier 3 crosswalk backfill unavailable during import: %s. "
                "Scale-score metrics for legacy domains will not be created.",
                _backfill_exc,
            )
        else:
            # Load ALL newly-imported domains for this project with their
            # members relationship populated. We need the members to derive
            # the cross-dataset-pairing check inside compute_metric.
            newly_imported_domain_ids = list(remap["analysis_domains"].values())
            if newly_imported_domain_ids:
                domains_to_backfill = (
                    db.query(AnalysisDomain)
                    .filter(AnalysisDomain.id.in_(newly_imported_domain_ids))
                    .all()
                )
                backfilled = 0
                for _dom in domains_to_backfill:
                    # #1993 — a group whose members are ALL non-numeric (the bundled example's
                    # *Linking variables*: School and Teacher_ID across its datasets) has no scale
                    # score. The crosswalk's own door refuses one (#350, `create_score_metric`), and
                    # this backfill asked nothing, so the import made a `domain_aggregate` over no
                    # numbers, shown on Variable Groups as an out-of-date Σ badge. Asked here as
                    # that door asks it; a refusal is the group's nature, not a fault, so no log.
                    try:
                        _assert_numeric_members(
                            db, [m.member_id for m in _dom.members if m.member_type == "column"])
                    except HTTPException:
                        continue
                    try:
                        _metric, _computed = _create_scale_score_metric(db, _dom)
                        if _computed:
                            backfilled += 1
                            # #958 §6 — the AND is load-bearing: `_computed` alone is also
                            # true of the no-op branch, which computes nothing (see
                            # `_stale_before_backfill` above). A metric this backfill
                            # CREATED is not in `_imported_metric_ids_all` at all, so §x.6
                            # never reaches it either way.
                            if _metric.id in _stale_before_backfill:
                                _freshly_computed_metric_ids.add(_metric.id)
                    except (ValueError, HTTPException) as _exc:
                        # Legacy domain with unpaired cross-dataset members —
                        # pre-flight validator should have caught this but
                        # defense in depth: log and skip rather than fail
                        # the whole import.
                        logger.warning(
                            "Skipping scale-score backfill for domain %d (%r): %s",
                            _dom.id, _dom.name, _exc,
                        )
                if backfilled:
                    logger.info(
                        "Tier 3 crosswalk backfill: created %d scale-score "
                        "metric(s) for %d domain(s) during project import.",
                        backfilled, len(domains_to_backfill),
                    )

            # Also run the post-write sanity pass on equivalence groups to
            # catch cross-source type-mismatch corruption before the researcher
            # hits it during a swap. See GAP 3.14.
            newly_imported_eg_ids = list(remap["equivalence_groups"].values())
            if newly_imported_eg_ids:
                eg_objects = (
                    db.query(EquivalenceGroup)
                    .filter(EquivalenceGroup.id.in_(newly_imported_eg_ids))
                    .all()
                )
                for _eg in eg_objects:
                    # Raises ValueError on mismatch — let it propagate to the
                    # import caller, which will roll back the transaction.
                    assert_equivalence_group_types_consistent(_eg)

        # ── x.6 Every imported metric is of UNKNOWN freshness (#958 §6) ──
        #
        # 🔴 **THIS IS THE OTHER HALF OF DROPPING `row_scores`, AND IT MUST SHIP WITH IT** —
        # a drop without this swaps one silent-wrong state for a worse one: metrics that
        # still SAY they are current, with no per-record numbers behind them.
        #
        # 🔴 **PLACED AFTER x.5 DELIBERATELY.** `create_scale_score_metric` retries a compute
        # on a metric that is already stale, so marking first would make every import with
        # a variable group recompute every scale score INSIDE the import transaction — 22 s
        # and 165 MB on the GSS corpus, for work the researcher has not asked for, on a path
        # that must not `commit()` half way. The backfill's own freshly-computed metrics are
        # excluded for the opposite reason: they were computed here, by this build.
        #
        # ⚠️ **`inserted_ids`, never `remap` (#714).** A merge remaps onto rows that already
        # existed locally, so `remap` cannot tell "we wrote this" from "this was already
        # here" — and marking the TARGET's own metrics stale because a colleague sent codings
        # would be this pass editing data the import never touched. A merge blanks
        # `metric_definitions` outright, so the set is empty there and this is a no-op; the
        # scoping is what keeps that true if the blanking list ever changes.
        _imported_metric_ids = _imported_metric_ids_all - _freshly_computed_metric_ids
        metrics_marked_stale = 0
        if _imported_metric_ids:
            metrics_marked_stale = (
                db.query(MetricDefinition)
                .filter(
                    MetricDefinition.id.in_(_imported_metric_ids),
                    MetricDefinition.stale == False,  # noqa: E712
                )
                .update({"stale": True}, synchronize_session="fetch")
            )
            db.flush()

        # 🔴 #1168 door 5 — **a merge carries ROWS and CELLS into datasets the two
        # projects share, not only codings.** The pass above is right to leave the
        # target's metrics alone when nothing they read was written; it was wrong to
        # assume nothing was. A saved result on a shared dataset that gained records
        # or cells kept being served as current. Scoped to what this import WROTE
        # (the #714 rule): the columns that received a cell. A merged ROW needs no
        # arm of its own — every reader of a metric starts from a column's cells, so
        # a record moves a metric only through the cells it brings, and those are
        # here (a row-based arm was mutation-tested and decided nothing). After §x.5
        # for the reason the pass above gives.
        if import_mode == "merge" and inserted_value_columns:
            db.flush()
            metrics_marked_stale += mark_metrics_stale(
                db, pid, column_ids=sorted(inserted_value_columns),
            )
        if import_report is not None:
            import_report["metrics_marked_stale"] = metrics_marked_stale

        # ── y. StatisticalTests — every one arrives MARKED STALE (#1039 a) ──
        #
        # 🔴 **The rule §x.6 applies to metrics, reached for the tests it left out.** A
        # test's `result_data` is a number some build computed from data that may since
        # have changed — before #767's Cronbach fix, say — and the file's `stale: false`
        # is that build's claim, which this import cannot check. They were copied as-is,
        # so an imported α arrived reading as current, and the page's quick compute,
        # which refreshes the stale METRIC before answering, never touched the test.
        # Marking them here covers the tests no metric recompute reaches (α and
        # split-half target a variable group, not a metric).
        #
        # ⚠️ `"stale": True` as an OVERRIDE, so the flag is written with the row; the
        # count is of the ones that arrived saying they were current, which is what the
        # import's toast reports. A merge blanks `statistical_tests` (above), so this is
        # a no-op there, as §x.6 is.
        tests_marked_stale = 0
        for item in data.get("statistical_tests", []):
            tt = item.get("target_type")
            tid = item.get("target_id")
            if tt == "analysis_domain":
                tid = _remap_id(remap, "analysis_domains", tid)
            elif tt == "metric_definition":
                tid = _remap_id(remap, "metric_definitions", tid)
            if not item.get("stale"):
                tests_marked_stale += 1
            _add(StatisticalTest, item, {
                "project_id": pid,
                "target_id": tid or 0,
                "stale": True,
            })
        if import_report is not None:
            import_report["tests_marked_stale"] = tests_marked_stale

        # ── z–aa. Material Collections & Materials ─────────────────
        for item in data.get("material_collections", []):
            _add(MaterialCollection, item, {"project_id": pid}, "material_collections")

        for item in data.get("materials", []):
            _add(Material, item, {
                "collection_id": _remap_id(remap, "material_collections", item.get("collection_id")),
                "config": _remap_material_config(item.get("config"), remap),
            }, "materials")

        # ── Canvas entities ────────────────────────────────────────
        for item in data.get("canvases", []):
            _add(Canvas, item, {"project_id": pid}, "canvases")

        # Canvas themes (two-pass for parent_theme_id self-ref). The content
        # blob's embedded entity IDs (#387 M2/M3) and the pending source_id
        # (#387 M1) are remapped in a LATER pass — they can reference memos,
        # which are deferred (analysis/canvas types) and not yet in the remap
        # table at this point.
        canvas_theme_self_refs = []
        for item in data.get("canvas_themes", []):
            _add(CanvasTheme, item, {
                "canvas_id": _remap_id(remap, "canvases", item.get("canvas_id")),
                "parent_theme_id": None,
            }, "canvas_themes")
            if item.get("parent_theme_id"):
                canvas_theme_self_refs.append(item)

        for item in canvas_theme_self_refs:
            new_id = remap["canvas_themes"][item["_original_id"]]
            new_parent = remap["canvas_themes"].get(item["parent_theme_id"])
            if new_parent:
                db.query(CanvasTheme).filter(CanvasTheme.id == new_id).update(
                    {"parent_theme_id": new_parent}
                )
        if canvas_theme_self_refs:
            db.flush()

        # Canvas theme relationships
        for item in data.get("canvas_theme_relationships", []):
            _add(CanvasThemeRelationship, item, {
                "canvas_id": _remap_id(remap, "canvases", item.get("canvas_id")),
                "source_theme_id": _remap_id(remap, "canvas_themes", item.get("source_theme_id")),
                "target_theme_id": _remap_id(remap, "canvas_themes", item.get("target_theme_id")),
            })

        # Canvas pending items (source_id remapped in the post-memo pass below)
        for item in data.get("canvas_pending_items", []):
            _add(CanvasPendingItem, item, {
                "canvas_id": _remap_id(remap, "canvases", item.get("canvas_id")),
            }, "canvas_pending_items")

        # ── Deferred memos (analysis → materials, canvas → canvases)
        # In merge mode the analysis/canvas targets are NOT imported (blanked above), so
        # these memos have no target — skip them (their sources are the colleague's
        # workspace, not shared coding).
        for item in (deferred_memos if import_mode != "merge" else []):
            entity_type = item.get("entity_type", "project")
            remap_table = MEMO_ENTITY_REMAP.get(entity_type)
            entity_id = _remap_id(
                remap, remap_table, item.get("entity_id"),
                f"memo entity_type={entity_type}",
            ) if remap_table else item.get("entity_id")
            _add(Memo, item, {
                "project_id": pid,
                "entity_id": entity_id or 0,
            }, "memos")

        # ── Canvas embed/pending ID remap (#387) ───────────────────
        # Runs AFTER all memos (including deferred analysis/canvas types) are
        # imported so memo-embed IDs resolve. Rewrites embedded excerptId /
        # materialId / memoId inside each theme's content blob, re-derives
        # referenced_source_ids from the rewritten content, and remaps the
        # polymorphic CanvasPendingItem.source_id per item_type.
        theme_remap = remap.get("canvas_themes", {})
        for item in data.get("canvas_themes", []):
            new_content, new_refs = _remap_canvas_content(item.get("content"), remap)
            if item.get("content") is None:
                continue
            new_theme_id = theme_remap.get(item["_original_id"])
            if new_theme_id is None:
                continue
            db.query(CanvasTheme).filter(CanvasTheme.id == new_theme_id).update(
                {"content": new_content, "referenced_source_ids": new_refs}
            )

        pending_remap_count = 0
        for item in data.get("canvas_pending_items", []):
            pending_table = CANVAS_SOURCE_REMAP.get(item.get("item_type"))
            if not pending_table:
                continue
            new_source_id = _remap_id(
                remap, pending_table, item.get("source_id"),
                f"canvas pending item_type={item.get('item_type')}",
            )
            if new_source_id is None:
                continue  # unmapped — leave the original (NOT NULL, no FK)
            new_pending_id = remap.get("canvas_pending_items", {}).get(item["_original_id"])
            if new_pending_id is None:
                continue
            db.query(CanvasPendingItem).filter(
                CanvasPendingItem.id == new_pending_id
            ).update({"source_id": new_source_id})
            pending_remap_count += 1

        if data.get("canvas_themes") or pending_remap_count:
            db.flush()
        # #2128: a file from 1.9.0 can hold a source's old name under its quotes.
        settle_imported(db, pid, inserted_ids.get("canvas_themes", ()))
        # #2248: and a dataset's, in the names the app gave its charts and over them on a Canvas.
        settle_chart_names(db, pid, only=inserted_ids.get("materials", ()),
                           theme_ids=inserted_ids.get("canvas_themes", ()))

        # ── #1315: the R&C keys an older saver wrote on every tab ──
        # A file from v1.4.0–1.5.7 carries Descriptives charts with `rc_view` /
        # `compare_by`, which the canvas reads as markers (refused, or drawn as a
        # group comparison), in each material AND each embed's own copy. Startup
        # repairs what is already here; this repairs what an import brings in.
        # AFTER the canvas remap above, which rewrites each theme's content from
        # the file. 🔴 `inserted_ids`, never `remap` (#714): only rows this import
        # wrote — a merge's target keeps its own (a merge blanks both today).
        material_config.normalise_rc_keys(
            db, scope=material_config.RcRepairScope.imported(pid, inserted_ids),
        )
        # ── #1823: the chart type a default-type chart was drawn as ──
        # A file from before the fix carries Descriptives charts whose config names no
        # type, in the material and each embed's copy. The same scope, for the same reason.
        material_config.stamp_drawn_chart_types(
            db, scope=material_config.RcRepairScope.imported(pid, inserted_ids),
        )
        # ── #2057: a joined speaker no turn of the file wears ──
        # It can hold a name 1.9.0 replaced. After the segments; the same scope.
        delete_unused_combined_speakers(db, pid, only=inserted_ids.get("speakers", ()))

        # ── bb. ScratchpadEntries ──────────────────────────────────
        # #2183: one made into a memo stayed in the file, with words the memo has since lost.
        for item in data.get("scratchpad_entries", []):
            if item.get("resolved_into_type") != "memo":
                _add(ScratchpadEntry, item, {"project_id": pid}, "scratchpad_entries")
        kept_names.settle_places(db, pid, only=inserted_ids.get("scratchpad_entries", ()))

        # ── cc. TextCodingConfig ──────────────────────────────────
        cvc = data.get("text_coding_config")
        if cvc:
            _add(TextCodingConfig, cvc, {
                "project_id": pid,
                "focal_column_ids": _remap_json_id_array(cvc.get("focal_column_ids"), remap, "dataset_columns"),
                "dataset_filter_ids": _remap_json_id_array(cvc.get("dataset_filter_ids"), remap, "datasets"),
                "starred_value_ids": _remap_json_id_array(cvc.get("starred_value_ids"), remap, "dataset_values"),
            })

        # ── dd. QuoteBoardConfig ───────────────────────────────────
        qbc = data.get("quote_board_config")
        if qbc:
            _add(QuoteBoardConfig, qbc, {
                "project_id": pid,
                "custom_orders": _remap_quote_board_orders(qbc.get("custom_orders"), remap),
            })

        # ── Code-equivalence post-passes (Track J · J2-3, Slab 6) ──
        # (1) canonical_code_id is a PLAIN int (not a FK) so the relational pass
        # left it pointing at the SOURCE-db code id — remap it through the new
        # code ids now that remap["codes"] is populated (ADJ-4/C1). A stale value
        # is harmless (the resolver re-validates + falls back to lowest member),
        # but remap for fidelity.
        ceg_remap = remap["code_equivalence_groups"]
        if ceg_remap:
            for item in data.get("code_equivalence_groups", []):
                new_group_id = ceg_remap.get(item["_original_id"])
                if new_group_id is None:
                    continue
                new_canonical = _remap_id(remap, "codes", item.get("canonical_code_id"))
                if new_canonical is not None:
                    db.query(CodeEquivalenceGroup).filter(
                        CodeEquivalenceGroup.id == new_group_id
                    ).update({"canonical_code_id": new_canonical})
            db.flush()

        # Track J · J3-2b: realize "link" reconcile decisions — group each newly-inserted
        # divergent code with its chosen local code so they resolve to ONE effective code
        # (consensus/IRR treat them as one, via build_effective_code_map). Runs BEFORE the
        # consensus rebuild below so it picks up the links. If the local twin is already in
        # a group (prior J2 work or an earlier link this merge), add to THAT group and keep
        # its label (D-4); else create a new group. Validated in the gate (target active,
        # non-universal; file code non-universal), so this trusts the inputs.
        for new_code_id, target_code_id, combined_label in merge_link_requests:
            target_code = db.get(Code, target_code_id)
            new_code = db.get(Code, new_code_id)
            if target_code is None or new_code is None:
                continue
            if target_code.code_equivalence_group_id is not None:
                new_code.code_equivalence_group_id = target_code.code_equivalence_group_id
            else:
                label = (combined_label or f"{new_code.name} / {target_code.name}")[:255]
                group = CodeEquivalenceGroup(project_id=pid, label=label)
                db.add(group)
                db.flush()
                target_code.code_equivalence_group_id = group.id
                new_code.code_equivalence_group_id = group.id
            db.flush()

        # (2) Regenerate the derived consensus layer from the imported human/AI
        # layers + code-equivalence groups (consensus rows were excluded from
        # export — §8 decision 4 / C3). Gated on ≥2 roster coders; flush-only, so
        # the caller's single commit covers it.
        from .consensus import consensus_enabled, materialize_consensus_for_project
        if consensus_enabled(db):
            materialize_consensus_for_project(db, pid)

        # ── Assign the staged files to their new owners (#1225, phase 2) ──
        # Only an owner this import INSERTED (#714's rule): a merge remaps a matched
        # source onto the target's own row, and keeps that row's files as it keeps its
        # fields. The documents ARE the folder name; a recording's folder is its owner's
        # segment (`obs-7` for an observation) through the media_storage convention.
        for old_id, new_id in remap["documents"].items():
            if new_id in inserted_ids.get("documents", ()):
                staged_files.assign("documents", str(old_id), str(new_id))
        for owner_kind, table in ((media_storage.CONVERSATION, "conversations"),
                                  (media_storage.OBSERVATION, "observations")):
            for old_id, new_id in remap[table].items():
                if new_id in inserted_ids.get(table, ()):
                    staged_files.assign(
                        "media",
                        media_storage.media_owner_segment(owner_kind, old_id),
                        media_storage.media_owner_segment(owner_kind, new_id),
                    )
        if import_mode != "merge":
            staged_files.assign("media", "canvas", "canvas")

        # Media-less archives (include_media=False exports, or trimmed files):
        # clear orphaned media metadata for any conversation whose recording
        # did not land on disk, so the workbench offers a clean "Attach
        # Recording" state instead of a dead player (§8 iii — graceful
        # degradation is the point of the media-less export).
        # #1225: an owner this import INSERTED is judged by its STAGED file — never by
        # its final path, which may hold what a replaced or deleted project left under a
        # reused id (adopted as this owner's recording, before). A merge-MATCHED owner
        # keeps its own files, so it is judged by its final path, as before.
        if media_dir is not None:
            for owner_kind, model, table in (
                (media_storage.CONVERSATION, Conversation, "conversations"),
                (media_storage.OBSERVATION, Observation, "observations"),
            ):
                for owner in (
                    db.query(model)
                    .filter(model.project_id == pid, model.media_filename.isnot(None))
                    .all()
                ):
                    segment = media_storage.media_owner_segment(owner_kind, owner.id)
                    if owner.id in inserted_ids.get(table, ()):
                        folder = staged_files.lands_at("media", segment)
                    else:
                        folder = media_dir / str(pid) / segment
                    # #1723: the file name comes from the one builder, which has no
                    # name for a format we never store (the pre-flight refused it).
                    name = media_storage.original_file_name(owner.media_format)
                    expected = (
                        None if folder is None or name is None
                        else folder / name
                    )
                    if expected is None or not expected.is_file():
                        owner.media_filename = None
                        owner.media_format = None
                        owner.media_type = None
                        owner.media_duration_seconds = None
                        owner.media_offset_seconds = 0.0
                        owner.media_is_vbr = None
            db.flush()

        # #1190 — carry every tombstone (this install's and the file's) under the
        # identity the imported project now has, and say what was not brought back.
        _result_uuid = db.query(Project.project_uuid).filter(Project.id == pid).scalar()
        # 🔴 #1471 — a "new" import re-mints every participant's uuid, and D12's marker
        # names the reinstated participant BY uuid. Carried as written it named nobody in
        # the new project, so she read as withdrawn again: the next Duplicate or "new"
        # import of it was refused and a merge into it skipped her. Followed through the
        # re-mint here. The other uuid-keyed tombstones name things the file does not
        # hold (her row, speaker, quotes, notes) or turns whose blank every copy of the
        # new project shares, so they go inert, harmlessly; the identifier hash is not a
        # uuid and keeps her out.
        _reinstated = carried.uuids.get(_tomb.PARTICIPANT_REINSTATED) if carried else None
        if import_mode == "new" and _reinstated:
            _new_id_by_old = {
                item["uuid"]: remap["participants"][item["_original_id"]]
                for item in data.get("participants", [])
                if item.get("uuid") in _reinstated
                and item["_original_id"] in remap["participants"]
            }
            _new_uuid_by_id = dict(
                db.query(Participant.id, Participant.uuid)
                .filter(Participant.id.in_(list(_new_id_by_old.values())))
                .all()
            ) if _new_id_by_old else {}
            carried = _tomb.rekey(carried, _tomb.PARTICIPANT_REINSTATED, {
                old: _new_uuid_by_id[nid] for old, nid in _new_id_by_old.items()
                if nid in _new_uuid_by_id
            })
        if _result_uuid and carried:
            _tomb.write(db, _result_uuid, carried)
        # Merge-only, like every count here: no other mode skips (each refuses a file
        # holding her, `_refuse_withdrawn_in_file`), so `import_report` carries none.
        _people = withdrawn_skipped["participants"]
        _items = sum(v for k, v in withdrawn_skipped.items() if k != "participants")
        if report is not None:
            report["withdrawn_participants_skipped"] = _people
            report["withdrawn_items_skipped"] = _items
            report["records_reinserted_unlinked"] = records_reinserted_unlinked
            report["coding_marks_added"] = imported_marks.added
            report["coding_marks_updated"] = imported_marks.updated
            report["coding_marks_duplicates_skipped"] = imported_marks.duplicates
            report["question_marks_dropped"] = imported_marks.questions_dropped

        # #1225, phase 3: the staged tree lands when — and only if — the caller's
        # transaction commits; a rollback discards it. An overwrite also sets aside the
        # replaced project's own folders then (whatever its id), which is what removes
        # the files of sources the file no longer carries.
        staged_files.ready(
            db, pid, import_mode,
            replaced_id=target_project_id if import_mode == "overwrite" else None,
        )

    _sanitize_imported_media_numbers(db, pid)

    return pid, project_name


def _sanitize_imported_media_numbers(db: Session, pid: int) -> None:
    """Bound the media numbers an archive restored (#625 sibling).

    `_build_entity` copies every column by reflection, so `media_duration_seconds`
    and `media_offset_seconds` arrive from the archive's JSON verbatim — they pass
    through NONE of the guards the live paths enforce. Two consequences, and the
    first is a crash rather than a cosmetic:

    1. **`json.loads` accepts `Infinity` and `NaN`** (Python extends JSON here,
       and `import_project` reads the archive with the stdlib default). So an
       archive carrying `"media_duration_seconds": Infinity` lands a non-finite
       float in the DB — VERIFIED by execution, not inferred. Downstream,
       `cut_clips` guards `is None or <= 0`, which **inf passes (inf > 0) and NaN
       passes too (NaN <= 0 is False)**, reaching `math.ceil` as an OverflowError.
       That is exactly the #573 crash class arriving through a different door.
    2. `MediaOffsetUpdate` constrains the offset to ±300 s at the API, and an
       import must not accept what the API refuses — an absurd offset shears the
       transcript against its recording for every playback surface at once.

    `.mmproject` is an interchange format users hand to each other (the
    distribute-and-merge workflow), so "the file is ours" is not a safety
    argument — the same reasoning that makes the format gate and the zip-slip
    scan run inside `import_project` rather than trusting `/validate-import`.
    """
    for model in (Conversation, Observation):
        for owner in db.query(model).filter(model.project_id == pid).all():
            owner.media_duration_seconds = sane_duration(owner.media_duration_seconds)
            offset = owner.media_offset_seconds
            if offset is None or not math.isfinite(offset) or abs(offset) > MAX_MEDIA_OFFSET_SECONDS:
                # NOT NULL on Observation and defaulted 0.0 on Conversation, so
                # the fallback is 0.0 (= "aligned"), never None.
                owner.media_offset_seconds = 0.0
    db.flush()


# ── Import sub-helpers ──────────────────────────────────────────────────

def _import_categories_topological(
    db: Session,
    cat_items: list[dict],
    project_id: int,
    remap: dict,
    import_mode: str = "new",
) -> None:
    """Insert CodeCategories in topological order (roots first).

    CodeCategory is the one J3-2-0 uuid'd entity that bypasses `_add`, so the
    import-as-new fresh-uuid stamp AND the merge match-by-uuid are threaded here.
    """
    pending = list(cat_items)
    inserted = set()

    max_passes = 10
    for _ in range(max_passes):
        if not pending:
            break
        still_pending = []
        for item in pending:
            parent_old_id = item.get("parent_id")
            if parent_old_id is None or parent_old_id in inserted:
                # J3-2 merge: match an existing category by uuid instead of duplicating.
                incoming_uuid = item.get("uuid")
                if import_mode == "merge" and incoming_uuid:
                    # #449(c): scope the uuid match to the target project (defense-in-depth).
                    existing_cat = _merge_uuid_match(
                        db, CodeCategory, incoming_uuid, project_id
                    ).first()
                    if existing_cat is not None:
                        remap["code_categories"][item["_original_id"]] = existing_cat.id
                        inserted.add(item["_original_id"])
                        continue
                obj = _build_entity(CodeCategory, item, {
                    "project_id": project_id,
                    "parent_id": _remap_id(remap, "code_categories", parent_old_id),
                }, fresh_uuid=(import_mode == "new"))
                db.add(obj)
                db.flush()
                remap["code_categories"][item["_original_id"]] = obj.id
                inserted.add(item["_original_id"])
            else:
                still_pending.append(item)
        pending = still_pending

    if pending:
        logger.warning(
            "Could not insert %d categories (orphaned parent references)", len(pending)
        )


def _import_recodes_topological(
    db: Session,
    recode_items: list[dict],
    remap: dict,
    import_mode: str = "new",
) -> None:
    """Insert RecodeDefinitions in topological order (parents first).

    #449(a): threads ``import_mode`` so ``fresh_uuid`` is set consistently with the other
    import helpers. RecodeDefinition has no J3-2-0 ``uuid`` column today (so this is a
    no-op), and a merge blanks ``recode_definitions`` entirely — but if a uuid is ever added
    to a model routed through here, import-as-new must fresh-stamp it or a re-import collides
    on the unique uuid index (the trap-class the invariant warns about).
    """
    pending = list(recode_items)
    inserted = set()

    max_passes = 10
    for _ in range(max_passes):
        if not pending:
            break
        still_pending = []
        for item in pending:
            source_old_id = item.get("source_definition_id")
            if source_old_id is None or source_old_id in inserted:
                obj = _build_entity(RecodeDefinition, item, {
                    "column_id": _remap_id(remap, "dataset_columns", item.get("column_id")),
                    "source_definition_id": _remap_id(remap, "recode_definitions", source_old_id),
                }, fresh_uuid=(import_mode == "new"))
                db.add(obj)
                db.flush()
                remap["recode_definitions"][item["_original_id"]] = obj.id
                inserted.add(item["_original_id"])
            else:
                still_pending.append(item)
        pending = still_pending

    if pending:
        logger.warning(
            "Could not insert %d recode definitions (orphaned source refs)",
            len(pending),
        )
