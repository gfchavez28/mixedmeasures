/**
 * The Qualitative page's *Compare By* and *Group by* — what the comparison and the bar chart
 * group participants by (#1357 LIVE-07; D166; the 11-13 triage's A1).
 *
 * One native `<select>` (the joint display builder's control, #1777's labels), in two parts:
 * - **Participants** — the participant ATTRIBUTES the page always offered (`role` and each
 *   demographic subtype, from `demographic-filters`), unchanged: an attribute pools its subtype
 *   across datasets, which no single column can.
 * - **one group per dataset** — its ordinal, nominal and binary columns (`useGroupingVariables`),
 *   named by id. The server's one gate decides who is in which group (`grouping_column`).
 *
 * What it offers is decided in `grouping-options.ts` (pure); the select and its search box are
 * `components/GroupedVariableSelect.tsx`, which the Quantitative page's *Compare By* shares.
 *
 * ⚠️ **No cut is made here.** A continuous variable is not offered; the *Band a continuous
 * variable…* door lists them and links each to its Variables view, where a range recode saved as
 * a new variable makes named groups (the triage: a cut chosen while looking at the result is a
 * forking path; MacCallum et al. 2002 on dichotomising).
 *
 * ⚠️ **The chosen value is always an option**, filtered or not, offered or not (`held`).
 */
import { useId, useMemo, useState } from 'react'
import { Link } from 'react-router'
import { ArrowUpRight, ChevronDown } from 'lucide-react'
import GroupedVariableSelect from '@/components/GroupedVariableSelect'
import { LoadState } from '@/components/LoadStatus'
import type { DemographicFilter } from '@/lib/api'
import { variableViewPath } from '@/lib/dataset-routes'
import { GROUPING_SEARCH_AT } from '@/lib/grouped-options'
import { groupingFromToken, groupingToken, type QualGrouping } from '@/lib/qual-grouping'
import type { GroupingVariables } from '@/hooks/useGroupingVariables'
import {
  BAND_DOOR_LIMIT, BAND_DOOR_TEXT, bandDoorList, groupingColumnLabel, groupingOptions,
} from './grouping-options'

export interface GroupingVariableSelectProps {
  projectId: number
  /** The visible row label, so the menu is called what is printed beside it (#2267, WCAG 2.5.3). */
  name: string
  /** The page's participant attributes (`demographic-filters`): role and each demographic subtype. */
  attributes: DemographicFilter[]
  variables: GroupingVariables
  value: QualGrouping | null
  onChange: (grouping: QualGrouping | null) => void
}

export default function GroupingVariableSelect({
  projectId, name, attributes, variables, value, onChange,
}: GroupingVariableSelectProps) {
  const [query, setQuery] = useState('')
  const [bandOpen, setBandOpen] = useState(false)
  const bandListId = useId()

  const { groups, held } = useMemo(
    () => groupingOptions(attributes, variables, value),
    [attributes, variables, value],
  )
  const token = groupingToken(value)
  // The search box appears once the picker and the band door together offer more than a glance holds.
  const offeredCount = groups.reduce((n, g) => n + g.options.length, 0)
    + variables.continuous.reduce((n, ds) => n + ds.columns.length, 0)

  return (
    <div className="space-y-1.5">
      <GroupedVariableSelect
        ariaLabel={name}
        searchLabel="Find a variable"
        emptyLabel="None"
        groups={groups}
        held={held}
        token={token}
        onChange={t => onChange(groupingFromToken(t))}
        searchable={offeredCount > GROUPING_SEARCH_AT}
        query={query}
        onQueryChange={setQuery}
      />
      {variables.load.status !== 'ready' && (
        <LoadState load={variables.load} loadingLabel="Loading variables…"
          failedTitle="The variables could not be loaded" size="panel" />
      )}
      {variables.load.status === 'ready' && variables.continuous.length > 0 && (
        <div>
          <button
            type="button"
            className="flex items-center gap-1 text-xs text-mm-text-secondary hover:text-mm-text"
            aria-expanded={bandOpen}
            aria-controls={bandOpen ? bandListId : undefined}
            onClick={() => setBandOpen(o => !o)}
          >
            <ChevronDown className={`w-3 h-3 transition-transform ${bandOpen ? '' : '-rotate-90'}`} aria-hidden="true" />
            Band a continuous variable…
          </button>
          {/* Mounted only while open (#1045): a closed door builds no list. */}
          {bandOpen && <BandList id={bandListId} projectId={projectId} variables={variables} query={query} />}
        </div>
      )}
    </div>
  )
}

function BandList({ id, projectId, variables, query }: {
  id: string
  projectId: number
  variables: GroupingVariables
  query: string
}) {
  const { datasets, total } = bandDoorList(variables.continuous, query)
  return (
    <div id={id} className="mt-1.5 space-y-2 text-xs">
      <p className="text-mm-text-muted">{BAND_DOOR_TEXT}</p>
      {total === 0 ? (
        <p className="text-mm-text-muted">No continuous variable matches “{query.trim()}”.</p>
      ) : (
        <ul className="space-y-2">
          {datasets.map(ds => (
            <li key={ds.id}>
              <span className="block text-[11px] font-medium text-mm-text-secondary">{ds.name}</span>
              <ul className="mt-0.5 space-y-1">
                {ds.columns.map(c => (
                  <li key={c.id}>
                    {/* Reads as a link by more than colour (WCAG 1.4.1): always underlined, with an
                        arrow — hover-only underlining in the muted link colour read as plain text.
                        Named with its dataset: two datasets' "Age" read alike in a links list. */}
                    <Link to={variableViewPath(projectId, ds.id, c.id)}
                      className="inline-flex items-center gap-1 font-medium text-mm-blue-text underline underline-offset-2 hover:decoration-2">
                      {groupingColumnLabel(c)}{' '}<span className="sr-only">({ds.name})</span>
                      <ArrowUpRight className="w-3 h-3 shrink-0" aria-hidden="true" />
                    </Link>
                  </li>
                ))}
              </ul>
            </li>
          ))}
        </ul>
      )}
      {total > BAND_DOOR_LIMIT && (
        <p className="text-mm-text-muted">{BAND_DOOR_LIMIT} of {total} shown; type above to narrow.</p>
      )}
    </div>
  )
}
