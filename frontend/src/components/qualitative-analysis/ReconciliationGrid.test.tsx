/**
 * Track J · J2-5 M-1 — ReconciliationGrid: tab-visibility gate (pure) + a render
 * test (rows, dual-encoded needs-review/agree, own-cell-only editing, read-only
 * consensus column) + the #471(b) chip-navigation flows.
 */
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest'
import { render, screen, waitFor, cleanup, within, fireEvent } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

const { navigateMock, DEFAULT_RECONCILIATION } = vi.hoisted(() => ({
  navigateMock: vi.fn(),
  /**
   * The suite's standing payload. Hoisted so the #963 Tier 3 cases below — the
   * only ones that make the request FAIL — can put it back afterwards:
   * `mockRejectedValue` replaces the implementation for the rest of the file,
   * and the mock is created once at module scope.
   */
  DEFAULT_RECONCILIATION: {
    available: true,
    reason: null,
    n_coders: 2,
    coders: [{ id: 1, name: 'Alice' }, { id: 2, name: 'Bob' }],
    codes: [
      { id: 10, name: 'Positive', color: null },
      { id: 20, name: 'Negative', color: null },
    ],
    units: [
      {
        unit_type: 'segment', unit_id: 100, source_type: 'conversation', source_id: 5,
        source_label: 'Interview 1', text: 'I really liked the program.',
        by_coder: { '1': [10], '2': [20] }, engaged: [1, 2],
        consensus: [], consensus_context: {}, has_disagreement: true,
      },
      {
        unit_type: 'segment', unit_id: 101, source_type: 'conversation', source_id: 5,
        source_label: 'Interview 1', text: 'It was helpful overall.',
        by_coder: { '1': [10], '2': [10] }, engaged: [1, 2],
        consensus: [10], consensus_context: { '10': { rule: 'unanimous', agree: 2, voters: 2 } },
        has_disagreement: false,
      },
    ],
    total: 2,
    units_in_scope: 2,
    has_more: false,
  },
}))

vi.mock('@/lib/api', async () => ({
  // #963 Tier 3 — the grid's query now names a retry policy, and this whole
  // module is replaced, so the real predicate has to be handed back or `retry`
  // silently becomes `undefined` and the policy test would pass vacuously.
  retryUnanswered: (await vi.importActual<typeof import('@/lib/api/error-utils')>(
    '@/lib/api/error-utils',
  )).retryUnanswered,
  codeAnalysisApi: {
    reconciliation: vi.fn().mockResolvedValue(DEFAULT_RECONCILIATION),
    recomputeConsensus: vi.fn().mockResolvedValue({ recomputed: 0, remaining: 0 }),
  },
  codingApi: { applyCode: vi.fn(), removeCode: vi.fn() },
  textCodingApi: { applyCode: vi.fn(), removeCode: vi.fn() },
  codesApi: { create: vi.fn() },
  authApi: { switchCoder: vi.fn().mockResolvedValue({ id: 2, username: 'Bob' }) },
  // The source picker's option lists. The observation is FROZEN — an open clip
  // set is never gathered for reliability, so offering it would narrow to an
  // empty grid with no explanation.
  conversationsApi: {
    list: vi.fn().mockResolvedValue({ conversations: [{ id: 5, name: 'Interview 1' }], total: 1 }),
  },
  documentsApi: { list: vi.fn().mockResolvedValue([]) },
  observationsApi: {
    list: vi.fn().mockResolvedValue([
      { id: 7, name: 'Playground', segmentation_frozen_at: '2026-07-19T12:00:00+00:00' },
      { id: 8, name: 'Still cutting', segmentation_frozen_at: null },
    ]),
  },
}))

// useNavigate (#471b chip navigation) — spy so the deep-link target is assertable without
// a router. useCoderSwitch needs the active coder (Alice) from auth-context.
vi.mock('react-router', async (orig) => ({
  ...(await orig() as object),
  useNavigate: () => navigateMock,
}))
vi.mock('@/lib/auth-context', () => ({
  useAuth: () => ({ user: { id: 1, username: 'Alice' }, refreshAuth: vi.fn() }),
}))

import ReconciliationGrid from './ReconciliationGrid'
import {
  selectableObservations, sourceParams, sourceQueryKey,
} from '@/lib/reconciliation-source'
import { isReconciliationTabVisible } from '@/lib/qual-analysis-types'
import { codeAnalysisApi, type Code } from '@/lib/api'

afterEach(() => { cleanup(); navigateMock.mockClear() })

const CODES = [
  // `magnitude_scale` is what the project's live code list carries; the own
  // cell's chips (InlineCodeActions) read the scale from here, colleague cells
  // from the payload's legend — the same declaration by two routes.
  {
    id: 10, name: 'Positive', color: '#10b981', is_active: true, is_universal: false,
    magnitude_scale: { min: 0, max: 10, step: 1, anchors: [] },
  },
  { id: 20, name: 'Negative', color: '#ef4444', is_active: true, is_universal: false },
] as unknown as Code[]

/** #963 Tier 3 — the grid takes a REQUIRED Retry landing; the page passes its
 *  active tab. A detached ref here is what a real mount never has, so the
 *  landing itself is asserted in the load-state suite rather than this one. */
/** The client the last `renderGrid` mounted (#1337: what an act here invalidates). */
let lastClient: QueryClient | null = null
function renderGrid(currentUserId: number | null = 1, opts: { clientRetry?: boolean | number } = {}) {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: opts.clientRetry ?? false, retryDelay: 0 } },
  })
  const landing = { current: null as HTMLElement | null }
  lastClient = qc
  return render(
    <QueryClientProvider client={qc}>
      <ReconciliationGrid
        projectId={42}
        codes={CODES}
        codesStatus="ready"
        currentUserId={currentUserId}
        staleCount={3}
        setSrAnnouncement={() => {}}
        landingRef={landing}
      />
    </QueryClientProvider>,
  )
}

describe('isReconciliationTabVisible', () => {
  it('requires both multi-coder AND an existing consensus layer', () => {
    expect(isReconciliationTabVisible(true, true)).toBe(true)
    expect(isReconciliationTabVisible(false, true)).toBe(false)
    expect(isReconciliationTabVisible(true, false)).toBe(false)
    expect(isReconciliationTabVisible(false, false)).toBe(false)
  })
  it('is hidden while blind (DEC-G — reconciliation reveals every coder)', () => {
    expect(isReconciliationTabVisible(true, true, true)).toBe(false)
    expect(isReconciliationTabVisible(true, true, false)).toBe(true)
  })
})

describe('ReconciliationGrid', () => {
  it('renders coder + consensus columns and one row per unit', async () => {
    renderGrid()
    await waitFor(() => expect(screen.getByRole('grid', { name: /reconciliation/i })).toBeInTheDocument())
    expect(screen.getByRole('columnheader', { name: /Alice/ })).toBeInTheDocument()
    expect(screen.getByRole('columnheader', { name: 'Bob' })).toBeInTheDocument()
    expect(screen.getByRole('columnheader', { name: 'Consensus' })).toBeInTheDocument()
    // 2 data units rendered.
    expect(screen.getAllByRole('row')).toHaveLength(3) // header + 2 units
  })

  it('#470: dual-encodes needs-review/agree with text (not color-only) + a source-level tooltip', async () => {
    renderGrid()
    await waitFor(() => screen.getByRole('grid', { name: /reconciliation/i }))
    // "Needs review" also names the filter toggle now — target the badge by its title.
    const needsReview = screen.getByTitle(/Flagged for review/)
    expect(needsReview).toHaveTextContent('Needs review') // unit 100
    expect(screen.getByText('Agree')).toBeInTheDocument()  // unit 101
  })

  it('#471(c): marks the active coder column header with a "(you)" label', async () => {
    renderGrid(1) // Alice is active
    await waitFor(() => screen.getByRole('grid', { name: /reconciliation/i }))
    const alice = screen.getByRole('columnheader', { name: /Alice/ })
    expect(within(alice).getByText('(you)')).toBeInTheDocument()
    const bob = screen.getByRole('columnheader', { name: 'Bob' })
    expect(within(bob).queryByText('(you)')).toBeNull()
  })

  it('#477: defines "blank (reviewed)" vs "not reviewed" in the footnote legend', async () => {
    renderGrid()
    await waitFor(() => screen.getByRole('grid', { name: /reconciliation/i }))
    expect(screen.getByText(/excluded from reliability/i)).toBeInTheDocument()
  })

  it('#1333 / #1334 D16: says its count is not the Reliability tab’s Units — and, since unit 3, why', async () => {
    renderGrid()
    await waitFor(() => screen.getByRole('grid', { name: /reconciliation/i }))
    const note = screen.getByText(/so its count is not the Reliability tab's Units/)
    // D35 — a group is one row on both tabs now, so interviewer turns are the
    // only difference left; the sentence must not still say each turn of a group.
    expect(note).toHaveTextContent(/interviewer's turns/)
    expect(note).toHaveTextContent(/a group of turns is one row/)
    expect(note).not.toHaveTextContent(/each turn of a group/)
  })

  it('makes ONLY the current coder cell editable (InlineCodeActions add button)', async () => {
    renderGrid(1) // Alice is the active coder
    await waitFor(() => screen.getByRole('grid', { name: /reconciliation/i }))
    // One "Add code" affordance per row's OWN (Alice) cell → 2 units → 2 buttons.
    expect(screen.getAllByRole('button', { name: 'Add code' })).toHaveLength(2)
  })

  it('renders the consensus column read-only with the rule badge', async () => {
    renderGrid()
    await waitFor(() => screen.getByRole('grid', { name: /reconciliation/i }))
    // Unit 100 has no consensus.
    expect(screen.getByText('No consensus')).toBeInTheDocument()
    // Unit 101 consensus = Positive, unanimous → a consensus gridcell announces the rule.
    const consensusCell = screen.getByRole('gridcell', { name: /Consensus: Positive \(unanimous/ })
    expect(consensusCell).toBeInTheDocument()
    // No editable add affordance inside the consensus cell.
    expect(within(consensusCell).queryByRole('button', { name: 'Add code' })).toBeNull()
  })

  it('#471(b): a consensus chip jumps to the source segment (read-only, no switch)', async () => {
    renderGrid()
    await waitFor(() => screen.getByRole('grid', { name: /reconciliation/i }))
    const consensusCell = screen.getByRole('gridcell', { name: /Consensus: Positive \(unanimous/ })
    fireEvent.click(within(consensusCell).getByRole('button'))
    expect(navigateMock).toHaveBeenCalledWith('/projects/42/conversations/5?segment=101')
  })

  it('#471(b): a colleague chip routes through the coder-switch confirm (does not navigate yet)', async () => {
    renderGrid(1) // Alice active; Bob is the colleague
    await waitFor(() => screen.getByRole('grid', { name: /reconciliation/i }))
    // Bob's only chip is "Negative" (unit 100) — unique across the grid.
    fireEvent.click(screen.getByText('Negative'))
    expect(await screen.findByText('Code as Bob?')).toBeInTheDocument()
    expect(navigateMock).not.toHaveBeenCalled() // navigation happens only after confirm
  })

  it('#1337 — Recompute consensus refreshes what the consensus LAYER feeds, not only this grid', async () => {
    renderGrid()
    await waitFor(() => screen.getByRole('grid', { name: /reconciliation/i }))
    const qc = lastClient!
    qc.setQueryData(['code-frequencies', 42, { layer_scope: 'consensus' }], 1)
    qc.setQueryData(['canvas-qual-chart', 42, 1, {}], 1)
    fireEvent.click(screen.getByRole('button', { name: /recompute consensus/i }))
    await waitFor(() => expect(qc.getQueryState(['code-frequencies', 42, { layer_scope: 'consensus' }])?.isInvalidated).toBe(true))
    expect(qc.getQueryState(['canvas-qual-chart', 42, 1, {}])?.isInvalidated).toBe(true)
  })

  it('shows the recompute control and the stale-layer note', async () => {
    renderGrid()
    await waitFor(() => screen.getByRole('grid', { name: /reconciliation/i }))
    expect(screen.getByRole('button', { name: /recompute consensus/i })).toBeInTheDocument()
    expect(screen.getByText(/3 updates behind/i)).toBeInTheDocument()
  })

  it('arrow-navigates even when the keydown originates inside a cell (A11y-1)', async () => {
    // After the add-code popover closes, focus sits on a control INSIDE the cell.
    // Arrow keys must still move the roving tab-stop (the pre-fix exact-match guard
    // stranded it). Fire ArrowDown from the in-cell "Needs review" badge, not the cell div.
    renderGrid()
    await waitFor(() => screen.getByRole('grid', { name: /reconciliation/i }))
    expect(screen.getAllByRole('rowheader')[0]).toHaveAttribute('tabindex', '0')
    expect(screen.getAllByRole('rowheader')[1]).toHaveAttribute('tabindex', '-1')

    fireEvent.keyDown(screen.getByTitle(/Flagged for review/), { key: 'ArrowDown' })

    expect(screen.getAllByRole('rowheader')[1]).toHaveAttribute('tabindex', '0')
    expect(screen.getAllByRole('rowheader')[0]).toHaveAttribute('tabindex', '-1')
  })

  it('renders a clip row by its TIME RANGE and deep-links with ?clip=', async () => {
    // A clip's `text` is only its label and is routinely empty, so the range is
    // the identity. The deep-link param is ?clip=, not ?segment= — without that
    // arm the jump affordance was dead, and fixColleague was worse than dead
    // (it switched the active coder, then navigated nowhere).
    const { codeAnalysisApi } = await import('@/lib/api')
    ;(codeAnalysisApi.reconciliation as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      available: true, reason: null, n_coders: 2,
      coders: [{ id: 1, name: 'Alice' }, { id: 2, name: 'Bob' }],
      codes: [{ id: 10, name: 'Positive', color: null }],
      units: [{
        unit_type: 'segment', unit_id: 300, source_type: 'observation', source_id: 7,
        source_label: 'Playground', text: '',
        start_time: 62.5, end_time: 91,
        by_coder: { '1': [10], '2': [] }, engaged: [1, 2],
        consensus: [], consensus_context: {}, has_disagreement: true,
      }],
      total: 1, has_more: false,
    })
    renderGrid()
    await waitFor(() => screen.getByRole('grid', { name: /reconciliation/i }))

    expect(screen.getByText('1:02.5 – 1:31.0')).toBeInTheDocument()
    // An unlabelled clip is normal, not a defect — no "(no text)" placeholder.
    expect(screen.queryByText('(no text)')).not.toBeInTheDocument()
    expect(screen.getAllByRole('rowheader')[0]).toHaveAttribute(
      'aria-label', expect.stringContaining('Clip · Playground'))
  })

  it('omits source params until a source is chosen', async () => {
    const { codeAnalysisApi } = await import('@/lib/api')
    const spy = codeAnalysisApi.reconciliation as ReturnType<typeof vi.fn>
    spy.mockClear()
    renderGrid()
    await waitFor(() => screen.getByRole('grid', { name: /reconciliation/i }))
    expect(spy).toHaveBeenCalledWith(
      42, expect.not.objectContaining({ source_type: expect.anything() }))
  })

  it('exposes the source picker as a labelled control', async () => {
    renderGrid()
    await waitFor(() => screen.getByRole('grid', { name: /reconciliation/i }))
    expect(screen.getByRole('combobox', { name: /narrow reconciliation to one source/i }))
      .toBeInTheDocument()
  })
})

// The picker's mapping is unit-tested rather than driven through the UI: the
// behavior that matters here is the key/params pair, not the menu mechanics.
// (Radix Select DOES open in jsdom on an Enter keydown once `scrollIntoView` and the
// pointer-capture methods are stubbed — #1950's block below drives it that way.)
describe('ReconciliationSourcePicker mapping', () => {
  it('keys the query on the chosen source, and on nothing when showing all', () => {
    expect(sourceQueryKey(null)).toBeNull()
    expect(sourceQueryKey({ type: 'observation', id: 7 })).toBe('observation:7')
    // Distinct kinds sharing an id must not collide — the four id sequences are
    // independent, so the tag is the only thing keeping them apart.
    expect(sourceQueryKey({ type: 'document', id: 7 }))
      .not.toBe(sourceQueryKey({ type: 'observation', id: 7 }))
  })

  it('sends no source params when showing all sources', () => {
    expect(sourceParams(null)).toEqual({})
    expect(sourceParams({ type: 'conversation', id: 5 }))
      .toEqual({ source_type: 'conversation', source_id: 5 })
  })

  it('offers only FROZEN observations', () => {
    const rows = [
      { id: 7, segmentation_frozen_at: '2026-07-19T12:00:00+00:00' },
      { id: 8, segmentation_frozen_at: null },
    ]
    expect(selectableObservations(rows).map(o => o.id)).toEqual([7])
  })
})

describe('#35 — ratings in the grid', () => {
  const SCALE = { min: 0, max: 10, step: 1, anchors: [] }
  const RATED = {
    available: true, reason: null, n_coders: 2,
    coders: [{ id: 1, name: 'Alice' }, { id: 2, name: 'Bob' }],
    codes: [{ id: 10, name: 'Positive', color: null, scale: SCALE }],
    units: [
      {
        unit_type: 'segment', unit_id: 100, source_type: 'conversation', source_id: 5,
        source_label: 'Interview 1', text: 'Agreed code, ratings far apart.',
        by_coder: { '1': [10], '2': [10] }, engaged: [1, 2],
        ratings_by_coder: { '1': { '10': 8 }, '2': { '10': 3 } },
        consensus: [10],
        consensus_context: {
          '10': {
            rule: 'unanimous', agree: 2, voters: 2,
            magnitude: { rule: 'median', median: 5.5, n_rated: 2, spread: 5, step: 1, flag: true },
          },
        },
        has_disagreement: false, has_rating_disagreement: true,
      },
      {
        unit_type: 'segment', unit_id: 101, source_type: 'conversation', source_id: 5,
        source_label: 'Interview 1', text: 'Rated zero by one, unrated by the other.',
        by_coder: { '1': [10], '2': [10] }, engaged: [1, 2],
        // Alice rated ZERO; Bob applied it unrated — absent, never 0.
        ratings_by_coder: { '1': { '10': 0 } },
        consensus: [10],
        consensus_context: {
          '10': {
            rule: 'unanimous', agree: 2, voters: 2,
            magnitude: { rule: 'median', median: 0, n_rated: 1, spread: 0, step: 1, flag: false },
          },
        },
        has_disagreement: false, has_rating_disagreement: false,
      },
    ],
    total: 2, has_more: false,
  }

  async function renderRated(payload = RATED) {
    const { codeAnalysisApi } = await import('@/lib/api')
    ;(codeAnalysisApi.reconciliation as ReturnType<typeof vi.fn>).mockResolvedValueOnce(payload)
    renderGrid(1) // Alice is the active coder
    await waitFor(() => screen.getByRole('grid', { name: /reconciliation/i }))
  }

  it('flags a unit whose CODES agree but whose RATINGS differ, in its own words', async () => {
    await renderRated()
    expect(screen.getByText('Ratings differ')).toBeInTheDocument()
    expect(screen.getByTitle(/agree on the codes, but their ratings/)).toBeInTheDocument()
    const headers = screen.getAllByRole('rowheader')
    expect(headers[0]).toHaveAttribute('aria-label', expect.stringContaining('needs review, ratings differ'))
    expect(headers[1]).toHaveAttribute('aria-label', expect.stringContaining('agreement'))
  })

  it('announces each coder’s rating in the cell — including a rating of ZERO, and never inventing one', async () => {
    await renderRated()
    expect(screen.getByRole('gridcell', { name: 'Bob: Positive rated 3' })).toBeInTheDocument()
    // Alice's own cell is editable (InlineCodeActions), and still carries her rating.
    expect(screen.getByRole('gridcell', { name: 'Alice: Positive rated 8' })).toBeInTheDocument()
    expect(screen.getByRole('gridcell', { name: 'Alice: Positive rated 0' })).toBeInTheDocument()
    // Bob applied unit 101's code unrated: the cell says nothing about a rating.
    expect(screen.getByRole('gridcell', { name: 'Bob: Positive' })).toBeInTheDocument()
  })

  it('shows the consensus MEDIAN, and the spread flag carries the rule in its title', async () => {
    await renderRated()
    const flagged = screen.getByRole('gridcell', {
      name: /Consensus: Positive \(unanimous, 2 of 2, rated 5\.5 by 2, ratings differ by 5\)/,
    })
    expect(within(flagged).getByText('differ by 5')).toBeInTheDocument()
    expect(within(flagged).getByTitle(/more than one step \(1\) of the scale/)).toBeInTheDocument()
    const quiet = screen.getByRole('gridcell', {
      name: /Consensus: Positive \(unanimous, 2 of 2, rated 0 by 1\)/,
    })
    expect(within(quiet).queryByText(/differ by/)).toBeNull()
  })

  it('j jumps to a unit that needs review for RATINGS alone', async () => {
    // The quiet unit first, so the jump has somewhere to go.
    await renderRated({ ...RATED, units: [RATED.units[1], RATED.units[0]] })
    const headers = screen.getAllByRole('rowheader')
    expect(headers[0]).toHaveAttribute('tabindex', '0')
    fireEvent.keyDown(headers[0], { key: 'j' })
    expect(headers[1]).toHaveAttribute('tabindex', '0')
    expect(headers[0]).toHaveAttribute('tabindex', '-1')
  })

  // #1940 — `j` / `k` are bare-key shortcuts. Ctrl+K opens the project search (and Cmd+K
  // on a Mac); the grid also moved its cursor on the same press, and cancelled the key.
  it.each([
    ['Ctrl', { ctrlKey: true }],
    ['Cmd', { metaKey: true }],
    ['Alt', { altKey: true }],
  ])('%s with J or K does not move the cursor, and the key is left to the browser', async (_name, mods) => {
    await renderRated({ ...RATED, units: [RATED.units[1], RATED.units[0]] })
    const headers = screen.getAllByRole('rowheader')
    expect(fireEvent.keyDown(headers[0], { key: 'j', ...mods })).toBe(true)
    expect(fireEvent.keyDown(headers[0], { key: 'k', ...mods })).toBe(true)
    expect(headers[0]).toHaveAttribute('tabindex', '0')
    expect(headers[1]).toHaveAttribute('tabindex', '-1')
    // What reads Ctrl on purpose still does: Ctrl+End goes to the last row.
    fireEvent.keyDown(headers[0], { key: 'End', ctrlKey: true })
    expect(headers[0]).toHaveAttribute('tabindex', '-1')
  })

  it('explains the rating half of the grid once, in the legend', async () => {
    await renderRated()
    expect(screen.getByText(/The consensus rating is the median/)).toBeInTheDocument()
  })

  it('#35 merge flag — a unit whose codes AND ratings agree is still review material when a merge left a difference', async () => {
    const merged = {
      ...RATED,
      units: [{
        ...RATED.units[1],
        // Alice rated 0; her merged copy had rated it 7. Bob agrees on the code.
        ratings_by_coder: { '1': { '10': 0 }, '2': { '10': 0 } },
        rating_conflicts_by_coder: { '1': { '10': 7 } },
        consensus_context: {
          '10': {
            rule: 'unanimous', agree: 2, voters: 2,
            magnitude: { rule: 'median', median: 0, n_rated: 2, spread: 0, step: 1, flag: false },
          },
        },
        has_disagreement: false, has_rating_disagreement: false, has_merge_conflict: true,
      }],
      total: 1,
    }
    await renderRated(merged)
    expect(screen.getByText('Merge difference')).toBeInTheDocument()
    expect(screen.getByTitle(/a merge found a different rating in a coder's own copy/)).toBeInTheDocument()
    expect(screen.getAllByRole('rowheader')[0]).toHaveAttribute(
      'aria-label', expect.stringContaining('needs review, a merge left a rating difference'))
    // Alice's own cell carries both numbers; Bob's carries none of it.
    expect(screen.getByRole('gridcell', { name: 'Alice: Positive rated 0, a merged copy rated it 7' })).toBeInTheDocument()
    expect(screen.getByRole('gridcell', { name: 'Bob: Positive rated 0' })).toBeInTheDocument()
    // The chip itself shows the other number (through InlineCodeActions' details).
    expect(screen.getByTitle(/A merged copy of your coding rated this 7/)).toBeInTheDocument()
    // The consensus cell never carries a merge flag — it is not anyone's copy.
    const consensus = screen.getByRole('gridcell', { name: /^Consensus:/ })
    expect(within(consensus).queryByText(/merged copy/)).toBeNull()
  })

  it('renders a pre-#35 payload exactly as before', async () => {
    // No `ratings_by_coder`, no `has_rating_disagreement`, no `scale` — the
    // module-level fixture. Nothing about ratings appears.
    renderGrid(1)
    await waitFor(() => screen.getByRole('grid', { name: /reconciliation/i }))
    expect(screen.queryByText('Ratings differ')).toBeNull()
    // The legend's standing sentence still names the flag; no CELL carries one.
    expect(screen.queryByTitle(/more than one step/)).toBeNull()
    expect(screen.queryByText(/^differ by \d/)).toBeNull()
    expect(screen.getByRole('gridcell', { name: 'Bob: Negative · differs from consensus' })).toBeInTheDocument()
  })
})

/**
 * #1334 unit 3 session B — a segment GROUP is ONE row (D35), acting through its
 * first turn, and a coder's two ratings on one group are said (D37). The group's
 * id (900) is not a turn's, and it is deliberately EQUAL to no segment id here,
 * so a link or an action that used `unit_id` would address a turn that does not
 * exist — the anchor (102) is the only right answer.
 */
describe('#1334 unit 3 — a group of turns is one row', () => {
  const SCALE = { min: 0, max: 10, step: 1, anchors: [] }
  const GROUP = {
    unit_type: 'group', unit_id: 900, anchor_segment_id: 102, member_segment_ids: [102, 103, 104],
    source_type: 'conversation', source_id: 5, source_label: 'Interview 1',
    text: 'First turn.\nSecond turn.\nThird turn.',
    by_coder: { '1': [10], '2': [10] }, engaged: [1, 2],
    // Bob rated the code 0 on one turn and 7 on another: no rating on the group.
    ratings_by_coder: { '1': { '10': 5 } },
    group_rating_conflicts_by_coder: { '2': { '10': [0, 7] } },
    consensus: [10],
    consensus_context: {
      '10': {
        rule: 'unanimous', agree: 2, voters: 2,
        magnitude: { rule: 'median', median: 5, n_rated: 1, spread: 0, step: 1, flag: false },
      },
    },
    has_disagreement: false, has_rating_disagreement: false, has_merge_conflict: false,
    has_group_rating_conflict: true,
  }
  const QUIET = {
    unit_type: 'segment', unit_id: 101, anchor_segment_id: 101, member_segment_ids: [],
    source_type: 'conversation', source_id: 5, source_label: 'Interview 1', text: 'Before the group.',
    by_coder: { '1': [10], '2': [10] }, engaged: [1, 2],
    consensus: [10], consensus_context: { '10': { rule: 'unanimous', agree: 2, voters: 2 } },
    has_disagreement: false,
  }
  const PAYLOAD = {
    available: true, reason: null, n_coders: 2,
    coders: [{ id: 1, name: 'Alice' }, { id: 2, name: 'Bob' }],
    codes: [{ id: 10, name: 'Positive', color: null, scale: SCALE }],
    units: [QUIET, GROUP],
    total: 2, has_more: false,
  }

  async function renderGroup(payload: object = PAYLOAD) {
    const { codeAnalysisApi } = await import('@/lib/api')
    ;(codeAnalysisApi.reconciliation as ReturnType<typeof vi.fn>).mockResolvedValueOnce(payload)
    renderGrid(1) // Alice is the active coder
    await waitFor(() => screen.getByRole('grid', { name: /reconciliation/i }))
  }

  it('names the row as a group of N turns, on screen and in its name', async () => {
    await renderGroup()
    expect(screen.getByText('Group of 3 turns')).toBeInTheDocument()
    expect(screen.getAllByRole('rowheader')[1]).toHaveAttribute(
      'aria-label',
      "Group of 3 turns · Interview 1: First turn. Second turn. Third turn. · needs review, a coder rated the group's turns differently",
    )
  })

  it('a coder’s two ratings on one group are a review fact of their own words', async () => {
    await renderGroup()
    expect(screen.getByText('Turns rated differently')).toBeInTheDocument()
    expect(screen.getByTitle(/rated a code differently on different turns of this group/)).toBeInTheDocument()
    // Never the merge badge — its words would name a merged copy.
    expect(screen.queryByText('Merge difference')).toBeNull()
  })

  it('says the two numbers in the coder’s cell, and gives the chip no rating', async () => {
    await renderGroup()
    const bob = screen.getByRole('gridcell', { name: 'Bob: Positive rated 0 and 7 on different turns of the group' })
    expect(within(bob).getByText('Positive: rated 0 and 7 on different turns')).toBeInTheDocument()
    // The consensus rating rests on Alice's alone, and says so.
    expect(screen.getByRole('gridcell', { name: /Consensus: Positive \(unanimous, 2 of 2, rated 5 by 1\)/ }))
      .toBeInTheDocument()
  })

  it('links to the group’s FIRST turn, never to the group’s own id', async () => {
    await renderGroup()
    const consensus = screen.getByRole('gridcell', { name: /Consensus: Positive \(unanimous, 2 of 2, rated 5 by 1\)/ })
    fireEvent.click(within(consensus).getByRole('button'))
    expect(navigateMock).toHaveBeenCalledWith('/projects/42/conversations/5?segment=102')
  })

  it('the own cell acts on the group through its first turn', async () => {
    const { codingApi } = await import('@/lib/api')
    const removeCode = codingApi.removeCode as ReturnType<typeof vi.fn>
    removeCode.mockClear()
    await renderGroup()
    const alice = screen.getAllByRole('gridcell', { name: /^Alice: Positive/ })[1]
    fireEvent.click(within(alice).getByLabelText('Remove code Positive'))
    await waitFor(() => expect(removeCode).toHaveBeenCalledWith(102, 10))
  })

  it('j reaches a group that needs review for its split ratings alone', async () => {
    await renderGroup()
    const headers = screen.getAllByRole('rowheader')
    expect(headers[0]).toHaveAttribute('tabindex', '0')
    fireEvent.keyDown(headers[0], { key: 'j' })
    expect(headers[1]).toHaveAttribute('tabindex', '0')
  })

  it('a group with no turn to name offers no action and no link', async () => {
    await renderGroup({
      ...PAYLOAD,
      units: [{ ...GROUP, anchor_segment_id: null, member_segment_ids: [], text: '' }],
      total: 1,
    })
    expect(screen.queryByRole('button', { name: 'Add code' })).toBeNull()
    const consensus = screen.getByRole('gridcell', { name: /^Consensus:/ })
    fireEvent.click(within(consensus).getByRole('button'))
    expect(navigateMock).not.toHaveBeenCalled()
  })
})

/**
 * #963 Tier 3 — the grid waited for its request and did not distinguish a
 * FAILURE, so a settled error fell through to *"Reconciliation is unavailable
 * for this project."* — a claim about the PROJECT made because nothing had
 * answered. `IrrMatrix`'s #957 fix is the worked example; this is the same
 * shape on the same tab.
 */
describe('#963 Tier 3 — what the grid says before, and instead of, an answer', () => {
  const reconciliation = () =>
    (codeAnalysisApi as unknown as { reconciliation: ReturnType<typeof vi.fn> }).reconciliation
  /** An ANSWERED refusal: duck-typed on `status`, like the real predicates. */
  const answered500 = () => Object.assign(new Error('boom'), { status: 500 })

  // ⚠️ The call COUNTS below are the point of two of these cases, and the mock
  // lives at module scope — so the history has to be cleared per test, and the
  // standing payload put back after a persistent rejection. Without this the
  // first version of these tests read 13 and 14 calls.
  beforeEach(() => {
    reconciliation().mockReset()
    reconciliation().mockResolvedValue(DEFAULT_RECONCILIATION)
  })
  afterEach(() => {
    reconciliation().mockReset()
    reconciliation().mockResolvedValue(DEFAULT_RECONCILIATION)
  })

  it('READY and unavailable: the server’s own verdict is still said (positive control)', async () => {
    // The guard has to fail when the fix is over-applied — this sentence is
    // correct about an ANSWERED payload, and must survive.
    reconciliation().mockResolvedValueOnce({
      available: false, reason: null, n_coders: 1, coders: [], codes: [], units: [],
      total: 0, has_more: false,
    })
    renderGrid()
    expect(await screen.findByText('Reconciliation is unavailable for this project.')).toBeInTheDocument()
  })

  it('LOADING: says it is loading, and makes no claim about the project', async () => {
    reconciliation().mockReturnValueOnce(new Promise(() => {}))
    renderGrid()
    expect(await screen.findByText('Loading reconciliation…')).toBeInTheDocument()
    expect(screen.queryByText(/unavailable for this project/)).toBeNull()
    expect(screen.queryByRole('grid')).toBeNull()
  })

  it('FAILED: says the LOAD failed, offers a Retry, and never blames the project', async () => {
    reconciliation().mockRejectedValueOnce(answered500())
    renderGrid()
    expect(await screen.findByText('Reconciliation could not be loaded.')).toBeInTheDocument()
    expect(screen.queryByText(/unavailable for this project/)).toBeNull()
    // The words are true of the REQUEST, and say the project is untouched.
    expect(screen.getByText(/Nothing in your project has changed\./)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument()
  })

  it('Retry asks again and renders the grid when the second attempt answers', async () => {
    reconciliation().mockRejectedValueOnce(answered500())
    renderGrid()
    const retry = await screen.findByRole('button', { name: 'Retry' })
    expect(reconciliation()).toHaveBeenCalledTimes(1)

    fireEvent.click(retry)
    await waitFor(() => expect(screen.getByRole('grid', { name: /reconciliation/i })).toBeInTheDocument())
    expect(screen.queryByText('Reconciliation could not be loaded.')).toBeNull()
  })

  it('does NOT re-ask on its own when the server ANSWERED the refusal', async () => {
    // Under the app's own client default (`retry: 1`), so the query's
    // `retryUnanswered` is what decides. A 500 is an answer; asking again runs
    // the heaviest read on this tab twice for the same result.
    reconciliation().mockRejectedValue(answered500())
    renderGrid(1, { clientRetry: 1 })
    await screen.findByText('Reconciliation could not be loaded.')
    await new Promise(r => setTimeout(r, 30))
    expect(reconciliation()).toHaveBeenCalledTimes(1)
  })

  it('DOES re-ask once when nothing answered at all', async () => {
    // No `status` — a dropped connection, which a second ask can genuinely fix.
    reconciliation().mockRejectedValue(new Error('network down'))
    renderGrid(1, { clientRetry: 1 })
    await screen.findByText('Reconciliation could not be loaded.')
    expect(reconciliation()).toHaveBeenCalledTimes(2)
  })
})

/**
 * #1950 — an empty page claims AGREEMENT only where units exist to agree.
 *
 * The source picker lists every source; narrowed to one no two coders coded, the default
 * *Needs review* filter answered an empty page and the grid read *"All units have consensus —
 * nothing to review."* under a green tick (driven on the Ferncrest example, 2026-12-12c). The
 * server now sends `units_in_scope`, the narrowing's count BEFORE the filter; at 0 the page says
 * no two coders have coded, under either filter, with no tick.
 */
describe('#1950 — the empty page says why it is empty', () => {
  const reconciliation = () =>
    (codeAnalysisApi as unknown as { reconciliation: ReturnType<typeof vi.fn> }).reconciliation
  const empty = (unitsInScope: number) => ({
    ...DEFAULT_RECONCILIATION, units: [], total: 0, units_in_scope: unitsInScope,
  })
  const tick = () => document.querySelector('svg.text-emerald-500')
  const CONSENSUS = 'All units have consensus — nothing to review.'

  beforeEach(() => {
    reconciliation().mockReset()
    // The picker's open path calls these; jsdom has none of them.
    Element.prototype.scrollIntoView ??= vi.fn()
    Element.prototype.hasPointerCapture ??= vi.fn(() => false)
    Element.prototype.releasePointerCapture ??= vi.fn()
  })
  afterEach(() => {
    reconciliation().mockReset()
    reconciliation().mockResolvedValue(DEFAULT_RECONCILIATION)
  })

  it('positive control: units in scope, none needing review — the consensus sentence and its tick', async () => {
    reconciliation().mockResolvedValue(empty(3))
    renderGrid()
    expect(await screen.findByText(CONSENSUS)).toBeInTheDocument()
    expect(tick()).not.toBeNull()
  })

  it('nothing in scope: says no two coders have coded, claims no consensus, shows no tick', async () => {
    reconciliation().mockResolvedValue(empty(0))
    renderGrid()
    expect(await screen.findByText(
      'No two coders have coded the same source yet, so there is nothing to reconcile.',
    )).toBeInTheDocument()
    expect(screen.queryByText(CONSENSUS)).toBeNull()
    expect(tick()).toBeNull()
  })

  it('narrowed to a source no two coders coded: says so of THIS source, under either filter', async () => {
    // Every source but the chosen one answers the standing grid.
    reconciliation().mockImplementation((_pid: number, params: { source_id?: number }) =>
      Promise.resolve(params.source_id === 5 ? empty(0) : DEFAULT_RECONCILIATION))
    renderGrid()
    const picker = await screen.findByRole('combobox', { name: /narrow reconciliation to one source/i })
    fireEvent.keyDown(picker, { key: 'Enter' })
    fireEvent.click(await screen.findByRole('option', { name: 'Interview 1' }))
    const said = 'No two coders have coded this source yet, so there is nothing to reconcile here.'
    expect(await screen.findByText(said)).toBeInTheDocument()
    expect(screen.queryByText(CONSENSUS)).toBeNull()
    expect(tick()).toBeNull()
    expect(reconciliation()).toHaveBeenLastCalledWith(42, expect.objectContaining({
      source_type: 'conversation', source_id: 5, disagreements_only: true,
    }))

    // *All units* asks again and says the same — never "No coded units to show.", which
    // reads as if the source had nothing coded at all.
    fireEvent.click(screen.getByRole('tab', { name: 'All units' }))
    await waitFor(() => expect(reconciliation()).toHaveBeenLastCalledWith(42, expect.objectContaining({
      source_id: 5, disagreements_only: false,
    })))
    expect(await screen.findByText(said)).toBeInTheDocument()
    expect(screen.queryByText('No coded units to show.')).toBeNull()
  })
})
