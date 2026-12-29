/**
 * #1944's sibling — the Descriptives *Hide groups* filter under TWO groupings lists each
 * dimension's values in the chart's label order (`compareValueLabels`, #406).
 *
 * Under a crossed Group by the filter splits each composite group (`9 · North`) into its two
 * dimensions and lists each dimension's values. Both lists were a bare `.sort()`, so a Grade
 * dimension read 10, 11, 12, 9 — the same text comparison #1944 removed from the Comparisons
 * panel. Under ONE grouping the filter lists the groups as it is handed them, already in that
 * order; that branch is not touched and is the control here.
 */
import { describe, it, expect, afterEach, vi } from 'vitest'
import { render, screen, cleanup, within } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'

import ChartOptionsPanel from './ChartOptionsPanel'
import { DEFAULT_FORMATTING } from '@/lib/chart-data'
import type { AnalysisColumnItem, AnalysisColumnsResponse } from '@/lib/api'

afterEach(cleanup)

const variable = (id: number, name: string, over: Partial<AnalysisColumnItem> = {}): AnalysisColumnItem => ({
  id, dataset_id: 1, dataset_name: 'Survey', column_code: null, column_name: name, column_text: name,
  column_type: 'nominal', scale_labels: null, equivalence_group_id: null, domain_ids: [], ...over,
})
/** One survey's grouping variables, as the payload lists them. */
const survey = (...columns: AnalysisColumnItem[]): AnalysisColumnsResponse => ({
  datasets: [{ id: 1, name: 'Survey', columns }], demographics: [], domains: [], people_dataset_id: null,
})
/** Two variables of it are charted, neither of them one that groups. */
const CHARTED = { datasetIds: new Set([1]), columnIds: new Set([101, 102]), domainIds: new Set<number>() }

type Props = React.ComponentProps<typeof ChartOptionsPanel>

function renderPanel(over: Partial<Props>) {
  const props: Props = {
    chartType: 'horizontal_bar',
    metricType: 'frequency_distribution',
    sortOrder: 'none',
    display: 'percentage',
    scaling: 'relative',
    scaleOrder: 'natural',
    selectionHasOrderedScale: false,
    variableCount: 1,
    groupingColumnId: 7,
    groupingColumnId2: null,
    excludeValues: [],
    hiddenResponseOptions: [],
    hiddenGroupValues: [],
    availableGroupValues: [],
    onHiddenGroupValuesChange: vi.fn(),
    groupOrganization: 'variable-first',
    onGroupOrganizationChange: vi.fn(),
    analysisColumns: survey(variable(7, 'Grade'), variable(8, 'Region')),
    responseLabels: ['Yes', 'No'],
    canGroupBy: true,
    charted: CHARTED,
    chartTitle: '',
    chartSubtitle: '',
    chartFootnote: '',
    formatting: DEFAULT_FORMATTING,
    showCI: false,
    showChartN: false,
    showGroupN: false,
    showVariableN: 'off',
    showSampleSizes: true,
    labelMode: 'short',
    hasShortLabels: false,
    customOrder: [],
    metricLabels: new Map(),
    isComputing: false,
    onLabelModeChange: vi.fn(),
    onCustomOrderChange: vi.fn(),
    onSortChange: vi.fn(),
    onDisplayChange: vi.fn(),
    onScalingChange: vi.fn(),
    onScaleOrderChange: vi.fn(),
    onGroupingChange: vi.fn(),
    onGrouping2Change: vi.fn(),
    onExcludeValuesChange: vi.fn(),
    onHiddenResponseOptionsChange: vi.fn(),
    onTitleChange: vi.fn(),
    onSubtitleChange: vi.fn(),
    onFootnoteChange: vi.fn(),
    onFormattingChange: vi.fn(),
    onShowCIChange: vi.fn(),
    onToggleSampleSizes: vi.fn(),
    onShowChartNChange: vi.fn(),
    onShowGroupNChange: vi.fn(),
    onShowVariableNChange: vi.fn(),
    ...over,
  }
  return render(<ChartOptionsPanel {...props} />)
}

/** Each checkbox's label inside the *Hide groups* row, top to bottom. */
const hideGroupLabels = () => within(screen.getByRole('group', { name: 'Hide groups' }))
  .getAllByRole('checkbox')
  .map(b => b.closest('label')?.textContent)

const SEP = ' · '

describe('#1944 sibling — Hide groups under two groupings', () => {
  it('lists both dimensions numerically: grades 9, 10, 11, 12 and regions 3, 20', () => {
    const composites: string[] = []
    // Handed in an order no sort produces, so the panel's own order is what is measured.
    for (const g of ['12', '9', '11', '10']) for (const r of ['20', '3']) composites.push(`${g}${SEP}${r}`)
    renderPanel({ groupingColumnId2: 8, availableGroupValues: composites })
    expect(hideGroupLabels()).toEqual(['9', '10', '11', '12', '3', '20'])
  })

  it('text labels stay alphabetical, as the server orders them', () => {
    const composites = ['10', '9'].flatMap(g => ['South', 'North'].map(r => `${g}${SEP}${r}`))
    renderPanel({ groupingColumnId2: 8, availableGroupValues: composites })
    expect(hideGroupLabels()).toEqual(['9', '10', 'North', 'South'])
  })

  it('control: under one grouping the groups are listed as handed in', () => {
    renderPanel({ availableGroupValues: ['9', '10', '11', '12'] })
    expect(hideGroupLabels()).toEqual(['9', '10', '11', '12'])
  })
})
