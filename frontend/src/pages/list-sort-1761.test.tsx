/**
 * #1761 LP-2 — the three source lists with a coding-progress sort pass the WHOLE
 * list to `progressAllTied`, and disable *Most / Least coded* (*covered*) when every
 * source ties. Driven 2026-11-22 (controls round D1): with both documents at 0
 * coded, *Least coded* flipped them — by the order they were added, under a label
 * that says "coded".
 *
 * The toolbar is replaced by a recorder: Radix `Select` cannot be opened in jsdom
 * (`SourceListToolbar.test.tsx`'s note), so the CHOICES the page hands it are the
 * property. The toolbar's own rendering of a disabled choice is pinned there.
 */
import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, cleanup, screen } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router'
import type { SortChoice } from '@/lib/source-list-toolbar'
import { TooltipProvider } from '@/components/ui/tooltip'

const seen = vi.hoisted(() => ({ choices: [] as SortChoice[][] }))
const api = vi.hoisted(() => ({
  listDocuments: vi.fn(), listConversations: vi.fn(), listObservations: vi.fn(),
}))

vi.mock('@/components/SourceListToolbar', () => ({
  default: (props: { sortChoices: SortChoice[] }) => {
    seen.choices.push(props.sortChoices)
    return null
  },
}))
vi.mock('@/lib/api', async () => {
  const actual = await vi.importActual<typeof import('@/lib/api')>('@/lib/api')
  return {
    ...actual,
    documentsApi: { ...actual.documentsApi, list: (...a: unknown[]) => api.listDocuments(...a) },
    conversationsApi: { ...actual.conversationsApi, list: (...a: unknown[]) => api.listConversations(...a) },
    observationsApi: { ...actual.observationsApi, list: (...a: unknown[]) => api.listObservations(...a) },
  }
})
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() } }))
vi.mock('@/layouts/ProjectLayout', () => ({
  useProjectLayout: () => ({ projectId: 1, openCodebook: vi.fn() }),
}))

import DocumentsListPage from './DocumentsListPage'
import ConversationsListPage from './ConversationsListPage'
import ObservationsListPage from './ObservationsListPage'

afterEach(() => {
  cleanup()
  seen.choices = []
  Object.values(api).forEach(f => f.mockReset())
})

function renderPage(page: React.ReactNode) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })
  render(
    <QueryClientProvider client={qc}>
      <TooltipProvider>
        <MemoryRouter>{page}</MemoryRouter>
      </TooltipProvider>
    </QueryClientProvider>,
  )
}

/**
 * The progress pair as the page last handed it to the toolbar, read only once a
 * card of the loaded list is on screen. ⚠️ Before the list loads the page passes the
 * choices untouched (an empty list ties nothing), so reading earlier would let the
 * "acts" cases pass with no list at all.
 */
async function progressChoices(cardName: string): Promise<SortChoice[]> {
  await screen.findByText(cardName)
  const last = seen.choices[seen.choices.length - 1] ?? []
  const pair = last.filter(c => c.key === 'progress')
  expect(pair, 'the page offers its progress pair').toHaveLength(2)
  return pair
}

const doc = (id: number, coded: number) => ({
  id, name: `Doc ${id}`, created_at: '2026-10-15 10:00:00', segment_count: 4, coded_segment_count: coded,
  participant_id: null, page_count: 1, word_count: 10, extraction_warning: null, source_format: 'txt',
})
const conv = (id: number, coded: number) => ({
  id, project_id: 1, name: `Conv ${id}`, subject_id: null, conversation_date: null, status: 'imported',
  created_at: '2026-10-15T10:00:00Z', updated_at: '2026-10-15T10:00:00Z', segment_count: 4,
  coded_segment_count: coded, speaker_count: 2, code_count: 0, media_filename: null, media_format: null,
  media_type: null, media_duration_seconds: null, media_offset_seconds: 0, media_is_vbr: null,
  has_media: false, media_size_bytes: null, media_version: null,
})
const obs = (id: number, covered: number, coded: number) => ({
  id, project_id: 1, name: `Obs ${id}`, description: null, created_at: '2026-10-15T10:00:00Z',
  updated_at: '2026-10-15T10:00:00Z', segmentation_frozen_at: null, segment_count: 4,
  coded_segment_count: coded, code_count: 0, covered_seconds: covered, coverage_extent_seconds: 100,
  media_filename: 'a.mp4', media_format: 'mp4', media_type: 'video', media_duration_seconds: 100,
  media_offset_seconds: 0, media_is_vbr: null, has_media: true, media_size_bytes: 10, media_version: 1,
})

describe('#1761 LP-2 — a progress sort over a list where every source ties is disabled', () => {
  it('Documents: both at 0 coded → *Most / Least coded* disabled, "all equal"', async () => {
    api.listDocuments.mockResolvedValue([doc(11, 0), doc(12, 0)])
    renderPage(<DocumentsListPage />)
    const pair = await progressChoices('Doc 12')
    expect(pair.map(c => c.disabledReason)).toEqual(['all equal', 'all equal'])
  })

  it('Documents: one coded passage apart → the pair acts (the positive control)', async () => {
    api.listDocuments.mockResolvedValue([doc(11, 0), doc(12, 1)])
    renderPage(<DocumentsListPage />)
    const pair = await progressChoices('Doc 12')
    expect(pair.map(c => c.disabledReason)).toEqual([undefined, undefined])
  })

  it('Conversations: all three at 0 coded → disabled; one apart → acts', async () => {
    // The conversation list answers `{ conversations, total }`, not a bare array.
    api.listConversations.mockResolvedValue({ conversations: [conv(2, 0), conv(3, 0), conv(4, 0)], total: 3 })
    renderPage(<ConversationsListPage />)
    expect((await progressChoices('Conv 4')).every(c => c.disabledReason === 'all equal')).toBe(true)
    cleanup(); seen.choices = []
    api.listConversations.mockResolvedValue({ conversations: [conv(2, 0), conv(3, 0), conv(4, 2)], total: 3 })
    renderPage(<ConversationsListPage />)
    expect((await progressChoices('Conv 4')).every(c => c.disabledReason === undefined)).toBe(true)
  })

  it('Observations judge COVERAGE, not coded-of-marked: equal coverage → disabled; different → acts', async () => {
    // Different CODED counts under equal coverage: a page that judged the tie by the
    // default progress (coded-of-marked) would call this list untied.
    api.listObservations.mockResolvedValue([obs(5, 0, 0), obs(6, 0, 3)])
    renderPage(<ObservationsListPage />)
    expect((await progressChoices('Obs 6')).every(c => c.disabledReason === 'all equal')).toBe(true)
    cleanup(); seen.choices = []
    api.listObservations.mockResolvedValue([obs(5, 0, 3), obs(6, 40, 3)])
    renderPage(<ObservationsListPage />)
    expect((await progressChoices('Obs 6')).every(c => c.disabledReason === undefined)).toBe(true)
  })
})
