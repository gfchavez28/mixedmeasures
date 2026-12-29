"""#804 — which endpoints must NOT run on the event loop, and which must stay async.

A FastAPI endpoint declared `async def` runs ON the event loop; one declared
`def` is dispatched to the threadpool. So for a purely synchronous handler doing
seconds of database work, `async` is not a neutral stylistic choice — it is the
difference between a responsive server and a frozen one.

MEASURED end-to-end on the 75,699-row GSS dataset, `/health` polled every 200ms
while a 500-label value-labels apply ran:

    async def : apply 7.78s, worst concurrent /health  7.70s  (loop frozen)
    def       : apply 8.51s, worst concurrent /health  0.012s

⚠️ **The criterion is STRUCTURAL: does the body contain an `await`?** That is
what makes this checkable rather than a matter of taste, and it is what split
#804's "decide all four together" cleanly — two of the four could change and two
could not, decided by the code.

⚠️ **This file pins a DECISION about specific endpoints; it is not a general
rule.** The large majority of async endpoints in this codebase contain no
`await` — re-measure rather than quoting a number, which rots (it read "320 of
341" until #837's own batch converted five more). **Only the ones with a MEASURED
freeze were converted**; widening that to a sweep is a separate call, because a
blanket conversion caps concurrent requests at FastAPI's threadpool size and
costs a direct-call test refactor per endpoint. That widening is tracked as #837.
Do not "finish the job" by asserting the property over every endpoint here.

⚠️ **`def` is not a cure on a CPU-bound body, and #837 measured that too.**
`apply_value_labels` reaches 0.012s because its time is spent in SQLite, which
releases the GIL. The Excel export is Python holding the GIL, so converting it
took the worst concurrent `/health` from 74.4s to 5.5s — a 13x improvement and
not zero. Expect the first, not the second.
"""
import ast
import inspect
import pathlib

import pytest

from app.routers.audit_trail import get_audit_trail_page, list_audit_trail_people
from app.routers.auth import archive_coder, unarchive_coder
from app.routers.backup import backup_create
from app.routers.code_analysis import (
    code_cooccurrence, code_frequencies, comment_columns, demographic_comparison,
    demographic_comparison_csv, source_frequencies, source_frequencies_csv,
)
from app.routers.code_variables import (
    get_code_variables, preview_code_variables, set_code_variables,
)
from app.routers.excerpts import list_quoted_excerpts
from app.routers.export import export_code_cooccurrence_csv
from app.routers.codes import list_categories, list_codes
from app.routers.conversations import list_conversations
from app.routers.participants import (
    delete_participant, get_participant_code_counts, get_participant_codes,
    get_withdrawal_report, list_participants, withdraw_participant,
)
from app.routers.dataset import (
    append_import, create_participants_dataset, get_linkable_rows, get_record_filter, get_record_list,
    import_dataset, link_by_column, preview_link_by_column, refresh_participants_dataset,
    update_manual_column,
)
from app.routers.export_excel import export_datasets_excel, export_study_excel
from app.routers.joint_display import compute as joint_display_compute
from app.routers.joint_display import passages as joint_display_passages
from app.routers.joint_display import pin_attribution_facts as joint_display_pin_facts
from app.routers.joint_display import case_rows as joint_display_cases
from app.routers.export_r import export_r_data
from app.routers.metrics import get_row_matrix, get_row_matrix_csv
from app.routers.projects import get_project_summary
from app.routers.recode import apply_value_labels_endpoint, bulk_set_missing_values, bulk_type_update
from app.routers.text_analysis import (
    code_density, cross_tabulation, export_cross_analysis, filtered_frequencies,
    response_length_by_code,
)
from app.routers.text_coding import coding_progress, export_coded_texts, list_records

from tests.guard_support import app_files


ROUTERS = pathlib.Path(__file__).resolve().parents[1] / "app" / "routers"


def _router_files() -> list[pathlib.Path]:
    """Every router module, walked through `guard_support` (#729) so the walk
    carries a population floor; the endpoint-count floor stays in the scan's own
    self-check below."""
    return app_files("routers", floor=30, recursive=False)

# Endpoints converted under #804 and #837, with the measurement that justified
# each. Every wall time below is the FREEZE it imposed: an `async def` body with
# no `await` runs start-to-finish on the loop, so nothing else is served while it
# runs. Measured against the real 75,699 x 41 GSS corpus (project 4) except where
# noted; see ISSUES #837.
MUST_BE_SYNC = [
    # #804
    (apply_value_labels_endpoint, "7.70s frozen /health at MAX_VALUE_LABELS on 75,699 rows"),
    (bulk_set_missing_values, "loops apply_missing_declaration over every column of a dataset"),
    # #837 — the five measured freezes, worst first. ⚠️ Keep this count in step
    # with the list below it, or delete it: a number in a comment beside the
    # thing it counts is the cheapest kind of doc rot, and it shipped wrong in
    # the very commit that added the fifth entry.
    (export_datasets_excel, "181.3s building the workbook, all of it on the loop"),
    (export_r_data, "44.0s"),
    (export_study_excel, "15.1s"),
    (get_row_matrix, "7.9s — and it is a plain GET the analysis UI issues, not an export"),
    (get_row_matrix_csv, "7.1s — its body is a call to get_row_matrix; the two move together"),
    # #956 — the text read paths, measured on the BES corpus (965,917 values, 30
    # open-text waves), 2026-09-13. Before #956 each 500'd at SQLite's bind
    # ceiling AFTER holding the loop (the first figure); with the ceiling lifted
    # each runs to completion (the second, as `def`, worst concurrent /health in
    # brackets). Left `async`, the fix would have turned a fast 500 into a freeze
    # of the second length on every one of them.
    (coding_progress, "5.8s on the loop before its 500; 18.3s to completion on 30 waves [0.37s]"),
    (list_records, "6.6s before its 500; 13.9s to completion [0.48s] — and no client calls it"),
    (export_coded_texts, "7.4s on the loop; 25.3s to completion, a 92.5 MB CSV [0.83s]"),
    (code_density, "14.1s on the loop before its 500; 13.0s to completion [0.40s]"),
    (response_length_by_code, "15.3s on the loop before its 500; 18.2s to completion [0.69s]"),
    (filtered_frequencies, "8.4s to completion on 30 waves [0.20s]"),
    (export_cross_analysis, "27.2s to completion on 30 waves [0.66s]"),
    (cross_tabulation, "same gather as code_density plus the participant-linked arm; BES has no "
                       "categorical column to cross it with, so its own wall time is unmeasured"),
    # #958's last step, 2026-09-24 — the participant table runs the rating rollup over
    # every coded target, on BES 843,408 of them. Measured over HTTP against a scratch
    # copy, /health polled every 200 ms: async, worst concurrent /health = the whole
    # call; as def, [in brackets]. Before #1021 each call took HOURS on the loop.
    (get_code_variables, "6.6s at the service on 225,000 people, 18.4s on 30 open-text "
                         "questions before its second read went (2026-12-15)"),
    (preview_code_variables, "5.0s at the service on the same people, once per run of ticks in "
                             "the setup window (2026-12-15)"),
    (set_code_variables, "it runs the refresh below: 85.8s at the service writing ten codes "
                         "on 225,000 people (2026-12-15)"),
    (refresh_participants_dataset, "19.3s frozen for a 19.4s refresh [0.14s]"),
    (create_participants_dataset, "19.9s frozen — it refreshes on EVERY call, idempotent [0.14s]"),
    # #1025, 2026-09-25 — the two request doors that take a whole-install backup, and
    # since #1025 may first wait up to 20 s for the database. Measured over HTTP on a
    # scratch copy of the scale corpus (a 546 MB database), /health every 200 ms:
    (backup_create, "27.8s frozen for a 30.3s Download Backup (179.7 MB archive) [0.05s]"),
    (withdraw_participant, "30.9s frozen for a 30.8s withdrawal, nearly all of it the "
                           "backup [0.04s]"),
    # #1047, 2026-09-26 — the participant list on BES's 122,382 linked participants,
    # over HTTP on a scratch copy, /health every 200 ms. The rebuild (set-based, one
    # validation) took it from 15.1s to 4.2-4.5s as well.
    (list_participants, "14.9s frozen for a 15.1s list [0.72s]; a Datasets list sent "
                        "during it waited ~21s on the developer's Windows pass [0.04s]"),
    # #1079 (b), 2026-09-28 — a retype now re-derives every stored cell of the column
    # it changes. Timed AT THE CALL on a file database of 122,382 rows (not over HTTP);
    # as `async def` the whole body is the freeze.
    (bulk_type_update, "5.15s retyping five columns, ~1.0s per column"),
    (update_manual_column, "~1.0s retyping a 122,382-cell column (plan 0.49s + write 0.49s)"),
    # #1074, 2026-10-05 — archiving or unarchiving a coder marks every consensus
    # passage they shared. Timed AT THE CALL on a migrated file copy of the scale
    # corpus (BES, three coders, 1.2M codings); as `async def` the body is the freeze.
    (archive_coder, "1.47s marking 168,729 passages for the main coder; 0.63s / 160,801 "
                    "for the second"),
    (unarchive_coder, "the same marking as archive_coder, reversed"),
    # #1054, 2026-10-13 — Link by column on BES (122,382 records), over HTTP on a
    # scratch copy, /health every 200 ms. ⚠️ `def` ALONE was worse than the loop:
    # one transaction held the write lock ~66 s and 9 of 17 concurrent writes 500'd
    # at the 5 s timeout. It is `def` because the link now COMMITS every 5,000.
    (link_by_column, "76.18s frozen for a 76.4s link; batched as def 7.0s [0.20s], "
                     "14 of 14 concurrent writes through (build, 2026-10-13)"),
    (preview_link_by_column, "the link's plan, reads only: 0.75-0.82s on BES over HTTP"),
    # #1053, 2026-10-13 — the record picker. As `async def` it read every record
    # and value of the dataset ON the loop: GSS 70.3s (the app frozen throughout),
    # BES 27.1s. Now one ranked page; the search itself still reads the dataset's
    # values, so it stays off the loop.
    (get_linkable_rows, "GSS 70.3s frozen loading every record; as def one page over HTTP "
                        "0.07-3.5s on GSS, 0.05-1.2s on BES, worst /health 0.04s (build, 2026-10-13c)"),
    # #1323 D11 — the code-by-group comparison reads every passage in scope and runs
    # an exact test per code (Freeman–Halton enumerates tables for 3+ groups; past
    # its cap a 9,999-draw Monte Carlo). Measured by the 2026-10-31 pre-implementation
    # review on its prototype, timed at the call:
    # #1548: on the D12 corpus (1.2M turns, 225,000 linked participants, 3.6M codings),
    # in-process at the call, three groups: 41.0s encrypted / 31.8s plaintext at
    # 59a4fe25, 24-29s / 19-21s after its per-person gather (2026-11-12 review r1).
    (demographic_comparison, "0.13-0.64s at 2.4k-30k turns, +0.65s on the first scipy "
                             "import (review r1, 2026-10-31); D12 24-29s encrypted "
                             "(#1548, was 41.0s)"),
    (demographic_comparison_csv, "the same computation, then the CSV — the two move together"),
    # Joint display session A (D165–D168) — the display's numbers: the comparison's gather,
    # each survey variable's cells, and the live rating rollup when a row binds a rated code.
    # In-process on a migrated PLAINTEXT copy of the D12 kit (225,000 linked participants,
    # 3.6M codings), three rows (four codes, three variables), three groups, quiet machine.
    (joint_display_compute, "D12 plaintext 7.3-7.5s; 61-62s with one rated code (the rollup "
                            "reads every coding)"),
    # Joint display session B (D209/D210) — a pin's suggestions and its attribution facts:
    # each reads one column's group map over every cell (D12: 225,000 linked rows).
    (joint_display_passages, "encrypted D12 2.9-3.3s for one group of ~75,000 (9,985 coded "
                             "passages, 50 listed)"),
    (joint_display_pin_facts, "encrypted D12 1.6-1.7s for 50 quotes with an attribution column"),
    # Joint display slice 2 (D173): the compute's gather per code strand + each bound
    # column's cells. Over HTTP on the slice-2 review's seeded PLAINTEXT D12 copy (225,000
    # participants), min-max of three, /health polled (`…-slice-2-kit/gates/d12-timings-*.log`).
    (joint_display_cases, "D12 plaintext 10.6-11.1s for a page of 50 at any offset, with or "
                          "without a rule [/health worst 0.32s as def]; encrypted 19.5-25.6s "
                          "[0.33s]"),
    # Joint display slice 2 (D314): a participant DELETE now walks every canvas section and
    # snapshot for the misfit scrub. Encrypted D12 with 3 canvases x 30 sections, each holding a
    # display that names 30 people in 6 case lists, plus 30 snapshots (the slice 2 build,
    # `…-slice-2-kit`'s sibling scratch `time_delete.py`): as async, the whole call was the freeze.
    (delete_participant, "encrypted D12, heavy canvas: 1.6s named in no list, 4.1-4.5s named in "
                         "every display — /health worst 1.4s / 4.3s, all on the loop, as async"),
    # #1676 D362 — asked on EVERY participant panel open (and both confirms). Measured by the
    # 2026-11-17c codebase audit on the slice 2 build's heavy canvas, plaintext (3 canvases x 30
    # sections, a display naming 30 people, 30 snapshots; `…-audit-probes/lead/py/`): 4.49 s
    # median (3.98-5.78) as async with its two canvas reads, all on the loop; 0.30 s on a light
    # canvas. Reads the copies once since D362.
    (get_withdrawal_report, "heavy canvas, plaintext: 4.49s (3.98-5.78) on the loop as async, "
                            "two canvas parses; 0.30s light — asked on every panel open"),
    # Row 63 (2026-12-22) — the participant page, in-process on a migrated PLAINTEXT copy of the
    # D12 kit (600,300 turns, 225,000 people, 3.6M codings).
    (get_participant_code_counts, "9.3-9.6s on D12: the comparison's gather over everybody"),
    (get_participant_codes, "0.015s on D12, 0.2s the first time; the page asks the two together"),
    # #1463 D62 — TopRail reads the summary on EVERY project page. Measured by the
    # 2026-11-02e review on the D12 corpus (1.2M turns, nine coders), encrypted, over
    # HTTP: async, the whole call is the freeze; as def, [/health in brackets]. Its
    # document and observation counts are planned from the parent since, but the
    # conversation coded count still visits every coding of the project.
    (get_project_summary, "10.7s alone, 18.9s inside the Overview's load, all on the loop "
                          "[<=15 ms as def]"),
    # #1463 D67 (session B, 2026-11-03) — the Qualitative analysis page's heavy requests. As
    # `async` they ran one after another on the loop, so on the encrypted BES copy the page
    # failed at the client's 30 s limit. Timed alone with curl on encrypted copies (BES:
    # 1.38M codings; D12: 3.6M codings on 1.2M turns); [in brackets] the worst /health over
    # two page loads as def, 595 probes. `list_coders` was in D67's list and stays `async`:
    # 8 ms on both copies once D60 removed its cost (session A) — no measured freeze to pin.
    (code_frequencies, "BES blind 7.5s alone (13.4s before D66's one pass), 10.4-11.0s inside "
                       "the page; D12 24.6s (its conversation arm) [0.19s]"),
    (list_codes, "BES 3.6-3.8s alone, 5.0-5.3s inside the page; D12 66.0s (its usage counts)"),
    (list_categories, "D12 66.4s with include_codes (BES has no categories: 0.014s)"),
    (list_conversations, "D12 12.8s over 900 conversations (BES has none)"),
    (comment_columns, "BES 2.0-2.2s alone, 3.4-3.9s inside the page — the review's last /health "
                      "stall (3.26s) [0.19s]"),
    # #1526 D82 (2026-11-03e) — the Descriptives tab's own request, not in D67's list. Its
    # service timed in-process on a migrated PLAINTEXT copy of scale_review.db's BES:
    # 10.71-10.75s before D80's two clauses, 11.16-11.36s with them, all on the loop as async.
    (source_frequencies, "BES plaintext 10.7s (11.2-11.4s with #1526 D80), service timed alone"),
    # #1527 D89 (2026-11-04) — the Relationships tab's co-occurrence and its CSV run the one
    # streaming tally #1335 measured on the D12 kit's 3.6M codings: the unit-level read
    # 10.4-10.9s, on the loop as async (`multicoder.md`, #1335's bullet). NOT re-measured
    # by #1527, which converted them on that measurement.
    (code_cooccurrence, "D12 kit 10.4-10.9s for the unit-level tally (#1335's measurement)"),
    (export_code_cooccurrence_csv, "the same tally, then the CSV — the two move together"),
    # #1528 D89 (2026-11-04) — the Source Data CSV runs the Descriptives tab's own service,
    # `get_source_frequencies`, measured for `source_frequencies` above (#1526 D82: 10.7s on BES
    # plaintext). NOT re-measured by #1528, which converted it on that measurement.
    (source_frequencies_csv, "the same service as source_frequencies, then the CSV — the two "
                             "move together"),
    # #1539 (1.6.0) — the Quote Board. Its preceding-turn read refused past ~995 quotes, so a
    # large selection 500'd quickly; with the read fixed the board runs to completion. Timed
    # at the call on a READ-ONLY plaintext copy of the D12 corpus (1.2M turns, 60,000 quotes);
    # as `async def` the whole body is the freeze. Before the fix 964 quotes took 16.45s (the
    # old read walked the install) and 4,957 refused.
    (list_quoted_excerpts, "0.54s for 964 quotes, 1.70s for 4,957, 6.68s for 20,045, 19.9s for "
                           "60,000 (the whole project) — D12 copy, at the call (#1539 review)"),
    # ROADMAP row 65 (2026-12-23c) — over HTTP on an ENCRYPTED scratch log of 1,000,000 entries,
    # 8,000 of them merges. A filter that finds little walks the project's whole log.
    (get_audit_trail_page, "0.2-0.35s a page, 0.7-1.2s for a filter that finds little"),
    (list_audit_trail_people, "0.6s, one read of every entry"),
    # #1627 (2026-12-24) — the Data grid's list, at the service on the scale copy's 75,699 GSS
    # records: every one read, by one variable or searched in all 41.
    (get_record_list, "encrypted: 1.1s sorted, 1.0s for a word in most records, 2.1-2.5s for one "
                      "in none; plaintext 0.5s, 0.6s, 1.8s; filtered 0.8s, two filters and a sort 0.95s"),
    # …and what a filter offers for one variable: the same records, one variable's answers counted.
    (get_record_filter, "encrypted: 0.56s for a variable of 75,699 records; plaintext 0.15s"),
]

# 🔴 NOT here, deliberately: `routers/projects.py::delete_project` (#1035) stays
# `async def`. Its delete is ONE transaction holding the write lock 11-27 s on the
# scale corpus; as `def` another session's edit AND a GET whose activity stamp was
# due both 500'd at the 5 s timeout (driven over HTTP, 2026-10-13). On the loop
# every request waits and none fails. Chunked deletes with a marker come first.

# Endpoints that genuinely await I/O and therefore CANNOT take that treatment.
MUST_STAY_ASYNC = [
    (import_dataset, "await _upload_to_csv_text"),
    (append_import, "await _upload_to_csv_text"),
]


@pytest.mark.parametrize("fn,why", MUST_BE_SYNC, ids=lambda v: getattr(v, "__name__", ""))
def test_heavy_synchronous_endpoints_are_declared_sync(fn, why):
    """`async def` here would put seconds of DB work back on the event loop."""
    assert not inspect.iscoroutinefunction(fn), (
        f"{fn.__name__} is `async def` again. It does heavy synchronous work "
        f"({why}) and contains no `await`, so declaring it async runs that work "
        f"ON the event loop — no other request, including the packaged app's "
        f"/health probe, is answered while it runs. Declare it `def`."
    )


@pytest.mark.parametrize("fn,why", MUST_STAY_ASYNC, ids=lambda v: getattr(v, "__name__", ""))
def test_endpoints_that_await_stay_async(fn, why):
    """The other half of #804's question, and the reason it is not "all four"."""
    assert inspect.iscoroutinefunction(fn), (
        f"{fn.__name__} must stay `async def` — it {why}."
    )


def _body_has_await(path: pathlib.Path, name: str) -> bool:
    tree = ast.parse(path.read_text())
    for node in ast.walk(tree):
        if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)) and node.name == name:
            return any(isinstance(n, (ast.Await, ast.AsyncFor, ast.AsyncWith))
                       for n in ast.walk(node))
    raise AssertionError(f"{name} not found in {path.name}")


@pytest.mark.parametrize("fn,_why", MUST_BE_SYNC, ids=lambda v: getattr(v, "__name__", ""))
def test_the_sync_ones_really_have_no_await(fn, _why):
    """The structural half — asserted with a parser, not by reading the source.

    If someone adds real awaitable I/O to one of these, `def` becomes the wrong
    answer and this fails rather than letting the endpoint block on a
    `RuntimeWarning: coroutine was never awaited`.
    """
    path = ROUTERS / (fn.__module__.rsplit(".", 1)[-1] + ".py")
    assert not _body_has_await(path, fn.__name__)


def test_the_await_detector_can_actually_detect_an_await():
    """PREDICATE self-check (#729): a matcher that never fires proves nothing.

    Without this, `_body_has_await` returning a constant `False` would leave
    every assertion above green.
    """
    assert _body_has_await(ROUTERS / "dataset.py", "import_dataset") is True
    assert _body_has_await(ROUTERS / "recode.py", "apply_value_labels_endpoint") is False


# ── The criterion's one blind spot (#837) ────────────────────────────────────
#
# "Does the body contain an `await`?" is what makes this checkable rather than a
# matter of taste — but it answers the question we care about ("does this body
# yield to the loop?") only while every `await` is on real I/O.
#
# `get_row_matrix_csv` was the counter-example, and it hid a 7.1s freeze in
# plain sight: its whole body was `await get_row_matrix(...)`, a call to a
# SIBLING ENDPOINT that itself did no I/O. The await made it look like the one
# shape this file says cannot be converted, so a reader applying the criterion
# would have left it alone forever.
#
# So the criterion is sound only if that coupling does not exist. This scan is
# what keeps it true.

_HTTP_METHODS = {"get", "post", "put", "patch", "delete"}


def _endpoint_names() -> set[str]:
    """Every function in app/routers decorated with a router HTTP method."""
    names: set[str] = set()
    for path in _router_files():
        for node in ast.walk(ast.parse(path.read_text(), filename=str(path))):
            if not isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
                continue
            for dec in node.decorator_list:
                if (
                    isinstance(dec, ast.Call)
                    and isinstance(dec.func, ast.Attribute)
                    and dec.func.attr in _HTTP_METHODS
                ):
                    names.add(node.name)
    return names


def _awaited_endpoint_calls(tree: ast.AST, endpoints: set[str]) -> list[tuple[int, str]]:
    """`await some_endpoint(...)` sites — the shape that breaks the criterion."""
    found = []
    for node in ast.walk(tree):
        if not isinstance(node, ast.Await):
            continue
        call = node.value
        if (
            isinstance(call, ast.Call)
            and isinstance(call.func, ast.Name)
            and call.func.id in endpoints
        ):
            found.append((node.lineno, call.func.id))
    return found


def test_no_endpoint_awaits_another_endpoint():
    """An endpoint calling an endpoint makes `has an await` mean two things.

    If this fails, do NOT satisfy it by leaving the caller async. Either extract
    the shared work into a service both call, or convert the pair together —
    which is what #837 did for `get_row_matrix` / `get_row_matrix_csv`.
    """
    endpoints = _endpoint_names()
    offenders = []
    for path in _router_files():
        tree = ast.parse(path.read_text(), filename=str(path))
        for lineno, name in _awaited_endpoint_calls(tree, endpoints):
            offenders.append(f"{path.name}:{lineno} awaits endpoint {name}()")
    assert offenders == [], (
        "An endpoint awaits another endpoint:\n  "
        + "\n  ".join(offenders)
        + "\nThat makes this file's structural criterion ambiguous — the await is "
        "not I/O, so `must stay async` would be the wrong reading. See the note "
        "above this test."
    )


def test_the_endpoint_scan_found_a_real_population():
    """POPULATION self-check (#729/#730): a walk that finds nothing passes.

    `assert offenders == []` above is the shape that cannot detect its own
    blindness — if `_endpoint_names()` returned an empty set (a moved directory,
    a renamed decorator convention) the scan would be vacuous and green.
    """
    names = _endpoint_names()
    assert len(names) > 250, f"expected the full router surface, found {len(names)}"
    assert "export_datasets_excel" in names
    assert "get_row_matrix" in names


def test_the_awaited_endpoint_detector_can_actually_fire():
    """PREDICATE self-check: the matcher must catch the shape it exists to ban.

    Written against source text rather than a real file, so the control cannot
    be invalidated by fixing the codebase — which is precisely what happened to
    the case it was built from.
    """
    src = "async def caller():\n    return await some_endpoint(1, 2)\n"
    hits = _awaited_endpoint_calls(ast.parse(src), {"some_endpoint"})
    assert hits == [(2, "some_endpoint")]
    # …and does not fire on an await of something that is not an endpoint.
    assert _awaited_endpoint_calls(ast.parse(src), {"unrelated"}) == []
