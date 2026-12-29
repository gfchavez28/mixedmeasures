/**
 * #1868 (a) — the *Help* panel opens the example the app holds, instead of sending people to the
 * website for it. The door's own steps are `hooks/useOpenExampleProject.ts`, which the empty
 * project list shares (`Dashboard.example-project.test.tsx` holds them); this holds the panel's.
 */
import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter, Route, Routes, useParams } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '@/lib/api'

const api = vi.hoisted(() => ({ importProject: vi.fn(), reveal: vi.fn(() => Promise.resolve({ logged: true })) }))
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }))
vi.mock('@/lib/api', async () => ({
  ...(await vi.importActual<typeof import('@/lib/api')>('@/lib/api')),
  projectPortabilityApi: { importProject: api.importProject },
  codeAnalysisApi: { revealBlindMode: api.reveal },
}))
vi.mock('sonner', () => ({ toast }))
vi.mock('@/lib/auth-context', () => ({ useAuth: () => ({ user: { id: 5, username: 'Researcher' } }) }))

import { HelpMenu } from './TopRail'

const IMPORTED = { project_id: 7, project_name: 'Ferncrest example', metrics_marked_stale: 0, tests_marked_stale: 0 }

/** The panel stays mounted while the project changes, as it does in `ProjectLayout`. */
function Layout() {
  return <><HelpMenu /><main id="main-content" tabIndex={-1}>{`Project ${useParams().projectId}`}</main></>
}

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn(async () => ({
    ok: true, status: 200, headers: new Headers({ 'content-type': 'application/octet-stream' }),
    blob: async () => new Blob(['PK-the-zip']),
  })))
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter initialEntries={['/projects/1/conversations']}>
        <Routes><Route path="/projects/:projectId/*" element={<Layout />} /></Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  )
  fireEvent.click(screen.getByRole('button', { name: 'Help and getting started' }))
})
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.clearAllMocks() })

const door = () => screen.getByRole('button', { name: /example/i })

describe('#1868 (a) — the example from the Help panel', () => {
  it('sends nobody to the website', () => {
    expect(door()).toHaveAccessibleName('Open the example project')
    expect(document.querySelector('a[href^="http"]')).toBeNull()
    expect(screen.queryByText(/mixedmeasures\.com/)).toBeNull()
  })

  it('opens it once however often it is pressed, says it is working, then closes the panel', async () => {
    let answer!: (r: typeof IMPORTED) => void
    api.importProject.mockReturnValue(new Promise(r => { answer = r }))
    fireEvent.click(door())
    fireEvent.click(door())
    expect(door()).toHaveAccessibleName('Opening the example…')
    expect(door()).toHaveAttribute('aria-busy', 'true')
    expect(door()).toBeEnabled()                       // native `disabled` would drop focus (#965)
    await waitFor(() => expect(api.importProject).toHaveBeenCalledTimes(1))
    answer(IMPORTED)
    expect(await screen.findByText('Project 7')).toBeInTheDocument()
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Getting started' })).toBeNull())
    expect(api.reveal).toHaveBeenCalledExactlyOnceWith(7, { surface: 'example_project' })
  })

  it('a refusal keeps the panel and the project that is open', async () => {
    api.importProject.mockRejectedValue(new ApiError(400, { detail: 'Made by a newer version.' }, {}))
    fireEvent.click(door())
    await waitFor(() => expect(toast.error).toHaveBeenCalled())
    expect(await screen.findByRole('button', { name: 'Open the example project' })).toBeInTheDocument()
    expect(screen.getByText('Project 1')).toBeInTheDocument()
  })
})
