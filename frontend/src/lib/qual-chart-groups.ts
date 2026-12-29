/**
 * What the QUALITATIVE bar chart says about its groups (#2169): what they are of, which segments are
 * in none of them, and why there is nothing to draw. `lib/chart-groups.ts` for the Quantitative
 * charts, whose words these are: this chart has no metric to read them from, only its own answer.
 *
 * One reader for the page, the Canvas and the Canvas's exports, so a new mount says the same.
 *
 * ⚠️ It counts SEGMENTS and ANSWERS, not people: an answer says how many of each a source holds and
 * how many its groups hold, and the rest are left out. Who they are by, it does not say. A segment
 * can be in no group for two reasons (nobody linked said it, or that person has no value), and both
 * are named because the answer cannot tell them apart.
 */
import type { SourceFrequenciesResponse } from '@/lib/api'
import { compareValueLabels } from '@/lib/chart-data'
import { noGroupValuesTitle, type NoGroupsCopy } from '@/lib/chart-groups'
import { isGroupedPayload } from '@/lib/qual-grouping'
import { segmentsLeftOutNote } from '@/lib/records-left-out'

/** The groups any source holds, in the one order of value labels (#406). */
export function qualGroupNames(data: SourceFrequenciesResponse): string[] {
  return [...new Set(data.sources.flatMap(s => Object.keys(s.groups ?? {})))].sort(compareValueLabels)
}

/** One group's count of one code, over every source. */
export function qualGroupCodeCount(data: SourceFrequenciesResponse, codeId: number, group: string): number {
  return data.sources.reduce((n, s) => n + (s.groups?.[group]?.code_counts?.[String(codeId)]?.count ?? 0), 0)
}

export interface QualGroupsSaid {
  /** *Grouped by Pay (code)*, above the chart. */
  by: string | null
  /** Under it: what is in no group. */
  notes: string[]
  /** In place of the chart when nothing is in a group. 🔴 Never everyone's bars (#2030, #2169). */
  unavailable: NoGroupsCopy | null
  /** The chart's N: the coded segments in its groups. `null` for a chart that is not grouped. */
  n: number | null
}

/** The reason as one line, for a place that cannot act on it: a Canvas embed, an exported file. */
export const noGroupsLine = (copy: NoGroupsCopy) => [copy.title, copy.detail].filter(Boolean).join(' ')

const NOT_GROUPED: QualGroupsSaid = { by: null, notes: [], unavailable: null, n: null }

/**
 * `grouped`: the chart was asked for groups. Said only of an answer that WAS grouped, as the chart
 * draws it (`isGroupedPayload`): an earlier question's answer can still be on screen.
 */
export function qualBarGroupsSaid(
  data: SourceFrequenciesResponse | undefined, grouped: boolean,
): QualGroupsSaid {
  if (!grouped || !data || !isGroupedPayload(data)) return NOT_GROUPED
  const units = (answers: boolean) => {
    const sources = data.sources.filter(s => (s.source_type === 'text_column') === answers)
    const of = sources.reduce((sum, s) => sum + s.total_segments, 0)
    const inGroups = sources.reduce(
      (sum, s) => sum + Object.values(s.groups ?? {}).reduce((n, g) => n + g.total_segments, 0), 0)
    return { of, out: Math.max(0, of - inGroups) }
  }
  const segments = units(false), answers = units(true)
  const name = data.group_by_name || null
  const who = segmentsLeftOutNote({ segments, answers, variable: name, by_code: data.group_by_code === true })
  const what = [...(segments.of > 0 ? ['segments'] : []), ...(answers.of > 0 ? ['answers'] : [])]
  return {
    by: name ? `Grouped by ${name}` : null,
    notes: who ? [who] : [],
    unavailable: what.length > 0 && qualGroupNames(data).length === 0
      ? { title: noGroupValuesTitle(what.join(' or ')), detail: who ?? '' } : null,
    n: data.sources.reduce(
      (sum, s) => sum + Object.values(s.groups ?? {}).reduce((n, g) => n + g.coded_segments, 0), 0),
  }
}
