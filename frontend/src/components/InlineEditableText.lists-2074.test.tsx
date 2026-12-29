/**
 * #2074 — in a list, a click on the NAME opens the thing, through the router.
 *
 * The name stopped its own click so that a double-click could rename. Inside a card's link the
 * browser then followed the plain `href` (the whole app loaded again); in a table row, which has
 * none, nothing happened. jsdom follows no `href`, so each case asserts that the ROUTER moved.
 */
import '@testing-library/jest-dom/vitest'
import { act, cleanup, createEvent, fireEvent, render, screen } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter, useLocation, useNavigationType } from 'react-router'
import type { ReactElement } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'

const { WHEN, update } = vi.hoisted(() => ({
  WHEN: '2026-12-01T00:00:00Z', update: vi.fn((..._args: unknown[]) => Promise.resolve({})),
}))
vi.mock('@/lib/api', async () => {
  const actual = await vi.importActual<typeof import('@/lib/api')>('@/lib/api')
  const dataset = { id: 3, name: 'The thing', source: null, color: null, row_count: 8, column_count: 6, open_ended_count: 0, created_at: WHEN }
  const conversation = { id: 3, name: 'The thing', conversation_date: null, created_at: WHEN, segment_count: 4, coded_segment_count: 1, speaker_count: 2, code_count: 1, has_media: false }
  const document = { id: 3, name: 'The thing', source_format: 'docx', segmentation_mode: 'paragraph', created_at: WHEN, segment_count: 4, coded_segment_count: 1 }
  const project = {
    id: 3, name: 'The thing', description: 'What it is about', status: 'active', updated_at: WHEN, last_activity_at: WHEN,
    conversation_count: 1, document_count: 0, dataset_count: 0, observation_count: 0, participant_count: 0, coder_count: 1,
  }
  return {
    ...actual,
    datasetsApi: { ...actual.datasetsApi, list: () => Promise.resolve({ datasets: [dataset], total: 1 }), update },
    conversationsApi: { ...actual.conversationsApi, list: () => Promise.resolve({ conversations: [conversation], total: 1 }), update },
    documentsApi: { ...actual.documentsApi, list: () => Promise.resolve([document]), update },
    projectsApi: { ...actual.projectsApi, list: () => Promise.resolve({ projects: [project] }), update },
    domainsApi: { ...actual.domainsApi, list: () => Promise.resolve({ domains: [] }) },
    textCodingApi: { ...actual.textCodingApi, columns: () => Promise.resolve({ columns: [] }) },
    authApi: { ...actual.authApi, listCoders: () => Promise.resolve([]) },
  }
})
vi.mock('@/lib/auth-context', () => ({ useAuth: () => ({ user: { id: 1, username: 'Ana' } }) }))
vi.mock('@/lib/theme-context', () => ({ useTheme: () => ({ isDark: false, toggleTheme: () => {} }), useChartColors: () => ({}) }))
vi.mock('@/layouts/ProjectLayout', () => ({
  useProjectLayout: () => ({ projectId: 1, project: { id: 1, name: 'P' }, openCodebook: vi.fn(), openMemos: vi.fn() }),
}))

import ConversationsListPage from '@/pages/ConversationsListPage'
import Dashboard from '@/pages/Dashboard'
import DatasetsListPage from '@/pages/DatasetsListPage'
import DocumentsListPage from '@/pages/DocumentsListPage'

function Where() {
  return <output data-testid="where">{`${useNavigationType()} ${useLocation().pathname}`}</output>
}
const where = () => screen.getByTestId('where').textContent

async function open(page: ReactElement) {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={['/the-list']}>{page}<Where /></MemoryRouter>
    </QueryClientProvider>,
  )
  return screen.findByText('The thing')
}
afterEach(() => { cleanup(); vi.clearAllMocks() })

describe.each([
  ['datasets', <DatasetsListPage />, '/projects/1/datasets/3'],
  ['conversations', <ConversationsListPage />, '/projects/1/conversations/3'],
  ['documents', <DocumentsListPage />, '/projects/1/documents/3'],
  ['projects', <Dashboard />, '/projects/3/overview'],
])('the %s list', (_list, page, to) => {
  it('opens it from its name, in the app', async () => {
    const name = await open(page)
    const click = createEvent.click(name)
    fireEvent(name, click)
    expect(where()).toBe(`PUSH ${to}`)
    expect(click.defaultPrevented).toBe(true)      // or the browser follows the href as well
  })

  it('has its name inside a link, so the keyboard reaches it', async () => {
    expect((await open(page)).closest('a')).toHaveAttribute('href', to)
  })

  it('renames from the right-click menu, and a click in the box does not open it', async () => {
    fireEvent.contextMenu(await open(page))
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Rename' }))
    const box = await screen.findByDisplayValue('The thing')
    const click = createEvent.click(box)
    fireEvent(box, click)
    expect(click.defaultPrevented).toBe(true)
    fireEvent.change(box, { target: { value: 'New name' } })
    await act(async () => { fireEvent.keyDown(box, { key: 'Enter' }) })
    expect(update).toHaveBeenCalledTimes(1)
    expect(JSON.stringify(update.mock.calls[0])).toContain('New name')
    expect(where()).toBe('POP /the-list')
  })
})
