"""#1729 — who may make a MACHINE primary (``RecodeDefinition.is_auto_detected``).

``value_labels.keeps_unmapped_numbers`` reads "auto and not ordinal" as "the
value-label primary". That is not a property of the flag — it is a property of
the list of code that sets it True, which today is exactly two writers:

  * ``services/dataset_import.py::import_dataset_csv`` — the label-format import,
    gated to ORDINAL columns (an out-of-scale code imports with NO number);
  * ``services/value_labels.py::apply_value_labels`` — the editor and the wizard's
    ``cells_are_codes`` (an undeclared code KEEPS its number), on any type.

On an ordinal column the two are identical at rest with opposite answers, which is
why the predicate excludes ordinal (#1730). On every other type only the second
can have written the flag — so a THIRD writer, or the first one losing its ordinal
gate, silently changes what an append or an un-declaration stores. This scan and
the gate pin keep that from happening unnoticed.

⚠️ The scan sees a LITERAL ``True`` (keyword, attribute assignment, dict key,
``setattr``). A non-literal value is fail-closed against ``PASS_THROUGHS`` — the
two response builders that copy the stored flag onto the wire. ⚠️ The
``.mmproject`` import copies the column generically (``_entity_kwargs``); it
carries a flag a writer already set, together with the column's type, so it
preserves provenance rather than creating it.
"""
import ast
from pathlib import Path

from tests.guard_support import APP_DIR, app_files

from app.models.dataset import Dataset, DatasetColumn
from app.models.project import Project
from app.models.recode import RecodeDefinition
from app.services.dataset_import import import_dataset_csv

KNOWN_WRITERS = {
    ("services/dataset_import.py", "import_dataset_csv"),
    ("services/value_labels.py", "apply_value_labels"),
}

#: Sites that set the attribute from a VARIABLE — each copies the stored flag.
PASS_THROUGHS = {
    ("routers/recode.py", "_definition_to_response"),
    ("routers/dataset.py", "_recode_definition_summary"),
}

FIELD = "is_auto_detected"

WHY = (
    "keeps_unmapped_numbers (services/value_labels.py) treats an is_auto_detected "
    "scale_map on a NON-ordinal column as the value-label primary, because only "
    "apply_value_labels makes one there. A new writer of is_auto_detected=True "
    "breaks that inference: decide what an appended or un-declared code should "
    "store under ITS primary, then update KNOWN_WRITERS and the predicate together "
    "(#1729, #1730)."
)


def _is_true(node) -> bool:
    return isinstance(node, ast.Constant) and node.value is True


def _is_false(node) -> bool:
    return isinstance(node, ast.Constant) and node.value is False


def _names_field(node) -> bool:
    return (
        (isinstance(node, ast.Attribute) and node.attr == FIELD)
        or (isinstance(node, ast.Constant) and node.value == FIELD)
    )


def scan_source(source: str, rel: str):
    """``(writers, other)``: sites setting the flag to a literal True, and sites
    setting it from anything but a literal — each as ``(rel, enclosing function)``."""
    tree = ast.parse(source)
    writers: set[tuple[str, str]] = set()
    other: set[tuple[str, str]] = set()

    def classify(value, where):
        if _is_true(value):
            writers.add(where)
        elif not _is_false(value):
            other.add(where)

    def visit(node, func_name):
        if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
            func_name = node.name
        where = (rel, func_name)
        if isinstance(node, ast.keyword) and node.arg == FIELD:
            classify(node.value, where)
        elif isinstance(node, (ast.Assign, ast.AnnAssign, ast.AugAssign)):
            targets = node.targets if isinstance(node, ast.Assign) else [node.target]
            if node.value is not None and any(
                isinstance(t, ast.Attribute) and t.attr == FIELD for t in targets
            ):
                classify(node.value, where)
        elif isinstance(node, ast.Dict):
            for key, value in zip(node.keys, node.values):
                if key is not None and _names_field(key):
                    classify(value, where)
        elif (
            isinstance(node, ast.Call)
            and isinstance(node.func, ast.Name) and node.func.id == "setattr"
            and len(node.args) >= 3 and _names_field(node.args[1])
        ):
            classify(node.args[2], where)
        for child in ast.iter_child_nodes(node):
            visit(child, func_name)

    visit(tree, "<module>")
    return writers, other


def _scan_app():
    files = app_files(floor=150, sentinels=(
        "services/dataset_import.py", "services/value_labels.py", "routers/recode.py",
    ))
    writers: set = set()
    other: set = set()
    for path in files:
        rel = path.relative_to(APP_DIR).as_posix()
        w, o = scan_source(Path(path).read_text(encoding="utf-8"), rel)
        writers |= w
        other |= o
    return writers, other


def test_exactly_the_two_known_writers_make_a_machine_primary():
    writers, _ = _scan_app()
    assert writers == KNOWN_WRITERS, f"{sorted(writers ^ KNOWN_WRITERS)}: {WHY}"


def test_every_non_literal_write_is_a_known_pass_through():
    _, other = _scan_app()
    assert other == PASS_THROUGHS, (
        f"{sorted(other ^ PASS_THROUGHS)} sets {FIELD} from a non-literal value. If it "
        f"can set it True it is a WRITER: {WHY}"
    )


def test_the_matcher_fires_on_every_spelling_of_a_write():
    """Predicate falsifier: a scan that cannot see a writer passes by seeing none."""
    planted = '''
def via_keyword():
    RecodeDefinition(is_auto_detected=True)

def via_attribute(d):
    d.is_auto_detected = True

def via_update(q):
    q.update({RecodeDefinition.is_auto_detected: True})

def via_dict():
    return {"is_auto_detected": True}

def via_setattr(d):
    setattr(d, "is_auto_detected", True)

def via_variable(d, flag):
    d.is_auto_detected = flag

def harmless(d):
    d.is_auto_detected = False
    RecodeDefinition(is_auto_detected=False)
'''
    writers, other = scan_source(planted, "planted.py")
    assert {fn for _, fn in writers} == {
        "via_keyword", "via_attribute", "via_update", "via_dict", "via_setattr",
    }
    assert {fn for _, fn in other} == {"via_variable"}


def _import_with_labels(db, pid, column_type):
    db.add(Project(id=pid, name="writers", user_id=1))
    db.flush()
    import_dataset_csv(
        db=db, project_id=pid, name="D",
        column_configs=[{
            "column_index": 0, "column_type": column_type, "column_text": "q",
            "column_name": "q", "scale_labels": ["Low", "High"], "scale_values": [1, 2],
        }],
        file_contents="q\nLow\nHigh\n",
    )
    db.flush()
    ds = db.query(Dataset).filter_by(project_id=pid).one()
    col = db.query(DatasetColumn).filter_by(dataset_id=ds.id).one()
    return db.query(RecodeDefinition).filter_by(column_id=col.id).all()


def test_the_import_makes_a_machine_primary_on_ordinal_columns_only(db_session):
    """The import writer's ORDINAL gate is half of the inference: without it a
    non-ordinal auto primary could be the import's, whose answer is the opposite."""
    ordinal = _import_with_labels(db_session, 17291, "ordinal")
    assert [(d.is_primary, d.is_auto_detected) for d in ordinal] == [(True, True)], (
        "positive control: the import does make one on an ordinal column"
    )
    for pid, column_type in ((17292, "nominal"), (17293, "numeric")):
        assert _import_with_labels(db_session, pid, column_type) == [], (
            f"the import made a primary on a {column_type} column: {WHY}"
        )
