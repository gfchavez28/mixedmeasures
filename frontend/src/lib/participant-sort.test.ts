/** #1166 — the order the Participants page lists people in. */
import { describe, expect, it } from 'vitest'
import type { Participant } from '@/lib/api'
import { DATE_AND_NAME_SORTS } from '@/lib/source-list-toolbar'
import { PARTICIPANT_SORTS, isParticipantSort, sortParticipants, type ParticipantSort } from './participant-sort'

const person = (id: number, over: Partial<Participant> = {}): Participant => ({
  id, project_id: 1, identifier: `X${id}`, display_name: null, role: null, demographics: null,
  role_auto_filled_from: null, created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z',
  linked_speakers: [], dataset_rows: [], linked_documents: [], ...over,
})
const links = new Map<number, number>()
const ids = (people: Participant[], sort: ParticipantSort) =>
  sortParticipants(people, sort, p => links.get(p.id) ?? 0).map(p => p.id)

describe('by name', () => {
  const people = [
    person(1, { identifier: 'P10' }), person(2, { identifier: 'P2' }),
    person(3, { identifier: 'A-01', display_name: 'Zadie' }), person(4, { identifier: 'Z-99', display_name: 'élodie' }),
    person(5, { identifier: '...' }), person(6, { identifier: 'Emma' }),
  ]
  it('🔴 is by the name SHOWN, with numbers as numbers, and somebody unnamed last', () => {
    // By ID (the server's order) Zadie would be first, and P10 before P2.
    expect(ids(people, 'name-asc')).toEqual([4, 6, 2, 1, 3, 5])
  })
  it('the other way round turns the names, not who is last', () => {
    expect(ids(people, 'name-desc')).toEqual([3, 1, 2, 6, 4, 5])
  })
})

it('by role, then by name; no role is last', () => {
  const people = [
    person(1, { identifier: 'Ann' }), person(2, { identifier: 'Zed', role: 'Principal' }),
    person(3, { identifier: 'Ben', role: 'teacher' }), person(4, { identifier: 'Amy', role: 'Teacher' }),
  ]
  expect(ids(people, 'role')).toEqual([2, 4, 3, 1])
})

it('by what they are linked to, then by name', () => {
  links.set(1, 2).set(2, 11).set(3, 2)
  expect(ids([person(1, { identifier: 'B' }), person(2, { identifier: 'C' }), person(3, { identifier: 'A' })], 'links'))
    .toEqual([2, 3, 1])
  links.clear()
})

it('by when they were added; a batch added in one second keeps its own order', () => {
  const people = [
    person(1), person(2), person(3, { created_at: '2026-02-01T00:00:00Z' }),
  ]
  expect(ids(people, 'oldest')).toEqual([1, 2, 3])
  expect(ids(people, 'newest')).toEqual([3, 2, 1])
})

it('leaves the list it is given alone', () => {
  const people = [person(2, { identifier: 'B' }), person(1, { identifier: 'A' })]
  sortParticipants(people, 'name-asc', () => 0)
  expect(people.map(p => p.id)).toEqual([2, 1])
})

it('says the choices it shares with the source lists in their words', () => {
  const labels = PARTICIPANT_SORTS.map(c => c.label)
  for (const { label } of DATE_AND_NAME_SORTS) expect(labels).toContain(label)
  expect(PARTICIPANT_SORTS.every(c => isParticipantSort(c.value))).toBe(true)
  expect(isParticipantSort('progress')).toBe(false)
})
