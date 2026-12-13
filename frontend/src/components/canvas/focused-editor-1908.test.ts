/**
 * #1908 — an *Unsorted* item's click inserts into a section editor still on the page, or keeps
 * the item and says why (`focused-editor.ts`). Reproduced 2026-12-11g on a scratch install:
 * Writing → click into a section → Spatial → Writing → click an inbox quote: the quote was
 * fetched, nothing was inserted, the item was DELETED (3 → 2) and nothing was said — the page
 * held the destroyed editor's insert handle. The page's wiring is held by the scan at the end.
 */
import { describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { stripComments } from '@/lib/strip-comments'
import type { ExcerptResponse, MaterialResponse, Memo, PendingItem } from '@/lib/api'
import type { InsertNodeHandle } from './ThemeEditor'
import {
  insertPendingItem, liveFocusedEditor, PENDING_CHART_GONE_MESSAGE, type FocusedEditor, type PendingInsertDeps,
} from './focused-editor'

const handle = (): InsertNodeHandle => ({
  insertExcerpt: vi.fn(), insertChart: vi.fn(), insertMemo: vi.fn(), insertImage: vi.fn(), insertJointDisplay: vi.fn(),
})

describe('#1908 — liveFocusedEditor: the remembered editor counts only while it is its section’s editor', () => {
  it('live: the section still holds that handle', () => {
    const h = handle()
    const focused: FocusedEditor = { themeId: 3, insertNode: h }
    expect(liveFocusedEditor(focused, new Map([[3, { current: h }]]))).toBe(focused)
  })

  it('🔴 remounted (Writing → Spatial → Writing): the section holds a NEW handle, so the old one is not used', () => {
    const old = handle()
    expect(liveFocusedEditor({ themeId: 3, insertNode: old }, new Map([[3, { current: handle() }]]))).toBeNull()
  })

  it('unmounted (the Spatial view, or the section deleted): nothing holds it', () => {
    const old = handle()
    expect(liveFocusedEditor({ themeId: 3, insertNode: old }, new Map([[3, { current: null }]]))).toBeNull()
    expect(liveFocusedEditor({ themeId: 3, insertNode: old }, new Map())).toBeNull()
  })

  it('nothing remembered stays nothing', () => {
    expect(liveFocusedEditor(null, new Map())).toBeNull()
  })
})

const ITEM = (item_type: string, source_id = 7): PendingItem =>
  ({ id: 40, canvas_id: 1, item_type, source_id, created_at: '2026-12-11T00:00:00Z', source_label: null }) as PendingItem
const EXCERPT = { id: 7, excerpt_text: 'Dr. Thomas visited', source_name: 'Focus group', conversation_id: 2, observation_id: null } as unknown as ExcerptResponse

function deps(target: () => FocusedEditor | null, over: Partial<PendingInsertDeps> = {}): PendingInsertDeps {
  return {
    target,
    hasThemes: true,
    getExcerpt: vi.fn(async () => EXCERPT),
    listMaterials: vi.fn(async () => [] as MaterialResponse[]),
    getMemo: vi.fn(async () => ({ id: 7, numeric_id: 1, title: 'M', content: 'text' }) as Memo),
    removeItem: vi.fn(),
    info: vi.fn(),
    error: vi.fn(),
    ...over,
  }
}

describe('#1908 — insertPendingItem: the item leaves the inbox only once it went in', () => {
  it('POSITIVE CONTROL: a live editor takes the quote, and the item leaves the inbox', async () => {
    const h = handle()
    const d = deps(() => ({ themeId: 3, insertNode: h }))
    expect(await insertPendingItem(ITEM('excerpt'), d)).toBe(true)
    expect(h.insertExcerpt).toHaveBeenCalledTimes(1)
    expect(vi.mocked(h.insertExcerpt).mock.calls[0][0]).toMatchObject({ excerptId: 7 })
    expect(d.removeItem).toHaveBeenCalledWith(40)
  })

  it('🔴 no live editor (the measured case): nothing fetched, the item KEPT, and the reason said', async () => {
    const d = deps(() => null)
    expect(await insertPendingItem(ITEM('excerpt'), d)).toBe(false)
    expect(d.getExcerpt).not.toHaveBeenCalled()
    expect(d.removeItem).not.toHaveBeenCalled()
    expect(d.info).toHaveBeenCalledWith('Click into a theme editor first')
  })

  it('the editor leaves while the quote loads (the view switched): kept, and said', async () => {
    const h = handle()
    let live = true
    const d = deps(() => (live ? { themeId: 3, insertNode: h } : null), {
      getExcerpt: vi.fn(async () => { live = false; return EXCERPT }),
    })
    expect(await insertPendingItem(ITEM('excerpt'), d)).toBe(false)
    expect(h.insertExcerpt).not.toHaveBeenCalled()
    expect(d.removeItem).not.toHaveBeenCalled()
    expect(d.info).toHaveBeenCalledWith('Click into a theme editor first')
  })

  it('🔴 a chart deleted since it was sent: KEPT, and said — it used to vanish with nothing inserted', async () => {
    const h = handle()
    const d = deps(() => ({ themeId: 3, insertNode: h }))
    expect(await insertPendingItem(ITEM('material'), d)).toBe(false)
    expect(h.insertChart).not.toHaveBeenCalled()
    expect(d.removeItem).not.toHaveBeenCalled()
    expect(d.error).toHaveBeenCalledWith(PENDING_CHART_GONE_MESSAGE)
  })

  it('a chart still there goes in, and leaves the inbox', async () => {
    const h = handle()
    const m = { id: 7, config: { a: 1 }, auto_name: 'Chart', custom_name: null } as unknown as MaterialResponse
    const d = deps(() => ({ themeId: 3, insertNode: h }), { listMaterials: vi.fn(async () => [m]) })
    expect(await insertPendingItem(ITEM('material'), d)).toBe(true)
    expect(vi.mocked(h.insertChart).mock.calls[0][0]).toMatchObject({ materialId: 7, title: 'Chart' })
    expect(d.removeItem).toHaveBeenCalledWith(40)
  })

  it('a failed read keeps the item and says so', async () => {
    const h = handle()
    const d = deps(() => ({ themeId: 3, insertNode: h }), { getMemo: vi.fn(async () => { throw new Error('x') }) })
    expect(await insertPendingItem(ITEM('memo'), d)).toBe(false)
    expect(d.removeItem).not.toHaveBeenCalled()
    expect(d.error).toHaveBeenCalledWith('Failed to embed material')
  })

  it('a kind it does not know is kept (it used to be removed with nothing inserted)', async () => {
    const h = handle()
    const d = deps(() => ({ themeId: 3, insertNode: h }))
    expect(await insertPendingItem(ITEM('image'), d)).toBe(false)
    expect(d.removeItem).not.toHaveBeenCalled()
  })
})

describe('#1908 — CanvasView asks for the LIVE editor at every insert', () => {
  const path = join(__dirname, '../../pages/CanvasView.tsx')
  const src = stripComments(readFileSync(path, 'utf8'), path)

  it('read the page', () => {
    expect(src.length).toBeGreaterThan(20_000)
    expect(src).toContain('const liveEditor = useCallback(')
  })

  it('🔴 the remembered handle is read only through liveFocusedEditor (and reset by the restore)', () => {
    const reads = src.split('focusedEditorRef.current').length - 1
    expect(src).toContain('liveFocusedEditor(focusedEditorRef.current, themeInsertNodeRefs.current)')
    expect(src).toContain('focusedEditorRef.current = null')
    expect(reads, 'a third use of focusedEditorRef.current reads a handle that may be destroyed').toBe(2)
    expect(src.split('const ref = liveEditor()').length - 1, 'the drawer’s three inserts and the joint display’s two').toBe(5)
  })

  it('the inbox click goes through insertPendingItem, which removes the item only after an insert', () => {
    const body = src.slice(src.indexOf('const handleInsertPendingItem = useCallback('))
    expect(body.slice(0, body.indexOf('}, ['))).toContain('await insertPendingItem(item, {')
    expect(body.slice(0, body.indexOf('}, ['))).toContain('target: liveEditor,')
  })
})
