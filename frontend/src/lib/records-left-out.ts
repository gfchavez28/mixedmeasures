/**
 * Who a comparison or a chart leaves out, said on screen and in its pictures (ROADMAP row 62,
 * sessions 3b and 3c; D410).
 *
 * Compared by a variable of the participant table, a record takes its PERSON's answer. One linked to
 * nobody, or whose person has no answer (for a code: their material is not all marked), is in no
 * group. The server counts them (`services/people_grouping.py::records_left_out`) and writes this
 * same sentence into the CSV and the R script (`left_out_note`), so the words are mirrored and held
 * equal by `records-left-out.cases.json`, which a test on each side reads.
 */
import type { RecordsLeftOut } from '@/lib/api/comparisons'

/** Said after the count when a code decides who is blank. */
export const CODE_BLANK_NOTE = 'A code has a value only for people whose material is all marked as fully coded.'

const count = (n: number) => n.toLocaleString('en-US')

/** The sentence, or `null` when nobody is left out (or the groups are the records' own). */
export function recordsLeftOutNote(leftOut: RecordsLeftOut | null | undefined): string | null {
  if (!leftOut || leftOut.records === 0) return null
  const { records, of, not_linked: notLinked, no_value: noValue } = leftOut
  const why = [
    ...(notLinked > 0 ? [`${count(notLinked)} ${notLinked === 1 ? 'is' : 'are'} not linked to a participant`] : []),
    ...(noValue > 0 ? [`${count(noValue)} ${noValue === 1 ? 'has' : 'have'} no value for ${leftOut.variables.join(' or ')}`] : []),
  ]
  const note = `${count(records)} of ${count(of)} records ${records === 1 ? 'is' : 'are'} in no group and left out: `
    + `${why.join(', and ')}.`
  return noValue > 0 && leftOut.by_code ? `${note} ${CODE_BLANK_NOTE}` : note
}

/**
 * The same for a chart, whose variables each have their OWN count (over the records that answered
 * them; a comparison has one count for all). One sentence either way: theirs when they agree, the
 * range when they do not. `null` when nobody is left out of any.
 */
export function recordsLeftOutAcross(counts: readonly RecordsLeftOut[]): string | null {
  const out = counts.filter(c => c.records > 0)
  if (out.length === 0) return null
  const [first] = counts
  if (counts.every(c => c.of === first.of && c.not_linked === first.not_linked && c.no_value === first.no_value)) {
    return recordsLeftOutNote(first)
  }
  const least = Math.min(...counts.map(c => c.records))
  const most = Math.max(...counts.map(c => c.records))
  const how = least === most ? count(most) : least === 0 ? `Up to ${count(most)}` : `Between ${count(least)} and ${count(most)}`
  const why = [
    ...(out.some(c => c.not_linked > 0) ? [NOT_LINKED] : []),
    ...(out.some(c => c.no_value > 0) ? [noValueFor(first.variables)] : []),
  ]
  const note = `${how} ${most === 1 ? 'record' : 'records'} of each variable ${most === 1 ? 'is' : 'are'} in no group and left out: ${why.join(', or ')}.`
  return out.some(c => c.no_value > 0 && c.by_code) ? `${note} ${CODE_BLANK_NOTE}` : note
}

const NOT_LINKED = 'not linked to a participant'
const noValueFor = (variables: readonly string[]) => `with no value for ${variables.join(' or ')}`

/**
 * The same for the qualitative bar chart, which counts segments and answers (#2169). It cannot tell
 * the two reasons apart, so both are always named: *40 of 206 segments and 3 of 9 answers are …*
 */
export function segmentsLeftOutNote({ segments, answers, variable, by_code: byCode }: {
  segments: { out: number; of: number }
  answers: { out: number; of: number }
  variable: string | null
  by_code: boolean
}): string | null {
  const kinds = [{ ...segments, noun: 'segments' }, { ...answers, noun: 'answers' }].filter(k => k.out > 0)
  if (kinds.length === 0) return null
  const note = `${kinds.map(k => `${count(k.out)} of ${count(k.of)} ${k.noun}`).join(' and ')} `
    + `${kinds.length === 1 && kinds[0].out === 1 ? 'is' : 'are'} in no group and left out: `
    + `${[NOT_LINKED, noValueFor([variable ?? 'the grouping variable'])].join(', or ')}.`
  return byCode ? `${note} ${CODE_BLANK_NOTE}` : note
}
