import { useId, useRef, useState } from 'react'
import { Link } from 'react-router'
import { useQuery } from '@tanstack/react-query'
import { ChevronRight } from 'lucide-react'
import {
  participantsApi, type CodeGroupCounts, type ParticipantCodes, type ParticipantDetail,
} from '@/lib/api'
import ParticipantTableOutOfDateNotice from '@/components/analysis/ParticipantTableOutOfDateNotice'
import BlindScopeNotice from '@/components/qualitative-analysis/BlindScopeNotice'
import { LoadState } from '@/components/LoadStatus'
import { useBlindScope } from '@/hooks/useBlindScope'
import { useListLoad } from '@/hooks/useListLoad'
import { FOCUS_RING } from '@/lib/selection'
import {
  PEOPLE_WITH_CODE_HEADING, absentHeading, codedSummary, commonButAbsent, comparisonFor,
  joinedTurnsNote, mayStillComeNote, notCodedYet, nothingSaid, ofGroup, passageTotal, passageWords,
  peopleWith, uncodedPeopleNote, type CompareWith,
} from '@/lib/participant-codes'
import { CodePassages } from './CodePassages'
import { PASSAGE_LINK } from './passage-link'
import type { ParticipantCodeCountsQuery } from './useParticipantCodeCounts'

/** Drawn one per person up to here; past it a row of dots is a texture, not a count. */
const MOST_DOTS = 12
/** Rows before *Show all N*. */
const FIRST_CODES = 12

/** Row 63 (D420) — the codes on what one person said, and how many people have each. */
export function PersonCodes({ projectId, detail, countsQuery, compareWith, onCompareWith }: {
  projectId: number
  detail: ParticipantDetail
  countsQuery: ParticipantCodeCountsQuery
  /** Kept by the page, so the choice holds from one person to the next. */
  compareWith: CompareWith
  onCompareWith: (value: CompareWith) => void
}) {
  const { coderScope, scopeReady, blind, toggleReveal } = useBlindScope(projectId)
  const query = useQuery({
    queryKey: ['participant-codes', projectId, detail.id, coderScope ?? 'every-coder'],
    queryFn: () => participantsApi.getCodes(projectId, detail.id, coderScope),
    enabled: scopeReady,
    // Asked at every open, as their detail is (#1152): no list of writers covers it.
    refetchOnMount: 'always',
  })
  const load = useListLoad(query)
  const countsLoad = useListLoad(countsQuery)
  // The section *If this person withdraws* asks the same question; one request serves both.
  const { data: report } = useQuery({
    queryKey: ['withdrawal-report', projectId, detail.id],
    queryFn: () => participantsApi.withdrawalReport(projectId, detail.id),
  })
  const headingRef = useRef<HTMLHeadingElement>(null)
  const selectId = useId()
  const [showAll, setShowAll] = useState(false)
  const person = query.data

  const joined = joinedTurnsNote((report?.conversations ?? []).reduce((n, c) => n + c.combined_turns, 0))
  const material = person ? passageTotal(person.material) : 0
  const compared = person && person.codes.length > 0
    ? comparisonFor(person.role, countsQuery.data, compareWith) : null
  const conversations = detail.linked_speakers.filter(s => !s.is_facilitator).flatMap(s => s.conversations)

  return (
    <div className="p-4 space-y-3">
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <h3 ref={headingRef} tabIndex={-1}
          className={`text-sm font-semibold text-mm-text rounded-sm ${FOCUS_RING}`}>
          Codes
        </h3>
        {person && person.codes.length > 0 && (
          <span className="text-xs text-mm-text-muted">{codedSummary(person)}</span>
        )}
        {compared && (
          compared.options.length > 1 ? (
            <span className="ml-auto inline-flex items-center gap-1.5 text-xs text-mm-text-secondary">
              <label htmlFor={selectId}>Compare with</label>
              <select id={selectId} value={compared.value}
                onChange={e => onCompareWith(e.target.value as CompareWith)}
                className="max-w-[16rem] rounded border border-mm-border-subtle bg-mm-surface px-2 py-1 text-xs text-mm-text">
                {compared.options.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
              </select>
            </span>
          ) : (
            <span className="ml-auto text-xs text-mm-text-muted">Compared with: {compared.options[0].label}</span>
          )
        )}
      </div>

      <BlindScopeNotice blind={blind} onReveal={toggleReveal} surface="participant">
        Only your own coding is counted.
      </BlindScopeNotice>

      {!person ? (
        <LoadState load={load} size="panel" landingRef={headingRef} loadingLabel="Loading their codes…"
          failedTitle="Their codes could not be loaded." />
      ) : material === 0 ? (
        <p className="text-sm text-mm-text-secondary">
          {nothingSaid({
            interviewer: detail.linked_speakers.length > 0 && detail.linked_speakers.every(s => s.is_facilitator),
            // Not the row the app itself keeps for everybody (`link_refusal`, #1157).
            datasets: detail.dataset_rows.filter(d => d.link_refusal === null).map(d => d.dataset_name),
          })}
        </p>
      ) : person.codes.length === 0 ? (
        <p className="text-sm text-mm-text-secondary">
          {notCodedYet(person.material, blind)}
          {conversations.length > 0 && (
            <>{' '}<Link to={`/projects/${projectId}/conversations/${conversations[0].id}`} className={PASSAGE_LINK}>
              Open {conversations[0].name}
            </Link></>
          )}
        </p>
      ) : (
        <>
          <table className="w-full text-sm">
            <caption className="sr-only">The codes applied to what they said, most applied first.</caption>
            <thead>
              <tr className="text-xs text-mm-text-muted">
                <th scope="col" className="pb-1 text-left font-normal">Code</th>
                <th scope="col" className="pb-1 pl-3 text-left font-normal">Applied to</th>
                {compared && (
                  <th scope="col" className="pb-1 pl-3 text-left font-normal">{PEOPLE_WITH_CODE_HEADING}</th>
                )}
              </tr>
            </thead>
            <tbody>
              {(showAll ? person.codes : person.codes.slice(0, FIRST_CODES)).map(code => (
                <CodeRow key={code.code_id} projectId={projectId} participantId={detail.id} code={code}
                  group={compared?.group ?? null} coderScope={coderScope} />
              ))}
            </tbody>
          </table>
          {person.codes.length > FIRST_CODES && (
            <button type="button" aria-expanded={showAll} onClick={() => setShowAll(v => !v)}
              className={`min-h-6 text-xs ${PASSAGE_LINK}`}>
              {showAll ? `Show the first ${FIRST_CODES}` : `Show all ${person.codes.length.toLocaleString()}`}
            </button>
          )}
          {countsQuery.data === undefined && (
            <LoadState load={countsLoad} size="panel" landingRef={headingRef}
              loadingLabel="Counting how many people have each code…"
              failedTitle="How many people have each code could not be counted." />
          )}
          {compared && countsQuery.data && (
            <Absent person={person} compared={compared} counts={countsQuery.data} blind={blind} />
          )}
          {compared?.value === 'role' && (
            <ParticipantTableOutOfDateNotice pid={projectId}
              outOfDate={countsQuery.data?.participant_table_out_of_date} />
          )}
        </>
      )}
      {joined && <p className="text-xs text-mm-text-muted">{joined}</p>}
    </div>
  )
}

function CodeRow({ projectId, participantId, code, group, coderScope }: {
  projectId: number
  participantId: number
  code: ParticipantCodes['codes'][number]
  group: CodeGroupCounts | null
  coderScope: string | undefined
}) {
  const [open, setOpen] = useState(false)
  const passagesId = useId()
  const people = group ? peopleWith(group, code.code_id) : 0
  return (
    <>
      <tr className="border-t border-mm-border-subtle align-baseline">
        <th scope="row" className="py-1 text-left font-normal text-mm-text">
          <button type="button" aria-expanded={open} aria-controls={open ? passagesId : undefined}
            onClick={() => setOpen(v => !v)}
            className={`inline-flex min-h-6 items-baseline gap-1.5 rounded-sm text-left hover:text-mm-blue-text ${FOCUS_RING}`}>
            <ChevronRight aria-hidden="true"
              className={`h-3 w-3 shrink-0 self-center text-mm-text-muted transition-transform ${open ? 'rotate-90' : ''}`} />
            <span className="[overflow-wrap:anywhere]">{code.code_name}</span>
          </button>
        </th>
        <td className="py-1 pl-3 tabular-nums text-mm-text-secondary">{passageWords(code.applied_to)}</td>
        {group && (
          <td className="whitespace-nowrap py-1 pl-3 tabular-nums text-mm-text-secondary">
            {group.people <= MOST_DOTS && <Dots filled={people} of={group.people} />}
            {ofGroup(people, group)}
          </td>
        )}
      </tr>
      {open && (
        <tr>
          <td id={passagesId} colSpan={group ? 3 : 2} className="pb-2 pl-[1.125rem]">
            <CodePassages projectId={projectId} participantId={participantId} code={code} coderScope={coderScope} />
          </td>
        </tr>
      )}
    </>
  )
}

/** The figure beside it says the same thing in words. */
function Dots({ filled, of }: { filled: number; of: number }) {
  return (
    <span aria-hidden="true" className="mr-2 inline-flex gap-[3px] align-[1px]">
      {Array.from({ length: of }, (_, i) => (
        <span key={i} className={`h-[7px] w-[7px] rounded-full ${
          i < filled ? 'bg-mm-green' : 'ring-1 ring-inset ring-mm-text-muted'}`} />
      ))}
    </span>
  )
}

function Absent({ person, compared, counts, blind }: {
  person: ParticipantCodes
  compared: NonNullable<ReturnType<typeof comparisonFor>>
  counts: NonNullable<ParticipantCodeCountsQuery['data']>
  blind: boolean
}) {
  const absent = commonButAbsent(person, compared.group, counts)
  const uncoded = uncodedPeopleNote(compared.group, blind)
  if (absent.length === 0) return uncoded ? <p className="text-xs text-mm-text-muted">{uncoded}</p> : null
  const later = mayStillComeNote(person, absent, blind)
  return (
    <div className="border-t border-mm-border-subtle pt-3">
      <h4 className="text-xs font-medium text-mm-text">{absentHeading(compared)}</h4>
      <ul className="mt-1.5 flex flex-wrap gap-x-4 gap-y-1 text-xs text-mm-text-secondary">
        {absent.map(c => (
          <li key={c.code_id}>
            <span className="[overflow-wrap:anywhere]">{c.code_name}</span>{' '}
            <span className="whitespace-nowrap font-medium tabular-nums text-mm-text">{ofGroup(c.people, compared.group)}</span>
          </li>
        ))}
      </ul>
      {(later || uncoded) && (
        <p className="mt-2 text-xs text-mm-text-muted">{[later, uncoded].filter(Boolean).join(' ')}</p>
      )}
    </div>
  )
}
