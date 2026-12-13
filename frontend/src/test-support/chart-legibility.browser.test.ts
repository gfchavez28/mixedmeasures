/**
 * The reader behind the real-browser chart check (`chart-legibility.ts`), on drawings whose
 * answer is known — each finding kind made to happen, and each near-miss made NOT to (a reader
 * that reports nothing passes every chart; one that reports everything is turned off by its
 * first user). Runs under `npm run test:charts`.
 */
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import { ensureAppFonts, overlapDepth, readLegendEntries, readLegibility } from './chart-legibility'

let host: HTMLElement | null = null

/** A 400 × 200 room holding `html`; the first `<svg>` is a 300 × 150 chart unless `html` says otherwise. */
function room(html: string): HTMLElement {
  host = document.createElement('div')
  host.style.cssText = 'position:absolute;left:20px;top:20px;width:400px;height:200px;font-family:"Plus Jakarta Sans"'
  host.innerHTML = html
  document.body.appendChild(host)
  return host
}

const FONT = 'font-family="Plus Jakarta Sans" font-size="12"'
const svg = (inner: string, attrs = 'width="300" height="150"') => `<svg xmlns="http://www.w3.org/2000/svg" ${attrs}>${inner}</svg>`

beforeAll(ensureAppFonts)
afterEach(() => {
  host?.remove()
  host = null
})

describe('overlapDepth', () => {
  const rect = (l: number, t: number, w: number, h: number) => [
    { x: l, y: t }, { x: l + w, y: t }, { x: l + w, y: t + h }, { x: l, y: t + h },
  ]
  it('is min(overlapX, overlapY) for two upright boxes — the probe’s rule', () => {
    expect(overlapDepth(rect(0, 0, 10, 10), rect(7, 2, 10, 10))).toBeCloseTo(3)
    expect(overlapDepth(rect(0, 0, 10, 10), rect(2, 9, 10, 10))).toBeCloseTo(1)
    expect(overlapDepth(rect(0, 0, 10, 10), rect(10.5, 0, 10, 10))).toBe(0)
  })
  it('separates two turned boxes whose upright boxes overlap', () => {
    // Two 20 × 4 bars turned 45°, side by side 6 px apart across their length: their upright
    // boxes overlap by ~11 px, the bars themselves do not touch.
    const turned = (cx: number) => {
      const c = Math.SQRT1_2
      const pts = [[-10, -2], [10, -2], [10, 2], [-10, 2]]
      return pts.map(([x, y]) => ({ x: cx + x * c - y * c, y: 50 + x * c + y * c }))
    }
    expect(overlapDepth(turned(0), turned(8.5))).toBe(0)
    expect(overlapDepth(turned(0), turned(3))).toBeGreaterThan(1)
  })
})

describe('readLegibility', () => {
  it('reads nothing from a room with no chart — the population a test must check first', () => {
    const r = readLegibility(room('<p>no chart</p>'))
    expect(r).toMatchObject({ charts: 0, texts: 0, marks: 0, findings: [] })
  })

  it('finds two labels printed on each other, and passes two that only brush', () => {
    const on = readLegibility(room(svg(`<text x="50" y="50" ${FONT}>12.5%</text><text x="60" y="52" ${FONT}>10.0%</text><rect x="10" y="100" width="10" height="20" fill="#36c"/>`)))
    expect(on.findings.map(f => f.kind)).toEqual(['textOnText'])
    host?.remove()
    // "12.5%" is 34.6 px wide; a neighbour starting 0.5 px before its end overlaps by 0.5 — inside the tolerance.
    const brush = readLegibility(room(svg(`<text x="50" y="50" ${FONT}>12.5%</text><text x="84.1" y="50" ${FONT}>10.0%</text><rect x="10" y="100" width="10" height="20" fill="#36c"/>`)))
    expect(brush.findings).toEqual([])
  })

  it('measures turned names exactly: a slanted pair that does not touch is no finding, one that does is', () => {
    const name = (x: number, s: string) => `<g transform="translate(${x},100)"><text text-anchor="end" transform="rotate(-35)" ${FONT}>${s}</text></g>`
    const apart = readLegibility(room(svg(name(100, '42') + name(120, '43') + '<rect x="10" y="10" width="10" height="20" fill="#36c"/>')))
    expect(apart.turned).toBe(2)
    expect(apart.findings).toEqual([])
    host?.remove()
    const touching = readLegibility(room(svg(name(100, 'Washington') + name(108, 'Lincoln') + '<rect x="10" y="10" width="10" height="20" fill="#36c"/>')))
    expect(touching.findings.map(f => f.kind)).toEqual(['textOnText'])
  })

  it('reads the lines of ONE wrapped name as one label, and lines of two names as two', () => {
    // recharts draws a wrapped category name as one <text> per line inside its tick's group.
    const tick = (x: number, lines: string[]) =>
      `<g class="recharts-layer recharts-cartesian-axis-tick-label"><g transform="translate(${x},30)">${lines
        .map((l, i) => `<text x="0" y="${10 + i * 13}" text-anchor="end" transform="rotate(-35)" ${FONT}>${l}</text>`)
        .join('')}</g></g>`
    const mark = '<rect x="10" y="10" width="10" height="20" fill="#36c"/>'
    const own = readLegibility(room(svg(tick(150, ['Student Assessments:', 'Post_Score']) + mark)))
    expect(own.findings).toEqual([])
    host?.remove()
    // The same two lines as two separate names: now one is printed on the other.
    const two = readLegibility(room(svg(tick(150, ['Student Assessments:']) + `<g class="recharts-layer recharts-cartesian-axis-tick-label"><g transform="translate(150,30)"><text x="0" y="23" text-anchor="end" transform="rotate(-35)" ${FONT}>Post_Score</text></g></g>` + mark)))
    expect(two.findings.map(f => f.kind)).toEqual(['textOnText'])
  })

  it('finds a label on a bar that is not its own; not one inside its own bar, nor a transparent hit area', () => {
    const foreign = readLegibility(room(svg(`<rect x="40" y="40" width="20" height="60" fill="#36c"/><text x="30" y="60" ${FONT}>Lincoln</text>`)))
    expect(foreign.findings.map(f => f.kind)).toEqual(['textOnMark'])
    host?.remove()
    const own = readLegibility(room(svg(`<rect x="40" y="40" width="80" height="30" fill="#36c"/><text x="45" y="60" ${FONT}>62.0</text>`)))
    expect(own.findings).toEqual([])
    host?.remove()
    const hit = readLegibility(room(svg(`<rect x="0" y="0" width="140" height="140" fill="transparent"/><rect x="200" y="40" width="20" height="60" fill="#36c"/><text x="30" y="60" ${FONT}>Lincoln</text>`)))
    expect(hit.marks).toBe(1)
    expect(hit.findings).toEqual([])
  })

  it('finds text cut off at the chart’s edge', () => {
    const r = readLegibility(room(svg(`<text x="270" y="60" ${FONT}>Washington</text><rect x="10" y="10" width="10" height="20" fill="#36c"/>`)))
    expect(r.findings.map(f => f.kind)).toEqual(['clipped'])
  })

  it('finds text drawn in a font the app does not bundle (the width table holds only in its own)', () => {
    const r = readLegibility(room(svg(`<text x="40" y="60" font-family="serif" font-size="12">62.0</text><rect x="10" y="100" width="10" height="20" fill="#36c"/>`)))
    expect(r.findings).toEqual([{ kind: 'font', what: '62.0', other: 'serif' }])
  })

  it('finds a legend over the chart’s text and one running past the room', () => {
    const chart = svg(`<text x="20" y="140" ${FONT}>Post_Score</text><rect x="10" y="10" width="10" height="20" fill="#36c"/>`)
    const legend = (style: string) =>
      `<div data-group-legend="" style="position:absolute;${style};display:flex;gap:12px;font-size:12px"><span><span style="display:inline-block;width:10px;height:10px;background:#36c"></span>Adams</span></div>`
    const over = readLegibility(room(chart + legend('left:10px;top:128px')))
    expect(over.findings.map(f => f.kind)).toContain('legendOnText')
    host?.remove()
    const past = readLegibility(room(chart + legend('left:380px;top:170px')))
    expect(past.findings.map(f => f.kind)).toContain('overflow')
  })

  it('finds text DRAWN small by a viewBox scaled to fit (#1932), whatever size it was set at', () => {
    const mark = '<rect x="10" y="10" width="10" height="20" fill="#36c"/>'
    // A 600-wide drawing in a 300-px box: every 12-px text is drawn at 6 px.
    const shrunk = readLegibility(room(svg(`<text x="40" y="60" ${FONT}>Lincoln</text>${mark}`, 'width="300" height="150" viewBox="0 0 600 300"')))
    expect(shrunk.findings).toEqual([{ kind: 'small', what: 'Lincoln', other: 'drawn at 6 px, set at 12', depth: 6 }])
    host?.remove()
    // Turned, it is the same size: the rotation does not hide it.
    const turned = readLegibility(room(svg(`<text x="80" y="200" transform="rotate(-35 80 200)" ${FONT}>Lincoln</text>${mark}`, 'width="300" height="150" viewBox="0 0 600 300"')))
    expect(turned.findings).toEqual([{ kind: 'small', what: 'Lincoln', other: 'drawn at 6 px, set at 12', depth: 6 }])
    host?.remove()
    // Shrunk by 0.88 (the dumbbell's 700 in a 618 Canvas): still a finding — 12 px drawn at 10.6
    // is above any absolute floor, so only the scale reading sees it.
    const canvas = readLegibility(room(svg(`<text x="40" y="60" ${FONT}>Lincoln</text>${mark}`, 'width="300" height="150" viewBox="0 0 340 170"')))
    expect(canvas.findings.map(f => f.kind)).toEqual(['small'])
    host?.remove()
    // Rounding is not a shrink (0.97); a drawing scaled UP is no finding.
    const rounding = readLegibility(room(svg(`<text x="40" y="60" ${FONT}>Lincoln</text>${mark}`, 'width="300" height="150" viewBox="0 0 309 154.5"')))
    expect(rounding.findings).toEqual([])
    host?.remove()
    const grown = readLegibility(room(svg(`<text x="10" y="40" font-family="Plus Jakarta Sans" font-size="8">n=12</text>${mark}`, 'width="300" height="150" viewBox="0 0 150 75"')))
    expect(grown.findings).toEqual([])
    host?.remove()
    // Unscaled: set at the floor passes, set below it does not.
    const atFloor = readLegibility(room(svg(`<text x="40" y="60" font-family="Plus Jakarta Sans" font-size="9">n=12</text>${mark}`)))
    expect(atFloor.findings).toEqual([])
    host?.remove()
    const below = readLegibility(room(svg(`<text x="40" y="60" font-family="Plus Jakarta Sans" font-size="8.8">n=12</text>${mark}`)))
    expect(below.findings).toEqual([{ kind: 'small', what: 'n=12', other: 'drawn at 8.8 px, set at 8.8', depth: 0.2 }])
  })

  it('finds a chart wider than the room it was given', () => {
    const r = readLegibility(room(svg(`<text x="20" y="60" ${FONT}>a</text><rect x="10" y="10" width="10" height="20" fill="#36c"/>`, 'width="460" height="150"')))
    expect(r.findings.map(f => f.kind)).toEqual(['overflow'])
  })
})

describe('readLegendEntries', () => {
  const pattern = (id: string, stroke: string) =>
    `<pattern id="${id}" width="6" height="6" patternUnits="userSpaceOnUse"><path d="M0 6 L6 0" stroke="${stroke}"/></pattern>`
  const swatch = (fill: string) => `<svg width="12" height="12"><rect width="12" height="12" fill="${fill}"/></svg>`

  it('reads two swatches drawn with equal patterns under different ids as ALIKE, and a different colour as distinct', () => {
    const defs = `<svg width="0" height="0"><defs>${pattern('p1', '#c00')}${pattern('p2', '#c00')}${pattern('p3', '#06c')}</defs></svg>`
    const legend = `<div data-group-legend=""><span>${swatch('url(#p1)')}<span>Adams</span></span><span>${swatch('url(#p2)')}<span>Brook</span></span><span>${swatch('url(#p3)')}<span>Cedar</span></span></div>`
    const entries = readLegendEntries(room(defs + legend))
    expect(entries.map(e => e.label)).toEqual(['Adams', 'Brook', 'Cedar'])
    expect(entries[0].drawing).toBe(entries[1].drawing)
    expect(entries[2].drawing).not.toBe(entries[0].drawing)
  })

  it('reads a recharts legend whose content the chart draws itself (QualBarChart’s grouped legend)', () => {
    const legend = `<div class="recharts-legend-wrapper"><div style="display:flex"><span><span style="display:inline-block;width:10px;height:10px;background:#36c"></span>Staff</span><span><span style="display:inline-block;width:10px;height:10px;background:#36c"></span>Visitor</span></div></div>`
    const entries = readLegendEntries(room(legend))
    expect(entries.map(e => e.label)).toEqual(['Staff', 'Visitor'])
    expect(entries[0].drawing).toBe(entries[1].drawing)
  })
})
