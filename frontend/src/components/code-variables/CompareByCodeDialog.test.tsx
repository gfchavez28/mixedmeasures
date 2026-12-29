/** *Compare scores by this code* (ROADMAP row 62, D407): when it asks, when it goes, what it saves. */
import { useEffect } from 'react'
import '@testing-library/jest-dom/vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { CodeVariablesPreview, CodeVariablesSaved, CodeVariablesState, CodingMark } from '@/lib/api'

const api = vi.hoisted(() => ({
  get: vi.fn(), preview: vi.fn(), save: vi.fn(), marks: vi.fn(), success: vi.fn(), blind: { withholding: false, settled: true },
}))
vi.mock('@/lib/api', async original => ({
  ...await original<typeof import('@/lib/api')>(),
  codeVariablesApi: { get: api.get, preview: api.preview, save: api.save },
  codingMarksApi: { list: api.marks },
  conversationsApi: { list: () => Promise.resolve({ conversations: [] }) },
  documentsApi: { list: () => Promise.resolve([]) },
  textCodingApi: { columns: () => Promise.resolve({ columns: [] }) },
}))
vi.mock('@/lib/auth-context', () => ({ useAuth: () => ({ user: { id: 7 } }) }))
vi.mock('@/hooks/useBlindMode', () => ({ useBlindMode: () => api.blind }))
vi.mock('sonner', () => ({ toast: { success: api.success, error: vi.fn() } }))

import CompareByCodeDialog from './CompareByCodeDialog'
import { useCompareByCode } from '@/hooks/useCompareByCode'

const TALK = { source_type: 'conversation' as const, source_id: 3 }
const STATE: CodeVariablesState = {
  code_ids: [11], basis: 'team_decision', coder_id: null, coder_hidden: false, synonyms: [], room_for: null, progress: null,
  sources: [{ ...TALK, name: 'Talk', dataset_name: null, participants: 6, counted: true, has_coding: null }],
}
const people = (fully_coded: number) => ({ fully_coded, partly: 0, unfinished: 6 - fully_coded, no_material: 0 })
const said = (n: number, over: Partial<CodeVariablesPreview> = {}): CodeVariablesPreview => ({
  code_ids: [11, 5], columns_added: 1, columns_removed: 0, removal: null, refusal: null, progress: people(n),
  unfinished: n ? [] : [TALK], partly_finished: [], column_id: null, out_of_date: false, ...over,
})
const SAVED: CodeVariablesSaved = {
  dataset_id: 4, columns_added: 1, columns_removed: 0, metrics_removed: 0, synced_at: null, progress: people(6), column_id: 99,
}
const COMPARED = '/projects/1/analysis/quantitative?tab=rc&rcView=comparisons&compareBy='

let seen = ''
function Where() {
  const at = useLocation()
  useEffect(() => { seen = at.pathname + at.search }, [at])
  return null
}
function Codebook() {
  const compare = useCompareByCode(1, true)
  return (
    <>
      <button onClick={() => compare.start({ id: 5, name: 'Trust' })}>{compare.hidden ? 'hidden' : 'Compare'}</button>
      <CompareByCodeDialog projectId={1} compare={compare} />
    </>
  )
}
function open() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const ui = render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/codebook']}>
        <Where />
        <Routes><Route path="/codebook" element={<Codebook />} /><Route path="*" element={<main id="main-content" tabIndex={-1} />} /></Routes>
      </MemoryRouter>
    </QueryClientProvider>)
  return { ui, client }
}
const press = () => fireEvent.click(screen.getByRole('button', { name: 'Compare' }))
const go = () => screen.getByRole('button', { name: /^Continue/ })

beforeEach(() => {
  vi.clearAllMocks()
  Object.assign(api.blind, { withholding: false, settled: true })
  api.get.mockResolvedValue(STATE)
  api.marks.mockResolvedValue({ marks: [], others: [] })
  api.save.mockResolvedValue(SAVED)
})
afterEach(() => { cleanup(); vi.useRealTimers() })

describe('where somebody already has an answer for the code', () => {
  it('goes straight there, and writes nothing, when its variable is up to date', async () => {
    api.preview.mockResolvedValue(said(6, { column_id: 42, columns_added: 0 }))
    open(); press()
    await waitFor(() => expect(seen).toBe(`${COMPARED}42`))
    expect(api.preview).toHaveBeenCalledWith(1, expect.objectContaining({ code_ids: [11], mark: [] }), true, { forCode: 5 })
    expect(api.save).not.toHaveBeenCalled()
    expect(api.success).not.toHaveBeenCalled()
  })
  it('refreshes an out-of-date one first, and says so', async () => {
    api.preview.mockResolvedValue(said(6, { column_id: 42, columns_added: 0, out_of_date: true }))
    api.save.mockResolvedValue({ ...SAVED, columns_added: 0, column_id: 42 })
    open(); press()
    await waitFor(() => expect(seen).toBe(`${COMPARED}42`))
    expect(api.save).toHaveBeenCalledTimes(1)
    expect(api.success).toHaveBeenCalledWith('Brought the participant table up to date.')
  })
  it('adds the variable where there is none, beside the codes already chosen', async () => {
    api.preview.mockResolvedValue(said(6))
    open(); press()
    await waitFor(() => expect(seen).toBe(`${COMPARED}99`))
    expect(api.save).toHaveBeenCalledWith(1, expect.objectContaining({ code_ids: [11], basis: 'team_decision' }), true, 5)
    expect(api.success).toHaveBeenCalledWith('Added “Trust (code)” to the participant table.')
  })
  it('drops the page’s list of variables, which would lack the new one', async () => {
    api.preview.mockResolvedValue(said(6))
    const { client } = open()
    client.setQueryData(['analysis-columns', 1, ''], { datasets: [] })
    press()
    await waitFor(() => expect(seen).toBe(`${COMPARED}99`))
    expect(client.getQueryData(['analysis-columns', 1, ''])).toBeUndefined()
  })
})

describe('where nobody has', () => {
  beforeEach(() => {
    api.preview.mockImplementation((_p, choice) => Promise.resolve(said(choice.mark.length ? 6 : 0)))
  })
  it('asks what is finished, refuses to go on with nobody, and saves the ticks with the code', async () => {
    open(); press()
    const dialog = await screen.findByRole('dialog', { name: 'Compare scores by Trust' })
    expect(dialog).toHaveAccessibleDescription(/^First, what have you finished coding\?/)
    await waitFor(() => expect(go()).toHaveAccessibleName('Continue — nobody would have a value yet'))
    fireEvent.click(go())
    expect(api.save).not.toHaveBeenCalled()
    fireEvent.click(within(dialog).getByRole('checkbox', { name: 'Talk' }))
    await waitFor(() => expect(go()).toHaveAccessibleName('Continue'))
    expect(within(dialog).getByText(/Adds “Trust \(code\)” to the participant table/)).toBeInTheDocument()
    fireEvent.click(go())
    await waitFor(() => expect(seen).toBe(`${COMPARED}99`))
    expect(api.save).toHaveBeenCalledWith(1, expect.objectContaining({ mark: [TALK] }), true, 5)
  })
  it('says a code newer than the marks is newer', async () => {
    const mark: CodingMark = { ...TALK, marked_at: '2026-12-01T00:00:00Z', codes_to_check: ['Trust'], new_answers: 0 } as unknown as CodingMark
    api.marks.mockResolvedValue({ marks: [mark], others: [] })
    open(); press()
    expect(await screen.findByRole('dialog')).toHaveAccessibleDescription(/^This code is newer than your ticks\./)
  })
  it('keeps the ticks when the save fails', async () => {
    api.save.mockRejectedValue(new Error('no'))
    open(); press()
    fireEvent.click(await screen.findByRole('checkbox', { name: 'Talk' }))
    await waitFor(() => expect(go()).toHaveAccessibleName('Continue'))
    fireEvent.click(go())
    await waitFor(() => expect(api.save).toHaveBeenCalled())
    await waitFor(() => expect(go()).toHaveAccessibleName('Continue'))
    expect(screen.getByRole('checkbox', { name: 'Talk' })).toBeChecked()
    expect(seen).toBe('/codebook')
  })
  it('gives the server’s refusal in its own words', async () => {
    api.preview.mockResolvedValue(said(0, { refusal: 'That would add more values than this project can hold.', progress: null, unfinished: null }))
    open(); press()
    expect(await screen.findByRole('alert')).toHaveTextContent('That would add more values than this project can hold.')
    expect(go()).toHaveAttribute('aria-disabled', 'true')
  })
  it('says when who is filled in could not be worked out, and lets them go on', async () => {
    api.preview.mockResolvedValueOnce(said(0)).mockRejectedValue({})
    open(); press()
    expect(await screen.findByRole('alert')).toHaveTextContent('could not be worked out. You can still continue.')
    fireEvent.click(go())
    await waitFor(() => expect(seen).toBe(`${COMPARED}99`))
  })
})

it('says so when it takes long, and does not pull back somebody who has left', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  let finish = (_: CodeVariablesSaved) => {}
  api.preview.mockResolvedValue(said(6))
  api.save.mockReturnValue(new Promise<CodeVariablesSaved>(resolve => { finish = resolve }))
  const { ui } = open(); press()
  await waitFor(() => expect(api.save).toHaveBeenCalled())
  expect(screen.queryByRole('dialog')).toBeNull()
  await act(() => vi.advanceTimersByTimeAsync(600))
  expect(screen.getByRole('dialog', { name: 'Getting the comparison ready' })).toHaveAccessibleDescription(/can take a minute/)
  ui.unmount()
  await act(async () => { finish(SAVED) })
  expect(seen).toBe('/codebook')
})

describe('blind', () => {
  beforeEach(() => { Object.assign(api.blind, { withholding: true, settled: true }) })
  it.each([
    ['the team’s coding', {}],
    ['one colleague’s, who is not named', { basis: 'one_coder' as const, coder_hidden: true }],
  ])('offers nothing where the table holds %s, and a press asks for nothing', async (_whose, over) => {
    api.get.mockResolvedValue({ ...STATE, ...over })
    open()
    await waitFor(() => expect(api.get).toHaveBeenCalledWith(1, false))
    await act(() => new Promise(resolve => setTimeout(resolve, 20)))
    fireEvent.click(screen.getByRole('button', { name: 'hidden' }))
    await act(() => new Promise(resolve => setTimeout(resolve, 20)))
    expect(api.marks).not.toHaveBeenCalled()
    expect(api.preview).not.toHaveBeenCalled()
  })
  it('works on the viewer’s own coding, and asks for nobody else’s', async () => {
    api.get.mockResolvedValue({ ...STATE, basis: 'one_coder', coder_id: 7 })
    api.preview.mockResolvedValue(said(6, { column_id: 42, columns_added: 0 }))
    open()
    fireEvent.click(await screen.findByRole('button', { name: 'Compare' }))
    await waitFor(() => expect(seen).toBe(`${COMPARED}42`))
    expect(api.marks).toHaveBeenCalledWith(1, { include_others: false })
    expect(api.preview).toHaveBeenCalledWith(1, expect.anything(), false, { forCode: 5 })
  })
  it('offers nothing before the roster has answered', () => {
    Object.assign(api.blind, { withholding: true, settled: false })
    open()
    expect(screen.getByRole('button', { name: 'hidden' })).toBeInTheDocument()
    expect(api.get).not.toHaveBeenCalled()
  })
})
