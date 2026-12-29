/** The audit-trail page's address, days, times and links (ROADMAP row 65). */
import { describe, expect, it } from 'vitest'
import type { AuditTrailLine, TrailThing } from '@/lib/api/audit-trail'
import { byDay, choicesInUrl, clock, dayHeading, startInWords, thingPath, trailFilters } from './audit-trail-view'

const choices = (query: string) => choicesInUrl(new URLSearchParams(query))
const at = (local: string) => new Date(local).toISOString()
const line = (when: string, since = when, id = 1) =>
  ({ newest_id: id, at: at(when), since: at(since), things: {} }) as unknown as AuditTrailLine

describe('the address', () => {
  it('reads what it can mean, and nothing else', () => {
    expect(choices('who=7&what=coding&from=2026-12-01&to=2026-12-23')).toEqual({ who: 7, what: 'coding', from: '2026-12-01', to: '2026-12-23' })
    expect(choices('who=0&what=everything&from=yesterday&to=2026-13-40')).toEqual({ who: null, what: null, from: null, to: null })
    expect(choices('who=7abc').who).toBeNull()
  })

  it('🔴 while colleagues’ work is hidden the viewer’s own id wins over a *Who* in the address', () => {
    expect(trailFilters(choices('who=7&what=coding'), '3')).toMatchObject({ coder_ids: '3', kind: 'coding' })
    expect(trailFilters(choices('who=7'), undefined).coder_ids).toBe('7')
    expect(trailFilters(choices(''), undefined).coder_ids).toBeUndefined()
  })
})

describe('links', () => {
  const to = (type: TrailThing['type'], things = {}) => thingPath(1, { type, id: 5, name: 'x' }, { things } as AuditTrailLine)
  it('each thing opens where it lives', () => {
    expect([to('conversation'), to('document'), to('observation'), to('dataset'), to('participant'), to('code')]).toEqual([
      '/projects/1/conversations/5', '/projects/1/documents/5', '/projects/1/observations/5', '/projects/1/datasets/5',
      '/projects/1/participants?person=5', '/projects/1/analysis/codebook?sel=code:5'])
  })
  it('a variable needs its dataset, and a quote has no page', () => {
    expect(to('dataset_column', { dataset: { type: 'dataset', id: 9, name: 'd' } })).toBe('/projects/1/datasets/9/variables?column=5')
    expect(to('dataset_column')).toBeNull()
    expect(to('excerpt')).toBeNull()
  })
})

describe('days and times', () => {
  const now = new Date('2026-12-23T18:00:00')
  it('puts each line under its own day, on the reader’s calendar', () => {
    const days = byDay([line('2026-12-23T00:10:00', undefined, 3), line('2026-12-22T23:50:00', undefined, 2), line('2026-12-22T09:00:00', undefined, 1)])
    expect(days.map(day => day.lines.map(l => l.newest_id))).toEqual([[3], [2, 1]])
    expect(new Set(days.map(day => day.key)).size).toBe(2)
  })
  it('names today, and the year only when it is another', () => {
    expect(dayHeading(new Date('2026-12-23T01:00:00'), now)).toBe('Today, December 23')
    expect(dayHeading(new Date('2026-12-21T12:00:00'), now)).toBe('Monday, December 21')
    expect(dayHeading(new Date('2025-12-23T12:00:00'), now)).toBe('Tuesday, December 23, 2025')
  })
  it('a run says from when to when, unless it is one minute', () => {
    expect(clock(line('2026-12-23T11:40:00', '2026-12-23T10:02:00'))).toMatch(/^10:02.*11:40/)
    expect(clock(line('2026-12-23T11:40:50', '2026-12-23T11:40:05'))).toMatch(/^11:40\s?AM$/)
  })
  it('says what an imported or copied project’s record does not reach', () => {
    const start = (how: 'created' | 'imported' | 'duplicated' | 'unknown') => startInWords({ at: at('2026-12-18T09:00:00'), how }, now)
    expect(start('imported')).toBe('This is the start of the record. The project was imported on December 18, and a project file does not carry earlier entries.')
    expect(start('duplicated')).toContain('a copy does not carry the original’s entries')
    expect(start('created')).toBe('This is the start of the record. The project was created on December 18.')
    expect(start('unknown')).toBe('This is the start of the record, on December 18.')
  })
})
