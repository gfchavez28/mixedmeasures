/**
 * #2222 — the Speakers step says *"Type an ID over a name to replace it in the project"*, and a step
 * back and on again put the real names back over the IDs, in every file but the first: panels that
 * are closed, so nothing showed it, and the names were stored. Each case here is one way back. What
 * is asserted is what the import SENDS, since that is what is stored.
 */
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest'
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react'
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

vi.setConfig({ testTimeout: 20_000 })  // each case walks the whole wizard, some of them twice

/** What the server answers, by file: its people, in two columns that could each be the speaker's. */
const PEOPLE: Record<string, string[]> = { 'ana.csv': ['Ana', 'Dana'], 'jose.csv': ['José', 'Zoë'], 'talk.srt': ['Speaker 1'] }

function read(file: File, ticked: string[]) {
  const subtitle = file.name.endsWith('.srt')
  const speakers = [...ticked, ...PEOPLE[file.name]]
  return {
    headers: ['Speaker', 'Alias', 'Text'],
    sample_rows: [{ Speaker: speakers[0], Alias: 'x', Text: 'Hello.' }],
    total_rows: speakers.length,
    unique_speakers: speakers,
    detected_columns: { speaker: 'Speaker', text: 'Text' },
    unique_values_by_column: { Speaker: speakers, Alias: speakers.map((_, i) => `Alias ${i + 1}`), Text: [] },
    overlong_records: { count: 0, header_width: 3, examples: [] },
    subtitle: subtitle
      ? { lines: 9, unnamed_lines: 9, warnings: [], possible_names: [{ name: 'Maria', lines: 4, example: 'Maria: Hi.', used: ticked.includes('Maria') }] }
      : null,
  }
}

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
  await press('Next')
  await press('Continue')
  await screen.findByText('Map Speakers')
}

const press = async (name: string) => fireEvent.click(await screen.findByRole('button', { name }))
const openPanel = (file: string) => {
  const header = screen.getByRole('button', { name: new RegExp(`${file.replace('.', '\\.')}.*speakers`) })
  if (!screen.queryByRole('textbox', { name: new RegExp(`— ${PEOPLE[file][0]}$`) })) fireEvent.click(header)
}
const typeOver = (name: string, id: string) =>
  fireEvent.change(screen.getByRole('textbox', { name: `Participant name — ${name}` }), { target: { value: id } })

/** The second file's IDs typed, its panel left closed, as a researcher with nine more files would. */
async function typeIntoSecond() {
  typeOver('Ana', 'P01'); typeOver('Dana', 'P02')
  openPanel('jose.csv')
  typeOver('José', 'P03'); typeOver('Zoë', 'P04')
  openPanel('ana.csv')
}
const sent = () => api.conversations.import.mock.calls.map(([, file, config]) => [
  (file as File).name, config.speaker_mappings.map((m: { normalized_name: string }) => m.normalized_name)])

async function importAll(files: number) {
  await screen.findByText('Map Speakers')
  await press(files > 1 ? `Import ${files} Files` : 'Import')
  await waitFor(() => expect(api.conversations.import).toHaveBeenCalledTimes(files))
}

/** Radix's select opens on a key in jsdom, which has no pointer capture. */
async function chooseSpeakerColumn(column: string) {
  fireEvent.keyDown(screen.getByRole('combobox', { name: /Speaker Column/ }), { key: 'ArrowDown' })
  fireEvent.click(await screen.findByRole('option', { name: column }))
}

beforeEach(() => {
  Element.prototype.scrollIntoView = vi.fn()
  Object.values(api.conversations).forEach(fn => fn.mockReset())
  api.participants.list.mockReset().mockResolvedValue([])
  api.conversations.list.mockResolvedValue({ conversations: [], total: 0 })
  api.conversations.import.mockResolvedValue({ conversation: { id: 5, segment_count: 4 }, warnings: [] })
  api.conversations.preview.mockImplementation(async (_pid: number, file: File, ticked: string[] = []) => read(file, ticked))
})
afterEach(cleanup)

describe('#2222 — an ID typed over a name stays, whichever way back is taken', () => {
  it('back to Columns and on again: the later file keeps its IDs too, and its conversation’s name has them', async () => {
    await toSpeakers('ana.csv', 'jose.csv')
    await typeIntoSecond()
    await press('Back')
    await press('Continue')
    await importAll(2)
    expect(sent()).toEqual([['ana.csv', ['P01', 'P02']], ['jose.csv', ['P03', 'P04']]])
    expect(api.conversations.import.mock.calls.map(c => c[2].name)).toEqual(['P01 & P02', 'P03 & P04'])
  })

  it('back to the files and on again: the first file keeps its IDs', async () => {
    await toSpeakers('ana.csv', 'jose.csv')
    await typeIntoSecond()
    await press('Back')
    await press('Back')
    await press('Next')
    await press('Continue')
    await importAll(2)
    expect(sent()).toEqual([['ana.csv', ['P01', 'P02']], ['jose.csv', ['P03', 'P04']]])
  })

  it('one file alone: its speakers are listed, and its IDs stay through a step back', async () => {
    await toSpeakers('ana.csv')
    typeOver('Ana', 'P01')
    await press('Back')
    await press('Continue')
    await importAll(1)
    expect(sent()).toEqual([['ana.csv', ['P01', 'Dana']]])
  })

  it('the first file removed: the next one, now first, keeps its IDs', async () => {
    await toSpeakers('ana.csv', 'jose.csv')
    await typeIntoSecond()
    await press('Back')
    await press('Back')
    fireEvent.click(screen.getByRole('button', { name: /Remove.*ana\.csv/ }))
    await press('Next')
    await press('Continue')
    await importAll(1)
    expect(sent()).toEqual([['jose.csv', ['P03', 'P04']]])
  })

  it('another speaker column tried and put back: every file keeps its IDs', async () => {
    await toSpeakers('ana.csv', 'jose.csv')
    await typeIntoSecond()
    await press('Back')
    await chooseSpeakerColumn('Alias')
    await chooseSpeakerColumn('Speaker')
    await press('Continue')
    await importAll(2)
    expect(sent()).toEqual([['ana.csv', ['P01', 'P02']], ['jose.csv', ['P03', 'P04']]])
  })

  it('another speaker column kept: its own names are listed, in every file', async () => {
    await toSpeakers('ana.csv', 'jose.csv')
    await typeIntoSecond()
    await press('Back')
    await chooseSpeakerColumn('Alias')
    await press('Continue')
    await importAll(2)
    expect(sent()).toEqual([['ana.csv', ['Alias 1', 'Alias 2']], ['jose.csv', ['Alias 1', 'Alias 2']]])
  })

  it('a speaker column chosen by hand is still chosen after two steps back', async () => {
    await toSpeakers('ana.csv')
    await press('Back')
    await chooseSpeakerColumn('Alias')
    await press('Back')
    await press('Next')
    expect(await screen.findByRole('combobox', { name: /Speaker Column/ })).toHaveTextContent('Alias')
  })
})

describe('#2222 — a file is read once', () => {
  it.each([['one step', 1], ['two steps', 2]])('the names ticked in subtitle files stay ticked, %s back', async (_how, steps) => {
    await toSpeakers('talk.srt', 'jose.csv')
    fireEvent.click(screen.getByRole('checkbox', { name: /^Maria/ }))
    await waitFor(() => expect(screen.getByRole('checkbox', { name: /^Maria/ })).toBeChecked())
    typeOver('Maria', 'P09')
    for (let i = 0; i < steps; i++) await press('Back')
    if (steps === 2) await press('Next')
    await press('Continue')
    await importAll(2)
    expect(api.conversations.import.mock.calls[0][2]).toMatchObject({
      subtitle_names: ['Maria'],
      speaker_mappings: [{ original_label: 'Maria', normalized_name: 'P09' }, { original_label: 'Speaker 1' }],
    })
  })

  it('a LATER subtitle file keeps its ticked names after a step back', async () => {
    await toSpeakers('ana.csv', 'talk.srt')
    openPanel('talk.srt')
    fireEvent.click(screen.getByRole('checkbox', { name: /^Maria/ }))
    await waitFor(() => expect(screen.getByRole('checkbox', { name: /^Maria/ })).toBeChecked())
    await press('Back')
    await press('Continue')
    await importAll(2)
    expect(api.conversations.import.mock.calls[1][2]).toMatchObject({
      subtitle_names: ['Maria'], speaker_mappings: [{ original_label: 'Maria' }, { original_label: 'Speaker 1' }],
    })
  })

  it('but one that was REFUSED is read again (control)', async () => {
    api.conversations.preview.mockRejectedValueOnce(new Error('The server did not answer.'))
    const { container } = render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <MemoryRouter initialEntries={['/projects/1/conversations/import']}>
          <Routes><Route path="/projects/:projectId/conversations/import" element={<ConversationImport />} /></Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    )
    fireEvent.change(container.querySelector('#file-input')!, { target: { files: [new File(['1'], 'ana.csv')] } })
    await press('Next')
    await screen.findByRole('alert')
    await press('Next')
    await screen.findByRole('button', { name: 'Continue' })
    expect(api.conversations.preview).toHaveBeenCalledTimes(2)
  })
})
