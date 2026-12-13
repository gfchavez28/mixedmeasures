/**
 * #1904 — the four coding pages' row menus speak one vocabulary in one order
 * (`lib/row-menu-vocabulary.ts`). Each page built its own menu and they drifted (*Quote Clip*
 * beside *Quote*, three spellings of a selection's merge, *Next* before *Previous*, copy in the
 * middle, *Save Excerpt*). A source scan, because three of the four menus live in pages too
 * heavy to render for every state; the observation's rendered order is pinned in
 * `ObservationWorkbench.test.tsx`.
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { stripComments } from '@/lib/strip-comments'
import { mergeSelectedLabel, ROW_MENU, ROW_MENU_ORDER, type RowMenuVerb } from './row-menu-vocabulary'

const MENUS = [
  'components/SegmentRow.tsx',
  'pages/DocumentCodingWorkbench.tsx',
  'pages/ObservationWorkbench.tsx',
  'components/TextCodingContextMenu.tsx',
]

/** The ROW menu of a file: the one `<ContextMenuContent>` block that offers *Apply Code*. */
function rowMenu(src: string): string[] {
  const blocks: string[] = []
  const re = /<ContextMenuContent[\s\S]*?<\/ContextMenuContent>/g
  for (const m of src.matchAll(re)) if (m[0].includes('ROW_MENU.applyCode')) blocks.push(m[0])
  return blocks
}

/** Where each shared verb first appears in a menu block (Quote and Unquote are one slot). */
function positions(block: string): Map<RowMenuVerb, number> {
  const out = new Map<RowMenuVerb, number>()
  for (const verb of ROW_MENU_ORDER) {
    const needles = verb === 'mergeSelected' ? ['mergeSelectedLabel(']
      : verb === 'quote' ? ['ROW_MENU.quote}', 'ROW_MENU.quote ', 'ROW_MENU.unquote'] : [`ROW_MENU.${verb}`]
    const at = needles.map(n => block.indexOf(n)).filter(i => i >= 0)
    if (at.length > 0) out.set(verb, Math.min(...at))
  }
  return out
}

/** A shared verb, or a retired spelling, written as a literal in a menu block. */
const RETIRED = ['Save Excerpt', 'Quote Clip', 'Unquote Clip', 'Merge Selected Clips']
function literals(block: string): string[] {
  const words = [...Object.values(ROW_MENU), ...RETIRED]
  const found: string[] = []
  for (const w of words) {
    const esc = w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    if (new RegExp(`>\\s*${esc}\\s*<|['"\`]${esc}['"\`]`).test(block)) found.push(w)
  }
  if (/Merge \{selectedCount\} Segments/.test(block)) found.push('Merge {n} Segments')
  return found
}

function outOfOrder(block: string): string[] {
  const at = positions(block)
  const present = ROW_MENU_ORDER.filter(v => at.has(v))
  const sorted = [...present].sort((a, b) => at.get(a)! - at.get(b)!)
  return sorted.join(' ') === present.join(' ') ? [] : sorted
}

describe('#1904 — one vocabulary, one order, on all four row menus', () => {
  for (const file of MENUS) {
    const path = join(__dirname, '..', file)
    const src = stripComments(readFileSync(path, 'utf8'), path)
    const blocks = rowMenu(src)

    it(`${file}: has exactly one row menu, which offers the shared verbs`, () => {
      expect(blocks).toHaveLength(1)
      const at = positions(blocks[0])
      for (const verb of ['applyCode', 'addNote', 'quote', 'copyAsQuote'] as const) {
        expect(at.has(verb), `${file} lists ${verb} from the module`).toBe(true)
      }
    })

    it(`${file}: writes no shared verb, and no retired spelling, as a literal`, () => {
      expect(literals(blocks[0])).toEqual([])
    })

    it(`${file}: lists the shared verbs in the module's order`, () => {
      expect(outOfOrder(blocks[0])).toEqual([])
    })
  }

  it('the checks fire (falsifiers): a literal, a retired spelling, and a swapped order', () => {
    const block = '<ContextMenuContent>{ROW_MENU.applyCode}<Item>Add Note</Item>{ROW_MENU.copyAsQuote}</ContextMenuContent>'
    expect(literals(block)).toEqual(['Add Note'])
    expect(literals('<X>{x ? \'Unquote Clip\' : \'Quote Clip\'}</X>')).toEqual(['Quote Clip', 'Unquote Clip'])
    expect(literals('<X>Merge {selectedCount} Segments</X>')).toEqual(['Merge {n} Segments'])
    expect(outOfOrder('{ROW_MENU.applyCode}{ROW_MENU.mergeWithNext}{ROW_MENU.mergeWithPrevious}')).not.toEqual([])
    expect(outOfOrder('{ROW_MENU.applyCode}{ROW_MENU.copyAsQuote}{ROW_MENU.addNote}')).not.toEqual([])
    expect(outOfOrder('{ROW_MENU.applyCode}{ROW_MENU.addNote}{x ? ROW_MENU.unquote : ROW_MENU.quote}{ROW_MENU.copyText}')).toEqual([])
  })

  it('a selection’s merge says its count once there is one', () => {
    expect(mergeSelectedLabel(2, 'segments')).toBe('Merge Selected (2 segments)')
    expect(mergeSelectedLabel(3, 'clips')).toBe('Merge Selected (3 clips)')
    expect(mergeSelectedLabel(1, 'clips')).toBe('Merge Selected Clips')
  })
})
