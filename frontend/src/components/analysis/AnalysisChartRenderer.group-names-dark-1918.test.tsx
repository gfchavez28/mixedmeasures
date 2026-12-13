/**
 * #1918 (dark half) — on the Analysis page, the stacked bar's and heatmap's GROUPED rows name
 * each group in a shade readable on the chart's own surface.
 *
 * `AnalysisChartRenderer` builds the rows' `groupColor` (the italic name and its dot) and hands
 * them to the two charts; it called `resolveGroupTextColors(…, palette)` with no theme, so a dark
 * chart drew the light shades (crimson 2.00:1, violet 2.26:1 on the dark surface). It now asks
 * `groupNameColors` with the theme `useChartColors()` returns, as the three chart components do.
 * The charts are recorded, not drawn: what is pinned is the colour each row is handed.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, cleanup } from '@testing-library/react'
import type { ReactNode } from 'react'

const { seen, recorder, theme } = vi.hoisted(() => {
  const seen: { name: string; props: Record<string, unknown> }[] = []
  const recorder = (name: string) => ({
    default: (props: Record<string, unknown>) => { seen.push({ name, props }); return null },
  })
  return { seen, recorder, theme: { dark: false } }
})
vi.mock('@/components/charts/StackedHorizontalBarChart', () => recorder('StackedHorizontalBarChart'))
vi.mock('@/components/charts/HeatmapTable', () => recorder('HeatmapTable'))
vi.mock('@/components/charts/ChartExportWrapper', () => ({
  default: (props: { children?: ReactNode }) => <>{props.children}</>,
}))
vi.mock('@/lib/theme-context', async () => {
  const { CHART_COLORS, CHART_COLORS_DARK } = await import('@/lib/chart-data')
  return { useChartColors: () => (theme.dark ? CHART_COLORS_DARK : CHART_COLORS) }
})

import AnalysisChartRenderer, { type AnalysisChartRendererProps } from './AnalysisChartRenderer'
import {
  CHART_COLORS, CHART_COLORS_DARK, COLOR_PALETTES, DEFAULT_FORMATTING, GROUP_TEXT_COLORS, GROUP_TEXT_COLORS_DARK, type ChartType,
} from '@/lib/chart-data'
import type { MetricDefinitionResponse } from '@/lib/api'

const GROUPS = ['Brookside', 'Frankin', 'Franklin', 'Garfield']
const metric = (id: number) => ({
  id, name: `Q${id}`, input_source_label: `Q${id}`, origin_context: null, metric_type: 'frequency_distribution',
  input_source_id: id, input_source_type: 'dataset_column', grouping_column_id: 9,
  results: GROUPS.map((g, gi) => ({
    id: gi + 1, group_value: g, valid_n: 10, total_n: 10, computed_at: '2026-12-11T00:00:00Z',
    result_data: { scale_order: ['1', '2'], counts: { 1: 5, 2: 5 }, percentages: { 1: 50, 2: 50 } },
  })),
}) as unknown as MetricDefinitionResponse

function rowsHanded(chartType: ChartType, over: Partial<AnalysisChartRendererProps> = {}) {
  seen.length = 0
  const metrics = [metric(1), metric(2)]
  const props: AnalysisChartRendererProps = {
    hasAnySelection: true, isComputing: false, qcError: null, hasResults: true, chartType,
    onComputeAll: () => {}, isComputeAllPending: false,
    orderedMetrics: metrics, selectedMetrics: metrics, colorMap: new Map(), activeLabelMap: undefined,
    chartTitle: '', chartSubtitle: '', chartFootnote: '',
    display: 'percentage', scaling: 'relative', showChartN: false, showGroupN: false, showVariableN: 'off', showCI: false,
    metricType: 'frequency_distribution', sortOrder: 'none', axisTransform: 'linear',
    formatting: DEFAULT_FORMATTING,
    hiddenResponseOptions: [], scaleOrder: 'natural', hiddenGroupValues: [], groupOrganization: 'variable-first', responseLabels: ['1', '2'],
    divergingMode: false, divergingCenter: null, divergingCenterAuto: { centerLabel: null, mode: 'boundary' }, hasMixedScales: false,
    hasMixedTypes: false,
    showErrorBand: false, lineStyle: 'connected', lineOverlay: false,
    proportionMode: 'numeric', proportionOperator: '>=', proportionThreshold: 0, proportionValues: [],
    crossTabColumnId: null, crossTabDisplay: 'count', crossTabData: undefined,
    ...over,
  }
  render(<AnalysisChartRenderer {...props} />)
  const chart = seen.find(s => s.name === 'StackedHorizontalBarChart' || s.name === 'HeatmapTable')
  if (!chart) throw new Error(`${chartType}: no chart recorded`)
  return (chart.props.data as { rows: { groupLabel?: string; groupColor?: string; groupDotColor?: string }[] }).rows
}

/** Each grouped row's (group, colour) — the population first: every group must have rows. */
function colours(rows: { groupLabel?: string; groupColor?: string }[]) {
  const grouped = rows.filter(r => r.groupLabel)
  expect(new Set(grouped.map(r => r.groupLabel))).toEqual(new Set(GROUPS))
  return grouped.map(r => [r.groupLabel!, r.groupColor] as const)
}

beforeEach(() => { theme.dark = false })
afterEach(cleanup)

describe.each(['stacked_bar', 'heatmap'] as const)('the %s’s grouped rows', chartType => {
  it('take the DARK shades on a dark chart — each ≥ 4.5:1 there (#1918)', () => {
    theme.dark = true
    for (const [g, c] of colours(rowsHanded(chartType))) expect(c, g).toBe(GROUP_TEXT_COLORS_DARK[GROUPS.indexOf(g)])
  })

  it('take the light shades on a light chart, as before', () => {
    for (const [g, c] of colours(rowsHanded(chartType))) expect(c, g).toBe(GROUP_TEXT_COLORS[GROUPS.indexOf(g)])
  })

  it('a group keeps its colour when another is hidden (indexed before hiding)', () => {
    theme.dark = true
    const rows = rowsHanded(chartType, { hiddenGroupValues: ['Brookside'] })
    const garfield = rows.find(r => r.groupLabel === 'Garfield')
    expect(garfield?.groupColor).toBe(GROUP_TEXT_COLORS_DARK[3])
    expect(rows.some(r => r.groupLabel === 'Brookside')).toBe(false)
  })

  it('take the text colour in black and white, in either theme', () => {
    const bw = { ...DEFAULT_FORMATTING, patterns: 'bw' as const }
    for (const [, c] of colours(rowsHanded(chartType, { formatting: bw }))) expect(c).toBe(CHART_COLORS.text)
    theme.dark = true
    for (const [, c] of colours(rowsHanded(chartType, { formatting: bw }))) expect(c).toBe(CHART_COLORS_DARK.text)
  })

  // #1918's palette half (decided 2026-12-11b, option (i)): a chosen palette's colours are fills,
  // and its pale ones made pale names — so the NAME takes the text colour and the DOT the colour.
  it.each(['warm', 'monochrome'])('under %s: names in the text colour, each dot the palette’s colour', palette => {
    const warm = { ...DEFAULT_FORMATTING, colorPalette: palette }
    const fills = COLOR_PALETTES[palette]
    for (const dark of [false, true]) {
      theme.dark = dark
      const rows = rowsHanded(chartType, { formatting: warm })
      for (const [, c] of colours(rows)) expect(c).toBe(dark ? CHART_COLORS_DARK.text : CHART_COLORS.text)
      for (const r of rows.filter(r => r.groupLabel)) expect(r.groupDotColor, r.groupLabel).toBe(fills[GROUPS.indexOf(r.groupLabel!)])
    }
  })

  it('under Default the dot keeps the name’s shade (unchanged)', () => {
    for (const r of rowsHanded(chartType).filter(r => r.groupLabel)) expect(r.groupDotColor).toBe(r.groupColor)
  })
})
