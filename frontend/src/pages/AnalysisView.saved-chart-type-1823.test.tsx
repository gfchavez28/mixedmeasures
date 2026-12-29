/**
 * #1823 — a Descriptives chart is saved as the type the page DRAWS.
 *
 * The saver stored the URL's `chartType`: absent for the default (so the config carried no `chart_type` and the
 * Canvas guessed — a heatmap table where the page drew bars), and kept after a later change made the chosen type
 * unavailable (Stacked Bar, then a selection with mixed scales or a grouping: the page drew a Horizontal Bar,
 * the material said `stacked_bar`, and the Canvas, its Word picture and the R script drew a stacked bar).
 *
 * "What the page draws" is read where the page shows it: the chart-type toolbar's `active` button. Each case
 * drives the real `AnalysisView` (the `AnalysisView.materials-save.test.tsx` harness: APIs and heavy children
 * stubbed), with the page's computed metrics supplied per case, and compares the toolbar with the save.
 */
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest'
import { render, cleanup, act, fireEvent, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter, Route, Routes } from 'react-router'
import { TooltipProvider } from '@/components/ui/tooltip'

const api = vi.hoisted(() => ({ createMaterial: vi.fn() }))
const page = vi.hoisted(() => ({ metrics: [] as unknown[], active: undefined as string | undefined }))

vi.mock('@/hooks/useAnalysisScope', () => ({ useAnalysisScope: () => ({ coderIds: null, coderScope: undefined, scopeKey: 'every-coder', scopeReady: true }) }))
vi.mock('@/lib/api', async () => {
  const actual = await vi.importActual<typeof import('@/lib/api')>('@/lib/api')
  const never = () => new Promise(() => {})
  const stub = new Proxy({}, { get: () => never })
  const withSpies = (spies: Record<string, unknown>) =>
    new Proxy({}, { get: (_t, key: string) => spies[key] ?? never })
  return {
    ...actual,
    metricsApi: stub, comparisonsApi: stub,
    materialsApi: withSpies({
      list: () => Promise.resolve({ collections: [{ id: 11, name: 'Materials' }] }),
      createCollection: () => Promise.resolve({ id: 11, name: 'Materials' }),
      createMaterial: api.createMaterial,
    }),
    domainsApi: stub, datasetsApi: stub, statisticalTestsApi: stub,
    correlationsApi: stub, dataQualityApi: stub,
  }
})
vi.mock('@/components/analysis/AnalysisSidebar', () => ({ default: () => null }))
vi.mock('@/components/analysis/AnalysisChartRenderer', () => ({ default: () => null }))
vi.mock('@/components/analysis/CorrelationsComparisonsContent', () => ({ default: () => null }))
vi.mock('@/components/analysis/DataQualityTab', () => ({ DataQualityContent: () => null }))
// The toolbar's pressed button IS what the page draws (`active={activeChartType || chartTypeInfo.default}`).
vi.mock('@/components/charts/ChartTypeToolbar', () => ({
  default: (p: { active?: string }) => { page.active = p.active; return null },
}))
vi.mock('@/hooks/useQuickCompute', () => ({
  useQuickCompute: () => ({ metrics: page.metrics, isComputing: false, error: null, compute: () => {}, clear: () => {} }),
}))
vi.mock('@/lib/auth-context', () => ({ useAuth: () => ({ user: { id: 1 } }) }))

import AnalysisView from './AnalysisView'

/** A computed frequency metric over one column, with the scale order its result reports. */
function freqMetric(columnId: number, scale: string[]) {
  return {
    id: 100 + columnId, name: `q${columnId}`, metric_type: 'frequency_distribution',
    input_source_type: 'dataset_column', input_source_id: columnId, grouping_column_id: null,
    results: [{
      group_value: null, valid_n: 10,
      result_data: { scale_order: scale, counts: Object.fromEntries(scale.map(s => [s, 5])) },
    }],
  }
}

class NoopResizeObserver { observe() {} unobserve() {} disconnect() {} }
beforeEach(() => {
  vi.stubGlobal('ResizeObserver', NoopResizeObserver)
  api.createMaterial.mockReset()
  api.createMaterial.mockResolvedValue({ id: 99 })
  page.metrics = []
  page.active = undefined
})
afterEach(() => { cleanup(); vi.unstubAllGlobals() })

function renderAt(search: string) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={qc}>
      <TooltipProvider>
        <MemoryRouter initialEntries={[`/projects/1/analysis/quantitative${search}`]}>
          <Routes>
            <Route path="/projects/:projectId/analysis/quantitative" element={<AnalysisView />} />
          </Routes>
        </MemoryRouter>
      </TooltipProvider>
    </QueryClientProvider>,
  )
}

/** Click "Add to Materials"; return the material's type and the config's `chart_type`, JSON round-tripped. */
async function save(): Promise<{ material_type: string, chart_type: unknown, has_key: boolean }> {
  await act(async () => {}); await act(async () => {})
  fireEvent.click(screen.getByRole('button', { name: /Add to Materials/ }))
  await waitFor(() => expect(api.createMaterial).toHaveBeenCalledTimes(1))
  const [, , data] = api.createMaterial.mock.calls[0]
  const config = JSON.parse(JSON.stringify(data.config)) as Record<string, unknown>
  return { material_type: data.material_type, chart_type: config.chart_type, has_key: 'chart_type' in config }
}

describe('#1823 — the saved type is the drawn type', () => {
  it('the default type (no `chartType` in the URL) is saved, not left for the Canvas to guess', async () => {
    page.metrics = [freqMetric(5, ['A', 'B'])]
    renderAt('?columns=5')
    const saved = await save()
    expect(page.active).toBe('horizontal_bar')   // the fixture's default, read from the page
    expect(saved.chart_type).toBe(page.active)
    expect(saved.material_type).toBe(page.active)
  })

  it('🔴 a chosen type the selection no longer allows is NOT saved — the page’s fallback is', async () => {
    // Two variables on different scales: heatmap and stacked bar are unavailable (`scaleCompatible` false).
    page.metrics = [freqMetric(5, ['A', 'B']), freqMetric(6, ['X', 'Y', 'Z'])]
    renderAt('?columns=5,6&chartType=stacked_bar')
    const saved = await save()
    expect(page.active).toBe('horizontal_bar')   // the fixture discriminates: the URL says stacked_bar
    expect(saved.chart_type).toBe(page.active)
    expect(saved.material_type).toBe(page.active)
  })

  it('a chosen type the selection allows is saved (positive control)', async () => {
    page.metrics = [freqMetric(5, ['A', 'B'])]
    renderAt('?columns=5&chartType=vertical_bar')
    const saved = await save()
    expect(page.active).toBe('vertical_bar')
    expect(saved.chart_type).toBe('vertical_bar')
    expect(saved.material_type).toBe('vertical_bar')
  })

  it('before anything is drawn (no metric yet), the URL’s choice is all there is — kept as before', async () => {
    renderAt('?columns=5&chartType=vertical_bar')
    const saved = await save()
    expect(saved.chart_type).toBe('vertical_bar')
    expect(saved.material_type).toBe('vertical_bar')
  })

  it('…and with no choice either, the config carries no type (the material falls back to a bar, as before)', async () => {
    renderAt('?columns=5')
    const saved = await save()
    expect(saved.has_key).toBe(false)
    expect(saved.material_type).toBe('horizontal_bar')
  })
})
