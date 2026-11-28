/**
 * #1758 (AL-26) — the *Codes* section lists the codes a quote carries; with none, the section
 * goes, unless *Uncoded excerpts* is hidden — a hide must stay undoable where it was made.
 */
import { describe, it, expect, afterEach, vi } from 'vitest'
import { render, screen, cleanup } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import QuoteBoardFilters from './QuoteBoardFilters'
import type { Code } from '@/lib/api'

const CODE = {
  id: 1, project_id: 1, numeric_id: 1, name: 'Barrier noted', description: null, color: null,
  is_universal: false, is_active: true, created_at: '', updated_at: '',
  usage_count: 0, category_id: null, category_name: null, category_color: null, category_order: null,
} as unknown as Code

function renderFilters(codes: Code[], hideUncoded: boolean) {
  return render(
    <QuoteBoardFilters
      codes={codes} categories={[]} conversations={[]} textColumns={[]}
      hiddenCodeIds={new Set()} hideUncoded={hideUncoded}
      hiddenConversationIds={new Set()} hiddenTextColumnIds={new Set()}
      onHiddenCodeIdsChange={vi.fn()} onHideUncodedChange={vi.fn()}
      onHiddenConversationIdsChange={vi.fn()} onHiddenTextColumnIdsChange={vi.fn()}
      onClearAll={vi.fn()} hasActiveFilters={hideUncoded}
    />,
  )
}

afterEach(cleanup)

describe('#1758 — Hide from Board › Codes', () => {
  it('lists the codes it is given beside Uncoded excerpts', () => {
    renderFilters([CODE], false)
    expect(screen.getByRole('checkbox', { name: 'Uncoded excerpts' })).toBeInTheDocument()
    expect(screen.getByRole('checkbox', { name: 'Barrier noted' })).toBeInTheDocument()
  })

  it('has no Codes section when no quote carries a code', () => {
    renderFilters([], false)
    expect(screen.queryByRole('checkbox', { name: 'Uncoded excerpts' })).not.toBeInTheDocument()
  })

  it('keeps Uncoded excerpts while it is hidden, so the hide can be undone', () => {
    renderFilters([], true)
    expect(screen.getByRole('checkbox', { name: 'Uncoded excerpts' })).toBeChecked()
  })
})
