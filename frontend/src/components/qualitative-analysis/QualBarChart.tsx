import { useCallback, useMemo, useState } from 'react'
import {
  BarChart,
  Bar,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  Legend,
  Cell,
  ResponsiveContainer,
} from 'recharts'
import type { TooltipContentProps, BarRectangleItem } from 'recharts'
import { useChartColors } from '@/lib/theme-context'
import type { SourceFrequenciesResponse } from '@/lib/api'
import type { QualValueMode, QualDenominatorMode, QualSortOrder } from '@/lib/qual-analysis-types'
import type { DataLabelPosition } from '@/lib/chart-data'
import { isGroupedPayload } from '@/lib/qual-grouping'
import { qualBarGroupsSaid, qualGroupNames } from '@/lib/qual-chart-groups'
import { NoGroupsToDraw } from '@/components/charts/ChartGroupLines'
import type { ChartDataRow } from '@/lib/chart-types'
import { shapeQualBarData, computeCellValue, codedShareAxis, orderedDrawnCodes, QUAL_GROUP_COLORS } from './qual-chart-data'
import { UniversalChartNote } from './UniversalChartNote'
import { ChartFigure } from '@/components/charts/ChartFigure'
import { barClickRow } from '@/components/charts/bar-row-label'
import { BarLabelLayer } from '@/components/charts/BarLabelLayer'
import { HiddenValuesNote } from '@/components/charts/HiddenValuesNote'
import { groupedBandHeight, horizontalLabelMargin, sameBarLabelLayout, type BarLabelLayout } from '@/lib/bar-label-layout'

interface QualBarChartProps {
  data: SourceFrequenciesResponse
  valueMode: QualValueMode
  denominatorMode: QualDenominatorMode
  sortOrder: QualSortOrder
  /** #675 — the code-axis order behind `sortOrder: 'custom'`. */
  customOrder: number[]
  /** The page asked for groups (an attribute or a column, #1357 LIVE-07). Drawn grouped only when
   *  the payload says it was grouped too (`isGroupedPayload`) — a previous key's ungrouped answer
   *  is never drawn as groups. */
  grouped?: boolean
  labelFontSize?: number
  dataFontSize?: number
  dataLabels?: DataLabelPosition
  onCodeClick?: (codeId: number) => void
}

function CustomTooltip({ active, payload, label }: Partial<TooltipContentProps<number, string>>) {
  if (!active || !payload?.length) return null
  const row = payload[0]?.payload
  const isPercent = row?._isPercent

  if (row?._isGrouped) {
    return (
      <div className="bg-mm-surface border rounded shadow-xs px-3 py-2 text-xs max-w-xs">
        <div className="font-medium mb-1 text-mm-text">{row._fullLabel ?? label}</div>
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
      </div>
    )
  }

  return (
    <div className="bg-mm-surface border rounded shadow-xs px-3 py-2 text-xs max-w-xs">
      <div className="font-medium mb-1 text-mm-text">{row?._fullLabel ?? label}</div>
      <div className="text-mm-text-secondary">
        {isPercent
          ? `${((payload[0]?.value as number) * 100).toFixed(1)}%`
          : `${row?.count} segment${row?.count !== 1 ? 's' : ''}`}
      </div>
    </div>
  )
}

export default function QualBarChart({
  data,
  valueMode,
  denominatorMode,
  sortOrder,
  customOrder,
  grouped = false,
  labelFontSize = 12,
  dataFontSize = 12,
  dataLabels = 'outside',
  onCodeClick,
}: QualBarChartProps) {
  const chartTheme = useChartColors()
  const isPercent = valueMode !== 'count'

  // #1529 D92 — the rows this mode can draw (both arms), and the universal rows it names instead.
  const axis = useMemo(
    () => codedShareAxis(data.codes, valueMode, denominatorMode),
    [data.codes, valueMode, denominatorMode],
  )

  // ── Grouped mode data ──
  const groupedResult = useMemo(() => {
    if (!grouped || !isGroupedPayload(data)) return null

    const groupNames = qualGroupNames(data)
    if (groupNames.length === 0) return null

    // #1757 AL-5: *Sort* orders the codes here too — through the shared code-axis rule.
    const codes = orderedDrawnCodes(data, valueMode, denominatorMode, sortOrder, customOrder)
    const chartData = codes.map(code => {
      const entry: ChartDataRow = {
        label: code.name.length > 28 ? code.name.slice(0, 25) + '\u2026' : code.name,
        _fullLabel: code.name,
        _codeId: code.id,
        _isPercent: isPercent,
        _isGrouped: true,
      }
      for (const gn of groupNames) {
        let count = 0
        let wordCount = 0
        let totalSegments = 0
        let totalWordCount = 0
        let codedSegments = 0
        for (const src of data.sources) {
          const gd = src.groups?.[gn]
          if (gd) {
            const ce = gd.code_counts?.[String(code.id)]
            if (ce) {
              count += ce.count
              wordCount += ce.word_count
            }
            totalSegments += gd.total_segments
            totalWordCount += gd.total_word_count
            codedSegments += gd.coded_segments
          }
        }
        entry[gn] = computeCellValue(count, wordCount, totalSegments, totalWordCount, codedSegments, valueMode, denominatorMode)
      }
      return entry
    })

    return { chartData, groupNames }
  }, [data, grouped, valueMode, denominatorMode, sortOrder, customOrder, isPercent])

  // ── Simple mode data ──
  const simpleChartData = useMemo(() => {
    const bars = shapeQualBarData(data, valueMode, denominatorMode, sortOrder, customOrder)
    return bars.map(b => ({
      label: b.label,
      value: b.value,
      count: b.count,
      _fullLabel: b.fullLabel,
      _codeId: b.codeId,
      _color: b.color,
      _isPercent: isPercent,
    }))
  }, [data, valueMode, denominatorMode, sortOrder, customOrder, isPercent])

  const isGrouped = !!groupedResult
  const chartData: ChartDataRow[] = isGrouped ? groupedResult.chartData : simpleChartData

  // ── The value labels, laid out by `BarLabelLayer` (Phase 3 step 3, 2026-12-08c) ──
  // The grouped arm's labels had no fit check at all (`LabelList`), the simple arm's a
  // `width < 40` guess; a label that does not fit is now hidden and COUNTED under the chart.
  // The formats are the ones each arm drew: a share to one decimal (a grouped inside label to
  // none), a count whole.
  const labelSeries = useMemo(
    () => (isGrouped
      ? groupedResult.groupNames.map(gn => chartData.map(r => r[gn] as number | null | undefined))
      : [simpleChartData.map(d => d.value)]),
    [isGrouped, groupedResult, chartData, simpleChartData],
  )
  const shareDecimals = isGrouped && dataLabels === 'inside' ? 0 : 1
  const formatValue = (v: number) => (isPercent ? `${(v * 100).toFixed(shareDecimals)}%` : String(v))
  const [labelLayout, setLabelLayout] = useState<BarLabelLayout | null>(null)
  const onLabelLayout = useCallback((next: BarLabelLayout) => {
    setLabelLayout(prev => (sameBarLabelLayout(prev, next) ? prev : next))
  }, [])
  // Room on the right for the widest label outside (never less than the 70 px it always had).
  const rightMargin = dataLabels === 'none' ? 40 : dataLabels === 'inside' ? 70 : horizontalLabelMargin(
    labelSeries.flat().flatMap(v => (v == null || v === 0 ? [] : [{ value: formatValue(v) }])), dataFontSize, 500, 70,
  )

  const yAxisWidth = useMemo(() => {
    if (chartData.length === 0) return 120
    const longest = Math.max(...chartData.map(d => (d.label as string).length))
    return Math.min(220, Math.max(100, longest * 7))
  }, [chartData])

  // #2169: asked for groups and nothing is in one (a code before anybody is fully coded). Everyone's
  // bars under a grouped chart's settings are another figure (#2030).
  const { unavailable } = qualBarGroupsSaid(data, grouped)
  if (unavailable) return <NoGroupsToDraw copy={unavailable} />

  if (chartData.length === 0) {
    return (
      <div className="text-center py-16 text-mm-text-muted">
        No data available.
        <UniversalChartNote leftOut={axis.leftOut} />
      </div>
    )
  }

  const groupCount = isGrouped ? groupedResult.groupNames.length : 1
  // A grouped row is as tall as its 18-px bars and their gaps need (`groupedBandHeight`; past six
  // groups `groups × 20 + 16` was not, and recharts squeezed them).
  const rowHeight = isGrouped ? Math.max(44, groupedBandHeight(groupCount, 18)) : 32
  const chartHeight = Math.max(300, chartData.length * rowHeight + 60)

  return (
    <ChartFigure label="Horizontal bar chart">
      <ResponsiveContainer width="100%" height={chartHeight}>
        <BarChart
          layout="vertical"
          data={chartData}
          margin={{ top: 4, right: rightMargin, bottom: 4, left: 0 }}
        >
          <CartesianGrid stroke={chartTheme.grid} horizontal={false} />
          <XAxis
            type="number"
            tick={{ fontSize: labelFontSize, fill: chartTheme.text }}
            axisLine={{ stroke: chartTheme.axis }}
            tickLine={{ stroke: chartTheme.axis }}
            tickFormatter={isPercent ? (v: number) => `${(v * 100).toFixed(0)}%` : undefined}
          />
          <YAxis
            type="category"
            interval={0} // #1734: name every code; rows are sized for one label each
            dataKey="label"
            width={yAxisWidth}
            tick={{ fontSize: labelFontSize, fill: chartTheme.text }}
            axisLine={{ stroke: chartTheme.axis }}
            tickLine={false}
          />
          <Tooltip content={<CustomTooltip />} />

          {isGrouped ? (
            <>
              <Legend
                content={() => (
                  <div style={{
                    display: 'flex',
                    flexWrap: 'wrap',
                    justifyContent: 'center',
                    gap: '12px',
                    fontSize: 11,
                    color: chartTheme.text,
                    paddingTop: 8,
                  }}>
                    {groupedResult!.groupNames.map((gn, i) => (
                      <span key={gn} style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                        <span style={{
                          width: 10,
                          height: 10,
                          borderRadius: 2,
                          backgroundColor: QUAL_GROUP_COLORS[i % QUAL_GROUP_COLORS.length],
                          flexShrink: 0,
                        }} />
                        {gn.length > 24 ? gn.slice(0, 21) + '\u2026' : gn}
                      </span>
                    ))}
                  </div>
                )}
              />
              {groupedResult!.groupNames.map((gn, i) => (
                <Bar
                  key={gn}
                  dataKey={gn}
                  fill={QUAL_GROUP_COLORS[i % QUAL_GROUP_COLORS.length]}
                  radius={[0, 2, 2, 0]}
                  barSize={18}
                  isAnimationActive={false}
                  cursor={onCodeClick ? 'pointer' : undefined}
                  onClick={(clicked: BarRectangleItem) => {
                    if (!onCodeClick) return
                    // #504/#1314: the clicked bar's own row — recharts' index skips a 0-value group's bar.
                    const codeId = barClickRow<ChartDataRow>(clicked)?._codeId as number | undefined
                    if (codeId != null) onCodeClick(codeId)
                  }}
                />
              ))}
            </>
          ) : (
            <Bar
              dataKey="value"
              radius={[0, 2, 2, 0]}
              barSize={20}
              isAnimationActive={false}
              cursor={onCodeClick ? 'pointer' : undefined}
              onClick={(clicked: BarRectangleItem) => {
                if (!onCodeClick) return
                // #504/#1314: the clicked bar's own row — recharts' index skips an unused code's bar.
                const codeId = barClickRow<(typeof simpleChartData)[number]>(clicked)?._codeId
                if (codeId != null) onCodeClick(codeId)
              }}
            >
              {simpleChartData.map((entry, i) => (
                <Cell key={i} fill={entry._color} />
              ))}
            </Bar>
          )}
          {/* Every value label at once (Phase 3 step 3, 2026-12-08c) — read from the rows by
              position, never recharts' label index (#504/#1314). An unused code draws no bar
              and no label. */}
          <BarLabelLayer
            bars="horizontal"
            categories={chartData.map(d => String(d.label))}
            series={labelSeries}
            barSize={isGrouped ? 18 : 20}
            mode={dataLabels === 'none' ? 'none' : dataLabels === 'inside' ? 'inside' : 'outside'}
            fontSize={dataFontSize}
            fontWeight={500}
            color={chartTheme.text}
            insideFill={(s, i) => (isGrouped ? QUAL_GROUP_COLORS[s % QUAL_GROUP_COLORS.length] : simpleChartData[i]._color)}
            format={formatValue}
            onLayout={onLabelLayout}
          />
        </BarChart>
      </ResponsiveContainer>
      {labelLayout && <HiddenValuesNote shown={labelLayout.shown} total={labelLayout.total} />}
      <UniversalChartNote leftOut={axis.leftOut} />
    </ChartFigure>
  )
}
