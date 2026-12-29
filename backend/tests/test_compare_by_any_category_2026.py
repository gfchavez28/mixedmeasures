"""Comparing by a yes/no or rating variable, the kinds *Compare By* offers since row 62's 3b (#2026).

The app names a group by the ANSWER; the script's data file holds such a variable as a NUMBER. Where
the two names differ the file carries the answers too (`<variable>_answer`), because a group is
excluded BY NAME: the script went on testing a group the app had left out, without a word.

And a variable compared by itself is not a comparison: it is refused, not counted, and decides
nothing for the variables beside it.
"""
import asyncio
import csv
import json

import pytest

from app.models.dataset import ColumnType as T, DatasetColumn, DatasetRow, DatasetValue
from app.models.recode import RecodeDefinition
from app.models.user import User
from app.routers.metrics import get_analysis_columns
from app.services.undefined_stats import FORMS_THE_GROUPS
from tests.test_people_grouping_d410 import Interviews, TestTheRScriptRunsTheSameTest, _n, needs_r


def _scale(labels, values):
    return {"scale_labels": json.dumps(labels), "scale_values": json.dumps(values)}


YES = _scale(["No", "Yes"], [0, 1])
OFTEN = _scale(["Never", "Sometimes", "Often", "Always"], [1, 2, 3, 4])
WORDS = ["Never", "Sometimes", "Often", "Always"]

#: name → (type, the column's labels, record k's (text, number), does the file need the answers?)
KINDS = {
    "yes/no digits": (T.BINARY, {}, lambda k: (str(k % 2), k % 2), False),
    "yes/no digits with labels": (T.BINARY, YES, lambda k: (str(k % 2), k % 2), True),
    "yes/no words with labels": (T.BINARY, YES, lambda k: (("No", "Yes", "no", " yes")[k % 4], k % 2), False),
    "yes/no words without": (T.BINARY, {}, lambda k: (("No", "Yes")[k % 2], k % 2), True),
    "rating digits past nine": (T.ORDINAL, {}, lambda k: (str(k % 4 + 8), k % 4 + 8), False),
    "rating digits with labels": (T.ORDINAL, OFTEN, lambda k: (str(k % 4 + 1), k % 4 + 1), True),
    "rating words with labels": (T.ORDINAL, OFTEN, lambda k: (WORDS[k % 4], k % 4 + 1), False),
    "rating words without": (T.ORDINAL, {}, lambda k: (WORDS[k % 4], k % 4 + 1), True),
    # Text in the file, or R reads "1.0" back as the number 1.
    "digits written with a decimal": (T.ORDINAL, {}, lambda k: (f"{k % 3 + 1}.0", k % 3 + 1), True),
    "an answer with no number": (T.ORDINAL, OFTEN, lambda k: ("Unsure", None) if k % 5 == 0 else
                                 (WORDS[k % 4], k % 4 + 1), True),
    # The file's answer is the app's: the label a variant counts under, and a blank for "N/A".
    "that, beside variants and missing": (T.ORDINAL, OFTEN, lambda k: [
        ("Unsure", None), ("N/A", None), ("often", 3), ("Often", 3), ("Never", 1), ("never ", 1)][k % 6], True),
}


class Survey(Interviews):
    def put_on(self, rows, dataset, kind, name="G"):
        type_, labels, answer, _ = KINDS[kind]
        column = self.column(dataset, name, type_, **labels)
        for k, row in enumerate(rows):
            text, number = answer(k)
            self.add(DatasetValue(row_id=row.id, column_id=column.id, value_text=text,
                                  value_numeric=None if number is None else float(number)))
        self.db.commit()
        return column

    def table_rows(self):
        return self.db.query(DatasetRow).filter_by(dataset_id=self.people_table.id).order_by(DatasetRow.id).all()


def _header(folder):
    with next(folder.glob("*_data.csv")).open(encoding="utf-8-sig") as f:
        return next(csv.reader(f))


@needs_r
class TestTheScriptNamesTheGroupsAsTheAppDoes:
    check = staticmethod(TestTheRScriptRunsTheSameTest()._agrees)

    @pytest.mark.parametrize("kind", KINDS)
    def test_by_each_kind_of_variable(self, db_session, tmp_path, kind):
        s = Survey(db_session)
        ds = s.sheet("Before", strangers=4)
        by = s.put_on(ds.records, ds, kind)
        self.check(s, tmp_path, [ds.score], by=by.id)            # the p-value, and every group's name and size
        assert any(h.endswith("_answer") for h in _header(tmp_path)) is KINDS[kind][3]

    @pytest.mark.parametrize("kind", ["rating digits with labels", "rating words without", "an answer with no number"])
    @pytest.mark.parametrize("nonparametric", [False, True])
    def test_a_group_left_out_in_the_app_is_left_out_in_r(self, db_session, tmp_path, kind, nonparametric):
        s = Survey(db_session)
        ds = s.sheet("Before", strangers=4)
        by = s.put_on(ds.records, ds, kind).id
        everyone = s.compare([ds.score], by=by, nonparametric=nonparametric)
        gone = everyone["groups"][-1]
        _, app = self.check(s, tmp_path, [ds.score], by=by, exclude=[gone], nonparametric=nonparametric)
        # Tested with that group still in, the p is another one, or this fixture shows nothing.
        assert abs(app["rows"][0]["test"]["p"] - everyone["rows"][0]["test"]["p"]) > 1e-4

    @pytest.mark.parametrize("first", [True, False])
    def test_crossed_with_another_variable_and_one_pair_left_out(self, db_session, tmp_path, first):
        s = Survey(db_session)
        ds = s.sheet("Before", strangers=4)
        rating = s.put_on(ds.records, ds, "yes/no digits with labels").id
        site = s.words(ds, "Site", lambda k: "North" if k % 4 < 2 else "South")
        by, by2 = (rating, site) if first else (site, rating)
        gone = s.compare([ds.score], by=by, by2=by2)["groups"][-1]
        _, app = self.check(s, tmp_path, [ds.score], by=by, by2=by2, exclude=[gone])
        assert len(app["groups"]) == 3

    def test_a_variable_of_the_participant_table(self, db_session, tmp_path):
        s = Survey(db_session)
        ds = s.sheet("Before", strangers=3)
        by = s.put_on(s.table_rows(), s.people_table, "rating digits with labels").id
        text, app = self.check(s, tmp_path, [ds.score], by=by, exclude=["4"])
        assert app["groups"] == ["1", "2", "3"] and ".mm_of_person(data$" in text
        assert "_answer, data$participant_id)" in text

    def test_a_reverse_scored_rating(self, db_session, tmp_path):
        """Its number in the file is the reflected one; the app still groups by the answer."""
        s = Survey(db_session)
        ds = s.sheet("Before", strangers=4)
        by = s.put_on(ds.records, ds, "rating words with labels")
        s.add(RecodeDefinition(column_id=by.id, name="Reversed", recode_type="reverse", is_primary=True,
                               output_type="numeric", mapping=json.dumps(dict(zip(WORDS, [1, 2, 3, 4])))))
        s.db.query(DatasetValue).filter_by(column_id=by.id).update(
            {"value_numeric": 5 - DatasetValue.value_numeric}, synchronize_session=False)
        s.db.commit()
        _, app = self.check(s, tmp_path, [ds.score], by=by.id, exclude=["Often"])
        assert app["rows"][0]["test"]


class TestAVariableComparedByItself:
    @pytest.mark.parametrize("nonparametric", [False, True])
    @pytest.mark.parametrize("second", [False, True])
    def test_it_is_not_tested_or_counted(self, db_session, nonparametric, second):
        s = Survey(db_session)
        ds = s.sheet("Before")
        itself = s.put_on(ds.records, ds, "rating digits with labels")
        site = s.words(ds, "Site", lambda k: "North" if k < 10 else "South")
        by = {"by": site, "by2": itself.id} if second else {"by": itself.id}
        alone = s.compare([ds.score], nonparametric=nonparametric, **by)
        beside = s.compare([ds.score, itself], nonparametric=nonparametric, **by)
        score, own = beside["rows"]
        assert score == alone["rows"][0]                          # the corrected p among the rest
        assert beside["family_size"] == alone["family_size"] == 1
        assert own["test"] is None and own["test_omitted_reason"] == FORMS_THE_GROUPS
        assert {g["undefined_reason"] for g in own["group_stats"]} == {FORMS_THE_GROUPS}

    @needs_r
    @pytest.mark.parametrize("second", [False, True])
    def test_nor_in_the_script(self, db_session, tmp_path, second):
        """A rank test: the one that would have run."""
        s = Survey(db_session)
        ds = s.sheet("Before")
        itself = s.put_on(ds.records, ds, "rating digits with labels")
        site = s.words(ds, "Site", lambda k: "North" if k < 10 else "South")
        by = {"by": site, "by2": itself.id} if second else {"by": itself.id}
        text, _ = TestTheRScriptRunsTheSameTest()._agrees(
            s, tmp_path, [ds.score, itself], nonparametric=True, **by)
        assert "it forms the groups, so it is not compared across them" in text

    @needs_r
    def test_it_does_not_decide_whom_the_others_compare(self, db_session, tmp_path):
        """Everyone answered it, and only two of its groups answered the score: a t-test."""
        s = Survey(db_session)
        ds = s.sheet("Before")
        itself = s.put_on(ds.records, ds, "rating digits with labels")
        later = s.column(ds, "Later", T.NUMERIC)
        for k, row in enumerate(ds.records):
            if k % 4 < 2:         # one group varies far more, so Welch's t is not the ANOVA
                s.cell(row, later, s.score(k) * (1 if k % 4 else 4))
        s.db.commit()
        _, app = TestTheRScriptRunsTheSameTest()._agrees(s, tmp_path, [later, itself], by=itself.id)
        assert app["groups"] == ["1", "2"] and app["rows"][0]["test"]["test_type"] == "independent_t_test"

    def test_on_its_own_it_shows_its_groups_and_the_reason(self, db_session):
        s = Survey(db_session)
        ds = s.sheet("Before")
        itself = s.put_on(ds.records, ds, "yes/no digits")
        out = s.compare([itself], by=itself.id)
        assert out["groups"] == ["0", "1"] and out["family_size"] == 0
        assert out["rows"][0]["test_omitted_reason"] == FORMS_THE_GROUPS

    def test_a_code_compared_by_itself_in_the_participant_table(self, db_session):
        s = Survey(db_session)
        out = s.compare([db_session.get(DatasetColumn, s.by_trust)], nonparametric=True)
        assert out["rows"][0]["test_omitted_reason"] == FORMS_THE_GROUPS


class TestWhatThePageIsTold:
    """*Compare By* lists every category the payload names, and which of them answer for a person."""

    def _columns(self, db, project_id):
        return asyncio.run(get_analysis_columns(project_id, user=db.get(User, 1), db=db))

    def test_which_dataset_is_the_participant_table(self, db_session):
        s = Survey(db_session)
        s.sheet("Before")
        out = self._columns(db_session, s.pid)
        assert out.people_dataset_id == s.people_table.id
        listed = {c.id: c.column_type for d in out.datasets for c in d.columns}
        assert listed[s.by_trust] == "binary"
        # What two surveys are paired by: a yes/no variable is offered, and never paired by name.
        assert s.by_trust not in {d.id for d in out.demographics}

    def test_a_project_without_one(self, db_session):
        from app.models.project import Project
        db_session.add(Project(id=990, name="Plain", user_id=1))
        db_session.flush()
        assert self._columns(db_session, 990).people_dataset_id is None
