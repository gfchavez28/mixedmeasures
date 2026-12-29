"""The codes on one person's words, and how many people each code was applied to (row 63, D420).

The participant page's two reads, kept apart because their costs are: `person_codes` is one
person, narrowed in SQL; `codes_by_group` walks everybody's passages, so it is asked once per
project and coder scope and NEVER per person — reading people one after another must not
repeat it.

🔴 **One rule with the code-by-group comparison.** The passages are `code_analysis.passage_arms`
(interviewer turns out, a joined passage once, a non-answer is nothing said), a person is in a
group's count only with material, and *the same role* is the comparison's own grouping. So
"3 of 8" here is the 3 of 8 there (`test_participant_codes.py` asks both). Codes are the
comparison's too — active ones — less the universal ones, which say nothing about a person.

🔴 **Counts and names, never a verdict** (D420): no word here says a person is typical.
"""

from __future__ import annotations

from collections import defaultdict
from dataclasses import dataclass

from sqlalchemy import func
from sqlalchemy.orm import Session

from ..models.code import Code
from ..models.code_application import CodeApplication
from ..models.code_category import CodeCategory
from . import participant_filter as pf
from .code_analysis import (
    GroupingColumnError, _build_participant_group_map, _coder_filter, gather_participant_codes,
    passage_arms,
)
from .code_variables import (
    CODE_BASIS_ONE_CODER, CODE_BASIS_TEAM, Settings, people_filled, read_choices,
)
from .coding_marks import CONVERSATION, DOCUMENT, QUESTION, Source

#: `passage_arms`' kind → (the filter's kind, the mark's source kind, the wire's count).
_KINDS = {
    "conv": (pf.TURN, CONVERSATION, "turns"),
    "doc": (pf.DOCUMENT, DOCUMENT, "document_segments"),
    "col": (pf.ANSWER, QUESTION, "answers"),
}

#: The comparison's own *Compare By* for a person's role (`_build_participant_group_map`).
ROLE = "role"

#: A group of one is the person alone: nothing to compare them with.
MIN_GROUP = 2


def _no_passages() -> dict[str, int]:
    return {wire: 0 for _f, _s, wire in _KINDS.values()}


def _listed_codes(db: Session, project_id: int) -> dict[int, tuple[str, str | None]]:
    """Code id → (its name, its category's), in codebook order: active and not universal."""
    return {
        code_id: (name, category)
        for code_id, name, category in (
            db.query(Code.id, Code.name, CodeCategory.name)
            .outerjoin(CodeCategory, Code.category_id == CodeCategory.id)
            .filter(Code.project_id == project_id, Code.is_active.is_(True),
                    Code.is_universal.is_(False))
            .order_by(Code.numeric_id, Code.id)
        )
    }


def _roles(db: Session, project_id: int, coder_ids: list[int] | None) -> dict[int, str]:
    """Person → role, as the comparison groups by it.

    While blind (``coder_ids``) a role worked out from colleagues' ratings is withheld whole
    (#1615): then nobody has one here, and the page compares with everyone.
    """
    try:
        return _build_participant_group_map(db, project_id, ROLE, blind_scope=coder_ids)
    except GroupingColumnError:
        return {}


def person_codes(
    db: Session, project_id: int, participant_id: int, *, coder_ids: list[int] | None,
) -> dict:
    """What this person said, how much of it is coded, and with which codes.

    ``coder_ids``: the viewer alone while colleagues' coding is hidden, else None. It never
    narrows ``material``: how much somebody said is not coding.
    """
    listed = _listed_codes(db, project_id)
    universal = [cid for (cid,) in db.query(Code.id).filter(
        Code.project_id == project_id, Code.is_universal.is_(True))]
    material, coded = _no_passages(), _no_passages()
    on_code: dict[int, dict[str, int]] = defaultdict(_no_passages)
    sources: set[Source] = set()

    for kind, _person, source, unit_id, _words, target, table, scope, _grouped in passage_arms(
        db, project_id, conversation_ids=None, document_ids=None, text_column_ids=None,
        exclude_facilitator=True,
    ):
        filter_kind, source_kind, wire = _KINDS[kind]

        def theirs(query):
            return pf.narrow_to_participants(scope(query), filter_kind, [participant_id])

        for source_id, n in theirs(
            db.query(source, func.count(unit_id)).select_from(table)
        ).group_by(source):
            sources.add(Source(source_kind, source_id))
            material[wire] += n

        def codings(*columns):
            return _coder_filter(
                theirs(db.query(*columns).select_from(CodeApplication)
                       .join(table, target == table.id)),
                coder_ids, None)

        # "Coded" is every gauge's meaning (invariant J-A): something other than a universal code.
        any_code = codings(func.count(func.distinct(target)))
        if universal:
            any_code = any_code.filter(CodeApplication.code_id.notin_(universal))
        coded[wire] = any_code.scalar() or 0
        for code_id, n in codings(
            CodeApplication.code_id, func.count(func.distinct(target))
        ).group_by(CodeApplication.code_id):
            if code_id in listed:
                on_code[code_id][wire] = n

    order = {code_id: i for i, code_id in enumerate(listed)}
    return {
        "material": material,
        "coded": coded,
        "codes": [
            {"code_id": code_id, "code_name": listed[code_id][0],
             "category_name": listed[code_id][1], "applied_to": on_code[code_id]}
            for code_id in sorted(on_code, key=lambda c: (-sum(on_code[c].values()), order[c]))
        ],
        "role": _roles(db, project_id, coder_ids).get(participant_id),
        "finished_code_ids": _finished(db, project_id, participant_id, sources, list(listed),
                                       coder_ids),
    }


def _finished(
    db: Session, project_id: int, participant_id: int, sources: set[Source],
    code_ids: list[int], coder_ids: list[int] | None,
) -> list[int]:
    """The codes everything this person said is marked fully coded for: *Fully coded*'s own rule
    (`code_variables.people_filled`), over the sources they are in.

    🔴 Whose marks: the team's, or while blind the viewer's own — a colleague's mark is a
    colleague's progress. Any other scope finishes nothing: a claim nobody here made.
    """
    if not sources or not code_ids:
        return []
    if not coder_ids:
        basis, coder_id = CODE_BASIS_TEAM, None
    elif len(coder_ids) == 1:
        basis, coder_id = CODE_BASIS_ONE_CODER, coder_ids[0]
    else:
        return []
    reading = read_choices(db, project_id, Settings(
        basis=basis, coder_id=coder_id,
        question_ids=frozenset(s.id for s in sources if s.type == QUESTION),
    ), code_ids)
    done = people_filled(db, reading, {participant_id: frozenset(sources)}).get(
        participant_id, frozenset())
    return [code_id for code_id in code_ids if reading.effective[code_id] in done]


@dataclass
class _Group:
    people: int = 0
    without_coding: int = 0

    def __post_init__(self) -> None:
        self.on_code: dict[int, int] = defaultdict(int)


def codes_by_group(db: Session, project_id: int, *, coder_ids: list[int] | None) -> dict:
    """For everyone, and for each role: how many people have material, and how many of them
    each code was applied to.

    🔴 `without_coding` rides every count, as the comparison's does (#1626): somebody with
    nothing coded counts as *not applied* for every code, so the page says how many there are.
    """
    gathered = gather_participant_codes(
        db, project_id, conversation_ids=None, document_ids=None, text_column_ids=None,
        exclude_facilitator=True, participant_ids=None, code_ids=None, coder_ids=coder_ids,
        layer_scope=None,
    )
    listed = _listed_codes(db, project_id)
    roles = _roles(db, project_id, coder_ids)
    everyone = _Group()
    by_role: dict[str, _Group] = defaultdict(_Group)

    def groups_of(person: int) -> list[_Group]:
        role = roles.get(person)
        return [everyone] if role is None else [everyone, by_role[role]]

    for person in gathered.person_passages:
        for group in groups_of(person):
            group.people += 1
            group.without_coding += person not in gathered.coded_people
    # A person has one row per kind of source, so a code on a turn and an answer is two rows.
    for person, code_id in {(p, c) for p, c, _n in gathered.person_codes if p is not None}:
        if code_id in listed:
            for group in groups_of(person):
                group.on_code[code_id] += 1

    def out(role: str | None, group: _Group) -> dict:
        return {
            "role": role, "people": group.people, "without_coding": group.without_coding,
            "codes": [{"code_id": c, "people": group.on_code[c]}
                      for c in listed if group.on_code.get(c)],
        }

    return {
        "codes": [{"code_id": c, "code_name": name} for c, (name, _category) in listed.items()
                  if everyone.on_code.get(c)],
        "everyone": out(None, everyone) if everyone.people >= MIN_GROUP else None,
        "roles": [out(role, group) for role, group in sorted(by_role.items())
                  if group.people >= MIN_GROUP],
    }
