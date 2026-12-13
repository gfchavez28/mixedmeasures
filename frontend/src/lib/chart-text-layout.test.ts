import { describe, it, expect } from 'vitest'
import {
  type Box, type LabelPosition, type LabelRequest, type Mark,
  boxesOverlap, boxInside, estimateTextWidth, lineHeight, textBoxAt, truncateToWidth,
  placeLabels, positionLabel, EMOJI_EM, FALLBACK_EM, LINE_ASCENT_EM, LINE_DESCENT_EM, WIDE_EM,
} from './chart-text-layout'
import {
  type BarChartRepro, BARS_44_AT_368, BARS_44_AT_928, GROUPED_9X3_AT_928,
} from '@/test-support/chart-repros'

/**
 * The chart-legibility build's shared text layer (Phase 1, 2026-12-07c).
 *
 * ⚠️ **Every expected number here comes from OUTSIDE this module**: a width the
 * browser measured, an overlap count Phase 0's probe took on the live chart, or
 * arithmetic on a fixture's measured geometry that is written out beside the test.
 * None is read back from the code under test — an expected value derived from the
 * implementation pins the implementation, not the truth.
 */

// ---------------------------------------------------------------------------
// The width estimate, against the browser
// ---------------------------------------------------------------------------

/**
 * Whole strings measured in headless Chrome as SVG text in the bundled Plus Jakarta
 * Sans (`getComputedTextLength()`, 2026-12-07c): `[text, size, weight, px]`. They
 * include kerning, which the per-character table cannot see — "Yo" and "AVATAR" are
 * here because they kern the most.
 */
const MEASURED: ReadonlyArray<readonly [string, number, number, number]> = [
  ['65.1', 11, 400, 20.359],
  ['66.5', 11, 400, 23.062],
  ['84.0', 12, 400, 27.312],
  ['0.9%', 12, 400, 31.078],
  ['100.0%', 12, 400, 45.938],
  ['−3.09', 12, 400, 33.969],
  ['n = 24', 12, 400, 32.875],
  ['Washington', 12, 400, 67.906],
  ['Student Assessments: Pre_Score', 12, 400, 189.844],
  ['AVATAR', 12, 400, 42.5],
  ['Yo', 12, 400, 14.141],
  ['Ünïcödé façade', 12, 400, 90.703],
  ['66.5', 12, 600, 25.969],
  ['100.0%', 12, 600, 46.922],
  ['Washington', 12, 600, 69.172],
  ['Student Assessments: Pre_Score', 12, 600, 193.688],
  ['65.1', 11, 600, 21.188],
  ['66.5', 11, 600, 23.812],
  // Read off the live nine-group dumbbell (12 px, weight 600).
  ['85.8', 12, 600, 26.7],
  ['60.0', 12, 600, 28.56],
  ['67.7', 12, 600, 24.02],
]

describe('estimateTextWidth', () => {
  /**
   * The estimate may err WIDE (a label hidden that would have fitted by a pixel) but
   * never narrow (an overlap the test cannot see). Measured: never more than
   * 0.03 px narrow, at most 8.5 % wide (kerning).
   */
  it.each(MEASURED)('%s at %ipx, weight %i, measured %fpx: never narrower, at most 9 per cent wider', (text, size, weight, px) => {
    const w = estimateTextWidth(text, size, weight)
    expect(w).toBeGreaterThanOrEqual(px - 0.05)
    expect(w).toBeLessThanOrEqual(px * 1.09)
  })

  /**
   * Numbers are what most labels are; they kern little. Measured: at most 1.6 %
   * wide over 135 calibration strings ("65.1" — its ".1" kerns), and 2.9 % on the
   * live dumbbell's "67.7" ("7." and ".7").
   */
  it('lands within 3 % on number labels', () => {
    const numbers = MEASURED.filter(([t]) => /^[\d.%−]+$/.test(t))
    expect(numbers.length).toBeGreaterThanOrEqual(10)
    for (const [text, size, weight, px] of numbers) {
      expect(Math.abs(estimateTextWidth(text, size, weight) - px) / px).toBeLessThan(0.03)
    }
  })

  /**
   * 🔴 The flat estimate this replaces (0.6 em a character, six copies) was wrong in
   * BOTH directions on real labels — that is why a calibrated table, not a better
   * constant. Each pair below is the browser's measurement.
   */
  it('beats the flat 0.6 estimate, which missed both ways', () => {
    const flat = (t: string, size: number) => t.length * size * 0.6
    // "100.0%" at 12 px: 46 px drawn; 0.6 said 43.2 — narrower than the glyphs.
    expect(flat('100.0%', 12)).toBeLessThan(45.938)
    expect(estimateTextWidth('100.0%', 12)).toBeGreaterThanOrEqual(45.938 - 0.05)
    // "65.1" at 11 px: 20.4 px drawn; 0.6 said 26.4 — six pixels of phantom collision.
    expect(flat('65.1', 11) - 20.359).toBeGreaterThan(5)
    expect(estimateTextWidth('65.1', 11) - 20.359).toBeLessThan(0.5)
  })

  it('reads a weight between the measured ones as the nearest measured one', () => {
    expect(estimateTextWidth('Washington', 12, 650)).toBe(estimateTextWidth('Washington', 12, 700))
    expect(estimateTextWidth('Washington', 12, 549)).toBe(estimateTextWidth('Washington', 12, 500))
    expect(estimateTextWidth('Washington', 12, 300)).toBe(estimateTextWidth('Washington', 12, 400))
  })

  it('scales linearly with the font size', () => {
    expect(estimateTextWidth('Lincoln', 24)).toBeCloseTo(2 * estimateTextWidth('Lincoln', 12), 9)
  })

  it('is zero for an empty string', () => {
    expect(estimateTextWidth('', 12)).toBe(0)
  })

  /** An accented letter that decomposes reads as its base letter (measured same or wider). */
  it('reads a decomposable accented letter as its base letter', () => {
    expect(estimateTextWidth('ő', 12)).toBe(estimateTextWidth('o', 12)) // ő, Latin Extended-A
    expect(estimateTextWidth('é', 12)).toBe(estimateTextWidth('e', 12)) // e + combining acute
  })

  /**
   * Characters the bundled font does not draw fall back to a system font whose width
   * varies by platform, so they take deliberately wide widths. Counted by CODE POINT:
   * an astral emoji is one character, not two (#687's rule).
   */
  it('gives characters outside the font a deliberately wide width, per code point', () => {
    expect(estimateTextWidth('Ж', 10)).toBeCloseTo(FALLBACK_EM * 10, 9) // Cyrillic Ж
    expect(estimateTextWidth('学', 10)).toBeCloseTo(WIDE_EM * 10, 9) // CJK 学
    expect(estimateTextWidth('\u{1F600}', 10)).toBeCloseTo(EMOJI_EM * 10, 9) // astral emoji
    expect(estimateTextWidth('‍', 10)).toBe(0) // zero-width joiner
  })
})

describe('the line box', () => {
  it('is the font\'s measured ascent and descent (1.04 + 0.22 em)', () => {
    expect(LINE_ASCENT_EM).toBe(1.04)
    expect(LINE_DESCENT_EM).toBe(0.22)
    expect(lineHeight(12)).toBeCloseTo(15.12, 9)
  })

  /**
   * The box the browser itself reported for a live label — the first bar's "1.8%"
   * on the 44-bar chart at 928 px, drawn centred at x 88.468 on baseline 239.996:
   * `getBoundingClientRect()` gave left 74.91, top 228, right 102.33, bottom 243
   * (the browser snaps the line box to whole pixels; its right edge carries the
   * glyph's side bearing). The model's box must land within half a pixel vertically
   * and a third of a pixel horizontally — this is the box the audit probe reads.
   */
  it('matches the box the browser reported for a live label', () => {
    const { box } = positionLabel(estimateTextWidth('1.8%', 12), 12, {
      x: 88.468, y: 239.996 + LINE_DESCENT_EM * 12, side: 'above', offset: 0,
    })
    expect(Math.abs(box.top - 228)).toBeLessThan(0.5)
    expect(Math.abs(box.bottom - 243)).toBeLessThan(0.5)
    expect(Math.abs(box.left - 74.91)).toBeLessThan(0.34)
    expect(Math.abs(box.right - 102.33)).toBeLessThan(0.34)
  })
})

// ---------------------------------------------------------------------------
// The live charts' geometry: does the model see what the browser saw?
// ---------------------------------------------------------------------------

/** Today's VerticalBarChart label: centred on the bar, baseline 6 px above its top. */
function todaysLabelBoxes(repro: BarChartRepro): Box[] {
  return repro.bars.map(([text, left, top, right]) => {
    const cx = (left + right) / 2
    const baseline = top - 6
    const w = estimateTextWidth(text, repro.fontSize)
    return {
      left: cx - w / 2, right: cx + w / 2,
      top: baseline - LINE_ASCENT_EM * repro.fontSize,
      bottom: baseline + LINE_DESCENT_EM * repro.fontSize,
    }
  })
}

/** The audit probe's rule (`chart-collision-probe.js`): overlap by more than 1 px both ways. */
function probePairs(boxes: Box[]): number {
  let n = 0
  for (let i = 0; i < boxes.length; i++) {
    for (let j = i + 1; j < boxes.length; j++) {
      const a = boxes[i], b = boxes[j]
      const ox = Math.min(a.right, b.right) - Math.max(a.left, b.left)
      const oy = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top)
      if (ox > 1 && oy > 1) n++
    }
  }
  return n
}

describe('the measured repros', () => {
  it('are whole (a fixture that lost a row would pass any count)', () => {
    expect(BARS_44_AT_928.bars).toHaveLength(44)
    expect(BARS_44_AT_368.bars).toHaveLength(44)
    expect(GROUPED_9X3_AT_928.bars).toHaveLength(26)
    // Same labels, same order, at both widths.
    expect(BARS_44_AT_368.bars.map(b => b[0])).toEqual(BARS_44_AT_928.bars.map(b => b[0]))
    // Bars run left to right without overlapping (a transcription slip would not).
    for (const r of [BARS_44_AT_928, BARS_44_AT_368]) {
      for (let i = 1; i < r.bars.length; i++) expect(r.bars[i][1]).toBeGreaterThan(r.bars[i - 1][3])
    }
  })

  /**
   * 🔴 The model against the browser. Drawing today's labels with this module's
   * widths and line box reproduces Phase 0's probe counts on the live chart EXACTLY
   * — 43 overlapping pairs at 928 px, 166 at 368 px. (At 728 px the model finds 67
   * of the browser's 71: there the browser snaps boxes to whole pixels and four
   * pairs sit on the probe's 1-px threshold.)
   */
  it('reproduces the browser\'s overlap counts on today\'s 44-bar chart', () => {
    expect(probePairs(todaysLabelBoxes(BARS_44_AT_928))).toBe(43)
    expect(probePairs(todaysLabelBoxes(BARS_44_AT_368))).toBe(166)
  })
})

// ---------------------------------------------------------------------------
// One label: its box and how it is drawn
// ---------------------------------------------------------------------------

describe('positionLabel', () => {
  const W = 30
  const FS = 12
  const ASC = LINE_ASCENT_EM * FS
  const DESC = LINE_DESCENT_EM * FS

  it('puts an upright label above its point, centred, with the gap below it', () => {
    const { box, render } = positionLabel(W, FS, { x: 100, y: 200, side: 'above', offset: 4 })
    expect(box.bottom).toBeCloseTo(196, 9)
    expect(box.top).toBeCloseTo(196 - ASC - DESC, 9)
    expect(box.left).toBeCloseTo(85, 9)
    expect(box.right).toBeCloseTo(115, 9)
    expect(render).toEqual({ x: 100, y: box.top + ASC, textAnchor: 'middle' })
  })

  it('anchors a label beside its point on the side nearest the point', () => {
    const right = positionLabel(W, FS, { x: 100, y: 200, side: 'right', offset: 5 })
    expect(right.render.textAnchor).toBe('start')
    expect(right.render.x).toBe(105)
    expect(right.box.left).toBe(105)
    const left = positionLabel(W, FS, { x: 100, y: 200, side: 'left', offset: 5 })
    expect(left.render.textAnchor).toBe('end')
    expect(left.render.x).toBe(95)
    expect(left.box.right).toBe(95)
    // Beside a point, the line box is centred on it.
    expect((right.box.top + right.box.bottom) / 2).toBeCloseTo(200, 9)
  })

  it('puts a label below and centred on its point', () => {
    const { box } = positionLabel(W, FS, { x: 100, y: 200, side: 'below', offset: 3 })
    expect(box.top).toBe(203)
    expect((box.left + box.right) / 2).toBeCloseTo(100, 9)
    const c = positionLabel(W, FS, { x: 100, y: 200, side: 'centre' })
    expect((c.box.left + c.box.right) / 2).toBeCloseTo(100, 9)
    expect((c.box.top + c.box.bottom) / 2).toBeCloseTo(200, 9)
  })

  /**
   * 🔴 The turned label's box is checked against the ROTATION ITSELF, not against
   * the formula that produced it: take the upright glyph box the `<text>` would
   * occupy at its anchor, turn its corners by SVG's `rotate(-90, ax, ay)` — which
   * maps (px, py) to (ax + (py − ay), ay − (px − ax)) — and the result must be the
   * box the module reports. An error in the sign of the turn, or an anchor on the
   * wrong end, moves the drawn text off the judged box; this is where it shows.
   */
  it.each(['above', 'below', 'centre', 'right', 'left'] as const)(
    'a turned label %s its point is drawn exactly where its box is', side => {
      const { box, render } = positionLabel(W, FS, { x: 100, y: 200, side, offset: 4, orientation: 'turned' })
      expect(render.transform).toBe(`rotate(-90, ${render.x}, ${render.y})`)
      const { x: ax, y: ay, textAnchor } = render
      const startX = textAnchor === 'start' ? ax : textAnchor === 'end' ? ax - W : ax - W / 2
      const corners = [
        [startX, ay - ASC], [startX + W, ay - ASC], [startX, ay + DESC], [startX + W, ay + DESC],
      ].map(([px, py]) => [ax + (py - ay), ay - (px - ax)])
      const xs = corners.map(c => c[0])
      const ys = corners.map(c => c[1])
      expect(Math.min(...xs)).toBeCloseTo(box.left, 9)
      expect(Math.max(...xs)).toBeCloseTo(box.right, 9)
      expect(Math.min(...ys)).toBeCloseTo(box.top, 9)
      expect(Math.max(...ys)).toBeCloseTo(box.bottom, 9)
    })

  it('makes a turned label as wide as a line and as tall as its text', () => {
    const { box } = positionLabel(W, FS, { x: 100, y: 200, side: 'above', offset: 4, orientation: 'turned' })
    expect(box.right - box.left).toBeCloseTo(lineHeight(FS), 9)
    expect(box.bottom - box.top).toBeCloseTo(W, 9)
    expect(box.bottom).toBeCloseTo(196, 9)
    expect((box.left + box.right) / 2).toBeCloseTo(100, 9)
  })
})

// ---------------------------------------------------------------------------
// Boxes
// ---------------------------------------------------------------------------

describe('boxesOverlap / boxInside', () => {
  const a: Box = { left: 0, top: 0, right: 10, bottom: 10 }

  it('needs both axes', () => {
    expect(boxesOverlap(a, { left: 5, top: 20, right: 15, bottom: 30 })).toBe(false) // shares x only
    expect(boxesOverlap(a, { left: 20, top: 5, right: 30, bottom: 15 })).toBe(false) // shares y only
    expect(boxesOverlap(a, { left: 5, top: 5, right: 15, bottom: 15 })).toBe(true)
  })

  it('does not count boxes that only touch, and a gap widens the test on both axes', () => {
    const right: Box = { left: 12, top: 0, right: 20, bottom: 10 }
    const below: Box = { left: 0, top: 12, right: 10, bottom: 20 }
    expect(boxesOverlap(a, { left: 10, top: 0, right: 20, bottom: 10 })).toBe(false)
    expect(boxesOverlap(a, right, 2)).toBe(false) // exactly the gap apart
    expect(boxesOverlap(a, right, 2.5)).toBe(true)
    expect(boxesOverlap(a, below, 2.5)).toBe(true)
  })

  it('knows inside from outside, with a half-pixel tolerance', () => {
    expect(boxInside({ left: 1, top: 1, right: 9, bottom: 9 }, a)).toBe(true)
    expect(boxInside({ left: -0.4, top: 0, right: 10.4, bottom: 10 }, a)).toBe(true)
    expect(boxInside({ left: -1, top: 0, right: 10, bottom: 10 }, a)).toBe(false)
    expect(boxInside({ left: 0, top: 0, right: 10, bottom: 11 }, a)).toBe(false)
  })

})

describe('textBoxAt — the box of text a chart draws by its own rule, kept clear as a mark', () => {
  // G1 (2026-12-09): the dumbbell passes its reference line's value and each dot's "n=" through this
  // as marks, and no test read the box — shifted by half its width, it still passed every test.
  // Oracle: SVG's `text-anchor` (the box starts, ends or is centred at x) and the font's measured
  // line box (1.04 em above the baseline, 0.22 below).
  it.each([
    ['start', 100, 130],
    ['middle', 85, 115],
    ['end', 70, 100],
  ] as const)('anchored at its %s: from %i to %i px, on the font’s line box', (anchor, left, right) => {
    const box = textBoxAt(30, 10, 100, 50, anchor)
    expect(box.left).toBeCloseTo(left, 9)
    expect(box.right).toBeCloseTo(right, 9)
    expect(box.top).toBeCloseTo(50 - 10.4, 9)
    expect(box.bottom).toBeCloseTo(50 + 2.2, 9)
  })

  it('is the box `positionLabel` judged, for the attributes it hands the renderer', () => {
    for (const side of ['above', 'below', 'right', 'left', 'centre'] as const) {
      const { box, render } = positionLabel(30, 10, { x: 100, y: 50, side, offset: 4 })
      const again = textBoxAt(30, 10, render.x, render.y, render.textAnchor)
      for (const k of ['left', 'right', 'top', 'bottom'] as const) expect(again[k], `${side} ${k}`).toBeCloseTo(box[k], 9)
    }
  })
})

describe('truncateToWidth', () => {
  // Every character 10 px wide, the ellipsis included, so the arithmetic is the oracle.
  const tens = (text: string) => Array.from(text).length * 10

  it('returns a text that fits unchanged, even at exactly its width', () => {
    expect(truncateToWidth('Lincoln', 70, 12, 400, tens)).toBe('Lincoln')
    expect(truncateToWidth('Lincoln', 200, 12)).toBe('Lincoln')
  })

  it('keeps the longest prefix whose ellipsis still fits', () => {
    // 'Maple Ridge' is 110 px; at 60 px, five characters (50) plus "…" (10) fit, six do not
    expect(truncateToWidth('Maple Ridge', 60, 12, 400, tens)).toBe('Maple…')
    expect(truncateToWidth('Maple Ridge', 69, 12, 400, tens)).toBe('Maple…')
    expect(truncateToWidth('Maple Ridge', 70, 12, 400, tens)).toBe('Maple…') // "Maple " + "…": the space is trimmed
    expect(truncateToWidth('Maple Ridge', 80, 12, 400, tens)).toBe('Maple R…')
  })

  it('cuts at a code point, never inside an astral character', () => {
    expect(truncateToWidth('😀😀😀😀', 30, 12, 400, tens)).toBe('😀😀…')
  })

  it('returns the ellipsis alone when nothing else fits', () => {
    expect(truncateToWidth('Washington', 5, 12, 400, tens)).toBe('…')
  })

  it('uses the measured font by default: a real name fits the width the table gives it', () => {
    const name = 'Student Assessments: Post_Score'
    const w = estimateTextWidth(name, 12, 600)
    expect(truncateToWidth(name, w, 12, 600)).toBe(name)
    const cut = truncateToWidth(name, w - 1, 12, 600)
    expect(cut.endsWith('…')).toBe(true)
    expect(estimateTextWidth(cut, 12, 600)).toBeLessThanOrEqual(w - 1)
  })
})

// ---------------------------------------------------------------------------
// Placing many labels
// ---------------------------------------------------------------------------

/** A measurer that makes every character exactly 10 px wide, so sizes are obvious. */
const tenPx = (text: string) => text.length * 10
const above = (x: number, extra: Partial<LabelPosition> = {}): LabelPosition => ({ x, y: 100, side: 'above', offset: 2, ...extra })
const req = (key: string, x: number, extra: Partial<LabelRequest> = {}): LabelRequest =>
  ({ key, text: 'abc', fontSize: 10, positions: [above(x)], ...extra })

describe('placeLabels', () => {
  it('keeps the HIGHER-priority label of a colliding pair, wherever it sits in the list', () => {
    const labels = [req('low', 100, { priority: 1 }), req('high', 110, { priority: 5 })]
    const layout = placeLabels({ labels, measure: tenPx })
    expect(layout.labels.map(l => [l.key, l.shown])).toEqual([['low', false], ['high', true]])
    expect(layout).toMatchObject({ shown: 1, hidden: 1, total: 2 })
  })

  it('breaks a priority tie by the order given, and reports in the order given', () => {
    const layout = placeLabels({ labels: [req('first', 100), req('second', 110)], measure: tenPx })
    expect(layout.labels.map(l => l.key)).toEqual(['first', 'second'])
    expect(layout.labels.map(l => l.shown)).toEqual([true, false])
  })

  it('climbs the ladder: a blocked first rung falls to the next, and says which', () => {
    const labels = [
      req('a', 100),
      req('b', 110, { positions: [above(110), above(110, { orientation: 'turned' })] }),
    ]
    const layout = placeLabels({ labels, measure: tenPx, gap: 0 })
    // a: upright, 30 wide centred on 100 → [85, 115]. b upright would be [95, 125]: taken.
    // b turned is one line wide (12.6 at 10 px) centred on 110 → [103.7, 116.3]: still on a.
    expect(layout.labels[1].shown).toBe(false)
    const moved = placeLabels({
      labels: [labels[0], { ...labels[1], positions: [above(130), above(125, { orientation: 'turned' })] }],
      measure: tenPx, gap: 0,
    })
    // b upright at 130 → [115, 145] touches a at 115 (not an overlap) → shown on rung 0.
    expect(moved.labels[1]).toMatchObject({ shown: true, rung: 0, orientation: 'upright' })
    const turned = placeLabels({
      labels: [labels[0], { ...labels[1], positions: [above(125), above(125, { orientation: 'turned' })] }],
      measure: tenPx, gap: 0,
    })
    // b upright at 125 → [110, 140]: on a. Turned at 125 → [118.7, 131.3]: clear.
    expect(turned.labels[1]).toMatchObject({ shown: true, rung: 1, orientation: 'turned' })
    expect(turned.labels[1].render?.transform).toMatch(/^rotate\(-90, /)
  })

  it('does not let a label sit on a mark — unless the mark is its own', () => {
    const bar: Mark = { left: 95, top: 85, right: 105, bottom: 100 }
    const onIt = req('x', 100, { positions: [{ x: 100, y: 92, side: 'centre' }] })
    expect(placeLabels({ labels: [onIt], marks: [bar], measure: tenPx }).labels[0].shown).toBe(false)
    expect(placeLabels({ labels: [onIt], marks: [{ ...bar, owner: 'x' }], measure: tenPx }).labels[0].shown).toBe(true)
  })

  it('keeps every label inside the bounds, and inside its own `within`', () => {
    const bounds: Box = { left: 0, top: 0, right: 200, bottom: 200 }
    const nearEdge = req('edge', 190) // [175, 205] crosses the right edge
    expect(placeLabels({ labels: [nearEdge], bounds, measure: tenPx }).labels[0].shown).toBe(false)
    const bar: Box = { left: 80, top: 50, right: 120, bottom: 100 }
    const inside = (w: Box) => req('in', 100, { positions: [{ x: 100, y: 75, side: 'centre', within: w }] })
    expect(placeLabels({ labels: [inside(bar)], measure: tenPx }).labels[0].shown).toBe(true) // 30 fits 40
    expect(placeLabels({ labels: [inside({ ...bar, left: 90, right: 110 })], measure: tenPx }).labels[0].shown).toBe(false)
  })

  it('hides a label with no positions, and counts it', () => {
    const layout = placeLabels({ labels: [req('none', 0, { positions: [] })], measure: tenPx })
    expect(layout).toMatchObject({ shown: 0, hidden: 1, total: 1 })
    expect(layout.labels[0]).toMatchObject({ shown: false, rung: -1, box: null, render: null })
  })

  it('measures with the injected measurer, in the requested weight', () => {
    const seen: Array<[string, number, number]> = []
    placeLabels({
      labels: [req('a', 100, { fontWeight: 600 }), req('b', 300)],
      measure: (t, s, w) => { seen.push([t, s, w]); return 10 },
    })
    expect(seen).toEqual([['abc', 10, 600], ['abc', 10, 400]])
  })

  it('in `shared` mode uses one rung for every label — the one that shows the most', () => {
    const two = (x: number, key: string) => req(key, x, { positions: [above(x), above(x, { orientation: 'turned' })] })
    // Per label: a upright [85, 115]; b upright [110, 140] is on a, turned [118.7, 131.3]
    // clears it by the gap; c upright [135, 165] clears b. Upright, turned, upright.
    // Shared: all upright shows two (b is on a); all turned shows three.
    const labels = [two(100, 'a'), two(125, 'b'), two(150, 'c')]
    const perLabel = placeLabels({ labels, measure: tenPx })
    expect(new Set(perLabel.labels.filter(l => l.shown).map(l => l.orientation))).toEqual(new Set(['upright', 'turned']))
    const shared = placeLabels({ labels, measure: tenPx, ladder: 'shared' })
    expect(shared.labels.every(l => l.shown && l.orientation === 'turned')).toBe(true)
  })

  it('in `shared` mode keeps the earlier rung on a tie', () => {
    const labels = [req('a', 100, { positions: [above(100), above(100, { orientation: 'turned' })] })]
    expect(placeLabels({ labels, measure: tenPx, ladder: 'shared' }).labels[0].rung).toBe(0)
  })

  /**
   * D1 (2026-12-07d): the chart's rung for every label, and the exception where it
   * cannot hold one — the live case was a 100 % bar touching the plot's top, with no
   * room for a turned label and room for an upright one.
   *
   * Two runs of three labels 25 px apart (upright, each 30 wide, the middle one lands
   * on its left neighbour; turned, each 12.6 wide, all clear), and `tall` near the top
   * edge: upright its box is [5.4, 18] — inside; turned it is 30 tall from 18 up to
   * −12 — outside. Upright shows 2 + 2 + 1 = 5, turned 3 + 3 + 0 = 6, so the chart's
   * rung is turned.
   */
  describe('`together` mode', () => {
    const two = (x: number, key: string, y = 100) =>
      req(key, x, { positions: [above(x, { y }), above(x, { y, orientation: 'turned' })] })
    const labels = [
      two(100, 'a'), two(125, 'b'), two(150, 'c'),
      two(400, 'd'), two(425, 'e'), two(450, 'f'),
      two(200, 'tall', 20),
    ]
    const bounds: Box = { left: 0, top: 0, right: 1000, bottom: 200 }

    it('`shared` loses the label its rung cannot hold', () => {
      const shared = placeLabels({ labels, bounds, measure: tenPx, ladder: 'shared' })
      expect(shared.shown).toBe(6)
      expect(shared.labels.find(l => l.key === 'tall')!.shown).toBe(false)
    })

    it('keeps it on another rung of its own ladder, and every other label on the chart’s rung', () => {
      const together = placeLabels({ labels, bounds, measure: tenPx, ladder: 'together' })
      expect(together).toMatchObject({ shown: 7, hidden: 0, total: 7 })
      const tall = together.labels.find(l => l.key === 'tall')!
      expect(tall).toMatchObject({ shown: true, orientation: 'upright', rung: 0 })
      for (const l of together.labels.filter(l => l.key !== 'tall')) {
        expect(l).toMatchObject({ shown: true, orientation: 'turned', rung: 1 })
      }
    })

    it('shows as many labels as `per-label` here without its mix of orientations', () => {
      const perLabel = placeLabels({ labels, bounds, measure: tenPx })
      // per label, b and e cannot go upright (on a / d), go turned, and c and f stay upright: 7 —
      // the count can tie; what differs is the mix, which `together` avoids.
      expect(new Set(perLabel.labels.filter(l => l.shown).map(l => l.orientation))).toEqual(new Set(['upright', 'turned']))
      const together = placeLabels({ labels, bounds, measure: tenPx, ladder: 'together' })
      expect(together.shown).toBeGreaterThanOrEqual(perLabel.shown)
    })
  })
})

// ---------------------------------------------------------------------------
// The measured repros, placed
// ---------------------------------------------------------------------------

/**
 * Each bar's value label: upright where today's sits (baseline 6 px above the bar,
 * i.e. the line box 3.36 px above it), else turned, starting 3 px above the bar.
 * The bars are marks, each owned by its own label.
 */
function barLayout(repro: BarChartRepro, ladder: 'per-label' | 'shared' | 'together', priority?: (value: number) => number) {
  const offsetUpright = 6 - LINE_DESCENT_EM * repro.fontSize
  const labels: LabelRequest[] = repro.bars.map(([text, left, top, right], i) => {
    const cx = (left + right) / 2
    return {
      key: i, text, fontSize: repro.fontSize,
      priority: priority?.(parseFloat(text)),
      positions: [
        { x: cx, y: top, side: 'above', offset: offsetUpright },
        { x: cx, y: top, side: 'above', offset: 3, orientation: 'turned' },
      ],
    }
  })
  const marks: Mark[] = repro.bars.map(([, left, top, right, bottom], i) => ({ left, top, right, bottom, owner: i }))
  const bounds: Box = { left: 0, top: 0, right: repro.svg.width, bottom: repro.plot.bottom }
  return { layout: placeLabels({ labels, marks, bounds, ladder }), marks, bounds }
}

/** What every layout must satisfy, whatever it chose: the oracle for "legible". */
function expectLegible(layout: ReturnType<typeof placeLabels>, marks: Mark[], bounds: Box) {
  const shown = layout.labels.filter(l => l.shown)
  for (let i = 0; i < shown.length; i++) {
    expect(boxInside(shown[i].box!, bounds)).toBe(true)
    for (const m of marks) if (m.owner !== shown[i].key) expect(boxesOverlap(shown[i].box!, m)).toBe(false)
    for (let j = i + 1; j < shown.length; j++) expect(boxesOverlap(shown[i].box!, shown[j].box!)).toBe(false)
  }
  expect(layout.shown + layout.hidden).toBe(layout.total)
}

describe('placeLabels on the measured repros', () => {
  /**
   * #1911 (a) at 928 px: 44 bars at an 18.82-px pitch. An upright "0.9%" is 31 px
   * wide, so upright labels must thin out; turned, each is one line wide (15.12 px),
   * centred on its 16.94-px bar, leaving 3.7 px to the next label and 2.8 px to the
   * next bar — so every label fits turned (the arithmetic scoping §6b predicted and
   * Phase 0 checked at this width).
   */
  it('44 bars at 928 px: every label fits once turned, and none fits everywhere upright', () => {
    const shared = barLayout(BARS_44_AT_928, 'shared')
    expect(shared.layout.shown).toBe(44)
    expect(shared.layout.labels.every(l => l.orientation === 'turned')).toBe(true)
    expectLegible(shared.layout, shared.marks, shared.bounds)

    const perLabel = barLayout(BARS_44_AT_928, 'per-label')
    expect(perLabel.layout.labels.some(l => l.orientation === 'upright')).toBe(true)
    expectLegible(perLabel.layout, perLabel.marks, perLabel.bounds)
  })

  /**
   * At 368 px the pitch is 6.09 px, under a turned label's 15.12 — so labels MUST
   * be thinned (at most one in three can stand side by side), and the layout says
   * how many it hid. Whatever it keeps must be legible.
   */
  it('44 bars at 368 px: thins the labels, counts what it hid, and keeps the rest legible', () => {
    const { layout, marks, bounds } = barLayout(BARS_44_AT_368, 'shared')
    expect(layout.hidden).toBeGreaterThan(0)
    expect(layout.shown).toBeLessThanOrEqual(Math.ceil(44 / 3))
    expect(layout.shown).toBeGreaterThan(0)
    expectLegible(layout, marks, bounds)
  })

  /**
   * With priority by value, the two tallest bars (5.5 %) are placed first; each
   * stands above every neighbouring bar, so nothing can block its label.
   */
  it('44 bars at 368 px, by value: the tallest bars keep their labels', () => {
    const { layout } = barLayout(BARS_44_AT_368, 'shared', v => v)
    const tallest = BARS_44_AT_368.bars.map((b, i) => [b[0], i] as const).filter(([t]) => t === '5.5%').map(([, i]) => i)
    expect(tallest).toHaveLength(2)
    for (const i of tallest) expect(layout.labels[i].shown).toBe(true)
  })

  it('is deterministic: the same chart lays out the same way twice (exports must reproduce)', () => {
    expect(barLayout(BARS_44_AT_368, 'shared').layout).toEqual(barLayout(BARS_44_AT_368, 'shared').layout)
  })

  /**
   * #1911 (b): grouped bars at 928 px — 24-px bars at a 28-px pitch, labels like
   * "12.5%" 34 px wide upright (Phase 0: 17 overlapping pairs). Turned, 15.12 + 2 px
   * of gap fits the pitch, so all 26 fit.
   */
  it('9 × 3 grouped bars at 928 px: every label fits once turned', () => {
    const { layout, marks, bounds } = barLayout(GROUPED_9X3_AT_928, 'shared')
    expect(layout.shown).toBe(26)
    expect(layout.labels.every(l => l.orientation === 'turned')).toBe(true)
    expectLegible(layout, marks, bounds)
  })

  /**
   * D1's rule on the live geometry (the counts are the browser's, from Phase 2's
   * sweep of the prototype, 2026-12-07d): 44 of 44 turned at 928 px; at 368 px it
   * thins (the browser showed 9) and stays legible.
   */
  it('`together`, by value: 44 of 44 turned at 928 px; thinned and legible at 368 px', () => {
    const at928 = barLayout(BARS_44_AT_928, 'together', v => v)
    expect(at928.layout.shown).toBe(44)
    expect(at928.layout.labels.every(l => l.orientation === 'turned')).toBe(true)
    expectLegible(at928.layout, at928.marks, at928.bounds)
    const at368 = barLayout(BARS_44_AT_368, 'together', v => v)
    expect(at368.layout.shown).toBeGreaterThan(0)
    expect(at368.layout.shown).toBeLessThan(44)
    expectLegible(at368.layout, at368.marks, at368.bounds)
  })
})
