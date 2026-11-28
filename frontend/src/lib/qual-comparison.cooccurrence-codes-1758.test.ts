/**
 * #1758 (AL-4) — which codes the co-occurrence matrix counts (`cooccurrenceCodeIds`), and when
 * it waits for a second (`cooccurrenceNeedsAnotherCode`). One rule for the page's figure, its
 * CSV and a Canvas embed saved since.
 */
import { describe, it, expect } from 'vitest'
import { activeTickedCount, cooccurrenceCodeIds, cooccurrenceFilterParams, cooccurrenceNeedsAnotherCode } from './qual-comparison'

describe('cooccurrenceCodeIds', () => {
  it('sends the ticked codes', () => {
    expect(cooccurrenceCodeIds(new Set([4, 9]))).toBe('4,9')
    expect(cooccurrenceCodeIds([7])).toBe('7')
  })

  it('sends nothing when none is ticked — every code (absent, never an empty list)', () => {
    expect(cooccurrenceCodeIds(new Set())).toBeUndefined()
    expect(cooccurrenceCodeIds([])).toBeUndefined()
  })

  it('survives the source-list builder beside the other fields', () => {
    const out = cooccurrenceFilterParams({ code_ids: cooccurrenceCodeIds([4, 9]), layer_scope: 'human' }, {
      conversations: [1], textColumns: [], documents: [], observations: [],
    })
    expect(out.code_ids).toBe('4,9')
  })
})

describe('activeTickedCount (review)', () => {
  const CODES = [{ id: 1, is_active: true }, { id: 2, is_active: true }, { id: 3, is_active: false }]
  it('counts only ticked codes that are in the codebook and active', () => {
    expect(activeTickedCount(new Set([1, 2]), CODES)).toBe(2)
    expect(activeTickedCount(new Set([1, 99]), CODES)).toBe(1)   // 99: deleted since the link was made
    expect(activeTickedCount(new Set([1, 3]), CODES)).toBe(1)    // 3: inactive
    expect(activeTickedCount(new Set(), CODES)).toBe(0)
  })
})

describe('cooccurrenceNeedsAnotherCode', () => {
  it('waits on exactly one ticked code, and on no other count', () => {
    expect(cooccurrenceNeedsAnotherCode(1)).toBe(true)
    expect(cooccurrenceNeedsAnotherCode(0)).toBe(false)
    expect(cooccurrenceNeedsAnotherCode(2)).toBe(false)
  })
})
