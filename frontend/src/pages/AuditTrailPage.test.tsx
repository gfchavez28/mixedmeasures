/**
 * The audit-trail page (ROADMAP row 65, D423–D427): whose entries it asks for, what it says while it has
 * no answer, and where the keyboard is after each press. Its sentences and dates have their own tests.
 *
 * 🔴 D424 is asserted on the REQUEST, never on the screen: the server narrows only what it is asked to, so
 * a page that asked for everyone and drew one person's lines would look right.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import '@testing-library/jest-dom/vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter, useLocation } from 'react-router'
import type { AuditTrailLine } from '@/lib/api/audit-trail'

const api = vi.hoisted(() => ({ page: vi.fn(), run: vi.fn(), people: vi.fn() }))
vi.mock('@/lib/api', async () => ({
  ...await vi.importActual<object>('@/lib/api/error-utils'),
  AUDIT_TRAIL_KINDS: (await vi.importActual<typeof import('@/lib/api/audit-trail')>('@/lib/api/audit-trail')).AUDIT_TRAIL_KINDS,
  auditTrailApi: api,
}))
vi.mock('@/layouts/ProjectLayout', () => ({ useProjectLayout: () => ({ projectId: 1 }) }))
vi.mock('@/lib/auth-context', () => ({ useAuth: () => ({ user: { id: 3 } }) }))
const SEEING_ALL = { coderScope: undefined as string | undefined, scopeReady: true, blind: false, toggleReveal: vi.fn() }
const BLIND = { ...SEEING_ALL, coderScope: '3', blind: true }
const blind = vi.hoisted(() => ({ value: {} as object }))
vi.mock('@/hooks/useBlindScope', () => ({ useBlindScope: () => blind.value }))

import AuditTrailPage from './AuditTrailPage'

const line = (id: number, over: Partial<AuditTrailLine> = {}): AuditTrailLine => ({
  newest_id: id, oldest_id: id, at: '2026-12-01T15:00:00+00:00', since: '2026-12-01T15:00:00+00:00', count: 1, codings: null,
  user_id: 3, user_name: 'Dana Okafor', kind: 'codebook', entity_type: 'code', action: 'created', act: null,
  things: { subject: { type: 'code', id, name: `Code ${id}` } }, details: null, ...over,
})
const RUN = line(50, {
  oldest_id: 20, count: 12, codings: 14, entity_type: 'code_application', action: 'code_applied', user_id: 4, user_name: 'Sam Reyes',
  things: { source: { type: 'conversation', id: 8, name: 'Interview' } },
})
const START = { at: '2026-11-30T15:00:00+00:00', how: 'imported' as const }
const LAST = { next_before: null, start: START }

const Address = () => <output data-testid="address">{useLocation().search}</output>
const address = () => screen.getByTestId('address').textContent
function renderPage(at = '') {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={[`/projects/1/audit-trail${at}`]}>
        <main id="main-content" tabIndex={-1}><AuditTrailPage /></main>
        <Address />
      </MemoryRouter>
    </QueryClientProvider>,
  )
}
const asked = () => api.page.mock.calls.map(([, params]) => params)
const lastAsked = () => asked()[asked().length - 1]

beforeEach(() => {
  blind.value = SEEING_ALL
  api.page.mockResolvedValue({ lines: [RUN, line(10)], ...LAST })
  api.run.mockResolvedValue({ lines: [line(50, { ...RUN, count: 1, codings: 1 })], next_before: null, start: null })
  api.people.mockResolvedValue([{ id: 3, name: 'Dana Okafor' }, { id: 4, name: 'Sam Reyes' }])
})
afterEach(() => { cleanup(); vi.resetAllMocks() })

describe('whose entries (D424)', () => {
  it('🔴 while colleagues’ work is hidden it asks for the viewer’s own, whatever the address says', async () => {
    blind.value = BLIND
    renderPage('?who=4&what=coding')
    await screen.findByText('Code 10')
    expect(asked()).toEqual([expect.objectContaining({ coder_ids: '3', kind: 'coding' })])
    expect(api.people).not.toHaveBeenCalled()
    expect(screen.queryByRole('combobox', { name: 'Who' })).toBeNull()
    expect(screen.getByText('Colleagues’ work is hidden, so this lists only what you did.')).toBeInTheDocument()
  })

  it('🔴 a run is opened under the scope its page was read with', async () => {
    blind.value = BLIND
    renderPage('?what=coding&from=2026-12-01')
    fireEvent.click(await screen.findByRole('button', { name: /^Show each/ }))
    await waitFor(() => expect(api.run).toHaveBeenCalled())
    expect(api.run.mock.calls[0]).toEqual([1, expect.objectContaining({ newest_id: 50, oldest_id: 20 }),
      expect.objectContaining({ coder_ids: '3', kind: 'coding', date_from: '2026-12-01' })])
  })

  it('asks for nothing until it is known who may be shown', async () => {
    blind.value = { ...SEEING_ALL, scopeReady: false }
    renderPage()
    expect(await screen.findByText('Loading the audit trail…')).toBeInTheDocument()
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)) })
    expect(api.page).not.toHaveBeenCalled()
    expect(api.people).not.toHaveBeenCalled()
    expect(screen.queryByText(/Nothing/)).toBeNull()
  })

  it('names everybody else, and says You for the viewer', async () => {
    renderPage('?who=4')
    const mine = (await screen.findByText('Code 10')).closest('li')!
    expect(within(mine).getByText('You')).toBeInTheDocument()
    expect(screen.getByText('Sam Reyes', { selector: 'span.font-semibold' })).toBeInTheDocument()
    expect(asked()[0].coder_ids).toBe('4')
    expect(await screen.findByRole('combobox', { name: 'Who' })).toHaveTextContent('Sam Reyes')
  })

  it('an act of the app’s own, and of somebody this computer no longer knows', async () => {
    api.page.mockResolvedValue({ lines: [line(2, { user_id: null, user_name: null }), line(1, { user_id: 9, user_name: null })], ...LAST })
    renderPage()
    expect(await screen.findByText('The app')).toBeInTheDocument()
    expect(screen.getByText('Unknown person')).toBeInTheDocument()
  })
})

describe('the list', () => {
  it('links what is certain, and says where the record begins', async () => {
    renderPage()
    expect(await screen.findByRole('link', { name: 'Code 10' })).toHaveAttribute('href', '/projects/1/analysis/codebook?sel=code:10')
    expect(screen.getByText(/imported on November 30, and a project file does not carry earlier entries/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Show earlier' })).toBeNull()
  })

  it('a run opens and closes, and its button says of what', async () => {
    renderPage()
    const button = await screen.findByRole('button', { name: 'Show each: Applied codes 14 times in Interview' })
    expect(button).toHaveAttribute('aria-expanded', 'false')
    fireEvent.click(button)
    expect(button).toHaveAccessibleName('Hide each: Applied codes 14 times in Interview')
    expect(await screen.findByText(/Applied a code to a turn in/)).toBeInTheDocument()
    fireEvent.click(button)
    expect(screen.queryByText(/Applied a code to a turn in/)).toBeNull()
  })

  it('*Show earlier* goes on from the cursor, and when it goes the start takes the focus', async () => {
    api.page.mockImplementation((_pid, { before }) => Promise.resolve(before
      ? { lines: [line(3)], ...LAST } : { lines: [line(10)], next_before: 7, start: null }))
    renderPage('?what=codebook')
    const button = await screen.findByRole('button', { name: 'Show earlier' })
    button.focus()
    fireEvent.click(button)
    expect(await screen.findByText('Code 3')).toBeInTheDocument()
    expect(lastAsked()).toMatchObject({ before: 7, kind: 'codebook' })
    expect(screen.getByText('Code 10')).toBeInTheDocument()
    await waitFor(() => expect(screen.getByText(/^This is the start of the record/)).toHaveFocus())
  })

  it('a failed *Show earlier* keeps the list and says so', async () => {
    api.page.mockImplementation((_pid, { before }) => (before
      ? Promise.reject(new Error('down')) : Promise.resolve({ lines: [line(10)], next_before: 7, start: null })))
    renderPage()
    fireEvent.click(await screen.findByRole('button', { name: 'Show earlier' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('The earlier entries could not be loaded.')
    expect(screen.getByText('Code 10')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Show earlier' })).toBeInTheDocument()
  })

  it('a load that failed says that, never that nothing is recorded', async () => {
    api.page.mockRejectedValue(new Error('down'))
    renderPage()
    expect(await screen.findByText('The audit trail could not be loaded.')).toBeInTheDocument()
    expect(screen.queryByText(/recorded/)).toBeNull()
  })
})

describe('nothing to list', () => {
  const NONE = { lines: [], next_before: null, start: null }
  it('says which nothing it is', async () => {
    api.page.mockResolvedValue(NONE)
    renderPage()
    expect(await screen.findByText('Nothing is recorded in this project yet.')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Clear filters' })).toBeNull()
    cleanup()
    blind.value = BLIND
    renderPage('?who=4')                        // hidden, so *Who* narrows nothing and is not blamed
    expect(await screen.findByText('Nothing you did is recorded in this project yet.')).toBeInTheDocument()
  })

  it('a filter that matches nothing can be cleared, and the keyboard lands on the page', async () => {
    api.page.mockImplementation((_pid, { kind }) => Promise.resolve(kind ? NONE : { lines: [line(10)], ...LAST }))
    renderPage('?what=canvas&other=kept')
    expect(await screen.findByText('Nothing recorded matches these filters.')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Clear filters' }))
    expect(await screen.findByText('Code 10')).toBeInTheDocument()
    expect(address()).toBe('?other=kept')
    expect(document.getElementById('main-content')).toHaveFocus()
  })

  it('a day is asked for as it is typed into the address', async () => {
    renderPage()
    await screen.findByText('Code 10')
    fireEvent.change(screen.getByLabelText('From:'), { target: { value: '2026-12-01' } })
    await waitFor(() => expect(lastAsked()).toMatchObject({ date_from: '2026-12-01' }))
    expect(address()).toBe('?from=2026-12-01')
  })

  describe('a date box keeps its own text (#2229)', () => {
    const from = () => screen.getByLabelText('From:') as HTMLInputElement
    const type = (...values: string[]) => values.forEach(value => fireEvent.change(from(), { target: { value } }))
    beforeEach(() => { api.page.mockResolvedValue({ lines: [line(10)], ...LAST }) })

    it('typed by keyboard: nothing is asked for until the year is one, and the box is never made again', async () => {
      renderPage()
      await screen.findByText('Code 10')
      const box = from()
      box.focus()
      type('0002-12-25', '0020-12-25', '0202-12-25')
      await waitFor(() => expect(from()).toHaveValue('0202-12-25'))
      expect(address()).toBe('')
      type('2026-12-25')
      await waitFor(() => expect(address()).toBe('?from=2026-12-25'))
      expect(from()).toBe(box)
      expect(box).toHaveFocus()
      expect(api.page.mock.calls.map(([, asked]) => asked.date_from).filter(Boolean)).toEqual(['2026-12-25'])
    })

    it.each([
      ['Enter', () => fireEvent.keyDown(from(), { key: 'Enter' })],
      ['leaving the box', () => fireEvent.blur(from())],
    ])('%s asks for what the box holds, an early year included', async (_how, act) => {
      renderPage()
      await screen.findByText('Code 10')
      type('0026-12-25')
      expect(address()).toBe('')
      act()
      await waitFor(() => expect(address()).toBe('?from=0026-12-25'))
      expect(from()).toHaveValue('0026-12-25')
    })

    it('a date half typed over another waits, and one taken out does not', async () => {
      renderPage('?from=2026-12-01')
      await screen.findByText('Code 10')
      const part = (badInput: boolean) => Object.defineProperty(from(), 'validity', { configurable: true, value: { badInput } })
      part(true)
      type('')
      expect(address()).toBe('?from=2026-12-01')
      type('2026-12-05')
      await waitFor(() => expect(address()).toBe('?from=2026-12-05'))
      part(false)
      type('')
      await waitFor(() => expect(address()).toBe(''))
    })

    it('two dates quickly: the first one arriving in the address does not take the second away', async () => {
      renderPage()
      await screen.findByText('Code 10')
      type('2026-12-01', '2027-12-01')
      expect(from()).toHaveValue('2027-12-01')
      await waitFor(() => expect(address()).toBe('?from=2027-12-01'))
      expect(from()).toHaveValue('2027-12-01')
    })

    it('*Clear filters* empties it, and a date typed after that is asked for again', async () => {
      api.page.mockImplementation((_pid, { date_from }) => Promise.resolve(date_from ? NONE : { lines: [line(10)], ...LAST }))
      renderPage('?from=2026-12-01')
      expect(await screen.findByText('Nothing recorded matches these filters.')).toBeInTheDocument()
      expect(from()).toHaveValue('2026-12-01')
      fireEvent.click(screen.getByRole('button', { name: 'Clear filters' }))
      await waitFor(() => expect(from()).toHaveValue(''))
      type('2026-12-01')
      await waitFor(() => expect(address()).toBe('?from=2026-12-01'))
    })
  })
})
