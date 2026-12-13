import { estimateTextWidth } from './chart-text-layout'

/**
 * The dumbbell's axis ticks, chosen so that no two tick labels meet (#1932).
 *
 * The step was decided by the value range alone (5, 10 or 20), which was safe only while the
 * chart always drew 700 px wide and scaled down — the labels shrank with it. Laid out in its own
 * width (`useDrawWidth`), a 640-px window leaves the plot about 150 px, where *80%* and *100%*
 * 34 px apart would meet. So the range's step is the START: the next nice step (×1, 2, 2.5, 5 per
 * decade) is taken while any two neighbours would meet. A wide chart whose labels already fit
 * keeps exactly the ticks it had; a wide chart over a large range (a mean of 0–500 took 26 ticks
 * at a step of 20) now thins too.
 *
 * The axis's own start stays labelled when it is off the step's grid (its old rule); a grid tick
 * that crowds it is dropped. The log axis keeps its powers of ten, then drops the 5 × 10ⁿ
 * midpoints, then every other power, until they fit.
 */

/** Room between two neighbouring tick labels, in px. */
export const TICK_LABEL_GAP = 6

/** Do neighbouring labels clear each other? `x` maps a tick to its pixel position. */
function fits(ticks: readonly number[], x: (v: number) => number, label: (v: number) => string, fontSize: number): boolean {
  for (let i = 1; i < ticks.length; i++) {
    const a = ticks[i - 1]
    const b = ticks[i]
    const need = (estimateTextWidth(label(a), fontSize) + estimateTextWidth(label(b), fontSize)) / 2 + TICK_LABEL_GAP
    if (Math.abs(x(b) - x(a)) < need) return false
  }
  return true
}

/** 1, 2, 2.5, 5 × 10ⁿ, from `start` upwards. */
function* niceSteps(start: number): Generator<number> {
  let decade = Math.pow(10, Math.floor(Math.log10(start)))
  for (;;) {
    for (const m of [1, 2, 2.5, 5]) {
      const s = m * decade
      if (s >= start - 1e-9) yield s
    }
    decade *= 10
  }
}

function gridTicks(xMin: number, xMax: number, step: number): number[] {
  const arr: number[] = []
  const start = Math.ceil(xMin / step) * step
  for (let i = 0; ; i++) {
    const t = Math.round((start + i * step) * 1e6) / 1e6
    if (t > xMax + 1e-9) break
    arr.push(t)
  }
  return arr
}

export function linearDumbbellTicks(opts: {
  xMin: number
  xMax: number
  /** Value → pixel. */
  x: (v: number) => number
  label: (v: number) => string
  fontSize: number
}): number[] {
  const { xMin, xMax, x, label, fontSize } = opts
  const range = xMax - xMin
  const base = range <= 20 ? 5 : range <= 50 ? 10 : 20
  let last: number[] = [xMin]
  let guard = 0
  for (const step of niceSteps(base)) {
    const grid = gridTicks(xMin, xMax, step)
    const arr = grid.length === 0 || grid[0] !== xMin ? [xMin, ...grid] : grid
    if (fits(arr, x, label, fontSize)) return arr
    // The axis's start is off the grid and crowds the first grid tick: keep the start.
    if (arr[0] !== grid[0] && arr.length > 2) {
      const dropped = [arr[0], ...arr.slice(2)]
      if (fits(dropped, x, label, fontSize)) return dropped
    }
    last = arr
    if (++guard > 40 || arr.length <= 2) break
  }
  // Two ticks that still meet (a plot narrower than two labels): the start alone.
  return last.length <= 2 && !fits(last, x, label, fontSize) ? [xMin] : last
}

export function logDumbbellTicks(opts: {
  xMin: number
  xMax: number
  x: (v: number) => number
  label: (v: number) => string
  fontSize: number
}): number[] {
  const { xMin, xMax, x, label, fontSize } = opts
  const logMin = Math.floor(Math.log10(xMin))
  const logMax = Math.ceil(Math.log10(xMax))
  const powers: number[] = []
  const all: number[] = []
  for (let p = logMin; p <= logMax; p++) {
    const val = Math.pow(10, p)
    if (val >= xMin && val <= xMax) {
      powers.push(val)
      all.push(val)
    }
    // A midpoint (5 × 10^(p−1)) for readability.
    const mid = 5 * Math.pow(10, p - 1)
    if (mid >= xMin && mid <= xMax && !all.includes(mid)) all.push(mid)
  }
  all.sort((a, b) => a - b)
  if (all.length === 0) return [xMin, xMax]
  if (fits(all, x, label, fontSize)) return all
  if (powers.length >= 2) {
    for (let k = 1; k < powers.length; k++) {
      const every = powers.filter((_, i) => i % k === 0)
      if (fits(every, x, label, fontSize)) return every
    }
    return [powers[0]]
  }
  return all.slice(0, 1)
}
