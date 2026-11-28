/**
 * The dismiss control during a long export (#837).
 *
 * Measured on a 75,699-record survey, `/export/datasets-excel` is ~181 s of
 * server work, and the footer button was disabled for all of it.
 *
 * ⚠️ **It was NOT "no way out", and the correction is worth keeping:**
 * `DialogContent` renders a corner ✕ that is never disabled, so the dialog
 * could always be dismissed. What was wrong is that two controls performing the
 * identical action disagreed about whether it was allowed. Hence the assertions
 * below check the footer control specifically — by testid, since it now shares
 * the ✕'s accessible name deliberately.
 *
 * The claim is the PAIR, not the enabled-ness alone: it must stay usable AND
 * stop calling itself "Cancel", because closing does not cancel anything. A
 * test asserting only `toBeEnabled()` would pass on a button still labelled
 * "Cancel", which is the more misleading of the two states.
 */
import { describe, it, expect, vi, afterEach } from 'vitest'
import '@testing-library/jest-dom/vitest'
import { render, screen, cleanup, fireEvent, waitFor, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import {
  ExportDialog, EXPORT_BLIND_SENTENCE, EXPORT_REVEALED_SENTENCE, EXPORT_WAITING_SENTENCE,
} from './ExportDialog'

vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }))

// #1530 (1.5.9): the dialog reads the blind state. The defaults are a single-coder install,
// settled — every file exactly as before, which is what the older tests below describe.
const h = vi.hoisted(() => ({
  blind: { blind: false, withholding: false, settled: true },
  multiHumanCoder: false,
  user: { id: 2, username: 'Alice' } as { id: number; username: string } | null,
  toggleReveal: (() => {}) as (surface?: string) => void,
}))
const SINGLE_CODER = { blind: false, withholding: false, settled: true }
vi.mock('@/hooks/useBlindMode', () => ({
  useBlindMode: () => ({ ...h.blind, blindLens: new Set<number>(), toggleReveal: h.toggleReveal }),
}))
vi.mock('@/hooks/useCoders', () => ({ useCoders: () => ({ multiHumanCoder: h.multiHumanCoder }) }))
vi.mock('@/lib/auth-context', () => ({ useAuth: () => ({ user: h.user }) }))

// #1528 D87: the Frequencies CSV is written in the browser from the summary table's read.
const exportCodeFrequenciesCsv = vi.fn((..._a: unknown[]) => Promise.resolve())
vi.mock('@/lib/code-frequencies-export', () => ({
  exportCodeFrequenciesCsv: (...a: unknown[]) => exportCodeFrequenciesCsv(...a),
}))

/** Resolves only when the test says so — stands in for the 181 s export. */
let releaseDatasetsExcel: () => void = () => {}
const datasetsExcel = vi.fn(
  () => new Promise<void>(resolve => { releaseDatasetsExcel = () => resolve() }),
)

const UNSCALED_CODEBOOK = { codes: [{ id: 1, name: 'Engagement', magnitude_scale: null }], total: 1 }
const listCodes = vi.fn((..._a: unknown[]): Promise<unknown> => Promise.resolve(UNSCALED_CODEBOOK))

vi.mock('@/lib/api', () => ({
  exportApi: {
    excelWithOptions: vi.fn(() => Promise.resolve()),
    csv: vi.fn(() => Promise.resolve()),
    codebook: vi.fn(() => Promise.resolve({})),
    datasetsExcel: (...a: unknown[]) => datasetsExcel(...(a as [])),
    codedSegments: vi.fn(() => Promise.resolve()),
    codeCooccurrence: vi.fn(() => Promise.resolve()),
    rData: vi.fn(() => Promise.resolve()),
  },
  metricsApi: { rowMatrix: vi.fn(() => Promise.resolve()) },
  projectPortabilityApi: { export: vi.fn(() => Promise.resolve()), exportProject: vi.fn(() => Promise.resolve()) },
  projectsApi: { storage: vi.fn(() => Promise.resolve({ media_bytes: 0 })) },
  // #1841 (a): the dialog reads the codebook to know whether a Ratings sheet would be written.
  codesApi: { list: (...a: unknown[]) => listCodes(...a) },
  extractApiError: (e: unknown) => String(e),
}))

/**
 * #1836 — an export run outlives the test that pressed it unless the test waits. `handleExport`
 * asks for its files one after another with `await delay(200)` between them (about 1.4 s for
 * the default boxes), so a test that stops once the FIRST request is made — the *Sources* and
 * *Coded data* tests, the scope's positive control — left its run going: its *Datasets Excel*
 * call landed hundreds of ms later, after `cleanup()` and `vi.clearAllMocks()`, inside whichever
 * test ran then, and #1764's "asks for neither file" failed at random under load (three such
 * calls, reproduced by a pause before its assertion). So no test ends before its run does:
 * release the held request each time it has been asked (`releaseDatasetsExcel` is the last
 * call's resolver, a no-op before any), and wait for the dismiss control to say *Cancel* again —
 * the `finally` that ends every run. Pinned by the last describe's pair.
 */
afterEach(async () => {
  await waitFor(() => {
    releaseDatasetsExcel()
    const dismiss = screen.queryByTestId('export-dismiss')
    if (dismiss) expect(dismiss).toHaveAccessibleName('Cancel')
  }, { timeout: 8000 })
  cleanup()
  vi.clearAllMocks()
  h.blind = { ...SINGLE_CODER }
  h.multiHumanCoder = false
  h.user = { id: 2, username: 'Alice' }
  h.toggleReveal = () => {}
})

function renderDialog(datasetCount: number | undefined = 2) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={client}>
      <ExportDialog open onOpenChange={vi.fn()} projectId={1} projectName="Ferns" datasetCount={datasetCount} />
    </QueryClientProvider>,
  )
}

describe('ExportDialog — the dismiss control during a long export', () => {
  it('is labelled Cancel and enabled before an export starts', () => {
    renderDialog()
    const dismiss = screen.getByTestId('export-dismiss')
    expect(dismiss).toBeEnabled()
    expect(dismiss).toHaveAccessibleName('Cancel')
  })

  it('stays usable and becomes Close while an export is in flight', async () => {
    renderDialog()
    fireEvent.click(screen.getByRole('button', { name: /Export Selected/ }))

    // The export is running: the trigger is busy…
    await waitFor(() => {
      expect(screen.getByRole('button', { name: /Exporting/ })).toBeDisabled()
    })
    // …and the way out is still there, under a name that does not lie.
    const dismiss = screen.getByTestId('export-dismiss')
    expect(dismiss).toBeEnabled()
    expect(dismiss).toHaveAccessibleName('Close')

    // ⚠️ Release only once the deferred export has actually been CALLED.
    // `handleExport` staggers its requests with `await delay(200)` between each,
    // and datasets-Excel is the fourth — so at the moment "Exporting" appears,
    // `releaseDatasetsExcel` is still the initial no-op and calling it resolves
    // nothing. That is what made the first version of this test hang.
    await waitFor(() => expect(datasetsExcel).toHaveBeenCalled())

    // …and reverts once the run finishes. The generous window is real, not
    // flake insurance: `handleExport` staggers its requests with six
    // `await delay(200)` calls, so the run cannot complete inside waitFor's
    // 1000 ms default however fast the mocks resolve.
    releaseDatasetsExcel()
    await waitFor(
      () => expect(screen.getByTestId('export-dismiss')).toHaveAccessibleName('Cancel'),
      { timeout: 4000 },
    )
  })

  it('tells the researcher the download survives closing', async () => {
    renderDialog()
    fireEvent.click(screen.getByRole('button', { name: /Export Selected/ }))
    await waitFor(() => {
      expect(screen.getByText(/You can close this; the download still arrives/)).toBeInTheDocument()
    })
    releaseDatasetsExcel()
  })
})

describe('ExportDialog — a project-wide co-occurrence file holds every kind (#1527 D86)', () => {
  it('asks for every source, so survey answers are in it', async () => {
    const { exportApi } = await import('@/lib/api')
    renderDialog()
    fireEvent.click(screen.getByRole('button', { name: /Export Selected/ }))
    await waitFor(() => expect(datasetsExcel).toHaveBeenCalled())
    releaseDatasetsExcel()
    await waitFor(() => expect(exportApi.codeCooccurrence).toHaveBeenCalled(), { timeout: 4000 })
    expect(exportApi.codeCooccurrence).toHaveBeenCalledWith(1, { source: 'all' })
  })
})

describe('ExportDialog — the project-wide Frequencies CSV is the summary table over everything (#1528 D87)', () => {
  it('asks for every code and every source of every kind, interviewer turns out, no scope', async () => {
    renderDialog()
    fireEvent.click(screen.getByRole('button', { name: /Export Selected/ }))
    await waitFor(() => expect(datasetsExcel).toHaveBeenCalled())
    releaseDatasetsExcel()
    await waitFor(() => expect(exportCodeFrequenciesCsv).toHaveBeenCalled(), { timeout: 4000 })
    // No code list and no source list: absent = every one (the server's `is not None`
    // reading). The old server file, asked with no parameters, held no survey answer.
    expect(exportCodeFrequenciesCsv).toHaveBeenCalledWith(1, {
      request: { exclude_facilitator: true },
      categoryMode: false, scope: null, projectName: 'Ferns',
    })
  })

  it('names the file after the project even when the name arrives after the first render', async () => {
    // Found by driving: the layout's project loads after it first renders, and the export
    // handler kept the first render's `undefined` — the file lost the project's name.
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    // ONE `onOpenChange` across renders, as the layout's state setter is: a fresh function per
    // render would rebuild the handler anyway and hide the stale name (the first draft did).
    const onOpenChange = vi.fn()
    const ui = (name: string | undefined) => (
      <QueryClientProvider client={client}>
        <ExportDialog open onOpenChange={onOpenChange} projectId={1} projectName={name} datasetCount={2} />
      </QueryClientProvider>
    )
    const { rerender } = render(ui(undefined))
    rerender(ui('Ferns'))
    fireEvent.click(screen.getByRole('button', { name: /Export Selected/ }))
    await waitFor(() => expect(datasetsExcel).toHaveBeenCalled())
    releaseDatasetsExcel()
    await waitFor(() => expect(exportCodeFrequenciesCsv).toHaveBeenCalled(), { timeout: 4000 })
    expect(exportCodeFrequenciesCsv.mock.calls[0][1]).toMatchObject({ projectName: 'Ferns' })
  })
})

/**
 * #1530 D95–D97 (1.5.9) — blind mode reaches the files.
 *
 * Measured before (one install, 2026-11-05): with colleagues hidden on every screen, *Export
 * Selected* sent no coder scope, and the files held a colleague's coding by name, passage and
 * rating. Each file carrying the human coding layer now asks for the viewer's own coding while
 * blind mode WITHHOLDS; the codebook counts, the datasets workbook and the record matrix do not
 * change (D95). Every scoped assertion has its unscoped twin, so a dialog that always or never
 * sends the scope fails one of them.
 */
describe('ExportDialog — while blind, the files hold your own coding (#1530)', () => {
  const BLIND = { blind: true, withholding: true, settled: true }

  /** Ticks the R export too (off by default), presses Export Selected and waits for the run. */
  async function exportEverything() {
    fireEvent.click(screen.getByRole('checkbox', { name: /R Data Export/ }))
    fireEvent.click(screen.getByRole('button', { name: /Export Selected/ }))
    await waitFor(() => expect(datasetsExcel).toHaveBeenCalled())
    releaseDatasetsExcel()
    const { exportApi } = await import('@/lib/api')
    await waitFor(() => expect(exportApi.rData).toHaveBeenCalled(), { timeout: 4000 })
    return exportApi
  }

  it('asks every coding file for the viewer alone, and says so on the Frequencies line', async () => {
    h.blind = BLIND
    h.multiHumanCoder = true
    renderDialog()
    const exportApi = await exportEverything()
    expect(vi.mocked(exportApi.excelWithOptions).mock.calls[0][2]).toBe('2')
    expect(exportApi.csv).toHaveBeenCalledWith(1, '2')
    expect(exportApi.codedSegments).toHaveBeenCalledWith(1, { coder_ids: '2' })
    expect(exportApi.codeCooccurrence).toHaveBeenCalledWith(1, { source: 'all', coder_ids: '2' })
    expect(exportApi.rData).toHaveBeenCalledWith(1, '2')
    expect(exportCodeFrequenciesCsv).toHaveBeenCalledWith(1, {
      request: { exclude_facilitator: true, coder_ids: [2] },
      categoryMode: false, scope: 'Scope: coders: Alice', projectName: 'Ferns',
    })
    // #1608: the datasets workbook carries the participant table's rating columns.
    expect(datasetsExcel).toHaveBeenCalledWith(1, '2')
    // Every coder by design (#454) — asked exactly as before.
    expect(exportApi.codebook).toHaveBeenCalledWith(1)
  })

  it('…and asks for every coder when nothing withholds (a single coder, or after a reveal)', async () => {
    h.multiHumanCoder = true
    h.blind = { blind: false, withholding: false, settled: true }   // revealed
    renderDialog()
    const exportApi = await exportEverything()
    expect(vi.mocked(exportApi.excelWithOptions).mock.calls[0][2]).toBeUndefined()
    expect(exportApi.csv).toHaveBeenCalledWith(1, undefined)
    expect(exportApi.codedSegments).toHaveBeenCalledWith(1, undefined)
    expect(exportApi.codeCooccurrence).toHaveBeenCalledWith(1, { source: 'all' })
    expect(exportApi.rData).toHaveBeenCalledWith(1, undefined)
    expect(exportCodeFrequenciesCsv.mock.calls[0][1]).toMatchObject({
      request: { exclude_facilitator: true }, scope: null,
    })
  })

  it('says so above the list, with the same logged reveal (surface "export")', async () => {
    h.blind = BLIND
    h.multiHumanCoder = true
    const reveals: (string | undefined)[] = []
    h.toggleReveal = s => { reveals.push(s) }
    renderDialog()
    const box = screen.getByTestId('export-blind-scope')
    expect(box).toHaveTextContent(EXPORT_BLIND_SENTENCE)
    fireEvent.click(screen.getByRole('button', { name: 'Colleagues hidden' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Reveal' }))
    expect(reveals).toEqual(['export'])
  })

  it('once revealed it says the files hold every coder, and offers to hide again', () => {
    h.multiHumanCoder = true
    h.blind = { blind: false, withholding: false, settled: true }
    renderDialog()
    expect(screen.getByTestId('export-blind-scope')).toHaveTextContent(EXPORT_REVEALED_SENTENCE)
    expect(screen.getByRole('button', { name: 'Colleagues shown' })).toBeInTheDocument()
  })

  it('says nothing on a single-coder project (positive control: the box exists when it should)', () => {
    renderDialog()
    expect(screen.queryByTestId('export-blind-scope')).toBeNull()
  })

  it('waits for the scope: the button is aria-disabled (still focusable), says why, and does nothing', async () => {
    h.blind = { blind: false, withholding: true, settled: false }   // the roster has not answered
    renderDialog()
    const button = screen.getByRole('button', { name: /Export Selected/ })
    expect(button).toHaveAttribute('aria-disabled', 'true')
    expect(button).not.toBeDisabled()
    expect(button).toHaveAccessibleDescription(EXPORT_WAITING_SENTENCE)
    fireEvent.click(button)
    await new Promise(r => setTimeout(r, 300))
    const { exportApi } = await import('@/lib/api')
    expect(exportApi.excelWithOptions).not.toHaveBeenCalled()
    expect(exportCodeFrequenciesCsv).not.toHaveBeenCalled()
  })

  it('withholding with no one to scope to waits too — never falls back to every coder', async () => {
    h.blind = BLIND
    h.user = null
    renderDialog()
    const button = screen.getByRole('button', { name: /Export Selected/ })
    expect(button).toHaveAttribute('aria-disabled', 'true')
    fireEvent.click(button)
    await new Promise(r => setTimeout(r, 300))
    const { exportApi } = await import('@/lib/api')
    expect(exportApi.excelWithOptions).not.toHaveBeenCalled()
  })

  it('settled, the same button is plain and starts the export (positive control)', async () => {
    renderDialog()
    const button = screen.getByRole('button', { name: /Export Selected/ })
    expect(button).not.toHaveAttribute('aria-disabled')
    fireEvent.click(button)
    const { exportApi } = await import('@/lib/api')
    await waitFor(() => expect(exportApi.excelWithOptions).toHaveBeenCalled())
    releaseDatasetsExcel()
  })
})

describe('ExportDialog — the Sources sheet option (#1534 D109)', () => {
  // The box was "Summaries" and sent `include_summaries` (`excelWithOptions` builds
  // `include_<key>`), which the route stopped reading when #895 renamed the sheet in v1.5.2 —
  // unticking it left the sheet in every workbook. The route's name is pinned by
  // `lib/api/request-contract.test.ts`; this pins that the dialog's box drives that key.
  async function exportWith(untick: boolean) {
    renderDialog()
    fireEvent.click(screen.getByRole('button', { name: 'Full Export sheets' }))
    const box = screen.getByRole('checkbox', { name: 'Sources' })
    expect(box).toBeChecked()
    if (untick) fireEvent.click(box)
    fireEvent.click(screen.getByRole('button', { name: /Export Selected/ }))
    const { exportApi } = await import('@/lib/api')
    await waitFor(() => expect(exportApi.excelWithOptions).toHaveBeenCalled())
    releaseDatasetsExcel()
    return vi.mocked(exportApi.excelWithOptions).mock.calls[0][1] as Record<string, unknown>
  }

  it('unticking Sources sends sources: false — and no summaries key', async () => {
    const options = await exportWith(true)
    expect(options.sources).toBe(false)
    expect(options).not.toHaveProperty('summaries')
  })

  it('positive control: left ticked, it sends sources: true', async () => {
    const options = await exportWith(false)
    expect(options.sources).toBe(true)
  })
})

describe('ExportDialog — every sub-option belongs to Full Export (#1751)', () => {
  // *Quotes* (#620) was rendered among the sub-options but left out of the list the
  // parent's tick logic reads: unticking *Full Export* left it ticked, and with only it
  // ticked the workbook was never requested — *Export Selected* closed the dialog with
  // no file and no word. #1534 fixed the same omission for *Sources* alone.
  function subOptionBoxes() {
    return within(screen.getByTestId('export-sub-options')).getAllByRole('checkbox')
  }

  it('unticking Full Export unticks EVERY sub-option the dialog renders', () => {
    renderDialog()
    fireEvent.click(screen.getByRole('button', { name: 'Full Export sheets' }))
    const boxes = subOptionBoxes()
    expect(boxes.length).toBeGreaterThanOrEqual(9)
    fireEvent.click(screen.getByRole('checkbox', { name: 'Full Export (Excel)' }))
    for (const box of subOptionBoxes()) {
      expect(box, `${box.id} stayed ticked`).not.toBeChecked()
    }
  })

  it('with only Quotes ticked, Export Selected requests the workbook with its Quotes sheet', async () => {
    renderDialog()
    fireEvent.click(screen.getByRole('button', { name: 'Full Export sheets' }))
    fireEvent.click(screen.getByRole('checkbox', { name: 'Full Export (Excel)' }))
    // Every other box off, so the workbook is the only file asked for.
    for (const box of screen.getAllByRole('checkbox')) {
      if (box.getAttribute('aria-checked') === 'true') fireEvent.click(box)
    }
    fireEvent.click(screen.getByRole('checkbox', { name: 'Quotes' }))
    fireEvent.click(screen.getByRole('button', { name: /Export Selected/ }))

    const { exportApi } = await import('@/lib/api')
    await waitFor(() => expect(exportApi.excelWithOptions).toHaveBeenCalled())
    const options = vi.mocked(exportApi.excelWithOptions).mock.calls[0][1] as Record<string, unknown>
    expect(options.quotes).toBe(true)
    expect(options.coded_data).toBe(false)
  })
})

describe('#1764 OT-3 — a project with no datasets', () => {
  // Driven 2026-11-22 (the controls round, D3): on a qualitative-only project the default
  // *Export Selected* toasted "No datasets found" for a box the dialog had ticked itself.
  it('🔴 both dataset boxes are off, say why, and the press asks for neither file', async () => {
    renderDialog(0)
    const excel = screen.getByRole('checkbox', { name: 'Datasets Excel (with Data Dictionary)' })
    const r = screen.getByRole('checkbox', { name: 'R Data Export (.csv + .R setup script)' })
    for (const box of [excel, r]) {
      expect(box).toHaveAttribute('aria-checked', 'false')
      expect(box).toHaveAttribute('aria-disabled', 'true')
      expect(box).toHaveAccessibleDescription(/This project has no datasets yet\./)
      fireEvent.click(box)            // the guard: a press changes nothing
      expect(box).toHaveAttribute('aria-checked', 'false')
    }
    fireEvent.click(screen.getByRole('button', { name: /Export Selected/ }))
    const { exportApi } = await import('@/lib/api')
    await waitFor(() => expect(exportApi.excelWithOptions).toHaveBeenCalled())
    expect(datasetsExcel).not.toHaveBeenCalled()
    expect(exportApi.rData).not.toHaveBeenCalled()
  })

  it('with only a dataset file left ticked there is nothing to export, so the press is off', () => {
    renderDialog(0)
    fireEvent.click(screen.getByRole('checkbox', { name: 'Full Export (Excel)' }))
    for (const box of screen.getAllByRole('checkbox')) {
      if (box.getAttribute('aria-checked') === 'true') fireEvent.click(box)
    }
    expect(screen.getByRole('button', { name: /Export Selected/ })).toBeDisabled()
  })

  it('positive control: with datasets, and while the count is unanswered, the box is ticked and asked for', async () => {
    for (const count of [3, undefined]) {
      renderDialog(count)
      const excel = screen.getByRole('checkbox', { name: 'Datasets Excel (with Data Dictionary)' })
      expect(excel).toHaveAttribute('aria-checked', 'true')
      expect(excel).not.toHaveAttribute('aria-disabled')
      expect(screen.queryByText('This project has no datasets yet.')).toBeNull()
      cleanup()
    }
  })
})

/**
 * #1813 (e) — CONFIRMED live 2026-11-26f: with `GET …/storage` held or failing, the dialog
 * showed no *Include recordings* box and *Export Project* sent `include_media=true` (37 MB with
 * six media members); and a workbook with every sheet but *Memos* unticked held a *Ratings*
 * sheet no box controlled (`include_ratings` was never sent).
 */
describe('#1813 (e) — recordings and ratings are left out only where a box says so', () => {
  async function api() { return import('@/lib/api') }

  it('waits for the recordings size: Export Project is off and says why, then acts', async () => {
    const { projectsApi, projectPortabilityApi } = await api()
    let answer!: (v: { media_bytes: number }) => void
    vi.mocked(projectsApi.storage).mockReturnValueOnce(new Promise(r => { answer = r }) as never)
    renderDialog()
    const button = screen.getByRole('button', { name: /Export Project/ })
    // Focusable, saying why (`aria-disabled`, never native `disabled` — a precondition still
    // being read, dialog-focus.md §4), and its click guard is what refuses.
    expect(button).toBeEnabled()
    expect(button).toHaveAttribute('aria-disabled', 'true')
    expect(button).toHaveAccessibleDescription('Checking the size of this project’s recordings…')
    fireEvent.click(button)
    await new Promise(r => setTimeout(r, 0))
    expect(projectPortabilityApi.exportProject).not.toHaveBeenCalled()
    answer({ media_bytes: 2048 })
    await waitFor(() => expect(button).not.toHaveAttribute('aria-disabled'))
    expect(button).not.toHaveAccessibleDescription('Checking the size of this project’s recordings…')
    expect(screen.getByRole('checkbox', { name: /Include recordings & media \(2(\.0)? KB\)/ })).toBeChecked()
    fireEvent.click(button)
    await waitFor(() => expect(projectPortabilityApi.exportProject).toHaveBeenCalledWith(1, true))
  })

  it('a failed size check still offers the box, sizeless, and its untick is what is sent', async () => {
    const { projectsApi, projectPortabilityApi } = await api()
    vi.mocked(projectsApi.storage).mockRejectedValueOnce(new Error('500'))
    renderDialog()
    const box = await screen.findByRole('checkbox', { name: 'Include recordings & media (size not known)' })
    const button = screen.getByRole('button', { name: /Export Project/ })
    expect(button).not.toHaveAttribute('aria-disabled')
    fireEvent.click(box)
    fireEvent.click(button)
    await waitFor(() => expect(projectPortabilityApi.exportProject).toHaveBeenCalledWith(1, false))
  })

  it('positive control: a project with no recordings shows no box and exports at once', async () => {
    const { projectPortabilityApi } = await api()
    renderDialog()
    const button = screen.getByRole('button', { name: /Export Project/ })
    await waitFor(() => expect(button).not.toHaveAttribute('aria-disabled'))
    expect(screen.queryByRole('checkbox', { name: /Include recordings/ })).toBeNull()
    fireEvent.click(button)
    await waitFor(() => expect(projectPortabilityApi.exportProject).toHaveBeenCalled())
  })

  // The *Ratings* sheet follows the *Coded data* box (no box of its own: alone it could be the
  // only thing asked for on a project with no rating scale — the review's find).
  async function workbookOptions(untickCodedData: boolean) {
    renderDialog()
    fireEvent.click(screen.getByRole('button', { name: 'Full Export sheets' }))
    const subOptions = within(screen.getByTestId('export-sub-options'))
    expect(subOptions.queryByRole('checkbox', { name: 'Ratings' })).toBeNull()
    const box = subOptions.getByRole('checkbox', { name: 'Coded data' })
    expect(box).toBeChecked()
    if (untickCodedData) fireEvent.click(box)
    fireEvent.click(screen.getByRole('button', { name: /Export Selected/ }))
    const { exportApi } = await api()
    await waitFor(() => expect(exportApi.excelWithOptions).toHaveBeenCalled())
    releaseDatasetsExcel()
    return vi.mocked(exportApi.excelWithOptions).mock.calls[0][1] as Record<string, unknown>
  }

  it('unticking Coded data sends ratings: false too (the route reads include_ratings)', async () => {
    const options = await workbookOptions(true)
    expect(options.coded_data).toBe(false)
    expect(options.ratings).toBe(false)
  })

  it('positive control: Coded data left ticked sends ratings: true', async () => {
    expect((await workbookOptions(false)).ratings).toBe(true)
  })

  // #1841 (a) — run 18 found `checkbox "Coded data"` with no description: a researcher who
  // unticked it to leave the passages out lost the ratings with nothing on screen saying so.
  // The server writes that sheet only when an active code declares a scale, so the line is
  // shown only then (the review's find: always shown, it was false on most projects).
  const RATINGS_NOTE = 'Also writes the Ratings sheet'
  function openSheets() {
    fireEvent.click(screen.getByRole('button', { name: 'Full Export sheets' }))
    return within(screen.getByTestId('export-sub-options'))
  }

  it('with a rating scale in the codebook, the Coded data box says it also writes Ratings', async () => {
    listCodes.mockResolvedValueOnce({
      codes: [{ id: 1, name: 'Engagement', magnitude_scale: { min: 0, max: 10, step: 1, anchors: [] } }], total: 1,
    })
    renderDialog()
    const subOptions = openSheets()
    const box = subOptions.getByRole('checkbox', { name: 'Coded data' })
    await waitFor(() => expect(box).toHaveAccessibleDescription(RATINGS_NOTE))
    expect(subOptions.getByText(RATINGS_NOTE)).toBeVisible()
    // Only that box carries a line; the rest stay as they were.
    expect(subOptions.getByRole('checkbox', { name: 'Code matrix' })).toHaveAccessibleDescription('')
  })

  it('with no rating scale — or before the codebook answers — it says nothing about Ratings', async () => {
    renderDialog()   // the default codebook declares no scale
    const subOptions = openSheets()
    await waitFor(() => expect(listCodes).toHaveBeenCalled())
    await new Promise(r => setTimeout(r, 30))
    expect(subOptions.getByRole('checkbox', { name: 'Coded data' })).toHaveAccessibleDescription('')
    expect(screen.queryByText(RATINGS_NOTE)).toBeNull()
    cleanup()

    listCodes.mockReturnValueOnce(new Promise(() => {}))   // never answers
    renderDialog()
    openSheets()
    await new Promise(r => setTimeout(r, 30))
    expect(screen.queryByText(RATINGS_NOTE)).toBeNull()
  })

  // #1842 (b) — run 18: `aria-label={expanded ? 'Collapse sub-options' : 'Expand sub-options'}`
  // beside `aria-expanded`, so the state was said twice and the name changed on every press.
  it('the sheets toggle keeps one name; only aria-expanded says whether it is open', async () => {
    renderDialog()
    const toggle = screen.getByRole('button', { name: 'Full Export sheets' })
    expect(toggle).toHaveAttribute('aria-expanded', 'false')
    expect(toggle).not.toHaveAttribute('aria-controls')   // nothing to point at while closed
    fireEvent.click(toggle)
    expect(screen.getByRole('button', { name: 'Full Export sheets' })).toBe(toggle)
    expect(toggle).toHaveAttribute('aria-expanded', 'true')
    expect(toggle.getAttribute('aria-controls')).toBe(screen.getByTestId('export-sub-options').id)
    fireEvent.click(toggle)
    expect(toggle).toHaveAccessibleName('Full Export sheets')
    expect(toggle).toHaveAttribute('aria-expanded', 'false')
  })
})

/**
 * #1836 — the pair that pins the drain in `afterEach`. The first test stops as soon as its run
 * has made its first request, as the *Sources* tests do; the second, which vitest runs straight
 * after it (declaration order — this file does not shuffle), waits through three of the run's
 * 200 ms steps and asserts the run asked for nothing more. Without the drain it fails EVERY
 * time, not at random as #1764's test did: the run's next request is due 200 ms after its
 * first, on a timer set before the second test's own 600 ms one.
 */
describe('#1836 — an export run ends with the test that pressed it', () => {
  it('a test may stop once its run has made its first request…', async () => {
    renderDialog()
    fireEvent.click(screen.getByRole('button', { name: /Export Selected/ }))
    const { exportApi } = await import('@/lib/api')
    await waitFor(() => expect(exportApi.excelWithOptions).toHaveBeenCalled())
  })

  it('…and the next test meets none of that run’s later requests', async () => {
    await new Promise(r => setTimeout(r, 600))
    const { exportApi, metricsApi } = await import('@/lib/api')
    const later = {
      csv: exportApi.csv, codebook: exportApi.codebook, datasetsExcel, exportCodeFrequenciesCsv,
      codedSegments: exportApi.codedSegments, codeCooccurrence: exportApi.codeCooccurrence,
      rowMatrix: metricsApi.rowMatrix,
    }
    for (const [name, request] of Object.entries(later)) {
      expect(request, `${name} was asked for after its test ended`).not.toHaveBeenCalled()
    }
  })
})
