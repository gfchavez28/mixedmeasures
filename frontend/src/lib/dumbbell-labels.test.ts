import { describe, it, expect } from 'vitest'
import { dotLabelKey, dotLabelRequests, dotMarks, DOT_LABEL_FONT_WEIGHT, DOT_LABEL_GAP, DOT_LABEL_OFFSET } from './dumbbell-labels'
import { type Box, type Mark, boxesOverlap, estimateTextWidth, placeLabels } from './chart-text-layout'

/**
 * The one-line dumbbell's value labels (#787, #1889, #1431) — since D2 (2026-12-07e) the
 * row a dumbbell draws for two groups without intervals, or for one group; more groups
 * take lanes (`dumbbell-lanes.test.ts`).
 *
 * ⚠️ **The two labels below are the MEASURED #787 repro's**, not invented ones: "65.1" and
 * "66.5" at 11 px, weight 600 — 21.188 and 23.812 px as SVG text in Chrome. Two centred
 * labels need half of each plus `DOT_LABEL_GAP` (3) between their centres: 25.5 px.
 */
const BASE = { row: 1, baseY: 68, dotRadius: 6, fontSize: 11, plotLeft: 0, plotRight: 1000 }

function place(params: {
  texts: string[]; values: number[]; pixelXs: number[]; jitterOffsets: number[]
  marks?: Mark[]; bounds?: Box; row?: number; baseY?: number
}) {
  const geometry = { ...BASE, ...params }
  return placeLabels({
    labels: dotLabelRequests(geometry),
    marks: [...dotMarks(geometry), ...(params.marks ?? [])],
    bounds: params.bounds,
    gap: DOT_LABEL_GAP,
  })
}

describe('the label box width', () => {
  /**
   * Calibration, not arithmetic: "66.5" at 11 px in the weight the dumbbell draws
   * (600) measured 23.812 px as SVG text in Chrome (2026-12-07c). The box must not be
   * narrower than the glyphs, and the shared estimate errs at most 9 % wide.
   */
  it('lands on the measured width of a four-character label, in the weight drawn', () => {
    const [l] = place({ texts: ['66.5'], values: [66.5], pixelXs: [300], jitterOffsets: [0] }).labels
    const w = l.box!.right - l.box!.left
    expect(w).toBeGreaterThanOrEqual(23.812 - 0.05)
    expect(w).toBeLessThanOrEqual(23.812 * 1.09)
  })

  it('measures in the weight the chart draws, not the regular one', () => {
    const [r] = dotLabelRequests({ ...BASE, texts: ['100.0%'], values: [100], pixelXs: [300], jitterOffsets: [0] })
    expect(r.fontWeight).toBe(DOT_LABEL_FONT_WEIGHT)
    expect(estimateTextWidth('100.0%', 11, DOT_LABEL_FONT_WEIGHT)).toBeGreaterThan(estimateTextWidth('100.0%', 11, 400))
  })
})

describe('two labels on one line (#787)', () => {
  const pair = (apart: number, values = [65.1, 66.5]) => place({
    texts: values.map(v => v.toFixed(1)), values, pixelXs: [300, 300 + apart], jitterOffsets: [0, 0],
  })

  /**
   * The decision boundary, pinned on both sides: at 26 px apart both labels sit above
   * their dots; at 25 they would meet, so the larger keeps its place and the other
   * moves below its own dot — both still printed (#787 hid BOTH, and before it #428(c)
   * printed `65.5665.7.4`). The dots are 19–26 px apart here, past the 12 px at which
   * they would jitter: the dots alone never see this.
   */
  it('keeps both above at 26 px apart, and moves the smaller below at 25', () => {
    expect(pair(26).labels.map(l => l.rung)).toEqual([0, 0])
    const near = pair(25)
    expect(near.labels.map(l => l.shown)).toEqual([true, true])
    expect(near.labels.map(l => l.rung)).toEqual([1, 0]) // "65.1" below, "66.5" above
    expect(boxesOverlap(near.labels[0].box!, near.labels[1].box!, DOT_LABEL_GAP)).toBe(false)
  })

  /** A rule the decision states needs a test where it ALONE decides (the 12-07d lesson). */
  it('gives the larger value the first place whichever comes first', () => {
    expect(pair(25, [66.5, 65.1]).labels.map(l => l.rung)).toEqual([0, 1])
    expect(pair(25, [65.1, 66.5]).labels.map(l => l.rung)).toEqual([1, 0])
  })

  /**
   * ⚠️ The case an x-only test would get wrong: two labels sharing an x-range on
   * different lines read fine. A jittered pair labels its upper dot above and its lower
   * dot below, and both stay.
   */
  it('shows both labels of a jittered pair, the upper above and the lower below', () => {
    const p = place({ texts: ['65.1', '66.5'], values: [65.1, 66.5], pixelXs: [300, 302], jitterOffsets: [-5, 5] })
    expect(p.labels.map(l => l.shown)).toEqual([true, true])
    expect(p.labels[0].box!.bottom).toBeLessThanOrEqual(68 - 5 - 6 - DOT_LABEL_OFFSET + 1e-9)
    expect(p.labels[1].box!.top).toBeGreaterThanOrEqual(68 + 5 + 6 + DOT_LABEL_OFFSET - 1e-9)
  })

  it('counts what it could not place, so the chart can say so', () => {
    // Below is out of bounds for both, so at 25 px apart only one label can stand.
    const p = place({
      texts: ['65.1', '66.5'], values: [65.1, 66.5], pixelXs: [300, 325], jitterOffsets: [0, 0],
      bounds: { left: 0, top: 0, right: 1000, bottom: 68 + 6 },
    })
    expect(p.labels.map(l => l.shown)).toEqual([false, true])
    expect([p.shown, p.total]).toEqual([1, 2])
  })
})

describe('labels against the chart\'s marks', () => {
  it('never counts a label\'s own dot, and always another\'s', () => {
    const geometry = { ...BASE, pixelXs: [300], jitterOffsets: [0] }
    const own = dotMarks(geometry)[0]
    expect(own.owner).toBe(dotLabelKey(1, 0))
    // A tall mark under the label, owned by the label: no collision. Unowned: it must move.
    const tall = { left: 290, top: 0, right: 310, bottom: 300 }
    expect(place({ texts: ['66.5'], values: [66.5], pixelXs: [300], jitterOffsets: [0], marks: [{ ...tall, owner: own.owner }] })
      .labels[0].shown).toBe(true)
    expect(place({ texts: ['66.5'], values: [66.5], pixelXs: [300], jitterOffsets: [0], marks: [tall] })
      .labels[0].shown).toBe(false)
  })

  /**
   * #1431's mark and a row's name live in the gutter left of the plot. A dot at the
   * axis's start would centre its label half in that gutter; the label slides right
   * until it clears the plot's edge, and stays over its dot.
   */
  it('keeps a label at the axis\'s start inside the plot', () => {
    const [r] = dotLabelRequests({ ...BASE, plotLeft: 220, texts: ['0.0%'], values: [0], pixelXs: [220], jitterOffsets: [0] })
    const p = placeLabels({ labels: [r] })
    const box = p.labels[0].box!
    expect(box.left).toBeGreaterThanOrEqual(220 - 1e-9)
    expect(box.left).toBeLessThan(220 + 6) // still over its own dot (220 ± 6)
    // …and at the right edge, inward the other way
    const [q] = dotLabelRequests({ ...BASE, plotRight: 650, texts: ['100.0%'], values: [100], pixelXs: [650], jitterOffsets: [0] })
    expect(placeLabels({ labels: [q] }).labels[0].box!.right).toBeLessThanOrEqual(650 + 1e-9)
  })

  it('keys every label by its row and dot, so two rows never share a key', () => {
    const a = dotLabelRequests({ ...BASE, row: 7, texts: ['1', '2'], values: [1, 2], pixelXs: [0, 50], jitterOffsets: [0, 0] })
    const b = dotLabelRequests({ ...BASE, row: 8, texts: ['1', '2'], values: [1, 2], pixelXs: [0, 50], jitterOffsets: [0, 0] })
    expect(new Set([...a, ...b].map(r => r.key)).size).toBe(4)
  })

  /** A dot's box is the marker's: 12 × 12 for the 6-px radius the chart draws (measured). */
  it('boxes each dot as the 12 × 12 marker the chart draws, at its jittered height', () => {
    const [m] = dotMarks({ ...BASE, pixelXs: [548], jitterOffsets: [5] })
    expect([m.right - m.left, m.bottom - m.top]).toEqual([12, 12])
    expect([(m.left + m.right) / 2, (m.top + m.bottom) / 2]).toEqual([548, 73])
  })
})
