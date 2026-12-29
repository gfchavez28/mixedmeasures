/**
 * #1629 — the "fully coded" button, with real Radix and a server that keeps its marks: a
 * press, what it says afterwards, where the keyboard is left, and a press that was refused.
 */
import '@testing-library/jest-dom/vitest'
import { useState } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { QueryClientProvider } from '@tanstack/react-query'
import { toast } from 'sonner'
import type { CodingMark, CodingMarkSource, CodingMarksResponse } from '@/lib/api'
import { ApiError } from '@/lib/api/client'
import { MARK_HINT } from '@/lib/fully-coded'
import { createAppQueryClient } from '@/lib/query-client'
import { invalidateTextEmptinessReaders } from '@/lib/text-coding-cache'

const list = vi.fn()
const set = vi.fn()
const failed = vi.spyOn(toast, 'error')
let userId = 1

vi.mock('@/lib/api', async () => {
  const actual = await vi.importActual<typeof import('@/lib/api')>('@/lib/api')
  return {
    ...actual,
    codingMarksApi: { list: (...a: unknown[]) => list(...a), set: (...a: unknown[]) => set(...a) },
  }
})
vi.mock('@/lib/auth-context', () => ({ useAuth: () => ({ user: { id: userId, username: 'Dana' } }) }))

import FullyCodedButton, { type FullyCodedSource } from './FullyCodedButton'

const CODES = [
  { id: 1, name: 'Unclear', is_universal: true },
  { id: 2, name: 'Trust', is_universal: false },
]
const mark = (over: Partial<CodingMark> = {}): CodingMark => ({
  source_type: 'conversation', source_id: 9, marked_at: '2026-12-15T15:00:00+00:00', code_count: 1,
  codes_to_check: [], new_answers: 0, ...over,
})

let held: CodingMark[]
const answer = (marks: CodingMark[]): CodingMarksResponse => ({ marks, others: null })

beforeEach(() => {
  held = []
  userId = 1
  list.mockImplementation(async () => answer(held))
  set.mockImplementation(async (_pid: number, sources: CodingMarkSource[], marked: boolean) => {
    const ids = sources.map(s => s.source_id)
    const now = marked ? sources.map(s => mark(s)) : []
    held = [...held.filter(m => !ids.includes(m.source_id)), ...now]
    return answer(now)
  })
})
afterEach(() => { cleanup(); vi.clearAllMocks() })

type Props = Partial<React.ComponentProps<typeof FullyCodedButton>>
let setProps: (next: Props) => void

/** A press as the keyboard makes it: focus first, then the click a button turns Enter into. */
const user = {
  click: async (el: HTMLElement) => { act(() => el.focus()); fireEvent.click(el) },
  escape: async () => { fireEvent.keyDown(document.activeElement!, { key: 'Escape' }) },
}

function show(initial: Props = {}) {
  // The app's own client, whose mutation default is what says a refused press.
  const client = createAppQueryClient()
  client.setDefaultOptions({ ...client.getDefaultOptions(), queries: { retry: false } })
  const count = { coded: 26, total: 27, scope: 'all' } as const
  function Page() {
    const [props, set_] = useState<Props>(initial)
    setProps = next => act(() => set_(p => ({ ...p, ...next })))
    return (
      <QueryClientProvider client={client}>
        <FullyCodedButton
          projectId={3} type="conversation" sources={[{ id: 9, count }]} count={count}
          bar={<i />} codes={CODES} onShowUncoded={null} {...props}
        />
      </QueryClientProvider>
    )
  }
  render(<Page />)
  return client
}

const trigger = () => screen.getByRole('button', { name: /participant segments|questions? to check|^Fully coded|texts coded/, hidden: true })
const open = async () => {
  await user.click(trigger())
  return screen.findByRole('dialog')
}

describe('one source', () => {
  it('says the count, and asks; the panel is named by its question', async () => {
    show()
    await waitFor(() => expect(list).toHaveBeenCalledWith(3, { conversation_id: 9 }))
    expect(trigger()).toHaveAccessibleName('26/27 coded, 26 of 27 participant segments have a code')
    const panel = await open()
    expect(panel).toHaveAccessibleName('Have you finished coding this conversation?')
    expect(within(panel).getByText(/26 of 27 participant segments have a code\./)).toBeInTheDocument()
    expect(within(panel).getByText(/counts as “not applied”/)).toBeInTheDocument()
    // #2268 (a) — what the mark does stands AFTER its button, so a reader who tabs to it met it nowhere.
    expect(within(panel).getByRole('button', { name: 'Mark as fully coded' })).toHaveAccessibleDescription(MARK_HINT)
  })

  it('marking closes the panel and leaves the keyboard on the button, which now says so', async () => {
    show()
    const panel = await open()
    await user.click(within(panel).getByRole('button', { name: 'Mark as fully coded' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(set).toHaveBeenCalledWith(3, [{ source_type: 'conversation', source_id: 9 }], true)
    expect(trigger()).toHaveAccessibleName('Fully coded, 26 of 27 participant segments have a code')
    expect(trigger()).toHaveFocus()
  })

  it('a mark can be taken off', async () => {
    held = [mark({ code_count: 30 })]
    show()
    await waitFor(() => expect(trigger()).toHaveAccessibleName(/^Fully coded/))
    const panel = await open()
    expect(within(panel).getByText(/with 30 codes in the codebook\. 26 of 27/)).toBeInTheDocument()
    await user.click(within(panel).getByRole('button', { name: 'Remove the mark' }))
    await waitFor(() => expect(trigger()).toHaveAccessibleName(/^26\/27 coded/))
    expect(set).toHaveBeenCalledWith(3, expect.anything(), false)
  })

  it('codes the mark does not cover are named, and checking them marks again', async () => {
    const many = Array.from({ length: 8 }, (_, i) => ({ id: i + 10, name: `New ${i}`, color: null }))
    held = [mark({ codes_to_check: many })]
    show()
    await waitFor(() => expect(trigger()).toHaveAccessibleName(/^8 codes to check/))
    const panel = await open()
    expect(within(panel).getAllByRole('listitem').map(li => li.textContent)).toEqual(
      ['New 0', 'New 1', 'New 2', 'New 3', 'New 4', 'New 5', 'and 2 more'])
    await user.click(within(panel).getByRole('button', { name: 'Checked: mark again' }))
    await waitFor(() => expect(trigger()).toHaveAccessibleName(/^Fully coded/))
  })

  it('a refused press is said once, in the server’s own words, and keeps the panel and the place', async () => {
    set.mockRejectedValueOnce(new ApiError(404, { detail: 'Conversation not found' }, {}))
    show()
    const panel = await open()
    const press = within(panel).getByRole('button', { name: 'Mark as fully coded' })
    await user.click(press)
    await waitFor(() => expect(failed.mock.calls).toEqual([['Conversation not found']]))
    expect(screen.queryByText('Conversation not found')).not.toBeInTheDocument()
    expect(press).toHaveFocus()
    expect(trigger()).toHaveAccessibleName(/^26\/27 coded/)
  })

  it('…and is said when the panel was closed before it came back', async () => {
    let refuse!: () => void
    set.mockImplementationOnce(() => new Promise((_r, no) => {
      refuse = () => no(new ApiError(404, { detail: 'Conversation not found' }, {}))
    }))
    show()
    await user.click(within(await open()).getByRole('button', { name: 'Mark as fully coded' }))
    await waitFor(() => expect(set).toHaveBeenCalledOnce())
    await user.escape()
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    await act(async () => refuse())
    await waitFor(() => expect(failed.mock.calls).toEqual([['Conversation not found']]))
  })

  it('a press that is out is not sent twice, and keeps its focus', async () => {
    let land!: () => void
    set.mockImplementationOnce(() => new Promise(r => { land = () => r(answer([mark()])) }))
    show()
    const panel = await open()
    const press = within(panel).getByRole('button', { name: 'Mark as fully coded' })
    await user.click(press)
    await waitFor(() => expect(press).toHaveAttribute('aria-busy', 'true'))
    await user.click(press)
    expect(press).toHaveFocus()
    expect(press).not.toBeDisabled()
    expect(set).toHaveBeenCalledTimes(1)
    await act(async () => land())
    await waitFor(() => expect(trigger()).toHaveAccessibleName(/^Fully coded/))
  })

  it('the jump to what has no code closes the panel; with no list to jump in there is none', async () => {
    const jump = vi.fn()
    show({ onShowUncoded: jump })
    await user.click(within(await open()).getByRole('button', { name: 'Show the segment without one' }))
    expect(jump).toHaveBeenCalledOnce()
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    setProps({ onShowUncoded: null })
    expect(within(await open()).queryByRole('button', { name: /Show the/ })).not.toBeInTheDocument()
  })

  it('a key pressed in the panel is not one for the page behind it, where a digit codes the selected passage', async () => {
    const page = vi.fn()
    const listener = (e: KeyboardEvent) => page(e.key)
    window.addEventListener('keydown', listener)   // where the pages' shortcuts listen
    try {
      show()
      const panel = await open()
      const press = within(panel).getByRole('button', { name: 'Mark as fully coded' })
      for (const key of ['1', 'j', 's', 'F2', 'ArrowDown', '?']) {
        expect(fireEvent.keyDown(press, { key })).toBe(true)   // not cancelled: the panel still scrolls
      }
      expect(page).not.toHaveBeenCalled()
      // A command is still one, wherever it is pressed; and the button itself is on the page.
      fireEvent.keyDown(press, { key: 'k', ctrlKey: true })
      expect(page.mock.calls).toEqual([['k']])
      await user.escape()
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
      fireEvent.keyDown(trigger(), { key: '1' })
      expect(page).toHaveBeenLastCalledWith('1')
    } finally {
      window.removeEventListener('keydown', listener)
    }
  })

  it('marks that could not be read are not "not marked": no press is offered, and it can retry', async () => {
    list.mockRejectedValueOnce(new ApiError(500, {}, {}))
    show()
    const panel = await open()
    expect(await within(panel).findByText('Your marks could not be loaded.')).toBeInTheDocument()
    expect(within(panel).queryByRole('button', { name: 'Mark as fully coded' })).not.toBeInTheDocument()
    await user.click(within(panel).getByRole('button', { name: 'Retry' }))
    expect(await within(panel).findByRole('button', { name: 'Mark as fully coded' })).toBeInTheDocument()
  })
})

describe('what re-reads the marks', () => {
  it('a change to the codes in use, whoever made it — and not a re-render', async () => {
    held = [mark()]
    show()
    await waitFor(() => expect(trigger()).toHaveAccessibleName(/^Fully coded/))
    setProps({ codes: CODES.map(c => ({ ...c })) })
    expect(list).toHaveBeenCalledTimes(1)
    held = [mark({ codes_to_check: [{ id: 3, name: 'Grading', color: null }] })]
    setProps({ codes: [...CODES, { id: 3, name: 'Grading', is_universal: false }] })
    await waitFor(() => expect(trigger()).toHaveAccessibleName(/^1 code to check/))
  })

  it('a renamed code is one, for the panel names them; a universal code is not, for no mark lists it', async () => {
    show()
    await waitFor(() => expect(list).toHaveBeenCalledTimes(1))
    setProps({ codes: [...CODES, { id: 4, name: 'Not codable', is_universal: true }] })
    await act(async () => {})
    expect(list).toHaveBeenCalledTimes(1)
    setProps({ codes: CODES.map(c => (c.id === 2 ? { ...c, name: 'Faith' } : c)) })
    await waitFor(() => expect(list).toHaveBeenCalledTimes(2))
  })

  it('the codes list ARRIVING is not a change', async () => {
    show({ codes: undefined })
    await waitFor(() => expect(list).toHaveBeenCalledTimes(1))
    setProps({ codes: CODES })
    expect(list).toHaveBeenCalledTimes(1)
  })

  it('another coder: a mark is one person’s, and the last one’s is never shown meanwhile', async () => {
    held = [mark()]
    show()
    await waitFor(() => expect(trigger()).toHaveAccessibleName(/^Fully coded/))
    userId = 2
    list.mockReturnValue(new Promise(() => {}))
    setProps({})
    expect(trigger()).toHaveAccessibleName(/^26\/27 coded/)
  })
})

describe('what a press moves', () => {
  it('the participant table’s "out of date" marker, on the dataset list and in its data — and no coded count', async () => {
    const client = show()
    const moved = [['datasets', 3], ['dataset-data', 3, 9, 0]]
    const still = ['code-frequencies', 3, {}]
    for (const key of [...moved, still]) client.setQueryData(key, {})
    await user.click(within(await open()).getByRole('button', { name: 'Mark as fully coded' }))
    await waitFor(() => expect(trigger()).toHaveAccessibleName(/^Fully coded/))
    const stale = (key: unknown[]) => client.getQueryState(key)?.isInvalidated
    expect(moved.map(stale)).toEqual([true, true])
    expect(stale(still)).toBe(false)
  })

  it('an answer that comes late is written to the list it was pressed in, not the one now shown', async () => {
    let land!: () => void
    const of = (id: number) => mark({ source_type: 'dataset_column', source_id: id })
    set.mockImplementationOnce(() => new Promise(r => { land = () => r(answer([of(21)])) }))
    const how = { id: 22, name: 'How?', count: null }
    const client = show({ type: 'dataset_column', sources: [{ id: 21, name: 'Why?', count: null }, how], count: null })
    const marksIn = (ids: string) => client.getQueryData<CodingMarksResponse>(
      ['coding-marks', 3, 1, 'dataset_column', ids])?.marks.map(m => m.source_id)
    await user.click(await within(await open()).findByRole('button', { name: /Why/ }))
    await waitFor(() => expect(set).toHaveBeenCalledOnce())
    setProps({ sources: [how] })
    await waitFor(() => expect(marksIn('22')).toEqual([]))
    await act(async () => land())
    await waitFor(() => expect(marksIn('21,22')).toEqual([21]))
    expect(marksIn('22')).toEqual([])
  })
})

describe('the no-response list made shorter on the same page (#2175)', () => {
  it('the button says at once that there is an answer to check, and why', async () => {
    const why = mark({ source_type: 'dataset_column', source_id: 21 })
    held = [why]
    const count = { coded: 7, total: 10, scope: 'all' } as const
    const client = show({ type: 'dataset_column', sources: [{ id: 21, name: 'Why?', count }], count })
    const button = await screen.findByRole('button', { name: 'Fully coded, 7 of 10 answers have a code' })
    held = [{ ...why, new_answers: 1 }]
    act(() => invalidateTextEmptinessReaders(client, 3))
    await waitFor(() => expect(button).toHaveAccessibleName('1 answer to check, 7 of 10 answers have a code'))
    await user.click(button)
    expect(within(await screen.findByRole('dialog')).getByText(
      'Added, or newly counted as an answer, since you marked this. The person who gave it stays blank until you read it.',
    )).toBeInTheDocument()
  })
})

describe('several questions', () => {
  const count = (coded: number) => ({ coded, total: 10, scope: 'all' }) as const
  const QUESTIONS: FullyCodedSource[] = [
    { id: 21, name: 'Why?', count: count(4) }, { id: 22, name: 'How?', count: count(10) }, { id: 23, name: 'When?', count: null },
  ]
  const props: Props = { type: 'dataset_column', sources: QUESTIONS, count: count(7), countNoun: 'texts ' }

  it('each has its own mark and a button that names it; the panel stays for the others', async () => {
    held = [mark({ source_type: 'dataset_column', source_id: 22, new_answers: 2 })]
    show(props)
    await waitFor(() => expect(list).toHaveBeenCalledWith(3, { text_column_ids: '21,22,23' }))
    await waitFor(() => expect(trigger()).toHaveAccessibleName('1 question to check, 7 of 10 answers have a code'))
    const panel = await open()
    expect(within(panel).getAllByRole('button').map(b => b.textContent)).toEqual([
      'Mark “Why?” as fully coded', 'Mark again “How?”, now checked', 'Mark “When?” as fully coded'])
    for (const b of within(panel).getAllByRole('button')) expect(b).toHaveAccessibleDescription(MARK_HINT)
    const why = within(panel).getByRole('button', { name: 'Mark “Why?” as fully coded' })
    await user.click(why)
    await waitFor(() => expect(why).toHaveAccessibleName('Remove the mark from “Why?”'))
    expect(why).toHaveAccessibleDescription('')  // taking a mark off has no such consequence
    expect(why).toHaveFocus()
    expect(set).toHaveBeenCalledWith(3, [{ source_type: 'dataset_column', source_id: 21 }], true)
    expect(within(panel).getByText('2 answers to check')).toBeInTheDocument()
  })

  it('with no question chosen there is no button, and nothing is asked', () => {
    show({ ...props, sources: [] })
    expect(screen.queryByRole('button')).not.toBeInTheDocument()
    expect(list).not.toHaveBeenCalled()
  })
})
