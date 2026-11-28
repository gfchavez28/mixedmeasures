/**
 * #1734 (audit F-4) — a category axis names EVERY category.
 *
 * recharts' default `interval` (`preserveEnd`) drops any tick label it judges
 * would collide with its neighbour. On a horizontal-bar chart that is a category
 * name: driven 2026-11-21, a nine-school frequency chart named five — every other
 * one — and the misspelled school with two answers was one of the unnamed. Every
 * such chart here sizes its rows to its labels and grows with its category count,
 * so `interval={0}` (draw them all) cannot overlap them.
 *
 * jsdom lays nothing out, so recharts' collision decision cannot be rendered in a
 * test; the property is held where it is decided — the axis's own props — by
 * asking the TypeScript parser for every `<XAxis>` / `<YAxis>` whose `type` is
 * `"category"`. The live drive is the behavioural proof (ISSUES #1734).
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import * as ts from 'typescript'
import { sourceFiles, srcRel, SOURCE_SCAN_TIMEOUT_MS } from '@/test-support/source-tree'

interface Axis { file: string; line: number; hasInterval: boolean }

const AXES = new Set(['XAxis', 'YAxis'])

/** Every category axis in one source, as the compiler reads it (comments are not code). */
function categoryAxes(file: string, text: string): Axis[] {
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
  const out: Axis[] = []
  const visit = (node: ts.Node) => {
    if ((ts.isJsxSelfClosingElement(node) || ts.isJsxOpeningElement(node))
        && AXES.has(node.tagName.getText(sf))) {
      const attrs = node.attributes.properties.filter(ts.isJsxAttribute)
      const named = (n: string) => attrs.find(a => a.name.getText(sf) === n)
      const type = named('type')?.initializer
      if (type && ts.isStringLiteral(type) && type.text === 'category') {
        out.push({
          file,
          line: sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1,
          hasInterval: named('interval') !== undefined,
        })
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(sf)
  return out
}

describe('#1734 — every category axis draws every label', () => {
  it('no category axis is left to recharts\' default label thinning', () => {
    const axes = sourceFiles({ ext: 'tsx', floor: 200, sentinels: ['components/charts/FrequencyBarChart.tsx'] })
      .flatMap(f => categoryAxes(srcRel(f), readFileSync(f, 'utf8')))
    // Population: ten on 2026-11-21 across eight files. Set below today's count —
    // it catches a scan gone blind, not growth.
    expect(axes.length).toBeGreaterThanOrEqual(8)
    expect(axes.map(a => a.file)).toContain('components/charts/FrequencyBarChart.tsx')
    expect(axes.filter(a => !a.hasInterval).map(a => `${a.file}:${a.line}`)).toEqual([])
  }, SOURCE_SCAN_TIMEOUT_MS)

  it('the reader sees an axis without `interval` and one with it (falsifier)', () => {
    const planted = `
      const a = <YAxis type="category" dataKey="label" tick={(p: { x: number }) => <text>{p.x > 1 ? 'a' : 'b'}</text>} />
      const b = <YAxis type="category" interval={0} dataKey="label" />
      // <YAxis type="category" /> in a comment is not an axis
      const c = <YAxis type="number" />
      const d = <XAxis type="category"></XAxis>`
    expect(categoryAxes('planted.tsx', planted).map(a => [a.line, a.hasInterval])).toEqual([
      [2, false], [3, true], [6, false],
    ])
  })
})
