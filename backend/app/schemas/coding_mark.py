"""The "fully coded" mark on the wire (#1629). Rules: `services/coding_marks.py`."""
from typing import Literal

from pydantic import BaseModel, Field

from .common import SQLITE_INTEGER_MAX, UTCTimestamp

#: `services/coding_marks.py::SOURCE_TYPES`, held equal by `test_coding_marks.py`.
CodingMarkSourceType = Literal["conversation", "document", "dataset_column"]


class CodingMarkSource(BaseModel):
    source_type: CodingMarkSourceType
    source_id: int = Field(ge=1, le=SQLITE_INTEGER_MAX)


class CodingMarksUpdate(BaseModel):
    """Mark, or unmark, sources as fully coded — the CALLER's own marks, whoever asks."""
    sources: list[CodingMarkSource] = Field(min_length=1, max_length=5_000)
    marked: bool


class CodingMarkCode(BaseModel):
    """A code the mark does not cover."""
    id: int
    name: str
    color: str | None = None


class CodingMarkResponse(BaseModel):
    """The caller's mark on one source."""
    source_type: CodingMarkSourceType
    source_id: int
    marked_at: UTCTimestamp
    #: How many codes the mark covers.
    code_count: int
    #: Codes in use that were added, brought back or merged since, so nobody has looked for
    #: them here. Marking again covers them.
    codes_to_check: list[CodingMarkCode]
    #: An open-text question's answers added since. 0 for a conversation or a document.
    new_answers: int


class CodingMarkCount(BaseModel):
    source_type: CodingMarkSourceType
    source_id: int
    coders: int


class CodingMarksResponse(BaseModel):
    marks: list[CodingMarkResponse]
    #: How many OTHER coders have marked each source — a count, never a name. None unless
    #: the request asked (`include_others`): it shows colleagues' progress, which blind mode
    #: withholds, so a caller that forgets to say it is blind learns nothing.
    others: list[CodingMarkCount] | None = None
