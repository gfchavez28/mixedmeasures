/**
 * #2026 / row 62 (3c-2) — the panel's *Group by* and *Group by 2*, as a researcher meets them. What
 * the menus hold is `lib/chart-groupings.test.ts`'s; this pins that the panel asks it, sends what
 * was chosen, names each control, and says why where there is no menu.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import ChartOptionsPanel from './ChartOptionsPanel'
import { DEFAULT_FORMATTING } from '@/lib/chart-data'
import type { AnalysisColumnItem, AnalysisColumnsResponse } from '@/lib/api'
import type { SharedGrouping } from '@/lib/chart-groupings'

afterEach(cleanup)

const col = (id: number, dataset_id: number, name: string, type = 'nominal'): AnalysisColumnItem => ({
  id, dataset_id, dataset_name: dataset_id === 9 ? 'Participants' : 'Survey', column_code: null, column_name: name,
  column_text: name, column_type: type, scale_labels: null, equivalence_group_id: null, domain_ids: [],
})
const DATA: AnalysisColumnsResponse = {
  datasets: [
    { id: 1, name: 'Survey', participant_linked: true, columns: [col(7, 1, 'School'), col(8, 1, 'Returned', 'binary')] },
    { id: 9, name: 'Participants', participant_linked: true, columns: [col(91, 9, 'Trust (code)', 'binary')] },
  ],
  demographics: [], domains: [], people_dataset_id: 9,
}
const SHARED: SharedGrouping[] = [{
  anchor: { id: 7, column_name: 'School', column_text: 'School', dataset_id: 1, dataset_name: 'Survey', subtype: null },
  label: 'School', datasetNames: ['Survey', 'Autumn'],
}]

type Props = React.ComponentProps<typeof ChartOptionsPanel>
function panelProps(over: Partial<Props> = {}) {
  const fns = Object.fromEntries([
    'onHiddenGroupValuesChange', 'onGroupOrganizationChange', 'onLabelModeChange', 'onCustomOrderChange', 'onSortChange',
    'onDisplayChange', 'onScalingChange', 'onScaleOrderChange', 'onGroupingChange', 'onGrouping2Change', 'onExcludeValuesChange',
    'onHiddenResponseOptionsChange', 'onTitleChange', 'onSubtitleChange', 'onFootnoteChange', 'onFormattingChange', 'onShowCIChange',
    'onToggleSampleSizes', 'onShowChartNChange', 'onShowGroupNChange', 'onShowVariableNChange',
  ].map(k => [k, vi.fn()])) as Record<string, ReturnType<typeof vi.fn>>
  const props = {
    chartType: 'horizontal_bar', metricType: 'mean', sortOrder: 'none', display: 'percentage', scaling: 'relative', scaleOrder: 'natural',
    selectionHasOrderedScale: false, variableCount: 2, groupingColumnId: null, groupingColumnId2: null, excludeValues: [],
    hiddenResponseOptions: [], hiddenGroupValues: [], availableGroupValues: [], groupOrganization: 'variable-first',
    analysisColumns: DATA, responseLabels: [], canGroupBy: true,
    charted: { datasetIds: new Set([1]), columnIds: new Set([101, 102]), domainIds: new Set() },
    chartTitle: '', chartSubtitle: '', chartFootnote: '', formatting: DEFAULT_FORMATTING, showCI: false, showChartN: false,
    showGroupN: false, showVariableN: 'off', showSampleSizes: false, labelMode: 'full', hasShortLabels: false, customOrder: [],
    metricLabels: new Map(), isComputing: false, ...fns, ...over,
  } as unknown as Props
  return { props, fns }
}
function panel(over: Partial<Props> = {}) {
  const { props, fns } = panelProps(over)
  render(<ChartOptionsPanel {...props} />)
  return fns
}
const menu = (name = 'Group by') => screen.getByRole('combobox', { name }) as HTMLSelectElement

describe('Group by', () => {
  it('offers the survey’s yes/no variable and the participant table’s code, and sends the one chosen', () => {
    const { onGroupingChange } = panel()
    expect(Array.from(menu().options, o => o.label)).toEqual(['None', 'School', 'Returned', 'Trust (code)'])
    fireEvent.change(menu(), { target: { value: '91' } })
    expect(onGroupingChange).toHaveBeenCalledWith(91, 'column')
  })

  it('None and By Dataset are sent as the link holds them', () => {
    const { onGroupingChange } = panel({ groupingColumnId: 7, datasetGroupingAvailable: true, sharedGroupings: SHARED })
    fireEvent.change(menu(), { target: { value: '' } })
    expect(onGroupingChange).toHaveBeenLastCalledWith(null)
    fireEvent.change(menu(), { target: { value: '_dataset' } })
    expect(onGroupingChange).toHaveBeenLastCalledWith(null, 'dataset')
    cleanup()
    panel({ groupingMode: 'dataset', datasetGroupingAvailable: true })
    expect(menu().selectedOptions[0].label).toBe('By Dataset')
  })

  it('says what it is grouped by, whatever made the grouping: the menu read None over a grouped chart', () => {
    panel({ groupingColumnId: 91 })
    expect(menu().selectedOptions[0].label).toBe('Trust (code)')
    cleanup()
    panel({ groupingColumnId: 404 })
    expect(menu().selectedOptions[0].label).toBe('A variable no longer in this project')
  })

  it('where nothing can group the selection, the reason and no menu', () => {
    panel({ canGroupBy: false, groupByDisabledReason: 'Select variables from one dataset to enable Group By' })
    expect(screen.getByText('Select variables from one dataset to enable Group By')).toBeInTheDocument()
    expect(screen.queryByRole('combobox', { name: 'Group by' })).not.toBeInTheDocument()
  })
})

describe('the second variable', () => {
  it('*Add dimension* picks one, and its menu leaves out the first', () => {
    const { onGrouping2Change } = panel({ groupingColumnId: 7 })
    fireEvent.click(screen.getByRole('button', { name: 'Add dimension' }))
    expect(onGrouping2Change).toHaveBeenCalledWith(8)
    cleanup()
    const second = panel({ groupingColumnId: 7, groupingColumnId2: 91, availableGroupValues: ['North · Applied'] })
    expect(Array.from(menu('Group by 2').options, o => o.label)).toEqual(['None', 'Returned', 'Trust (code)'])
    expect(menu('Group by 2').selectedOptions[0].label).toBe('Trust (code)')
    expect(screen.queryByRole('button', { name: 'Add dimension' })).not.toBeInTheDocument()
    fireEvent.change(menu('Group by 2'), { target: { value: '' } })
    expect(second.onGrouping2Change).toHaveBeenCalledWith(null)
    // The crossed filter is headed by the two names.
    expect(screen.getAllByText('Trust (code)').length).toBeGreaterThan(1)
  })

  it('a press that swaps the button and the menu keeps the keyboard user’s place (#955 b)', () => {
    const { props } = panelProps({ groupingColumnId: 7 })
    const view = render(<ChartOptionsPanel {...props} />)
    const add = screen.getByRole('button', { name: 'Add dimension' })
    add.focus()
    fireEvent.click(add)
    // The link moves a render later.
    view.rerender(<ChartOptionsPanel {...props} groupingColumnId2={91} />)
    expect(menu('Group by 2')).toHaveFocus()
    fireEvent.change(menu('Group by 2'), { target: { value: '' } })
    view.rerender(<ChartOptionsPanel {...props} groupingColumnId2={null} />)
    expect(screen.getByRole('button', { name: 'Add dimension' })).toHaveFocus()
  })

  it('and takes it from nowhere else', () => {
    const { props } = panelProps({ groupingColumnId: 7 })
    const view = render(<ChartOptionsPanel {...props} />)
    // The second variable came with a saved chart, not from a press.
    view.rerender(<ChartOptionsPanel {...props} groupingColumnId2={91} />)
    expect(document.body).toHaveFocus()
    // Someone who has moved on keeps their place.
    view.rerender(<ChartOptionsPanel {...props} groupingColumnId2={null} />)
    fireEvent.click(screen.getByRole('button', { name: 'Add dimension' }))
    menu().focus()
    view.rerender(<ChartOptionsPanel {...props} groupingColumnId2={91} />)
    expect(menu()).toHaveFocus()
  })

  it('is not offered by dataset', () => {
    panel({ groupingMode: 'dataset', datasetGroupingAvailable: true })
    expect(screen.queryByRole('button', { name: 'Add dimension' })).not.toBeInTheDocument()
  })
})
