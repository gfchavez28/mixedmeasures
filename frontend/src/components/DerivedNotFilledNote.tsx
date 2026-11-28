/**
 * #1732 (audit CB-2) — the append Results step says which variables made from a
 * recode it left empty.
 *
 * Such a variable holds a COPY of its rule's output, not a formula (Decision B,
 * `recode-and-labels.md` § Derived variables), so an append cannot fill it. Before
 * this note the step said *Append successful* and nothing else, while the new
 * records sat blank in the derived variable and its source held their answers.
 *
 * ⚠️ No action refills a derived variable today — the way to include the new
 * records is *Create as new variable* on the rule again, which lives on the SOURCE
 * variable's rule cards in the Variables view. So the source's name is the link.
 * ⚠️ Names go through `columnDisplayLabel`, the one way a column is named; the
 * server sends the fields, not a chosen string.
 */
import { Link } from 'react-router'
import { TriangleAlert } from 'lucide-react'
import type { DerivedNotFilled } from '@/lib/api'
import { columnDisplayLabel } from '@/lib/dataset-column-label'
import { variableViewPath } from '@/lib/dataset-routes'

export function DerivedNotFilledNote({
  items,
  recordCount,
  projectId,
  datasetId,
}: {
  items: DerivedNotFilled[] | undefined
  recordCount: number
  projectId: number | string
  datasetId: number | string
}) {
  if (!items || items.length === 0) return null
  const one = items.length === 1
  const records = recordCount === 1 ? 'the record' : `the ${recordCount.toLocaleString()} records`
  return (
    <div
      role="note"
      className="flex items-start gap-2 p-3 rounded-lg text-sm text-amber-700 dark:text-amber-400 bg-amber-50 dark:bg-amber-900/20"
    >
      <TriangleAlert className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
      <div className="space-y-1.5 min-w-0">
        <p>
          {one ? 'A variable' : `${items.length} variables`} made from a recode{' '}
          {one ? 'has' : 'have'} no value for {records} just added:
        </p>
        <ul className="list-disc pl-5 space-y-0.5">
          {items.map(d => (
            <li key={d.column.id}>
              “{columnDisplayLabel(d.column)}”, made from{' '}
              <Link
                to={variableViewPath(projectId, datasetId, d.source.id)}
                className="underline underline-offset-2 hover:text-amber-900 dark:hover:text-amber-200"
              >
                “{columnDisplayLabel(d.source)}”
              </Link>
              {d.rule_name ? <> using “{d.rule_name}”</> : null}
            </li>
          ))}
        </ul>
        <p>
          {one ? 'It holds' : 'Each holds'} a copy of {one ? 'its' : 'its own'} rule’s output, not a
          formula. To fill the new records, create {one ? 'it' : 'each'} again from the rule.
        </p>
      </div>
    </div>
  )
}
