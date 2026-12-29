import { useMemo } from 'react'
import { TriangleAlert } from 'lucide-react'
import { ScrollableTable } from '@/components/ui/ScrollableTable'
import { getCorrCellStyle, getSignificanceStars, formatP, type ChartFormatting } from '@/lib/chart-data'
import { describeListP, isAdjusted, pairsMethodNote, starredP, type ListBasis, type ListCell } from '@/lib/list-correction'
import { useTheme } from '@/lib/theme-context'
import type { CorrelationCell } from '@/lib/api'
import { NO_VALUE, undefinedTooltip } from '@/lib/stat-format'

type CellFormat = 'r_stars' | 'r_p' | 'r_only'

/** What each format prints beside r, for the note under the table. */
const CELL_SHOWS = { r_stars: 'stars', r_p: 'p', r_only: 'none' } satisfies Record<CellFormat, ListCell>

interface CorrelationMatrixProps {
  labels: string[]
  fullLabels: string[]
  matrix: CorrelationCell[][]
  sigLevels: { show_05: boolean; show_01: boolean; show_001: boolean }
  /** #1859 — the correction the server applied and how many pairs it tested. */
  basis: ListBasis
  cellFormat: CellFormat
  formatting?: Partial<ChartFormatting>
  heatmapPreset?: string
}

function formatR(r: number): string {
  if (r === 1) return '1'
  if (r === -1) return '-1'
  // Remove leading zero: .72 / -.72
  const s = r.toFixed(2)
  if (s.startsWith('0.')) return s.slice(1)
  if (s.startsWith('-0.')) return '-' + s.slice(2)
  return s
}

function formatCellContent(cell: CorrelationCell, format: CellFormat, sigLevels: CorrelationMatrixProps['sigLevels']): React.ReactNode {
  // #689: not computable — too few shared rows, or a column with no variance.
  // The old cell rendered `.00 (1.00)`, which reads as a measured null result.
  if (cell.r == null || cell.p == null) {
    return <span className="text-mm-text-faint">{NO_VALUE}</span>
  }
  const rStr = formatR(cell.r)
  // #1859 — the stars and the p in brackets are the ADJUSTED p; the pair's own is in the
  // cell's description and the CSV.
  const shownP = starredP(cell)
  const stars = shownP == null ? '' : getSignificanceStars(shownP, sigLevels)

  switch (format) {
    case 'r_p':
      return <>{rStr} <span className="text-[0.7em] opacity-70">({shownP == null ? NO_VALUE : formatP(shownP)})</span></>
    case 'r_only':
      return <>{rStr}</>
    case 'r_stars':
    default:
      return <>{rStr}{stars && <sup className="ml-0.5 text-[0.7em]">{stars}</sup>}</>
  }
}

export default function CorrelationMatrixTable({
  labels,
  fullLabels,
  matrix,
  sigLevels,
  basis,
  cellFormat,
  formatting,
  heatmapPreset,
}: CorrelationMatrixProps) {
  const { isDark } = useTheme()
  const k = labels.length
  const effectivePreset = heatmapPreset || 'diverging_blue_red'

  // Detect varying N
  const { minN, maxN, varyingN } = useMemo(() => {
    let min = Infinity
    let max = 0
    for (let i = 0; i < k; i++) {
      for (let j = i + 1; j < k; j++) {
        const n = matrix[i]?.[j]?.n ?? 0
        if (n > 0) {
          min = Math.min(min, n)
          max = Math.max(max, n)
        }
      }
    }
    if (min === Infinity) min = 0
    return { minN: min, maxN: max, varyingN: min !== max && min > 0 }
  }, [matrix, k])

  const cellFontSize = formatting?.axisFontSize ?? 13
  const starP = isAdjusted(basis) ? 'adjusted p' : 'p'
  const methodNote = pairsMethodNote(basis, (k * (k - 1)) / 2, CELL_SHOWS[cellFormat])

  if (k < 2) {
    return (
      <div className="flex items-center justify-center p-8 text-mm-text-faint text-sm">
        Select 2 or more variables to see the correlation matrix.
      </div>
    )
  }

  return (
    <div>
      {/* Varying N warning */}
      {varyingN && (
        <div className="flex items-center gap-2 mb-3 px-3 py-2 rounded-md bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800 text-amber-800 dark:text-amber-300 text-xs">
          <TriangleAlert className="w-3.5 h-3.5 flex-shrink-0" />
          <span>Pairwise deletion applied. Sample sizes vary from {minN} to {maxN} across pairs. Hover cells for per-pair n.</span>
        </div>
      )}

      {/* Matrix table */}
      <ScrollableTable>
        <table className="border-collapse" style={{ fontSize: cellFontSize }} aria-label="Correlation matrix">
          <caption className="sr-only">
            Correlation matrix: the correlation coefficient r for each pair of variables, with significance and per-pair sample size. The lower triangle is shown and the diagonal is 1.
          </caption>
          <thead>
            <tr>
              <th className="p-0" />
              {labels.map((label, j) => (
                <th
                  key={j}
                  scope="col"
                  className="px-2 py-1.5 text-center font-medium text-mm-text-muted border-b border-mm-border-subtle"
                  style={{ maxWidth: 100, fontSize: cellFontSize - 1 }}
                  title={fullLabels[j]}
                >
                  <div className="truncate">{label}</div>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {labels.map((rowLabel, i) => (
              <tr key={i}>
                <th
                  scope="row"
                  className="px-2 py-1.5 text-right font-medium text-mm-text-muted border-r border-mm-border-subtle whitespace-nowrap"
                  style={{ fontSize: cellFontSize - 1 }}
                  title={fullLabels[i]}
                >
                  <div className="truncate max-w-[120px] ml-auto">{rowLabel}</div>
                </th>
                {labels.map((_colLabel, j) => {
                  const cell = matrix[i]?.[j]

                  // Upper triangle: empty
                  if (j > i) {
                    return <td key={j} className="border border-mm-border-subtle bg-mm-bg" />
                  }

                  // Diagonal
                  if (i === j) {
                    return (
                      <td
                        key={j}
                        className="px-2 py-1.5 text-center font-semibold border border-mm-border-subtle bg-mm-bg text-mm-text-muted"
                        aria-label={`${fullLabels[i]}: r = 1`}
                      >
                        1
                      </td>
                    )
                  }

                  // Lower triangle: correlation cell
                  if (!cell) {
                    return <td key={j} className="border border-mm-border-subtle" />
                  }

                  // An undefined cell gets no heat — a coloured tile is itself a
                  // claim about effect direction and size (#689).
                  const style = cell.r != null
                    ? getCorrCellStyle(cell.r, isDark, effectivePreset)
                    : undefined
                  const reasonText = undefinedTooltip(cell.undefined_reason)
                  const describe = cell.r != null && cell.p != null
                    ? `r = ${cell.r.toFixed(2)}, ${describeListP(cell, basis)}, n = ${cell.n}`
                    : `${reasonText} n = ${cell.n}`

                  return (
                    <td
                      key={j}
                      className="px-2 py-1.5 text-center border border-mm-border-subtle transition-transform hover:scale-105 cursor-default tabular-nums"
                      style={{ ...style, minWidth: 52 }}
                      title={describe}
                      aria-label={`${fullLabels[i]} and ${fullLabels[j]}: ${describe}`}
                    >
                      {formatCellContent(cell, cellFormat, sigLevels)}
                    </td>
                  )
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </ScrollableTable>

      {/* Footer legend */}
      <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-mm-text-faint">
        {cellFormat === 'r_stars' && (
          <>
            {sigLevels.show_05 && <span>* {starP} &lt; .05</span>}
            {sigLevels.show_01 && <span>** {starP} &lt; .01</span>}
            {sigLevels.show_001 && <span>*** {starP} &lt; .001</span>}
            <span className="text-mm-text-faint">|</span>
          </>
        )}
        <span>Hover cells for details</span>
      </div>
      {methodNote && <p className="mt-2 max-w-prose text-[11px] text-mm-text-faint">{methodNote}</p>}
    </div>
  )
}
