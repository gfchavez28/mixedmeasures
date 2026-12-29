import { useEffect, useRef, useCallback, useState, useMemo } from 'react'
import { FolderInput, Merge, EyeOff, ExternalLink, Eye, CheckSquare, FolderPlus, Pencil, Scale, Trash2 } from 'lucide-react'
import { offersDelete, offersRename, type CodeEdit } from '@/lib/code-edit-doors'
import { COMPARE_BY_CODE_LABEL, compareByCodeBlocked } from '@/lib/code-variables'
import { codesToHideInCategory, type SelectionAnalysis } from './codebook-selection'
import type { CodebookTreeResponse, CodebookCategoryNode, CodebookCodeNode } from '@/lib/api'

interface CodebookNodeMenuProps {
  x: number
  y: number
  nodeId: string
  analysis: SelectionAnalysis
  treeData: CodebookTreeResponse
  /** The codes hidden already — REQUIRED, so *Hide all codes in…* can ask what it would hide. */
  hiddenCodeIds: ReadonlySet<number>
  onMove: () => void
  onDirectMove: () => void
  onMerge: () => void
  onMergeCategories: () => void
  onGroupInto: () => void
  onHide: () => void
  onHideCategoryDescendants: (catId: number) => void
  onSelectAllInCategory: (catId: number) => void
  onViewSegments: (codeId: number) => void
  onCompareScores: (code: { id: number; name: string }) => void
  /** A blind viewer may not compare by a code that holds colleagues' coding. */
  compareHidden: boolean
  onEditCode: (kind: CodeEdit, code: { id: number; name: string }) => void
  onViewInPeek: (nodeId: string) => void
  onClose: () => void
}

interface MenuItem {
  key: string
  label: string
  icon: React.ReactNode
  action: () => void
  danger?: boolean
  disabled?: boolean
  /** Why it cannot act here: it stays reachable, its name says so, and a press does nothing. */
  blockedReason?: string | null
}

/** One node menu is open at a time. */
const itemDomId = (key: string) => `codebook-node-menu-${key}`

function getCategoryCodeCount(catId: number, treeData: CodebookTreeResponse): number {
  function walk(nodes: CodebookCategoryNode[]): number | null {
    for (const cat of nodes) {
      if (cat.id === catId) return cat.codes.length
      const found = walk(cat.children)
      if (found !== null) return found
    }
    return null
  }
  return walk(treeData.tree) ?? 0
}

function findCode(treeData: CodebookTreeResponse, codeId: number): CodebookCodeNode | null {
  const inCategories = (nodes: CodebookCategoryNode[]): CodebookCodeNode[] =>
    nodes.flatMap(cat => [...cat.codes, ...inCategories(cat.children)])
  return [...treeData.uncategorized_codes, ...treeData.universal_codes, ...inCategories(treeData.tree)]
    .find(c => c.id === codeId) ?? null
}

function getCategoryName(catId: number, treeData: CodebookTreeResponse): string {
  function walk(nodes: CodebookCategoryNode[]): string | null {
    for (const cat of nodes) {
      if (cat.id === catId) return cat.name
      const found = walk(cat.children)
      if (found !== null) return found
    }
    return null
  }
  return walk(treeData.tree) ?? 'category'
}

export default function CodebookNodeMenu({
  x,
  y,
  nodeId,
  analysis,
  treeData,
  hiddenCodeIds,
  onMove,
  onDirectMove,
  onMerge,
  onMergeCategories,
  onGroupInto,
  onHide,
  onHideCategoryDescendants,
  onSelectAllInCategory,
  onViewSegments,
  onCompareScores,
  compareHidden,
  onEditCode,
  onViewInPeek,
  onClose,
}: CodebookNodeMenuProps) {
  const menuRef = useRef<HTMLDivElement>(null)
  const [focusedIdx, setFocusedIdx] = useState(0)
  const [position, setPosition] = useState({ x, y })

  const isCategory = nodeId.startsWith('cat-')
  const isCode = nodeId.startsWith('code-')
  const entityId = Number(nodeId.replace(/^(code|cat)-/, ''))

  // Find if this code has segments
  const codeSegCount = isCode
    ? analysis.codes.find(c => c.id === entityId)?.segmentCount ?? 0
    : 0
  const codeNode = useMemo(() => (isCode ? findCode(treeData, entityId) : null), [isCode, treeData, entityId])

  // Build menu items
  const items = useMemo(() => {
    const result: MenuItem[] = []

    // Move actions
    if (analysis.canMove && analysis.targetCategory) {
      result.push({
        key: 'direct-move',
        label: `Move to ${analysis.targetCategory.name.length > 20 ? analysis.targetCategory.name.slice(0, 19) + '\u2026' : analysis.targetCategory.name}`,
        icon: <FolderInput className="w-3.5 h-3.5" />,
        action: () => { onDirectMove(); onClose() },
      })
    } else if (analysis.canMove) {
      result.push({
        key: 'move',
        label: 'Move to\u2026',
        icon: <FolderInput className="w-3.5 h-3.5" />,
        action: () => { onMove(); onClose() },
      })
    }

    // Merge codes
    if (analysis.canMerge && !analysis.canMergeCategories) {
      result.push({
        key: 'merge',
        label: `Merge ${analysis.movableCodes.length} codes`,
        icon: <Merge className="w-3.5 h-3.5" />,
        action: () => { onMerge(); onClose() },
      })
    }

    // Merge categories
    if (analysis.canMergeCategories) {
      result.push({
        key: 'merge-categories',
        label: `Merge ${analysis.categories.length} categories`,
        icon: <Merge className="w-3.5 h-3.5" />,
        action: () => { onMergeCategories(); onClose() },
      })
    }

    // Group into new category
    if (analysis.canGroupInto) {
      result.push({
        key: 'group-into',
        label: 'Group into new category',
        icon: <FolderPlus className="w-3.5 h-3.5" />,
        action: () => { onGroupInto(); onClose() },
      })
    }

    // Select all in category
    if (isCategory) {
      const count = getCategoryCodeCount(entityId, treeData)
      if (count > 0) {
        result.push({
          key: 'select-all',
          label: `Select all ${count} codes`,
          icon: <CheckSquare className="w-3.5 h-3.5" />,
          action: () => { onSelectAllInCategory(entityId); onClose() },
        })
      }
    }

    // Separator marker
    if (result.length > 0 && (isCode || analysis.codes.length > 0)) {
      result.push({ key: 'sep', label: '', icon: null, action: () => {}, disabled: true })
    }

    // Hide actions
    if (isCode && analysis.codes.length > 0 && !analysis.codes.every(c => c.isUniversal)) {
      result.push({
        key: 'hide',
        label: 'Hide from Codebook',
        icon: <EyeOff className="w-3.5 h-3.5" />,
        action: () => { onHide(); onClose() },
      })
    }

    // #1765 (AL-33) — offered only where it would hide something: the ONE answer the
    // handler hides by (`handleHideCategoryDescendants`), so an empty category — or one whose
    // codes are all hidden already — no longer offers an item whose press changes nothing.
    if (isCategory && codesToHideInCategory(entityId, treeData, hiddenCodeIds).length > 0) {
      const catName = getCategoryName(entityId, treeData)
      result.push({
        key: 'hide-category',
        label: `Hide all codes in ${catName.length > 16 ? catName.slice(0, 15) + '\u2026' : catName}`,
        icon: <EyeOff className="w-3.5 h-3.5" />,
        action: () => { onHideCategoryDescendants(entityId); onClose() },
      })
    }

    if (isCode && codeSegCount > 0) {
      result.push({
        key: 'view-segments',
        label: 'View segments',
        icon: <ExternalLink className="w-3.5 h-3.5" />,
        action: () => { onViewSegments(entityId); onClose() },
      })
    }

    if (codeNode) {
      result.push({
        key: 'compare-scores',
        label: COMPARE_BY_CODE_LABEL,
        icon: <Scale className="w-3.5 h-3.5" />,
        blockedReason: compareByCodeBlocked(codeNode, compareHidden),
        action: () => { onCompareScores({ id: codeNode.id, name: codeNode.name }); onClose() },
      })
    }

    result.push({
      key: 'peek',
      label: 'View in Peek Panel',
      icon: <Eye className="w-3.5 h-3.5" />,
      action: () => { onViewInPeek(nodeId); onClose() },
    })

    // About the ONE code that was clicked, so not offered over a selection of several.
    if (codeNode && analysis.codes.length <= 1) {
      const code = { id: codeNode.id, name: codeNode.name }
      if (offersRename(codeNode)) {
        result.push({
          key: 'rename',
          label: 'Rename\u2026',
          icon: <Pencil className="w-3.5 h-3.5" />,
          action: () => { onEditCode('rename', code); onClose() },
        })
      }
      if (offersDelete(codeNode, codeNode.segment_count)) {
        result.push({
          key: 'delete',
          label: 'Delete\u2026',
          icon: <Trash2 className="w-3.5 h-3.5" />,
          danger: true,
          action: () => { onEditCode('delete', code); onClose() },
        })
      }
    }

    return result
  }, [analysis, isCategory, isCode, entityId, codeSegCount, codeNode, compareHidden, nodeId, treeData, hiddenCodeIds, onDirectMove, onMove, onMerge, onMergeCategories, onGroupInto, onSelectAllInCategory, onHide, onHideCategoryDescendants, onViewSegments, onCompareScores, onEditCode, onViewInPeek, onClose])

  const actionItems = items.filter(i => !i.disabled)

  // Clamp position to viewport
  useEffect(() => {
    const el = menuRef.current
    if (!el) return
    const rect = el.getBoundingClientRect()
    const nx = x + rect.width > window.innerWidth - 8 ? x - rect.width : x
    const ny = y + rect.height > window.innerHeight - 8 ? y - rect.height : y
    // clamp menu position to viewport bounds after DOM measurement
    setPosition({ x: Math.max(8, nx), y: Math.max(8, ny) })
  }, [x, y])

  // Close on outside click
  useEffect(() => {
    const handler = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        onClose()
      }
    }
    document.addEventListener('mousedown', handler)
    return () => document.removeEventListener('mousedown', handler)
  }, [onClose])

  // Keyboard navigation
  const handleKeyDown = useCallback((e: React.KeyboardEvent) => {
    switch (e.key) {
      case 'ArrowDown': {
        e.preventDefault()
        setFocusedIdx(prev => {
          let next = prev + 1
          while (next < items.length && items[next].disabled) next++
          return next < items.length ? next : prev
        })
        break
      }
      case 'ArrowUp': {
        e.preventDefault()
        setFocusedIdx(prev => {
          let next = prev - 1
          while (next >= 0 && items[next].disabled) next--
          return next >= 0 ? next : prev
        })
        break
      }
      case 'Enter':
      case ' ': {
        e.preventDefault()
        const item = items[focusedIdx]
        if (item && !item.disabled && !item.blockedReason) item.action()
        break
      }
      case 'Escape': {
        e.preventDefault()
        onClose()
        break
      }
      case 'Home': {
        e.preventDefault()
        const first = items.findIndex(i => !i.disabled)
        if (first >= 0) setFocusedIdx(first)
        break
      }
      case 'End': {
        e.preventDefault()
        for (let i = items.length - 1; i >= 0; i--) {
          if (!items[i].disabled) { setFocusedIdx(i); break }
        }
        break
      }
    }
  }, [focusedIdx, items, onClose])

  // The menu takes the keyboard as it opens and gives it back to what had it (the tree, or its own menu key
  // could be pressed once only, #2272 c), unless the item chosen, or a click elsewhere, has taken it.
  // ⚠️ `??=`: StrictMode runs this twice, and the second time the menu itself has it.
  const openerRef = useRef<Element | null>(null)
  useEffect(() => {
    openerRef.current ??= document.activeElement
    menuRef.current?.focus()
    return () => {
      if (document.activeElement === document.body && openerRef.current instanceof HTMLElement) openerRef.current.focus()
    }
  }, [])

  return (
    <div
      ref={menuRef}
      role="menu"
      tabIndex={-1}
      // Focus stays on the menu, so the item its arrows are on is said by this; it was only drawn.
      aria-activedescendant={items[focusedIdx] ? itemDomId(items[focusedIdx].key) : undefined}
      onKeyDown={handleKeyDown}
      data-exclude-export
      className="fixed z-50 min-w-[180px] py-1 rounded-lg border border-mm-border-subtle bg-mm-surface shadow-xl outline-none"
      style={{ left: position.x, top: position.y }}
    >
      {items.map((item, idx) => {
        if (item.disabled && item.key === 'sep') {
          return <div key="sep" className="my-1 border-t border-mm-border-subtle" />
        }

        const isFocused = idx === focusedIdx
        return (
          <button
            key={item.key}
            id={itemDomId(item.key)}
            role="menuitem"
            tabIndex={-1}
            onClick={() => { if (!item.blockedReason) item.action() }}
            disabled={item.disabled}
            aria-disabled={item.blockedReason ? true : undefined}
            aria-label={item.blockedReason ? `${item.label} — ${item.blockedReason}` : undefined}
            className={`aria-disabled:cursor-not-allowed flex items-center gap-2 w-full px-3 py-1.5 text-xs text-left transition-colors ${
              item.danger
                ? 'text-red-500 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/20'
                : 'text-mm-text-secondary hover:text-mm-text'
            } ${isFocused ? 'bg-mm-surface-hover' : 'hover:bg-mm-surface-hover'}`}
            onMouseEnter={() => setFocusedIdx(idx)}
          >
            {item.icon}
            <span>
              <span className={item.blockedReason ? 'opacity-50' : undefined}>{item.label}</span>
              {/* On screen, undimmed: a greyed item with no reason in sight looks broken. */}
              {item.blockedReason && <span className="block max-w-56 first-letter:uppercase">{item.blockedReason}.</span>}
            </span>
          </button>
        )
      })}
      {actionItems.length === 0 && (
        <div className="px-3 py-2 text-xs text-mm-text-faint italic">No actions available</div>
      )}
    </div>
  )
}
