/**
 * #2271 (a) — on every row of the codebook slide-out *No description*, *Deactivate code*, *Move up* and
 * *Move down* were the whole name, beside *Rename …* and *Change color for …*, which name the code; a
 * category's *Move category up* named no category either. Held as a POPULATION: no two buttons of the panel
 * may have one name, so a new row button that names no row fails here.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import '@testing-library/jest-dom/vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router'
import type { Code, CodeCategory } from '@/lib/api'

const api = vi.hoisted(() => ({ codes: [] as unknown[], categories: [] as unknown[] }))
vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api')>()),
  codesApi: { list: async () => ({ codes: api.codes, total: api.codes.length }) },
  categoriesApi: { list: async () => ({ categories: api.categories, total: api.categories.length }) },
}))

import CodebookSlideOut from './CodebookSlideOut'
import CodebookGuardProvider from './codebook/CodebookGuardProvider'

afterEach(cleanup)

const category = (id: number, name: string) =>
  ({ id, project_id: 1, name, color: null, display_order: id, parent_id: null }) as unknown as CodeCategory
const code = (id: number, name: string, over: Partial<Code> = {}): Code => ({
  id, project_id: 1, numeric_id: id, name, description: null, color: null, is_universal: false, is_active: true,
  created_at: '', updated_at: '', usage_count: 0, category_id: null, category_name: null, category_color: null,
  category_order: null, ...over,
})

describe('#2271 (a) — a row button of the codebook slide-out says which row', () => {
  it('🔴 no two buttons have one name, and a row’s begin with their own words', async () => {
    api.categories = [category(1, 'Pay'), category(2, 'Fairness')]
    api.codes = [
      code(10, 'Unclear', { is_universal: true }),
      code(11, 'Trust', { category_id: 1, category_name: 'Pay', category_order: 0 }),
      code(12, 'Workload', { category_id: 1, category_name: 'Pay', category_order: 1, description: 'Too much to do' }),
      code(13, 'Equity', { category_id: 2, category_name: 'Fairness', category_order: 0, is_active: false }),
      code(14, 'Loose end'),
    ]
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <MemoryRouter><CodebookGuardProvider frozen={false}><CodebookSlideOut projectId={1} onClose={vi.fn()} /></CodebookGuardProvider></MemoryRouter>
      </QueryClientProvider>,
    )
    await screen.findByText('Trust')
    const names = screen.getAllByRole('button').map(b => b.getAttribute('aria-label') ?? b.textContent)
    expect(names).toEqual(expect.arrayContaining([  // the scan can see the rows, and these are theirs
      'No description, Trust', 'Too much to do, Workload', 'Deactivate code Trust', 'Activate code Equity',
      'Move up, Workload', 'Move down, Workload', 'Move category up, Fairness', 'Move category down, Pay',
    ]))
    expect(names.filter((n, i) => names.indexOf(n) !== i)).toEqual([])
  })
})
