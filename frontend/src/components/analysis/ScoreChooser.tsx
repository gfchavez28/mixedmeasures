import { useId } from 'react'
import { useQuery } from '@tanstack/react-query'
import { FlaskConical } from 'lucide-react'
import { LoadState } from '@/components/LoadStatus'
import { Button } from '@/components/ui/button'
import { useAnalysisScope } from '@/hooks/useAnalysisScope'
import { useListLoad } from '@/hooks/useListLoad'
import { comparisonsApi, metricsApi, type ComparableDataset } from '@/lib/api'
import { WITHHELD_OPTION_NOTE } from '@/lib/analysis-scope'
import { groupSizes, notComparableLines, tooSmallNote } from '@/lib/comparable-scores'
import { groupingVariableName } from '@/lib/comparison-groupings'

/** A survey can hold hundreds; the list on the left has them all, with a search. */
const SCORES_SHOWN = 24

/**
 * The comparison page once *Compare By* is chosen and no score is (ROADMAP row 62, mockup 4 B,
 * step 3): every score that variable can compare, by dataset, with the size of its groups, and
 * why the rest cannot. It runs no test, so it shows nobody which score looks biggest.
 */
export default function ScoreChooser({ pid, compareBy, compareBy2, onChoose }: {
  pid: number
  compareBy: number
  compareBy2: number | null
  onChoose: (columnId: number) => void
}) {
  const { coderScope, scopeKey, scopeReady } = useAnalysisScope(pid)
  const query = useQuery({
    queryKey: ['comparable-datasets', pid, compareBy, compareBy2, scopeKey],
    queryFn: () => comparisonsApi.comparableDatasets(pid, {
      grouping_column_id: compareBy, grouping_column_id_2: compareBy2, coderScope,
    }),
    // Not kept: a record linked or a refresh made elsewhere moves every group.
    enabled: scopeReady, staleTime: 0, gcTime: 0,
  })
  // The page's own list, under its key: it names what the server lists by id.
  const list = useQuery({
    queryKey: ['analysis-columns', pid, scopeKey],
    queryFn: () => metricsApi.analysisColumns(pid, coderScope),
    staleTime: 60_000, enabled: scopeReady,
  })
  const load = useListLoad(query, list)
  const columns = list.data
  const everyColumn = (columns?.datasets ?? []).flatMap(ds => ds.columns)
  const named = new Map([
    ...(columns?.demographics ?? []).map(d => [d.id, groupingVariableName(d)] as const),
    ...everyColumn.map(c => [c.id, groupingVariableName(c)] as const),
  ])
  const datasetNames = new Map((columns?.datasets ?? []).map(ds => [ds.id, ds.name]))
  const by = [compareBy, compareBy2].flatMap(id => named.get(id ?? -1) ?? []).join(' and ')
  const datasets = query.data?.datasets ?? []
  const open = datasets.filter(d => d.reason === null)
  const shut = notComparableLines(datasets, id => datasetNames.get(id) ?? 'A dataset')

  return (
    <section aria-label="Choose a score" className="mx-auto max-w-2xl px-4 py-8 [@media(max-height:480px)]:py-3">
      <FlaskConical className="mb-2 h-8 w-8 text-mm-text-faint opacity-40 [@media(max-height:480px)]:hidden" aria-hidden />
      <h2 className="break-words text-base font-medium text-mm-text">{by ? `Compare scores by ${by}` : 'Compare scores'}</h2>
      {load.status !== 'ready' ? (
        <LoadState load={load} size="panel" loadingLabel="Finding the scores it can compare…"
          failedTitle="The scores it can compare could not be loaded." />
      ) : query.data?.withheld ? (
        <p className="mt-1 text-sm text-mm-text-secondary">This variable is {WITHHELD_OPTION_NOTE}.</p>
      ) : (
        <>
          <p className="mt-1 text-sm text-mm-text-secondary">
            {open.length > 0
              ? 'Choose a score, or any other variable in the list on the left.'
              : datasets.length > 0 ? 'None of your scores can be compared by it yet.' : 'This project has no scores yet.'}
          </p>
          {open.map(d => (
            <Dataset key={d.dataset_id} dataset={d} name={datasetNames.get(d.dataset_id) ?? 'A dataset'}
              scores={d.score_ids.flatMap(id => named.has(id) ? [{ id, name: named.get(id)! }] : [])}
              onChoose={onChoose} />
          ))}
          {shut.length > 0 && (
            <div className="mt-5 text-sm text-mm-text-secondary">
              {open.length > 0 && <h3 className="text-xs font-semibold">Not available</h3>}
              {shut.map(line => <p key={line} className="mt-1">{line}</p>)}
            </div>
          )}
        </>
      )}
    </section>
  )
}

function Dataset({ dataset, name, scores, onChoose }: {
  dataset: ComparableDataset
  name: string
  scores: { id: number; name: string }[]
  onChoose: (columnId: number) => void
}) {
  const id = useId()
  const small = tooSmallNote(dataset)
  return (
    <section aria-labelledby={id} className="mt-5">
      <h3 id={id} className="text-sm font-medium text-mm-text">{name}</h3>
      <p className="text-xs text-mm-text-secondary">{[groupSizes(dataset), small].filter(Boolean).join('. ')}</p>
      <ul className="mt-2 flex flex-wrap gap-2">
        {scores.slice(0, SCORES_SHOWN).map(s => (
          <li key={s.id} className="min-w-0">
            <Button variant="outline" size="sm" className="h-auto min-h-8 max-w-full whitespace-normal break-words text-left"
              onClick={() => onChoose(s.id)}>
              {s.name}
            </Button>
          </li>
        ))}
      </ul>
      {scores.length > SCORES_SHOWN && (
        <p className="mt-1 text-xs text-mm-text-secondary">
          {scores.length - SCORES_SHOWN} more are in the list on the left.
        </p>
      )}
    </section>
  )
}
