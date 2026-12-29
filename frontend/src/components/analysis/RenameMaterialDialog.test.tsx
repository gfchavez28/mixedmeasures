/**
 * #2282 — *Rename* on a saved chart asked through `window.prompt`, which Electron does not have: it
 * throws, so in the desktop app nothing opened. The window that replaced it, both doors to it, and a scan
 * that keeps the browser's own dialogs out of the app.
 */
import { readFileSync } from 'node:fs'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router'
import { ApiError } from '@/lib/api/client'
import type { MaterialResponse } from '@/lib/api'
import { stripComments } from '@/lib/strip-comments'
import { SOURCE_SCAN_TIMEOUT_MS, sourceFiles } from '@/test-support/source-tree'

const updateMaterial = vi.hoisted(() => vi.fn())
vi.mock('@/lib/api', async (importOriginal) => {
  const real = await importOriginal<{ materialsApi: object }>()
  return { ...real, materialsApi: { ...real.materialsApi, updateMaterial } }
})
vi.mock('@/lib/auth-context', () => ({ useAuth: () => ({ user: { id: 2, username: 'Alice' } }) }))

import AnalysisSidebar from './AnalysisSidebar'
import RenameMaterialDialog from './RenameMaterialDialog'

const AUTO = 'Mean · Pay records: Pay'
const chart = (over: Partial<MaterialResponse> = {}): MaterialResponse => ({
  id: 41, collection_id: 7, material_type: 'vertical_bar', config: {}, auto_name: AUTO, custom_name: null,
  display_order: 0, source_tab: 'descriptives', created_at: '', has_missing_refs: false, missing_refs: [], ...over,
})

let qc: QueryClient
const inApp = (ui: React.ReactElement) => {
  qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(<QueryClientProvider client={qc}><MemoryRouter>{ui}</MemoryRouter></QueryClientProvider>)
}
const box = () => screen.getByRole('textbox', { name: 'Name' })
const type = (value: string) => fireEvent.change(box(), { target: { value } })
const press = () => fireEvent.click(screen.getByRole('button', { name: 'Rename' }))

beforeEach(() => { updateMaterial.mockImplementation((_p, _c, id, data) => Promise.resolve(chart({ id, ...data }))) })
afterEach(() => { cleanup(); vi.clearAllMocks() })

describe('RenameMaterialDialog', () => {
  const onClose = vi.fn()
  const open = (over: Partial<MaterialResponse> = {}) =>
    inApp(<RenameMaterialDialog projectId={1} material={chart(over)} onClose={onClose} />)

  it('starts from the name there is, saves the new one trimmed, refreshes both lists and closes', async () => {
    open()
    expect(box()).toHaveValue(AUTO)
    const refresh = vi.spyOn(qc, 'invalidateQueries')
    type('  Pay by grade  ')
    press()
    await waitFor(() => expect(onClose).toHaveBeenCalled())
    expect(updateMaterial).toHaveBeenCalledExactlyOnceWith(1, 7, 41, { custom_name: 'Pay by grade' })
    expect(refresh.mock.calls.map(([f]) => f?.queryKey)).toEqual([['material-collection-detail', 1], ['materials-all', 1]])
  })

  it.each([['nothing', '   '], ['the app’s own name', AUTO]])(
    'goes back to the app’s own name for %s, and stores no copy of it (#2248)', async (_what, typed) => {
      open({ custom_name: 'Pay by grade' })
      expect(box()).toHaveValue('Pay by grade')
      type(typed)
      press()
      await waitFor(() => expect(updateMaterial).toHaveBeenCalledExactlyOnceWith(1, 7, 41, { custom_name: null }))
    })

  it.each([[null, AUTO], ['Pay by grade', 'Pay by grade']])('sends nothing when the name is left as it was (%s)', (custom, shown) => {
    open({ custom_name: custom })
    expect(box()).toHaveValue(shown)
    press()
    expect(onClose).toHaveBeenCalled()
    expect(updateMaterial).not.toHaveBeenCalled()
  })

  it('stays open with the words, and says why, when the save is refused', async () => {
    updateMaterial.mockRejectedValue(new ApiError(404, { detail: 'Material not found' }, {}))
    open()
    type('Pay by grade')
    press()
    await waitFor(() => expect(box()).toHaveAccessibleDescription(/Material not found/))
    expect(box()).toHaveValue('Pay by grade')
    expect(onClose).not.toHaveBeenCalled()
  })

  it('Cancel changes nothing', () => {
    open()
    type('Pay by grade')
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(onClose).toHaveBeenCalled()
    expect(updateMaterial).not.toHaveBeenCalled()
  })
})

describe('the door on the Quantitative page', () => {
  it('opens the window for the row it was asked on, without the browser’s prompt', async () => {
    const prompt = vi.spyOn(window, 'prompt').mockImplementation(() => { throw new Error('prompt() is not supported.') })
    const props = {
      pid: 1, activeTab: 'descriptives', setUrlParam: vi.fn(), setSearchParams: vi.fn(),
      materials: [chart({ id: 40, auto_name: 'Another chart' }), chart()], activeMaterialId: null,
      onLoadMaterial: vi.fn(), onDeleteMaterial: vi.fn(),
      selectedColumnIds: new Set<number>(), selectedDomainIds: new Set<number>(), domainsFull: [], metricsList: [],
      selectedMetrics: [], hasAnySelection: false, metricType: 'mean', excludeValues: [], excludeGroups: [], hiddenResponseOptions: [],
      hiddenGroupValues: [], availableGroupValues: [], proportionValues: [], customOrder: [], metricLabelsMap: new Map(),
      responseLabels: [], formatting: {}, analysisColumnsData: { datasets: [], domains: [], demographics: [] },
    }
    inApp(<AnalysisSidebar {...(props as unknown as React.ComponentProps<typeof AnalysisSidebar>)} />)
    if (!screen.queryByText(AUTO)) fireEvent.click(screen.getByRole('button', { name: /^Materials/ }))
    fireEvent.contextMenu(screen.getByText(AUTO))
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Rename' }))
    expect(await screen.findByRole('dialog', { name: 'Rename' })).toBeInTheDocument()
    expect(box()).toHaveValue(AUTO)
    expect(prompt).not.toHaveBeenCalled()
  })
})

describe('the browser’s own dialogs', () => {
  const ASKS = /\b(?:window|globalThis)\s*\.\s*(?:prompt|alert|confirm)\s*\(/
  /** What is left, and its issue. Electron throws on `prompt`; #885 is the Canvas's link button. */
  const LEFT = ['components/canvas/ThemeEditor.tsx']

  it('are asked for nowhere new', () => {
    const files = sourceFiles({ ext: 'both', floor: 400, sentinels: ['pages/QualitativeAnalysisView.tsx', ...LEFT] })
    const found = files.filter((f) => ASKS.test(stripComments(readFileSync(f, 'utf8'), f)))
      .map((f) => f.replace(/\\/g, '/').split('/src/')[1])
    expect(found).toEqual(LEFT)
  }, SOURCE_SCAN_TIMEOUT_MS)

  it('the scan can tell', () => {
    expect(ASKS.test("const n = window.prompt('Rename material:', x)")).toBe(true)
    expect(ASKS.test('confirm({ title })')).toBe(false)
  })
})
