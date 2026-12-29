import type { ComparableDataset } from '@/lib/api'
import { countLabel, listNames, plural } from '@/lib/format'

/**
 * The words of the comparison page's score chooser (ROADMAP row 62, session 4; D407): what each
 * dataset's scores can be compared over, and why the others' cannot. The server decides both
 * (`services/comparable_scores.py`); nothing here works a group out.
 */

/** Why no score of a dataset can be compared — the server's `REASONS`, held equal by its test. */
export type NotComparable = 'other_dataset' | 'not_linked' | 'no_answer' | 'one_group'

/** One-group datasets said one by one; the rest are counted. */
const NAMED = 3

/** "Applied 16 · Not applied 6" — and of a long variable the first few, then how many more. */
export function groupSizes({ groups, group_count }: Pick<ComparableDataset, 'groups' | 'group_count'>): string {
  const more = group_count - groups.length
  return [
    ...groups.map(g => `${g.name} ${g.records.toLocaleString()}`),
    more > 0 && countLabel(more, 'more group', 'more groups'),
  ].filter(Boolean).join(' · ')
}

/** Said beside a dataset whose groups are too small for a test; its scores can still be opened. */
export function tooSmallNote({ single }: Pick<ComparableDataset, 'single'>): string | null {
  if (single.length === 0) return null
  return `${listNames(single)} ${plural(single.length, 'has', 'have')} one record, so there is no t-test.`
}

const WHY = {
  other_dataset: (names: string, n: number) => `${names} ${plural(n, 'needs', 'need')} a grouping variable of ${plural(n, 'its', 'their')} own.`,
  not_linked: (names: string, n: number) => `${names} ${plural(n, 'has', 'have')} no records linked to participants.`,
  no_answer: (names: string, n: number) => `${names}: nobody ${plural(n, 'in it', 'in them')} has a value yet.`,
} satisfies Record<Exclude<NotComparable, 'one_group'>, (names: string, n: number) => string>

/**
 * One sentence per reason, naming the datasets it is true of. One group is said per dataset,
 * since which answer everybody gave differs.
 */
export function notComparableLines(
  datasets: readonly ComparableDataset[], nameOf: (datasetId: number) => string,
): string[] {
  const lines = datasets.filter(d => d.reason === 'one_group').slice(0, NAMED).map(d =>
    `${nameOf(d.dataset_id)}: ${d.groups[0].records === 1 ? 'the one record is' : `all ${d.groups[0].records.toLocaleString()} records are`} “${d.groups[0].name}”, so there is nothing to compare.`)
  const alike = datasets.filter(d => d.reason === 'one_group').length - lines.length
  if (alike > 0) lines.push(`${countLabel(alike, 'more dataset has', 'more datasets have')} one group only.`)
  for (const reason of ['no_answer', 'not_linked', 'other_dataset'] as const) {
    const names = datasets.filter(d => d.reason === reason).map(d => nameOf(d.dataset_id))
    if (names.length > 0) lines.push(WHY[reason](listNames(names), names.length))
  }
  return lines
}
