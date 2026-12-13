import { useMemo } from 'react'
import {
  shapeFrequencyTable,
  isGroupedMetrics,
  getGroupValues,
  sortGroupValues,
  mergeFormatting,
  type FrequencyTableMetric,
} from '@/lib/chart-data'
import { resolveGroupFills } from '@/lib/chart-fills'
import { FillSwatch } from './ChartPatterns'
import type { MetricDefinitionResponse } from '@/lib/api'
import type { CategoryOrder, ChartFormatting, SortOrder } from '@/lib/chart-data'
import { NO_VALUE, undefinedTooltip } from '@/lib/stat-format'

/** #1412 — a percentage of nothing is `—`, never `0.0%`; a real 0 prints `0.0%`. */
function pct(v: number | null): string {
  return v == null ? NO_VALUE : `${v.toFixed(1)}%`
}

interface DetailedFrequencyTableProps {
  metrics: MetricDefinitionResponse[]
  formatting?: Partial<ChartFormatting>
  labelMap?: Map<number, string>
  /** #1737 — the order of each table's rows (*Category order*). */
  categoryOrder?: CategoryOrder
  hiddenLabels?: string[]
  hiddenGroupValues?: string[]
  /** Orders the variables' tables (upstream) and, under a Group by, the groups (#1750). */
  sortOrder?: SortOrder
}

function MetricTable({
  metric,
  formatting,
  groupValue,
}: {
  metric: FrequencyTableMetric
  formatting: ReturnType<typeof mergeFormatting>
  /** The group this table counts, when the tables are grouped (#1466). */
  groupValue?: string
}) {
  // #1412: no valid answer remains — every "Valid %" is 0/0.
  const noValid = metric.totalValid <= 0
  return (
    <table
      className="w-full border-collapse text-sm"
      style={{ fontSize: formatting.axisFontSize }}
    >
      {/* `relative`: the sr-only group below is absolutely positioned, and a
          positioned caption keeps it from escaping into the page (#1156). */}
      <caption className="relative text-left font-medium text-mm-text pb-1.5" style={{ fontSize: formatting.labelFontSize }}>
        {metric.fullLabel || metric.label}
        {/* 🔴 #1466 (D131) — each group's table is NAMED for its group, or a
            reader moving table to table hears "q1" for A and again for B. The
            group is drawn once above its tables, so here it is for the ear only,
            in the form the Canvas export already prints for the same row:
            "q1 (A)". The space is in the caption's own child list — a space
            inside the span is trimmed away by the name computation (#908). */}
        {groupValue != null && (
          <>
            {' '}
            <span className="sr-only">({groupValue})</span>
          </>
        )}
        {noValid && (
          <>
            {' '}
            <span data-undefined-statistic="" className="block text-xs font-normal text-mm-text-muted">
              {`Valid %: ${NO_VALUE} ${undefinedTooltip(metric.undefinedReason)}`}
            </span>
          </>
        )}
      </caption>
      <thead>
        <tr className="border-b-2 border-mm-border-medium">
          <th scope="col" className="text-left py-1.5 px-2 font-medium text-mm-text-secondary">Label</th>
          <th scope="col" className="text-right py-1.5 px-2 font-medium text-mm-text-secondary tabular-nums">Count</th>
          <th scope="col" className="text-right py-1.5 px-2 font-medium text-mm-text-secondary tabular-nums">Percent</th>
          <th scope="col" className="text-right py-1.5 px-2 font-medium text-mm-text-secondary tabular-nums">Valid %</th>
          <th scope="col" className="text-right py-1.5 px-2 font-medium text-mm-text-secondary tabular-nums">Cum. #</th>
          <th scope="col" className="text-right py-1.5 px-2 font-medium text-mm-text-secondary tabular-nums">Cum. %</th>
        </tr>
      </thead>
      <tbody>
        {metric.rows.map((row, i) => (
          <tr key={i} className="border-b border-mm-border-subtle hover:bg-mm-surface-hover">
            <th scope="row" className="text-left py-1 px-2 font-normal text-mm-text">{row.label}</th>
            <td className="text-right py-1 px-2 tabular-nums">{row.count}</td>
            <td className="text-right py-1 px-2 tabular-nums">{pct(row.percent)}</td>
            <td className="text-right py-1 px-2 tabular-nums">{pct(row.validPercent)}</td>
            <td className="text-right py-1 px-2 tabular-nums">{row.cumulativeCount}</td>
            <td className="text-right py-1 px-2 tabular-nums">{pct(row.cumulativeValidPercent)}</td>
          </tr>
        ))}
      </tbody>
      <tfoot>
        <tr className="border-t-2 border-mm-border-medium font-medium">
          <th scope="row" className="text-left py-1 px-2 text-mm-text-secondary">Total (valid)</th>
          <td className="text-right py-1 px-2 tabular-nums">{metric.totalValid}</td>
          <td className="text-right py-1 px-2 tabular-nums">
            {metric.totalAll > 0 ? pct((metric.totalValid / metric.totalAll) * 100) : NO_VALUE}
          </td>
          <td className="text-right py-1 px-2 tabular-nums">{noValid ? NO_VALUE : '100.0%'}</td>
          <td className="text-right py-1 px-2 tabular-nums">{metric.totalValid}</td>
          <td className="text-right py-1 px-2 tabular-nums">{noValid ? NO_VALUE : '100.0%'}</td>
        </tr>
        {metric.totalMissing > 0 && (
          <tr className="text-mm-text-faint">
            <th scope="row" className="text-left py-1 px-2 font-normal italic">Missing</th>
            <td className="text-right py-1 px-2 tabular-nums">{metric.totalMissing}</td>
            <td className="text-right py-1 px-2 tabular-nums">
              {metric.totalAll > 0 ? ((metric.totalMissing / metric.totalAll) * 100).toFixed(1) : '0.0'}%
            </td>
            <td className="text-right py-1 px-2 tabular-nums" colSpan={3}>—</td>
          </tr>
        )}
        {metric.totalMissing > 0 && (
          <tr className="font-medium border-t border-mm-border-subtle">
            <th scope="row" className="text-left py-1 px-2 text-mm-text-secondary">Total</th>
            <td className="text-right py-1 px-2 tabular-nums">{metric.totalAll}</td>
            <td className="text-right py-1 px-2 tabular-nums">100.0%</td>
            <td className="text-right py-1 px-2 tabular-nums" colSpan={3}>—</td>
          </tr>
        )}
      </tfoot>
    </table>
  )
}

export default function DetailedFrequencyTable({
  metrics,
  formatting: fmtProp,
  labelMap,
  categoryOrder = 'natural',
  hiddenLabels = [],
  hiddenGroupValues = [],
  sortOrder = 'none',
}: DetailedFrequencyTableProps) {
  const fmt = mergeFormatting(fmtProp)
  // #1750: the cumulative columns are always shown. They were dropped under any
  // *Variable sort* but Original or Custom, which reorders the variables' TABLES
  // and never a table's rows — so the sort removed two columns and moved nothing.
  // A table's rows follow *Category order*, and the cumulative columns follow them.

  const isGrouped = isGroupedMetrics(metrics)
  const allGroupValues = useMemo(() => isGrouped ? getGroupValues(metrics) : [], [isGrouped, metrics])
  // #1750: under a Group by the sort orders the groups, as on every other chart type.
  const visibleGroupValues = useMemo(
    () => sortGroupValues(allGroupValues.filter(gv => !hiddenGroupValues.includes(gv)), sortOrder, metrics),
    [allGroupValues, hiddenGroupValues, sortOrder, metrics],
  )
  // The same fill the group's bars take (D3, 2026-12-08): its colour, and its pattern past the palette.
  const groupFills = useMemo(
    () => isGrouped ? resolveGroupFills(visibleGroupValues, fmt.colorPalette) : {},
    [isGrouped, visibleGroupValues, fmt.colorPalette],
  )

  const shapeOpts = useMemo(() => ({
    categoryOrder,
    hiddenLabels: hiddenLabels.length > 0 ? hiddenLabels : undefined,
    hiddenGroupValues,
  }), [categoryOrder, hiddenLabels, hiddenGroupValues])

  // Ungrouped: one call
  const ungroupedTables: FrequencyTableMetric[] = useMemo(() => {
    if (isGrouped) return []
    return shapeFrequencyTable(metrics, labelMap, shapeOpts)
  }, [isGrouped, metrics, labelMap, shapeOpts])

  // Grouped: one call per visible group value
  const groupedSections = useMemo(() => {
    if (!isGrouped) return []
    return visibleGroupValues.map(gv => ({
      groupValue: gv,
      tables: shapeFrequencyTable(metrics, labelMap, { ...shapeOpts, groupValue: gv }),
    }))
  }, [isGrouped, metrics, labelMap, shapeOpts, visibleGroupValues])

  if (!isGrouped) {
    return (
      <div className="space-y-4 p-4" role="region" aria-label="Frequency tables">
        {ungroupedTables.map((q, i) => (
          <MetricTable key={i} metric={q} formatting={fmt} />
        ))}
      </div>
    )
  }

  return (
    <div className="space-y-6 p-4" role="region" aria-label="Grouped frequency tables">
      {groupedSections.map(({ groupValue, tables }) => (
        <div key={groupValue}>
          <div className="flex items-center gap-2 mb-2 pb-1 border-b border-mm-border-subtle">
            <FillSwatch fill={groupFills[groupValue] ?? { color: '#6b7280', pattern: null }} size={12} />
            <span className="text-sm font-semibold text-mm-text">{groupValue}</span>
          </div>
          <div className="space-y-4">
            {tables.map((q, i) => (
              <MetricTable key={i} metric={q} formatting={fmt} groupValue={groupValue} />
            ))}
          </div>
        </div>
      ))}
    </div>
  )
}
