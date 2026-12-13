/**
 * #1917 — every chart image is drawn in the app's OWN font.
 *
 * html-to-image draws a capture as an SVG image: a separate document that sees none of the
 * page's `@font-face` rules. Every capture used to pass `skipFonts: true` — a 2026-02
 * workaround for a cross-origin Google Fonts stylesheet that crashed the capture; the fonts
 * have been self-hosted since (`index.css`) — so an exported figure fell back to the
 * system's sans-serif (DejaVu Sans on Linux), which is wider than Plus Jakarta Sans. Text a
 * chart had laid out to fit (`lib/chart-text-layout.ts` measures its widths on the app's
 * font) then wrapped or ran over in the export only: legend names broken mid-word in the
 * Canvas's Word images, a power note's last word on the next row's heading.
 *
 * `captureFontOptions()` hands a capture the app's own `@font-face` rules with each font file
 * inlined as a data URL. The rules are read from the page's own stylesheets, so the list
 * cannot drift from `index.css`, and every family is embedded whether or not the captured
 * node names it: html-to-image's own reader (`getFontEmbedCSS`) collects families from HTML
 * elements only, so it misses an SVG `<text>`'s `fontFamily` (the scatter matrix's mono
 * labels). The fonts are fetched once per session (same-origin: `/assets` in the packaged
 * app, which the CSP's `connect-src 'self'` allows).
 *
 * ⚠️ A failure to read or fetch them falls back to `skipFonts: true` — the export still
 * works, in the system font — and warns in the console; the next export tries again.
 *
 * Every html-to-image call site takes its options from here: `capture-fonts.test.ts` scans
 * `src/` for the calls and for a `skipFonts: true` literal.
 */

export type CaptureFontOptions = { fontEmbedCSS: string } | { skipFonts: true }

let pending: Promise<string> | null = null

/** Every `@font-face` rule the page's stylesheets hold, nested `@layer`/`@media` included. */
function fontFaceRules(doc: Document): CSSFontFaceRule[] {
  const out: CSSFontFaceRule[] = []
  const walk = (rules: CSSRuleList) => {
    for (const rule of Array.from(rules)) {
      if (rule instanceof CSSFontFaceRule) out.push(rule)
      else if ('cssRules' in rule) walk((rule as CSSGroupingRule).cssRules)
    }
  }
  for (const sheet of Array.from(doc.styleSheets)) {
    let rules: CSSRuleList
    try {
      rules = sheet.cssRules
    } catch {
      continue // a cross-origin sheet cannot be read; the app loads none
    }
    walk(rules)
  }
  return out
}

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result))
    reader.onerror = () => reject(reader.error)
    reader.readAsDataURL(blob)
  })
}

const URL_IN_CSS = /url\((["']?)([^"')]+)\1\)/g

/** One rule's text with each `url(…)` it names replaced by the file's bytes. */
async function inlineRule(rule: CSSFontFaceRule, doc: Document): Promise<string> {
  let css = rule.cssText
  const base = rule.parentStyleSheet?.href ?? doc.baseURI
  for (const match of Array.from(rule.cssText.matchAll(URL_IN_CSS))) {
    const url = match[2]
    if (url.startsWith('data:')) continue
    const href = new URL(url, base).href
    const res = await fetch(href)
    if (!res.ok) throw new Error(`${href} answered ${res.status}`)
    css = css.replace(match[0], `url("${await blobToDataUrl(await res.blob())}")`)
  }
  return css
}

async function embedAppFonts(doc: Document): Promise<string> {
  const rules = fontFaceRules(doc)
  return (await Promise.all(rules.map((r) => inlineRule(r, doc)))).join('\n')
}

/**
 * The font options for one html-to-image capture: the app's fonts embedded, or — when the
 * page holds no `@font-face` or they cannot be read — `skipFonts`, so the capture neither
 * fails nor searches the stylesheets itself.
 */
export async function captureFontOptions(doc: Document = document): Promise<CaptureFontOptions> {
  try {
    pending ??= embedAppFonts(doc)
    const css = await pending
    if (css) return { fontEmbedCSS: css }
    pending = null // nothing to embed yet: look again next time
  } catch (err) {
    pending = null
    console.warn(
      'Chart export: the app font could not be embedded, so this image uses the system font.',
      err,
    )
  }
  return { skipFonts: true }
}

/** Tests only: forget the fonts read so far. */
export function resetCaptureFontsForTests(): void {
  pending = null
}
