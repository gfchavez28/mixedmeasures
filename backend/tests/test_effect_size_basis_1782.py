"""#1782 (F-10) — a group comparison's `effect_size_basis` is a stated basis.

Cohen's d has more than one denominator in use; this app's is the POOLED SD
(`statistical_tests.py::pooled_cohens_d`), beside a WELCH t, which pools nothing. The result
states it and the client names it from that (`frontend/src/lib/group-comparison-display.ts`),
never from the effect-size type — the internal design notes's seventeenth member.

The values are hand-mirrored (no codegen), so this is the cross-language contract, and it is
BEHAVIOURAL on the Python side: the four runners are called through `_run_test` and the bases
they actually emit are read (the #1424 shape).
"""
import re
from pathlib import Path

from app.schemas.comparison import TestResult
from app.services.comparisons import EFFECT_SIZE_BASIS_POOLED_SD, _run_test

TS_MIRROR = (
    Path(__file__).resolve().parents[2] / "frontend" / "src" / "lib" / "group-comparison-display.ts"
)

_GROUPS2 = {"a": [3.0, 4.0, 4.0, 5.0, 5.0, 6.0], "b": [2.0, 3.0, 3.0, 4.0, 2.0, 1.0]}
_GROUPS3 = {**_GROUPS2, "c": [6.0, 7.0, 5.0, 8.0, 7.0, 6.0]}
_CASES = {
    "independent_t_test": (_GROUPS2, False),
    "one_way_anova": (_GROUPS3, False),
    "mann_whitney_u": (_GROUPS2, True),
    "kruskal_wallis": (_GROUPS3, True),
}


def _results() -> dict[str, dict]:
    out = {}
    for test_type, (grouped, nonparametric) in _CASES.items():
        result, reason = _run_test(grouped, list(grouped), test_type, True, nonparametric=nonparametric)
        assert reason is None, f"{test_type} did not compute: {reason}"
        out[test_type] = result
    return out


def _ts_bases() -> set[str]:
    src = TS_MIRROR.read_text(encoding="utf-8")
    consts = dict(re.findall(r"export const (EFFECT_BASIS_\w+) = '([^']+)'", src))
    block = re.search(r"const EFFECT_BASES = \{(.*?)\} satisfies", src, re.S)
    assert consts and block, "could not read the client's basis map"
    keys = re.findall(r"\[(EFFECT_BASIS_\w+)\]:", block.group(1))
    assert keys, "the client's basis map is empty"
    return {consts[k] for k in keys}


def test_every_cohens_d_states_the_pooled_sd():
    results = _results()
    assert results["independent_t_test"]["effect_size_type"] == "cohens_d"
    assert results["independent_t_test"]["effect_size_basis"] == EFFECT_SIZE_BASIS_POOLED_SD


def test_a_type_with_one_definition_states_none():
    for test_type, result in _results().items():
        if result["effect_size_type"] != "cohens_d":
            assert result.get("effect_size_basis") is None, test_type


def test_the_client_knows_every_basis_the_server_sends():
    sent = {r["effect_size_basis"] for r in _results().values() if r.get("effect_size_basis")}
    assert sent  # self-check: the population is not empty
    assert sent == _ts_bases()


def test_the_basis_reaches_the_wire():
    """#855's class: a key the schema does not declare is dropped in production."""
    t = _results()["independent_t_test"]
    t["p_adjusted"] = t["p"]          # the comparison adds it, once every row has run (#1859)
    assert TestResult(**t).model_dump()["effect_size_basis"] == EFFECT_SIZE_BASIS_POOLED_SD
