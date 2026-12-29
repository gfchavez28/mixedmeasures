/**
 * Variable Groups as a page (#2129, #2130, #2147, #2158): what a press leads to, and where the keyboard is
 * after it. The requests have their own tests (`useCrosswalkMutations.test.tsx`), and so do the drops.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import '@testing-library/jest-dom/vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter, Route, Routes } from 'react-router'

const api = vi.hoisted(() => ({
  columns: vi.fn(), domains: vi.fn(), suggest: vi.fn(), create: vi.fn(), bulkCreate: vi.fn(), addMembers: vi.fn(),
}))
vi.mock('@/lib/api', async () => {
  const actual = await vi.importActual<typeof import('@/lib/api')>('@/lib/api')
  return {
    ...actual,
    datasetsApi: { ...actual.datasetsApi, allColumns: api.columns },
    domainsApi: {
      ...actual.domainsApi, list: api.domains, suggest: api.suggest, create: api.create,
      bulkCreate: api.bulkCreate, addMembers: api.addMembers,
      createScoreMetric: vi.fn().mockResolvedValue({ metric_id: 1 }),
    },
    equivalenceApi: { ...actual.equivalenceApi, list: vi.fn().mockResolvedValue({ groups: [], total: 0 }) },
    recodeApi: { ...actual.recodeApi, listReverseScoredColumns: vi.fn().mockResolvedValue({ column_ids: [] }) },
    metricsApi: { ...actual.metricsApi, list: vi.fn().mockResolvedValue({ metrics: [], total: 0 }) },
  }
})
vi.mock('@/layouts/ProjectLayout', () => ({ useProjectLayout: () => ({ projectId: 1, project: { id: 1, name: 'P' } }) }))
vi.mock('@/hooks/useAnalysisScope', () => ({
  useAnalysisScope: () => ({ coderIds: null, coderScope: undefined, scopeKey: 'every-coder', scopeReady: true }),
}))
const toast = vi.hoisted(() => Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn(), info: vi.fn(), dismiss: vi.fn() }))
vi.mock('sonner', () => ({ toast }))
// jsdom cannot drag: the page's own answer to a drop on *New variable group* is called instead.
const dnd = vi.hoisted(() => ({ onNewBracketDrop: undefined as undefined | ((ids: number[]) => void) }))
vi.mock('@/components/crosswalk/useCrosswalkDnD', async () => {
  const actual = await vi.importActual<typeof import('@/components/crosswalk/useCrosswalkDnD')>('@/components/crosswalk/useCrosswalkDnD')
  return {
    ...actual,
    useCrosswalkDnD: (options: Parameters<typeof actual.useCrosswalkDnD>[0]) => {
      dnd.onNewBracketDrop = options.onNewBracketDrop
      return actual.useCrosswalkDnD(options)
    },
  }
})

import CrosswalkView from './CrosswalkView'

const column = (id: number, dataset_id: number, text: string, link: number | null = null) => ({
  id, dataset_id, dataset_name: `Dataset ${dataset_id}`, dataset_color: null, column_code: `C${id}`, column_name: null,
  column_text: text, column_type: 'ordinal', scale_points: 5, scale_labels: null, recode_def_count: 0,
  equivalence_group_id: link, equivalence_group_label: null,
})
const group = (id: number, name: string, ids: number[] = []) => ({
  id, project_id: 1, name, description: null, color: null, sequence_order: id, origin: 'human', member_count: ids.length,
  members: ids.map((m) => ({ id: m * 10, member_type: 'column', member_id: m, label: `C${m}` })),
  created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z',
})
const suggestion = (name: string, ids: number[]) => ({
  name, members: ids.map((id) => ({ member_type: 'column', member_id: id, label: `C${id}`, dataset_id: id < 10 ? 1 : 2, dataset_name: 'D', column_type: 'ordinal', reason: null })),
  members_paired: [ids], unpaired: false, pairing_reason: 'text_match:1.00',
})

let groups: ReturnType<typeof group>[]
beforeEach(() => {
  groups = []
  localStorage.clear()
  sessionStorage.clear()
  const columns = [column(1, 1, 'Job'), column(2, 1, 'Pay'), column(11, 2, 'Job'), column(12, 2, 'Lost', 77)]
  api.columns.mockResolvedValue({ columns, total: columns.length })
  api.domains.mockImplementation(async () => ({ domains: groups, total: groups.length }))
  api.suggest.mockResolvedValue({ suggestions: [suggestion('Job', [1, 11])] })
  api.create.mockImplementation(async (_pid, data) => {
    const made = group(50 + groups.length, data.name, (data.members ?? []).map((m: { member_id: number }) => m.member_id))
    groups = [...groups, made]
    return made
  })
  api.bulkCreate.mockImplementation(async () => {
    const made = group(60, 'Job', [1, 11])
    groups = [...groups, made]
    return { created: 1, domains: [made] }
  })
})
afterEach(() => { cleanup(); vi.clearAllMocks() })

async function page() {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={['/projects/1/datasets/variable-groups']}>
        <Routes><Route path="/projects/:projectId/datasets/variable-groups" element={<CrosswalkView />} /></Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  )
  await screen.findByTestId('unassigned-panel')
}
const press = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }))
const suggest = () => fireEvent.click(screen.getByTestId('suggest-groups-button'))
const cards = () => within(screen.getByTestId('unassigned-panel')).getAllByRole('checkbox').map((c) => c.getAttribute('aria-label'))

describe('Unassigned', () => {
  it('🔴 #2129 — lists a linked variable whose group is gone', async () => {
    await page()
    expect(cards()).toEqual(['Select C1 Job', 'Select C2 Pay', 'Select C11 Job', 'Select C12 Lost'])
  })
})

describe('Suggest Groups', () => {
  it('🔴 #2130 — shows what it found in a project with no groups, and the keyboard follows', async () => {
    await page()
    const button = within(screen.getByTestId('crosswalk-empty-state')).getByRole('button', { name: 'Suggest Groups' })
    button.focus()
    fireEvent.click(button)
    const list = await screen.findByTestId('suggestion-ghost-list')
    expect(within(list).getByRole('button', { name: /^Accept suggestion Job/ })).toBeInTheDocument()
    // The button pressed was the empty page's own, which the list replaced.
    expect(button).not.toBeInTheDocument()
    await waitFor(() => expect(list).toHaveFocus())
  })

  it('a linked variable of a deleted group can be in a suggestion', async () => {
    api.suggest.mockResolvedValue({ suggestions: [suggestion('Lost ones', [2, 12])] })
    await page()
    suggest()
    expect(await screen.findByRole('button', { name: /^Accept suggestion Lost ones/ })).toBeInTheDocument()
  })

  it('accepting moves the keyboard to the group once it is drawn', async () => {
    await page()
    suggest()
    const accept = await screen.findByRole('button', { name: /^Accept suggestion Job/ })
    accept.focus()
    fireEvent.click(accept)
    await waitFor(() => expect(screen.getByTestId('crosswalk-bracket-60')).toHaveFocus())
    expect(screen.queryByTestId('suggestion-ghost-list')).toBeNull()
  })

  describe('#2192 — one that has to be paired by hand', () => {
    const byHand = () => ({ ...suggestion('Lost ones', [2, 12]), members_paired: [], unpaired: true, pairing_reason: null })
    const banner = () => screen.findByTestId('suggestion-banner')

    it('is not offered to accept, and says what to do instead', async () => {
      api.suggest.mockResolvedValue({ suggestions: [byHand()] })
      await page()
      suggest()
      const row = await screen.findByTestId('suggestion-ghost-0')
      expect(within(row).getAllByRole('button').map((b) => b.getAttribute('aria-label'))).toEqual(['Dismiss suggestion Lost ones'])
      expect(row).toHaveTextContent('These could not be matched one to one. Group them yourself from Unassigned.')
      expect(await banner()).toHaveTextContent('1 suggestion found. It has to be paired by hand.')
      expect(within(await banner()).queryByRole('button', { name: /^Accept/ })).toBeNull()
    })

    it('is left out of accepting the others, which it made fail, and stays on the list', async () => {
      api.suggest.mockResolvedValue({ suggestions: [byHand(), suggestion('Job', [1, 11])] })
      await page()
      suggest()
      expect(await banner()).toHaveTextContent('2 suggestions found. 1 has to be paired by hand.')
      fireEvent.click(within(await banner()).getByRole('button', { name: 'Accept the other one' }))
      await waitFor(() => expect(api.bulkCreate).toHaveBeenCalledTimes(1))
      const sent = JSON.stringify(api.bulkCreate.mock.calls[0])
      expect(sent).toContain('"name":"Job"')
      expect(sent).not.toContain('Lost ones')
      await waitFor(() => expect(screen.getByTestId('crosswalk-bracket-60')).toBeInTheDocument())
      expect(await banner()).toHaveTextContent('1 suggestion found.')
    })

    it('CONTROL: with none of them, Accept all takes every one', async () => {
      api.suggest.mockResolvedValue({ suggestions: [suggestion('Job', [1, 11]), suggestion('Lost ones', [2, 12])] })
      await page()
      suggest()
      expect(await banner()).toHaveTextContent('Review each one below or accept all at once.')
      fireEvent.click(within(await banner()).getByRole('button', { name: 'Accept all suggestions' }))
      await waitFor(() => expect(api.bulkCreate).toHaveBeenCalledTimes(1))
      expect(JSON.stringify(api.bulkCreate.mock.calls[0])).toMatch(/"name":"Job".*"name":"Lost ones"/)
    })
  })

  it('dismissing the last one goes back to the button that asks', async () => {
    await page()
    suggest()
    const dismiss = await screen.findByRole('button', { name: /^Dismiss suggestion Job/ })
    dismiss.focus()
    fireEvent.click(dismiss)
    expect(await screen.findByTestId('suggest-empty-fallback')).toBeInTheDocument()
    await waitFor(() => expect(screen.getByTestId('suggest-groups-button')).toHaveFocus())
  })

  it('says so when there is nothing to suggest beside the groups there are', async () => {
    groups = [group(50, 'Fair')]
    api.suggest.mockResolvedValue({ suggestions: [] })
    await page()
    suggest()
    await waitFor(() => expect(toast.info).toHaveBeenCalledWith('No groups to suggest', expect.anything()))
  })

  it('a failed request says it failed, not that there is nothing', async () => {
    api.suggest.mockRejectedValue(new Error('down'))
    await page()
    suggest()
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Could not look for groups. Please try again.'))
    expect(screen.queryByTestId('suggest-empty-fallback')).toBeNull()
  })
})

describe('adding variables', () => {
  it('🔴 #2147 — Add… with no groups leads to a new group that holds the ticked variables', async () => {
    await page()
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select C2 Pay' }))
    press('Add…')
    press('New variable group…')
    const dialog = await screen.findByRole('dialog', { name: 'New variable group' })
    fireEvent.change(within(dialog).getByLabelText('Name'), { target: { value: 'Fair' } })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Create' }))
    await waitFor(() => expect(screen.getByTestId('crosswalk-bracket-50')).toHaveFocus())
    expect(api.create.mock.calls[0][1].members).toEqual([{ member_type: 'column', member_id: 2 }])
    expect(cards()).toEqual(['Select C1 Job', 'Select C11 Job', 'Select C12 Lost'])
  })

  it.each([['open', 'true'], ['closed', 'false']])(
    '#2147 — Add variable row, the panel %s, moves the keyboard to its first variable', async (_state, stored) => {
      groups = [group(50, 'Fair')]
      localStorage.setItem('mm-crosswalk-panel-1', stored)
      render(
        <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
          <MemoryRouter initialEntries={['/projects/1/datasets/variable-groups']}>
            <Routes><Route path="/projects/:projectId/datasets/variable-groups" element={<CrosswalkView />} /></Routes>
          </MemoryRouter>
        </QueryClientProvider>,
      )
      fireEvent.click(await screen.findByRole('button', { name: 'Add a new variable row to Fair' }))
      await waitFor(() => expect(screen.getByRole('checkbox', { name: 'Select C1 Job' })).toHaveFocus())
    })

  it('#2158 — a group made by a drop does not offer its variable to the next new group', async () => {
    groups = [group(50, 'Fair')]
    await page()
    act(() => dnd.onNewBracketDrop!([2]))
    const dialog = await screen.findByRole('dialog', { name: 'New variable group' })
    expect(within(dialog).getByText('Include 1 selected column')).toBeInTheDocument()
    fireEvent.change(within(dialog).getByLabelText('Name'), { target: { value: 'Dropped' } })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Create' }))
    await screen.findByTestId('crosswalk-bracket-51')
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    fireEvent.click(screen.getAllByRole('button', { name: 'New variable group' })[0])
    expect(within(await screen.findByRole('dialog')).queryByText(/^Include/)).toBeNull()
  })

  it('Add… sends the variables in the order they were ticked, and clears the ticks', async () => {
    groups = [group(50, 'Fair')]
    api.addMembers.mockResolvedValue(group(50, 'Fair', [2, 1]))
    await page()
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select C2 Pay' }))
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select C1 Job' }))
    press('Add…')
    fireEvent.click(screen.getByRole('radio', { name: /Fair/ }))
    press('Add 2')
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(api.addMembers.mock.calls).toEqual([[1, 50, [2, 1].map((id) => ({ member_type: 'column', member_id: id }))]])
    expect(screen.queryByRole('button', { name: 'Add…' })).toBeNull()
  })
})
