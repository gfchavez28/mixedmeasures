/**
 * Where a chart's text goes, and whether it fits — the one module every chart's
 * labels go through (the chart-legibility build, Phase 1, 2026-12-07c).
 *
 * 🔴 **Why it exists.** Before it, about fourteen chart renderers each decided on
 * their own where their text went, with their own guess at text width (six inline
 * `fontSize * 0.6` copies, the box plot's `0.58`, eight `longest * 7`). Every fix
 * since February touched one chart, so the next chart, the next arm or the next
 * export width brought the collisions back (#428(c) → #787 → #1431 → #1889; #1603 →
 * #1911(d)). This is the shared layer those fixes never had.
 *
 * What it does, all in SVG user units and all pure (the same answer at every width,
 * so a 640-px Canvas capture gets its own layout for free):
 *  - `estimateTextWidth` — one width estimate, CALIBRATED on the app's bundled font;
 *  - `positionLabel` — where a label's box and its SVG attributes go, upright or
 *    turned −90°, from one description, so the renderer draws exactly the box the
 *    collision test judged (the #790 lesson #787 already applied to the dumbbell);
 *  - `placeLabels` — greedy placement in priority order: each label tries its ladder
 *    of positions (e.g. upright → turned → hidden) against the labels already
 *    placed, the MARKS (bars, dots, CI lines) and the plot's edges, and the result
 *    says how many were hidden so the chart can say so;
 *  - `truncateToWidth` — a name cut to the room it has, with an ellipsis.
 *
 * The dumbbell's older rule — hide BOTH labels of a colliding pair — is gone (Phase 3,
 * 2026-12-07e): its lanes print every value, and its two-group line places through
 * `placeLabels`, which keeps one label of a pair and tries the other side for the next.
 *
 * ⚠️ **Greedy, not optimal, on purpose.** Optimal label placement is NP-hard; every
 * charting tool that ships this (Highcharts, ECharts, Vega's label transform,
 * Chart.js datalabels) places greedily in priority order and hides what does not
 * fit. Annealing or force layouts are random unless seeded, which is wrong for a
 * reproducible export.
 *
 * ⚠️ **What it cannot see:** real fonts (this is an estimate, see below), lines a
 * caller did not pass as marks, and anything outside the boxes it is given. The
 * picture is still checked in a real browser.
 */

/** A rectangle in SVG user units: `left < right`, `top < bottom` (y grows down). */
export interface Box {
  left: number
  top: number
  right: number
  bottom: number
}

// ---------------------------------------------------------------------------
// The width estimate
// ---------------------------------------------------------------------------

/**
 * Advance widths of the app's chart font, in thousandths of an em, MEASURED.
 *
 * Every chart draws its text in the bundled Plus Jakarta Sans (`index.css`'s
 * `--font-sans`; confirmed as the computed font of chart text on a live render). It
 * is self-hosted, so the widths are the same on every platform once it has loaded,
 * which is what makes a table worth having.
 *
 * Measured 2026-12-07c in headless Chrome: each character drawn alone as SVG text at
 * 100 px from the two bundled woff2 files, read with `getComputedTextLength()` (with
 * `white-space: pre`, or a lone space measures 0), at the four weights the charts
 * use, each rounded UP to the thousandth so the estimate errs wide.
 *
 * ⚠️ **Accuracy, measured on whole strings** (numbers, percentages, school and
 * variable names, at 9–14 px and weights 400–600): the per-character sum was never
 * below the browser's width by more than 0.03 px, and was at most 8.5 % above it —
 * the excess is kerning ("Yo", "AVATAR"), which only ever narrows a string. Number
 * labels landed within 3 % (the widest, the live dumbbell's "67.7" at 2.9 %: its
 * "7." and ".7" kern). On the live 44-bar chart, every one of the 44 value labels
 * came within 0.03 px of its rendered width.
 *
 * Accented letters that decompose (é, ü, ñ …) are read as their base letter, which
 * measured the same or wider. Characters the font does not cover (Greek, Cyrillic,
 * CJK, emoji …) are drawn in a system fallback font whose width varies by platform,
 * so they take a deliberately wide `FALLBACK_EM` — never measured, stated.
 */
const TABLE_CHARS =
  ' !"#$%&\'()*+,-./0123456789:;<=>?@ABCDEFGHIJKLMNOPQRSTUVWXYZ[\\]^_`abcdefghijklmnopqrstuvwxyz{|}~' +
  // ⚠️ Code points, not a string literal: the run holds © and ®, which `ui-glyphs.test.ts`
  // (#409) reads as pictographs in any literal — this is a lookup table, never drawn text.
  String.fromCodePoint(
    ...Array.from({ length: 0x20 }, (_, i) => 0xa0 + i), // U+00A0–U+00BF: Latin-1 punctuation and signs
    0xc6, 0xd0, 0xd7, 0xd8, 0xde, 0xdf, 0xe6, 0xf0, 0xf7, 0xf8, 0xfe, // Latin-1 that does not decompose
    0x2212, 0x2014, 0x2013, 0x2026, 0x2022, // minus, em dash, en dash, ellipsis, bullet
  )

const TABLE_MILLI_EM: Record<MeasuredWeight, string> = {
  400: '170,283,395,790,647,975,735,245,295,295,480,607,270,499,287,430,733,372,600,610,630,617,598,544,629,598,287,307,607,607,607,500,930,653,694,782,743,613,582,822,737,257,384,655,532,837,737,879,644,879,642,647,513,700,653,985,598,624,585,315,430,315,607,599,353,573,668,600,668,615,394,663,574,230,230,549,230,909,574,655,668,668,339,510,389,574,518,798,488,537,450,318,300,318,607,170,283,600,644,589,624,300,530,437,895,455,540,607,0,640,440,483,607,428,437,353,574,399,287,383,303,504,540,892,853,983,500,985,743,607,879,635,604,984,655,607,655,668,607,899,569,687,537',
  500: '174,313,430,833,647,999,755,268,324,324,500,625,300,533,318,455,725,383,600,610,639,617,600,549,630,600,318,338,625,625,625,528,929,673,693,780,742,607,584,818,735,265,387,663,535,855,739,879,645,879,649,647,523,707,668,997,619,635,580,350,455,350,625,620,363,575,670,604,670,615,398,660,580,238,238,559,238,914,580,655,670,670,350,512,397,580,534,827,512,554,460,345,333,345,625,174,313,604,650,590,635,333,532,470,910,453,585,625,0,654,445,500,625,422,433,363,580,454,318,383,307,499,585,889,844,973,528,988,742,625,879,640,617,979,655,625,655,670,625,928,598,718,578',
  600: '175,342,465,874,648,1023,775,290,352,352,520,643,329,567,348,482,717,393,599,612,647,615,602,555,632,602,348,368,643,643,643,555,929,693,693,778,742,602,585,814,735,273,390,672,540,875,740,879,647,879,655,648,533,713,683,1009,640,649,577,383,482,383,643,642,373,579,670,607,670,614,403,655,587,245,245,568,245,920,587,654,670,670,363,513,405,587,550,855,535,570,472,372,364,372,643,175,342,607,658,593,649,364,533,503,925,450,630,643,0,668,450,518,643,417,430,373,587,510,348,383,312,493,630,885,835,964,555,990,742,643,879,645,630,973,654,643,654,670,643,957,627,748,618',
  700: '179,372,499,915,648,1047,794,312,380,380,540,660,358,600,379,507,709,404,598,612,655,615,603,560,633,603,379,399,660,660,660,584,928,713,692,775,740,595,587,809,734,280,394,680,544,894,742,879,649,879,662,648,543,719,698,1020,662,660,572,417,507,417,660,664,382,580,673,609,673,613,407,653,594,253,253,578,253,925,594,653,673,673,375,515,414,594,567,884,559,587,482,399,395,399,660,179,372,609,664,595,660,395,535,535,939,445,675,660,0,680,455,535,660,410,425,382,594,565,379,382,315,488,675,882,825,954,584,992,740,660,879,650,642,968,653,660,653,673,660,985,655,779,659',
}

type MeasuredWeight = 400 | 500 | 600 | 700
const MEASURED_WEIGHTS: readonly MeasuredWeight[] = [400, 500, 600, 700]

/** Width of a character the bundled font does not draw (a system fallback font does). */
export const FALLBACK_EM = 0.75
/** Width of a wide character — CJK, Hangul, full-width forms. */
export const WIDE_EM = 1.0
/** Width of an emoji. */
export const EMOJI_EM = 1.25

function buildTable(): Record<MeasuredWeight, Map<string, number>> {
  const chars = Array.from(TABLE_CHARS)
  const out = {} as Record<MeasuredWeight, Map<string, number>>
  for (const w of MEASURED_WEIGHTS) {
    const values = TABLE_MILLI_EM[w].split(',').map(Number)
    if (values.length !== chars.length) {
      throw new Error(`chart-text-layout: weight ${w} has ${values.length} widths for ${chars.length} characters`)
    }
    out[w] = new Map(chars.map((c, i) => [c, values[i] / 1000]))
  }
  return out
}

const TABLE = buildTable()

/**
 * The measured weight nearest the one asked for (charts use 400–700). A tie takes
 * the heavier, which is the wider almost everywhere — erring wide is the safe side.
 */
function nearestWeight(fontWeight: number): MeasuredWeight {
  let best: MeasuredWeight = 400
  for (const w of MEASURED_WEIGHTS) {
    if (Math.abs(w - fontWeight) <= Math.abs(best - fontWeight)) best = w
  }
  return best
}

const ZERO_WIDTH = /[\p{Mn}\p{Me}\p{Cc}\p{Cf}]/u
const EMOJI = /\p{Extended_Pictographic}/u

function isWide(cp: number): boolean {
  return (cp >= 0x1100 && cp <= 0x115f) ||
    (cp >= 0x2e80 && cp <= 0xa4cf) ||
    (cp >= 0xac00 && cp <= 0xd7a3) ||
    (cp >= 0xf900 && cp <= 0xfaff) ||
    (cp >= 0xfe30 && cp <= 0xfe4f) ||
    (cp >= 0xff00 && cp <= 0xff60) ||
    (cp >= 0xffe0 && cp <= 0xffe6) ||
    (cp >= 0x20000 && cp <= 0x3fffd)
}

function charEm(ch: string, table: Map<string, number>): number {
  const direct = table.get(ch)
  if (direct !== undefined) return direct
  if (ZERO_WIDTH.test(ch)) return 0
  // A decomposable accented letter: its base letter measured the same or wider.
  const base = ch.normalize('NFD').charAt(0)
  if (base !== ch) {
    const b = table.get(base)
    if (b !== undefined) return b
  }
  if (EMOJI.test(ch)) return EMOJI_EM
  return isWide(ch.codePointAt(0) ?? 0) ? WIDE_EM : FALLBACK_EM
}

/**
 * The width a string will take when drawn in the chart font, in px (= SVG user
 * units at the chart's own scale). Iterates by CODE POINT, so an astral character
 * counts once.
 */
export function estimateTextWidth(text: string, fontSize: number, fontWeight: number = 400): number {
  const table = TABLE[nearestWeight(fontWeight)]
  let em = 0
  for (const ch of text) em += charEm(ch, table)
  return em * fontSize
}

/** Measures a string; `estimateTextWidth` unless a caller (a test) supplies another. */
export type TextMeasurer = (text: string, fontSize: number, fontWeight: number) => number

/**
 * The font's line box above and below the baseline, in em — MEASURED (the SVG
 * `getBBox()` of the bundled font at 100 px: 104 px above the baseline, 22 below).
 *
 * ⚠️ **The line box, not the ink, on purpose.** Digits and capitals ink only 0.76 em
 * above the baseline, so the ink box would let rows of labels sit closer. But the
 * collision probe the audit runs and the real-browser checks that follow read
 * `getBoundingClientRect()`, which is this line box; a module that judged by ink
 * would accept placements its own guards then report. On the live 44-bar chart
 * these boxes reproduced the browser's own overlap counts exactly (43 pairs at
 * 928 px, 166 at 368 px — Phase 0's numbers).
 */
export const LINE_ASCENT_EM = 1.04
export const LINE_DESCENT_EM = 0.22

/** The height of one line of chart text, in px. */
export function lineHeight(fontSize: number): number {
  return (LINE_ASCENT_EM + LINE_DESCENT_EM) * fontSize
}

// ---------------------------------------------------------------------------
// Boxes
// ---------------------------------------------------------------------------

/**
 * Do two boxes come closer than `gap` — on BOTH axes? Boxes that only touch
 * (distance exactly `gap`) do not count.
 *
 * ⚠️ Both axes, always: two labels sharing an x-range on different lines read
 * perfectly well, and an x-only test would hide them — the opposite defect, and
 * just as invisible (#787).
 */
export function boxesOverlap(a: Box, b: Box, gap: number = 0): boolean {
  return a.left < b.right + gap && b.left < a.right + gap &&
    a.top < b.bottom + gap && b.top < a.bottom + gap
}

/** Is `inner` wholly inside `outer` (to within `tolerance`)? */
export function boxInside(inner: Box, outer: Box, tolerance: number = 0.5): boolean {
  return inner.left >= outer.left - tolerance && inner.right <= outer.right + tolerance &&
    inner.top >= outer.top - tolerance && inner.bottom <= outer.bottom + tolerance
}

/**
 * The line box of an upright text a chart already draws at (`x`, `baseline`) with this
 * `text-anchor` — for text placed by its own rule (a row's name, an axis note) that
 * labels must still keep clear of, passed to `placeLabels` as a mark.
 */
export function textBoxAt(
  width: number,
  fontSize: number,
  x: number,
  baseline: number,
  anchor: 'start' | 'middle' | 'end',
): Box {
  const left = anchor === 'start' ? x : anchor === 'end' ? x - width : x - width / 2
  return {
    left, right: left + width,
    top: baseline - LINE_ASCENT_EM * fontSize, bottom: baseline + LINE_DESCENT_EM * fontSize,
  }
}

/**
 * `text` as drawn in `maxWidth` px: whole when it fits, else cut at a code point and
 * ended with "…". The full text belongs in the element's `<title>` whenever this cuts.
 * Returns "…" alone when not even one character and the ellipsis fit.
 */
export function truncateToWidth(
  text: string,
  maxWidth: number,
  fontSize: number,
  fontWeight: number = 400,
  measure: TextMeasurer = estimateTextWidth,
): string {
  if (measure(text, fontSize, fontWeight) <= maxWidth) return text
  const chars = Array.from(text)
  // The longest prefix whose "prefix…" fits: widths only grow with length, so search.
  let lo = 0
  let hi = chars.length - 1
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2)
    if (measure(chars.slice(0, mid).join('') + '…', fontSize, fontWeight) <= maxWidth) lo = mid
    else hi = mid - 1
  }
  return chars.slice(0, lo).join('').trimEnd() + '…'
}

// ---------------------------------------------------------------------------
// One label's box and how to draw it
// ---------------------------------------------------------------------------

/** Upright reads left to right; turned is rotated −90°, reading bottom to top. */
export type Orientation = 'upright' | 'turned'

/** One rung of a label's ladder: where its box sits relative to a point. */
export interface LabelPosition {
  /** The point the label belongs to: a bar's top centre, a dot's centre, a line's end. */
  x: number
  y: number
  /**
   * Which side of the point the box sits on. `above` / `below` centre the box on
   * `x`; `right` / `left` centre it on `y`; `centre` centres it on the point.
   */
  side: 'above' | 'below' | 'right' | 'left' | 'centre'
  /** Space between the point and the box's near edge, in px (ignored for `centre`). */
  offset?: number
  orientation?: Orientation
  /**
   * The box must lie wholly inside this one — e.g. an inside label within its own
   * bar, replacing each chart's own proxy (`height < 30`, `width <= 40`).
   */
  within?: Box
}

/** What the renderer draws: the attributes of one SVG `<text>`. */
export interface LabelRender {
  x: number
  y: number
  textAnchor: 'start' | 'middle' | 'end'
  /** `rotate(-90, x, y)` for a turned label; absent for an upright one. */
  transform?: string
}

export interface PositionedLabel {
  box: Box
  render: LabelRender
}

/**
 * The box a label occupies at one position, and the `<text>` attributes that draw
 * it there. Both come from the same arithmetic, so what is drawn is what was judged.
 *
 * A turned label's box is its upright box turned on its side: as wide as a line is
 * tall, as tall as the text is long.
 */
export function positionLabel(
  width: number,
  fontSize: number,
  position: LabelPosition,
): PositionedLabel {
  const { x, y, side, offset = 0, orientation = 'upright' } = position
  const ascent = LINE_ASCENT_EM * fontSize
  const descent = LINE_DESCENT_EM * fontSize
  const turned = orientation === 'turned'
  const boxW = turned ? ascent + descent : width
  const boxH = turned ? width : ascent + descent

  let left: number
  let top: number
  switch (side) {
    case 'above': left = x - boxW / 2; top = y - offset - boxH; break
    case 'below': left = x - boxW / 2; top = y + offset; break
    case 'right': left = x + offset; top = y - boxH / 2; break
    case 'left': left = x - offset - boxW; top = y - boxH / 2; break
    case 'centre': left = x - boxW / 2; top = y - boxH / 2; break
  }
  const box: Box = { left, top, right: left + boxW, bottom: top + boxH }

  if (!turned) {
    // Anchor on the side nearest the point, so an estimate that errs wide leaves
    // its slack on the far side instead of pushing the text off its point.
    const textAnchor = side === 'right' ? 'start' : side === 'left' ? 'end' : 'middle'
    const ax = textAnchor === 'start' ? box.left : textAnchor === 'end' ? box.right : (box.left + box.right) / 2
    return { box, render: { x: ax, y: box.top + ascent, textAnchor } }
  }

  // rotate(-90) about the anchor maps the text's own (dx, dy) to (dy, -dx): the text
  // runs UP from the anchor, and its glyphs span [ax - ascent, ax + descent] across.
  const ax = box.left + ascent
  let ay: number
  let textAnchor: LabelRender['textAnchor']
  if (side === 'above') { textAnchor = 'start'; ay = box.bottom } else if (side === 'below') {
    textAnchor = 'end'; ay = box.top
  } else { textAnchor = 'middle'; ay = (box.top + box.bottom) / 2 }
  return { box, render: { x: ax, y: ay, textAnchor, transform: `rotate(-90, ${ax}, ${ay})` } }
}

// ---------------------------------------------------------------------------
// Placing many labels
// ---------------------------------------------------------------------------

export type LabelKey = string | number

export interface LabelRequest {
  /** Identifies the label, and the marks it owns (see `Mark.owner`). */
  key: LabelKey
  text: string
  fontSize: number
  fontWeight?: number
  /**
   * The drawn width, when the caller knows it better than one measurement of `text` — a run
   * in two styles (a horizontal bar's value and its muted `(n=…)`, `BarLabelLayer`). Absent:
   * `text` measured at `fontSize` and `fontWeight`.
   */
  width?: number
  /** Higher is placed first; ties keep input order. Default 0. */
  priority?: number
  /** The ladder, tried in order; the first position that fits wins. Empty = hidden. */
  positions: readonly LabelPosition[]
}

/** Something a label must not be drawn on: a bar, a dot, a CI line's box. */
export interface Mark extends Box {
  /** A label never collides with its own mark (an inside label sits on its bar). */
  owner?: LabelKey
}

export interface PlacedLabel {
  key: LabelKey
  text: string
  shown: boolean
  /** Index of the position used in the label's ladder; −1 when hidden. */
  rung: number
  orientation: Orientation | null
  box: Box | null
  render: LabelRender | null
}

export interface LabelLayout {
  /** One entry per request, in REQUEST order (not placement order). */
  labels: PlacedLabel[]
  shown: number
  hidden: number
  total: number
}

export interface PlaceLabelsParams {
  labels: readonly LabelRequest[]
  marks?: readonly Mark[]
  /** Every shown label lies inside this box — the plot's or the chart's edges. */
  bounds?: Box
  /** Space required between a label and any other label or mark, in px. Default 2. */
  gap?: number
  /**
   * `per-label` (default): each label climbs its own ladder, so a crowded chart
   * can mix upright and turned labels. `shared`: every label uses the same rung,
   * whichever shows the most labels (a tie keeps the earlier rung). `together`:
   * every label starts on that same rung, and a label that cannot stand on it may
   * still take another rung of its own ladder where that fits.
   *
   * ⚠️ **Why `together` exists (D1, decided 2026-12-07d — the bars use it).**
   * `per-label` shows the FEWEST labels on a crowded chart: upright labels claim room
   * first and block the turned ones (the 44 bars at 928 px: 21 of 44, against 44 of
   * 44 turned together). `shared` hid a 100 % bar's label at full width — the bar
   * touches the plot's top, so a turned label has no room, though an upright one fits
   * (*Math_Anxiety* by school: 32 of 33). `together` keeps both: one orientation for
   * the chart, and the exception where the chart's rung cannot hold a label.
   */
  ladder?: 'per-label' | 'shared' | 'together'
  measure?: TextMeasurer
}

/** Default space between a placed label and its neighbours. */
export const LABEL_GAP = 2

/**
 * The line under a chart that could not label every mark — #1757's say-why convention, in
 * the app and in every export (it sits inside the chart's figure, which both captures take).
 * Worded by D1 (2026-12-07d): it claims no ORDER for what is shown, because on a crowded
 * chart the bars decide which labels fit, not their size alone.
 */
export function hiddenValuesNote(shown: number, total: number): string {
  return `${shown} of ${total} values shown; the rest do not fit at this width.`
}

function placeOnce(
  labels: readonly LabelRequest[],
  ladders: ReadonlyArray<ReadonlyArray<{ rung: number; position: LabelPosition }>>,
  widths: readonly number[],
  marks: readonly Mark[],
  bounds: Box | undefined,
  gap: number,
): LabelLayout {
  const order = labels.map((_, i) => i).sort((a, b) =>
    ((labels[b].priority ?? 0) - (labels[a].priority ?? 0)) || (a - b))
  const placedBoxes: Box[] = []
  const result: PlacedLabel[] = labels.map(l => ({
    key: l.key, text: l.text, shown: false, rung: -1, orientation: null, box: null, render: null,
  }))
  for (const i of order) {
    const label = labels[i]
    for (const { rung, position } of ladders[i]) {
      const { box, render } = positionLabel(widths[i], label.fontSize, position)
      if (bounds && !boxInside(box, bounds)) continue
      if (position.within && !boxInside(box, position.within)) continue
      if (marks.some(m => m.owner !== label.key && boxesOverlap(box, m, gap))) continue
      if (placedBoxes.some(p => boxesOverlap(box, p, gap))) continue
      placedBoxes.push(box)
      result[i] = {
        key: label.key, text: label.text, shown: true, rung,
        orientation: position.orientation ?? 'upright', box, render,
      }
      break
    }
  }
  const shown = result.filter(r => r.shown).length
  return { labels: result, shown, hidden: result.length - shown, total: result.length }
}

/**
 * Place every label of a chart at once: in priority order, each takes the first
 * position on its ladder whose box stays inside `bounds` (and its `within`), is not
 * on any mark but its own, and is not on any label placed before it. A label with
 * no such position is hidden, and the layout counts it, so the chart can say what
 * it did not show (the #1757 convention: say why, in the app and in every export).
 */
export function placeLabels(params: PlaceLabelsParams): LabelLayout {
  const { labels, marks = [], bounds, gap = LABEL_GAP, ladder = 'per-label', measure = estimateTextWidth } = params
  const widths = labels.map(l => l.width ?? measure(l.text, l.fontSize, l.fontWeight ?? 400))
  const full = labels.map(l => l.positions.map((position, rung) => ({ rung, position })))
  if (ladder === 'per-label') return placeOnce(labels, full, widths, marks, bounds, gap)

  const rungs = Math.max(0, ...labels.map(l => l.positions.length))
  let best: LabelLayout | null = null
  let bestRung = 0
  for (let k = 0; k < rungs; k++) {
    const only = full.map(steps => steps.filter(s => s.rung === k))
    const layout = placeOnce(labels, only, widths, marks, bounds, gap)
    if (!best || layout.shown > best.shown) { best = layout; bestRung = k }
  }
  if (ladder === 'shared') return best ?? placeOnce(labels, full, widths, marks, bounds, gap)

  // `together`: the chart's rung first for every label, then the rest of its own ladder in order.
  const reordered = full.map(steps => [
    ...steps.filter(s => s.rung === bestRung),
    ...steps.filter(s => s.rung !== bestRung),
  ])
  return placeOnce(labels, reordered, widths, marks, bounds, gap)
}
