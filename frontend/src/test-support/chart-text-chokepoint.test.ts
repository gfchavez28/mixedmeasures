/**
 * A chart's value text goes through the shared text module — or the chart says why not
 * (the chart-legibility build's G4, 2026-12-09; scoping §7b).
 *
 * The build's history (scoping §2) is one chart fixed at a time, each by its own proxy, while
 * the next chart kept drawing labels the old way: #787 built a good placement for the dumbbell
 * and nothing made the others use it — the architectural-debt audit's headline, "the chokepoint
 * is optional". Phases 1–3 put every bar chart's values on one module (`lib/chart-text-layout.ts`
 * and the layers built on it). This file makes the module the only way in, by three reads of the
 * source that each fail with the remedy:
 *
 * 1. **recharts never draws a value label itself.** `<LabelList>`, a `label` on a series
 *    (`Bar`, `Line`, `Area`, `Scatter` …) or on a reference element (`ReferenceLine` …), and a
 *    `<Label>` inside either, are recharts' own text: placed at a fixed side, with no fit test
 *    against other labels, marks or the chart's edge. Read with the TypeScript parser, through
 *    the file's own recharts imports (an alias or a namespace import is followed; a local
 *    component that happens to be called `Bar` is not recharts). `label={false}` and an axis's
 *    title (`XAxis`/`YAxis` `label`) are not value text. The uses that remain are listed in
 *    `RECHARTS_LABELS_KEPT` with their reasons and exact counts.
 * 2. **Every chart places its value text through the module, or says it draws none.** Each file
 *    in the chart population (`chart-population.ts`, the same list G2's gallery must cover)
 *    imports one of the module's placement entries (`PLACEMENT_ENTRIES`), or is listed in
 *    `NO_PLACED_VALUE_TEXT` with what it draws instead. A new chart therefore fails until
 *    someone decides — which is the point: the decision used to be skippable.
 * 3. **No new per-character width guess.** The module's measured table (`estimateTextWidth`)
 *    replaced most of the `fontSize * 0.6` and `longest * 7` copies that each chart grew (§2b). The
 *    nine left size NAME columns and wrapping (one inside `chart-data.ts::nameColumnWidth`
 *    itself), and are counted per file in `WIDTH_GUESSES_KEPT`; one more anywhere in `src/`
 *    fails, and one fewer fails too, so the list shrinks as they go.
 *
 * Every list fails when an entry goes stale — a use that stopped, a chart that now places its
 * text, a file that left the population — so an exemption cannot outlive its reason.
 *
 * ⚠️ **What it cannot see** (the real-browser check, `npm run test:charts`, and a look remain
 * the evidence for these):
 * - whether an imported placement entry is USED for every value the chart prints — a chart that
 *   imports `BarLabelLayer` and also draws a value with its own `<text>` passes rule 2 (the
 *   vertical bar's tick-side "—" is such a `<text>`, by design);
 * - a `label` passed through a spread (`<Bar {...props}>`);
 * - text in HTML (the scatter matrix's coefficients), and text a non-chart file draws;
 * - a width guess written in another shape (`label.length * 6`, a constant named otherwise).
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import * as ts from 'typescript'
import { describe, expect, it } from 'vitest'
import { sourceFiles, srcRel, SOURCE_SCAN_TIMEOUT_MS, SRC_DIR } from './source-tree'
import { chartPopulation, NOT_A_CHART } from './chart-population'
import { stripComments } from '@/lib/strip-comments'

// ── Rule 1: recharts' own value labels ───────────────────────────────────────────────────────

/** recharts elements that draw a mark per datum: a `label` on one is a label per datum. */
const SERIES = new Set(['Bar', 'Line', 'Area', 'Scatter', 'Pie', 'RadialBar', 'Funnel'])
/** recharts elements that draw one reference: a `label` on one is its text at a fixed side. */
const REFERENCE = new Set(['ReferenceLine', 'ReferenceDot', 'ReferenceArea'])

interface RechartsLabelUse {
  /** The recharts element the label belongs to (`LabelList` for a bare one). */
  element: string
  how: 'label prop' | 'LabelList' | 'Label child'
  line: number
}

function parse(fileName: string, source: string): ts.SourceFile {
  return ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
}

function moduleOf(decl: ts.ImportDeclaration): string | null {
  return ts.isStringLiteral(decl.moduleSpecifier) ? decl.moduleSpecifier.text : null
}

/** Each value binding a file imports from `module`: local name → the name it was exported as. */
function namedImports(sf: ts.SourceFile, accept: (module: string) => boolean): { named: Map<string, string>; namespaces: Set<string> } {
  const named = new Map<string, string>()
  const namespaces = new Set<string>()
  for (const stmt of sf.statements) {
    if (!ts.isImportDeclaration(stmt)) continue
    const module = moduleOf(stmt)
    const clause = stmt.importClause
    if (module === null || !accept(module) || !clause || clause.isTypeOnly) continue
    const bindings = clause.namedBindings
    if (bindings && ts.isNamedImports(bindings)) {
      for (const el of bindings.elements) {
        if (!el.isTypeOnly) named.set(el.name.text, (el.propertyName ?? el.name).text)
      }
    } else if (bindings && ts.isNamespaceImport(bindings)) {
      namespaces.add(bindings.name.text)
    }
  }
  return { named, namespaces }
}

/** Every place a file has recharts draw a value label (rule 1). */
function rechartsLabelUses(fileName: string, source: string): RechartsLabelUse[] {
  const sf = parse(fileName, source)
  const { named, namespaces } = namedImports(sf, m => m === 'recharts')
  const uses: RechartsLabelUse[] = []
  const lineOf = (node: ts.Node) => sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1

  const rechartsName = (tag: ts.JsxTagNameExpression): string | undefined => {
    if (ts.isIdentifier(tag)) return named.get(tag.text)
    if (ts.isPropertyAccessExpression(tag) && ts.isIdentifier(tag.expression) && namespaces.has(tag.expression.text)) {
      return tag.name.text
    }
    return undefined
  }

  const check = (el: ts.JsxOpeningLikeElement, name: string | undefined, parent: string | undefined) => {
    if (name === 'LabelList') uses.push({ element: 'LabelList', how: 'LabelList', line: lineOf(el) })
    if (name === 'Label' && parent && (SERIES.has(parent) || REFERENCE.has(parent))) {
      uses.push({ element: parent, how: 'Label child', line: lineOf(el) })
    }
    if (name && (SERIES.has(name) || REFERENCE.has(name))) {
      for (const attr of el.attributes.properties) {
        if (!ts.isJsxAttribute(attr) || !ts.isIdentifier(attr.name) || attr.name.text !== 'label') continue
        const init = attr.initializer
        const off = init && ts.isJsxExpression(init) && init.expression?.kind === ts.SyntaxKind.FalseKeyword
        if (!off) uses.push({ element: name, how: 'label prop', line: lineOf(attr) })
      }
    }
  }

  // `parent` is the recharts name of the nearest enclosing JSX element (undefined when that
  // element is not recharts), so a <Label> is judged by what it labels.
  const visit = (node: ts.Node, parent: string | undefined): void => {
    if (ts.isJsxElement(node)) {
      const name = rechartsName(node.openingElement.tagName)
      check(node.openingElement, name, parent)
      ts.forEachChild(node.openingElement, c => visit(c, name))
      for (const child of node.children) visit(child, name)
      return
    }
    if (ts.isJsxSelfClosingElement(node)) {
      const name = rechartsName(node.tagName)
      check(node, name, parent)
      ts.forEachChild(node, c => visit(c, name))
      return
    }
    ts.forEachChild(node, c => visit(c, parent))
  }
  visit(sf, undefined)
  return uses
}

/**
 * The recharts-drawn value labels that remain, per file and element, with why. The count is
 * exact: a new use fails, and so does a use that went (remove its count or the entry).
 */
const RECHARTS_LABELS_KEPT: Record<string, { uses: Record<string, number>; reason: string }> = {
  'components/qualitative-analysis/SaturationCurve.tsx': {
    uses: { ReferenceLine: 1 },
    reason: "the curve's one value label, *Total: N*, right of its line, in a right margin sized by the module's `estimateTextWidth` (#1603, Phase 2); the gallery's two saturation cases read it at 928 / 618 / 368 px with no finding",
  },
}

// ── Rule 2: every chart places its value text through the module ────────────────────────────

/** The module's placement entries, by the module each comes from. */
const PLACEMENT_ENTRIES: ReadonlyArray<{ module: RegExp; names: readonly string[] }> = [
  { module: /(^|\/)chart-text-layout$/, names: ['placeLabels', 'positionLabel'] },
  { module: /(^|\/)reference-label-layout$/, names: ['layoutReferenceLabels'] },
  { module: /(^|\/)BarLabelLayer$/, names: ['BarLabelLayer'] },
  { module: /(^|\/)StackedBarLabelLayer$/, names: ['StackedBarLabelLayer'] },
  { module: /(^|\/)ReferenceLabelLayer$/, names: ['ReferenceLabelLayer'] },
]

/** The placement entries a file imports (by their exported names). */
function placementImports(fileName: string, source: string): string[] {
  const sf = parse(fileName, source)
  const found: string[] = []
  for (const { module, names } of PLACEMENT_ENTRIES) {
    const { named } = namedImports(sf, m => module.test(m))
    for (const exported of named.values()) if (names.includes(exported)) found.push(exported)
  }
  return found
}

/**
 * Charts that place no value text through the module, each with what it draws instead. A chart
 * here that starts importing a placement entry fails ("it places now — remove the entry").
 */
const NO_PLACED_VALUE_TEXT: Record<string, string> = {
  'components/charts/BoxPlotChart.tsx': "prints no value on a mark: its text is the value axis's ticks and, under each box, the group's name with its n — names and axes, which the browser check reads (#1928 sized its angled names' room)",
  'components/charts/QQPlotChart.tsx': "axis ticks and two axis titles only; the points' values are in its accessible summary",
  'components/charts/LineChart.tsx': 'prints no values: points with markers, a legend and slanted names (thinned by `SlantedNameStep`, #1929); values are in the tooltip',
  'components/qualitative-analysis/QualComparisonBar.tsx': 'prints no values: bars, names and a `GroupLegend`; values are in the tooltip and the comparison table',
  'components/charts/ScatterMatrix.tsx': "each small scatter's *r*, drawn by hand in a strip of its own above the points, which start below it (#1930); the upper triangle's *r* is HTML; the gallery's `scatter-matrix-three` case reads the cells",
  'components/charts/ScatterPlotModal.tsx': "its regression equation, drawn by hand at the plot's top-right; the gallery's `scatter-modal` case reads it with no finding",
  'components/qualitative-analysis/SaturationCurve.tsx': "its one value label, *Total: N*, is recharts' reference-line label (see `RECHARTS_LABELS_KEPT`), its room made by `estimateTextWidth`",
}

// ── Rule 3: no new per-character width guess ─────────────────────────────────────────────────

/** A font size times a fraction below one — an em-width guess (`fontSize * 0.6`, `.58 * fontSize`). */
const EM_GUESS = /[\w.]*[Ff]ont\w*\s*\*\s*0?\.\d+|(?<![\w.])0?\.\d+\s*\*\s*[\w.]*[Ff]ont\w*/g
/** A character count times pixels (`longest * 7`). */
const PER_CHARACTER_GUESS = /\blongest\w*\s*\*\s*\d+(?:\.\d+)?/g

function widthGuesses(source: string): string[] {
  const code = stripComments(source)
  return [...(code.match(EM_GUESS) ?? []), ...(code.match(PER_CHARACTER_GUESS) ?? [])]
}

/** The module that owns the measured width table, where width arithmetic belongs. */
const THE_MODULE = 'lib/chart-text-layout.ts'

const NAME_WRAP = 'a name column wraps its names at a character count from `labelFontSize * 0.6` — names, not values (the browser check reads them); written before the module, not yet moved onto `estimateTextWidth`'
const QUAL_NAME_COLUMN = "the qualitative bars' name column is `longest * 7` px (the 12-08e residual: these three never moved onto `chart-data.ts::nameColumnWidth`)"

/** The guesses that remain, counted per file. Exact: a new one fails, and so does one removed. */
const WIDTH_GUESSES_KEPT: Record<string, { count: number; reason: string }> = {
  'components/charts/HorizontalBarChart.tsx': { count: 1, reason: NAME_WRAP },
  'components/charts/GroupedScalarBarChart.tsx': { count: 1, reason: NAME_WRAP },
  'components/charts/StackedHorizontalBarChart.tsx': { count: 2, reason: `${NAME_WRAP} (the standard and the diverging renderer)` },
  'components/charts/DumbbellChart.tsx': { count: 1, reason: "the one-line row's legend breaks into rows at a width from `legendFontSize * 0.6`" },
  'components/qualitative-analysis/QualBarChart.tsx': { count: 1, reason: QUAL_NAME_COLUMN },
  'components/qualitative-analysis/QualStackedBar.tsx': { count: 1, reason: QUAL_NAME_COLUMN },
  'components/qualitative-analysis/QualComparisonBar.tsx': { count: 1, reason: QUAL_NAME_COLUMN },
  'lib/chart-data.ts': { count: 1, reason: "`nameColumnWidth`'s natural width is `longestChars * 7` — #1924 added the share cap and kept the old estimate, so every horizontal chart's name column is still sized by character count (found by this scan, 2026-12-09)" },
}

// ── The populations, read once ───────────────────────────────────────────────────────────────

const charts = chartPopulation(stripComments).filter(f => !(f in NOT_A_CHART))

/** Every `.tsx` that imports recharts — rule 1 reads all of `src/`, not only the charts. */
const rechartsFiles = sourceFiles({ ext: 'tsx', floor: 300, sentinels: ['components/charts/BarLabelLayer.tsx'] })
  .map(abs => ({ rel: srcRel(abs), source: readFileSync(abs, 'utf8') }))
  .filter(f => /['"]recharts['"]/.test(f.source))

/** Every app source file, `.ts` and `.tsx` — a guess in a helper is as much a guess. */
const appFiles = sourceFiles({
  ext: 'both',
  floor: 400,
  sentinels: [THE_MODULE, 'components/charts/HorizontalBarChart.tsx'],
}).map(abs => ({ rel: srcRel(abs), source: readFileSync(abs, 'utf8') }))

const read = (rel: string) => readFileSync(join(SRC_DIR, rel), 'utf8')

function counts<T>(items: readonly T[], key: (t: T) => string): Record<string, number> {
  const out: Record<string, number> = {}
  for (const item of items) out[key(item)] = (out[key(item)] ?? 0) + 1
  return out
}

// ── The reader's own checks ──────────────────────────────────────────────────────────────────

describe('rechartsLabelUses: what it reads as recharts drawing a value label', () => {
  const imp = "import { Bar, Line, LabelList, Label, ReferenceLine, XAxis } from 'recharts'\n"
  const uses = (body: string, header = imp) => rechartsLabelUses('x.tsx', `${header}export const C = () => (<>${body}</>)`)

  it('a label on a series or a reference element, a LabelList, a Label inside either', () => {
    expect(uses('<Bar dataKey="v" label={{ position: "top" }} />')).toMatchObject([{ element: 'Bar', how: 'label prop' }])
    expect(uses('<Line dataKey="v" label />')).toMatchObject([{ element: 'Line', how: 'label prop' }])
    expect(uses('<ReferenceLine y={3} label="3" />')).toMatchObject([{ element: 'ReferenceLine', how: 'label prop' }])
    expect(uses('<Bar dataKey="v"><LabelList dataKey="v" /></Bar>')).toMatchObject([{ element: 'LabelList', how: 'LabelList' }])
    expect(uses('<ReferenceLine y={3}><Label value="3" /></ReferenceLine>')).toMatchObject([{ element: 'ReferenceLine', how: 'Label child' }])
  })

  it('follows an alias and a namespace import', () => {
    expect(uses('<B dataKey="v" label={render} />', "import { Bar as B } from 'recharts'\n")).toMatchObject([{ element: 'Bar' }])
    expect(uses('<R.Line dataKey="v" label={render} />', "import * as R from 'recharts'\n")).toMatchObject([{ element: 'Line' }])
  })

  it('not label={false}, an axis title, a type import, or a component that is not recharts', () => {
    expect(uses('<Bar dataKey="v" label={false} />')).toEqual([])
    expect(uses('<XAxis label={{ value: "Score" }} />')).toEqual([])
    expect(uses('<XAxis><Label value="Score" /></XAxis>')).toEqual([])
    expect(uses('<Bar label={x} />', "import type { Bar } from 'recharts'\n")).toEqual([])
    expect(uses('<Bar label={x} />', "import { Bar } from './my-bar'\n")).toEqual([])
  })
})

describe('placementImports and widthGuesses: what they read', () => {
  it('a placement entry by its module, whatever the path form or alias; not a look-alike name', () => {
    expect(placementImports('x.tsx', "import { BarLabelLayer } from './BarLabelLayer'")).toEqual(['BarLabelLayer'])
    expect(placementImports('x.tsx', "import { placeLabels as place } from '@/lib/chart-text-layout'")).toEqual(['placeLabels'])
    expect(placementImports('x.tsx', "import { estimateTextWidth } from '@/lib/chart-text-layout'")).toEqual([])
    expect(placementImports('x.tsx', "import { placeLabels } from './my-layout'")).toEqual([])
    expect(placementImports('x.tsx', "import type { BarLabelLayer } from './BarLabelLayer'")).toEqual([])
  })

  it('an em guess and a per-character guess, in code; not a line height, a row height or a comment', () => {
    expect(widthGuesses('const w = fmt.labelFontSize * 0.6')).toEqual(['fmt.labelFontSize * 0.6'])
    expect(widthGuesses('const w = .58 * fontSize')).toEqual(['.58 * fontSize'])
    expect(widthGuesses('const w = longest * 7')).toEqual(['longest * 7'])
    expect(widthGuesses('const h = fontSize * 1.2; const rows = data.length * 28')).toEqual([])
    expect(widthGuesses('// 1 char ≈ 0.6 * fontSize\nconst x = 1')).toEqual([])
  })
})

// ── The rules over the source ────────────────────────────────────────────────────────────────

describe('a chart’s value text goes through the shared module (G4)', () => {
  it('reads the populations it polices (a scan over nothing passes)', { timeout: SOURCE_SCAN_TIMEOUT_MS }, () => {
    expect(charts).toContain('components/charts/VerticalBarChart.tsx')
    expect(charts).toContain('components/charts/BoxPlotChart.tsx')
    expect(charts.length).toBeGreaterThanOrEqual(15)
    expect(rechartsFiles.map(f => f.rel)).toContain('components/charts/HorizontalBarChart.tsx')
    expect(rechartsFiles.length).toBeGreaterThanOrEqual(10)
    // Each rule has positives today, so a reader that stopped seeing them fails here, not silently.
    expect(placementImports('VerticalBarChart.tsx', read('components/charts/VerticalBarChart.tsx'))).toContain('BarLabelLayer')
    expect(rechartsLabelUses('SaturationCurve.tsx', read('components/qualitative-analysis/SaturationCurve.tsx')).length).toBeGreaterThan(0)
    expect(widthGuesses(read('components/qualitative-analysis/QualBarChart.tsx')).length).toBeGreaterThan(0)
  })

  it('recharts draws no value label of its own, except those kept with a reason', { timeout: SOURCE_SCAN_TIMEOUT_MS }, () => {
    const found: Record<string, Record<string, number>> = {}
    const where: string[] = []
    for (const f of rechartsFiles) {
      const uses = rechartsLabelUses(f.rel, f.source)
      if (uses.length === 0) continue
      found[f.rel] = counts(uses, u => u.element)
      where.push(...uses.map(u => `${f.rel}:${u.line} — ${u.how} on <${u.element}>`))
    }
    const kept = Object.fromEntries(Object.entries(RECHARTS_LABELS_KEPT).map(([file, k]) => [file, k.uses]))
    expect(
      found,
      'recharts draws these value labels itself, with no fit test against other labels, marks or the edge:\n  '
        + where.join('\n  ')
        + '\nPlace the value through the shared module — BarLabelLayer / StackedBarLabelLayer for bars, ReferenceLabelLayer for a '
        + 'reference line, placeLabels for anything else (the internal design notes). If an entry in '
        + 'RECHARTS_LABELS_KEPT no longer matches, the use it excused has changed or gone: correct or remove it.',
    ).toEqual(kept)
  })

  it('every chart places its value text through the module, or says it draws none', { timeout: SOURCE_SCAN_TIMEOUT_MS }, () => {
    const unplaced = charts.filter(f => placementImports(f, read(f)).length === 0)
    const undeclared = unplaced.filter(f => !(f in NO_PLACED_VALUE_TEXT))
    expect(
      undeclared,
      'these charts import none of the module\'s placement entries ('
        + PLACEMENT_ENTRIES.flatMap(e => e.names).join(', ')
        + ') — place their value text through one (the internal design notes), or, if the chart prints no value '
        + 'on its marks, list it in NO_PLACED_VALUE_TEXT saying what it draws instead',
    ).toEqual([])
    const stale = Object.keys(NO_PLACED_VALUE_TEXT).filter(f => !unplaced.includes(f))
    expect(stale, 'NO_PLACED_VALUE_TEXT lists a file that now places its text, or is no longer a chart — remove the entry').toEqual([])
  })

  it('no new per-character width guess; the ones kept are counted exactly', { timeout: SOURCE_SCAN_TIMEOUT_MS }, () => {
    const found: Record<string, number> = {}
    const where: string[] = []
    for (const f of appFiles) {
      if (f.rel === THE_MODULE || !/\*/.test(f.source)) continue
      const guesses = widthGuesses(f.source)
      if (guesses.length === 0) continue
      found[f.rel] = guesses.length
      where.push(...guesses.map(g => `${f.rel}: ${g}`))
    }
    const kept = Object.fromEntries(Object.entries(WIDTH_GUESSES_KEPT).map(([file, k]) => [file, k.count]))
    expect(
      found,
      'width guesses found:\n  ' + where.join('\n  ')
        + '\nMeasure text with lib/chart-text-layout.ts::estimateTextWidth (or truncateToWidth), never a '
        + 'font-size fraction or pixels per character. If you REMOVED one, lower its count in WIDTH_GUESSES_KEPT (or drop the entry).',
    ).toEqual(kept)
  })
})
