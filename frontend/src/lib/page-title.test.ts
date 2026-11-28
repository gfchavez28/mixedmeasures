/**
 * #1770 (the 2026-11-20 audit's F-7) — every window was titled "Mixed Measures".
 * The page's name comes from `PROJECT_PAGE_TITLES`; this file reads every route in
 * `App.tsx` so a new project page is named there or fails here.
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { stripComments } from '@/lib/strip-comments'
import { SRC_DIR } from '@/test-support/source-tree'
import { APP_TITLE, documentTitle, PROJECT_PAGE_TITLES, projectPageTitle } from './page-title'

const APP = stripComments(readFileSync(join(SRC_DIR, 'App.tsx'), 'utf8'), 'App.tsx')

/** Every relative `<Route path=… element={<X …` in App.tsx — the project layout's children. */
function projectRoutes(): { path: string; element: string }[] {
  const out: { path: string; element: string }[] = []
  for (const m of APP.matchAll(/<Route\s+path="([^"/][^"]*)"\s+element=\{\s*<(\w+)/g)) {
    out.push({ path: m[1], element: m[2] })
  }
  return out
}
/** A redirect renders no page, so its path keeps no title of its own. */
const REDIRECTS = new Set(['Navigate', 'LegacyRedirect', 'LegacyRecodeRedirect'])
const sample = (path: string) => `/projects/3/${path.replace(/:\w+/g, '7')}`

describe('#1770 — every project page names itself', () => {
  it('population: the scan finds the routes (self-check)', () => {
    const routes = projectRoutes()
    expect(routes.length).toBeGreaterThanOrEqual(28)
    expect(routes.map(r => r.path)).toContain('datasets/:datasetId/variables')
    expect(routes.some(r => REDIRECTS.has(r.element))).toBe(true)
  })

  it('🔴 every page route has a title, and it is the table\'s own', () => {
    for (const { path, element } of projectRoutes()) {
      if (REDIRECTS.has(element)) continue
      const entry = PROJECT_PAGE_TITLES.find(e => e.path === path)
      expect(entry, `${path} (${element}) has no entry in PROJECT_PAGE_TITLES`).toBeDefined()
      expect(projectPageTitle(sample(path))).toBe(entry!.title)
    }
  })

  it('no stale entry: every title names a route that renders a page', () => {
    const pages = new Set(projectRoutes().filter(r => !REDIRECTS.has(r.element)).map(r => r.path))
    for (const { path } of PROJECT_PAGE_TITLES) expect(pages, path).toContain(path)
  })

  it('🔴 a static segment wins over a `:param` one', () => {
    expect(projectPageTitle('/projects/3/datasets/import')).toBe('Import a dataset')
    expect(projectPageTitle('/projects/3/datasets/text-coding')).toBe('Text Coding')
    expect(projectPageTitle('/projects/3/datasets/12')).toBe('Data')
    expect(projectPageTitle('/projects/3/conversations/import')).toBe('Import conversations')
    expect(projectPageTitle('/projects/3/conversations/12')).toBe('Conversation')
  })

  it('a redirect\'s or an unknown path has none', () => {
    expect(projectPageTitle('/projects/3/starred')).toBeNull()
    expect(projectPageTitle('/projects/3/analysis/integrated')).toBeNull()
    expect(projectPageTitle('/settings')).toBeNull()
  })
})

describe('#1770 — documentTitle', () => {
  it('page · project — app, leaving out what is not known yet', () => {
    expect(documentTitle('Codebook', 'Ferncrest')).toBe(`Codebook · Ferncrest — ${APP_TITLE}`)
    expect(documentTitle('Codebook', undefined)).toBe(`Codebook — ${APP_TITLE}`)
    expect(documentTitle(null, 'Ferncrest')).toBe(`Ferncrest — ${APP_TITLE}`)
    expect(documentTitle(null, '  ')).toBe(APP_TITLE)
  })
})
