import { describe, it, expect } from 'vitest'
import {
  dumbbellUsesLanes, headerHeight, laneHeight, laneNText, layoutLanes, valueCellWidth, valueColumnMargin,
  LANE_BLOCK_GAP, LANE_TOP_PADDING, MIN_RIGHT_MARGIN, VALUE_COLUMN_GAP, VALUE_COLUMN_INSET,
} from './dumbbell-lanes'
import { estimateTextWidth, lineHeight, LINE_ASCENT_EM, LINE_DESCENT_EM } from './chart-text-layout'

/**
 * The dumbbell's lanes (#1889; D2, decided 2026-12-07e: *"Yes that works for D2"*).
 */
describe('D2: when a dumbbell gives each group a lane', () => {
  /** The decision, as a table — every cell of it, so no edit can move one boundary silently. */
  it('lanes from three groups, and at two when intervals are drawn', () => {
    const table = [0, 1, 2, 3, 4, 9].map(g => [g, dumbbellUsesLanes(g, false), dumbbellUsesLanes(g, true)])
    expect(table).toEqual([
      [0, false, false],
      [1, false, false], // one group: a dot (and its interval) per row
      [2, false, true],  // the classic dumbbell keeps its line; with intervals, both would share it
      [3, true, true],
      [4, true, true],
      [9, true, true],
    ])
  })
})

describe('lane geometry', () => {
  const F = { labelFontSize: 12, valueFontSize: 12, dotRadius: 6 }

  it('is 22 px a lane at the default 12-px text, as the D2 pictures drew it', () => {
    expect(laneHeight(F)).toBe(22)
  })

  /** A lane must hold its tallest content at any size the formatting allows, or lanes overlap. */
  it('never makes a lane shorter than a name, a value or a dot', () => {
    for (const labelFontSize of [9, 12, 16, 20]) {
      for (const valueFontSize of [9, 12, 18]) {
        for (const dotRadius of [3, 6, 12]) {
          const h = laneHeight({ labelFontSize, valueFontSize, dotRadius })
          expect(h).toBeGreaterThanOrEqual(lineHeight(labelFontSize) + 2)
          expect(h).toBeGreaterThanOrEqual(lineHeight(valueFontSize) + 2)
          expect(h).toBeGreaterThanOrEqual(2 * dotRadius + 2)
        }
      }
    }
  })

  it('stacks blocks top to bottom: header, then lanes one lane-height apart, then a gap', () => {
    const L = layoutLanes([9, 3, 1], F)
    const h = laneHeight(F)
    expect(L.plotTop).toBe(LANE_TOP_PADDING)
    expect(L.blocks.map(b => b.laneYs.length)).toEqual([9, 3, 1])
    for (const [i, b] of L.blocks.entries()) {
      expect(b.lanesTop - b.top).toBe(headerHeight(F))
      b.laneYs.forEach((y, k) => expect(y).toBeCloseTo(b.lanesTop + k * h + h / 2, 9))
      expect(b.bottom).toBe(b.lanesTop + b.laneYs.length * h)
      if (i > 0) expect(b.top).toBe(L.blocks[i - 1].bottom + LANE_BLOCK_GAP)
    }
    expect(L.plotBottom).toBeGreaterThan(L.blocks[2].bottom)
  })

  /** The header's line box sits wholly inside its block, above the first lane's line box. */
  it('keeps the header clear of the block above and of its own first lane', () => {
    for (const labelFontSize of [10, 12, 16]) {
      const f = { ...F, labelFontSize }
      const [b, c] = layoutLanes([2, 2], f).blocks
      for (const block of [b, c]) {
        const headerTop = block.headerBaseline - LINE_ASCENT_EM * labelFontSize
        const headerBottom = block.headerBaseline + LINE_DESCENT_EM * labelFontSize
        const firstLaneTop = block.laneYs[0] - lineHeight(labelFontSize) / 2
        expect(headerTop).toBeGreaterThanOrEqual(block.top)
        expect(headerBottom).toBeLessThan(firstLaneTop)
      }
    }
  })

  it('measures 3 × 9 schools at 748 px tall with its axis, as the D2 sheet showed', () => {
    // 24 top + 3 × (23 header + 9 × 22) + 2 × 10 gaps + 4 to the axis + 40 below = 748
    expect(layoutLanes([9, 9, 9], F).plotBottom + 40).toBe(748)
  })
})

describe('the value column', () => {
  it('is as wide as the widest value with its gaps, never narrower than the one-line margin', () => {
    expect(valueColumnMargin([])).toBe(MIN_RIGHT_MARGIN)
    expect(valueColumnMargin([10])).toBe(MIN_RIGHT_MARGIN)
    const w = estimateTextWidth('12345.6%', 12, 600)
    expect(valueColumnMargin([w, 10])).toBe(Math.ceil(w + VALUE_COLUMN_GAP + VALUE_COLUMN_INSET))
  })

  it('widens a cell by its n, drawn two sizes smaller', () => {
    const v = estimateTextWidth('73.7', 12, 600)
    expect(valueCellWidth('73.7', null, 12, 600)).toBeCloseTo(v, 9)
    expect(valueCellWidth('73.7', 'n=15', 12, 600)).toBeCloseTo(v + estimateTextWidth(' n=15', 10, 400), 9)
  })

  it('prints a lane\'s n by the one-line chart\'s rule: all, or only where it differs', () => {
    const dot = { groupValue: 'Lincoln', n: 15 }
    expect(laneNText(dot, { showVariableN: 'off', chartN: 12 })).toBeNull()
    expect(laneNText(dot, { showVariableN: 'all' })).toBe('n=15')
    expect(laneNText(dot, { showVariableN: 'differing', chartN: 15 })).toBeNull()
    expect(laneNText(dot, { showVariableN: 'differing', chartN: 12 })).toBe('n=15')
    // the group's own n wins over the chart's
    expect(laneNText(dot, { showVariableN: 'differing', groupNs: { Lincoln: 15 }, chartN: 12 })).toBeNull()
    expect(laneNText(dot, { showVariableN: 'differing' })).toBeNull() // nothing to differ from
  })
})
