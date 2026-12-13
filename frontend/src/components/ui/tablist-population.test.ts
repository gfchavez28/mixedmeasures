import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { stripComments } from '@/lib/strip-comments'
import { sourceFiles, srcRel, SRC_DIR, SOURCE_SCAN_TIMEOUT_MS } from '@/test-support/source-tree'

/**
 * #1892 — every hand-built `role="tablist"` in `src/` is either the house primitive or a
 * listed, reasoned exception.
 *
 * Three hand-built tablists shipped the same defect class one at a time: the Qualitative
 * page's *Codes / Categories* switch moved the mode on an arrow key and left focus behind
 * (#1883), and Text Coding's *Main view* and *View mode* ignored the arrows and made every
 * tab a Tab stop (#1892). #1838 had fixed the 21 `SegmentedControl` mounts and could not
 * reach any of them. They render `components/ui/segmented-control.tsx` now; this scan is
 * what stops a fourth arriving the same way.
 *
 * A new `role="tablist"` outside the primitive fails here. The remedy is to render it with
 * `SegmentedControl` (an icon, a tab → panel relation and a ref to the selected tab are
 * props since #1892) — or, when it is a different widget (a page's underline tab bar),
 * to add it to `HAND_BUILT` below with its reason. The count is per FILE, so a second
 * tablist in a listed file fails too.
 *
 * Radix's `Tabs` (`components/ui/tabs.tsx`, used by `GuidedFlow`) sets its roles at run
 * time, holds no literal and keeps its own keyboard model, so this scan does not see it.
 * `DatasetTabs` is a `<nav>` of links by design (its docblock says why).
 */

/** A JSX `role="tablist"` ATTRIBUTE — never a selector inside a string, such as
 *  `closest('[role="tablist"]')` (`MemosNotesPage`), and never `data-role=…`. */
export const TABLIST_ATTR = /(?<![\w[-])role=(?:"tablist"|'tablist'|\{\s*["'`]tablist["'`]\s*\})/g

const PRIMITIVE = 'components/ui/segmented-control.tsx'

/** Tablists that stay hand-built, by file, each with why. Each was read correct by the
 *  12-06e `/ux-audit` (D1) — arrows, Home / End, roving `tabIndex`, focus moved by the
 *  handler — and the structural check below keeps those parts in the file. */
const HAND_BUILT: Record<string, { count: number; why: string }> = {
  'pages/AnalysisView.tsx': {
    count: 1,
    why: 'the Quantitative page\'s tab bar — underline tabs across the page, not a segmented switch',
  },
  'pages/QualitativeAnalysisView.tsx': {
    count: 3,
    why: 'the page\'s tab bar (underline tabs that scroll at 640 px, #1030), the sidebar\'s '
      + 'full-width *Source mode* switch in its Sources section (a description per tab as its '
      + '`title`) and the Content tab\'s *Content browsing mode* — each with its own key handler',
  },
}

function tablistCounts(): Map<string, number> {
  const counts = new Map<string, number>()
  for (const abs of sourceFiles({ ext: 'tsx', floor: 250, sentinels: [PRIMITIVE] })) {
    const src = stripComments(readFileSync(abs, 'utf8'), abs)
    const n = src.match(TABLIST_ATTR)?.length ?? 0
    if (n > 0) counts.set(srcRel(abs), n)
  }
  return counts
}

describe('tablist population (#1883, #1892)', () => {
  it('the pattern reads a JSX attribute and nothing that only looks like one', () => {
    const hits = (s: string) => s.match(TABLIST_ATTR)?.length ?? 0
    expect(hits('<div className="flex" role="tablist" aria-label="Main view">')).toBe(1)
    expect(hits("<div role='tablist'>")).toBe(1)
    expect(hits("<div role={'tablist'}>")).toBe(1)
    expect(hits('<div\n  role="tablist"\n>')).toBe(1)
    // Falsifiers: a selector string, a data attribute, a tab, a tabpanel.
    expect(hits(`document.activeElement?.closest('[role="tablist"]')`)).toBe(0)
    expect(hits('<div data-role="tablist">')).toBe(0)
    expect(hits('<button role="tab">')).toBe(0)
    expect(hits('<div role="tabpanel">')).toBe(0)
  })

  it('the scan sees the primitive\'s own tablist (it reads real files, comments stripped)', () => {
    expect(tablistCounts().get(PRIMITIVE)).toBe(1)
  }, SOURCE_SCAN_TIMEOUT_MS)

  it('every other tablist is a listed exception, at its listed count', () => {
    const counts = tablistCounts()
    const unlisted: string[] = []
    for (const [file, n] of counts) {
      if (file === PRIMITIVE) continue
      const listed = HAND_BUILT[file]
      if (!listed) unlisted.push(`${file}: ${n} hand-built tablist(s) — render it with SegmentedControl, or list it in HAND_BUILT with its reason`)
      else if (listed.count !== n) unlisted.push(`${file}: ${n} tablist(s), HAND_BUILT lists ${listed.count}`)
    }
    for (const file of Object.keys(HAND_BUILT)) {
      if (!counts.has(file)) unlisted.push(`${file}: listed in HAND_BUILT but holds no tablist now — remove the entry`)
    }
    expect(unlisted).toEqual([])
  }, SOURCE_SCAN_TIMEOUT_MS)

  it('each listed file still carries the keyboard model its reason relies on', () => {
    const missing: string[] = []
    for (const [file, { count }] of Object.entries(HAND_BUILT)) {
      const src = stripComments(readFileSync(join(SRC_DIR, file), 'utf8'), file)
      for (const key of ['ArrowRight', 'ArrowLeft', 'Home', 'End']) {
        if (!src.includes(`'${key}'`)) missing.push(`${file}: no '${key}'`)
      }
      // Roving tabindex, once per tablist at least: `tabIndex={isActive ? 0 : -1}`.
      const roving = src.match(/tabIndex=\{[^}]*\?\s*0\s*:\s*-1\s*\}/g)?.length ?? 0
      if (roving < count) missing.push(`${file}: ${roving} roving tabIndex for ${count} tablist(s)`)
      if (!/\.focus\(\)/.test(src)) missing.push(`${file}: no .focus() — focus would stay behind the selection (#1883)`)
    }
    expect(missing).toEqual([])
  })
})
