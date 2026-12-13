/**
 * G2 — every chart in the gallery, drawn in a REAL browser at the widths charts fail at, read for
 * collisions, cut-off text, legends over the chart, the wrong font, and groups drawn alike
 * (the chart-legibility build's Phase 4; D4 decided 2026-12-08f, Option A).
 *
 * Run: `npm run test:charts` (Playwright's Chromium, installed once with
 * `npx playwright install --only-shell chromium`). Not part of `npm test`.
 *
 * A failure names the case, the width, and each finding (`what` on `other`, by how many px) —
 * look at the chart before changing anything: the finding is where to look, not the diagnosis.
 * What this cannot see is stated in `test-support/chart-legibility.ts`'s header.
 */
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import { createRoot, type Root } from 'react-dom/client'
import { flushSync } from 'react-dom'
import { ThemeProvider } from '@/lib/theme-context'
import { GALLERY, GALLERY_WIDTHS } from '@/test-support/chart-gallery'
import { ensureAppFonts, readLegendEntries, readLegibility, waitForStableDrawing } from '@/test-support/chart-legibility'
import { estimateTextWidth } from '@/lib/chart-text-layout'

let mounted: { root: Root; host: HTMLElement } | null = null

function draw(element: React.ReactElement, width: number): HTMLElement {
  const host = document.createElement('div')
  // The app's page background and text colour, so a chart's inherited colours are the app's.
  host.style.cssText = 'padding:16px;background:white;display:inline-block'
  const box = document.createElement('div')
  box.style.width = `${width}px`
  box.dataset.chartCase = ''
  host.appendChild(box)
  document.body.appendChild(host)
  const root = createRoot(box)
  flushSync(() => root.render(<ThemeProvider>{element}</ThemeProvider>))
  mounted = { root, host }
  return box
}

beforeAll(async () => {
  localStorage.setItem('mm-theme', 'light')
  await ensureAppFonts()
})

afterEach(() => {
  if (mounted) {
    mounted.root.unmount()
    mounted.host.remove()
    mounted = null
  }
})

/**
 * The browser must measure text as the app draws it, or every finding below is about another
 * chart. Playwright's default "headless shell" rounds each glyph's advance to a whole pixel in
 * the app's font ("80" 17 px against the table's 16.34 — measured 2026-12-08f), which read the
 * 44 names as colliding where they do not; `vitest.browser.config.ts` launches the full build.
 * This pins it: fractional advances that agree with `lib/chart-text-layout.ts`'s width table.
 */
it("measures the app's font as the width table does (the full Chromium build, not the headless shell)", () => {
  const ns = 'http://www.w3.org/2000/svg'
  const svg = document.createElementNS(ns, 'svg')
  document.body.appendChild(svg)
  const drawnWidth = (s: string) => {
    const t = document.createElementNS(ns, 'text')
    t.setAttribute('style', 'font: 400 12px "Plus Jakarta Sans"; white-space: pre')
    t.textContent = s
    svg.appendChild(t)
    return t.getComputedTextLength()
  }
  try {
    // These do not kern, so the table (rounded UP to the thousandth em) agrees to within a few
    // hundredths; a whole-pixel renderer misses by up to half a pixel per glyph. (Not "67.7":
    // its "7." and ".7" kern — the table's header names it.)
    const numbers = ['80', '79', '50', '12.5%']
    for (const s of numbers) {
      const drawn = drawnWidth(s)
      expect(Math.abs(drawn - estimateTextWidth(s, 12, 400)), `"${s}" drawn ${drawn} px`).toBeLessThan(0.05)
    }
    expect(numbers.map(drawnWidth).every(Number.isInteger), 'every width a whole pixel — the headless shell').toBe(false)
    // A word kerns, which only narrows it: the table errs wide, by at most 8.5 % (its own header).
    const word = drawnWidth('Washington')
    const table = estimateTextWidth('Washington', 12, 400)
    expect(word).toBeLessThanOrEqual(table + 0.05)
    expect(word).toBeGreaterThan(table * 0.915)
  } finally {
    svg.remove()
  }
})

const ids = GALLERY.map(c => c.id)

it('the gallery names each case once', () => {
  expect(new Set(ids).size).toBe(ids.length)
})

for (const c of GALLERY) {
  describe(c.id, () => {
    for (const width of c.widths ?? GALLERY_WIDTHS) {
      it(`at ${width} px: no collision, nothing cut off, the app's font`, async () => {
        const mountedIn = draw(c.render(), width)
        const box = c.readFrom ? c.readFrom(mountedIn) : mountedIn
        if (!box) throw new Error(`${c.id}: readFrom found nothing to read`)
        await waitForStableDrawing(box)
        const reading = readLegibility(box)
        // Population first: a chart that drew nothing reads as "no findings".
        expect(reading.charts, 'chart-sized <svg> drawn').toBeGreaterThan(0)
        expect(reading.texts, 'texts read').toBeGreaterThan(0)
        expect(reading.marks, 'data marks read').toBeGreaterThan(0)
        const knownHere = (c.known ?? []).filter(k => !k.widths || k.widths.includes(width))
        const isKnown = (f: (typeof reading.findings)[number]) => knownHere.some(k => k.kind === f.kind && k.what.test(f.what))
        expect(reading.findings.filter(f => !isKnown(f))).toEqual([])
        for (const k of knownHere) {
          const still = reading.findings.some(f => f.kind === k.kind && k.what.test(f.what))
          expect(still, `${k.issue} (${k.kind} on ${k.what}) no longer occurs at ${width} px — fixed? Remove its entry in the fixing commit`).toBe(true)
        }
        if (c.legendEntries !== undefined) {
          const entries = readLegendEntries(box)
          expect(entries.map(e => e.label), 'legend entries').toHaveLength(c.legendEntries)
          const drawings = new Map<string, string[]>()
          for (const e of entries) drawings.set(e.drawing, [...(drawings.get(e.drawing) ?? []), e.label])
          const alike = [...drawings.values()].filter(labels => labels.length > 1)
          expect(alike, 'legend entries drawn alike').toEqual([])
        }
      })
    }
  })
}
