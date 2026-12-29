/**
 * Pure data transformation functions for chart rendering.
 * No React, no side effects — boundary between API data and chart components.
 */
import { getHslTextColor } from './utils'
import { metricDisplayLabel } from './metric-label'
import { NO_VALUE, undefinedTooltip } from './stat-format'
import { VALUE_NUMERIC_TYPES } from './dataset-constants'

import type {
  MetricDefinitionResponse,
  MetricDefinitionSummaryResponse,
  MetricType as MetricTypeFromApi,
  AnalysisDomainResponse,
} from './api'

/**
 * Opaque server JSON accessed via dynamic property names.
 * Used to narrow `Record<string, unknown>` at consumption boundaries.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type JsonRecord = Record<string, any>


// ── Constants ──────────────────────────────────────────────────────────────────

/**
 * The eight colours a chart's groups take (D3, decided 2026-12-08 — see `lib/chart-fills.ts`, which
 * also says what a ninth group is drawn with). The first four are the four this list held until
 * then, so a chart of up to four groups looks as it did; the rest (green, pink, blue, gold) were
 * searched, not picked: every order kept that clears the dataviz validator's adjacent gates (OKLab
 * ΔE under simulated deutan/protan ≥ 8, unsimulated ≥ 15) and ≥ 3:1 on the light chart surface.
 * `group-palette.test.ts` re-runs those checks — a change to this list must pass them.
 */
export const GROUP_COMPARISON_COLORS = ['#7c3aed', '#ea580c', '#0891b2', '#be123c', '#16a34a', '#ec4899', '#1d4ed8', '#a16207']

/** WCAG AA-safe (≥4.5:1 on the light chart surface) darker shades of GROUP_COMPARISON_COLORS, for a group's NAME. */
export const GROUP_TEXT_COLORS = ['#6d28d9', '#c2410c', '#0e7490', '#9f1239', '#00872e', '#d32d84', '#1d4ed8', '#a16207']

/**
 * The same names on the DARK chart surface (≥4.5:1 there): lighter shades of the same hues. The light
 * shades were used in both themes, so on a dark chart the crimson name measured 2.00:1 and the violet
 * 2.26:1 (seen building D3's pictures, 2026-12-08).
 */
export const GROUP_TEXT_COLORS_DARK = ['#a46cff', '#ee5b14', '#1997b8', '#f45167', '#16a34a', '#f04c9c', '#4c86ff', '#be7d31']

/** Canonical category color palette used for charts, domains, and code categories. */
export const CATEGORY_COLORS = [
  '#3b82f6', '#8b5cf6', '#ec4899', '#f97316', '#14b8a6', '#eab308',
  '#ef4444', '#22c55e', '#6366f1', '#06b6d4', '#f43f5e', '#a855f7',
  '#f59e0b', '#0ea5e9', '#84cc16', '#78716c',
]

/** Decimal places for displaying percentages and metric values in charts and tables. */
export const DISPLAY_PRECISION = 1

/** Shared chart theme colors used across DumbbellChart, HeatmapTable, and HorizontalBarChart. */
export const CHART_COLORS = {
  /** Grid lines */
  grid: '#e5e7eb',
  /** Axis lines and connecting lines */
  axis: '#d1d5db',
  /** Primary text (labels, ticks) */
  text: '#374151',
  /** Dark text (cell values, metric labels) */
  textDark: '#1a1a1a',
  /** Muted/secondary text (n counts, footnotes) */
  textMuted: '#6b7280',
  /** Reference lines and CI whiskers */
  reference: '#9ca3af',
  /** Line overlay stroke */
  lineOverlay: '#6b7280',
  /** Accent color for primary data series */
  accent: '#3b82f6',
} as const

/** Type for chart color palettes (light or dark). */
export type ChartColorPalette = Record<keyof typeof CHART_COLORS, string>

/**
 * Whether a chart draws on the dark surface, from the palette `useChartColors()` returned (it hands
 * back `CHART_COLORS_DARK` itself in the dark theme). Read this way rather than through `useTheme`,
 * which throws outside a ThemeProvider — and chart tests stub `useChartColors` alone.
 */
export function chartIsDark(colors: ChartColorPalette): boolean {
  return colors === CHART_COLORS_DARK
}

/** Dark-mode chart theme colors — same keys as CHART_COLORS. */
export const CHART_COLORS_DARK: ChartColorPalette = {
  grid: '#374151',
  axis: '#4b5563',
  text: '#d1d5db',
  textDark: '#f3f4f6',
  textMuted: '#9ca3af',
  reference: '#6b7280',
  lineOverlay: '#9ca3af',
  accent: '#60a5fa',
} as const

export type VariableNMode = 'off' | 'differing' | 'all'

// ── Chart formatting ─────────────────────────────────────────────────────────

/** Percentage of horizontal space allocated to the data (bars/cells). 'auto' sizes labels by content. */
export type DataWidthMode = 'auto' | '75%' | '50%' | '25%'

export type DataLabelPosition = 'outside' | 'inside' | 'none'

/**
 * The *Patterns* option (decided 2026-12-08): off · patterns with colour · black and white.
 * `lib/chart-fills.ts` says what each draws; `toPatternMode` reads a stored value.
 */
export type PatternMode = 'off' | 'color' | 'bw'

/** A stored value as a mode: anything unknown (an older chart, a hand-edited file) is `off`. */
export function toPatternMode(value: unknown): PatternMode {
  return value === 'color' || value === 'bw' ? value : 'off'
}

export interface ChartFormatting {
  labelFontSize: number
  axisFontSize: number
  titleFontSize: number
  dataLabelFontSize: number
  barSize: number
  colorPalette: string
  customColors: Record<string, string>
  heatmapPreset: string
  heatmapLabelFontSize: number
  pointSize: number
  referenceLine: number | null
  dataWidth: DataWidthMode
  dataLabels: DataLabelPosition
  xAxisMin: number | null
  xAxisMax: number | null
  /**
   * #522 — manual histogram bin width. `null` = let the data choose
   * (Freedman–Diaconis), which is the honest default; a number overrides it and
   * the chart's own footnote says which of the two produced the bins.
   *
   * Lives in `formatting` rather than a bespoke URL param because it IS a
   * display option — like `barSize` — and formatting already rides the material
   * config, so a saved histogram keeps the bins the researcher chose.
   */
  binWidth: number | null
  /**
   * The *Patterns* option, beside *Color palette*: `off` (the default — patterns only past the
   * palette), `color` (a pattern for every group over its colour) or `bw` (ink on paper). Saved
   * with the chart in `formatting`, so a Canvas embed draws what was chosen.
   */
  patterns: PatternMode
}

export const DEFAULT_FORMATTING: ChartFormatting = {
  labelFontSize: 12,
  axisFontSize: 12,
  titleFontSize: 16,
  dataLabelFontSize: 12,
  barSize: 24,
  colorPalette: 'default',
  customColors: {},
  heatmapPreset: 'green',
  heatmapLabelFontSize: 12,
  pointSize: 5,
  referenceLine: null,
  dataWidth: 'auto',
  dataLabels: 'outside',
  xAxisMin: null,
  xAxisMax: null,
  binWidth: null,
  patterns: 'off',
}

/**
 * Compute the YAxis pixel width for a recharts chart given container width and dataWidth mode.
 * Returns undefined for 'auto' (let the chart compute its own width).
 */
export function computeYAxisWidth(
  containerWidth: number | undefined,
  dataWidth: DataWidthMode,
): number | undefined {
  if (dataWidth === 'auto' || !containerWidth || containerWidth <= 0) return undefined
  const dataRatio = parseInt(dataWidth) / 100 // 0.75, 0.50, or 0.25
  return Math.round(containerWidth * (1 - dataRatio))
}

/** #1924 — the most of a horizontal chart's own width its name column may take. */
export const NAME_COLUMN_MAX_SHARE = 0.4

/**
 * #1924 — a horizontal bar chart's NAME column: the longest name's estimate held between the chart's
 * floor and cap, as before, and never wider than `NAME_COLUMN_MAX_SHARE` of the chart's own width —
 * so on a narrow chart a long name wraps onto its second line (every such chart sizes its rows by
 * `wrapLabel`) before it takes the plot. The column was the name's width whatever the chart's: at a
 * 640-px window *"Student Assessments: Math_Anxiety"* took about 230 of a 368-px stacked bar, its
 * plot about 95 px, and no share fitted a segment (*"0 of 5 values shown"*). Over the share the
 * column goes below the floor too: the plot is what the chart is for. An unknown width (before the
 * first measure, or jsdom's 0) keeps the name's width.
 */
export function nameColumnWidth(
  longestChars: number,
  containerWidth: number | undefined,
  bounds: { min: number; max: number },
): number {
  const natural = Math.min(bounds.max, Math.max(bounds.min, longestChars * 7))
  if (!containerWidth || containerWidth <= 0) return natural
  return Math.min(natural, Math.round(containerWidth * NAME_COLUMN_MAX_SHARE))
}

/**
 * Split a label into multiple lines for SVG rendering, wrapping at word boundaries.
 * Returns array of line strings. If the label fits in maxChars, returns [label].
 *
 * #1924: THREE lines by default. Every caller that takes the default is a horizontal chart's name
 * column (the vertical and line charts pass their own limit), and since that column is held to a
 * share of a narrow chart (`nameColumnWidth`), a dataset-qualified name needs a third line: at a
 * 640-px window *"Student Assessments: Math_Anxiety"* cut at two read "Student / Assessments:…" —
 * the variable's own name gone. Each such chart sizes its rows by the lines this returns.
 */
export function wrapLabel(label: string, maxChars: number, maxLines = 3): string[] {
  if (!label || label.length <= maxChars) return [label || '']
  const words = label.split(/\s+/)
  const lines: string[] = []
  let current = ''
  for (const word of words) {
    if (current && (current.length + 1 + word.length) > maxChars) {
      lines.push(current)
      current = word
    } else {
      current = current ? `${current} ${word}` : word
    }
  }
  if (current) lines.push(current)
  // Cap at maxLines, truncate last line if needed
  if (lines.length > maxLines) {
    let last = lines[maxLines - 1]
    lines.length = maxLines
    if (last.length + 3 > maxChars) {
      last = last.slice(0, maxChars - 3)
    }
    lines[maxLines - 1] = last + '...'
  }
  return lines
}

export const COLOR_PALETTES: Record<string, string[]> = {
  default: CATEGORY_COLORS,
  likert5: ['#dc2626', '#f97316', '#9ca3af', '#4ade80', '#16a34a'],
  monochrome: ['#374151', '#6b7280', '#9ca3af', '#d1d5db', '#e5e7eb'],
  blue: ['#1e3a5f', '#2563eb', '#60a5fa', '#93c5fd', '#dbeafe'],
  warm: ['#991b1b', '#dc2626', '#f97316', '#facc15', '#fef08a'],
}

/** Merge a partial formatting override with defaults. Auto-derives dataLabelFontSize from axisFontSize when not explicitly set. */
export function mergeFormatting(partial?: Partial<ChartFormatting>): ChartFormatting {
  if (!partial) return DEFAULT_FORMATTING
  const merged = { ...DEFAULT_FORMATTING, ...partial }
  // A saved chart's `formatting` is stored JSON: an unknown *Patterns* value draws as Off.
  merged.patterns = toPatternMode(merged.patterns)
  // Auto-derive dataLabelFontSize from axisFontSize unless caller explicitly set it
  if (partial.dataLabelFontSize == null && partial.axisFontSize != null) {
    merged.dataLabelFontSize = partial.axisFontSize
  }
  return merged
}

export const HEATMAP_PRESETS: Record<string, { hue: number; saturation: number }> = {
  green:  { hue: 142, saturation: 76 },
  blue:   { hue: 217, saturation: 91 },
  red:    { hue: 0,   saturation: 84 },
  purple: { hue: 270, saturation: 67 },
  amber:  { hue: 38,  saturation: 92 },
  diverging_blue_red: { hue: 0, saturation: 0 },  // Sentinel — use diverging logic in getCorrCellStyle()
}

export const HEATMAP_LABELS: Record<string, string> = {
  green: 'Green',
  blue: 'Blue',
  red: 'Red',
  purple: 'Purple',
  amber: 'Amber',
  diverging_blue_red: 'Diverging (Blue\u2013Red)',
}

export const PALETTE_LABELS: Record<string, string> = {
  default: 'Default',
  likert5: 'Likert (5-point)',
  monochrome: 'Monochrome',
  blue: 'Blue',
  warm: 'Warm',
}

/**
 * Diverging heatmap coloring for correlation matrices.
 * Maps r ∈ [-1, 1] to deep red → neutral → deep blue.
 * The neutral midpoint (r = 0) uses CSS variable --mm-bg for dark-mode adaptation.
 * Returns { backgroundColor, color } for direct use as inline styles.
 */
export function getDivergingCellStyle(
  r: number,
  isDark: boolean,
): { backgroundColor: string; color: string } {
  return getCorrCellStyle(r, isDark, 'diverging_blue_red')
}

/**
 * Correlation matrix cell coloring with preset support.
 * For 'diverging_blue_red': maps r ∈ [-1, 1] to red → neutral → blue.
 * For single-hue presets: maps |r| to intensity using the preset's hue/saturation.
 */
export function getCorrCellStyle(
  r: number,
  isDark: boolean,
  preset: string = 'diverging_blue_red',
): { backgroundColor: string; color: string } {
  const absR = Math.min(Math.abs(r), 1)

  if (absR < 0.02) {
    return { backgroundColor: 'transparent', color: isDark ? '#ffffff' : '#1a1a1a' }
  }

  if (preset === 'diverging_blue_red') {
    const hue = r >= 0 ? 220 : 0
    const saturation = 75
    const neutralL = isDark ? 16 : 96
    const deepL = isDark ? 30 : 36
    const L = neutralL - absR * (neutralL - deepL)
    return { backgroundColor: `hsl(${hue}, ${saturation}%, ${L}%)`, color: getHslTextColor(hue, saturation, L) }
  }

  // Single-hue preset: use |r| as intensity
  const { hue, saturation } = HEATMAP_PRESETS[preset] ?? HEATMAP_PRESETS.green
  const neutralL = isDark ? 16 : 96
  const deepL = isDark ? 30 : 36
  const L = neutralL - absR * (neutralL - deepL)
  return { backgroundColor: `hsl(${hue}, ${saturation}%, ${L}%)`, color: getHslTextColor(hue, saturation, L) }
}

export function resolveColorPalette(name: string): string[] {
  return COLOR_PALETTES[name] ?? COLOR_PALETTES.default
}

export function resolveHeatmapColors(preset: string): { hue: number; saturation: number } {
  return HEATMAP_PRESETS[preset] ?? HEATMAP_PRESETS.green
}

export function resolveChartColors(
  responseLabels: string[],
  paletteName: string,
  customColors: Record<string, string>,
): Record<string, string> {
  const palette = resolveColorPalette(paletteName)
  const result: Record<string, string> = {}
  responseLabels.forEach((label, i) => {
    result[label] = customColors[label] ?? palette[i % palette.length]
  })
  return result
}

/**
 * The colours of ONE variable's frequency bars — one bar per answer, ungrouped (D3's second half,
 * decided 2026-12-08). Every bar is already named on its axis, so a colour per answer encodes
 * nothing (#1911's *also seen*): under the default palette every bar takes ONE colour, and an
 * answer the researcher gave a colour of its own keeps it (so one answer can be picked out).
 * A chosen palette (Likert, Warm, …) still colours answer by answer. It was one colour only for
 * all-numeric answers (#417), and then only until any answer had a custom colour.
 *
 * ⚠️ Not for a STACKED bar: its answers are segments of one bar, told apart only by colour
 * (`shapeStackedBars` keeps a colour per answer).
 */
export function resolveFrequencyBarColors(
  responseLabels: string[],
  paletteName: string,
  customColors: Record<string, string>,
): Record<string, string> {
  if (paletteName === 'default') {
    const single = resolveColorPalette('default')[0]
    const result: Record<string, string> = {}
    for (const label of responseLabels) result[label] = customColors[label] ?? single
    return result
  }
  return resolveChartColors(responseLabels, paletteName, customColors)
}

export function resolveGroupColors(
  groupValues: string[],
  paletteName: string,
): Record<string, string> {
  const source = paletteName === 'default'
    ? GROUP_COMPARISON_COLORS
    : resolveColorPalette(paletteName)
  const colors: Record<string, string> = {}
  groupValues.forEach((gv, i) => {
    colors[gv] = source[i % source.length]
  })
  return colors
}

/**
 * Resolve WCAG AA-safe text colors for group values (shades of the group colours a name can be read
 * in) — the dark shades on a dark chart. ⚠️ For a chosen palette this returns its own FILL colours,
 * some pale on a light chart and some dark on a dark one, so no chart draws a name from it: names
 * go through `chart-fills.ts::groupNameColors`, which gives a chosen palette's names the text
 * colour (#1918).
 */
export function resolveGroupTextColors(
  groupValues: string[],
  paletteName: string,
  dark = false,
): Record<string, string> {
  const source = paletteName === 'default'
    ? (dark ? GROUP_TEXT_COLORS_DARK : GROUP_TEXT_COLORS)
    : resolveColorPalette(paletteName)
  const colors: Record<string, string> = {}
  groupValues.forEach((gv, i) => {
    colors[gv] = source[i % source.length]
  })
  return colors
}

// ── Sort order ───────────────────────────────────────────────────────────────

export type SortOrder = 'desc' | 'asc' | 'none' | 'custom' | 'data_desc' | 'data_asc'

// ── Category order (#1737) ───────────────────────────────────────────────────

/**
 * #1737 — the order of ONE variable's categories on a frequency figure: the
 * *Category order* row (it was *Scale order*, Natural · Reversed). *Variable sort*
 * orders the VARIABLES (and, under a Group by, the groups) and never the
 * categories inside one chart — so with one school variable nothing could put
 * its nine schools in order of size.
 *
 * `count_desc` (*Most common first*) is decided by the developer, 2026-11-24c:
 * right for a nominal variable, wrong for an ordinal scale (it would scramble
 * Disagree → Agree), so the panel withholds it while an ordinal variable is
 * selected and the page draws `natural` instead (`effectiveCategoryOrder`).
 * ⚠️ A saved material carries the value; an older app reading `count_desc`
 * draws Natural (it knows only `'reversed'`), which is safe.
 */
export type CategoryOrder = 'natural' | 'reversed' | 'count_desc'

/** A stored or URL value read as a category order; anything unknown is Natural. */
export function parseCategoryOrder(v: unknown): CategoryOrder {
  return v === 'reversed' || v === 'count_desc' ? v : 'natural'
}

/**
 * The order the page DRAWS and SAVES: a chosen *Most common first* stands down to
 * Natural wherever the panel does not offer it — while a variable with an ordered
 * scale is selected (greyed out there) and on a Cross-Tab (not listed; its Select
 * would otherwise show an empty box and the saved material a value it never drew).
 * The choice comes back by itself when the state that withheld it goes.
 */
export function effectiveCategoryOrder(
  chosen: CategoryOrder,
  context: { selectionHasOrderedScale: boolean; chartType: ChartType | null },
): CategoryOrder {
  if (chosen !== 'count_desc') return chosen
  return context.selectionHasOrderedScale || context.chartType === 'cross_tab' ? 'natural' : chosen
}

/**
 * Whether a chart's selection holds a variable whose answers carry an order of their own —
 * the `selectionHasOrderedScale` that `effectiveCategoryOrder` reads. ONE rule for the page
 * and the Canvas (#1813 c: a Canvas chart saved with *Most common first* kept it after its
 * variable was retyped to ordinal, while the page stood it down). A type whose answers carry
 * NUMBERS (`VALUE_NUMERIC_TYPES` — ordinal, numeric, percentage, binary) is ordered; a selected
 * variable group counts through its members (`domain_ids`).
 */
export function selectionHasOrderedScale(
  columns: Iterable<{ id: number; column_type: string; domain_ids: number[] }>,
  columnIds: ReadonlySet<number>,
  domainIds: ReadonlySet<number>,
): boolean {
  for (const q of columns) {
    if (!VALUE_NUMERIC_TYPES.includes(q.column_type)) continue
    if (columnIds.has(q.id) || q.domain_ids.some(d => domainIds.has(d))) return true
  }
  return false
}

/**
 * THE ordering of a frequency figure's category axis — every frequency shaper
 * calls it, so a bar chart, its frequency table, a heatmap and a stacked bar
 * cannot order one variable's categories differently.
 *
 * `labels` arrive in the NATURAL order (the declared scale, else the server's
 * `order_value_labels`); `count_desc` is a STABLE sort on that, so a tie keeps
 * its natural place — no second label ordering is invented here (#406).
 */
export function orderCategories(
  labels: string[],
  order: CategoryOrder | undefined,
  countOf: (label: string) => number,
): string[] {
  if (order === 'reversed') return [...labels].reverse()
  if (order === 'count_desc') return [...labels].sort((a, b) => countOf(b) - countOf(a))
  return [...labels]
}

/**
 * The counts *Most common first* ranks by: each category's count summed over the
 * results the figure DRAWS — every variable, and under a Group by every group
 * shown. The missing-group bucket (`group_value` null beside real groups, #1406)
 * and hidden groups are left out; they are not on the figure.
 */
function categoryTotals(
  metrics: MetricDefinitionResponse[],
  hiddenGroupValues?: string[],
): (label: string) => number {
  const hidden = new Set(hiddenGroupValues ?? [])
  const totals = new Map<string, number>()
  for (const m of metrics) {
    const grouped = m.results.some(r => r.group_value != null)
    for (const r of m.results) {
      if (grouped && (r.group_value == null || hidden.has(r.group_value))) continue
      const counts: Record<string, number> = (r.result_data as JsonRecord).counts || {}
      for (const [label, c] of Object.entries(counts)) totals.set(label, (totals.get(label) ?? 0) + c)
    }
  }
  return label => totals.get(label) ?? 0
}

/**
 * Extract a single numeric sort value from a metric's computed results.
 * Prefers the ungrouped (null group_value) result; falls back to first result.
 * Returns null when no results are available.
 */
export function getMetricSortValue(m: MetricDefinitionResponse): number | null {
  if (!m.results || m.results.length === 0) return null
  const r = m.results.find(res => res.group_value === null) || m.results[0]
  const rd = r.result_data as JsonRecord
  if (rd.mean != null) return rd.mean
  if (rd.percentage != null) return rd.percentage
  if (rd.aggregate_value != null) return rd.aggregate_value
  // frequency_distribution: weighted average from percentages + scale_order
  const scaleOrder: string[] = rd.scale_order
  const percentages: Record<string, number> = rd.percentages
  if (scaleOrder && percentages) {
    let weightedSum = 0
    let totalPct = 0
    for (let i = 0; i < scaleOrder.length; i++) {
      const pct = percentages[scaleOrder[i]] ?? 0
      weightedSum += pct * (i + 1) // position-weighted: 1-indexed
      totalPct += pct
    }
    return totalPct > 0 ? weightedSum / totalPct : null
  }
  return null
}

/**
 * Extract a representative numeric value for a single group value across all metrics.
 * For each metric, finds the result matching groupValue, extracts its sort value
 * (same logic as getMetricSortValue), then averages across all metrics.
 */
export function getGroupSortValue(
  metrics: MetricDefinitionResponse[],
  groupValue: string,
): number | null {
  const values: number[] = []
  for (const m of metrics) {
    const r = m.results.find(res => res.group_value === groupValue)
    if (!r) continue
    const rd = r.result_data as JsonRecord
    if (rd.mean != null) { values.push(rd.mean); continue }
    if (rd.percentage != null) { values.push(rd.percentage); continue }
    if (rd.aggregate_value != null) { values.push(rd.aggregate_value); continue }
    // frequency_distribution: weighted average from percentages + scale_order
    const scaleOrder: string[] = rd.scale_order
    const percentages: Record<string, number> = rd.percentages
    if (scaleOrder && percentages) {
      let weightedSum = 0
      let totalPct = 0
      for (let i = 0; i < scaleOrder.length; i++) {
        const pct = percentages[scaleOrder[i]] ?? 0
        weightedSum += pct * (i + 1)
        totalPct += pct
      }
      if (totalPct > 0) values.push(weightedSum / totalPct)
    }
  }
  if (values.length === 0) return null
  return values.reduce((a, b) => a + b, 0) / values.length
}

/**
 * #406: numeric-aware label comparator — the frontend mirror of backend
 * `services/grouping.py::order_value_labels`. Labels that parse as finite
 * numbers sort numerically and come before non-numeric labels; non-numeric
 * labels compare via localeCompare. Keeps group-by axes and label sorts from
 * string-ordering numeric labels (1, 12, 15, 2, …).
 */
export function compareValueLabels(a: string, b: string): number {
  const na = Number(a)
  const nb = Number(b)
  const aNum = a.trim() !== '' && Number.isFinite(na)
  const bNum = b.trim() !== '' && Number.isFinite(nb)
  if (aNum && bNum) return na - nb
  if (aNum) return -1
  if (bNum) return 1
  return a.localeCompare(b)
}

/**
 * Sort group values based on the active sort order.
 * - 'none' / 'custom' → return as-is (default numeric-aware order from getGroupValues)
 * - 'asc' / 'desc' → label order via compareValueLabels (numeric-aware, #406)
 * - 'data_asc' / 'data_desc' → sort by getGroupSortValue(), nulls to end
 */
export function sortGroupValues(
  groupValues: string[],
  sortOrder: SortOrder,
  metrics: MetricDefinitionResponse[],
): string[] {
  if (sortOrder === 'none' || sortOrder === 'custom') return groupValues
  if (sortOrder === 'asc') return [...groupValues].sort(compareValueLabels)
  if (sortOrder === 'desc') return [...groupValues].sort((a, b) => compareValueLabels(b, a))
  // data_asc or data_desc
  const copy = [...groupValues]
  copy.sort((a, b) => {
    const aVal = getGroupSortValue(metrics, a)
    const bVal = getGroupSortValue(metrics, b)
    if (aVal == null && bVal == null) return 0
    if (aVal == null) return 1
    if (bVal == null) return -1
    return sortOrder === 'data_desc' ? bVal - aVal : aVal - bVal
  })
  return copy
}

/** Controls which text appears as the row label on charts. */
export type LabelMode = 'short' | 'full'

/** Controls row ordering when Group By is active on heatmaps/stacked bars. */
export type GroupOrganization = 'variable-first' | 'group-first'

// ── Chart option visibility ──────────────────────────────────────────────────

export type AxisTransform = 'linear' | 'log'

export interface VisibleOptions {
  sort: boolean
  display: boolean
  scaling: boolean
  scaleOrder: boolean
  groupBy: boolean
  groupFilter: boolean
  groupOrganization: boolean
  excludeValues: boolean
  hideFromChart: boolean
  showCI: boolean
  sampleSizes: boolean
  groupN: boolean
  referenceLine: boolean
  barSize: boolean
  heatmapColor: boolean
  colorPalette: boolean
  /** The *Patterns* option — where groups or stacked answers are told apart by colour alone. */
  patterns: boolean
  responseColors: boolean
  pointSize: boolean
  dataWidth: boolean
  proportionThreshold: boolean
  dataLabels: boolean
  dataLabelsInsideOnly: boolean
  axisRange: boolean
  divergingLayout: boolean
  errorBand: boolean
  lineStyle: boolean
  lineOverlay: boolean
  axisTransform: boolean
  crossTabColumn: boolean
  crossTabDisplay: boolean
  /** #522 — the histogram's bin-width control. */
  binWidth: boolean
  /** #1757 AQ-9 — *Per-variable n*, where the chart draws a per-variable n. */
  variableN: boolean
  /** #1757 AQ-11 — the *Data* font, where something on the chart reads `dataLabelFontSize`. */
  dataFont: boolean
  /** #1757 AQ-11 — the *Title* font, once there is a title or subtitle to size. */
  titleFont: boolean
}

/**
 * #1757 — the figure's state beyond its type: the inputs a row's EFFECT reads.
 * The rule read the chart type and metric alone, so twenty rows were offered in
 * states where they did nothing (the controls round, 2026-11-22). Every field is
 * something the researcher sets on this panel or the selection beside it.
 */
export interface ChartOptionState {
  /** The variables the figure draws (the selected metrics). */
  variableCount: number
  /** A Group by (a variable or *By Dataset*) is set. */
  grouped: boolean
  axisTransform: 'linear' | 'log'
  /** A title or subtitle is typed — the Title font sizes nothing otherwise. */
  hasTitle: boolean
}

/**
 * Permissive: a caller that states no state hides nothing it did not hide
 * before. ⚠️ Only the tests and a not-yet-hydrated page should lean on it; the
 * panel always passes the real state.
 */
const ANY_STATE: ChartOptionState = {
  variableCount: 2, grouped: false, axisTransform: 'linear', hasTitle: true,
}

export function getVisibleOptions(
  chartType: ChartType | null,
  metricType: string,
  state: ChartOptionState = ANY_STATE,
): VisibleOptions {
  const isFreq = metricType === 'frequency_distribution'
  const isCrossTab = chartType === 'cross_tab'
  const isScalarBar = (chartType === 'horizontal_bar' || chartType === 'vertical_bar') && !isFreq
  const isFreqBar = (chartType === 'horizontal_bar' || chartType === 'vertical_bar') && isFreq
  const isVerticalBar = chartType === 'vertical_bar'
  /**
   * #522 — 🔴 a new ChartType does NOT fail to compile here, and several of the
   * expressions below are NEGATIVE (`!isCrossTab`, `chartType !== 'table'`), so
   * an unlisted type silently INHERITS them. Two would have been actively wrong
   * on a histogram: `sort` (bins are ordered by value — sorting by count
   * scrambles the axis into nonsense) and `excludeValues` / `hideFromChart`
   * (they operate on per-value labels, which binning has just replaced). Both
   * are excluded explicitly below.
   *
   * The guard is a POPULATION assertion in `chart-data.test.ts` pinning the
   * whole histogram row, because the risk is the 25th option added later, not
   * these 24 regressing — the same shape as the #771 row-control lesson.
   */
  const isHistogram = chartType === 'histogram'

  return {
    // Bins are ordered by VALUE. There is no other honest order.
    sort: !isCrossTab && !isHistogram,
    display: (chartType === 'heatmap' || chartType === 'stacked_bar' || isFreqBar) && !isCrossTab,
    scaling: chartType === 'heatmap',
    // A bin order is derived, not authored.
    scaleOrder: chartType === 'heatmap' || chartType === 'stacked_bar' || isFreqBar || chartType === 'frequency_table' || isCrossTab,
    groupBy: !isCrossTab && !isHistogram,
    groupFilter: !isCrossTab && !isHistogram,
    groupOrganization: chartType === 'heatmap' || chartType === 'stacked_bar',
    // Excluding a VALUE is meaningless once values are bins.
    excludeValues: !isCrossTab && !isHistogram,
    hideFromChart: (chartType === 'heatmap' || chartType === 'stacked_bar' || isFreqBar || chartType === 'frequency_table') && !isCrossTab,
    // 🔴 #1757 AQ-4: NOT offered on a frequency bar. Queue #42 put a per-category
    // Wilson interval on every frequency payload and offered this toggle for it,
    // but no frequency renderer ever drew one — `FrequencyBarChart` has no interval
    // code and the Analysis view passed no `showCI` to the vertical arms (found
    // 11-02d, filed by the controls round). The vertical arm's interval code is not
    // fit to switch on as it stands: it subtracts percentage bounds from a COUNT
    // under *Display: Count*, and nothing states that the intervals are per
    // category (`statistics.md` §2: they do not jointly cover, so they must never
    // read like a single proportion's). Drawing them is filed as its own entry;
    // the intervals still reach the workbook and the R script.
    // On a stacked bar the categories sum to 100% by construction; a heatmap and
    // a frequency table have nowhere to draw one.
    // 🔴 NOT on a histogram (#522): queue #42's intervals are PER CATEGORY, so once
    // the categories are binned they no longer describe the bars drawn, and
    // recomputing them would put a statistic in the client. `shapeHistogramBars`
    // emits no interval fields — belt AND braces.
    showCI: (isScalarBar || chartType === 'dumbbell' || chartType === 'table' || chartType === 'line') && !isCrossTab,
    sampleSizes: chartType !== 'table' && chartType !== 'frequency_table' && !isCrossTab,
    groupN: (chartType === 'dumbbell' || chartType === 'line') && !isCrossTab,
    referenceLine: (isScalarBar || chartType === 'dumbbell' || chartType === 'line') && !isCrossTab,
    // 🔴 NOT on a histogram: the bar width IS the bin width there, so a separate
    // "Bar width" control both breaks the flush-bar convention and fights the
    // bin-width control beside it. Enabling it here was my own error in the
    // first #522 pass — which is worth recording, because the population
    // assertion below pinned the DECISION and would happily have kept it wrong.
    barSize: (chartType === 'horizontal_bar' || chartType === 'stacked_bar' || isVerticalBar) && !isCrossTab && !isHistogram,
    heatmapColor: chartType === 'heatmap' || isCrossTab,
    colorPalette: chartType !== 'heatmap' && chartType !== 'table' && chartType !== 'frequency_table' && !isCrossTab && chartType !== null,
    // The *Patterns* option (2026-12-08): where a LEGEND keys groups or stacked answers by colour.
    // A chart of one colour, or one whose bars are each named on the axis (an ungrouped frequency
    // bar, D3), has nothing for a pattern to tell apart — *Monochrome* prints it in greys.
    patterns: chartType !== 'heatmap' && chartType !== 'table' && chartType !== 'frequency_table' && !isCrossTab && chartType !== null
      && (state.grouped || chartType === 'stacked_bar'),
    // #1757 AQ-7: only where bars are coloured BY RESPONSE — a stacked bar, and an
    // ungrouped frequency bar. A heatmap colours by value (*Heatmap color*), and a
    // grouped frequency bar colours by group.
    responseColors: (chartType === 'stacked_bar' || (isFreqBar && !state.grouped)) && !isCrossTab,
    pointSize: (chartType === 'dumbbell' || chartType === 'line') && !isCrossTab,
    dataWidth: (chartType === 'horizontal_bar' || chartType === 'stacked_bar' || chartType === 'heatmap') && !isCrossTab,
    proportionThreshold: metricType === 'proportion' && !isCrossTab,
    dataLabels: (isScalarBar || isFreqBar || chartType === 'stacked_bar' || isHistogram) && !isCrossTab,
    dataLabelsInsideOnly: chartType === 'stacked_bar',
    axisRange: (isScalarBar || chartType === 'dumbbell' || chartType === 'line') && !isCrossTab,
    divergingLayout: chartType === 'stacked_bar',
    errorBand: chartType === 'line',
    lineStyle: chartType === 'line',
    lineOverlay: chartType === 'horizontal_bar' && !isFreq,
    axisTransform: isScalarBar || chartType === 'dumbbell' || chartType === 'line',
    crossTabColumn: isCrossTab,
    crossTabDisplay: isCrossTab,
    binWidth: isHistogram,
    variableN: drawsVariableN(chartType, state.grouped),
    // #1757 AQ-11: the heatmap's cell numbers, the dumbbell's value labels, and every
    // bar chart — which reads it with its data labels OFF too (the `(n=…)` labels, a
    // reference line's value, the `—` marks; found by the fresh-agent review). The
    // tables, the Cross-Tab and the line chart read no data font.
    dataFont: chartType === 'heatmap' || chartType === 'dumbbell'
      || isScalarBar || isFreqBar || chartType === 'stacked_bar' || isHistogram,
    titleFont: state.hasTitle,
  }
}

/**
 * #1757 AQ-9 — whether the chart draws a per-variable n at all: the row's
 * visibility AND the varying-n footnote's claim ask it. The Line chart never
 * draws one, and a grouped vertical bar's rows carry no variable n
 * (`VerticalBarChart`'s grouped arms); the tables have no sample-size row.
 */
export function drawsVariableN(chartType: ChartType | null, grouped: boolean): boolean {
  return chartType !== 'table' && chartType !== 'frequency_table' && chartType !== 'cross_tab'
    && chartType !== 'line' && !(chartType === 'vertical_bar' && grouped)
}

/**
 * #1757 AQ-15 — whether a metric type can be split by group at all. The server
 * refuses EVERY grouping of a Group Aggregate (`routers/metrics.py::_validate_grouping`:
 * by a variable, by dataset, or two at once), so two readers ask this one rule:
 * `useAnalysisDerived` (Group by disabled, with its reason) and `useQuickCompute` (no
 * grouping is SENT — a deep link, or switching to Group Aggregate with a Group by
 * already set, otherwise met the refusal, drew no chart, and so never reached the
 * page's effect that clears a grouping it cannot use).
 */
export function metricTypeTakesGrouping(metricType: string): boolean {
  return metricType !== 'domain_aggregate'
}

/** #1757 — the rows that are offered but cannot act in this state, keyed as in `VisibleOptions`. */
export type OptionNoteKey = 'sort' | 'lineOverlay' | 'axisRange'

/**
 * #1757 / #1737 — a row the researcher would look for, in a state where it
 * cannot act: the panel draws this sentence in its place, as plain text, never
 * a control that does nothing (`frontend-a11y.md` *A control that cannot act
 * must not be a control*). A row whose absence is self-explanatory is simply
 * not offered (`getVisibleOptions`).
 *
 * ⚠️ A note is given only for a row `getVisibleOptions` offers in the same
 * state — pinned over every type × metric × state by `chart-options-act-1757.test.ts`.
 */
export function getOptionNotes(
  chartType: ChartType | null,
  metricType: string,
  state: ChartOptionState = ANY_STATE,
): Partial<Record<OptionNoteKey, string>> {
  const vis = getVisibleOptions(chartType, metricType, state)
  const notes: Partial<Record<OptionNoteKey, string>> = {}
  // #1737: it reorders variables, and under a Group by the groups — never one
  // variable's categories (that is *Category order*).
  if (vis.sort && state.variableCount < 2 && !state.grouped) {
    notes.sort = 'Nothing to reorder — select two or more variables, or a Group by'
  }
  // AQ-5: the grouped bar chart draws no overlay, and one point draws no line.
  if (vis.lineOverlay) {
    if (state.grouped) notes.lineOverlay = 'Not drawn with a Group by'
    else if (state.variableCount < 2) notes.lineOverlay = 'Needs two or more variables'
  }
  // AQ-13: the log scale decides the axis domain on every chart that offers it.
  if (vis.axisRange && state.axisTransform === 'log') {
    notes.axisRange = 'Set by the log scale'
  }
  return notes
}

// ── Chart type detection ───────────────────────────────────────────────────────

export type ChartType =
  | 'heatmap' | 'horizontal_bar' | 'stacked_bar' | 'vertical_bar'
  | 'dumbbell' | 'table' | 'line' | 'frequency_table' | 'cross_tab'
  | 'histogram'

export type MetricType = MetricTypeFromApi

type MetricLike = Pick<MetricDefinitionResponse | MetricDefinitionSummaryResponse,
  'metric_type' | 'grouping_column_id'>

export function detectChartType(metrics: MetricLike[]): ChartType | null {
  if (metrics.length === 0) return null

  const allFreqDist = metrics.every(m => m.metric_type === 'frequency_distribution')
  if (allFreqDist) return 'heatmap'

  const allScalar = metrics.every(m =>
    m.metric_type === 'proportion' || m.metric_type === 'mean'
  )
  const allGrouped = metrics.every(m => m.grouping_column_id != null)
  if (allScalar && allGrouped) return 'dumbbell'

  const allUngrouped = metrics.every(m =>
    (m.metric_type === 'proportion' || m.metric_type === 'mean' || m.metric_type === 'domain_aggregate') &&
    m.grouping_column_id == null
  )
  if (allUngrouped) return 'horizontal_bar'

  return null
}

export function isMetricCompatible(
  candidate: MetricLike,
  currentSelection: MetricLike[],
): boolean {
  if (currentSelection.length === 0) return true

  const currentType = detectChartType(currentSelection)
  if (!currentType) return false

  switch (currentType) {
    case 'heatmap':
      return candidate.metric_type === 'frequency_distribution'
    case 'dumbbell':
      return (
        (candidate.metric_type === 'proportion' || candidate.metric_type === 'mean') &&
        candidate.grouping_column_id != null
      )
    case 'horizontal_bar':
      return (
        (candidate.metric_type === 'proportion' ||
          candidate.metric_type === 'mean' ||
          candidate.metric_type === 'domain_aggregate') &&
        candidate.grouping_column_id == null
      )
    default:
      return false
  }
}

// ── N computation types ───────────────────────────────────────────────────────

export interface ChartNInfo {
  /** What *Chart N* prints (`statedChartN`). */
  chartN: number
  /** The variables drawn do not all have that many: the asterisk, and its footnote. */
  hasVaryingN: boolean
  /** Where `chartN` counts a variable group's pooled answers, the records they came from. */
  records: number | null
}

/** Each group's own n, and whether it differs from variable to variable. */
export interface GroupNInfo {
  groupNs: Record<string, number>
  hasVaryingGroupN: Record<string, boolean>
}

// ── Data shaping types ─────────────────────────────────────────────────────────

export interface BarDatum {
  label: string
  fullLabel?: string
  /**
   * #1363 — `null` when the statistic is UNDEFINED (no values after missing data
   * was excluded): no bar is drawn, and the label and the tooltip say why. A real
   * measured 0 stays `0`. Never `?? 0` this — that is the claim `statistics.md` §1
   * forbids, drawn.
   */
  value: number | null
  /** #1363 — the server's `undefined_reason` for a `null` value, when it sent one. */
  undefinedReason?: string | null
  count?: number
  percentage?: number
  n?: number
  color?: string
  metricId?: number
  ciLower?: number
  ciUpper?: number
  /** result_data.ci_method — what the interval is OVER (#715). See lib/ci-label.ts. */
  ciMethod?: string
}

export interface HeatmapCell {
  count: number
  /**
   * #1412 — `null` when the row's result has no valid answers (`valid_n` 0), so
   * the share is 0/0: the cell reads `—`, never `0.0%`. The COUNT stays a real 0.
   */
  percentage: number | null
  /** #1412 — the server's reason for a `null` percentage, when it sent one (#1413). */
  undefinedReason?: string | null
}

export interface HeatmapRow {
  label: string
  fullLabel?: string
  metricLabel?: string
  /** The group name's colour (`chart-fills.ts::groupNameColors`). */
  groupColor?: string
  /** The dot beside the name (`groupDotColors`); the name's colour when absent. */
  groupDotColor?: string
  metricId: number
  cells: (HeatmapCell | null)[]
  totalN: number
  groupLabel?: string
  isGroupEnd?: boolean
  /** #1412 — the row's result had no valid answers; every cell is `percentage: null`. */
  undefinedStatistic?: boolean
}

export interface HeatmapData {
  rows: HeatmapRow[]
  columnLabels: string[]
}

export interface DumbbellDot {
  groupValue: string
  /** #1363 — `null` when undefined for this group: no dot, the reason in its text. */
  value: number | null
  undefinedReason?: string | null
  n: number
  ciLower?: number
  ciUpper?: number
  ciMethod?: string
}

export interface DumbbellRow {
  label: string
  fullLabel?: string
  metricId: number
  dots: DumbbellDot[]
}

export interface DumbbellData {
  rows: DumbbellRow[]
  groupValues: string[]
}

export interface DumbbellAxis {
  xMin: number
  xMax: number
}

function median(xs: number[]): number {
  if (xs.length === 0) return 0
  const s = [...xs].sort((a, b) => a - b)
  const mid = Math.floor(s.length / 2)
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2
}

/**
 * Compute the dumbbell/dot-plot x-axis range (#431), using the meta-analysis
 * forest-plot principle: fit the axis to the point estimates (dots) and the
 * *typical* CIs, so a single pathologically wide CI (e.g. an n=2 group whose
 * normal-approx interval runs past the data bounds) can't dominate the scale
 * and squish all the means. CIs that fall outside the resulting range are meant
 * to be clipped + arrowed by the renderer (the exact bounds stay in the
 * tooltip) — the Cochrane "show estimates and most CIs" convention.
 *
 * Algorithm: base the range on the dots ± 8% of their span; when CIs are shown,
 * let the range grow to include CIs but only up to ~1.5× the MEDIAN CI
 * half-width beyond the dots (median = robust to one huge outlier). A 0 baseline
 * is kept for non-negative data; explicit xAxisMin/xAxisMax always win. Log mode
 * is handled by the caller, not here.
 */
export function computeDumbbellAxis(
  rows: DumbbellRow[],
  opts: { showCI: boolean; xAxisMin?: number | null; xAxisMax?: number | null },
): DumbbellAxis {
  const dots: number[] = []
  const lowers: number[] = []
  const uppers: number[] = []
  const halfWidths: number[] = []
  for (const row of rows) {
    for (const d of row.dots) {
      // #1363: an undefined dot is not drawn, so it must not move the axis.
      if (d.value == null) continue
      dots.push(d.value)
      if (opts.showCI && d.ciLower != null && d.ciUpper != null) {
        lowers.push(d.ciLower)
        uppers.push(d.ciUpper)
        halfWidths.push((d.ciUpper - d.ciLower) / 2)
      }
    }
  }

  let xMin: number
  let xMax: number
  if (dots.length === 0) {
    xMin = 0
    xMax = 100
  } else {
    const dotMin = Math.min(...dots)
    const dotMax = Math.max(...dots)
    const dotSpan = Math.max(dotMax - dotMin, 1)
    let lo = dotMin - 0.08 * dotSpan
    let hi = dotMax + 0.08 * dotSpan
    if (halfWidths.length > 0) {
      // Allow the axis to grow for CIs, but cap the growth at ~1.5× the typical
      // (median) CI half-width beyond the dots so an outlier CI clips instead of
      // dictating the whole scale.
      const cap = Math.max(1.5 * median(halfWidths), 0.1 * dotSpan)
      lo = Math.max(Math.min(lo, Math.min(...lowers)), dotMin - cap)
      hi = Math.min(Math.max(hi, Math.max(...uppers)), dotMax + cap)
    }
    xMin = Math.floor(lo / 10) * 10
    xMax = Math.ceil(hi / 10) * 10
    // Keep a 0 baseline for non-negative data (scores/percentages can't go below 0).
    if (dotMin >= 0 && xMin < 0) xMin = 0
  }

  if (opts.xAxisMin != null) xMin = opts.xAxisMin
  if (opts.xAxisMax != null) xMax = opts.xAxisMax
  if (xMax <= xMin) xMax = xMin + 10 // guard against a degenerate range
  return { xMin, xMax }
}

export interface GroupedFrequencySection {
  metricId: number
  metricName: string
  metricFullLabel?: string
  /**
   * #1412 — `undefinedStatistic` when the group's result has no valid answers:
   * its bars carry `value: null` (no bar in percentage display) and a real
   * `count` of 0. A group with NO result for this variable has `bars: []` and is
   * absent, not undefined (#1432's case).
   */
  groups: { groupValue: string; bars: BarDatum[]; undefinedStatistic?: boolean; undefinedReason?: string | null }[]
}

export interface GroupedScalarSection {
  metricId: number
  metricName: string
  metricFullLabel?: string
  /** #1363 — `value` is `null` when undefined for that group. */
  groups: { groupValue: string; value: number | null; undefinedReason?: string | null; n: number; ciLower?: number; ciUpper?: number; ciMethod?: string }[]
}

/** Extract sorted unique group values from metrics (numeric-aware, #406). */
export function getGroupValues(metrics: MetricDefinitionResponse[]): string[] {
  const s = new Set<string>()
  for (const m of metrics) {
    for (const r of m.results) {
      if (r.group_value != null) s.add(r.group_value)
    }
  }
  return Array.from(s).sort(compareValueLabels)
}

/** What the grouping questions below read of a metric, so a figure's baseline can ask them too. */
export interface GroupableMetric {
  grouping_column_id?: number | null
  grouping_mode?: string | null
  input_source_type?: string
  results: { group_value: string | null; valid_n: number; result_data: unknown }[]
}

/**
 * Whether these metrics were asked for BY GROUP — the question, never the number of results.
 *
 * 🔴 #2030: this counted results (two or more), so a chart by a code nobody was finished for, and
 * one whose records all fell in ONE group, was drawn as an ordinary ungrouped chart: everyone's
 * number under a chart the researcher had grouped. Where no group is left at all the sentence
 * stands in place of the chart (`lib/chart-groups.ts::groupsUnavailable`).
 */
export function isGroupedMetrics(metrics: readonly GroupableMetric[]): boolean {
  return metrics.some(m => m.grouping_column_id != null || m.grouping_mode === 'dataset'
    || m.results.some(r => r.group_value != null))
}

// ── Data shaping functions ─────────────────────────────────────────────────────

/** Build unified response/column labels from all results across metrics. */
export function buildUnifiedLabels(
  metrics: MetricDefinitionResponse[],
  options?: { hiddenLabels?: string[]; categoryOrder?: CategoryOrder; hiddenGroupValues?: string[] },
): string[] {
  const hidden = options?.hiddenLabels ? new Set(options.hiddenLabels) : null
  const labels: string[] = []
  const seen = new Set<string>()
  for (const m of metrics) {
    for (const r of m.results) {
      const scaleOrder: string[] = (r.result_data as JsonRecord).scale_order || []
      for (const label of scaleOrder) {
        if (!seen.has(label) && (!hidden || !hidden.has(label))) {
          seen.add(label)
          labels.push(label)
        }
      }
    }
  }
  // #1737: a shared axis (heatmap, stacked bar) ranks by the total across every variable drawn.
  return orderCategories(labels, options?.categoryOrder, categoryTotals(metrics, options?.hiddenGroupValues))
}

/**
 * Shape a single frequency_distribution metric into bar data.
 */
export function shapeFrequencyBars(
  metric: MetricDefinitionResponse,
  options?: { hiddenLabels?: string[]; categoryOrder?: CategoryOrder },
): BarDatum[] {
  if (metric.results.length === 0) return []
  const result = metric.results[0]
  const rd = result.result_data as JsonRecord
  let scaleOrder: string[] = rd.scale_order || []
  const counts: Record<string, number> = rd.counts || {}
  const percentages: Record<string, number> = rd.percentages || {}
  // queue #42: per-category margin of error. Parallel maps keyed by label, NOT
  // the scalar `ci_lower`/`ci_upper` every other metric type carries — five
  // shaping functions read those as numbers, and a same-named field holding a
  // dict is the kind of type overloading that fails silently in JS.
  const ciLower: Record<string, number | null> = rd.ci_lower_by_label || {}
  const ciUpper: Record<string, number | null> = rd.ci_upper_by_label || {}
  const ciMethod: string | undefined = rd.ci_method

  const hidden = options?.hiddenLabels ? new Set(options.hiddenLabels) : null
  if (hidden) scaleOrder = scaleOrder.filter(l => !hidden.has(l))
  scaleOrder = orderCategories(scaleOrder, options?.categoryOrder, label => counts[label] ?? 0)

  // #1412: nobody answered → every share is 0/0, so `value` is null and the
  // count stays a real 0. Otherwise a label absent from `percentages` is a real 0.
  const undef = frequencyUndefined(result)
  const undefinedReason = frequencyUndefinedReason(result)
  return scaleOrder.map(label => ({
    label,
    value: undef ? null : (percentages[label] ?? 0),
    ...(undef ? { undefinedReason } : {}),
    count: counts[label] ?? 0,
    percentage: undef ? undefined : (percentages[label] ?? 0),
    n: result.valid_n,
    // `?? undefined` rather than `?? 0`: an interval that could not be computed
    // (n < 2) must be ABSENT, not a zero-width bar sitting on the estimate —
    // that would read as a precise measurement of nothing.
    ciLower: ciLower[label] ?? undefined,
    ciUpper: ciUpper[label] ?? undefined,
    ciMethod,
  }))
}

/**
 * #1363 — THE number a proportion / mean / variable-group result draws, or
 * `null` when the server could not compute it (`compute_proportion` /
 * `compute_mean` / `compute_domain_aggregate` send `None` when no value
 * survives missing-data exclusion). Every scalar CHART shaper reads it, so a chart,
 * its label, its accessible text and its exported table cannot disagree about it.
 * ⚠️ `shapeSummaryStats` (the summary table) still reads the same fields itself;
 * it agrees today (`null` when undefined) but is a seventh reader, not this one.
 *
 * 🔴 Never `?? 0`: that drew an undefined statistic as a zero (`statistics.md`
 * §1). ⚠️ And never `if (!value)` downstream — a real measured 0 is `0` here.
 */
export function scalarValue(rd: JsonRecord): number | null {
  const v = rd.percentage ?? rd.mean ?? rd.aggregate_value
  return typeof v === 'number' && Number.isFinite(v) ? v : null
}

/**
 * #1363 — a scalar chart value at `DISPLAY_PRECISION`, or `NO_VALUE` when it is
 * undefined. A real 0 prints `0.0` (never `value ? … : NO_VALUE`).
 */
export function formatScalar(v: number | null | undefined): string {
  return v == null || !Number.isFinite(v) ? NO_VALUE : v.toFixed(DISPLAY_PRECISION)
}

/** #1363 — the server's reason for a `null` `scalarValue`, when it sent one. */
export function scalarUndefinedReason(rd: JsonRecord): string | null {
  return scalarValue(rd) == null && typeof rd.undefined_reason === 'string' ? rd.undefined_reason : null
}

/**
 * #1412 — the frequency family's `scalarValue`: a frequency RESULT with no
 * valid answers, whose every share is 0/0. Every frequency shaper asks it, so a
 * group nobody answered is `—` in the bars, the heatmap, the stacked bars, the
 * table and the exported table alike — never `0.0%`.
 *
 * 🔴 Keyed on `valid_n`, NEVER on `percentages[k] === null`: the server sends
 * `None` per option only for a DECLARED scale; an undeclared variable's empty
 * group arrives as `percentages: {}`, `scale_order: []` (EXECUTED, r1 review),
 * and #1455's zero-fill then gave it a `?? 0` bar under every category.
 * ⚠️ A group WITH answers that chose none of this option is a real 0 — this
 * asks about the GROUP, never about one option's value (never `if (!pct)`).
 * ⚠️ It says nothing about WHY: `valid_n` 0 has two causes the wire cannot
 * tell apart (nobody answered · every answer was in the metric's exclusion
 * list), so the client shows the server's reason or the neutral sentence.
 */
export function frequencyUndefined(result: { valid_n: number }): boolean {
  return result.valid_n === 0
}

/** #1412 — the server's reason for an undefined frequency result, when it sent one (none does yet: #1413). */
export function frequencyUndefinedReason(result: { valid_n: number; result_data: unknown }): string | null {
  const rd = result.result_data as JsonRecord | null
  return frequencyUndefined(result) && typeof rd?.undefined_reason === 'string' ? rd.undefined_reason : null
}

/**
 * #1412 — the ONE sentence a frequency figure prints for its groups that have
 * no value, e.g. `C — Not computable for this data.`; `null` when there are
 * none. The bars, the heatmap and the stacked bars all print it, so a figure
 * and its export cannot word one fact two ways.
 */
export function undefinedGroupsNote(groups: { group: string; reason: string | null | undefined }[]): string | null {
  if (groups.length === 0) return null
  return groups.map(g => `${g.group} ${NO_VALUE} ${undefinedTooltip(g.reason)}`).join(' ')
}

/**
 * Shape multiple ungrouped scalar metrics (proportion/mean/domain_aggregate) into bars.
 */
export function shapeScalarBars(
  metrics: MetricDefinitionResponse[],
  colorMap?: Map<number, string>,
  labelMap?: Map<number, string>,
): BarDatum[] {
  return metrics
    .filter(m => m.results.length > 0)
    .map(m => {
      const rd = m.results[0].result_data as JsonRecord
      const value = scalarValue(rd)
      const fullLabel = metricDisplayLabel(m)
      const displayLabel = labelMap?.get(m.id) ?? fullLabel
      return {
        label: displayLabel,
        fullLabel,
        value,
        undefinedReason: scalarUndefinedReason(rd),
        count: rd.count ?? undefined,
        percentage: rd.percentage ?? undefined,
        n: m.results[0].valid_n,
        color: colorMap?.get(m.input_source_id),
        metricId: m.id,
        ciLower: rd.ci_lower ?? undefined,
        ciUpper: rd.ci_upper ?? undefined,
        ciMethod: rd.ci_method as string | undefined,
      }
    })
}

/**
 * Shape grouped scalar metrics (proportion/mean/domain_aggregate) into sections
 * for clustered bar rendering. Each metric becomes a section with bars per group value.
 */
export function shapeGroupedScalarBars(
  metrics: MetricDefinitionResponse[],
  groupValues: string[],
  labelMap?: Map<number, string>,
): GroupedScalarSection[] {
  return metrics
    .filter(m => m.results.length > 0)
    .map(m => {
      const fl = metricDisplayLabel(m)
      const dl = labelMap?.get(m.id) ?? fl
      const groups: GroupedScalarSection['groups'] = []
      for (const gv of groupValues) {
        const result = m.results.find(r => r.group_value === gv)
        if (!result) continue
        const rd = result.result_data as JsonRecord
        groups.push({
          groupValue: gv,
          value: scalarValue(rd),
          undefinedReason: scalarUndefinedReason(rd),
          n: result.valid_n,
          ciLower: rd.ci_lower ?? undefined,
          ciUpper: rd.ci_upper ?? undefined,
          ciMethod: rd.ci_method as string | undefined,
        })
      }
      return { metricId: m.id, metricName: dl, metricFullLabel: fl, groups }
    })
}

/**
 * #1406 — the groups a grouped figure draws, in the order it draws them: every
 * group value on the wire (the `null` missing-group bucket is never a group),
 * minus the hidden ones, in the chosen order. The Analysis view computed this
 * inline three times; the Canvas and its export never did.
 */
export function visibleGroupValues(
  metrics: MetricDefinitionResponse[],
  options?: { hiddenGroupValues?: string[]; sortOrder?: SortOrder },
): string[] {
  const all = getGroupValues(metrics)
  const hidden = options?.hiddenGroupValues
  const shown = hidden?.length ? all.filter(gv => !hidden.includes(gv)) : all
  return options?.sortOrder ? sortGroupValues(shown, options.sortOrder, metrics) : shown
}

/**
 * #1406 — THE decision for a scalar (proportion / mean / variable-group) BAR
 * figure: grouped sections when the payload is grouped, one bar per variable
 * when it is not. Every scalar bar surface asks this — the Analysis view's two
 * bar arms, the Canvas embed's two, and the Canvas export's table — so none can
 * draw a grouped payload as the ungrouped figure.
 *
 * 🔴 Why it exists: `shapeScalarBars` reads `results[0]`, and a grouped
 * payload is ordered by `group_value` with SQLite's NULLs FIRST — so with any
 * record lacking a group, the Canvas drew the MISSING-GROUP bucket's number
 * under the variable's name (EXECUTED: `score = 100.0, n = 1` for groups whose
 * means are 3, 6, —, 0). Never call `shapeScalarBars` on a payload this has not
 * classified.
 */
export type ScalarBarFigure =
  | { kind: 'grouped'; sections: GroupedScalarSection[]; groupValues: string[] }
  | { kind: 'ungrouped'; bars: BarDatum[] }

export function shapeScalarBarFigure(
  metrics: MetricDefinitionResponse[],
  options?: {
    colorMap?: Map<number, string>
    labelMap?: Map<number, string>
    hiddenGroupValues?: string[]
    sortOrder?: SortOrder
  },
): ScalarBarFigure {
  if (isGroupedMetrics(metrics)) {
    const groupValues = visibleGroupValues(metrics, options)
    return { kind: 'grouped', sections: shapeGroupedScalarBars(metrics, groupValues, options?.labelMap), groupValues }
  }
  return { kind: 'ungrouped', bars: shapeScalarBars(metrics, options?.colorMap, options?.labelMap) }
}

/**
 * #1406 — the same decision for ONE frequency distribution drawn as vertical
 * bars (the only frequency arm that read `metrics[0].results[0]`; the
 * horizontal arm's `FrequencyBarChart` asks `isGroupedMetrics` itself).
 */
export type FrequencyBarFigure =
  | { kind: 'grouped'; section: GroupedFrequencySection; groupValues: string[] }
  | { kind: 'ungrouped'; bars: BarDatum[] }

export function shapeFrequencyBarFigure(
  metrics: MetricDefinitionResponse[],
  options?: { hiddenLabels?: string[]; categoryOrder?: CategoryOrder; hiddenGroupValues?: string[]; sortOrder?: SortOrder },
): FrequencyBarFigure {
  if (isGroupedMetrics(metrics)) {
    const groupValues = visibleGroupValues(metrics, options)
    return { kind: 'grouped', section: shapeGroupedFrequencyBars(metrics[0], groupValues, options), groupValues }
  }
  return { kind: 'ungrouped', bars: metrics.length > 0 ? shapeFrequencyBars(metrics[0], options) : [] }
}

/**
 * #1412 — one heatmap row's cells. A result with no valid answers gives EVERY
 * column an undefined cell (`percentage: null`, a real count of 0) — including
 * the columns its own `scale_order` lacks, which an undeclared empty group
 * lacks entirely; a defined result keeps `null` for a label it never saw (#1443).
 */
function heatmapCells(
  result: { valid_n: number; result_data: unknown },
  columnLabels: string[],
  metricLabels: Set<string>,
  counts: Record<string, number>,
  percentages: Record<string, number>,
): (HeatmapCell | null)[] {
  if (frequencyUndefined(result)) {
    const undefinedReason = frequencyUndefinedReason(result)
    return columnLabels.map(colLabel => ({ count: counts[colLabel] ?? 0, percentage: null, undefinedReason }))
  }
  return columnLabels.map(colLabel => {
    if (!metricLabels.has(colLabel)) return null
    return { count: counts[colLabel] ?? 0, percentage: percentages[colLabel] ?? 0 }
  })
}

/**
 * Shape multiple frequency_distribution metrics into a heatmap table.
 * Unifies scale_order across all metrics. Supports grouped data.
 */
export function shapeHeatmapRows(
  metrics: MetricDefinitionResponse[],
  options?: { hiddenLabels?: string[]; categoryOrder?: CategoryOrder; hiddenGroupValues?: string[]; groupOrganization?: GroupOrganization; sortOrder?: SortOrder; groupTextColors?: Record<string, string>; groupDotColors?: Record<string, string> },
  labelMap?: Map<number, string>,
): HeatmapData {
  const isGrouped = isGroupedMetrics(metrics)
  const columnLabels = buildUnifiedLabels(metrics, options)

  if (!isGrouped) {
    // Ungrouped path — original behavior
    const rows: HeatmapRow[] = metrics.map(m => {
      const fl = metricDisplayLabel(m)
      const dl = labelMap?.get(m.id) ?? fl
      if (m.results.length === 0) {
        return {
          label: dl,
          fullLabel: fl,
          metricId: m.id,
          cells: columnLabels.map(() => null),
          totalN: 0,
        }
      }

      const rd = m.results[0].result_data as JsonRecord
      const counts: Record<string, number> = rd.counts || {}
      const percentages: Record<string, number> = rd.percentages || {}
      const metricLabels = new Set<string>(rd.scale_order || [])

      return {
        label: dl,
        fullLabel: fl,
        metricId: m.id,
        cells: heatmapCells(m.results[0], columnLabels, metricLabels, counts, percentages),
        totalN: m.results[0].valid_n,
        ...(frequencyUndefined(m.results[0]) ? { undefinedStatistic: true } : {}),
      }
    })

    return { rows, columnLabels }
  }

  // Grouped path — expand each (metric, group_value) into a row
  const allGroupValues = getGroupValues(metrics)
  const filteredGroupValues = options?.hiddenGroupValues?.length
    ? allGroupValues.filter(gv => !options.hiddenGroupValues!.includes(gv))
    : allGroupValues
  const groupValues = options?.sortOrder
    ? sortGroupValues(filteredGroupValues, options.sortOrder, metrics)
    : filteredGroupValues
  const rows: HeatmapRow[] = []
  const organization = options?.groupOrganization || 'variable-first'

  const gtc = options?.groupTextColors
  const gdc = options?.groupDotColors

  const buildRow = (m: MetricDefinitionResponse, r: typeof m.results[0], isLast: boolean) => {
    const fl = metricDisplayLabel(m)
    const dl = labelMap?.get(m.id) ?? fl
    const rd = r.result_data as JsonRecord
    const counts: Record<string, number> = rd.counts || {}
    const percentages: Record<string, number> = rd.percentages || {}
    const metricLabels = new Set<string>(rd.scale_order || [])
    const label = organization === 'group-first'
      ? `${r.group_value}: ${dl}`
      : `${dl} (${r.group_value})`
    const fullLabel = organization === 'group-first'
      ? `${r.group_value}: ${fl}`
      : `${fl} (${r.group_value})`
    return {
      label,
      fullLabel,
      metricLabel: dl,
      groupColor: gtc?.[r.group_value!],
      groupDotColor: gdc?.[r.group_value!],
      metricId: m.id,
      cells: heatmapCells(r, columnLabels, metricLabels, counts, percentages),
      totalN: r.valid_n,
      groupLabel: r.group_value!,
      isGroupEnd: isLast,
      ...(frequencyUndefined(r) ? { undefinedStatistic: true } : {}),
    }
  }

  if (organization === 'group-first') {
    for (const gv of groupValues) {
      const metricsWithGroup = metrics.filter(m =>
        m.results.some(r => r.group_value === gv)
      )
      metricsWithGroup.forEach((m, mi) => {
        const r = m.results.find(r => r.group_value === gv)
        if (!r) return
        rows.push(buildRow(m, r, mi === metricsWithGroup.length - 1))
      })
    }
  } else {
    for (const m of metrics) {
      const fl = metricDisplayLabel(m)
      const dl = labelMap?.get(m.id) ?? fl
      const groupedResults = m.results
        .filter(r => r.group_value != null && groupValues.includes(r.group_value))
        .sort((a, b) => groupValues.indexOf(a.group_value!) - groupValues.indexOf(b.group_value!))

      if (groupedResults.length === 0) {
        rows.push({
          label: dl,
          fullLabel: fl,
          metricId: m.id,
          cells: columnLabels.map(() => null),
          totalN: 0,
        })
        continue
      }

      groupedResults.forEach((r, gi) => {
        rows.push(buildRow(m, r, gi === groupedResults.length - 1))
      })
    }
  }

  return { rows, columnLabels }
}

/**
 * #1455 — ONE category order from several groups' own orders: each order is
 * kept, and labels no order places relative to each other fall back to
 * `compareValueLabels` (#406). That is the server's rule
 * (`services/metrics.py::compute_frequency_distribution`'s `scale_order`): a
 * declared scale in full, then the values this group saw that the declaration
 * never named, in value order — so a declared scale keeps its order with any
 * stray value after it, and an undeclared variable comes out in value order
 * (A {3, 6} + B {4, 6} → 3, 4, 6). Identical orders merge to that order.
 *
 * Orders that disagree are impossible from the server's rule but possible
 * from an old or hand-edited result; the merge cannot loop on them — it takes
 * the label that sorts first and carries on.
 */
function mergeCategoryOrders(orders: string[][]): string[] {
  const next = new Map<string, Set<string>>()
  const due = new Map<string, number>()
  for (const order of orders) {
    order.forEach((label, i) => {
      if (!next.has(label)) { next.set(label, new Set()); due.set(label, 0) }
      const prev = order[i - 1]
      if (i > 0 && prev !== label && !next.get(prev)!.has(label)) {
        next.get(prev)!.add(label)
        due.set(label, due.get(label)! + 1)
      }
    })
  }
  // `sort` is stable, so labels that compare equal keep first-seen order.
  const rank = new Map([...next.keys()].sort(compareValueLabels).map((l, i) => [l, i]))
  const byRank = (a: string, b: string) => rank.get(a)! - rank.get(b)!
  const remaining = new Set(next.keys())
  const ready = [...remaining].filter(l => due.get(l) === 0)
  const merged: string[] = []
  while (remaining.size > 0) {
    const pick = ready.length > 0
      ? ready.splice(ready.indexOf(ready.reduce((a, b) => byRank(a, b) <= 0 ? a : b)), 1)[0]
      : [...remaining].sort(byRank)[0]
    remaining.delete(pick)
    merged.push(pick)
    for (const label of next.get(pick)!) {
      if (!remaining.has(label)) continue
      due.set(label, due.get(label)! - 1)
      if (due.get(label) === 0) ready.push(label)
    }
  }
  return merged
}

/**
 * Shape a single frequency_distribution metric with grouped results into clustered bar sections.
 *
 * 🔴 #1455: every visible group gets the SAME categories — the union of the
 * visible groups' own `scale_order`s (`mergeCategoryOrders`), each group's bars
 * zero-filled over it. Each group's result carries only the values THAT group
 * saw when the variable declares no labels, and `VerticalBarChart` draws its
 * x-axis from the first group's bars, so a value only a later group gave was
 * never drawn (B {4, 6} beside A {3, 6}: B's 50% at "4" vanished). Hiding and
 * reversal apply to the union, as they applied to one list. The missing-group
 * bucket is not a visible group and contributes nothing.
 */
export function shapeGroupedFrequencyBars(
  metric: MetricDefinitionResponse,
  groupValues: string[],
  options?: { hiddenLabels?: string[]; categoryOrder?: CategoryOrder },
  labelMap?: Map<number, string>,
): GroupedFrequencySection {
  const shown = groupValues.map(gv => ({ gv, result: metric.results.find(r => r.group_value === gv) }))
  let categories = mergeCategoryOrders(
    shown.flatMap(({ result }) => result ? [((result.result_data as JsonRecord).scale_order as string[] | undefined) || []] : []),
  )
  if (options?.hiddenLabels) {
    const hidden = new Set(options.hiddenLabels)
    categories = categories.filter(l => !hidden.has(l))
  }
  // #1737: ranked by the total across the groups SHOWN (`groupValues` is already the visible set).
  const shownCounts = new Map<string, number>()
  for (const { result } of shown) {
    const counts: Record<string, number> = result ? ((result.result_data as JsonRecord).counts || {}) : {}
    for (const [label, c] of Object.entries(counts)) shownCounts.set(label, (shownCounts.get(label) ?? 0) + c)
  }
  categories = orderCategories(categories, options?.categoryOrder, label => shownCounts.get(label) ?? 0)

  const groups: GroupedFrequencySection['groups'] = []

  for (const { gv, result } of shown) {
    if (!result) {
      groups.push({ groupValue: gv, bars: [] })
      continue
    }
    const rd = result.result_data as JsonRecord
    const counts: Record<string, number> = rd.counts || {}
    const percentages: Record<string, number> = rd.percentages || {}
    // queue #42 — the grouped path needs this too, and the reason is not
    // symmetry: `VerticalBarChart` renders an `ErrorBar` per group series, so
    // turning the toggle on over a grouped frequency chart would otherwise draw
    // nothing at all and read as "this data has no uncertainty".
    // Each group has its own denominator, so each carries its own interval —
    // which is exactly the comparison a reader wants to make here.
    const ciLower: Record<string, number | null> = rd.ci_lower_by_label || {}
    const ciUpper: Record<string, number | null> = rd.ci_upper_by_label || {}
    const ciMethod: string | undefined = rd.ci_method
    // #1412: a group nobody answered is `—`, not a 0% under every category.
    const undef = frequencyUndefined(result)
    const undefinedReason = frequencyUndefinedReason(result)

    groups.push({
      groupValue: gv,
      ...(undef ? { undefinedStatistic: true, undefinedReason } : {}),
      bars: categories.map(label => ({
        label,
        value: undef ? null : (percentages[label] ?? 0),
        ...(undef ? { undefinedReason } : {}),
        count: counts[label] ?? 0,
        percentage: undef ? undefined : (percentages[label] ?? 0),
        n: result.valid_n,
        ciLower: ciLower[label] ?? undefined,
        ciUpper: ciUpper[label] ?? undefined,
        ciMethod,
      })),
    })
  }

  const fl = metricDisplayLabel(metric)
  const dl = labelMap?.get(metric.id) ?? fl
  return { metricId: metric.id, metricName: dl, metricFullLabel: fl, groups }
}

/**
 * Shape grouped proportion/mean metrics into dumbbell chart data.
 */
export function shapeDumbbellRows(
  metrics: MetricDefinitionResponse[],
  labelMap?: Map<number, string>,
  options?: { hiddenGroupValues?: string[]; sortOrder?: SortOrder },
): DumbbellData {
  // Collect all unique group values across metrics
  const groupSet = new Set<string>()
  for (const m of metrics) {
    for (const r of m.results) {
      if (r.group_value != null) groupSet.add(r.group_value)
    }
  }
  const allGroupValues = Array.from(groupSet).sort(compareValueLabels)
  const filteredGroupValues = options?.hiddenGroupValues?.length
    ? allGroupValues.filter(gv => !options.hiddenGroupValues!.includes(gv))
    : allGroupValues
  const groupValues = options?.sortOrder
    ? sortGroupValues(filteredGroupValues, options.sortOrder, metrics)
    : filteredGroupValues

  const rows: DumbbellRow[] = metrics.map(m => {
    const fl = metricDisplayLabel(m)
    const dl = labelMap?.get(m.id) ?? fl
    return {
      label: dl,
      fullLabel: fl,
      metricId: m.id,
      dots: m.results
        .filter(r => r.group_value != null && groupValues.includes(r.group_value))
        .map(r => {
          const d = r.result_data as JsonRecord
          return {
            groupValue: r.group_value!,
            value: scalarValue(d),
            undefinedReason: scalarUndefinedReason(d),
            n: r.valid_n,
            ciLower: d.ci_lower ?? undefined,
            ciUpper: d.ci_upper ?? undefined,
            ciMethod: d.ci_method as string | undefined,
          }
        })
        .sort((a, b) => groupValues.indexOf(a.groupValue) - groupValues.indexOf(b.groupValue)),
    }
  })

  return { rows, groupValues }
}

/**
 * Build a map of columnId → domain hex color.
 * Maps each question member to its parent domain's color.
 */
export function buildColumnDomainColorMap(
  domains: AnalysisDomainResponse[],
): Map<number, string> {
  const colorMap = new Map<number, string>()

  for (const domain of domains) {
    if (!domain.color) continue
    // Map domain ID directly for domain_aggregate metrics (input_source_id = domain.id).
    // Domain IDs and column IDs are from different tables; overlap is safe because
    // shapeScalarBars only looks up m.input_source_id which is type-specific.
    colorMap.set(domain.id, domain.color)
    for (const member of domain.members) {
      if (member.member_type === 'column') {
        colorMap.set(member.member_id, domain.color)
      }
    }
  }

  return colorMap
}

// ── N computation functions ───────────────────────────────────────────────────

/** The records behind a variable group's pooled answers (#1330), or `null` where an answer IS a
 *  record. */
function recordsBehind(m: GroupableMetric, drawn: GroupableMetric['results']): number | null {
  if (m.input_source_type !== 'dataset_domain') return null
  let sum = 0
  for (const r of drawn) {
    const records = (r.result_data as JsonRecord | null)?.record_count
    if (typeof records !== 'number' || !Number.isFinite(records)) return null   // computed before 1.5.9
    sum += records
  }
  return sum
}

/**
 * THE N a chart states (*Chart N*): what it DRAWS of a variable, all its shown groups together,
 * and the largest of those where the variables differ (the asterisk).
 *
 * 🔴 Every chart asks this one function. Each had its own, over the bars, cells or dots it drew,
 * and took the largest: on a grouped chart that is the largest GROUP, so the bundled example's
 * grade by gender drew 120 students under "N = 59", with a footnote saying some had no value
 * (#2032). A histogram draws every group as one, and whoever is in none, so it counts them all.
 *
 * A record is in one group of a variable, so adding the groups counts nobody twice. A variable
 * group pools several answers of each record, and its groups' own n's count answers, so this does
 * too and says how many records they came from (`records`, `chartNText`).
 */
export function statedChartN(
  metrics: readonly GroupableMetric[],
  options?: { chartType?: ChartType | null; hiddenGroupValues?: string[] },
): ChartNInfo {
  const grouped = isGroupedMetrics(metrics)
  const pooled = options?.chartType === 'histogram'
  const hidden = new Set(options?.hiddenGroupValues ?? [])
  const ns = (pooled ? metrics.slice(0, 1) : metrics)
    .map(m => {
      const drawn = !grouped ? m.results.slice(0, 1)
        : pooled ? m.results
          : m.results.filter(r => r.group_value != null && !hidden.has(r.group_value))
      return { n: drawn.reduce((sum, r) => sum + r.valid_n, 0), records: recordsBehind(m, drawn) }
    })
    .filter(v => v.n > 0)
  if (ns.length === 0) return { chartN: 0, hasVaryingN: false, records: null }
  const most = ns.reduce((a, b) => (b.n > a.n ? b : a))
  return { chartN: most.n, hasVaryingN: ns.some(v => v.n !== most.n), records: most.records }
}

/** Each group's n across a dumbbell's rows. */
export function dumbbellGroupNs(data: DumbbellData): GroupNInfo {
  const groupNsMap: Record<string, number[]> = {}

  for (const gv of data.groupValues) {
    groupNsMap[gv] = []
  }
  for (const row of data.rows) {
    for (const dot of row.dots) {
      if (groupNsMap[dot.groupValue]) {
        groupNsMap[dot.groupValue].push(dot.n)
      }
    }
  }

  const groupNs: Record<string, number> = {}
  const hasVaryingGroupN: Record<string, boolean> = {}
  for (const gv of data.groupValues) {
    const ns = groupNsMap[gv]
    if (ns.length === 0) {
      groupNs[gv] = 0
      hasVaryingGroupN[gv] = false
    } else {
      groupNs[gv] = Math.max(...ns)
      hasVaryingGroupN[gv] = ns.some(n => n !== groupNs[gv])
    }
  }

  return { groupNs, hasVaryingGroupN }
}

// ── Chart type applicability ────────────────────────────────────────────────

export interface ChartTypeInfo {
  available: ChartType[]
  default: ChartType
  /** null = compatible as-is, MetricType[] = must switch to one of these */
  requiresMetricTypeChange: Partial<Record<ChartType, MetricType[] | null>>
  /** Reason a chart type is shown but disabled (e.g., scale incompatibility) */
  disabledReasons: Partial<Record<ChartType, string>>
}

/**
 * Determine which chart types are available for a given metric type,
 * whether grouping is active, and how many items are selected.
 */
/**
 * #522 — above this many distinct response values, one bar per value stops being
 * a chart and becomes a picket fence (the entry's repro: a 40–91 test score drew
 * ~42 of them). A continuous variable with more distinct values than this
 * DEFAULTS to the histogram, which is what jamovi, JASP and SPSS all do.
 *
 * Stated rather than tuned silently: below it, a numeric column is usually a
 * short coded scale where each value is a response option worth seeing.
 */
export const HISTOGRAM_DEFAULT_THRESHOLD = 12

export function getApplicableChartTypes(
  currentMetricType: string,
  hasGrouping: boolean,
  itemCount: number,
  scaleCompatible: boolean = true,
  /** #522 — histogram eligibility: every selected column is continuous. */
  continuous: boolean = false,
  /** Distinct response values across the selection, for the default rule. */
  distinctValueCount: number = 0,
): ChartTypeInfo {
  const available: ChartType[] = []
  const reqChange: Partial<Record<ChartType, MetricType[] | null>> = {}
  const disabledReasons: Partial<Record<ChartType, string>> = {}

  if (currentMetricType === 'frequency_distribution') {
    if (scaleCompatible) {
      available.push('heatmap', 'stacked_bar', 'horizontal_bar')
      reqChange.heatmap = null
      reqChange.stacked_bar = null
    } else {
      // Mixed scales: disable heatmap and stacked_bar but keep them visible
      available.push('horizontal_bar')
      disabledReasons.heatmap = 'Requires variables with the same response scale'
      disabledReasons.stacked_bar = 'Requires variables with the same response scale'
    }
    reqChange.horizontal_bar = null
    if (itemCount === 1) {
      available.push('vertical_bar')
      reqChange.vertical_bar = null
      available.push('cross_tab')
      reqChange.cross_tab = null
    }
    available.push('frequency_table')
    reqChange.frequency_table = null
    // #522 — the histogram is a single-variable picture, and only for a genuinely
    // continuous one. It stays VISIBLE with a reason when it does not apply, so a
    // researcher looking for it learns why rather than not finding it (the
    // gated-entry-point lesson); `disabledReasons` is the existing mechanism.
    if (itemCount === 1) {
      if (continuous) {
        available.push('histogram')
        reqChange.histogram = null
      } else {
        disabledReasons.histogram = 'Requires a continuous numeric variable'
      }
    } else if (itemCount > 1) {
      disabledReasons.histogram = 'Select a single variable to see its distribution'
    }
    // table requires switching to scalar metric
    reqChange.table = ['mean', 'proportion']
    if (hasGrouping) {
      available.push('dumbbell')
      reqChange.dumbbell = ['mean', 'proportion']
    }
  } else {
    // scalar metrics: proportion, mean, domain_aggregate
    available.push('horizontal_bar')
    reqChange.horizontal_bar = null
    available.push('vertical_bar')
    reqChange.vertical_bar = null
    if (itemCount >= 2) {
      available.push('line')
      reqChange.line = null
    }
    if (hasGrouping) {
      available.push('dumbbell')
      reqChange.dumbbell = null
    }
    if (itemCount === 1) {
      available.push('cross_tab')
      reqChange.cross_tab = ['frequency_distribution']
    }
    available.push('table')
    reqChange.table = null
    available.push('frequency_table')
    reqChange.frequency_table = ['frequency_distribution']
    // heatmap + stacked_bar require freq_dist
    reqChange.heatmap = ['frequency_distribution']
    reqChange.stacked_bar = ['frequency_distribution']
  }

  // Default logic
  let defaultType: ChartType
  if (currentMetricType === 'frequency_distribution') {
    if (itemCount === 1 && continuous && distinctValueCount > HISTOGRAM_DEFAULT_THRESHOLD) {
      defaultType = 'histogram'
    } else defaultType = (itemCount >= 2 && scaleCompatible) ? 'heatmap' : 'horizontal_bar'
  } else if (hasGrouping) {
    defaultType = 'dumbbell'
  } else {
    defaultType = 'horizontal_bar'
  }

  return { available, default: defaultType, requiresMetricTypeChange: reqChange, disabledReasons }
}

// ── Stacked bar data ────────────────────────────────────────────────────────

export interface StackedBarRow {
  label: string
  fullLabel?: string
  metricLabel?: string
  /** The group name's colour (`chart-fills.ts::groupNameColors`). */
  groupColor?: string
  /** The dot beside the name (`groupDotColors`); the name's colour when absent. */
  groupDotColor?: string
  metricId: number
  /** #1412 — `percentage: null` on every segment of an `undefinedStatistic` row. */
  segments: { label: string; count: number; percentage: number | null }[]
  totalN: number
  groupLabel?: string
  isGroupEnd?: boolean
  /** #1412 — the row's result had no valid answers (0/0): marked `—`, never a 0% stack. */
  undefinedStatistic?: boolean
  undefinedReason?: string | null
}

export interface StackedBarData {
  rows: StackedBarRow[]
  responseLabels: string[]
  colors: Record<string, string>
}

/**
 * #1412 — one stacked row's segments: a result with no valid answers has no
 * share to stack (`percentage: null` everywhere, the row `undefinedStatistic`);
 * its counts stay real 0s.
 */
function stackedSegments(
  result: { valid_n: number; result_data: unknown },
  responseLabels: string[],
  counts: Record<string, number>,
  percentages: Record<string, number>,
): Pick<StackedBarRow, 'segments' | 'undefinedStatistic' | 'undefinedReason'> {
  const undef = frequencyUndefined(result)
  return {
    segments: responseLabels.map(l => ({
      label: l,
      count: counts[l] ?? 0,
      percentage: undef ? null : (percentages[l] ?? 0),
    })),
    ...(undef ? { undefinedStatistic: true, undefinedReason: frequencyUndefinedReason(result) } : {}),
  }
}

/**
 * Shape multiple frequency_distribution metrics into stacked bar data.
 * Unifies response labels across metrics (same logic as shapeHeatmapRows).
 * Supports grouped data.
 */
export function shapeStackedBars(
  metrics: MetricDefinitionResponse[],
  paletteName?: string,
  options?: { hiddenLabels?: string[]; categoryOrder?: CategoryOrder; customColors?: Record<string, string>; hiddenGroupValues?: string[]; groupOrganization?: GroupOrganization; sortOrder?: SortOrder; groupTextColors?: Record<string, string>; groupDotColors?: Record<string, string> },
  labelMap?: Map<number, string>,
): StackedBarData {
  const isGrouped = isGroupedMetrics(metrics)
  const responseLabels = buildUnifiedLabels(metrics, options)

  // Assign colors from the selected palette (or default categorical)
  const palette = resolveColorPalette(paletteName || 'default')
  const colors: Record<string, string> = {}
  responseLabels.forEach((label, i) => {
    colors[label] = options?.customColors?.[label] ?? palette[i % palette.length]
  })

  if (!isGrouped) {
    // Ungrouped path — original behavior
    const rows: StackedBarRow[] = metrics.map(m => {
      const fl = metricDisplayLabel(m)
      const dl = labelMap?.get(m.id) ?? fl
      if (m.results.length === 0) {
        return {
          label: dl,
          fullLabel: fl,
          metricId: m.id,
          segments: responseLabels.map(l => ({ label: l, count: 0, percentage: 0 })),
          totalN: 0,
        }
      }
      const rd = m.results[0].result_data as JsonRecord
      const counts: Record<string, number> = rd.counts || {}
      const percentages: Record<string, number> = rd.percentages || {}
      return {
        label: dl,
        fullLabel: fl,
        metricId: m.id,
        ...stackedSegments(m.results[0], responseLabels, counts, percentages),
        totalN: m.results[0].valid_n,
      }
    })

    return { rows, responseLabels, colors }
  }

  // Grouped path — expand each (metric, group_value) into a row
  const allGroupValues = getGroupValues(metrics)
  const filteredGroupValues = options?.hiddenGroupValues?.length
    ? allGroupValues.filter(gv => !options.hiddenGroupValues!.includes(gv))
    : allGroupValues
  const groupValuesArr = options?.sortOrder
    ? sortGroupValues(filteredGroupValues, options.sortOrder, metrics)
    : filteredGroupValues
  const rows: StackedBarRow[] = []
  const organization = options?.groupOrganization || 'variable-first'
  const sgtc = options?.groupTextColors
  const sgdc = options?.groupDotColors

  const buildRow = (m: MetricDefinitionResponse, r: typeof m.results[0], isLast: boolean) => {
    const fl = metricDisplayLabel(m)
    const dl = labelMap?.get(m.id) ?? fl
    const rd = r.result_data as JsonRecord
    const counts: Record<string, number> = rd.counts || {}
    const percentages: Record<string, number> = rd.percentages || {}
    const label = organization === 'group-first'
      ? `${r.group_value}: ${dl}`
      : `${dl} (${r.group_value})`
    const fullLabel = organization === 'group-first'
      ? `${r.group_value}: ${fl}`
      : `${fl} (${r.group_value})`
    return {
      label,
      fullLabel,
      metricLabel: dl,
      groupColor: sgtc?.[r.group_value!],
      groupDotColor: sgdc?.[r.group_value!],
      metricId: m.id,
      ...stackedSegments(r, responseLabels, counts, percentages),
      totalN: r.valid_n,
      groupLabel: r.group_value!,
      isGroupEnd: isLast,
    }
  }

  if (organization === 'group-first') {
    for (const gv of groupValuesArr) {
      const metricsWithGroup = metrics.filter(m =>
        m.results.some(r => r.group_value === gv)
      )
      metricsWithGroup.forEach((m, mi) => {
        const r = m.results.find(r => r.group_value === gv)
        if (!r) return
        rows.push(buildRow(m, r, mi === metricsWithGroup.length - 1))
      })
    }
  } else {
    for (const m of metrics) {
      const fl = metricDisplayLabel(m)
      const dl = labelMap?.get(m.id) ?? fl
      const groupedResults = m.results
        .filter(r => r.group_value != null && groupValuesArr.includes(r.group_value))
        .sort((a, b) => groupValuesArr.indexOf(a.group_value!) - groupValuesArr.indexOf(b.group_value!))

      if (groupedResults.length === 0) {
        rows.push({
          label: dl,
          fullLabel: fl,
          metricId: m.id,
          segments: responseLabels.map(l => ({ label: l, count: 0, percentage: 0 })),
          totalN: 0,
        })
        continue
      }

      groupedResults.forEach((r, gi) => {
        rows.push(buildRow(m, r, gi === groupedResults.length - 1))
      })
    }
  }

  return { rows, responseLabels, colors }
}

// ── Summary statistics data ─────────────────────────────────────────────────

export interface SummaryStatsRow {
  label: string
  fullLabel?: string
  metricId: number
  n: number
  mean: number | null
  sd: number | null
  se: number | null
  min: number | null
  max: number | null
  median: number | null
  ciLower: number | null
  ciUpper: number | null
  ciMethod?: string
  /**
   * #693 — how the value was computed, and what its `n` pools.
   *
   * Only a domain aggregate carries these; they ride the wire rather than
   * being inferred from the metric type, for the same reason `ciMethod` does.
   * See `lib/aggregate-basis.ts`.
   */
  aggregationBasis?: string
  memberCount?: number | null
  memberNMin?: number | null
  memberNMax?: number | null
  /**
   * #823(e): this row's `n` counts VALUES, not respondents — a `mean` whose
   * input is a variable GROUP pools every member's values into one list. True
   * of the statistic, invisible in a bare five-digit number beside a mean.
   * #1330 (D53/D54): a pooled PROPORTION pools them the same way.
   */
  pooledAcrossDomain?: boolean
  /** #1330 (D53): how many records the pooled values came from — the payload's
   *  `record_count`, absent on a result computed before 1.5.9. */
  recordCount?: number | null
  /** #1406 — the group this row describes; `null` on an ungrouped payload. */
  groupValue?: string | null
}

/**
 * Shape scalar metrics (mean/proportion/domain_aggregate) into summary statistics rows.
 */
export function shapeSummaryStats(
  metrics: MetricDefinitionResponse[],
  labelMap?: Map<number, string>,
  metricType?: string,
  options?: { hiddenGroupValues?: string[]; sortOrder?: SortOrder },
): SummaryStatsRow[] {
  // #1406 — a GROUPED payload is one row per (variable, group), labelled the
  // heatmap's variable-first way. It read `results[0]`, which on a grouped
  // payload is the missing-group bucket (NULLs sort first): DRIVEN, the Analysis
  // view's Summary Table printed `score n 1 mean 100.00` under group-by.
  const grouped = isGroupedMetrics(metrics)
  const groupValues = grouped ? visibleGroupValues(metrics, options) : []
  const entries: { m: MetricDefinitionResponse; r: MetricDefinitionResponse['results'][number] }[] = []
  for (const m of metrics) {
    if (m.results.length === 0) continue
    if (!grouped) { entries.push({ m, r: m.results[0] }); continue }
    for (const gv of groupValues) {
      const r = m.results.find(res => res.group_value === gv)
      if (r) entries.push({ m, r })
    }
  }
  return entries
    .map(({ m, r }) => {
      const rd = r.result_data as JsonRecord
      const ml = metricDisplayLabel(m)
      const fl = grouped ? `${ml} (${r.group_value})` : ml
      const dl = grouped ? `${labelMap?.get(m.id) ?? ml} (${r.group_value})` : (labelMap?.get(m.id) ?? ml)
      const n = r.valid_n
      const mean = rd.mean ?? rd.aggregate_value ?? rd.percentage ?? null

      // Standard Error computation.
      // #1330 (D53/D54): a variable group's pooled mean or proportion STATES its
      // standard error over records (`std_error`); the `sd / √n` derived below
      // would treat each pooled answer as a different person — the error the
      // interval beside it no longer makes. A stated value wins, a real 0
      // included; a result from before 1.5.9 states none and is derived as before.
      let se: number | null = null
      if (typeof rd.std_error === 'number' && Number.isFinite(rd.std_error)) {
        se = rd.std_error
      } else if (metricType === 'proportion' && rd.percentage != null && n > 0) {
        const p = rd.percentage / 100
        se = Math.sqrt(p * (1 - p) / n) * 100
      } else if ((metricType === 'mean' || metricType === 'domain_aggregate') && rd.std_dev != null && n > 0) {
        se = rd.std_dev / Math.sqrt(n)
      }

      return {
        label: dl,
        fullLabel: fl,
        metricId: m.id,
        n,
        mean,
        sd: rd.std_dev ?? null,
        se,
        min: rd.min ?? null,
        max: rd.max ?? null,
        median: rd.median ?? null,
        ciLower: rd.ci_lower ?? null,
        ciUpper: rd.ci_upper ?? null,
        ciMethod: rd.ci_method as string | undefined,
        aggregationBasis: rd.aggregation_basis as string | undefined,
        memberCount: (rd.member_count as number | null) ?? null,
        memberNMin: (rd.member_n_min as number | null) ?? null,
        memberNMax: (rd.member_n_max as number | null) ?? null,
        // ⚠️ Keyed on the INPUT SOURCE, not on the metric type: `domain_aggregate`
        // has its own honest label (#693) and a `mean` over a single COLUMN
        // pools nothing. It is the pairing that makes the number ambiguous.
        pooledAcrossDomain: (metricType === 'mean' || metricType === 'proportion')
          && m.input_source_type === 'dataset_domain',
        recordCount: typeof rd.record_count === 'number' ? rd.record_count : null,
        groupValue: grouped ? r.group_value : null,
      }
    })
}

// ── Diverging stacked bar (Likert plot) ─────────────────────────────────────

export interface DivergingCenterResult {
  centerLabel: string | null
  mode: 'center' | 'boundary'
}

/**
 * Detect the center point for a diverging (Likert) stacked bar layout.
 * Odd scales: center label = middle item, mode = 'center' (split 50/50).
 * Even scales: center = null, mode = 'boundary' (split between middle items).
 * Fewer than 3 items → not applicable.
 */
export function detectDivergingCenter(responseLabels: string[]): DivergingCenterResult {
  if (responseLabels.length < 3) return { centerLabel: null, mode: 'boundary' }
  if (responseLabels.length % 2 === 1) {
    const midIndex = Math.floor(responseLabels.length / 2)
    return { centerLabel: responseLabels[midIndex], mode: 'center' }
  }
  return { centerLabel: null, mode: 'boundary' }
}

export interface DivergingSegment {
  label: string
  value: number  // signed: negative for left, positive for right, split for center
  absValue: number
  side: 'left' | 'center' | 'right'
  color: string
}

export interface DivergingBarRow {
  label: string
  fullLabel?: string
  metricLabel?: string
  groupColor?: string
  groupDotColor?: string
  metricId: number
  totalN: number
  groupLabel?: string
  isGroupEnd?: boolean
  segments: Record<string, number>   // dataKey → signed value
  counts: Record<string, number>     // dataKey → unsigned count
  /** dataKey → unsigned percentage; #1412: `null` on an `undefinedStatistic` row. */
  percentages: Record<string, number | null>
  undefinedStatistic?: boolean
  undefinedReason?: string | null
}

export interface DivergingStackedBarData {
  rows: DivergingBarRow[]
  responseLabels: string[]  // full ordered list for legend
  leftLabels: string[]      // labels extending left (outside-in order)
  rightLabels: string[]     // labels extending right (inside-out order)
  centerLabel: string | null
  centerMode: 'center' | 'boundary'
  colors: Record<string, string>
  maxExtent: number         // symmetric domain limit
  hasMixedScales: boolean
}

/**
 * Transform standard StackedBarData into diverging layout data.
 * Left segments are negative values, right are positive, center (if any) is split 50/50.
 */
export function shapeDivergingStackedBars(
  data: StackedBarData,
  centerLabel: string | null,
  centerMode: 'center' | 'boundary',
  hasMixedScales: boolean,
): DivergingStackedBarData {
  const { rows, responseLabels, colors } = data

  // Find split point in the response labels
  let centerIndex = centerLabel ? responseLabels.indexOf(centerLabel) : -1
  if (centerMode === 'boundary') {
    // Even scale: split at midpoint
    centerIndex = Math.floor(responseLabels.length / 2) - 1  // labels 0..centerIndex are left
  }

  const leftLabels: string[] = []
  const rightLabels: string[] = []

  if (centerMode === 'center' && centerIndex >= 0) {
    // Odd: labels before center go left, after go right
    for (let i = 0; i < centerIndex; i++) leftLabels.push(responseLabels[i])
    for (let i = centerIndex + 1; i < responseLabels.length; i++) rightLabels.push(responseLabels[i])
  } else {
    // Even: labels 0..centerIndex go left, centerIndex+1..end go right
    for (let i = 0; i <= centerIndex; i++) leftLabels.push(responseLabels[i])
    for (let i = centerIndex + 1; i < responseLabels.length; i++) rightLabels.push(responseLabels[i])
  }

  // Reverse left labels so they stack outside-in (most negative outside)
  const leftLabelsReversed = [...leftLabels].reverse()

  let maxExtent = 0

  const divergingRows: DivergingBarRow[] = rows.map(row => {
    const segments: Record<string, number> = {}
    const counts: Record<string, number> = {}
    // #1412: an undefined row's `?? 0` below is GEOMETRY only (no segment is
    // drawn); the percentage it would print is `null`, set after the loops.
    const percentages: Record<string, number | null> = {}

    // Left segments: negative values
    for (const label of leftLabelsReversed) {
      const seg = row.segments.find(s => s.label === label)
      const pct = seg?.percentage ?? 0
      segments[label] = -pct
      counts[label] = seg?.count ?? 0
      percentages[label] = pct
    }

    // Center segment: split 50/50
    if (centerLabel && centerMode === 'center') {
      const seg = row.segments.find(s => s.label === centerLabel)
      const pct = seg?.percentage ?? 0
      segments[`${centerLabel}_left`] = -(pct / 2)
      segments[`${centerLabel}_right`] = pct / 2
      counts[centerLabel] = seg?.count ?? 0
      percentages[centerLabel] = pct
    }

    // Right segments: positive values
    for (const label of rightLabels) {
      const seg = row.segments.find(s => s.label === label)
      const pct = seg?.percentage ?? 0
      segments[label] = pct
      counts[label] = seg?.count ?? 0
      percentages[label] = pct
    }

    // Compute extent for this row
    let leftSum = 0
    let rightSum = 0
    for (const label of leftLabelsReversed) leftSum += Math.abs(segments[label] ?? 0)
    if (centerLabel && centerMode === 'center') leftSum += Math.abs(segments[`${centerLabel}_left`] ?? 0)
    for (const label of rightLabels) rightSum += segments[label] ?? 0
    if (centerLabel && centerMode === 'center') rightSum += segments[`${centerLabel}_right`] ?? 0
    maxExtent = Math.max(maxExtent, leftSum, rightSum)
    if (row.undefinedStatistic) for (const k of Object.keys(percentages)) percentages[k] = null

    return {
      label: row.label,
      fullLabel: row.fullLabel,
      metricLabel: row.metricLabel,
      groupColor: row.groupColor,
      groupDotColor: row.groupDotColor,
      metricId: row.metricId,
      totalN: row.totalN,
      groupLabel: row.groupLabel,
      isGroupEnd: row.isGroupEnd,
      segments,
      counts,
      percentages,
      ...(row.undefinedStatistic ? { undefinedStatistic: true, undefinedReason: row.undefinedReason ?? null } : {}),
    }
  })

  // Round up maxExtent to nearest 10 for clean axis
  maxExtent = Math.ceil(maxExtent / 10) * 10
  if (maxExtent < 10) maxExtent = 10

  return {
    rows: divergingRows,
    responseLabels,
    leftLabels: leftLabelsReversed,
    rightLabels,
    centerLabel: centerMode === 'center' ? centerLabel : null,
    centerMode,
    colors,
    maxExtent,
    hasMixedScales,
  }
}

/**
 * The response labels a selection's results carry — each result's `scale_order`, else its count keys —
 * plus the values the chart excludes, so they stay listed. The Analysis page's Exclude Values and Hide
 * from Chart lists read them, and a diverging chart's automatic centre is read from them, on the page
 * and on a Canvas (#1925): one reading, or the two draw different middles.
 */
export function responseLabelsOf(
  metrics: readonly MetricDefinitionResponse[],
  excludeValues: readonly string[],
): string[] {
  const labels = new Set<string>()
  for (const m of metrics) {
    for (const r of m.results) {
      if (r.result_data?.scale_order) {
        (r.result_data.scale_order as string[]).forEach(k => labels.add(k))
      } else if (r.result_data?.counts) {
        Object.keys(r.result_data.counts).forEach(k => labels.add(k))
      }
    }
  }
  for (const v of excludeValues) labels.add(v)
  return Array.from(labels)
}

/** Whether the selection's results carry more than one `scale_order` (#1925: page and Canvas alike). */
export function metricsHaveMixedScales(metrics: readonly MetricDefinitionResponse[]): boolean {
  const scaleOrders: string[] = []
  for (const m of metrics) {
    for (const r of m.results) {
      if (r.result_data?.scale_order) scaleOrders.push(JSON.stringify(r.result_data.scale_order))
    }
  }
  if (scaleOrders.length <= 1) return false
  return new Set(scaleOrders).size > 1
}

/**
 * #1925 — a stacked bar's DIVERGING figure, or `null` when the chart is not diverging: ONE decision for
 * the Analysis page and a Canvas embed. A Canvas never read the saved `diverging` / `diverging_center`,
 * so a diverging chart placed there drew as an ordinary 100 % stacked bar — on the Canvas and in every
 * image exported from it — under the same title. The centre is the one the researcher chose, else the
 * automatic one (`detectDivergingCenter` over `responseLabelsOf`).
 */
export function divergingFigure(
  stackedData: StackedBarData,
  options: {
    diverging: boolean
    center: string | null
    auto: DivergingCenterResult
    hasMixedScales: boolean
  },
): DivergingStackedBarData | null {
  if (!options.diverging) return null
  const centerLabel = options.center || options.auto.centerLabel
  const centerMode = options.center ? 'center' as const : options.auto.mode
  return shapeDivergingStackedBars(stackedData, centerLabel, centerMode, options.hasMixedScales)
}

// ── Line chart data ─────────────────────────────────────────────────────────
// A group's dash and marker: `lib/chart-fills.ts::lineStyle` (D3, 2026-12-08).

export interface LineChartPoint {
  label: string
  fullLabel?: string
  metricId: number
  /** #1363 — `null` when undefined, or when the metric has no result for the group: a GAP. */
  value: number | null
  undefinedReason?: string | null
  n: number
  ciLower?: number
  ciUpper?: number
  ciRange?: [number, number]
  ciMethod?: string
  color?: string
}

export interface LineChartSeries {
  groupValue: string | null  // null = ungrouped
  points: LineChartPoint[]
}

export interface LineChartData {
  series: LineChartSeries[]
  xLabels: string[]
}

/**
 * Shape scalar metrics into line chart data.
 * Ungrouped: single series. Grouped: one series per group value.
 */
export function shapeLineChart(
  metrics: MetricDefinitionResponse[],
  colorMap?: Map<number, string>,
  labelMap?: Map<number, string>,
  options?: { hiddenGroupValues?: string[]; sortOrder?: SortOrder },
): LineChartData {
  const xLabels = metrics.map(m => labelMap?.get(m.id) ?? metricDisplayLabel(m))
  const grouped = isGroupedMetrics(metrics)

  if (!grouped) {
    const points: LineChartPoint[] = metrics
      .filter(m => m.results.length > 0)
      .map(m => {
        const r = m.results[0]
        const rd = r.result_data as JsonRecord
        const value = scalarValue(rd)
        const fl = metricDisplayLabel(m)
        const dl = labelMap?.get(m.id) ?? fl
        return {
          label: dl,
          fullLabel: fl,
          metricId: m.id,
          value,
          undefinedReason: scalarUndefinedReason(rd),
          n: r.valid_n,
          ciLower: rd.ci_lower ?? undefined,
          ciUpper: rd.ci_upper ?? undefined,
          ciMethod: rd.ci_method as string | undefined,
          ciRange: rd.ci_lower != null && rd.ci_upper != null
            ? [rd.ci_lower, rd.ci_upper] as [number, number]
            : undefined,
          color: colorMap?.get(m.input_source_id),
        }
      })
    return { series: [{ groupValue: null, points }], xLabels }
  }

  // Grouped: one series per group value
  const allGroupVals = getGroupValues(metrics)
  const hidden = options?.hiddenGroupValues ? new Set(options.hiddenGroupValues) : null
  const filtered = hidden ? allGroupVals.filter(gv => !hidden.has(gv)) : allGroupVals
  const groupVals = options?.sortOrder
    ? sortGroupValues(filtered, options.sortOrder, metrics)
    : filtered

  const series: LineChartSeries[] = groupVals.map(gv => {
    const points: LineChartPoint[] = metrics.map(m => {
      const r = m.results.find(res => res.group_value === gv)
      const fl = metricDisplayLabel(m)
      const dl = labelMap?.get(m.id) ?? fl
      // #1363: a metric with no result for this group is a GAP in its line, not a
      // point at zero (recharts' default `connectNulls={false}` breaks the line).
      if (!r) return { label: dl, fullLabel: fl, metricId: m.id, value: null, n: 0 }
      const rd = r.result_data as JsonRecord
      return {
        label: dl,
        fullLabel: fl,
        metricId: m.id,
        value: scalarValue(rd),
        undefinedReason: scalarUndefinedReason(rd),
        n: r.valid_n,
        ciLower: rd.ci_lower ?? undefined,
        ciUpper: rd.ci_upper ?? undefined,
        ciMethod: rd.ci_method as string | undefined,
        ciRange: rd.ci_lower != null && rd.ci_upper != null
          ? [rd.ci_lower, rd.ci_upper] as [number, number]
          : undefined,
      }
    })
    return { groupValue: gv, points }
  })

  return { series, xLabels }
}

/** Each group's n across a line chart's points. */
export function lineGroupNs(data: LineChartData): GroupNInfo {
  const groupNsMap: Record<string, number[]> = {}

  for (const s of data.series) {
    const key = s.groupValue ?? '_ungrouped'
    if (!groupNsMap[key]) groupNsMap[key] = []
    for (const p of s.points) {
      if (p.n > 0) {
        groupNsMap[key].push(p.n)
      }
    }
  }

  const groupNs: Record<string, number> = {}
  const hasVaryingGroupN: Record<string, boolean> = {}
  for (const [key, ns] of Object.entries(groupNsMap)) {
    if (ns.length === 0) {
      groupNs[key] = 0
      hasVaryingGroupN[key] = false
    } else {
      groupNs[key] = Math.max(...ns)
      hasVaryingGroupN[key] = ns.some(n => n !== groupNs[key])
    }
  }

  return { groupNs, hasVaryingGroupN }
}

// ── Frequency table data ────────────────────────────────────────────────────

export interface FrequencyTableRow {
  label: string
  /** A real count — 0 when nobody chose this option. */
  count: number
  /** #1412 — `null` when the table has no records at all (0/0); a real 0 otherwise. */
  percent: number | null
  /** #1412 — `null` when no valid answer remains (0/0): nobody answered, or every answer is hidden. */
  validPercent: number | null
  cumulativeCount: number
  cumulativeValidPercent: number | null
}

export interface FrequencyTableMetric {
  label: string
  fullLabel?: string
  metricId: number
  groupValue?: string
  totalValid: number
  totalMissing: number
  totalAll: number
  rows: FrequencyTableRow[]
  /** #1412 — the server's reason when the result has no valid answers (#1413; none sent yet). */
  undefinedReason?: string | null
}

/**
 * Shape frequency_distribution metrics into SPSS-style frequency table data.
 */
export function shapeFrequencyTable(
  metrics: MetricDefinitionResponse[],
  labelMap?: Map<number, string>,
  options?: { categoryOrder?: CategoryOrder; hiddenLabels?: string[]; groupValue?: string; hiddenGroupValues?: string[] },
): FrequencyTableMetric[] {
  const hidden = options?.hiddenLabels ? new Set(options.hiddenLabels) : null

  const results: FrequencyTableMetric[] = []
  for (const m of metrics) {
    if (m.results.length === 0) continue
    const fl = metricDisplayLabel(m)
    const dl = labelMap?.get(m.id) ?? fl

    // Find the matching result (for grouped data)
    const result = options?.groupValue
      ? m.results.find(r => r.group_value === options.groupValue)
      : m.results.find(r => r.group_value == null) || m.results[0]
    if (!result) continue

    const rd = result.result_data as JsonRecord
    let scaleOrder: string[] = rd.scale_order || []
    const counts: Record<string, number> = rd.counts || {}

    // Subtract hidden label counts from totals so percentages sum to 100%
    const hiddenCount = hidden
      ? scaleOrder.filter(l => hidden.has(l)).reduce((sum, l) => sum + (counts[l] ?? 0), 0)
      : 0

    if (hidden) scaleOrder = scaleOrder.filter(l => !hidden.has(l))
    // #1737: a group's table ranks by the variable's total across the groups shown, so every
    // group's table lists the categories alike; the cumulative columns then follow the order
    // drawn — a Pareto cumulative on an ungrouped table, and on a group's table one that
    // follows the shared order, not that group's own counts.
    scaleOrder = orderCategories(scaleOrder, options?.categoryOrder, categoryTotals([m], options?.hiddenGroupValues))

    const rawValidN: number = result.valid_n
    // #497: total_n lives at the RESULT level — the backend never puts it
    // inside result_data, so the old `rd.total_n` read made missingN
    // permanently 0: the Missing/Total table rows were dead UI and
    // "% of total" silently equaled "% of valid".
    const rawTotalN: number = result.total_n ?? rawValidN
    const validN = rawValidN - hiddenCount
    const totalN = rawTotalN - hiddenCount
    const missingN = rawTotalN - rawValidN

    // Compute rows with cumulative sums
    let cumCount = 0
    let cumValidPct = 0

    // #1412: a share of NOTHING is 0/0 — `null`, printed `—`, never `0.0%`.
    // `validN` reaches 0 two ways: the server's (nobody answered — or every
    // answer excluded) and this table's own (every answered option hidden).
    // ⚠️ `> 0`, never truthiness on the RESULT: a real 0% stays `0`.
    const rows: FrequencyTableRow[] = scaleOrder.map(label => {
      const count = counts[label] ?? 0
      const pct = totalN > 0 ? (count / totalN) * 100 : null
      const validPct = validN > 0 ? (count / validN) * 100 : null
      cumCount += count
      cumValidPct += validPct ?? 0
      return {
        label,
        count,
        percent: pct,
        validPercent: validPct,
        cumulativeCount: cumCount,
        cumulativeValidPercent: validPct == null ? null : cumValidPct,
      }
    })

    results.push({
      label: dl,
      fullLabel: fl,
      metricId: m.id,
      groupValue: options?.groupValue,
      totalValid: validN,
      totalMissing: missingN,
      totalAll: totalN,
      rows,
      ...(validN > 0 ? {} : { undefinedReason: frequencyUndefinedReason(result) }),
    })
  }
  return results
}

// ── Log axis utilities ──────────────────────────────────────────────────────

/**
 * Compute a safe domain for log-scale rendering.
 * Finds the smallest positive value and rounds down to the nearest power of 10.
 * Returns [minPositive, maxValue] or null if no positive data.
 */
export function computeLogDomain(values: number[]): [number, number] | null {
  const positives = values.filter(v => v > 0)
  if (positives.length === 0) return null
  const minVal = Math.min(...positives)
  const maxVal = Math.max(...positives)
  // Round min down to nearest power of 10
  const minLog = Math.pow(10, Math.floor(Math.log10(minVal)))
  // Round max up to nearest power of 10
  const maxLog = Math.pow(10, Math.ceil(Math.log10(maxVal)))
  return [minLog, Math.max(maxLog, minLog * 10)]
}

/** A round step for about `parts` intervals over `span`: 1, 2, 2.5 or 5 × 10^k. */
function niceStep(span: number, parts: number): number {
  const raw = span / parts
  const magnitude = Math.pow(10, Math.floor(Math.log10(raw)))
  const fraction = raw / magnitude
  const nice = fraction <= 1 ? 1 : fraction <= 2 ? 2 : fraction <= 2.5 ? 2.5 : fraction <= 5 ? 5 : 10
  return nice * magnitude
}

/**
 * #1914 — a bar chart's value axis when a value is below zero and the researcher set no minimum.
 * The bar charts fix their axis at `[0, max]` (`GroupedScalarBarChart` always, `HorizontalBarChart`
 * with intervals); a negative mean is outside it, so recharts widened the axis to the value itself
 * and counted its ticks from there — the *Score Gain* means by school ticked at −3.0909, 1.9091,
 * 6.9091, 11.9091. Here both ends are multiples of one round step, and the ticks are given, so they
 * read round and one of them is 0.
 *
 * `max` is the chart's own top (padded, or the researcher's *Max*, which is kept as set). `null`:
 * nothing is below zero, or the researcher set a minimum — the chart keeps its own rule.
 */
export function axisBelowZero(
  values: readonly (number | null | undefined)[],
  max: number | undefined,
  explicit: { min?: number | null; max?: number | null },
  parts = 4,
): { domain: [number, number]; ticks: number[] } | null {
  if (explicit.min != null) return null
  const finite = values.filter((v): v is number => v != null && Number.isFinite(v))
  if (finite.length === 0) return null
  const lo = Math.min(...finite)
  if (!(lo < 0)) return null
  const hi = Math.max(0, max ?? Math.max(...finite))
  const step = niceStep(hi - lo, parts)
  const bottom = Math.floor(lo / step) * step
  const top = explicit.max != null ? explicit.max : Math.ceil(hi / step) * step
  const ticks: number[] = []
  for (let i = 0; bottom + i * step <= top + step * 1e-9; i++) {
    ticks.push(Number((bottom + i * step).toPrecision(12)))
  }
  return { domain: [bottom, top], ticks }
}

// ── Shared formatting utilities ──────────────────────────────────────────────

/** Format p-value: <.001 or leading-zero stripped 3-decimal. */
export function formatP(p: number): string {
  if (p < 0.001) return '<.001'
  const s = p.toFixed(3)
  return s.startsWith('0.') ? s.slice(1) : s
}

/**
 * Full APA inline p-value string WITH the comparison operator, for tooltips and
 * inline strips that read "p ...". Use this anywhere you'd otherwise write
 * `p = ${formatP(p)}` — that produced the malformed `p = <.001` (#429). Table
 * CELLS under a "p" column header keep bare `formatP` (the header supplies "p").
 */
export function formatPValue(p: number): string {
  return p < 0.001 ? 'p < .001' : `p = ${formatP(p)}`
}

/** Return significance star string based on enabled levels. */
export function getSignificanceStars(
  p: number,
  levels: { show_05: boolean; show_01: boolean; show_001: boolean },
): string {
  if (levels.show_001 && p < 0.001) return '***'
  if (levels.show_01 && p < 0.01) return '**'
  if (levels.show_05 && p < 0.05) return '*'
  return ''
}

/** Deterministic jitter offset from row ID. */
export function jitterOffset(rowId: number): number {
  const hash = ((rowId * 2654435761) & 0xFFFFFFFF) >>> 0
  return (hash / 0xFFFFFFFF) * 0.3 - 0.15
}

// ── Comparison data shapers ─────────────────────────────────────────────────

/**
 * Shape GroupComparisonResponse rows into DumbbellData for the DumbbellChart.
 */
export function shapeComparisonDumbbell(
  rows: { label: string; full_label: string; source_id: number; group_stats: { group: string; mean: number | null; n: number; ci_lower: number | null; ci_upper: number | null }[] }[],
  groups: string[],
): DumbbellData {
  return {
    groupValues: groups,
    rows: rows.map(row => ({
      label: row.label,
      fullLabel: row.full_label,
      metricId: row.source_id,
      // #689: an empty group now has `mean: null` rather than a fabricated 0.0.
      // The `n > 0` filter already excluded these dots; the null check is the
      // honest predicate for the same set and is what narrows the type.
      dots: row.group_stats.flatMap(gs =>
        groups.includes(gs.group) && gs.n > 0 && gs.mean != null
          ? [{
              groupValue: gs.group,
              value: gs.mean,
              n: gs.n,
              ciLower: gs.ci_lower ?? gs.mean,
              ciUpper: gs.ci_upper ?? gs.mean,
            }]
          : [],
      ),
    })),
  }
}

/**
 * Shape GroupComparisonResponse rows into GroupedScalarSection[] for GroupedScalarBarChart.
 */
export function shapeComparisonGroupedBars(
  rows: { label: string; full_label: string; source_id: number; group_stats: { group: string; mean: number | null; n: number; ci_lower: number | null; ci_upper: number | null }[] }[],
  groups: string[],
): GroupedScalarSection[] {
  return rows.map(row => ({
    metricId: row.source_id,
    metricName: row.label,
    metricFullLabel: row.full_label,
    groups: row.group_stats.flatMap(gs =>
      groups.includes(gs.group) && gs.n > 0 && gs.mean != null
        ? [{
            groupValue: gs.group,
            value: gs.mean,
            n: gs.n,
            ciLower: gs.ci_lower ?? gs.mean,
            ciUpper: gs.ci_upper ?? gs.mean,
          }]
        : [],
    ),
  }))
}

// ── Histogram binning (#522) ────────────────────────────────────────────────

/** How a histogram's bin width was chosen — the stated basis, shown on the chart. */
export type BinRule = 'freedman_diaconis' | 'sturges' | 'manual' | 'single'

export interface HistogramBin {
  /** Half-open [lo, hi), except the LAST bin which includes its upper edge. */
  lo: number
  hi: number
  label: string
  count: number
}

export interface HistogramResult {
  bins: HistogramBin[]
  binWidth: number
  rule: BinRule
  /** Labels that did not parse as numbers — never silently folded into a bin. */
  skippedLabels: string[]
  /** #1406 — the payload was grouped and the bins pool every group (stated under the chart). */
  pooledGroups?: boolean
}

/** Parse a frequency `counts` map into (value, count) pairs, numeric labels only. */
function numericPairs(counts: Record<string, number>): {
  pairs: { value: number; count: number }[]
  skipped: string[]
} {
  const pairs: { value: number; count: number }[] = []
  const skipped: string[] = []
  for (const [label, n] of Object.entries(counts)) {
    const v = Number(label)
    // `Number('')` is 0 and `Number(' ')` is 0 — both are labels, not values.
    if (label.trim() === '' || !Number.isFinite(v)) skipped.push(label)
    else pairs.push({ value: v, count: n })
  }
  pairs.sort((a, b) => a.value - b.value)
  return { pairs, skipped }
}

/**
 * The q-th quantile of a COUNT-weighted distribution, by linear interpolation
 * between order statistics (R's type 7 — the default in R, numpy and pandas).
 *
 * Stated rather than assumed because the quartiles feed the Freedman–Diaconis
 * width, so a different convention gives different bins; #522's box-plot half
 * must name its own method for the same reason, and should reuse this one.
 */
function weightedQuantile(pairs: { value: number; count: number }[], q: number): number {
  const n = pairs.reduce((s, p) => s + p.count, 0)
  if (n === 0) return NaN
  if (n === 1) return pairs[0].value
  const h = (n - 1) * q            // 0-based position among the n order statistics
  const lo = Math.floor(h)
  const hi = Math.ceil(h)
  let seen = 0
  let vLo = pairs[0].value
  let vHi = pairs[pairs.length - 1].value
  let gotLo = false
  for (const p of pairs) {
    const first = seen
    const last = seen + p.count - 1
    if (!gotLo && lo >= first && lo <= last) { vLo = p.value; gotLo = true }
    if (hi >= first && hi <= last) { vHi = p.value; break }
    seen += p.count
  }
  return vLo + (h - lo) * (vHi - vLo)
}

/**
 * Bin a frequency distribution's per-value counts into histogram bars.
 *
 * ⚠️ **Display-side, and EXACT** — summing exact per-value counts into ranges is
 * not an approximation, which is why #522 chose this over a new backend metric:
 * it emits no new statistic, so it carries no R round-trip obligation and keeps
 * the compute core (the entry's own named silent-failure zone) untouched.
 *
 * ⚠️ **No confidence interval is emitted, and that is the decision, not an
 * omission.** Queue #42 put a per-category Wilson interval on this very payload;
 * once the categories are binned those intervals no longer describe the bars
 * drawn, and recomputing them here would put a statistic in the CLIENT, which
 * the stated-basis family forbids. `BarDatum.ciLower/ciUpper` are simply absent,
 * so `VerticalBarChart` — which draws an error bar only when both are non-null —
 * suppresses them structurally rather than by a flag anyone can flip.
 *
 * ⚠️ **Non-numeric labels are REPORTED, never folded into a bin.** A declared
 * value label on a numeric column ("Refused") has no position on a number line;
 * silently dropping it would understate the distribution and silently binning it
 * would invent one.
 */
export function binFrequencyCounts(
  counts: Record<string, number>,
  options?: { binWidth?: number | null },
): HistogramResult {
  const { pairs, skipped } = numericPairs(counts)
  const n = pairs.reduce((s, p) => s + p.count, 0)
  if (pairs.length === 0 || n === 0) {
    return { bins: [], binWidth: 0, rule: 'manual', skippedLabels: skipped }
  }

  const min = pairs[0].value
  const max = pairs[pairs.length - 1].value
  const span = max - min

  // Every observation identical: one bin is the honest picture, and both width
  // rules divide by a zero span here.
  if (span === 0) {
    return {
      bins: [{ lo: min, hi: min, label: formatBinLabel(min, min, true), count: n }],
      binWidth: 0,
      rule: 'single',
      skippedLabels: skipped,
    }
  }

  let width = options?.binWidth ?? 0
  let rule: BinRule = 'manual'
  if (!(width > 0)) {
    // Freedman–Diaconis: 2 · IQR · n^(-1/3). Preferred over Sturges, which
    // assumes normality and under-bins anything skewed or heavy-tailed.
    const iqr = weightedQuantile(pairs, 0.75) - weightedQuantile(pairs, 0.25)
    if (iqr > 0) {
      width = 2 * iqr * Math.pow(n, -1 / 3)
      rule = 'freedman_diaconis'
    } else {
      // A degenerate IQR (most mass on one value) gives FD a zero width, so it
      // cannot be used — fall back rather than divide the span by nothing.
      const k = Math.max(1, Math.ceil(Math.log2(n) + 1))
      width = span / k
      rule = 'sturges'
    }
    width = niceBinWidth(width)
  }
  if (!(width > 0) || !Number.isFinite(width)) {
    width = span
    rule = 'single'
  }

  const lo0 = Math.floor(min / width) * width
  const binCount = Math.max(1, Math.min(MAX_HISTOGRAM_BINS, Math.ceil((max - lo0) / width) || 1))
  const bins: HistogramBin[] = []
  for (let i = 0; i < binCount; i++) {
    const lo = lo0 + i * width
    const hi = lo + width
    bins.push({ lo, hi, label: formatBinLabel(lo, hi, i === binCount - 1), count: 0 })
  }
  for (const p of pairs) {
    let idx = Math.floor((p.value - lo0) / width)
    if (idx >= binCount) idx = binCount - 1   // the last bin owns its upper edge
    if (idx < 0) idx = 0
    bins[idx].count += p.count
  }
  return { bins, binWidth: width, rule, skippedLabels: skipped }
}

/** Cap so a pathological width cannot generate an unbounded number of bars. */
export const MAX_HISTOGRAM_BINS = 200

/** Round a raw width to a 1/2/5 × 10^k step so the axis reads in human numbers. */
function niceBinWidth(raw: number): number {
  if (!(raw > 0) || !Number.isFinite(raw)) return raw
  const mag = Math.pow(10, Math.floor(Math.log10(raw)))
  const scaled = raw / mag
  const step = scaled <= 1 ? 1 : scaled <= 2 ? 2 : scaled <= 5 ? 5 : 10
  return step * mag
}

function trimNum(v: number): string {
  const r = Math.round(v * 1000) / 1000
  return String(r)
}

/** `40–50` for a half-open bin; the last bin says `90–100` and includes 100. */
function formatBinLabel(lo: number, hi: number, isLast: boolean): string {
  if (lo === hi) return trimNum(lo)
  return `${trimNum(lo)}–${trimNum(hi)}${isLast ? '' : ''}`
}

/**
 * Shape a frequency-distribution metric as histogram bars.
 *
 * Mirrors `shapeFrequencyBars`'s output so `VerticalBarChart` needs no new
 * branch — minus the interval fields, deliberately (see `binFrequencyCounts`).
 */
export function shapeHistogramBars(
  metric: MetricDefinitionResponse,
  options?: { binWidth?: number | null },
): { bars: BarDatum[]; histogram: HistogramResult } {
  const empty: HistogramResult = { bins: [], binWidth: 0, rule: 'manual', skippedLabels: [] }
  if (metric.results.length === 0) return { bars: [], histogram: empty }
  // #1406 — a histogram is ONE distribution. A grouped payload's results
  // partition the records (the `null` bucket holds those with no group), so
  // their counts SUM to the variable's own distribution; reading `results[0]`
  // drew the missing-group bucket alone (DRIVEN: one bar, `99`, 100%).
  const grouped = isGroupedMetrics([metric])
  const counts: Record<string, number> = {}
  let validN = 0
  for (const r of grouped ? metric.results : [metric.results[0]]) {
    const rc: Record<string, number> = (r.result_data as JsonRecord).counts || {}
    for (const [label, c] of Object.entries(rc)) counts[label] = (counts[label] ?? 0) + c
    validN += r.valid_n
  }
  const histogram: HistogramResult = {
    ...binFrequencyCounts(counts, options),
    ...(grouped ? { pooledGroups: true } : {}),
  }
  const total = histogram.bins.reduce((s, b) => s + b.count, 0)
  const bars: BarDatum[] = histogram.bins.map(b => ({
    label: b.label,
    value: total > 0 ? (b.count / total) * 100 : 0,
    count: b.count,
    percentage: total > 0 ? (b.count / total) * 100 : 0,
    n: validN,
  }))
  return { bars, histogram }
}

/** The sentence under the chart: what the bins are, and what was left out. */
export function describeHistogramBasis(h: HistogramResult): string {
  const parts: string[] = []
  if (h.rule === 'single') parts.push('All values identical — one bin.')
  else if (h.rule === 'manual') parts.push(`Bin width ${trimNum(h.binWidth)} (set manually).`)
  else if (h.rule === 'freedman_diaconis') parts.push(`Bin width ${trimNum(h.binWidth)} (Freedman–Diaconis).`)
  else parts.push(`Bin width ${trimNum(h.binWidth)} (Sturges — the interquartile range is zero).`)
  if (h.pooledGroups) parts.push('All groups combined — a histogram shows one distribution.')
  if (h.skippedLabels.length > 0) {
    parts.push(
      `${h.skippedLabels.length} non-numeric ${h.skippedLabels.length === 1 ? 'value' : 'values'} `
      + `(${h.skippedLabels.join(', ')}) cannot be placed on a number line and are excluded.`,
    )
  }
  return parts.join(' ')
}
