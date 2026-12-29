/**
 * #2077 — the Codebook greys *Compare scores by this code* while colleagues are hidden, so the page
 * carries the switch that shows them. The REAL blind-mode hook runs here: the switch and the greyed
 * command are two instances of it, and the point is that pressing one frees the other.
 */
import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { reveal, roster } = vi.hoisted(() => ({
  reveal: vi.fn(() => Promise.resolve({ logged: true })),
  roster: { value: [] as object[] },
}))

vi.mock('@/lib/api', async () => {
  const actual = await vi.importActual<typeof import('@/lib/api')>('@/lib/api')
  const code = {
    id: 5, numeric_id: 4, name: 'Trust', description: null, color: null, is_active: true, is_universal: false,
    segment_count: 3, source_count: 2, excerpt_count: 0, category_id: null,
  }
  return {
    ...actual,
    authApi: { ...actual.authApi, listCoders: () => Promise.resolve(roster.value) },
    codeAnalysisApi: {
      ...actual.codeAnalysisApi, revealBlindMode: reveal,
      segmentsWithContext: () => Promise.resolve({ conversations: [] }),
    },
    // The table rests on the whole team's coding, so a blind viewer may not compare by it.
    codeVariablesApi: { ...actual.codeVariablesApi, get: () => Promise.resolve({ basis: 'team_decision', coder_id: null }) },
    codebookApi: {
      ...actual.codebookApi,
      tree: () => Promise.resolve({ universal_codes: [], tree: [], uncategorized_codes: [code] }),
    },
    conversationsApi: { ...actual.conversationsApi, list: () => Promise.resolve({ conversations: [], total: 0 }) },
    memosApi: { ...actual.memosApi, list: () => Promise.resolve({ memos: [] }) },
    projectsApi: { ...actual.projectsApi, get: () => Promise.resolve({ id: 1, name: 'P', codebook_frozen_at: null }) },
    textCodingApi: { ...actual.textCodingApi, columns: () => Promise.resolve({ columns: [] }) },
  }
})
// The drawing measures itself, which jsdom cannot; the code is picked by the address instead.
vi.mock('@/components/codebook/CodebookTreeView', () => ({ default: () => null }))
vi.mock('@/lib/auth-context', () => ({ useAuth: () => ({ user: { id: 1, username: 'Ana' } }) }))
vi.mock('@/layouts/ProjectLayout', () => ({
  useProjectLayout: () => ({
    projectId: 1, project: { id: 1, name: 'P', codebook_frozen_at: null }, openMemos: vi.fn(), openCodebook: vi.fn(),
  }),
}))

import CodebookView from './CodebookView'

const person = (id: number, username: string) => ({ id, username, coder_type: 'human' })
const machine = (id: number, username: string) => ({ ...person(id, username), coder_type: 'ai' })

function openOnTheCode() {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={['/projects/1/analysis/codebook?sel=code:5']}><CodebookView /></MemoryRouter>
    </QueryClientProvider>,
  )
}
async function compareItem() {
  fireEvent.keyDown(await screen.findByRole('button', { name: 'Analyze' }), { key: 'Enter' })
  return screen.findByRole('menuitem', { name: /^Compare scores by this code/ })
}

let store: Record<string, string> = {}
beforeEach(() => {
  store = {}
  Object.defineProperty(window, 'localStorage', {
    configurable: true,
    value: {
      getItem: (k: string) => store[k] ?? null,
      setItem: (k: string, v: string) => { store[k] = String(v) },
      removeItem: (k: string) => { delete store[k] },
    },
  })
  reveal.mockClear()
})
afterEach(cleanup)

describe('#2077 — the Codebook can show hidden colleagues', () => {
  it('the switch frees the greyed command, and the reveal is logged as the Codebook’s', async () => {
    roster.value = [person(1, 'Ana'), person(2, 'Ben')]
    openOnTheCode()
    const hidden = await screen.findByRole('button', { name: 'Colleagues hidden' })
    const blocked = await compareItem()
    expect(blocked).toHaveAttribute('aria-disabled', 'true')
    fireEvent.keyDown(blocked, { key: 'Escape' })

    fireEvent.click(hidden)
    fireEvent.click(await screen.findByRole('button', { name: 'Reveal' }))
    expect(await screen.findByRole('button', { name: 'Colleagues shown' })).toBeInTheDocument()
    expect(reveal).toHaveBeenCalledExactlyOnceWith(1, { surface: 'codebook' })
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
    expect(await compareItem()).not.toHaveAttribute('aria-disabled')
  })

  it.each([
    ['one person', [person(1, 'Ana')]],
    ['one person and a model, who is no colleague', [person(1, 'Ana'), machine(3, 'Model')]],
  ])('is not offered to %s', async (_who, coders) => {
    roster.value = coders
    openOnTheCode()
    expect(await compareItem()).not.toHaveAttribute('aria-disabled')
    // By text: the open menu hides the rest of the page from a query by role.
    expect(screen.queryByText(/^Colleagues (hidden|shown)$/)).toBeNull()
  })
})
