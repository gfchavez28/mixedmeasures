/**
 * #1919 — a group comparison on a Canvas draws in ITS OWN palette and *Patterns*.
 *
 * The Comparisons *Appearance* section's palette is saved as `rc_palette`; the embed was handed the
 * DESCRIPTIVE `formatting` saved beside it, so a comparison saved in Warm drew the default colours
 * on the Canvas (driven 2026-12-08b: the Analysis page drew `#991b1b…`, the Canvas the eight group
 * colours). The *Patterns* option rides beside it as `rc_patterns`. Asserted on what the mounted
 * embed DREW (recharts' rectangles), with the descriptive `formatting` set to something else, so
 * the test fails if the embed reads it.
 *
 * Also held: a qualitative comparison's saved `comparison_patterns` reaches the bar's params.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import '@testing-library/jest-dom/vitest'
import { render, cleanup, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { TooltipProvider } from '@/components/ui/tooltip'

vi.mock('@/hooks/useAnalysisScope', () => ({ useAnalysisScope: () => ({ coderIds: null, coderScope: undefined, scopeKey: 'every-coder', scopeReady: true }) }))
vi.mock('@/lib/api', () => ({
  metricsApi: { quickCompute: vi.fn(), crossTabulation: vi.fn() },
  comparisonsApi: { groupComparison: vi.fn() },
  codeAnalysisApi: {
    sourceFrequencies: vi.fn(), frequencies: vi.fn(), saturation: vi.fn(),
    cooccurrence: vi.fn(), demographicComparison: vi.fn(),
  },
  codesApi: { list: vi.fn() },
  categoriesApi: { list: vi.fn() },
  observationsApi: { list: vi.fn(), listSegments: vi.fn() },
}))
vi.mock('@/lib/theme-context', async () => {
  const { CHART_COLORS } = await import('@/lib/chart-data')
  return {
    useTheme: () => ({ isDark: false, mode: 'light', toggleTheme: vi.fn(), setTheme: vi.fn() }),
    useChartColors: () => CHART_COLORS,
  }
})
vi.mock('recharts', async (orig) => {
  const { withSizedResponsiveContainer } = await import('@/test-support/recharts-render')
  return withSizedResponsiveContainer(await orig<typeof import('recharts')>())
})

import InlineChartRenderer from './InlineChartRenderer'
import { extractComparisonParams, extractQualComputeParams } from './inline-chart-params'
import { codeAnalysisApi, codesApi, categoriesApi, comparisonsApi } from '@/lib/api'
import { stubChartGlobals } from '@/test-support/recharts-render'
import { GROUP_COMPARISON_COLORS, resolveColorPalette } from '@/lib/chart-data'
import { BW_LIGHT } from '@/lib/chart-fills'

const GROUPS = ['A', 'B', 'C']

function comparisonResponse() {
  return {
    groups: GROUPS,
    group_column_label: 'school',
    rows: [{
      label: 'Post', full_label: 'Post_Score', source_id: 1, source_type: 'column',
      group_stats: GROUPS.map((g, i) => ({ group: g, n: 30, mean: 60 + i * 5, sd: 8, median: 60, ci_lower: 55 + i * 5, ci_upper: 65 + i * 5 })),
      test: { test_type: 'one_way_anova', statistic: 9.1, df: 2, p: 0.001, effect_size: 0.2, effect_size_type: 'eta_squared', omega_squared: 0.18 },
      test_omitted_reason: null,
    }],
    bonferroni_warning: false,
    bonferroni_threshold: null,
    unavailable_reason: null,
  }
}

function config(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    column_ids: [6], domain_ids: [], compare_by: 2, rc_view: 'comparisons', test_type: 'auto', nonparametric: false,
    rc_chart_type: 'comparison_grouped_bar',
    // The DESCRIPTIVE formatting saved beside it — a different palette, which must not be drawn.
    formatting: { colorPalette: 'blue' },
    ...over,
  }
}

function renderEmbed(content: Record<string, unknown>) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <TooltipProvider>
      <QueryClientProvider client={qc}>
        <InlineChartRenderer projectId={1} materialId={9} content={content} onFigure={() => {}} />
      </QueryClientProvider>
    </TooltipProvider>,
  )
}

const barFills = (root: Element) =>
  [...root.querySelectorAll('.recharts-bar')].map(l => l.querySelector('path.recharts-rectangle')?.getAttribute('fill') ?? null)

beforeEach(() => {
  stubChartGlobals()
  vi.mocked(comparisonsApi.groupComparison).mockReset()
  vi.mocked(comparisonsApi.groupComparison).mockResolvedValue(comparisonResponse() as never)
})
afterEach(() => { cleanup(); vi.unstubAllGlobals() })

describe('#1919 — the Canvas draws a comparison in its own palette', () => {
  it('a comparison saved in Warm draws Warm — not the Descriptives palette saved beside it', async () => {
    const { container } = renderEmbed(config({ rc_palette: 'warm' }))
    await waitFor(() => expect(barFills(container)).toHaveLength(3))
    expect(barFills(container)).toEqual(resolveColorPalette('warm').slice(0, 3))
  })

  it('positive control: no saved palette draws the group colours (the Analysis page’s default)', async () => {
    const { container } = renderEmbed(config())
    await waitFor(() => expect(barFills(container)).toHaveLength(3))
    expect(barFills(container)).toEqual(GROUP_COMPARISON_COLORS.slice(0, 3))
  })

  it('draws the saved Patterns: black and white is ink, paper, then a pattern', async () => {
    const { container } = renderEmbed(config({ rc_palette: 'warm', rc_patterns: 'bw' }))
    await waitFor(() => expect(barFills(container)).toHaveLength(3))
    const fills = barFills(container)
    expect(fills.slice(0, 2)).toEqual([BW_LIGHT.ink, BW_LIGHT.paper])
    expect(fills[2]).toMatch(/^url\(#/)
  })
})

describe('a qualitative comparison bar on the Canvas draws its saved Patterns', () => {
  const qualComparison = (over: Record<string, unknown> = {}) => ({
    tab: 'relationships', rel_view: 'comparisons', comparison_chart_mode: 'bar', group_by: 'role',
    source: 'all', code_mode: 'codes', code_ids: [65], conversation_ids: [1], text_column_ids: [], document_ids: [],
    observation_ids: [], exclude_facilitator: true, participant_ids: [], coder_ids: [], layer_scope: 'human',
    ...over,
  })
  beforeEach(() => {
    vi.mocked(codeAnalysisApi.demographicComparison).mockReset()
    vi.mocked(codeAnalysisApi.demographicComparison).mockResolvedValue({
      groups: ['Staff', 'Volunteer', 'Board'],
      group_totals: Object.fromEntries(['Staff', 'Volunteer', 'Board'].map(g => [g, { n: 10, total_segments: 10, total_word_count: 0, without_coding: 0 }])),
      codes: [{
        code_id: 65, code_name: 'Trust', category_name: null,
        by_group: { Staff: { count: 4, proportion: 0.4 }, Volunteer: { count: 2, proportion: 0.2 }, Board: { count: 3, proportion: 0.3 } },
        delta_proportion: null, test: null,
      }],
    } as never)
    vi.mocked(codesApi.list).mockResolvedValue({ codes: [{ id: 65, name: 'Trust', color: '#3b82f6', is_active: true, category_id: null, category_color: null }], total: 1 } as never)
    vi.mocked(categoriesApi.list).mockResolvedValue({ categories: [], total: 0 } as never)
  })

  it('`comparison_patterns: bw` draws ink and paper', async () => {
    const { container } = renderEmbed(qualComparison({ comparison_patterns: 'bw' }))
    await waitFor(() => expect(barFills(container)).toHaveLength(3))
    expect(barFills(container).slice(0, 2)).toEqual([BW_LIGHT.ink, BW_LIGHT.paper])
  })

  it('positive control: absent, the group colours', async () => {
    const { container } = renderEmbed(qualComparison())
    await waitFor(() => expect(barFills(container)).toHaveLength(3))
    expect(barFills(container)).toEqual(GROUP_COMPARISON_COLORS.slice(0, 3))
  })
})

describe('the saved keys, read', () => {
  it('a comparison: absent keys are the default palette and Off; an unknown Patterns value is Off', () => {
    expect(extractComparisonParams(config()).formatting).toEqual({ colorPalette: 'default', patterns: 'off' })
    expect(extractComparisonParams(config({ rc_palette: 'warm', rc_patterns: 'color' })).formatting).toEqual({ colorPalette: 'warm', patterns: 'color' })
    expect(extractComparisonParams(config({ rc_patterns: 'stripes' })).formatting.patterns).toBe('off')
  })

  it('a qualitative comparison: `comparison_patterns`, stored only when on — absent is Off', () => {
    expect(extractQualComputeParams({ code_ids: [1] }).comparisonPatterns).toBe('off')
    expect(extractQualComputeParams({ code_ids: [1], comparison_patterns: 'bw' }).comparisonPatterns).toBe('bw')
  })
})
