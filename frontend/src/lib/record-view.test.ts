/** #1627 (D444) — the Data grid's sort, search and filters live in the address, and the two views hand them over. */
import { describe, it, expect } from 'vitest'
import { dataViewPath, variableViewPath } from './dataset-routes'
import {
  EVERY_RECORD, changeFilter, filterParams, isPlainNumber, keptRecordView, putRecordView, recordView, recordViewKey,
  type RecordView,
} from './record-view'

const read = (qs: string) => recordView(new URLSearchParams(qs))

describe('the address', () => {
  it('reads what it writes, words with a comma, a percent sign or a space included', () => {
    const views: RecordView[] = [
      EVERY_RECORD,
      { sort: 12, descending: false, find: '', filters: [] },
      { sort: 12, descending: true, find: '100%, or "more" & é', filters: [] },
      { sort: null, descending: false, find: 'two words', filters: [] },
      { sort: 4, descending: false, find: 'x', filters: [
        { of: 12, type: 'nominal', choices: ['is.St. Mary, no. 2 & more', 'is.a.b', 'is. two  spaces ', 'is.line\nbreak', 'blank'] },
        { of: 'participant', type: '', choices: ['unlinked'] },
        { of: 7, type: 'numeric', choices: ['from.-7', 'to.1.5', 'nan', 'is.-99'] },
        { of: 8, type: 'open_text', choices: ['has.two words'] },
      ] },
    ]
    for (const view of views) expect(read(putRecordView(new URLSearchParams(), view).toString())).toEqual(view)
  })

  it('🔴 every answer of one variable is written, and all of them are taken away', () => {
    const two = { ...EVERY_RECORD, filters: [{ of: 12, type: 'nominal', choices: ['is.a', 'is.b'] }] }
    const params = putRecordView(new URLSearchParams('column=4'), two)
    expect(params.getAll('filter')).toEqual(['12.as.nominal', '12.is.a', '12.is.b'])
    putRecordView(params, { ...two, filters: [{ of: 12, type: 'nominal', choices: ['is.b'] }] })
    expect(params.getAll('filter')).toEqual(['12.as.nominal', '12.is.b'])
    expect(putRecordView(params, EVERY_RECORD).toString()).toBe('column=4')
  })

  it('what is not a filter the server reads is none: one such part would refuse the whole list', () => {
    for (const part of ['', '12', '12.', '12.are.x', 'x.is.y', '0.blank', '12.from.x', '12.from.', '12.to.0x10', '12.to.1e999',
      '12.has. ', '12.is.', '12.as.nominal', 'participant.is.x', 'participant.blank', '12.linked']) {
      expect(read(new URLSearchParams([['filter', part]]).toString()), part).toEqual(EVERY_RECORD)
    }
  })

  it('a choice made twice is one', () => {
    expect(read('filter=12.is.a&filter=12.is.a').filters).toEqual([{ of: 12, type: '', choices: ['is.a'] }])
  })

  it('the server is asked for the choices, never told the type kept with them', () => {
    expect(filterParams([
      { of: 12, type: 'nominal', choices: ['is.a.b', 'blank'] }, { of: 'participant', type: '', choices: ['linked'] },
    ])).toEqual(['12.is.a.b', '12.blank', 'participant.linked'])
  })

  it('an address that names no variable, or none at all, is no sort', () => {
    for (const qs of ['', 'sort=abc&desc=1', 'sort=0', 'sort=1.5', 'desc=1']) expect(read(qs)).toEqual(EVERY_RECORD)
  })

  it('keeps every other parameter, and takes its own away', () => {
    const params = new URLSearchParams('column=4&sort=9&desc=1&find=x')
    expect(putRecordView(params, EVERY_RECORD).toString()).toBe('column=4')
  })

  it('spaces round the words are not another question', () => {
    expect(recordViewKey({ ...EVERY_RECORD, find: '  ' })).toBe('')
    expect(recordViewKey({ ...EVERY_RECORD, find: ' a ' })).toBe(recordViewKey({ ...EVERY_RECORD, find: 'a' }))
  })
})

describe('one filter changed', () => {
  const a = { of: 1, type: 'nominal', choices: ['is.a'] }, b = { of: 2, type: 'numeric', choices: ['blank'] }
  it('keeps its place among the others, and one left with no choice is gone', () => {
    expect(changeFilter([a, b], 1, 'nominal', c => [...c, 'is.b'])).toEqual([{ ...a, choices: ['is.a', 'is.b'] }, b])
    expect(changeFilter([a], 2, 'numeric', c => [...c, 'blank'])).toEqual([a, b])
    expect(changeFilter([a, b], 1, 'nominal', () => [])).toEqual([b])
    expect(changeFilter([a], 2, 'numeric', c => c)).toEqual([a])
  })

  it.each([['-1.5', true], [' 7 ', true], ['.5', true], ['1e3', true], ['+2', true],
    ['', false], ['-', false], ['1,5', false], ['0x10', false], ['1e999', false], ['Infinity', false], ['NaN', false]])(
    'a number typed as %j: %s', (text, is) => { expect(isPlainNumber(text)).toBe(is) })
})

describe('the links between the two views', () => {
  const here = '?column=4&sort=9&desc=1&find=a%2Cb&row=3'
  it('carry the filters too', () => {
    const filters = 'filter=9.as.nominal&filter=9.is.a%2Cb&filter=9.blank'
    expect(dataViewPath(1, 2, null, `?column=4&${filters}`)).toBe(`/projects/1/datasets/2?${filters}`)
    // `variableViewPath` copies the parameters over one by one: with `set`, the last answer would be the only one left.
    expect(variableViewPath(1, 2, 7, `?${filters}`)).toBe(`/projects/1/datasets/2/variables?column=7&${filters}`)
  })
  it('carry the sort and the search, and nothing else of the address', () => {
    expect(keptRecordView(here)).toBe('sort=9&desc=1&find=a%2Cb')
    expect(dataViewPath(1, 2, null, here)).toBe('/projects/1/datasets/2?sort=9&desc=1&find=a%2Cb')
    expect(variableViewPath(1, 2, 7, here)).toBe('/projects/1/datasets/2/variables?column=7&sort=9&desc=1&find=a%2Cb')
  })
  it('a link from anywhere else asks for every record', () => {
    expect(dataViewPath(1, 2, { rowId: 3 })).toBe('/projects/1/datasets/2?row=3')
    expect(variableViewPath(1, 2)).toBe('/projects/1/datasets/2/variables')
  })
})
