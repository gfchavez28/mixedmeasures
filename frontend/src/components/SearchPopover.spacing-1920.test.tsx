/**
 * #1920 — Cmd+K's survey-answer results: the server now finds an answer by a phrase
 * that crosses a line break, and the result line must SHOW that match, marked. With
 * the raw answer, the snippet found no match and printed the answer's opening, so the
 * found words were cut off and nothing was marked.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router'

const api = vi.hoisted(() => ({ search: vi.fn() }))
vi.mock('@/lib/api', async () => {
  const actual = await vi.importActual<typeof import('@/lib/api')>('@/lib/api')
  return { ...actual, searchApi: { ...actual.searchApi, search: api.search, searchFullType: api.search } }
})
vi.mock('@/lib/auth-context', () => ({ useAuth: () => ({ user: { id: 1, username: 'Ada' }, refreshAuth: vi.fn() }) }))

import SearchPopover from './SearchPopover'

afterEach(() => { cleanup(); api.search.mockReset() })

const ANSWER =
  'We met every Tuesday for most of the year, and the early sessions were mostly about ' +
  'getting to know each other and the program.\n\nThe staff were helpful and kind every week.'

function renderSearch() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter><SearchPopover projectId={1} open onClose={() => {}} /></MemoryRouter>
    </QueryClientProvider>,
  )
}

describe('#1920 — an answer found across a line break shows its match', () => {
  it('🔴 the result line holds the phrase, marked', async () => {
    api.search.mockResolvedValue({
      text: {
        count: 1,
        items: [{
          id: 41, value_text: ANSWER, column_name: 'Q1', column_id: 7, row_identifier: 'R01',
          is_quoted: false, applied_code_count: 0, dataset_id: 3, dataset_name: 'Survey', row_id: 12,
        }],
      },
    })
    renderSearch()
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'the program. The staff' } })
    const mark = await waitFor(() => {
      const found = [...document.querySelectorAll('mark')].find(m => m.textContent === 'the program. The staff')
      expect(found).toBeTruthy()
      return found!
    })
    expect(mark.closest('p')?.textContent).toContain('...')
  })
})
