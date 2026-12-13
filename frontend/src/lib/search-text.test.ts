/**
 * #1920 — the snippet and the highlight fold spacing exactly as the server's answer
 * search does, so an answer found across a line break shows its match, marked.
 */
import { describe, expect, it } from 'vitest'
import { foldQuotes, foldSpacing, highlightParts, QUOTE_MARKS, searchSnippet } from './search-text'

// The SAME written ranges as `backend/tests/test_text_search_1920.py::SPACING_RANGES`
// — Python's `str.isspace`: Unicode White_Space plus U+001C–U+001F.
const SPACING_RANGES: Array<[number, number]> = [
  [0x09, 0x0d], [0x1c, 0x20], [0x85, 0x85], [0xa0, 0xa0], [0x1680, 0x1680],
  [0x2000, 0x200a], [0x2028, 0x2029], [0x202f, 0x202f], [0x205f, 0x205f], [0x3000, 0x3000],
]
const SPACING = SPACING_RANGES.flatMap(([lo, hi]) =>
  Array.from({ length: hi - lo + 1 }, (_, i) => String.fromCodePoint(lo + i)))

describe('foldSpacing', () => {
  it('folds exactly the listed 29 characters', () => {
    expect(SPACING).toHaveLength(29)
    const folded: string[] = []
    for (let c = 0; c <= 0xffff; c++) {
      const ch = String.fromCodePoint(c)
      if (foldSpacing(`a${ch}b`) === 'a b') folded.push(ch)
    }
    expect(folded).toEqual(SPACING)
  })

  it('leaves look-alikes alone, at the ends too (no `.trim()`, which strips U+FEFF)', () => {
    expect(foldSpacing('a​b')).toBe('a​b')
    expect(foldSpacing('﻿a﻿')).toBe('﻿a﻿')
  })

  it('folds runs and trims', () => {
    expect(foldSpacing('  The program.\n\nThe staff \t ')).toBe('The program. The staff')
  })
})

// An answer whose match lies past the snippet's opening, across a blank line.
const LONG =
  'We met every Tuesday for most of the year, and the early sessions were mostly about ' +
  'getting to know each other and the program.\n\nThe staff were helpful and kind every week.'

describe('searchSnippet', () => {
  it('🔴 finds a match that crosses a line break, and cuts around it', () => {
    const snippet = searchSnippet(LONG, 'the program. The staff')
    expect(snippet).toContain('the program. The staff')
    expect(snippet.startsWith('...')).toBe(true)
  })

  it('a term with outer spacing finds it too', () => {
    expect(searchSnippet(LONG, '  program.  The staff ')).toContain('program. The staff')
  })

  it('positive control: a match inside one line, unchanged', () => {
    expect(searchSnippet(LONG, 'helpful and kind')).toContain('helpful and kind')
  })

  it('no match: the opening of the folded answer', () => {
    expect(searchSnippet('short\nanswer', 'absent')).toBe('short answer')
  })
})

describe('highlightParts', () => {
  it('🔴 marks a phrase that crosses a line break', () => {
    const parts = highlightParts('about the program.\n\nThe staff were', 'program. the STAFF')
    expect(parts.filter(p => p.match).map(p => p.text)).toEqual(['program. The staff'])
  })

  it('marks every occurrence, case-insensitively', () => {
    const parts = highlightParts('Kind and kind', 'kind')
    expect(parts).toEqual([
      { text: 'Kind', match: true }, { text: ' and ', match: false }, { text: 'kind', match: true },
    ])
  })

  it('a term under two characters marks nothing', () => {
    expect(highlightParts('a b', 'a')).toEqual([{ text: 'a b', match: false }])
  })

  it('pattern characters in the term are literal', () => {
    const parts = highlightParts('Over 50% (most) agreed', '50% (most)')
    expect(parts.filter(p => p.match).map(p => p.text)).toEqual(['50% (most)'])
  })
})

/**
 * #1941 — a typed ' or " finds the typographic marks Word and phones write, and the
 * line still DRAWS the answer's own marks: they are visible, and they are the
 * respondent's words.
 */
// The SAME written list as `backend/tests/test_text_search_quotes_1941.py::QUOTE_MARKS`.
const WRITTEN_MARKS: Record<string, number[]> = {
  "'": [0x0060, 0x00b4, 0x02bc, 0x2018, 0x2019, 0x201a, 0x201b, 0x2032],
  '"': [0x201c, 0x201d, 0x201e, 0x201f, 0x2033],
}
// Row R11 of `/ux-audit`'s text-shapes fixture, verbatim.
const R11 = 'She said “it’s fine to leave early” and the facilitator didn’t mind.'

describe('foldQuotes', () => {
  it('folds exactly the written list, each to its keyboard mark, and nothing else', () => {
    const folded: Record<string, number[]> = { "'": [], '"': [] }
    for (let c = 0; c <= 0xffff; c++) {
      const ch = String.fromCodePoint(c)
      if (ch === "'" || ch === '"') continue
      const out = foldQuotes(`a${ch}b`)
      if (out === "a'b" || out === 'a"b') folded[out[1]].push(c)
    }
    expect(folded).toEqual(WRITTEN_MARKS)
    expect(Object.values(QUOTE_MARKS).join('')).toHaveLength(13)
  })

  it('keeps the length, so an index found in the folded text is one in the shown text', () => {
    expect(foldQuotes(R11)).toHaveLength(R11.length)
    expect(foldQuotes(R11)).toBe('She said "it\'s fine to leave early" and the facilitator didn\'t mind.')
  })
})

describe('a typed quote mark (#1941)', () => {
  it('🔴 the snippet finds a typed phrase in a curly answer and keeps the curly marks', () => {
    const long = 'A long opening sentence that pushes the match well past the snippet start. ' + R11
    const snippet = searchSnippet(long, "didn't mind")
    expect(snippet).toContain('didn’t mind')
    expect(snippet.startsWith('...')).toBe(true)
  })

  it('🔴 the highlight marks the answer’s own marks for a typed term', () => {
    const parts = highlightParts(R11, '"it\'s fine to leave early"')
    expect(parts.filter(p => p.match).map(p => p.text)).toEqual(['“it’s fine to leave early”'])
    expect(parts.map(p => p.text).join('')).toBe(R11)
  })

  it('a curly term marks the keyboard’s marks', () => {
    const parts = highlightParts('and it\'s "fine" now', 'it’s “fine”')
    expect(parts.filter(p => p.match).map(p => p.text)).toEqual(['it\'s "fine"'])
  })

  it('a mark matches a mark, never another character', () => {
    const parts = highlightParts('didnxt, then didn´t', "didn't")
    expect(parts.filter(p => p.match).map(p => p.text)).toEqual(['didn´t'])
  })

  it('spacing and marks together', () => {
    const parts = highlightParts('She said “yes”\n\nand left.', '"yes" and')
    expect(parts.filter(p => p.match).map(p => p.text)).toEqual(['“yes” and'])
  })
})
