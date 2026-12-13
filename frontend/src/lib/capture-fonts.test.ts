/**
 * #1917 — an exported chart is drawn in the app's own font.
 *
 * jsdom's CSSOM keeps only `font-family` of an `@font-face` (it drops `src`, the weight range and
 * `unicode-range`), so these tests hand `captureFontOptions` a document whose rules carry the text
 * Chrome serialises. Whether the embedded font is what an exported IMAGE draws is a browser fact,
 * measured live (the internal design notes, git-ignored).
 */
import { readFileSync } from 'node:fs'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { captureFontOptions, resetCaptureFontsForTests } from './capture-fonts'
import { sourceFiles, srcRel, SOURCE_SCAN_TIMEOUT_MS } from '@/test-support/source-tree'
import { stripComments } from './strip-comments'

const BYTES = 'wOF2-fake-font'
const BASE64 = btoa(BYTES)

/** An object that IS a `CSSFontFaceRule` to `instanceof`, carrying Chrome's serialisation. */
function fontRule(cssText: string, href: string | null): CSSFontFaceRule {
  const rule = Object.create(CSSFontFaceRule.prototype) as CSSFontFaceRule
  Object.defineProperty(rule, 'cssText', { value: cssText })
  Object.defineProperty(rule, 'parentStyleSheet', { value: { href } })
  return rule
}

const JAKARTA = (url: string) =>
  `@font-face { font-family: "Plus Jakarta Sans"; font-style: normal; font-weight: 300 700; `
  + `font-display: swap; src: url("${url}") format("woff2"); unicode-range: U+0000-00FF; }`
const MONO = (url: string) =>
  `@font-face { font-family: "JetBrains Mono"; font-weight: 400 500; src: url(${url}) format("woff2"); }`

interface FakeSheet { href: string | null; rules: unknown[] | 'cross-origin' }

function fakeDoc(sheets: FakeSheet[], baseURI = 'http://127.0.0.1:8000/projects/1/canvas'): Document {
  return {
    baseURI,
    styleSheets: sheets.map((s) => ({
      href: s.href,
      get cssRules() {
        if (s.rules === 'cross-origin') throw new DOMException('cannot read', 'SecurityError')
        return s.rules
      },
    })),
  } as unknown as Document
}

const fetchMock = vi.fn()

beforeEach(() => {
  resetCaptureFontsForTests()
  fetchMock.mockReset()
  fetchMock.mockImplementation(async () => ({
    ok: true,
    status: 200,
    blob: async () => new Blob([BYTES], { type: 'font/woff2' }),
  }))
  vi.stubGlobal('fetch', fetchMock)
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('captureFontOptions (#1917)', () => {
  it('embeds every @font-face with its file inlined, each url resolved against its own sheet', async () => {
    const doc = fakeDoc([
      // the packaged app: a built stylesheet, its url relative to the sheet
      { href: 'http://127.0.0.1:8000/assets/index-abc.css', rules: [fontRule(JAKARTA('./jakarta-latin.woff2'), 'http://127.0.0.1:8000/assets/index-abc.css')] },
      // Vite dev: an injected <style> (no href), the rule inside a layer — resolved against the page
      { href: null, rules: [{ cssRules: [fontRule(MONO('/src/assets/fonts/mono.woff2'), null)] }] },
    ])

    const options = await captureFontOptions(doc)

    expect(fetchMock.mock.calls.map((c) => c[0])).toEqual([
      'http://127.0.0.1:8000/assets/jakarta-latin.woff2',
      'http://127.0.0.1:8000/src/assets/fonts/mono.woff2',
    ])
    expect(options).not.toHaveProperty('skipFonts')
    const css = (options as { fontEmbedCSS: string }).fontEmbedCSS
    expect(css).toContain('font-family: "Plus Jakarta Sans"')
    expect(css).toContain('font-family: "JetBrains Mono"')
    expect(css).toContain('font-weight: 300 700')
    expect(css).toContain('unicode-range: U+0000-00FF')
    expect(css.match(new RegExp(`url\\("data:font/woff2;base64,${BASE64}"\\) format\\("woff2"\\)`, 'g'))).toHaveLength(2)
    expect(css).not.toMatch(/jakarta-latin\.woff2|mono\.woff2/)
  })

  it('reads the fonts once a session, however many images an export captures', async () => {
    const doc = fakeDoc([{ href: null, rules: [fontRule(JAKARTA('/a.woff2'), null), fontRule(MONO('/b.woff2'), null)] }])

    const first = await captureFontOptions(doc)
    const again = await captureFontOptions(doc)

    expect(fetchMock).toHaveBeenCalledTimes(2) // two files, once each
    expect(again).toEqual(first)
  })

  it('passes over a stylesheet it cannot read, and embeds the rest', async () => {
    const doc = fakeDoc([
      { href: 'https://elsewhere.example/x.css', rules: 'cross-origin' },
      { href: null, rules: [fontRule(JAKARTA('/a.woff2'), null)] },
    ])

    const options = await captureFontOptions(doc)

    expect((options as { fontEmbedCSS: string }).fontEmbedCSS).toContain('Plus Jakarta Sans')
  })

  it('a page with no @font-face captures with skipFonts — and looks again next time', async () => {
    const empty = fakeDoc([{ href: null, rules: [] }])
    expect(await captureFontOptions(empty)).toEqual({ skipFonts: true })

    const withFonts = fakeDoc([{ href: null, rules: [fontRule(JAKARTA('/a.woff2'), null)] }])
    expect(await captureFontOptions(withFonts)).toHaveProperty('fontEmbedCSS')
  })

  it('a font that cannot be fetched falls back to the system font, says so, and the next export retries', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    fetchMock.mockImplementationOnce(async () => ({ ok: false, status: 404, blob: async () => new Blob() }))
    const doc = fakeDoc([{ href: null, rules: [fontRule(JAKARTA('/gone.woff2'), null)] }])

    expect(await captureFontOptions(doc)).toEqual({ skipFonts: true })
    expect(warn).toHaveBeenCalledTimes(1)
    expect(String(warn.mock.calls[0][0])).toMatch(/system font/)

    expect(await captureFontOptions(doc)).toHaveProperty('fontEmbedCSS')
  })

  it('a data: url already inline is kept as it is', async () => {
    const inline = 'data:font/woff2;base64,AAAA'
    const doc = fakeDoc([{ href: null, rules: [fontRule(JAKARTA(inline), null)] }])

    const css = ((await captureFontOptions(doc)) as { fontEmbedCSS: string }).fontEmbedCSS

    expect(fetchMock).not.toHaveBeenCalled()
    expect(css).toContain(inline)
  })
})

// ── Every capture takes its fonts from here ──────────────────────────────────

/** html-to-image's drawing calls. */
const CAPTURE_CALL = /\bto(?:Png|Svg|Jpeg|Blob|Canvas|PixelData)\(/g

describe('every html-to-image capture embeds the app font (#1917)', () => {
  const files = sourceFiles({
    ext: 'both',
    floor: 300,
    sentinels: ['lib/chart-export.tsx', 'lib/canvas-export.ts', 'lib/capture-fonts.ts'],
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

  it('each call spreads captureFontOptions, and no file skips fonts by hand', { timeout: SOURCE_SCAN_TIMEOUT_MS }, () => {
    const offenders: string[] = []
    for (const f of capturing) {
      for (const m of f.code.matchAll(CAPTURE_CALL)) {
        const call = f.code.slice(m.index, f.code.indexOf(')', f.code.indexOf('}', m.index)) + 1)
        const spreads = /\.\.\.\(await captureFontOptions\(\)\)/.test(call)
          || (/\.\.\.fontOptions\b/.test(call) && /const fontOptions = await captureFontOptions\(\)/.test(f.code))
        if (!spreads) offenders.push(`${f.rel}: ${call.replace(/\s+/g, ' ').slice(0, 120)}`)
      }
    }
    expect(offenders).toEqual([])

    const handSkips = files
      .filter((abs) => srcRel(abs) !== 'lib/capture-fonts.ts')
      .filter((abs) => /skipFonts\s*:\s*true/.test(stripComments(readFileSync(abs, 'utf8'), abs)))
      .map(srcRel)
    expect(handSkips).toEqual([])
  })
})
