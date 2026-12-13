/**
 * #1924 — a horizontal chart's name column takes at most a share of the chart's own width; a long
 * name wraps instead. At a 640-px window *"Student Assessments: Math_Anxiety"* (33 characters) took
 * about 230 of a 368-px stacked bar. Every horizontal chart that sizes its column from its names asks
 * `nameColumnWidth`; the picture is checked live.
 */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { DEFAULT_FORMATTING, NAME_COLUMN_MAX_SHARE, nameColumnWidth, wrapLabel } from './chart-data'
import { sourceFiles, srcRel } from '@/test-support/source-tree'
import { stripComments } from './strip-comments'

const STACKED = { min: 120, max: 350 }

describe('nameColumnWidth (#1924)', () => {
  it('on the 368-px chart the column is the share, and the WHOLE name shows, on as many lines as it needs', () => {
    const w = nameColumnWidth(33, 368, STACKED)

    expect(w).toBe(Math.round(368 * NAME_COLUMN_MAX_SHARE))
    expect(368 - w).toBeGreaterThan(200) // the plot keeps most of the chart (HEAD: 231 of 368 for the names)
    // The charts' own wrap width at the default label size (12 px). Cut at two lines, the first
    // build of this read "Student / Assessments:..." — the variable's name gone (seen live at 640).
    const charsPerLine = Math.floor((w - 8) / (DEFAULT_FORMATTING.labelFontSize * 0.6))
    const lines = wrapLabel('Student Assessments: Math_Anxiety', charsPerLine)
    expect(lines.join(' ')).toBe('Student Assessments: Math_Anxiety')
    expect(lines.some(l => l.endsWith('...'))).toBe(false)
  })

  it('a name too long even for three lines is still cut, with its ellipsis', () => {
    const lines = wrapLabel('A very long dataset name: and a variable name that goes on and on and on', 12)
    expect(lines).toHaveLength(3)
    expect(lines[2].endsWith('...')).toBe(true)
  })

  it('a wide chart keeps the name\'s own width', () => {
    expect(nameColumnWidth(33, 1427, STACKED)).toBe(33 * 7)
    expect(nameColumnWidth(80, 1427, STACKED)).toBe(350)
  })

  it('a short name keeps the floor where the share allows it', () => {
    expect(nameColumnWidth(5, 928, STACKED)).toBe(120)
  })

  it('an unknown width (before the first measure; jsdom) keeps the name\'s width — the old rule', () => {
    expect(nameColumnWidth(33, 0, STACKED)).toBe(231)
    expect(nameColumnWidth(33, undefined, STACKED)).toBe(231)
  })
})

describe('every chart that measures its width sizes its name column through nameColumnWidth (#1924)', () => {
  // jsdom measures no width, so a chart that kept the old rule would pass every render test: the
  // population is read from the source. A chart that knows its width (`computeYAxisWidth(containerWidth…`)
  // and sizes a name column from its names must ask the shared rule, never `longest * 7` itself.
  const charts = sourceFiles({ ext: 'tsx', floor: 20, root: 'components/charts' })
    .map(abs => ({ rel: srcRel(abs), code: stripComments(readFileSync(abs, 'utf8'), abs) }))
    .filter(f => f.code.includes('computeYAxisWidth('))

  it('finds the charts it polices, and none keeps the old rule', () => {
    expect(charts.map(f => f.rel).sort()).toEqual([
      'components/charts/FrequencyBarChart.tsx', 'components/charts/GroupedScalarBarChart.tsx',
      'components/charts/HorizontalBarChart.tsx', 'components/charts/StackedHorizontalBarChart.tsx',
    ])
    for (const f of charts) {
      expect(f.code, f.rel).not.toMatch(/\.length \* 7|longest \* 7/)
      expect((f.code.match(/nameColumnWidth\(/g) ?? []).length, f.rel).toBe((f.code.match(/computeYAxisWidth\(/g) ?? []).length)
    }
  })
})
