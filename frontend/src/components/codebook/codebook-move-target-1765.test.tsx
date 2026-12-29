/**
 * #1765 (AL-32, AL-33) — the Codebook offers a move or a hide only where it would act.
 *
 * AL-32: *Move to…* (the action bar, `M`, the node menu) entered a targeting mode whose only
 * targets are categories — with none, the bar read "Click a category to move 1 code" over a tree
 * with nothing to click. `analyzeSelection.canMove` now needs a category the selection would move
 * into. AL-33: *Hide all codes in {category}* was offered on an empty category and changed nothing.
 *
 * Each negative case has its positive twin, so a rule that passed by never offering the act fails.
 * The page-wide Esc (the bar's "Esc to cancel") is driven live: selecting SVG tree nodes needs a
 * browser.
 */
import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, cleanup } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import type { CodebookTreeResponse, CodebookCategoryNode, CodebookCodeNode } from '@/lib/api'
import { analyzeSelection, codesToHideInCategory } from './codebook-selection'
import CodebookNodeMenu from './CodebookNodeMenu'

const code = (id: number, extra: Partial<CodebookCodeNode> = {}): CodebookCodeNode => ({
  id, name: `Code ${id}`, is_universal: false, segment_count: 1, source_count: 1, source_keys: [],
  ...extra,
} as unknown as CodebookCodeNode)

const category = (id: number, codes: CodebookCodeNode[], children: CodebookCategoryNode[] = []): CodebookCategoryNode => ({
  id, name: `Cat ${id}`, color: null, display_order: id, parent_id: null, depth: 0, created_at: null,
  code_count: codes.length, total_code_count: codes.length, total_segments: 0, total_sources: 0,
  children, codes,
})

const tree = (cats: CodebookCategoryNode[], uncategorized: CodebookCodeNode[] = []): CodebookTreeResponse => ({
  universal_codes: [], tree: cats, uncategorized_codes: uncategorized,
} as unknown as CodebookTreeResponse)

describe('#1765 AL-32 — Move to… needs a category to move into', () => {
  it('a code, and no category in the codebook: no move', () => {
    const a = analyzeSelection(new Set(['code-1']), tree([], [code(1), code(2)]))
    expect(a.canMove).toBe(false)
  })

  it('positive: a code and a category it is not in — the move is offered', () => {
    const a = analyzeSelection(new Set(['code-1']), tree([category(10, [])], [code(1)]))
    expect(a.canMove).toBe(true)
  })

  it('a code already in the ONLY category: nothing it would move into', () => {
    const a = analyzeSelection(new Set(['code-1']), tree([category(10, [code(1)])]))
    expect(a.canMove).toBe(false)
  })

  it('positive: two codes, one already in the only category — the other would move', () => {
    const a = analyzeSelection(new Set(['code-1', 'code-2']), tree([category(10, [code(1)])], [code(2)]))
    expect(a.canMove).toBe(true)
  })

  it('a category selected, and no other category: nothing to nest it into', () => {
    const a = analyzeSelection(new Set(['cat-10']), tree([category(10, [code(1)])]))
    expect(a.canMove).toBe(false)
  })

  it('positive: a category and another category — the move is offered', () => {
    const a = analyzeSelection(new Set(['cat-10']), tree([category(10, []), category(11, [])]))
    expect(a.canMove).toBe(true)
  })

  it('a category whose only other category is its own PARENT: nothing it would move into', () => {
    const child = { ...category(11, []), parent_id: 10 }
    const a = analyzeSelection(new Set(['cat-11']), tree([category(10, [], [child])]))
    expect(a.canMove).toBe(false)
  })

  it('a category whose only other category is its own CHILD: the server refuses that, so no move', () => {
    const child = { ...category(11, []), parent_id: 10 }
    const a = analyzeSelection(new Set(['cat-10']), tree([category(10, [], [child])]))
    expect(a.canMove).toBe(false)
  })

  it('positive: a nested category and a sibling elsewhere — offered', () => {
    const child = { ...category(11, []), parent_id: 10 }
    const a = analyzeSelection(new Set(['cat-11']), tree([category(10, [], [child]), category(12, [])]))
    expect(a.canMove).toBe(true)
  })

  it('a universal code alone never moves, even with categories', () => {
    const a = analyzeSelection(new Set(['code-1']), tree([category(10, [])], [code(1, { is_universal: true })]))
    expect(a.canMove).toBe(false)
  })

  it('the DIRECT move (a category selected with codes) keeps its named target, the only category included', () => {
    const a = analyzeSelection(new Set(['cat-10', 'code-1']), tree([category(10, [])], [code(1)]))
    expect(a.targetCategory?.id).toBe(10)
    expect(a.canMove).toBe(true)
  })
})

describe('#1765 AL-33 — Hide all codes in a category is offered only when it would hide one', () => {
  afterEach(cleanup)

  const renderMenu = (t: CodebookTreeResponse, nodeId: string, hidden: ReadonlySet<number> = new Set()) => render(
    <CodebookNodeMenu
      x={0} y={0} nodeId={nodeId}
      analysis={analyzeSelection(new Set(), t)}
      treeData={t}
      hiddenCodeIds={hidden}
      onMove={vi.fn()} onDirectMove={vi.fn()} onMerge={vi.fn()} onMergeCategories={vi.fn()}
      onGroupInto={vi.fn()} onHide={vi.fn()} onHideCategoryDescendants={vi.fn()}
      onSelectAllInCategory={vi.fn()} onViewSegments={vi.fn()} onCompareScores={vi.fn()} compareHidden={false} onEditCode={vi.fn()} onViewInPeek={vi.fn()} onClose={vi.fn()}
    />,
  )

  it('an empty category: no Hide all codes', () => {
    renderMenu(tree([category(10, [])]), 'cat-10')
    expect(screen.queryByText(/Hide all codes in/)).not.toBeInTheDocument()
  })

  it('positive: a category with a code — offered', () => {
    renderMenu(tree([category(10, [code(1)])]), 'cat-10')
    expect(screen.getByText(/Hide all codes in Cat 10/)).toBeInTheDocument()
  })

  it('a category whose every code is hidden ALREADY: not offered (the press changed nothing, and its Undo un-hid them)', () => {
    renderMenu(tree([category(10, [code(1), code(2)])]), 'cat-10', new Set([1, 2]))
    expect(screen.queryByText(/Hide all codes in/)).not.toBeInTheDocument()
  })

  it('positive: one of its codes still shown — offered', () => {
    renderMenu(tree([category(10, [code(1), code(2)])]), 'cat-10', new Set([1]))
    expect(screen.getByText(/Hide all codes in Cat 10/)).toBeInTheDocument()
    expect(codesToHideInCategory(10, tree([category(10, [code(1), code(2)])]), new Set([1]))).toEqual([2])
  })

  it('positive: a category whose code sits in a SUBcategory — offered (the handler hides descendants)', () => {
    renderMenu(tree([category(10, [], [category(11, [code(1)])])]), 'cat-10')
    expect(screen.getByText(/Hide all codes in Cat 10/)).toBeInTheDocument()
  })
})
