"""#2036 — a result worked out from an out-of-date participant table says so.

The table's tool columns are written only by its refresh, so after one more passage is coded every
comparison, correlation, chart and cross-tab that reads them shows the numbers of the last refresh.
Found by reading and confirmed over the API on the example (the comparison by a code, identical
after a coding, with no field to say why). Each door now carries `participant_table_out_of_date`.

The oracle is the result itself: the numbers do not move until the refresh, and the flag says so.
"""
import asyncio
import json

import pytest

from app.models.analysis_domain import AnalysisDomain, AnalysisDomainMember
from app.models.dataset import ColumnType, Dataset, DatasetColumn, DatasetRow, DatasetValue
from app.models.metric import MetricDefinition
from app.models.project import Project
from app.models.segment import Segment
from app.models.user import User
from app.routers.code_analysis import demographic_comparison
from app.routers.coding import apply_code
from app.routers.comparisons import group_comparison
from app.routers.correlations import correlation_matrix, scatter_data, scatter_matrix_endpoint
from app.routers.metrics import cross_tabulation, quick_compute
from app.schemas.code_analysis import DemographicComparisonRequest
from app.schemas.comparison import GroupComparisonRequest
from app.schemas.correlation import (
    CorrelationMatrixRequest, ScatterDataRequest, ScatterMatrixRequest,
)
from app.schemas.metric import CrossTabRequest, QuickComputeRequest, QuickComputeSource
from app.services import participant_scores as ps
from app.services.participant_table_freshness import reads_out_of_date_table
from app.services.undefined_stats import RATING_WITHHELD_BLIND
from tests.test_code_variables import SAM, Study
from tests.test_people_grouping_d410 import Interviews

OWNER = 1


class Town(Interviews):
    """Twelve people, every second one coded *Trust* and every interview finished; a survey of
    them with two scores; *Role*, the researcher's own variable in the participant table."""

    def __init__(self, db):
        super().__init__(db, n=12)
        self.wave = self.sheet("Wave")
        self.second = self.column(self.wave, "Wave other", ColumnType.NUMERIC)
        for i, row in enumerate(self.wave.records):
            self.cell(row, self.second, float(i % 4))
        self.by_role = self.role(lambda who: "Lead" if who < "P06" else "Staff")
        self.db.commit()
        assert not self.people_table.managed_stale, "precondition: the table starts refreshed"

    @property
    def user(self):
        return self.db.get(User, OWNER)

    def from_the_table(self, name, *, depends=(), derived=None):
        """A numeric variable of the table made from others (a computed one, or a derived one)."""
        column = self.column(
            self.people_table, name, ColumnType.NUMERIC, source="computed" if depends else "manual",
            depends_on_column_ids=json.dumps(list(depends)) if depends else None,
            derived_from_column_id=derived)
        for k, (person, _) in enumerate(self.folk):  # any numbers: nothing here recomputes them
            row = self.db.query(DatasetRow).filter_by(
                dataset_id=self.people_table.id, participant_id=person.id).one()
            self.cell(row, column, float(k % 3))
        self.db.commit()
        return column.id

    def code_one_more(self):
        """Through the coding page's own door: the uncoded first person's turn gets *Trust*."""
        turn = self.db.query(Segment).filter_by(conversation_id=self.folk[0][1].id).one()
        asyncio.run(apply_code(turn.id, self.trust.id, None, self.user, self.db))
        self.db.commit()
        self.db.expire_all()

    def mark_out_of_date(self):
        ps.mark_participant_scores_stale(self.db, self.pid)
        self.db.commit()

    def compare(self, by=None, coder_ids=None):
        return asyncio.run(group_comparison(
            self.pid, GroupComparisonRequest(column_ids=[self.wave.score.id],
                                             grouping_column_id=by or self.by_trust),
            self.user, self.db, coder_ids))


@pytest.fixture
def town(db_session):
    return Town(db_session)


def _numbers(result):
    return {k: v for k, v in result.items() if k != "participant_table_out_of_date"}


class TestTheRule:
    def test_a_tool_column_counts_only_while_the_table_is_marked(self, town):
        assert not reads_out_of_date_table(town.db, town.pid, column_ids=[town.by_trust])
        town.mark_out_of_date()
        assert reads_out_of_date_table(town.db, town.pid, column_ids=[town.by_trust])

    def test_the_researchers_own_variable_in_the_table_is_never_out_of_date(self, town):
        """A refresh rewrites nothing in it, and a line beside a number that cannot have moved
        teaches people to ignore the line (#1149)."""
        town.mark_out_of_date()
        assert not reads_out_of_date_table(town.db, town.pid, column_ids=[town.by_role])

    def test_a_survey_variable_is_never_out_of_date(self, town):
        town.mark_out_of_date()
        assert not reads_out_of_date_table(
            town.db, town.pid, column_ids=[town.wave.score.id, town.second.id])

    @pytest.mark.parametrize("how", ["computed", "derived", "two-deep", "two-deep-made-first"])
    def test_a_variable_made_from_a_tool_column_counts_at_any_depth(self, town, how):
        if how == "computed":
            made = town.from_the_table("Trust times two", depends=[town.by_trust])
        elif how == "derived":
            made = town.from_the_table("Trust, recoded", derived=town.by_trust)
        elif how == "two-deep":
            first = town.from_the_table("Trust, recoded", derived=town.by_trust)
            made = town.from_the_table("Band of it", depends=[town.by_role])
            town.db.get(DatasetColumn, made).depends_on_column_ids = json.dumps([first])
        else:
            # The deeper column comes FIRST in the table, so one pass over it meets the band before
            # the column the band is made from: only a walk that goes round again finds it.
            made = town.from_the_table("Band of it", depends=[town.by_role])
            first = town.from_the_table("Trust, recoded", derived=town.by_trust)
            town.db.get(DatasetColumn, made).depends_on_column_ids = json.dumps([first])
        town.db.commit()
        town.mark_out_of_date()
        assert reads_out_of_date_table(town.db, town.pid, column_ids=[made])
        assert not reads_out_of_date_table(
            town.db, town.pid, column_ids=[town.from_the_table("Of Role", derived=town.by_role)])

    def test_a_variable_group_counts_by_its_members(self, town):
        holding = town.add(AnalysisDomain(project_id=town.pid, name="With the code"))
        town.add(AnalysisDomainMember(domain_id=holding.id, member_type="column", member_id=town.by_trust))
        without = town.add(AnalysisDomain(project_id=town.pid, name="Survey only"))
        town.add(AnalysisDomainMember(domain_id=without.id, member_type="column",
                                      member_id=town.wave.score.id))
        town.mark_out_of_date()
        assert reads_out_of_date_table(town.db, town.pid, domain_ids=[holding.id])
        assert not reads_out_of_date_table(town.db, town.pid, domain_ids=[without.id])

    def test_none_is_skipped_and_nothing_asked_is_no_claim(self, town):
        town.mark_out_of_date()
        assert not reads_out_of_date_table(town.db, town.pid, column_ids=[None], domain_ids=[None])
        assert reads_out_of_date_table(town.db, town.pid, column_ids=[None, town.by_trust])

    def test_another_projects_table_never_answers_for_this_one(self, town):
        other = Study(town.db, name="Elsewhere")
        assert town.db.get(Project, other.pid) is not None
        town.mark_out_of_date()
        assert not reads_out_of_date_table(town.db, other.pid, column_ids=[town.by_trust])


class TestTheComparison:
    def test_one_more_passage_coded_leaves_the_numbers_and_says_so_until_the_refresh(self, town):
        """The issue's own confirmation, as a test."""
        before = town.compare()
        assert before["participant_table_out_of_date"] is False
        town.code_one_more()
        assert town.db.get(Dataset, town.people_table.id).managed_stale, "precondition"
        after = town.compare()
        assert _numbers(after) == _numbers(before), "the table is read as its last refresh left it"
        assert after["participant_table_out_of_date"] is True
        town.refresh()
        fresh = town.compare()
        assert fresh["participant_table_out_of_date"] is False
        assert _numbers(fresh) != _numbers(before), "the refresh is what moves the groups"

    def test_grouped_by_the_researchers_own_variable_it_says_nothing(self, town):
        town.mark_out_of_date()
        assert town.compare(by=town.by_role)["participant_table_out_of_date"] is False

    def test_nobody_in_a_group_still_says_it(self, town):
        """A code chosen since the last refresh has no answers yet: that is the case to explain."""
        town.mark_out_of_date()
        empty = town.from_the_table("Nobody yet", derived=town.by_trust)
        town.db.query(DatasetColumn).filter_by(id=empty).one().column_type = ColumnType.BINARY
        town.db.query(DatasetValue).filter_by(column_id=empty).delete()
        town.db.commit()
        result = town.compare(by=empty)
        assert result["rows"] == [] and result["unavailable_reason"]
        assert result["participant_table_out_of_date"] is True

    def test_what_blind_mode_left_out_is_not_what_it_read(self, town):
        """Sam's view: the table holds the team's coding, so the code's variable is withheld and
        nothing is computed. Nothing was read from the table, so nothing is said of it."""
        town.mark_out_of_date()
        result = town.compare(coder_ids=str(SAM))
        assert result["unavailable_reason"] == RATING_WITHHELD_BLIND
        assert result.get("participant_table_out_of_date", False) is False

    def test_a_variable_blind_mode_left_out_of_a_comparison_that_ran_was_not_read(self, town):
        """The code's variable asked beside a survey score, grouped by *Role*: Sam's comparison runs
        on the score alone, and reads nothing of the table."""
        town.mark_out_of_date()
        asked = GroupComparisonRequest(column_ids=[town.wave.score.id, town.by_trust],
                                       grouping_column_id=town.by_role)
        def ask(coder_ids):
            return asyncio.run(group_comparison(town.pid, asked, town.user, town.db, coder_ids))
        sam = ask(str(SAM))
        assert sam["withheld_rating_variables"] == 1, "precondition: the code's variable was left out"
        assert sam["participant_table_out_of_date"] is False
        assert ask(None)["participant_table_out_of_date"] is True, "positive control: read, it counts"


class TestTheOtherDoors:
    def _chart(self, town, by=None):
        return asyncio.run(quick_compute(
            town.pid, QuickComputeRequest(
                sources=[QuickComputeSource(source_type="dataset_column", source_id=town.wave.score.id)],
                metric_type="mean", grouping_column_id=by),
            town.user, town.db))

    def test_a_chart_grouped_by_the_code_says_it_and_its_recompute_does_not_clear_it(self, town):
        """`statistics.md`: ask every freshness marker whether its surface recomputes first. Quick
        compute recomputes a stale CHART, from the table's cells as the last refresh left them."""
        first = self._chart(town, by=town.by_trust)
        assert first.participant_table_out_of_date is False
        town.mark_out_of_date()
        town.db.query(MetricDefinition).filter_by(id=first.metrics[0].id).one().stale = True
        town.db.commit()
        recomputed = self._chart(town, by=town.by_trust)
        assert recomputed.computed_count == 1, "precondition: this answer was recomputed"
        assert recomputed.participant_table_out_of_date is True
        assert self._chart(town).participant_table_out_of_date is False
        assert self._chart(town, by=town.by_role).participant_table_out_of_date is False

    def test_a_cross_tab_says_it_when_either_variable_is_the_tables(self, town):
        town.mark_out_of_date()
        def tab(row, col):
            return asyncio.run(cross_tabulation(
                town.pid, CrossTabRequest(row_column_id=row, col_column_id=col), town.user, town.db))
        assert tab(town.by_role, town.by_trust).participant_table_out_of_date is True
        assert tab(town.by_trust, town.by_role).participant_table_out_of_date is True
        fully = town.db.query(DatasetColumn).filter_by(
            dataset_id=town.people_table.id, column_text="Fully coded").one().id
        assert tab(town.by_role, fully).participant_table_out_of_date is True

    def test_a_scatter_says_it_for_its_colour(self, town):
        town.mark_out_of_date()
        def scatter(colour):
            return asyncio.run(scatter_data(town.pid, ScatterDataRequest(
                x_id=town.wave.score.id, y_id=town.second.id, group_column_id=colour),
                town.user, town.db))
        assert scatter(town.by_trust)["participant_table_out_of_date"] is True
        assert scatter(None)["participant_table_out_of_date"] is False
        assert scatter(town.by_role)["participant_table_out_of_date"] is False

    def test_the_scatter_matrix_too(self, town):
        town.mark_out_of_date()
        def matrix(colour):
            return asyncio.run(scatter_matrix_endpoint(town.pid, ScatterMatrixRequest(
                column_ids=[town.wave.score.id, town.second.id], group_column_id=colour),
                town.user, town.db))
        assert matrix(town.by_trust)["participant_table_out_of_date"] is True
        assert matrix(None)["participant_table_out_of_date"] is False

    def test_a_correlation_of_the_tables_variables(self, town):
        a = town.from_the_table("Trust times two", depends=[town.by_trust])
        b = town.from_the_table("Trust, recoded", derived=town.by_trust)
        def corr(*ids):
            return asyncio.run(correlation_matrix(
                town.pid, CorrelationMatrixRequest(column_ids=list(ids)), town.user, town.db))
        assert corr(a, b)["participant_table_out_of_date"] is False
        town.mark_out_of_date()
        assert corr(a, b)["participant_table_out_of_date"] is True
        assert corr(town.wave.score.id, town.second.id)["participant_table_out_of_date"] is False

    def test_a_comparison_of_codes_grouped_by_the_code_variable(self, town):
        def codes(**by):
            return demographic_comparison(
                town.pid, DemographicComparisonRequest(**by), town.user, town.db)
        assert codes(group_by_column_id=town.by_trust)["participant_table_out_of_date"] is False
        town.mark_out_of_date()
        assert codes(group_by_column_id=town.by_trust)["participant_table_out_of_date"] is True
        assert codes(group_by_column_id=town.by_role)["participant_table_out_of_date"] is False
