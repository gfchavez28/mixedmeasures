/**
 * #1761 LP-9 / LP-10 — the memo pane's focus controls said "Show only" and DIMMED;
 * with the groups collapsed (the default) only the page's pill changed. Driven
 * 2026-11-22 (controls round P3).
 *
 * Decided at the build: focus keeps DIMMING — the Notes pane shares the one focus,
 * and the page's pill reads "Focused: …" — so the names say "Focus on", and the
 * group HEADERS dim too, which makes a focus visible in every state it is offered.
 */
import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, cleanup } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { Memo } from '@/lib/api'

const listMemos = vi.fn()
vi.mock('@/lib/api', async () => {
  const actual = await vi.importActual<typeof import('@/lib/api')>('@/lib/api')
  return {
    ...actual,
    memosApi: { ...actual.memosApi, list: (...a: unknown[]) => listMemos(...a) },
    codesApi: { ...actual.codesApi, list: () => Promise.resolve({ codes: [{ id: 21, name: 'Training adequacy' }] }) },
    conversationsApi: { ...actual.conversationsApi, list: () => Promise.resolve({ conversations: [{ id: 5, name: 'FG – High Gain A' }] }) },
    materialsApi: { ...actual.materialsApi, list: () => Promise.resolve({ collections: [] }) },
  }
})
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }))

import MemosPanelContent from './MemosPanelContent'

afterEach(() => { cleanup(); listMemos.mockReset() })

const memo = (id: number, entity_type: Memo['entity_type'], entity_id: number): Memo => ({
  id, project_id: 1, numeric_id: id, entity_type, entity_id, title: null,
  content: `Memo ${id}`, is_archived: false, created_at: '2026-11-01T10:00:00Z', updated_at: '2026-11-01T10:00:00Z',
})

function renderPane(props: Partial<React.ComponentProps<typeof MemosPanelContent>> = {}) {
  listMemos.mockResolvedValue({ memos: [memo(1, 'project', 1), memo(2, 'code', 21), memo(3, 'conversation', 5)], total: 3 })
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={qc}>
      <MemosPanelContent projectId={1} onFocus={vi.fn()} {...props} />
    </QueryClientProvider>,
  )
}

/** A group's header row — the element the focus style lands on. Its disclosure is the
 *  one control of that name with `aria-expanded` (a filter chip also reads "Project"). */
const headerRow = (label: RegExp) => {
  const disclosures = screen.getAllByRole('button', { name: label }).filter(b => b.hasAttribute('aria-expanded'))
  expect(disclosures).toHaveLength(1)
  return disclosures[0].parentElement as HTMLElement
}

describe('#1761 LP-9 — the group focus control', () => {
  it('is named for what it does: it focuses, it does not "show only"', async () => {
    renderPane()
    expect(await screen.findByRole('button', { name: 'Focus on memos about Training adequacy' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /^Show only/ })).toBeNull()
  })

  it('a focus on one code dims the OTHER groups’ headers while every group is collapsed', async () => {
    renderPane({ focusedType: 'code', focusedEntityId: 21 })
    await screen.findByRole('button', { name: /^Training adequacy/ })
    expect(headerRow(/^Training adequacy/).style.opacity).toBe('')
    expect(headerRow(/^FG – High Gain A/).style.opacity).toBe('0.35')
    expect(headerRow(/^Project/).style.opacity).toBe('0.35')
  })

  it('with no focus, nothing dims (the positive control)', async () => {
    renderPane()
    await screen.findByRole('button', { name: /^Training adequacy/ })
    for (const label of [/^Training adequacy/, /^FG – High Gain A/, /^Project/]) {
      expect(headerRow(label).style.opacity).toBe('')
    }
  })

  it('#1761 LP-12’s other half: a speaker focus from the Notes pane dims every memo group', async () => {
    renderPane({ focusedType: 'speaker', focusedEntityId: 31 })
    await screen.findByRole('button', { name: /^Training adequacy/ })
    expect(headerRow(/^Training adequacy/).style.opacity).toBe('0.35')
  })
})
