/**
 * #1780 (CB-8) — code text shows the characters as typed.
 *
 * The code font, JetBrains Mono, joins `==`, `!=`, `<=`, `>=` into one glyph
 * (≡ ≠ ≤ ≥) through its contextual alternates, so the computed-variable help —
 * whose whole job is to say what to type — showed symbols nobody can type.
 * `index.css` turns ligatures off for code elements and the `font-mono` utility.
 *
 * ⚠️ TECHNIQUE only: jsdom applies no stylesheet and draws no glyphs. Whether the
 * font still joins the pairs is a live check (computed style + a screenshot).
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { stripComments } from './strip-comments'

// The house stripper (strip-comments.test.ts fails a hand-rolled one); CSS block comments
// are `/* … */` to TypeScript's scanner too. The self-check below proves it left the rules.
const cssPath = join(__dirname, '..', 'index.css')
const css = stripComments(readFileSync(cssPath, 'utf8'), cssPath)

/** Every `selector { body }` block, flattened (nested `@layer` blocks included). */
function rules(source: string): { selectors: string[]; body: string }[] {
  const out: { selectors: string[]; body: string }[] = []
  for (const m of source.matchAll(/([^{};]+)\{([^{}]*)\}/g)) {
    out.push({ selectors: m[1].split(',').map((s) => s.trim()), body: m[2] })
  }
  return out
}

describe('#1780 — no ligatures in code text', () => {
  it('the code font is still one that HAS them (else this rule is moot, and says so)', () => {
    expect(css).toMatch(/--font-mono:\s*"JetBrains Mono"/)
  })

  it('code elements and the font-mono utility turn ligatures off', () => {
    const found = rules(css).filter((r) => /font-variant-ligatures:\s*none/.test(r.body))
    expect(found.length).toBeGreaterThan(0)
    const selectors = new Set(found.flatMap((r) => r.selectors))
    for (const s of ['code', 'kbd', 'samp', 'pre', '.font-mono']) expect(selectors).toContain(s)
  })

  it('the parser can see a rule at all (self-check: it finds the font faces)', () => {
    expect(rules(css).filter((r) => r.selectors.includes('@font-face')).length).toBeGreaterThanOrEqual(4)
  })
})
