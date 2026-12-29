/**
 * #1967 · #1442 · #1439 · #2033 — a saved descriptives chart is the SAME figure on a Canvas as on the
 * Quantitative page: every setting saved with it is read, and both views hand the chart the same props.
 *
 * Four guards, because the fault came back five times as "one view passed a setting, the other did not":
 *   1. every key the page saves is classified here, and changing it moves what its reader answers;
 *   2. for every chart type, with every setting away from its default, the two views' charts get EQUAL props;
 *   3. each option moves exactly the chart types it is offered for (2 cannot see one both views lose);
 *   4. neither view mounts a chart component itself.
 *
 * ⚠️ The page's props, the variables' order included, are written out by hand from the config below, never
 * through the Canvas's reader: the two sides of the comparison must not share the code under test.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import '@testing-library/jest-dom/vitest'
import { render, cleanup, waitFor, screen } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { ReactNode } from 'react'
import { TooltipProvider } from '@/components/ui/tooltip'

const { seen, recorder } = vi.hoisted(() => {
  const seen: { name: string; props: Record<string, unknown> }[] = []
  const recorder = (name: string) => ({
    default: (props: Record<string, unknown>) => { seen.push({ name, props }); return null },
  })
  return { seen, recorder }
})
vi.mock('@/hooks/useAnalysisScope', () => ({ useAnalysisScope: () => ({ coderIds: null, coderScope: undefined, scopeKey: 'every-coder', scopeReady: true }) }))
vi.mock('html-to-image', () => ({ toPng: vi.fn() }))
for (const name of [
  'HorizontalBarChart', 'GroupedScalarBarChart', 'HeatmapTable', 'FrequencyBarChart',
  'StackedHorizontalBarChart', 'VerticalBarChart', 'LineChart', 'DumbbellChart',
  'SummaryStatsTable', 'DetailedFrequencyTable', 'AnalysisCrossTabTable',
]) {
  vi.doMock(`@/components/charts/${name}`, () => recorder(name))
}
vi.mock('@/components/charts/ChartExportWrapper', () => ({
  default: (props: { children?: ReactNode }) => <>{props.children}</>,
}))
vi.mock('@/lib/api', () => ({
  metricsApi: { quickCompute: vi.fn(), crossTabulation: vi.fn(), analysisColumns: vi.fn() },
  domainsApi: { list: vi.fn() },
  comparisonsApi: { groupComparison: vi.fn() },
  codeAnalysisApi: {
    sourceFrequencies: vi.fn(), frequencies: vi.fn(), saturation: vi.fn(),
    cooccurrence: vi.fn(), demographicComparison: vi.fn(),
  },
  codesApi: { list: vi.fn() }, categoriesApi: { list: vi.fn() },
  observationsApi: { list: vi.fn(), listSegments: vi.fn() },
}))
vi.mock('@/lib/theme-context', async () => {
  const { CHART_COLORS } = await import('@/lib/chart-data')
  return {
    useTheme: () => ({ isDark: false, mode: 'light', toggleTheme: vi.fn(), setTheme: vi.fn() }),
    useChartColors: () => CHART_COLORS,
  }
})

import { domainsApi, metricsApi, type CanvasTheme, type MetricDefinitionResponse } from '@/lib/api'
import {
  buildColumnDomainColorMap, DEFAULT_FORMATTING, detectDivergingCenter, responseLabelsOf, type ChartType, type SortOrder,
} from '@/lib/chart-data'
import type { DescriptivesChartOptions } from '@/lib/chart-options'
import { fetchChartTables } from '@/lib/canvas-export'
import { buildRequest, extractComputeParams, extractCrossTabParams, savedDescriptivesChart } from './inline-chart-params'

const { default: InlineChartRenderer } = await import('./InlineChartRenderer')
const { default: AnalysisChartRenderer } = await import('@/components/analysis/AnalysisChartRenderer')
const { default: DescriptivesChart } = await import('@/components/analysis/DescriptivesChart')
type AnalysisProps = Parameters<typeof AnalysisChartRenderer>[0]

const src = (p: string) => readFileSync(join(__dirname, '..', '..', p), 'utf8')

// ── 1. Every key the page saves ──────────────────────────────────────────────

const BASE = { column_ids: [3, 4], domain_ids: [], metric_type: 'proportion', chart_type: 'horizontal_bar' }

/** Which reader answers for a key, and a value that is not its default. */
const SETTINGS: Record<string, unknown> = {
  sort: 'data_desc', display: 'count', scaling: 'absolute', showChartN: true, showGroupN: true, showVariableN: 'all',
  showCI: true, hiddenResponseOptions: ['No'], scaleOrder: 'reversed', custom_order: [4, 3], label_mode: 'short',
  hidden_group_values: ['B'], group_organization: 'group-first', diverging: true, diverging_center: 'Neutral',
  show_error_band: true, line_style: 'markers', line_overlay: true, axis_transform: 'log',
  proportion_config: { mode: 'values', operator: '>=', threshold_numeric: 4, threshold_values: ['Yes'] },
}
const REQUEST: Record<string, unknown> = {
  selected_columns: [9], selected_domains: [2], metric_type: 'mean', grouping_column_id: 7, grouping_column_id_2: 8,
  grouping_mode: 'dataset', decompose: true, exclude_values: ['No'], proportion_config: SETTINGS.proportion_config,
}
const CROSS_TAB: Record<string, unknown> = { cross_tab_column_id: 5, cross_tab_display: 'row_pct' }
/** Read by the embed itself: its frame, the drawn type, the merged formatting. */
const BY_THE_EMBED = ['title', 'subtitle', 'footnote', 'chart_type', 'formatting']
/** A comparison's or a correlation's own keys: `extractComparisonParams` / `quantChartKind`, never a descriptives chart. */
const RELATIONSHIPS = [
  'rc_view', 'corr_type', 'sig_levels', 'bonferroni', 'correction', 'cell_format', 'corr_colors', 'compare_by', 'compare_by_2',
  'test_type', 'nonparametric', 'post_hoc_expanded', 'rc_chart_type', 'exclude_groups', 'rc_palette', 'rc_patterns',
  'groupings_tried', 'show_scatter', 'show_reg_line', 'show_jitter',
]

describe('every key the page saves with a chart is read on a Canvas', () => {
  it('is classified here — a new key fails until someone says who reads it', () => {
    const view = src('pages/AnalysisView.tsx')
    const from = view.indexOf('const buildCurrentChartConfig')
    const literal = view.slice(from, view.indexOf('}), [', from))
    // `key: value` and the shorthand `key,` alike.
    const saved = [...literal.matchAll(/^ {4}(\w+)[:,]/gm)].map(m => m[1])
    expect(saved.length).toBeGreaterThan(40)   // the literal was found
    const known = new Set([...Object.keys(SETTINGS), ...Object.keys(REQUEST), ...Object.keys(CROSS_TAB), ...BY_THE_EMBED, ...RELATIONSHIPS])
    expect([...new Set(saved)].sort()).toEqual([...known].sort())
  })

  it.each(Object.entries(SETTINGS))('%s changes how the chart is drawn', (key, value) => {
    expect(savedDescriptivesChart({ ...BASE, [key]: value })).not.toEqual(savedDescriptivesChart(BASE))
  })

  it.each(Object.entries(REQUEST))('%s changes what is asked of the server', (key, value) => {
    const ask = (c: Record<string, unknown>) => buildRequest(extractComputeParams(c))
    // The saver writes `selected_*`; `column_ids` / `domain_ids` win where a material holds both.
    const base = key.startsWith('selected_') ? { metric_type: 'mean' } : BASE
    expect(ask({ ...base, [key]: value })).not.toEqual(ask(base))
  })

  it.each(Object.entries(CROSS_TAB))('%s changes the cross-tab', (key, value) => {
    const base = { ...BASE, column_ids: [3] }
    expect(extractCrossTabParams({ ...base, [key]: value })).not.toEqual(extractCrossTabParams(base))
  })

  it('a group split by item asks for its items (#1439), and any other chart asks as before', () => {
    expect(buildRequest(extractComputeParams({ ...BASE, decompose: true })).decompose).toBe(true)
    expect(buildRequest(extractComputeParams(BASE))).not.toHaveProperty('decompose')
    // The server refuses to split a Group Aggregate; only an edited or imported file holds the pair.
    expect(buildRequest(extractComputeParams({ ...BASE, decompose: true, metric_type: 'domain_aggregate' }))).not.toHaveProperty('decompose')
  })
})

// ── 2. The same props, for every chart type ──────────────────────────────────

const SCALE = ['Low', 'Neutral', 'High']
const NAMES: Record<number, string> = { 3: 'c', 4: 'a', 5: 'b' }
const GROUPS = ['A', 'B', 'C']
/** Three variables of different sizes; grouped ones have three groups plus the missing-group bucket the wire sends first. */
const metric = (id: number, type: 'frequency_distribution' | 'mean' | 'proportion', grouped: boolean) => {
  const data = (k: number) => type === 'frequency_distribution'
    ? { scale_order: SCALE, counts: { Low: k, Neutral: 1, High: id }, percentages: { Low: 10 * k, Neutral: 10, High: 10 * id }, ci_method: 'wilson' }
    : { [type === 'mean' ? 'mean' : 'percentage']: (id * 7) % 5 + k, ci_lower: k, ci_upper: 9, ci_method: 't' }
  return {
    id, name: `M${id}`, input_source_label: `Data: ${NAMES[id]}`, metric_type: type, input_source_id: id,
    input_source_type: 'dataset_column', grouping_column_id: grouped ? 2 : null, config: {},
    results: grouped
      ? [{ group_value: null, valid_n: 1, result_data: data(9) }, ...GROUPS.map((g, i) => ({ group_value: g, valid_n: 5 * id + i, result_data: data(3 - i) }))]
      : [{ group_value: null, valid_n: 10 * id, result_data: data(2) }],
  } as unknown as MetricDefinitionResponse
}
const COLUMNS = [3, 4, 5].map(id => ({ id, column_name: NAMES[id], column_text: NAMES[id], column_type: 'nominal', domain_ids: [] }))
const DOMAINS = [{ id: 40, color: '#b45309', members: [{ member_type: 'column', member_id: 4 }] }]
const FORMATTING = { ...DEFAULT_FORMATTING, customColors: { Neutral: '#111111' }, colorPalette: 'default' }

type Case = { type: Exclude<ChartType, 'cross_tab'>; metricType: 'frequency_distribution' | 'mean' | 'proportion'; grouped: boolean; one?: boolean }
const F = 'frequency_distribution' as const
const CASES = {
  horizontal_bar: [{ metricType: F, grouped: true }, { metricType: F, grouped: false }, { metricType: 'mean', grouped: true }, { metricType: 'mean', grouped: false }],
  vertical_bar: [{ metricType: F, grouped: true, one: true }, { metricType: F, grouped: false, one: true }, { metricType: 'mean', grouped: true }, { metricType: 'mean', grouped: false }],
  stacked_bar: [{ metricType: F, grouped: true }, { metricType: F, grouped: false }],
  heatmap: [{ metricType: F, grouped: true }, { metricType: F, grouped: false }],
  dumbbell: [{ metricType: 'mean', grouped: true }],
  table: [{ metricType: 'proportion', grouped: true }, { metricType: 'proportion', grouped: false }],
  line: [{ metricType: 'mean', grouped: true }, { metricType: 'mean', grouped: false }],
  frequency_table: [{ metricType: F, grouped: true }, { metricType: F, grouped: false }],
  histogram: [{ metricType: F, grouped: false, one: true }],
} satisfies Record<Exclude<ChartType, 'cross_tab'>, Omit<Case, 'type'>[]>

const metricsOf = (c: Case) => (c.one ? [3] : [3, 4, 5]).map(id => metric(id, c.metricType, c.grouped))

const configOf = (c: Case, sort: SortOrder) => ({
  column_ids: metricsOf(c).map(m => m.input_source_id), domain_ids: [], metric_type: c.metricType, chart_type: c.type,
  grouping_column_id: c.grouped ? 2 : undefined, ...SETTINGS, sort, custom_order: [5, 3], hiddenResponseOptions: ['Low'],
  proportion_config: { mode: 'values', threshold_values: ['Neutral', 'High'] }, formatting: FORMATTING,
})

/** The variables' order by hand: `[5, 3]` then the one it never named; by value, a mean is largest for 4, a frequency for 5. */
const ordered = (c: Case, sort: 'custom' | 'data_desc') => (c.one ? [3]
  : sort === 'custom' ? [5, 3, 4] : c.metricType === F ? [5, 4, 3] : [4, 3, 5]).map(id => metric(id, c.metricType, c.grouped))

/** The page after `loadMaterial` read that config, written out. */
function pageProps(c: Case, sort: 'custom' | 'data_desc'): AnalysisProps {
  const metrics = metricsOf(c)
  const responseLabels = responseLabelsOf(metrics, [])
  return {
    hasAnySelection: true, isComputing: false, qcError: null, hasResults: true, chartType: c.type,
    onComputeAll: () => {}, isComputeAllPending: false,
    orderedMetrics: ordered(c, sort), selectedMetrics: metrics,
    colorMap: buildColumnDomainColorMap(DOMAINS as never),
    activeLabelMap: new Map(metrics.map(m => [m.id, NAMES[m.id]])),
    chartTitle: '', chartSubtitle: '', chartFootnote: '',
    display: 'count', scaling: 'absolute', showChartN: true, showGroupN: true, showVariableN: 'all', showCI: true,
    metricType: c.metricType, sortOrder: sort, axisTransform: 'log', formatting: FORMATTING,
    hiddenResponseOptions: ['Low'], scaleOrder: 'reversed', hiddenGroupValues: ['B'], groupOrganization: 'group-first', responseLabels,
    divergingMode: true, divergingCenter: 'Neutral', divergingCenterAuto: detectDivergingCenter(responseLabels), hasMixedScales: false,
    hasMixedTypes: false, showErrorBand: true, lineStyle: 'markers', lineOverlay: true,
    proportionMode: 'values', proportionOperator: '>=', proportionThreshold: 4, proportionValues: ['Neutral', 'High'],
    crossTabColumnId: null, crossTabDisplay: 'count', crossTabData: undefined,
  }
}

/** The chart last drawn. Whether bars grow in is the one difference meant to be there. */
const drawn = () => {
  const last = seen[seen.length - 1]
  if (!last) throw new Error('no chart drawn')
  const { isAnimationActive: _grows, ...props } = last.props
  return { name: last.name, props }
}
const mountEmbed = (metrics: MetricDefinitionResponse[], content: Record<string, unknown>) => {
  vi.mocked(metricsApi.quickCompute).mockResolvedValue({ metrics } as never)
  render(
    <TooltipProvider><QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <InlineChartRenderer projectId={1} materialId={7} content={content} onFigure={() => {}} />
    </QueryClientProvider></TooltipProvider>,
  )
}

beforeEach(() => {
  seen.length = 0
  vi.mocked(metricsApi.quickCompute).mockReset()
  vi.mocked(metricsApi.analysisColumns).mockReset().mockResolvedValue({ datasets: [{ columns: COLUMNS }] } as never)
  vi.mocked(domainsApi.list).mockReset().mockResolvedValue({ domains: DOMAINS } as never)
})
afterEach(cleanup)

const rows = (Object.entries(CASES) as [Case['type'], Omit<Case, 'type'>[]][])
  .flatMap(([type, cs]) => cs.map(c => ({ type, ...c })))
  .flatMap(c => (['custom', 'data_desc'] as const).map(sort => ({ c, sort, name: `${c.type} · ${c.metricType}${c.grouped ? ' · grouped' : ''} · ${sort}` })))

describe('a Canvas draws a saved chart as the page does, every setting away from its default', () => {
  it.each(rows)('$name', async ({ c, sort }) => {
    render(<AnalysisChartRenderer {...pageProps(c, sort)} />)
    const page = drawn()
    cleanup(); seen.length = 0
    mountEmbed(metricsOf(c), configOf(c, sort))
    await waitFor(() => expect(drawn()).toEqual(page))
  })

  it.each(rows.filter(r => r.sort === 'custom'))('control — $name: those settings do change the chart', async ({ c, sort }) => {
    render(<AnalysisChartRenderer {...pageProps(c, sort)} />)
    const page = drawn()
    cleanup(); seen.length = 0
    mountEmbed(metricsOf(c), { column_ids: [3], metric_type: c.metricType, chart_type: c.type, grouping_column_id: c.grouped ? 2 : undefined })
    await waitFor(() => expect(seen.length).toBeGreaterThan(0))
    expect(drawn()).not.toEqual(page)
  })
})

/**
 * The comparison above cannot see a setting BOTH views lose, because one component draws both: so, which chart
 * types each option moves, stated outright. Keyed by the options' own type: a new one does not compile until
 * it says where it acts.
 */
describe('each option moves the charts it is offered for, and no other', () => {
  const DEFAULTS: DescriptivesChartOptions = savedDescriptivesChart({ metric_type: 'mean' }).options
  const EVERY: string[] = Object.keys(CASES)
  const MOVES: Record<keyof DescriptivesChartOptions, [Partial<DescriptivesChartOptions>, string[]]> = {
    display: [{ display: 'count' }, ['horizontal_bar', 'vertical_bar', 'stacked_bar', 'heatmap', 'histogram']],
    scaling: [{ scaling: 'absolute' }, ['heatmap']],
    // Here, the groups' order; the variables come ordered (`orderMetrics`).
    sortOrder: [{ sortOrder: 'desc' }, EVERY.filter(t => t !== 'histogram')],
    categoryOrder: [{ categoryOrder: 'reversed' }, ['horizontal_bar', 'vertical_bar', 'stacked_bar', 'heatmap', 'frequency_table']],
    hiddenResponseOptions: [{ hiddenResponseOptions: ['Low'] }, ['horizontal_bar', 'vertical_bar', 'stacked_bar', 'heatmap', 'frequency_table']],
    hiddenGroupValues: [{ hiddenGroupValues: ['B'] }, EVERY.filter(t => t !== 'histogram')],
    groupOrganization: [{ groupOrganization: 'group-first' }, ['stacked_bar', 'heatmap']],
    showVariableN: [{ showVariableN: 'all' }, ['horizontal_bar', 'vertical_bar', 'stacked_bar', 'heatmap', 'dumbbell', 'line', 'histogram']],
    showGroupN: [{ showGroupN: true }, ['dumbbell', 'line']],
    showCI: [{ showCI: true }, ['horizontal_bar', 'vertical_bar', 'dumbbell', 'table', 'line']],
    axisTransform: [{ axisTransform: 'log' }, ['horizontal_bar', 'vertical_bar', 'dumbbell', 'line']],
    showErrorBand: [{ showErrorBand: true }, ['line']],
    lineStyle: [{ lineStyle: 'markers' }, ['line']],
    lineOverlay: [{ lineOverlay: true }, ['horizontal_bar']],
    divergingMode: [{ divergingMode: true }, ['stacked_bar']],
    divergingCenter: [{ divergingMode: true, divergingCenter: 'High' }, ['stacked_bar']],
    proportionLabel: [{ proportionLabel: 'Agree' }, ['table']],
  }

  const propsWith = (c: Case, options: DescriptivesChartOptions) => {
    seen.length = 0
    const metrics = metricsOf(c), responseLabels = responseLabelsOf(metrics, [])
    render(
      <DescriptivesChart
        chartType={c.type} metrics={metrics} metricType={c.metricType} formatting={DEFAULT_FORMATTING} options={options}
        labelMap={undefined} colorMap={undefined} responseLabels={responseLabels}
        divergingCenterAuto={detectDivergingCenter(responseLabels)} animate={false}
      />,
    )
    const p = JSON.stringify(drawn())
    cleanup()
    return p
  }

  it.each(Object.entries(MOVES))('%s', (key, [change, expected]) => {
    // A saved centre acts only on a diverging bar, so it is measured against one.
    const before = key === 'divergingCenter' ? { ...DEFAULTS, divergingMode: true } : DEFAULTS
    const moved = (Object.entries(CASES) as [Case['type'], Omit<Case, 'type'>[]][])
      .filter(([type, cs]) => cs.some(c => propsWith({ type, ...c }, before) !== propsWith({ type, ...c }, { ...before, ...change })))
      .map(([type]) => type)
    expect(moved.sort()).toEqual([...expected].sort())
  })
})

// ── What an embed says around the chart ──────────────────────────────────────

describe('*Chart N* on a Canvas (#2033)', () => {
  const c: Case = { type: 'horizontal_bar', metricType: 'mean', grouped: false }
  it('prints the N and its asterisk’s note where the choice was saved', async () => {
    mountEmbed(metricsOf(c), configOf(c, 'none'))
    expect(await screen.findByText('N = 50 *')).toBeInTheDocument()
    expect(screen.getByText('* Not all records have values for every variable. Per-variable sample sizes shown where they differ.')).toBeInTheDocument()
  })
  it('says nothing where it was not', async () => {
    mountEmbed(metricsOf(c), { ...configOf(c, 'none'), showChartN: undefined })
    await waitFor(() => expect(seen.length).toBeGreaterThan(0))
    expect(screen.queryByText(/^N = /)).toBeNull()
    expect(screen.queryByText(/Not all records/)).toBeNull()
  })
  it('nor above a table, which prints an n on every row', async () => {
    const t: Case = { type: 'table', metricType: 'proportion', grouped: false }
    mountEmbed(metricsOf(t), configOf(t, 'none'))
    await waitFor(() => expect(seen.length).toBeGreaterThan(0))
    expect(screen.queryByText(/^N = /)).toBeNull()
  })
  it('nor above a chart type this version cannot draw', async () => {
    mountEmbed(metricsOf(c), { ...configOf(c, 'none'), chart_type: 'pie' })
    expect(await screen.findByText(/can.t be drawn on the canvas yet/)).toBeInTheDocument()
    expect(screen.queryByText(/^N = |Not all records/)).toBeNull()
    expect(seen).toHaveLength(0)
  })
  it('a chart saved as `bar`, the horizontal bar’s old name, is drawn as the page reopens it', async () => {
    mountEmbed(metricsOf(c), { ...configOf(c, 'none'), chart_type: 'bar' })
    await waitFor(() => expect(drawn().name).toBe('HorizontalBarChart'))
  })
})

describe('the reads a chart needs beside its numbers', () => {
  const c: Case = { type: 'horizontal_bar', metricType: 'mean', grouped: false }
  const labels = () => (drawn().props.data as { label: string }[]).map(b => b.label)
  it('waits for the variables’ short names rather than drawing the long ones first', async () => {
    let answer: (v: unknown) => void = () => {}
    vi.mocked(metricsApi.analysisColumns).mockReturnValue(new Promise(r => { answer = r }) as never)
    mountEmbed(metricsOf(c), configOf(c, 'none'))
    await waitFor(() => expect(metricsApi.quickCompute).toHaveBeenCalled())
    await new Promise(r => setTimeout(r, 30))
    expect(seen).toHaveLength(0)
    answer({ datasets: [{ columns: COLUMNS }] })
    await waitFor(() => expect(labels()).toEqual(['c', 'a', 'b']))
  })
  it('draws the full names when they cannot be read', async () => {
    vi.mocked(metricsApi.analysisColumns).mockRejectedValue(new Error('down'))
    mountEmbed(metricsOf(c), configOf(c, 'none'))
    await waitFor(() => expect(labels()).toEqual(['Data: c', 'Data: a', 'Data: b']))
  })
  it('waits for the group colours, so an export cannot photograph the palette’s first', async () => {
    let answer: (v: unknown) => void = () => {}
    vi.mocked(domainsApi.list).mockReturnValue(new Promise(r => { answer = r }) as never)
    mountEmbed(metricsOf(c), configOf(c, 'none'))
    await waitFor(() => expect(domainsApi.list).toHaveBeenCalled())
    await new Promise(r => setTimeout(r, 30))
    expect(seen).toHaveLength(0)
    expect(screen.getByText('Loading chart...')).toBeInTheDocument()
    answer({ domains: DOMAINS })
    await waitFor(() => expect((drawn().props.data as { color?: string }[]).map(b => b.color)).toEqual([undefined, '#b45309', undefined]))
  })
  it('draws without the group colours when those cannot be read', async () => {
    vi.mocked(domainsApi.list).mockRejectedValue(new Error('down'))
    mountEmbed(metricsOf(c), configOf(c, 'none'))
    await waitFor(() => expect(labels()).toEqual(['c', 'a', 'b']))
  })
  it('asks for neither where the chart uses neither', async () => {
    const f: Case = { type: 'heatmap', metricType: F, grouped: false }
    mountEmbed(metricsOf(f), { ...configOf(f, 'none'), label_mode: undefined })
    await waitFor(() => expect(seen.length).toBeGreaterThan(0))
    expect(metricsApi.analysisColumns).not.toHaveBeenCalled()
    expect(domainsApi.list).not.toHaveBeenCalled()
  })
})

// ── The exported table ───────────────────────────────────────────────────────

describe('the exported table follows the picture (#1442, #1489)', () => {
  const LENS = { blind: false, self: null, machineCoderIds: new Set<number>() as ReadonlySet<number>, selfName: null }
  const table = async (c: Case, content: Record<string, unknown>) => {
    vi.mocked(metricsApi.quickCompute).mockResolvedValue({ metrics: metricsOf(c) } as never)
    const themes = [{ id: 1, content: { type: 'doc', content: [{ type: 'chart-embed', attrs: { materialId: 1, config: JSON.stringify(content) } }] } }] as unknown as CanvasTheme[]
    return (await fetchChartTables(themes, 3, LENS)).get(1)?.table ?? null
  }

  it.each([
    ['custom', ['b', 'c', 'a']], ['data_desc', ['a', 'c', 'b']], ['asc', ['a', 'b', 'c']], ['none', ['c', 'a', 'b']],
  ] as const)('the variables in the saved order, by their short names: %s', async (sort, names) => {
    const c: Case = { type: 'horizontal_bar', metricType: 'mean', grouped: false }
    expect((await table(c, configOf(c, sort)))?.rows.map(r => r[0])).toEqual(names)
  })
  it('a dumbbell’s and a line’s rows, and the groups in their columns', async () => {
    for (const type of ['dumbbell', 'line'] as const) {
      const t = await table({ type, metricType: 'mean', grouped: true }, configOf({ type, metricType: 'mean', grouped: true }, 'desc'))
      expect(t?.headers.slice(0, 3)).toEqual(['Metric', 'C', 'A'])
      expect(t?.rows.map(r => r[0])).toEqual(['c', 'b', 'a'])
    }
  })
  it('a heatmap by group first, without the hidden answer and with the order reversed', async () => {
    const c: Case = { type: 'heatmap', metricType: F, grouped: true }
    const t = await table(c, configOf(c, 'custom'))
    expect(t?.headers).toEqual(['Variable', 'High', 'Neutral', 'N'])
    expect(t?.rows.map(r => r[0])).toEqual(['A: b', 'A: c', 'A: a', 'C: b', 'C: c', 'C: a'])
  })
  it('keeps the groups inside each variable where the chart draws them so, whatever layout was last chosen', async () => {
    const c: Case = { type: 'horizontal_bar', metricType: F, grouped: true }
    expect((await table(c, configOf(c, 'custom')))?.rows.map(r => r[0])).toEqual(['b (A)', 'b (C)', 'c (A)', 'c (C)', 'a (A)', 'a (C)'])
  })
  it('counts where the picture shows counts, and shares everywhere else', async () => {
    const cells = async (c: Case, over: Record<string, unknown>) => (await table(c, { ...configOf(c, 'none'), diverging: undefined, ...over }))?.rows[0].slice(1)
    const heatmap: Case = { type: 'heatmap', metricType: F, grouped: false }
    expect(await cells(heatmap, { display: 'count' })).toEqual(['3', '1', '30'])
    expect(await cells(heatmap, { display: 'percentage' })).toEqual(['30%', '10%', '30'])
    const stacked: Case = { type: 'stacked_bar', metricType: F, grouped: false }
    expect(await cells(stacked, { display: 'count' })).toEqual(['3', '1', '30'])
    expect(await cells(stacked, { display: 'count', diverging: true })).toEqual(['30%', '10%', '30'])
    expect(await cells({ type: 'frequency_table', metricType: F, grouped: false }, { display: 'count' })).toEqual(['30%', '10%', '30'])
  })
  it('asks for the variables once, however many charts need them', async () => {
    const c: Case = { type: 'horizontal_bar', metricType: 'mean', grouped: false }
    vi.mocked(metricsApi.quickCompute).mockResolvedValue({ metrics: metricsOf(c) } as never)
    const embeds = [1, 2, 3].map(materialId => ({ type: 'chart-embed', attrs: { materialId, config: JSON.stringify(configOf(c, 'none')) } }))
    const out = await fetchChartTables([{ id: 1, content: { type: 'doc', content: embeds } }] as unknown as CanvasTheme[], 3, LENS)
    expect([1, 2, 3].map(id => out.get(id)?.table?.rows[0][0])).toEqual(['c', 'c', 'c'])
    expect(metricsApi.analysisColumns).toHaveBeenCalledTimes(1)
  })
  it('one variable’s answers, the same two choices', async () => {
    const c: Case = { type: 'vertical_bar', metricType: F, grouped: false, one: true }
    expect((await table(c, configOf(c, 'none')))?.rows.map(r => r[0])).toEqual(['High', 'Neutral'])
  })
  it('asks the server to split a group by item', async () => {
    const c: Case = { type: 'horizontal_bar', metricType: 'mean', grouped: false }
    await table(c, { ...configOf(c, 'none'), decompose: true })
    expect(vi.mocked(metricsApi.quickCompute).mock.calls[0][1]).toMatchObject({ decompose: true })
  })
  it('control — a chart saved with none of these is exported as before', async () => {
    const c: Case = { type: 'horizontal_bar', metricType: 'mean', grouped: false }
    const t = await table(c, { column_ids: [3, 4, 5], metric_type: 'mean', chart_type: 'horizontal_bar' })
    expect(t?.rows.map(r => r[0])).toEqual(['Data: c', 'Data: a', 'Data: b'])
    expect(metricsApi.analysisColumns).not.toHaveBeenCalled()
  })
})

// ── 4. One component draws them ──────────────────────────────────────────────

describe('neither view draws a descriptives chart itself', () => {
  const chartImports = (p: string) =>
    [...src(p).matchAll(/from '(?:@\/components|\.\.)\/charts\/(\w+)'/g)].map(m => m[1]).sort()
  it('the page mounts its frame, its group lines, the cross-tab and DescriptivesChart', () => {
    expect(chartImports('components/analysis/AnalysisChartRenderer.tsx'))
      .toEqual(['AnalysisCrossTabTable', 'ChartExportWrapper', 'ChartGroupLines'])
    expect(src('components/analysis/AnalysisChartRenderer.tsx')).toMatch(/<DescriptivesChart\b/)
  })
  it('the Canvas mounts its group lines, the cross-tab and DescriptivesChart', () => {
    expect(chartImports('components/canvas/InlineChartRenderer.tsx')).toEqual(['AnalysisCrossTabTable', 'ChartGroupLines'])
    expect(src('components/canvas/InlineChartRenderer.tsx')).toMatch(/<DescriptivesChart\b/)
  })
  it('self-check: the scan sees chart imports where there are many', () => {
    expect(chartImports('components/analysis/DescriptivesChart.tsx').length).toBeGreaterThanOrEqual(10)
  })
})
