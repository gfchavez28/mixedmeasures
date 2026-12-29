"""Variable Groups: what a request the PAGE sends does (#2129, #2131, #2146).

- a suggested pair is accepted with the page's own payload, which carries no label (#2131);
- *Add…* sends one request: stored in the order sent, and a refusal stores nothing (#2146, #2129);
- a variable whose group was deleted keeps its link (results read it) and can be grouped again:
  with the variables it is linked with it keeps the link, without them it leaves it.
"""
import asyncio

import pytest
from fastapi import HTTPException

from app.models.analysis_domain import AnalysisDomain, AnalysisDomainMember
from app.models.dataset import ColumnType, Dataset, DatasetColumn
from app.models.equivalence_group import EquivalenceGroup
from app.models.metric import MetricDefinition
from app.models.project import Project
from app.models.user import User
from app.routers.analysis_domains import (
    add_members,
    bulk_create_domains,
    create_domain,
    delete_domain,
    suggest_domains,
)
from app.schemas.analysis_domain import (
    AnalysisDomainAddMembers,
    AnalysisDomainBulkCreate,
    AnalysisDomainCreate,
    DomainMemberInput,
)
from app.services.metrics import decompose_domain_sources
from tests.conftest import mock_request

PID = 21290
# (id, dataset, code, text, type): three datasets; the texts of the pairs are alike enough to pair.
COLUMNS = [
    (11, 1, "JB_1", "Job level in the organisation", ColumnType.ORDINAL),
    (12, 1, "CF_1", "Pay is explained clearly", ColumnType.ORDINAL),
    (13, 1, "CF_2", "Pay decisions are consistent", ColumnType.ORDINAL),
    (14, 1, "G1", "Gender", ColumnType.DEMOGRAPHIC),
    (21, 2, "JB_1", "Job level in the organisation", ColumnType.ORDINAL),
    (24, 2, "SEX", "Sex recorded by payroll", ColumnType.DEMOGRAPHIC),
    (31, 3, "JB_1", "Job level in the organisation", ColumnType.ORDINAL),
]


@pytest.fixture
def db(db_session):
    db = db_session
    db.add(Project(id=PID, name="Groups", user_id=1))
    db.add_all([Dataset(id=i, project_id=PID, name=n) for i, n in ((1, "Survey"), (2, "Payroll"), (3, "Exit"))])
    db.flush()
    db.add_all([
        DatasetColumn(id=i, dataset_id=d, column_code=c, column_name=c, column_text=t,
                      column_type=ty, sequence_order=i, display_order=i)
        for i, d, c, t, ty in COLUMNS
    ])
    db.commit()
    return db


def _user(db):
    return db.query(User).filter(User.id == 1).one()


def _run(coro):
    return asyncio.run(coro)


def _members(*ids):
    return [DomainMemberInput(member_type="column", member_id=i) for i in ids]


def _link(db, *ids, label="A link"):
    eg = EquivalenceGroup(project_id=PID, label=label)
    db.add(eg)
    db.flush()
    for i in ids:
        db.get(DatasetColumn, i).equivalence_group = eg
    db.commit()
    return eg.id


def _create(db, name, *ids):
    return _run(create_domain(PID, AnalysisDomainCreate(name=name, members=_members(*ids)), _user(db), db))


def _add(db, domain_id, *ids):
    return _run(add_members(mock_request(), PID, domain_id, AnalysisDomainAddMembers(members=_members(*ids)), _user(db), db))


def _links(db, *ids):
    db.expire_all()
    return [db.get(DatasetColumn, i).equivalence_group_id for i in ids]


def _stored(db, domain_id):
    db.expire_all()
    return [m.member_id for m in db.query(AnalysisDomainMember)
            .filter(AnalysisDomainMember.domain_id == domain_id)
            .order_by(AnalysisDomainMember.sequence_order)]


def _suggest(db):
    return _run(suggest_domains(PID, _user(db), db)).suggestions


def _accept(db, suggestions):
    """Accept, with what `useSuggestGroups.ts::buildAcceptPayload` sends: the pairs, no label."""
    payload = {"domains": [
        {
            "name": s.name,
            "members": [{"member_type": "column", "member_id": m.member_id} for m in s.members],
            "equivalence_groups": [] if s.unpaired else [{"column_ids": slot} for slot in s.members_paired],
        }
        for s in suggestions
    ]}
    return _run(bulk_create_domains(
        request=mock_request(), project_id=PID,
        data=AnalysisDomainBulkCreate.model_validate(payload), user=_user(db), db=db,
    ))


# ── #2131 ────────────────────────────────────────────────────────────────────


def _job(db):
    return next(s for s in _suggest(db) if {m.member_id for m in s.members} == {11, 21, 31})


def test_a_suggested_pair_is_accepted_and_named_for_its_first_variable(db):
    job = _job(db)
    assert job.members_paired == [[11, 21, 31]]
    created = _accept(db, [job])
    assert created.created == 1
    assert _stored(db, created.domains[0].id) == [11, 21, 31]
    links = _links(db, 11, 21, 31)
    assert links[0] is not None and len(set(links)) == 1
    assert db.get(EquivalenceGroup, links[0]).label == "Job level in the organisation"


def test_a_label_longer_than_the_column_holds_is_cut(db):
    db.get(DatasetColumn, 11).column_text = "Job level in the organisation " * 20
    db.commit()
    _accept(db, [type("S", (), {"name": "Job", "unpaired": False, "members_paired": [[11, 21]],
                               "members": _members(11, 21)})])
    assert len(db.get(EquivalenceGroup, _links(db, 11)[0]).label) == 255


# ── #2146, #2129: one request, in order, all or none ─────────────────────────


def test_variables_are_stored_in_the_order_sent_after_those_already_there(db):
    group = _create(db, "Fairness", 12)
    _add(db, group.id, 13, 11)
    assert _stored(db, group.id) == [12, 13, 11]


def test_a_refused_list_adds_none_of_it(db):
    group = _create(db, "Level")
    with pytest.raises(HTTPException) as refusal:
        _add(db, group.id, 12, 11, 21)
    assert refusal.value.status_code == 409
    assert refusal.value.detail["error"] == "cross_dataset_unpaired"
    db.rollback()
    assert _stored(db, group.id) == []
    assert db.query(EquivalenceGroup).count() == 0


def test_a_group_reads_the_same_however_its_variables_came(db):
    """Created with them, given them by *Add…*, or by the *Add…* that made a link for each."""
    created, added = _create(db, "A", 12, 13), _create(db, "B")
    _add(db, added.id, 12, 13)

    def items(domain_id):
        return [(d.label, d.column_ids) for d in decompose_domain_sources(db, domain_id)]
    assert items(created.id) == items(added.id) == [("CF_1", [12]), ("CF_2", [13])]
    _link(db, 12)
    _link(db, 13)
    assert items(created.id) == [("CF_1", [12]), ("CF_2", [13])]


# ── #2129: the variables of a deleted group ──────────────────────────────────


def _delete(db, domain_id):
    _run(delete_domain(PID, domain_id, _user(db), db))


def test_a_deleted_groups_pair_is_grouped_again_with_the_link_it_had(db):
    link = _link(db, 11, 21)
    _delete(db, _create(db, "Level", 11, 21).id)
    assert _links(db, 11, 21) == [link, link], "a delete keeps the link: results read it"

    again = _create(db, "Level again")
    _add(db, again.id, 21, 11)
    assert _stored(db, again.id) == [21, 11]
    assert _links(db, 11, 21) == [link, link]


def test_a_deleted_groups_pair_can_be_suggested_and_accepted_again(db):
    link = _link(db, 11, 21, 31)
    _delete(db, _create(db, "Level", 11, 21, 31).id)
    job = _job(db)
    assert job.members_paired == [[11, 21, 31]] and job.pairing_reason == "already_linked"
    _accept(db, [job])
    assert _links(db, 11, 21, 31) == [link] * 3
    assert db.query(EquivalenceGroup).count() == 1, "no second link was made"


def test_the_link_decides_a_suggested_pair_before_the_text_does(db):
    """Two variables of one text in a dataset are ambiguous by text; a link says which is which."""
    db.add(DatasetColumn(id=15, dataset_id=1, column_code="JB_2", column_name="JB_2",
                         column_text="Job level in the organisation", column_type=ColumnType.ORDINAL,
                         sequence_order=15, display_order=15))
    db.add(DatasetColumn(id=25, dataset_id=2, column_code="JB_2", column_name="JB_2",
                         column_text="Job level in the organisation", column_type=ColumnType.ORDINAL,
                         sequence_order=25, display_order=25))
    db.delete(db.get(DatasetColumn, 31))
    db.commit()

    def cluster():
        return next(s for s in _suggest(db) if 11 in {m.member_id for m in s.members})
    assert cluster().unpaired, "the fixture is ambiguous without a link"
    _link(db, 11, 25)
    _link(db, 15, 21)
    paired = cluster()
    assert sorted(paired.members_paired) == [[11, 25], [15, 21]]
    _accept(db, [paired])


def test_links_of_one_variable_each_do_not_block_a_suggested_pair(db):
    """What *Add…* left behind until now: every variable with a link of its own."""
    for i in (11, 21, 31):
        _link(db, i)
    _accept(db, [_job(db)])
    links = _links(db, 11, 21, 31)
    assert len(set(links)) == 1
    assert [e.id for e in db.query(EquivalenceGroup)] == [links[0]], "the emptied links are gone"


@pytest.mark.parametrize("door", ["create", "add", "suggest"])
def test_one_of_a_linked_pair_joins_alone_and_leaves_the_link(db, door):
    """Its partner would be drawn in a group it is not a member of, and in *Unassigned* too."""
    link = _link(db, 11, 21)
    if door == "create":
        _create(db, "Alone", 11, 12)
    elif door == "add":
        _add(db, _create(db, "Alone").id, 11, 12)
    else:
        _accept(db, [type("S", (), {"name": "Alone", "unpaired": False, "members_paired": [],
                                    "members": _members(11, 12)})])
    assert _links(db, 11, 21) == [None, link]


def test_two_of_a_link_of_three_join_and_stay_linked_with_each_other(db):
    link = _link(db, 11, 21, 31, label="Job")
    group = _create(db, "Level", 11, 21)
    first, second, left = _links(db, 11, 21, 31)
    assert first == second != link and left == link
    assert db.get(EquivalenceGroup, first).label == "Job"
    assert _stored(db, group.id) == [11, 21]


def test_a_link_with_a_variable_in_a_group_is_left_alone(db):
    link = _link(db, 11, 21)
    group = _create(db, "Level", 11, 21)
    other = _create(db, "Other", 12)
    _add(db, other.id, 11)
    assert _links(db, 11, 21) == [link, link]
    assert _stored(db, group.id) == [11, 21]


def test_accepting_two_suggestions_never_spreads_a_link_over_two_groups(db):
    link = _link(db, 11, 21)
    _accept(db, [
        type("S", (), {"name": n, "unpaired": False, "members_paired": [], "members": _members(*ids)})
        for n, ids in (("One", (11, 12)), ("Two", (21,)))
    ])
    assert _links(db, 11, 21) == [None, link]


def test_leaving_a_link_marks_the_result_that_was_grouped_through_it(db):
    """A chart of two datasets by gender finds the second dataset's variable through the link."""
    _link(db, 14, 24)
    level = _link(db, 11, 21)
    group = _create(db, "Level", 11, 21)
    db.add(MetricDefinition(
        id=1, project_id=PID, name="Level by gender", metric_type="domain_aggregate",
        config="{}", input_source_type="dataset_domain", input_source_id=group.id, grouping_column_id=14,
        stale=False,
    ))
    db.commit()
    _create(db, "Both", 14, 24)
    db.expire_all()
    assert db.get(MetricDefinition, 1).stale is False, "the pair joined together: nothing moved"

    _delete(db, db.query(AnalysisDomain).filter(AnalysisDomain.name == "Both").one().id)
    _create(db, "Alone", 14)
    db.expire_all()
    assert db.get(MetricDefinition, 1).stale is True
    assert _links(db, 11, 21) == [level, level]
