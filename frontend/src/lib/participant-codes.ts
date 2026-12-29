import type {
  CodeGroupCounts, ParticipantCodeCounts, ParticipantCodes, PassageCounts,
} from '@/lib/api'

/**
 * ROADMAP row 63 (D420) — what the participant page says about one person's codes.
 *
 * Facts, never a verdict: how many of a group a code was applied to, and which codes at least
 * half of them have that this person doesn't. No word here says a person is typical or unusual.
 *
 * A role is the researcher's own words ("Principal", "Teaching staff"), so no sentence tries to
 * make a plural of one.
 */

const KINDS: { key: keyof PassageCounts; one: string; many: string }[] = [
  { key: 'turns', one: 'turn', many: 'turns' },
  { key: 'document_segments', one: 'document segment', many: 'document segments' },
  { key: 'answers', one: 'answer', many: 'answers' },
]

const listOf = (parts: string[]) =>
  parts.length < 3 ? parts.join(' and ') : `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`

const plural = (n: number, one: string, many: string) => `${n.toLocaleString()} ${n === 1 ? one : many}`

export const passageTotal = (c: PassageCounts): number => KINDS.reduce((n, k) => n + c[k.key], 0)

/** "5 turns", "1 turn and 2 answers". Kinds with none are left out. */
export const passageWords = (c: PassageCounts): string =>
  listOf(KINDS.filter(k => c[k.key] > 0).map(k => plural(c[k.key], k.one, k.many)))

/** "11 codes, on 15 of 16 turns": the section's own count. */
export function codedSummary(person: Pick<ParticipantCodes, 'codes' | 'coded' | 'material'>): string {
  const on = KINDS.filter(k => person.material[k.key] > 0).map(k =>
    `${person.coded[k.key].toLocaleString()} of ${plural(person.material[k.key], k.one, k.many)}`)
  return `${plural(person.codes.length, 'code', 'codes')}, on ${listOf(on)}`
}

export type CompareWith = 'role' | 'everyone'

export interface Comparison {
  value: CompareWith
  group: CodeGroupCounts
  /** Everything that can be chosen, the role first. */
  options: { value: CompareWith; label: string }[]
}

/**
 * Who this person is compared with: their role where two people or more have it, unless everyone
 * was chosen. Null = nobody to compare with, and the page says nothing about it.
 */
export function comparisonFor(
  role: string | null, counts: ParticipantCodeCounts | undefined, choice: CompareWith,
): Comparison | null {
  const same = role === null ? undefined : counts?.roles.find(g => g.role === role)
  const groups: { value: CompareWith; group: CodeGroupCounts; label: string }[] = []
  if (same) groups.push({ value: 'role', group: same, label: `Same role: ${same.role} (${same.people.toLocaleString()})` })
  if (counts?.everyone) {
    groups.push({
      value: 'everyone', group: counts.everyone, label: `Everyone (${counts.everyone.people.toLocaleString()})`,
    })
  }
  const chosen = groups.find(g => g.value === choice) ?? groups[0]
  if (!chosen) return null
  return {
    value: chosen.value, group: chosen.group,
    options: groups.map(({ value, label }) => ({ value, label })),
  }
}

/** How many of the group this code was applied to. A code nobody in it has is not on the wire. */
export const peopleWith = (group: CodeGroupCounts, codeId: number): number =>
  group.codes.find(c => c.code_id === codeId)?.people ?? 0

export const ofGroup = (n: number, group: CodeGroupCounts): string =>
  `${n.toLocaleString()} of ${group.people.toLocaleString()}`

export interface AbsentCode { code_id: number; code_name: string; people: number }

/** The codes at least half of the group have and this person doesn't, most common first. */
export function commonButAbsent(
  person: Pick<ParticipantCodes, 'codes'>, group: CodeGroupCounts, counts: ParticipantCodeCounts,
): AbsentCode[] {
  const theirs = new Set(person.codes.map(c => c.code_id))
  return counts.codes
    .map(c => ({ ...c, people: peopleWith(group, c.code_id) }))
    .filter(c => !theirs.has(c.code_id) && c.people * 2 >= group.people)
    .sort((a, b) => b.people - a.people)
}

export const PEOPLE_WITH_CODE_HEADING = 'People with this code'

export const absentHeading = ({ value, group }: Pick<Comparison, 'value' | 'group'>): string =>
  value === 'role'
    ? `Not applied so far, though at least half of the ${group.people.toLocaleString()} in the same role have it`
    : `Not applied so far, though at least half of the ${group.people.toLocaleString()} people have it`

/** #1626 — somebody with nothing coded counts as "not applied" for every code, so it is said. */
export function uncodedPeopleNote(group: CodeGroupCounts, blind: boolean): string | null {
  const n = group.without_coding
  if (n === 0) return null
  const who = `${n.toLocaleString()} of these ${group.people.toLocaleString()} people ${n === 1 ? 'has' : 'have'}`
  return blind ? `${who} none of your coding yet.` : `${who} nothing coded yet.`
}

/** Under the absent codes: null once their material is marked for every one of them. */
export function mayStillComeNote(
  person: Pick<ParticipantCodes, 'finished_code_ids'>, absent: AbsentCode[], blind: boolean,
): string | null {
  const done = new Set(person.finished_code_ids)
  if (absent.every(c => done.has(c.code_id))) return null
  return blind
    ? 'You haven’t marked their material as fully coded, so some may still be to come.'
    : 'Their material isn’t marked as fully coded, so some may still be to come.'
}

/** They said something, and none of it is coded (by the viewer, while colleagues' work is hidden). */
export const notCodedYet = (material: PassageCounts, blind: boolean): string =>
  blind
    ? `You haven’t coded any of their ${passageWords(material)} yet.`
    : `None of their ${passageWords(material)} ${passageTotal(material) === 1 ? 'is' : 'are'} coded yet.`

/** Nothing of theirs can be coded: why, and what is here instead. */
export function nothingSaid(
  { interviewer, datasets }: { interviewer: boolean; datasets: string[] },
): string {
  const why = interviewer
    ? 'They speak only as an interviewer, and an interviewer’s turns are not counted.'
    : 'Nothing they said is in the project yet.'
  if (datasets.length === 0) return why
  return `${why} They have ${datasets.length === 1 ? 'one record' : `${datasets.length} records`}, in ${listOf(datasets)}.`
}

/** Turns joined with somebody else's belong to neither person (`WithdrawalReport.combined_turns`). */
export const joinedTurnsNote = (n: number): string | null =>
  n === 0 ? null : `${plural(n, 'turn', 'turns')} joined with someone else’s ${n === 1 ? 'is' : 'are'} not counted.`
