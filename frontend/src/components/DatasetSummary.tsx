import { plural } from '@/lib/format'

/**
 * #1903 — what BOTH views of one dataset say beside their tab strip: where the
 * dataset came from and how many records it holds. The Data view showed these
 * and the Variables view showed only the dataset's name, so two tabs of one
 * workspace disagreed about their own header. The name now rides the breadcrumb
 * on both (`TopRail`'s leaf, *"‹dataset› · Variables"*).
 *
 * `records` is the DATASET's count (#800: never a page's), and absent until it
 * is known — no "0 records" over an unanswered request (#961's rule).
 */
export function DatasetSummary({ source, records }: { source: string | null; records: number | undefined }) {
  return (
    <>
      {source && <span className="truncate min-w-0">Source: {source}</span>}
      {/* #939 — `plural`, never a hand-rolled "records" ("1 records"). */}
      {records !== undefined && (
        <span className="shrink-0">
          <strong className="font-mono tabular-nums">{records.toLocaleString()}</strong> {plural(records, 'record', 'records')}
        </span>
      )}
    </>
  )
}
