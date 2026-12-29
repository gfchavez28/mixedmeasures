import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router'
import { useQuery } from '@tanstack/react-query'
import { codeAnalysisApi, type ParticipantCodes } from '@/lib/api'
import { LoadState } from '@/components/LoadStatus'
import { useListLoad } from '@/hooks/useListLoad'
import { dataViewPath } from '@/lib/dataset-routes'
import { PASSAGE_LINK } from './passage-link'

/** Shown before *Show the other N*. */
const FIRST = 2
/** One request's worth. A person with more on one code is told so. */
const MOST = 200

interface Passage { key: string; text: string; place: string; to: string }

/**
 * Row 63 — what this person said that one code was applied to, each with the way to its place.
 * Mounted only while its code is open, so a page asks for no passages nobody looks at.
 */
export function CodePassages({ projectId, participantId, code, coderScope }: {
  projectId: number
  participantId: number
  code: ParticipantCodes['codes'][number]
  /** The viewer alone while colleagues' coding is hidden (`useBlindScope`). */
  coderScope: string | undefined
}) {
  const scope = {
    participant_ids: String(participantId),
    limit: MOST,
    // #1531 D102: a passage's other codes stay off the wire too while blind.
    ...(coderScope ? { coder_ids: coderScope, chips_follow_coder_ids: true } : {}),
  }
  const inPassages = code.applied_to.turns + code.applied_to.document_segments > 0
  const inAnswers = code.applied_to.answers > 0
  const segments = useQuery({
    queryKey: ['code-segments-context', projectId, 'participant', participantId, code.code_id, coderScope ?? 'every-coder'],
    queryFn: () => codeAnalysisApi.segmentsWithContext(projectId, code.code_id, { ...scope, context_size: 0 }),
    enabled: inPassages,
  })
  const texts = useQuery({
    queryKey: ['code-texts-context', projectId, 'participant', participantId, code.code_id, coderScope ?? 'every-coder'],
    queryFn: () => codeAnalysisApi.textsWithContext(projectId, code.code_id, scope),
    enabled: inAnswers,
  })
  // A query that is off reads "loading" for ever, so only the ones asked are waited for.
  const load = useListLoad(...[...(inPassages ? [segments] : []), ...(inAnswers ? [texts] : [])])

  const [showAll, setShowAll] = useState(false)
  const passagesRef = useRef<HTMLUListElement>(null)
  useEffect(() => {
    // *Show the other N* goes as it is pressed: reading goes on at the first one it showed.
    if (showAll) passagesRef.current?.querySelectorAll<HTMLElement>('a')[FIRST]?.focus()
  }, [showAll])

  if (load.status !== 'ready') {
    return (
      <LoadState load={load} size="panel" loadingLabel="Loading what they said…"
        failedTitle="What they said could not be loaded." />
    )
  }

  const conversations = segments.data?.conversations ?? []
  const passages: Passage[] = [
    ...conversations.flatMap(c => c.segments.map(s => ({
      key: `s${s.id}`, text: s.text,
      place: `Turn ${s.sequence_order + 1}${conversations.length > 1 ? `, ${c.conversation_name}` : ''}`,
      to: `/projects/${projectId}/conversations/${c.conversation_id}?segment=${s.id}`,
    }))),
    ...(segments.data?.documents ?? []).flatMap(d => d.segments.map(s => ({
      key: `s${s.id}`, text: s.text, place: `Segment ${s.sequence_order + 1}, ${d.document_name}`,
      to: `/projects/${projectId}/documents/${d.document_id}?segment=${s.id}`,
    }))),
    // An answer the project counts as no response is not in the count beside the code either.
    ...(texts.data?.datasets ?? []).flatMap(d => d.texts.filter(t => !t.counted_as_no_response).map(t => ({
      key: `t${t.dataset_value_id}`, text: t.value_text, place: `${t.column_name}, ${d.dataset_name}`,
      to: dataViewPath(projectId, d.dataset_id, { rowId: t.dataset_row_id, columnId: t.column_id }),
    }))),
  ]
  const shown = showAll ? passages : passages.slice(0, FIRST)
  const rest = passages.length - shown.length
  const cut = Boolean(segments.data?.has_more || texts.data?.has_more)

  return (
    <div className="rounded-md bg-mm-bg px-3 py-2 text-xs text-mm-text-secondary">
      <ul ref={passagesRef} className="divide-y divide-mm-border-subtle">
        {shown.map(p => (
          <li key={p.key} className="py-1.5 first:pt-0 last:pb-0">
            <span className="line-clamp-3 [overflow-wrap:anywhere]">“{p.text}”</span>
            <Link to={p.to} className={PASSAGE_LINK}>{p.place}</Link>
          </li>
        ))}
      </ul>
      {rest > 0 && (
        // Several codes can be open, each with this button: it names its own (#2268 b).
        <button type="button" onClick={() => setShowAll(true)} className={`relative mt-1.5 min-h-6 ${PASSAGE_LINK}`}>
          Show the other {rest === 1 ? 'one' : rest.toLocaleString()}{' '}<span className="sr-only">coded {code.code_name}</span>
        </button>
      )}
      {cut && showAll && (
        <p className="mt-1.5 text-mm-text-muted">Only the first {passages.length.toLocaleString()} are listed.</p>
      )}
    </div>
  )
}
