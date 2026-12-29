/**
 * #2269 — a card on the Quote Board carried a drag handle's ARIA on the wrapper round everything in it: out
 * of *Custom* order that said `aria-disabled` over controls that all work, and in it the "press the space
 * bar" it described had nothing to press, the handle being no Tab stop.
 *
 * jsdom computes no accessibility tree and lays nothing out, so each card is given a place of its own here;
 * the tree and the real drags (keyboard and mouse) were read in Chrome.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router'
import type { QuotedExcerptItem } from '@/lib/api'

const board = vi.hoisted(() => ({ getConfig: vi.fn(), updateConfig: vi.fn() }))
vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api')>()), quoteBoardApi: board,
}))
vi.mock('sonner', () => ({ toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() }) }))

import QuoteBoardView from './QuoteBoardView'

const quote = (id: number, text: string) => ({
  excerpt_id: id, source_type: 'segment', segment_id: 100 + id, dataset_value_id: null, text, full_segment_text: text,
  is_sub_segment: false, start_offset: null, end_offset: null, start_time: null, end_time: null,
  segment_start_time: null, segment_end_time: null, speaker_name: 'E189', speaker_is_facilitator: false,
  participant_id: 402, participant_name: 'E189', source_name: 'Exit', sequence_order: id, conversation_id: 9,
  conversation_date: null, conversation_sort_key: null, document_id: null, document_name: null,
  observation_id: null, observation_name: null, dataset_id: null, dataset_name: null, column_id: null, column_name: null,
  applied_code_ids: [], applied_codes: [], applied_code_details: [], excerpt_note: null, context_before: null,
  context_before_speaker: null, created_at: '2026-07-18T00:00:00+00:00',
}) as unknown as QuotedExcerptItem

const WORDS = ['The first quote', 'The second quote', 'The third quote']
const HEIGHT = 100

beforeEach(() => {
  vi.clearAllMocks()
  board.getConfig.mockResolvedValue({ custom_orders: {} })
  board.updateConfig.mockImplementation(async (_p: number, body: unknown) => body)
  globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver
  Element.prototype.scrollIntoView = vi.fn()
  // One column of cards, 100 px each: a card's element is the drag's node, the parent of its `article`.
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    const i = [...document.querySelectorAll('[role=article]')].findIndex(a => a === this || a.parentElement === this)
    return new DOMRect(0, Math.max(i, 0) * HEIGHT, 300, HEIGHT - 10)
  })
})
afterEach(() => { cleanup(); vi.restoreAllMocks() })

async function renderBoard(sortMode: 'source' | 'custom') {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter>
        <QuoteBoardView
          viewerId={1} projectId={1} codes={[]} codesStatus="ready" filterParams={{}} groupBy="none" sortMode={sortMode}
          quoteData={{
            excerpts: WORDS.map((w, i) => quote(i + 1, w)), total_excerpts: 3, total_conversation_excerpts: 3,
            total_comment_excerpts: 0, total_document_excerpts: 0, total_observation_excerpts: 0,
          }}
          density="quote" setSrAnnouncement={vi.fn()} blind={false} blindSettled fileScope={null}
        />
      </MemoryRouter>
    </QueryClientProvider>,
  )
  await waitFor(() => expect(screen.getAllByRole('article')).toHaveLength(3))
}
const handle = (words: string) => screen.getByRole('button', { name: `Drag to reorder: ${words}` })
const said = () => document.querySelector('[id^=DndLiveRegion]')?.textContent
const press = async (el: Element, code: string) => {
  await act(async () => { fireEvent.keyDown(el, { code, key: code }); await new Promise(r => setTimeout(r, 30)) })
}

describe('#2269 — a quote card and its drag handle', () => {
  it('🔴 out of *Custom* order nothing in a card, or round it, says it is unavailable or a drag', async () => {
    await renderBoard('source')
    const card = screen.getAllByRole('article')[0]
    expect(within(card).getByRole('link', { name: 'E189' })).toBeInTheDocument()
    for (const el of [card, ...card.querySelectorAll('*')]) {
      expect(el.closest('[aria-disabled=true]'), el.outerHTML.slice(0, 80)).toBeNull()
    }
    expect(card.parentElement!.closest('[role=button], [tabindex], [aria-describedby]')).toBeNull()
    expect(screen.queryByRole('button', { name: /^Drag to reorder/ })).toBeNull()
  })

  it('in *Custom* order the handle, not the card, has the Tab stop and the instruction, and names its quote', async () => {
    await renderBoard('custom')
    await waitFor(() => expect(handle(WORDS[0])).toHaveAccessibleDescription(/press the space bar/))
    for (const words of WORDS) expect(handle(words).tabIndex).toBe(0)
    expect(screen.getAllByRole('article')[0].parentElement!.closest('[role=button], [tabindex]')).toBeNull()
  })

  it('🔴 the instruction is true: Space, an arrow and Space move the quote, and each step is said by position', async () => {
    await renderBoard('custom')
    const grip = handle(WORDS[0])
    act(() => grip.focus())
    await press(grip, 'Space')
    expect(said()).toBe('Picked up quote, position 1 of 3: "The first quote"')
    await press(grip, 'ArrowDown')
    expect(said()).toBe('Over position 2 of 3')
    await press(grip, 'Space')
    expect(said()).toBe('Moved quote to position 2 of 3: "The first quote"')
    await waitFor(() => expect(board.updateConfig).toHaveBeenCalledTimes(1))
    expect(Object.values(board.updateConfig.mock.calls[0][1].custom_orders)).toEqual([[2, 1, 3]])
  })

  it('Escape puts it back, and says so', async () => {
    await renderBoard('custom')
    const grip = handle(WORDS[0])
    act(() => grip.focus())
    await press(grip, 'Space')
    await press(grip, 'ArrowDown')
    await press(grip, 'Escape')
    expect(said()).toBe('Reorder cancelled')
    expect(board.updateConfig).not.toHaveBeenCalled()
  })
})
