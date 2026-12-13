/**
 * THE list of components that draw a chart — one rule, read by both chart guards (the
 * chart-legibility build's Phase 4): `chart-gallery.population.test.ts` (G2: every chart has a
 * case in the real-browser check) and `chart-text-chokepoint.test.ts` (G4: every chart places its
 * value text through the shared module, or says why it has none). Two copies of the rule would let
 * a chart one guard sees slip past the other.
 *
 * A file DRAWS A CHART when, comments stripped, it imports a recharts chart container
 * (`BarChart`, `LineChart`, `ComposedChart` …) or draws both an `<svg>` and a `<text>` in its JSX
 * (the hand-drawn dumbbell, box plot, QQ and scatter charts). The rule over-reaches on purpose —
 * a file it catches that is not a chart is listed by each guard with the reason, which is cheaper
 * than a chart it misses.
 *
 * ⚠️ The comment stripper is a PARAMETER, passed by each test: `lib/strip-comments.ts` pulls in the
 * TypeScript compiler, and `strip-comments.test.ts` refuses any non-test module that imports it —
 * this one included, wherever it sits (found by the full suite, 2026-12-09).
 */
import { readFileSync } from 'node:fs'
import { sourceFiles, srcRel } from './source-tree'

const RECHARTS_CONTAINER = /import\s*(?:type\s*)?\{[^}]*\b(?:BarChart|LineChart|ComposedChart|ScatterChart|AreaChart|PieChart|RadarChart|RadialBarChart|FunnelChart|Treemap|Sankey)\b[^}]*\}\s*from\s*['"]recharts['"]/
const DRAWS_SVG = /<svg\b/
const DRAWS_TEXT = /<text\b/

/** Caught by the rule, not charts — each with why. Both guards leave these out. */
export const NOT_A_CHART: Record<string, string> = {
  'components/codebook/CodebookOverviewView.tsx': 'the codebook overview diagram — not a data chart, outside the chart-legibility build (scoping §3)',
  'components/codebook/CodebookTreeView.tsx': 'the codebook tree diagram — not a data chart, outside the chart-legibility build (scoping §3)',
}

export function drawsAChart(source: string): boolean {
  return RECHARTS_CONTAINER.test(source) || (DRAWS_SVG.test(source) && DRAWS_TEXT.test(source))
}

/**
 * Every chart component's file, relative to `src/`, read once per test file that asks. Pass
 * `stripComments` from `@/lib/strip-comments` (see the note above).
 */
export function chartPopulation(stripComments: (source: string) => string): string[] {
  return sourceFiles({
    ext: 'tsx',
    floor: 300,
    sentinels: ['components/charts/VerticalBarChart.tsx', 'components/charts/DumbbellChart.tsx'],
  })
    .filter(abs => drawsAChart(stripComments(readFileSync(abs, 'utf8'))))
    .map(srcRel)
}
