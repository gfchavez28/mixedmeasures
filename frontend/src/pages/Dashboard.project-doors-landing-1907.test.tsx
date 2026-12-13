/**
 * #1907 — the project list's doors that bring a project in land focus in ONE place:
 * the next page's main content, as *Open the example project* has since #1828 (a).
 * The audit found *Create Project* leaving focus on the next page's skip link; the
 * import preview's *Import as an independent project* and *Merge coding in…* have
 * the same shape (a button inside a dialog that closes it and navigates).
 *
 * jsdom orders focus events differently from Chrome (`dialog-focus.md` §3), so this
 * pins that each door lands; the order that produced the skip link is pinned in
 * `lib/navigating-dialog-close-1907.test.ts` and was driven in Chrome.
 *
 * ⚠️ `fireEvent`, never `user-event` — it is not a dependency of this repo.
 */
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest'
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter, Routes, Route, useParams } from 'react-router'

const api = vi.hoisted(() => ({ list: vi.fn(), create: vi.fn(), validate: vi.fn(), importProject: vi.fn() }))
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }))
vi.mock('@/lib/api', async () => ({
  ...(await vi.importActual<typeof import('@/lib/api')>('@/lib/api')),
  projectsApi: { list: api.list, delete: vi.fn(), update: vi.fn(), create: api.create, get: vi.fn() },
  projectPortabilityApi: { validateImport: api.validate, importProject: api.importProject, duplicateProject: vi.fn() },
}))
vi.mock('sonner', () => ({ toast }))
vi.mock('@/lib/auth-context', () => ({ useAuth: () => ({ user: { id: 5, username: 'Researcher' } }) }))
vi.mock('@/lib/theme-context', () => ({ useTheme: () => ({ isDark: false, toggleTheme: () => {} }) }))
vi.mock('@/hooks/useCoders', () => ({
  useCoders: () => ({ selectableCoders: [] }), resetCoderRoster: () => Promise.resolve(),
}))
vi.mock('@/hooks/useCoderSwitch', () => ({ useCoderSwitch: () => ({ requestSwitch: () => {}, dialog: null, switching: false }) }))
vi.mock('@/hooks/useCreateCoder', () => ({ useCreateCoder: () => ({ mutate: () => {} }) }))

import Dashboard from './Dashboard'

/** The next page as `ProjectLayout` draws it: a skip link before the main content. */
function NextPage({ label }: { label: string }) {
  const { id } = useParams()
  return (
    <div>
      <a href="#main-content">Skip to main content</a>
      <main id="main-content" tabIndex={-1}>{`${label} of project ${id}`}</main>
    </div>
  )
}

function renderList() {
  api.list.mockResolvedValue({ projects: [] })
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter>
        <Routes>
          <Route path="/" element={<Dashboard />} />
          <Route path="/projects/:id/overview" element={<NextPage label="Overview" />} />
          <Route path="/projects/:id/merge" element={<NextPage label="Merge" />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

async function openImportPreview() {
  api.validate.mockResolvedValue({
    manifest: { project_name: 'Ferncrest', app_version: '1.8.1', project_summary: null },
    existing_project: { id: 9, name: 'Ferncrest' },
    warnings: [],
  })
  renderList()
  await screen.findByRole('button', { name: 'Import Project' })
  const input = document.querySelector('input[type="file"]') as HTMLInputElement
  fireEvent.change(input, { target: { files: [new File(['x'], 'ferncrest.mmproject')] } })
  await screen.findByRole('alertdialog')
}

beforeEach(() => {
  // `useKeepInViewWhen` scrolls the busy button; jsdom has no layout.
  Element.prototype.scrollIntoView = () => {}
})
afterEach(() => {
  cleanup()
  Object.values(api).forEach(f => f.mockReset())
  toast.success.mockReset(); toast.error.mockReset()
  Reflect.deleteProperty(Element.prototype, 'scrollIntoView')
})

describe('#1907 — every door that brings a project in lands on the next page’s main content', () => {
  it('Create Project', async () => {
    api.create.mockResolvedValue({ id: 8, name: 'Pilot' })
    renderList()
    const newProject = (await screen.findAllByRole('button', { name: 'New Project' }))[0]
    newProject.focus()
    fireEvent.click(newProject)
    fireEvent.change(await screen.findByLabelText('Project Name'), { target: { value: 'Pilot' } })
    const create = screen.getByRole('button', { name: 'Create Project' })
    create.focus()
    fireEvent.click(create)
    const main = await screen.findByText('Overview of project 8')
    await waitFor(() => expect(document.activeElement).toBe(main))
    expect(document.activeElement).not.toBe(screen.getByText('Skip to main content'))
  })

  it('Import as an independent project', async () => {
    api.importProject.mockResolvedValue({ project_id: 11, project_name: 'Ferncrest (2)', metrics_marked_stale: 0, tests_marked_stale: 0 })
    await openImportPreview()
    const importButton = screen.getByRole('button', { name: 'Import as an independent project' })
    importButton.focus()
    fireEvent.click(importButton)
    const main = await screen.findByText('Overview of project 11')
    await waitFor(() => expect(document.activeElement).toBe(main))
  })

  it('Merge coding in…', async () => {
    await openImportPreview()
    const merge = screen.getByRole('button', { name: 'Merge coding in…' })
    merge.focus()
    fireEvent.click(merge)
    const main = await screen.findByText('Merge of project 9')
    await waitFor(() => expect(document.activeElement).toBe(main))
  })
})
