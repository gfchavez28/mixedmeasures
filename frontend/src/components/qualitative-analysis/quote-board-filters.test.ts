/**
 * #1758 (AL-26) — *Hide from Board › Codes* lists the codes some quote carries
 * (`quote-board-filters.ts::codesOnTheBoard`), plus any already hidden.
 */
import { describe, it, expect } from 'vitest'
import { codesOnTheBoard } from './quote-board-filters'

const CODES = [{ id: 1 }, { id: 2 }, { id: 3 }, { id: 4 }]

describe('codesOnTheBoard', () => {
  it('lists only the codes a quote carries', () => {
    const quotes = [{ applied_code_ids: [2] }, { applied_code_ids: [3, 2] }, { applied_code_ids: [] }]
    expect(codesOnTheBoard(CODES, quotes, new Set()).map(c => c.id)).toEqual([2, 3])
  })

  it('keeps a hidden code listed though no quote carries it, so the hide can be undone', () => {
    const quotes = [{ applied_code_ids: [2] }]
    expect(codesOnTheBoard(CODES, quotes, new Set([4])).map(c => c.id)).toEqual([2, 4])
  })

  it('keeps the project’s code order, not the quotes’', () => {
    const quotes = [{ applied_code_ids: [3] }, { applied_code_ids: [1] }]
    expect(codesOnTheBoard(CODES, quotes, new Set()).map(c => c.id)).toEqual([1, 3])
  })

  it('lists every code before the board’s read answers (the Sources lists’ rule)', () => {
    expect(codesOnTheBoard(CODES, undefined, new Set()).map(c => c.id)).toEqual([1, 2, 3, 4])
  })

  it('lists none when no quote carries a code and none is hidden', () => {
    expect(codesOnTheBoard(CODES, [{ applied_code_ids: [] }], new Set())).toEqual([])
  })
})
