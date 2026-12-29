import { useState, useMemo, useCallback, useEffect, useRef, type MutableRefObject } from 'react'
import { DndContext, closestCenter, type DragEndEvent } from '@dnd-kit/core'
import { useDraggable } from '@dnd-kit/core'
import { SortableContext, verticalListSortingStrategy, useSortable, arrayMove } from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import { Check, AlertCircle, ArrowRightLeft, GripVertical, ChevronDown, ChevronRight, ChevronUp, Plus, Trash2, MessageSquareQuote, BarChart3, FileText } from 'lucide-react'
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover'
import { ContextMenu, ContextMenuTrigger } from '@/components/ui/context-menu'
import { ColorSwatchPicker } from '@/components/ColorSwatchPicker'
import ThemeContextMenu from './ThemeContextMenu'
import type { CanvasDetail, CanvasTheme, PendingItem } from '@/lib/api'
import { canvasApi } from '@/lib/api'
import { extractMaterialSummary, computeNestingDepth } from './canvas-utils'
import type { ThemeMentionItem } from './ThemeMentionList'
import type { SlashCommand } from './extensions/slash-commands'
import ThemeEditor from './ThemeEditor'
import type { InsertNodeHandle, ThemeFlush } from './ThemeEditor'
import { themeSaveFailureIsSaid, type ThemeSaveCause } from './canvas-utils'
import type { WritingSaves } from './writing-saves'
import { useCanvasDragSensors } from './canvas-drag-sensors'
import { toast } from 'sonner'

// ── Props ────────────────────────────────────────────────────────────────────

interface WritingCanvasProps {
  projectId: string
  canvas: CanvasDetail
  onCreateTheme: (data: { name: string; section_type?: 'theme' | 'prose'; color?: string; after_theme_id?: number }) => void
  onUpdateTheme: (themeId: number, data: { name?: string; section_type?: 'theme' | 'prose'; color?: string }) => void
  onDeleteTheme: (themeId: number) => void
  onReorderThemes: (themeIds: number[]) => void
  onOpenDrawer?: (section?: 'excerpts' | 'charts' | 'memos') => void
  /** ROADMAP row 56 — `/joint` opens the joint display's builder (mounted by the page). */
  onOpenJointDisplayBuilder?: () => void
  focusedThemeId?: number | null
  onFocusTheme?: (themeId: number | null) => void
  pendingItems: PendingItem[]
  onRemovePendingItem: (itemId: number) => void
  onInsertPendingItem: (item: PendingItem) => void
  focusedEditorRef: MutableRefObject<{ themeId: number | null; insertNode: InsertNodeHandle | null } | null>
  themeInsertNodeRefs: Map<number, MutableRefObject<InsertNodeHandle | null>>
  showColorBars?: boolean
  onContentSaved?: () => void
  /**
   * #1815 — this view's saves, for a snapshot restore (`writing-saves.ts`): set while mounted,
   * `null` after. REQUIRED, so a new mount decides what a restore does to its editors.
   */
  savesRef: MutableRefObject<WritingSaves | null>
}

// ── Pending item icons ──────────────────────────────────────────────────────

const PENDING_ICONS: Record<string, React.ReactNode> = {
  excerpt: <MessageSquareQuote className="w-3.5 h-3.5" />,
  material: <BarChart3 className="w-3.5 h-3.5" />,
  memo: <FileText className="w-3.5 h-3.5" />,
}

const PENDING_LABELS: Record<string, string> = {
  excerpt: 'Excerpt',
  material: 'Chart',
  memo: 'Memo',
}

// ── Main component ───────────────────────────────────────────────────────────

export default function WritingCanvas({
  projectId,
  canvas,
  onCreateTheme,
  onUpdateTheme,
  onDeleteTheme,
  onReorderThemes,
  onOpenDrawer,
  onOpenJointDisplayBuilder,
  focusedThemeId,
  onFocusTheme,
  pendingItems,
  onRemovePendingItem,
  onInsertPendingItem,
  focusedEditorRef,
  themeInsertNodeRefs,
  showColorBars = true,
  onContentSaved,
  savesRef,
}: WritingCanvasProps) {
  const themes = useMemo(
    () => [...canvas.themes].sort((a, b) => a.doc_order - b.doc_order),
    [canvas.themes],
  )
  const depthMap = useMemo(() => computeNestingDepth(themes), [themes])

  // @Theme mention items derived from theme-type sections only
  const mentionItems: ThemeMentionItem[] = useMemo(
    () => themes.filter(t => t.section_type === 'theme').map(t => ({ id: String(t.id), label: t.name, color: t.color ?? '#6366f1' })),
    [themes],
  )
  const handleMentionClick = useCallback((themeId: string) => {
    document.getElementById(`theme-${themeId}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' })
  }, [])

  const hasSections = themes.length > 0
  const hasPendingItems = pendingItems.length > 0

  // DnD section reordering — the Canvas's one drag setup, shared with `CanvasView`'s context (#1982)
  const sensors = useCanvasDragSensors()

  const handleSectionDragEnd = useCallback((event: DragEndEvent) => {
    const { active, over } = event
    if (!over || active.id === over.id) return
    const oldIndex = themes.findIndex(t => t.id === Number(active.id))
    const newIndex = themes.findIndex(t => t.id === Number(over.id))
    if (oldIndex === -1 || newIndex === -1) return
    const reordered = arrayMove(themes, oldIndex, newIndex)
    onReorderThemes(reordered.map(t => t.id))
  }, [themes, onReorderThemes])

  // Track collapsed sections
  const [collapsedThemes, setCollapsedThemes] = useState<Set<number>>(new Set())
  const toggleThemeCollapse = useCallback((themeId: number) => {
    setCollapsedThemes(prev => {
      const next = new Set(prev)
      if (next.has(themeId)) next.delete(themeId)
      else next.add(themeId)
      return next
    })
  }, [])

  // Save status indicator
  const [saveStatus, setSaveStatus] = useState<'idle' | 'saved' | 'error'>('idle')
  const savedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(() => {
    return () => { if (savedTimerRef.current) clearTimeout(savedTimerRef.current) }
  }, [])

  const showSaved = useCallback(() => {
    if (savedTimerRef.current) clearTimeout(savedTimerRef.current)
    setSaveStatus('saved')
    savedTimerRef.current = setTimeout(() => {
      setSaveStatus('idle')
      savedTimerRef.current = null
    }, 2000)
  }, [])

  const showError = useCallback(() => {
    if (savedTimerRef.current) clearTimeout(savedTimerRef.current)
    setSaveStatus('error')
    toast.error('Failed to save — your changes may not be persisted')
  }, [])

  // Dirty tracking for beforeunload
  const dirtyRef = useRef(false)
  useEffect(() => {
    const handler = (e: BeforeUnloadEvent) => {
      if (dirtyRef.current) {
        e.preventDefault()
      }
    }
    window.addEventListener('beforeunload', handler)
    return () => window.removeEventListener('beforeunload', handler)
  }, [])

  const handleContentChange = useCallback(() => { dirtyRef.current = true }, [])

  // #1815 — what a snapshot restore asks of this view (`writing-saves.ts`): the saves in flight,
  // each editor's waiting save, and a gate that drops every save once the restore is sent.
  const savesClosedRef = useRef(false)
  const savesInFlightRef = useRef(new Set<Promise<void>>())
  // Each mounted editor's flush, with the section it saves (#1884: settle re-sends a section by id).
  const flushersRef = useRef(new Map<ThemeFlush, number>())
  // 🔴 #1884 — the sections whose LATEST save failed (a 404 aside: the section left the canvas).
  // Such an editor holds the only copy of its change, so a restore re-sends it and stops if it
  // fails again. Only the latest save's answer counts (`saveSeqRef`): saves can answer out of order.
  const failedSavesRef = useRef(new Set<number>())
  const saveSeqRef = useRef(new Map<number, number>())
  const registerFlush = useCallback((themeId: number, flush: ThemeFlush) => {
    flushersRef.current.set(flush, themeId)
    return () => {
      flushersRef.current.delete(flush)
      // An editor gone from the page holds nothing a restore could still save.
      if (![...flushersRef.current.values()].includes(themeId)) failedSavesRef.current.delete(themeId)
    }
  }, [])
  useEffect(() => {
    const saves: WritingSaves = {
      settle: async () => {
        // A flush adds its save to the set synchronously, so the wait below includes it.
        for (const [flush, themeId] of [...flushersRef.current]) flush(failedSavesRef.current.has(themeId))
        await Promise.allSettled([...savesInFlightRef.current])
        const mounted = new Set(flushersRef.current.values())
        return [...failedSavesRef.current].filter(id => mounted.has(id))
      },
      close: () => { savesClosedRef.current = true },
    }
    savesRef.current = saves
    return () => { if (savesRef.current === saves) savesRef.current = null }
  }, [savesRef])

  // Save section prose content via API
  const handleSaveThemeContent = useCallback((
    themeId: number, json: Record<string, unknown>, cause?: ThemeSaveCause,
  ) => {
    // 🔴 #1815 — closed by a snapshot restore: these editors hold the content from BEFORE it,
    // and the restore can hand this id to another section. Dropped, never sent.
    if (savesClosedRef.current) return
    const seq = (saveSeqRef.current.get(themeId) ?? 0) + 1
    saveSeqRef.current.set(themeId, seq)
    const isLatest = () => saveSeqRef.current.get(themeId) === seq
    const save = canvasApi.updateTheme(Number(projectId), canvas.id, themeId, { content: json })
      .then(() => {
        if (isLatest()) failedSavesRef.current.delete(themeId)
        dirtyRef.current = false; showSaved(); onContentSaved?.()
      })
      .catch((err: unknown) => {
        // #1884 — a closing save's editor is gone, and a 404's section left the canvas: no
        // retry can save either, so neither holds a restore back.
        if (isLatest()) {
          const gone = cause === 'closing' || (err as { status?: unknown } | null)?.status === 404
          if (gone) failedSavesRef.current.delete(themeId)
          else failedSavesRef.current.add(themeId)
        }
        // #1807 — the save an editor sends as it CLOSES also reaches a section that left the
        // canvas first (deleted, or replaced by a snapshot restore made in another window — this
        // view's own restore closes its saves first, #1815): nothing to save into.
        if (themeSaveFailureIsSaid(err, cause)) showError()
      })
    savesInFlightRef.current.add(save)
    void save.finally(() => { savesInFlightRef.current.delete(save) })
  }, [projectId, canvas.id, showSaved, showError, onContentSaved])

  // Slash command handler for ThemeEditor (parent-handled commands)
  const handleThemeSlashCommand = useCallback((cmd: SlashCommand, themeId?: number) => {
    if (cmd.type === 'excerpt') { onOpenDrawer?.('excerpts'); return }
    if (cmd.type === 'chart') { onOpenDrawer?.('charts'); return }
    if (cmd.type === 'memo') { onOpenDrawer?.('memos'); return }
    if (cmd.type === 'joint') { onOpenJointDisplayBuilder?.(); return }
    if (cmd.type === 'heading') {
      onCreateTheme({ name: 'New theme', after_theme_id: themeId })
      return
    }
    if (cmd.type === 'section') {
      onCreateTheme({ name: 'New section', section_type: 'prose', after_theme_id: themeId })
      return
    }
    if (cmd.type === 'image') {
      const input = document.createElement('input')
      input.type = 'file'
      input.accept = 'image/*'
      input.onchange = async () => {
        const file = input.files?.[0]
        if (!file) return
        try {
          const { image_id } = await canvasApi.uploadImage(Number(projectId), file)
          const focused = focusedEditorRef.current
          if (focused?.insertNode) {
            focused.insertNode.insertImage({ imageId: image_id })
          }
        } catch (e) {
          toast.error(e instanceof Error ? e.message : 'Image upload failed')
        }
      }
      input.click()
      return
    }
  }, [onOpenDrawer, onOpenJointDisplayBuilder, onCreateTheme, projectId, focusedEditorRef])

  // Theme move helpers
  const handleMoveTheme = useCallback((themeId: number, direction: 'up' | 'down') => {
    const idx = themes.findIndex(t => t.id === themeId)
    if (idx === -1) return
    const swap = direction === 'up' ? idx - 1 : idx + 1
    if (swap < 0 || swap >= themes.length) return
    const ids = themes.map(t => t.id)
    ;[ids[idx], ids[swap]] = [ids[swap], ids[idx]]
    onReorderThemes(ids)
  }, [themes, onReorderThemes])

  // Focus management after section deletion
  const pendingFocusRef = useRef<number | null>(null)

  const handleDelete = useCallback((themeId: number) => {
    const idx = themes.findIndex(t => t.id === themeId)
    const target = idx > 0 ? themes[idx - 1].id : themes[idx + 1]?.id ?? null
    pendingFocusRef.current = target
    onDeleteTheme(themeId)
  }, [themes, onDeleteTheme])

  useEffect(() => {
    if (pendingFocusRef.current != null) {
      const el = document.querySelector(`#theme-${pendingFocusRef.current} [data-theme-heading] button`) as HTMLElement
      el?.focus()
      pendingFocusRef.current = null
    }
  }, [themes])

  // Material count for status bar
  const materialCount = useMemo(() => {
    let count = 0
    for (const t of themes) {
      const s = extractMaterialSummary(t.content)
      count += s.excerptCount + s.chartCount + s.memoCount + s.calloutCount
    }
    return count
  }, [themes])
  const themeCount = useMemo(() => themes.filter(t => t.section_type === 'theme').length, [themes])
  const proseCount = themes.length - themeCount

  // Helper to get/create insertNodeRef for a theme
  const getInsertNodeRef = useCallback((themeId: number): MutableRefObject<InsertNodeHandle | null> => {
    if (!themeInsertNodeRefs.has(themeId)) {
      themeInsertNodeRefs.set(themeId, { current: null })
    }
    return themeInsertNodeRefs.get(themeId)!
  }, [themeInsertNodeRefs])

  // #10: this was role="main" and it renders INSIDE ProjectLayout's outlet, so the
  // page carried two nested main landmarks — which ARIA forbids, and which makes a
  // skip-link target ambiguous (AT has to pick one). It is a section of the page,
  // not the page's main region, so it is a labelled region instead. The label is
  // kept: that is what made it findable in the landmark list.
  return (
    <div className={`flex-1 flex flex-col bg-white dark:bg-mm-surface${!showColorBars ? ' hide-material-colors' : ''}`} role="region" aria-label="Writing canvas">
      {/* `data-canvas-scroll`: the box a joint display's Report view widens to (D176.4,
          `joint-display/useReportBreakout.ts`) — measured, never a `@container`.
          🔴 `overflow-x-hidden` is the canvas's ONE horizontal containment since the sections'
          collapse wrapper stopped clipping the x axis (below): an embed's `sr-only` span that
          resolves against the embed rather than its table's scroll box (#1156's class — a chart
          embed's comparison table has three) otherwise scrolled the whole canvas sideways at
          640px with the outline open (driven 2026-11-12f). Nothing here is meant to scroll
          sideways: wide content scrolls in its own `ScrollableTable`. */}
      <div className="flex-1 overflow-y-auto overflow-x-hidden" data-canvas-scroll="">
      <div className="max-w-[740px] mx-auto px-8 py-10 min-h-[50vh]">
        {/* ── Focus mode exit bar ─────────────────────────────────────── */}
        {focusedThemeId != null && (
          <button
            type="button"
            onClick={() => onFocusTheme?.(null)}
            className="mb-4 w-full flex items-center justify-center gap-2 py-2 rounded-md border border-dashed border-border text-xs text-mm-text-muted hover:text-mm-text hover:border-mm-border-medium transition-colors"
          >
            Focusing on one theme — click to show all
          </button>
        )}
        {/* ── All sections (prose + theme) in doc_order ─────────────────── */}
        <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={handleSectionDragEnd}>
        <SortableContext items={themes.map(t => t.id)} strategy={verticalListSortingStrategy}>
        {themes.map((section, idx) => {
          const isCollapsed = collapsedThemes.has(section.id)
          const isTheme = section.section_type === 'theme'
          const isFocusedAway = focusedThemeId != null && isTheme && section.id !== focusedThemeId

          if (isFocusedAway) {
            const themeColor = section.color ?? '#6366f1'
            const summary = extractMaterialSummary(section.content)
            const materialCount = summary.excerptCount + summary.chartCount + summary.memoCount + summary.calloutCount
            return (
              <button
                key={section.id}
                id={`theme-${section.id}`}
                type="button"
                onClick={() => onFocusTheme?.(section.id)}
                className="w-full flex items-center gap-2 mb-2 py-1.5 rounded hover:bg-mm-bg/60 transition-colors text-left"
                style={{ paddingLeft: (depthMap.get(section.id) ?? 0) > 0 ? (depthMap.get(section.id)! * 24) : undefined }}
                aria-label={`Focus on ${section.name}`}
              >
                {showColorBars ? (
                  <div className="w-1 h-5 rounded-full shrink-0" style={{ backgroundColor: themeColor }} />
                ) : (
                  <div className="w-1.5 h-1.5 rounded-full shrink-0 bg-mm-border-medium" />
                )}
                <span className="text-sm text-mm-text-muted truncate">{section.name}</span>
                <span className="text-xs text-mm-text-faint tabular-nums shrink-0">{materialCount}</span>
              </button>
            )
          }

          const insertNodeRef = getInsertNodeRef(section.id)

          return (
            <ThemeSection
              key={section.id}
              theme={section}
              isCollapsed={isCollapsed}
              canMoveUp={idx > 0}
              canMoveDown={idx < themes.length - 1}
              isFirst={idx === 0}
              isLast={idx === themes.length - 1}
              isFocused={focusedThemeId === section.id}
              onToggleCollapse={() => toggleThemeCollapse(section.id)}
              onUpdateTheme={onUpdateTheme}
              onDeleteTheme={handleDelete}
              onMoveUp={() => handleMoveTheme(section.id, 'up')}
              onMoveDown={() => handleMoveTheme(section.id, 'down')}
              onFocusTheme={onFocusTheme}
              onSlashCommand={(cmd) => handleThemeSlashCommand(cmd, section.id)}
              onSaveThemeContent={handleSaveThemeContent}
              registerFlush={registerFlush}
              projectId={projectId}
              mentionItems={mentionItems}
              onMentionClick={handleMentionClick}
              insertNodeRef={insertNodeRef}
              onContentChange={handleContentChange}
              showColorBars={showColorBars}
              onEditorFocus={() => {
                focusedEditorRef.current = { themeId: section.id, insertNode: insertNodeRef.current }
              }}
              nestingDepth={depthMap.get(section.id) ?? 0}
            />
          )
        })}
        </SortableContext>
        </DndContext>

        {/* ── Add theme / Add section buttons ──────────────────────────── */}
        <div className="my-6 flex items-center gap-3">
          <button
            type="button"
            onClick={() => onCreateTheme({ name: 'New theme' })}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium text-mm-text-muted hover:text-mm-text border border-dashed border-border hover:border-mm-border-medium transition-colors"
          >
            <Plus className="w-3 h-3" />
            Add theme
          </button>
          <button
            type="button"
            onClick={() => onCreateTheme({ name: 'New section', section_type: 'prose' })}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium text-mm-text-muted hover:text-mm-text border border-dashed border-border hover:border-mm-border-medium transition-colors"
          >
            <Plus className="w-3 h-3" />
            Add section
          </button>
        </div>

        {/* ── Unsorted section (pending items) ─────────────────────────── */}
        {hasPendingItems && (
          <UnsortedSection
            pendingItems={pendingItems}
            onInsertPendingItem={onInsertPendingItem}
            onRemovePendingItem={onRemovePendingItem}
          />
        )}
      </div>
      </div>

      {/* Fixed bottom status bar */}
      {hasSections && (
        <div className="shrink-0 border-t border-mm-border-subtle px-4 py-1.5 text-[11px] text-mm-text-faint tabular-nums flex items-center" role="status" aria-label="Canvas statistics">
          <span>
            {materialCount} material{materialCount !== 1 ? 's' : ''}
            {' · '}
            {themeCount} theme{themeCount !== 1 ? 's' : ''}
            {proseCount > 0 && ` · ${proseCount} section${proseCount !== 1 ? 's' : ''}`}
          </span>
          <span className="ml-auto flex items-center gap-1">
            {saveStatus === 'saved' && (
              <span className="text-green-600 dark:text-green-400 flex items-center gap-1">
                <Check className="w-3 h-3" />
                Saved
              </span>
            )}
            {saveStatus === 'error' && (
              <span className="text-red-500 flex items-center gap-1">
                <AlertCircle className="w-3 h-3" />
                Save failed
              </span>
            )}
          </span>
        </div>
      )}
    </div>
  )
}

// ── Theme section component ──────────────────────────────────────────────────

interface ThemeSectionProps {
  theme: CanvasTheme
  isCollapsed: boolean
  canMoveUp: boolean
  canMoveDown: boolean
  isFirst: boolean
  isLast: boolean
  isFocused: boolean
  onToggleCollapse: () => void
  onUpdateTheme: (themeId: number, data: { name?: string; section_type?: 'theme' | 'prose'; color?: string }) => void
  onDeleteTheme: (themeId: number) => void
  onMoveUp: () => void
  onMoveDown: () => void
  onFocusTheme?: (id: number) => void
  onSlashCommand: (cmd: SlashCommand) => void
  onSaveThemeContent: (themeId: number, json: Record<string, unknown>, cause?: ThemeSaveCause) => void
  registerFlush: (themeId: number, flush: ThemeFlush) => () => void
  projectId: string
  mentionItems?: ThemeMentionItem[]
  onMentionClick?: (id: string) => void
  insertNodeRef: MutableRefObject<InsertNodeHandle | null>
  onEditorFocus: () => void
  onContentChange?: () => void
  showColorBars?: boolean
  nestingDepth?: number
}

function ThemeSection({
  theme,
  isCollapsed,
  canMoveUp,
  canMoveDown,
  isFirst,
  isLast,
  isFocused,
  onToggleCollapse,
  onUpdateTheme,
  onDeleteTheme,
  onMoveUp,
  onMoveDown,
  onFocusTheme,
  onSlashCommand,
  onSaveThemeContent,
  registerFlush,
  mentionItems,
  onMentionClick,
  insertNodeRef,
  onEditorFocus,
  onContentChange,
  showColorBars = true,
  nestingDepth = 0,
}: ThemeSectionProps) {
  const [editingName, setEditingName] = useState(false)
  const [nameValue, setNameValue] = useState(theme.name)
  const [prevName, setPrevName] = useState(theme.name)
  const inputRef = useRef<HTMLInputElement>(null)
  // #1884 — the editor's flush, registered under this section's id.
  const themeId = theme.id
  const registerOwnFlush = useCallback((flush: ThemeFlush) => registerFlush(themeId, flush), [registerFlush, themeId])

  // Sync name from server. Done during render (adjust-state-on-prop-change)
  // rather than in an effect: when the server-provided name changes, resync the
  // editable value. Resyncs only when theme.name actually changes, so local
  // typing (which changes nameValue, not theme.name) is preserved. The
  // !editingName guard (#404) prevents a background refetch that changes
  // theme.name mid-edit from clobbering what the user is typing; prevName still
  // tracks unconditionally so the resync fires correctly once editing ends.
  if (theme.name !== prevName) {
    setPrevName(theme.name)
    if (!editingName) setNameValue(theme.name)
  }

  // Auto-focus when entering edit mode
  useEffect(() => {
    if (editingName) inputRef.current?.select()
  }, [editingName])

  const handleNameSave = useCallback(() => {
    setEditingName(false)
    const trimmed = nameValue.trim()
    if (trimmed && trimmed !== theme.name) {
      onUpdateTheme(theme.id, { name: trimmed })
    } else {
      setNameValue(theme.name)
    }
  }, [nameValue, theme.id, theme.name, onUpdateTheme])

  const isTheme = theme.section_type === 'theme'
  const themeColor = isTheme ? (theme.color ?? '#6366f1') : '#d1d5db'

  const {
    attributes: sortableAttrs,
    listeners: sortableListeners,
    setNodeRef: setSortableRef,
    transform,
    transition: sortableTransition,
    isDragging,
  } = useSortable({ id: theme.id })

  const sortableStyle = {
    transform: CSS.Transform.toString(transform),
    transition: sortableTransition,
    opacity: isDragging ? 0.5 : 1,
  }

  const showColor = showColorBars && isTheme

  return (
    <section
      ref={setSortableRef}
      style={{ ...sortableStyle, paddingLeft: nestingDepth > 0 ? nestingDepth * 24 : undefined }}
      id={`theme-${theme.id}`}
      aria-label={theme.name}
      className="mb-10 group/theme"
    >
      <div className="flex gap-2">
        {/* Gutter column — drag handle + color bar running full height */}
        <div className="flex flex-col items-center gap-1 pt-1 shrink-0">
          <button
            className="cursor-grab text-mm-text-faint hover:text-mm-text-muted touch-none opacity-0 group-hover/theme:opacity-100 focus:opacity-100 transition-opacity"
            {...sortableAttrs}
            {...sortableListeners}
            aria-label={`Drag to reorder ${theme.name}`}
          >
            <GripVertical className="w-3.5 h-3.5" />
          </button>
          <div
            className={`flex-1 rounded-full transition-all ${showColorBars ? (isTheme ? 'w-1' : 'w-0.5 bg-mm-border-medium') : 'w-0'}`}
            style={showColorBars && isTheme ? { backgroundColor: themeColor } : undefined}
          />
        </div>

        {/* Content column — header + body share left edge */}
        <div className="flex-1 min-w-0">
          {/* Header row — right-click for context menu */}
          <ContextMenu>
          <ContextMenuTrigger asChild>
          <div className="flex items-center gap-2 mb-3" data-theme-heading>
            <button
              type="button"
              onClick={onToggleCollapse}
              className="shrink-0"
              aria-expanded={!isCollapsed}
              aria-label={`${isCollapsed ? 'Expand' : 'Collapse'} ${theme.name}`}
            >
              {isCollapsed ? <ChevronRight className="w-3.5 h-3.5 text-mm-text-muted" /> : <ChevronDown className="w-3.5 h-3.5 text-mm-text-muted" />}
            </button>

            {/* Theme name */}
            {editingName ? (
              <input
                ref={inputRef}
                value={nameValue}
                onChange={e => setNameValue(e.target.value)}
                onBlur={handleNameSave}
                onKeyDown={e => {
                  if (e.key === 'Enter') handleNameSave()
                  if (e.key === 'Escape') { setNameValue(theme.name); setEditingName(false) }
                }}
                className="text-lg font-bold text-mm-text bg-transparent border-b border-mm-border-medium outline-none flex-1 min-w-0"
              />
            ) : (
              <button
                type="button"
                onClick={() => setEditingName(true)}
                className="text-lg font-bold text-mm-text hover:text-mm-text-muted text-left flex-1 min-w-0 truncate transition-colors"
                title="Click to rename"
              >
                {theme.name}
              </button>
            )}

            {/* Color picker (themes only, when color bars visible) */}
            {showColor && (
              <Popover>
                <PopoverTrigger asChild>
                  <button
                    type="button"
                    className="w-4 h-4 rounded-full border border-border shrink-0 opacity-0 group-hover/theme:opacity-100 focus:opacity-100 transition-opacity"
                    style={{ backgroundColor: themeColor }}
                    aria-label={`Change color for ${theme.name}`}
                  />
                </PopoverTrigger>
                <PopoverContent className="w-auto p-2" align="start" aria-label="Theme color">
                  <ColorSwatchPicker value={themeColor} onChange={color => onUpdateTheme(theme.id, { color })} />
                </PopoverContent>
              </Popover>
            )}

            {/* Actions (visible on hover) */}
            <div className="flex items-center gap-0.5 opacity-0 group-hover/theme:opacity-100 focus-within:opacity-100 transition-opacity shrink-0">
              <button
                type="button"
                onClick={onMoveUp}
                disabled={!canMoveUp}
                className="p-1 rounded text-mm-text-muted hover:text-mm-text hover:bg-mm-bg transition-colors disabled:opacity-20 disabled:cursor-not-allowed"
                title="Move up"
                aria-label={`Move ${theme.name} up`}
              >
                <ChevronUp className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={onMoveDown}
                disabled={!canMoveDown}
                className="p-1 rounded text-mm-text-muted hover:text-mm-text hover:bg-mm-bg transition-colors disabled:opacity-20 disabled:cursor-not-allowed"
                title="Move down"
                aria-label={`Move ${theme.name} down`}
              >
                <ChevronDown className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={() => onUpdateTheme(theme.id, { section_type: isTheme ? 'prose' : 'theme' })}
                className="p-1 rounded text-mm-text-muted hover:text-mm-text hover:bg-mm-bg transition-colors"
                title={isTheme ? 'Convert to section' : 'Convert to theme'}
                aria-label={`${isTheme ? 'Convert to section' : 'Convert to theme'}, ${theme.name}`}
              >
                <ArrowRightLeft className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={() => onDeleteTheme(theme.id)}
                className="p-1 rounded text-mm-text-muted hover:text-red-700 hover:bg-red-50 dark:hover:bg-red-950/30 transition-colors"
                title={`Delete ${isTheme ? 'theme' : 'section'} ${theme.name}`}
                aria-label={`Delete ${isTheme ? 'theme' : 'section'} ${theme.name}`}
              >
                <Trash2 className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
          </ContextMenuTrigger>
          <ThemeContextMenu
            theme={theme}
            isFirst={isFirst}
            isLast={isLast}
            isCollapsed={isCollapsed}
            isTheme={isTheme}
            isFocused={isFocused}
            showColorBars={showColorBars}
            onRename={() => setEditingName(true)}
            onColorChange={color => onUpdateTheme(theme.id, { color })}
            onMoveUp={onMoveUp}
            onMoveDown={onMoveDown}
            onConvert={() => onUpdateTheme(theme.id, { section_type: isTheme ? 'prose' : 'theme' })}
            onToggleCollapse={onToggleCollapse}
            onFocus={isTheme && onFocusTheme ? () => onFocusTheme(theme.id) : undefined}
            onDelete={() => onDeleteTheme(theme.id)}
          />
          </ContextMenu>

          {/* Body — prose editor with animated collapse */}
          <div
            className="grid transition-[grid-template-rows] duration-200 ease-in-out"
            style={{ gridTemplateRows: isCollapsed ? '0fr' : '1fr' }}
          >
            {/* The collapse needs only VERTICAL clipping. `overflow-hidden` clipped both axes, which
                cut a joint display's Report view back to the 740px column it widens past (D176.4,
                driven 2026-11-12f); `clip` may pair with `visible` on the other axis (`hidden`
                may not), and unlike `hidden` it makes no scroll container. ⚠️ So `min-w-0` is now
                load-bearing: a grid item that is not a scroll container takes its content's
                min-content width as its minimum, and a wide table inside stretched the whole
                column to 1,475px (measured) — `hidden` had been zeroing that minimum silently. */}
            <div className="overflow-x-visible overflow-y-clip min-h-0 min-w-0">
              <div className="text-[13.5px] leading-[1.75]">
                <ThemeEditor
                  content={theme.content}
                  ariaLabel={`Edit ${theme.section_type === 'prose' ? 'section' : 'theme'}: ${theme.name}`}
                  onUpdate={(json, cause) => onSaveThemeContent(theme.id, json, cause)}
                  registerFlush={registerOwnFlush}
                  onContentChange={onContentChange}
                  insertNodeRef={insertNodeRef}
                  onFocus={onEditorFocus}
                  onSlashCommand={onSlashCommand}
                  mentionItems={mentionItems}
                  onMentionClick={onMentionClick}
                />
              </div>
            </div>
          </div>
        </div>
      </div>
    </section>
  )
}

// ── Unsorted section (pending items) ─────────────────────────────────────────

interface UnsortedSectionProps {
  pendingItems: PendingItem[]
  onInsertPendingItem: (item: PendingItem) => void
  onRemovePendingItem: (itemId: number) => void
}

function UnsortedSection({ pendingItems, onInsertPendingItem, onRemovePendingItem }: UnsortedSectionProps) {
  return (
    <section id="unsorted-section" aria-label="Unsorted materials awaiting placement" className="mt-8 pt-6 border-t-2 border-dashed border-border">
      <div className="flex items-center gap-2 mb-4">
        <h3 className="text-sm font-semibold text-mm-text-muted">Unsorted</h3>
        <span className="text-xs text-mm-text-muted bg-mm-bg rounded-full px-2 py-0.5 tabular-nums">
          {pendingItems.length}
        </span>
      </div>

      <p className="text-xs text-mm-text-muted mb-3">
        Items sent from Analysis or Coding views appear here.
      </p>

      <div className="space-y-2 pl-2">
        {pendingItems.map(item => (
          <DraggablePendingItem key={item.id} item={item}>
            <button
              type="button"
              onClick={() => onInsertPendingItem(item)}
              className="flex items-center gap-2 flex-1 min-w-0 text-left rounded-md px-3 py-2 bg-white dark:bg-mm-surface border border-border hover:border-mm-border-medium transition-colors text-sm"
            >
              <span className="text-mm-text-muted shrink-0">
                {PENDING_ICONS[item.item_type] ?? <FileText className="w-3.5 h-3.5" />}
              </span>
              {/* #823(j): the NAME, not the primary key. This read
                  `"Chart #5"` — a type word and a raw id — while the Materials
                  drawer two panels away showed the real name, which is what
                  made the inbox look broken rather than unimplemented. The id
                  survives only as the fallback for a source row that is gone. */}
              <span className="text-mm-text truncate">
                {item.source_label?.trim()
                  || `${PENDING_LABELS[item.item_type] ?? item.item_type} #${item.source_id}`}
              </span>
            </button>
            <button
              type="button"
              onClick={() => onRemovePendingItem(item.id)}
              className="p-1 rounded text-mm-text-muted hover:text-red-500 transition-colors shrink-0"
              title="Dismiss"
              aria-label={`Dismiss ${item.source_label?.trim()
                || `${PENDING_LABELS[item.item_type] ?? item.item_type} #${item.source_id}`}`}
            >
              <Trash2 className="w-3 h-3" />
            </button>
          </DraggablePendingItem>
        ))}
      </div>
    </section>
  )
}

// ── Draggable wrapper for pending items ──────────────────────────────────────

function DraggablePendingItem({ item, children }: { item: PendingItem; children: React.ReactNode }) {
  const { listeners, setNodeRef, isDragging } = useDraggable({
    id: `pending-item-${item.id}`,
    data: { pendingItemId: item.id, itemType: item.item_type, sourceId: item.source_id },
  })
  // 🔴 #854(d) + #2008 — the LISTENERS are spread; NONE of dnd-kit's `attributes`
  // is. All six are a drag HANDLE's ARIA (dnd-kit 6.3.1: `role: 'button'`,
  // `tabIndex: 0`, `aria-disabled`, `aria-pressed` while dragging,
  // `aria-roledescription: 'draggable'`, and `aria-describedby` pointing at its
  // "press the space bar to pick up" instructions), and this wrapper CONTAINS two
  // real buttons (insert and dismiss) — so spreading them nested interactive
  // content inside an interactive role and cost THREE tab stops per item
  // (measured: 18 on a six-item inbox). #854(d) stripped the first three and
  // spread the rest; once #1982 took the KeyboardSensor away, the description it
  // left described a keyboard drag that no longer exists (#2008, Chrome's tree:
  // `generic description="To pick up a draggable item, press the space bar. …"`).
  //
  // ⚠️ **Nothing is lost, and that is the whole argument.** This wrapper
  // registers with its NEAREST `DndContext` — `CanvasView`'s, around the whole
  // body, NOT the sections' one above (the inbox renders outside it). #1982:
  // that context passed no sensors until 1.9.0, so it ran dnd-kit's DEFAULTS —
  // a pointer sensor that turned every click into a drag and swallowed it, and
  // a KeyboardSensor that took the insert button's Enter as "pick up". Both
  // contexts now take `canvas-drag-sensors.ts::useCanvasDragSensors` — pointer
  // ONLY, a drag starting after the pointer moves — so there is no
  // KeyboardSensor for that tab stop to activate: it was a stop that did
  // nothing, wrapping two controls that do. Mouse drag (onto an outline theme)
  // is unaffected — the pointer sensor works off `listeners`.
  //
  // ⚠️ **If a KeyboardSensor is ever added, this needs a real drag HANDLE**,
  // not the attributes back on the wrapper — the crosswalk's `Bracket` already
  // establishes that shape (attributes/listeners on the grip alone, #327).
  // #776's rule is the general one: a library's ARIA defaults are copy you did
  // not write and did not review — and #2008's: when a fix changes what the
  // library RUNS (its sensors), every attribute still spread from it is re-read.
  return (
    <div
      ref={setNodeRef}
      className={`flex items-center gap-1 ${isDragging ? 'opacity-40' : ''}`}
      {...listeners}
    >
      {children}
    </div>
  )
}
