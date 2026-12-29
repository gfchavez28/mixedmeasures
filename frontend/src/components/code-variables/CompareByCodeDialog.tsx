import { useMemo, useState } from 'react'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { Loader2 } from 'lucide-react'
import FinishedSourcesList from '@/components/code-variables/FinishedSourcesList'
import { Button } from '@/components/ui/button'
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from '@/components/ui/dialog'
import type { AskedFinished, CompareByCode } from '@/hooks/useCompareByCode'
import { useCodedCounts, useSettled } from '@/hooks/useFinishedSources'
import { codeVariablesApi, extractApiError } from '@/lib/api'
import {
  BLANK_BIAS_NOTE, choiceOf, everyone, filledInWords, openingDraft, ownMarkFinishes, press, sourceKey, tickState,
  type Draft, type SourceKey,
} from '@/lib/code-variables'
import { countLabel } from '@/lib/format'
import { MODE_DISABLED_CLASS } from '@/lib/mode-disabled'

const WORKING = 'Filling in the participant table. On a large project this can take a minute.'

/**
 * What stands between a code and its comparison, when anything does (mockup 4 B, step 2): which
 * sources are finished, in the setup window's own list and through its own save, or, where that
 * was known already, a word about a long wait.
 */
export default function CompareByCodeDialog({ projectId, compare }: {
  projectId: number
  compare: CompareByCode
}) {
  const { asking, slow, busy } = compare
  return (
    <Dialog open={asking !== null || slow} onOpenChange={busy ? undefined : open => { if (!open) compare.cancel() }}>
      <DialogContent
        className="flex max-h-[calc(100dvh-1.5rem)] w-[calc(100vw-1.5rem)] max-w-lg flex-col gap-0 overflow-hidden p-0 outline-none"
        onOpenAutoFocus={e => { e.preventDefault(); (e.currentTarget as HTMLElement).focus() }}
      >
        {asking
          ? <Ask key={asking.code.id} projectId={projectId} compare={compare} {...asking} />
          : (
            <DialogHeader className="px-5 py-5 pr-12">
              <DialogTitle>Getting the comparison ready</DialogTitle>
              <DialogDescription className="flex items-center gap-2">
                <Loader2 className="h-4 w-4 flex-none animate-spin" aria-hidden />{WORKING}
              </DialogDescription>
            </DialogHeader>
          )}
      </DialogContent>
    </Dialog>
  )
}

const NOBODY: ReadonlyMap<SourceKey, number> = new Map()

function Ask({ projectId, compare, code, state, marks: answer }: AskedFinished & {
  projectId: number
  compare: CompareByCode
}) {
  const { includeTeam, me, busy } = compare
  const [draft, setDraft] = useState<Draft>(() => openingDraft(state))
  const marks = useMemo(() => new Map(answer.marks.map(m => [sourceKey(m), m])), [answer.marks])
  const others = useMemo(
    () => new Map((answer.others ?? []).map(o => [sourceKey(o), o.coders])), [answer.others])
  const counts = useCodedCounts(projectId, includeTeam)
  const [newer] = useState(() => state.sources.some(s => tickState(s, draft, marks) === 'indeterminate'))

  const choice = useMemo(() => choiceOf(draft), [draft])
  const asked = useSettled(choice)
  const preview = useQuery({
    queryKey: ['code-variables-preview', projectId, me, includeTeam, asked, code.id],
    queryFn: ({ signal }) => codeVariablesApi.preview(projectId, asked, includeTeam, { forCode: code.id, signal }),
    placeholderData: keepPreviousData, staleTime: 0, gcTime: 0, retry: false,
  })
  const current = asked === choice && !preview.isPlaceholderData
  const said = preview.isError ? undefined : preview.data
  const p = said?.progress
  const waiting = useMemo<ReadonlySet<SourceKey> | null>(() => said?.unfinished
    ? new Set([...said.unfinished, ...said.partly_finished ?? []].map(sourceKey)) : null, [said])

  const ownOnly = draft.whose !== 'team' && draft.whose !== me
  const refusal = current ? said?.refusal ?? null : null
  // After a failed answer it proceeds, as the setup window does: the server refuses what it must.
  const blocked = refusal ?? (preview.isError ? null
    : !current || !said ? 'working out who is filled in'
      : p && p.fully_coded === 0 ? 'nobody would have a value yet' : null)
  const problem = preview.isError
    ? extractApiError(preview.error, 'Who would be filled in could not be worked out. You can still continue.')
    : refusal

  return (
    <>
      <DialogHeader className="px-5 pb-3 pt-4 pr-12 [@media(max-height:480px)]:pb-2 [@media(max-height:480px)]:pt-3">
        <DialogTitle className="break-words">Compare scores by {code.name}</DialogTitle>
        <DialogDescription>
          {ownOnly
            ? 'These variables use one coder’s coding, so only the sources that coder has ticked count.'
            : newer
              ? 'This code is newer than your ticks. Tick what you have checked for it: a person stays blank until all their material is ticked.'
              : 'First, what have you finished coding? A person stays blank until all their material is ticked.'}
        </DialogDescription>
      </DialogHeader>
      <div className="relative min-h-0 flex-1 overflow-y-auto border-y border-mm-border-subtle px-5 py-3">
        <FinishedSourcesList
          sources={state.sources} marks={marks} others={draft.whose === 'team' ? others : NOBODY}
          counts={counts} draft={draft} waiting={waiting} readOnly={ownOnly}
          ownMarkFinishes={includeTeam ? null
            : s => ownMarkFinishes(marks.get(sourceKey(s)), new Set([code.id]), state.synonyms)}
          onTick={(sources, ticked) => setDraft(d => press(d, sources, marks, ticked))}
          onCount={(id, counted) => setDraft(d => {
            const questions = new Set(d.questions)
            if (counted) questions.add(id); else questions.delete(id)
            return { ...d, questions }
          })}
        />
      </div>
      <DialogFooter className="items-center gap-2 px-5 py-3 sm:justify-between [@media(max-height:480px)]:py-2">
        <div className="min-w-0 flex-1 space-y-0.5 text-xs text-mm-text-secondary">
          {problem
            ? <p role="alert" className="text-sm font-medium text-amber-700 dark:text-amber-300">{problem}</p>
            : (
              <p role="status" className={current ? undefined : 'opacity-60'}>
                {p && <><b className="text-sm text-mm-text">{p.fully_coded}</b> of {countLabel(everyone(p), 'participant', 'participants')} {filledInWords(p)}.{' '}</>}
                {said && said.columns_added > 0 && `Adds “${code.name} (code)” to the participant table.`}
              </p>
            )}
          {p && p.unfinished > 0 && p.fully_coded > 0 && <p>{BLANK_BIAS_NOTE}</p>}
        </div>
        <span className="flex gap-2">
          <Button variant="outline" aria-disabled={busy || undefined} className={MODE_DISABLED_CLASS} onClick={compare.cancel}>Cancel</Button>
          <Button
            aria-disabled={busy || blocked != null || undefined} aria-busy={busy || undefined} className={MODE_DISABLED_CLASS}
            aria-label={blocked && !busy ? `Continue — ${blocked}` : undefined}
            onClick={() => { if (!busy && !blocked) compare.answer(choice) }}
          >
            {busy && <Loader2 className="mr-1.5 h-4 w-4 animate-spin" aria-hidden />}
            {busy ? 'Filling in the table…' : 'Continue'}
          </Button>
        </span>
        <span role="status" className="sr-only">{busy ? WORKING : ''}</span>
      </DialogFooter>
    </>
  )
}
