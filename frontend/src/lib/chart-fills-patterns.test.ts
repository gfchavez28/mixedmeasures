/**
 * The *Patterns* option (decided 2026-12-08, *"yes add a pattern option"*) — `lib/chart-fills.ts`.
 *
 * Held here, each where it alone decides:
 *  - Off is part 1 exactly: patterns only once the palette comes round again;
 *  - *With color*: a pattern of its own for every group from the first, solid first, seven
 *    patterns against eight colours — colour × pattern unique to 56, the 57th repeats the 1st;
 *  - *Black and white*: the approved ten fills of ink on paper in order, every one outlined,
 *    the 11th repeating the 1st; on the dark chart ink and paper swap;
 *  - a line takes a dash of its own from the first group under either setting;
 *  - an inside label reads on its bar's ground, with a halo on a patterned bar (Off: white);
 *  - a stored value that is not a mode reads as Off, everywhere it is read;
 *  - the option is offered only where a legend keys groups or stacked answers by colour.
 */
import { describe, it, expect } from 'vitest'
import {
  CHART_COLORS, COLOR_PALETTES, GROUP_COMPARISON_COLORS, getVisibleOptions, mergeFormatting, resolveColorPalette,
  resolveGroupTextColors, type ChartOptionState,
} from './chart-data'
import {
  BW_DARK, BW_FILLS, BW_LIGHT, COLOR_MODE_PATTERNS, LINE_MARKERS, PATTERN_LINE_DASHES, PATTERN_MODE_LABELS,
  comparisonFormatting, groupNameColors, insideLabelPaint, inkOr, labelBackingRect, lineStyle, outlineProps,
  resolveGroupFills, resolveSegmentFills, seriesFill, singleFill, swatchSize, toPatternMode,
} from './chart-fills'

const groups = (n: number) => Array.from({ length: n }, (_, i) => `G${i + 1}`)
const key = (f: { color: string; pattern: string | null; mark?: string }) => `${f.color}|${f.pattern ?? 'solid'}|${f.mark ?? ''}`

describe('Off — part 1, unchanged', () => {
  it('draws eight plain colours and patterns the ninth group', () => {
    const fills = Object.values(resolveGroupFills(groups(9), 'default', 'off'))
    expect(fills.slice(0, 8).map(f => f.pattern)).toEqual(Array(8).fill(null))
    expect(fills[8]).toEqual({ color: GROUP_COMPARISON_COLORS[0], pattern: 'diagonal' })
    // No outline, no mark colour: the objects part 1's tests compare are the same.
    expect(fills.every(f => f.outline === undefined && f.mark === undefined)).toBe(true)
  })

  it('is what the mode defaults to', () => {
    expect(resolveGroupFills(groups(9), 'default')).toEqual(resolveGroupFills(groups(9), 'default', 'off'))
  })
})

describe('With color', () => {
  it('gives every group a pattern of its own from the first — solid first, then diagonal, dots, …', () => {
    const fills = Object.values(resolveGroupFills(groups(7), 'default', 'color'))
    expect(fills.map(f => f.pattern)).toEqual([...COLOR_MODE_PATTERNS])
    expect(COLOR_MODE_PATTERNS).toEqual([null, 'diagonal', 'dots', 'horizontal', 'crosshatch', 'vertical', 'backDiagonal'])
    // The colours are the palette's, in order: the pattern is added, nothing is taken away.
    expect(fills.map(f => f.color)).toEqual(GROUP_COMPARISON_COLORS.slice(0, 7))
  })

  it('the second group is patterned — where Off would draw it plain', () => {
    expect(seriesFill(1, GROUP_COMPARISON_COLORS, 'color').pattern).toBe('diagonal')
    expect(seriesFill(1, GROUP_COMPARISON_COLORS, 'off').pattern).toBeNull()
  })

  it('draws no two groups alike until 56 (seven patterns against eight colours), and the 57th repeats the 1st', () => {
    const fills = Object.values(resolveGroupFills(groups(57), 'default', 'color'))
    expect(new Set(fills.slice(0, 56).map(key)).size).toBe(56)
    expect(key(fills[56])).toBe(key(fills[0]))
  })

  it('keeps a chosen palette’s colours (five Warm colours: the sixth group is Warm’s first, with the sixth pattern)', () => {
    const warm = resolveColorPalette('warm')
    const sixth = resolveGroupFills(groups(6), 'warm', 'color').G6
    expect(sixth).toEqual({ color: warm[0], pattern: COLOR_MODE_PATTERNS[5] })
  })
})

describe('Black and white', () => {
  it('draws the approved ten fills in order: ink, paper, diagonal, dots, grey, horizontal, cross, vertical, back diagonal, grid', () => {
    expect(BW_FILLS).toEqual(['ink', 'paper', 'diagonal', 'dots', 'grey', 'horizontal', 'crosshatch', 'vertical', 'backDiagonal', 'grid'])
    const f = Object.values(resolveGroupFills(groups(10), 'default', 'bw'))
    const { ink, paper, grey } = BW_LIGHT
    expect(f[0]).toEqual({ color: ink, pattern: null, outline: ink })
    expect(f[1]).toEqual({ color: paper, pattern: null, outline: ink })
    expect(f[2]).toEqual({ color: paper, pattern: 'diagonal', mark: ink, markOpacity: 1, outline: ink })
    expect(f[4]).toEqual({ color: grey, pattern: null, outline: ink })
    expect(f.slice(2).filter(x => x.pattern).map(x => x.pattern)).toEqual(['diagonal', 'dots', 'horizontal', 'crosshatch', 'vertical', 'backDiagonal', 'grid'])
  })

  it('uses no colour of the palette at all, and outlines every bar', () => {
    const f = Object.values(resolveGroupFills(groups(10), 'warm', 'bw'))
    const allowed = new Set([BW_LIGHT.ink, BW_LIGHT.paper, BW_LIGHT.grey])
    expect(f.every(x => allowed.has(x.color) && (x.mark === undefined || x.mark === BW_LIGHT.ink))).toBe(true)
    expect(f.every(x => x.outline === BW_LIGHT.ink)).toBe(true)
    expect(outlineProps(f[0])).toEqual({ stroke: BW_LIGHT.ink, strokeWidth: 0.75 })
  })

  it('tells ten groups apart, and the eleventh repeats the first (the stated limit)', () => {
    const f = Object.values(resolveGroupFills(groups(11), 'default', 'bw'))
    expect(new Set(f.slice(0, 10).map(key)).size).toBe(10)
    expect(key(f[10])).toBe(key(f[0]))
  })

  it('swaps ink and paper on the dark chart — dark ink would vanish into its ground', () => {
    const f = Object.values(resolveGroupFills(groups(3), 'default', 'bw', true))
    expect(f[0].color).toBe(BW_DARK.ink)
    expect(f[1].color).toBe(BW_DARK.paper)
    expect(f[2].mark).toBe(BW_DARK.ink)
    expect(BW_DARK.ink).not.toBe(BW_LIGHT.ink)
  })

  it('draws a one-colour mark, a line and a dot in ink; the other settings keep the colour', () => {
    expect(singleFill('#7c3aed', 'bw')).toEqual({ color: BW_LIGHT.ink, pattern: null, outline: BW_LIGHT.ink })
    expect(singleFill('#7c3aed', 'color')).toEqual({ color: '#7c3aed', pattern: null })
    expect(inkOr('#7c3aed', 'bw')).toBe(BW_LIGHT.ink)
    expect(inkOr('#7c3aed', 'bw', true)).toBe(BW_DARK.ink)
    expect(inkOr('#7c3aed', 'color')).toBe('#7c3aed')
  })

  it('names every group in the text colour — no name is coloured when nothing else is', () => {
    expect(groupNameColors(['A', 'B'], 'default', 'bw', false, CHART_COLORS.text)).toEqual({ A: CHART_COLORS.text, B: CHART_COLORS.text })
    expect(groupNameColors(['A', 'B'], 'default', 'color', false, CHART_COLORS.text)).toEqual(resolveGroupTextColors(['A', 'B'], 'default', false))
  })
})

describe('lines', () => {
  it('under either setting every line takes a dash of its own from the first: solid, dashed, dotted', () => {
    for (const mode of ['color', 'bw'] as const) {
      expect([0, 1, 2, 3].map(i => lineStyle(i, 8, mode).dash)).toEqual([...PATTERN_LINE_DASHES, PATTERN_LINE_DASHES[0]])
    }
    expect(PATTERN_LINE_DASHES).toEqual([undefined, '6 3', '2 3'])
    // Off keeps part 1's: solid until the colour comes round again.
    expect(lineStyle(1, 8, 'off').dash).toBeUndefined()
    expect(lineStyle(8, 8, 'off').dash).toBe('6 3')
  })

  it('ink lines differ by marker AND dash — no two alike until 15', () => {
    const styles = Array.from({ length: 16 }, (_, i) => lineStyle(i, 8, 'bw'))
    const k = (s: { marker: string; dash?: string }) => `${s.marker}|${s.dash ?? 'solid'}`
    expect(new Set(styles.slice(0, 15).map(k)).size).toBe(15)
    expect(k(styles[15])).toBe(k(styles[0]))
    expect(LINE_MARKERS).toHaveLength(5)
  })
})

describe('a value label inside a bar', () => {
  // #1942 (2026-12-11b): with Patterns off the label was always white — 1.16:1 on this cream.
  it('Off: black or white by the bar, as the other two settings — black on a pale bar, white on a dark one', () => {
    expect(insideLabelPaint({ color: '#fef08a', pattern: null })).toEqual({ color: '#000000', backing: null })
    expect(insideLabelPaint({ color: '#1e3a5f', pattern: null })).toEqual({ color: '#ffffff', backing: null })
    // Past the palette's length Off repeats a colour with a pattern: the label takes its backing too.
    const ninth = Object.values(resolveGroupFills(groups(9), 'default', 'off'))[8]
    expect(ninth.pattern).not.toBeNull()
    expect(insideLabelPaint(ninth).backing).toBe(ninth.color)
  })

  it('reads at 4.5:1 or better on every fill of every palette, Off or with colour', () => {
    const lin = (c: number) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)
    const lum = (h: string) => { const [r, g, b] = [1, 3, 5].map(i => lin(parseInt(h.slice(i, i + 2), 16) / 255)); return 0.2126 * r + 0.7152 * g + 0.0722 * b }
    const ratio = (a: string, b: string) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05) }
    const fills = [...Object.values(COLOR_PALETTES).flat(), ...GROUP_COMPARISON_COLORS]
    expect(fills.length).toBeGreaterThan(40) // population: every palette's colours
    for (const c of fills) expect(ratio(insideLabelPaint({ color: c, pattern: null }).color, c), c).toBeGreaterThanOrEqual(4.5)
  })

  it('black and white: white on ink, ink on paper and grey, and a backing of the paper over a pattern', () => {
    const f = Object.values(resolveGroupFills(groups(5), 'default', 'bw'))
    expect(insideLabelPaint(f[0])).toEqual({ color: '#ffffff', backing: null })
    expect(insideLabelPaint(f[1])).toEqual({ color: '#000000', backing: null })
    expect(insideLabelPaint(f[4])).toEqual({ color: '#000000', backing: null })
    expect(insideLabelPaint(f[2])).toEqual({ color: '#000000', backing: BW_LIGHT.paper })
  })

  it('with color: the colour that reads on the bar, and a backing of the bar’s colour over its pattern', () => {
    // The second group: orange (#ea580c, relative luminance 0.25) reads in black.
    const f = resolveGroupFills(groups(2), 'default', 'color').G2
    expect(insideLabelPaint(f)).toEqual({ color: '#000000', backing: GROUP_COMPARISON_COLORS[1] })
    // The first is solid: no backing.
    expect(insideLabelPaint(resolveGroupFills(groups(1), 'default', 'color').G1).backing).toBeNull()
  })

  // #1983 — the backing covers the label's whole box, so no mark runs through the figures.
  it('the backing rectangle covers the label’s box, padded on every side', () => {
    const r = labelBackingRect({ left: 100, top: 40, right: 130, bottom: 52 })
    expect(r.x).toBeLessThan(100)
    expect(r.y).toBeLessThan(40)
    expect(r.x + r.width).toBeGreaterThan(130)
    expect(r.y + r.height).toBeGreaterThan(52)
  })

  // #1983, 12-13c — a label box touching its bar's edges (a thin horizontal bar, a narrow vertical
  // one): unclipped, the padding stood 1 px above and below the bar and 3 px into the gap beside it.
  it('…and never reaches past its bar: clipped to the bar, square where it meets the bar’s edge', () => {
    const bar = { left: 98, top: 40, right: 160, bottom: 52 } // the box's top and bottom ARE the bar's
    const r = labelBackingRect({ left: 100, top: 40, right: 130, bottom: 52 }, bar)
    expect(r.x).toBe(98) // clipped on the left (100 − 3 < 98)
    expect(r.y).toBe(40)
    expect(r.y + r.height).toBe(52)
    expect(r.x + r.width).toBe(133) // the right has room: padded as before
    expect(r.rx).toBe(0)
    // A bar with room on every side keeps the padded, rounded backing.
    const roomy = labelBackingRect({ left: 100, top: 40, right: 130, bottom: 52 }, { left: 0, top: 0, right: 500, bottom: 100 })
    expect(roomy).toEqual(labelBackingRect({ left: 100, top: 40, right: 130, bottom: 52 }))
    expect(roomy.rx).toBe(2)
  })
})

describe('a stacked bar’s segments', () => {
  const answers = ['1', '2', '3', '4', '5', '6']
  const likert = resolveColorPalette('likert5')
  const colors = Object.fromEntries(answers.map((a, i) => [a, likert[i % 5]]))

  it('Off: an answer past the palette is patterned, as a group is (Likert’s five colours → the sixth answer)', () => {
    const f = resolveSegmentFills(answers, colors, 'likert5', 'off')
    expect(answers.slice(0, 5).map(a => f[a].pattern)).toEqual(Array(5).fill(null))
    expect(f['6']).toEqual({ color: likert[0], pattern: 'diagonal' })
  })

  it('keeps an answer’s custom colour, and patterns it by its position', () => {
    const f = resolveSegmentFills(answers, { ...colors, '2': '#123456' }, 'likert5', 'color')
    expect(f['2']).toEqual({ color: '#123456', pattern: 'diagonal' })
  })

  it('black and white takes no colour, custom or not', () => {
    const f = resolveSegmentFills(answers, { ...colors, '1': '#123456' }, 'likert5', 'bw')
    expect(f['1'].color).toBe(BW_LIGHT.ink)
  })
})

describe('a stored value', () => {
  it('reads anything but a known mode as Off — an older chart, a hand-edited file', () => {
    expect([undefined, null, '', 'BW', 'stripes', 1, {}].map(toPatternMode)).toEqual(Array(7).fill('off'))
    expect(['off', 'color', 'bw'].map(toPatternMode)).toEqual(['off', 'color', 'bw'])
  })

  it('a saved chart’s formatting: absent or unknown draws as Off', () => {
    expect(mergeFormatting({}).patterns).toBe('off')
    expect(mergeFormatting({ patterns: 'stripes' as never }).patterns).toBe('off')
    expect(mergeFormatting({ patterns: 'bw' }).patterns).toBe('bw')
  })

  it('a comparison’s two saved keys: absent palette → default, absent patterns → Off', () => {
    expect(comparisonFormatting(undefined, undefined)).toEqual({ colorPalette: 'default', patterns: 'off' })
    expect(comparisonFormatting('warm', 'bw')).toEqual({ colorPalette: 'warm', patterns: 'bw' })
  })

  it('the control’s words, in order', () => {
    expect(Object.values(PATTERN_MODE_LABELS)).toEqual(['Off', 'With color', 'Black and white'])
  })

  it('patterns draw their legend swatches at 14 px; Off keeps the size it had', () => {
    expect(swatchSize('off', 10)).toBe(10)
    expect(swatchSize('bw', 10)).toBe(14)
    expect(swatchSize('color', 12)).toBe(14)
  })
})

describe('where the option is offered — a legend keying groups or stacked answers by colour', () => {
  const state = (grouped: boolean): ChartOptionState => ({ variableCount: 2, grouped, axisTransform: 'linear', hasTitle: true })
  const offered = (type: Parameters<typeof getVisibleOptions>[0], grouped: boolean, metric = 'mean') =>
    getVisibleOptions(type, metric, state(grouped)).patterns

  it('offers it on every grouped chart that draws a palette, and on a stacked bar', () => {
    expect(offered('vertical_bar', true)).toBe(true)
    expect(offered('horizontal_bar', true, 'frequency_distribution')).toBe(true)
    expect(offered('line', true)).toBe(true)
    expect(offered('dumbbell', true)).toBe(true)
    expect(offered('stacked_bar', false, 'frequency_distribution')).toBe(true)
  })

  it('not on a chart of one colour, or one whose bars are each named on the axis', () => {
    expect(offered('vertical_bar', false)).toBe(false)
    expect(offered('horizontal_bar', false, 'frequency_distribution')).toBe(false)
    expect(offered('line', false)).toBe(false)
    expect(offered('histogram', false, 'frequency_distribution')).toBe(false)
  })

  it('not where no palette is drawn — even grouped', () => {
    expect(offered('heatmap', true, 'frequency_distribution')).toBe(false)
    expect(offered('table', true)).toBe(false)
    expect(offered('cross_tab', true, 'frequency_distribution')).toBe(false)
  })
})
