/**
 * #1234 — the Speakers step says what became of a subtitle file, and asks which of the words
 * before a colon are names. A tick reads the file again (the names decide where its turns
 * divide), so three things can go wrong here and none on the server: a typed ID lost by the
 * second reading, an import that sends other names than the page shows, and a press that acts
 * on the reading being replaced.
 */
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest'
import { render, screen, cleanup, fireEvent, waitFor, within } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter, Route, Routes } from 'react-router'

const api = vi.hoisted(() => ({
  conversations: { list: vi.fn(), preview: vi.fn(), import: vi.fn() },
  participants: { list: vi.fn() },
}))
vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>()
  return {
    ...actual,
    conversationsApi: { ...actual.conversationsApi, ...api.conversations },
    participantsApi: { ...actual.participantsApi, ...api.participants },
  }
})
vi.mock('@/layouts/ProjectLayout', () => ({ useProjectLayout: () => ({ setBreadcrumbLabel: () => {} }) }))

import ConversationImport from './ConversationImport'

const FOUND = [
  { name: 'Maria', lines: 4, example: 'Maria: Thanks for coming.' },
  { name: 'So basically', lines: 1, example: 'So basically: we went home.' },
]

/** The server's part, small: "Speaker 1", and each accepted name. */
function read(names: string[], found = FOUND, warnings: string[] = []) {
  const speakers = [...names, 'Speaker 1'].sort()
  return {
    headers: ['Speaker', 'Text', 'Start', 'End'],
    sample_rows: [{ Speaker: 'Speaker 1', Text: 'Welcome.' }],
    total_rows: 3 + names.length,
    unique_speakers: speakers,
    detected_columns: { speaker: 'Speaker', text: 'Text', start_time: 'Start', end_time: 'End' },
    unique_values_by_column: { Speaker: speakers, Text: [] },
    overlong_records: { count: 0, header_width: 4, examples: [] },
    subtitle: {
      lines: 12, unnamed_lines: names.length ? 2 : 12, warnings,
      possible_names: found.map(f => ({ ...f, used: names.includes(f.name) })),
    },
  }
}
const serve = (found = FOUND, warnings: string[] = []) =>
  api.conversations.preview.mockImplementation(
    async (_pid: number, _file: File, names: string[] = []) => read(names, found, warnings))

async function toSpeakers(...names: string[]) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const { container } = render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={['/projects/1/conversations/import']}>
        <Routes>
          <Route path="/projects/:projectId/conversations/import" element={<ConversationImport />} />
          <Route path="*" element={<p>elsewhere</p>} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  )
  fireEvent.change(container.querySelector('#file-input')!, {
    target: { files: names.map(n => new File(['1'], n, { type: 'text/plain' })) },
  })
  fireEvent.click(await screen.findByRole('button', { name: 'Next' }))
  fireEvent.click(await screen.findByRole('button', { name: 'Continue' }))
  await screen.findByText('Map Speakers')
}

const box = (name: RegExp) => screen.getByRole('checkbox', { name })
const names = () => screen.getAllByRole('textbox').map(i => (i as HTMLInputElement).value)

beforeEach(() => {
  Object.values(api.conversations).forEach(fn => fn.mockReset())
  api.participants.list.mockReset().mockResolvedValue([])
  api.conversations.list.mockResolvedValue({ conversations: [], total: 0 })
  api.conversations.import.mockResolvedValue({ conversation: { id: 5, segment_count: 4 }, warnings: [] })
  serve()
})
afterEach(cleanup)

describe('#1234 — a subtitle file on the Speakers step', () => {
  it('a file that names nobody says how it was divided and where to go on', async () => {
    serve([])
    await toSpeakers('a.srt')
    expect(screen.getByRole('status')).toHaveTextContent(
      'This file names no speakers. Its 12 lines became 3 turns, all by Speaker 1. '
      + 'After the import, select the name on a turn to change its speaker.')
    expect(screen.queryByRole('group')).not.toBeInTheDocument()
  })

  it('a CSV says none of it', async () => {
    api.conversations.preview.mockResolvedValue({ ...read([]), subtitle: null })
    await toSpeakers('a.csv')
    expect(screen.queryByText(/became/)).not.toBeInTheDocument()
    expect(screen.queryByRole('checkbox', { name: /Maria/ })).not.toBeInTheDocument()
  })

  it('a file read as Windows text shows its words, once, and is saved again as text (#1233)', async () => {
    api.conversations.preview.mockResolvedValue({ ...read([], []), words_to_check: ['Zoë'] })
    await toSpeakers('a.srt')
    expect(screen.getByRole('note')).toHaveTextContent(
      /^This file was read as Windows text\. Check these words: Zoë.*save the original as UTF-8 text and/)
  })

  it('a CSV read as Windows text shows them on Columns too, before its headings are matched (#1233)', async () => {
    api.conversations.preview.mockResolvedValue({ ...read([]), subtitle: null, words_to_check: ['José'] })
    await toSpeakers('a.csv')
    const said = () => screen.getByRole('note')
    expect(said()).toHaveTextContent(/José.*save the original as CSV UTF-8/)
    fireEvent.click(screen.getByRole('button', { name: 'Back' }))
    await screen.findByRole('button', { name: 'Continue' })
    expect(said()).toHaveTextContent('Check these words: José')
  })

  it('what was left out is said BEFORE the import', async () => {
    serve([], ['2 subtitles were left out, words included.'])
    await toSpeakers('a.srt')
    expect(screen.getByText('2 subtitles were left out, words included.')).toBeInTheDocument()
  })

  it('lists the words before a colon, unticked, each with its line', async () => {
    await toSpeakers('a.srt')
    const asked = screen.getByRole('group', { name: 'Are any of these speakers’ names?' })
    expect(within(asked).getAllByRole('checkbox').map(c => c.getAttribute('aria-checked'))).toEqual(['false', 'false'])
    expect(box(/^So basically \(1 line\)$/)).toHaveAccessibleDescription('“So basically: we went home.”')
  })

  it('a tick reads the file again with that name, and an untick without it', async () => {
    await toSpeakers('a.srt')
    fireEvent.click(box(/^Maria/))
    await waitFor(() => expect(box(/^Maria/)).toBeChecked())
    expect(api.conversations.preview).toHaveBeenLastCalledWith(1, expect.any(File), ['Maria'])
    expect(screen.getByRole('status')).toHaveTextContent('This file’s 12 lines became 4 turns.')
    expect(names()).toContain('Maria')
    fireEvent.click(box(/^Maria/))
    await waitFor(() => expect(box(/^Maria/)).not.toBeChecked())
    expect(api.conversations.preview).toHaveBeenLastCalledWith(1, expect.any(File), [])
    expect(names()).not.toContain('Maria')
  })

  it('an ID typed over a speaker survives the second reading', async () => {
    await toSpeakers('a.srt')
    const theirs = () => screen.getByRole('textbox', { name: 'Participant name — Speaker 1' })
    fireEvent.change(theirs(), { target: { value: 'P01' } })
    fireEvent.click(box(/^Maria/))
    await screen.findByRole('textbox', { name: 'Participant name — Maria' })
    expect(theirs()).toHaveValue('P01')
  })

  it('the import sends the names the page shows', async () => {
    await toSpeakers('a.srt')
    fireEvent.click(box(/^Maria/))
    await waitFor(() => expect(box(/^Maria/)).toBeChecked())
    fireEvent.click(screen.getByRole('button', { name: 'Import' }))
    await waitFor(() => expect(api.conversations.import).toHaveBeenCalledTimes(1))
    expect(api.conversations.import.mock.calls[0][2]).toMatchObject({
      subtitle_names: ['Maria'],
      speaker_mappings: [{ original_label: 'Maria' }, { original_label: 'Speaker 1' }],
    })
  })

  it('of several files, each sends its own, and a closed one says it has names to check', async () => {
    await toSpeakers('a.srt', 'b.srt')
    expect(screen.getByRole('button', { name: /b\.srt.*names to check/ })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /b\.srt/ }))
    fireEvent.click(box(/^So basically/))
    await waitFor(() => expect(box(/^So basically/)).toBeChecked())
    for (const [i, name] of ['One', 'Two'].entries()) {
      fireEvent.click(screen.getByRole('button', { name: i ? /b\.srt/ : /a\.srt/ }))
      const field = screen.queryByRole('textbox', { name: /Conversation Name/ })
      if (field) fireEvent.change(field, { target: { value: name } })
    }
    fireEvent.click(screen.getByRole('button', { name: 'Import 2 Files' }))
    await waitFor(() => expect(api.conversations.import).toHaveBeenCalledTimes(2))
    expect(api.conversations.import.mock.calls.map(c => c[2].subtitle_names)).toEqual([[], ['So basically']])
  })

  it('while it reads again, Import, Back and the other name wait', async () => {
    await toSpeakers('a.srt')
    let answer!: (v: unknown) => void
    api.conversations.preview.mockReturnValue(new Promise(r => { answer = r }))
    fireEvent.click(box(/^Maria/))
    await waitFor(() => expect(box(/^So basically/)).toHaveAttribute('aria-disabled', 'true'))
    const reads = api.conversations.preview.mock.calls.length
    fireEvent.click(box(/^So basically/))
    fireEvent.click(screen.getByRole('button', { name: 'Import' }))
    fireEvent.click(screen.getByRole('button', { name: 'Back' }))
    expect(api.conversations.preview.mock.calls.length).toBe(reads)
    expect(screen.getByText('Map Speakers')).toBeInTheDocument()
    answer(read(['Maria']))
    await waitFor(() => expect(box(/^Maria/)).toBeChecked())
    expect(api.conversations.import).not.toHaveBeenCalled()
  })

  it('a reading that fails says so and leaves the page as it was', async () => {
    await toSpeakers('a.srt')
    api.conversations.preview.mockRejectedValue(new Error('The server did not answer.'))
    fireEvent.click(box(/^Maria/))
    expect(await screen.findByRole('alert')).toHaveTextContent('The server did not answer.')
    expect(box(/^Maria/)).not.toBeChecked()
    expect(names()).toContain('Speaker 1')
  })
})
