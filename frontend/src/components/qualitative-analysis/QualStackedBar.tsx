import { useCallback, useMemo, useState } from 'react'
import {
  BarChart,
  Bar,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer,
} from 'recharts'
import type { TooltipContentProps, BarRectangleItem } from 'recharts'
import { useChartColors } from '@/lib/theme-context'
import type { SourceFrequenciesResponse } from '@/lib/api'
import type { QualOrientation, QualSortOrder, QualValueMode, QualDenominatorMode } from '@/lib/qual-analysis-types'
import type { DataLabelPosition } from '@/lib/chart-data'
import type { ChartDataRow } from '@/lib/chart-types'
import { shapeQualStackedBarData, codedShareAxis } from './qual-chart-data'
import { UniversalChartNote } from './UniversalChartNote'
import { ChartFigure } from '@/components/charts/ChartFigure'
import { barClickRow } from '@/components/charts/bar-row-label'
import { HiddenValuesNote } from '@/components/charts/HiddenValuesNote'
import { GroupLegend } from '@/components/charts/GroupLegend'
import { StackedBarLabelLayer } from '@/components/charts/StackedBarLabelLayer'
import { sameBarLabelLayout, type BarLabelLayout } from '@/lib/bar-label-layout'
import { insideLabelPaint } from '@/lib/chart-fills'

/** The segments' thickness. */
const BAR_SIZE = 20

interface QualStackedBarProps {
  data: SourceFrequenciesResponse
  orientation: QualOrientation
  sortOrder: QualSortOrder
  /** #675 — the code-axis order behind `sortOrder: 'custom'`. */
  customOrder: number[]
  valueMode?: QualValueMode
  denominatorMode?: QualDenominatorMode
  labelFontSize?: number
  dataFontSize?: number
  dataLabels?: DataLabelPosition
  onBarClick?: (id: number) => void
}

function CustomTooltip({ active, payload, label }: Partial<TooltipContentProps<number, string>>) {
  if (!active || !payload?.length) return null
  const row = payload[0]?.payload
  const isPercent = row?._isPercent
  return (
    <div className="bg-mm-surface border rounded shadow-xs px-3 py-2 text-xs max-w-xs">
      <div className="font-medium mb-1 text-mm-text">{label}</div>
      {payload.map((entry) => (
        <div key={entry.name} className="flex items-center gap-1.5">
          <span
            className="w-2 h-2 rounded-sm flex-shrink-0"
            style={{ backgroundColor: entry.fill }}
          />
          <span className="text-mm-text-secondary">{entry.name}:</span>
          <span className="font-medium">
            {isPercent ? `${((entry.value as number) * 100).toFixed(1)}%` : entry.value}
          </span>
        </div>
      ))}
      {row?._total != null && (
        <div className="text-mm-text-faint mt-1 pt-1 border-t">
          Total: {isPercent ? `${(row._total * 100).toFixed(1)}%` : row._total}
        </div>
      )}
    </div>
  )
}

export default function QualStackedBar({
  data,
  orientation,
  sortOrder,
  customOrder,
  valueMode = 'count',
  denominatorMode = 'total',
  labelFontSize,
  dataFontSize,
  dataLabels = 'none',
  onBarClick,
}: QualStackedBarProps) {
  const chartTheme = useChartColors()
  const stackedData = useMemo(
    () => shapeQualStackedBarData(data, orientation, sortOrder, valueMode, denominatorMode, customOrder),
    [data, orientation, sortOrder, valueMode, denominatorMode, customOrder],
  )

  const { rows, segmentLabels, colors } = stackedData

  // #1529 D92 — the universal rows a *Coded only* proportion leaves off, named under the chart.
  const leftOut = useMemo(
    () => codedShareAxis(data.codes, valueMode, denominatorMode).leftOut,
    [data.codes, valueMode, denominatorMode],
  )

  const chartData = useMemo(() => {
    return rows.map(row => {
      const entry: ChartDataRow = {
        label: row.label.length > 28 ? row.label.slice(0, 25) + '\u2026' : row.label,
        _fullLabel: row.label,
        _id: row.id,
        _total: row.total,
        _isPercent: valueMode !== 'count',
      }
      for (const seg of segmentLabels) {
        entry[seg] = row.segments[seg] ?? 0
      }
      return entry
    })
  }, [rows, segmentLabels, valueMode])

  const yAxisWidth = useMemo(() => {
    if (chartData.length === 0) return 120
    const longest = Math.max(...chartData.map(d => (d.label as string).length))
    return Math.min(220, Math.max(100, longest * 7))
  }, [chartData])

  // ── The segment labels, laid out by `StackedBarLabelLayer` (Phase 3 step 3, part 2, 2026-12-08d) ──
  // `<LabelList position="center">` drew every label whatever its width, across its neighbours; a
  // label that does not fit its segment is now hidden and COUNTED under the chart. Drawn only
  // when *Inside* is chosen, as before; a zero segment is not drawn, so it has none.
  const labelSeries = useMemo(
    () => segmentLabels.map(seg => chartData.map(r => r[seg] as number | null | undefined)),
    [segmentLabels, chartData],
  )
  const labelTexts = useMemo(() => segmentLabels.map(seg => chartData.map(r => {
    if (dataLabels !== 'inside') return null
    const n = Number(r[seg])
    return valueMode !== 'count' ? `${(n * 100).toFixed(0)}%` : String(n)
  })), [segmentLabels, chartData, dataLabels, valueMode])
  // Each segment's label black or white, whichever reads on its code's colour (#1942: it was
  // always white, and a code's colour is the researcher's choice — a pale one washed it out).
  const labelPaint = useMemo(
    () => segmentLabels.map(l => insideLabelPaint({ color: colors[l], pattern: null })),
    [segmentLabels, colors],
  )
  const [labelLayout, setLabelLayout] = useState<BarLabelLayout | null>(null)
  const onLabelLayout = useCallback((next: BarLabelLayout) => {
    setLabelLayout(prev => (sameBarLabelLayout(prev, next) ? prev : next))
  }, [])

  if (chartData.length === 0 || segmentLabels.length === 0) {
    return (
      <div className="text-center py-16 text-mm-text-muted">
        No data available.
        <UniversalChartNote leftOut={leftOut} />
      </div>
    )
  }

  const rowHeight = 32
  const chartHeight = Math.max(300, chartData.length * rowHeight + 60)

  return (
    <ChartFigure label="Stacked bar chart">
      <ResponsiveContainer width="100%" height={chartHeight}>
        <BarChart
          layout="vertical"
          data={chartData}
          margin={{ top: 4, right: 40, bottom: 4, left: 0 }}
        >
          <CartesianGrid stroke={chartTheme.grid} horizontal={false} />
          <XAxis
            type="number"
            tick={{ fontSize: labelFontSize ?? 11, fill: chartTheme.text }}
            axisLine={{ stroke: chartTheme.axis }}
            tickLine={{ stroke: chartTheme.axis }}
            tickFormatter={valueMode !== 'count' ? (v: number) => `${(v * 100).toFixed(0)}%` : undefined}
          />
          <YAxis
            type="category"
            interval={0} // #1734: name every code; rows are sized for one label each
            dataKey="label"
            width={yAxisWidth}
            tick={{ fontSize: labelFontSize ?? 11, fill: chartTheme.text }}
            axisLine={{ stroke: chartTheme.axis }}
            tickLine={false}
          />
          <Tooltip content={<CustomTooltip />} />
          {segmentLabels.map(label => (
            <Bar
              key={label}
              dataKey={label}
              stackId="stack"
              fill={colors[label]}
              barSize={BAR_SIZE}
              isAnimationActive={false}
              cursor={onBarClick ? 'pointer' : undefined}
              onClick={(clicked: BarRectangleItem) => {
                // #1314: the clicked segment's own row — never `chartData[index]`, which recharts
                // numbers past a source's unused code (bar-row-label.ts).
                const id = barClickRow<ChartDataRow>(clicked)?._id as number | undefined
                if (onBarClick && id != null) onBarClick(id)
              }}
            />
          ))}
          <StackedBarLabelLayer
            categories={chartData.map(d => String(d.label))}
            series={labelSeries}
            texts={labelTexts}
            barSize={BAR_SIZE}
            fontSize={dataFontSize ?? 10}
            paint={labelPaint}
            onLayout={onLabelLayout}
          />
        </BarChart>
      </ResponsiveContainer>
      {/* #1916 (a): the legend is drawn BELOW the plot, not inside its fixed height. As recharts'
          <Legend> it took its rows from the chart's height, so at a 640 window its 32 codes left 15
          sources about 60 px — 3-px bars, their names printed one on the next. It wraps (#1889 d). */}
      <GroupLegend
        className="pt-2"
        fontSize={11}
        color={chartTheme.text}
        items={segmentLabels.map(label => ({
          key: label,
          swatch: <span style={{ width: 10, height: 10, borderRadius: 2, backgroundColor: colors[label], flexShrink: 0 }} />,
          label: label.length > 24 ? label.slice(0, 21) + '…' : label,
        }))}
      />
      {labelLayout && <HiddenValuesNote shown={labelLayout.shown} total={labelLayout.total} />}
      <UniversalChartNote leftOut={leftOut} />
    </ChartFigure>
  )
}
