/**
 * #1771 — *Open the example project* on the empty project list.
 *
 * The example ships with the app (`public/examples/`), and comes in through the same import
 * a picked file takes, as an independent project. So the door is held to that import's
 * rules: the cached project pages are forgotten before the navigate (#1206; its source-order
 * pin is in `Dashboard.forget-cache.test.tsx`), the coder roster is reset (#964), a server
 * refusal is said in the server's words, and a file that could not be read is never sent —
 * including the packaged app's `index.html` answer for a missing file (`spa_fallback`).
 *
 * ⚠️ `fireEvent`, never `user-event` — it is not a dependency of this repo.
 */
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest'
import { render, screen, cleanup, fireEvent, waitFor, act } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter, Routes, Route, useParams } from 'react-router'
import { ApiError } from '@/lib/api'
import { EXAMPLE_PROJECT_PATH, EXAMPLE_PROJECT_FILENAME, EXAMPLE_UNAVAILABLE_TEXT, EXAMPLE_REVEALED_TEXT } from '@/lib/example-project'

const api = vi.hoisted(() => ({ list: vi.fn(), importProject: vi.fn(), reveal: vi.fn() }))
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }))
const roster = vi.hoisted(() => ({ reset: vi.fn(() => Promise.resolve()) }))
vi.mock('@/lib/api', async () => ({
  ...(await vi.importActual<typeof import('@/lib/api')>('@/lib/api')),
  projectsApi: { list: api.list, delete: vi.fn(), update: vi.fn(), create: vi.fn(), get: vi.fn() },
  projectPortabilityApi: { validateImport: vi.fn(), importProject: api.importProject, duplicateProject: vi.fn() },
  codeAnalysisApi: { revealBlindMode: api.reveal },
}))
vi.mock('sonner', () => ({ toast }))
/** The active coder: the reveal is keyed per (project, coder). */
const SELF_ID = 5
vi.mock('@/lib/auth-context', () => ({ useAuth: () => ({ user: { id: 5, username: 'Researcher' } }) }))
vi.mock('@/lib/theme-context', () => ({ useTheme: () => ({ isDark: false, toggleTheme: () => {} }) }))
vi.mock('@/hooks/useCoders', () => ({
  useCoders: () => ({ selectableCoders: [] }), resetCoderRoster: roster.reset,
}))
vi.mock('@/hooks/useCoderSwitch', () => ({ useCoderSwitch: () => ({ requestSwitch: () => {}, dialog: null, switching: false }) }))
vi.mock('@/hooks/useCreateCoder', () => ({ useCreateCoder: () => ({ mutate: () => {} }) }))

import Dashboard from './Dashboard'

const fetchMock = vi.fn()
// An in-memory storage, as `useBlindMode.test.tsx` installs (jsdom's Storage binding is uneven here).
let store: Record<string, string> = {}
beforeEach(() => {
  vi.stubGlobal('fetch', fetchMock)
  store = {}
  Object.defineProperty(window, 'localStorage', {
    configurable: true,
    value: {
      getItem: (k: string) => (k in store ? store[k] : null),
      setItem: (k: string, v: string) => { store[k] = String(v) },
      removeItem: (k: string) => { delete store[k] },
      clear: () => { store = {} },
    },
  })
  api.reveal.mockResolvedValue({ logged: true })
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  fetchMock.mockReset()
  api.list.mockReset(); api.importProject.mockReset(); api.reveal.mockReset()
  toast.success.mockReset(); toast.error.mockReset(); roster.reset.mockClear()
})

function OverviewStub() {
  return <p>{`Overview of project ${useParams().id}`}</p>
}

function renderEmptyList() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 60_000 } } })
  // A page of another project, cached: the door must forget it (#1206).
  qc.setQueryData(['segments', 31], [{ id: 501, text: 'a segment from a deleted project' }])
  api.list.mockResolvedValue({ projects: [] })
  render(
    <QueryClientProvider client={qc}>
      <MemoryRouter>
        <Routes>
          <Route path="/" element={<Dashboard />} />
          <Route path="/projects/:id/overview" element={<OverviewStub />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  )
  return qc
}

/** A fetch answer. Not a real `Response`: its `blob()` is Node's, which jsdom's `File` cannot read. */
function fileAnswer(type = 'application/octet-stream', status = 200) {
  return {
    ok: status >= 200 && status < 300, status,
    headers: new Headers({ 'content-type': type }),
    blob: async () => new Blob(['PK-the-zip'], { type }),
  }
}

const IMPORTED = { project_id: 7, project_name: 'Ferncrest example', metrics_marked_stale: 0, tests_marked_stale: 0 }

describe('#1771 — Open the example project', () => {
  it('replaces the website pointer on the empty list', async () => {
    renderEmptyList()
    expect(await screen.findByRole('button', { name: 'Open the example project' })).toBeInTheDocument()
    expect(screen.queryByText(/mixedmeasures\.com/)).not.toBeInTheDocument()
    expect(document.querySelector('a[href*="mixedmeasures.com"]')).toBeNull()
  })

  it('imports the shipped file as an independent project, forgets the cache, and opens it', async () => {
    fetchMock.mockResolvedValue(fileAnswer())
    api.importProject.mockResolvedValue(IMPORTED)
    const qc = renderEmptyList()
    fireEvent.click(await screen.findByRole('button', { name: 'Open the example project' }))

    expect(await screen.findByText('Overview of project 7')).toBeInTheDocument()
    // `no-cache`: after an update the browser must not reuse an older release's example.
    expect(fetchMock).toHaveBeenCalledWith(`/${EXAMPLE_PROJECT_PATH}`, { cache: 'no-cache' })
    expect(api.importProject).toHaveBeenCalledTimes(1)
    const [file, opts] = api.importProject.mock.calls[0]
    expect(file).toBeInstanceOf(File)
    expect((file as File).name).toBe(EXAMPLE_PROJECT_FILENAME)
    expect(await (file as File).text()).toBe('PK-the-zip')
    expect(opts).toEqual({ mode: 'new' })
    expect(qc.getQueryData(['segments', 31]), 'a cached page of another project').toBeUndefined()
    expect(roster.reset).toHaveBeenCalled()
    expect(toast.success).toHaveBeenCalledWith('Opened "Ferncrest example"', { description: EXAMPLE_REVEALED_TEXT })
  })

  it("reveals the example's coding for the person who opened it, on that project only, logged (2026-11-23b)", async () => {
    fetchMock.mockResolvedValue(fileAnswer())
    api.importProject.mockResolvedValue(IMPORTED)
    renderEmptyList()
    fireEvent.click(await screen.findByRole('button', { name: 'Open the example project' }))
    expect(await screen.findByText('Overview of project 7')).toBeInTheDocument()
    expect(localStorage.getItem(`mm-blind-revealed-7-${SELF_ID}`)).toBe('1')
    expect(Object.keys(store).filter(k => k.startsWith('mm-blind-revealed-'))).toEqual([`mm-blind-revealed-7-${SELF_ID}`])
    expect(api.reveal).toHaveBeenCalledTimes(1)
    expect(api.reveal).toHaveBeenCalledWith(7, { surface: 'example_project' })
  })

  it('a file that could not be read is never sent', async () => {
    fetchMock.mockResolvedValue(fileAnswer('application/octet-stream', 404))
    renderEmptyList()
    fireEvent.click(await screen.findByRole('button', { name: 'Open the example project' }))
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(EXAMPLE_UNAVAILABLE_TEXT, { duration: 10_000 }))
    expect(api.importProject).not.toHaveBeenCalled()
    expect(api.reveal).not.toHaveBeenCalled()
  })

  it("the packaged app's index.html answer for a missing file is a missing file, not an upload", async () => {
    fetchMock.mockResolvedValue(fileAnswer('text/html; charset=utf-8'))
    renderEmptyList()
    fireEvent.click(await screen.findByRole('button', { name: 'Open the example project' }))
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(EXAMPLE_UNAVAILABLE_TEXT, { duration: 10_000 }))
    expect(api.importProject).not.toHaveBeenCalled()
  })

  it("a refusal is said in the server's words, and the cache is forgotten (it may have finished)", async () => {
    fetchMock.mockResolvedValue(fileAnswer())
    api.importProject.mockRejectedValue(new ApiError(400, { detail: 'This file was made by a newer version of Mixed Measures.' }, {}))
    const qc = renderEmptyList()
    fireEvent.click(await screen.findByRole('button', { name: 'Open the example project' }))
    await waitFor(() => expect(toast.error).toHaveBeenCalled())
    expect(String(toast.error.mock.calls[0][0])).toContain('newer version')
    expect(qc.getQueryData(['segments', 31])).toBeUndefined()
    expect(screen.queryByText(/Overview of project/)).not.toBeInTheDocument()
    // An import the client gave up on may have finished, bringing its coders: the roster is reset.
    expect(roster.reset).toHaveBeenCalled()
    // No project came back to reveal: nothing is logged, nothing stored.
    expect(api.reveal).not.toHaveBeenCalled()
    expect(Object.keys(store).filter(k => k.startsWith('mm-blind-revealed-'))).toEqual([])
  })

  it('busy is announced and a second press while it runs does nothing', async () => {
    let finish!: (v: typeof IMPORTED) => void
    fetchMock.mockResolvedValue(fileAnswer())
    api.importProject.mockReturnValue(new Promise(r => { finish = r }))
    renderEmptyList()
    const button = await screen.findByRole('button', { name: 'Open the example project' })
    fireEvent.click(button)
    const busy = await screen.findByRole('button', { name: 'Opening the example…' })
    expect(busy).toHaveAttribute('aria-busy', 'true')
    expect(busy).toHaveAttribute('aria-disabled', 'true')
    expect(busy).not.toBeDisabled()
    fireEvent.click(busy)
    await waitFor(() => expect(api.importProject).toHaveBeenCalledTimes(1))
    await act(async () => { finish(IMPORTED) })
    expect(await screen.findByText('Overview of project 7')).toBeInTheDocument()
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })
})

/**
 * #1828 — driven 2026-11-26f on an empty install: (a) after *Open the example project* nothing
 * had focus on the Overview (the pressed button left with its page); (b) while it ran, *Import
 * Project* and *New Project* stayed live, and while a file was checked the example's button did.
 */
describe('#1828 — the example door lands focus, and the three doors share one busy state', () => {
  function OverviewWithMain() {
    return <main id="main-content" tabIndex={-1}>{`Overview of project ${useParams().id}`}</main>
  }

  it('(a) focus lands on the Overview’s main content once it mounts', async () => {
    fetchMock.mockResolvedValue(fileAnswer())
    api.importProject.mockResolvedValue(IMPORTED)
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    api.list.mockResolvedValue({ projects: [] })
    render(
      <QueryClientProvider client={qc}>
        <MemoryRouter>
          <Routes>
            <Route path="/" element={<Dashboard />} />
            <Route path="/projects/:id/overview" element={<OverviewWithMain />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    )
    const button = await screen.findByRole('button', { name: 'Open the example project' })
    button.focus()
    fireEvent.click(button)
    const main = await screen.findByText('Overview of project 7')
    await waitFor(() => expect(document.activeElement).toBe(main))
  })

  it('(b) while the example opens, Import Project and New Project refuse', async () => {
    fetchMock.mockResolvedValue(fileAnswer())
    let finish!: (v: typeof IMPORTED) => void
    api.importProject.mockReturnValue(new Promise(r => { finish = r }))
    renderEmptyList()
    fireEvent.click(await screen.findByRole('button', { name: 'Open the example project' }))
    await screen.findByRole('button', { name: 'Opening the example…' })
    const importButton = screen.getByRole('button', { name: 'Import Project' })
    expect(importButton).toHaveAttribute('aria-disabled', 'true')
    const clickPicker = vi.spyOn(HTMLInputElement.prototype, 'click')
    fireEvent.click(importButton)
    expect(clickPicker).not.toHaveBeenCalled()
    clickPicker.mockRestore()
    for (const newProject of screen.getAllByRole('button', { name: 'New Project' })) {
      expect(newProject).toHaveAttribute('aria-disabled', 'true')
      fireEvent.click(newProject)
    }
    expect(screen.queryByRole('dialog', { name: 'Create New Project' })).toBeNull()
    await act(async () => { finish(IMPORTED) })
  })

  it('(b) while a picked file is checked, the example’s button refuses — no second import', async () => {
    const { projectPortabilityApi } = await import('@/lib/api')
    vi.mocked(projectPortabilityApi.validateImport).mockReturnValue(new Promise(() => {}))
    renderEmptyList()
    const example = await screen.findByRole('button', { name: 'Open the example project' })
    const input = document.querySelector('input[type="file"]') as HTMLInputElement
    fireEvent.change(input, { target: { files: [new File(['PK'], 'study.mmproject')] } })
    await screen.findByRole('button', { name: 'Validating...' })
    expect(example).toHaveAttribute('aria-disabled', 'true')
    fireEvent.click(example)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('positive control: with nothing running, New Project opens its dialog', async () => {
    renderEmptyList()
    const [newProject] = await screen.findAllByRole('button', { name: 'New Project' })
    expect(newProject).not.toHaveAttribute('aria-disabled')
    fireEvent.click(newProject)
    expect(await screen.findByRole('dialog', { name: 'Create New Project' })).toBeInTheDocument()
  })
})
