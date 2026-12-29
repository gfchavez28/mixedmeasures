/**
 * The order the Participants page lists people in (#1166, row 64).
 *
 * Not `source-list-sort.ts`: people have no coding progress, and their lists run to a hundred
 * thousand, so each person's key is worked out once rather than at every comparison. The words are
 * the four source lists' own (`DATE_AND_NAME_SORTS`) where the choice is the same.
 *
 * - **By the name shown**, not by the ID behind it: the server's order is the ID's, so a list of
 *   names read as unsorted. Numbers in a name count as numbers (P2 before P10).
 * - **Nobody is lost at the bottom without a reason:** no name, or no role, goes last in either
 *   direction, because it is nothing to sort by.
 * - Equal people keep the order they were added in (`source-list-sort.ts`'s tie-break, #932).
 */
import type { Participant } from '@/lib/api'
import { isUnnamedLabel } from '@/lib/conversation-import-utils'

export type ParticipantSort = 'name-asc' | 'name-desc' | 'role' | 'links' | 'newest' | 'oldest'

export const PARTICIPANT_SORTS: { value: ParticipantSort; label: string }[] = [
  { value: 'name-asc', label: 'Name A–Z' },
  { value: 'name-desc', label: 'Name Z–A' },
  { value: 'role', label: 'Role A–Z' },
  { value: 'links', label: 'Most linked first' },
  { value: 'newest', label: 'Newest first' },
  { value: 'oldest', label: 'Oldest first' },
]

export const isParticipantSort = (value: string): value is ParticipantSort =>
  PARTICIPANT_SORTS.some(choice => choice.value === value)

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' })

const nameOf = (p: Participant): string => {
  const name = p.display_name || p.identifier
  return isUnnamedLabel(name) ? '' : name
}

/** Two words in order, a missing one last whichever way the list runs. */
const byWord = (a: string, b: string, direction: 1 | -1): number =>
  a === '' || b === '' ? Number(a === '') - Number(b === '') : direction * collator.compare(a, b)

/** The people in `sort`'s order; the list given is not changed. `linksOf` counts what one is linked to. */
export function sortParticipants(
  participants: readonly Participant[],
  sort: ParticipantSort,
  linksOf: (participant: Participant) => number,
): Participant[] {
  const keyed = participants.map(person => ({
    person,
    name: nameOf(person),
    role: sort === 'role' ? person.role?.trim() ?? '' : '',
    number: sort === 'links' ? linksOf(person)
      : sort === 'newest' || sort === 'oldest' ? new Date(person.created_at).getTime() : 0,
  }))
  keyed.sort((a, b) => {
    const added = a.person.id - b.person.id
    switch (sort) {
      case 'name-asc': return byWord(a.name, b.name, 1) || added
      case 'name-desc': return byWord(a.name, b.name, -1) || added
      case 'role': return byWord(a.role, b.role, 1) || byWord(a.name, b.name, 1) || added
      case 'links': return b.number - a.number || byWord(a.name, b.name, 1) || added
      case 'newest': return b.number - a.number || -added
      case 'oldest': return a.number - b.number || added
    }
  })
  return keyed.map(k => k.person)
}
