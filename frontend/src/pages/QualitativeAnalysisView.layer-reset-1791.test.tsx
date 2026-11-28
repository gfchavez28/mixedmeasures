/**
 * #1791 — a link, bookmark, Back or reload that opens the Qualitative page on the Consensus or
 * Machine layer keeps that layer while the lists that say whether it exists are still loading.
 *
 * Driven on the Ferncrest example (2026-11-24d): a fresh load of `?tab=quoteboard&layer=consensus`
 * settled on `?tab=quoteboard` with *Coders* selected — the layer-availability effect ran on the
 * first frame, when an unanswered consensus status reads `exists: false` and an unanswered
 * coverage names no machine coder, and wrote the reset into the URL.
 *
 * Here the two answers are DEFERRED and released by hand, so each case can look at the page
 * while they are outstanding and again once they land. The positive controls are the reason the
 * reset exists: a layer the ANSWER says is gone still falls back to Coders.
 * Harness: the #1758 Quote Board test's.
 */
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest'
import { render, cleanup, waitFor, act, screen } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router'
import { TooltipProvider } from '@/components/ui/tooltip'

interface Deferred<T> { promise: Promise<T>; resolve: (v: T) => void; reject: (e: unknown) => void }
function deferred<T>(): Deferred<T> {
  let resolve!: (v: T) => void
  let reject!: (e: unknown) => void
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}

let consensus: Deferred<{ exists: boolean; stale_count: number }>
let coverage: Deferred<unknown>

const CODE = {
  id: 601, project_id: 1, numeric_id: 2, name: 'A', description: null, color: null,
  is_universal: false, is_active: true, created_at: '', updated_at: '',
  usage_count: 0, category_id: null, category_name: null, category_color: null, category_order: null,
}
const ALICE = { id: 1, username: 'Alice', display_color: null, archived: false, coder_type: 'human' }
const BOB = { id: 2, username: 'Bob', display_color: null, archived: false, coder_type: 'human' }
const MODEL = { id: 3, username: 'Model', display_color: null, archived: false, coder_type: 'ai' }
const coverageOf = (...coders: Array<{ id: number; username: string; coder_type: string; archived?: boolean }>) => ({
  coders: coders.map(c => ({
    user_id: c.id, username: c.username, display_color: null, archived: c.archived ?? false, coder_type: c.coder_type,
  })),
  count: coders.length,
})
/** The ACTIVE roster (`GET /auth/coders` leaves archived coders out). */
let roster: Array<typeof ALICE> = [ALICE, BOB, MODEL]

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
    materialsApi: { ...actual.materialsApi, list: () => Promise.resolve({ collections: [] }) },
    authApi: { ...actual.authApi, listCoders: () => Promise.resolve(roster) },
    excerptsApi: { ...actual.excerptsApi, listQuoted: never },
    codeAnalysisApi: {
      ...actual.codeAnalysisApi,
      frequencies: () => Promise.resolve({
        frequencies: [{ code_id: 601, segment_count: 1, text_count: 0 }], total_coded_segments: 1, total_coded_texts: 0,
      }),
      textColumnsWithCoding: () => Promise.resolve([]),
      demographicFilters: () => Promise.resolve({ filters: [] }),
      consensusStatus: () => consensus.promise,
      coderCoverage: () => coverage.promise,
      machineAgreement: never,
      sourceFrequencies: never,
      demographicComparison: never,
      saturation: never,
    },
  }
})
vi.mock('@/layouts/ProjectLayout', () => ({
  useProjectLayout: () => ({ projectId: 1, openCodebook: vi.fn(), setBreadcrumbLabel: vi.fn() }),
}))
vi.mock('@/lib/auth-context', () => ({
  useAuth: () => ({ user: { id: 1, username: 'Alice' }, refreshAuth: vi.fn() }),
}))

import QualitativeAnalysisView from './QualitativeAnalysisView'

/** Renders the URL's query string, so a test reads what the router holds after each frame. */
function LocationProbe() {
  return <output data-testid="location-search">{useLocation().search}</output>
}

function renderAt(layer: string) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <MemoryRouter initialEntries={[`/projects/1/analysis/qualitative?tab=quoteboard&layer=${layer}`]}>
          <Routes>
            <Route
              path="/projects/:projectId/analysis/qualitative"
              element={<><QualitativeAnalysisView /><LocationProbe /></>}
            />
          </Routes>
        </MemoryRouter>
      </TooltipProvider>
    </QueryClientProvider>,
  )
}

const layerInUrl = () =>
  new URLSearchParams(screen.getByTestId('location-search').textContent ?? '').get('layer')

/** Let the page render several frames with the answers still outstanding. */
async function settleWithoutAnswers(container: HTMLElement) {
  await waitFor(() => expect(container.querySelector('[role="tablist"]')).not.toBeNull())
  await act(async () => { await new Promise(r => setTimeout(r, 30)) })
}

class NoopResizeObserver { observe() {} unobserve() {} disconnect() {} }

let store: Record<string, string> = {}
beforeEach(() => {
  vi.stubGlobal('ResizeObserver', NoopResizeObserver)
  // Colleagues revealed, so the page is not blind (the layer picker is offered either way).
  store = { 'mm-blind-revealed-1-1': '1' }
  Object.defineProperty(window, 'localStorage', {
    configurable: true,
    value: {
      getItem: (k: string) => (k in store ? store[k] : null),
      setItem: (k: string, v: string) => { store[k] = String(v) },
      removeItem: (k: string) => { delete store[k] },
      clear: () => {},
    },
  })
  consensus = deferred()
  coverage = deferred()
  roster = [ALICE, BOB, MODEL]
})
afterEach(() => { cleanup() })

describe('#1791 — a saved layer survives the lists that say it exists loading', () => {
  it('keeps a saved Consensus layer while the consensus status is outstanding, and after it answers', async () => {
    const { container, findByRole } = renderAt('consensus')
    await settleWithoutAnswers(container)
    expect(layerInUrl()).toBe('consensus')

    await act(async () => {
      consensus.resolve({ exists: true, stale_count: 0 })
      coverage.resolve(coverageOf(ALICE, BOB))
    })
    expect(await findByRole('tab', { name: 'Consensus' })).toHaveAttribute('aria-selected', 'true')
    expect(layerInUrl()).toBe('consensus')
  })

  it('keeps a saved Machine layer until THIS project’s coverage answers, and after it names the model', async () => {
    const { container, findByRole } = renderAt('machine')
    // The consensus status answers first; the coverage — the machine layer's own answer — does not.
    await act(async () => { consensus.resolve({ exists: false, stale_count: 0 }) })
    await settleWithoutAnswers(container)
    expect(layerInUrl()).toBe('machine')

    await act(async () => { coverage.resolve(coverageOf(ALICE, MODEL)) })
    expect(await findByRole('tab', { name: 'Machine' })).toHaveAttribute('aria-selected', 'true')
    expect(layerInUrl()).toBe('machine')
  })

  it('waits for the coverage, not the roster: an ARCHIVED model is off the roster and still in the project', async () => {
    // The active roster has answered with no machine coder; only the project's coverage can say
    // the model's codings are here. A reset decided on the roster would drop the layer.
    roster = [ALICE, BOB]
    const { container, findByRole } = renderAt('machine')
    await act(async () => { consensus.resolve({ exists: false, stale_count: 0 }) })
    await settleWithoutAnswers(container)
    expect(layerInUrl()).toBe('machine')

    await act(async () => { coverage.resolve(coverageOf(ALICE, { ...MODEL, archived: true })) })
    expect(await findByRole('tab', { name: 'Machine' })).toHaveAttribute('aria-selected', 'true')
    expect(layerInUrl()).toBe('machine')
  })

  it('leaves the saved layer alone when the consensus status never answers — and SAYS which layer, and that it could not check', async () => {
    const { container, findByRole, findByTestId } = renderAt('consensus')
    await act(async () => {
      consensus.reject(new Error('the request failed'))
      coverage.resolve(coverageOf(ALICE, BOB))
    })
    await settleWithoutAnswers(container)
    expect(layerInUrl()).toBe('consensus')
    // The review's finding: with only Coders available there was no picker, and nothing on
    // screen said the page was showing the consensus layer.
    expect(await findByRole('tab', { name: 'Consensus' })).toHaveAttribute('aria-selected', 'true')
    expect(await findByTestId('consensus-status-failed')).toHaveTextContent('Could not check the consensus layer')
  })

  it('while the status is still LOADING, the picker names and selects the saved layer', async () => {
    const { container, findByRole } = renderAt('consensus')
    await act(async () => { coverage.resolve(coverageOf(ALICE, BOB)) })
    await settleWithoutAnswers(container)
    const tab = await findByRole('tab', { name: 'Consensus' })
    expect(tab).toHaveAttribute('aria-selected', 'true')
    expect(tab).toHaveAttribute('tabindex', '0')
  })

  // ── Positive controls: the reset still happens once the ANSWER says the layer is gone ──

  it('falls back to Coders once the status answers that no consensus layer exists', async () => {
    const { container } = renderAt('consensus')
    await settleWithoutAnswers(container)
    await act(async () => {
      consensus.resolve({ exists: false, stale_count: 0 })
      coverage.resolve(coverageOf(ALICE, BOB))
    })
    await waitFor(() => expect(layerInUrl()).toBeNull())
  })

  it('falls back to Coders once the coverage answers that this project holds no model’s coding', async () => {
    const { container } = renderAt('machine')
    await settleWithoutAnswers(container)
    await act(async () => {
      consensus.resolve({ exists: false, stale_count: 0 })
      coverage.resolve(coverageOf(ALICE, BOB))
    })
    await waitFor(() => expect(layerInUrl()).toBeNull())
  })
})
