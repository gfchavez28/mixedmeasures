import api from './client'
import type { CodingMarkSource } from './coding-marks'
import type { RemovalPlan } from './datasets'

/** Whose coding the code variables state. Mirrors `code_variables.py::CODE_BASES`. */
export type CodeVariableBasis = 'team_decision' | 'one_coder'

/** Something a person's codes could have been applied to. */
export interface CodeVariableSource extends CodingMarkSource {
  name: string
  /** An open-text question's dataset. */
  dataset_name: string | null
  /** How many participants have material in it. */
  participants: number
  /** False for a question that is not ticked. Conversations and documents always count. */
  counted: boolean
  /** A question that already holds coding — only the viewer's own while blind. */
  has_coding: boolean | null
}

/** Participants by how much of their code variables can be filled in. */
export interface CodeVariableProgress {
  fully_coded: number
  /** Some chosen codes are filled in; the others were added since the marks, or stand on a turn
   *  joined with somebody else's. */
  partly: number
  unfinished: number
  no_material: number
  /** #2164: of all these, those with a code only on a joined turn. Known to a refresh alone; the
   *  window's own counts read the marks. */
  on_a_joined_turn?: number
}

export interface CodeVariablesState {
  code_ids: number[]
  basis: CodeVariableBasis
  coder_id: number | null
  /** One coder's coding was chosen, and the viewer is blind to whose. */
  coder_hidden: boolean
  sources: CodeVariableSource[]
  /** Codes in use that count as one, a list for each group. A mark covers one only by listing all (#2233). */
  synonyms: number[][]
  /** How many codes can be variables before a size limit. `null` = no limit applies. */
  room_for: number | null
  /** As the marks stand now. `null` with no code chosen, or while it is colleagues' progress. */
  progress: CodeVariableProgress | null
}

/** The whole choice, not a change to it. `mark` and `unmark` are the viewer's own ticks. */
export interface CodeVariablesChoice {
  code_ids: number[]
  question_ids: number[]
  basis: CodeVariableBasis
  /** Left out, one coder's coding stays the coder's already chosen. */
  coder_id?: number
  mark: CodingMarkSource[]
  unmark: CodingMarkSource[]
}

export interface CodeVariablesPreview {
  /** The codes that would be variables: a synonym becomes its group's code. */
  code_ids: number[]
  columns_added: number
  columns_removed: number
  /** What goes with the removed variables; `null` when none go. */
  removal: RemovalPlan | null
  /** Why saving would be refused, in the server's words. */
  refusal: string | null
  progress: CodeVariableProgress | null
  /** The sources keeping somebody wholly blank; `null` when `progress` is. */
  unfinished: CodingMarkSource[] | null
  /** Those keeping somebody blank for some of the codes only. */
  partly_finished: CodingMarkSource[] | null
  /** Asked about one code: the variable that answers for it now, and whether it is out of date.
   *  `progress` and both lists are then that code's alone. */
  column_id: number | null
  out_of_date: boolean
}

export interface CodeVariablesSaved {
  dataset_id: number | null
  columns_added: number
  columns_removed: number
  metrics_removed: number
  synced_at: string | null
  progress: CodeVariableProgress | null
  /** Asked about one code: the variable that answers for it. */
  column_id: number | null
}

/**
 * 🔴 `includeTeam` says the viewer is NOT blind. Left false, the server sends no progress and
 * no colleague's name, so a surface that forgets to ask learns nothing.
 */
export const codeVariablesApi = {
  get: (projectId: number, includeTeam: boolean) =>
    api.get<CodeVariablesState>(`/projects/${projectId}/code-variables`, {
      params: { include_team: includeTeam },
    }).then(r => r.data),

  /** What saving this choice would do. Writes nothing. `forCode` (*Compare scores by this code*)
   *  joins the choice where no variable answers for it, and the answer is about it alone. */
  preview: (
    projectId: number, choice: CodeVariablesChoice, includeTeam: boolean,
    { forCode, signal }: { forCode?: number; signal?: AbortSignal } = {},
  ) =>
    api.post<CodeVariablesPreview>(`/projects/${projectId}/code-variables/preview`, choice, {
      params: { include_team: includeTeam, for_code: forCode }, signal, timeout: 0,
    }).then(r => r.data),

  /** Make exactly this the choice, then refresh the table. ⚠️ No timeout, for
   *  `refreshParticipantsDataset`'s reason: giving up does not stop the server. */
  save: (projectId: number, choice: CodeVariablesChoice, includeTeam: boolean, forCode?: number) =>
    api.put<CodeVariablesSaved>(`/projects/${projectId}/code-variables`, choice, {
      params: { include_team: includeTeam, for_code: forCode }, timeout: 0,
    }).then(r => r.data),
}
