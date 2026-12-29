/** Row 62 (3b) — in a Canvas too, a variable its grouping cannot compare has its reason, not an empty plot. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import type { GroupComparisonResponse } from '@/lib/api'

vi.mock('@/components/charts/BoxPlotChart', () => ({ default: () => <i data-testid="plot" /> }))
vi.mock('@/components/charts/QQPlotChart', () => ({ default: () => <i data-testid="plot" /> }))

import ComparisonChartRouter from './ComparisonChartRouter'
import { DEFAULT_FORMATTING } from '@/lib/chart-data'

afterEach(cleanup)

const row = (label: string, i: number, test_omitted_reason: string) => ({
  label, full_label: label, source_id: i, source_type: 'column', test: null, test_omitted_reason, untested_groups: [],
  group_stats: ['a', 'b'].map(group => ({ group, n: 2, mean: 1, sd: 1, median: 1, ci_lower: null, ci_upper: null, undefined_reason: null })),
})
const data = {
  groups: ['a', 'b'], group_column_label: 'School', correction: 'holm', family_size: 0, stale_domain_ids: [],
  rows: [row('Score', 1, 'no_variance'), row('School', 2, 'forms_the_groups'), row('Both waves', 3, 'people_counted_twice')],
} as unknown as GroupComparisonResponse

describe('a saved comparison', () => {
  it.each(['comparison_box', 'comparison_qq'] as const)('%s: one plot, and a reason for each of the other two', chartType => {
    render(<ComparisonChartRouter data={data} chartType={chartType} sigLevels={{ show_05: true, show_01: true, show_001: true }}
      nonparametric={false} postHocExpanded={false} formatting={DEFAULT_FORMATTING} />)
    expect(screen.getAllByTestId('plot')).toHaveLength(1)
    expect(screen.getByText(/forms the groups, so it is not compared/)).toBeTruthy()
    expect(screen.getByText(/one person would count more than once/)).toBeTruthy()
  })
})
