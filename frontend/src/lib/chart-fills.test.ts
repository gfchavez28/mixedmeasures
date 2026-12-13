/**
 * D3 (decided 2026-12-08): what each group is drawn with — `lib/chart-fills.ts`.
 *
 * The rules held here, each where it alone decides:
 *  - the first eight groups take the eight colours, plain;
 *  - a group past the palette takes a colour again WITH a pattern, a different pattern on each
 *    pass round the palette, so no two groups are drawn alike until palette × (1 + patterns);
 *  - a chosen palette patterns past ITS length (five colours → the sixth group);
 *  - a line takes a marker from a cycle of five and a dash per pass round the palette, so the
 *    fifth line is not the first one again (#1912 (a): colour, dash and marker all cycled `% 4`).
 */
import { describe, it, expect } from 'vitest'
import {
  GROUP_COMPARISON_COLORS, GROUP_TEXT_COLORS, GROUP_TEXT_COLORS_DARK, resolveColorPalette, resolveGroupTextColors,
} from './chart-data'
import {
  LINE_DASHES, LINE_MARKERS, REPEAT_PATTERNS, groupDotColors, groupNameColors, groupPalette, lineStyle, resolveGroupFills,
  safeId, seriesFill,
} from './chart-fills'

const groups = (n: number) => Array.from({ length: n }, (_, i) => `G${i + 1}`)
const key = (f: { color: string; pattern: string | null }) => `${f.color}|${f.pattern ?? 'solid'}`

describe('resolveGroupFills — the default palette', () => {
  it('draws the first eight groups in the eight colours, with no pattern', () => {
    const fills = resolveGroupFills(groups(8), 'default')
    expect(Object.values(fills).map(f => f.color)).toEqual(GROUP_COMPARISON_COLORS)
    expect(Object.values(fills).every(f => f.pattern === null)).toBe(true)
  })

  it('draws the ninth group in the first colour WITH diagonal lines — the example’s Washington', () => {
    const fills = resolveGroupFills(groups(9), 'default')
    expect(fills.G9).toEqual({ color: GROUP_COMPARISON_COLORS[0], pattern: 'diagonal' })
    expect(key(fills.G9)).not.toBe(key(fills.G1))
  })

  it('takes a new pattern on each pass round the palette: dots from the 17th', () => {
    const fills = resolveGroupFills(groups(17), 'default')
    expect(fills.G17).toEqual({ color: GROUP_COMPARISON_COLORS[0], pattern: REPEAT_PATTERNS[1] })
    expect(REPEAT_PATTERNS[1]).toBe('dots')
  })

  it('draws no two groups alike until palette × (1 + patterns), and the next one repeats', () => {
    const limit = GROUP_COMPARISON_COLORS.length * (1 + REPEAT_PATTERNS.length)
    expect(limit).toBe(64)
    const fills = Object.values(resolveGroupFills(groups(limit + 1), 'default'))
    expect(new Set(fills.slice(0, limit).map(key)).size).toBe(limit)
    // Past it the cycle starts over — the bound is stated, not infinite.
    expect(key(fills[limit])).toBe(key(fills[GROUP_COMPARISON_COLORS.length]))
  })

  it('keeps today’s four colours first, so a chart of up to four groups looks as it did', () => {
    expect(GROUP_COMPARISON_COLORS.slice(0, 4)).toEqual(['#7c3aed', '#ea580c', '#0891b2', '#be123c'])
  })
})

describe('resolveGroupFills — a chosen palette', () => {
  it('patterns past the chosen palette’s own length (five colours → the sixth group)', () => {
    const warm = resolveColorPalette('warm')
    expect(warm).toHaveLength(5)
    const fills = resolveGroupFills(groups(6), 'warm')
    expect(fills.G5).toEqual({ color: warm[4], pattern: null })
    expect(fills.G6).toEqual({ color: warm[0], pattern: 'diagonal' })
    expect(groupPalette('warm')).toEqual(warm)
    expect(groupPalette('default')).toBe(GROUP_COMPARISON_COLORS)
  })

  it('keys a fill by the group’s POSITION in the drawn order', () => {
    expect(seriesFill(0, ['#111111', '#222222'])).toEqual({ color: '#111111', pattern: null })
    expect(seriesFill(3, ['#111111', '#222222'])).toEqual({ color: '#222222', pattern: 'diagonal' })
  })
})

describe('lineStyle — #1912 (a)', () => {
  const P = GROUP_COMPARISON_COLORS.length

  it('gives the first eight lines solid strokes and a marker from a cycle of five', () => {
    const styles = Array.from({ length: 8 }, (_, i) => lineStyle(i, P))
    expect(styles.every(s => s.dash === undefined)).toBe(true)
    expect(styles.map(s => s.marker)).toEqual([...LINE_MARKERS, ...LINE_MARKERS.slice(0, 3)])
  })

  it('does not draw the fifth line like the first (today: same colour, dash and marker)', () => {
    const colours = (i: number) => GROUP_COMPARISON_COLORS[i % P]
    const look = (i: number) => `${colours(i)}|${lineStyle(i, P).marker}|${lineStyle(i, P).dash ?? 'solid'}`
    expect(look(4)).not.toBe(look(0))
  })

  it('dashes a line whose colour comes round again (the ninth), so it differs from the first', () => {
    expect(lineStyle(8, P).dash).toBe(LINE_DASHES[1])
    expect(lineStyle(0, P).dash).toBeUndefined()
  })

  it('keeps (colour, marker, dash) distinct for every group of the example and far past it', () => {
    const look = (i: number) => `${GROUP_COMPARISON_COLORS[i % P]}|${lineStyle(i, P).marker}|${lineStyle(i, P).dash ?? 'solid'}`
    const looks = Array.from({ length: 160 }, (_, i) => look(i))
    expect(new Set(looks).size).toBe(160)
  })
})

describe('resolveGroupTextColors — a name readable in each theme', () => {
  it('takes the light shades on a light chart and the dark shades on a dark one', () => {
    const names = groups(9)
    const light = resolveGroupTextColors(names, 'default')
    const dark = resolveGroupTextColors(names, 'default', true)
    expect(light.G1).toBe(GROUP_TEXT_COLORS[0])
    expect(dark.G1).toBe(GROUP_TEXT_COLORS_DARK[0])
    expect(dark.G9).toBe(GROUP_TEXT_COLORS_DARK[0])
    expect(GROUP_TEXT_COLORS).toHaveLength(GROUP_COMPARISON_COLORS.length)
    expect(GROUP_TEXT_COLORS_DARK).toHaveLength(GROUP_COMPARISON_COLORS.length)
  })
})

describe('#1918 — a group’s name and its dot under each palette', () => {
  const names = groups(6)
  const text = '#374151'
  it('Default: each name its own readable shade, in the chart’s theme; the dot the same shade', () => {
    for (const dark of [false, true]) {
      const shades = resolveGroupTextColors(names, 'default', dark)
      expect(groupNameColors(names, 'default', 'off', dark, text)).toEqual(shades)
      expect(groupDotColors(names, 'default', 'off', dark, text)).toEqual(shades)
    }
  })

  it.each(['warm', 'monochrome', 'blue', 'likert5'])('%s: every name in the text colour; the dot the palette’s own colour', palette => {
    for (const mode of ['off', 'color'] as const) for (const dark of [false, true]) {
      const named = groupNameColors(names, palette, mode, dark, text)
      expect(Object.values(named)).toEqual(names.map(() => text))
      const dots = groupDotColors(names, palette, mode, dark, text)
      const fills = resolveColorPalette(palette)
      expect(names.map(n => dots[n])).toEqual(names.map((_, i) => fills[i % fills.length]))
    }
  })

  it('black and white: name and dot both the text colour, under any palette', () => {
    for (const palette of ['default', 'warm']) {
      expect(Object.values(groupNameColors(names, palette, 'bw', false, text))).toEqual(names.map(() => text))
      expect(Object.values(groupDotColors(names, palette, 'bw', false, text))).toEqual(names.map(() => text))
    }
  })
})

describe('safeId', () => {
  it('keeps only what a url(#…) reference takes', () => {
    expect(safeId('«r1»')).toBe('r1')
    expect(safeId(':r1:')).toBe('r1')
    expect(safeId('#a1-b_2')).toBe('a1-b_2')
  })
})
