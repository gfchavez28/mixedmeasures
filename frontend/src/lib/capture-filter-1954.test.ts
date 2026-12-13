/**
 * #1954 — what an exported image leaves out is ONE rule, `capture-expand.ts::keepInCapture`.
 *
 * The page's exports (`lib/chart-export.tsx`) had their own filter, `!node.dataset.excludeExport`,
 * which tests the attribute's VALUE for truth: an element marked `data-exclude-export=""` has the
 * value `""`, so it was KEPT. The codebook map marks its zoom toolbar and hint text that way, and
 * both printed in *Export tree as PNG* (seen 2026-12-12b on the bundled example; the pictures are in
 * the internal design notes, git-ignored). The Canvas capture already used `keepInCapture`
 * (#1899), which asks whether the attribute is PRESENT.
 *
 * Three halves: the rule (every value form is left out); the page's PNG and SVG hand html-to-image
 * that rule; and every html-to-image call in the source passes it, so a new capture cannot bring a
 * second rule back.
 */
import { readFileSync } from 'node:fs'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { sourceFiles, srcRel, SOURCE_SCAN_TIMEOUT_MS } from '@/test-support/source-tree'
import { stripComments } from './strip-comments'

vi.mock('html-to-image', () => ({
  toPng: vi.fn(async () => 'data:image/png;base64,AA'),
  toSvg: vi.fn(async () => 'data:image/svg+xml;base64,AA'),
}))
vi.mock('./capture-fonts', () => ({ captureFontOptions: async () => ({ skipFonts: true }) }))

import { toPng, toSvg } from 'html-to-image'
import { keepInCapture } from './capture-expand'
import { exportAsPng, exportAsSvg } from './chart-export'

type Filter = (node: Node) => boolean

function marked(value: string): HTMLElement {
  const el = document.createElement('div')
  el.setAttribute('data-exclude-export', value)
  return el
}

describe('keepInCapture — the one rule (#1954)', () => {
  it('leaves out an element carrying data-exclude-export, whatever its value', () => {
    expect(keepInCapture(marked(''))).toBe(false) // the codebook map's toolbar and hint (#1954)
    expect(keepInCapture(marked('true'))).toBe(false) // a bare attribute, as React writes it
  })

  it('keeps everything else: an unmarked element, another data attribute, text', () => {
    const other = document.createElement('div')
    other.setAttribute('data-exclude-something', '')
    expect(keepInCapture(document.createElement('div'))).toBe(true)
    expect(keepInCapture(other)).toBe(true)
    expect(keepInCapture(document.createTextNode('Scroll to zoom'))).toBe(true)
  })
})

describe("the page's PNG and SVG exports hand html-to-image that rule (#1954)", () => {
  let root: HTMLElement
  let toolbar: HTMLElement
  let tree: HTMLElement

  beforeEach(() => {
    vi.mocked(toPng).mockClear()
    vi.mocked(toSvg).mockClear()
    // A captured element shaped like the codebook map: the drawing, and an overlay marked "".
    root = document.createElement('div')
    toolbar = marked('')
    tree = document.createElement('div')
    root.append(tree, toolbar)
    document.body.append(root)
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
    // jsdom has no canvas: answer the PNG path's "is canvas read-back blocked?" probe with its red pixel.
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(
      () => ({ fillStyle: '', fillRect: () => {}, getImageData: () => ({ data: [255, 0, 0, 255] }) }) as never,
    )
  })

  afterEach(() => {
    root.remove()
    vi.restoreAllMocks()
  })

  it('PNG: the marked overlay is left out, the drawing kept', async () => {
    await exportAsPng(root, 'codebook-tree')
    expect(toPng).toHaveBeenCalledTimes(1)
    const filter = (vi.mocked(toPng).mock.calls[0][1] as { filter: Filter }).filter
    expect(filter).toBe(keepInCapture)
    expect(filter(toolbar)).toBe(false)
    expect(filter(tree)).toBe(true)
  })

  it('SVG: the marked overlay is left out, the drawing kept', async () => {
    await exportAsSvg(root, 'chart')
    expect(toSvg).toHaveBeenCalledTimes(1)
    const filter = (vi.mocked(toSvg).mock.calls[0][1] as { filter: Filter }).filter
    expect(filter).toBe(keepInCapture)
    expect(filter(toolbar)).toBe(false)
    expect(filter(tree)).toBe(true)
  })
})

// ── Every capture uses it ─────────────────────────────────────────────────────

/** html-to-image's drawing calls (the same list as `capture-fonts.test.ts`). */
const CAPTURE_CALL = /\bto(?:Png|Svg|Jpeg|Blob|Canvas|PixelData)\(/g

describe('every html-to-image capture passes filter: keepInCapture (#1954)', () => {
  const files = sourceFiles({
    ext: 'both',
    floor: 300,
    sentinels: ['lib/chart-export.tsx', 'lib/canvas-export.ts', 'lib/capture-expand.ts'],
  })
  const capturing = files
    .map((abs) => ({ rel: srcRel(abs), code: stripComments(readFileSync(abs, 'utf8'), abs) }))
    .filter((f) => /from 'html-to-image'|import\('html-to-image'\)/.test(f.code))

  it('finds the capture sites it polices', { timeout: SOURCE_SCAN_TIMEOUT_MS }, () => {
    // Population self-check: a scan that finds no call passes vacuously.
    expect(capturing.map((f) => f.rel).sort()).toEqual(['lib/canvas-export.ts', 'lib/chart-export.tsx'])
    const calls = capturing.reduce((n, f) => n + (f.code.match(CAPTURE_CALL)?.length ?? 0), 0)
    expect(calls).toBe(4)
  })

  it('each call passes keepInCapture, and no file reads the mark any other way', { timeout: SOURCE_SCAN_TIMEOUT_MS }, () => {
    const offenders: string[] = []
    for (const f of capturing) {
      for (const m of f.code.matchAll(CAPTURE_CALL)) {
        const call = f.code.slice(m.index, f.code.indexOf(')', f.code.indexOf('}', m.index)) + 1)
        if (!/\bfilter\s*:\s*keepInCapture\b/.test(call)) {
          offenders.push(`${f.rel}: ${call.replace(/\s+/g, ' ').slice(0, 120)}`)
        }
      }
    }
    expect(offenders).toEqual([])

    // A second reader of the mark is a second rule: only keepInCapture reads it.
    const readers = files
      .filter((abs) => srcRel(abs) !== 'lib/capture-expand.ts')
      .filter((abs) => /\bexcludeExport\b|['"]data-exclude-export['"]/.test(stripComments(readFileSync(abs, 'utf8'), abs)))
      .map(srcRel)
    expect(readers).toEqual([])
  })
})
