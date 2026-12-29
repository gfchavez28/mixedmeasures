/**
 * #1770 (the 2026-11-20 audit's F-7) — every window was titled "Mixed Measures"
 * (`index.html`'s `<title>`, and nothing set `document.title`), so a browser tab,
 * the Windows taskbar and the window switcher named no page and no project.
 *
 * The title is `Page · Project — Mixed Measures`. The page's name comes from ONE
 * table, matched against the route's own pattern, so a new route is named here or
 * `page-title.test.ts` (which reads every route in `App.tsx`) fails. The words are
 * the ones the app already shows for each page (the rail, the Analysis menu, each
 * page's heading).
 *
 * Electron's window takes `document.title` itself (`electron/main.js` does not
 * handle `page-title-updated`).
 */
import { matchPath } from 'react-router'

export const APP_TITLE = 'Mixed Measures'

/**
 * Under `/projects/:projectId/`. 🔴 **Order is load-bearing: a static path comes before a
 * `:param` sibling it would also match** — `matchPath` ranks nothing, so with
 * `datasets/:datasetId` first, `datasets/import` would read as dataset "import". Held by
 * `page-title.test.ts` (every route resolves to its OWN title); a sort here was deleted
 * when its mutant survived (#941: the order already did its job).
 */
export const PROJECT_PAGE_TITLES: readonly { path: string; title: string }[] = [
  { path: 'overview', title: 'Overview' },
  { path: 'merge', title: 'Merge coding' },
  { path: 'conversations', title: 'Conversations' },
  { path: 'conversations/import', title: 'Import conversations' },
  { path: 'conversations/:conversationId', title: 'Conversation' },
  { path: 'datasets', title: 'Datasets' },
  { path: 'datasets/import', title: 'Import a dataset' },
  { path: 'datasets/variable-groups', title: 'Variable Groups' },
  { path: 'datasets/text-coding', title: 'Text Coding' },
  { path: 'datasets/:datasetId', title: 'Data' },
  { path: 'datasets/:datasetId/variables', title: 'Variables' },
  { path: 'datasets/:datasetId/append', title: 'Append records' },
  { path: 'documents', title: 'Documents' },
  { path: 'documents/import', title: 'Import documents' },
  { path: 'documents/:documentId', title: 'Document' },
  { path: 'observations', title: 'Observations' },
  { path: 'observations/import', title: 'Import an observation' },
  { path: 'observations/:observationId', title: 'Observation' },
  { path: 'analysis', title: 'Analysis' },
  { path: 'analysis/qualitative', title: 'Qualitative' },
  { path: 'analysis/quantitative', title: 'Quantitative' },
  { path: 'analysis/canvas', title: 'Canvas' },
  { path: 'analysis/canvas/compare', title: 'Canvas comparison' },
  { path: 'analysis/codebook', title: 'Codebook' },
  { path: 'analysis/ratings', title: 'Ratings' },
  { path: 'coding-import', title: 'Import codings' },
  { path: 'participants', title: 'Participants' },
  { path: 'memos-notes', title: 'Memos & Notes' },
  { path: 'audit-trail', title: 'Audit Trail' },
]

/**
 * The page's name for a pathname under a project, or `null` (a redirect's path, or
 * not a project page). The FIRST entry that matches wins — the table's order above.
 */
export function projectPageTitle(pathname: string): string | null {
  for (const { path, title } of PROJECT_PAGE_TITLES) {
    if (matchPath({ path: `/projects/:projectId/${path}`, end: true }, pathname)) return title
  }
  return null
}

/** `Page · Project — Mixed Measures`, leaving out whichever part is not known yet. */
export function documentTitle(...parts: (string | null | undefined)[]): string {
  const named = parts.map(p => p?.trim()).filter((p): p is string => !!p)
  return named.length ? `${named.join(' · ')} — ${APP_TITLE}` : APP_TITLE
}
