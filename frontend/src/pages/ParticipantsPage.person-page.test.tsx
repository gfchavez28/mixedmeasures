/**
 * ROADMAP row 63, session 2 (D419, D420) — one person's page, with its real sections: the codes,
 * the quotes, the memos, and the address that opens it. The list's own rules (search, ticks,
 * links, the two confirms) are in the page's other test files, which stand these sections in.
 */
import { useEffect } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import '@testing-library/jest-dom/vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter, Route, Routes, useLocation, useNavigate, type NavigateFunction } from 'react-router'
import type { Participant, ParticipantCodeCounts, ParticipantCodes } from '@/lib/api/participants'

const api = vi.hoisted(() => ({
  list: vi.fn(), getDetail: vi.fn(), withdrawalReport: vi.fn(), remove: vi.fn(), getCodes: vi.fn(),
  codeCounts: vi.fn(), listMemos: vi.fn(), createMemo: vi.fn(), listQuoted: vi.fn(),
  segments: vi.fn(), texts: vi.fn(), update: vi.fn(), updateMemo: vi.fn(),
}))
vi.mock('@/lib/api', async () => ({
  ...await vi.importActual<object>('@/lib/api/error-utils'),
  participantsApi: {
    list: api.list, getDetail: api.getDetail, withdrawalReport: api.withdrawalReport, delete: api.remove,
    getCodes: api.getCodes, codeCounts: api.codeCounts, update: api.update,
  },
  memosApi: { list: api.listMemos, create: api.createMemo, update: api.updateMemo },
  excerptsApi: { listQuoted: api.listQuoted },
  codeAnalysisApi: { segmentsWithContext: api.segments, textsWithContext: api.texts },
  datasetsApi: { list: () => Promise.resolve({ datasets: [] }) },
  speakersApi: {},
  retryUnanswered: () => false,
}))
vi.mock('@/layouts/ProjectLayout', () => ({ useProjectLayout: () => ({ projectId: 1 }) }))
const blind = vi.hoisted(() => ({
  value: { coderScope: undefined as string | undefined, scopeReady: true, blind: false, toggleReveal: () => {} },
}))
vi.mock('@/hooks/useBlindScope', () => ({ useBlindScope: () => blind.value }))
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }))

import ParticipantsPage from './ParticipantsPage'

const SEEING_ALL = { coderScope: undefined, scopeReady: true, blind: false, toggleReveal: () => {} }
const BLIND = { coderScope: '7', scopeReady: true, blind: true, toggleReveal: () => {} }

const person = (id: number, name: string, over: Partial<Participant> = {}): Participant => ({
  id, project_id: 1, identifier: name, display_name: null, role: 'Principal', demographics: null,
  role_auto_filled_from: null, created_at: '', updated_at: '',
  linked_speakers: [{
    speaker_id: id, speaker_name: name, is_facilitator: false, color_index: 0, color: null,
    conversations: [{ id: 40, name: 'PI – Brookside' }],
  }],
  dataset_rows: [], linked_documents: [], ...over,
})
const PEOPLE = [person(1, 'Ana'), person(2, 'Ben')]
const passages = (turns: number, answers = 0) => ({ turns, document_segments: 0, answers })
const CODES: ParticipantCodes = {
  material: passages(16, 2), coded: passages(15, 1), role: 'Principal', finished_code_ids: [],
  codes: [
    { code_id: 5, code_name: 'Planning time', category_name: null, applied_to: passages(3, 1) },
    { code_id: 6, code_name: 'Support', category_name: null, applied_to: passages(1) },
  ],
}
const COUNTS: ParticipantCodeCounts = {
  codes: [{ code_id: 5, code_name: 'Planning time' }, { code_id: 6, code_name: 'Support' }, { code_id: 8, code_name: 'Coaching' }],
  everyone: { role: null, people: 24, without_coding: 0, codes: [{ code_id: 5, people: 9 }, { code_id: 8, people: 2 }] },
  roles: [{ role: 'Principal', people: 8, without_coding: 1, codes: [{ code_id: 5, people: 3 }, { code_id: 6, people: 7 }, { code_id: 8, people: 5 }] }],
  participant_table_out_of_date: false,
}
const segment = (id: number, order: number, text: string) => ({ id, sequence_order: order, text })

beforeEach(() => {
  blind.value = SEEING_ALL
  api.list.mockResolvedValue({ participants: PEOPLE, total: 2 })
  api.getDetail.mockImplementation((_p, id) => Promise.resolve({ ...PEOPLE.find(p => p.id === id)!, linked_demographics: [] }))
  api.withdrawalReport.mockImplementation((_p, id) => Promise.resolve({
    participant_id: id, conversations: [], datasets: [], documents: [], speaker_names: [], total_items: 1,
    unlinked_records_with_identifier: 0, canvas_quotes_unplaced: { quotes: 0, sections: [], snapshots: [] },
    canvas_misfit_cases: 0, canvas_drift_stamps: 0, memos_about: 0, canvas_memo_copies: 0,
    other_projects_with_identifier: { projects: [], total: 0 }, pre_update_copies: { count: 0, folder: '' },
  }))
  api.remove.mockResolvedValue(undefined)
  api.getCodes.mockResolvedValue(CODES)
  api.codeCounts.mockResolvedValue(COUNTS)
  api.listMemos.mockResolvedValue({ memos: [], total: 0 })
  api.listQuoted.mockResolvedValue({ excerpts: [] })
  api.segments.mockResolvedValue({
    conversations: [{ conversation_id: 40, conversation_name: 'PI – Brookside', segments: [
      segment(101, 5, 'First thing'), segment(102, 7, 'Second thing'), segment(103, 9, 'Third thing')] }],
    documents: [], has_more: false,
  })
  api.texts.mockResolvedValue({
    datasets: [{ dataset_id: 3, dataset_name: 'Survey', texts: [
      { dataset_value_id: 9, dataset_row_id: 112, column_id: 31, value_text: 'An answer', column_name: 'Why?', counted_as_no_response: false },
      { dataset_value_id: 10, dataset_row_id: 112, column_id: 32, value_text: 'n/a', column_name: 'Else?', counted_as_no_response: true }] }],
    has_more: false,
  })
})
afterEach(() => { cleanup(); vi.clearAllMocks() })

const router = { navigate: null as NavigateFunction | null }
const go = (to: string | number) => router.navigate!(to as string)
function Address() {
  const navigate = useNavigate()
  useEffect(() => { router.navigate = navigate })
  const { pathname, search } = useLocation()
  return <output data-testid="address">{pathname + search}</output>
}
const address = () => screen.getByTestId('address').textContent
function open(at = '/projects/1/participants?person=1') {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={[at]}>
        <Address />
        <Routes>
          <Route path="/projects/1/participants" element={<ParticipantsPage />} />
          <Route path="*" element={<p>elsewhere</p>} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  )
  return qc
}
const page =() => screen.findByRole('region', { name: 'Participant details' })
const heading = (name: string) => screen.findByRole('heading', { level: 2, name })
const name = (n: string) => screen.getAllByRole('button', { name: new RegExp(`${n} ?Principal$`) })[0]

describe('the address opens somebody', () => {
  it('a link opens them, a name changes it, and Back returns', async () => {
    open()
    await heading('Ana')
    fireEvent.click(name('Ben'), { detail: 1 })
    await heading('Ben')
    expect(address()).toBe('/projects/1/participants?person=2')
    act(() => go(-1))
    await heading('Ana')
  })

  it.each(['?person=', '?person=abc', '?person=-1', '?person=1.5', ''])('%s opens nobody', async (search) => {
    open(`/projects/1/participants${search}`)
    await screen.findByRole('table')
    expect(screen.queryByRole('region')).toBeNull()
  })

  it('🔴 somebody deleted is asked about no more, and Back does not bring them back', async () => {
    open('/projects/1/participants')
    fireEvent.click((await screen.findByText('Ana')).closest('tr')!)
    await heading('Ana')
    await screen.findByText('Planning time')
    fireEvent.click(screen.getByRole('button', { name: /^Delete Ana/ }))
    const confirm = await screen.findByRole('button', { name: 'Delete record' })
    await waitFor(() => expect(confirm).not.toHaveAttribute('aria-disabled'))
    const reads = [api.getDetail, api.getCodes, api.listMemos, api.listQuoted, api.withdrawalReport]
    const before = reads.map(r => r.mock.calls.length)
    // The list still answers with them, as it does until its own refetch lands.
    fireEvent.click(confirm)
    await screen.findByRole('table')
    await act(async () => { await new Promise(r => setTimeout(r, 30)) })
    expect(reads.map(r => r.mock.calls.length)).toEqual(before)
    expect(document.activeElement).toBe(screen.getByRole('textbox', { name: /Search participants/ }))
    expect(address()).toBe('/projects/1/participants')
    act(() => go('/projects/1/participants?person=1'))      // as Back to an earlier visit would
    await waitFor(() => expect(address()).toMatch(/person=1$/))
    expect(screen.queryByRole('region')).toBeNull()
    expect(reads.map(r => r.mock.calls.length)).toEqual(before)
  })

  // D422 — a turn's speaker, a quote's name and a dataset's cell open this page. Kept as they were
  // cached, each went on naming somebody deleted, or by the name an ID had just replaced.
  it.each([
    ['one delete', async () => {
      fireEvent.click(await screen.findByRole('button', { name: /^Delete Ana/ }))
      const confirm = await screen.findByRole('button', { name: 'Delete record' })
      await waitFor(() => expect(confirm).not.toHaveAttribute('aria-disabled'))
      fireEvent.click(confirm)
    }],
    ['a delete of several', async () => {
      fireEvent.click(await screen.findByRole('checkbox', { name: 'Select Ben' }))
      fireEvent.click(screen.getByRole('button', { name: /Delete selected/ }))
      fireEvent.click(await screen.findByRole('button', { name: 'Delete' }))
    }],
    ['a rename', async () => {
      api.update.mockResolvedValue({ ...PEOPLE[0], identifier: 'P01' })
      fireEvent.click(await screen.findByRole('button', { name: 'Edit Ana' }))
      const box = screen.getByRole('textbox', { name: 'Name for Ana' })
      fireEvent.change(box, { target: { value: 'P01' } })
      fireEvent.keyDown(box, { key: 'Enter' })
    }],
  ] as [string, () => Promise<void>][])('🔴 the names that open a page are asked for again after %s', async (_, act_) => {
    const qc = open('/projects/1/participants')
    const names = [['speakers', 1], ['excerpts-quoted', 1, {}], ['dataset-data', 1, 3]]
    for (const key of names) qc.setQueryData(key, [])
    // Marked, or forgotten altogether (a rename, #2199): either is asked for when it is next shown.
    const askedAgain = () => names.map(k => qc.getQueryState(k)?.isInvalidated ?? true)
    expect(askedAgain()).toEqual([false, false, false])
    await act_()
    await waitFor(() => expect(askedAgain()).toEqual([true, true, true]))
  })

  it('🔴 #1072 — no act on ticked people while somebody is open, and the ticks are kept', async () => {
    // Somebody linked to nothing puts the filter on screen, in the same row as the bar.
    api.list.mockResolvedValue({ participants: [...PEOPLE, person(3, 'Cal', { linked_speakers: [] })], total: 3 })
    open('/projects/1/participants')
    fireEvent.click(await screen.findByRole('checkbox', { name: 'Select Ben' }))
    expect(screen.getByRole('button', { name: /Delete selected/ })).toBeInTheDocument()
    fireEvent.click(screen.getByText('Ana').closest('tr')!)
    await heading('Ana')
    expect(screen.getByRole('group', { name: 'Show participants' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Delete selected/ })).toBeNull()
    expect(screen.queryByRole('checkbox')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'All participants' }))
    expect(await screen.findByRole('checkbox', { name: 'Select Ben' })).toBeChecked()
    expect(screen.getByRole('button', { name: /Delete selected/ })).toBeInTheDocument()
  })

  it('🔴 an act that finishes after the researcher has left does not bring them back', async () => {
    let finish!: () => void
    api.remove.mockReturnValue(new Promise<void>(resolve => { finish = resolve }))
    open()
    await heading('Ana')
    fireEvent.click(screen.getByRole('button', { name: /^Delete Ana/ }))
    const confirm = await screen.findByRole('button', { name: 'Delete record' })
    await waitFor(() => expect(confirm).not.toHaveAttribute('aria-disabled'))
    fireEvent.click(confirm)
    act(() => go('/somewhere'))
    await screen.findByText('elsewhere')
    await act(async () => { finish(); await new Promise(r => setTimeout(r, 20)) })
    expect(address()).toBe('/somewhere')
  })
})

describe('their codes', () => {
  it('says how much, on what, and how many people in the same role have each', async () => {
    open()
    const p = await page()
    expect(await within(p).findByText('2 codes, on 15 of 16 turns and 1 of 2 answers')).toBeInTheDocument()
    const row = within(p).getByRole('row', { name: /Planning time/ })
    expect(row).toHaveTextContent('3 turns and 1 answer')
    await waitFor(() => expect(row).toHaveTextContent('3 of 8'))
    expect(within(p).getByRole('heading', { level: 4 })).toHaveTextContent('at least half of the 8 in the same role')
    expect(within(p).getByRole('listitem')).toHaveTextContent('Coaching 5 of 8')
    expect(within(p).getByText(/1 of these 8 people has nothing coded yet/)).toBeInTheDocument()
  })

  it('🔴 everybody’s counts are asked for once, whoever is opened; the choice of group holds', async () => {
    open()
    fireEvent.change(await screen.findByRole('combobox', { name: 'Compare with' }), { target: { value: 'everyone' } })
    expect(await screen.findByText('9 of 24')).toBeInTheDocument()
    fireEvent.click(name('Ben'), { detail: 1 })
    await heading('Ben')
    expect(await screen.findByRole('combobox', { name: 'Compare with' })).toHaveValue('everyone')
    expect(api.getCodes).toHaveBeenCalledTimes(2)
    expect(api.codeCounts).toHaveBeenCalledTimes(1)
  })

  it('a changed role is a changed group: both are asked for again', async () => {
    api.update.mockResolvedValue({ ...PEOPLE[0], role: 'Teacher' })
    open()
    await screen.findByRole('combobox', { name: 'Compare with' })
    fireEvent.click(screen.getByRole('button', { name: 'Edit Ana' }))
    const role = screen.getByRole('textbox', { name: 'Role for Ana' })
    fireEvent.change(role, { target: { value: 'Teacher' } })
    fireEvent.keyDown(role, { key: 'Enter' })
    await waitFor(() => expect(api.codeCounts).toHaveBeenCalledTimes(2))
    expect(api.getCodes).toHaveBeenCalledTimes(2)
    expect(api.update).toHaveBeenCalledWith(1, 1, { role: 'Teacher' })
  })

  it('their codes are on screen before the counts are, and stay when the counts fail', async () => {
    let fail!: (e: Error) => void
    api.codeCounts.mockReturnValue(new Promise((_, reject) => { fail = reject }))
    open()
    expect(await screen.findByText('Planning time')).toBeInTheDocument()
    expect(screen.queryByText('People with this code')).toBeNull()
    expect(screen.getByText('Counting how many people have each code…')).toBeInTheDocument()
    await act(async () => fail(new Error('no')))
    expect(await screen.findByText('How many people have each code could not be counted.')).toBeInTheDocument()
    expect(screen.getByText('Planning time')).toBeInTheDocument()
  })

  it('a code opens what they said, asked for only then: two first, then the rest', async () => {
    open()
    const code = await screen.findByRole('button', { name: 'Planning time' })
    expect(api.segments).not.toHaveBeenCalled()
    fireEvent.click(code)
    expect(await screen.findByRole('link', { name: 'Turn 6' })).toHaveAttribute('href', '/projects/1/conversations/40?segment=101')
    expect(screen.queryByText(/Third thing/)).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Show the other 2 coded Planning time' }))
    expect(document.activeElement).toBe(screen.getByRole('link', { name: 'Turn 10' }))
    expect(screen.getByText(/An answer/)).toBeInTheDocument()
    // #2232 — the answer's own cell, as Search opens it, not the dataset at its first record.
    expect(screen.getByRole('link', { name: 'Why?, Survey' })).toHaveAttribute('href', '/projects/1/datasets/3?row=112&column=31')
    expect(screen.queryByText(/n\/a/)).toBeNull()      // no response: not in the count beside the code
    // Support is on turns alone: its answers are never asked for.
    fireEvent.click(screen.getByRole('button', { name: 'Support' }))
    await waitFor(() => expect(api.segments).toHaveBeenCalledTimes(2))
    expect(api.texts).toHaveBeenCalledTimes(1)
    // #2268 (b) — one of these to each open code, so each names its own.
    expect(await screen.findByRole('button', { name: 'Show the other one coded Support' })).toBeInTheDocument()
  })

  it('nothing coded: how much there is, and the way to it', async () => {
    api.getCodes.mockResolvedValue({ ...CODES, codes: [], coded: passages(0) })
    open()
    expect(await screen.findByText(/None of their 16 turns and 2 answers are coded yet\./)).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Open PI – Brookside' })).toBeInTheDocument()
  })

  it('nothing said: which records they have, never the app’s own row for them', async () => {
    const record = (id: number, dataset_name: string, link_refusal: string | null) =>
      ({ id, dataset_id: id, dataset_name, row_identifier: 'R1', submitted_at: null, link_refusal })
    api.getCodes.mockResolvedValue({ ...CODES, material: passages(0), coded: passages(0), codes: [] })
    api.getDetail.mockResolvedValue({
      ...person(1, 'Ana', { linked_speakers: [] }), linked_demographics: [],
      dataset_rows: [record(1, 'School Profiles', null), record(2, 'Participants', 'Kept by the app.')],
    })
    open()
    expect(await screen.findByText('Nothing they said is in the project yet. They have one record, in School Profiles.'))
      .toBeInTheDocument()
  })

  it('turns joined with somebody else’s are said, not counted', async () => {
    const report = await api.withdrawalReport(1, 1)
    api.withdrawalReport.mockResolvedValue({ ...report, conversations: [
      { conversation_id: 40, name: 'PI', segments: 18, combined_turns: 2, code_applications: 0, excerpts: 0, notes: 0 }] })
    open()
    expect(await screen.findByText('2 turns joined with someone else’s are not counted.')).toBeInTheDocument()
  })
})

describe('while colleagues’ work is hidden', () => {
  it('🔴 every read of coding is the viewer’s own, and the page says so', async () => {
    blind.value = BLIND
    open()
    fireEvent.click(await screen.findByRole('button', { name: 'Planning time' }))
    await screen.findByRole('link', { name: 'Turn 6' })
    expect(api.getCodes).toHaveBeenCalledWith(1, 1, '7')
    expect(api.codeCounts).toHaveBeenCalledWith(1, '7')
    const own = expect.objectContaining({ participant_ids: '1', coder_ids: '7', chips_follow_coder_ids: true })
    expect(api.segments).toHaveBeenCalledWith(1, 5, own)
    expect(api.texts).toHaveBeenCalledWith(1, 5, own)
    expect(api.listQuoted).toHaveBeenCalledWith(1, { participant_ids: '1', coder_ids: '7' })
    expect(screen.getByText('Only your own coding is counted.')).toBeInTheDocument()
  })

  it('control: seeing everyone’s, no read names a coder and nothing is said', async () => {
    open()
    fireEvent.click(await screen.findByRole('button', { name: 'Planning time' }))
    await screen.findByRole('link', { name: 'Turn 6' })
    expect(api.segments.mock.calls[0][2]).not.toHaveProperty('coder_ids')
    expect(api.getCodes).toHaveBeenCalledWith(1, 1, undefined)
    expect(screen.queryByText('Only your own coding is counted.')).toBeNull()
  })

  it('🔴 nothing is asked before it is known (fails closed)', async () => {
    blind.value = { ...SEEING_ALL, scopeReady: false }
    open()
    await heading('Ana')
    await act(async () => { await new Promise(r => setTimeout(r, 20)) })
    for (const read of [api.getCodes, api.codeCounts, api.listQuoted]) expect(read).not.toHaveBeenCalled()
  })
})

describe('memos about them', () => {
  const box = () => screen.getByRole('textbox', { name: /New memo about/ })

  it('is written here, about this person, and *Add memo* has the focus after', async () => {
    api.createMemo.mockResolvedValue({ id: 1 })
    open()
    fireEvent.click(await screen.findByRole('button', { name: 'Add memo' }))
    fireEvent.change(box(), { target: { value: 'Planning again.' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(api.createMemo).toHaveBeenCalledWith(1,
      { entity_type: 'participant', entity_id: 1, content: 'Planning again.' }))
    await waitFor(() => expect(screen.queryByRole('textbox', { name: /New memo about/ })).toBeNull())
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Add memo' }))
  })

  it('🔴 a half-written one is still there after reading somebody else', async () => {
    open()
    fireEvent.click(await screen.findByRole('button', { name: 'Add memo' }))
    fireEvent.change(box(), { target: { value: 'Half a thought' } })
    fireEvent.click(name('Ben'), { detail: 1 })
    await heading('Ben')
    await screen.findByText('No memo about them yet.')
    expect(screen.queryByRole('textbox', { name: /New memo about/ })).toBeNull()
    fireEvent.click(name('Ana'), { detail: 1 })
    await heading('Ana')
    await screen.findByRole('textbox', { name: /New memo about Ana/ })
    expect(box()).toHaveValue('Half a thought')
  })

  describe('an edit of a saved one (#2231)', () => {
    const saved = (id: number) => ({ id, numeric_id: id, content: `Saved words ${id}`, updated_at: '2026-12-01T00:00:00Z' })
    const editBox = (id: number) => screen.queryByRole('textbox', { name: `Memo M-${id}` })
    const edit = async (id: number, words: string) => {
      fireEvent.click(await screen.findByRole('button', { name: `Edit memo: Saved words ${id}` }))
      expect(document.activeElement).toBe(editBox(id))
      fireEvent.change(editBox(id)!, { target: { value: words } })
    }
    const to = async (who: string) => { fireEvent.click(name(who), { detail: 1 }); await heading(who) }
    beforeEach(() => api.listMemos.mockImplementation((_pid, _type, person: number) =>
      Promise.resolve(person === 1 ? { memos: [saved(4), saved(5)], total: 2 } : { memos: [], total: 0 })))

    it('🔴 is still there after reading somebody else, in its own box, and takes no focus as it comes back', async () => {
      open()
      await edit(4, 'Saved words 4, and more')
      await to('Ben')
      expect(editBox(4)).toBeNull()
      await to('Ana')
      await waitFor(() => expect(editBox(4)).toHaveValue('Saved words 4, and more'))
      expect(editBox(5)).toBeNull()
      expect(document.activeElement).not.toBe(editBox(4))
    })

    it.each([
      ['Cancel', () => fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))],
      ['Save', () => fireEvent.click(screen.getByRole('button', { name: 'Save' }))],
      ['the old words typed back', () => fireEvent.change(editBox(4)!, { target: { value: 'Saved words 4' } })],
    ])('is not kept after %s', async (how, end) => {
      api.updateMemo.mockResolvedValue({ id: 4 })
      open()
      await edit(4, 'Saved words 4, and more')
      end()
      if (how === 'Save') await waitFor(() => expect(api.updateMemo).toHaveBeenCalledWith(1, 4, { content: 'Saved words 4, and more' }))
      if (how !== 'the old words typed back') await waitFor(() => expect(editBox(4)).toBeNull())
      await to('Ben')
      await to('Ana')
      await screen.findByRole('button', { name: 'Edit memo: Saved words 4' })
      expect(editBox(4)).toBeNull()
    })
  })

  it('🔴 Escape in the box never closes the page, nor throws the words away', async () => {
    open()
    fireEvent.click(await screen.findByRole('button', { name: 'Add memo' }))
    fireEvent.change(box(), { target: { value: 'Half a thought' } })
    fireEvent.keyDown(box(), { key: 'Escape' })
    expect(box()).toHaveValue('Half a thought')
    fireEvent.change(box(), { target: { value: '' } })
    fireEvent.keyDown(box(), { key: 'Escape' })
    expect(screen.queryByRole('textbox', { name: /New memo about/ })).toBeNull()
    expect(await page()).toBeInTheDocument()
  })
})
