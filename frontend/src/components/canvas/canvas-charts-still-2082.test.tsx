/**
 * #2082 — a chart on a Canvas is drawn at its full size at once: no bar, line or interval grows in.
 *
 * Opening the *Export canvas* menu draws every chart on the Canvas again (a modal re-creates the editor's
 * node views), and the capture waits for a spinner, never for a mark still growing: a quick export printed
 * bars at 64–96% of their length beside the right numbers, in HTML, PDF and Word.
 *
 * Two guards:
 *   1. every kind of saved chart that recharts draws, mounted as an embed, tells each series and each
 *      interval not to animate — with the page's own chart as the control, which still may;
 *   2. in the source, every recharts series says whether it grows, and a chart that can grow is never
 *      mounted on a Canvas without an answer — so a new chart decides instead of inheriting the default.
 *
 * ⚠️ jsdom draws no frames: this reads what recharts is TOLD. The drawn lengths were measured in a browser
 * (the internal design notes, steps 6 and 7, git-ignored).
 */
import { readFileSync } from 'node:fs'
import { basename } from 'node:path'
import * as ts from 'typescript'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { TooltipProvider } from '@/components/ui/tooltip'
import { SOURCE_SCAN_TIMEOUT_MS, sourceFiles, srcRel } from '@/test-support/source-tree'
import { stubChartGlobals } from '@/test-support/recharts-render'

/** What each drawn series or interval was told, in drawing order. */
const { told } = vi.hoisted(() => ({ told: [] as { mark: string; grows: unknown }[] }))

vi.mock('recharts', async (orig) => {
  const { createElement } = await import('react')
  const { withSizedResponsiveContainer } = await import('@/test-support/recharts-render')
  const real = await orig<Record<string, unknown>>()
  const recorded = (mark: string) => (props: Record<string, unknown>) => {
    told.push({ mark, grows: props.isAnimationActive })
    return createElement(real[mark] as React.ComponentType<Record<string, unknown>>, props)
  }
  const marks = Object.fromEntries(['Bar', 'Line', 'Area', 'Scatter', 'ErrorBar'].map(m => [m, recorded(m)]))
  return withSizedResponsiveContainer({ ...real, ...marks })
})
vi.mock('@/hooks/useAnalysisScope', () => ({ useAnalysisScope: () => ({ coderIds: null, coderScope: undefined, scopeKey: 'every-coder', scopeReady: true }) }))
vi.mock('@/hooks/useCoders', () => ({
  useMachineCoderIds: () => new Set<number>(),
  useCoders: () => ({ coders: [], coderMap: new Map(), multiCoder: false, status: 'ready' }),
}))
vi.mock('@/hooks/useBlindMode', () => ({
  useBlindMode: () => ({ blind: false, withholding: false, settled: true, blindLens: new Set<number>(), toggleReveal: vi.fn() }),
}))
vi.mock('@/lib/auth-context', () => ({ useAuth: () => ({ user: { id: 2, username: 'alice' } }) }))
vi.mock('@/lib/theme-context', async () => {
  const { CHART_COLORS } = await import('@/lib/chart-data')
  return {
    useTheme: () => ({ isDark: false, mode: 'light', toggleTheme: vi.fn(), setTheme: vi.fn() }),
    useChartColors: () => CHART_COLORS,
  }
})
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

import { codeAnalysisApi, comparisonsApi, domainsApi, metricsApi, type MetricDefinitionResponse } from '@/lib/api'
import { DEFAULT_FORMATTING, detectDivergingCenter } from '@/lib/chart-data'
import DescriptivesChart from '@/components/analysis/DescriptivesChart'
import InlineChartRenderer from './InlineChartRenderer'
import { savedDescriptivesChart } from './inline-chart-params'

type MetricKind = 'frequency_distribution' | 'mean'
const metric = (id: number, type: MetricKind, grouped: boolean) => {
  const data = (k: number) => type === 'mean'
    ? { mean: 2 + k, ci_lower: 1 + k, ci_upper: 3 + k, ci_method: 't_interval' }
    : { scale_order: ['1', '2', '3'], counts: { 1: k, 2: 3, 3: 4 }, percentages: { 1: 10 * k, 2: 30, 3: 40 }, ci_method: 'wilson_per_category' }
  return {
    id, name: `M${id}`, input_source_label: `Data: v${id}`, metric_type: type, input_source_id: id,
    input_source_type: 'dataset_column', grouping_column_id: grouped ? 2 : null, config: {},
    results: (grouped ? ['A', 'B'] : [null]).map((g, i) => ({ group_value: g, valid_n: 10 + i, result_data: data(i + 1) })),
  } as unknown as MetricDefinitionResponse
}

const quant = (chart_type: string, metric_type: MetricKind, grouped: boolean, over: Record<string, unknown> = {}) => ({
  column_ids: [3], domain_ids: [], chart_type, metric_type, grouping_column_id: grouped ? 2 : undefined, showCI: true, ...over,
})
const comparisonConfig = {
  column_ids: [6], domain_ids: [], compare_by: 2, rc_view: 'comparisons', test_type: 'auto', nonparametric: false,
  rc_chart_type: 'comparison_grouped_bar',
}
const qual = (over: Record<string, unknown>) => ({
  tab: 'descriptives', source: 'all', code_mode: 'codes', code_ids: [65], conversation_ids: [], text_column_ids: [], document_ids: [],
  observation_ids: [1], exclude_facilitator: true, participant_ids: [], coder_ids: [], layer_scope: 'human', value_mode: 'count',
  denominator_mode: 'total', sort_order: 'import', orientation: 'sr', group_by: null, ...over,
})

/** Every saved chart recharts draws, and the marks it must be SEEN to draw (or the test read nothing). */
const EMBEDS: [string, Record<string, unknown>, string[]][] = [
  ['horizontal bar · mean', quant('horizontal_bar', 'mean', false), ['Bar', 'ErrorBar']],
  ['horizontal bar · mean · grouped', quant('horizontal_bar', 'mean', true), ['Bar', 'ErrorBar']],
  ['horizontal bar · mean · line overlay', quant('horizontal_bar', 'mean', false, { line_overlay: true }), ['Bar', 'Line']],
  ['horizontal bar · frequency', quant('horizontal_bar', 'frequency_distribution', false), ['Bar']],
  ['horizontal bar · frequency · grouped', quant('horizontal_bar', 'frequency_distribution', true), ['Bar']],
  ['vertical bar · mean', quant('vertical_bar', 'mean', false), ['Bar', 'ErrorBar']],
  ['vertical bar · mean · grouped', quant('vertical_bar', 'mean', true), ['Bar', 'ErrorBar']],
  ['vertical bar · frequency', quant('vertical_bar', 'frequency_distribution', false), ['Bar']],
  ['vertical bar · frequency · grouped', quant('vertical_bar', 'frequency_distribution', true), ['Bar']],
  ['histogram', quant('histogram', 'frequency_distribution', false), ['Bar']],
  ['stacked bar', quant('stacked_bar', 'frequency_distribution', false), ['Bar']],
  ['stacked bar · diverging', quant('stacked_bar', 'frequency_distribution', false, { diverging: true, diverging_center: '2' }), ['Bar']],
  ['line', quant('line', 'mean', false), ['Line', 'ErrorBar']],
  ['line · grouped', quant('line', 'mean', true), ['Line', 'ErrorBar']],
  ['line · error band', quant('line', 'mean', false, { show_error_band: true }), ['Line', 'Area']],
  ['line · grouped · error band', quant('line', 'mean', true, { show_error_band: true }), ['Line', 'Area']],
  ['group comparison bars', comparisonConfig, ['Bar', 'ErrorBar']],
  ['qualitative bar', qual({ chart_type: 'bar' }), ['Bar']],
  ['qualitative bar · by group', qual({ chart_type: 'bar', group_by: 'Role' }), ['Bar']],
  ['qualitative stacked bar', qual({ chart_type: 'stacked_bar' }), ['Bar']],
  ['saturation curve', qual({ chart_type: 'saturation' }), ['Line']],
  ['comparison of codes, bars', qual({ tab: 'relationships', rel_view: 'comparisons', comparison_chart_mode: 'bar', group_by: 'Role' }), ['Bar']],
]

const GROUPS = ['Staff', 'Volunteer']
beforeEach(() => {
  told.length = 0
  stubChartGlobals()
  vi.mocked(metricsApi.quickCompute).mockImplementation(async (_pid, body) => {
    const b = body as unknown as { metric_type: MetricKind; grouping_column_id?: number | null }
    return { metrics: [metric(3, b.metric_type, b.grouping_column_id != null)] } as never
  })
  vi.mocked(metricsApi.analysisColumns).mockResolvedValue({ datasets: [] } as never)
  vi.mocked(domainsApi.list).mockResolvedValue({ domains: [] } as never)
  vi.mocked(comparisonsApi.groupComparison).mockResolvedValue({
    groups: GROUPS, group_column_label: 'role', correction: 'holm', family_size: 1, unavailable_reason: null, stale_domain_ids: [],
    rows: [{
      label: 'Post', full_label: 'Post', source_id: 6, source_type: 'column', test: null, test_omitted_reason: null, untested_groups: [],
      group_stats: GROUPS.map((group, i) => ({ group, n: 30, mean: 60 + i, sd: 8, median: 60, ci_lower: 55, ci_upper: 65 })),
    }],
  } as never)
  vi.mocked(codeAnalysisApi.saturation).mockResolvedValue({
    points: [1, 2].map(i => ({ source_index: i, source_label: `S${i}`, source_type: 'observation', cumulative_unique_codes: i, new_codes_this_source: 1, new_code_names: [`C${i}`] })),
    total_unique_codes: 2, total_sources: 2, category_level: false,
  } as never)
  vi.mocked(codeAnalysisApi.sourceFrequencies).mockImplementation(async (_pid, params) => {
    const by = (params as unknown as { group_by_subtype?: string | null }).group_by_subtype
    const one = { '65': { count: 4, word_count: 0 } }
    return {
      codes: [{ id: 65, name: 'Trust', color: '#3b82f6', category_id: null, category_name: null, is_universal: false, numeric_id: 1, participant_count: 2, record_count: 0 }],
      sources: [{
        source_type: 'observation', source_id: 1, source_label: 'Clip', dataset_id: null, dataset_name: null, total_segments: 10,
        total_word_count: 0, coded_segments: 6, import_order: 0, code_counts: one,
        groups: by ? Object.fromEntries(GROUPS.map(g => [g, { code_counts: one, total_segments: 5, coded_segments: 3, total_word_count: 0 }])) : null,
      }],
      totals: {
        total_segments: 10, total_word_count: 0, coded_segments: 6, total_sources: 1, total_conversations: 0, total_documents: 0,
        total_observations: 1, total_text_columns: 0, coded_transcript_segments: 0, coded_texts: 0, total_participants: 2, total_records: 0, unlinked_speaker_count: 0,
      },
      group_by: by ?? null,
    } as never
  })
  vi.mocked(codeAnalysisApi.demographicComparison).mockResolvedValue({
    groups: GROUPS,
    group_totals: Object.fromEntries(GROUPS.map(g => [g, { n: 10, participants: 10, total_segments: 10, total_word_count: 0, without_coding: 0 }])),
    codes: [{
      code_id: 65, code_name: 'Trust', category_name: null, delta_proportion: 0.2, test: null,
      by_group: { Staff: { count: 4, proportion: 0.4 }, Volunteer: { count: 2, proportion: 0.2 } },
    }],
  } as never)
})
afterEach(() => { cleanup(); vi.unstubAllGlobals() })

const mountEmbed = (content: Record<string, unknown>) => render(
  <TooltipProvider><QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <InlineChartRenderer projectId={1} materialId={7} content={content} onFigure={() => {}} />
  </QueryClientProvider></TooltipProvider>,
)

describe('a saved chart on a Canvas grows nothing in', () => {
  it.each(EMBEDS)('%s', async (_name, content, marks) => {
    mountEmbed(content)
    await waitFor(() => expect([...new Set(told.map(t => t.mark))]).toEqual(expect.arrayContaining(marks)))
    expect(told.filter(t => t.grows !== false)).toEqual([])
  })

  it('control: the page’s own chart may still grow, so the recorder can see the difference', () => {
    const metrics = [metric(3, 'mean', true)]
    const { options } = savedDescriptivesChart(quant('horizontal_bar', 'mean', true))
    render(
      <DescriptivesChart
        chartType="horizontal_bar" metrics={metrics} metricType="mean" formatting={DEFAULT_FORMATTING} options={options}
        labelMap={undefined} colorMap={undefined} responseLabels={[]} divergingCenterAuto={detectDivergingCenter([])} animate
      />,
    )
    expect(told.find(t => t.mark === 'Bar')?.grows).toBe('auto')
    expect(told.find(t => t.mark === 'ErrorBar')?.grows).toBe(true)
  })
})

// ── 2. The source ────────────────────────────────────────────────────────────

const MARKS = new Set(['Bar', 'Line', 'Area', 'Scatter', 'Pie', 'Radar', 'RadialBar', 'Funnel', 'ErrorBar'])
/** Never drawn on a Canvas, so nothing photographs it while it grows. */
const PAGE_ONLY: Record<string, string> = {
  'components/data-quality/MissingBarChart.tsx': 'the Data Quality tab’s missing-values bars, which no material saves',
}

interface Tag { file: string; tag: string; line: number; answer: string | null }

/** Every JSX tag `wanted` accepts, with what it passes as `isAnimationActive` (`null` = nothing). */
function tagsOf(file: string, source: string, wanted: (tag: string, fromRecharts: boolean) => boolean): Tag[] {
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
  const recharts = new Set<string>()
  for (const s of sf.statements) {
    if (!ts.isImportDeclaration(s) || (s.moduleSpecifier as ts.StringLiteral).text !== 'recharts') continue
    const named = s.importClause?.namedBindings
    if (named && ts.isNamedImports(named)) for (const e of named.elements) recharts.add(e.name.text)
  }
  const out: Tag[] = []
  const visit = (n: ts.Node): void => {
    if ((ts.isJsxOpeningElement(n) || ts.isJsxSelfClosingElement(n)) && ts.isIdentifier(n.tagName) && wanted(n.tagName.text, recharts.has(n.tagName.text))) {
      const attr = n.attributes.properties.find(p => ts.isJsxAttribute(p) && p.name.getText(sf) === 'isAnimationActive') as ts.JsxAttribute | undefined
      const value = attr?.initializer
      out.push({
        file, tag: n.tagName.text, line: sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1,
        answer: !attr ? null : value && ts.isJsxExpression(value) ? value.expression?.getText(sf) ?? '' : 'true',
      })
    }
    ts.forEachChild(n, visit)
  }
  visit(sf)
  return out
}

describe('whether a chart grows is always answered', () => {
  const files = sourceFiles({ ext: 'tsx', floor: 300, sentinels: ['components/charts/GroupedScalarBarChart.tsx', 'components/canvas/QualChartRouter.tsx'] })
    .map(abs => ({ rel: srcRel(abs), source: readFileSync(abs, 'utf8') }))
  const marks = files.flatMap(f => tagsOf(f.rel, f.source, (tag, r) => r && MARKS.has(tag)))
  /** The charts whose growing is a caller's choice, by the name they are mounted under. */
  const canGrow = new Set(marks.filter(m => m.answer !== 'false' && !(m.file in PAGE_ONLY)).map(m => basename(m.file, '.tsx')))

  it('the scan read the charts', () => {
    expect(marks.length).toBeGreaterThan(20)
    expect(canGrow).toEqual(new Set(['GroupedScalarBarChart', 'FrequencyBarChart', 'HorizontalBarChart', 'QualComparisonBar', 'SaturationCurve']))
  }, SOURCE_SCAN_TIMEOUT_MS)

  it('every series and interval says so — recharts’ default is to grow', () => {
    expect(marks.filter(m => m.answer === null && !(m.file in PAGE_ONLY)).map(m => `${m.file}:${m.line} <${m.tag}>`)).toEqual([])
    expect(Object.keys(PAGE_ONLY).filter(f => !marks.some(m => m.file === f && m.answer === null))).toEqual([])
  })

  it('and a chart that can grow is mounted on a Canvas with an answer', () => {
    const onACanvas = files.filter(f => f.rel.startsWith('components/canvas/') || f.rel === 'components/analysis/DescriptivesChart.tsx')
    const mounts = onACanvas.flatMap(f => tagsOf(f.rel, f.source, tag => canGrow.has(tag)))
    expect(new Set(mounts.map(m => m.tag))).toEqual(canGrow)   // every one of them reaches a Canvas
    expect(mounts.filter(m => m.answer === null).map(m => `${m.file}:${m.line} <${m.tag}>`)).toEqual([])
  })
})
