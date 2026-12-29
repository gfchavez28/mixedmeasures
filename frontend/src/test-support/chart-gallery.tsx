/**
 * THE chart gallery: every chart component, drawn from fixture props in its hardest states, for
 * the real-browser check (`components/charts/chart-legibility.browser.test.tsx`, G2; D4 decided
 * 2026-12-08f).
 *
 * ## The population is enforced, not remembered
 *
 * `chart-gallery.population.test.ts` (in the ordinary `npm test` suite, so it runs wherever
 * vitest runs) scans `src/` for every component that draws a chart and fails when one is neither
 * drawn here nor listed below with its reason. A NEW chart therefore cannot ship without a case:
 * the history in the scoping's §2 — fixes that regressed because nothing checked the next chart —
 * is what this closes.
 *
 * ## What a case is
 *
 * Fixture props, never a live project: the states that break charts (44 categories, nine groups,
 * long names, an undefined group, CI whiskers, a negative bar) are too rare in the bundled example
 * to rely on, and a fixture shaped like the live chart's data is a claim the case states. Where a
 * case reproduces a filed defect, its `id` names the issue.
 *
 * Widths: `GALLERY_WIDTHS` — a chart on its page at a 1280 window (928), on a Canvas (618, the
 * embed's measured width), and a 640 window's chart (368). Phase 0 measured these three as where
 * the collisions live.
 */
import type { ReactElement } from 'react'
import VerticalBarChart from '@/components/charts/VerticalBarChart'
import GroupedScalarBarChart from '@/components/charts/GroupedScalarBarChart'
import HorizontalBarChart from '@/components/charts/HorizontalBarChart'
import FrequencyBarChart from '@/components/charts/FrequencyBarChart'
import LineChartComponent from '@/components/charts/LineChart'
import StackedHorizontalBarChart from '@/components/charts/StackedHorizontalBarChart'
import DumbbellChart from '@/components/charts/DumbbellChart'
import BoxPlotChart from '@/components/charts/BoxPlotChart'
import QQPlotChart from '@/components/charts/QQPlotChart'
import ScatterMatrix from '@/components/charts/ScatterMatrix'
import ScatterPlotModal from '@/components/charts/ScatterPlotModal'
import QualBarChart from '@/components/qualitative-analysis/QualBarChart'
import QualComparisonBar from '@/components/qualitative-analysis/QualComparisonBar'
import QualStackedBar from '@/components/qualitative-analysis/QualStackedBar'
import SaturationCurve from '@/components/qualitative-analysis/SaturationCurve'
import MissingBarChart from '@/components/data-quality/MissingBarChart'
import {
  shapeDivergingStackedBars,
  shapeGroupedScalarBars,
  type BarDatum,
  type DumbbellData,
  type GroupedFrequencySection,
  type GroupedScalarSection,
  type LineChartData,
  type StackedBarData,
} from '@/lib/chart-data'
import type {
  CorrelationCell,
  DemographicComparisonResponse,
  GroupStat,
  MetricDefinitionResponse,
  QQSummary,
  SaturationResponse,
  ScatterPair,
  SourceFrequenciesResponse,
  VariableMissingSummary,
} from '@/lib/api'
import { BARS_44_AT_928, DUMBBELL_9_GROUPS } from './chart-repros'
import type { FindingKind } from './chart-legibility'

/** Page at 1280 · Canvas embed · 640 window. */
export const GALLERY_WIDTHS = [928, 618, 368] as const

export interface GalleryCase {
  /** Unique; names the state, and the issue when the case reproduces one. */
  id: string
  /** The chart component's file, relative to `src/` — the population test matches on this. */
  component: string
  render: () => ReactElement
  /** Defaults to `GALLERY_WIDTHS`. */
  widths?: readonly number[]
  /**
   * The legend entries this case must draw, all distinguishable (#1889 (a), #1912). Omit for a
   * chart with no legend.
   */
  legendEntries?: number
  /**
   * The element whose drawing is read, when it is not the case's own box — a dialog drawn in a
   * fixed overlay (`ScatterPlotModal`) lies outside the box it was mounted in.
   */
  readFrom?: (box: HTMLElement) => HTMLElement | null
  /**
   * Findings this case is KNOWN to produce, each a filed issue — the check stays green without
   * hiding them. Each must still occur at every width it names: when the issue is fixed the
   * entry fails ("no longer occurs"), so it is removed in the fixing commit and cannot linger as
   * a blanket exemption. A finding that matches no entry fails the case as any other.
   */
  known?: readonly KnownFinding[]
}

export interface KnownFinding {
  issue: string
  kind: FindingKind
  /** Matches the finding's `what`. */
  what: RegExp
  /** The widths it occurs at; all the case's widths when omitted. */
  widths?: readonly number[]
}

// ── Fixtures ─────────────────────────────────────────────────────────────────────────────────

/** Post_Score's 44 categories with the live chart's own percentages (Phase 0's repro, #1911 (a)). */
const POST_44: BarDatum[] = BARS_44_AT_928.bars.map(([text], i) => {
  const value = parseFloat(text)
  return { label: `${42 + i}`, value, count: Math.round(value * 1.11), n: 111 }
})

const NINE_SCHOOLS = ['Brookside', 'Frankin', 'Franklin', 'Garfield', 'Jefferson', 'Lincoln', 'Maple Ridge', 'Roosevelt', 'Washington']

/** School × Grade as grouped frequency bars: nine schools, three grades (#1911 (b)). */
const SCHOOL_BY_GRADE: GroupedFrequencySection = {
  metricId: 1,
  metricName: 'School',
  groups: (
    [
      ['3', [12.5, 2.5, 10, 12.5, 12.5, 12.5, 12.5, 12.5, 12.5]],
      ['4', [12.5, 2.5, 10, 12.5, 12.5, 12.5, 12.5, 12.5, 12.5]],
      ['5', [12.5, 0, 12.5, 12.5, 12.5, 12.5, 12.5, 12.5, 12.5]],
    ] as const
  ).map(([g, values]) => ({
    groupValue: g,
    bars: NINE_SCHOOLS.map((label, i) => ({ label, value: values[i], count: 5, n: 40 })),
  })),
}

const metric = (id: number, name: string, results: unknown[]) =>
  ({ id, name, metric_type: 'mean', input_source_id: id, input_source_type: 'dataset_column', results }) as unknown as MetricDefinitionResponse
const groupResult = (v: string, mean: number | null) => ({ group_value: v, valid_n: mean == null ? 0 : 5, result_data: { mean } })
const datum = (label: string, value: number, extra: Partial<BarDatum> = {}): BarDatum => ({ label, value, n: 40, ...extra }) as BarDatum

const THREE_SCHOOLS = ['Adams', 'Brook', 'Cedar']
const scalarSection = (id: number, name: string, groups: Partial<GroupedScalarSection['groups'][number]>[]): GroupedScalarSection => ({
  metricId: id,
  metricName: name,
  groups: groups.map((x, i) => ({ groupValue: THREE_SCHOOLS[i], value: null, n: 20, ...x })),
})
const CI_THREE_SCHOOLS = [
  scalarSection(1, 'Post_Score', [{ value: 62, ciLower: 55, ciUpper: 69 }, { value: 71, ciLower: 60, ciUpper: 82 }, { value: 58, ciLower: 50.5, ciUpper: 65.5 }]),
  scalarSection(2, 'Pre_Score', [{ value: 48, ciLower: 41, ciUpper: 55 }, { value: 52.5, ciLower: 44, ciUpper: 61 }, { value: 50, ciLower: 46, ciUpper: 54 }]),
]

/** A qualitative source-frequency response: three codes, grouped by role, one group nearly empty. */
const qualByRole = (counts: Record<string, number>): SourceFrequenciesResponse =>
  ({
    group_by: 'role',
    codes: ['Barriers', 'Cost', 'Trust'].map((name, i) => ({
      id: i + 1, name, color: null, category_id: null, category_name: null, is_universal: false, numeric_id: i + 1, participant_count: 0, record_count: 0,
    })),
    sources: [{
      source_type: 'conversation', source_id: 900, source_label: 'Interview 1', dataset_id: null, dataset_name: null,
      total_segments: 500, total_word_count: 5000, coded_segments: 500, import_order: 0,
      code_counts: { '1': { count: 50, word_count: 500 }, '2': { count: 30, word_count: 300 }, '3': { count: 20, word_count: 200 } },
      groups: Object.fromEntries(Object.entries(counts).map(([grp, n], k) => [grp, {
        total_segments: 250, total_word_count: 2500, coded_segments: 250,
        code_counts: { '1': { count: n, word_count: n * 10 }, '2': { count: 20 + k * 30, word_count: 200 }, '3': { count: 2 + k, word_count: 20 } },
      }])),
    }],
    totals: {
      total_segments: 500, total_word_count: 5000, coded_segments: 500, total_sources: 1, total_conversations: 1, total_documents: 0,
      total_observations: 0, total_text_columns: 0, coded_transcript_segments: 500, coded_texts: 0, total_participants: 0, total_records: 0,
      unlinked_speaker_count: 0,
    },
  }) as unknown as SourceFrequenciesResponse

/** Two long-named variables across the nine schools (the D3 tests' shape): nine groups, a pattern past eight. */
const NINE_SCHOOL_SECTIONS: GroupedScalarSection[] = ['Pre_Score', 'Post_Score'].map((v, i) => ({
  metricId: i + 1,
  metricName: `Student Assessments: ${v}`,
  groups: NINE_SCHOOLS.map((g, gi) => ({ groupValue: g, value: 60 + gi + i, n: 9 })),
}))

const LIKERT = ['Strongly disagree', 'Disagree', 'Neutral', 'Agree', 'Strongly agree']

/** One Likert item, ungrouped; counts by answer. */
const likertItem = (counts: number[]): MetricDefinitionResponse => {
  const n = counts.reduce((a, b) => a + b, 0)
  const byLabel = (vals: number[]) => Object.fromEntries(LIKERT.map((l, i) => [l, vals[i]]))
  return {
    id: 1, name: 'Q1', input_source_label: 'Q1 The sessions were useful', origin_context: null, metric_type: 'frequency_distribution',
    results: [{
      id: 1, group_value: null, valid_n: n, total_n: n, computed_at: '2026-12-08T00:00:00Z',
      result_data: { scale_order: LIKERT, counts: byLabel(counts), percentages: byLabel(counts.map(c => (c / n) * 100)) },
    }],
  } as unknown as MetricDefinitionResponse
}

/** Math_Anxiety (1–3) by the nine schools, as grouped frequency bars (the D3 test's shape). */
const ANXIETY_BY_SCHOOL = {
  id: 1, name: 'Math_Anxiety', input_source_label: 'Student Assessments: Math_Anxiety', origin_context: null, metric_type: 'frequency_distribution',
  results: NINE_SCHOOLS.map((g, gi) => ({
    id: gi + 1, group_value: g, valid_n: 10, total_n: 10, computed_at: '2026-12-08T00:00:00Z',
    result_data: { scale_order: ['1', '2', '3'], counts: { 1: 3, 2: 3, 3: 4 }, percentages: { 1: 30, 2: 30, 3: 40 } },
  })),
} as unknown as MetricDefinitionResponse

/** Nine schools over two long-named variables, as lines (#1912: colour, marker and dash cycled together at four). */
const NINE_LINES: LineChartData = {
  xLabels: ['Student Assessments: Pre_Score', 'Student Assessments: Post_Score'],
  series: NINE_SCHOOLS.map((g, gi) => ({
    groupValue: g,
    points: ['Student Assessments: Pre_Score', 'Student Assessments: Post_Score'].map((label, i) => ({ label, metricId: i + 1, value: 60 + gi + i, n: 9 })),
  })),
}

/** Six long-named variables, one ungrouped line — the slanted names under a narrow plot. */
const SIX_VARIABLE_LINE: LineChartData = {
  xLabels: ['Q1 The sessions were useful', 'Q2 The pace was right', 'Q3 I would come again', 'Q4 Materials were clear', 'Q5 Facilitator', 'Q6 Overall'],
  series: [{
    groupValue: null,
    points: ['Q1 The sessions were useful', 'Q2 The pace was right', 'Q3 I would come again', 'Q4 Materials were clear', 'Q5 Facilitator', 'Q6 Overall']
      .map((label, i) => ({ label, metricId: i + 1, value: 3 + (i % 3) * 0.4, n: 40 })),
  }],
}

const STACK_COLOURS = ['#1d4ed8', '#0f766e', '#7c3aed', '#b45309', '#be123c']
/** A stacked-bar data set: answers, and per row the count of each (the step 3b tests' builder). */
const stacked = (responses: string[], rows: [string, number[]][]): StackedBarData => ({
  responseLabels: responses,
  colors: Object.fromEntries(responses.map((r, i) => [r, STACK_COLOURS[i % STACK_COLOURS.length]])),
  rows: rows.map(([label, counts], i) => {
    const n = counts.reduce((a, b) => a + b, 0)
    return {
      label, fullLabel: label, metricId: i + 1, totalN: n,
      segments: responses.map((r, j) => ({ label: r, count: counts[j], percentage: (counts[j] / n) * 100 })),
    }
  }),
})
const LIKERT_ROWS: [string, number[]][] = [
  ['Q1 The sessions were useful', [10, 20, 30, 25, 15]],
  ['Q2 The pace was right', [25, 15, 20, 15, 25]],
  ['Q3 I would come again', [1, 2, 4, 40, 53]],
  ['Student Assessments: Math_Anxiety', [0, 20, 20, 30, 30]],
]

/** Post_Score across the nine schools with the live chart's values and intervals (#1889, lanes from three groups). */
const DUMBBELL_CI: Record<string, [number, number]> = {
  Brookside: [68.2, 79.2], Frankin: [0.8, 153.2], Franklin: [79.9, 91.7], Garfield: [52.6, 67.4],
  Jefferson: [62.0, 77.9], Lincoln: [61.8, 73.5], 'Maple Ridge': [73.7, 86.1], Roosevelt: [58.7, 81.3],
  Washington: [53.2, 68.1],
}
const DUMBBELL_N: Record<string, number> = {
  Brookside: 15, Frankin: 2, Franklin: 13, Garfield: 12, Jefferson: 15, Lincoln: 15, 'Maple Ridge': 15, Roosevelt: 12, Washington: 11,
}
const DUMBBELL_NINE: DumbbellData = {
  groupValues: DUMBBELL_9_GROUPS.dots.map(d => d.group),
  rows: [{
    label: 'Post_Score',
    metricId: 1,
    dots: DUMBBELL_9_GROUPS.dots.map(d => ({
      groupValue: d.group, value: parseFloat(d.text), n: DUMBBELL_N[d.group],
      ciLower: DUMBBELL_CI[d.group][0], ciUpper: DUMBBELL_CI[d.group][1], ciMethod: 't_interval',
    })),
  }],
}
/** Two groups, no intervals, three variables: the one-line rows whose labels are placed chart-wide (D2). */
const DUMBBELL_TWO: DumbbellData = {
  groupValues: ['Treatment', 'Control'],
  rows: [['Pre_Score', 61.2, 61.9], ['Post_Score', 74.1, 73.3], ['Student Assessments: Math_Anxiety', 2.1, 2.2]].map(([label, a, b], i) => ({
    label: label as string,
    metricId: i + 1,
    dots: [
      { groupValue: 'Treatment', value: a as number, n: 20 },
      { groupValue: 'Control', value: b as number, n: 20 },
    ],
  })),
}

/**
 * #1932 — the dumbbell laid out in its own width: shares across 0–100 % (the axis's widest labels,
 * *100%*) in four lanes with dataset-qualified names, at a 640 window's 368 px where the name column
 * is held to 147 px and the value column takes its share.
 */
const DUMBBELL_PERCENT_LANES: DumbbellData = {
  groupValues: ['Grade 3 (Morning)', 'Grade 4 (Morning)', 'Grade 5 (Afternoon)', 'Grade 6 (Afternoon)'],
  rows: [['Student Assessments: Math_Anxiety', [3.4, 41.2, 77.8, 96.9]], ['Student Assessments: Reading_Confidence', [12.5, 50, 62.5, 100]]].map(([label, values], i) => ({
    label: label as string,
    metricId: i + 1,
    dots: (values as number[]).map((value, k) => ({ groupValue: ['Grade 3 (Morning)', 'Grade 4 (Morning)', 'Grade 5 (Afternoon)', 'Grade 6 (Afternoon)'][k], value, n: 24 })),
  })),
}
/** #1932 — a mean over a large range: the range's own step (20) put 26 labels on the axis. */
const DUMBBELL_WIDE_RANGE: DumbbellData = {
  groupValues: ['Treatment', 'Control'],
  rows: [['Minutes of practice per week', 12, 488], ['Words read in the session', 140, 360]].map(([label, a, b], i) => ({
    label: label as string,
    metricId: i + 1,
    dots: [
      { groupValue: 'Treatment', value: a as number, n: 30 },
      { groupValue: 'Control', value: b as number, n: 30 },
    ],
  })),
}

const boxStat = (name: string, n: number, centre: number): GroupStat =>
  ({
    group: name, n, mean: centre, sd: 2, median: centre, ci_lower: centre - 1, ci_upper: centre + 1, undefined_reason: null,
    box: {
      min: centre - 4, q1: centre - 2, median: centre, q3: centre + 2, max: centre + 4, whisker_low: centre - 4, whisker_high: centre + 4,
      outliers: [centre + 7], outliers_omitted: 0, quartile_method: 'type7_linear', whisker_rule: 'tukey_1_5_iqr',
    },
  }) as GroupStat

const qqSummary = (n: number): QQSummary => ({
  points: Array.from({ length: n }, (_, i) => {
    const t = -2.2 + (4.4 * i) / (n - 1)
    return { theoretical: t, sample: 3 * t + (i % 5) * 0.3 }
  }),
  points_omitted: 0, n, ppcc: 0.9958, line_slope: 3.05, line_intercept: -0.12, singleton_groups: [],
  plotting_position: 'r_ppoints_blom_hazen', reference_line: 'qqline_quartiles_type7', undefined_reason: null,
})

const SCATTER_VARS = ['Pre_Score', 'Post_Score', 'Math_Anxiety']
const scatterPair = (xi: number, yi: number): ScatterPair => {
  const x = Array.from({ length: 40 }, (_, i) => 40 + i)
  return {
    x_index: xi, y_index: yi, x_label: SCATTER_VARS[xi], y_label: SCATTER_VARS[yi],
    x, y: x.map((v, i) => v * 0.8 + (i % 7) * 2), record_ids: x.map((_, i) => i + 1), groups: null, n: 40,
    regression: { slope: 0.8, intercept: 5, r_squared: 0.81, r: 0.9, p: 0.0001, undefined_reason: null },
  }
}
const SCATTER_PAIRS = [scatterPair(0, 1), scatterPair(0, 2), scatterPair(1, 2)]
const CORRELATIONS: CorrelationCell[][] = SCATTER_VARS.map((_, i) =>
  SCATTER_VARS.map((__, j) => ({ r: i === j ? 1 : 0.42, p: i === j ? null : 0.01, p_adjusted: i === j ? null : 0.03, n: 40, undefined_reason: null })))

const NINE_SCHOOL_COMPARISON = {
  groups: NINE_SCHOOLS,
  group_totals: Object.fromEntries(NINE_SCHOOLS.map(g => [g, { n: 10, participants: 10, total_segments: 10, total_word_count: 100, without_coding: 0 }])),
  codes: ['Trust', 'Barriers to attending', 'Cost'].map((name, ci) => ({
    code_id: ci + 1, code_name: name, category_name: null,
    by_group: Object.fromEntries(NINE_SCHOOLS.map((g, gi) => [g, { count: gi + 1 + ci, proportion: (gi + 1 + ci) / 12, undefined_reason: null, passages: gi + 1 }])),
    delta_proportion: null, test: null,
  })),
} as unknown as DemographicComparisonResponse

/** Codes as rows, a source per segment (the step 3b test's shape), with as many codes as asked. */
const qualSources = (codeNames: string[], sources: [string, number[]][]): SourceFrequenciesResponse =>
  ({
    group_by: null,
    codes: codeNames.map((name, i) => ({
      id: 101 + i, name, color: null, category_id: null, category_name: null, is_universal: false, numeric_id: i + 1, participant_count: 0, record_count: 0,
    })),
    sources: sources.map(([label, counts], si) => ({
      source_type: 'conversation', source_id: 900 + si, source_label: label, dataset_id: null, dataset_name: null,
      total_segments: 300, total_word_count: 6000, coded_segments: 200, import_order: si,
      code_counts: Object.fromEntries(codeNames.map((_, j) => [String(101 + j), { count: counts[j % counts.length], word_count: counts[j % counts.length] * 10 }])),
      groups: null,
    })),
    totals: {
      total_segments: 300 * sources.length, total_word_count: 6000 * sources.length, coded_segments: 200 * sources.length, total_sources: sources.length,
      total_conversations: sources.length, total_documents: 0, total_observations: 0, total_text_columns: 0, coded_transcript_segments: 200 * sources.length,
      coded_texts: 0, total_participants: 0, total_records: 0, unlinked_speaker_count: 0,
    },
  }) as unknown as SourceFrequenciesResponse
const TWELVE_CODES = ['Barriers', 'Cost', 'Distance', 'Trust in staff', 'Scheduling conflicts', 'Childcare', 'Transport', 'Language', 'Stigma', 'Word of mouth', 'Outreach', 'Follow-up']

const saturationCurve = (n: number): SaturationResponse => ({
  points: Array.from({ length: n }, (_, i) => ({
    source_index: i, source_label: `C${i + 1}`, source_type: 'conversation',
    cumulative_unique_codes: Math.round(30 * (1 - Math.exp(-i / 8))) + 1, new_codes_this_source: i < 20 ? 1 : 0, new_code_names: [`Code ${i + 1}`],
  })),
  total_unique_codes: 31, total_sources: n, category_level: false, ordering: 'import_date',
})

const missingSummary = (name: string, pct: number, i: number): VariableMissingSummary => ({
  column_id: i + 1, variable_name: name, full_label: name, dataset_id: 1, dataset_name: 'Student Assessments', column_type: 'numeric',
  n_total: 111, n_valid: Math.round(111 * (1 - pct / 100)), n_missing: Math.round((111 * pct) / 100), pct_missing: pct,
  n_empty: Math.round((111 * pct) / 100), n_na: 0,
})
const MISSING_TWELVE = [
  'Pre_Score', 'Post_Score', 'Math_Anxiety', 'Q1 The sessions were useful', 'Q2 The pace was right', 'Q3 I would come again',
  'Attendance', 'Grade', 'School', 'Parent_Education_Level', 'Free_Lunch_Eligible', 'Comments',
].map((n, i) => missingSummary(n, [2.7, 0.9, 12.6, 35.1, 4.5, 0, 50.5, 1.8, 0.9, 22.5, 7.2, 64.9][i], i))

// ── Cases ────────────────────────────────────────────────────────────────────────────────────

export const GALLERY: readonly GalleryCase[] = [
  // VerticalBarChart
  {
    id: 'vertical-44-means-1911a',
    component: 'components/charts/VerticalBarChart.tsx',
    render: () => <VerticalBarChart scalarData={POST_44} metricType="mean" />,
  },
  {
    id: 'vertical-44-frequencies-outside-1911a',
    component: 'components/charts/VerticalBarChart.tsx',
    render: () => <VerticalBarChart frequencyData={POST_44} formatting={{ dataLabels: 'outside' }} />,
  },
  {
    id: 'vertical-grouped-9x3-1911b',
    component: 'components/charts/VerticalBarChart.tsx',
    render: () => <VerticalBarChart groupedFrequencyData={SCHOOL_BY_GRADE} groupValues={['3', '4', '5']} formatting={{ dataLabels: 'outside' }} />,
    legendEntries: 3,
  },
  {
    id: 'vertical-undefined-group-1430',
    component: 'components/charts/VerticalBarChart.tsx',
    render: () => (
      <VerticalBarChart
        groupedScalarData={shapeGroupedScalarBars([metric(1, 'Q1', [groupResult('A', 2), groupResult('B', 3), groupResult('C', null)])], ['A', 'B', 'C'])}
        groupValues={['A', 'B', 'C']}
        metricType="mean"
      />
    ),
    legendEntries: 3,
  },
  // GroupedScalarBarChart
  {
    id: 'grouped-scalar-ci-outside-1889',
    component: 'components/charts/GroupedScalarBarChart.tsx',
    render: () => <GroupedScalarBarChart sections={CI_THREE_SCHOOLS} groupValues={THREE_SCHOOLS} metricType="mean" showCI />,
    legendEntries: 3,
  },
  {
    id: 'grouped-scalar-ci-inside-1922',
    component: 'components/charts/GroupedScalarBarChart.tsx',
    render: () => <GroupedScalarBarChart sections={CI_THREE_SCHOOLS} groupValues={THREE_SCHOOLS} metricType="mean" showCI formatting={{ dataLabels: 'inside' }} />,
    legendEntries: 3,
  },
  // HorizontalBarChart
  {
    id: 'horizontal-ci-with-n',
    component: 'components/charts/HorizontalBarChart.tsx',
    render: () => (
      <HorizontalBarChart
        data={[datum('Q1 Attended', 50, { n: 12, ciLower: 40, ciUpper: 61 }), datum('Q2 Useful', 30, { n: 9, ciLower: 22, ciUpper: 38 }), datum('Q3 Again', 72, { n: 30, ciLower: 64, ciUpper: 80 })]}
        metricType="proportion"
        showCI
        showVariableN="all"
        isAnimationActive={false}
      />
    ),
  },
  {
    id: 'horizontal-inside-short-bar',
    component: 'components/charts/HorizontalBarChart.tsx',
    render: () => (
      <HorizontalBarChart data={[datum('Agree', 90), datum('Unsure', 3), datum('Disagree', 60)]} metricType="proportion" formatting={{ dataLabels: 'inside', xAxisMax: 100 }} isAnimationActive={false} />
    ),
  },
  {
    id: 'horizontal-negative-1922',
    component: 'components/charts/HorizontalBarChart.tsx',
    render: () => <HorizontalBarChart data={[datum('Change in score', -2.5), datum('Other', 3), datum('Third', -0.8)]} metricType="mean" isAnimationActive={false} />,
  },
  {
    id: 'horizontal-long-values',
    component: 'components/charts/HorizontalBarChart.tsx',
    render: () => (
      <HorizontalBarChart
        data={[datum('Hours per week', 1000, { n: 12345 }), datum('Days', 300, { n: 12345 })]}
        metricType="mean"
        showVariableN="all"
        formatting={{ xAxisMin: 0, xAxisMax: 1000 }}
        isAnimationActive={false}
      />
    ),
  },
  // A reference line's value, above the plot on its line (`ReferenceLabelLayer`; #1931, which these
  // two cases found — recharts drew it outside the chart): one on a bar's end and its CI, and one
  // at the axis's far end, where a centred label has half its room.
  {
    id: 'horizontal-reference-line-on-a-bar',
    component: 'components/charts/HorizontalBarChart.tsx',
    render: () => (
      <HorizontalBarChart
        data={[datum('Q1 Attended', 50, { n: 12, ciLower: 40, ciUpper: 61 }), datum('Q2 Useful', 30, { n: 9, ciLower: 22, ciUpper: 38 }), datum('Q3 Again', 72, { n: 30, ciLower: 64, ciUpper: 80 })]}
        metricType="proportion"
        showCI
        formatting={{ referenceLine: 50 }}
        isAnimationActive={false}
      />
    ),
  },
  {
    id: 'grouped-scalar-reference-line-at-axis-end',
    component: 'components/charts/GroupedScalarBarChart.tsx',
    render: () => (
      <GroupedScalarBarChart sections={CI_THREE_SCHOOLS} groupValues={THREE_SCHOOLS} metricType="mean" showCI formatting={{ xAxisMin: 0, xAxisMax: 100, referenceLine: 100 }} />
    ),
    legendEntries: 3,
  },
  // QualBarChart
  {
    id: 'qual-grouped-inside',
    component: 'components/qualitative-analysis/QualBarChart.tsx',
    render: () => (
      <QualBarChart data={qualByRole({ Staff: 400, Visitor: 1, Family: 60 })} valueMode="count" denominatorMode="total" sortOrder="import" customOrder={[]} grouped dataLabels="inside" />
    ),
    legendEntries: 3,
  },
  {
    id: 'qual-grouped-outside',
    component: 'components/qualitative-analysis/QualBarChart.tsx',
    render: () => (
      <QualBarChart data={qualByRole({ Staff: 400, Visitor: 1, Family: 60 })} valueMode="count" denominatorMode="total" sortOrder="import" customOrder={[]} grouped dataLabels="outside" />
    ),
    legendEntries: 3,
  },
  {
    id: 'qual-codes-ungrouped',
    component: 'components/qualitative-analysis/QualBarChart.tsx',
    render: () => (
      <QualBarChart data={qualSources(TWELVE_CODES, [['Interview 1', [40, 1, 30, 12]]])} valueMode="count" denominatorMode="total" sortOrder="import" customOrder={[]} dataLabels="outside" />
    ),
  },
  // Nine groups: eight colours, then a pattern (D3) — every legend entry must differ.
  {
    id: 'vertical-grouped-means-9-schools-d3',
    component: 'components/charts/VerticalBarChart.tsx',
    render: () => <VerticalBarChart groupedScalarData={NINE_SCHOOL_SECTIONS} groupValues={NINE_SCHOOLS} metricType="mean" />,
    legendEntries: 9,
  },
  {
    id: 'grouped-scalar-9-schools-d3',
    component: 'components/charts/GroupedScalarBarChart.tsx',
    render: () => <GroupedScalarBarChart sections={NINE_SCHOOL_SECTIONS} groupValues={NINE_SCHOOLS} metricType="mean" />,
    legendEntries: 9,
  },
  {
    id: 'horizontal-long-names-1924',
    component: 'components/charts/HorizontalBarChart.tsx',
    render: () => (
      <HorizontalBarChart
        data={[datum('Student Assessments: Math_Anxiety', 2.4), datum('Q1 The sessions were useful to my practice', 3.8), datum('Q2', 3.1)]}
        metricType="mean"
        isAnimationActive={false}
      />
    ),
  },
  // FrequencyBarChart
  {
    id: 'frequency-likert',
    component: 'components/charts/FrequencyBarChart.tsx',
    render: () => <FrequencyBarChart metrics={[likertItem([0, 4, 6, 7, 3])]} display="percentage" />,
  },
  {
    id: 'frequency-grouped-9-schools-d3',
    component: 'components/charts/FrequencyBarChart.tsx',
    render: () => <FrequencyBarChart metrics={[ANXIETY_BY_SCHOOL]} />,
    legendEntries: 9,
  },
  // LineChart
  {
    id: 'line-9-schools-1912',
    component: 'components/charts/LineChart.tsx',
    render: () => <LineChartComponent data={NINE_LINES} metricType="mean" />,
    legendEntries: 9,
  },
  {
    id: 'line-six-long-names',
    component: 'components/charts/LineChart.tsx',
    render: () => <LineChartComponent data={SIX_VARIABLE_LINE} metricType="mean" />,
  },
  // StackedHorizontalBarChart
  {
    id: 'stacked-likert-count',
    component: 'components/charts/StackedHorizontalBarChart.tsx',
    render: () => <StackedHorizontalBarChart data={stacked(LIKERT, LIKERT_ROWS)} mode="count" />,
    legendEntries: 5,
  },
  {
    id: 'stacked-likert-100',
    component: 'components/charts/StackedHorizontalBarChart.tsx',
    render: () => <StackedHorizontalBarChart data={stacked(LIKERT, LIKERT_ROWS)} mode="100%" />,
    legendEntries: 5,
  },
  {
    id: 'stacked-diverging-1923',
    component: 'components/charts/StackedHorizontalBarChart.tsx',
    render: () => (
      <StackedHorizontalBarChart data={stacked(LIKERT, [])} mode="100%" divergingData={shapeDivergingStackedBars(stacked(LIKERT, LIKERT_ROWS), 'Neutral', 'center', false)} />
    ),
    legendEntries: 5,
  },
  // DumbbellChart
  {
    id: 'dumbbell-9-lanes-ci-1889',
    component: 'components/charts/DumbbellChart.tsx',
    render: () => <DumbbellChart data={DUMBBELL_NINE} showCI metricType="mean" />,
  },
  {
    id: 'dumbbell-two-groups-one-line',
    component: 'components/charts/DumbbellChart.tsx',
    render: () => <DumbbellChart data={DUMBBELL_TWO} metricType="mean" />,
  },
  {
    id: 'dumbbell-percent-lanes-long-names-1932',
    component: 'components/charts/DumbbellChart.tsx',
    render: () => <DumbbellChart data={DUMBBELL_PERCENT_LANES} metricType="percent_responding" showVariableN="all" />,
  },
  {
    id: 'dumbbell-mean-wide-range-1932',
    component: 'components/charts/DumbbellChart.tsx',
    render: () => <DumbbellChart data={DUMBBELL_WIDE_RANGE} metricType="mean" />,
  },
  // BoxPlotChart
  {
    id: 'boxplot-9-long-names',
    component: 'components/charts/BoxPlotChart.tsx',
    render: () => <BoxPlotChart groups={Array.from({ length: 9 }, (_, i) => boxStat(`Long School Name ${i}`, 15, 50 + i * 2))} valueLabel="Post_Score" />,
  },
  {
    id: 'boxplot-two-groups',
    component: 'components/charts/BoxPlotChart.tsx',
    render: () => <BoxPlotChart groups={[boxStat('Treatment', 20, 74), boxStat('Control', 20, 70)]} valueLabel="Post_Score" />,
  },
  // QQPlotChart
  {
    id: 'qq-forty-points',
    component: 'components/charts/QQPlotChart.tsx',
    render: () => <QQPlotChart qq={qqSummary(40)} valueLabel="Post_Score" />,
  },
  // ScatterMatrix and the scatter it opens
  {
    id: 'scatter-matrix-three',
    component: 'components/charts/ScatterMatrix.tsx',
    render: () => (
      <ScatterMatrix labels={SCATTER_VARS} fullLabels={SCATTER_VARS.map(v => `Student Assessments: ${v}`)} pairs={SCATTER_PAIRS} correlationMatrix={CORRELATIONS} correlationBasis={{ correction: 'holm', family_size: 3 }} showRegLine showJitter={false} />
    ),
  },
  // …and with jitter, which can lift a point above the plot's top (#1930's strip allows for it): the
  // highest points carry record id 4463, whose vertical jitter is the largest upward one (+0.1499 of
  // `jitterOffset`'s ±0.15) — ids 1…40 happen to jitter the top points DOWN, and test nothing.
  {
    id: 'scatter-matrix-three-jitter',
    component: 'components/charts/ScatterMatrix.tsx',
    render: () => (
      <ScatterMatrix
        labels={SCATTER_VARS}
        fullLabels={SCATTER_VARS.map(v => `Student Assessments: ${v}`)}
        pairs={SCATTER_PAIRS.map(p => ({ ...p, record_ids: p.record_ids.map((id, i) => (p.y[i] === Math.max(...p.y) ? 4463 : id)) }))}
        correlationMatrix={CORRELATIONS}
        correlationBasis={{ correction: 'holm', family_size: 3 }}
        showRegLine
        showJitter
      />
    ),
  },
  {
    id: 'scatter-modal',
    component: 'components/charts/ScatterPlotModal.tsx',
    render: () => <ScatterPlotModal pair={scatterPair(0, 1)} showRegLine showJitter={false} onClose={() => {}} />,
    // A fixed 500-px drawing in a fixed overlay: one width, read from the panel that holds it.
    widths: [928],
    readFrom: box => box.querySelector('svg')?.closest<HTMLElement>('[tabindex="-1"]') ?? null,
  },
  // QualComparisonBar
  {
    id: 'qual-comparison-9-schools-d3',
    component: 'components/qualitative-analysis/QualComparisonBar.tsx',
    render: () => <QualComparisonBar data={NINE_SCHOOL_COMPARISON} />,
    legendEntries: 9,
  },
  // QualStackedBar
  {
    id: 'qual-stacked-inside-1916',
    component: 'components/qualitative-analysis/QualStackedBar.tsx',
    render: () => (
      <QualStackedBar
        data={qualSources(['Barriers', 'Cost', 'Distance'], [['Interview 1', [40, 1, 30]], ['Interview 2', [40, 240, 30]]])}
        orientation="codes-rows"
        sortOrder="import"
        customOrder={[]}
        dataLabels="inside"
      />
    ),
    legendEntries: 2,
  },
  {
    // Ten codes, the palette's size: past ten this chart's colours come round again WITHOUT a
    // pattern — a call stated at 12-08e (scoping §17 call 6), not a defect this check reports.
    id: 'qual-stacked-10-codes-sources-rows',
    component: 'components/qualitative-analysis/QualStackedBar.tsx',
    render: () => (
      <QualStackedBar
        data={qualSources(TWELVE_CODES.slice(0, 10), [['Interview 1', [40, 1, 30, 12]], ['Interview 2', [8, 24, 3, 19]], ['Focus group', [5, 5, 5, 5]]])}
        orientation="sources-rows"
        sortOrder="import"
        customOrder={[]}
        dataLabels="outside"
      />
    ),
    legendEntries: 10,
  },
  // SaturationCurve
  {
    id: 'saturation-30-sources',
    component: 'components/qualitative-analysis/SaturationCurve.tsx',
    render: () => <SaturationCurve data={saturationCurve(30)} answersSelected={false} />,
  },
  {
    id: 'saturation-130-sources-1911d',
    component: 'components/qualitative-analysis/SaturationCurve.tsx',
    render: () => <SaturationCurve data={saturationCurve(130)} answersSelected={false} />,
  },
  // MissingBarChart (Data Quality)
  {
    id: 'missing-twelve-variables',
    component: 'components/data-quality/MissingBarChart.tsx',
    render: () => <MissingBarChart variables={MISSING_TWELVE} />,
  },
]
