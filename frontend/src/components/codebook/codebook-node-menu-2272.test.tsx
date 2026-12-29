/**
 * #2272 (c) — the Codebook tree's node menu, once the menu key can open it: its arrows moved a highlight that
 * was only drawn, and closing it left the keyboard on nothing, so the tree had to be found again by Tab.
 */
import { StrictMode, useState } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import type { CodebookTreeResponse } from '@/lib/api'
import CodebookNodeMenu from './CodebookNodeMenu'
import { analyzeSelection } from './codebook-selection'

afterEach(cleanup)

const TREE = {
  tree: [], universal_codes: [],
  uncategorized_codes: [{
    id: 5, name: 'Trust', numeric_id: 4, description: null, color: null, is_universal: false, is_active: true, category_id: null,
    segment_count: 0, source_count: 0, source_keys: [], excerpt_count: 0,
  }],
} as unknown as CodebookTreeResponse

/** The page as far as the menu goes: something that opens it, and an item that puts the keyboard elsewhere. */
function Page() {
  const [open, setOpen] = useState(false)
  const none = vi.fn()
  return (
    <>
      <div role="tree" aria-label="Codebook tree" tabIndex={0} onContextMenu={() => setOpen(true)} />
      <input aria-label="The name" />
      {open && (
        <CodebookNodeMenu x={0} y={0} nodeId="code-5" treeData={TREE} hiddenCodeIds={new Set()}
          analysis={analyzeSelection(new Set(['code-5']), TREE)} compareHidden={false}
          onEditCode={() => screen.getByRole('textbox', { name: 'The name' }).focus()}
          onMove={none} onDirectMove={none} onMerge={none} onMergeCategories={none} onGroupInto={none} onHide={none}
          onHideCategoryDescendants={none} onSelectAllInCategory={none} onViewSegments={none} onCompareScores={none}
          onViewInPeek={none} onClose={() => setOpen(false)} />
      )}
    </>
  )
}

const tree = () => screen.getByRole('tree')
const menu = () => screen.getByRole('menu')
/** As the app runs in development: StrictMode mounts every effect twice. */
function openMenu() {
  render(<StrictMode><Page /></StrictMode>)
  tree().focus()
  fireEvent.contextMenu(tree())
  expect(menu()).toHaveFocus()
}
const current = () => document.getElementById(menu().getAttribute('aria-activedescendant') ?? '')
const press = (key: string) => fireEvent.keyDown(menu(), { key })

describe('#2272 (c) — the node menu by keyboard', () => {
  it('🔴 says which item its arrows are on, past a divider too', () => {
    openMenu()
    const items = screen.getAllByRole('menuitem')
    expect(items.length).toBeGreaterThan(2)
    for (const item of items) {
      expect(current()).toBe(item)
      press('ArrowDown')
    }
    press('Home')
    expect(current()).toBe(items[0])
  })

  it('🔴 Escape gives the keyboard back to the tree, so the next press opens it again', () => {
    openMenu()
    press('Escape')
    expect(screen.queryByRole('menu')).toBeNull()
    expect(tree()).toHaveFocus()
    fireEvent.contextMenu(tree())
    expect(menu()).toHaveFocus()
  })

  it('an item that puts the keyboard somewhere keeps it there', () => {
    openMenu()
    fireEvent.click(screen.getByRole('menuitem', { name: 'Rename…' }))
    expect(screen.queryByRole('menu')).toBeNull()
    expect(screen.getByRole('textbox', { name: 'The name' })).toHaveFocus()
  })
})
