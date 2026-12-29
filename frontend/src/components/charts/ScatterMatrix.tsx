import { useState, useMemo, useCallback, memo } from 'react'
import { getDivergingCellStyle, jitterOffset } from '@/lib/chart-data'
import { describeListP, type ListBasis } from '@/lib/list-correction'
import { useTheme } from '@/lib/theme-context'
import type { ScatterPair, CorrelationCell } from '@/lib/api'
import { NO_VALUE, formatStat, undefinedTooltip } from '@/lib/stat-format'
import { FOCUS_RING } from '@/lib/selection'
import ScatterPlotModal from './ScatterPlotModal'
import { ScrollableTable } from '@/components/ui/ScrollableTable'

interface ScatterMatrixProps {
  labels: string[]
  fullLabels: string[]
  pairs: ScatterPair[]
  /** Correlation matrix for upper triangle display */
  correlationMatrix?: CorrelationCell[][]
  /** How that matrix was corrected (#1859), with it or not at all. */
  correlationBasis?: ListBasis
  showRegLine: boolean
  showJitter: boolean
  isLoading?: boolean
}

/**
 * The small scatter's *r* (#1930): 9 px, its baseline 12 px from the cell's top — so its line box
 * ends near 14.7 px. The points start `R_STRIP` below the 8-px padding, at 22 px: clear of the
 * line box by a 2-px gap, a point's 2-px radius and the jitter's reach above the plot (at most
 * 2.25 % of its height, under 3 px at the largest, 160-px cell).
 */
const R_FONT_SIZE = 9
const R_BASELINE = 12
const R_STRIP = 14

const MiniScatter = memo(function MiniScatter({
  pair,
  size,
  showRegLine,
  showJitter,
  onClick,
}: {
  pair: ScatterPair
  size: number
  showRegLine: boolean
  showJitter: boolean
  onClick: (pair: ScatterPair) => void
}) {
  const handleClick = useCallback(() => onClick(pair), [onClick, pair])
  const padding = 8
  // #1930: the *r* stands in a strip of its own above the points. It was drawn in the plotting
  // square's top-right corner — where a positive correlation's highest points are (".90" on a
  // point by 1.7 px in every lower cell). The points now start below the strip.
  const strip = showRegLine ? R_STRIP : 0
  const innerW = size - padding * 2
  const innerH = size - padding * 2 - strip

  // Compute ranges
  const xMin = Math.min(...pair.x)
  const xMax = Math.max(...pair.x)
  const yMin = Math.min(...pair.y)
  const yMax = Math.max(...pair.y)
  const xRange = xMax - xMin || 1
  const yRange = yMax - yMin || 1

  const scaleX = (v: number) => padding + ((v - xMin) / xRange) * innerW
  const scaleY = (v: number) => size - padding - ((v - yMin) / yRange) * innerH

  return (
    <svg
      width={size}
      height={size}
      className={`cursor-pointer rounded-sm ${FOCUS_RING}`}
      onClick={handleClick}
      onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); handleClick() } }}
      tabIndex={0}
      role="button"
      aria-label={`Scatter: ${pair.x_label} vs ${pair.y_label}, r = ${formatStat(pair.regression.r)}, n = ${pair.n}. Press Enter to expand.`}
    >
      {/* Background */}
      <rect width={size} height={size} className="fill-mm-bg" rx={2} />

      {/* Data points */}
      {pair.x.map((xVal, i) => {
        const jx = showJitter ? jitterOffset(pair.record_ids[i]) * (xRange * 0.15) : 0
        const jy = showJitter ? jitterOffset(pair.record_ids[i] * 7) * (yRange * 0.15) : 0
        return (
          <circle
            key={i}
            cx={scaleX(xVal + jx)}
            cy={scaleY(pair.y[i] + jy)}
            r={2}
            // #1493: `--mm-accent` was never defined, so the points fell back to
            // black — invisible in dark mode. Judged BLENDED at this opacity over
            // `--mm-bg` (WCAG 1.4.11), every accent fails in light mode; `mm-text`
            // gives 3.77:1 light and 5.93:1 dark, and the trend line uses it too.
            className="fill-mm-text"
            opacity={0.6}
          />
        )
      })}

      {/* Regression line */}
      {/* #689: no fit, no line. Drawing one from null coefficients used to
          mean a flat line through the origin — a model that was never fitted. */}
      {showRegLine && pair.n >= 3 && pair.regression.slope != null && pair.regression.intercept != null && (
        <line
          x1={scaleX(xMin)}
          y1={scaleY(pair.regression.intercept + pair.regression.slope * xMin)}
          x2={scaleX(xMax)}
          y2={scaleY(pair.regression.intercept + pair.regression.slope * xMax)}
          className="stroke-mm-text"
          strokeWidth={1}
          strokeDasharray="3,2"
          opacity={0.5}
        />
      )}

      {/* R value, top right, in its strip (#1930) */}
      {showRegLine && (
        <text
          x={size - padding - 2}
          y={R_BASELINE}
          textAnchor="end"
          className="fill-mm-text-muted"
          fontSize={R_FONT_SIZE}
          fontFamily="var(--font-mono, monospace)"
        >
          {formatStat(pair.regression.r).replace(/^0/, '').replace(/^-0/, '-')}
        </text>
      )}
    </svg>
  )
})

/** The upper cell in words: r, both p-values and n, or why there is none. */
function describeCell(cell: CorrelationCell, basis: ListBasis | undefined): string {
  if (cell.r == null || cell.p == null) return `${undefinedTooltip(cell.undefined_reason)} n = ${cell.n}`
  return [`r = ${cell.r.toFixed(2)}`, basis && describeListP(cell, basis), `n = ${cell.n}`].filter(Boolean).join(', ')
}

function UpperTriangleCell({
  cell,
  basis,
  size,
}: {
  cell: CorrelationCell | undefined
  basis: ListBasis | undefined
  size: number
}) {
  const { isDark } = useTheme()
  if (!cell) return <div style={{ width: size, height: size }} className="bg-mm-bg" />

  // #689: an undefined cell gets neither a number nor a colour — the heat IS a
  // claim about the size and direction of a relationship.
  if (cell.r == null || cell.p == null) {
    return (
      <div
        style={{ width: size, height: size }}
        className="flex items-center justify-center text-sm text-mm-text-faint bg-mm-bg rounded-sm"
        title={describeCell(cell, basis)}
      >
        {NO_VALUE}
      </div>
    )
  }

  const style = getDivergingCellStyle(cell.r, isDark)
  const rStr = cell.r.toFixed(2).replace(/^0/, '').replace(/^-0/, '-')

  return (
    <div
      style={{ width: size, height: size, ...style }}
      className="flex items-center justify-center text-sm font-mono tabular-nums rounded-sm"
      title={describeCell(cell, basis)}
    >
      {rStr}
    </div>
  )
}

export default function ScatterMatrix({
  labels,
  fullLabels,
  pairs,
  correlationMatrix,
  correlationBasis,
  showRegLine,
  showJitter,
  isLoading,
}: ScatterMatrixProps) {
  const [expandedPair, setExpandedPair] = useState<ScatterPair | null>(null)
  const k = labels.length

  // Build pair lookup: [i][j] → pair
  const pairMap = useMemo(() => {
    const map = new Map<string, ScatterPair>()
    for (const p of pairs) {
      map.set(`${p.x_index},${p.y_index}`, p)
    }
    return map
  }, [pairs])

  const cellSize = useMemo(() => {
    // Scale cells to fit available width, minimum 120px
    return Math.max(120, Math.min(160, Math.floor(800 / k)))
  }, [k])

  const handleCellClick = useCallback((pair: ScatterPair) => {
    setExpandedPair(pair)
  }, [])

  if (k < 2) return null

  if (isLoading) {
    return (
      <div className="flex items-center justify-center p-8 text-mm-text-faint text-sm gap-2">
        <div className="animate-spin w-4 h-4 border-2 border-mm-text-muted border-t-transparent rounded-full" />
        Loading scatter data...
      </div>
    )
  }

  return (
    <>
      <ScrollableTable role="group" aria-label="Scatter matrix">
        <div
          className="inline-grid gap-px bg-mm-border-subtle"
          style={{ gridTemplateColumns: `repeat(${k}, ${cellSize}px)` }}
        >
          {Array.from({ length: k }, (_, i) =>
            Array.from({ length: k }, (_, j) => {
              const key = `${i}-${j}`

              // Diagonal: variable label
              if (i === j) {
                return (
                  <div
                    key={key}
                    className="flex items-center justify-center bg-mm-surface p-1 text-center"
                    style={{ width: cellSize, height: cellSize }}
                    aria-label={fullLabels[i]}
                    title={fullLabels[i]}
                  >
                    <span className="text-[11px] font-medium text-mm-text leading-tight line-clamp-3 break-words">
                      {labels[i]}
                    </span>
                  </div>
                )
              }

              // Upper triangle: r value with heatmap color
              if (j > i) {
                const cell = correlationMatrix?.[i]?.[j]
                return (
                  <div key={key} role="gridcell" aria-label={cell ? `${fullLabels[i]} and ${fullLabels[j]}: ${describeCell(cell, correlationBasis)}` : ''}>
                    <UpperTriangleCell cell={cell} basis={correlationBasis} size={cellSize} />
                  </div>
                )
              }

              // Lower triangle: scatterplot
              const pair = pairMap.get(`${j},${i}`) ?? pairMap.get(`${i},${j}`)
              if (!pair) {
                return (
                  <div
                    key={key}
                    className="bg-mm-surface flex items-center justify-center"
                    style={{ width: cellSize, height: cellSize }}
                  >
                    <span className="text-[10px] text-mm-text-faint">n/a</span>
                  </div>
                )
              }

              return (
                <div key={key} role="gridcell" aria-label={`Scatter: ${fullLabels[i]} vs ${fullLabels[j]}, r = ${formatStat(pair.regression.r)}, n = ${pair.n}`}>
                  <MiniScatter
                    pair={pair}
                    size={cellSize}
                    showRegLine={showRegLine}
                    showJitter={showJitter}
                    onClick={handleCellClick}
                  />
                </div>
              )
            })
          )}
        </div>
      </ScrollableTable>

      {/* Expanded modal */}
      {expandedPair && (
        <ScatterPlotModal
          pair={expandedPair}
          showRegLine={showRegLine}
          showJitter={showJitter}
          onClose={() => setExpandedPair(null)}
        />
      )}
    </>
  )
}
