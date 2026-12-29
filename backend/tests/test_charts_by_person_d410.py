"""A saved chart grouped by a variable of the participant table (ROADMAP row 62, session 3c; D410).

A chart's numbers are STORED, and served until something marks them. So beside the comparison's
rules (`test_people_grouping_d410.py`: the right people in each group, who is left out, nobody
twice) there is one more claim: every door that links a record to a person, or unlinks it, says
the chart is out of date. And a result stored by an older build is found and marked.
"""
import asyncio
import io
import json
import logging
import re
import subprocess
import zipfile

import pytest
from openpyxl import load_workbook
from scipy import stats

from app.models.analysis_domain import AnalysisDomainMember
from app.models.dataset import ColumnType, DatasetColumn, DatasetRow
from app.models.materials import Material, MaterialCollection
from app.models.metric import ComputedResult, MetricDefinition
from app.models.statistical_test import StatisticalTest
from app.models.user import User
from app.routers import metrics as door
from app.routers.dataset import (
    bulk_link_participants, link_by_column, link_participant, update_column_header,
)
from app.routers.export_excel import export_datasets_excel
from app.routers.export_r import export_r_data
from app.routers.participants import delete_participant, link_dataset_row, unlink_dataset_row
from app.schemas.dataset import (
    BulkLinkItem, BulkLinkRequest, ColumnHeaderUpdate, LinkByColumnRequest, LinkParticipantRequest,
)
from app.schemas.metric import QuickComputeRequest, QuickComputeSource
from app.schemas.participant import LinkDatasetRowRequest, UnlinkDatasetRowRequest
from app.services import metrics as mx
from app.services.comparisons import TEST_OMITTED_CSV_TEXT
from app.services.participant_scores import refresh_participant_dataset
from app.services.people_grouping import left_out_note
from app.services.statistical_tests import compute_statistical_test
from app.services.undefined_stats import NO_GROUP_VALUES, PEOPLE_COUNTED_TWICE
from app.services.withdrawal_redaction import apply_withdrawal
from tests import r_support
from tests.test_code_variables import SAM
from tests.test_compare_by_any_category_2026 import KINDS, Survey
from tests.test_export_r_roundtrip import _export_zip_bytes
from tests.test_people_grouping_d410 import needs_r


class Charts(Survey):
    def chart(self, source, by=None, by2=None, kind="mean", group=False, **cfg):
        m = self.add(MetricDefinition(
            project_id=self.pid, name="Chart", metric_type=kind, config=json.dumps(cfg),
            input_source_type="dataset_domain" if group else "dataset_column", input_source_id=source,
            grouping_column_id=by or self.by_trust, grouping_column_id_2=by2, grouping_mode="column",
            origin="human", stale=True))
        return self.compute(m)

    def compute(self, m):
        mx.compute_metric(self.db, m)
        self.db.commit()
        return m

    def results(self, m):
        return self.db.query(ComputedResult).filter_by(metric_definition_id=m.id).all()

    def n(self, m):
        return {r.group_value: r.valid_n for r in self.results(m)}

    def means(self, m):
        return {r.group_value: json.loads(r.result_data)["mean"] for r in self.results(m)}

    def wire(self, m, **kw):
        return door._build_metric_response(m, self.db, **kw)

    def me(self):
        return self.db.get(User, 1)

    def test(self, m, kind="independent_t_test"):
        t = self.add(StatisticalTest(project_id=self.pid, test_type=kind, config="{}",
                                     target_type="metric_definition", target_id=m.id))
        t.result_data, t.stale = json.dumps(compute_statistical_test(self.db, t)), False
        self.db.commit()
        return t


def _mean(xs):
    return round(sum(xs) / len(xs), mx.STATS_PRECISION)


class TestWhoIsInEachGroup:
    def test_a_survey_takes_its_peoples_answers(self, db_session):
        s = Charts(db_session)
        m = s.chart(s.sheet("Before").score.id)
        scores = [s.score(i) for i in range(20)]          # the oracle: split by hand
        assert s.means(m) == {"Applied": _mean(scores[1::2]), "Not applied": _mean(scores[0::2])}
        assert s.wire(m).left_out.records == 0 and s.wire(m).unavailable_reason is None

    def test_who_is_left_out_is_counted_by_reason_and_named(self, db_session):
        s = Charts(db_session, unfinished=4)
        m = s.chart(s.sheet("Before", strangers=3).score.id)
        assert {g: n for g, n in s.n(m).items() if g} == {"Applied": 8, "Not applied": 8}
        assert s.wire(m).left_out.model_dump() == {
            "records": 7, "of": 23, "not_linked": 3, "no_value": 4,
            "variables": ["Trust (code)"], "by_code": True}

    def test_the_count_is_the_comparisons_own(self, db_session):
        s = Charts(db_session, unfinished=4)
        ds = s.sheet("Before", strangers=3)
        assert s.wire(s.chart(ds.score.id)).left_out.model_dump() == s.compare([ds.score])["left_out"]

    def test_a_record_that_did_not_answer_the_question_is_not_counted(self, db_session):
        """The count goes beside the chart's n, so both are over the same records."""
        s = Charts(db_session, unfinished=4)
        ds = s.sheet("Before", strangers=2)
        for k in (0, 5, 20):                              # unfinished, finished, a stranger
            s.db.query(mx.DatasetValue).filter_by(
                row_id=ds.records[k].id, column_id=ds.score.id).one().value_numeric = None
        s.db.commit()
        m = s.chart(ds.score.id)
        out = s.wire(m).left_out
        assert (out.records, out.of, out.not_linked, out.no_value) == (4, 19, 1, 3)
        assert out.of - out.records == sum(n for g, n in s.n(m).items() if g)

    @pytest.mark.parametrize("kind, cfg", [
        ("mean", {}), ("frequency_distribution", {}),
        ("proportion", {"mode": "numeric", "operator": ">=", "threshold_numeric": 3.5}),
        ("proportion", {"mode": "values", "threshold_values": ["3.5"]})])
    def test_for_every_kind_of_chart_the_count_is_what_its_n_leaves(self, db_session, kind, cfg):
        s = Charts(db_session, unfinished=5)
        ds = s.sheet("Before", strangers=2)
        s.db.query(mx.DatasetValue).filter_by(
            row_id=ds.records[1].id, column_id=ds.score.id).one().value_numeric = None
        s.db.commit()
        m = s.chart(ds.score.id, kind=kind, **cfg)
        out, n = s.wire(m).left_out, s.n(m)
        assert out.records == n[None] and out.of == sum(n.values())

    def test_an_excluded_answer_is_not_a_record_left_out(self, db_session):
        s = Charts(db_session, unfinished=4)
        ds = s.sheet("Before")
        m = s.chart(ds.score.id)
        m.exclude_values = json.dumps([str(s.score(0))])
        out = s.wire(s.compute(m)).left_out
        assert out.of == 20 - sum(s.score(i) == s.score(0) for i in range(20))

    def test_the_second_variable_leaves_out_as_the_first_does(self, db_session):
        s = Charts(db_session, unfinished=8)
        ds = s.sheet("Before", strangers=2)
        school = s.words(ds, "School", lambda k: "North" if k % 4 < 2 else "South")
        first, second = s.chart(ds.score.id, by2=school), s.chart(ds.score.id, by=school, by2=s.by_trust)
        swapped = {" · ".join(reversed(g.split(" · "))) if g else g: n for g, n in s.n(first).items()}
        assert swapped == s.n(second) and len(swapped) == 5
        assert s.wire(first).left_out.variables == ["Trust (code)", "School"]
        assert s.wire(second).left_out.variables == ["School", "Trust (code)"]
        assert s.wire(first).left_out.records == s.wire(second).left_out.records == 10

    def test_the_variables_are_named_as_they_are_named_now(self, db_session):
        s = Charts(db_session, unfinished=2)
        m = s.chart(s.sheet("Before").score.id)
        s.db.get(DatasetColumn, s.by_trust).column_name = "Trusts us"
        s.db.commit()
        assert s.wire(m).left_out.variables == ["Trusts us"]

    def test_the_answer_names_what_its_groups_are_of(self, db_session):
        """*Applied* and *Not applied* do not say of which code, and a chart's picture travels alone."""
        s = Charts(db_session, unfinished=2)
        ds = s.sheet("Before")
        school = s.words(ds, "School", lambda k: "North" if k < 12 else "South")
        assert s.wire(s.chart(ds.score.id)).grouping_names == ["Trust (code)"]
        assert s.wire(s.chart(ds.score.id, by=school)).grouping_names == ["School"]
        both = s.chart(ds.score.id, by=school, by2=s.by_trust)
        assert s.wire(both).grouping_names == ["School", "Trust (code)"]
        # A variable the blind viewer's menu already names: its numbers are withheld, not its name.
        assert s.wire(both, withheld=True).grouping_names == ["School", "Trust (code)"]
        s.db.get(DatasetColumn, school).column_name = "Campus"
        s.db.commit()
        assert s.wire(both).grouping_names == ["Campus", "Trust (code)"]

    def test_a_chart_no_variable_groups_names_none(self, db_session):
        s = Charts(db_session)
        ds = s.sheet("Before")
        for mode, source, kind in ((None, ds.score.id, "dataset_column"), ("dataset", s.both(ds), "dataset_domain")):
            m = s.add(MetricDefinition(project_id=s.pid, name="Plain", metric_type="mean", config="{}",
                                       input_source_type=kind, input_source_id=source, origin="human",
                                       grouping_mode=mode, stale=True))
            assert s.wire(s.compute(m)).grouping_names == []

    def test_a_grouping_variable_since_deleted_is_not_named(self, db_session):
        s = Charts(db_session)
        m = s.chart(s.sheet("Before").score.id)
        m.grouping_column_id = 987654
        assert s.wire(m).grouping_names == []

    def test_inside_the_participant_table_a_code_leaves_out_and_their_own_variable_does_not(self, db_session):
        s = Charts(db_session, unfinished=4)
        role = s.role(lambda who: "Lead" if who[0] == "P" and who < "P10" else None)
        by_code, by_role = s.chart(role, kind="frequency_distribution"), s.chart(
            s.by_trust, by=role, kind="frequency_distribution")
        assert s.wire(by_code).left_out.no_value == 4 and s.wire(by_code).left_out.not_linked == 0
        assert s.wire(by_role).left_out is None

    def test_a_chart_by_the_surveys_own_variable_says_nothing_new(self, db_session):
        s = Charts(db_session, unfinished=4)
        ds = s.sheet("Before")
        school = s.words(ds, "School", lambda k: "North" if k < 12 else None)
        m = s.chart(ds.score.id, by=school)
        assert s.n(m) == {"North": 12, None: 8}
        assert s.wire(m).left_out is None and s.wire(m).unavailable_reason is None


class TestNoGroupToDraw:
    def test_nobody_finished_is_said_and_is_not_an_ungrouped_chart(self, db_session):
        s = Charts(db_session, unfinished=20)
        m = s.chart(s.sheet("Before").score.id)
        assert s.n(m) == {None: 20}                       # what drew as one ordinary bar
        assert s.wire(m).unavailable_reason == NO_GROUP_VALUES
        assert s.wire(m).left_out.no_value == 20

    def test_the_same_for_a_surveys_own_empty_variable(self, db_session):
        s = Charts(db_session)
        ds = s.sheet("Before")
        assert s.wire(s.chart(ds.score.id, by=s.words(ds, "School", lambda k: None))).unavailable_reason \
            == NO_GROUP_VALUES

    def test_an_ungrouped_chart_and_one_by_dataset_have_no_such_reason(self, db_session):
        s = Charts(db_session)
        ds = s.sheet("Before")
        for by, mode, source, kind in ((None, None, ds.score.id, "dataset_column"),
                                       (None, "dataset", s.both(ds), "dataset_domain")):
            m = s.add(MetricDefinition(project_id=s.pid, name="Plain", metric_type="mean", config="{}",
                                       input_source_type=kind, input_source_id=source, origin="human",
                                       grouping_column_id=by, grouping_mode=mode, stale=True))
            s.compute(m)
            assert (s.wire(m).unavailable_reason, s.wire(m).left_out) == (None, None)

    def test_a_blind_viewer_is_told_neither(self, db_session):
        s = Charts(db_session, unfinished=20)
        m = s.chart(s.sheet("Before").score.id)
        out = asyncio.run(door.get_metric(s.pid, m.id, user=s.me(), db=s.db, coder_ids=str(SAM)))
        assert out.withheld_while_blind and out.results == []
        assert (out.unavailable_reason, out.left_out) == (None, None)

    def test_the_client_has_a_sentence_for_each_reason_and_for_no_other(self, db_session):
        """A reason in one language only draws an empty chart, or says nothing. Both halves are read."""
        import re
        from pathlib import Path
        from app.services.undefined_stats import NO_GROUPS_REASONS
        text = (Path(__file__).resolve().parents[2] / "frontend/src/lib/chart-groups.ts").read_text(encoding="utf-8")
        union = re.search(r"export type NoGroupsReason = ([^\n]+)", text)
        assert union and set(re.findall(r"'([a-z_]+)'", union.group(1))) == NO_GROUPS_REASONS
        # Each of the client's two tables is checked by the compiler against that union.
        assert text.count("satisfies Record<NoGroupsReason,") == 2
        # And the server sends no other: the function names no third constant.
        source = Path(mx.__file__).read_text(encoding="utf-8")
        body = source[source.index("def groups_of_a_result("):]
        body = body[:body.index("\ndef ", 1)]
        assert set(re.findall(r"reason = ([A-Z_]{2,})\b", body)) == {"NO_GROUP_VALUES", "PEOPLE_COUNTED_TWICE"}
        assert NO_GROUPS_REASONS == {NO_GROUP_VALUES, "people_counted_twice"}

    def test_a_files_own_json_cannot_break_the_answer(self, db_session):
        s = Charts(db_session)
        m = s.chart(s.sheet("Before").score.id)
        for bad in ('{"mean": 1, "left_out": {"records": "x"}}', '{"left_out": 3}', '[1]'):
            for r in s.results(m):
                r.result_data = bad
            assert mx.groups_of_a_result(s.db, m, s.results(m)).left_out is None


    def test_a_variable_group_with_nothing_in_it_is_no_error(self, db_session):
        s = Charts(db_session)
        both = s.both(s.sheet("Before"))
        s.db.query(AnalysisDomainMember).filter_by(domain_id=both).delete()
        s.db.commit()
        assert s.results(s.chart(both, group=True)) == []


class TestNobodyIsCountedTwice:
    def test_two_surveys_of_the_same_people_are_refused(self, db_session):
        s = Charts(db_session)
        m = s.chart(s.both(s.sheet("Before"), s.sheet("After")), group=True)
        [only] = s.results(m)
        data = json.loads(only.result_data)
        assert (only.group_value, only.valid_n, only.total_n, data["mean"]) == (None, 0, 40, None)
        assert data["undefined_reason"] == PEOPLE_COUNTED_TWICE
        assert s.wire(m).unavailable_reason == PEOPLE_COUNTED_TWICE and s.wire(m).left_out is None
        assert m.stale is False                            # stored, so it is not worked out again

    @pytest.mark.parametrize("kind, cfg", [("frequency_distribution", {}), ("proportion", {
        "mode": "numeric", "operator": ">=", "threshold_numeric": 3.5})])
    def test_in_every_kind_of_chart(self, db_session, kind, cfg):
        s = Charts(db_session)
        m = s.chart(s.both(s.sheet("Before"), s.sheet("After")), group=True, kind=kind, **cfg)
        assert s.n(m) == {None: 0} and s.wire(m).unavailable_reason == PEOPLE_COUNTED_TWICE

    def test_its_saved_test_is_refused_in_the_comparisons_words(self, db_session):
        s = Charts(db_session)
        m = s.chart(s.both(s.sheet("Before"), s.sheet("After")), group=True)
        with pytest.raises(ValueError) as said:
            s.test(m)
        assert str(said.value) == TEST_OMITTED_CSV_TEXT[PEOPLE_COUNTED_TWICE]

    def test_the_groups_own_records_keep_their_scores(self, db_session):
        s = Charts(db_session)
        m = s.chart(s.both(s.sheet("Before"), s.sheet("After")), group=True)
        assert db_session.query(mx.RowScore).filter_by(metric_definition_id=m.id).count() == 40

    def test_two_surveys_of_different_people_are_drawn(self, db_session):
        s = Charts(db_session)
        both = s.both(s.sheet("Before", who=range(10)), s.sheet("After", who=range(10, 20)))
        assert s.n(s.chart(both, group=True)) == {"Applied": 10, "Not applied": 10}

    def test_a_person_with_no_group_twice_is_nobody_counted_twice(self, db_session):
        s = Charts(db_session, unfinished=1)
        both = s.both(s.sheet("Before", who=range(0, 10)), s.sheet("After", who=[0, *range(10, 20)]))
        m = s.chart(both, group=True)
        assert s.n(m) == {"Applied": 10, "Not applied": 9, None: 2}

    def test_one_survey_of_the_group_alone_is_drawn(self, db_session):
        """*Show individual variables* asks for each item's own columns."""
        s = Charts(db_session)
        before = s.sheet("Before")
        both = s.both(before, s.sheet("After"))
        m = s.chart(both, group=True, decompose_column_ids=[before.score.id])
        assert s.n(m) == {"Applied": 10, "Not applied": 10}


class TestTheSavedTest:
    def test_it_reads_the_same_people(self, db_session):
        s = Charts(db_session, unfinished=4)
        m = s.chart(s.sheet("Before", strangers=3).score.id)
        out = json.loads(s.test(m).result_data)
        scores = [s.score(i) for i in range(4, 20)]
        t = stats.ttest_ind(scores[1::2], scores[0::2], equal_var=False)
        assert out["p_value"] == pytest.approx(t.pvalue, abs=1e-4)
        assert (out["group1_n"], out["group2_n"]) == (8, 8)


class TestThePersonsAnswerAndNotANameAlike:
    """The participant table's *Role* and the survey's own *Role* are two variables."""

    def _two_roles(self, db):
        s = Charts(db)
        ds = s.sheet("Before")
        role = s.role(lambda who: None if who[0] != "P" else "Lead" if int(who[1:]) < 10 else "Staff")
        own = s.words(ds, "Role", lambda k: "Lead" if k < 4 else "Staff")
        for c in (role, own):
            db.get(DatasetColumn, c).column_type = ColumnType.DEMOGRAPHIC
        db.commit()
        return s, ds, role, own

    def test_a_variable_group_and_its_variable_agree_with_the_comparison(self, db_session):
        s, ds, role, own = self._two_roles(db_session)
        group = s.both(ds)
        expected = {"Lead": 10, "Staff": 10}
        assert s.n(s.chart(ds.score.id, by=role)) == s.n(s.chart(group, by=role, group=True)) == expected
        assert {g["group"]: g["n"] for g in s.compare(doms=[group], by=role)["rows"][0]["group_stats"]} \
            == expected
        assert s.n(s.chart(group, by=own, group=True)) == {"Lead": 4, "Staff": 16}

    def test_so_the_surveys_own_is_not_what_the_chart_reads(self, db_session):
        s, ds, role, own = self._two_roles(db_session)
        m = s.chart(s.both(ds), by=role, group=True)
        assert mx.effective_grouping_column_ids(db_session, m) == {role}


class TestTwoSurveysOneSharedVariable:
    """*Group by* offers a nominal variable two surveys share (then *Shared demographics*); the server paired
    demographic ones only and dropped the second survey (in 1.9.0: 20 of 40 records drawn)."""

    def _surveys(self, db, kind, second_kind=None):
        s = Charts(db)
        a, b = s.sheet("Before"), s.sheet("After")
        ids = [s.words(ds, "School", lambda k: "North" if k % 2 else "South") for ds in (a, b)]
        for c, t in zip(ids, (kind, second_kind or kind)):
            db.get(DatasetColumn, c).column_type = t
        db.commit()
        return s, s.both(a, b), ids

    @pytest.mark.parametrize("kinds", [
        (ColumnType.NOMINAL, None), (ColumnType.DEMOGRAPHIC, None),
        (ColumnType.DEMOGRAPHIC, ColumnType.NOMINAL), (ColumnType.NOMINAL, ColumnType.DEMOGRAPHIC)])
    def test_both_surveys_are_drawn(self, db_session, kinds):
        s, group, ids = self._surveys(db_session, *kinds)
        assert [s.n(s.chart(group, by=c, group=True)) for c in ids] == [{"North": 20, "South": 20}] * 2

    def test_and_every_variable_the_menu_pairs_is_paired(self, db_session):
        s, group, ids = self._surveys(db_session, ColumnType.NOMINAL)
        menu = asyncio.run(door.get_analysis_columns(s.pid, user=s.me(), db=s.db)).demographics
        assert {d.id for d in menu} >= set(ids)

    def test_what_makes_or_ends_the_pair_marks_the_chart(self, db_session):
        """A short name is what the pairing reads: no cell moves, and the groups do (#1168 door 8).
        A derived or computed variable has none when it is made, so this door is where it joins."""
        s, group, ids = self._surveys(db_session, ColumnType.NOMINAL)
        after = db_session.get(DatasetColumn, ids[1]).dataset_id
        m = s.chart(group, by=ids[0], group=True)
        def change(**kw):
            asyncio.run(update_column_header(project_id=s.pid, dataset_id=after, column_id=ids[1],
                                      req=ColumnHeaderUpdate(**kw), user=s.me(), db=s.db))
            db_session.expire_all()
            marked = m.stale
            return marked, {g for g in s.n(s.compute(m)) if g is None}
        assert change(column_name="Town") == (True, {None})
        assert change(column_name="School") == (True, set())
        assert change(column_name="School") == (False, set())

    def test_a_type_the_menu_does_not_offer_is_not_paired(self, db_session):
        s, group, ids = self._surveys(db_session, ColumnType.NOMINAL, ColumnType.ORDINAL)
        assert s.n(s.chart(group, by=ids[0], group=True)) == {"North": 10, "South": 10, None: 20}

    def test_of_two_of_one_name_the_demographic_is_taken(self, db_session):
        """What 1.9.0 chose, so no chart that was right moves."""
        s, group, ids = self._surveys(db_session, ColumnType.DEMOGRAPHIC)
        after = db_session.get(DatasetColumn, ids[1]).dataset
        after.records = db_session.query(DatasetRow).filter_by(dataset_id=after.id).order_by(DatasetRow.id).all()
        s.words(after, "school", lambda k: "Elsewhere")
        twin = db_session.query(DatasetColumn).filter_by(column_name="school").one()
        twin.column_type, db_session.get(DatasetColumn, ids[1]).column_type = (
            ColumnType.DEMOGRAPHIC, ColumnType.NOMINAL)
        db_session.commit()
        assert s.n(s.chart(group, by=ids[0], group=True)) == {"North": 10, "South": 10, "Elsewhere": 20}


class TestEveryLinkingDoorSaysSo:
    """Each door, run: what the chart showed, whether it is marked, and the test saved on it."""

    def _ready(self, db, **kw):
        s = Charts(db, **kw)
        ds, other = s.sheet("Before"), s.sheet("Other")
        s.ds = ds
        s.ids = s.words(ds, "ID", lambda k: f"P{k:02}")
        db.get(DatasetColumn, s.ids).column_type = ColumnType.IDENTIFIER
        school = s.words(ds, "School", lambda k: "North" if k % 4 < 2 else "South")
        s.m = s.chart(ds.score.id)
        s.t = s.test(s.m)
        s.crossed = s.chart(ds.score.id, by=school, by2=s.by_trust)
        s.grouped = s.chart(s.both(ds), group=True)
        s.still = [s.chart(other.score.id), s.chart(ds.score.id, by=school),
                   s.chart(ds.score.id, by=school, kind="frequency_distribution")]
        db.commit()
        return s

    def _unlink(self, s, k):
        asyncio.run(unlink_dataset_row(
            project_id=s.pid, participant_id=s.folk[k][0].id,
            req=UnlinkDatasetRowRequest(row_id=s.ds.records[k].id), user=s.me(), db=s.db))

    def _check(self, s, applied, others=True):
        s.db.expire_all()
        assert s.m.stale and s.t.stale and s.crossed.stale and s.grouped.stale
        if others:
            assert [m.stale for m in s.still] == [False] * 3   # what a link cannot move (#1149)
        assert s.n(s.compute(s.m)).get("Applied") == applied

    def _settle(self, s):
        for m in (s.m, s.crossed, s.grouped):
            s.compute(m)
        s.t.stale = False
        s.db.commit()

    def test_unlinking_on_the_participants_page_and_linking_again(self, db_session):
        s = self._ready(db_session)
        self._unlink(s, 1)
        self._check(s, 9)
        self._settle(s)
        asyncio.run(link_dataset_row(
            project_id=s.pid, participant_id=s.folk[1][0].id,
            req=LinkDatasetRowRequest(dataset_id=s.ds.id, row_id=s.ds.records[1].id), user=s.me(), db=s.db))
        self._check(s, 10)

    def test_the_data_views_one_link(self, db_session):
        s = self._ready(db_session)
        def put(person):
            asyncio.run(link_participant(
                project_id=s.pid, dataset_id=s.ds.id, row_id=s.ds.records[1].id,
                req=LinkParticipantRequest(participant_id=person), user=s.me(), db=s.db))
        put(s.folk[1][0].id)                               # the link it has: nothing moved
        s.db.expire_all()
        assert not s.m.stale
        put(None)
        self._check(s, 9)

    def test_the_data_views_many(self, db_session):
        s = self._ready(db_session)
        asyncio.run(bulk_link_participants(
            project_id=s.pid, dataset_id=s.ds.id, user=s.me(), db=s.db,
            req=BulkLinkRequest(links=[BulkLinkItem(row_id=s.ds.records[k].id, participant_id=None)
                                       for k in (1, 3)])))
        self._check(s, 8)

    def test_linking_by_an_id_column(self, db_session):
        s = self._ready(db_session)
        self._unlink(s, 1)
        self._settle(s)
        link_by_column(project_id=s.pid, dataset_id=s.ds.id, user=s.me(), db=s.db,
                       payload=LinkByColumnRequest(column_id=s.ids))
        self._check(s, 10)

    def test_deleting_a_participant(self, db_session):
        """The sixth: the record stays, linked to nobody. 8 people were shown where 7 were left."""
        s = self._ready(db_session)
        delete_participant(project_id=s.pid, participant_id=s.folk[5][0].id, user=s.me(), db=s.db)
        self._check(s, 9, others=False)

    def test_a_participant_in_no_survey_marks_nothing(self, db_session):
        s = self._ready(db_session)
        for row in db_session.query(DatasetRow).filter(
                DatasetRow.participant_id == s.folk[5][0].id, DatasetRow.dataset_id != s.people_table.id):
            row.participant_id = None
        db_session.commit()
        delete_participant(project_id=s.pid, participant_id=s.folk[5][0].id, user=s.me(), db=s.db)
        db_session.expire_all()
        assert not s.m.stale and not s.t.stale

    def test_a_withdrawal(self, db_session):
        s = self._ready(db_session)
        apply_withdrawal(db_session, s.folk[5][0])        # the door's own step, after its backup
        db_session.commit()
        self._check(s, 9, others=False)

    def test_a_refresh_after_a_mark_is_taken_off(self, db_session):
        """Not a link: the participant table's own cells move, and the marker for those reaches it."""
        s = self._ready(db_session)
        s.put(s.trust, unmark=[s.folk[1][1]])
        refresh_participant_dataset(db_session, s.pid)
        db_session.commit()
        self._check(s, 9, others=False)


class TestResultsAnOlderBuildStored:
    def _older(self, s, *metrics):
        """As 1.9.0 wrote them: no stamp, nothing about who is left out."""
        for m in metrics:
            for r in s.results(m):
                data = json.loads(r.result_data)
                data.pop(mx.GROUPING_RULE_KEY), data.pop(mx.LEFT_OUT_KEY, None)
                r.result_data = json.dumps(data)
        s.db.commit()

    def _repair(self, s):
        marked = mx.repair_grouping_rule(s.db, mx.metrics_lacking_grouping_rule(s.db))
        s.db.commit()
        return marked

    def test_what_would_move_is_marked_and_the_rest_is_left_alone(self, db_session):
        s = Charts(db_session)
        a, b = s.sheet("Before"), s.sheet("After")
        shared = [s.words(d, "School", lambda k: "North" if k % 2 else "South") for d in (a, b)]
        town = [s.words(d, "Town", lambda k: "Big" if k % 2 else "Small") for d in (a, b)]
        for c in town:
            db_session.get(DatasetColumn, c).column_type = ColumnType.DEMOGRAPHIC
        db_session.commit()
        both = s.both(a, b)
        by_person, by_shared = s.chart(a.score.id), s.chart(both, by=shared[0], group=True)
        t = s.test(by_shared)
        right = [s.chart(a.score.id, by=shared[0]), s.chart(both, by=town[0], group=True),
                 s.chart(s.by_trust, kind="frequency_distribution")]
        numbers = [(s.n(m), s.means(m)) for m in right[:2]]
        self._older(s, by_person, by_shared, *right)
        assert mx.metrics_lacking_grouping_rule(db_session) == sorted(
            m.id for m in (by_person, by_shared, *right))
        assert self._repair(s) == sorted([by_person.id, by_shared.id])
        db_session.expire_all()
        assert by_person.stale and by_shared.stale and t.stale
        assert not any(m.stale for m in right)
        assert [(s.n(m), s.means(m)) for m in right[:2]] == numbers
        assert mx.metrics_lacking_grouping_rule(db_session) == []   # and it goes quiet

    def test_a_result_that_cannot_be_read_is_marked(self, db_session):
        s = Charts(db_session)
        ds = s.sheet("Before")
        m = s.chart(ds.score.id, by=s.words(ds, "School", lambda k: "North"))
        s.results(m)[0].result_data = "not json"
        db_session.commit()
        assert self._repair(s) == [m.id]

    def test_a_chart_this_build_wrote_is_never_asked_about(self, db_session):
        s = Charts(db_session)
        ds = s.sheet("Before")
        both = s.both(ds, s.sheet("After"))
        s.chart(ds.score.id), s.chart(both, group=True)
        s.compute(s.add(MetricDefinition(project_id=s.pid, name="By dataset", metric_type="mean", config="{}",
                                         input_source_type="dataset_domain", input_source_id=both,
                                         grouping_mode="dataset", origin="human", stale=True)))
        assert mx.metrics_lacking_grouping_rule(db_session) == []

    def test_startup_and_a_restore_run_it(self, db_session, caplog):
        from app.services import data_repairs
        s = Charts(db_session)
        m = s.chart(s.sheet("Before").score.id)
        self._older(s, m)

        class Open:
            def __getattr__(self, name):
                return (lambda: None) if name == "close" else getattr(db_session, name)
        with caplog.at_level(logging.INFO):
            data_repairs.repair_grouped_results(Open)
        db_session.expire_all()
        assert m.stale and "1 grouped metric(s) marked out of date" in caplog.text
        import inspect
        assert "repair_grouped_results(session_factory)" in inspect.getsource(data_repairs.run_data_repairs)


class TestTheWorkbook:
    def _rows(self, s):
        async def read():
            resp = export_datasets_excel(project_id=s.pid, user=s.me(), db=s.db)
            return b"".join([c async for c in resp.body_iterator])
        sheet = load_workbook(io.BytesIO(asyncio.run(read())))["Grouped Metrics"]
        head, *rows = sheet.iter_rows(values_only=True)
        return [dict(zip(head, r)) for r in rows]

    def test_nobody_left_out_is_a_group_and_the_note_counts_them(self, db_session):
        s = Charts(db_session, unfinished=4)
        m = s.chart(s.sheet("Before", strangers=3).score.id)
        rows = self._rows(s)
        assert {r["Group Value"]: r["Valid N"] for r in rows} == {"Applied": 8, "Not applied": 8}
        assert [r["Note"] for r in rows] == [left_out_note(s.wire(m).left_out.model_dump()), None]
        assert rows[0]["Note"].startswith("7 of 23 records are in no group and left out:")

    def test_where_nobody_is_left_one_row_with_no_number_says_so(self, db_session):
        s = Charts(db_session, unfinished=20)
        s.chart(s.sheet("Before").score.id)
        [row] = self._rows(s)
        assert (row["Group Value"], row["Value"], row["Valid N"]) == (None, None, None)
        assert row["Note"].startswith("20 of 20 records are in no group")

    def test_a_refused_one_says_why(self, db_session):
        s = Charts(db_session)
        s.chart(s.both(s.sheet("Before"), s.sheet("After")), group=True)
        [row] = [r for r in self._rows(s) if r["Group By"]]
        assert (row["Group Value"], row["Value"], row["Valid N"]) == (None, None, None)
        assert row["Note"] == TEST_OMITTED_CSV_TEXT[PEOPLE_COUNTED_TWICE]

    def test_another_variables_missing_group_is_still_listed(self, db_session):
        s = Charts(db_session)
        ds = s.sheet("Before")
        s.chart(ds.score.id, by=s.words(ds, "School", lambda k: "North" if k < 12 else None))
        rows = self._rows(s)
        assert {r["Group Value"]: r["Valid N"] for r in rows} == {"North": 12, "(Missing)": 8}
        assert {r["Note"] for r in rows} == {None}


def test_the_page_asks_for_it_the_way_it_asks_for_any_chart(db_session):
    """Through quick compute, the page's own door: computed once, then served as stored."""
    s = Charts(db_session, unfinished=4)
    ds = s.sheet("Before")
    ask = lambda: asyncio.run(door.quick_compute(s.pid, QuickComputeRequest(
        sources=[QuickComputeSource(source_type="dataset_column", source_id=ds.score.id)],
        metric_type="mean", grouping_column_id=s.by_trust), user=s.me(), db=s.db))
    first, again = ask(), ask()
    assert (first.computed_count, again.reused_count) == (1, 1)
    assert first.metrics[0].left_out == again.metrics[0].left_out and again.metrics[0].left_out.records == 4


@needs_r
class TestTheRScriptMakesTheSameGroups:
    """Real R, against what the app stored: each group's NAME, size and mean. The data file keeps a
    person's answer on their own row, so the script read 0 records in every group of a survey."""

    def test_a_blind_coders_script_has_no_number_for_everyone_and_no_count(self, db_session):
        """The code's variable is not in their file: everyone's mean stood under the chart's name."""
        s = Charts(db_session, unfinished=4)
        ds = s.sheet("Before", strangers=3)
        self._save(s, ds.score.id)
        self._save(s, ds.score.id, by=s.words(ds, "School", lambda k: "North"), by2=s.by_trust)
        s.test(s.chart(ds.score.id))
        async def read():
            resp = export_r_data(s.pid, coder_ids=str(SAM), user=s.me(), db=s.db)
            return b"".join([c async for c in resp.body_iterator])
        with zipfile.ZipFile(io.BytesIO(asyncio.run(read()))) as z:
            text = z.read(next(n for n in z.namelist() if n.endswith(".R"))).decode()
        analyses = text[text.index("# ---- Metric computation"):text.index("# ---- Precision notes")]
        assert analyses.count("# Skipped: grouped in Mixed Measures by a variable this export does not carry.") == 5
        assert "mean(" not in analyses and "left out:" not in text and "Trust (code)" not in analyses

    def test_a_chart_whose_grouping_variable_was_deleted_is_skipped_too(self, db_session, tmp_path):
        """#1178: it was printed for everyone, under the grouped chart's name."""
        s = Charts(db_session)
        ds = s.sheet("Before")
        self._save(s, ds.score.id, by=987654)
        text, _ = self._run(s, tmp_path)
        assert text.count("# Skipped: grouped in Mixed Measures by a variable this export does not carry.") == 2

    def _run(self, s, tmp_path, after=""):
        raw = asyncio.run(_export_zip_bytes(s.pid, s.me(), s.db))
        with zipfile.ZipFile(io.BytesIO(raw)) as z:
            z.extractall(tmp_path)
            name = next(n for n in z.namelist() if n.endswith(".R"))
        (tmp_path / "run.R").write_text(
            "options(pillar.sigfig = 8, width = 250)\n"
            f'suppressMessages(source("{name}", print.eval = TRUE))\n{after}')
        done = subprocess.run([r_support.RSCRIPT, "run.R"], cwd=tmp_path, capture_output=True, text=True)
        assert done.returncode == 0, done.stderr[-800:]
        return (tmp_path / name).read_text(), done.stdout

    def _save(self, s, source, by=None, by2=None, kind="mean", group=False, chart="horizontal_bar", **cfg):
        """As the page saves a chart: a material, not a metric of the researcher's."""
        shelf = s.add(MaterialCollection(project_id=s.pid, name="M"))
        s.add(Material(collection_id=shelf.id, material_type=chart, source_tab="descriptives",
                       auto_name="By a person", config=json.dumps({
                           "metric_type": kind, "column_ids": [] if group else [source],
                           "domain_ids": [source] if group else [], "grouping_column_id": by or s.by_trust,
                           "grouping_column_id_2": by2, **cfg})))
        s.db.commit()

    #: The frame a saved chart is drawn from; `_tables` is what the script prints of each.
    DRAWN = ("for (k in seq_len(nrow(bar_data))) cat('@', bar_data$n[k], format(bar_data$value[k], digits = 8),"
             " as.character(bar_data[[1]][k]), '\\n')\n")

    def _groups(self, out):
        rows = [line.split(" ", 3) for line in out.splitlines() if line.startswith("@ ")]
        return {name.strip(): (int(n), round(float(mean), 4)) for _, n, mean, name in rows}

    def _tables(self, out):
        found = []
        for line in out.splitlines():
            if " mean " in line and " ci_lower" in line:
                found.append({})
            elif found and re.match(r"^ ?\d+ ", line) and len(r := line.split()) >= 7:
                found[-1][" ".join(r[1:-5])] = (int(r[-3]), round(float(r[-5]), 4))
        return found

    def _app(self, s, m):
        means = s.means(m)
        return {g: (n, round(means[g], 4)) for g, n in s.n(m).items() if g}

    def test_a_saved_chart_by_a_code(self, db_session, tmp_path):
        s = Charts(db_session, unfinished=4)
        ds = s.sheet("Before", strangers=3)
        self._save(s, ds.score.id)
        text, out = self._run(s, tmp_path, self.DRAWN)
        app = s.chart(ds.score.id)
        assert [self._groups(out)] == self._tables(out) == [self._app(s, app)]
        assert f"# {left_out_note(s.wire(app).left_out.model_dump())}" in text

    @pytest.mark.parametrize("kind", KINDS)
    def test_by_each_kind_of_variable_the_groups_have_the_apps_names(self, db_session, tmp_path, kind):
        """#2026's charts half: "1" in the app was "Never" in R. The survey's own variable, then a
        participant's, saved as two charts of one project."""
        s = Charts(db_session)
        ds = s.sheet("Before", strangers=4)
        rows = {r.participant_id: r for r in s.table_rows()}
        own = s.put_on(ds.records, ds, kind, "Own").id
        theirs = s.put_on([rows[person.id] for person, _ in s.folk], s.people_table, kind, "Theirs").id
        self._save(s, ds.score.id, by=own)
        self._save(s, ds.score.id, by=theirs)
        app = [self._app(s, s.chart(ds.score.id, by=by)) for by in (own, theirs)]
        _, out = self._run(s, tmp_path, self.DRAWN)
        first, second = self._tables(out)
        first.pop("<NA>", None), first.pop("NA", None)      # a survey's own variable keeps its blanks in view
        assert [first, second] == app and self._groups(out) == app[1]
        assert sum(n for n, _ in second.values()) <= 20 and len(app[1]) > 1

    def test_a_saved_metric_by_a_code_and_a_school(self, db_session, tmp_path):
        s = Charts(db_session, unfinished=6)
        ds = s.sheet("Before", strangers=2)
        school = s.words(ds, "School", lambda k: "North" if k % 4 < 2 else "South")
        m = s.chart(ds.score.id, by2=school)
        text, out = self._run(s, tmp_path, "by_both <- get(ls(pattern = '^mean_.*_by_'))\n"
                              "for (k in seq_len(nrow(by_both))) with(by_both[k, ],"
                              " cat('@', n, format(mean, digits = 8), as.character(group), '\\n'))\n")
        assert self._groups(out) == self._app(s, m)
        assert "# 8 of 22 records are in no group and left out:" in text

    def test_a_saved_test(self, db_session, tmp_path):
        s = Charts(db_session, unfinished=4)
        app = json.loads(s.test(s.chart(s.sheet("Before", strangers=3).score.id)).result_data)
        text, out = self._run(s, tmp_path, "cat('@p', format(t.test(y ~ g, data = tt_frame)$p.value, digits = 8),"
                              " levels(tt_frame$g), table(tt_frame$g), '\\n')\n")
        _, p, *rest = next(line for line in out.splitlines() if line.startswith("@p")).split()
        assert float(p) == pytest.approx(app["p_value"], abs=5e-4)
        assert " ".join(rest) == "Applied Not applied 8 8"
        assert "have_groups = c(2, 2)" in text
        # Said of the saved metric, and again of the test.
        assert text.count("# 7 of 23 records are in no group and left out:") == 2

    @pytest.mark.parametrize("kind", [ColumnType.NOMINAL, ColumnType.DEMOGRAPHIC])
    def test_a_saved_test_over_two_surveys_by_the_school_they_share(self, db_session, tmp_path, kind):
        """The script tested the first survey's records alone."""
        s = Charts(db_session)
        a, b = s.sheet("Before"), s.sheet("After")
        ids = [s.words(d, "School", lambda k: "North" if k % 2 else "South") for d in (a, b)]
        for c in ids:
            db_session.get(DatasetColumn, c).column_type = kind
        db_session.commit()
        app = json.loads(s.test(s.chart(s.both(a, b), by=ids[0], group=True)).result_data)
        text, out = self._run(s, tmp_path, "cat('@p', format(t.test(y ~ g, data = tt_frame)$p.value, digits = 8),"
                              " table(tt_frame$g), '\\n')\n")
        _, p, *n = next(line for line in out.splitlines() if line.startswith("@p")).split()
        assert float(p) == pytest.approx(app["p_value"], abs=5e-4) and n == ["20", "20"]

    def test_a_saved_test_by_two_variables(self, db_session, tmp_path):
        s = Charts(db_session)
        ds = s.sheet("Before")
        school = s.words(ds, "School", lambda k: "North" if k % 4 < 2 else "South")
        app = json.loads(s.test(s.chart(ds.score.id, by2=school), "one_way_anova").result_data)
        text, out = self._run(s, tmp_path, "cat('@F', format(summary(aov(y ~ g, data = aov_frame))[[1]]$`F value`[1],"
                              " digits = 8), nlevels(aov_frame$g), '\\n')\n")
        _, f, groups = next(line for line in out.splitlines() if line.startswith("@F")).split()
        assert groups == "4" and float(f) == pytest.approx(app["f_statistic"], abs=5e-4)

    def test_two_surveys_of_the_same_people_are_skipped_everywhere(self, db_session, tmp_path):
        s = Charts(db_session)
        both = s.both(s.sheet("Before"), s.sheet("After"))
        m = s.chart(both, group=True)
        s.add(StatisticalTest(project_id=s.pid, test_type="independent_t_test", config="{}", stale=True,
                              target_type="metric_definition", target_id=m.id, result_data="{}"))
        self._save(s, both, group=True, kind="frequency_distribution")
        text, _ = self._run(s, tmp_path)
        assert text.count("its datasets share participants, so one person would count more than once") == 3
        assert "# NOTE: this metric is grouped" not in text

    @pytest.mark.parametrize("kind, cfg, said", [
        ("proportion", {"proportion_config": {"mode": "numeric", "operator": ">=", "threshold_numeric": 3}},
         "the pooled (ungrouped) proportion is emitted here"),
        ("frequency_distribution", {}, "the pooled (ungrouped) frequencies are emitted here")])
    def test_a_number_for_everyone_never_passes_for_the_groups(self, db_session, tmp_path, kind, cfg, said):
        s = Charts(db_session)
        ds = s.sheet("Before")
        group = kind != "proportion"
        self._save(s, s.both(ds) if group else ds.score.id, kind=kind, group=group, **cfg)
        assert said in self._run(s, tmp_path)[0]
