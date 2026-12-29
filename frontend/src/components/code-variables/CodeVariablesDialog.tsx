import { useId, useMemo, useState, type ReactNode } from 'react'
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Loader2 } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { LoadState } from '@/components/LoadStatus'
import FinishedSourcesList from '@/components/code-variables/FinishedSourcesList'
import { useCodedCounts, useSettled } from '@/hooks/useFinishedSources'
import { useBlindMode } from '@/hooks/useBlindMode'
import { useCoders } from '@/hooks/useCoders'
import { useListLoad } from '@/hooks/useListLoad'
import {
  codesApi, codeVariablesApi, codingMarksApi, extractApiError,
  type Code, type CodeVariablesChoice, type CodeVariablesPreview, type CodeVariablesState,
  type CodingMarksResponse,
} from '@/lib/api'
import { useAuth } from '@/lib/auth-context'
import {
  BLANK_BIAS_NOTE, blankReasons, choiceOf, everyone, filledInWords, isChanged, openingDraft, ownMarkFinishes, press, saveLabel,
  savedSentence, savingSentence, sourceKey, type Draft, type SourceKey, type Whose,
} from '@/lib/code-variables'
import { invalidateAfterCodeVariables } from '@/lib/dataset-cache'
import { countLabel } from '@/lib/format'
import { MODE_DISABLED_CLASS } from '@/lib/mode-disabled'
import { describeRemovalPlan } from '@/lib/removal-plan'
import { cn, getCodeColor } from '@/lib/utils'

/**
 * *Code variables* — the setup window (ROADMAP row 62, mockup 2 A): what you have finished
 * coding, which codes become participant variables, and who that fills in, read left to right.
 *
 * Everything is a draft until it is saved: the ticks and the choice are one request, so a
 * refusal leaves both as they were.
 */
export default function CodeVariablesDialog({ open, onOpenChange, projectId, observationCount = 0, onSaved }: {
  open: boolean
  onOpenChange: (open: boolean) => void
  projectId: number
  /** Recordings coded on their own timeline, which are nobody's material (D406). */
  observationCount?: number
  onSaved?: (datasetId: number | null) => void
}) {
  const queryClient = useQueryClient()
  const save = useMutation({
    mutationFn: ({ choice, includeTeam }: { choice: CodeVariablesChoice; includeTeam: boolean }) =>
      codeVariablesApi.save(projectId, choice, includeTeam),
    onSuccess: saved => {
      onOpenChange(false)
      toast.success(savedSentence(saved))
      onSaved?.(saved.dataset_id)
    },
    // A refresh that stopped half way has still changed the columns, so on either answer. The
    // failure itself is said by the app-wide message, in the server's words.
    onSettled: () => invalidateAfterCodeVariables(queryClient, projectId),
  })
  return (
    <Dialog open={open} onOpenChange={save.isPending ? undefined : onOpenChange}>
      <DialogContent
        className="flex max-h-[calc(100dvh-1.5rem)] w-[calc(100vw-1.5rem)] max-w-[70rem] flex-col gap-0 overflow-hidden p-0 outline-none"
        // On the window itself, whose title and first sentence are then read: its first button
        // belongs to the loading state and leaves with it, taking focus along.
        onOpenAutoFocus={e => { e.preventDefault(); (e.currentTarget as HTMLElement).focus() }}
      >
        <DialogHeader className="px-5 pb-3 pt-4 pr-12 [@media(max-height:480px)]:pb-2 [@media(max-height:480px)]:pt-3">
          <DialogTitle>Code variables</DialogTitle>
          <DialogDescription className="[@media(max-height:480px)]:sr-only">
            Turn codes into variables that say whether each was applied to a participant’s material.
          </DialogDescription>
        </DialogHeader>
        <Setup
          projectId={projectId} observationCount={observationCount} saving={save.isPending}
          onCancel={() => { if (!save.isPending) onOpenChange(false) }}
          onSave={(choice, includeTeam) => save.mutate({ choice, includeTeam })}
        />
      </DialogContent>
    </Dialog>
  )
}

interface FormProps {
  projectId: number
  observationCount: number
  saving: boolean
  onCancel: () => void
  onSave: (choice: CodeVariablesChoice, includeTeam: boolean) => void
}

/** Loads what the window decides on. It mounts as the window opens, and nothing it reads is
 *  kept after, so a window never opens on an old answer. */
function Setup(props: FormProps) {
  const { projectId, onCancel } = props
  const { user } = useAuth()
  const { withholding, settled } = useBlindMode(projectId)
  // 🔴 Fail closed: only a viewer known not to be blind may ask about colleagues' work.
  const includeTeam = settled && !withholding
  const me = user?.id ?? null
  const ready = settled && me != null
  const state = useQuery({
    queryKey: ['code-variables', projectId, me, includeTeam],
    queryFn: () => codeVariablesApi.get(projectId, includeTeam),
    enabled: ready, staleTime: 0, gcTime: 0,
  })
  const marks = useQuery({
    queryKey: ['coding-marks', projectId, me, 'project', includeTeam],
    queryFn: () => codingMarksApi.list(projectId, { include_others: includeTeam }),
    enabled: ready, staleTime: 0, gcTime: 0,
  })
  const codes = useQuery({
    queryKey: ['codes', projectId, 'all'],
    queryFn: () => codesApi.list(projectId, true),
  })
  const load = useListLoad(state, marks, codes)

  if (load.status !== 'ready' || !state.data || !marks.data || !codes.data || me == null) {
    return (
      <>
        <div className="border-y border-mm-border-subtle px-5 py-6">
          <LoadState load={load} size="panel" loadingLabel="Loading your codes and sources…"
            failedTitle="Your codes and sources could not be loaded." />
        </div>
        <DialogFooter className="px-5 py-3"><Button variant="outline" onClick={onCancel}>Cancel</Button></DialogFooter>
      </>
    )
  }
  // Revealing or hiding colleagues' work while it is open asks again under other keys, so the form
  // leaves with the old answers and a fresh one opens on the new.
  return (
    <SetupForm {...props} me={me} includeTeam={includeTeam}
      state={state.data} marks={marks.data} codes={codes.data.codes} />
  )
}

function SetupForm({
  projectId, observationCount, saving, onCancel, onSave, me, includeTeam, state, marks: answer, codes,
}: FormProps & {
  me: number
  includeTeam: boolean
  state: CodeVariablesState
  marks: CodingMarksResponse
  codes: readonly Code[]
}) {
  const [opened] = useState(() => openingDraft(state))
  const [draft, setDraft] = useState<Draft>(opened)
  const marks = useMemo(() => new Map(answer.marks.map(m => [sourceKey(m), m])), [answer.marks])
  const others = useMemo(
    () => new Map((answer.others ?? []).map(o => [sourceKey(o), o.coders])), [answer.others])
  const counts = useCodedCounts(projectId, includeTeam)

  const choice = useMemo(() => choiceOf(draft), [draft])
  const asked = useSettled(choice)
  const preview = useQuery({
    queryKey: ['code-variables-preview', projectId, me, includeTeam, asked],
    queryFn: ({ signal }) => codeVariablesApi.preview(projectId, asked, includeTeam, { signal }),
    placeholderData: keepPreviousData, staleTime: 0, gcTime: 0, retry: false,
  })
  // The answer on screen may be about the choice before the last press.
  const current = asked === choice && !preview.isPlaceholderData
  const said = preview.isError ? undefined : preview.data
  const waiting = useMemo<ReadonlySet<SourceKey> | null>(() => said?.unfinished
    ? new Set([...said.unfinished, ...said.partly_finished ?? []].map(sourceKey)) : null, [said])

  const changed = isChanged(draft, opened)
  const refusal = current ? said?.refusal ?? null : null
  // Waits for the answer, so nobody removes a chart they were not told of; proceeds after a
  // failed one, where the server still refuses what it must (`lib/removal-plan.ts`'s split).
  const blocked = !changed ? 'nothing has been changed'
    : refusal ?? (current ? null : 'working out who is filled in')
  const ownOnly = draft.whose !== 'team' && draft.whose !== me
  const filled = said?.progress
    ? `${said.progress.fully_coded} of ${everyone(said.progress)} ${filledInWords(said.progress)}` : null

  return (
    <>
      <div className="relative min-h-0 flex-1 overflow-y-auto border-y border-mm-border-subtle lg:grid lg:grid-cols-[minmax(0,1.2fr)_minmax(0,0.95fr)_minmax(0,1.15fr)] lg:grid-rows-[minmax(0,1fr)] lg:overflow-hidden">
        <Step n={1} title="What have you finished coding?"
          hint={ownOnly
            ? 'Only the chosen coder’s own ticks count, and they make those themselves.'
            : 'A person stays blank until all their material is ticked.'}>
          <FinishedSourcesList
            sources={state.sources} marks={marks} others={draft.whose === 'team' ? others : NOBODY}
            counts={counts} draft={draft} waiting={waiting} readOnly={ownOnly}
            ownMarkFinishes={includeTeam ? null
              : s => ownMarkFinishes(marks.get(sourceKey(s)), draft.codes, state.synonyms)}
            onTick={(sources, ticked) => setDraft(d => press(d, sources, marks, ticked))}
            onCount={(id, counted) => setDraft(d => {
              const questions = new Set(d.questions)
              if (counted) questions.add(id); else questions.delete(id)
              return { ...d, questions }
            })}
          />
          {observationCount > 0 && (
            <p className="mt-3 text-xs text-mm-text-secondary">
              Observations are not included: a clip belongs to no participant.
            </p>
          )}
        </Step>
        <Step n={2} title="Which codes?" className="border-t border-mm-border-subtle lg:border-l lg:border-t-0">
          <CodeChooser codes={codes} opened={opened.codes} chosen={draft.codes} roomFor={state.room_for}
            onChoose={next => setDraft(d => ({ ...d, codes: next }))} />
        </Step>
        <Step n={3} title="What you’ll get" className="border-t border-mm-border-subtle bg-mm-bg lg:border-l lg:border-t-0">
          <Outcome
            state={state} draft={draft} codes={codes} includeTeam={includeTeam} me={me}
            said={said} current={current} error={preview.isError ? preview.error : null}
          />
          <WhoseCoding chosen={draft.whose} opened={opened.whose} includeTeam={includeTeam} me={me}
            onChoose={whose => setDraft(d => ({ ...d, whose }))} />
        </Step>
      </div>
      <DialogFooter className="items-center gap-2 px-5 py-3 sm:justify-between [@media(max-height:480px)]:py-2">
        <p className="min-w-0 flex-1 text-sm text-mm-text-secondary">
          {/* Stacked, the result is below the fold: the one number people wait for stays here. */}
          {filled && <span className="font-medium text-mm-text lg:sr-only">{filled}. </span>}
          {changed ? savingSentence(current ? said : undefined, draft) : 'Nothing changed yet'}
        </p>
        <span className="flex gap-2">
          <Button variant="outline" aria-disabled={saving || undefined} className={MODE_DISABLED_CLASS} onClick={onCancel}>Cancel</Button>
          <Button
            aria-disabled={saving || blocked != null || undefined} aria-busy={saving || undefined}
            className={MODE_DISABLED_CLASS}
            aria-label={blocked && !saving ? `${saveLabel(state, draft)} — ${blocked}` : undefined}
            onClick={() => { if (!saving && !blocked) onSave(choice, includeTeam) }}
          >
            {saving && <Loader2 className="mr-1.5 h-4 w-4 animate-spin" aria-hidden />}
            {saving ? 'Filling in the table…' : saveLabel(state, draft)}
          </Button>
        </span>
        <span role="status" className="sr-only">
          {saving ? 'Saving and filling in the table. On a large project this can take a minute.' : ''}
        </span>
      </DialogFooter>
    </>
  )
}

const NOBODY: ReadonlyMap<SourceKey, number> = new Map()

function Step({ n, title, hint, className, children }: {
  n: number; title: string; hint?: string; className?: string; children: ReactNode
}) {
  const id = useId()
  return (
    <section aria-labelledby={id} className={cn('relative min-h-0 px-5 py-4 lg:overflow-y-auto', className)}>
      <h3 id={id} className="flex items-center gap-2 text-sm font-semibold">
        <span aria-hidden className="flex h-5 w-5 flex-none items-center justify-center rounded-full bg-mm-text text-xs text-mm-surface">{n}</span>
        {title}
      </h3>
      {hint && <p className="mt-1 text-xs text-mm-text-secondary">{hint}</p>}
      <div className="mt-3">{children}</div>
    </section>
  )
}

/** The codes by category, in the codebook's order. Universal codes are not findings about a
 *  person, so they are not offered; a retired one only while it is already a variable. */
function CodeChooser({ codes, opened, chosen, roomFor, onChoose }: {
  codes: readonly Code[]
  opened: ReadonlySet<number>
  chosen: ReadonlySet<number>
  roomFor: number | null
  onChoose: (codes: ReadonlySet<number>) => void
}) {
  const [search, setSearch] = useState('')
  const searchId = useId()
  const offered = codes.filter(c => !c.is_universal && (c.is_active || opened.has(c.id)))
  const words = search.trim().toLowerCase()
  const shown = words ? offered.filter(c => c.name.toLowerCase().includes(words)) : offered
  const groups = new Map<string, Code[]>()
  for (const c of shown) {
    const name = c.category_name ?? ''
    groups.set(name, [...(groups.get(name) ?? []), c])
  }
  const loose = groups.get('')
  if (loose) { groups.delete(''); groups.set('', loose) }   // last, as the codebook lists them
  const set = (ids: readonly number[], on: boolean) => {
    const next = new Set(chosen)
    for (const id of ids) if (on) next.add(id); else next.delete(id)
    onChoose(next)
  }
  if (offered.length === 0) {
    return <p className="text-sm text-mm-text-secondary">This project has no codes yet.</p>
  }
  const allShown = shown.every(c => chosen.has(c.id))
  return (
    <div className="space-y-3">
      <div className="flex items-baseline gap-2 text-xs text-mm-text-secondary">
        <p className="flex-1" role="status">
          {chosen.size} of {offered.length} chosen
          {roomFor !== null && roomFor < offered.length && `. This project has room for ${roomFor}.`}
        </p>
        {shown.length > 0 && (
          <button type="button" onClick={() => set(shown.map(c => c.id), !allShown)}
            className="text-mm-blue-text underline underline-offset-2 hover:no-underline rounded-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-mm-blue">
            {allShown ? 'Clear' : words ? 'Choose these' : 'All codes'}
          </button>
        )}
      </div>
      <label htmlFor={searchId} className="sr-only">Search codes</label>
      <Input id={searchId} type="search" value={search} onChange={e => setSearch(e.target.value)}
        placeholder="Search codes…" className="h-8 text-sm" />
      {shown.length === 0 && <p className="text-sm text-mm-text-secondary">No codes match “{search.trim()}”.</p>}
      {[...groups].map(([name, inGroup]) => (
        <section key={name} aria-label={name || 'Uncategorized'}>
          <h4 className="pb-1 text-xs font-semibold text-mm-text-secondary">{name || 'Uncategorized'}</h4>
          <ul className="space-y-0.5">
            {inGroup.map(c => <CodeRow key={c.id} code={c} on={chosen.has(c.id)} onChange={on => set([c.id], on)} />)}
          </ul>
        </section>
      ))}
    </div>
  )
}

function CodeRow({ code, on, onChange }: { code: Code; on: boolean; onChange: (on: boolean) => void }) {
  const id = useId()
  return (
    <li className="flex items-start gap-2.5 rounded px-1 py-1 text-sm">
      <Checkbox id={id} checked={on} onCheckedChange={v => onChange(v === true)} className="mt-0.5" />
      <span aria-hidden className="mt-1.5 h-2 w-2 flex-none rounded-full" style={{ background: getCodeColor(code) }} />
      <label htmlFor={id} className="min-w-0 flex-1 break-words">
        {code.name}{!code.is_active && <>{' '}<span className="text-mm-text-secondary">(inactive)</span></>}
      </label>
    </li>
  )
}

/** Who is filled in, who is not and why, what is added and what goes. */
function Outcome({ state, draft, codes, includeTeam, me, said, current, error }: {
  state: CodeVariablesState
  draft: Draft
  codes: readonly Code[]
  includeTeam: boolean
  me: number
  /** The server's answer, for this choice or (dimmed) the one before it. */
  said: CodeVariablesPreview | undefined
  current: boolean
  error: unknown
}) {
  const p = said?.progress
  const names = new Map(codes.map(c => [c.id, c.name]))
  // The server's list, where it has answered for this choice: a synonym becomes its group's code.
  const ids = current && said && said.code_ids.length > 0 ? said.code_ids : [...draft.codes]
  // Named, not "them": the variables listed under this sentence are the ones that stay.
  const goes = said?.removal && describeRemovalPlan(said.removal, 'a removed variable')
  const hidden = !includeTeam && draft.whose !== me
  const reasons = said ? blankReasons(said, state.sources) : []
  return (
    <div className={cn('space-y-3', !current && !error && 'opacity-60')} aria-busy={(!current && !error) || undefined}>
      {error ? (
        <p role="alert" className="text-sm text-mm-text">
          {extractApiError(error, 'Who would be filled in could not be worked out. You can still save.')}
        </p>
      ) : said?.refusal ? (
        <p role="alert" className="text-sm font-medium text-amber-700 dark:text-amber-300">{said.refusal}</p>
      ) : draft.codes.size === 0 ? (
        <p className="text-sm text-mm-text-secondary">
          {state.code_ids.length > 0 ? 'No code is chosen, so every code variable goes.' : 'Choose a code to see who is filled in.'}
        </p>
      ) : hidden ? (
        <p className="text-sm text-mm-text-secondary">
          How many people are filled in is hidden while blind: it would show how far your colleagues
          have got. You will not see these variables either, until you show colleagues’ work.
        </p>
      ) : p && (
        <div role="status">
          <p className="text-sm"><b className="text-xl">{p.fully_coded}</b> of {countLabel(everyone(p), 'participant', 'participants')} {filledInWords(p)}</p>
          {reasons.map(r => <p key={r} className="mt-1 text-sm text-mm-text-secondary">{r}</p>)}
          {p.unfinished > 0 && p.fully_coded > 0 && <p className="mt-2 text-xs text-mm-text-secondary">{BLANK_BIAS_NOTE}</p>}
        </div>
      )}
      {goes && <p className="text-sm text-mm-text">{goes}</p>}
      {ids.length > 0 && (
        <div>
          <h4 className="pb-1 text-xs font-semibold text-mm-text-secondary">Variables in the participant table</h4>
          <ul className="divide-y divide-mm-border-subtle rounded border border-mm-border-subtle bg-mm-surface text-sm">
            <Variable name="Fully coded" says="Yes or No" />
            {ids.map(id => <Variable key={id} name={`${names.get(id) ?? 'Code'} (code)`} says="Applied or Not applied" />)}
          </ul>
        </div>
      )}
    </div>
  )
}

const Variable = ({ name, says }: { name: string; says: string }) => (
  <li className="flex flex-wrap justify-between gap-x-3 px-2.5 py-1.5">
    <span className="min-w-0 break-words">{name}</span>
    <span className="text-mm-text-secondary">{says}</span>
  </li>
)

/** D405. With one coder the two are the same, so nothing is asked. What was `opened` on stays in
 *  the list whatever is chosen since, so a look at the others can be taken back. */
function WhoseCoding({ chosen, opened, includeTeam, me, onChoose }: {
  chosen: Whose
  opened: Whose
  includeTeam: boolean
  me: number
  onChoose: (whose: Whose) => void
}) {
  const id = useId()
  const { selectableCoders, multiHumanCoder } = useCoders()
  if (!multiHumanCoder && opened === 'team') return null
  // 🔴 Blind: no colleague is named, here or as the one already chosen.
  const offered = includeTeam ? selectableCoders : selectableCoders.filter(c => c.id === me)
  const gone = opened === 'gone' || (typeof opened === 'number' && !offered.some(c => c.id === opened))
  return (
    <div className="mt-4">
      <label htmlFor={id} className="block pb-1 text-xs font-semibold text-mm-text-secondary">Whose coding</label>
      <select
        id={id} value={String(chosen)}
        onChange={e => onChoose(/^\d+$/.test(e.target.value) ? Number(e.target.value) : e.target.value as Whose)}
        className="h-9 w-full rounded border border-mm-border-subtle bg-mm-surface px-2 text-sm text-mm-text"
      >
        <option value="team">The team’s (agreed where two people coded)</option>
        {opened === 'unnamed' && <option value="unnamed">One colleague’s (hidden while blind)</option>}
        {offered.map(c => <option key={c.id} value={c.id}>{c.id === me ? `Only mine (${c.username})` : `Only ${c.username}’s`}</option>)}
        {gone && <option value={String(opened)}>A coder who no longer codes here</option>}
      </select>
    </div>
  )
}
