/**
 * #1747 — the sentence a fruitless *Jump to uncoded* walk ends on is never wider
 * than the walk. See `jump-uncoded.ts`.
 */
import { describe, it, expect } from 'vitest'
import { nothingUncodedMessage } from './jump-uncoded'

const SEGMENTS = { one: 'participant segment', many: 'participant segments' }
const TEXTS = { one: 'text', many: 'texts' }

describe('nothingUncodedMessage', () => {
  it('a walk over every unit, none uncoded: the whole-source sentence', () => {
    expect(nothingUncodedMessage({ units: SEGMENTS, narrowedBy: null, hiddenUncoded: 0 }))
      .toBe('All participant segments are coded.')
  })

  it('🔴 a filter that hides the uncoded ones says so, with how many — never "all are coded"', () => {
    expect(nothingUncodedMessage({ units: SEGMENTS, narrowedBy: 'filter', hiddenUncoded: 7 }))
      .toBe('No uncoded participant segments match the filter; 7 are hidden by it.')
    expect(nothingUncodedMessage({ units: { one: 'segment', many: 'segments' }, narrowedBy: 'search', hiddenUncoded: 1 }))
      .toBe('No uncoded segments match the search; 1 is hidden by it.')
  })

  it('two narrowings together are named together', () => {
    expect(nothingUncodedMessage({ units: { one: 'segment', many: 'segments' }, narrowedBy: 'search and filter', hiddenUncoded: 3 }))
      .toBe('No uncoded segments match the search and filter; 3 are hidden by them.')
  })

  it('a filter that hides no uncoded unit leaves the whole-source sentence true', () => {
    expect(nothingUncodedMessage({ units: SEGMENTS, narrowedBy: 'filter', hiddenUncoded: 0 }))
      .toBe('All participant segments are coded.')
  })

  it('a filter whose outside the surface cannot count claims only what it shows', () => {
    expect(nothingUncodedMessage({ units: TEXTS, narrowedBy: 'filter', hiddenUncoded: null }))
      .toBe('All texts the filter shows are coded.')
  })

  it('🔴 a paged list with more to load names what was walked — before any filter sentence', () => {
    expect(nothingUncodedMessage({
      units: TEXTS, narrowedBy: 'filter', hiddenUncoded: null, unloaded: { loaded: 200, total: 520 },
    })).toBe('No uncoded texts among the 200 of 520 loaded so far.')
  })

  it('a paged list that is fully loaded falls through to the other sentences', () => {
    expect(nothingUncodedMessage({
      units: TEXTS, narrowedBy: null, hiddenUncoded: null, unloaded: { loaded: 520, total: 520 },
    })).toBe('All texts are coded.')
  })

  it('a walk over one part of the source says which part', () => {
    expect(nothingUncodedMessage({ units: TEXTS, narrowedBy: null, hiddenUncoded: null, where: 'in “Q2”' }))
      .toBe('All texts in “Q2” are coded.')
    expect(nothingUncodedMessage({
      units: TEXTS, narrowedBy: null, hiddenUncoded: null, where: 'in “Q2”', unloaded: { loaded: 200, total: 260 },
    })).toBe('No uncoded texts in “Q2” among the 200 of 260 loaded so far.')
  })
})
