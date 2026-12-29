/**
 * #1859 — *Correction*, one setting for both R&C views, from the link to the request, the
 * saved chart and back. Bonferroni has no new home: a chart saved with the old tick box and a
 * link that carried `bonferroni=1` still mean it, and are still how it is written; a group
 * comparison cannot ask for it, so there it reads as Holm.
 * #2023 — and the names of excluded groups and answers, which can hold a comma.
 */
import { useEffect } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router'
import { TooltipProvider } from '@/components/ui/tooltip'
import { resetTriedCacheForTests, triedStorageKey } from '@/lib/groupings-tried'

const spy = vi.hoisted(() => ({
  matrix: vi.fn(), comparison: vi.fn(), createMaterial: vi.fn(),
  sidebar: { current: null as null | Record<string, unknown> },
  content: { current: null as null | Record<string, unknown> },
}))

vi.mock('@/hooks/useAnalysisScope', () => ({ useAnalysisScope: () => ({ coderIds: null, coderScope: undefined, scopeKey: 'every-coder', scopeReady: true }) }))
vi.mock('@/lib/api', async () => {
  const actual = await vi.importActual<typeof import('@/lib/api')>('@/lib/api')
  const never = () => new Promise(() => {})
  const stub = new Proxy({}, { get: () => never })
  const withSpies = (spies: Record<string, unknown>) =>
    new Proxy({}, { get: (_t, key: string) => spies[key] ?? never })
  return {
    ...actual,
    correlationsApi: withSpies({ correlationMatrix: spy.matrix }),
    materialsApi: withSpies({
      list: () => Promise.resolve({ collections: [{ id: 11, name: 'Materials' }] }),
      createCollection: () => Promise.resolve({ id: 11, name: 'Materials' }),
      createMaterial: spy.createMaterial,
    }),
    comparisonsApi: withSpies({ groupComparison: spy.comparison }),
    metricsApi: stub, domainsApi: stub, datasetsApi: stub,
    statisticalTestsApi: stub, dataQualityApi: stub,
  }
})
vi.mock('@/components/analysis/AnalysisSidebar', () => ({
  default: (props: Record<string, unknown>) => { spy.sidebar.current = props; return null },
}))
vi.mock('@/components/analysis/AnalysisChartRenderer', () => ({ default: () => null }))
vi.mock('@/components/analysis/CorrelationsComparisonsContent', () => ({
  default: (props: Record<string, unknown>) => { spy.content.current = props; return null },
}))
vi.mock('@/components/analysis/DataQualityTab', () => ({ DataQualityContent: () => null }))
vi.mock('@/components/charts/ChartTypeToolbar', () => ({ default: () => null }))
vi.mock('@/hooks/useQuickCompute', () => ({
  useQuickCompute: () => ({ metrics: [], isComputing: false, error: null, compute: () => {}, clear: () => {} }),
}))

import AnalysisView from './AnalysisView'
// #1607 session E: the page keeps the groupings this visit tried per signed-in person (`useGroupingsTried`).
vi.mock('@/lib/auth-context', () => ({ useAuth: () => ({ user: { id: 1 } }) }))

class NoopResizeObserver { observe() {} unobserve() {} disconnect() {} }
beforeEach(() => {
  vi.stubGlobal('ResizeObserver', NoopResizeObserver)
  spy.matrix.mockReset().mockImplementation(() => new Promise(() => {}))
  spy.comparison.mockReset().mockImplementation(() => new Promise(() => {}))
  spy.createMaterial.mockReset().mockResolvedValue({ id: 99 })
})
afterEach(() => { cleanup(); vi.unstubAllGlobals() })

const seen = { search: '' }
function Spy() {
  const loc = useLocation()
  useEffect(() => { seen.search = loc.search }, [loc])
  return null
}
const settle = async () => { await act(async () => {}); await act(async () => {}) }
async function open(extra = '') {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <TooltipProvider>
        <MemoryRouter initialEntries={[`/projects/1/analysis/quantitative?tab=rc&columns=5,6${extra}`]}>
          <Spy />
          <Routes><Route path="/projects/:projectId/analysis/quantitative" element={<AnalysisView />} /></Routes>
        </MemoryRouter>
      </TooltipProvider>
    </QueryClientProvider>,
  )
  await settle()
}
const asked = () => spy.matrix.mock.calls.slice(-1)[0][1].correction
async function saved() {
  fireEvent.click(screen.getByRole('button', { name: /Add to Materials/ }))
  await waitFor(() => expect(spy.createMaterial).toHaveBeenCalledTimes(1))
  return JSON.parse(JSON.stringify(spy.createMaterial.mock.calls[0][2].config)) as Record<string, unknown>
}
const compared = () => spy.comparison.mock.calls.slice(-1)[0][1]
async function reopen(config: Record<string, unknown>) {
  await act(async () => {
    (spy.sidebar.current!.onLoadMaterial as (m: unknown) => void)({
      id: 4, source_tab: 'correlations', material_type: 'correlation_matrix',
      config: { rc_view: 'correlations', column_ids: [5, 6], ...config },
    })
  })
  await settle()
}

describe('the link and the request', () => {
  it.each([['', 'holm'], ['&correction=none', 'none'], ['&bonferroni=1', 'bonferroni'],
    ['&correction=nonsense', 'holm']])('%s asks the server for %s', async (extra, want) => {
    await open(extra)
    expect(asked()).toBe(want)
    expect(spy.sidebar.current!.correction).toBe(want)
  })
})

describe('what is saved', () => {
  it.each([['', undefined, undefined], ['&correction=none', 'none', undefined],
    ['&bonferroni=1', undefined, true]])('%s saves correction %s, bonferroni %s', async (extra, word, box) => {
    await open(extra)
    const config = await saved()
    expect(config.rc_view).toBe('correlations')          // the control: a correlation was saved
    expect(config.correction).toBe(word)
    expect(config.bonferroni).toBe(box)
  })

  it.each([['', undefined], ['&correction=none', 'none'], ['&bonferroni=1', undefined]])(
    'a comparison: %s saves correction %s, and never a Bonferroni', async (extra, word) => {
      await open(`&rcView=comparisons&compareBy=7${extra}`)
      const config = await saved()
      expect(config.compare_by).toBe(7)
      expect(config.correction).toBe(word)
      expect('bonferroni' in config).toBe(false)
    })
})

describe('a group comparison asks for what the page says', () => {
  it.each([['', 'holm'], ['&correction=none', 'none'], ['&bonferroni=1', 'holm']])(
    '%s asks for %s', async (extra, want) => {
      await open(`&rcView=comparisons&compareBy=7${extra}`)
      expect(compared().correction).toBe(want)
    })

  it('a change of setting asks again: the answer is not the old one from the cache', async () => {
    await open('&rcView=comparisons&compareBy=7')
    await act(async () => { (spy.sidebar.current!.setUrlParam as (k: string, v: string) => void)('correction', 'none') })
    await settle()
    expect(spy.comparison.mock.calls.map(c => c[1].correction)).toEqual(['holm', 'none'])
  })

  it('a saved one reopens with its own setting', async () => {
    await open('&correction=none')
    await reopen({ rc_view: 'comparisons', compare_by: 7 })
    expect(compared().correction).toBe('holm')
    await reopen({ rc_view: 'comparisons', compare_by: 7, correction: 'none' })
    expect(compared().correction).toBe('none')
  })
})

describe('#1607 E-2 — the comparison CSV is handed the visit the page shows', () => {
  it('as the saved record, the grouping on screen marked and the variables counted', async () => {
    resetTriedCacheForTests()
    sessionStorage.setItem(triedStorageKey(1, 1, 'comparisons'), JSON.stringify({
      groupings: [{ token: '9', name: 'Role' }, { token: '7', name: 'Manager' }], variables: ['column:5'] }))
    try {
      await open('&rcView=comparisons&compareBy=7')
      expect(JSON.parse(spy.content.current!.groupingsTriedFile as string)).toEqual(
        { groupings: ['Role', 'Manager'], current: 'Manager', variables: 1 })
    } finally {
      sessionStorage.clear()
      resetTriedCacheForTests()
    }
  })

  it('nothing, before the visit has shown a grouping', async () => {
    resetTriedCacheForTests()
    await open('&rcView=comparisons&compareBy=7')
    expect(spy.content.current!.groupingsTriedFile).toBeUndefined()
  })
})

describe('#2023 — names with a comma in them', () => {
  it('an excluded group is asked for, saved and reopened whole', async () => {
    const names = ['Lee, A', 'Over 50%']
    await open('&rcView=comparisons&compareBy=7')
    await reopen({ rc_view: 'comparisons', compare_by: 7, exclude_groups: names })
    expect(compared().exclude_groups).toEqual(names)
    expect(spy.sidebar.current!.excludeGroups).toEqual(names)
    expect((await saved()).exclude_groups).toEqual(names)
  })

  it('so is an excluded answer', async () => {
    await open('&rcView=comparisons&compareBy=7')
    await reopen({ rc_view: 'comparisons', compare_by: 7, exclude_values: ['Yes, always'] })
    expect(spy.sidebar.current!.excludeValues).toEqual(['Yes, always'])
  })
})

describe('a saved chart reopened', () => {
  it.each([
    ['one saved before the control, box off', {}, 'holm', null, null],
    ['one saved with the old tick box', { bonferroni: true }, 'bonferroni', null, '1'],
    ['one saved with no correction', { correction: 'none' }, 'none', 'none', null],
  ])('%s', async (_name, config, want, word, box) => {
    await open(want === 'holm' ? '&correction=none' : '')    // something else on screen first
    await reopen(config)
    const url = new URLSearchParams(seen.search)
    expect([url.get('correction'), url.get('bonferroni')]).toEqual([word, box])
    expect(asked()).toBe(want)
  })

  it('an ordinary chart replaces a Bonferroni on screen', async () => {
    await open('&bonferroni=1')
    await reopen({})
    expect(new URLSearchParams(seen.search).has('bonferroni')).toBe(false)
    expect(asked()).toBe('holm')
  })

  it('a chart with no correction replaces a Bonferroni on screen, and the reverse', async () => {
    await open('&bonferroni=1')
    await reopen({ correction: 'none' })
    expect(asked()).toBe('none')
    // The first answer is still fresh, so this one is read from the page, not from a request.
    await reopen({ bonferroni: true })
    expect(spy.sidebar.current!.correction).toBe('bonferroni')
    expect(spy.matrix).toHaveBeenCalledTimes(2)
  })
})
