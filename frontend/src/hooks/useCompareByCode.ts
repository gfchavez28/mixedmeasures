import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { useBlindMode } from '@/hooks/useBlindMode'
import {
  codeVariablesApi, codingMarksApi,
  type CodeVariablesChoice, type CodeVariablesSaved, type CodeVariablesState, type CodingMarksResponse,
} from '@/lib/api'
import { useAuth } from '@/lib/auth-context'
import { choiceOf, openingDraft, scoresByCodePath } from '@/lib/code-variables'
import { invalidateAfterCodeVariables } from '@/lib/dataset-cache'
import { landOnMainContentAfterNavigate } from '@/lib/dialog-focus-return'

/** Past this, a press that is still working says so. */
const SLOW_MS = 500

export interface AskedCode { id: number; name: string }

/** The code's question, put to the researcher: which of these have you finished coding? */
export interface AskedFinished {
  code: AskedCode
  state: CodeVariablesState
  marks: CodingMarksResponse
}

type Outcome =
  | { ask: AskedFinished }
  | { columnId: number; saved: CodeVariablesSaved | null; code: AskedCode }

/**
 * *Compare scores by this code* (ROADMAP row 62, D407): from a code to the comparison page with
 * *Compare By* set to it.
 *
 * Where somebody already has an answer for the code it asks nothing: it adds the variable if there
 * is none, refreshes the table if it is out of date (a comparison of yesterday's coding would say
 * nothing of it), and goes. Where nobody has, it asks what is finished first. 🔴 That is asked of
 * THIS code, never of "is anything marked": a code newer than the marks has nobody.
 *
 * `wanted`: a code is on screen, so a blind viewer's right to compare by one is worth asking.
 */
export function useCompareByCode(projectId: number, wanted: boolean) {
  const queryClient = useQueryClient()
  const navigate = useNavigate()
  const { user } = useAuth()
  const { withholding, settled } = useBlindMode(projectId)
  // 🔴 Fail closed, as the setup window does.
  const includeTeam = settled && !withholding
  const me = user?.id ?? null
  const [asking, setAsking] = useState<AskedFinished | null>(null)

  // Blind, only a table that rests on the viewer's own coding can be read.
  const own = useQuery({
    queryKey: ['code-variables', projectId, me, false],
    queryFn: () => codeVariablesApi.get(projectId, false),
    enabled: wanted && settled && withholding && me != null,
  })
  const ownsIt = own.data?.basis === 'one_coder' && own.data.coder_id === me
  const hidden = me == null || (!includeTeam && !ownsIt)

  const run = useMutation({
    mutationFn: async ({ code, choice }: { code: AskedCode; choice?: CodeVariablesChoice }): Promise<Outcome> => {
      let wantedChoice = choice
      if (!wantedChoice) {
        const [state, marks] = await Promise.all([
          codeVariablesApi.get(projectId, includeTeam),
          codingMarksApi.list(projectId, { include_others: includeTeam }),
        ])
        wantedChoice = choiceOf(openingDraft(state))
        const said = await codeVariablesApi.preview(projectId, wantedChoice, includeTeam, { forCode: code.id })
        if (said.refusal || !said.progress?.fully_coded) return { ask: { code, state, marks } }
        if (said.column_id != null && !said.out_of_date) return { columnId: said.column_id, saved: null, code }
      }
      try {
        const saved = await codeVariablesApi.save(projectId, wantedChoice, includeTeam, code.id)
        return { columnId: saved.column_id!, saved, code }
      } finally {
        // A refresh that stopped half way has still changed the columns. The list of variables is
        // dropped, not re-read: the page would open on one that lacks the variable it compares by.
        queryClient.removeQueries({ queryKey: ['analysis-columns', projectId], type: 'inactive' })
        invalidateAfterCodeVariables(queryClient, projectId)
      }
    },
  })
  const slow = useSlow(run.isPending)

  const press = (code: AskedCode, choice?: CodeVariablesChoice) => {
    if (run.isPending || hidden) return
    // Given to the call, not the mutation: somebody who has left the page is not taken away from
    // the one they went to.
    run.mutate({ code, choice }, {
      onSuccess: out => {
        if ('ask' in out) { setAsking(out.ask); return }
        setAsking(null)
        if (out.saved) {
          toast.success(out.saved.columns_added > 0
            ? `Added “${out.code.name} (code)” to the participant table.`
            : 'Brought the participant table up to date.')
        }
        navigate(scoresByCodePath(projectId, out.columnId))
        landOnMainContentAfterNavigate()
      },
    })
  }

  return {
    start: (code: AskedCode) => press(code),
    /** Save what was ticked, then go. */
    answer: (choice: CodeVariablesChoice) => { if (asking) press(asking.code, choice) },
    cancel: () => { if (!run.isPending) setAsking(null) },
    asking, slow, hidden, includeTeam, me,
    busy: run.isPending,
  }
}

export type CompareByCode = ReturnType<typeof useCompareByCode>

/** True once `working` has lasted long enough to be worth a word. */
function useSlow(working: boolean): boolean {
  const [slow, setSlow] = useState(false)
  useEffect(() => {
    if (!working) return
    const timer = setTimeout(() => setSlow(true), SLOW_MS)
    return () => { clearTimeout(timer); setSlow(false) }
  }, [working])
  return slow
}
