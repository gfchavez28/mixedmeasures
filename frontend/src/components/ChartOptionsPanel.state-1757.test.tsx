/**
 * #1757 / #1737 — the Quantitative Chart Options panel offers a row only where it
 * acts, and says why where a researcher would look for it.
 *
 * `lib/chart-options-act-1757.test.ts` pins the RULE; this pins that the panel
 * reads it — with the figure's real state (variables, Group by, axis scale, data
 * labels, a title) — and that a row which cannot act is TEXT, never a control
 * that does nothing (`frontend-a11y.md` *A control that cannot act must not be a
 * control*). Each case has its positive control: the same row, acting, as a control.
 */
import { describe, it, expect, afterEach, beforeAll, vi } from 'vitest'
import { render, screen, cleanup, fireEvent } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'

import ChartOptionsPanel, { COUNT_ORDER_WITHHELD_SENTENCE, ORDERED_KEEPS_ORDER_NOTE } from './ChartOptionsPanel'
import { DEFAULT_FORMATTING } from '@/lib/chart-data'
import type { AnalysisColumnItem, AnalysisColumnsResponse } from '@/lib/api'

afterEach(cleanup)

beforeAll(() => {
  // Radix Select's open path calls these; jsdom has none of them.
  Element.prototype.scrollIntoView ??= vi.fn()
  Element.prototype.hasPointerCapture ??= vi.fn(() => false)
  Element.prototype.releasePointerCapture ??= vi.fn()
})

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

function renderPanel(over: Partial<Props> = {}) {
  const props: Props = {
    chartType: 'horizontal_bar',
    metricType: 'frequency_distribution',
    sortOrder: 'none',
    display: 'percentage',
    scaling: 'relative',
    scaleOrder: 'natural',
    selectionHasOrderedScale: false,
    variableCount: 1,
    groupingColumnId: null,
    groupingColumnId2: null,
    excludeValues: [],
    hiddenResponseOptions: [],
    hiddenGroupValues: [],
    availableGroupValues: [],
    onHiddenGroupValuesChange: vi.fn(),
    groupOrganization: 'variable-first',
    onGroupOrganizationChange: vi.fn(),
    analysisColumns: survey(),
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

const open = (section: RegExp) => fireEvent.click(screen.getByRole('button', { name: section }))

describe('#1737 — Variable sort', () => {
  it('one variable, no Group by: a sentence, and no control', () => {
    renderPanel({ variableCount: 1 })
    expect(screen.getByText('Nothing to reorder — select two or more variables, or a Group by')).toBeInTheDocument()
    expect(screen.queryByRole('combobox', { name: 'Variable sort' })).not.toBeInTheDocument()
  })

  it('positive control: two variables give it a control', () => {
    renderPanel({ variableCount: 2 })
    expect(screen.getByRole('combobox', { name: 'Variable sort' })).toBeInTheDocument()
    expect(screen.queryByText(/Nothing to reorder/)).not.toBeInTheDocument()
  })

  it('positive control: a Group by gives it a control (it orders the groups)', () => {
    renderPanel({ variableCount: 1, groupingColumnId: 7, analysisColumns: survey(variable(7, 'school')) })
    expect(screen.getByRole('combobox', { name: 'Variable sort' })).toBeInTheDocument()
  })
})

describe('#1737 — Category order', () => {
  const optionNamed = (name: RegExp) => screen.getAllByRole('option').find(o => name.test(o.textContent ?? ''))

  it('offers Most common first on a nominal selection', () => {
    renderPanel({ chartType: 'horizontal_bar' })
    const trigger = screen.getByRole('combobox', { name: 'Category order' })
    expect(trigger).not.toHaveAccessibleDescription(COUNT_ORDER_WITHHELD_SENTENCE)
    fireEvent.keyDown(trigger, { key: 'Enter' })
    const mcf = optionNamed(/Most common first/)
    expect(mcf).toBeDefined()
    expect(mcf).not.toHaveAttribute('aria-disabled', 'true')
  })

  it('greys it out, saying why, while a variable with an ordered scale is selected', () => {
    renderPanel({ chartType: 'horizontal_bar', selectionHasOrderedScale: true })
    const trigger = screen.getByRole('combobox', { name: 'Category order' })
    // The review's find: Radix skips a disabled item in arrow-key navigation, so the
    // reason must also reach a keyboard user on the control they CAN focus — and the
    // trigger's NAME must stay its label (the sentence sits outside the row's <label>).
    expect(trigger).toHaveAccessibleDescription(COUNT_ORDER_WITHHELD_SENTENCE)
    expect(trigger).toHaveAccessibleName('Category order')
    fireEvent.keyDown(trigger, { key: 'Enter' })
    const mcf = optionNamed(/Most common first/)
    expect(mcf).toHaveAttribute('aria-disabled', 'true')
    expect(mcf).toHaveTextContent(ORDERED_KEEPS_ORDER_NOTE)
  })

  it('a Cross-Tab keeps its own two orders — no count order there', () => {
    renderPanel({ chartType: 'cross_tab' })
    fireEvent.keyDown(screen.getByRole('combobox', { name: 'Category order' }), { key: 'Enter' })
    expect(optionNamed(/Most common first/)).toBeUndefined()
  })
})

describe('#1757 — the other rows, each in its cannot-act state beside its acting state', () => {
  it('AQ-13: the axis range says the log scale sets it', () => {
    renderPanel({ metricType: 'mean', variableCount: 2, axisTransform: 'log' })
    expect(screen.getByText('Set by the log scale')).toBeInTheDocument()
    expect(screen.queryByRole('spinbutton', { name: 'Axis range minimum' })).not.toBeInTheDocument()
    cleanup()
    renderPanel({ metricType: 'mean', variableCount: 2, axisTransform: 'linear' })
    expect(screen.getByRole('spinbutton', { name: 'Axis range minimum' })).toBeInTheDocument()
  })

  it('AQ-5: the line overlay says why under a Group by', () => {
    renderPanel({ metricType: 'mean', variableCount: 2, groupingColumnId: 7, analysisColumns: survey(variable(7, 'school')) })
    open(/appearance/i)
    expect(screen.getByText('Not drawn with a Group by')).toBeInTheDocument()
    expect(screen.queryByRole('checkbox', { name: /Line overlay/ })).not.toBeInTheDocument()
    cleanup()
    renderPanel({ metricType: 'mean', variableCount: 2 })
    open(/appearance/i)
    expect(screen.getByRole('checkbox', { name: /Line overlay/ })).toBeInTheDocument()
  })

  it('AQ-11: the Title font waits for a title; the Data font is not offered on a table', () => {
    renderPanel({ chartType: 'table', metricType: 'mean', variableCount: 2 })
    open(/appearance/i)
    expect(screen.queryByRole('combobox', { name: 'Title' })).not.toBeInTheDocument()
    expect(screen.queryByRole('combobox', { name: 'Data' })).not.toBeInTheDocument()
    expect(screen.getByRole('combobox', { name: 'Label' })).toBeInTheDocument()
    cleanup()
    renderPanel({ chartType: 'heatmap', variableCount: 2, chartTitle: 'Satisfaction' })
    open(/appearance/i)
    expect(screen.getByRole('combobox', { name: 'Title' })).toBeInTheDocument()
    expect(screen.getByRole('combobox', { name: 'Data' })).toBeInTheDocument()
  })

  it('AQ-7: no response colours on a heatmap', () => {
    renderPanel({ chartType: 'heatmap', variableCount: 2 })
    open(/appearance/i)
    expect(screen.queryByLabelText('Color for Yes')).not.toBeInTheDocument()
    cleanup()
    renderPanel({ chartType: 'stacked_bar', variableCount: 2 })
    open(/appearance/i)
    expect(screen.getByLabelText('Color for Yes')).toBeInTheDocument()
  })

  it('AQ-4 + AQ-9: no error bars on a frequency bar; no per-variable n on a grouped vertical bar', () => {
    renderPanel({ chartType: 'vertical_bar', metricType: 'frequency_distribution', groupingColumnId: 7, analysisColumns: survey(variable(7, 'school')) })
    open(/annotations/i)
    expect(screen.queryByRole('checkbox', { name: /Error bars/ })).not.toBeInTheDocument()
    expect(screen.queryByRole('combobox', { name: /Per-variable n/ })).not.toBeInTheDocument()
    cleanup()
    renderPanel({ chartType: 'vertical_bar', metricType: 'mean' })
    open(/annotations/i)
    expect(screen.getByRole('checkbox', { name: /Error bars/ })).toBeInTheDocument()
    expect(screen.getByRole('combobox', { name: /Per-variable n/ })).toBeInTheDocument()
  })

  it('AQ-16: Add dimension is offered only with another variable to add, and never picks a withheld one', () => {
    renderPanel({ groupingColumnId: 7, analysisColumns: survey(variable(7, 'school')) })
    expect(screen.queryByRole('button', { name: /Add dimension/ })).not.toBeInTheDocument()
    cleanup()
    const onGrouping2Change = vi.fn()
    renderPanel({
      groupingColumnId: 7,
      analysisColumns: survey(variable(7, 'school'), variable(8, 'rating score', { withheld_while_blind: true }), variable(9, 'region')),
      onGrouping2Change,
    })
    fireEvent.click(screen.getByRole('button', { name: /Add dimension/ }))
    expect(onGrouping2Change).toHaveBeenCalledWith(9)
  })
})

describe('the *Patterns* option (2026-12-08) — beside the palette, where a legend keys groups by colour', () => {
  const grouped = { groupingColumnId: 7, analysisColumns: survey(variable(7, 'school')) }
  /** The palette and Patterns sit in the Appearance section, closed at first. */
  const renderAppearance = (over: Partial<Props>) => { renderPanel(over); open(/^Appearance/) }

  it('a grouped chart offers it, and choosing one sets `formatting.patterns`', () => {
    const onFormattingChange = vi.fn()
    renderAppearance({ chartType: 'vertical_bar', metricType: 'mean', variableCount: 2, ...grouped, onFormattingChange })
    const trigger = screen.getByRole('combobox', { name: 'Patterns' })
    expect(trigger).toHaveTextContent('Off')
    fireEvent.keyDown(trigger, { key: 'Enter' })
    fireEvent.click(screen.getByRole('option', { name: 'Black and white' }))
    expect(onFormattingChange).toHaveBeenCalledWith({ patterns: 'bw' })
  })

  it('positive control’s opposite: an ungrouped chart of one colour does not offer it (the palette stays)', () => {
    renderAppearance({ chartType: 'vertical_bar', metricType: 'mean', variableCount: 2 })
    expect(screen.getByRole('combobox', { name: 'Color palette' })).toBeInTheDocument()
    expect(screen.queryByRole('combobox', { name: 'Patterns' })).not.toBeInTheDocument()
  })

  it('a stacked bar offers it ungrouped — its answers are keyed by colour', () => {
    renderAppearance({ chartType: 'stacked_bar' })
    expect(screen.getByRole('combobox', { name: 'Patterns' })).toBeInTheDocument()
  })

  it('a dumbbell greys out With color, and says why on the trigger while it is the value', () => {
    renderAppearance({ chartType: 'dumbbell', metricType: 'mean', variableCount: 2, ...grouped, formatting: { ...DEFAULT_FORMATTING, patterns: 'color' } })
    const trigger = screen.getByRole('combobox', { name: 'Patterns' })
    expect(trigger).toHaveAccessibleName('Patterns')
    expect(trigger).toHaveAccessibleDescription(/draws nothing different on a dumbbell/)
    fireEvent.keyDown(trigger, { key: 'Enter' })
    const withColor = screen.getAllByRole('option').find(o => /With color/.test(o.textContent ?? ''))
    expect(withColor).toHaveAttribute('aria-disabled', 'true')
  })
})
