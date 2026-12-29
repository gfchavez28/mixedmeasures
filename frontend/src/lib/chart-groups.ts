/**
 * What a grouped chart says about its groups (ROADMAP row 62, session 3c-2; D410, #2026, #2030):
 * what they are OF, who is in none of them, and why there is nothing to draw.
 *
 * One module for the Quantitative page, the Canvas and the Canvas's exports, read from the metrics
 * themselves: the server names the grouping variables and counts who is left out
 * (`services/metrics.py::grouping_names`, `groups_of_a_result`).
 *
 * 🔴 **Inside every PICTURE.** *Applied* and *Not applied* do not say of which code, and a picture
 * travels without its page; who is left out decides what every number on it is about.
 *
 * ⚠️ Not on a histogram or a cross-tab. A histogram draws every group as one, the people in no
 * group among them, and says so itself; a cross-tab reads two variables and no groups. *"14 records
 * are left out"* would be untrue on either.
 */
import type { MetricDefinitionResponse } from '@/lib/api'
import type { ChartType } from '@/lib/chart-data'
import { metricDisplayLabel } from '@/lib/metric-label'
import { recordsLeftOutAcross } from '@/lib/records-left-out'

/** Why a metric has no group to draw, as `services/metrics.py::groups_of_a_result` sends it. Held
 *  equal to the server's `NO_GROUPS_REASONS` by `test_charts_by_person_d410.py`. */
export type NoGroupsReason = 'no_group_values' | 'people_counted_twice'

export interface NoGroupsCopy {
  title: string
  /** What to do about it, or who was left out. */
  detail: string
}

/** `what` a chart counts: records here, segments or answers on the Qualitative page (`qual-chart-groups.ts`). */
export const noGroupValuesTitle = (what: string) => `None of these ${what} has a value for the grouping variable.`

const COPY = {
  no_group_values: {
    title: noGroupValuesTitle('records'),
    detail: 'Choose another variable to group by, or none to see everyone.',
  },
  people_counted_twice: {
    title: 'This variable group covers datasets that share participants, so one person would count more than once.',
    detail: 'Chart the variables of one dataset instead.',
  },
} satisfies Record<NoGroupsReason, NoGroupsCopy>

/** For one variable of several, beside those that are drawn. */
const WHY_NOT_DRAWN = {
  no_group_values: 'none of its records is in a group',
  people_counted_twice: 'it covers datasets that share participants, so one person would count more than once',
} satisfies Record<NoGroupsReason, string>

/**
 * Why a blind viewer's chart has no numbers, or `null`. The server leaves out the results of a
 * metric that reads a variable worked out from coding, its grouping variable included (#1615), so
 * a saved chart by a code drew as an empty frame, or as results never computed.
 */
export function chartWithheldLine(metrics: readonly MetricDefinitionResponse[]): string | null {
  return metrics.length > 0 && metrics.every(m => m.withheld_while_blind)
    ? 'This chart uses a variable worked out from coding, which is hidden while blind.' : null
}

/** Whether this kind of chart draws a metric's groups apart. */
export function drawsGroupsApart(chartType: ChartType | null | undefined): boolean {
  return chartType !== 'histogram' && chartType !== 'cross_tab'
}

/** *Grouped by …*, or `null` for a chart with no groups to name. */
export function groupedByLine(
  metrics: readonly MetricDefinitionResponse[], chartType: ChartType | null | undefined,
): string | null {
  if (!drawsGroupsApart(chartType)) return null
  if (metrics.some(m => m.grouping_mode === 'dataset')) return 'Grouped by dataset'
  const names = metrics.find(m => m.grouping_names?.length)?.grouping_names ?? []
  return names.length > 0 ? `Grouped by ${names.join(' × ')}` : null
}

const answered = (metrics: readonly MetricDefinitionResponse[]) => metrics.filter(m => m.results.length > 0)

function whoIsLeftOut(metrics: readonly MetricDefinitionResponse[]): string | null {
  return recordsLeftOutAcross(answered(metrics).flatMap(m => (m.left_out ? [m.left_out] : [])))
}

function notDrawn(m: MetricDefinitionResponse): string {
  const why = WHY_NOT_DRAWN[m.unavailable_reason as NoGroupsReason] ?? 'it has no group'
  return `Nothing is drawn for ${metricDisplayLabel(m)}: ${why}.`
}

/**
 * The sentences that stand IN PLACE of the chart when no variable of it has a group, or `null`
 * when there is something to draw.
 *
 * 🔴 #2030: without this the chart was everyone's number under a grouped chart's name, or, for an
 * average, an empty axis. It is the ordinary first state of a chart by a code: nobody is marked
 * fully coded yet, and who is left out says exactly that.
 */
export function groupsUnavailable(
  metrics: readonly MetricDefinitionResponse[], chartType: ChartType | null | undefined,
): NoGroupsCopy | null {
  const shown = answered(metrics)
  if (!drawsGroupsApart(chartType) || shown.length === 0 || !shown.every(m => m.unavailable_reason)) return null
  const reasons = new Set(shown.map(m => m.unavailable_reason))
  if (reasons.size > 1) {
    return { title: 'None of these variables can be drawn by this grouping.', detail: shown.map(notDrawn).join(' ') }
  }
  const copy = COPY[shown[0].unavailable_reason as NoGroupsReason]
    // A newer server's reason: say what is certain, never a guess.
    ?? { title: 'There is no group to draw here.', detail: '' }
  const who = shown[0].unavailable_reason === 'no_group_values' ? whoIsLeftOut(shown) : null
  return who ? { title: copy.title, detail: who } : copy
}

/** The same as one line, for a place that cannot act on it (a Canvas embed, an exported file). */
export function groupsUnavailableLine(
  metrics: readonly MetricDefinitionResponse[], chartType: ChartType | null | undefined,
): string | null {
  const copy = groupsUnavailable(metrics, chartType)
  if (!copy) return null
  const who = whoIsLeftOut(metrics)
  return copy.detail && copy.detail === who ? `${copy.title} ${who}` : copy.title
}

/** Why there is no chart to look at, in one breath, for the page's announcement; `null` when there
 *  is one. The words are the ones printed in its place. */
export function whyNoChart(
  metrics: readonly MetricDefinitionResponse[], chartType: ChartType | null | undefined,
): string | null {
  const withheld = chartWithheldLine(metrics)
  if (withheld) return withheld
  const copy = groupsUnavailable(metrics, chartType)
  return copy ? [copy.title, copy.detail].filter(Boolean).join(' ') : null
}

/** What is said under a grouped chart: who is in no group, then any variable with nothing drawn. */
export function chartGroupNotes(
  metrics: readonly MetricDefinitionResponse[], chartType: ChartType | null | undefined,
): string[] {
  if (!drawsGroupsApart(chartType)) return []
  const who = whoIsLeftOut(metrics)
  return [...(who ? [who] : []), ...answered(metrics).filter(m => m.unavailable_reason).map(notDrawn)]
}
