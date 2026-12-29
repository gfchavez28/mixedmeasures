"""#1607 (D414, D411) — which codes the comparison's correction covers.

**Ticking codes chooses what is SHOWN.** The p-values are corrected across every active code
that could be tested, so looking at fewer codes after seeing the results cannot add a star.
`four_codes` is built for it: Y's raw p is .0406 (a star on its own) and .0507 over the list.

**The code that forms the groups is compared with nothing.** Grouped by *Trust (code)*, Trust is
100% against 0% by construction. The same holds of its synonyms, whose coding the column counts
too, and of a variable made from the column, which no longer says which code it came from.
"""
import asyncio
import csv
import io
import json
import re
from pathlib import Path

import pytest

from app.models.code import Code
from app.models.code_application import CodeApplication
from app.models.code_equivalence_group import CodeEquivalenceGroup
from app.models.dataset import ColumnType, DatasetColumn, DatasetValue
from app.models.document import Document
from app.models.participant import Participant
from app.models.segment import Segment
from app.models.user import User
from app.schemas import code_analysis as schemas
from app.services import comparison_basis as cb
from app.services.code_analysis import get_demographic_comparison
from app.services.code_variables import codes_behind
from tests.test_code_variables import Study
from tests.test_comparison_unit_1323 import (  # noqa: F401 — `b`, `four_codes` are fixtures
    DOC_COL, NOVAR, PID, UNCLEAR, X, Y, Z, _Builder, _cmp, _code, b, four_codes,
)


# ── The family is every testable code, whatever is ticked (D414) ─────────────


class TestTickingOnlyShows:
    def test_a_code_compared_alone_gains_no_star(self, four_codes):
        (y,) = _cmp(four_codes, code_ids=[Y])["codes"]
        assert y["test"]["p_value"] < 0.05, "the fixture: its raw p alone would star it"
        assert y["test"]["p_adjusted"] > 0.05 and y["test"]["significant"] is False

    @pytest.mark.parametrize("ticked", [[X], [Y], [Z, Y], [X, NOVAR], [UNCLEAR, X, Y, Z, NOVAR]])
    def test_every_shown_row_is_the_full_lists_row(self, four_codes, ticked):
        everything = {e["code_id"]: e for e in _cmp(four_codes)["codes"]}
        shown = _cmp(four_codes, code_ids=ticked)["codes"]
        assert {e["code_id"] for e in shown} == set(ticked)
        for entry in shown:
            assert entry == everything[entry["code_id"]]

    def test_the_rows_keep_the_full_lists_order(self, four_codes):
        order = [e["code_id"] for e in _cmp(four_codes)["codes"]]
        ticked = [Z, NOVAR, X]
        assert [e["code_id"] for e in _cmp(four_codes, code_ids=ticked)["codes"]] == [
            c for c in order if c in ticked]

    def test_three_groups_too(self, four_codes):
        for pid in range(17, 25):
            four_codes.person(pid, "Volunteer", 1, {X: 1 if pid < 20 else 0, Z: 1 if pid < 22 else 0})
        everything = {e["code_id"]: e for e in _cmp(four_codes)["codes"]}
        (y,) = _cmp(four_codes, code_ids=[Y])["codes"]
        assert y == everything[Y] and y["test"]["p_adjusted"] > y["test"]["p_value"]

    def test_the_basis_says_how_many_were_tested_and_how_many_are_shown(self, four_codes):
        whole, two = _cmp(four_codes)["basis"], _cmp(four_codes, code_ids=[Y, NOVAR])["basis"]
        # X, Y and Z are tested; nobody used one code and one is universal.
        assert (whole["family_size"], whole["family_shown"]) == (3, 3)
        assert (two["family_size"], two["family_shown"]) == (3, 1), "a row with no test is not a test"
        for key in ("family_reachable", "tarone_family_size", "tested_groups", "correction"):
            assert two[key] == whole[key]

    def test_a_retired_code_is_not_in_the_family(self, four_codes):
        four_codes.db.get(Code, Z).is_active = False
        four_codes.db.flush()
        r = _cmp(four_codes, code_ids=[Y, Z])
        assert [e["code_id"] for e in r["codes"]] == [Y] and r["basis"]["family_size"] == 2

    def test_what_describes_the_people_does_not_move(self, four_codes):
        """The gather reads every code now: who has material, and who has no coding, must read
        as they did for a ticked subset."""
        four_codes.person(30, "Staff", 2, {UNCLEAR: 2})     # marked, never coded
        four_codes.person(31, None, 1, {X: 1})
        whole, one = _cmp(four_codes), _cmp(four_codes, code_ids=[Z])
        assert one["group_totals"] == whole["group_totals"]
        assert one["group_totals"]["Staff"]["without_coding"] == 5   # 13–16, and person 30
        assert one["scope"] == whole["scope"]


# ── The code that forms the groups (D411) ────────────────────────────────────


class Coded(Study):
    """Sixteen people with a document each, all finished. The first eight carry *Trust* (or,
    with ``synonym``, half of them its synonym *Faith*); five carry *Workload*."""

    def __init__(self, db, synonym=False):
        super().__init__(db)
        self.faith = self.code("Faith")
        if synonym:
            group = self.add(CodeEquivalenceGroup(
                project_id=self.pid, label="Trust", canonical_code_id=self.trust.id))
            self.trust.code_equivalence_group_id = group.id
            self.faith.code_equivalence_group_id = group.id
            db.flush()
        documents = []
        for i in range(16):
            person = self.add(Participant(project_id=self.pid, identifier=f"P{i:02d}"))
            document = self.add(Document(
                project_id=self.pid, name=f"D{i}", source_filename="d.txt", source_format="txt",
                participant_id=person.id))
            passage = self.add(Segment(document_id=document.id, sequence_order=0, text="Words."))
            documents.append(document)
            if i < 8:
                self.apply(self.faith if synonym and i % 2 else self.trust, passage)
            if i in (0, 1, 2, 3, 8):
                self.apply(self.workload, passage)
        self.mark(*documents, codes=[self.trust, self.workload, self.faith])
        self.put(self.trust, self.workload)
        self.refresh()

    def compare(self, column, **kw):
        return get_demographic_comparison(self.db, self.pid, group_by_column_id=column.id, **kw)

    def made_from(self, *columns, computed=False, column_type=ColumnType.NOMINAL, **kw):
        """A variable of the researcher's own whose answers come from ``columns``."""
        link = ({"source": "computed", "expression": "…",
                 "depends_on_column_ids": json.dumps([c.id for c in columns])} if computed
                else {"source": "manual", "derived_from_column_id": columns[0].id})
        n = 50 + self.db.query(DatasetColumn).filter(
            DatasetColumn.dataset_id == self.table.id).count()
        made = self.add(DatasetColumn(
            dataset_id=self.table.id, column_text=f"Mine {n}", column_type=column_type,
            sequence_order=n, display_order=n, **link, **kw))
        for cell in self.db.query(DatasetValue).filter(DatasetValue.column_id == columns[0].id).all():
            said = "Trusting" if cell.value_text in ("Applied", "Trusting") else "Other"
            self.add(DatasetValue(row_id=cell.row_id, column_id=made.id, value_text=said))
        return made


def _names(result):
    return {e["code_name"] for e in result["codes"]}


class TestTheCodeThatFormsTheGroups:
    def test_it_has_no_row_no_test_and_no_place_in_the_family(self, db_session):
        s = Coded(db_session)
        r = s.compare(s.columns()["Trust (code)"])
        assert r["groups"] == ["Applied", "Not applied"]
        assert _names(r) == {"Workload", "Faith", "Unclear"}
        assert r["basis"]["family_size"] == 1                 # Workload: nobody used Faith
        assert r["basis"]["grouping_codes"] == ["Trust"]

    def test_the_codes_left_are_corrected_as_if_it_were_not_there(self, db_session):
        s = Coded(db_session)
        (entry,) = s.compare(s.columns()["Trust (code)"], code_ids=[s.workload.id])["codes"]
        assert entry["test"]["p_adjusted"] == entry["test"]["p_value"]

    def test_ticking_it_does_not_bring_it_back(self, db_session):
        s = Coded(db_session)
        r = s.compare(s.columns()["Trust (code)"], code_ids=[s.trust.id])
        assert r["codes"] == [] and r["basis"]["family_shown"] == 0
        assert r["basis"]["grouping_codes"] == ["Trust"]

    def test_it_is_found_from_the_column_never_its_heading(self, db_session):
        s = Coded(db_session)
        column = s.columns()["Trust (code)"]
        column.column_text = column.column_name = "Workload (code)"
        db_session.flush()
        assert s.compare(column)["basis"]["grouping_codes"] == ["Trust"]

    def test_its_synonyms_go_with_it(self, db_session):
        s = Coded(db_session, synonym=True)
        r = s.compare(s.columns()["Trust (code)"])
        assert _names(r) == {"Workload", "Unclear"} and r["basis"]["family_size"] == 1
        assert r["basis"]["grouping_codes"] == ["Trust", "Faith"]

    def test_a_retired_synonym_is_not_said_to_be_left_out(self, db_session):
        s = Coded(db_session, synonym=True)
        s.faith.is_active = False
        db_session.flush()
        assert s.compare(s.columns()["Trust (code)"])["basis"]["grouping_codes"] == ["Trust"]

    def test_a_variable_derived_from_it_to_any_depth(self, db_session):
        s = Coded(db_session)
        copy = s.made_from(s.columns()["Trust (code)"])
        again = s.made_from(copy)
        for column in (copy, again):
            assert s.compare(column)["basis"]["grouping_codes"] == ["Trust"]

    def test_a_variable_computed_from_two_of_them_leaves_both_out(self, db_session):
        s = Coded(db_session)
        columns = s.columns()
        both = s.made_from(columns["Trust (code)"], columns["Workload (code)"], computed=True)
        r = s.compare(both)
        assert r["basis"]["grouping_codes"] == ["Trust", "Workload"]
        assert _names(r) == {"Faith", "Unclear"}

    def test_a_copy_used_as_a_demographic(self, db_session):
        """`group_by_subtype` reaches the column by its name, not its id."""
        s = Coded(db_session)
        s.made_from(s.columns()["Trust (code)"], column_type=ColumnType.DEMOGRAPHIC,
                    demographic_subtype="Outlook")
        r = get_demographic_comparison(db_session, s.pid, group_by_subtype="Outlook")
        assert r["groups"] == ["Other", "Trusting"]
        assert r["basis"]["grouping_codes"] == ["Trust"] and "Trust" not in _names(r)

    def test_a_variable_that_depends_on_itself_ends(self, db_session):
        s = Coded(db_session)
        a = s.made_from(s.columns()["Trust (code)"])
        a.depends_on_column_ids = json.dumps([a.id])
        db_session.flush()
        assert s.compare(a)["basis"]["grouping_codes"] == ["Trust"]

    def test_a_link_out_of_the_table_is_not_followed(self, db_session):
        """An import keeps an id it could not resolve, which can be another project's column."""
        s, other = Coded(db_session), Coded(db_session)
        mine = s.made_from(s.columns()["Fully coded"])
        mine.derived_from_column_id = None
        mine.depends_on_column_ids = json.dumps([other.columns()["Trust (code)"].id])
        db_session.flush()
        assert codes_behind(db_session, s.pid, [mine]) == frozenset()
        assert codes_behind(db_session, other.pid, [other.columns()["Trust (code)"]]) == {other.trust.id}

    def test_fully_coded_names_no_code(self, db_session):
        s = Coded(db_session)
        r = s.compare(s.columns()["Fully coded"])
        assert r["basis"]["grouping_codes"] == []

    def test_an_ordinary_variable_leaves_nothing_out(self, four_codes):
        r = get_demographic_comparison(four_codes.db, PID, group_by_column_id=DOC_COL)
        assert r["basis"]["grouping_codes"] == [] and len(r["codes"]) == 5


def test_the_new_facts_ride_every_response(db_session):
    s = Coded(db_session)
    column = s.columns()["Trust (code)"]
    for kw in ({}, {"unit": cb.COMPARISON_UNIT_PASSAGE}, {"participant_ids": [1]}):
        basis = schemas.DemographicComparisonResponse.model_validate(s.compare(column, **kw)).basis
        assert set(basis.model_dump()) == set(schemas.ComparisonBasis.model_fields)
    # Passages are never tested, and the code is compared with itself all the same.
    assert s.compare(column, unit=cb.COMPARISON_UNIT_PASSAGE)["basis"]["grouping_codes"] == ["Trust"]


# ── The CSV ──────────────────────────────────────────────────────────────────


def _csv(db, pid, **kw):
    from app.routers.code_analysis import demographic_comparison_csv

    async def go():
        resp = demographic_comparison_csv(
            project_id=pid, group_by_subtype=kw.get("subtype"), code_ids=kw.get("code_ids"),
            conversation_ids=None, text_column_ids=None, exclude_facilitator=True,
            participant_ids=None, coder_ids=None, layer_scope=None,
            group_by_column_id=kw.get("column"), user=db.get(User, 1), db=db)
        chunks = [c async for c in resp.body_iterator]
        return "".join(c if isinstance(c, str) else c.decode() for c in chunks)

    rows = list(csv.reader(io.StringIO(asyncio.run(go()))))
    start = next(i for i, r in enumerate(rows) if r and r[0] == "Code")
    return [r[0] for r in rows[:start]], rows[start:]


class TestTheCsv:
    SHOWN = "p is adjusted across the 3 codes tested, 1 shown (discrete Holm)."

    def test_it_says_when_the_rows_are_not_the_whole_family(self, four_codes):
        notes, rows = _csv(four_codes.db, PID, subtype="Role", code_ids=str(Y))
        assert self.SHOWN in notes
        y = dict(zip(rows[0], rows[1]))
        assert float(y["p-value (adjusted, discrete Holm)"]) > 0.05 and y["Sig"] == ""

    def test_and_nothing_when_they_are(self, four_codes):
        """The header stays the first line of an ordinary file, as in 1.9.0."""
        notes, rows = _csv(four_codes.db, PID, subtype="Role")
        assert not [n for n in notes if n.startswith("p is adjusted")] and len(rows) == 6

    def test_nor_when_no_row_shown_was_tested(self, four_codes):
        notes, _ = _csv(four_codes.db, PID, subtype="Role", code_ids=str(NOVAR))
        assert not [n for n in notes if n.startswith("p is adjusted")]

    def test_it_names_the_code_left_out(self, db_session):
        s = Coded(db_session)
        notes, rows = _csv(db_session, s.pid, column=s.columns()["Trust (code)"].id)
        assert '"Trust" is left out because its coding forms these groups.' in notes
        assert "Trust" not in [r[0] for r in rows]

    def test_a_heading_never_denies_its_own_group(self, db_session):
        """Grouped by a code the groups ARE *Applied* and *Not applied*, so "it was applied to"
        made "Not applied (Participants it was applied to)" (driven, 2026-12-17)."""
        s = Coded(db_session)
        _, rows = _csv(db_session, s.pid, column=s.columns()["Trust (code)"].id)
        assert {"Not applied (Participants with this code)", "Applied (Participants with this code)"} <= set(rows[0])


class TestTheWords:
    """The screen and the CSV say the same thing: `lib/comparison-basis.ts` mirrors these."""

    TS = Path(__file__).resolve().parents[2] / "frontend" / "src" / "lib" / "comparison-basis.ts"

    @pytest.mark.parametrize("names, said", [
        ([], None),
        (["Trust"], '"Trust" is left out because its coding forms these groups.'),
        (["Trust", "Faith"],
         '"Trust" and "Faith" are left out because their coding forms these groups.'),
        (["A", "B", "C"],
         '"A", "B" and "C" are left out because their coding forms these groups.'),
    ])
    def test_who_is_left_out(self, names, said):
        assert cb.grouping_codes_note(names) == said

    def test_the_client_says_the_same(self):
        src = self.TS.read_text(encoding="utf-8")
        one, many = cb.GROUPING_CODE_LEFT_OUT, cb.GROUPING_CODES_LEFT_OUT
        assert f"export const GROUPING_CODE_LEFT_OUT = '{one}'" in src
        assert f"export const GROUPING_CODES_LEFT_OUT = '{many}'" in src
        # The family's half-sentence: the numbers are the basis's, the words are these.
        assert re.search(r"p is adjusted across the \$\{[^}]+\} codes tested, \$\{[^}]+\} shown", src)
