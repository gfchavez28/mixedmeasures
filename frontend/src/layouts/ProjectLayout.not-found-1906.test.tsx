/**
 * #1906 — an address that names no project is a page of its own: the sentence, a
 * way back to the project list, and no rail (whose tabs, search and Export would
 * all point into a project that is not there). Before: a non-number left the
 * project query disabled and rendered the page under it; a 404 said "Failed to
 * load project / Project not found" inside the rail.
 *
 * The rail and the overlays are stubbed — each needs auth, theme and a roster
 * before it renders, and the question here is only WHETHER the layout draws them.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, cleanup } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter, Route, Routes } from 'react-router'
import { ApiError } from '@/lib/api/client'

const api = vi.hoisted(() => ({ getProject: vi.fn(), listScratchpad: vi.fn() }))

vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>()
  return {
    ...actual,
    projectsApi: { ...actual.projectsApi, get: (...a: unknown[]) => api.getProject(...a) },
    scratchpadApi: { ...actual.scratchpadApi, list: (...a: unknown[]) => api.listScratchpad(...a) },
  }
})
vi.mock('@/components/TopRail', () => ({ default: () => <nav aria-label="Project rail" /> }))
vi.mock('@/components/SearchPopover', () => ({ default: () => null }))
vi.mock('@/components/CodebookSlideOut', () => ({ default: () => null }))
vi.mock('@/components/MemosSlideOut', () => ({ default: () => null }))
vi.mock('@/components/ScratchpadPopover', () => ({ default: () => null }))
vi.mock('@/components/ExportDialog', () => ({ default: () => null }))
vi.mock('@/components/KeyboardHelpDialog', () => ({ default: () => null }))

import ProjectLayout from './ProjectLayout'

function renderAt(path: string) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path="/projects/:projectId" element={<ProjectLayout />}>
            <Route path="overview" element={<p>Overview page</p>} />
          </Route>
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

beforeEach(() => {
  api.getProject.mockReset()
  api.listScratchpad.mockReset().mockResolvedValue({ entries: [], total: 0 })
})
afterEach(cleanup)

describe('an address that names no project (#1906)', () => {
  it.each(['abc', '12abc', '1e1'])('%j: the sentence, the way back, no rail, no page under it, nothing read', async (segment) => {
    renderAt(`/projects/${segment}/overview`)
    expect(await screen.findByRole('alert')).toHaveTextContent('This address does not name a project.')
    expect(screen.getByRole('link', { name: 'Back to all projects' })).toHaveAttribute('href', '/')
    expect(screen.queryByRole('navigation', { name: 'Project rail' })).toBeNull()
    expect(screen.queryByText('Overview page')).toBeNull()
    expect(api.getProject).not.toHaveBeenCalled()
    expect(document.title).toBe('Project not found — Mixed Measures')
    // The skip link's target, and the dialog ladder's last rung, still exists.
    expect(document.getElementById('main-content')).toHaveAttribute('tabindex', '-1')
  })

  it('a 404 from the ownership gate: the project is not there, and no rail', async () => {
    api.getProject.mockRejectedValue(new ApiError(404, { detail: 'Project not found' }, {}))
    renderAt('/projects/99/overview')
    expect(await screen.findByText('This project could not be found. It may have been deleted.')).toBeInTheDocument()
    expect(screen.queryByRole('navigation', { name: 'Project rail' })).toBeNull()
    expect(screen.queryByText('Overview page')).toBeNull()
    expect(screen.queryByText('Failed to load project')).toBeNull()
  })

  it('another failure keeps the rail and its own message (the positive control)', async () => {
    api.getProject.mockRejectedValue(new ApiError(500, {}, {}))
    renderAt('/projects/5/overview')
    expect(await screen.findByText('Failed to load project')).toBeInTheDocument()
    expect(screen.getByRole('navigation', { name: 'Project rail' })).toBeInTheDocument()
    expect(screen.queryByText(/could not be found|does not name/)).toBeNull()
  })

  it('a project that is there renders the rail and its page (the positive control)', async () => {
    api.getProject.mockResolvedValue({ id: 5, name: 'Study', status: 'active' })
    renderAt('/projects/5/overview')
    expect(await screen.findByText('Overview page')).toBeInTheDocument()
    expect(screen.getByRole('navigation', { name: 'Project rail' })).toBeInTheDocument()
    expect(api.getProject).toHaveBeenCalledWith(5)
  })
})
