/** Row 62, D407 — the two doors from a code to its comparison: the panel's *Analyze* and the
 *  code's right-click menu. One label, one set of reasons, and a blocked item that says why. */
import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { CodebookTreeResponse } from '@/lib/api'

vi.mock('@/lib/api', () => ({
  codesApi: { update: vi.fn() }, categoriesApi: { update: vi.fn(), delete: vi.fn() },
  codeAnalysisApi: { segmentsWithContext: () => Promise.resolve({ conversations: [] }) },
  memosApi: { list: () => Promise.resolve({ memos: [] }) },
}))
vi.mock('@/hooks/useBlindMode', () => ({ useBlindMode: () => ({ blind: false, withholding: false, settled: true }) }))
vi.mock('@/lib/auth-context', () => ({ useAuth: () => ({ user: { id: 1 } }) }))
vi.mock('@/layouts/ProjectLayout', () => ({ useProjectLayout: () => ({ openMemos: vi.fn(), openCodebook: vi.fn() }) }))
vi.mock('sonner', () => ({ toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() }) }))

import CodebookNodeMenu from './CodebookNodeMenu'
import CodebookPeekPanel from './CodebookPeekPanel'
import { analyzeSelection } from './codebook-selection'

const code = (over: object) => ({
  id: 5, numeric_id: 4, name: 'Trust', description: null, color: null, is_active: true, is_universal: false,
  segment_count: 3, source_count: 2, excerpt_count: 0, category_id: null, ...over,
})
const treeOf = (c: ReturnType<typeof code>) => ({
  tree: [], universal_codes: c.is_universal ? [c] : [], uncategorized_codes: c.is_universal ? [] : [c],
}) as unknown as CodebookTreeResponse

const compare = vi.fn()
function panel(over: object = {}, hidden = false) {
  render(
    <QueryClientProvider client={new QueryClient()}><MemoryRouter>
      <CodebookPeekPanel projectId={1} selection="code:5" treeData={treeOf(code(over))} onSelect={() => {}} onClose={() => {}}
        onCompareScores={compare} compareHidden={hidden} onEditCode={vi.fn()} descriptionDrafts={new Map()} />
    </MemoryRouter></QueryClientProvider>)
  fireEvent.keyDown(screen.getByRole('button', { name: 'Analyze' }), { key: 'Enter' })
}
function menu(over: object = {}, hidden = false) {
  const tree = treeOf(code(over))
  render(<CodebookNodeMenu x={0} y={0} nodeId="code-5" analysis={analyzeSelection(new Set(['code-5']), tree)}
    treeData={tree} hiddenCodeIds={new Set()} onMove={vi.fn()} onDirectMove={vi.fn()} onMerge={vi.fn()}
    onMergeCategories={vi.fn()} onGroupInto={vi.fn()} onHide={vi.fn()} onHideCategoryDescendants={vi.fn()}
    onSelectAllInCategory={vi.fn()} onViewSegments={vi.fn()} onCompareScores={compare} compareHidden={hidden}
    onEditCode={vi.fn()} onViewInPeek={vi.fn()} onClose={vi.fn()} />)
}
const item = () => screen.getByRole('menuitem', { name: /^Compare scores by this code/ })

afterEach(() => { cleanup(); vi.clearAllMocks() })

describe.each([['the Analyze menu', panel], ['the right-click menu', menu]])('%s', (_name, open) => {
  it('goes to the comparison once per press', () => {
    open()
    fireEvent.click(item())
    expect(compare).toHaveBeenCalledTimes(1)
    expect(compare).toHaveBeenCalledWith({ id: 5, name: 'Trust' })
  })
  it.each([
    ['a set-aside code', { is_universal: true }, false, 'this code sets passages aside, so it says nothing about a participant'],
    ['an inactive code', { is_active: false }, false, 'activate this code first'],
    ['a blind viewer', {}, true, 'hidden while blind: it rests on your colleagues’ coding too'],
  ])('does nothing for %s, and says why in its name and on screen', (_case, over, hidden, why) => {
    open(over, hidden)
    expect(item()).toHaveAccessibleName(`Compare scores by this code — ${why}`)
    expect(item()).toHaveAttribute('aria-disabled', 'true')
    expect(item()).toHaveTextContent(`${why}.`)
    fireEvent.click(item())
    fireEvent.keyDown(item(), { key: 'Enter' })
    expect(compare).not.toHaveBeenCalled()
  })
})

it('the right-click menu’s own Enter refuses a blocked item too', () => {
  menu({ is_universal: true })
  const list = screen.getByRole('menu')
  const acting = () => item().classList.contains('bg-mm-surface-hover')      // the item Enter acts on
  for (let i = 0; i < 6 && !acting(); i++) fireEvent.keyDown(list, { key: 'ArrowDown' })
  expect(acting()).toBe(true)
  fireEvent.keyDown(list, { key: 'Enter' })
  expect(compare).not.toHaveBeenCalled()
})

it('a code on no passage has nothing to view, and can still be compared', () => {
  panel({ segment_count: 0 })
  expect(screen.queryByRole('menuitem', { name: /View/ })).toBeNull()
  expect(item()).not.toHaveAttribute('aria-disabled')
})
