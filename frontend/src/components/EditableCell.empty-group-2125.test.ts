/**
 * #2125 — a category rule starts with an empty group for every response, and a group
 * left empty is NO answer: the response shows as typed, like one the rule does not
 * mention. The server's half is `recode.py::_answers_by_lower_key`; the grid drew the
 * empty group as a blank cell.
 */
import { describe, it, expect } from 'vitest'
import { computeDisplayValue } from './EditableCell'
import type { DatasetColumn, DatasetValueCell, RecodeDefinitionSummary } from '@/lib/api'

const column = { id: 1, column_type: 'nominal' } as unknown as DatasetColumn

const cell = (text: string): DatasetValueCell =>
  ({ id: 1, value_text: text, value_numeric: null }) as unknown as DatasetValueCell

const def = (
  recodeType: 'scale_map' | 'category_group',
  mapping: Record<string, number | string>,
  ranges: RecodeDefinitionSummary['ranges'] = [],
): RecodeDefinitionSummary =>
  ({
    id: 1,
    recode_type: recodeType,
    mapping,
    exclude_values: [],
    ranges,
  }) as unknown as RecodeDefinitionSummary

describe('computeDisplayValue — #2125 an empty group is no answer', () => {
  it('shows a response whose group is empty as typed, and still groups the others', () => {
    const d = def('category_group', { Frankin: 'Franklin', Adams: '' })
    expect(computeDisplayValue(cell('Frankin'), column, d).display).toBe('Franklin')

    const adams = computeDisplayValue(cell('Adams'), column, d)
    expect(adams.display).toBe('Adams')
    expect(adams.isExcluded).toBe(false)
    expect(adams.isNumeric).toBe(false)
  })

  it('does not let an empty group beat a band', () => {
    const d = def('category_group', { '25': '' }, [{ lo: 0, hi: 30, output: 'Young' }])
    expect(computeDisplayValue(cell('25'), column, d).display).toBe('Young')
  })

  it('keeps a 0, which is a real code', () => {
    const out = computeDisplayValue(cell('Never'), column, def('scale_map', { Never: 0, Often: 2 }))
    expect(out.isNumeric).toBe(true)
    expect(out.numericValue).toBe(0)
    expect(out.display).toBe('Never (0)')
  })
})
