/**
 * #2227 — a saved chart whose page is loaded again is the chart that was saved.
 *
 * The address holds a chart's variables and about half of its settings. The page skipped the saved chart whenever
 * the address named a variable, so after a reload, or Back, the rest fell to its defaults: a share of *Strongly
 * agree* became the share of the top two answers, and the title went. #505 had put back three settings of this.
 *
 * Measured by SAVING AGAIN: what the page would store after a reload is what it stores when the chart is first
 * opened. The last test holds the source, so that a setting added to `loadMaterial` alone fails here.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { useEffect } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router'
import { TooltipProvider } from '@/components/ui/tooltip'
import { stripComments } from '@/lib/strip-comments'

const spy = vi.hoisted(() => {
  const column = (id: number, type: string) => ({
    id, dataset_id: 1, dataset_name: 'DS1', column_name: `c${id}`, column_text: `c${id}`,
    column_type: type, domain_ids: [], scale_labels: ['A', 'B', 'C'],
  })
  return {
    datasets: [{ id: 1, name: 'DS1', participant_linked: false,
      columns: [column(5, 'ordinal'), column(6, 'ordinal'), column(7, 'nominal'), column(9, 'nominal')] }],
    compute: vi.fn(),
    save: vi.fn(),
    materials: [] as unknown[],
    sidebar: { current: null as null | Record<string, unknown> },
    search: { current: '' },
  }
})

vi.mock('@/hooks/useAnalysisScope', () => ({
  useAnalysisScope: () => ({ coderIds: null, coderScope: undefined, scopeKey: 'every-coder', scopeReady: true }),
}))
vi.mock('@/lib/auth-context', () => ({ useAuth: () => ({ user: { id: 1 } }) }))
vi.mock('@/lib/api', async () => {
  const actual = await vi.importActual<typeof import('@/lib/api')>('@/lib/api')
  const never = () => new Promise(() => {})
  const only = (spies: Record<string, unknown>) => new Proxy({}, { get: (_t, key: string) => spies[key] ?? never })
  return {
    ...actual,
    metricsApi: only({
      quickCompute: spy.compute,
      analysisColumns: () => Promise.resolve({ datasets: spy.datasets, domains: [], demographics: [], people_dataset_id: null }),
    }),
    datasetsApi: only({ allColumns: () => Promise.resolve({ columns: spy.datasets.flatMap(d => d.columns) }) }),
    materialsApi: only({
      list: () => Promise.resolve({ collections: [{ id: 11, name: 'Materials' }] }),
      get: () => Promise.resolve({ id: 11, name: 'Materials', materials: [...spy.materials] }),
      createMaterial: spy.save,
    }),
    domainsApi: only({}), comparisonsApi: only({}), statisticalTestsApi: only({}), correlationsApi: only({}),
    dataQualityApi: only({}),
  }
})
vi.mock('@/components/analysis/AnalysisSidebar', () => ({
  default: (props: Record<string, unknown>) => { spy.sidebar.current = props; return null },
}))
vi.mock('@/components/analysis/AnalysisChartRenderer', () => ({ default: () => null }))
vi.mock('@/components/analysis/CorrelationsComparisonsContent', () => ({ default: () => null }))
vi.mock('@/components/analysis/DataQualityTab', () => ({ DataQualityContent: () => null }))
vi.mock('@/components/charts/ChartTypeToolbar', () => ({ default: () => null }))

import AnalysisView from './AnalysisView'

type Request = { sources: { source_id: number }[]; metric_type: string; grouping_column_id: number | null }
const answer = async (_pid: number, asked: Request) => ({
  metrics: asked.sources.map(({ source_id }) => ({
    id: 100 + source_id + (asked.grouping_column_id ?? 0) * 1000, name: `q${source_id}`,
    metric_type: asked.metric_type, input_source_type: 'dataset_column', input_source_id: source_id,
    grouping_column_id: asked.grouping_column_id, grouping_mode: null,
    results: (asked.grouping_column_id ? ['g1', 'g2'] : [null]).map(group => ({
      group_value: group, valid_n: 10, result_data: { proportion: 0.5, scale_order: ['A', 'B', 'C'], counts: { A: 5, B: 4, C: 1 } },
    })),
  })),
})

class NoopResizeObserver { observe() {} unobserve() {} disconnect() {} }
beforeEach(() => {
  vi.stubGlobal('ResizeObserver', NoopResizeObserver)
  spy.compute.mockReset().mockImplementation(answer)
  spy.save.mockReset().mockResolvedValue({ id: 99 })
  spy.materials = []
})
afterEach(() => { cleanup(); vi.unstubAllGlobals() })

function Address() {
  const { search } = useLocation()
  useEffect(() => { spy.search.current = search }, [search])
  return null
}
const settled = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 450)) })
async function openPage(search: string) {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <TooltipProvider>
        <MemoryRouter initialEntries={[`/projects/1/analysis/quantitative${search}`]}>
          <Address />
          <Routes><Route path="/projects/:projectId/analysis/quantitative" element={<AnalysisView />} /></Routes>
        </MemoryRouter>
      </TooltipProvider>
    </QueryClientProvider>,
  )
  await settled()
}
/** The same address in a page made anew, as a browser's reload is. */
const loadAgain = async (search = spy.search.current) => { cleanup(); await openPage(search) }
async function savedAgain() {
  spy.save.mockClear()
  fireEvent.click(screen.getByRole('button', { name: /Add to Materials/ }))
  await waitFor(() => expect(spy.save).toHaveBeenCalledTimes(1))
  return JSON.parse(JSON.stringify(spy.save.mock.calls[0][2].config)) as Record<string, unknown>
}
const chart = (id: number, config: Record<string, unknown>, source_tab = 'descriptives') =>
  ({ id, source_tab, material_type: config.chart_type ?? 'comparison_table', auto_name: `chart ${id}`, config })
const changeAddress = async (key: string, value: string) => {
  await act(async () => {
    (spy.sidebar.current!.setSearchParams as (f: (p: URLSearchParams) => URLSearchParams) => void)(
      p => { const next = new URLSearchParams(p); next.set(key, value); return next })
  })
  await settled()
}

const WORDS = { title: 'My title', subtitle: 'My subtitle', footnote: 'My footnote' }
/** Every setting no address holds, away from its default, over the two charts that can hold them. */
const DESCRIPTIVE = {
  column_ids: [5, 6], domain_ids: [], metric_type: 'proportion', chart_type: 'horizontal_bar',
  sort: 'custom', display: 'percentage', scaling: 'relative', ...WORDS,
  custom_order: [106, 105], hiddenResponseOptions: ['B'], scaleOrder: 'reversed', formatting: { labelFontSize: 31 },
  label_mode: 'short',grouping_column_id: 7, hidden_group_values: ['g2'], group_organization: 'group-first',
  show_error_band: true, line_style: 'markers', line_overlay: true,
  proportion_config: { mode: 'values', operator: '>', threshold_numeric: 2, threshold_values: ['A'] },
}
const COMPARISON = {
  column_ids: [5], domain_ids: [], metric_type: 'mean', chart_type: 'horizontal_bar', rc_view: 'comparisons', compare_by: 7,
  post_hoc_expanded: false,
}
const wordsOf = (config: Record<string, unknown>) => [config.title, config.subtitle, config.footnote]

/** The page that shows a comparison or a correlation has no field for a title, a subtitle or a footnote. */
describe('#2189 — a chart’s own words stay with that chart', () => {
  it.each(['comparisons', 'correlations'])('one of the %s saved after a titled chart does not take them', async view => {
    spy.materials = [chart(4, DESCRIPTIVE)]
    await openPage('?material=4')
    expect(wordsOf(await savedAgain())).toEqual(Object.values(WORDS))   // they are open on the page
    await changeAddress('tab', 'rc')
    await changeAddress('rcView', view)
    const saved = await savedAgain()
    expect(saved.rc_view).toBe(view)
    expect(wordsOf(saved)).toEqual([undefined, undefined, undefined])
  })

  it('a comparison an earlier version saved with them does not give them to the next chart', async () => {
    spy.materials = [chart(4, { ...COMPARISON, ...WORDS }, 'comparisons')]
    await openPage('?material=4')
    await changeAddress('tab', 'descriptives')
    expect(spy.sidebar.current).toMatchObject({ activeTab: 'descriptives', chartTitle: '', chartSubtitle: '', chartFootnote: '' })
  })
})

describe('#2227 — a saved chart whose page is loaded again', () => {
  it.each([
    ['a chart of shares', DESCRIPTIVE, 'descriptives'],
    ['a comparison', COMPARISON, 'comparisons'],
  ])('%s keeps every setting, by a link and then by a reload', async (_name, config, tab) => {
    spy.materials = [chart(4, config, tab)]
    await openPage('?material=4')
    const opened = await savedAgain()
    // The fixture is really restored on the first opening, so equality below is not two defaults agreeing.
    for (const key of Object.keys(config).filter(k => !['sort', 'chart_type', 'domain_ids'].includes(k))) {
      expect(opened[key], key).toEqual(key === 'formatting' ? expect.objectContaining(DESCRIPTIVE.formatting) : config[key as keyof typeof config])
    }
    await openPageAgainOn('4')
    expect(await savedAgain()).toEqual(opened)
  })

  it('a setting changed in the address after the chart was opened stays; the rest is the saved chart’s', async () => {
    spy.materials = [chart(4, DESCRIPTIVE)]
    await openPage('?material=4')
    await changeAddress('display', 'count')
    await loadAgain()
    expect(new URLSearchParams(spy.search.current).get('display')).toBe('count')
    expect((await savedAgain())).toMatchObject({ display: 'count', title: 'My title', proportion_config: DESCRIPTIVE.proportion_config })
  })

  it('another grouping chosen since does not get the saved chart’s hidden groups', async () => {
    spy.materials = [chart(4, DESCRIPTIVE)]
    await openPage('?material=4')
    expect(spy.sidebar.current!.hiddenGroupValues).toEqual(['g2'])
    await changeAddress('groupBy', '9')
    expect(spy.sidebar.current!.hiddenGroupValues).toEqual([])
    await loadAgain()
    expect(new URLSearchParams(spy.search.current).get('groupBy')).toBe('9')
    expect(spy.sidebar.current!.hiddenGroupValues).toEqual([])
  })

  it('opened by a click and changed: nothing restores it a second time', async () => {
    spy.materials = [chart(4, DESCRIPTIVE)]
    await openPage('?columns=5')
    // The change is made before the address has rendered, which is when a second restoring would come.
    const { onLoadMaterial, onLabelModeChange } = spy.sidebar.current as Record<string, (x: unknown) => void>
    await act(async () => { onLoadMaterial(spy.materials[0]); onLabelModeChange('full') })
    await settled()
    expect(new URLSearchParams(spy.search.current).get('material')).toBe('4')
    expect(spy.sidebar.current!.labelMode).toBe('full')
    expect((await savedAgain()).title).toBe('My title')
  })

  it('just saved and then changed: the new chart is not loaded over the change', async () => {
    spy.materials = [chart(4, DESCRIPTIVE)]
    await openPage('?material=4')
    spy.save.mockImplementation(async (_pid: number, _collection: number, made: { config: Record<string, unknown> }) => {
      spy.materials = [...spy.materials, chart(5, made.config)]
      return { id: 5 }
    })
    await savedAgain()
    await act(async () => { (spy.sidebar.current!.onLabelModeChange as (m: string) => void)('full') })
    await settled()
    expect(new URLSearchParams(spy.search.current).get('material')).toBe('5')
    expect(spy.sidebar.current!.labelMode).toBe('full')
  })
})

/** The address as the chart first opened wrote it: `savedAgain` has since named the chart it saved. */
async function openPageAgainOn(id: string) {
  const address = new URLSearchParams(spy.search.current)
  address.set('material', id)
  expect(address.get('columns')).not.toBeNull()   // the address holds a chart: the case that was skipped
  await loadAgain(`?${address}`)
}

describe('#2227 — a setting restored in one place only', () => {
  const source = (file: string) => stripComments(readFileSync(join(process.cwd(), 'src', file), 'utf8'), file)
  const body = (code: string, name: string) => {
    const from = code.indexOf(`const ${name} = useCallback(`)
    expect(from, name).toBeGreaterThan(-1)
    return code.slice(from, code.indexOf('\n  }, [', from))
  }
  const setters = (code: string) => [...new Set([...code.matchAll(/\b(set[A-Z]\w*)\(/g)].map(m => m[1]))].sort()

  it.each([
    ['pages/AnalysisView.tsx', ['setMetricTypePrompt', 'setSearchParams']],
    ['hooks/useQualitativeAnalysis.ts', ['setFilterChoice', 'setSearchParams']],
  ])('%s: `loadMaterial` sets nothing itself but the address and what no chart saves', (file, own) => {
    const code = source(file)
    expect(setters(body(code, 'loadMaterial'))).toEqual(own)
    expect(body(code, 'loadMaterial')).toContain('restoreUnaddressed(')
    expect(setters(body(code, 'restoreUnaddressed')).length).toBeGreaterThan(5)
  })

  it('the two fixtures above hold every setting `restoreUnaddressed` reads', () => {
    const read = new Set([...body(source('pages/AnalysisView.tsx'), 'restoreUnaddressed').matchAll(/\bconfig\.(\w+)/g)].map(m => m[1]))
    const held = { ...DESCRIPTIVE, ...COMPARISON }
    // The three a grouping is made of go by the address; two are read only to name whose groups are hidden.
    expect([...read].filter(key => !(key in held)).sort()).toEqual(['grouping_column_id_2', 'grouping_mode'])
  })
})
