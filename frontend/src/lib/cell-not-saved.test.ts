/** #2225 — the words of the message about a cell that was not saved, and when there is nothing to say. */
import { describe, it, expect } from 'vitest'
import type { DatasetDataResponse } from '@/lib/api'
import { cellChanged, cellOf, recordLabel, whatWasEntered } from './cell-not-saved'

const data = {
  columns: [{ id: 71, column_name: 'Score', column_text: 'How was it?' }, { id: 72, column_name: null, column_text: 'Follow-up notes' }],
  rows: [
    { id: 1, row_identifier: 'Ana', record_number: null, values: { 71: { id: 10, value_text: '4' }, 72: { id: 11, value_text: null } } },
    { id: 2, row_identifier: null, record_number: 7, values: { 71: { id: 20, value_text: '' }, 72: { id: 21, value_text: 'May' } } },
  ],
} as unknown as DatasetDataResponse

describe('cellOf', () => {
  it('finds the record, the variable and what stood there', () => {
    const cell = cellOf(data, 21)!
    expect([recordLabel(cell.row), cell.column?.id, cell.text]).toEqual(['R7', 72, 'May'])
  })
  it('is null for a cell the page does not hold, and for a page not read yet', () => {
    expect(cellOf(data, 99)).toBeNull()
    expect(cellOf(undefined, 10)).toBeNull()
  })
})

describe('cellChanged', () => {
  it('blank and nothing are one', () => {
    expect(cellChanged(cellOf(data, 11), null)).toBe(false)
    expect(cellChanged(cellOf(data, 20), null)).toBe(false)
    expect(cellChanged(cellOf(data, 10), '4')).toBe(false)
  })
  it('a value typed over another, typed in a blank cell, or cleared is a change', () => {
    expect(cellChanged(cellOf(data, 10), '77')).toBe(true)
    expect(cellChanged(cellOf(data, 11), '77')).toBe(true)
    expect(cellChanged(cellOf(data, 10), null)).toBe(true)
  })
  it('a cell nobody can find is taken to have changed, so its words are never dropped', () => {
    expect(cellChanged(null, '77')).toBe(true)
  })
})

describe('whatWasEntered', () => {
  it('names the variable and the record as the grid does', () => {
    expect(whatWasEntered(cellOf(data, 10), '77')).toBe('You entered “77” for Score, record Ana.')
    expect(whatWasEntered(cellOf(data, 21), 'June')).toBe('You entered “June” for Follow-up notes, record R7.')
  })
  it('says that a value was cleared', () => {
    expect(whatWasEntered(cellOf(data, 10), null)).toBe('You cleared Score, record Ana.')
  })
  it('without the cell, still says the words', () => {
    expect(whatWasEntered(null, '77')).toBe('You entered “77”.')
    expect(whatWasEntered(null, null)).toBe('You cleared a value.')
  })
  it('cuts a long answer after a whole word, and marks the cut', () => {
    const words = whatWasEntered(null, 'She said the sessions helped her most when the group was small, and asked whether it could stay so.')
    expect(words).toBe('You entered “She said the sessions helped her most when the group was small, and asked…”.')
  })
  it('80 letters are shown whole; one long word is cut between letters, never through an emoji', () => {
    expect(whatWasEntered(null, 'a'.repeat(80))).toBe(`You entered “${'a'.repeat(80)}”.`)
    expect(whatWasEntered(null, '🙂'.repeat(81))).toBe(`You entered “${'🙂'.repeat(80)}…”.`)
  })
})
