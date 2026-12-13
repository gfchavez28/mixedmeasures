/**
 * Where recharts draws each bar — computed BEFORE it draws, so a chart's value labels can
 * be laid out together (the chart-legibility build, Phase 2, 2026-12-07d) — and how far a
 * slanted axis label reaches, so an axis can be given the room its labels take.
 *
 * 🔴 **Why this exists.** recharts hands a `<Bar>`'s label renderer one label at a time,
 * and the context holding all of a bar's labels (`CartesianLabelListContext`) is not
 * exported from 3.8.1, so no label can know where its neighbours are — the cause of
 * #1911 (a) and (b). The layout has to be computed for the whole chart at once, from
 * what recharts DOES export: the axis scales (`useXAxisScale`, `useYAxisScale`) and the
 * y domain (`useYAxisDomain`). What the scales do not say — where a bar sits inside its
 * category's band — is recharts' own arithmetic, transcribed here.
 *
 * ⚠️ **A transcription of recharts' internals** (`es6/state/selectors/combiners/
 * combineAllBarPositions.js::getBarPositions`, `cartesian/Bar.js::computeBarRectangles`,
 * `util/ChartUtils.js::getCateCoordinateOfBar`, 3.8.1). MEASURED on the bundled example in
 * Chrome, 2026-12-07d: 696 drawn bars across 8 chart states and 4 window widths (one
 * series, three and nine series, the 44 bars dense enough for recharts to shrink them, the
 * flush histogram, a log axis) — every predicted box equal to the drawn one, 0 px. A
 * recharts upgrade can change it, so `chart-bar-geometry.test.tsx` renders real recharts
 * bars and fails when the two part.
 */
import { LINE_ASCENT_EM, LINE_DESCENT_EM, type Box, type TextMeasurer } from '@/lib/chart-text-layout'

// ---------------------------------------------------------------------------
// Bars
// ---------------------------------------------------------------------------

/** A bar's place inside its category band: the distance from the band's start, and its width. */
export interface BarSlot {
  offset: number
  size: number
}

/** `"10%"` of a band, or a number of pixels (recharts' `getPercentValue`). */
function pixels(value: number | string, band: number): number {
  if (typeof value === 'number') return value
  const m = /^(-?[\d.]+)%$/.exec(value.trim())
  if (m) return (parseFloat(m[1]) / 100) * band
  const n = Number(value)
  return Number.isFinite(n) ? n : 0
}

/**
 * Each series' slot inside a band `band` px wide, for `count` bars side by side — recharts
 * 3.8.1's `getBarPositions` for bars that share one `barSize` (or have none).
 *
 * With a `barSize`: the bars and the `barGap` between them are centred in the band (the
 * offset truncated to a whole pixel, as recharts does); when they do not fit, the gaps go
 * first, then every bar shrinks to 90 % of an equal share — which is why the 44-bar chart's
 * bars are 16.9 px, not 24, at 928 px. Without one: `barCategoryGap` on each side and the
 * rest shared out, each bar truncated to a whole pixel.
 */
export function rechartsBarSlots(params: {
  band: number
  count: number
  barSize?: number
  barGap?: number | string
  barCategoryGap?: number | string
}): BarSlot[] {
  const { band, count, barSize, barGap = 4, barCategoryGap = '10%' } = params
  if (count < 1) return []
  let gap = pixels(barGap, band)
  if (barSize != null && Number.isFinite(barSize)) {
    let useFull = false
    let full = band / count
    let sum = count * barSize + (count - 1) * gap
    if (sum >= band) {
      sum -= (count - 1) * gap
      gap = 0
    }
    if (sum >= band && full > 0) {
      useFull = true
      full *= 0.9
      sum = count * full
    }
    const first = ((band - sum) / 2) >> 0
    const size = useFull ? full : barSize
    return Array.from({ length: count }, (_, i) => ({ offset: first + i * (size + gap), size }))
  }
  const edge = pixels(barCategoryGap, band)
  if (band - 2 * edge - (count - 1) * gap <= 0) gap = 0
  let size = (band - 2 * edge - (count - 1) * gap) / count
  if (size > 1) size = size >> 0
  return Array.from({ length: count }, (_, i) => ({ offset: edge + (size + gap) * i, size }))
}

/**
 * The value a bar is drawn FROM: 0 when the axis crosses zero, otherwise the domain's end
 * nearest zero (a log axis, or an axis the researcher set to start above 0).
 */
export function barBaseValue(domain: readonly number[]): number {
  if (domain.length === 0) return 0
  const lo = Math.min(domain[0], domain[domain.length - 1])
  const hi = Math.max(domain[0], domain[domain.length - 1])
  return lo > 0 ? lo : hi < 0 ? hi : 0
}

/** A data value → a pixel: recharts' `ScaleFunction`, with a band position for a category axis. */
export type ScaleFn = (value: unknown, options?: { position?: 'start' | 'middle' | 'end' }) => number | undefined

/**
 * The value axis's domain AS ITS SCALE HAS IT — the values at the plot's bottom and top
 * edges, read back through the inverse scale (`useYAxisInverseScale`).
 *
 * ⚠️ **Not `useYAxisDomain()`.** That hook gives the domain before recharts rounds it out
 * for its ticks: for an axis set to `['auto', 100]` over values 2…80 it said `[2, 100]`,
 * while the scale — and so every drawn bar (`getBaseValueOfBar` reads `scale.domain()`) —
 * runs 0…100. A bar's base taken from the first was 2, and the bar for 2 vanished from the
 * layout (found by a jsdom test, 2026-12-07d). The plot's edges are the scale's range, so
 * their values are its domain.
 */
export function valueAxisDomain(
  inverse: ((pixel: number) => unknown) | undefined,
  plot: { x: number; y: number; width: number; height: number } | undefined,
  /** `y` for vertical bars (`useYAxisInverseScale`); `x` for horizontal ones (`useXAxisInverseScale`). */
  axis: 'x' | 'y' = 'y',
): [number, number] | null {
  if (!inverse || !plot) return null
  const [a, b] = axis === 'y'
    ? [Number(inverse(plot.y + plot.height)), Number(inverse(plot.y))]
    : [Number(inverse(plot.x)), Number(inverse(plot.x + plot.width))]
  return Number.isFinite(a) && Number.isFinite(b) ? [a, b] : null
}

export interface BarBox extends Box {
  /** The series (the `<Bar>`, in drawing order) and the category's index. */
  series: number
  index: number
  value: number
}

/**
 * Every bar a vertical bar chart draws, as a box in the chart's SVG units.
 *
 * A missing value draws no bar; neither does a bar of zero height — recharts draws no
 * rectangle and no label for it (#1444, which stays its own entry), and a box of no height
 * is not a mark.
 *
 * ⚠️ **Two categories with one name.** recharts then numbers its category axis 0…n−1
 * (`axisSelectors.js`: `allowDuplicatedCategory && hasDuplicate` → `range(0, n)`), so
 * the band is looked up by POSITION — a lookup by name would find nothing and every label
 * of the chart would vanish without a sound.
 */
export function verticalBarBoxes(params: {
  categories: readonly string[]
  /** One array per series (per `<Bar>`, in drawing order), indexed like `categories`. */
  series: ReadonlyArray<ReadonlyArray<number | null | undefined>>
  xScale: ScaleFn
  yScale: ScaleFn
  /** The value axis's domain as its scale has it — `valueAxisDomain`, never `useYAxisDomain()`. */
  yDomain: readonly number[]
  barSize?: number
  barGap?: number | string
  barCategoryGap?: number | string
}): BarBox[] {
  const { xScale, yScale, yDomain, ...rest } = params
  return barBoxes('vertical', { ...rest, categoryScale: xScale, valueScale: yScale, valueDomain: yDomain })
}

/**
 * Every bar a HORIZONTAL bar chart draws (recharts' `layout="vertical"`) — `verticalBarBoxes`
 * turned on its side, for the chart-legibility build's Phase 3 step 3 (2026-12-08c): the
 * categories run down the y axis, each bar grows along x from its base.
 *
 * recharts 3.8.1 draws these with the same band arithmetic (`computeBarRectangles`' `vertical`
 * arm: `x` from the base value's pixel, `y` = the band's start + the slot's offset, `height` =
 * the slot's size), so the one transcription serves both; `chart-bar-geometry.test.tsx` holds
 * each direction to the bars recharts draws.
 */
export function horizontalBarBoxes(params: {
  categories: readonly string[]
  series: ReadonlyArray<ReadonlyArray<number | null | undefined>>
  xScale: ScaleFn
  yScale: ScaleFn
  /** The value axis's domain as its scale has it — `valueAxisDomain(…, 'x')`. */
  xDomain: readonly number[]
  barSize?: number
  barGap?: number | string
  barCategoryGap?: number | string
}): BarBox[] {
  const { xScale, yScale, xDomain, ...rest } = params
  return barBoxes('horizontal', { ...rest, categoryScale: yScale, valueScale: xScale, valueDomain: xDomain })
}

/**
 * Where each segment of a STACKED bar runs along the value axis, before the axis clips it —
 * recharts 3.8.1's `ChartUtils.js::getStackedData`: d3's `stack()` in key order, every value read
 * as `Number(value ?? 0)` (a missing segment stacks as 0), then the chart's `stackOffset`:
 *  - `none` (d3's `stackOffsetNone`): each segment starts where the one before it ends, whatever
 *    its sign;
 *  - `sign` (recharts' `offsetSign`, the diverging chart): positive segments stack right from 0,
 *    negative ones left from 0, each side in key order — so the FIRST negative series sits next
 *    to zero and the last at the bar's far end.
 * `[start, end]` per series per category; a negative segment's end lies left of its start.
 */
export function rechartsStack(
  series: ReadonlyArray<ReadonlyArray<number | null | undefined>>,
  offset: 'none' | 'sign' = 'none',
): [number, number][][] {
  const m = Math.max(0, ...series.map(s => s.length))
  const out = series.map(s => Array.from({ length: m }, (_, j): [number, number] => [0, Number(s[j] ?? 0)]))
  if (offset === 'sign') {
    for (let j = 0; j < m; j++) {
      let positive = 0
      let negative = 0
      for (const s of out) {
        const col = s[j]
        const value = Number.isNaN(col[1]) ? col[0] : col[1]
        if (value >= 0) { col[0] = positive; positive += value; col[1] = positive } else {
          col[0] = negative; negative += value; col[1] = negative
        }
      }
    }
    return out
  }
  for (let i = 1; i < out.length; i++) {
    for (let j = 0; j < m; j++) {
      const before = out[i - 1][j]
      out[i][j][0] = Number.isNaN(before[1]) ? before[0] : before[1]
      out[i][j][1] += out[i][j][0]
    }
  }
  return out
}

/** recharts' `truncateByDomain`: a stacked segment clipped to the axis it is drawn on (NaN is not a number there). */
function clipToDomain([start, end]: readonly [number, number], domain: readonly number[]): [number, number] {
  if (domain.length !== 2 || Number.isNaN(domain[0]) || Number.isNaN(domain[1])) return [start, end]
  const lo = Math.min(domain[0], domain[1])
  const hi = Math.max(domain[0], domain[1])
  let a = Number.isNaN(start) || start < lo ? lo : start
  let b = Number.isNaN(end) || end > hi ? hi : end
  if (a > hi) a = hi
  if (b < lo) b = lo
  return [a, b]
}

/**
 * Every segment a HORIZONTAL STACKED bar chart draws — every `<Bar>` sharing one `stackId`, as
 * both stacked charts draw them (the chart-legibility build, Phase 3 step 3, part 2, 2026-12-08d).
 *
 * A stack is ONE bar in its band (recharts' `combineBarSizeList` gives a stack one slot, sized by
 * its first bar's `barSize`); each segment runs from its stacked start to its end
 * (`rechartsStack`), clipped to the axis as recharts clips it (`Bar.js::computeBarRectangles`).
 * `value` is the segment's own drawn value. A segment of no length is no box — recharts draws no
 * rectangle for it, and a missing value stacks as one of no length — and a vertical stacked chart
 * has no caller, so it is not offered.
 */
export function horizontalStackedBarBoxes(params: {
  categories: readonly string[]
  /** One array per `<Bar>` of the stack, in drawing order, indexed like `categories` — the values recharts stacks. */
  series: ReadonlyArray<ReadonlyArray<number | null | undefined>>
  xScale: ScaleFn
  yScale: ScaleFn
  /** The value axis's domain as its scale has it — `valueAxisDomain(…, 'x')`. */
  xDomain: readonly number[]
  /** The chart's `stackOffset`. */
  offset?: 'none' | 'sign'
  barSize?: number
  barGap?: number | string
  barCategoryGap?: number | string
}): BarBox[] {
  const { categories, series, xScale, yScale, xDomain, offset = 'none', barSize, barGap, barCategoryGap } = params
  const stacked = rechartsStack(series, offset)
  const out: BarBox[] = []
  categories.forEach((_category, index) => {
    const band = categoryBand(yScale, categories, index)
    if (!band) return
    const [slot] = rechartsBarSlots({ band: band.end - band.start, count: 1, barSize, barGap, barCategoryGap })
    if (!slot) return
    series.forEach((values, s) => {
      const [start, end] = clipToDomain(stacked[s][index], xDomain)
      const a = xScale(start)
      const b = xScale(end)
      if (a == null || b == null || !Number.isFinite(a) || !Number.isFinite(b)) return
      if (Math.abs(b - a) < 1e-6) return
      const top = band.start + slot.offset
      out.push({ series: s, index, value: Number(values[index] ?? 0), left: Math.min(a, b), right: Math.max(a, b), top, bottom: top + slot.size })
    })
  })
  return out
}

/**
 * Where one series' bar sits across its category's band, drawn or not — the slot a bar would
 * fill. #1430: an undefined group draws no bar, and its "—" belongs in ITS slot, not on the
 * category's centre, where another group's bar stands.
 */
export function barSlotSpan(params: {
  categories: readonly string[]
  index: number
  seriesCount: number
  series: number
  categoryScale: ScaleFn
  barSize?: number
  barGap?: number | string
  barCategoryGap?: number | string
}): { start: number; end: number } | null {
  const { categories, index, seriesCount, series, categoryScale, barSize, barGap, barCategoryGap } = params
  const band = categoryBand(categoryScale, categories, index)
  if (!band) return null
  const slot = rechartsBarSlots({ band: band.end - band.start, count: seriesCount, barSize, barGap, barCategoryGap })[series]
  return slot ? { start: band.start + slot.offset, end: band.start + slot.offset + slot.size } : null
}

/**
 * Whether two categories share a name — asked once per `categories` array, not once per bar.
 * #1964: `categoryBand` built `new Set(categories)` for every category it was asked about, so
 * a chart's boxes cost O(n²) — 2.4 s per render at 5,000 categories. A WeakMap keyed by the
 * array itself also serves `barSlotSpan`, which its caller asks once per undefined group with
 * the same array. The arrays are never changed in place (every caller builds them per render).
 */
const duplicateNamesByArray = new WeakMap<readonly string[], boolean>()
function hasDuplicateNames(categories: readonly string[]): boolean {
  let answer = duplicateNamesByArray.get(categories)
  if (answer === undefined) {
    answer = new Set(categories).size !== categories.length
    duplicateNamesByArray.set(categories, answer)
  }
  return answer
}

/**
 * A category's band on its axis. ⚠️ Two categories with one name: recharts numbers the axis
 * 0…n−1, so the band is looked up by POSITION (see `verticalBarBoxes`).
 */
function categoryBand(scale: ScaleFn, categories: readonly string[], index: number): { start: number; end: number } | null {
  const key = hasDuplicateNames(categories) ? index : categories[index]
  const start = scale(key, { position: 'start' })
  const end = scale(key, { position: 'end' })
  if (start == null || end == null || !Number.isFinite(start) || !Number.isFinite(end)) return null
  return { start, end }
}

/** The one box arithmetic behind `verticalBarBoxes` and `horizontalBarBoxes`. */
function barBoxes(direction: 'vertical' | 'horizontal', params: {
  categories: readonly string[]
  series: ReadonlyArray<ReadonlyArray<number | null | undefined>>
  categoryScale: ScaleFn
  valueScale: ScaleFn
  valueDomain: readonly number[]
  barSize?: number
  barGap?: number | string
  barCategoryGap?: number | string
}): BarBox[] {
  const { categories, series, categoryScale, valueScale, valueDomain, barSize, barGap, barCategoryGap } = params
  const baseValue = barBaseValue(valueDomain)
  // The axis's own 0, not a float a hair off it from the inverse scale.
  const base = valueScale(Math.abs(baseValue) < 1e-9 ? 0 : baseValue)
  if (base == null || !Number.isFinite(base)) return []
  const out: BarBox[] = []
  categories.forEach((_category, index) => {
    const band = categoryBand(categoryScale, categories, index)
    if (!band) return
    const slots = rechartsBarSlots({ band: band.end - band.start, count: series.length, barSize, barGap, barCategoryGap })
    series.forEach((values, s) => {
      const value = values[index]
      if (value == null || !Number.isFinite(value)) return
      const v = valueScale(value)
      if (v == null || !Number.isFinite(v)) return
      const lo = Math.min(v, base)
      const hi = Math.max(v, base)
      // A bar of no length draws no rectangle and no label (#1444, its own entry).
      if (hi - lo < 1e-6) return
      const across = band.start + slots[s].offset
      out.push(direction === 'vertical'
        ? { series: s, index, value, left: across, right: across + slots[s].size, top: lo, bottom: hi }
        : { series: s, index, value, left: lo, right: hi, top: across, bottom: across + slots[s].size })
    })
  })
  return out
}

// ---------------------------------------------------------------------------
// Slanted axis labels
// ---------------------------------------------------------------------------

/** One line of a slanted axis label: its text, size, and baseline below the tick's point. */
export interface TickLine {
  text: string
  fontSize: number
  fontWeight?: number
  /** The baseline's distance below the tick's point BEFORE rotation (the `<text>`'s `y`). */
  baseline: number
}

/**
 * How far below its tick point a slanted label reaches: lines drawn `textAnchor="end"` at
 * `(0, baseline)` and turned by `angleDeg` about the tick point (`rotate(-35)`), so the text
 * runs down and to the left. The lowest point is a line's far end, on its descent:
 * `sin θ · width + cos θ · (baseline + descent)`.
 *
 * #1911 (c): recharts gives an x-axis 30 px whatever its labels need, and a legend below the
 * chart sits directly under those 30 px — on top of any label that reaches further (the
 * grouped means' names reach 92 px, measured). An axis as deep as its labels puts the
 * legend below them. MEASURED against the rendered labels on three live charts, 2026-12-07d:
 * within 0.33 px.
 */
export function slantedTickDepth(lines: readonly TickLine[], angleDeg: number, measure: TextMeasurer): number {
  const a = (Math.abs(angleDeg) * Math.PI) / 180
  let depth = 0
  for (const l of lines) {
    const w = measure(l.text, l.fontSize, l.fontWeight ?? 400)
    const d = Math.sin(a) * w + Math.cos(a) * (l.baseline + LINE_DESCENT_EM * l.fontSize)
    if (d > depth) depth = d
  }
  return depth
}

/**
 * How far LEFT of its tick point a slanted label reaches — the far end of its longest line,
 * on its ascent: `cos θ · width − sin θ · (baseline − ascent)`.
 *
 * The first category's name runs down and to the left, past the chart's own left edge when it
 * is long and the chart narrow: *"Student Assessments:"* was cut at 368 px — on screen and in
 * every export, which captures the chart's box (Phase 0 measured it; Phase 2 found it in the
 * after-sweep). A left margin as wide as this reach, less what lies left of the first tick
 * anyway, keeps it whole. MEASURED against the rendered names, 2026-12-07d: within half a pixel.
 */
export function slantedTickReach(lines: readonly TickLine[], angleDeg: number, measure: TextMeasurer): number {
  const a = (Math.abs(angleDeg) * Math.PI) / 180
  let reach = 0
  for (const l of lines) {
    const w = measure(l.text, l.fontSize, l.fontWeight ?? 400)
    const r = Math.cos(a) * w - Math.sin(a) * (l.baseline - LINE_ASCENT_EM * l.fontSize)
    if (r > reach) reach = r
  }
  return reach
}

/**
 * The smallest step `k` — name every k-th category, the first always — at which no two
 * named neighbours' slanted labels collide. #1911 (a): the 44 names at −35° run into one
 * another below about 900 px (*"42"* on *"43"*), as Phase 0 measured.
 *
 * Exact for this shape, not an estimate: every label is a block turned by the same angle and
 * anchored at its END on its tick, so two labels `d` px apart along the axis are shifted by
 * `d · cos θ` along their reading direction and `d · sin θ` across it. Two parallel boxes
 * overlap only if they overlap along BOTH of their own axes: along, when that shift is less
 * than the right-hand label's length; across, when it is less than the block's depth.
 *
 * `widths[i]` is the longest line of category `i`'s label; `depth` is a label block's
 * thickness across its lines (`lineHeight` for one line); `pitch` is one category's band.
 *
 * ⚠️ **`tolerance` (default 1 px): how far two names' boxes may run into each other.** A box
 * is the text's ADVANCE width, which includes each glyph's side bearings, so boxes overlapping
 * by under a pixel leave the ink apart — and the probes that judge the picture count an overlap
 * only past 1 px. Without it the 44 bars' names thinned at 928 px, where Phase 0 measured no
 * collision: *"50"* is 16.2 px and the room along the line 15.4 (found by looking, 2026-12-07d).
 */
export function slantedTickStep(params: {
  widths: readonly number[]
  depth: number
  pitch: number
  angleDeg: number
  tolerance?: number
}): number {
  const { widths, depth, pitch, angleDeg, tolerance = 1 } = params
  const n = widths.length
  if (n < 2 || !(pitch > 0)) return 1
  const a = (Math.abs(angleDeg) * Math.PI) / 180
  for (let k = 1; k < n; k++) {
    const along = k * pitch * Math.cos(a)
    const across = k * pitch * Math.sin(a)
    if (across >= depth - tolerance) return k
    let clear = true
    for (let i = 0; i + k < n; i += k) {
      if (along < widths[i + k] - tolerance) { clear = false; break }
    }
    if (clear) return k
  }
  return n
}

/**
 * The distance between neighbouring categories on a category axis — `slantedTickStep`'s `pitch`.
 * Read between two categories' places, not across one band: a line chart's category axis is a
 * POINT scale, whose band has no width (`position: 'start'` and `'end'` read the same place),
 * while on a bar chart's band scale the two readings agree. Two equal names make recharts number
 * the axis 0…n−1, so the places are read by index then (as `BarLabelLayer` does).
 *
 * #1927 (the saturation curve) and #1929 (the line chart): their names were drawn on every
 * category whatever the width, the vertical bars' thinning (#1911 (a)) never reached them.
 */
export function categoryPitch(categories: readonly string[], scale: ScaleFn): number | undefined {
  if (categories.length < 2) return undefined
  const byIndex = new Set(categories).size !== categories.length
  const a = scale(byIndex ? 0 : categories[0])
  const b = scale(byIndex ? 1 : categories[1])
  if (a == null || b == null || !Number.isFinite(a) || !Number.isFinite(b)) return undefined
  return Math.abs(b - a)
}
