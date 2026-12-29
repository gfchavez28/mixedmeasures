"""Codes as participant variables on the wire (ROADMAP row 62). Rules:
`services/code_variables.py`."""
from typing import Annotated, Literal

from pydantic import BaseModel, Field

from .coding_mark import CodingMarkSource, CodingMarkSourceType
from .common import SQLITE_INTEGER_MAX, UTCTimestamp
from .dataset import CodeVariableProgress, RemovalPlanResponse

#: `services/code_variables.py::CODE_BASES`, held equal by `test_code_variables.py`.
CodeVariableBasis = Literal["team_decision", "one_coder"]

_Id = Annotated[int, Field(ge=1, le=SQLITE_INTEGER_MAX)]


class CodeVariablesUpdate(BaseModel):
    """The whole choice, not a change to it: a code left out stops being a variable."""
    code_ids: list[_Id] = Field(max_length=5_000)
    #: The open-text questions that count as a person's material.
    question_ids: list[_Id] = Field(max_length=5_000)
    basis: CodeVariableBasis = "team_decision"
    #: Under `one_coder`, whose. Left out, the coder already chosen stays chosen — which is
    #: how a viewer who was not told who it is can still change the codes.
    coder_id: _Id | None = None
    #: The CALLER's own "fully coded" marks ticked and unticked in the same window, written
    #: with the choice so that one refusal leaves both as they were.
    mark: list[CodingMarkSource] = Field(default_factory=list, max_length=5_000)
    unmark: list[CodingMarkSource] = Field(default_factory=list, max_length=5_000)


class CodeVariableSource(BaseModel):
    """Something a person's codes could have been applied to."""
    source_type: CodingMarkSourceType
    source_id: int
    name: str
    #: An open-text question's dataset.
    dataset_name: str | None = None
    #: How many participants have material in it.
    participants: int
    #: False for an open-text question that is not ticked. Conversations and documents
    #: always count.
    counted: bool
    #: An open-text question that already holds coding. Only the caller's own unless the
    #: request says the viewer is not blind.
    has_coding: bool | None = None


class CodeVariablesResponse(BaseModel):
    code_ids: list[int]
    basis: CodeVariableBasis
    coder_id: int | None = None
    #: One coder's coding was chosen, and the viewer is blind to whose.
    coder_hidden: bool = False
    sources: list[CodeVariableSource]
    #: Codes in use that count as one, a list for each group of them. A mark covers one only by
    #: listing all, so a blind viewer's window, told of no progress, needs them (#2233).
    synonyms: list[list[int]] = []
    #: How many codes can be variables before a size limit. None = no limit applies.
    room_for: int | None = None
    #: As the marks stand now, not as the table was last refreshed. None with no code chosen,
    #: and — since it shows how far colleagues have got — unless the request says the viewer
    #: is not blind (`include_team`) or it rests on the caller's own marks alone.
    progress: CodeVariableProgress | None = None


class CodeVariablesPreview(BaseModel):
    """What saving this choice would do. Nothing is written."""
    #: The codes that would be variables: a synonym chosen becomes its group's code. Empty
    #: beside a refusal of the codes themselves.
    code_ids: list[int] = Field(default_factory=list)
    columns_added: int = 0
    columns_removed: int = 0
    #: What goes with the removed variables, as *Delete variable* says it. None = none go.
    removal: RemovalPlanResponse | None = None
    #: Why saving would be refused, said before the click. None = it would not be.
    refusal: str | None = None
    #: As in `CodeVariablesResponse`, with the ticks of this choice counted.
    progress: CodeVariableProgress | None = None
    #: The sources keeping somebody wholly blank, and those keeping somebody blank for some of
    #: the codes only. None when `progress` is, for the same reason.
    unfinished: list[CodingMarkSource] | None = None
    partly_finished: list[CodingMarkSource] | None = None
    #: Asked about one code (`for_code`): the variable that answers for it now, and whether what
    #: it was worked out from has changed since. `progress` and both lists are then that code's.
    column_id: int | None = None
    out_of_date: bool = False


class CodeVariablesSaved(BaseModel):
    """What saving a choice did. The table has been refreshed."""
    dataset_id: int | None
    columns_added: int
    columns_removed: int
    #: Saved charts and tests that went with a removed variable.
    metrics_removed: int
    synced_at: UTCTimestamp | None = None
    #: As in `CodeVariablesResponse`.
    progress: CodeVariableProgress | None = None
    #: Asked about one code (`for_code`): the variable that answers for it.
    column_id: int | None = None
