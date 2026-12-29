/**
 * ROADMAP row 63 — a memo about a person, in the memos list. Its heading is the person's name,
 * which the server sends (a project can hold too many people to load here), and its filter chip
 * draws: the chip was added before its colour, and the whole page failed to render (driven
 * 2026-12-22).
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { Memo } from '@/lib/api'
import { ENTITY_TYPE_COLORS, ENTITY_TYPE_ICONS, ENTITY_TYPE_LABELS, FILTER_CHIPS } from '@/lib/memo-constants'

const listMemos = vi.fn()
vi.mock('@/lib/api', async () => {
  const actual = await vi.importActual<typeof import('@/lib/api')>('@/lib/api')
  return {
    ...actual,
    memosApi: { ...actual.memosApi, list: (...a: unknown[]) => listMemos(...a) },
    codesApi: { ...actual.codesApi, list: () => Promise.resolve({ codes: [] }) },
    conversationsApi: { ...actual.conversationsApi, list: () => Promise.resolve({ conversations: [] }) },
    materialsApi: { ...actual.materialsApi, list: () => Promise.resolve({ collections: [] }) },
  }
})
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }))

import MemosPanelContent from './MemosPanelContent'

afterEach(() => { cleanup(); listMemos.mockReset() })

const memo = (over: Partial<Memo>): Memo => ({
  id: 1, project_id: 1, numeric_id: 1, entity_type: 'project', entity_id: 1, title: null, content: 'x',
  is_archived: false, created_at: '2026-11-01T10:00:00Z', updated_at: '2026-11-01T10:00:00Z', ...over,
})

function renderPane(memos: Memo[]) {
  listMemos.mockResolvedValue({ memos, total: memos.length })
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemosPanelContent projectId={1} onFocus={vi.fn()} />
    </QueryClientProvider>,
  )
}
const group = (name: RegExp) => screen.queryAllByRole('button', { name }).filter(b => b.hasAttribute('aria-expanded'))

describe('a memo about a person', () => {
  it('is headed by their name, and the Participants chip keeps it and drops the others', async () => {
    renderPane([
      memo({ id: 1, entity_type: 'participant', entity_id: 24, entity_name: 'Principal Rodriguez' }),
      memo({ id: 2 }),
    ])
    await screen.findByRole('button', { name: /^Principal Rodriguez/ })
    expect(screen.queryByText(/#24/)).toBeNull()
    expect(group(/^Project/)).toHaveLength(1)
    fireEvent.click(screen.getByRole('button', { name: 'Participants' }))
    expect(group(/^Principal Rodriguez/)).toHaveLength(1)
    expect(group(/^Project/)).toHaveLength(0)
  })

  it('every filter chip names a type that has a label, an icon and a colour', () => {
    const types = FILTER_CHIPS.map(c => c.value).filter(v => v !== 'all')
    expect(types).toContain('participant')
    for (const type of types) {
      expect(ENTITY_TYPE_LABELS[type], type).toBeTruthy()
      expect(ENTITY_TYPE_ICONS[type], type).toBeTruthy()
      expect(ENTITY_TYPE_COLORS[type], type).toBeTruthy()
    }
  })
})
