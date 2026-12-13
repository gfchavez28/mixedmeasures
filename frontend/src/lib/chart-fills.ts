/**
 * How a chart tells its groups apart — the colour each group is drawn in, and the pattern it
 * takes once the colours run out (D3, decided 2026-12-08; the chart-legibility build's Phase 3
 * step 2, the internal design notes).
 *
 * - **Eight group colours** (`GROUP_COMPARISON_COLORS`), today's four first, so a chart of up to
 *   four groups looks exactly as it did — on the page and on every Canvas already saved.
 * - **Past the eighth, a colour comes round again WITH a pattern**: diagonal lines on its second
 *   pass round the palette, dots on its third, and so on (`REPEAT_PATTERNS`), so no two groups
 *   are drawn alike until `palette × (1 + REPEAT_PATTERNS.length)` (64 with eight colours). It
 *   was `i % 4` with nothing else: on the bundled example's nine schools, three were the same
 *   purple bar (#1889 (a), #1912 (a)).
 * - **A line chart** has no fill to pattern; each group takes a marker of its own (a cycle of
 *   five against eight colours) and a dashed line on its colour's second pass (`lineStyle`).
 *
 * Any palette works the same way — a chosen *Color palette* of five colours patterns its sixth
 * group. The pattern drawing itself lives in ONE component (`components/charts/ChartPatterns.tsx`),
 * read by both the bars and the legend swatches: drawn twice, they disagreed (a CSS gradient's
 * 45° is an SVG pattern's 135° — the legend named the wrong school; found building D3's pictures).
 *
 * **The *Patterns* option** (`ChartFormatting.patterns`, decided 2026-12-08 — *"yes add a pattern
 * option"* — after B's eight colours measured as about two greys in print, L* 39–47 | 56–59):
 * - `off` (the default) — the above: patterns only once the colours run out.
 * - `color` — every group from the first takes a pattern of its own over its colour, solid first
 *   (`COLOR_MODE_PATTERNS`, seven against eight colours, so colour × pattern stays unique to 56).
 * - `bw` — black and white: ten fills of ink on paper (`BW_FILLS`), every bar outlined, every line
 *   and dot in ink, every group's name in the text colour.
 * What was approved is pictured in the internal design notes
 */
import {
  GROUP_COMPARISON_COLORS, resolveColorPalette, resolveGroupTextColors, toPatternMode,
  type ChartFormatting, type PatternMode,
} from './chart-data'
import { getContrastColor } from './utils'
import type { Box } from './chart-text-layout'

export { toPatternMode, type PatternMode } from './chart-data'

/** A pattern's marks over a ground: white over a group's colour, or ink on paper in black and white. */
export type PatternKind = 'diagonal' | 'dots' | 'crosshatch' | 'horizontal' | 'vertical' | 'backDiagonal' | 'grid'

/** The pattern a colour takes on its 2nd, 3rd, … pass round the palette. */
export const REPEAT_PATTERNS: readonly PatternKind[] = ['diagonal', 'dots', 'crosshatch', 'horizontal', 'vertical', 'backDiagonal', 'grid']

/**
 * What one group (or series) is drawn with: a colour, and a pattern over it or none. `mark` and
 * `markOpacity` colour the pattern's marks (white at 0.8 when absent); `outline` strokes the bar.
 */
export interface SeriesFill {
  color: string
  pattern: PatternKind | null
  mark?: string
  markOpacity?: number
  outline?: string
}

// ── The Patterns option ─────────────────────────────────────────────────────

export const PATTERN_MODES: readonly PatternMode[] = ['off', 'color', 'bw']

export const PATTERN_MODE_LABELS = {
  off: 'Off',
  color: 'With color',
  bw: 'Black and white',
} satisfies Record<PatternMode, string>

/** *With color*: the pattern of the `i`-th group is `COLOR_MODE_PATTERNS[i % 7]` (`null` = solid). */
export const COLOR_MODE_PATTERNS: readonly (PatternKind | null)[] = [null, 'diagonal', 'dots', 'horizontal', 'crosshatch', 'vertical', 'backDiagonal']

/** *Black and white*: the `i`-th group's fill is `BW_FILLS[i % 10]` — an eleventh group repeats the first. */
export const BW_FILLS: readonly ('ink' | 'paper' | 'grey' | PatternKind)[] = [
  'ink', 'paper', 'diagonal', 'dots', 'grey', 'horizontal', 'crosshatch', 'vertical', 'backDiagonal', 'grid',
]

/**
 * The ink a black-and-white chart is drawn in, and its paper. On the dark chart the two swap
 * places (light ink on dark paper): dark ink there would vanish into the chart's own ground.
 */
export interface BwInk { ink: string; paper: string; grey: string }
export const BW_LIGHT: BwInk = { ink: '#262626', paper: '#ffffff', grey: '#b5b5b5' }
export const BW_DARK: BwInk = { ink: '#e5e7eb', paper: '#1f2937', grey: '#4b5563' }
export function bwInk(dark: boolean): BwInk {
  return dark ? BW_DARK : BW_LIGHT
}

/** A black-and-white bar's outline, in px. */
export const BW_OUTLINE_WIDTH = 0.75

/**
 * The fill of the `index`-th series whose colour is `color`, under `mode` — the one rule every
 * chart reads, so a group's bar, its legend swatch and a stacked segment cannot disagree.
 * `paletteLength` is how many colours the series' palette holds (`off` patterns past it).
 */
export function fillFor(index: number, color: string, paletteLength: number, mode: PatternMode = 'off', dark = false): SeriesFill {
  if (mode === 'bw') {
    const { ink, paper, grey } = bwInk(dark)
    const kind = BW_FILLS[index % BW_FILLS.length]
    if (kind === 'ink') return { color: ink, pattern: null, outline: ink }
    if (kind === 'paper') return { color: paper, pattern: null, outline: ink }
    if (kind === 'grey') return { color: grey, pattern: null, outline: ink }
    return { color: paper, pattern: kind, mark: ink, markOpacity: 1, outline: ink }
  }
  if (mode === 'color') {
    return { color, pattern: COLOR_MODE_PATTERNS[index % COLOR_MODE_PATTERNS.length] }
  }
  const pass = Math.floor(index / Math.max(1, paletteLength))
  return { color, pattern: pass === 0 ? null : REPEAT_PATTERNS[(pass - 1) % REPEAT_PATTERNS.length] }
}

/** A chart drawn in ONE colour (no groups to tell apart): the colour, or ink in black and white. */
export function singleFill(color: string, mode: PatternMode = 'off', dark = false): SeriesFill {
  if (mode !== 'bw') return { color, pattern: null }
  const { ink } = bwInk(dark)
  return { color: ink, pattern: null, outline: ink }
}

/** A line's or a dot's colour: its own, or ink in black and white. */
export function inkOr(color: string, mode: PatternMode = 'off', dark = false): string {
  return mode === 'bw' ? bwInk(dark).ink : color
}

/** The SVG stroke a bar of this fill takes — black and white outlines every bar. */
export function outlineProps(fill: SeriesFill): { stroke?: string; strokeWidth?: number } {
  return fill.outline ? { stroke: fill.outline, strokeWidth: BW_OUTLINE_WIDTH } : {}
}

/**
 * A value label drawn INSIDE a bar of this fill: black or white, whichever reads on the bar's
 * ground (`getContrastColor` — at worst 4.70:1 over every palette's fills), and on a patterned
 * bar a BACKING of the ground under the label, so the marks do not run through the figures. Under
 * every *Patterns* setting (#1942, the developer's *"Yes, let's have the labels be black or
 * white"*, 2026-12-11b): with Patterns off the label was always white, below 4.5:1 on 15 of the
 * default stacked bar's 16 answer colours (yellow 1.92:1).
 *
 * 🔴 #1983 — the backing was a 3-px HALO (a stroke of the ground around each glyph), which clears
 * marks AROUND the figures and none INSIDE them: *With color*'s white stripes ran through white
 * digits on dark red and red bars (*"13.3%"*, *"46.7%"* read as broken figures, on screen and in
 * every exported image). The label now sits on a rectangle of its bar's own colour
 * (`labelBackingRect`), drawn by both label layers before the text.
 */
export function insideLabelPaint(fill: SeriesFill): { color: string; backing: string | null } {
  return { color: getContrastColor(fill.color), backing: fill.pattern ? fill.color : null }
}

/** How far a label's backing reaches past its text box (#1983): enough to clear a pattern's mark at the glyph edge. */
export const LABEL_BACKING_PAD_X = 3
export const LABEL_BACKING_PAD_Y = 1

/**
 * The backing `<rect>` under a label whose box `placeLabels` decided (#1983), held inside `bar`.
 *
 * An inside label's box lies within its bar but may touch its edges, so the padding alone reached
 * PAST a thin bar — a tab of the bar's colour 1 px above and below it, and on a narrow bar up to
 * 3 px into the gap beside it (12-13c, seen in the after-picture). Clipped to the bar, the backing
 * only ever clears the bar's own pattern; its corners are square where it meets the bar's edge.
 */
export function labelBackingRect(box: Box, bar?: Box): { x: number; y: number; width: number; height: number; rx: number } {
  let left = box.left - LABEL_BACKING_PAD_X
  let right = box.right + LABEL_BACKING_PAD_X
  let top = box.top - LABEL_BACKING_PAD_Y
  let bottom = box.bottom + LABEL_BACKING_PAD_Y
  let clipped = false
  if (bar) {
    if (left < bar.left) { left = bar.left; clipped = true }
    if (right > bar.right) { right = bar.right; clipped = true }
    if (top < bar.top) { top = bar.top; clipped = true }
    if (bottom > bar.bottom) { bottom = bar.bottom; clipped = true }
  }
  return { x: left, y: top, width: Math.max(0, right - left), height: Math.max(0, bottom - top), rx: clipped ? 0 : 2 }
}

/**
 * A group comparison's formatting: the Comparisons *Appearance* section's palette and *Patterns*,
 * saved as `rc_palette` / `rc_patterns`. The Analysis page and a Canvas embed both build it here —
 * the embed was handed the DESCRIPTIVE `formatting`, so it drew the Descriptives palette (#1919).
 */
export function comparisonFormatting(palette: unknown, patterns: unknown): Pick<ChartFormatting, 'colorPalette' | 'patterns'> {
  return {
    colorPalette: typeof palette === 'string' && palette !== '' ? palette : 'default',
    patterns: toPatternMode(patterns),
  }
}

/** A legend swatch's side: patterns need room to be read, so they draw at 14 px. */
export function swatchSize(mode: PatternMode, size: number): number {
  return mode === 'off' ? size : Math.max(size, 14)
}

/**
 * The colour each group's NAME is drawn in. Under the *Default* palette, the group's own shade,
 * readable in the chart's theme (`resolveGroupTextColors`). Under a CHOSEN palette (*Warm*,
 * *Monochrome*, …) and in black and white, the chart's text colour (`textColor`): a chosen
 * palette's colours are fills, and its pale ones made pale names — *Warm*'s cream 1.14:1 on a
 * light chart, *Blue*'s navy 1.40:1 on a dark one (#1918; decided 2026-12-11b on pictures,
 * option (i)). The group's colour stays on the swatch or dot beside its name (`groupDotColors`).
 */
export function groupNameColors(
  groupValues: string[], paletteName: string, mode: PatternMode, dark: boolean, textColor: string,
): Record<string, string> {
  if (mode !== 'bw' && paletteName === 'default') return resolveGroupTextColors(groupValues, paletteName, dark)
  const out: Record<string, string> = {}
  for (const gv of groupValues) out[gv] = textColor
  return out
}

/**
 * The colour of the DOT beside a group's name where nothing else on the chart carries the group's
 * colour — the stacked bar's and the heatmap's grouped rows, whose segments and cells are coloured
 * by answer. Under *Default* the name's own shade (as before #1918's palette half); under a chosen
 * palette the palette's colour, now that the name is in the text colour; in black and white the
 * text colour. Indexed over the group values given, as the names are.
 */
export function groupDotColors(
  groupValues: string[], paletteName: string, mode: PatternMode, dark: boolean, textColor: string,
): Record<string, string> {
  if (mode === 'bw' || paletteName === 'default') return groupNameColors(groupValues, paletteName, mode, dark, textColor)
  const palette = groupPalette(paletteName)
  const out: Record<string, string> = {}
  groupValues.forEach((gv, i) => { out[gv] = palette[i % palette.length] })
  return out
}

/** An id safe inside `url(#…)` (React's `useId` holds characters a CSS url reference does not take). */
export function safeId(raw: string): string {
  return raw.replace(/[^a-zA-Z0-9_-]/g, '')
}

/** The colours a chart's GROUPS take: the eight group colours, or a chosen palette's. */
export function groupPalette(paletteName: string): readonly string[] {
  return paletteName === 'default' ? GROUP_COMPARISON_COLORS : resolveColorPalette(paletteName)
}

/** The fill of the `index`-th series over `palette`. */
export function seriesFill(index: number, palette: readonly string[], mode: PatternMode = 'off', dark = false): SeriesFill {
  return fillFor(index, palette[index % palette.length], palette.length, mode, dark)
}

/** Every group's fill, by its position in `groupValues` (the drawn order). */
export function resolveGroupFills(
  groupValues: readonly string[], paletteName: string, mode: PatternMode = 'off', dark = false,
): Record<string, SeriesFill> {
  const palette = groupPalette(paletteName)
  const fills: Record<string, SeriesFill> = {}
  groupValues.forEach((gv, i) => { fills[gv] = seriesFill(i, palette, mode, dark) })
  return fills
}

/**
 * A stacked bar's segments: each answer keeps its colour (a custom one included) and takes its
 * fill by position — so under Off an answer past the palette is patterned, as a group is.
 */
export function resolveSegmentFills(
  labels: readonly string[], colors: Record<string, string>, paletteName: string, mode: PatternMode = 'off', dark = false,
): Record<string, SeriesFill> {
  const n = resolveColorPalette(paletteName).length
  const fills: Record<string, SeriesFill> = {}
  labels.forEach((label, i) => { fills[label] = fillFor(i, colors[label], n, mode, dark) })
  return fills
}

// ── Lines ───────────────────────────────────────────────────────────────────

/** A line chart's markers, one per group in a cycle of five (#1912 (a)). */
export const LINE_MARKERS = ['circle', 'square', 'diamond', 'triangle', 'triangleDown'] as const
export type LineMarker = typeof LINE_MARKERS[number]

/** A line's dash on its colour's 1st, 2nd, … pass round the palette (`undefined` = solid). */
export const LINE_DASHES: readonly (string | undefined)[] = [undefined, '6 3', '2 3', '8 3 2 3']

/** Under the *Patterns* option a line's dash is its pattern: solid, dashed, dotted, in turn. */
export const PATTERN_LINE_DASHES: readonly (string | undefined)[] = LINE_DASHES.slice(0, 3)

/**
 * The `index`-th group's line: a marker from a cycle of five, and solid until its colour comes
 * round again. #1912 (a): colour, dash and marker cycled `% 4` together, so the fifth line was
 * drawn exactly like the first. Five markers against eight colours keep (colour, marker)
 * distinct to 40 groups; the dash keeps the line distinct past that.
 *
 * Under the *Patterns* option every line takes a dash of its own from the first (`i % 3`), so a
 * black-and-white chart's ink lines differ by marker AND dash — (marker, dash) unique to 15.
 */
export function lineStyle(index: number, paletteLength: number, mode: PatternMode = 'off'): { marker: LineMarker; dash: string | undefined } {
  const marker = LINE_MARKERS[index % LINE_MARKERS.length]
  if (mode !== 'off') return { marker, dash: PATTERN_LINE_DASHES[index % PATTERN_LINE_DASHES.length] }
  const pass = Math.floor(index / paletteLength)
  return { marker, dash: LINE_DASHES[pass % LINE_DASHES.length] }
}
