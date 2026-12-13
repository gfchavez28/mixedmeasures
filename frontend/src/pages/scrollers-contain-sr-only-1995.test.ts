/**
 * #1995 / #1956 (a) — a scroller holding an absolutely positioned `sr-only` element is `relative`.
 *
 * `sr-only` is `position: absolute`. Inside a scroller with no positioned ancestor, such an element
 * takes the PAGE as its containing block and sits at its unscrolled place — below the window when
 * the scroller's content is long — and lengthens the DOCUMENT, so End or a wheel at the pane's end
 * scrolls the whole window into blank grey. MEASURED (the 2026-12-13 `/ux-audit`'s D4, and re-driven
 * on a scratch install 2026-12-13b, kit the internal design notes):
 *
 * | page | before | after |
 * |---|---|---|
 * | Variables view, a variable selected | +586 px at 1366×768 (+622 at 640×360 in the audit) | 0 at both |
 * | Quantitative, a saved chart open | +50 at 640×360 | 0 |
 * | Qualitative, Content tab / Descriptives after End | +38 (the audit's install; not reproduced on the example) | 0 |
 * | Observation timeline, key hints below `md` | +20 docked *M* / +16 strip open (#1956) | contained (moves with its row) |
 *
 * Each fix is `relative` on the NEAREST scroller — #1956's shape (a). Shape (b), `relative` on
 * `<main id="main-content">`, was decided for AFTER 1.9.0; for a nested scroller it would only
 * move the blank tail into `main`. The observation hints' nearest scroller IS `main` (#1952 lets
 * the column overflow into it), so there the span's own parent is made `relative`.
 *
 * ⚠️ jsdom computes no layout: this pins the TECHNIQUE at each measured site (as
 * `observation-column-1952.test.ts` does), not the picture — re-measure with the kit's probe at
 * 1366×768 and 640×360 after changing any of these containers.
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { stripComments } from '@/lib/strip-comments'

const read = (rel: string) => stripComments(readFileSync(resolve(__dirname, '..', rel), 'utf8'), rel)

/** Every measured member: the file, the scroller's other classes (its identity), and how many such scrollers the file holds. */
const SITES: { file: string; classes: string; count: number }[] = [
  { file: 'pages/RecodeWorkbench.tsx', classes: 'flex-grow overflow-y-auto p-4 bg-mm-surface', count: 1 },
  { file: 'pages/AnalysisView.tsx', classes: 'h-full overflow-y-auto p-4', count: 1 },
  { file: 'components/analysis/AnalysisSidebar.tsx', classes: 'h-full bg-mm-surface border-r flex flex-col overflow-y-auto', count: 1 },
  { file: 'pages/QualitativeAnalysisView.tsx', classes: 'h-full bg-mm-surface border-r flex flex-col overflow-y-auto', count: 1 },
  { file: 'pages/QualitativeAnalysisView.tsx', classes: 'flex-1 overflow-y-auto p-4', count: 2 },
  { file: 'components/observations/ClipTimeline.tsx', classes: 'ml-auto tabular-nums', count: 1 },
]

describe('#1995 — each measured scroller contains its absolutely positioned descendants', () => {
  for (const { file, classes, count } of SITES) {
    it(`${file}: "${classes}" is relative`, () => {
      const src = read(file)
      const all = src.match(new RegExp(`className="[^"]*\\b${classes.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b[^"]*"`, 'g')) ?? []
      // Self-check: the site is still there, as many times as measured, or this passes by finding nothing.
      expect(all, `${file}: the scroller "${classes}" was not found ${count}× — re-anchor this guard`).toHaveLength(count)
      for (const cls of all) expect(cls, `${file}: ${cls} must be relative (#1995)`).toMatch(/\brelative\b/)
    })
  }
})
