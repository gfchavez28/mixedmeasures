/**
 * #2223 — a hand-drawn panel keeps a key however it was opened, and wherever in it the mouse went.
 *
 * #2042's guard presses keys on a control INSIDE a panel, and passed while two doors stood open. Driven in
 * Chrome on a conversation (2026-12-27), each on a fresh page, a turn selected:
 *
 * 1. **The opener.** Opened by mouse, the coder menu and *Help* leave the keyboard on their button, outside the
 *    panel that stops keys: 1 coded the turn. The stop is now on the element that holds both.
 * 2. **The panel's own words.** A click on text that takes no focus leaves the keyboard on the page: 2 coded, or
 *    took a code OFF. In six panels: those two, *Create code*, *Create note*, *Quick jot* and the Codebook side
 *    panel (the Memos one had `tabIndex={-1}`, and held). With it on the panel, such a click stays in the panel.
 *
 * jsdom moves no focus on a click, so half 2 is a scan of the attribute: Chrome was asked again after the fix.
 */
import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { readFileSync } from 'node:fs'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SOURCE_SCAN_TIMEOUT_MS, sourceFiles, srcRel } from '@/test-support/source-tree'
import { stripComments } from '@/lib/strip-comments'

const ME = { id: 1, username: 'Researcher', display_color: null, coder_type: 'human', archived: false }
vi.mock('@/lib/auth-context', () => ({ useAuth: () => ({ user: ME, refreshAuth: vi.fn() }) }))
vi.mock('@/lib/api', async () => ({
  ...(await vi.importActual<typeof import('@/lib/api')>('@/lib/api')),
  authApi: { listCoders: vi.fn(async () => [ME]) },
}))

import { HelpMenu, UserMenu } from './TopRail'

const page = vi.fn()
const onWindow = (e: KeyboardEvent) => page(e.key)
beforeEach(() => window.addEventListener('keydown', onWindow))
afterEach(() => { cleanup(); window.removeEventListener('keydown', onWindow); page.mockReset() })

function show(menu: React.ReactNode, name: RegExp) {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={['/projects/1/conversations/9']}>{menu}</MemoryRouter>
    </QueryClientProvider>,
  )
  const button = screen.getByRole('button', { name })
  const press = (keys: string[]) => { for (const key of keys) fireEvent.keyDown(button, { key }); const heard = page.mock.calls.map(c => c[0]); page.mockReset(); return heard }
  return { button, press }
}

describe('#2223 — opened by mouse, the keyboard is on the button', () => {
  const DOORS: [string, React.ReactNode, RegExp, string, string[]][] = [
    ['the coder menu', <UserMenu />, /Coder menu$/, 'menu', []],
    ['Help', <HelpMenu />, /^Help and getting started$/, 'dialog', ['?']],   // its last line says to press ?
  ]
  for (const [what, menu, name, role, lets] of DOORS) {
    it(`🔴 ${what}: open, a key on its button reaches no shortcut; closed, it does (control)`, () => {
      const { button, press } = show(menu, name)
      expect(press(['1', 'c', '?']), 'closed').toEqual(['1', 'c', '?'])
      fireEvent.click(button)
      expect(screen.getByRole(role)).toBeInTheDocument()
      expect(press(['0', '1', 's', 'n', 'c', '?', 'ArrowDown']), 'open').toEqual(lets)
      expect(fireEvent.keyDown(button, { key: '1' }), 'stopped, never cancelled').toBe(true)
    })

    it(`${what}: a command leaves, and Escape closes it, from the button`, () => {
      const { button } = show(menu, name)
      fireEvent.click(button)
      page.mockReset()
      fireEvent.keyDown(button, { key: 'z', ctrlKey: true })
      expect(page.mock.calls).toEqual([['z']])
      fireEvent.keyDown(button, { key: 'Escape' })
      expect(screen.queryByRole(role)).toBeNull()
    })
  }
})

describe('#2223 — a click on a panel’s own words stays in the panel', () => {
  const STOPS = /\bonKeyDown=\{(?:keepKeyInOverlay\}|keepKeyInTrap\}|keepKeyInOverlayExcept\(|overlayKeyDown\()/g
  /** A panel that stops keys and does not itself take the click, with why that is right. */
  const TAKES_NO_CLICK: Record<string, string> = {
    'components/charts/ScatterPlotModal.tsx': 'the stop is on the backdrop, where a click closes it; the panel inside has the attribute',
  }

  /** The opening tag an attribute stands in: back to its `<div`, on to the `>` outside every `{…}`. */
  function tagAround(src: string, at: number): string {
    const start = src.lastIndexOf('<div', at)
    let depth = 0
    for (let i = start; i < src.length; i++) {
      if (src[i] === '{') depth++
      else if (src[i] === '}') depth--
      else if (src[i] === '>' && depth === 0) return src.slice(start, i + 1)
    }
    return ''
  }

  it('🔴 every hand-drawn panel that stops keys can hold the keyboard itself', () => {
    const found: string[] = [], without: string[] = []
    for (const f of sourceFiles({ ext: 'tsx', floor: 300, sentinels: ['components/TopRail.tsx'] })) {
      const rel = srcRel(f), raw = readFileSync(f, 'utf8')
      if (rel.startsWith('components/ui/') || !/keepKeyIn|overlayKeyDown/.test(raw)) continue
      const src = stripComments(raw, f)
      for (const m of src.matchAll(STOPS)) {
        found.push(rel)
        if (!tagAround(src, m.index).includes('tabIndex={-1}')) without.push(rel)
      }
    }
    expect(found.sort()).toEqual(['components/CodebookSlideOut.tsx', 'components/FloatingCreateCode.tsx', 'components/FloatingCreateNote.tsx',
      'components/MemosSlideOut.tsx', 'components/ScratchpadPopover.tsx', 'components/TopRail.tsx', 'components/TopRail.tsx',
      'components/TopRail.tsx', 'components/charts/ScatterPlotModal.tsx'])
    expect(without).toEqual(Object.keys(TAKES_NO_CLICK))
    expect(readFileSync(sourceFiles({ ext: 'tsx', floor: 300 }).find(f => srcRel(f) === 'components/charts/ScatterPlotModal.tsx')!, 'utf8'))
      .toMatch(/<div ref=\{panelRef\} tabIndex=\{-1\}/)
  }, SOURCE_SCAN_TIMEOUT_MS)
})
