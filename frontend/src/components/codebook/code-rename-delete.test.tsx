/**
 * #1774 and #2061 — renaming a code, and deleting one nobody has used: the two dialogs, the
 * places that offer them, and what is left of an undo once a code is gone.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router'
import type { ReactElement } from 'react'
import { ApiError } from '@/lib/api/client'
import type { Code, CodebookTreeResponse } from '@/lib/api'
import type { ListLoad } from '@/lib/list-status'

const api = vi.hoisted(() => ({ list: vi.fn(), update: vi.fn(), delete: vi.fn() }))
const toast = vi.hoisted(() => Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() }))
vi.mock('sonner', () => ({ toast }))
vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  codesApi: { ...api, create: vi.fn(), reorderInCategory: vi.fn() },
  categoriesApi: { list: vi.fn().mockResolvedValue({ categories: [], total: 0 }), update: vi.fn(), delete: vi.fn(), create: vi.fn(), reorder: vi.fn() },
  codeSetsApi: { list: vi.fn().mockResolvedValue({ sets: [] }) },
  projectsApi: { get: vi.fn().mockResolvedValue({ id: 1, codebook_frozen_at: null }), setCodebookFreeze: vi.fn() },
  codeAnalysisApi: { segmentsWithContext: () => Promise.resolve({ conversations: [] }) },
  memosApi: { list: () => Promise.resolve({ memos: [] }) },
}))
vi.mock('@/hooks/useBlindMode', () => ({ useBlindMode: () => ({ blind: false, withholding: false, settled: true }) }))
vi.mock('@/lib/auth-context', () => ({ useAuth: () => ({ user: { id: 1 } }) }))
vi.mock('@/layouts/ProjectLayout', () => ({ useProjectLayout: () => ({ openMemos: vi.fn(), openCodebook: vi.fn() }) }))

import CodePanel from '@/components/CodePanel'
import CodebookSlideOut from '@/components/CodebookSlideOut'
import CodebookGuardProvider from './CodebookGuardProvider'
import CodebookNodeMenu from './CodebookNodeMenu'
import CodebookPeekPanel, { type UndoEntry } from './CodebookPeekPanel'
import DeleteCodeDialog from './DeleteCodeDialog'
import RenameCodeDialog from './RenameCodeDialog'
import { analyzeSelection, toggledSelection } from './codebook-selection'
import { withoutCode } from './codebook-undo'

const code = (over: Partial<Code> = {}): Code => ({
  id: 5, project_id: 1, numeric_id: 4, name: 'Trust', description: null, color: null,
  is_universal: false, is_active: true, created_at: '', updated_at: '', usage_count: 0,
  category_id: null, category_name: null, category_color: null, category_order: null, ...over,
})
const READY: ListLoad = { status: 'ready', error: null, retry: vi.fn(), retrying: false }

let qc: QueryClient
function show(ui: ReactElement, frozen = false) {
  qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={qc}><MemoryRouter>
      <CodebookGuardProvider frozen={frozen}>{ui}</CodebookGuardProvider>
    </MemoryRouter></QueryClientProvider>)
}

beforeEach(() => {
  api.list.mockResolvedValue({ codes: [code(), code({ id: 6, name: 'Workload', is_active: false })], total: 2 })
  api.update.mockImplementation((_p, id, data) => Promise.resolve(code({ id, ...data })))
  api.delete.mockResolvedValue({ status: 'ok' })
})
afterEach(() => { cleanup(); vi.clearAllMocks() })

describe('RenameCodeDialog', () => {
  const onClose = vi.fn()
  const openIt = () => {
    show(<RenameCodeDialog projectId={1} code={{ id: 5, name: 'Trust' }} onClose={onClose} />)
    return screen.getByRole('textbox', { name: 'Name' })
  }
  const name = (box: HTMLElement, value: string) => fireEvent.change(box, { target: { value } })
  const press = () => fireEvent.click(screen.getByRole('button', { name: 'Rename' }))

  it('starts from the name there is, and saves the new one, trimmed', async () => {
    const box = openIt()
    expect(box).toHaveValue('Trust')
    name(box, '  Confidence ')
    press()
    await waitFor(() => expect(onClose).toHaveBeenCalled())
    expect(api.update).toHaveBeenCalledExactlyOnceWith(1, 5, { name: 'Confidence' })
    expect(toast.success).toHaveBeenCalledWith('Renamed “Trust” to “Confidence”')
  })

  it('Enter in the field saves too', async () => {
    const box = openIt()
    name(box, 'Confidence')
    fireEvent.submit(box.closest('form')!)
    await waitFor(() => expect(api.update).toHaveBeenCalled())
  })

  it('refuses another code’s name, a switched-off one’s included, and says whose', async () => {
    const box = openIt()
    await waitFor(() => { name(box, 'workLOAD'); expect(screen.getByText('A code named “Workload” already exists.')).toBeInTheDocument() })
    expect(box).toHaveAccessibleDescription('A code named “Workload” already exists.')
    fireEvent.submit(box.closest('form')!)
    expect(api.update).not.toHaveBeenCalled()
  })

  it('a change of capitals is not its own duplicate', async () => {
    const box = openIt()
    await waitFor(() => expect(api.list).toHaveBeenCalled())
    name(box, 'TRUST')
    expect(screen.queryByText(/already exists/)).not.toBeInTheDocument()
    press()
    await waitFor(() => expect(api.update).toHaveBeenCalledWith(1, 5, { name: 'TRUST' }))
  })

  it('an unchanged name closes without a request; an empty one cannot be sent', () => {
    const box = openIt()
    press()
    expect(onClose).toHaveBeenCalled()
    name(box, '   ')
    expect(screen.getByRole('button', { name: 'Rename' })).toBeDisabled()
    fireEvent.submit(box.closest('form')!)
    expect(api.update).not.toHaveBeenCalled()
  })

  it('says the server’s refusal under the field, once, and stays open', async () => {
    api.update.mockRejectedValue(new ApiError(409, { detail: 'A code named “X” already exists in this project.' }, {}))
    const box = openIt()
    name(box, 'X')
    press()
    await waitFor(() => expect(screen.getByText(/already exists in this project/)).toBeInTheDocument())
    expect(toast.error).not.toHaveBeenCalled()
    expect(onClose).not.toHaveBeenCalled()
    name(box, 'Y')   // …and typing again takes it away
    expect(screen.queryByText(/already exists in this project/)).not.toBeInTheDocument()
  })
})

describe('DeleteCodeDialog', () => {
  const onClose = vi.fn(), onDeleted = vi.fn()
  const openIt = () => show(
    <DeleteCodeDialog projectId={1} code={{ id: 5, name: 'Trust' }} onClose={onClose} onDeleted={onDeleted} />)

  it('asks, then deletes', async () => {
    openIt()
    expect(api.delete).not.toHaveBeenCalled()
    expect(screen.getByRole('alertdialog', { name: 'Delete “Trust”?' })).toHaveTextContent('cannot be undone')
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }))
    await waitFor(() => expect(onDeleted).toHaveBeenCalled())
    expect(api.delete).toHaveBeenCalledExactlyOnceWith(1, 5)
    expect(onClose).toHaveBeenCalled()
  })

  it('a refusal is said in the dialog in the server’s words, with nothing left to press', async () => {
    const said = '“Trust” cannot be deleted: it is the subject of a memo. You can deactivate it instead.'
    api.delete.mockRejectedValue(new ApiError(409, { detail: said }, {}))
    openIt()
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }))
    await waitFor(() => expect(screen.getByRole('alertdialog')).toHaveAccessibleDescription(said))
    fireEvent.click(screen.getByRole('button', { name: /^Delete/ }))
    await new Promise(r => setTimeout(r, 0))   // a request starts a moment after its press
    expect(api.delete).toHaveBeenCalledTimes(1)
    expect(onDeleted).not.toHaveBeenCalled()
    expect(toast.error).not.toHaveBeenCalled()
  })

  it('no answer is not a refusal: it can be tried again', async () => {
    api.delete.mockRejectedValueOnce(new Error('network'))
    openIt()
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }))
    await waitFor(() => expect(screen.getByRole('alertdialog')).not.toHaveTextContent('cannot be undone'))
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }))
    await waitFor(() => expect(onDeleted).toHaveBeenCalled())
  })
})

// ── The doors ────────────────────────────────────────────────────────────────

const treeOf = (c: Code) => {
  const node = { ...c, segment_count: c.usage_count, source_count: 0, source_keys: [], excerpt_count: 0 }
  return {
    tree: [], universal_codes: c.is_universal ? [node] : [], uncategorized_codes: c.is_universal ? [] : [node],
  } as unknown as CodebookTreeResponse
}
const edited = vi.fn()
const several = vi.hoisted(() => ({ nodes: ['code-5'] }))

const DOORS: Record<string, { open: (c: Code, frozen?: boolean) => Promise<void> | void; find: (what: RegExp) => HTMLElement | null }> = {
  'the Codes panel’s Options': {
    open: (c, frozen) => {
      show(<CodePanel codes={[c]} codesLoad={READY} projectId={1} selectedCodesMap={new Map()} disabled={false}
        onCodeToggle={vi.fn()} onCreateCode={vi.fn()} />, frozen)
      fireEvent.click(screen.getByRole('button', { name: `Options for ${c.name}` }))
    },
    find: (what) => screen.queryByRole('button', { name: what }),
  },
  'the codebook side panel': {
    open: async (c, frozen) => {
      api.list.mockResolvedValue({ codes: [c], total: 1 })
      show(<CodebookSlideOut projectId={1} onClose={vi.fn()} />, frozen)
      await screen.findByText(c.name)
    },
    find: (what) => screen.queryByRole('button', { name: what }),
  },
  'the Codebook page’s panel': {
    open: (c, frozen) => { show(<CodebookPeekPanel projectId={1} selection="code:5" treeData={treeOf(c)} onSelect={vi.fn()} onClose={vi.fn()}
      onCompareScores={vi.fn()} compareHidden={false} onEditCode={edited} descriptionDrafts={new Map()} />, frozen) },
    find: (what) => screen.queryByRole('button', { name: what }),
  },
  'the right-click menu': {
    open: (c, frozen) => {
      const tree = treeOf(c)
      show(<CodebookNodeMenu x={0} y={0} nodeId="code-5" treeData={tree} hiddenCodeIds={new Set()}
        analysis={analyzeSelection(new Set(several.nodes), tree)}
        onMove={vi.fn()} onDirectMove={vi.fn()} onMerge={vi.fn()} onMergeCategories={vi.fn()} onGroupInto={vi.fn()}
        onHide={vi.fn()} onHideCategoryDescendants={vi.fn()} onSelectAllInCategory={vi.fn()} onViewSegments={vi.fn()}
        onCompareScores={vi.fn()} compareHidden={false} onEditCode={edited} onViewInPeek={vi.fn()} onClose={vi.fn()} />, frozen)
    },
    find: (what) => screen.queryByRole('menuitem', { name: what }),
  },
}

describe.each(Object.keys(DOORS))('%s', (name) => {
  const door = DOORS[name]
  /** The page owns the dialogs for the last two doors, and is told instead. */
  const pageOwnsIt = name.includes('page') || name.includes('right-click')

  it('offers both for an unused code, and each opens its own dialog', async () => {
    await door.open(code())
    fireEvent.click(door.find(/^Rename/)!)
    if (pageOwnsIt) expect(edited).toHaveBeenLastCalledWith('rename', expect.objectContaining({ id: 5, name: 'Trust' }))
    else {
      const field = await screen.findByRole('textbox', { name: 'Name' })
      await waitFor(() => expect(field).toHaveFocus())
      await new Promise(r => setTimeout(r, 80))   // a closing menu hands focus back late (#1994)
      expect(field).toHaveFocus()
    }
    cleanup()
    await door.open(code())
    fireEvent.click(door.find(/^Delete/)!)
    if (pageOwnsIt) expect(edited).toHaveBeenLastCalledWith('delete', expect.objectContaining({ id: 5, name: 'Trust' }))
    else expect(await screen.findByRole('alertdialog', { name: 'Delete “Trust”?' })).toBeInTheDocument()
  })

  it('a code in use can be renamed, never deleted', async () => {
    await door.open(code({ usage_count: 2 }))
    expect(door.find(/^Rename/)).toBeInTheDocument()
    expect(door.find(/^Delete/)).not.toBeInTheDocument()
  })

  it('a universal code offers neither', async () => {
    await door.open(code({ is_universal: true }))
    expect(door.find(/^Rename/)).not.toBeInTheDocument()
    expect(door.find(/^Delete/)).not.toBeInTheDocument()
  })

  if (!pageOwnsIt) {
    it('on a frozen codebook each asks first, in words that are true of it', async () => {
      await door.open(code(), true)
      const pressed = door.find(/^Rename/)!
      pressed.focus()
      fireEvent.click(pressed)
      expect(await screen.findByRole('alertdialog')).toHaveTextContent('keep the old name')
      expect(screen.queryByRole('dialog', { name: 'Rename code' })).not.toBeInTheDocument()
      fireEvent.click(screen.getByRole('button', { name: 'Proceed anyway' }))
      const field = await screen.findByRole('textbox', { name: 'Name' })
      // …and closing it returns to where the press was, not to the top of the page.
      fireEvent.keyDown(field, { key: 'Escape' })
      const from = name.includes('Options') ? 'Options for Trust' : 'Rename Trust'
      await waitFor(() => expect(screen.getByRole('button', { name: from })).toHaveFocus())
      cleanup()
      await door.open(code(), true)
      fireEvent.click(door.find(/^Delete/)!)
      expect(await screen.findByRole('alertdialog')).toHaveTextContent('you will be asked what to do with it')
    })
  }
})

it('the right-click menu over several codes offers neither: they are about the one', () => {
  const tree = { ...treeOf(code()), uncategorized_codes: [code(), code({ id: 6, name: 'Workload' })].map(c => ({ ...c, segment_count: 0, source_count: 0, source_keys: [] })) } as unknown as CodebookTreeResponse
  show(<CodebookNodeMenu x={0} y={0} nodeId="code-5" treeData={tree} hiddenCodeIds={new Set()}
    analysis={analyzeSelection(new Set(['code-5', 'code-6']), tree)}
    onMove={vi.fn()} onDirectMove={vi.fn()} onMerge={vi.fn()} onMergeCategories={vi.fn()} onGroupInto={vi.fn()}
    onHide={vi.fn()} onHideCategoryDescendants={vi.fn()} onSelectAllInCategory={vi.fn()} onViewSegments={vi.fn()}
    onCompareScores={vi.fn()} compareHidden={false} onEditCode={edited} onViewInPeek={vi.fn()} onClose={vi.fn()} />)
  expect(screen.getByRole('menuitem', { name: 'Merge 2 codes' })).toBeInTheDocument()
  expect(screen.queryByRole('menuitem', { name: /^(Rename|Delete)/ })).not.toBeInTheDocument()
})

// ── #1524: Ctrl-click extends the plain click's selection ────────────────────

describe('toggledSelection', () => {
  const set = (...ids: string[]) => new Set(ids)
  it('what a plain click selected is the first member', () => {
    expect(toggledSelection(set(), 'code:1', 'code-2')).toEqual(set('code-1', 'code-2'))
    expect(toggledSelection(set(), 'cat:7', 'code-2')).toEqual(set('cat-7', 'code-2'))
  })
  it('Ctrl-click on that same one takes it off', () => {
    expect(toggledSelection(set(), 'code:1', 'code-1')).toEqual(set())
  })
  it('it is asked once: a set there already is not added to behind the click', () => {
    expect(toggledSelection(set('code-2'), 'code:1', 'code-3')).toEqual(set('code-2', 'code-3'))
    expect(toggledSelection(set('code-2', 'code-3'), null, 'code-3')).toEqual(set('code-2'))
  })
  it('nothing selected, or an address that names nothing', () => {
    expect(toggledSelection(set(), null, 'code-2')).toEqual(set('code-2'))
    expect(toggledSelection(set(), 'code:x', 'code-2')).toEqual(set('code-2'))
  })
  it('leaves the set it was given alone', () => {
    const given = set('code-1')
    toggledSelection(given, null, 'code-1')
    expect(given).toEqual(set('code-1'))
  })
})

// ── The page's undo, once a code is gone ─────────────────────────────────────

describe('withoutCode', () => {
  const cats = (...ids: number[]) => new Map(ids.map(id => [id, null] as [number, number | null]))
  const cases: [string, UndoEntry, UndoEntry | null][] = [
    ['its own move', { type: 'move-code', entityId: 5, entityName: 'T', prevValue: null, prevName: 'U' }, null],
    ['a move of it alone', { type: 'bulk-move', entityName: 'x', prevCategories: cats(5) }, null],
    ['a move of several', { type: 'bulk-move', entityName: 'x', prevCategories: cats(5, 6) },
      { type: 'bulk-move', entityName: 'x', prevCategories: cats(6) }],
    ['a merge of it alone', { type: 'merge', entityId: 9, entityName: 'x', sourceCodeIds: [5], targetCodeName: 'T' }, null],
    ['a merge of several', { type: 'merge', entityId: 9, entityName: 'x', sourceCodeIds: [5, 6], targetCodeName: 'T' },
      { type: 'merge', entityId: 9, entityName: 'x', sourceCodeIds: [6], targetCodeName: 'T' }],
    ['a grouping of it alone, whose new category must still go',
      { type: 'group-into', entityId: 3, entityName: 'x', newCategoryId: 3, originalCodeCategories: cats(5) },
      { type: 'group-into', entityId: 3, entityName: 'x', newCategoryId: 3, originalCodeCategories: undefined }],
  ]
  it.each(cases)('%s', (_n, entry, left) => { expect(withoutCode(entry, 5)).toEqual(left) })

  it('another code’s, and a category of the same number, are left alone', () => {
    const other: UndoEntry = { type: 'move-code', entityId: 6, entityName: 'W', prevValue: null, prevName: 'U' }
    const category: UndoEntry = { type: 'move-category', entityId: 5, entityName: 'C', prevValue: null, prevName: 'R' }
    expect(withoutCode(other, 5)).toBe(other)
    expect(withoutCode(category, 5)).toBe(category)
  })
})
