/**
 * #2274 — the Codebook page's side panel outlives the code it shows. One description box served them all, so
 * the words typed for one code stood in it over the next, and *Save* wrote them onto that one. The rating-scale
 * window did the same when the browser's Back changed the code under it.
 *
 * The whole page is rendered: who HOLDS the words (the page, not the panel) is half of the fix.
 */
import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter, useNavigate } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const update = vi.hoisted(() => vi.fn())

vi.mock('@/lib/api', async () => {
  const actual = await vi.importActual<typeof import('@/lib/api')>('@/lib/api')
  const code = (id: number, name: string, description: string | null) => ({
    id, numeric_id: id, name, description, color: null, is_active: true, is_universal: false,
    segment_count: 0, source_count: 0, excerpt_count: 0, category_id: null, magnitude_scale: null,
  })
  return {
    ...actual,
    authApi: { ...actual.authApi, listCoders: () => Promise.resolve([{ id: 1, username: 'Ana', coder_type: 'human' }]) },
    codesApi: { ...actual.codesApi, update },
    codeVariablesApi: { ...actual.codeVariablesApi, get: () => Promise.resolve({ basis: 'team_decision', coder_id: null }) },
    codebookApi: {
      ...actual.codebookApi,
      tree: () => Promise.resolve({
        universal_codes: [], tree: [], uncategorized_codes: [code(5, 'Trust', 'Whom they rely on'), code(6, 'Pay', null)],
      }),
    },
    conversationsApi: { ...actual.conversationsApi, list: () => Promise.resolve({ conversations: [], total: 0 }) },
    memosApi: { ...actual.memosApi, list: () => Promise.resolve({ memos: [] }) },
    projectsApi: { ...actual.projectsApi, get: () => Promise.resolve({ id: 1, name: 'P', codebook_frozen_at: null }) },
    textCodingApi: { ...actual.textCodingApi, columns: () => Promise.resolve({ columns: [] }) },
  }
})
// The drawing measures itself, which jsdom cannot; two buttons stand for its nodes.
vi.mock('@/components/codebook/CodebookTreeView', () => ({
  default: ({ onSelect }: { onSelect: (sel: string | null) => void }) => (
    <>
      <button onClick={() => onSelect('code:5')}>pick Trust</button>
      <button onClick={() => onSelect('code:6')}>pick Pay</button>
    </>
  ),
}))
vi.mock('@/lib/auth-context', () => ({ useAuth: () => ({ user: { id: 1, username: 'Ana' } }) }))
vi.mock('@/layouts/ProjectLayout', () => ({
  useProjectLayout: () => ({
    projectId: 1, project: { id: 1, name: 'P', codebook_frozen_at: null }, openMemos: vi.fn(), openCodebook: vi.fn(),
  }),
}))

import CodebookView from './CodebookView'

/** The browser's own button, which a modal window does not cover. */
function BrowserBack() {
  const navigate = useNavigate()
  return <button onClick={() => navigate(-1)}>browser Back</button>
}
const at = (id: number) => `/projects/1/analysis/codebook?sel=code:${id}`

async function openOnTrust() {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={[at(6), at(5)]}><BrowserBack /><CodebookView /></MemoryRouter>
    </QueryClientProvider>,
  )
  await panelOf('Trust')
}
const panelOf = (name: string) => screen.findByRole('heading', { name })
async function pick(name: 'Trust' | 'Pay') {
  const node = screen.getByRole('button', { name: `pick ${name}` })
  node.focus()
  fireEvent.click(node)
  await panelOf(name)
}
const box = () => screen.queryByRole('textbox', { name: 'Code description' })
const type = (words: string) => fireEvent.change(box()!, { target: { value: words } })
const press = (name: string) => fireEvent.click(screen.getByRole('button', { name }))

beforeEach(() => {
  update.mockReset().mockResolvedValue({})
  const store: Record<string, string> = {}
  Object.defineProperty(window, 'localStorage', {
    configurable: true,
    value: {
      getItem: (k: string) => store[k] ?? null,
      setItem: (k: string, v: string) => { store[k] = String(v) },
      removeItem: (k: string) => { delete store[k] },
    },
  })
})
afterEach(cleanup)

describe('#2274 — a description half typed belongs to its own code', () => {
  it('🔴 another code shows its own description, and the words wait for theirs and are saved there', async () => {
    await openOnTrust()
    press('Whom they rely on')
    type('Whom they turn to')

    await pick('Pay')
    expect(box()).toBeNull()
    expect(screen.getByRole('button', { name: 'Click to add description...' })).toBeInTheDocument()

    await pick('Trust')
    expect(box()).toHaveValue('Whom they turn to')
    // The keyboard is where the code was chosen; a box that comes back does not take it.
    expect(screen.getByRole('button', { name: 'pick Trust' })).toHaveFocus()
    press('Save')
    await waitFor(() => expect(update).toHaveBeenCalledExactlyOnceWith(1, 5, { description: 'Whom they turn to' }))

    // Saved, so there is nothing left to bring back.
    await pick('Pay')
    await pick('Trust')
    expect(box()).toBeNull()
  })

  it('🔴 two codes keep two texts, an emptied one included', async () => {
    await openOnTrust()
    press('Whom they rely on')
    type('')
    await pick('Pay')
    press('Click to add description...')
    type('What they are paid')
    await pick('Trust')
    expect(box()).toHaveValue('')
    await pick('Pay')
    expect(box()).toHaveValue('What they are paid')
  })

  it('🔴 the words outlive the panel, which closes with its X', async () => {
    await openOnTrust()
    press('Whom they rely on')
    type('Whom they turn to')
    press('Close detail panel')
    await waitFor(() => expect(screen.queryByRole('heading', { name: 'Trust' })).toBeNull())
    await pick('Trust')
    expect(box()).toHaveValue('Whom they turn to')
  })

  it.each([
    ['opened and left as it was', () => {}],
    ['changed and changed back', () => { type('x'); type('Whom they rely on') }],
    ['cancelled', () => { type('x'); press('Cancel') }],
  ])('a box %s is not waiting when its code is chosen again', async (_how, leaveIt) => {
    await openOnTrust()
    press('Whom they rely on')
    expect(box()).toHaveFocus()
    leaveIt()
    await pick('Pay')
    await pick('Trust')
    expect(box()).toBeNull()
    expect(screen.getByRole('button', { name: 'Whom they rely on' })).toBeInTheDocument()
    expect(update).not.toHaveBeenCalled()
  })

  it('🔴 the rating-scale window closes when Back changes the code under it', async () => {
    await openOnTrust()
    fireEvent.click(screen.getByRole('button', { name: /^Add rating scale/ }))
    expect(await screen.findByRole('dialog', { name: 'Rating scale — Trust' })).toBeInTheDocument()
    fireEvent.click(screen.getByText('browser Back'))
    await panelOf('Pay')
    expect(screen.queryByRole('dialog')).toBeNull()
    // Closed, not only out of sight: its code can be chosen again without the window coming with it.
    await pick('Trust')
    expect(screen.queryByRole('dialog')).toBeNull()
  })
})
