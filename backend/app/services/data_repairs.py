"""The repairs a database gets whenever this build OPENS one (#1026).

Migrations change the schema; these change DATA that an older build wrote wrongly
or left incomplete. Both are part of bringing a database to this version, and a
database is opened in two places: at startup, and when a restore swaps one in
underneath the running app. Until #1026 only startup ran these, so a restored
backup from before a repair shipped kept the defect until the next relaunch —
statistics computed in between read the unrepaired values.

One list, two callers (`main.py`'s lifespan and `routers/backup.py`'s restore), so
the next repair added here reaches both. Each is idempotent and self-limiting, and
none may fail its caller: startup must still start, and a restore that has already
swapped the files must still say so.

⚠️ **Startup waits for this list** (Electron's `/health` probe is not answered
until the lifespan finishes), so a repair must cost a settled install a few
queries — never a scan of the data. #1069's is gated on column metadata for
exactly that reason; #1799's is one query for the managed columns holding a rule; #1230's walks one index (`audit_entries.project_id`) and
writes only where a read found something; #1546's is one query per kind of edit entry,
returning only the leftovers (200 ms at 100,000 live hand edits, measured), and writes
only what they found; #1313's is one query over the variable-group metrics' stored
results, and the grouping repair's one over the grouped metrics'; #2104's is one query over
the passages of text documents; #2128's asks the database whether it has run; #2183's and #2185's
read the documents' rows and the jottings.
"""

import logging

logger = logging.getLogger(__name__)


def repair_reverse_recodes(session_factory) -> None:
    """One-time idempotent repair of the #578 reverse double-flip.

    Reverse recodes created through the (buggy) Recode Workbench stored flipped
    codes that the backend then re-flipped at apply time, so value_numeric kept
    its forward (un-reversed) value. This rewrites those mappings to forward codes
    and re-applies primaries. Self-terminating: once forward, later runs find
    nothing to do. Bounded (reverse defs are few); never raises.
    """
    from .recode import repair_reverse_recode_mappings

    db = session_factory()
    try:
        repair_reverse_recode_mappings(db)
    except Exception:
        db.rollback()
        logger.exception("Reverse recode repair (#578) failed; skipping")
    finally:
        db.close()


def repair_missing_value_numbers(session_factory) -> None:
    """#1069 — clear the stored number on a cell its column now calls missing.

    #1048 widened the recognized-N/A defaults at READ time; numbers stored under
    the old rule stayed, so the correlation, comparison and export surfaces (which
    read the stored number) disagreed with every text surface about the same
    column. `missing_declaration.realign_undeclared_numbers` owns the rule and why
    it is gated on metadata — a settled install pays a few queries. After the
    reverse-recode repair, which can itself rewrite a primary's numbers. Never
    raises.
    """
    from .missing_declaration import realign_undeclared_numbers

    db = session_factory()
    try:
        changed = realign_undeclared_numbers(db)
        db.commit()
        if changed:
            logger.info(
                "Missing-value repair (#1069): realigned %d column(s) in %d project(s)",
                sum(len(c) for c in changed.values()), len(changed),
            )
    except Exception:
        db.rollback()
        logger.exception("Missing-value repair (#1069) failed; skipping")
    finally:
        db.close()


def repair_tool_column_rules(session_factory) -> None:
    """#1799 — the missing-value rules 1.7.0 wrote onto the participant table's
    score columns.

    1.7.0's bulk missing-values door skipped no tool-maintained column (#1745), and
    nothing has removed what it wrote: every read still applies the rule (a sentinel
    equal to a real score leaves those participants out of every mean) while the R
    CSV ignores it. `participant_dataset.clear_tool_column_rules` owns the rule; the
    gate is its ONE query (managed columns holding a rule), so a settled install pays
    exactly that. Marks the cleared columns' saved results out of date (the
    install-wide form, for the boot path). Never raises.
    """
    from .participant_dataset import clear_tool_column_rules
    from .staleness import mark_metrics_stale_for_columns

    db = session_factory()
    try:
        cleared = clear_tool_column_rules(db)
        if not cleared:
            return
        mark_metrics_stale_for_columns(db, cleared)
        db.commit()
        logger.info(
            "Score-column repair (#1799): cleared the missing-value rules on %d column(s)",
            len(cleared),
        )
    except Exception:
        db.rollback()
        logger.exception("Score-column repair (#1799) failed; skipping")
    finally:
        db.close()


def repair_deleted_project_audit(session_factory) -> None:
    """#1230 — remove the entries an older build left behind when it deleted a project.

    Before #1230 a delete kept them, so the next project given the same id listed them in
    its Excel export. `audit.repair_project_audit_rows` owns the rule (decided without a
    clock); a settled install pays a few indexed queries. Never raises.
    """
    from .audit import repair_project_audit_rows

    db = session_factory()
    try:
        removed = repair_project_audit_rows(db)
        db.commit()
        if removed:
            logger.info("Audit repair (#1230): removed %d entries of deleted projects", removed)
    except Exception:
        db.rollback()
        logger.exception("Audit repair (#1230) failed; skipping")
    finally:
        db.close()


def repair_leftover_audit_words(session_factory) -> None:
    """#1546 (D160) — the edit wording an older build's delete left in the audit trail.

    Before #1546 a conversation, dataset, record or column delete kept its turns' and
    answers' edit entries with their words, where no withdrawal could reach them.
    `deleted_source_audit.repair_leftover_words` owns the rule (it keeps what a live
    row's own history or a merge result's lifetime claims). SQL picks the candidates —
    one query per kind, so a settled install loads no entry — and it writes only what
    they found. Never raises.
    """
    from .deleted_source_audit import repair_leftover_words

    db = session_factory()
    try:
        stripped = repair_leftover_words(db)
        db.commit()
        if stripped:
            logger.info("Audit repair (#1546): stripped the words from %d entries of deleted sources", stripped)
    except Exception:
        db.rollback()
        logger.exception("Audit repair (#1546) failed; skipping")
    finally:
        db.close()


def repair_logged_names(session_factory) -> None:
    """#2091 — the names of people an older build wrote into the audit trail.

    Through 1.9.0 a speaker's role change and a participant's *created* and *updated* entries
    held the name, so one replaced with an ID stayed there and the Excel *Audit Trail* printed
    it. `audit.clear_logged_names` owns the rule; its ONE read is the gate. After a restore it
    clears a backup's. The log says how many, never a name. Never raises.
    """
    from .audit import clear_logged_names

    db = session_factory()
    try:
        cleared = clear_logged_names(db)
        db.commit()
        if cleared:
            logger.info("Audit repair (#2091): cleared the names from %d entries", cleared)
    except Exception:
        db.rollback()
        logger.exception("Audit repair (#2091) failed; skipping")
    finally:
        db.close()


def repair_logged_prose(session_factory) -> None:
    """#2094 — the words of memos and notes an older build wrote into the audit trail.

    Through 1.9.0 each edit logged the whole new text, which outlived the memo and was printed by
    the Excel *Audit Trail*. `audit.clear_logged_prose` owns the rule; its ONE read is the gate.
    After a restore it clears a backup's. The log says how many, never a word. Never raises.
    """
    from .audit import clear_logged_prose

    db = session_factory()
    try:
        cleared = clear_logged_prose(db)
        db.commit()
        if cleared:
            logger.info("Audit repair (#2094): cleared a memo's or a note's words from %d entries", cleared)
    except Exception:
        db.rollback()
        logger.exception("Audit repair (#2094) failed; skipping")
    finally:
        db.close()


def repair_material_rc_keys(session_factory) -> None:
    """#1315 — the Relationships & Comparisons keys an older saver wrote on every tab.

    Strips them from every stored copy of a Descriptives chart and stamps `rc_view`
    on an R&C chart saved without one: the material, each canvas embed's own copy,
    each canvas snapshot. `material_config.normalise_rc_keys` owns the rule;
    `rc_keys_need_repair` is the gate — ONE query over `materials`, so a settled
    install pays exactly that. After a restore it repairs a backup taken before the
    fix. Never raises.
    """
    from .material_config import RcRepairScope, normalise_rc_keys, rc_keys_need_repair

    db = session_factory()
    try:
        if not rc_keys_need_repair(db):
            return
        normalise_rc_keys(db, scope=RcRepairScope.everything())
        db.commit()
    except Exception:
        db.rollback()
        logger.exception("R&C key repair (#1315) failed; skipping")
    finally:
        db.close()


def repair_saved_chart_types(session_factory) -> None:
    """#1823 — a chart saved with its default type stored none, so a Canvas drew another.

    Writes the type the page drew (the material's own `material_type`) into the material,
    each canvas embed's copy and each canvas snapshot.
    `material_config.stamp_drawn_chart_types` owns the rule; `chart_types_need_repair` is
    the gate — ONE query over `materials`. After a restore it repairs a backup taken
    before the fix. Never raises.
    """
    from .material_config import RcRepairScope, chart_types_need_repair, stamp_drawn_chart_types

    db = session_factory()
    try:
        if not chart_types_need_repair(db):
            return
        stamp_drawn_chart_types(db, scope=RcRepairScope.everything())
        db.commit()
    except Exception:
        db.rollback()
        logger.exception("Chart type repair (#1823) failed; skipping")
    finally:
        db.close()


def repair_record_scores(session_factory) -> None:
    """#1313 — record scores and saved tests computed before the own-dataset rule.

    An older build judged a record against every column of a variable group across
    every dataset, so a group over two or more datasets scored almost no one, and
    a saved t-test or ANOVA read a sample the stored scores did not. Nothing marked
    them, so quick compute kept serving them. `metrics.repair_record_score_rule`
    owns the rule; `metrics_lacking_record_score_rule` is the gate — ONE query, and
    it finds nothing once every metric is recomputed or stamped. Marks only, never
    recomputes. After a restore it repairs a backup taken before the fix. Never
    raises.
    """
    from .metrics import metrics_lacking_record_score_rule, repair_record_score_rule

    db = session_factory()
    try:
        metric_ids = metrics_lacking_record_score_rule(db)
        if not metric_ids:
            return
        report = repair_record_score_rule(db, metric_ids)
        db.commit()
        if report.marked_stale or report.tests_marked:
            logger.info(
                "Record-score repair (#1313): %d metric(s) and %d saved test(s) marked out of date",
                len(report.marked_stale), report.tests_marked,
            )
    except Exception:
        db.rollback()
        logger.exception("Record-score repair (#1313) failed; skipping")
    finally:
        db.close()


def repair_grouped_results(session_factory) -> None:
    """Row 62's 3c — grouped results an older build stored, which this one would group differently.

    A variable group's chart by a nominal variable two surveys share drew the first survey only,
    and nothing marked it. `metrics.repair_grouping_rule` owns the rule;
    `metrics_lacking_grouping_rule` is the gate, ONE query that finds nothing once every grouped
    result is recomputed or stamped. Marks only. After a restore it repairs a backup taken before
    the fix. Never raises.
    """
    from .metrics import metrics_lacking_grouping_rule, repair_grouping_rule

    db = session_factory()
    try:
        metric_ids = metrics_lacking_grouping_rule(db)
        if not metric_ids:
            return
        marked = repair_grouping_rule(db, metric_ids)
        db.commit()
        if marked:
            logger.info("Grouping repair: %d grouped metric(s) marked out of date", len(marked))
    except Exception:
        db.rollback()
        logger.exception("Grouping repair failed; skipping")
    finally:
        db.close()


def repair_unused_combined_speakers(session_factory) -> None:
    """#2057 — the "Maria & Sam" a join made, left behind when its turns were separated.

    1.9.0 renamed people and not these, so one can hold a name the researcher replaced, and
    neither a rename nor a withdrawal can tell whose it was.
    `combined_speakers.delete_unused_combined_speakers` owns the rule. ONE query over the
    speakers, with an indexed probe for each unlinked "&" name. It runs at every start, so it
    also takes the ones a join leaves today. The log says how many, never a name. Never raises.
    """
    from .combined_speakers import delete_unused_combined_speakers

    db = session_factory()
    try:
        gone = delete_unused_combined_speakers(db)
        db.commit()
        if gone:
            logger.info("Speaker repair (#2057): removed %d unused joined speaker(s)", len(gone))
    except Exception:
        db.rollback()
        logger.exception("Speaker repair (#2057) failed; skipping")
    finally:
        db.close()


def repair_windows_text(session_factory) -> None:
    """#2104 — the quotation marks and dashes a Windows text document lost at import.

    Through 1.9.0 they were stored as invisible characters. `windows_text_repair` owns the rule
    and reaches the document's quotes on a Canvas too. Its ONE read is the gate: it looks through
    the text documents' passages (0.2 s for 100,000 of them, encrypted). After a restore it
    repairs a backup's. The log says how many, never a word. Never raises.
    """
    from .windows_text_repair import repair_text_documents

    db = session_factory()
    try:
        done = repair_text_documents(db)
        db.commit()
        if done.passages:
            logger.info(
                "Text repair (#2104): %d document(s), %d passage(s), %d canvas section(s), "
                "%d saved version(s)", done.documents, done.passages, done.sections, done.versions)
    except Exception:
        db.rollback()
        logger.exception("Text repair (#2104) failed; skipping")
    finally:
        db.close()


def repair_quote_sources(session_factory) -> None:
    """#2128 — a source's old name under its quotes on a Canvas, in a section or a saved version.

    Through 1.9.0 a rename left it there. `canvas_quote_sources` owns the rule. It reads every
    Canvas ONCE per database and marks it (`PRAGMA user_version`); after that, one short query.
    After #2104's repair, which corrects words this compares. The log says how many, never a name.
    Never raises.
    """
    from .canvas_quote_sources import settle_older_projects

    db = session_factory()
    try:
        done = settle_older_projects(db)
        db.commit()
        if done.sections or done.versions or done.unread:
            logger.info("Quote sources (#2128): %d canvas section(s) and %d saved version(s) corrected, "
                        "%d unread", done.sections, done.versions, done.unread)
    except Exception:
        db.rollback()
        logger.exception("Quote sources (#2128) failed; skipping")
    finally:
        db.close()


def repair_kept_names(session_factory) -> None:
    """#2183, #2185 — a replaced name in a document's file name and in where a jotting was made, and
    the jottings already made into memos.

    `kept_names` owns the rule. Its reads are of two small tables. The log says how many, never a
    name. Never raises.
    """
    from .kept_names import settle

    db = session_factory()
    try:
        done = settle(db)
        db.commit()
        if done.file_names or done.places or done.converted:
            logger.info("Kept names (#2183, #2185): %d document file name(s) and %d jotting place(s) "
                        "corrected, %d converted jotting(s) removed",
                        done.file_names, done.places, done.converted)
    except Exception:
        db.rollback()
        logger.exception("Kept names (#2183, #2185) failed; skipping")
    finally:
        db.close()


def repair_chart_names(session_factory) -> None:
    """#2248 — a renamed dataset's old name in the names the app gave saved charts, and over those
    charts on a Canvas.

    `chart_names` owns the rule. It reads the saved charts, and the Canvases of a project only where a
    chart's name changed. After #2128's, which writes the same sections. The log says how many, never a
    name. Never raises.
    """
    from ..models.materials import MaterialCollection
    from .canvas_quote_sources import settle_chart_names

    db = session_factory()
    try:
        done = sum(settle_chart_names(db, project_id) for (project_id,) in db.query(
            MaterialCollection.project_id).distinct().all())
        db.commit()
        if done:
            logger.info("Chart names (#2248): %d saved chart(s) corrected", done)
    except Exception:
        db.rollback()
        logger.exception("Chart names (#2248) failed; skipping")
    finally:
        db.close()


def run_data_repairs(session_factory) -> None:
    """Every repair, in order. Blocking, so an async caller runs it in a worker thread.

    The last one, the lengths of recordings, opens files. It runs here for a restore only: at a
    start `main.py` runs it beside the app, which nobody waits for (#2195)."""
    from .media_backfill import run_media_duration_backfill

    repair_reverse_recodes(session_factory)
    repair_missing_value_numbers(session_factory)
    repair_tool_column_rules(session_factory)
    repair_deleted_project_audit(session_factory)
    repair_leftover_audit_words(session_factory)
    repair_logged_names(session_factory)
    repair_logged_prose(session_factory)
    repair_material_rc_keys(session_factory)
    repair_saved_chart_types(session_factory)
    repair_record_scores(session_factory)
    repair_grouped_results(session_factory)
    repair_unused_combined_speakers(session_factory)
    repair_windows_text(session_factory)
    repair_quote_sources(session_factory)
    repair_kept_names(session_factory)
    repair_chart_names(session_factory)
    run_media_duration_backfill(session_factory)
