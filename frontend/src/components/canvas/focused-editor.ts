/**
 * #1908 — which editor an insert goes into, and what an *Unsorted* item's click does.
 *
 * The Canvas remembers the last section editor the researcher clicked into
 * (`CanvasView.focusedEditorRef`), as a COPY of that editor's insert handle. The Spatial view
 * unmounts every editor and the Writing view mounts new ones, so after Writing → Spatial →
 * Writing the remembered handle belonged to a destroyed editor — and Tiptap's destroyed editor
 * inserts nothing and throws nothing. Measured 2026-12-11g on a scratch install: an *Unsorted*
 * quote clicked then fetched the quote, inserted nothing, DELETED the inbox item (3 → 2) and
 * said nothing. The Materials drawer's inserts and the joint-display builder read the same handle.
 *
 * So the handle counts only while it is still the one its section's editor holds now
 * (`liveFocusedEditor`: the per-section ref objects, which each editor sets on mount and clears
 * on unmount) — after a remount or a section's delete the researcher is asked to click into a
 * section first, as on a fresh page. And an inbox item leaves the inbox only once it was
 * inserted (`insertPendingItem`): a chart deleted since is kept, and said.
 */
import { excerptEmbedAttrs } from '@/lib/canvas-excerpt'
import type { ExcerptResponse, MaterialResponse, Memo, PendingItem } from '@/lib/api'
import type { InsertNodeHandle } from './ThemeEditor'

export interface FocusedEditor {
  themeId: number | null
  insertNode: InsertNodeHandle | null
}

/** The remembered editor, only while it is still mounted as its section's editor. */
export function liveFocusedEditor(
  focused: FocusedEditor | null,
  sectionHandles: ReadonlyMap<number, { current: InsertNodeHandle | null }>,
): FocusedEditor | null {
  if (!focused?.insertNode || focused.themeId === null) return focused
  return sectionHandles.get(focused.themeId)?.current === focused.insertNode ? focused : null
}

/**
 * #2004 — the target of a DROP: the editor of the theme the item was dropped on (an outline
 * theme), read from the per-section handles at each ask, so an editor that unmounts while the
 * item loads is not used.
 */
export function dropTarget(
  themeId: number,
  sectionHandles: ReadonlyMap<number, { current: InsertNodeHandle | null }>,
): FocusedEditor {
  return { themeId, insertNode: sectionHandles.get(themeId)?.current ?? null }
}

/** #2004 — said when the dropped-on theme's editor is not on the page (the drag's words before). */
export const DROP_TARGET_NOT_READY_MESSAGE = 'Theme editor not ready'

/** The sentence when no live editor can take an insert (the page's words since before #1908). */
export const noEditorMessage = (hasThemes: boolean) =>
  hasThemes ? 'Click into a theme editor first' : 'Create a theme first'

/** #1908 — said when an inbox chart's Material was deleted since it was sent; the item stays. */
export const PENDING_CHART_GONE_MESSAGE = 'That chart is no longer in the project. Dismiss it from Unsorted.'

export interface PendingInsertDeps {
  /** Asked twice: before the fetch, and again after it (the view can change while it loads). */
  target: () => FocusedEditor | null
  hasThemes: boolean
  getExcerpt: (id: number) => Promise<ExcerptResponse>
  listMaterials: () => Promise<MaterialResponse[]>
  getMemo: (id: number) => Promise<Memo>
  /** Takes the item out of the inbox — called only after an insert. */
  removeItem: (itemId: number) => void
  info: (message: string) => void
  error: (message: string) => void
  /** #2004 — what to say when the target has no editor; the click's default asks for a click into a theme. */
  noTargetMessage?: string
}

/**
 * Insert an *Unsorted* item into the target section; the item leaves the inbox only if it went in.
 * Both doors: the item's click or Enter (target: the live focused editor, #1908) and a DROP onto an
 * outline theme (target: `dropTarget`, #2004) — the drop looked the chart up itself, inserted nothing
 * when it was gone, and still removed the item and announced an insert.
 */
export async function insertPendingItem(
  item: Pick<PendingItem, 'id' | 'item_type' | 'source_id'>,
  deps: PendingInsertDeps,
): Promise<boolean> {
  const noTarget = deps.noTargetMessage ?? noEditorMessage(deps.hasThemes)
  const first = deps.target()
  if (!first?.insertNode) { deps.info(noTarget); return false }
  if (first.themeId === null) { deps.info('Switch to a theme to embed materials'); return false }
  let insert: (handle: InsertNodeHandle) => void
  try {
    if (item.item_type === 'excerpt') {
      const e = await deps.getExcerpt(item.source_id)
      insert = handle => handle.insertExcerpt(excerptEmbedAttrs(e))
    } else if (item.item_type === 'material') {
      const m = (await deps.listMaterials()).find(x => x.id === item.source_id)
      if (!m) { deps.error(PENDING_CHART_GONE_MESSAGE); return false }
      insert = handle => handle.insertChart({
        materialId: m.id, config: JSON.stringify(m.config), title: m.custom_name ?? m.auto_name,
      })
    } else if (item.item_type === 'memo') {
      const m = await deps.getMemo(item.source_id)
      insert = handle => handle.insertMemo({
        memoId: m.id, numericId: m.numeric_id, title: m.title ?? '', preview: (m.content ?? '').slice(0, 200),
      })
    } else {
      return false
    }
  } catch {
    deps.error('Failed to embed material')
    return false
  }
  const ref = deps.target()
  if (!ref?.insertNode || ref.themeId === null) { deps.info(noTarget); return false }
  insert(ref.insertNode)
  deps.removeItem(item.id)
  return true
}
