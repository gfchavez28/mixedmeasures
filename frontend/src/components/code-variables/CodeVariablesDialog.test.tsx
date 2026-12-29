/**
 * ROADMAP row 62, session 2b — the setup window, with real Radix and a server that answers for
 * the choice it was sent. What is saved, what a blind viewer is told, and what is said before a
 * chart is lost.
 */
import '@testing-library/jest-dom/vitest'
import { useState } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { QueryClientProvider } from '@tanstack/react-query'
import { toast } from 'sonner'
import type { CodeVariablesChoice, CodeVariablesPreview, CodeVariablesState } from '@/lib/api'
import { ApiError } from '@/lib/api/client'
import { createAppQueryClient } from '@/lib/query-client'

const api = vi.hoisted(() => ({
  get: vi.fn(), preview: vi.fn(), save: vi.fn(), marks: vi.fn(),
  codes: vi.fn(), conversations: vi.fn(), documents: vi.fn(), questions: vi.fn(),
}))
const blind = { withholding: false, settled: true }
const coders = { selectableCoders: [{ id: 1, username: 'Dana' }, { id: 2, username: 'Sam' }], multiHumanCoder: true }
const said = vi.spyOn(toast, 'success')
const failed = vi.spyOn(toast, 'error')

vi.mock('@/lib/api', async () => {
  const actual = await vi.importActual<typeof import('@/lib/api')>('@/lib/api')
  return {
    ...actual,
    codeVariablesApi: { get: api.get, preview: api.preview, save: api.save },
    codingMarksApi: { list: api.marks },
    codesApi: { ...actual.codesApi, list: api.codes },
    conversationsApi: { ...actual.conversationsApi, list: api.conversations },
    documentsApi: { ...actual.documentsApi, list: api.documents },
    textCodingApi: { ...actual.textCodingApi, columns: api.questions },
  }
})
vi.mock('@/lib/auth-context', () => ({ useAuth: () => ({ user: { id: 1, username: 'Dana' } }) }))
vi.mock('@/hooks/useBlindMode', () => ({ useBlindMode: () => blind }))
vi.mock('@/hooks/useCoders', () => ({ useCoders: () => coders }))

import CodeVariablesDialog from './CodeVariablesDialog'

const STATE: CodeVariablesState = {
  code_ids: [], basis: 'team_decision', coder_id: null, coder_hidden: false, synonyms: [], room_for: null, progress: null,
  sources: [
    { source_type: 'conversation', source_id: 1, name: 'Focus group', dataset_name: null, participants: 5, counted: true, has_coding: null },
    { source_type: 'conversation', source_id: 2, name: 'Interview', dataset_name: null, participants: 1, counted: true, has_coding: null },
    { source_type: 'dataset_column', source_id: 1, name: 'Why?', dataset_name: 'Survey', participants: 9, counted: false, has_coding: false },
  ],
}
const code = (id: number, name: string, over = {}) => ({
  id, name, project_id: 7, numeric_id: id, description: null, color: null, is_universal: false, is_active: true,
  category_id: null, category_name: null, category_color: null, category_order: null, usage_count: 0, ...over,
})
const CODES = [
  code(90, 'Unclear', { is_universal: true }), code(10, 'Trust', { category_name: 'Attitudes' }),
  code(11, 'Workload'), code(12, 'Old idea', { is_active: false }),
]
const answerTo = (choice: CodeVariablesChoice): CodeVariablesPreview => ({
  code_ids: choice.code_ids, columns_added: choice.code_ids.length ? choice.code_ids.length + 1 : 0, columns_removed: 0,
  removal: null, refusal: null,
  progress: choice.code_ids.length ? { fully_coded: choice.mark.length * 5, partly: 0, unfinished: 6 - choice.mark.length * 5, no_material: 0 } : null,
  unfinished: choice.code_ids.length ? STATE.sources.filter(s => s.counted && !choice.mark.some(m => m.source_id === s.source_id)) : null,
  partly_finished: choice.code_ids.length ? [] : null, column_id: null, out_of_date: false,
})

beforeEach(() => {
  Object.assign(blind, { withholding: false, settled: true })
  Object.assign(coders, { multiHumanCoder: true })
  api.get.mockResolvedValue(STATE)
  api.marks.mockResolvedValue({ marks: [], others: [] })
  api.codes.mockResolvedValue({ codes: CODES, total: CODES.length })
  api.conversations.mockResolvedValue({ conversations: [{ id: 1, coded_segment_count: 26, segment_count: 27 }], total: 1 })
  api.documents.mockResolvedValue([])
  api.questions.mockResolvedValue({ columns: [] })
  api.preview.mockImplementation(async (_p: number, choice: CodeVariablesChoice) => answerTo(choice))
  api.save.mockResolvedValue({ dataset_id: 4, columns_added: 2, columns_removed: 0, metrics_removed: 0, synced_at: null,
    progress: { fully_coded: 5, partly: 0, unfinished: 1, no_material: 0 } })
})
afterEach(() => { cleanup(); vi.clearAllMocks() })

const onSaved = vi.fn()
function Page() {
  const [open, setOpen] = useState(false)
  return (
    <>
      <button onClick={() => setOpen(true)}>Set up</button>
      <CodeVariablesDialog open={open} onOpenChange={setOpen} projectId={7} observationCount={2} onSaved={onSaved} />
    </>
  )
}
let client = createAppQueryClient()
beforeEach(() => {
  client = createAppQueryClient()
  client.setDefaultOptions({ ...client.getDefaultOptions(), queries: { retry: false } })
})
const page = () => <QueryClientProvider client={client}><Page /></QueryClientProvider>
let view: ReturnType<typeof render>
async function openWindow() {
  view = render(page())
  const button = screen.getByText('Set up')
  act(() => button.focus())
  fireEvent.click(button)
  await screen.findByRole('heading', { name: /What have you finished coding/ })
  return screen.getByRole('dialog')
}
const tick = (name: string) => fireEvent.click(screen.getByRole('checkbox', { name }))
const lastChoice = () => api.preview.mock.calls.slice(-1)[0][1] as CodeVariablesChoice
const saveButton = () => screen.getByRole('button', { name: /^(Add variables|Save changes|Remove variables)/ })

describe('the setup window', () => {
  it('finishing, choosing, seeing who is filled in, and saving it all as one request', async () => {
    await openWindow()
    expect(saveButton()).toHaveAttribute('aria-disabled', 'true')
    tick('Focus group')
    tick('Trust')
    await screen.findByText('Adds 2 variables to the participant table · marks 1 source as fully coded')
    expect(screen.getByText('1 stays blank: Interview isn’t finished.')).toBeInTheDocument()
    expect(screen.getByText(/differ from the rest/)).toBeInTheDocument()
    expect(saveButton()).toHaveAccessibleName('Add variables')
    fireEvent.click(saveButton())
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(api.save).toHaveBeenCalledExactlyOnceWith(7, {
      code_ids: [10], question_ids: [], basis: 'team_decision',
      mark: [{ source_type: 'conversation', source_id: 1 }], unmark: [],
    }, true)
    expect(said).toHaveBeenCalledWith('Added 2 variables. 5 of 6 participants are fully coded. The other one is blank.')
    expect(onSaved).toHaveBeenCalledWith(4)
    await waitFor(() => expect(screen.getByText('Set up')).toHaveFocus())
  })

  it('writes nothing when it is closed, and opens fresh', async () => {
    await openWindow()
    tick('Focus group')
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(api.save).not.toHaveBeenCalled()
    // Marked on a coding page meanwhile, which tells this window nothing: it reads again.
    api.get.mockResolvedValue({ ...STATE, code_ids: [11] })
    fireEvent.click(screen.getByText('Set up'))
    expect(await screen.findByRole('checkbox', { name: 'Focus group' })).not.toBeChecked()
    expect(screen.getByRole('checkbox', { name: 'Workload' })).toBeChecked()
  })

  it('offers the codes a person can be described by: not the universal ones, nor a retired one', async () => {
    await openWindow()
    expect(screen.getByRole('checkbox', { name: 'Workload' })).toBeInTheDocument()
    expect(screen.queryByRole('checkbox', { name: 'Unclear' })).toBeNull()
    expect(screen.queryByRole('checkbox', { name: /Old idea/ })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'All codes' }))
    await waitFor(() => expect(lastChoice().code_ids).toEqual([10, 11]))
  })

  it('keeps a retired code that is already a variable, so it can be taken off', async () => {
    api.get.mockResolvedValue({ ...STATE, code_ids: [12] })
    await openWindow()
    expect(screen.getByRole('checkbox', { name: 'Old idea (inactive)' })).toBeChecked()
  })

  it('a question has two answers: left out until included, then finished or not', async () => {
    await openWindow()
    expect(screen.queryByRole('checkbox', { name: 'Why?' })).toBeNull()
    const button = screen.getByRole('button', { name: 'Include “Why?”' })
    act(() => button.focus())
    fireEvent.click(button)
    expect(screen.getByRole('checkbox', { name: 'Why?' })).not.toBeChecked()
    expect(screen.getByRole('button', { name: 'Leave out “Why?”' })).toHaveFocus()
    tick('Why?')
    await waitFor(() => expect(lastChoice()).toMatchObject({
      question_ids: [1], mark: [{ source_type: 'dataset_column', source_id: 1 }] }))
  })

  it('"Tick all" ticks what is not finished, and leaves a question that is left out alone', async () => {
    api.marks.mockResolvedValue({ others: [], marks: [{ source_type: 'conversation', source_id: 2, marked_at: 'x', code_count: 1, codes_to_check: [], new_answers: 0 }] })
    await openWindow()
    fireEvent.click(screen.getByRole('button', { name: 'Tick all conversations' }))
    await waitFor(() => expect(lastChoice().mark).toEqual([{ source_type: 'conversation', source_id: 1 }]))
    expect(screen.getByRole('heading', { name: 'Conversations · 2 of 2 finished' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Tick all conversations' })).toHaveAttribute('aria-disabled', 'true')
  })

  it('"Tick all" never finishes a question that is left out', async () => {
    const q = (id: number, counted: boolean) => ({ ...STATE.sources[2], source_id: id, name: `Q${id}`, counted })
    api.get.mockResolvedValue({ ...STATE, code_ids: [10], sources: [q(1, true), q(2, true), q(3, false)] })
    await openWindow()
    fireEvent.click(screen.getByRole('button', { name: 'Tick all questions' }))
    await waitFor(() => expect(lastChoice().mark.map(m => m.source_id)).toEqual([1, 2]))
    expect(screen.getByRole('heading', { name: 'Open-text questions · 2 of 2 finished' })).toBeInTheDocument()
  })

  it('a colleague’s finished source is said beside the viewer’s own empty box', async () => {
    api.marks.mockResolvedValue({ marks: [], others: [{ source_type: 'conversation', source_id: 2, coders: 1 }] })
    await openWindow()
    expect(screen.getByRole('checkbox', { name: 'Interview' })).not.toBeChecked()
    expect(screen.getByRole('checkbox', { name: 'Interview' })).toHaveAccessibleDescription(/finished by another coder$|finished by another coder\./)
    expect(screen.getByRole('heading', { name: 'Conversations · 1 of 2 finished' })).toBeInTheDocument()
    // …unless the server says it is still holding somebody back: their mark is older than a code.
    tick('Trust')
    expect(await screen.findByText(/finished by another coder, but not for every chosen code/)).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Conversations · 0 of 2 finished' })).toBeInTheDocument()
  })

  it('…and the same where it holds them back for some of the codes only', async () => {
    api.marks.mockResolvedValue({ marks: [], others: [{ source_type: 'conversation', source_id: 2, coders: 1 }] })
    api.preview.mockImplementation(async (_p, c) => ({ ...answerTo(c), unfinished: [], partly_finished: [STATE.sources[1]] }))
    await openWindow()
    tick('Trust')
    expect(await screen.findByText(/finished by another coder, but not for every chosen code/)).toBeInTheDocument()
  })

  it('a mark older than a code nobody chose counts as finished once the server says so', async () => {
    const older = (id: number) => ({ source_type: 'conversation', source_id: id, marked_at: 'x',
      code_count: 1, codes_to_check: [{ id: 11, name: 'Workload', color: null }], new_answers: 0 })
    api.marks.mockResolvedValue({ others: [], marks: [older(1), older(2)] })
    api.preview.mockImplementation(async (_p, c) => ({ ...answerTo(c),
      ...(c.code_ids.length ? { unfinished: [STATE.sources[1]], partly_finished: [] } : {}) }))
    await openWindow()
    expect(screen.getByRole('heading', { name: 'Conversations · 0 of 2 finished' })).toBeInTheDocument()
    tick('Trust')
    expect(await screen.findByRole('heading', { name: 'Conversations · 1 of 2 finished' })).toBeInTheDocument()
    expect(screen.getAllByText(/1 code to check/)).toHaveLength(2)
  })

  it('another coder’s coding: the viewer’s ticks decide nothing, so none are offered', async () => {
    api.marks.mockResolvedValue({ others: [], marks: [{ source_type: 'conversation', source_id: 1, marked_at: 'x',
      code_count: 1, codes_to_check: [{ id: 11, name: 'Workload', color: null }], new_answers: 0 }] })
    await openWindow()
    expect(screen.getByText(/1 code to check/)).toBeInTheDocument()
    fireEvent.change(screen.getByLabelText('Whose coding'), { target: { value: '2' } })
    const finished = screen.getByRole('region', { name: 'What have you finished coding?' })
    expect(within(finished).getByText('Focus group')).toBeInTheDocument()
    expect(within(finished).queryAllByRole('checkbox')).toEqual([])
    expect(within(finished).queryByRole('button', { name: /Tick all/ })).toBeNull()
    expect(within(finished).queryByText(/to check/)).toBeNull()   // her own mark's, not the coder's
    expect(screen.getByText(/Only the chosen coder’s own ticks count/)).toBeInTheDocument()
    await waitFor(() => expect(lastChoice()).toMatchObject({ basis: 'one_coder', coder_id: 2 }))
  })

  it('a chosen coder who is not here is said to be, even where one coder is left', async () => {
    api.get.mockResolvedValue({ ...STATE, code_ids: [10], basis: 'one_coder' })
    coders.multiHumanCoder = false
    await openWindow()
    expect(screen.getByLabelText('Whose coding')).toHaveDisplayValue('A coder who no longer codes here')
  })

  it('with one coder there is nothing to ask about whose coding', async () => {
    coders.multiHumanCoder = false
    await openWindow()
    expect(screen.queryByLabelText('Whose coding')).toBeNull()
  })

  it('says what observations are not', async () => {
    await openWindow()
    expect(screen.getByText('Observations are not included: a clip belongs to no participant.')).toBeInTheDocument()
  })
})

describe('what is said before the save', () => {
  it('🔴 a chart that would go is named first, and the save waits until it is', async () => {
    api.get.mockResolvedValue({ ...STATE, code_ids: [10, 11] })
    await openWindow()
    let answer!: (p: CodeVariablesPreview) => void
    api.preview.mockImplementation(() => new Promise(r => { answer = r }))
    tick('Trust')
    fireEvent.click(saveButton())
    expect(api.save).not.toHaveBeenCalled()
    await waitFor(() => expect(answer).toBeDefined())
    // Asked, not answered: what is on screen is still about the choice before this one.
    fireEvent.click(saveButton())
    expect(api.save).not.toHaveBeenCalled()
    await act(async () => answer({ ...answerTo({ code_ids: [11], mark: [] } as never), columns_added: 0, columns_removed: 1,
      progress: null, unfinished: null,
      removal: { saved_metrics_removed: ['Trust by school'], tests_removed: 0, groups_recalculated: [], groups_removed: [], refusal: null, blocked_by: [] },
    } as never))
    expect(await screen.findByText('Also removes 1 saved statistic (Trust by school) that uses a removed variable.')).toBeInTheDocument()
    fireEvent.click(saveButton())
    await waitFor(() => expect(api.save).toHaveBeenCalledTimes(1))
  })

  it('a refusal is the server’s own sentence, and the button gives it as the reason', async () => {
    api.preview.mockImplementation(async (_p, c) => ({ ...answerTo(c), refusal: 'It has room for 1 code.', progress: null }))
    await openWindow()
    tick('Trust')
    expect(await screen.findByRole('alert')).toHaveTextContent('It has room for 1 code.')
    await waitFor(() => expect(saveButton()).toHaveAccessibleName('Add variables — It has room for 1 code.'))
    fireEvent.click(saveButton())
    expect(api.save).not.toHaveBeenCalled()
  })

  it('a preview that fails does not hold the save: the server still refuses what it must', async () => {
    api.preview.mockRejectedValue(new ApiError(500, {}, {}))
    await openWindow()
    tick('Trust')
    expect(await screen.findByRole('alert')).toBeInTheDocument()
    await waitFor(() => expect(saveButton()).not.toHaveAttribute('aria-disabled'))
    fireEvent.click(saveButton())
    await waitFor(() => expect(api.save).toHaveBeenCalledTimes(1))
  })

  it('asked again and failing, it leaves no old count standing beside the failure', async () => {
    await openWindow()
    tick('Trust')
    expect(await screen.findByText(/0 of 6 filled in/)).toBeInTheDocument()
    api.preview.mockRejectedValue(new ApiError(500, {}, {}))
    await act(() => client.invalidateQueries({ queryKey: ['code-variables-preview'] }))
    expect(await screen.findByRole('alert')).toBeInTheDocument()
    expect(screen.queryByText(/of 6 filled in/)).toBeNull()
  })

  it('a refused save keeps the window and the choice, says why once, and can be pressed again', async () => {
    api.save.mockRejectedValueOnce(new ApiError(409, { detail: 'The participant table is already being updated.' }, {}))
    await openWindow()
    tick('Trust')
    await waitFor(() => expect(saveButton()).not.toHaveAttribute('aria-disabled'))
    fireEvent.click(saveButton())
    await waitFor(() => expect(failed).toHaveBeenCalledExactlyOnceWith('The participant table is already being updated.'))
    expect(screen.getByRole('checkbox', { name: 'Trust' })).toBeChecked()
    fireEvent.click(saveButton())
    await waitFor(() => expect(api.save).toHaveBeenCalledTimes(2))
  })

  it('while it saves, it cannot be saved twice or closed', async () => {
    let finish!: (v: unknown) => void
    api.save.mockImplementation(() => new Promise(r => { finish = r }))
    await openWindow()
    tick('Trust')
    await waitFor(() => expect(saveButton()).not.toHaveAttribute('aria-disabled'))
    fireEvent.click(saveButton())
    const busy = await screen.findByRole('button', { name: 'Filling in the table…' })
    fireEvent.click(busy)
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' })
    expect(screen.getByRole('dialog')).toBeInTheDocument()
    expect(api.save).toHaveBeenCalledTimes(1)
    await act(async () => finish({ dataset_id: 4, columns_added: 2, columns_removed: 0, metrics_removed: 0, synced_at: null, progress: null }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
  })
})

describe('🔴 while blind', () => {
  beforeEach(() => { blind.withholding = true })

  it('asks for nothing of colleagues’, shows no count, and says what is hidden', async () => {
    api.preview.mockImplementation(async (_p, c) => ({ ...answerTo(c), progress: null, unfinished: null, partly_finished: null }))
    const dialog = await openWindow()
    tick('Trust')
    await screen.findByText(/hidden while blind: it would show how far your colleagues/)
    expect(api.get).toHaveBeenCalledWith(7, false)
    expect(api.marks).toHaveBeenCalledWith(7, { include_others: false })
    expect(api.preview.mock.calls.every(c => c[2] === false)).toBe(true)
    for (const list of [api.conversations, api.documents, api.questions]) expect(list).not.toHaveBeenCalled()
    expect(within(dialog).queryByText(/26\/27/)).toBeNull()
    expect(dialog).not.toHaveTextContent('Sam')
  })

  it('the viewer’s own marks, older than a code nobody chose, finish their sources (#2233)', async () => {
    const older = (id: number, check: number[]) => ({ source_type: 'conversation', source_id: id, marked_at: 'x',
      code_count: 1, codes_to_check: check.map(c => ({ id: c, name: `c${c}`, color: null })), new_answers: 0 })
    api.get.mockResolvedValue({ ...STATE, synonyms: [[10, 13]] })
    // Thirteen counts as one with Trust, and the second interview was never read for it.
    api.marks.mockResolvedValue({ others: null, marks: [older(1, [11]), older(2, [11, 13])] })
    api.preview.mockImplementation(async (_p, c) => ({ ...answerTo(c), progress: null, unfinished: null, partly_finished: null }))
    await openWindow()
    expect(screen.getByRole('heading', { name: 'Conversations · 0 of 2 finished' })).toBeInTheDocument()   // no code chosen
    tick('Trust')
    expect(await screen.findByRole('heading', { name: 'Conversations · 1 of 2 finished' })).toBeInTheDocument()
    tick('Workload')
    expect(await screen.findByRole('heading', { name: 'Conversations · 0 of 2 finished' })).toBeInTheDocument()
  })

  it('a colleague already chosen is not named, and stays chosen', async () => {
    api.get.mockResolvedValue({ ...STATE, code_ids: [10], basis: 'one_coder', coder_hidden: true })
    const dialog = await openWindow()
    expect(screen.getByLabelText('Whose coding')).toHaveDisplayValue('One colleague’s (hidden while blind)')
    expect(dialog).not.toHaveTextContent('Sam')
    tick('Workload')
    await waitFor(() => expect(lastChoice().code_ids).toEqual([10, 11]))
    expect(lastChoice()).not.toHaveProperty('coder_id')
    // A look at another answer can be taken back: this one is not hers to find by name.
    const whose = screen.getByLabelText('Whose coding')
    fireEvent.change(whose, { target: { value: 'team' } })
    expect(whose).toHaveValue('team')
    fireEvent.change(whose, { target: { value: 'unnamed' } })
    expect(whose).toHaveDisplayValue('One colleague’s (hidden while blind)')
  })

  it('counts another page left in the cache are not shown either', async () => {
    client.setQueryData(['conversations', 7], { conversations: [{ id: 1, coded_segment_count: 26, segment_count: 27 }], total: 1 })
    const dialog = await openWindow()
    expect(dialog).not.toHaveTextContent('26')
  })

  it('hiding colleagues’ work while it is open asks again and starts fresh', async () => {
    blind.withholding = false
    api.marks.mockImplementation(async (_p, { include_others }) => ({
      marks: [], others: include_others ? [{ source_type: 'conversation', source_id: 2, coders: 1 }] : null }))
    await openWindow()
    tick('Trust')
    expect(screen.getByText(/finished by another coder/)).toBeInTheDocument()
    blind.withholding = true
    view.rerender(page())
    await waitFor(() => expect(api.marks).toHaveBeenLastCalledWith(7, { include_others: false }))
    expect(await screen.findByRole('checkbox', { name: 'Trust' })).not.toBeChecked()
    expect(screen.queryByText(/finished by another coder/)).toBeNull()
  })

  it('her own coding is hers to see', async () => {
    await openWindow()
    tick('Trust')
    fireEvent.change(screen.getByLabelText('Whose coding'), { target: { value: '1' } })
    expect(await screen.findByText(/stay blank/)).toBeInTheDocument()
  })

  it('asks nothing at all before blind mode has settled', async () => {
    Object.assign(blind, { withholding: true, settled: false })
    render(<QueryClientProvider client={createAppQueryClient()}><Page /></QueryClientProvider>)
    fireEvent.click(screen.getByText('Set up'))
    await screen.findByRole('dialog')
    expect(api.get).not.toHaveBeenCalled()
    expect(api.marks).not.toHaveBeenCalled()
  })
})
