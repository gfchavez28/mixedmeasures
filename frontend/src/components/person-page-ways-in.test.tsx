/**
 * ROADMAP row 63, session 3 (D422) — the ways in to one person's page: a turn's right-click, a
 * quote's name on the Quote Board, and the *Participant* cell of a dataset. Each is a link to the
 * address the page itself reads, and none is offered where there is nobody to open.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { relative } from 'node:path'
import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter, useLocation } from 'react-router'
import type { DatasetDataRow, QuotedExcerptItem, Segment, Speaker } from '@/lib/api'
import { personInUrl, personPagePath } from '@/lib/person-page'
import { stripComments } from '@/lib/strip-comments'
import { SOURCE_SCAN_TIMEOUT_MS, SRC_DIR, sourceFiles } from '@/test-support/source-tree'

vi.mock('@/lib/theme-context', () => ({
  useTheme: () => ({ isDark: false, mode: 'light', setMode: vi.fn() }),
}))
vi.mock('@/lib/api', async () => ({
  ...await vi.importActual<object>('@/lib/api/error-utils'),
  participantsApi: { list: () => Promise.resolve({ participants: [], total: 0 }) },
  segmentsApi: {}, speakersApi: {},
  retryUnanswered: () => false,
}))

import SegmentRow from './SegmentRow'
import QuoteCard from './qualitative-analysis/QuoteCard'
import { ParticipantCell } from './DatasetGridComponents'

const RODRIGUEZ = '/projects/4/participants?person=24'

function Address() {
  const { pathname, search } = useLocation()
  return <output data-testid="address">{pathname + search}</output>
}
const address = () => screen.getByTestId('address').textContent
function show(ui: React.ReactElement) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={['/here']}><Address />{ui}</MemoryRouter>
    </QueryClientProvider>,
  )
}
afterEach(cleanup)

describe('the address', () => {
  it('is the one the page reads', () => {
    expect(personPagePath(4, 24)).toBe(RODRIGUEZ)
    expect(personInUrl(new URLSearchParams(RODRIGUEZ.split('?')[1]))).toBe(24)
    for (const bad of ['', 'x', '0', '-3', '1.5', '9'.repeat(20)]) {
      expect(personInUrl(new URLSearchParams({ person: bad }))).toBeNull()
    }
  })

  const HAND_SPELLED = /\/participants\?|[?&]person=/
  it('🔴 is spelled in one file', () => {
    const spelled = sourceFiles({ ext: 'both', floor: 700 })
      .filter(f => HAND_SPELLED.test(stripComments(readFileSync(f, 'utf8'), f)))
      .map(f => relative(SRC_DIR, f))
    expect(spelled).toEqual(['lib/person-page.ts'])
  }, SOURCE_SCAN_TIMEOUT_MS)
  it('…and the scan would see it', () => {
    expect(HAND_SPELLED.test('to={`/projects/${id}/participants?person=${p}`}')).toBe(true)
    expect(HAND_SPELLED.test("navigate(`${base}&person=3`)")).toBe(true)
  })
})

describe('a turn’s right-click', () => {
  const speaker = (over: Partial<Speaker> = {}): Speaker => ({
    id: 3, name: 'Rodriguez', is_facilitator: false, color_index: 0, color: null,
    participant: { id: 24, identifier: 'P-24', display_name: 'Principal Rodriguez' }, ...over,
  })
  const OTHER = speaker({ id: 9, participant: { id: 99, identifier: 'P-99', display_name: 'Somebody Else' } })
  function menu(speakers: Speaker[] | undefined, over: Partial<Segment> = {}) {
    const segment = {
      id: 1, conversation_id: 7, text: 'Training, time, and trust.', speaker_id: 3, speaker_name: 'Rodriguez',
      speaker_color: null, speaker_color_index: 0, is_facilitator: false, sequence_order: 2,
      applied_codes: [], applied_code_details: [], excerpts: [], attached_notes: [], ...over,
    } as unknown as Segment
    show(
      <SegmentRow segment={segment} isSelected isUncoded={false} onClick={vi.fn()} conversationId={7}
        codes={[]} codesStatus="ready" positionInSet={3} setSize={20} projectId={4} speakers={speakers} />,
    )
    fireEvent.contextMenu(screen.getByRole('option'))
    return screen.getAllByRole('menuitem').map(i => i.textContent)
  }

  it('opens the page of the person speaking, by the name their page has', () => {
    const items = menu([OTHER, speaker()])
    expect(items.indexOf('About Principal Rodriguez')).toBe(items.indexOf('Mark as Facilitator') - 1)
    fireEvent.click(screen.getByRole('menuitem', { name: 'About Principal Rodriguez' }))
    expect(address()).toBe(RODRIGUEZ)
  })

  it('the menu is no taller than the window, and scrolls (jsdom has no layout: driven at 640×360)', () => {
    menu([speaker()])
    expect(screen.getByRole('menu').className).toMatch(/max-h-\[var\(--radix-context-menu-content-available-height\)\]/)
    expect(screen.getByRole('menu')).toHaveClass('overflow-y-auto')
  })

  it('an imported "..." is no name, so the ID is said', () => {
    expect(menu([speaker({ participant: { id: 24, identifier: 'P-24', display_name: '...' } })])).toContain('About P-24')
  })

  it.each([
    ['nobody is linked (a joined turn’s speaker too)', [OTHER, speaker({ participant: null })], {}],
    ['a facilitator, even one with a participant', [speaker()], { is_facilitator: true }],
    ['a turn without a speaker', [OTHER], { speaker_id: null }],
    ['the speakers have not loaded', undefined, {}],
  ] as [string, Speaker[] | undefined, Partial<Segment>][])('offers nothing when %s', (_, speakers, over) => {
    const items = menu(speakers, over)
    expect(items.some(i => i?.startsWith('Mark as'))).toBe(true)  // the menu did open
    expect(items.filter(i => i?.startsWith('About'))).toEqual([])
  })
})

describe('a quote’s name on the Quote Board', () => {
  const turn: QuotedExcerptItem = {
    excerpt_id: 1, source_type: 'segment', segment_id: 252, dataset_value_id: null,
    text: 'Three things.', full_segment_text: 'Three things.', is_sub_segment: false,
    start_offset: null, end_offset: null, start_time: null, end_time: null,
    segment_start_time: null, segment_end_time: null,
    speaker_name: 'Rodriguez', speaker_is_facilitator: false, participant_id: 24, participant_name: 'Principal Rodriguez',
    source_name: 'PI – Brookside', sequence_order: 19,
    conversation_id: 5, conversation_date: null, conversation_sort_key: 5,
    document_id: null, document_name: null, observation_id: null, observation_name: null,
    dataset_id: null, dataset_name: null, column_id: null, column_name: null,
    applied_code_ids: [], applied_codes: [], applied_code_details: [],
    excerpt_note: null, context_before: null, context_before_speaker: null, created_at: '2026-12-22T00:00:00+00:00',
  }
  const answer: QuotedExcerptItem = {
    ...turn, source_type: 'text', segment_id: null, dataset_value_id: 8, speaker_name: null,
    source_name: 'Survey', sequence_order: null, conversation_id: null, dataset_id: 3, column_id: 30,
  }
  const onCopy = vi.fn()
  const card = (excerpt: QuotedExcerptItem, showSpeaker = true) => show(
    <QuoteCard viewerId={1} excerpt={excerpt} projectId={4} density="quote" showNotes={false} showCodes={false}
      showSpeaker={showSpeaker} onUnquote={vi.fn()} onCopy={onCopy} />,
  )

  it.each([
    ['a turn’s', turn, 'Rodriguez', '— Rodriguez, PI – Brookside, Seg 20'],
    ['an answer’s', answer, 'Principal Rodriguez', '— Survey, Principal Rodriguez'],
  ] as const)('%s name opens their page, and the line reads as it did', (_, excerpt, name, line) => {
    card(excerpt)
    const link = screen.getByRole('link', { name })
    expect(link.closest('p')).toHaveTextContent(line)
    expect(link).toHaveAccessibleDescription('About Principal Rodriguez')
    fireEvent.click(link)
    expect(address()).toBe(RODRIGUEZ)
  })

  it.each([
    ['nobody is linked', { ...turn, participant_id: null, participant_name: null }, true],
    ['an interviewer is quoted', { ...turn, speaker_is_facilitator: true }, true],
    ['names are not shown', turn, false],
  ] as [string, QuotedExcerptItem, boolean][])('is no link when %s', (_, excerpt, showSpeaker) => {
    card(excerpt, showSpeaker)
    expect(screen.queryByRole('link')).toBeNull()
    expect(screen.getByText(/PI – Brookside, Seg 20/)).toBeInTheDocument()
  })

  it('🔴 Enter belongs to the link or button it is pressed on; on the card it opens the source', () => {
    card(turn)
    // fireEvent returns false when the key was cancelled, which is what stops the control acting.
    expect(fireEvent.keyDown(screen.getByRole('link', { name: 'Rodriguez' }), { key: 'Enter' })).toBe(true)
    expect(fireEvent.keyDown(screen.getByRole('button', { name: 'Copy quote' }), { key: 'Enter' })).toBe(true)
    expect(address()).toBe('/here')
    fireEvent.keyDown(screen.getByRole('article'), { key: 'Enter' })
    expect(address()).toBe('/projects/4/conversations/5?segment=252')
  })
})

describe('the Participant cell of a dataset', () => {
  const REFUSAL = 'This table is kept in step with the participants.'
  const row = (over: Partial<DatasetDataRow> = {}) => ({
    id: 5, participant_id: 24, participant_display_name: 'Principal Rodriguez', row_identifier: 'r1',
    submitted_at: null, values: {}, ...over,
  }) as DatasetDataRow
  const onLink = vi.fn()
  const cell = (r: DatasetDataRow, linkRefusal: string | null = null) => show(
    <table><tbody><tr>
      <ParticipantCell row={r} projectId={4} linkedParticipantMap={new Map()} onLink={onLink} linkRefusal={linkRefusal} />
    </tr></tbody></table>,
  )

  it('the small window on a linked record offers their page beside *Remove link*', () => {
    cell(row())
    expect(screen.queryByRole('link')).toBeNull()  // the name still changes the link
    fireEvent.click(screen.getByRole('button', { name: 'Change linked participant: Principal Rodriguez' }))
    expect(screen.getByRole('button', { name: 'Remove link' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('link', { name: 'Open their page' }))
    expect(address()).toBe(RODRIGUEZ)
    expect(onLink).not.toHaveBeenCalled()
  })

  it('an unlinked record has nobody to open', () => {
    cell(row({ participant_id: null, participant_display_name: null }))
    fireEvent.click(screen.getByRole('button', { name: 'Link...' }))
    expect(screen.queryByRole('link')).toBeNull()
  })

  it('in the participant table the name is the link, and the reason it can’t be changed is still said', () => {
    cell(row(), REFUSAL)
    expect(screen.queryByRole('button')).toBeNull()
    expect(screen.getByRole('cell')).toHaveTextContent(`Principal Rodriguez — ${REFUSAL}`)
    fireEvent.click(screen.getByRole('link', { name: 'Principal Rodriguez' }))
    expect(address()).toBe(RODRIGUEZ)
  })

  it('…and a record there whose person is gone is plain text', () => {
    cell(row({ participant_id: null, participant_display_name: null }), REFUSAL)
    expect(screen.queryByRole('link')).toBeNull()
    expect(screen.getByRole('cell')).toHaveTextContent('—')
  })
})
