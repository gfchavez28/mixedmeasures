/**
 * #1761 — the Notes pane's controls, each in the state where it used to do nothing
 * or say the wrong thing (controls round 2026-11-22, D1 and P3):
 *
 * - LP-6: a source chip with nothing under it said "No notes yet" while notes
 *   existed under All.
 * - LP-7: *Archived* added archived notes with no marker and no way back; pressed
 *   with nothing archived, it changed nothing.
 * - LP-12: a note's speaker chip focused the WHOLE conversation under the speaker's
 *   name. The driver could not show the contrast (both notes had one speaker); the
 *   fixture here has two speakers in one conversation.
 * - LP-9 (this pane's half): a focus dimmed only CARDS, so with the groups collapsed
 *   (the default) nothing on screen changed.
 */
import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, cleanup, waitFor, fireEvent, within } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router'

const list = vi.fn()
const restore = vi.fn()
vi.mock('@/lib/api', () => ({
  allNotesApi: { list: (...a: unknown[]) => list(...a) },
  notesApi: { restore: (...a: unknown[]) => restore(...a) },
}))
vi.mock('@/lib/theme-context', () => ({ useTheme: () => ({ isDark: false }) }))
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }))

import AllNotesPanel from './AllNotesPanel'

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

const note = (id: number, content: string, over: Record<string, unknown> = {}) => ({
  id, content, sequence_number: id, segment_id: null, segment_text: null,
  created_at: '2026-07-01T09:00:00+00:00', is_archived: false, ...over,
})

/** One conversation, two speakers, one note each; one text response. No documents. */
const response = (over: { archived?: boolean } = {}) => ({
  conversations: [{
    conversation_id: 5,
    conversation_name: 'FG – High Gain A',
    general_notes: [],
    speakers: [
      { speaker_id: 31, speaker_name: 'Maria', notes: [note(1, 'Maria on planning time', { is_archived: !!over.archived })] },
      { speaker_id: 32, speaker_name: 'David', notes: [note(2, 'David on pacing')] },
    ],
  }],
  texts: [{
    column_id: 3, column_name: 'Open response', column_text: 'What would you change?',
    rows: [{
      dataset_row_id: 9, row_label: 'R-009',
      notes: [{ ...note(3, 'Mentions the rubric'), dataset_value_id: 61, source_text: 'more time' }],
    }],
  }],
  documents: [],
  observations: [],
})

function renderPanelWithClient(props: Partial<React.ComponentProps<typeof AllNotesPanel>> = {}) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })
  const view = render(
    <MemoryRouter>
      <QueryClientProvider client={qc}>
        <AllNotesPanel projectId={1} {...props} />
      </QueryClientProvider>
    </MemoryRouter>,
  )
  return { ...view, qc }
}
const renderPanel = (props: Partial<React.ComponentProps<typeof AllNotesPanel>> = {}) => renderPanelWithClient(props)

const header = (name: RegExp) => screen.getByRole('button', { name })
const expand = (name: RegExp) => fireEvent.click(header(name))

describe('LP-6 — a source chip with nothing under it', () => {
  it('names the kind it is empty of, and offers the notes under All', async () => {
    list.mockResolvedValue(response())
    renderPanel()
    await screen.findByText('FG – High Gain A')
    fireEvent.click(screen.getByRole('button', { name: 'Documents' }))
    expect(await screen.findByText('No notes on documents')).toBeInTheDocument()
    expect(screen.queryByText('No notes yet')).toBeNull()
    const back = screen.getByRole('button', { name: 'Show all 3 notes' })
    back.focus()
    fireEvent.click(back)
    expect(await screen.findByText('FG – High Gain A')).toBeInTheDocument()
    // The press unmounted its own button; focus went to the chip it chose.
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'All' }))
  })

  it('a project with no notes at all still says "No notes yet" (the positive control)', async () => {
    list.mockResolvedValue({ conversations: [], texts: [], documents: [], observations: [] })
    renderPanel()
    fireEvent.click(await screen.findByRole('button', { name: 'Documents' }))
    expect(await screen.findByText('No notes yet')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /^Show all/ })).toBeNull()
  })
})

describe('LP-7 — archived notes are marked, and can be restored', () => {
  it('an archived note shown by *Archived* says so and offers Restore; an active one does not', async () => {
    list.mockResolvedValue(response({ archived: true }))
    restore.mockResolvedValue({})
    renderPanel()
    await screen.findByText('FG – High Gain A')
    fireEvent.click(screen.getByRole('button', { name: 'Show archived notes' }))
    await waitFor(() => expect(list).toHaveBeenLastCalledWith(1, undefined, true))
    // A new key: the list reloads before its groups are back.
    fireEvent.click(await screen.findByRole('button', { name: /FG – High Gain A/ }))
    expect(await screen.findByText('Archived')).toBeInTheDocument()
    expect(screen.getAllByRole('button', { name: /^Restore note/ })).toHaveLength(1)
    expect(screen.getByRole('button', { name: 'Restore note N-1' })).toBeInTheDocument()
  })

  it('Restore sends the restore, refetches, and the marker goes', async () => {
    list.mockResolvedValue(response({ archived: true }))
    restore.mockResolvedValue({})
    renderPanel()
    await screen.findByText('FG – High Gain A')
    fireEvent.click(screen.getByRole('button', { name: 'Show archived notes' }))
    fireEvent.click(await screen.findByRole('button', { name: /FG – High Gain A/ }))
    const button = await screen.findByRole('button', { name: 'Restore note N-1' })
    button.focus()
    list.mockResolvedValue(response({ archived: false }))
    fireEvent.click(button)
    await waitFor(() => expect(restore).toHaveBeenCalledWith(1, 1))
    await waitFor(() => expect(screen.queryByText('Archived')).toBeNull())
    expect(screen.queryByRole('button', { name: /^Restore note/ })).toBeNull()
    // The button unmounted with focus on it; focus goes to the card's other control.
    const card = screen.getByText('Maria on planning time').closest('div.group') as HTMLElement
    expect(document.activeElement).not.toBe(document.body)
    expect(document.activeElement).toBe(within(card).getByRole('link', { name: "Open this note's conversation" }))
  })

  it('pressed with nothing archived, the toggle says so — on screen and in the live region', async () => {
    list.mockResolvedValue(response())
    renderPanel()
    await screen.findByText('FG – High Gain A')
    expect(screen.queryByText('No archived notes')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Show archived notes' }))
    // The visible line, and the always-mounted polite region speaking it.
    await waitFor(() => expect(screen.getAllByText('No archived notes')).toHaveLength(2))
    const spoken = screen.getAllByText('No archived notes').find(el => el.getAttribute('aria-live') === 'polite')
    expect(spoken).toBeDefined()
  })

  it('Restore refreshes the source’s badges and the project counts, not only the notes lists', async () => {
    list.mockResolvedValue(response({ archived: true }))
    restore.mockResolvedValue({ segment_id: null })
    const { qc } = renderPanelWithClient()
    const spy = vi.spyOn(qc, 'invalidateQueries')
    await screen.findByText('FG – High Gain A')
    fireEvent.click(screen.getByRole('button', { name: 'Show archived notes' }))
    fireEvent.click(await screen.findByRole('button', { name: /FG – High Gain A/ }))
    fireEvent.click(await screen.findByRole('button', { name: 'Restore note N-1' }))
    await waitFor(() => expect(restore).toHaveBeenCalled())
    await waitFor(() => {
      const keys = spy.mock.calls.map(([f]) => JSON.stringify(f?.queryKey))
      for (const key of [['notes', 5], ['segments', 5], ['project-summary', 1], ['all-notes', 1]]) {
        expect(keys).toContain(JSON.stringify(key))
      }
    })
  })

  it('a note whose passage was merged since stays on it, and the toast says how it comes back (#1802)', async () => {
    const { toast } = await import('sonner')
    const onTurn = response({ archived: true })
    onTurn.conversations[0].speakers[0].notes[0].segment_id = 113 as unknown as null
    list.mockResolvedValue(onTurn)
    restore.mockResolvedValue({ segment_id: 113, passage_hidden: 'merged' })
    renderPanel()
    await screen.findByText('FG – High Gain A')
    fireEvent.click(screen.getByRole('button', { name: 'Show archived notes' }))
    fireEvent.click(await screen.findByRole('button', { name: /FG – High Gain A/ }))
    fireEvent.click(await screen.findByRole('button', { name: 'Restore note N-1' }))
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith(
      'Note restored. Its passage has been merged since, so the note shows on it again if the merge is undone.',
    ))
  })

  it('…and a note restored onto its passage gets the plain toast (the positive control)', async () => {
    const { toast } = await import('sonner')
    const onTurn = response({ archived: true })
    onTurn.conversations[0].speakers[0].notes[0].segment_id = 113 as unknown as null
    list.mockResolvedValue(onTurn)
    restore.mockResolvedValue({ segment_id: 113 })
    renderPanel()
    await screen.findByText('FG – High Gain A')
    fireEvent.click(screen.getByRole('button', { name: 'Show archived notes' }))
    fireEvent.click(await screen.findByRole('button', { name: /FG – High Gain A/ }))
    fireEvent.click(await screen.findByRole('button', { name: 'Restore note N-1' }))
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Note restored'))
  })

  it('…and says nothing when something IS archived (the positive control)', async () => {
    list.mockResolvedValue(response({ archived: true }))
    renderPanel()
    await screen.findByText('FG – High Gain A')
    fireEvent.click(screen.getByRole('button', { name: 'Show archived notes' }))
    await waitFor(() => expect(list).toHaveBeenLastCalledWith(1, undefined, true))
    await screen.findByText('FG – High Gain A')
    expect(screen.queryByText('No archived notes')).toBeNull()
  })
})

describe('LP-12 — a name chip focuses the person it names', () => {
  it('a speaker chip focuses THAT speaker, not the conversation', async () => {
    list.mockResolvedValue(response())
    const onFocus = vi.fn()
    renderPanel({ onFocus })
    await screen.findByText('FG – High Gain A')
    expand(/FG – High Gain A/)
    fireEvent.click(await screen.findByRole('button', { name: 'Focus on notes about Maria' }))
    expect(onFocus).toHaveBeenCalledWith('speaker', 31, 'Maria', expect.any(String))
  })

  it('a text response’s chip focuses its record', async () => {
    list.mockResolvedValue(response())
    const onFocus = vi.fn()
    renderPanel({ onFocus })
    await screen.findByText('Open response')
    expand(/Open response/)
    fireEvent.click(await screen.findByRole('button', { name: 'Focus on notes about R-009' }))
    expect(onFocus).toHaveBeenCalledWith('dataset_row', 9, 'R-009', expect.any(String))
  })

  it('focused on Maria: her note stays, David’s in the SAME conversation dims', async () => {
    list.mockResolvedValue(response())
    renderPanel({ onFocus: vi.fn(), focusedType: 'speaker', focusedEntityId: 31 })
    await screen.findByText('FG – High Gain A')
    expand(/FG – High Gain A/)
    const card = (text: string) => screen.getByText(text).closest('div.group') as HTMLElement
    expect(card('Maria on planning time').style.opacity).toBe('')
    expect(card('David on pacing').style.opacity).toBe('0.35')
    expect(screen.getByRole('button', { name: 'Focus on notes about Maria' })).toHaveAttribute('aria-pressed', 'true')
  })
})

// Name-sweep run 18 (2026-11-27l), confirmed in Chrome's tree: the name chip was
// `button "Focus on notes about Amara Okafor" description="Focus on notes about Amara Okafor"`
// (#1841 (c)) and the type chip `button "Conversation"`, the act only in its `title` (#1842 (c)).
// jsdom's description computation sees a same-element `title` (frontend-a11y.md, #1287).
describe('#1841 (c) / #1842 (c) — each chip is named by its act, and says it once', () => {
  it('the name chip is not described by its own name', async () => {
    list.mockResolvedValue(response())
    renderPanel({ onFocus: vi.fn() })
    await screen.findByText('FG – High Gain A')
    expand(/FG – High Gain A/)
    const chip = await screen.findByRole('button', { name: 'Focus on notes about Maria' })
    expect(chip).toHaveAccessibleDescription('')
    // The hover words are kept for the pointer, on a child the tree does not read.
    expect(chip.querySelector('[aria-hidden="true"][title="Focus on notes about Maria"]')).not.toBeNull()
  })

  it('the type chip is named by its act, contains its visible word, and is not described by it', async () => {
    list.mockResolvedValue(response())
    const onFocus = vi.fn()
    renderPanel({ onFocus })
    await screen.findByText('FG – High Gain A')
    expand(/FG – High Gain A/)
    const chips = await screen.findAllByRole('button', { name: 'Focus on Conversation notes' })
    expect(chips.length).toBeGreaterThan(0)
    for (const chip of chips) {
      expect(chip).toHaveTextContent('Conversation')   // WCAG 2.5.3: the name contains the label
      expect(chip).toHaveAccessibleDescription('')
    }
    expect(screen.queryByRole('button', { name: 'Conversation' })).toBeNull()
    expect(chips[0]).toHaveAttribute('aria-pressed', 'false')
    fireEvent.keyDown(chips[0], { key: 'Enter' })
    expect(onFocus).toHaveBeenCalledWith('conversation', null, 'Conversation', expect.any(String))
  })

  it('the type chip says when its focus is on (a second press clears it), and not for a person’s focus', async () => {
    list.mockResolvedValue(response())
    const { unmount } = renderPanel({ onFocus: vi.fn(), focusedType: 'conversation', focusedEntityId: null })
    await screen.findByText('FG – High Gain A')
    expand(/FG – High Gain A/)
    for (const chip of await screen.findAllByRole('button', { name: 'Focus on Conversation notes' })) {
      expect(chip).toHaveAttribute('aria-pressed', 'true')
    }
    unmount()

    list.mockResolvedValue(response())
    renderPanel({ onFocus: vi.fn(), focusedType: 'speaker', focusedEntityId: 31 })
    await screen.findByText('FG – High Gain A')
    expand(/FG – High Gain A/)
    for (const chip of await screen.findAllByRole('button', { name: 'Focus on Conversation notes' })) {
      expect(chip).toHaveAttribute('aria-pressed', 'false')
    }
  })
})

describe('a record focus with no id (the memo pane’s *Focus on Row memos*)', () => {
  it('keeps every note on a record and dims the rest', async () => {
    list.mockResolvedValue(response())
    renderPanel({ focusedType: 'dataset_row', focusedEntityId: null })
    await screen.findByText('FG – High Gain A')
    expect(header(/Open response/).style.opacity).toBe('')
    expect(header(/FG – High Gain A/).style.opacity).toBe('0.35')
  })
})

describe('LP-9 — a focus is visible with the groups collapsed', () => {
  it('the header of a group with no note in focus dims; one with a note in focus does not', async () => {
    list.mockResolvedValue(response())
    renderPanel({ focusedType: 'conversation', focusedEntityId: null })
    await screen.findByText('FG – High Gain A')
    expect(header(/FG – High Gain A/).style.opacity).toBe('')
    expect(header(/Open response/).style.opacity).toBe('0.35')
  })

  it('with no focus, no header dims (the positive control)', async () => {
    list.mockResolvedValue(response())
    renderPanel()
    await screen.findByText('FG – High Gain A')
    expect(header(/FG – High Gain A/).style.opacity).toBe('')
    expect(header(/Open response/).style.opacity).toBe('')
  })
})
