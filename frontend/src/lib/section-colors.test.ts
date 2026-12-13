/**
 * #1902 (d) — one set of workspace colours for the rail, the Memos and Notes
 * filter chips and the per-memo tags (decided on pictures 2026-12-11d).
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { stripComments } from '@/lib/strip-comments'
import { ENTITY_TYPE_COLORS, ENTITY_TYPE_LABELS, FILTER_CHIPS, entityTypeHexColor } from '@/lib/memo-constants'
import {
  ENTITY_SECTION, NEUTRAL_CHIP, NEUTRAL_HEX, SECTION_CHIP, SECTION_HEX, SECTION_TAG,
  entityChipColors, type Section,
} from './section-colors'

const HUE: Record<Section, string> = {
  conversations: 'green', datasets: 'orange', documents: 'purple', observations: 'teal', analysis: 'blue',
}
const read = (rel: string) => stripComments(readFileSync(join(__dirname, '..', rel), 'utf8'), rel.split('/').pop())

describe('#1902 (d) — every memo and note type has a workspace, or none on purpose', () => {
  it('names every entity type the labels name (a new type fails here until placed)', () => {
    for (const type of Object.keys(ENTITY_TYPE_LABELS)) {
      expect(type in ENTITY_SECTION, `${type} has no entry in ENTITY_SECTION`).toBe(true)
    }
    // …and every filter chip but "All".
    for (const chip of FILTER_CHIPS.filter(c => c.value !== 'all')) {
      expect(chip.value in ENTITY_SECTION, chip.value).toBe(true)
    }
  })

  it('a workspace type takes its workspace colour; the others are neutral', () => {
    expect(entityChipColors('conversation')).toBe(SECTION_CHIP.conversations)
    expect(entityChipColors('observation')).toBe(SECTION_CHIP.observations)
    expect(entityChipColors('comment')).toBe(SECTION_CHIP.datasets)
    for (const type of ['project', 'code', 'code_category', 'canvas']) {
      expect(entityChipColors(type), type).toBe(NEUTRAL_CHIP)
      expect(entityTypeHexColor(type), type).toBe(NEUTRAL_HEX)
    }
    expect(ENTITY_TYPE_COLORS.document).toEqual(SECTION_TAG.documents)
  })
})

describe('#1902 (d) — each workspace is drawn in its own colour, readably', () => {
  it.each(Object.entries(HUE) as [Section, string][])('%s is %s, and no other hue', (section, hue) => {
    const classes = [SECTION_CHIP[section].active, SECTION_CHIP[section].inactive, SECTION_TAG[section].bg, SECTION_TAG[section].text].join(' ')
    for (const other of Object.values(HUE).filter(h => h !== hue)) {
      expect(classes, `${section} must not use ${other}`).not.toMatch(new RegExp(`mm-${other}\\b|--mm-${other}\\)`))
    }
    // §3c (#1009): a selected chip is the fill token with its on-fill text.
    expect(SECTION_CHIP[section].active).toBe(`bg-mm-${hue}-fill text-mm-on-fill`)
    expect(SECTION_TAG[section].text).toBe(`text-mm-${hue}-text`)
  })

  it('the hex the focus pill needs IS the light theme\'s accent token', () => {
    const css = readFileSync(join(__dirname, '..', 'index.css'), 'utf8')
    const hsl = (name: string) => {
      const m = css.match(new RegExp(`--mm-${name}:\\s*(\\d+)\\s+(\\d+)%\\s+(\\d+)%`))
      expect(m, `--mm-${name} not found in index.css`).not.toBeNull()
      const [h, s, l] = [Number(m![1]), Number(m![2]) / 100, Number(m![3]) / 100]
      const k = (n: number) => (n + h / 30) % 12
      const a = s * Math.min(l, 1 - l)
      const f = (n: number) => l - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)))
      return '#' + [f(0), f(8), f(4)].map(x => Math.round(x * 255).toString(16).padStart(2, '0')).join('')
    }
    for (const [section, hue] of Object.entries(HUE) as [Section, string][]) {
      expect(SECTION_HEX[section], section).toBe(hsl(hue))
    }
  })
})

describe('#1902 (d) — the rail and both panels read the one module', () => {
  it('the rail\'s workspace tabs take their colour from SECTION_TAG', () => {
    const rail = read('components/TopRail.tsx')
    for (const section of Object.keys(HUE)) expect(rail).toContain(`SECTION_TAG.${section}.text`)
    expect(rail).not.toMatch(/accent: 'text-mm-(green|orange|purple|teal|blue)-text'/)
  })

  it.each(['components/MemosPanelContent.tsx', 'components/AllNotesPanel.tsx', 'lib/memo-constants.ts'])(
    '%s holds no palette of its own and no white on a raw colour',
    (file) => {
      const src = read(file)
      expect(src).not.toMatch(/text-white/)
      expect(src).not.toMatch(/\b(bg|text)-(teal|sky|rose|indigo|violet|cyan|emerald|amber|purple|orange)-\d{2,3}\b/)
    },
  )
})
