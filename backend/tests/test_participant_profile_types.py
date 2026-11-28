"""The types a participant's profile panel shows — one set, two languages (#1762 DW-2).

`models/dataset.py::PARTICIPANT_PROFILE_TYPES` decides which linked values the profile panel
SHOWS (`routers/participants.py`); `lib/dataset-constants.ts::PARTICIPANT_PROFILE_TYPES`
decides where the Data view OFFERS *Show in participant profile*. The client used to exclude
only free text and skipped columns, so the toggle was offered — ticked — on an identifier
column, which no profile shows. Hand-mirrored with no codegen, so this test is the only thing
connecting them: a type offered and never shown is a toggle that does nothing.
"""

import re
from pathlib import Path

from app.models.dataset import PARTICIPANT_PROFILE_TYPES, ColumnType

DATASET_CONSTANTS_TS = (
    Path(__file__).resolve().parents[2] / "frontend" / "src" / "lib" / "dataset-constants.ts"
)


def _client_set() -> set[str]:
    assert DATASET_CONSTANTS_TS.exists(), (
        f"{DATASET_CONSTANTS_TS} not found — the client half moved. Update this path "
        "rather than deleting the test."
    )
    source = DATASET_CONSTANTS_TS.read_text(encoding="utf-8")
    found = re.search(
        r"export const PARTICIPANT_PROFILE_TYPES[^=]*=\s*\[([^\]]*)\]", source)
    assert found, "could not find PARTICIPANT_PROFILE_TYPES in dataset-constants.ts"
    return set(re.findall(r"'([a-z_]+)'", found.group(1)))


def test_the_server_and_the_client_name_the_same_types():
    client = _client_set()
    # A population floor: a regex matching an empty array would make the equality below
    # compare two empty sets the day the server's set were emptied.
    assert len(client) >= 5, sorted(client)
    assert {t.value for t in PARTICIPANT_PROFILE_TYPES} == client


def test_a_profile_never_shows_the_link_itself_or_free_text():
    assert ColumnType.IDENTIFIER not in PARTICIPANT_PROFILE_TYPES
    assert ColumnType.OPEN_TEXT not in PARTICIPANT_PROFILE_TYPES
    assert ColumnType.SKIP not in PARTICIPANT_PROFILE_TYPES


def test_the_profile_query_reads_the_set():
    """The router reads the shared set, not a hand-rolled list beside it (the seam's defect)."""
    router = Path(__file__).resolve().parents[1] / "app" / "routers" / "participants.py"
    source = router.read_text(encoding="utf-8")
    assert "PARTICIPANT_PROFILE_TYPES" in source
    assert "NON_TEXT_INCLUDED_TYPES" not in source
