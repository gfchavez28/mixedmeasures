/**
 * #1992 — a table cell's selection and focus marks are INSET, and they read.
 *
 * Chrome paints no OUTSET box-shadow on a cell of a `border-collapse: collapse`
 * table (measured on the Data grid, 2026-12-13d: the computed `box-shadow` held
 * the 2-px ring and nothing was drawn; with the table set to `separate` the same
 * ring appeared). The Data grid's selected cell (`ring-2 ring-ring/50`) and its
 * keyboard focus (`FOCUS_RING`) were both that shape, so neither showed.
 *
 * jsdom paints nothing, so this file pins what source can: (1) the two
 * table-cell recipes are inset only, (2) each ring clears 3:1 against the
 * surface band it sits beside, in both themes — that band is what keeps the ring
 * readable over the grid's blue numeric gradient, against which no single blue
 * or green clears 3:1 — and (3) no table cell in `src/` carries an outset ring
 * class. The picture is the evidence for the rest:
 * the internal design notes (the 1992 screenshots, both themes,
 * the darkest gradient step).
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { contrast, readToken } from './contrast'
import { stripComments } from './strip-comments'
import { FOCUS_RING_TABLE_CELL, SELECTED_TABLE_CELL } from './selection'
import { sourceFiles } from '@/test-support/source-tree'

const CSS = readFileSync(join(__dirname, '..', 'index.css'), 'utf-8')

/** `inset_0_0_0_2px_hsl(var(--mm-blue-fill))` → { inset, width, token }. */
function shadows(recipe: string): Array<{ inset: boolean; width: number; token: string }> {
  const body = recipe.match(/shadow-\[(.*)\]$/)?.[1]
  if (!body) throw new Error(`no shadow-[…] value in ${recipe}`)
  return body.split(',inset').map((part, i) => (i === 0 ? part : `inset${part}`)).map(part => {
    const m = part.match(/^(inset_)?0_0_0_(\d+)px_hsl\(var\((--mm-[\w-]+)\)\)$/)
    if (!m) throw new Error(`cannot read shadow "${part}" in ${recipe}`)
    return { inset: !!m[1], width: Number(m[2]), token: m[3] }
  })
}

describe('#1992 — the table-cell rings', () => {
  const recipes = {
    SELECTED_TABLE_CELL,
    FOCUS_RING_TABLE_CELL: FOCUS_RING_TABLE_CELL.split(' ').find(c => c.startsWith('focus-visible:shadow-'))!.replace(/^focus-visible:/, ''),
  }

  it('the focus recipe is keyed on :focus-visible and turns the browser outline off', () => {
    expect(FOCUS_RING_TABLE_CELL.split(' ')).toEqual([
      'focus-visible:outline-none',
      expect.stringMatching(/^focus-visible:shadow-\[/),
    ])
  })

  for (const [name, recipe] of Object.entries(recipes)) {
    it(`${name} is INSET only: a ring, then a surface band inside it`, () => {
      const s = shadows(recipe)
      expect(s.every(x => x.inset)).toBe(true)
      expect(s).toHaveLength(2)
      expect(s[0].width).toBe(2)
      expect(s[1]).toEqual({ inset: true, width: 3, token: '--mm-surface' })
    })

    for (const theme of ['light', 'dark'] as const) {
      it(`${name}'s ring clears 3:1 against the surface band beside it (${theme})`, () => {
        const [ring, band] = shadows(recipe)
        // `readToken` takes the name without its leading `--`.
        const bare = (t: string) => t.replace(/^--/, '')
        const ratio = contrast(readToken(CSS, theme, bare(ring.token)), readToken(CSS, theme, bare(band.token)))
        expect(ratio, `${ring.token} on ${band.token}, ${theme}`).toBeGreaterThanOrEqual(3)
      })
    }
  }

  it('selection is the BLUE role and focus the GREEN one', () => {
    expect(shadows(recipes.SELECTED_TABLE_CELL)[0].token).toBe('--mm-blue-fill')
    expect(shadows(recipes.FOCUS_RING_TABLE_CELL)[0].token).toBe('--mm-green-fill')
  })
})

describe('#1992 — no table cell carries an OUTSET ring', () => {
  const OUTSET_RING = /(?<![\w-])(?:[\w-]+:)*(?:ring-\d|ring-\[|ring-ring|ring-offset)/
  /** Every `<td …>` / `<th …>` opening tag, read to its `>` outside braces. */
  function cellTags(src: string): string[] {
    const tags: string[] = []
    for (const m of src.matchAll(/<(td|th)\b/g)) {
      let i = m.index! + m[0].length
      let depth = 0
      for (; i < src.length; i++) {
        const ch = src[i]
        if (ch === '{') depth++
        else if (ch === '}') depth--
        else if (ch === '>' && depth === 0) break
      }
      tags.push(src.slice(m.index!, i))
    }
    return tags
  }

  const files = sourceFiles({ ext: 'tsx', floor: 100 })
  const scanned = files.map(abs => ({ rel: relative(join(__dirname, '..'), abs), src: stripComments(readFileSync(abs, 'utf-8')) }))

  it('the scan reaches the Data grid’s six display cells (its population)', () => {
    const editable = scanned.find(f => f.rel.endsWith('components/EditableCell.tsx'))!
    const focusable = cellTags(editable.src).filter(t => /\{\.\.\.navProps\}/.test(t))
    expect(focusable).toHaveLength(6)
    for (const tag of focusable) expect(tag).toMatch(/\$\{selectionRing\}\$\{focusRing\}/)
  })

  it('no `<td>`/`<th>` tag names an outset ring class, and EditableCell builds its rings from the inset recipes', () => {
    const offenders: string[] = []
    let total = 0
    for (const { rel, src } of scanned) {
      for (const tag of cellTags(src)) {
        total++
        if (OUTSET_RING.test(tag) && !/ring-inset/.test(tag)) offenders.push(`${rel}: ${tag.replace(/\s+/g, ' ').slice(0, 120)}`)
      }
    }
    expect(total, 'the scan found no table cells at all — it is blind').toBeGreaterThan(50)
    expect(offenders).toEqual([])
    const editable = scanned.find(f => f.rel.endsWith('components/EditableCell.tsx'))!.src
    expect(editable).toMatch(/const selectionRing = isSelected && !isEditing \? ` \$\{SELECTED_TABLE_CELL\}` : ''/)
    expect(editable).toMatch(/const focusRing = ` \$\{FOCUS_RING_TABLE_CELL\}`/)
    expect(editable).not.toMatch(/\bFOCUS_RING\b(?!_TABLE_CELL)/)
  })

  it('the predicate fires on the shapes it exists for (falsifier)', () => {
    expect(OUTSET_RING.test('<td className="px-3 ring-2 ring-ring/50"')).toBe(true)
    expect(OUTSET_RING.test('<td className="focus-visible:ring-2 focus-visible:ring-offset-1"')).toBe(true)
    expect(OUTSET_RING.test('<td className={`x ${FOCUS_RING}`}')).toBe(false) // a variable: the EditableCell check covers it
    expect(OUTSET_RING.test('<td className="hover:ring-1 hover:ring-mm-blue hover:ring-inset"')).toBe(true) // excused by ring-inset in the tag
  })
})
