/**
 * #2272 (a) — in the Codebook page's panel a code's description was a `<p onClick>`: no role, no Tab stop,
 * so no keyboard could add or change one there. It is a button, and *Save* and *Cancel*, which go with the
 * box they close, give the keyboard back to it.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router'
import type { CodebookTreeResponse } from '@/lib/api'

const update = vi.hoisted(() => vi.fn())
vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api')>()),
  codesApi: { update },
  memosApi: { list: async () => ({ memos: [] }) },
}))
vi.mock('@/hooks/useBlindMode', () => ({ useBlindMode: () => ({ blind: false, withholding: false, settled: true }) }))
vi.mock('@/lib/auth-context', () => ({ useAuth: () => ({ user: { id: 1 } }) }))
vi.mock('@/layouts/ProjectLayout', () => ({ useProjectLayout: () => ({ openMemos: vi.fn(), openCodebook: vi.fn() }) }))

import CodebookGuardProvider from './CodebookGuardProvider'
import CodebookPeekPanel from './CodebookPeekPanel'

function show(description: string | null) {
  const code = {
    id: 5, project_id: 1, numeric_id: 4, name: 'Trust', description, color: null, is_universal: false, is_active: true,
    category_id: null, usage_count: 0, segment_count: 0, source_count: 0, source_keys: [], excerpt_count: 0,
  }
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter>
        <CodebookGuardProvider frozen={false}>
          <CodebookPeekPanel projectId={1} selection="code:5" onSelect={vi.fn()} onClose={vi.fn()} onCompareScores={vi.fn()}
            compareHidden={false} onEditCode={vi.fn()} descriptionDrafts={new Map()}
            treeData={{ tree: [], universal_codes: [], uncategorized_codes: [code] } as unknown as CodebookTreeResponse} />
        </CodebookGuardProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  )
}
const box = () => screen.queryByRole('textbox', { name: 'Code description' })

beforeEach(() => { update.mockReset().mockResolvedValue({}) })
afterEach(cleanup)

describe('#2272 (a) — a code’s description in the Codebook’s panel', () => {
  it('🔴 is a button in the Tab order; Cancel gives the keyboard back to it and saves nothing', () => {
    show(null)
    const add = screen.getByRole('button', { name: 'Click to add description...' })
    expect(add.tabIndex).toBe(0)
    fireEvent.click(add)
    expect(box()).toHaveFocus()
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(box()).toBeNull()
    expect(screen.getByRole('button', { name: 'Click to add description...' })).toHaveFocus()
    expect(update).not.toHaveBeenCalled()
  })

  it('🔴 Save does too, at once, though the save is still out', async () => {
    update.mockReturnValue(new Promise(() => {}))
    show('What they rely on')
    const edit = screen.getByRole('button', { name: 'What they rely on' })
    expect(edit).toHaveAccessibleDescription('Click to edit description')
    fireEvent.click(edit)
    fireEvent.change(box()!, { target: { value: 'Whom they rely on' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(screen.getByRole('button', { name: 'What they rely on' })).toHaveFocus()
    await waitFor(() => expect(update).toHaveBeenCalledExactlyOnceWith(1, 5, { description: 'Whom they rely on' }))
  })
})
