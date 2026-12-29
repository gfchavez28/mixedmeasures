import type { CodebookTreeResponse, CodebookCategoryNode, CodebookCodeNode } from '@/lib/api'

// ── Node ID parsing helpers ─────────────────────────────────────────────────

/** Parse a multi-select node ID (e.g. "code-42") to its numeric ID, or null if invalid. */
export function parseCodeNodeId(nodeId: string): number | null {
  if (!nodeId.startsWith('code-')) return null
  const n = Number(nodeId.slice(5))
  return Number.isFinite(n) ? n : null
}

/** Parse a category node ID (e.g. "cat-7") to its numeric ID, or null if invalid. */
export function parseCatNodeId(nodeId: string): number | null {
  if (!nodeId.startsWith('cat-')) return null
  const n = Number(nodeId.slice(4))
  return Number.isFinite(n) ? n : null
}

/** The tree node a side-panel selection (`"code:42"`, `"cat:7"`) names. */
export function selectionNodeId(selection: string | null): string | null {
  return selection && /^(code|cat):\d+$/.test(selection) ? selection.replace(':', '-') : null
}

/**
 * The set after a Ctrl/Cmd+click on `nodeId` (#1524). Whatever a plain click selected before it
 * is the first member, as in a file manager. It was left out: two codes looked selected, the
 * bar said "1 code", and *Merge* was not offered.
 */
export function toggledSelection(
  several: ReadonlySet<string>,
  selection: string | null,
  nodeId: string,
): Set<string> {
  const next = new Set(several)
  const first = selectionNodeId(selection)
  if (next.size === 0 && first) next.add(first)
  if (!next.delete(nodeId)) next.add(nodeId)
  return next
}

// ── Types ───────────────────────────────────────────────────────────────────

export interface SelectionAnalysis {
  codes: { id: number; name: string; isUniversal: boolean; segmentCount: number; sourceCount: number; sourceKeys: string[]; categoryId: number | null }[]
  categories: { id: number; name: string }[]
  movableCodes: number[]
  movableCategories: number[]
  targetCategory: { id: number; name: string } | null
  canMove: boolean
  canMerge: boolean
  canMergeCategories: boolean
  canGroupInto: boolean
  groupContext: 'codes' | 'categories' | 'mixed'
  moveLabel: string
  mergeLabel: string
  mergeCategoriesLabel: string
  summary: string
}

const EMPTY_ANALYSIS: SelectionAnalysis = {
  codes: [],
  categories: [],
  movableCodes: [],
  movableCategories: [],
  targetCategory: null,
  canMove: false,
  canMerge: false,
  canMergeCategories: false,
  canGroupInto: false,
  groupContext: 'codes',
  moveLabel: '',
  mergeLabel: '',
  mergeCategoriesLabel: '',
  summary: '',
}

export function analyzeSelection(
  multiSelect: Set<string>,
  treeData: CodebookTreeResponse | undefined,
): SelectionAnalysis {
  if (multiSelect.size === 0 || !treeData) return EMPTY_ANALYSIS

  // Build lookup maps
  const codeMap = new Map<number, CodebookCodeNode & { categoryId: number | null }>()
  const catMap = new Map<number, CodebookCategoryNode>()

  for (const c of treeData.universal_codes) codeMap.set(c.id, { ...c, categoryId: null })
  for (const c of treeData.uncategorized_codes) codeMap.set(c.id, { ...c, categoryId: null })

  function walkTree(nodes: CodebookCategoryNode[]) {
    for (const cat of nodes) {
      catMap.set(cat.id, cat)
      for (const code of cat.codes) codeMap.set(code.id, { ...code, categoryId: cat.id })
      walkTree(cat.children)
    }
  }
  walkTree(treeData.tree)

  // Classify selected items
  const codes: SelectionAnalysis['codes'] = []
  const categories: SelectionAnalysis['categories'] = []

  for (const nodeId of multiSelect) {
    const codeId = parseCodeNodeId(nodeId)
    if (codeId !== null) {
      const c = codeMap.get(codeId)
      if (c) {
        codes.push({
          id: c.id,
          name: c.name,
          isUniversal: c.is_universal,
          segmentCount: c.segment_count,
          sourceCount: c.source_count,
          sourceKeys: c.source_keys ?? [],
          categoryId: c.categoryId,
        })
      }
      continue
    }
    const catId = parseCatNodeId(nodeId)
    if (catId !== null) {
      const cat = catMap.get(catId)
      if (cat) categories.push({ id: cat.id, name: cat.name })
    }
  }

  const movableCodes = codes.filter(c => !c.isUniversal).map(c => c.id)
  const movableCategories = categories.map(c => c.id)
  const targetCategory = categories.length === 1 && codes.length > 0 && movableCodes.length > 0 ? categories[0] : null
  // #1765 (AL-32) — *Move to…* enters a targeting mode whose only targets are CATEGORIES, so
  // it is offered only when one exists that something selected would move into: a category
  // outside the selection, and — for codes alone — one other than where every selected code
  // already sits. With no categories it opened "Click a category to move 1 code" over a tree
  // with nothing to click. A direct move (a category selected with codes) names its target.
  // A selected CATEGORY moves into a category that is neither where it already sits (its
  // parent: the move did nothing and toasted "Moved") nor inside it (its own descendant: the
  // server refuses, 422) — the review's finding; the codes' rule applied to categories.
  const selectedCategoryIds = new Set(movableCategories)
  const descendantsOf = (cat: CodebookCategoryNode, into: Set<number>): Set<number> => {
    for (const child of cat.children) { into.add(child.id); descendantsOf(child, into) }
    return into
  }
  const categoryMoves = movableCategories.map(id => {
    const cat = catMap.get(id)!
    return { parentId: cat.parent_id, inside: descendantsOf(cat, new Set()) }
  })
  const hasMoveTarget = [...catMap.keys()].some(catId =>
    !selectedCategoryIds.has(catId)
    && (codes.some(c => !c.isUniversal && c.categoryId !== catId)
      || categoryMoves.some(m => m.parentId !== catId && !m.inside.has(catId))))
  const canMove = targetCategory != null
    || ((movableCodes.length > 0 || movableCategories.length > 0) && hasMoveTarget)
  const canMerge = movableCodes.length >= 2
  const canMergeCategories = categories.length >= 2
  const canGroupInto = (codes.filter(c => !c.isUniversal).length + categories.length) >= 2
  const groupContext: SelectionAnalysis['groupContext'] =
    codes.length > 0 && categories.length > 0 ? 'mixed'
    : categories.length > 0 ? 'categories'
    : 'codes'

  // Labels
  const codePart = codes.length > 0
    ? `${codes.length} code${codes.length !== 1 ? 's' : ''}`
    : ''
  const catPart = categories.length > 0
    ? `${categories.length} categor${categories.length !== 1 ? 'ies' : 'y'}`
    : ''
  const summary = [codePart, catPart].filter(Boolean).join(' + ')

  const moveLabel = targetCategory
    ? `Move to ${targetCategory.name}`
    : 'Move to\u2026'

  const mergeLabel = canMerge
    ? `Merge ${movableCodes.length} codes`
    : ''

  const mergeCategoriesLabel = canMergeCategories
    ? `Merge ${categories.length} categories`
    : ''

  return {
    codes,
    categories,
    movableCodes,
    movableCategories,
    targetCategory,
    canMove,
    canMerge,
    canMergeCategories,
    canGroupInto,
    groupContext,
    moveLabel,
    mergeLabel,
    mergeCategoriesLabel,
    summary,
  }
}

/** Collect all code node IDs belonging to a category (direct codes only) */
export function collectCategoryCodeIds(
  categoryId: number,
  treeData: CodebookTreeResponse,
): string[] {
  const ids: string[] = []
  function walk(nodes: CodebookCategoryNode[]) {
    for (const cat of nodes) {
      if (cat.id === categoryId) {
        for (const code of cat.codes) ids.push(`code-${code.id}`)
        return true
      }
      if (walk(cat.children)) return true
    }
    return false
  }
  walk(treeData.tree)
  return ids
}

/**
 * #1765 (AL-33) — the codes *Hide all codes in {category}* would hide: its descendant codes
 * not hidden ALREADY. The one answer for the menu (offered only when this is non-empty) and the
 * handler (which hides these, counts these in its toast, and undoes only these — an Undo over
 * every descendant un-hid codes the researcher had hidden before).
 */
export function codesToHideInCategory(
  categoryId: number,
  treeData: CodebookTreeResponse,
  hiddenCodeIds: ReadonlySet<number>,
): number[] {
  return collectDescendantCodeNumericIds(categoryId, treeData).filter(id => !hiddenCodeIds.has(id))
}

/** Collect numeric IDs of ALL descendant codes in a category (recursive through subcategories) */
export function collectDescendantCodeNumericIds(
  categoryId: number,
  treeData: CodebookTreeResponse,
): number[] {
  const ids: number[] = []
  function findAndCollect(nodes: CodebookCategoryNode[]): boolean {
    for (const cat of nodes) {
      if (cat.id === categoryId) {
        collectAll(cat)
        return true
      }
      if (findAndCollect(cat.children)) return true
    }
    return false
  }
  function collectAll(cat: CodebookCategoryNode) {
    for (const code of cat.codes) ids.push(code.id)
    for (const child of cat.children) collectAll(child)
  }
  findAndCollect(treeData.tree)
  return ids
}
