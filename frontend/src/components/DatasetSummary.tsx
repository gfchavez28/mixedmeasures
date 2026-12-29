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
 *
 * `shown` (#1627, D443) is how many of them the Data view shows while it is searched:
 * *"8 of 120 records"*. A live region, always mounted, because the count is the answer to
 * what was typed and it changes while the keyboard is still in the box.
 */
export function DatasetSummary({ source, records, shown }: {
  source: string | null
  records: number | undefined
  shown?: number
}) {
  return (
    <>
      {source && <span className="truncate min-w-0">Source: {source}</span>}
      {/* #939 — `plural`, never a hand-rolled "records" ("1 records"). */}
      <span className="shrink-0" role="status">
        {records !== undefined && (
          <>
            <strong className="font-mono tabular-nums">
              {shown !== undefined && `${shown.toLocaleString()} of `}{records.toLocaleString()}
            </strong>{' '}{plural(records, 'record', 'records')}
          </>
        )}
      </span>
    </>
  )
}
