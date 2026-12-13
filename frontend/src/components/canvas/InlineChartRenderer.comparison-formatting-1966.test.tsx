/**
 * #1966 — a group comparison on a Canvas is handed exactly what the Analysis page hands it.
 *
 * The embed spread the DESCRIPTIVES `formatting` saved beside a comparison under the comparison's
 * own palette and *Patterns* (#1919 narrowed only those two), so a comparison saved after a
 * Descriptives chart drew that chart's reference line, axis range, data-label mode, bar size and
 * font sizes on the Canvas and in its Word image (the 2026-12-13 `/ux-audit`, P3: a reference line
 * at 60, no value labels, and an axis printing raw floats past the leaked range — none of it on the
 * page). The 12-12f codebase audit's probe (R4) measured the router's input; this is that probe,
 * turned round.
 *
 * What the page hands its comparison charts is `AnalysisView.tsx::rcFormatting` =
 * `comparisonFormatting(rc_palette, rc_patterns)`, which each chart merges over the defaults
 * (`mergeFormatting`); the Canvas router takes a whole `ChartFormatting`, so the property is
 * "equals `mergeFormatting(comparisonFormatting(…))`" — every field, so a leak of ANY Descriptives
 * field fails here, not only the four the audit named.
 */
import { describe, it, expect, vi } from 'vitest'
import { render, waitFor, cleanup } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { TooltipProvider } from '@/components/ui/tooltip'

vi.mock('@/hooks/useAnalysisScope', () => ({ useAnalysisScope: () => ({ coderIds: null, coderScope: undefined, scopeKey: 'every-coder', scopeReady: true }) }))
vi.mock('@/lib/api', () => ({
  metricsApi: { quickCompute: vi.fn(), crossTabulation: vi.fn() },
  comparisonsApi: { groupComparison: vi.fn() },
  codeAnalysisApi: { sourceFrequencies: vi.fn(), frequencies: vi.fn(), saturation: vi.fn(), cooccurrence: vi.fn(), demographicComparison: vi.fn() },
  codesApi: { list: vi.fn() }, categoriesApi: { list: vi.fn() }, observationsApi: { list: vi.fn(), listSegments: vi.fn() },
}))
vi.mock('@/lib/theme-context', async () => {
  const { CHART_COLORS } = await import('@/lib/chart-data')
  return { useTheme: () => ({ isDark: false, mode: 'light', toggleTheme: vi.fn(), setTheme: vi.fn() }), useChartColors: () => CHART_COLORS }
})
const seen = vi.hoisted(() => ({ formatting: null as unknown }))
vi.mock('./ComparisonChartRouter', () => ({
  default: (p: { formatting: unknown }) => { seen.formatting = p.formatting; return <div data-testid="router" /> },
}))

import InlineChartRenderer from './InlineChartRenderer'
import { comparisonsApi } from '@/lib/api'
import { comparisonFormatting } from '@/lib/chart-fills'
import { mergeFormatting } from '@/lib/chart-data'

/** A Descriptives formatting that differs from the defaults in every way the audit saw, and more. */
const DESCRIPTIVES = {
  referenceLine: 60, xAxisMin: 50, xAxisMax: 90, dataLabels: 'none', barSize: 40,
  axisFontSize: 15, titleFontSize: 22, colorPalette: 'blue', patterns: 'color',
}

async function handedTo(over: Record<string, unknown>) {
  seen.formatting = null
  vi.mocked(comparisonsApi.groupComparison).mockResolvedValue({
    groups: ['A', 'B'], group_column_label: 'school',
    rows: [{ label: 'Post', full_label: 'Post', source_id: 1, source_type: 'column', group_stats: [], test: null, test_omitted_reason: null }],
    bonferroni_warning: false, bonferroni_threshold: null, unavailable_reason: null,
  } as never)
  const content = {
    column_ids: [6], domain_ids: [], compare_by: 2, rc_view: 'comparisons', rc_chart_type: 'comparison_grouped_bar',
    formatting: DESCRIPTIVES, ...over,
  }
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const { findByTestId } = render(<TooltipProvider><QueryClientProvider client={qc}>
    <InlineChartRenderer projectId={1} materialId={9} content={content} onFigure={() => {}} /></QueryClientProvider></TooltipProvider>)
  await findByTestId('router')
  await waitFor(() => expect(seen.formatting).not.toBeNull())
  const f = seen.formatting as Record<string, unknown>
  cleanup()
  return f
}

describe('#1966 — the Canvas hands a comparison exactly the page’s formatting', () => {
  it('🔴 none of the Descriptives formatting saved beside it — every field the page’s', async () => {
    const f = await handedTo({})
    expect(f).toEqual(mergeFormatting(comparisonFormatting(undefined, undefined)))
    // The fields the audit saw drawn, named, so a failure says which leaked:
    expect(f.referenceLine ?? null).toBeNull()
    expect(f.xAxisMin ?? null).toBeNull()
    expect(f.xAxisMax ?? null).toBeNull()
    expect(f.dataLabels).not.toBe('none')
  })

  it('positive control: the comparison’s OWN palette and Patterns still arrive (#1919)', async () => {
    const f = await handedTo({ rc_palette: 'warm', rc_patterns: 'bw' })
    expect(f).toEqual(mergeFormatting(comparisonFormatting('warm', 'bw')))
    expect(f.colorPalette).toBe('warm')
    expect(f.patterns).toBe('bw')
  })
})
