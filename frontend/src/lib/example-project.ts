/**
 * #1771 — the worked example ships INSIDE the app: `frontend/public/examples/`, served
 * beside the page (Vite in development, the backend's static fallback when packaged), so a
 * new user opens it from the empty project list without leaving the app.
 *
 * It is built by `docs/examples/build_ferncrest_mmproject.py` (git-ignored), which drives
 * this checkout's own API and exports the project — so the file is the app's own format.
 * `backend/tests/test_example_project_1771.py` imports the shipped file on every run.
 */

export const EXAMPLE_PROJECT_PATH = 'examples/ferncrest-example.mmproject'
export const EXAMPLE_PROJECT_FILENAME = 'ferncrest-example.mmproject'

/**
 * Said when it opens (decided 2026-11-23b): the door reveals the example's coding, because
 * blind mode would otherwise withhold all of it — it is two fictional coders'.
 */
export const EXAMPLE_REVEALED_TEXT = 'Its coding is by two fictional coders, so it is shown to you.'

/** Said when the file itself could not be read: nothing was sent, so nothing changed. */
export const EXAMPLE_UNAVAILABLE_TEXT = 'The example project could not be opened. Your projects were not changed.'

/**
 * The example as a `File`, for the same import a picked file takes. ⚠️ A missing static file
 * does not 404 in the packaged app: the backend's SPA fallback answers `index.html` with a
 * 200 (`main.py::spa_fallback`), so an HTML answer is refused here as a missing file — never
 * uploaded, where the server would refuse it in an import's words.
 */
export async function fetchExampleProject(fetchImpl: typeof fetch = fetch): Promise<File> {
  // `no-cache`: the packaged backend sends `Last-Modified` and no `Cache-Control`, so after an
  // update the browser could otherwise reuse an older release's example (#1771's review).
  const res = await fetchImpl(`${import.meta.env.BASE_URL}${EXAMPLE_PROJECT_PATH}`, { cache: 'no-cache' })
  const type = res.headers.get('content-type') ?? ''
  if (!res.ok || type.includes('text/html')) {
    throw new Error(`The example project was not found (HTTP ${res.status}, ${type || 'no type'})`)
  }
  const blob = await res.blob()
  return new File([blob], EXAMPLE_PROJECT_FILENAME, { type: 'application/octet-stream' })
}
