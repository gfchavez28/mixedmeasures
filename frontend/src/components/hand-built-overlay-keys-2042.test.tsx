/**
 * #2042 — a key pressed inside a HAND-BUILT overlay is not one for the page behind it.
 *
 * #2016 put the stop into the `components/ui` wrappers. The overlays drawn by hand were left: the
 * top bar's navigation menus, its *Help* panel and its coder menu; the floating *Create code* and
 * *Create note* boxes; the scratchpad and the Codebook and Memos slide-outs. A `0` pressed on a
 * control in any of the eight wrote a coding to the turn behind it (driven on the bundled example,
 * 2026-12-18g, one fresh page each; every one silent after the fix).
 *
 * Each keeps its own `document` key handling, so what may leave is decided per overlay
 * (`lib/keyboard-scope.ts::keepKeyInOverlayExcept`): Tab where `hooks/useFocusTrap` wraps focus
 * (`keepKeyInTrap`), `?` from the *Help* panel, which tells the reader to press it.
 *
 * Two halves, as #2016's guard has:
 * - WHAT the wiring does: a bare key reaches neither a `window` listener nor a React ancestor; a
 *   key let through still arrives; Escape and a command leave; nothing is cancelled; a trapped
 *   panel still wraps Tab (the exemption is load-bearing); and one real overlay, portalled.
 * - THAT every hand-built overlay is wired: a scan fails a `role="menu"` or `role="dialog"`
 *   element outside `components/ui` whose `onKeyDown` does not stop keys, unless its file is
 *   listed below with where it is shown, and fails a `useFocusTrap` caller that does not wire
 *   `keepKeyInTrap`.
 */
import '@testing-library/jest-dom/vitest'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { readFileSync } from 'node:fs'
import { useRef, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from 'react'
import { SOURCE_SCAN_TIMEOUT_MS, sourceFiles, srcRel } from '@/test-support/source-tree'
import { stripComments } from '@/lib/strip-comments'
import { keepKeyInOverlay, keepKeyInOverlayExcept } from '@/lib/keyboard-scope'
import { keepKeyInTrap, useFocusTrap } from '@/hooks/useFocusTrap'
import FloatingCreateNote from './FloatingCreateNote'

/** The keys a page listener acts on: digits code, letters are verbs, arrows move a list. */
const BARE_KEYS = ['0', '1', '9', 'c', 'j', 's', 'n', '?', 'ArrowDown', 'ArrowRight', 'Tab']

const page = vi.fn()
const ancestor = vi.fn()
const onWindow = (e: KeyboardEvent) => page(e.key)

afterEach(() => {
  cleanup()
  window.removeEventListener('keydown', onWindow)
  page.mockReset()
  ancestor.mockReset()
})

/** Render `overlay` under a React ancestor that listens, beside a control on the page. */
function show(overlay: ReactNode) {
  window.addEventListener('keydown', onWindow)
  render(
    <div onKeyDown={e => ancestor(e.key)}>
      <button>Page</button>
      {overlay}
    </div>,
  )
}

describe('#2042 — what a hand-built overlay’s wiring does', () => {
  const CASES: [string, (e: ReactKeyboardEvent) => void, string[]][] = [
    ['keepKeyInOverlay (the top bar’s coder menu, the Create code and Create note boxes)', keepKeyInOverlay, []],
    ['keepKeyInOverlayExcept("?") (the Help panel)', keepKeyInOverlayExcept('?'), ['?']],
    ['keepKeyInTrap (every useFocusTrap panel)', keepKeyInTrap, ['Tab']],
  ]
  for (const [name, handler, lets] of CASES) {
    describe(name, () => {
      it('a bare key reaches neither the page’s window listener nor a React ancestor — except the keys let through', () => {
        show(<div role="dialog" onKeyDown={handler}><button>Inside</button></div>)
        const el = screen.getByText('Inside')
        for (const key of BARE_KEYS) fireEvent.keyDown(el, { key })
        expect(page.mock.calls.map(c => c[0])).toEqual(lets)
        expect(ancestor.mock.calls.map(c => c[0])).toEqual(lets)
        // Stopped, never cancelled: typing and scrolling inside keep working.
        expect(fireEvent.keyDown(el, { key: '0' })).toBe(true)
      })

      it('Escape and a command still leave', () => {
        show(<div role="dialog" onKeyDown={handler}><button>Inside</button></div>)
        const el = screen.getByText('Inside')
        fireEvent.keyDown(el, { key: 'Escape' })
        fireEvent.keyDown(el, { key: 'z', ctrlKey: true })
        fireEvent.keyDown(el, { key: 'k', metaKey: true })
        expect(page.mock.calls.map(c => c[0])).toEqual(['Escape', 'z', 'k'])
      })

      it('POSITIVE CONTROL — the same key pressed on the page arrives', () => {
        show(<div role="dialog" onKeyDown={handler}><button>Inside</button></div>)
        fireEvent.keyDown(screen.getByText('Page'), { key: '0' })
        expect(page).toHaveBeenCalledWith('0')
        expect(ancestor).toHaveBeenCalledWith('0')
      })
    })
  }
})

/** A panel trapped as the slide-outs and the scratchpad are, its keys wired as given. */
function Trapped({ onKeyDown, onClose }: { onKeyDown: (e: ReactKeyboardEvent) => void; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null)
  useFocusTrap(ref, onClose)
  return (
    <div ref={ref} role="complementary" aria-label="Panel" onKeyDown={onKeyDown}>
      <button>First</button>
      <button>Last</button>
    </div>
  )
}

describe('#2042 — a trapped panel keeps its keys and still wraps Tab', () => {
  it('Tab on the last control wraps to the first, because the trap’s document listener hears it', () => {
    show(<Trapped onKeyDown={keepKeyInTrap} onClose={() => {}} />)
    const last = screen.getByText('Last')
    last.focus()
    fireEvent.keyDown(last, { key: 'Tab' })
    expect(screen.getByText('First')).toHaveFocus()
    fireEvent.keyDown(screen.getByText('First'), { key: 'Tab', shiftKey: true })
    expect(last).toHaveFocus()
  })

  it('FALSIFIER — stopping Tab too (plain keepKeyInOverlay) breaks the wrap, so the exemption is load-bearing', () => {
    show(<Trapped onKeyDown={keepKeyInOverlay} onClose={() => {}} />)
    const last = screen.getByText('Last')
    last.focus()
    fireEvent.keyDown(last, { key: 'Tab' })
    expect(last).toHaveFocus()
  })

  it('a digit stays in the panel, and Escape still closes it', () => {
    const onClose = vi.fn()
    show(<Trapped onKeyDown={keepKeyInTrap} onClose={onClose} />)
    const last = screen.getByText('Last')
    last.focus()
    fireEvent.keyDown(last, { key: '0' })
    expect(page).not.toHaveBeenCalled()
    expect(ancestor).not.toHaveBeenCalled()
    fireEvent.keyDown(last, { key: 'Escape' })
    expect(onClose).toHaveBeenCalledTimes(1)
  })
})

describe('#2042 — a real hand-built overlay, portalled: the Create note box', () => {
  it('a digit on its Close button reaches neither the page nor its React parent; Escape still closes it', () => {
    const onClose = vi.fn()
    show(<FloatingCreateNote position={{ x: 100, y: 100 }} onSubmit={() => {}} onClose={onClose} />)
    const close = screen.getByRole('button', { name: 'Close' })
    for (const key of ['0', '1', 'c', 'n']) fireEvent.keyDown(close, { key })
    expect(page).not.toHaveBeenCalled()
    expect(ancestor).not.toHaveBeenCalled()
    fireEvent.keyDown(close, { key: 'Escape' })
    expect(onClose).toHaveBeenCalledTimes(1)
  })
})

// ── Every hand-built overlay is wired ─────────────────────────────────────────────────────

/**
 * Files whose hand-built menus and dialogs are shown only on a page with no coding shortcut, so
 * no digit codes behind them. Not driven: what that page's own key listeners do with a key
 * pressed in one (#2042's residual). The importer check below holds the "only on" claim one
 * level deep.
 */
const OFF_THE_CODING_PAGES: Record<string, string> = {
  'components/codebook/CodebookNodeMenu.tsx': 'the Codebook page',
  'components/codebook/CodebookToolbar.tsx': 'the Codebook page',
  'components/codebook/CreateCategoryPanel.tsx': 'the Codebook page',
  'components/codebook/CreateCodePanel.tsx': 'the Codebook page',
  'components/crosswalk/CrosswalkHeader.tsx': 'the crosswalk (Variable groups)',
  'components/crosswalk/TypePickerPopover.tsx': 'the crosswalk (Variable groups)',
  'components/canvas/SpatialCanvas.tsx': 'the Canvas',
  'pages/Dashboard.tsx': 'the Projects page',
}

/** The wired overlays the scan must find — its population self-check. */
const EXPECTED_WIRED = [
  'components/FloatingCreateCode.tsx dialog',
  'components/FloatingCreateNote.tsx dialog',
  'components/ScratchpadPopover.tsx dialog',
  'components/TopRail.tsx dialog',
  'components/TopRail.tsx menu',
  'components/TopRail.tsx menu',
  'components/charts/ScatterPlotModal.tsx dialog',
]
const EXPECTED_TRAPS = [
  'components/CodebookSlideOut.tsx',
  'components/MemosSlideOut.tsx',
  'components/ScratchpadPopover.tsx',
  'components/charts/ScatterPlotModal.tsx',
]

const ROLE = /\brole="(menu|dialog)"/g
const WIRED = /\bonKeyDown=\{(?:keepKeyInOverlay\}|keepKeyInTrap\}|keepKeyInOverlayExcept\(|overlayKeyDown\()/

/** Where an opening tag ends: the first `>` outside `{…}` (an arrow function holds one). */
function openTagEnd(src: string, start: number): number {
  let depth = 0
  for (let i = start; i < src.length; i++) {
    const c = src[i]
    if (c === '{') depth++
    else if (c === '}') depth--
    else if (c === '>' && depth === 0) return i
  }
  return -1
}
/** Each element carrying a hand-built overlay role: its role and its whole opening tag. */
function overlayTags(src: string): { role: string; tag: string }[] {
  return [...src.matchAll(ROLE)].map(m => {
    let start = m.index
    while (start > 0 && !(src[start] === '<' && /[A-Za-z]/.test(src[start + 1]))) start--
    return { role: m[1], tag: src.slice(start, openTagEnd(src, start) + 1) }
  })
}

const SRC_FILES = sourceFiles({ ext: 'tsx', floor: 300, sentinels: ['components/TopRail.tsx', 'pages/Dashboard.tsx'] })
const read = (f: string) => stripComments(readFileSync(f, 'utf8'), f)

describe('#2042 — every hand-built overlay is wired', () => {
  it('each role="menu" or role="dialog" element outside components/ui stops keys, or its file is listed as off the coding pages', () => {
    const wired: string[] = []
    const unwired: string[] = []
    const listedSeen = new Set<string>()
    for (const f of SRC_FILES) {
      const rel = srcRel(f)
      if (rel.startsWith('components/ui/')) continue
      const raw = readFileSync(f, 'utf8')
      if (!raw.includes('role="menu"') && !raw.includes('role="dialog"')) continue
      for (const { role, tag } of overlayTags(read(f))) {
        expect(tag, `${rel}: the scan found the tag holding role="${role}"`).toContain(`role="${role}"`)
        if (WIRED.test(tag)) wired.push(`${rel} ${role}`)
        else if (rel in OFF_THE_CODING_PAGES) listedSeen.add(rel)
        else unwired.push(`${rel} ${role}`)
      }
    }
    expect(unwired).toEqual([])
    expect(wired.sort()).toEqual(EXPECTED_WIRED)
    // A listed file that no longer holds an unwired overlay must leave the list.
    expect([...listedSeen].sort()).toEqual(Object.keys(OFF_THE_CODING_PAGES).sort())
  }, SOURCE_SCAN_TIMEOUT_MS)

  it('every useFocusTrap caller wires keepKeyInTrap, once per trap', () => {
    const traps: string[] = []
    for (const f of SRC_FILES) {
      const rel = srcRel(f)
      // Strip only what can hold a trap: stripping every file runs past the default timeout.
      if (!readFileSync(f, 'utf8').includes('useFocusTrap(')) continue
      const src = read(f)
      const calls = (src.match(/\buseFocusTrap\(/g) ?? []).length
      if (!calls) continue
      const wiredCount = (src.match(/\bonKeyDown=\{keepKeyInTrap\}/g) ?? []).length
      expect(wiredCount, `${rel}: ${calls} trap(s), ${wiredCount} wired`).toBe(calls)
      traps.push(rel)
    }
    expect(traps.sort()).toEqual(EXPECTED_TRAPS)
  }, SOURCE_SCAN_TIMEOUT_MS)

  it('a listed file is imported by no coding page, nor by what every project page shows (one level)', () => {
    const coding = SRC_FILES.filter(f => readFileSync(f, 'utf8').includes('useCodeChordShortcuts(') && /\buseCodeChordShortcuts\(/.test(read(f)))
    expect(coding.length, 'the scan sees the coding pages').toBeGreaterThanOrEqual(4)
    const everyPage = SRC_FILES.filter(f => ['layouts/ProjectLayout.tsx', 'components/TopRail.tsx'].includes(srcRel(f)))
    expect(everyPage.length, 'the scan sees the layout and the top bar').toBe(2)
    for (const listed of Object.keys(OFF_THE_CODING_PAGES)) {
      const name = listed.replace(/^.*\//, '').replace(/\.tsx$/, '')
      const importers = [...coding, ...everyPage].filter(f => new RegExp(`from ['"][^'"]*/${name}['"]`).test(readFileSync(f, 'utf8')))
      expect(importers.map(srcRel), `${listed} is shown on a coding page`).toEqual([])
    }
  }, SOURCE_SCAN_TIMEOUT_MS)

  it('predicate falsifier — an unwired tag, a wired one whose arrow function holds a `>`, and a role in a comment', () => {
    const [plain] = overlayTags('<div role="menu" className="x">')
    expect(WIRED.test(plain.tag)).toBe(false)
    const [arrow] = overlayTags('<div onClick={e => e.stopPropagation()} role="dialog" onKeyDown={keepKeyInTrap}>')
    expect(arrow.tag).toContain('onKeyDown={keepKeyInTrap}')
    expect(WIRED.test(arrow.tag)).toBe(true)
    const [named] = overlayTags('<div role="menu" onKeyDown={handleMenuKeyDown}>')
    expect(WIRED.test(named.tag)).toBe(false)
    expect(overlayTags(stripComments('// <div role="menu">\nconst x = 1\n', 'x.tsx'))).toEqual([])
  })
})
