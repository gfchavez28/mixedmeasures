/**
 * #2004 — a chart dragged from *Unsorted* onto an outline theme whose Material was deleted since it
 * was sent: the drop looked the Material up itself, inserted nothing, and STILL removed the item
 * and announced *"Material inserted into theme"* — while the click and Enter door (#1908) keeps such
 * an item and says so, the `[Unreleased]` line's promise. Found by reading (12-13b/12-13c).
 *
 * Fixed by routing the drop through the click's own `insertPendingItem`, aimed at the dropped-on
 * theme's editor (`dropTarget`), with the drag's own words when that editor is not on the page; the
 * page announces the drop only when the insert reports one. The helper is exercised here in the
 * drop's configuration; the page's wiring is held by the source check at the end (jsdom cannot
 * carry a dnd-kit drop onto the outline).
 */
import { describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { stripComments } from '@/lib/strip-comments'
import type { MaterialResponse } from '@/lib/api'
import type { InsertNodeHandle } from './ThemeEditor'
import {
  DROP_TARGET_NOT_READY_MESSAGE, PENDING_CHART_GONE_MESSAGE, dropTarget, insertPendingItem, type PendingInsertDeps,
} from './focused-editor'

const handle = (): InsertNodeHandle => ({
  insertExcerpt: vi.fn(), insertChart: vi.fn(), insertMemo: vi.fn(), insertImage: vi.fn(), insertJointDisplay: vi.fn(),
})
const DROPPED = { id: 40, item_type: 'material', source_id: 7 }
const CHART = { id: 7, config: { chart_type: 'bar' }, custom_name: null, auto_name: '5 codes' } as unknown as MaterialResponse

function dropDeps(handles: Map<number, { current: InsertNodeHandle | null }>, over: Partial<PendingInsertDeps> = {}): PendingInsertDeps {
  return {
    target: () => dropTarget(3, handles),
    hasThemes: true,
    noTargetMessage: DROP_TARGET_NOT_READY_MESSAGE,
    getExcerpt: vi.fn(),
    listMaterials: vi.fn(async () => [CHART]),
    getMemo: vi.fn(),
    removeItem: vi.fn(),
    info: vi.fn(),
    error: vi.fn(),
    ...over,
  }
}

describe('#2004 — a drop goes through insertPendingItem, aimed at the dropped-on theme', () => {
  it('dropTarget is the dropped-on theme’s editor, read at each ask', () => {
    const h = handle()
    const ref = { current: h as InsertNodeHandle | null }
    const handles = new Map([[3, ref]])
    expect(dropTarget(3, handles)).toEqual({ themeId: 3, insertNode: h })
    ref.current = null
    expect(dropTarget(3, handles)).toEqual({ themeId: 3, insertNode: null })
    expect(dropTarget(9, handles)).toEqual({ themeId: 9, insertNode: null })
  })

  it('POSITIVE CONTROL: a chart still there goes into the DROPPED-ON theme, and leaves the inbox', async () => {
    const dropped = handle()
    const other = handle()
    const d = dropDeps(new Map([[3, { current: dropped }], [5, { current: other }]]))
    expect(await insertPendingItem(DROPPED, d)).toBe(true)
    expect(dropped.insertChart).toHaveBeenCalledWith({ materialId: 7, config: JSON.stringify(CHART.config), title: '5 codes' })
    expect(other.insertChart).not.toHaveBeenCalled()
    expect(d.removeItem).toHaveBeenCalledWith(40)
  })

  it('🔴 a chart deleted since it was sent: KEPT in Unsorted, said, and the drop reports no insert', async () => {
    const dropped = handle()
    const d = dropDeps(new Map([[3, { current: dropped }]]), { listMaterials: vi.fn(async () => []) })
    expect(await insertPendingItem(DROPPED, d)).toBe(false)
    expect(dropped.insertChart).not.toHaveBeenCalled()
    expect(d.removeItem).not.toHaveBeenCalled()
    expect(d.error).toHaveBeenCalledWith(PENDING_CHART_GONE_MESSAGE)
  })

  it('the dropped-on theme’s editor is not on the page: nothing fetched, kept, and the drag’s own words', async () => {
    const d = dropDeps(new Map())
    expect(await insertPendingItem(DROPPED, d)).toBe(false)
    expect(d.listMaterials).not.toHaveBeenCalled()
    expect(d.removeItem).not.toHaveBeenCalled()
    expect(d.info).toHaveBeenCalledWith(DROP_TARGET_NOT_READY_MESSAGE)
  })

  it('its editor leaves while the chart loads: kept, and said in the drag’s words', async () => {
    const ref = { current: handle() as InsertNodeHandle | null }
    const d = dropDeps(new Map([[3, ref]]), {
      listMaterials: vi.fn(async () => { ref.current = null; return [CHART] }),
    })
    expect(await insertPendingItem(DROPPED, d)).toBe(false)
    expect(d.removeItem).not.toHaveBeenCalled()
    expect(d.info).toHaveBeenCalledWith(DROP_TARGET_NOT_READY_MESSAGE)
  })

  it('control — the click’s door keeps its own words when no message is given', async () => {
    const d = dropDeps(new Map(), { noTargetMessage: undefined })
    await insertPendingItem(DROPPED, d)
    expect(d.info).toHaveBeenCalledWith('Click into a theme editor first')
  })
})

describe('#2004 — CanvasView’s drop handler is that door', () => {
  const path = join(__dirname, '../../pages/CanvasView.tsx')
  const src = stripComments(readFileSync(path, 'utf8'), path)
  const start = src.indexOf('const handleDragEnd = useCallback(')
  const body = src.slice(start, src.indexOf('}, [projectId, canvasId, invalidateCanvas])', start))

  it('read the handler', () => {
    expect(start).toBeGreaterThan(0)
    expect(body).toContain('pendingItemId')
  })

  it('inserts through insertPendingItem, aimed at the dropped-on theme, in the drag’s own words', () => {
    expect(body).toContain('const inserted = await insertPendingItem(')
    expect(body).toContain('target: () => dropTarget(themeId, themeInsertNodeRefs.current)')
    expect(body).toContain('noTargetMessage: DROP_TARGET_NOT_READY_MESSAGE')
  })

  it('announces only an insert, and has no lookup or removal of its own', () => {
    expect(body).toMatch(/if \(inserted\) setAnnouncement\('Material inserted into theme'\)/)
    expect(body.split('setAnnouncement(').length - 1).toBe(1)
    expect(body).not.toMatch(/\.insert(Chart|Excerpt|Memo)\(/)
    expect(body).not.toMatch(/materials\?\.find|\.find\(x => x\.id === sourceId\)/)
    expect(body).not.toContain('removePendingItem(projectId, canvasId, pendingItemId)')
  })
})
