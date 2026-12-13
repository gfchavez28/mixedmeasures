/**
 * #1898 — a retired address keeps the query it was given.
 *
 * `/analysis/integrated?canvas=3` opened the Canvas without its canvas, and
 * `/starred?…` opened the Quote Board without the rest, because both were literal
 * `<Navigate>`s. Both go through `LegacyRedirect` now; the scan below fails any
 * literal one left in `App.tsx`.
 */
import { describe, it, expect } from 'vitest'
import { render, screen } from '@testing-library/react'
import { MemoryRouter, Routes, Route, useLocation } from 'react-router'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { stripComments } from '@/lib/strip-comments'
import LegacyRedirect from './LegacyRedirect'

function Landed() {
  const { pathname, search } = useLocation()
  return <p data-testid="landed">{pathname + search}</p>
}

function landAt(start: string, from: string, element: React.ReactNode) {
  render(
    <MemoryRouter initialEntries={[start]}>
      <Routes>
        <Route path="/projects/:projectId">
          <Route path={from} element={element} />
          <Route path="*" element={<Landed />} />
        </Route>
      </Routes>
    </MemoryRouter>,
  )
  return screen.getByTestId('landed').textContent
}

describe('#1898 — LegacyRedirect carries the query', () => {
  it('the Canvas redirect keeps ?canvas=', () => {
    expect(landAt('/projects/7/analysis/integrated?canvas=3', 'analysis/integrated',
      <LegacyRedirect to="analysis/canvas" />)).toBe('/projects/7/analysis/canvas?canvas=3')
  })

  it('the Quote Board redirect sets its tab and keeps every other parameter', () => {
    expect(landAt('/projects/7/starred?source=2', 'starred',
      <LegacyRedirect to="analysis/qualitative" params={{ tab: 'quoteboard' }} />))
      .toBe('/projects/7/analysis/qualitative?source=2&tab=quoteboard')
  })

  it('a named parameter wins over the same one in the old address, and stands alone without one', () => {
    expect(landAt('/projects/7/starred?tab=codes', 'starred',
      <LegacyRedirect to="analysis/qualitative" params={{ tab: 'quoteboard' }} />))
      .toBe('/projects/7/analysis/qualitative?tab=quoteboard')
  })

  it('with no params the query string is carried byte for byte (the Variables view deep link)', () => {
    expect(landAt('/projects/7/variable-groups?column=4&x=a%20b', 'variable-groups',
      <LegacyRedirect to="datasets/variable-groups" />)).toBe('/projects/7/datasets/variable-groups?column=4&x=a%20b')
  })
})

describe('#1898 — App.tsx has no literal redirect that can drop a query', () => {
  const SRC = stripComments(readFileSync(join(__dirname, '..', 'App.tsx'), 'utf8'), 'App.tsx')

  /**
   * The literal redirects that are right, each with its reason:
   * - `/` — the catch-all, an address that matched no route.
   * - `overview` — the project's INDEX route. An index route's relative `to`
   *   resolves against its parent's path, so it lands on `/projects/:id/overview`
   *   (#636 is about a CHILD path's relative `to`), and nothing links to the bare
   *   project address with a query.
   */
  const ALLOWED = new Set(['/', 'overview'])

  /** Every `<Navigate` whose `to` is a string literal, minus the allowed ones. */
  function literalRedirects(src: string): string[] {
    return [...src.matchAll(/<Navigate\s+to="([^"]*)"/g)].map(m => m[1]).filter(to => !ALLOWED.has(to))
  }

  it('every project-scoped redirect is computed (LegacyRedirect or a component that carries search)', () => {
    // The scan must reach the file's redirects at all: the catch-all is one.
    expect(SRC).toMatch(/<Navigate\s+to="\/"/)
    expect(SRC).toMatch(/<LegacyRedirect to="analysis\/canvas"/)
    expect(literalRedirects(SRC)).toEqual([])
  })

  it('the predicate fires on the two shapes #1898 removed', () => {
    expect(literalRedirects('<Navigate to="../analysis/canvas" replace />')).toEqual(['../analysis/canvas'])
    expect(literalRedirects('<Navigate to="../analysis/qualitative?tab=quoteboard" replace />')).toHaveLength(1)
    expect(literalRedirects('<Navigate to="/" replace />')).toEqual([])
  })
})
