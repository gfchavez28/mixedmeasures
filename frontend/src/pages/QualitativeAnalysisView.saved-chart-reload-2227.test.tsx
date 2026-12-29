/**
 * #2227, the qualitative page — a saved analysis whose page is loaded again keeps the words over its chart and
 * its formatting, which no address holds; and a setting changed after it was opened stays.
 *
 * The page asked "is a code ticked?" to know whether the address held a chart. With codes ticked it restored
 * nothing, so the title and the formatting went. With none ticked, which means every code, it opened the saved
 * analysis whole and undid what had been changed since.
 *
 * Measured by saving again, as in `AnalysisView.saved-chart-reload-2227.test.tsx`, whose last block also holds
 * this page's source.
 */
import { useEffect } from 'react'
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest'
import { render, screen, cleanup, fireEvent, waitFor, act } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter, Route, Routes, useLocation, useNavigate } from 'react-router'
import { TooltipProvider } from '@/components/ui/tooltip'

const spy = vi.hoisted(() => ({
  save: vi.fn(), materials: [] as { id: number; config: Record<string, unknown> }[],
  search: { current: '' }, go: { current: (() => {}) as (to: string) => void },
}))

const CODE = {
  id: 601, project_id: 1, numeric_id: 2, name: 'A', description: null, color: null,
  is_universal: false, is_active: true, created_at: '', updated_at: '',
  usage_count: 0, category_id: null, category_name: null, category_color: null, category_order: null,
}
vi.mock('@/lib/api', async () => {
  const actual = await vi.importActual<typeof import('@/lib/api')>('@/lib/api')
  const never = () => new Promise(() => {})
  return {
    ...actual,
    codesApi: { ...actual.codesApi, list: () => Promise.resolve({ codes: [CODE], total: 1 }) },
    categoriesApi: { ...actual.categoriesApi, list: () => Promise.resolve({ categories: [] }) },
    conversationsApi: { ...actual.conversationsApi, list: () => Promise.resolve({ conversations: [], total: 0 }) },
    documentsApi: { ...actual.documentsApi, list: () => Promise.resolve([]) },
    observationsApi: { ...actual.observationsApi, list: () => Promise.resolve([]) },
    materialsApi: {
      ...actual.materialsApi,
      list: () => Promise.resolve({ collections: [{ id: 7, project_id: 1, name: 'Materials', display_order: 0, created_at: '', material_count: 1 }] }),
      get: () => Promise.resolve({ id: 7, project_id: 1, name: 'Materials', display_order: 0, created_at: '', materials: [...spy.materials] }),
      createMaterial: (...a: unknown[]) => spy.save(...a),
    },
    authApi: { ...actual.authApi, listCoders: () => Promise.resolve([{ id: 1, username: 'Alice', display_color: null, archived: false }]) },
    excerptsApi: { ...actual.excerptsApi, listQuoted: never },
    codeAnalysisApi: {
      ...actual.codeAnalysisApi,
      frequencies: () => Promise.resolve({ frequencies: [{ code_id: 601, segment_count: 5, text_count: 0 }], total_coded_segments: 5, total_coded_texts: 0 }),
      textColumnsWithCoding: () => Promise.resolve([]),
      demographicFilters: () => Promise.resolve({ filters: [], conversations: [] }),
      consensusStatus: () => Promise.resolve({ exists: false, stale_count: 0 }),
      coderCoverage: () => Promise.resolve({ coders: [], count: 0 }),
      cooccurrence: never, machineAgreement: never, sourceFrequencies: never, demographicComparison: never, saturation: never,
    },
  }
})
vi.mock('@/layouts/ProjectLayout', () => ({
  useProjectLayout: () => ({ projectId: 1, openCodebook: vi.fn(), setBreadcrumbLabel: vi.fn() }),
}))
vi.mock('@/lib/auth-context', () => ({ useAuth: () => ({ user: { id: 1, username: 'Alice' }, refreshAuth: vi.fn() }) }))

import QualitativeAnalysisView from '@/pages/QualitativeAnalysisView'

function Probe() {
  const { search } = useLocation(), navigate = useNavigate()
  useEffect(() => { spy.search.current = search; spy.go.current = to => navigate(to, { replace: true }) }, [search, navigate])
  return null
}
class NoopResizeObserver { observe() {} unobserve() {} disconnect() {} }
beforeEach(() => {
  vi.stubGlobal('ResizeObserver', NoopResizeObserver)
  const store: Record<string, string> = {}
  Object.defineProperty(window, 'localStorage', {
    configurable: true,
    value: { getItem: (k: string) => store[k] ?? null, setItem: (k: string, v: string) => { store[k] = String(v) }, removeItem: (k: string) => { delete store[k] }, clear: () => {} },
  })
  spy.save.mockReset().mockResolvedValue({ id: 99 })
  spy.materials = []
})
afterEach(() => { cleanup(); vi.unstubAllGlobals() })

const settled = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 150)) })
async function openPage(query: string) {
  cleanup()
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <TooltipProvider>
        <MemoryRouter initialEntries={[`/projects/1/analysis/qualitative${query}`]}>
          <Routes><Route path="/projects/:projectId/analysis/qualitative" element={<><QualitativeAnalysisView /><Probe /></>} /></Routes>
        </MemoryRouter>
      </TooltipProvider>
    </QueryClientProvider>,
  )
  await screen.findByRole('button', { name: /Add to Materials/ })
  await settled()
}
async function savedAgain() {
  spy.save.mockClear()
  fireEvent.click(screen.getByRole('button', { name: /Add to Materials/ }))
  await waitFor(() => expect(spy.save).toHaveBeenCalledTimes(1))
  await settled()
  return (spy.save.mock.calls[0][2] as { config: Record<string, unknown> }).config
}
const address = () => new URLSearchParams(spy.search.current)
const change = async (key: string, value: string) => {
  const next = address(); next.set(key, value)
  await act(async () => { spy.go.current(`/projects/1/analysis/qualitative?${next}`) })
  await settled()
}
const held = { title: 'My title', subtitle: 'My subtitle', footnote: 'My footnote', formatting: { labelFontSize: 31 } }
const saved = (config: Record<string, unknown>) => {
  spy.materials = [{ id: 4, config: { source: 'all', ...held, ...config }, ...{ collection_id: 7, material_type: 'qualitative_descriptives', auto_name: 'Saved', custom_name: null, display_order: 1, source_tab: 'descriptives', created_at: '', has_missing_refs: false, missing_refs: [] } }]
}
const ONE_CODE = { tab: 'descriptives', code_ids: [601], document_ids: [201], value_mode: 'segment_proportion' }
const EVERY_CODE = { tab: 'relationships', rel_view: 'cooccurrence', code_ids: [], cooccurrence_preset: 'blue', cooccurrence_follows_codes: true }

describe('#2227 — a saved qualitative analysis whose page is loaded again', () => {
  it.each([
    ['a chart of one code', ONE_CODE],
    ['a co-occurrence of every code, so none ticked', EVERY_CODE],
  ])('%s: the words and the formatting are there, by a link and then by a reload', async (_name, config) => {
    saved(config)
    await openPage('?material=4')
    const link = spy.search.current
    const opened = await savedAgain()
    expect(opened).toMatchObject({ ...held, ...config })
    await openPage(link)
    expect(await savedAgain()).toEqual(opened)
  })

  it.each([
    ['one code', ONE_CODE, 'val', 'text_coverage', 'value_mode'],
    ['every code', EVERY_CODE, 'coPreset', 'orange', 'cooccurrence_preset'],
  ])('%s: a setting changed after it was opened stays after a reload', async (_name, config, param, value, key) => {
    saved(config)
    await openPage('?material=4')
    await change(param, value)
    await openPage(spy.search.current)
    expect(address().get(param)).toBe(value)
    expect(await savedAgain()).toMatchObject({ ...held, [key]: value })
  })

  it('just saved and then changed: the new analysis is not opened over the change', async () => {
    saved(EVERY_CODE)
    await openPage('?tab=relationships')
    spy.save.mockImplementation(async (_pid: number, _collection: number, made: { config: Record<string, unknown> }) => {
      spy.materials = [...spy.materials, { ...spy.materials[0], id: 5, config: { ...made.config, title: 'As the server has it' } }]
      return { id: 5 }
    })
    await savedAgain()
    expect(address().get('material')).toBe('5')
    expect((await savedAgain()).title).toBeUndefined()
  })
})
