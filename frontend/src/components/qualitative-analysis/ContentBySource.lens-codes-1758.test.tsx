/**
 * #1758 (AL-17) — *By Source* shows the codes ticked in the Lens, and follows the coder filter.
 *
 * Driven in the 2026-11-22 controls round (P3): with every code unticked in the Lens, an
 * interview's chips and its "4 segments · 4 coded" line stayed exactly as they were, while *By
 * Code* beside it follows the ticks, the coder filter and the participant filter. Now each of
 * the four readers draws only the ticked codes (none ticked → no chip, and a line saying why),
 * and the page hands its coder FILTER in as the same lens blind mode uses (its wiring:
 * `pages/blind-scope-doors-1530.test.ts`); the participant filter says it does not apply
 * (`participant-filter.ts::FILTER_NOT_APPLIED['by-source']`, rendered by the page).
 * Fixture and mocks: `ContentBySource.viewer-1592.test.tsx`'s — Alice and Bob on T one, Bob
 * alone on T three, in all four readers.
 */
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest'
import { render, screen, cleanup } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router'

const api = vi.hoisted(() => ({
  listSegments: vi.fn(),
  getDetail: vi.fn(),
  listObservationSegments: vi.fn(),
  listTexts: vi.fn(),
}))
vi.mock('@/lib/api', () => ({
  segmentsApi: { list: api.listSegments },
  documentsApi: { getDetail: api.getDetail },
  observationsApi: { listSegments: api.listObservationSegments },
  textCodingApi: { list: api.listTexts },
  TEXT_PAGE_SIZE: 200,
}))
vi.mock('@/lib/auth-context', () => ({
  useAuth: () => ({ user: { id: 2, username: 'Alice' }, refreshAuth: vi.fn() }),
}))

import ContentBySource, { BY_SOURCE_NO_CODES_TICKED } from './ContentBySource'
import type { Code } from '@/lib/api'
import type { ListLoad, ListStatus } from '@/lib/list-status'
import { onlyCoders, type CoderLens } from '@/lib/coder-color'
import { FILTER_NOT_APPLIED, filterNotAppliedNote } from '@/lib/participant-filter'

const ALICE = 2
const BOB = 3
const READY: ListLoad = { status: 'ready', error: null, retry: () => {}, retrying: false }
const CODES = [
  { id: 10, name: 'Alice theme', color: '#16a34a', is_active: true, is_universal: false },
  { id: 11, name: 'Bob theme', color: '#dc2626', is_active: true, is_universal: false },
] as unknown as Code[]
const details = (pairs: [number, number][]) =>
  pairs.map(([code_id, user_id]) => ({ code_id, user_id, attribution: null, is_universal: false, magnitude: null, magnitude_conflict: null }))
const T_ONE = [[10, ALICE], [11, BOB]] as [number, number][]
const T_THREE = [[11, BOB]] as [number, number][]

beforeEach(() => {
  api.listSegments.mockResolvedValue({
    coded_count: 2,
    segments: [
      { id: 1, text: 'T one', speaker_name: 'Ana', is_facilitator: false, applied_codes: [10, 11], applied_code_details: details(T_ONE) },
      { id: 3, text: 'T three', speaker_name: 'Ana', is_facilitator: false, applied_codes: [11], applied_code_details: details(T_THREE) },
    ],
  })
  api.getDetail.mockResolvedValue({
    id: 8, name: 'Handbook', coded_segment_count: 2,
    segments: [
      { id: 21, text: 'T one', sequence_order: 0, heading_level: null, codes: T_ONE.map(([id, user_id]) => ({ id, user_id, name: '', color: null, is_universal: false })) },
      { id: 23, text: 'T three', sequence_order: 1, heading_level: null, codes: T_THREE.map(([id, user_id]) => ({ id, user_id, name: '', color: null, is_universal: false })) },
    ],
  })
  api.listObservationSegments.mockResolvedValue([
    { id: 31, text: 'T one', start_time: 0, end_time: 5, applied_codes: [10, 11], applied_code_details: details(T_ONE) },
    { id: 33, text: 'T three', start_time: 5, end_time: 9, applied_codes: [11], applied_code_details: details(T_THREE) },
  ])
  api.listTexts.mockResolvedValue({
    total_texts: 2, has_more: false,
    texts: [
      { dataset_value_id: 41, dataset_row_id: 1, row_identifier: 'R1', value_text: 'T one', applied_code_ids: [10, 11], applied_code_details: details(T_ONE) },
      { dataset_value_id: 43, dataset_row_id: 2, row_identifier: 'R2', value_text: 'T three', applied_code_ids: [11], applied_code_details: details(T_THREE) },
    ],
  })
})
afterEach(() => { cleanup(); vi.clearAllMocks() })

function renderReader(source: string, lensCodeIds: number[], coderLens: CoderLens | null = null) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter>
        <ContentBySource
          projectId={1} codes={CODES} codesStatus={'ready' as ListStatus} sourcesLoad={READY}
          conversations={[{ id: 5, name: 'Interview 1' }] as never}
          textColumns={[{ column_id: 7, column_name: 'Why', column_text: 'Why?', dataset_id: 2, dataset_name: 'Survey', coded_count: 2 }] as never}
          documents={[{ id: 8, name: 'Handbook' }] as never}
          observations={[{ id: 9, name: 'Playground' }] as never}
          selectedSourceId={source} onSourceSelect={() => {}} source="all"
          coderLens={coderLens} lensCodeIds={new Set(lensCodeIds)} viewerId={ALICE} blind={false}
        />
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

const READERS = [['a conversation', 'c:5'], ['a document', 'd:8'], ['an observation', 'o:9'], ['a text column', 'cc:7']] as const

describe('#1758 — By Source shows the Lens’s ticked codes', () => {
  for (const [what, source] of READERS) {
    it(`${what}: only the ticked code is drawn`, async () => {
      renderReader(source, [10])
      expect(await screen.findAllByText('Alice theme')).toHaveLength(1)
      expect(screen.queryByText('Bob theme')).not.toBeInTheDocument()
      expect(screen.queryByText(BY_SOURCE_NO_CODES_TICKED)).not.toBeInTheDocument()
    })

    it(`${what}: nothing ticked draws no code, and says why`, async () => {
      renderReader(source, [])
      expect(await screen.findByText('T three')).toBeInTheDocument()
      expect(screen.queryByText('Alice theme')).not.toBeInTheDocument()
      expect(screen.queryByText('Bob theme')).not.toBeInTheDocument()
      expect(screen.getByText(BY_SOURCE_NO_CODES_TICKED)).toBeInTheDocument()
    })

    it(`${what}: control — every code ticked draws every code`, async () => {
      renderReader(source, [10, 11])
      expect(await screen.findAllByText('Bob theme')).toHaveLength(2)
      expect(screen.getAllByText('Alice theme')).toHaveLength(1)
    })

    it(`${what}: the coder filter’s allow-list narrows the chips`, async () => {
      renderReader(source, [10, 11], onlyCoders([BOB]))
      expect(await screen.findAllByText('Bob theme')).toHaveLength(2)
      expect(screen.queryByText('Alice theme')).not.toBeInTheDocument()
    })
  }
})

describe('#1758 — the participant filter says it does not apply to By Source', () => {
  it('has its sentence, shown only while a filter is on', () => {
    expect(filterNotAppliedNote('by-source', true)).toBe(FILTER_NOT_APPLIED['by-source'])
    expect(filterNotAppliedNote('by-source', false)).toBeNull()
    expect(FILTER_NOT_APPLIED['by-source']).toMatch(/does not apply to By Source/)
  })
})
