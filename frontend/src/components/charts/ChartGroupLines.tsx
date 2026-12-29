/**
 * What a grouped chart says about its groups, inside the picture (`lib/chart-groups.ts` decides it,
 * `lib/qual-chart-groups.ts` for the qualitative bars): what they are of, above it, and who is in
 * none, under it. The pages' `ChartExportWrapper` and the Canvas's embed both draw these. And what
 * stands in place of the chart when nothing is in a group.
 */
import { Info } from 'lucide-react'
import type { NoGroupsCopy } from '@/lib/chart-groups'

/** ⚠️ No live region: the page's own mounted one speaks (#1890). */
export function NoGroupsToDraw({ copy }: { copy: NoGroupsCopy }) {
  return (
    <div className="flex flex-col items-center justify-center gap-2 px-4 py-16 text-mm-text-faint text-sm" data-testid="no-chart">
      <Info className="w-5 h-5 opacity-60" aria-hidden="true" />
      <p className="max-w-md text-center font-medium text-mm-text-secondary">{copy.title}</p>
      {copy.detail && <p className="max-w-md text-center">{copy.detail}</p>}
    </div>
  )
}

export function ChartGroupedBy({ line, fontSize }: { line: string | null | undefined; fontSize: number }) {
  if (!line) return null
  return (
    <div className="text-mm-text-secondary" style={{ fontSize, fontWeight: 500 }} data-testid="chart-grouped-by">
      {line}
    </div>
  )
}

export function ChartGroupNotes({ notes }: { notes: readonly string[] | undefined }) {
  if (!notes?.length) return null
  return (
    <div className="mt-2 max-w-prose space-y-1 text-[11px] text-mm-text-faint" data-testid="chart-group-notes">
      {notes.map(n => <p key={n}>{n}</p>)}
    </div>
  )
}
