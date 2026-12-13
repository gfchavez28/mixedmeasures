/**
 * #1932 — the dumbbell's axis takes only as many ticks as its plot's width holds
 * (`lib/dumbbell-ticks.ts`). Each case gives the rule a plot where it alone decides; the
 * "do the labels meet" oracle here is the labels' own boxes at the axis font (11 px, the
 * default axis size less one), computed beside the rule rather than through it.
 */
import { describe, it, expect } from 'vitest'
import { linearDumbbellTicks, logDumbbellTicks } from './dumbbell-ticks'
import { estimateTextWidth } from './chart-text-layout'

const FONT = 11
const linear = (xMin: number, xMax: number, plot: number) => (v: number) => ((v - xMin) / (xMax - xMin)) * plot
const log = (xMin: number, xMax: number, plot: number) => (v: number) =>
  ((Math.log10(v) - Math.log10(xMin)) / (Math.log10(xMax) - Math.log10(xMin))) * plot

/** Neighbouring labels' boxes overlap (no gap required). */
function boxesMeet(ticks: number[], x: (v: number) => number, label: (v: number) => string): boolean {
  return ticks.slice(1).some((t, i) => {
    const a = ticks[i]
    const halfA = estimateTextWidth(label(a), FONT) / 2
    const halfB = estimateTextWidth(label(t), FONT) / 2
    return x(a) + halfA > x(t) - halfB
  })
}

const pct = (t: number) => `${t}%`
const plain = (t: number) => `${t}`

describe('linearDumbbellTicks', () => {
  it('keeps the old ticks wherever they already fit: 0–100 % in a 430-px plot (the 700-px chart)', () => {
    expect(linearDumbbellTicks({ xMin: 0, xMax: 100, x: linear(0, 100, 430), label: pct, fontSize: FONT })).toEqual([0, 20, 40, 60, 80, 100])
  })

  it('thins 0–100 % in a 150-px plot (a 640 window) until no two labels meet', () => {
    const x = linear(0, 100, 150)
    const old = [0, 20, 40, 60, 80, 100]
    // The step the range alone chose would print labels on each other, or within 6 px.
    const ticks = linearDumbbellTicks({ xMin: 0, xMax: 100, x, label: pct, fontSize: FONT })
    expect(ticks.length).toBeLessThan(old.length)
    expect(boxesMeet(ticks, x, pct)).toBe(false)
    expect(ticks).toEqual([0, 25, 50, 75, 100])
  })

  it('keeps the axis’s start when it is off the grid, and drops the grid tick that crowds it', () => {
    // 30–100: step 20 gives 30, 40, 60 … — "30%" and "40%" are 21 px apart in a 150-px plot.
    const x = linear(30, 100, 150)
    const ticks = linearDumbbellTicks({ xMin: 30, xMax: 100, x, label: pct, fontSize: FONT })
    expect(ticks).toEqual([30, 60, 80, 100])
    expect(boxesMeet(ticks, x, pct)).toBe(false)
  })

  it('thins a large range at any width: a mean of 0–500 took 26 labels at the range’s step of 20', () => {
    const x = linear(0, 500, 430)
    const ticks = linearDumbbellTicks({ xMin: 0, xMax: 500, x, label: plain, fontSize: FONT })
    expect(ticks).toEqual([0, 50, 100, 150, 200, 250, 300, 350, 400, 450, 500])
  })

  it('a plot too narrow for two labels keeps only the start', () => {
    expect(linearDumbbellTicks({ xMin: 0, xMax: 100, x: linear(0, 100, 20), label: pct, fontSize: FONT })).toEqual([0])
  })
})

describe('logDumbbellTicks', () => {
  it('keeps every power and midpoint where they fit', () => {
    expect(logDumbbellTicks({ xMin: 1, xMax: 1000, x: log(1, 1000, 600), label: plain, fontSize: FONT })).toEqual([1, 5, 10, 50, 100, 500, 1000])
  })

  it('drops the midpoints first, keeping the powers of ten, in a narrow plot', () => {
    const x = log(1, 1000, 150)
    const ticks = logDumbbellTicks({ xMin: 1, xMax: 1000, x, label: plain, fontSize: FONT })
    expect(ticks).toEqual([1, 10, 100, 1000])
    expect(boxesMeet(ticks, x, plain)).toBe(false)
  })

  it('then every other power', () => {
    const x = log(1, 1000000, 120)
    const ticks = logDumbbellTicks({ xMin: 1, xMax: 1000000, x, label: plain, fontSize: FONT })
    expect(boxesMeet(ticks, x, plain)).toBe(false)
    expect(ticks[0]).toBe(1)
    expect(ticks.length).toBeLessThan(7)
  })
})
