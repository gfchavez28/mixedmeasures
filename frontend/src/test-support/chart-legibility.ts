/**
 * What a drawn chart shows, read off a REAL browser's layout — the chart-legibility build's G2
 * (scoping §7b; D4 decided 2026-12-08f). Used only by the `*.browser.test.*` files that
 * `vitest.browser.config.ts` runs (`npm run test:charts`); in jsdom every box is 0×0 and this
 * module would read nothing.
 *
 * It is the UX audit's chart collision probe (`chart-collision-probe.js`) turned into ASSERTIONS, with the three
 * gaps the scoping measured in the probe closed:
 *
 * - **Rotated text is measured exactly**, as the quadrilateral the glyph cell becomes under its
 *   transform (`getBBox()` mapped through `getScreenCTM()`), and compared by separating axes. The
 *   probe compares axis-aligned boxes, so it can only list turned labels as SUSPECTS.
 * - **Every legend**, recharts' and the app's own `GroupLegend` (`[data-group-legend]`, drawn in
 *   HTML outside the `<svg>`), is checked against the chart's text AND marks, and against the
 *   chart's own box (a legend running past the edge — #1889 (d)). The probe found only
 *   `.recharts-legend-wrapper`.
 * - **The font is checked**, not assumed: every text must draw in a bundled family, because the
 *   width table in `lib/chart-text-layout.ts` holds only there (#1917).
 * - **The size text is DRAWN at is checked** (#1932): its computed font size times the scale its
 *   `<svg>` draws at (`getScreenCTM()`), never the attribute — no text drawn smaller than it was
 *   set (`MIN_DRAWN_SCALE`) or below `MIN_DRAWN_PX`. A chart drawn in a fixed `viewBox` shrinks
 *   every text with the picture — the dumbbell, box plot and Q–Q plot drew 12-px text at about
 *   6 px in a 640 window while every other reading here was zero, because nothing collided.
 *
 * The tolerance is the probe's own (`TOLERANCE_PX`): two boxes must overlap by MORE than 1 px on
 * the separating axis that overlaps least, so side bearings brushing are not a finding (the Phase 2
 * lesson: a 0-px tolerance thinned 44 names where nothing collided).
 *
 * ⚠️ **What it cannot see, stated so a pass is never read as more than it is:** a line (CI
 * whisker, reference or dashed line) through a label; two series in the same colour where no
 * legend keys them; anything inside an EXPORTED image (a capture draws again, in its own font —
 * #1915/#1917); whether a hidden label was the right one to hide; the size of HTML text (a legend, a
 * note — only `<svg>` text is read). A pass means: no text printed on text or on a mark that is not
 * its own, nothing cut off at the chart's edge, every text in the app's font and drawn at the size
 * it was set (and at least `MIN_DRAWN_PX`), and (where a case asks) every legend entry drawn
 * differently.
 */

/** The probe's tolerance: an overlap must exceed this on its least-overlapping axis. */
export const TOLERANCE_PX = 1

/**
 * #1932 — a chart draws its text at the size it SET: no text may be drawn at less than this
 * fraction of its computed font size. A chart drawn in a fixed `viewBox` and scaled to fit falls
 * below it at every width narrower than its drawing (the dumbbell at 618 px drew 0.88 of it, and
 * at 368 px 0.53), whatever size the researcher chose. The slack is for rounding, not a shrink.
 */
export const MIN_DRAWN_SCALE = 0.95

/**
 * And no text is drawn below this, in CSS px, whatever it was set at. Measured 2026-12-09e: the
 * smallest any chart sets at the default formatting is 9 px, drawn unscaled — the Data Quality
 * bar's reference markers (`ReferenceLabelLayer`'s *5%* …) and the scatter matrix's *r* — a size
 * chosen there, not decided against here.
 */
export const MIN_DRAWN_PX = 9

/** The families `src/index.css` bundles (`@font-face`). The chart width table is measured in these. */
export const BUNDLED_FONT_FAMILIES = ['Plus Jakarta Sans', 'JetBrains Mono'] as const

export type FindingKind =
  | 'textOnText'
  | 'textOnMark'
  | 'legendOnText'
  | 'legendOnMark'
  | 'clipped'
  | 'overflow'
  | 'font'
  | 'small'

export interface Finding {
  kind: FindingKind
  /** What was hit or cut: the text (first 32 characters), or the element named. */
  what: string
  /** The other party, when there is one; for `small`, the size the text is drawn at. */
  other?: string
  /** How far, in CSS px: the overlap's depth, how far past the edge, or (`small`) how far below `MIN_DRAWN_PX`. */
  depth?: number
}

export interface Reading {
  /** `<svg>` elements read (chart-sized ones only — a swatch or an icon is not a chart). */
  charts: number
  /** Texts read, upright and turned. */
  texts: number
  /** Of them, turned (an axis-aligned box would be a guess; these are measured exactly). */
  turned: number
  /** Data marks read: bars, dots, markers, box plot boxes. */
  marks: number
  /** Legend entries read (both kinds of legend). */
  legendItems: number
  findings: Finding[]
}

interface Pt {
  x: number
  y: number
}
type Quad = Pt[]

interface TextItem {
  label: string
  quad: Quad
  turned: boolean
  svg: SVGSVGElement
  /** The one label this text is a line of, when the label wraps — see `ONE_LABEL`. */
  labelGroup: Element | null
}

/**
 * The element holding every line of ONE wrapped label. recharts draws a category name that
 * wraps as one `<text>` per line inside its tick's `g.recharts-cartesian-axis-tick-label` (with a
 * `<title>` holding the whole name), so two of those lines meeting is the label's own leading,
 * not one label printed on another — line boxes include the space above and below the ink, and
 * the renderer chose the line step. Lines of DIFFERENT labels are still compared.
 */
const ONE_LABEL = '.recharts-cartesian-axis-tick-label'

interface MarkItem {
  tag: string
  quad: Quad
}

/** A chart's `<svg>` is at least this big; smaller ones are swatches, icons or markers. */
const CHART_MIN_WIDTH = 60
const CHART_MIN_HEIGHT = 40

const MARK_SELECTOR = [
  'rect',
  'circle',
  'ellipse',
  'polygon',
  'path.recharts-rectangle',
  '.recharts-bar-rectangle path',
  'path.recharts-symbols',
].join(', ')

/** Never a data mark: definitions, the grid, the hover cursor, a legend's own swatches. */
const NOT_A_MARK = 'defs, clipPath, mask, pattern, marker, .recharts-cartesian-grid, .recharts-legend-wrapper, .recharts-tooltip-cursor, [data-group-legend]'

const LEGEND_SELECTOR = '.recharts-legend-wrapper, [data-group-legend]'

function isVisible(el: Element, root: Element): boolean {
  for (let n: Element | null = el; n && n !== root.parentElement; n = n.parentElement) {
    const s = getComputedStyle(n)
    if (s.display === 'none' || s.visibility === 'hidden' || Number(s.opacity) === 0) return false
  }
  return true
}

/** Does it put paint on the screen? A transparent hit area is not a mark. */
function paints(el: Element): boolean {
  const s = getComputedStyle(el)
  const fillShows = s.fill !== 'none' && !/rgba\([^)]*,\s*0\)/.test(s.fill) && Number(s.fillOpacity) > 0
  const strokeShows = s.stroke !== 'none' && !/rgba\([^)]*,\s*0\)/.test(s.stroke) && parseFloat(s.strokeWidth) > 0 && Number(s.strokeOpacity) > 0
  return fillShows || strokeShows
}

const quadOfRect = (r: DOMRect): Quad => [
  { x: r.left, y: r.top },
  { x: r.right, y: r.top },
  { x: r.right, y: r.bottom },
  { x: r.left, y: r.bottom },
]

/** The glyph cell of an SVG `<text>` in screen space, exactly — rotated text included. */
function quadOfText(t: SVGTextElement): Quad {
  const b = t.getBBox()
  const m = t.getScreenCTM()
  if (!m) return quadOfRect(t.getBoundingClientRect())
  return [
    { x: b.x, y: b.y },
    { x: b.x + b.width, y: b.y },
    { x: b.x + b.width, y: b.y + b.height },
    { x: b.x, y: b.y + b.height },
  ].map(p => {
    const q = new DOMPoint(p.x, p.y).matrixTransform(m)
    return { x: q.x, y: q.y }
  })
}

/**
 * The size a `<text>` is set at (its computed font size) and the scale its coordinate system is
 * drawn at on the screen (the square root of the screen matrix's determinant — a rotation leaves
 * it unchanged, a `viewBox` scaled to fit multiplies it). Drawn size = `set × scale`, in CSS px.
 */
export function textScale(t: SVGTextElement): { set: number; scale: number } {
  const set = parseFloat(getComputedStyle(t).fontSize)
  const m = t.getScreenCTM()
  return { set, scale: m ? Math.sqrt(Math.abs(m.a * m.d - m.b * m.c)) : 1 }
}

function isAxisAligned(q: Quad): boolean {
  for (let i = 0; i < q.length; i++) {
    const a = q[i]
    const b = q[(i + 1) % q.length]
    if (Math.abs(a.x - b.x) > 0.01 && Math.abs(a.y - b.y) > 0.01) return false
  }
  return true
}

function project(q: Quad, ax: number, ay: number): [number, number] {
  let lo = Infinity
  let hi = -Infinity
  for (const p of q) {
    const d = p.x * ax + p.y * ay
    if (d < lo) lo = d
    if (d > hi) hi = d
  }
  return [lo, hi]
}

/**
 * How deeply two convex quadrilaterals overlap: the smallest overlap over every separating axis
 * (each edge's normal), or 0 when an axis separates them. For two upright boxes this is
 * `min(overlapX, overlapY)` — the probe's `ox > 1 && oy > 1` is exactly `depth > 1`.
 */
export function overlapDepth(a: Quad, b: Quad): number {
  let least = Infinity
  for (const q of [a, b]) {
    for (let i = 0; i < q.length; i++) {
      const p = q[i]
      const n = q[(i + 1) % q.length]
      let ax = -(n.y - p.y)
      let ay = n.x - p.x
      const len = Math.hypot(ax, ay)
      if (len < 1e-9) continue
      ax /= len
      ay /= len
      const [aLo, aHi] = project(a, ax, ay)
      const [bLo, bHi] = project(b, ax, ay)
      const o = Math.min(aHi, bHi) - Math.max(aLo, bLo)
      if (o <= 0) return 0
      if (o < least) least = o
    }
  }
  return least === Infinity ? 0 : least
}

/** How far `inner` reaches past `outer`'s edges (0 when it is inside). `outer` is upright. */
function pastEdge(inner: Quad, outer: DOMRect): number {
  let worst = 0
  for (const p of inner) {
    worst = Math.max(worst, outer.left - p.x, p.x - outer.right, outer.top - p.y, p.y - outer.bottom)
  }
  return worst
}

/** `inner` lies wholly inside the upright box of `outer` (a bar's own inside label). */
function within(inner: Quad, outer: Quad): boolean {
  const xs = outer.map(p => p.x)
  const ys = outer.map(p => p.y)
  const [l, r, t, b] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)]
  return inner.every(p => p.x >= l - 0.5 && p.x <= r + 0.5 && p.y >= t - 0.5 && p.y <= b + 0.5)
}

const short = (s: string) => (s.length > 32 ? `${s.slice(0, 31)}…` : s)

function firstFamily(el: Element): string {
  const fam = getComputedStyle(el).fontFamily.split(',')[0] ?? ''
  return fam.trim().replace(/^["']|["']$/g, '')
}

/**
 * Read every chart drawn under `root`. `root` is the case's own container — its box is the room
 * the chart was given, so an `<svg>` or a legend reaching past it is `overflow`.
 */
export function readLegibility(root: HTMLElement): Reading {
  const rootBox = root.getBoundingClientRect()
  const findings: Finding[] = []

  const svgs = Array.from(root.querySelectorAll('svg')).filter(s => {
    if (s.closest(LEGEND_SELECTOR)) return false
    const r = s.getBoundingClientRect()
    return r.width >= CHART_MIN_WIDTH && r.height >= CHART_MIN_HEIGHT && isVisible(s, root)
  })

  const texts: TextItem[] = []
  const marks: MarkItem[] = []
  for (const svg of svgs) {
    const svgBox = svg.getBoundingClientRect()
    const svgArea = svgBox.width * svgBox.height
    const past = pastEdge(quadOfRect(svgBox), rootBox)
    if (past > TOLERANCE_PX) {
      findings.push({ kind: 'overflow', what: `<svg> ${Math.round(svgBox.width)}×${Math.round(svgBox.height)}`, depth: round(past) })
    }
    for (const t of Array.from(svg.querySelectorAll('text'))) {
      // A nested chart-sized <svg> reads its own texts.
      if (t.closest('svg') !== svg && svgs.includes(t.closest('svg') as SVGSVGElement)) continue
      const label = (t.textContent ?? '').trim()
      if (!label || !isVisible(t, root)) continue
      const quad = quadOfText(t)
      const xs = quad.map(p => p.x)
      const ys = quad.map(p => p.y)
      if (Math.max(...xs) - Math.min(...xs) <= 0 || Math.max(...ys) - Math.min(...ys) <= 0) continue
      texts.push({ label, quad, turned: !isAxisAligned(quad), svg, labelGroup: t.closest(ONE_LABEL) })
      const cut = pastEdge(quad, svgBox)
      if (cut > TOLERANCE_PX) findings.push({ kind: 'clipped', what: short(label), depth: round(cut) })
      const family = firstFamily(t)
      if (!(BUNDLED_FONT_FAMILIES as readonly string[]).includes(family)) {
        findings.push({ kind: 'font', what: short(label), other: family || '(none)' })
      }
      // 0.05 px: a size set at exactly the floor and drawn unscaled must pass.
      const { set, scale } = textScale(t)
      const drawn = set * scale
      if (scale < MIN_DRAWN_SCALE || drawn < MIN_DRAWN_PX - 0.05) {
        findings.push({
          kind: 'small',
          what: short(label),
          other: `drawn at ${round(drawn)} px, set at ${round(set)}`,
          depth: round(Math.max(set - drawn, MIN_DRAWN_PX - drawn)),
        })
      }
    }
    for (const m of Array.from(svg.querySelectorAll(MARK_SELECTOR))) {
      if (m.closest(NOT_A_MARK) || !isVisible(m, root) || !paints(m)) continue
      const r = m.getBoundingClientRect()
      if (r.width <= 0 || r.height <= 0 || r.width * r.height >= svgArea * 0.5) continue
      marks.push({ tag: m.tagName.toLowerCase(), quad: quadOfRect(r) })
    }
  }

  for (let i = 0; i < texts.length; i++) {
    for (let j = i + 1; j < texts.length; j++) {
      if (texts[i].labelGroup && texts[i].labelGroup === texts[j].labelGroup) continue
      const d = overlapDepth(texts[i].quad, texts[j].quad)
      if (d > TOLERANCE_PX) {
        findings.push({ kind: 'textOnText', what: short(texts[i].label), other: short(texts[j].label), depth: round(d) })
      }
    }
  }

  for (const t of texts) {
    for (const m of marks) {
      const d = overlapDepth(t.quad, m.quad)
      if (d > TOLERANCE_PX && !within(t.quad, m.quad)) {
        findings.push({ kind: 'textOnMark', what: short(t.label), other: m.tag, depth: round(d) })
        break
      }
    }
  }

  let legendItems = 0
  for (const legend of Array.from(root.querySelectorAll(LEGEND_SELECTOR))) {
    // recharts' wrapper can hold a GroupLegend; read the inner one only.
    if (legend.matches('.recharts-legend-wrapper') && legend.querySelector('[data-group-legend]')) continue
    if (!isVisible(legend, root)) continue
    legendItems += legendEntries(legend).length
    for (const { box, name } of legendPieces(legend, root)) {
      const quad = quadOfRect(box)
      const past = pastEdge(quad, rootBox)
      if (past > TOLERANCE_PX) findings.push({ kind: 'overflow', what: `legend: ${name}`, depth: round(past) })
      for (const t of texts) {
        const d = overlapDepth(quad, t.quad)
        if (d > TOLERANCE_PX) findings.push({ kind: 'legendOnText', what: name, other: short(t.label), depth: round(d) })
      }
      for (const m of marks) {
        const d = overlapDepth(quad, m.quad)
        if (d > TOLERANCE_PX) {
          findings.push({ kind: 'legendOnMark', what: name, other: m.tag, depth: round(d) })
          break
        }
      }
    }
  }

  return {
    charts: svgs.length,
    texts: texts.length,
    turned: texts.filter(t => t.turned).length,
    marks: marks.length,
    legendItems,
    findings,
  }
}

const round = (n: number) => Math.round(n * 10) / 10

/**
 * What a legend puts on the screen: every run of its TEXT (measured as a text node, so a name
 * written beside its swatch with no element of its own — QualBarChart's grouped legend — is
 * still measured) and every swatch (an element drawing no text: a coloured span, a small `<svg>`).
 */
function legendPieces(legend: Element, root: HTMLElement): { box: DOMRect; name: string }[] {
  const out: { box: DOMRect; name: string }[] = []
  const walker = legend.ownerDocument.createTreeWalker(legend, NodeFilter.SHOW_TEXT)
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const text = (n.textContent ?? '').trim()
    if (!text || !n.parentElement || n.parentElement.closest('svg') || !isVisible(n.parentElement, root)) continue
    const range = legend.ownerDocument.createRange()
    range.selectNodeContents(n)
    const box = range.getBoundingClientRect()
    if (box.width > 0 && box.height > 0) out.push({ box, name: short(text) })
  }
  for (const e of Array.from(legend.querySelectorAll('*'))) {
    const isSwatchSvg = e instanceof SVGSVGElement
    if (!isSwatchSvg && (e.closest('svg') || e.children.length > 0 || (e.textContent ?? '').trim())) continue
    const box = e.getBoundingClientRect()
    if (box.width > 0 && box.height > 0 && isVisible(e, root)) out.push({ box, name: '(swatch)' })
  }
  return out
}

/**
 * A legend's entries: `GroupLegend`'s items; recharts' default `li` items; or, for a recharts
 * legend whose `content` the chart draws itself (QualBarChart's grouped legend), the items of the
 * row that content draws — the first element holding more than one child.
 */
function legendEntries(legend: Element): Element[] {
  if (legend.matches('[data-group-legend]')) return Array.from(legend.children)
  const items = Array.from(legend.querySelectorAll('li.recharts-legend-item'))
  if (items.length > 0) return items
  let row: Element | null = legend.firstElementChild
  while (row && row.children.length === 1) row = row.firstElementChild
  return row ? Array.from(row.children) : []
}

export interface LegendEntry {
  label: string
  /** How the entry's swatch is drawn, ids removed and `url(#…)` references inlined. */
  drawing: string
}

/**
 * Every legend entry under `root` with a fingerprint of its swatch, for "can the groups be told
 * apart?" Two entries with equal `drawing` look the same (#1889 (a), #1912: group 5 drawn as group 1).
 * The swatch is drawn by the chart's own component (`ChartPatterns` draws bars and swatches alike,
 * Phase 3 step 2), so the legend stands for the marks.
 */
export function readLegendEntries(root: HTMLElement): LegendEntry[] {
  const out: LegendEntry[] = []
  for (const legend of Array.from(root.querySelectorAll(LEGEND_SELECTOR))) {
    if (legend.matches('.recharts-legend-wrapper') && legend.querySelector('[data-group-legend]')) continue
    for (const entry of legendEntries(legend)) {
      const label = (entry.textContent ?? '').trim()
      const swatch = entry.firstElementChild
      out.push({ label, drawing: swatch ? drawingOf(swatch, root) : '' })
    }
  }
  return out
}

const IGNORED_ATTRS = new Set(['id', 'class', 'style', 'key', 'aria-hidden', 'role', 'focusable'])

function drawingOf(el: Element, root: Element, depth = 0): string {
  if (depth > 6) return '…'
  const s = getComputedStyle(el)
  const attrs = Array.from(el.attributes)
    .filter(a => !IGNORED_ATTRS.has(a.name) && !a.name.startsWith('data-'))
    .map(a => `${a.name}=${resolveRefs(a.value, root, depth)}`)
    .sort()
  const paint = [
    `fill:${resolveRefs(s.fill, root, depth)}`,
    `stroke:${resolveRefs(s.stroke, root, depth)}`,
    `dash:${s.strokeDasharray}`,
    `bg:${s.backgroundColor}`,
    `bgimg:${s.backgroundImage}`,
    `border:${s.borderTopColor}/${s.borderTopStyle}`,
  ].join(';')
  const kids = Array.from(el.children).map(c => drawingOf(c, root, depth + 1)).join(',')
  return `${el.tagName.toLowerCase()}[${attrs.join(' ')}|${paint}](${kids})`
}

/** Replace each `url(#id)` with the drawing of what it names, so equal patterns compare equal. */
function resolveRefs(value: string, root: Element, depth: number): string {
  return value.replace(/url\(\s*["']?#([^"')]+)["']?\s*\)/g, (_, id: string) => {
    const target = root.ownerDocument.getElementById(id)
    return target ? `ref(${drawingOf(target, root, depth + 1)})` : `ref(missing:${id})`
  })
}

/**
 * Wait until a drawing under `root` stops changing: a chart-sized `<svg>` exists and two
 * successive frames place every text identically. recharts measures its container and draws in
 * later frames; reading too early reads a half-drawn chart.
 */
export async function waitForStableDrawing(root: HTMLElement, timeoutMs = 5000): Promise<void> {
  const frame = () => new Promise<void>(r => requestAnimationFrame(() => r()))
  const signature = () =>
    Array.from(root.querySelectorAll('svg text, svg rect, svg circle, svg path, [data-group-legend]'))
      .map(e => {
        const r = e.getBoundingClientRect()
        return `${e.tagName}${Math.round(r.left)},${Math.round(r.top)},${Math.round(r.width)},${Math.round(r.height)}`
      })
      .join('|')
  const started = performance.now()
  let last = ''
  let stableFrames = 0
  while (performance.now() - started < timeoutMs) {
    await frame()
    const hasChart = Array.from(root.querySelectorAll('svg')).some(s => {
      const r = s.getBoundingClientRect()
      return r.width >= CHART_MIN_WIDTH && r.height >= CHART_MIN_HEIGHT
    })
    const sig = signature()
    if (hasChart && sig === last) {
      stableFrames += 1
      if (stableFrames >= 3) return
    } else {
      stableFrames = 0
    }
    last = sig
  }
  throw new Error(`the chart under test did not settle within ${timeoutMs} ms (no chart-sized <svg>, or it kept moving)`)
}

/**
 * Load the bundled fonts and prove they loaded. Without this a chart measures in a fallback font
 * and the check is measuring a different chart (#1917). Fails closed.
 */
export async function ensureAppFonts(): Promise<void> {
  const wanted = ['400 12px "Plus Jakarta Sans"', '600 12px "Plus Jakarta Sans"', '700 12px "Plus Jakarta Sans"', '400 12px "JetBrains Mono"']
  // `load()` resolves to the faces it loaded; an EMPTY list means no `@font-face` matched at all.
  // (`document.fonts.check()` alone is vacuous then: it returns true for a family the set does
  // not hold, so it would pass with the stylesheet missing.)
  const loaded = await Promise.all(wanted.map(f => document.fonts.load(f)))
  await document.fonts.ready
  const missing = wanted.filter((_font, i) => loaded[i].length === 0 || loaded[i].some(face => face.status !== 'loaded'))
  if (missing.length > 0) {
    throw new Error(`the app's bundled fonts did not load (${missing.join('; ')}) — every width this check reads would be a fallback font's`)
  }
}
