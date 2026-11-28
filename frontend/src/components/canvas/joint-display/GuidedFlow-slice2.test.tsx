/**
 * Joint display slice 2 (r6, D316): the guided flow's dialog — every claim waits for its lists,
 * every write goes through `commitDisplay` (the ONE `updateAttributes` path) and only to a row's
 * bindings, every construct is offered equally (one at the server's cap disabled, saying why —
 * D317), the scope is the view's, and Pillar building's meta-inference is the open construct's
 * editor — its save stamps the numbers under the view's coder scope (#1672 D353).
 */
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest'
import { render, screen, cleanup, fireEvent, within, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import '@testing-library/jest-dom/vitest'

const compute = vi.fn()
vi.mock('@/lib/api', () => ({
  codesApi: { list: vi.fn().mockResolvedValue({ total: 3, codes: [
    { id: 31, name: 'Planning time', is_active: true, is_universal: false },
    { id: 33, name: 'Coaching visits', is_active: true, is_universal: false },
    { id: 39, name: 'Unclear', is_active: true, is_universal: true },
  ] }) },
  jointDisplayApi: { compute: (...a: unknown[]) => compute(...a) },
  metricsApi: { analysisColumns: vi.fn().mockResolvedValue({ domains: [], demographics: [], datasets: [
    { id: 2, name: 'Survey', columns: [
      { id: 21, dataset_id: 2, dataset_name: 'Survey', column_name: 'Confidence', column_text: 'Confidence', column_type: 'ordinal' },
    ] },
  ] }) },
}))
vi.mock('@/hooks/useAnalysisScope', () => ({
  useAnalysisScope: () => ({ coderIds: null, coderScope: undefined, scopeKey: 'every-coder', scopeReady: true }),
}))

import GuidedFlow from './GuidedFlow'
import { registerDisplayApplier, setKept } from './display-store'
import { displayCoderScope, readDisplay, type JointDisplay } from '@/lib/joint-display'
import { NO_GROUPING_TEXT } from '@/lib/joint-display-report'
import { DISPLAY_NO_VIEWER_TEXT, MAX_CONSTRUCTS, MAX_IDS_PER_BINDING } from '@/lib/joint-display-vocabulary'

const display = (): JointDisplay => readDisplay({
  title: 'T', group_by_column_id: 11,
  strands: [
    { key: 'iv', kind: 'codes', label: 'Interviews', conversation_ids: null, document_ids: null },
    { key: 'sv', kind: 'variables', label: 'Baseline survey', dataset_id: 2 },
  ],
  rows: [
    { key: 'r1', construct: 'Planning', bindings: { iv: { code_ids: [31] }, sv: { column_ids: [21] } } },
    { key: 'r2', construct: 'Coaching', bindings: {} },
  ],
})

const cell = (group: string, count: number) => ({ group, count, n: 5, share: count / 5, share_undefined_reason: null, passages: count, rating: null })
const codeStrand = (code_id: number, name: string, c: number) => ({ code_id, name, unit: 'participants', rated: false, formed_groups: null,
  cells: [cell('High', c), cell('Low', 0)], difference: { value: null, ci_lower: null, ci_upper: null, ci_level: null, ci_method: null, unavailable_reason: null } })
const strandEntry = (kind: string, codes: unknown[] = [], variables: unknown[] = []) => ({
  kind, status: codes.length || variables.length ? 'covers' : 'not_measured', codes, variables, observation_codes: [], missing_code_ids: [], missing_column_ids: [],
  not_measured_reason: codes.length || variables.length ? null : 'nothing_bound' })
const row = (key: string, by: Record<string, unknown>) => ({ key, codes: [], variables: [], missing_code_ids: [], missing_column_ids: [],
  strands: { codes: 'covers', variables: 'covers' }, by_strand: by })
const base = { unit: 'participants', group_by: { column_id: 11, name: 'Gain', dataset_id: 1, dataset_name: 'R' },
  groups: [{ key: 'High', participants: 5 }, { key: 'Low', participants: 5 }], unavailable_reason: null,
  scope: { no_coding_scope: 'everyone' }, rating: null, strands: [] }
const listingAnswer = { ...base, rows: [row('__listing__0', { iv: strandEntry('codes', [codeStrand(31, 'Planning time', 2), codeStrand(33, 'Coaching visits', 1)]) })] }
const displayAnswer = { ...base, rows: [
  row('r1', { iv: strandEntry('codes', [codeStrand(31, 'Planning time', 2)]), sv: strandEntry('variables', [], [{ column_id: 21, name: 'Confidence', cells: [], summary: 'mean' }]) }),
  row('r2', { iv: strandEntry('codes'), sv: strandEntry('variables') }),
] }

let current: JointDisplay
let unregister: () => void
beforeEach(() => {
  current = display()
  unregister = registerDisplayApplier('dk', update => { current = update(current) })
  compute.mockImplementation((_pid: number, req: { rows: { key: string }[] }) =>
    Promise.resolve(req.rows[0]?.key.startsWith('__listing__') ? listingAnswer : displayAnswer))
})
afterEach(() => {
  cleanup(); unregister(); vi.clearAllMocks(); setKept('jd-guided-step:dk', 'listing'); setKept('jd-view:dk', 'compact')
  localStorage.clear()
})

function mount({ withholding = false, initial = display(), self = 7 as number | null } = {}) {
  const onOpenChange = vi.fn()
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={qc}>
      <GuidedFlow open onOpenChange={onOpenChange} projectId={1} displayKey="dk" initial={initial}
        scope={displayCoderScope(withholding, self)} scopeReady self={self} withholding={withholding} coderName={() => null} />
    </QueryClientProvider>,
  )
  return onOpenChange
}

describe('joint display slice 2 — the guided flow', () => {
  it('Listing: no count while the listing is unanswered; then the codes with material, and those on no construct', async () => {
    let answer: ((v: unknown) => void) | null = null
    compute.mockImplementation((_p: number, req: { rows: { key: string }[] }) => (req.rows[0]?.key.startsWith('__listing__')
      ? new Promise(r => { answer = r }) : Promise.resolve(displayAnswer)))
    mount()
    expect(await screen.findByText('Listing the codes with material…')).toBeInTheDocument()
    expect(screen.queryByTestId('guided-unplaced')).toBeNull()
    await waitFor(() => expect(answer).not.toBeNull())
    expect(screen.queryByTestId('guided-unplaced')).toBeNull()   // the codes answered; the listing has not
    answer!(listingAnswer)
    expect(await screen.findByTestId('guided-unplaced')).toHaveTextContent('On no construct yet: 1 code with material and 0 variables.')
    expect(screen.getByRole('rowheader', { name: 'Coaching visits' })).toBeInTheDocument()
    expect(screen.getAllByText('on no construct')).toHaveLength(1)
  })

  it('Listing: a failed listing says so, with no count — never "0 on no construct"', async () => {
    compute.mockImplementation((_p: number, req: { rows: { key: string }[] }) => (req.rows[0]?.key.startsWith('__listing__')
      ? Promise.reject(new Error('boom')) : Promise.resolve(displayAnswer)))
    mount()
    expect(await screen.findByText('The codes could not be listed')).toBeInTheDocument()
    expect(screen.queryByTestId('guided-unplaced')).toBeNull()
  })

  it('a failed codes list: its Retry asks the codes again — never the listing with no request (a stray 422)', async () => {
    const { codesApi } = await import('@/lib/api')
    vi.mocked(codesApi.list).mockRejectedValueOnce(new Error('boom'))
    mount()
    expect(await screen.findByText('The codes could not be listed')).toBeInTheDocument()
    fireEvent.click(screen.getAllByRole('button', { name: /Retry/ })[0])
    expect(await screen.findByTestId('guided-unplaced')).toBeInTheDocument()
    expect(compute.mock.calls.length).toBeGreaterThan(0)
    for (const [, req] of compute.mock.calls) expect(req).not.toBeNull()
  })

  it('with no grouping variable (an import nulled it) nothing is asked, and nothing reads "loading" or a count', async () => {
    mount({ initial: { ...display(), group_by_column_id: null } })
    expect(await screen.findByText(NO_GROUPING_TEXT)).toBeInTheDocument()
    expect(screen.queryByText(/Listing the codes|Computing the joint display/)).toBeNull()
    expect(screen.queryByTestId('guided-unplaced')).toBeNull()
    expect(compute).not.toHaveBeenCalled()
  })

  it('no group values: the server’s reason, the Compact view’s sentence — never "nothing has material"', async () => {
    const empty = { ...base, unavailable_reason: 'no_group_values', groups: [], rows: [] }
    compute.mockImplementation(() => Promise.resolve(empty))
    mount()
    expect(await screen.findByText(/Nobody has a value for Gain — check that R’s rows are linked to participants\./)).toBeInTheDocument()
    expect(screen.queryByText('Nothing in this strand has material yet.')).toBeNull()
    expect(screen.queryByTestId('guided-unplaced')).toBeNull()
  })

  it('D361: blind with no viewer id asks nothing and says why — never the grouping sentence', async () => {
    mount({ withholding: true, self: null })
    expect(await screen.findByText(DISPLAY_NO_VIEWER_TEXT)).toBeInTheDocument()
    expect(screen.queryByText(NO_GROUPING_TEXT)).toBeNull()
    expect(screen.queryByText(/Listing the codes|Computing the joint display/)).toBeNull()
    expect(compute).not.toHaveBeenCalled()
  })

  it('both reads go under the VIEW’s scope (blind: the viewer alone)', async () => {
    mount({ withholding: true })
    await screen.findByTestId('guided-unplaced')
    expect(compute).toHaveBeenCalledTimes(2)
    for (const [, req] of compute.mock.calls) expect((req as { coder_ids: number[] }).coder_ids).toEqual([7])
  })

  it('Matching: every construct offered equally, in order; choosing writes NOTHING; Place is ONE commit to a row’s bindings', async () => {
    setKept('jd-guided-step:dk', 'matching')
    mount()
    const select = await screen.findByLabelText('Construct for Coaching visits (Interviews)')
    expect(within(select).getAllByRole('option').map(o => o.textContent))
      .toEqual(['Choose a construct…', 'Planning', 'Coaching', 'A new construct named after it'])
    expect(within(select).getAllByRole('option').some(o => (o as HTMLOptionElement).disabled)).toBe(false)
    const place = screen.getByRole('button', { name: 'Place Coaching visits (Interviews)' })
    expect(place).toBeDisabled()
    // WCAG 3.2.2: a change of the select (arrow keys on a closed select, on Windows) places nothing.
    const before = current
    fireEvent.change(select, { target: { value: 'r2' } })
    expect(current).toBe(before)
    fireEvent.click(place)
    expect(current.rows[1].bindings).toEqual({ iv: { code_ids: [33], column_ids: [], marked_formed: false } })
    expect(current.rows[1].fits).toEqual([])
    expect(current.rows).toHaveLength(2)
  })

  it('#1660: a placement takes its own control away — focus lands on the item now in its place, then on the tab', async () => {
    const twoUnplaced = { ...base, rows: [row('__listing__0', { iv: strandEntry('codes', [
      codeStrand(31, 'Planning time', 2), codeStrand(33, 'Coaching visits', 1), codeStrand(35, 'Peer collaboration', 1)]) })] }
    compute.mockImplementation((_p: number, req: { rows: { key: string }[] }) =>
      Promise.resolve(req.rows[0]?.key.startsWith('__listing__') ? twoUnplaced : displayAnswer))
    setKept('jd-guided-step:dk', 'matching')
    mount()
    fireEvent.change(await screen.findByLabelText('Construct for Coaching visits (Interviews)'), { target: { value: 'r2' } })
    const place = screen.getByRole('button', { name: 'Place Coaching visits (Interviews)' })
    place.focus()
    fireEvent.click(place)
    const next = await screen.findByLabelText('Construct for Peer collaboration (Interviews)')
    await waitFor(() => expect(document.activeElement).toBe(next))
    // The last one: no item left, so the Matching tab — never <body>.
    fireEvent.change(next, { target: { value: 'r2' } })
    const placeLast = screen.getByRole('button', { name: 'Place Peer collaboration (Interviews)' })
    placeLast.focus()
    fireEvent.click(placeLast)
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('tab', { name: '2 · Matching' })))
    expect(current.rows[1].bindings.iv.code_ids).toEqual([33, 35])
  })

  it('POSITIVE CONTROL: a placement made without focus on the control moves nothing', async () => {
    setKept('jd-guided-step:dk', 'matching')
    mount()
    fireEvent.change(await screen.findByLabelText('Construct for Coaching visits (Interviews)'), { target: { value: 'r2' } })
    const close = screen.getAllByRole('button', { name: 'Close' })[0]
    close.focus()
    fireEvent.click(screen.getByRole('button', { name: 'Place Coaching visits (Interviews)' }))
    await new Promise(r => requestAnimationFrame(() => r(null)))
    expect(document.activeElement).toBe(close)
  })

  it('r3-3: at the display’s row cap, the new construct is offered disabled, saying why', async () => {
    setKept('jd-guided-step:dk', 'matching')
    const rows = Array.from({ length: MAX_CONSTRUCTS }, (_, i) => ({ key: `k${i}`, construct: `C${i}`, bindings: i === 0 ? { iv: { code_ids: [31] } } : {} }))
    const d = readDisplay({ ...display(), rows })
    current = d
    mount({ initial: d })
    const select = await screen.findByLabelText('Construct for Coaching visits (Interviews)')
    const last = within(select).getAllByRole('option').pop() as HTMLOptionElement
    expect([last.textContent, last.disabled]).toEqual([`A new construct named after it (the display holds ${MAX_CONSTRUCTS} constructs)`, true])
  })

  it('Matching: a strand not measured on a construct says why (#1659), in the grid', async () => {
    setKept('jd-guided-step:dk', 'matching')
    mount()
    const grid = await screen.findByRole('table', { name: 'Each construct, and what it holds from each strand' })
    const coaching = within(grid).getByRole('rowheader', { name: 'Coaching' }).closest('tr')!
    expect(within(coaching).getByText('Not measured: no code bound')).toBeInTheDocument()
    expect(within(coaching).getByText('Not measured: no variable bound')).toBeInTheDocument()
  })

  it('D317: a construct at the server’s cap for the strand is offered disabled, saying why', async () => {
    setKept('jd-guided-step:dk', 'matching')
    const full = Array.from({ length: MAX_IDS_PER_BINDING }, (_, i) => i + 100)
    const d = readDisplay({ ...display(), rows: [display().rows[0], { key: 'r2', construct: 'Coaching', bindings: { iv: { code_ids: full } } }] })
    current = d
    mount({ initial: d })
    const select = await screen.findByLabelText('Construct for Coaching visits (Interviews)')
    const options = within(select).getAllByRole('option') as HTMLOptionElement[]
    expect(options.map(o => [o.textContent, o.disabled])).toEqual([
      ['Choose a construct…', false], ['Planning', false], [`Coaching (holds ${MAX_IDS_PER_BINDING} from this strand)`, true],
      ['A new construct named after it', false],
    ])
  })

  it('Checking: the computed checks and the debrief line; the steps move by arrow key (no step locked)', async () => {
    mount()
    const listing = await screen.findByRole('tab', { name: '1 · Listing' })
    listing.focus()
    fireEvent.keyDown(listing, { key: 'ArrowRight' })
    fireEvent.keyDown(screen.getByRole('tab', { name: '2 · Matching' }), { key: 'ArrowRight' })
    expect(await screen.findByText(/A peer debrief is a check only a person can make/)).toBeInTheDocument()
    expect(await screen.findByText('Coaching: no meta-inference written yet.')).toBeInTheDocument()
    expect(screen.getByText('Coaching: Interviews is not measured — no code bound.')).toBeInTheDocument()
    expect(screen.getByText(/Coaching: Interviews · Baseline survey is not applicable/)).toBeInTheDocument()
  })

  it('Pillar building: the meta-inference is the open construct’s editor — its save stamps the numbers under the view’s scope', async () => {
    setKept('jd-guided-step:dk', 'pillar')
    mount()
    const text = await screen.findByLabelText('Meta-inference for Planning')
    fireEvent.change(text, { target: { value: 'Both strands say planning time matters.' } })
    await waitFor(() => expect(screen.getByRole('button', { name: 'Save meta-inference for Planning' })).toBeEnabled())
    // The numbers must have answered for a stamp (D168.5).
    await waitFor(() => expect(screen.queryByText(/Computing the joint display/)).toBeNull())
    fireEvent.click(screen.getByRole('button', { name: 'Save meta-inference for Planning' }))
    expect(current.rows[0].meta_inference).toMatchObject({ text: 'Both strands say planning time matters.', author_id: 7 })
    // #1672 D353: a non-blind viewer's stamp records "all" — the compute's own scope, handed in.
    expect(current.rows[0].baseline?.scope).toBe('all')
  })

  it('Pillar building waits for the numbers (D168.5): no editor while they are computing — a save then would carry no stamp', async () => {
    compute.mockImplementation((_p: number, req: { rows: { key: string }[] }) =>
      (req.rows[0]?.key.startsWith('__listing__') ? Promise.resolve(listingAnswer) : new Promise(() => {})))
    setKept('jd-guided-step:dk', 'pillar')
    mount()
    expect(await screen.findByText('Computing the joint display…')).toBeInTheDocument()
    expect(screen.queryByLabelText(/Meta-inference for/)).toBeNull()
    expect(screen.queryByRole('button', { name: /Save meta-inference/ })).toBeNull()
  })

  it('Pillar building names a nameless construct as its heading does, on every control (#1714)', async () => {
    setKept('jd-guided-step:dk', 'pillar')
    const d = readDisplay({ ...display(), rows: [display().rows[0], { key: 'r2', construct: '  ', bindings: {} }] })
    current = d
    mount({ initial: d })
    expect(await screen.findByRole('heading', { name: 'Construct 2' })).toBeInTheDocument()
    expect(screen.getByLabelText('Meta-inference for Construct 2')).toBeInTheDocument()
    expect(screen.queryByLabelText('Meta-inference for this construct')).toBeNull()
  })

  it('Write-up: opens the Report view through the view’s own switch, and closes', async () => {
    setKept('jd-guided-step:dk', 'writeup')
    const onOpenChange = mount()
    fireEvent.click(await screen.findByRole('button', { name: 'Open the Report view' }))
    expect(onOpenChange).toHaveBeenCalledWith(false)
    expect(localStorage.getItem('mm-joint-display-view:dk')).toBe('report')
  })

  // #1827 (d) — CONFIRMED 2026-11-26f: offered when the display was already in Report, where it
  // only closed the dialog.
  it('#1827 (d): with the display already in Report, Write-up says so and offers no button', async () => {
    setKept('jd-guided-step:dk', 'writeup')
    setKept('jd-view:dk', 'report')
    mount()
    expect(await screen.findByText('The display already shows the Report view.')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Open the Report view' })).toBeNull()
  })

  // #1827 (b) — CONFIRMED blind: "under the display’s coder scope" did not say whose coding was
  // counted, and the display's own notice saying so is behind the dialog.
  it('#1827 (b): Listing says whose coding it counts — the viewer’s alone while blind', async () => {
    mount({ withholding: true })
    expect(await screen.findByText(/in this strand’s own sources, counting your own coding only \(blind mode\)\./)).toBeInTheDocument()
  })

  it('#1827 (b) positive control: not blind, it counts every person’s coding (the people’s layer — never a model’s)', async () => {
    mount()
    expect(await screen.findByText(/in this strand’s own sources, counting every person’s coding\./)).toBeInTheDocument()
    expect(screen.queryByText(/blind mode/)).toBeNull()
  })

  it('#1827 (a): a survey strand with no dataset of its own says it lists every dataset’s — and, one dataset listed, names none', async () => {
    const initial = readDisplay({
      title: 'T', group_by_column_id: 11,
      strands: [
        { key: 'iv', kind: 'codes', label: 'Interviews', conversation_ids: null, document_ids: null },
        { key: 'sv', kind: 'variables', label: 'Baseline survey', dataset_id: null },
      ],
      rows: [{ key: 'r1', construct: 'Planning', bindings: { iv: { code_ids: [31] } } }],
    })
    mount({ initial })
    expect(await screen.findByText(/^Every variable of every dataset that a cell can summarise/)).toBeInTheDocument()
    expect(screen.queryByText(/^Every variable of this strand’s dataset/)).toBeNull()
    // The harness's column list holds ONE dataset, so no item is named with its dataset — the
    // sentence must not say they are (the review's find).
    expect(screen.queryByText(/named with its dataset/)).toBeNull()
  })
})
