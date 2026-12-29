"""A survey compared by a variable of the participant table (ROADMAP row 62, session 3a; D410).

The record's group is its participant's answer. Four claims, each with the case that breaks it:
the right people are in each group; a record with no answer is left out and counted, whichever of
two grouping variables it lacks; nobody is counted twice; and the R script runs the same test.

`Study` (from `test_code_variables`) builds the codes, the marks and the table through the app's own
doors, so a code column here is the one a researcher gets.
"""
import asyncio
import csv
import io
import json
import re
import subprocess
import zipfile
from pathlib import Path

import pytest
from scipy import stats

from app.models.analysis_domain import AnalysisDomain, AnalysisDomainMember
from app.models.conversation import Conversation
from app.models.dataset import ColumnType, Dataset, DatasetColumn, DatasetRow, DatasetValue
from app.models.equivalence_group import EquivalenceGroup
from app.models.materials import Material, MaterialCollection
from app.models.participant import Participant
from app.models.project import Project
from app.models.segment import Segment
from app.models.speaker import Speaker
from app.models.user import User
from app.routers.comparisons import group_comparison_csv
from app.schemas.comparison import GroupComparisonResponse
from app.services import people_grouping as pg
from app.services.comparisons import (
    TEST_OMITTED_CSV_TEXT, compared_groups, compute_group_comparison,
)
from app.services.grouping import load_grouping_values
from app.services.metrics import create_scale_score_metric
from app.services.participant_dataset import get_participant_dataset
from app.services.undefined_stats import (
    INSUFFICIENT_GROUPS, NO_GROUP_VALUES, PEOPLE_COUNTED_TWICE, RATING_WITHHELD_BLIND,
)
from tests import r_support
from tests.test_code_variables import SAM, Study
from tests.test_export_r_roundtrip import _export_zip_bytes

needs_r = pytest.mark.skipif(r_support.RSCRIPT is None, reason="Rscript not available")
CLIENT = Path(__file__).resolve().parents[2] / "frontend" / "src" / "lib"
STAT_FORMAT = CLIENT / "stat-format.ts"
SENTENCES = json.loads((CLIENT / "records-left-out.cases.json").read_text())


class Interviews(Study):
    """``n`` people interviewed once each, every second one coded *Trust*. The first
    ``unfinished`` interviews are not marked, so those people have no answer for the code."""

    def __init__(self, db, n=20, unfinished=0, ids=lambda i: f"P{i:02}"):
        super().__init__(db)
        self.folk = []
        for i in range(n):
            person = self.add(Participant(project_id=self.pid, identifier=ids(i)))
            speaker = self.add(Speaker(project_id=self.pid, name=f"S{i}", color_index=0,
                                       participant_id=person.id))
            talk = self.add(Conversation(project_id=self.pid, name=f"Talk {i}"))
            turn = self.add(Segment(conversation_id=talk.id, sequence_order=0, text="Hello.",
                                    speaker_id=speaker.id))
            if i % 2:
                self.apply(self.trust, turn)
            self.folk.append((person, talk))
        self.put(self.trust, mark=[talk for _, talk in self.folk[unfinished:]])
        self.people_table = get_participant_dataset(db, self.pid)
        self.by_trust = db.query(DatasetColumn).filter_by(
            dataset_id=self.people_table.id, column_text="Trust (code)").one().id

    @staticmethod
    def score(i, shift=0.5):
        return round(3 + (i % 2) * shift + (i % 5) * 0.4, 2)

    def sheet(self, name, who=None, strangers=0, shift=0.5):
        """A survey with one score, answered by these people and by unlinked strangers."""
        ds = self.add(Dataset(project_id=self.pid, name=name))
        ds.score = self.column(ds, f"{name} score", ColumnType.NUMERIC)
        ds.records = []
        for i in range(len(self.folk)) if who is None else who:
            row = self.add(DatasetRow(dataset_id=ds.id, participant_id=self.folk[i][0].id))
            self.cell(row, ds.score, self.score(i, shift))
            ds.records.append(row)
        for _ in range(strangers):
            row = self.add(DatasetRow(dataset_id=ds.id))
            self.cell(row, ds.score, 3.0)
            ds.records.append(row)
        self.db.commit()
        return ds

    def column(self, ds, name, kind, **kw):
        n = self.db.query(DatasetColumn).filter_by(dataset_id=ds.id).count()
        return self.add(DatasetColumn(dataset_id=ds.id, column_name=name, column_text=name,
                                      column_type=kind, sequence_order=n, display_order=n, **kw))

    def cell(self, row, column, value):
        number = value if isinstance(value, float) else None
        self.add(DatasetValue(row_id=row.id, column_id=column.id, value_text=str(value),
                              value_numeric=number))

    def words(self, ds, name, answer, **kw):
        """A category on every record of ``ds``: ``answer(position)``, or None for a blank."""
        column = self.column(ds, name, ColumnType.NOMINAL, **kw)
        for k, row in enumerate(ds.records):
            if answer(k) is not None:
                self.cell(row, column, answer(k))
        self.db.commit()
        return column.id

    def role(self, answer):
        """The researcher's own variable in the participant table: ``answer(identifier)``."""
        rows = self.db.query(DatasetRow, Participant.identifier).join(
            Participant, Participant.id == DatasetRow.participant_id).filter(
            DatasetRow.dataset_id == self.people_table.id).all()
        column = self.column(self.people_table, "Role", ColumnType.NOMINAL, source="manual")
        for row, who in rows:
            if answer(who) is not None:
                self.cell(row, column, answer(who))
        self.db.commit()
        return column.id

    def both(self, *sheets):
        """A variable group over these surveys' scores, with its scale score computed."""
        pair = self.add(EquivalenceGroup(project_id=self.pid, label="Score"))
        group = self.add(AnalysisDomain(project_id=self.pid, name="Both waves"))
        for ds in sheets:
            ds.score.equivalence_group_id = pair.id
            self.add(AnalysisDomainMember(domain_id=group.id, member_type="column",
                                          member_id=ds.score.id))
        assert create_scale_score_metric(self.db, group)[1]
        self.db.commit()
        return group.id

    def compare(self, cols=(), doms=(), by=None, by2=None, **kw):
        out = compute_group_comparison(
            self.db, self.pid, [c.id for c in cols], list(doms), by or self.by_trust, by2,
            kw.pop("test_type", "auto"), False, **kw)
        GroupComparisonResponse(**out)
        return out


def _n(row):
    return {g["group"]: g["n"] for g in row["group_stats"]}


class TestWhoIsInEachGroup:
    def test_a_survey_takes_its_peoples_answers(self, db_session):
        s = Interviews(db_session)
        out = s.compare([s.sheet("Before").score])
        scores = [s.score(i) for i in range(20)]
        # The oracle: the same scores split by hand, never through the app.
        t = stats.ttest_ind(scores[1::2], scores[0::2], equal_var=False)
        assert out["groups"] == ["Applied", "Not applied"]
        assert _n(out["rows"][0]) == {"Applied": 10, "Not applied": 10}
        assert out["rows"][0]["test"]["p"] == pytest.approx(t.pvalue, abs=1e-6)
        assert out["left_out"]["records"] == 0

    def test_a_record_with_no_answer_is_left_out_and_counted_by_reason(self, db_session):
        s = Interviews(db_session, unfinished=4)
        out = s.compare([s.sheet("Before", strangers=3).score])
        assert _n(out["rows"][0]) == {"Applied": 8, "Not applied": 8}
        assert out["left_out"] == {"records": 7, "of": 23, "not_linked": 3, "no_value": 4,
                                   "variables": ["Trust (code)"], "by_code": True}

    def test_the_researchers_own_variable_of_a_person_groups_a_survey_too(self, db_session):
        s = Interviews(db_session)
        ds = s.sheet("Before")
        role = s.role(lambda who: {"0": "Lead", "1": "Staff"}.get(who[-1:]) if who[0] == "P" else None)
        out = s.compare([ds.score], by=role)
        assert _n(out["rows"][0]) == {"Lead": 2, "Staff": 2}
        assert out["left_out"]["no_value"] == 16 and out["left_out"]["by_code"] is False

    def test_its_missing_rule_and_its_labels_still_decide(self, db_session):
        s = Interviews(db_session)
        ds = s.sheet("Before")
        role = s.role(lambda who: "lead" if who < "P08" else "N/A" if who < "P12" else "Staff")
        declared = s.db.get(DatasetColumn, role)
        declared.scale_labels, declared.scale_values = json.dumps(["Lead", "Staff"]), json.dumps([1, 2])
        s.db.commit()
        out = s.compare([ds.score], by=role)
        assert _n(out["rows"][0]) == {"Lead": 8, "Staff": 8}
        assert out["left_out"]["no_value"] == 4

    def test_nobody_finished_is_no_groups_and_says_how_many(self, db_session):
        s = Interviews(db_session, unfinished=20)
        out = s.compare([s.sheet("Before").score])
        assert out["unavailable_reason"] == NO_GROUP_VALUES and out["rows"] == []
        assert out["left_out"]["no_value"] == 20

    def test_a_group_the_researcher_excluded_is_not_left_out(self, db_session):
        s = Interviews(db_session, unfinished=4)
        out = s.compare([s.sheet("Before").score], exclude_groups=["Applied"])
        assert out["unavailable_reason"] == INSUFFICIENT_GROUPS
        assert out["left_out"]["records"] == 4

    def test_two_surveys_side_by_side_are_two_tests(self, db_session):
        """One record per person in each variable: nobody is counted twice."""
        s = Interviews(db_session)
        out = s.compare([s.sheet("Before").score, s.sheet("After", shift=1.5).score])
        assert [_n(r) for r in out["rows"]] == [{"Applied": 10, "Not applied": 10}] * 2
        assert out["family_size"] == 2

    def test_another_projects_table_is_never_read(self, db_session):
        s = Interviews(db_session)
        ds = s.sheet("Before")
        other = s.add(Project(name="Other", user_id=1))
        people = pg.read_people(db_session, other.id, (s.by_trust,), [r.id for r in ds.records])
        assert people == pg.NOT_BY_PERSON


class TestWhatDidNotChange:
    def test_a_grouping_variable_of_the_survey_itself(self, db_session):
        s = Interviews(db_session)
        ds = s.sheet("Before")
        school = s.words(ds, "School", lambda k: "North" if k < 9 else "South" if k < 18 else None)
        wave = s.words(ds, "Wave", lambda k: "One" if k % 3 else None)
        out = s.compare([ds.score], by=school, by2=wave)
        assert "North · (Missing)" in out["groups"] and out["left_out"] is None

    def test_another_surveys_variable_still_groups_nothing(self, db_session):
        s = Interviews(db_session)
        other = s.sheet("After")
        school = s.words(other, "School", lambda k: "North" if k % 2 else "South")
        out = s.compare([s.sheet("Before").score], by=school)
        assert out["unavailable_reason"] == NO_GROUP_VALUES and out["left_out"] is None

    def test_inside_the_participant_table_a_blank_of_their_own_variable_is_still_a_group(self, db_session):
        s = Interviews(db_session)
        years = s.column(s.people_table, "Years", ColumnType.NUMERIC, source="manual")
        table_rows = s.db.query(DatasetRow).filter_by(dataset_id=s.people_table.id).all()
        for k, row in enumerate(table_rows):
            s.cell(row, years, float(k % 7))
        role = s.role(lambda who: "Lead" if who[0] == "P" else "Staff")
        unit = s.column(s.people_table, "Unit", ColumnType.NOMINAL, source="manual")
        for row in table_rows[:9]:
            s.cell(row, unit, "Day")
        out = s.compare([years], by=role, by2=unit.id)
        assert any(g.endswith("(Missing)") for g in out["groups"]) and out["left_out"] is None
        # By a code, the same table leaves its unfinished people out (nobody but the 20 is marked).
        by_code = s.compare([years], by=role, by2=s.by_trust)
        assert not any(g.endswith("(Missing)") for g in by_code["groups"])
        assert by_code["left_out"]["no_value"] == len(table_rows) - 20 and by_code["left_out"]["by_code"]
        # So does a variable made from the code, and *Fully coded*, whose blank is not about marks.
        made = s.column(s.people_table, "Trust, my words", ColumnType.NOMINAL, derived_from_column_id=s.by_trust)
        for row in table_rows[-5:]:
            s.cell(row, made, "Yes")
        done = s.db.query(DatasetColumn).filter_by(dataset_id=s.people_table.id, column_text="Fully coded").one()
        for by2, about_marks in ((made.id, True), (done.id, False)):
            out = s.compare([years], by=role, by2=by2)
            assert not any(g.endswith("(Missing)") for g in out["groups"])
            assert out["left_out"]["records"] and out["left_out"]["by_code"] is about_marks

    def test_the_shared_loader_reads_the_records_own_answers(self, db_session):
        """🔴 Reading a participant's answer is asked for (`values_by_record`): the loader's other
        readers (a correlation, the text analysis) have no one to mark them when a link moves."""
        s = Interviews(db_session)
        rows = [r.id for r in s.sheet("Before").records]
        assert load_grouping_values(db_session, s.by_trust, rows, project_id=s.pid) == {}


class TestTwoGroupingVariables:
    def test_the_order_does_not_change_who_is_tested(self, db_session):
        s = Interviews(db_session, unfinished=8)
        ds = s.sheet("Before", strangers=2)
        school = s.words(ds, "School", lambda k: "North" if k % 4 < 2 else "South")
        first = s.compare([ds.score], by2=school)
        second = s.compare([ds.score], by=school, by2=s.by_trust)
        swap = {" · ".join(reversed(g.split(" · "))): n for g, n in _n(second["rows"][0]).items()}
        assert _n(first["rows"][0]) == swap and sum(swap.values()) == 12
        assert first["rows"][0]["test"]["p"] == second["rows"][0]["test"]["p"]
        assert second["left_out"]["variables"] == ["School", "Trust (code)"]
        assert first["left_out"]["variables"] == ["Trust (code)"]
        assert {o["left_out"]["records"] for o in (first, second)} == {10}

    def test_a_blank_in_the_surveys_own_second_variable_is_still_named(self, db_session):
        s = Interviews(db_session)
        ds = s.sheet("Before")
        school = s.words(ds, "School", lambda k: "North" if k < 12 else None)
        assert _n(s.compare([ds.score], by2=school)["rows"][0]) == {
            "Applied · (Missing)": 4, "Applied · North": 6,
            "Not applied · (Missing)": 4, "Not applied · North": 6}


class TestNobodyIsCountedTwice:
    def test_a_variable_group_over_two_surveys_of_the_same_people_is_refused(self, db_session):
        s = Interviews(db_session)
        waves = s.both(s.sheet("Before"), s.sheet("After"))
        out = s.compare(doms=[waves])
        row = out["rows"][0]
        assert row["test"] is None and row["test_omitted_reason"] == PEOPLE_COUNTED_TWICE
        assert {g["undefined_reason"] for g in row["group_stats"]} == {PEOPLE_COUNTED_TWICE}
        assert _n(row) == {"Applied": 0, "Not applied": 0} and out["family_size"] == 0

    def test_one_shared_person_is_enough(self, db_session):
        s = Interviews(db_session)
        waves = s.both(s.sheet("Before", who=range(0, 11)), s.sheet("After", who=range(10, 20)))
        assert s.compare(doms=[waves])["rows"][0]["test_omitted_reason"] == PEOPLE_COUNTED_TWICE

    def test_surveys_of_different_people_are_compared(self, db_session):
        s = Interviews(db_session)
        waves = s.both(s.sheet("Before", who=range(0, 10)), s.sheet("After", who=range(10, 20)))
        assert _n(s.compare(doms=[waves])["rows"][0]) == {"Applied": 10, "Not applied": 10}

    def test_a_person_shared_only_among_those_left_out_counts_for_nobody(self, db_session):
        s = Interviews(db_session, unfinished=2)
        waves = s.both(s.sheet("Before", who=range(0, 10)), s.sheet("After", who=[0, 1, *range(10, 20)]))
        assert _n(s.compare(doms=[waves])["rows"][0]) == {"Applied": 9, "Not applied": 9}

    def test_nor_one_shared_only_in_a_group_left_out_by_choice(self, db_session):
        s = Interviews(db_session)
        ds = s.sheet("Before", who=range(0, 10))
        waves = s.both(ds, s.sheet("After", who=[0, *range(10, 20)]))
        role = s.role(lambda who: "Lead" if who == "P00" else "Staff" if who[-1:] in "13579" else "Aide")
        assert s.compare(doms=[waves], by=role)["rows"][0]["test"] is None
        assert s.compare(doms=[waves], by=role, exclude_groups=["Lead"])["rows"][0]["test"]

    def test_the_surveys_own_variable_reads_one_survey_as_before(self, db_session):
        s = Interviews(db_session)
        before = s.sheet("Before")
        waves = s.both(before, s.sheet("After"))
        school = s.words(before, "School", lambda k: "North" if k % 2 else "South")
        assert _n(s.compare(doms=[waves], by=school)["rows"][0]) == {"North": 10, "South": 10}

    def test_a_refused_variable_does_not_decide_the_others_groups(self, db_session):
        """Its records are the only ones in *Aide*: left in, the other one's t-test was an ANOVA."""
        s = Interviews(db_session)
        waves = s.both(s.sheet("Before"), s.sheet("After"))
        alone = s.sheet("Once", who=[i for i in range(20) if i % 3])
        single = s.add(AnalysisDomain(project_id=s.pid, name="Once only"))
        s.add(AnalysisDomainMember(domain_id=single.id, member_type="column", member_id=alone.score.id))
        create_scale_score_metric(s.db, single)
        s.db.commit()
        role = s.role(lambda who: {0: "Aide", 1: "Lead", 2: "Staff"}[int(who[1:]) % 3] if who[0] == "P" else None)
        out = s.compare(doms=[waves, single.id], by=role)
        assert out["groups"] == ["Lead", "Staff"]
        assert {r["label"]: (r["test"] or {}).get("test_type") for r in out["rows"]} == {
            "Both waves": None, "Once only": "independent_t_test"}
        assert out["left_out"]["of"] == len(alone.records)


class TestWhatIsSaid:
    @pytest.mark.parametrize("case", SENTENCES, ids=lambda c: str((c["left_out"] or {}).get("records")))
    def test_the_sentence(self, case):
        """The screen's own words: `lib/records-left-out.test.ts` reads the same cases."""
        assert pg.left_out_note(case["left_out"]) == case["note"]

    def _csv(self, s, **kw):
        async def read():
            resp = await group_comparison_csv(
                s.pid, grouping_column_id=kw.pop("by", s.by_trust), grouping_column_id_2=None,
                test_type="auto", nonparametric=False, user=s.db.get(User, 1), db=s.db,
                **{"column_ids": None, "domain_ids": None, **kw})
            return "".join([c async for c in resp.body_iterator])
        return list(csv.reader(io.StringIO(asyncio.run(read()))))

    def test_the_file_says_how_many_and_why(self, db_session):
        s = Interviews(db_session, unfinished=4)
        rows = self._csv(s, column_ids=str(s.sheet("Before", strangers=3).score.id))
        assert rows[0] == [
            "Scope: 7 of 23 records are in no group and left out: 3 are not linked to a participant, and "
            f"4 have no value for Trust (code). {pg.CODE_BLANK_NOTE}"]

    def test_and_why_a_variable_group_was_not_compared(self, db_session):
        s = Interviews(db_session)
        rows = self._csv(s, domain_ids=str(s.both(s.sheet("Before"), s.sheet("After"))))
        assert rows[-1][0] == "Both waves"
        assert rows[-1][-1] == TEST_OMITTED_CSV_TEXT[PEOPLE_COUNTED_TWICE]

    def test_the_screen_gives_the_same_reason(self):
        said = re.search(r"people_counted_twice:\s*((?:'[^']*'\s*\+?\s*)+)", STAT_FORMAT.read_text())
        assert "".join(re.findall(r"'([^']*)'", said.group(1))) == TEST_OMITTED_CSV_TEXT[PEOPLE_COUNTED_TWICE]

    def test_a_blind_viewer_is_told_no_count(self, db_session):
        """How many people are unfinished is a colleague's progress (D409)."""
        s = Interviews(db_session, unfinished=4)
        ds = s.sheet("Before")
        rows = self._csv(s, column_ids=str(ds.score.id), coder_ids=str(SAM))
        assert not any("left out:" in cell for row in rows for cell in row)
        from app.routers.comparisons import group_comparison
        from app.schemas.comparison import GroupComparisonRequest
        out = asyncio.run(group_comparison(
            s.pid, GroupComparisonRequest(column_ids=[ds.score.id], grouping_column_id=s.by_trust),
            user=s.db.get(User, 1), db=s.db, coder_ids=str(SAM)))
        assert out["unavailable_reason"] == RATING_WITHHELD_BLIND and out["left_out"] is None


def test_a_survey_larger_than_sqlites_parameter_limit(db_session):
    """Asked under a lowered limit, as `sql-id-sets.md` §5 does: ids are one parameter, not one each."""
    import sqlite3
    s = Interviews(db_session)
    ds = s.sheet("Before", strangers=60)
    rows = [r.id for r in ds.records]
    raw = db_session.connection().connection.dbapi_connection
    old = raw.setlimit(sqlite3.SQLITE_LIMIT_VARIABLE_NUMBER, 40)
    try:
        people = pg.read_people(db_session, s.pid, (s.by_trust, None), rows)
        answers = pg.load_values_by_person(db_session, s.by_trust, people, s.pid)
    finally:
        raw.setlimit(sqlite3.SQLITE_LIMIT_VARIABLE_NUMBER, old)
    assert sum(r in answers for r in rows) == 20


@needs_r
class TestTheRScriptRunsTheSameTest:
    """Real R. The data file keeps a person's answer on their own row, so a script that read the
    column on the survey's rows found no group at all and said the app had found none either."""

    def _run(self, s, tmp_path, **cfg):
        shelf = s.add(MaterialCollection(project_id=s.pid, name="M"))
        s.add(Material(collection_id=shelf.id, material_type="comparison_table", source_tab="comparisons",
                       auto_name="Compared", config=json.dumps({"compare_by": s.by_trust, **cfg})))
        s.db.commit()
        raw = asyncio.run(_export_zip_bytes(s.pid, s.db.get(User, 1), s.db))
        with zipfile.ZipFile(io.BytesIO(raw)) as z:
            z.extractall(tmp_path)
            name = next(n for n in z.namelist() if n.endswith(".R"))
        (tmp_path / "run.R").write_text(
            f'suppressMessages(source("{name}"))\n'
            'for (k in seq_len(nrow(cmp_tests))) cat("@@", format(cmp_tests$p[k], digits = 10), "\\n")\n'
            'for (f in ls(pattern = "^cmp_(t|aov|rank)_")) if (!is.null(get(f)))\n'
            '  for (g in levels(get(f)$g)) cat("@N", sum(get(f)$g == g), g, "\\n")\n')
        done = subprocess.run([r_support.RSCRIPT, "run.R"], cwd=tmp_path, capture_output=True, text=True)
        assert done.returncode == 0, done.stderr[-800:]
        lines = done.stdout.splitlines()
        ps = [line.split()[1] for line in lines if line.startswith("@@")]
        sizes = {" ".join(line.split()[2:]): int(line.split()[1]) for line in lines if line.startswith("@N")}
        return (tmp_path / name).read_text(), ps, sizes

    def _agrees(self, s, tmp_path, cols=(), doms=(), by=None, by2=None, exclude=(), nonparametric=False):
        app = s.compare(cols, doms, by=by, by2=by2, exclude_groups=list(exclude), nonparametric=nonparametric)
        cfg = {"column_ids": [c.id for c in cols], "domain_ids": list(doms),
               "compare_by": by or s.by_trust, "exclude_groups": list(exclude), "nonparametric": nonparametric}
        text, ps, sizes = self._run(s, tmp_path, **cfg, **({"compare_by_2": by2} if by2 else {}))
        assert len(ps) == len(app["rows"])
        for p, row in zip(ps, app["rows"]):
            if row["test"]:
                assert float(p) == pytest.approx(row["test"]["p"], abs=2e-6)
            else:
                assert p == "NA"
        if len(app["rows"]) == 1 and app["rows"][0]["test"]:
            tested = {g: n for g, n in _n(app["rows"][0]).items()
                      if n and g not in app["rows"][0]["untested_groups"]}
            assert sizes == tested
        return text, app

    @pytest.mark.parametrize("nonparametric", [False, True])
    def test_by_a_code(self, db_session, tmp_path, nonparametric):
        s = Interviews(db_session, unfinished=4)
        ds = s.sheet("Before", strangers=3)
        text, app = self._agrees(s, tmp_path, [ds.score], nonparametric=nonparametric)
        assert app["rows"][0]["test"]
        assert "# 7 of 23 records are in no group and left out:" in text

    def test_by_a_code_and_a_school_either_way_round(self, db_session, tmp_path):
        s = Interviews(db_session, unfinished=6)
        ds = s.sheet("Before", strangers=2)
        school = s.words(ds, "School", lambda k: None if k in (7, 8, 9, 10) else "North" if k % 4 < 2 else "South")
        for k, (by, by2) in enumerate(((s.by_trust, school), (school, s.by_trust))):
            for m in s.db.query(Material).all():
                s.db.delete(m)
            (tmp_path / str(k)).mkdir()
            _, app = self._agrees(s, tmp_path / str(k), [ds.score], by=by, by2=by2)
            assert app["rows"][0]["test"]

    def test_excluding_a_group_does_not_lose_the_persons_own_row(self, db_session, tmp_path):
        """The participants' rows have no school, so they sit in *Applied · (Missing)*. Dropping
        that group before the answers were read would have emptied *Applied · North* too."""
        s = Interviews(db_session)
        ds = s.sheet("Before")
        school = s.words(ds, "School", lambda k: None if k < 4 else "North")
        _, app = self._agrees(s, tmp_path, [ds.score], by2=school,
                              exclude=["Applied · (Missing)", "Not applied · (Missing)"])
        assert _n(app["rows"][0]) == {"Applied · North": 8, "Not applied · North": 8}

    def test_a_variable_group_that_counts_people_twice_is_skipped(self, db_session, tmp_path):
        s = Interviews(db_session)
        text, _ = self._agrees(s, tmp_path, doms=[s.both(s.sheet("Before"), s.sheet("After"))])
        assert "its datasets share participants, so one person would count more than once" in text

    def test_ids_that_are_the_same_number_stay_two_people(self, db_session, tmp_path):
        """*1.0* and *1* are one number: read as one, one person took the other's answer."""
        s = Interviews(db_session, ids=lambda i: f"{i // 2 + 1}" if i % 2 else f"{i // 2 + 1}.0")
        for name in ("Ana", "Ben", "Cal", "Dee"):
            s.people[name].identifier = str(100 + len(name) + ord(name[0]))
        text, app = self._agrees(s, tmp_path, [s.sheet("Before").score])
        assert "`participant_id` = col_character()" in text and app["rows"][0]["test"]

    def test_a_deleted_persons_row_answers_for_nobody(self, db_session, tmp_path):
        """Until a refresh their row stays in the table with no participant, and so do the survey's
        unlinked records: matched on "no ID", every stranger took the deleted person's answer."""
        s = Interviews(db_session)
        ds = s.sheet("Before", strangers=6)
        gone = s.folk[0][0].id
        for row in s.db.query(DatasetRow).filter_by(participant_id=gone):
            row.participant_id = None
        s.db.flush()
        _, app = self._agrees(s, tmp_path, [ds.score])
        assert _n(app["rows"][0]) == {"Applied": 10, "Not applied": 9}
        assert app["left_out"]["not_linked"] == 7

    def test_an_ordinary_comparison_reads_the_column_as_before(self, db_session, tmp_path):
        s = Interviews(db_session)
        ds = s.sheet("Before")
        school = s.words(ds, "School", lambda k: "North" if k % 2 else "South")
        text, _ = self._agrees(s, tmp_path, [ds.score], by=school)
        assert "comp_data" not in text.split("Comparison: Compared")[1]


def test_the_exporter_is_told_what_the_comparison_decided(db_session):
    s = Interviews(db_session, unfinished=4)
    before = s.sheet("Before", strangers=3)
    waves = s.both(before, s.sheet("After", strangers=1))
    for cols, doms in (([before.score], []), ([], [waves])):
        app = s.compare(cols, doms)
        told = compared_groups(db_session, s.pid, [c.id for c in cols], doms, s.by_trust, None, None)
        assert told.groups == app["groups"] and told.left_out == app["left_out"]
        assert told.refused == {r["source_id"] for r in app["rows"] if not r["test"]}
    assert told.refused == {waves}
