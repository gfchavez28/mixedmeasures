/**
 * #1757 (AL-6, AL-9, AL-10, AL-11) — the Qualitative Chart Options panel offers a
 * row only where it acts. Each case beside its positive control.
 */
import { describe, it, expect, afterEach, vi } from 'vitest'
import { render, screen, cleanup, fireEvent } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'

import QualChartOptionsPanel from './QualChartOptionsPanel'
import { DEFAULT_FORMATTING } from '@/lib/chart-data'

afterEach(cleanup)

type Props = React.ComponentProps<typeof QualChartOptionsPanel>

function renderPanel(over: Partial<Props> = {}) {
  const props: Props = {
    chartType: 'bar',
    valueMode: 'count',
    onValueModeChange: vi.fn(),
    denominatorMode: 'total',
    onDenominatorModeChange: vi.fn(),
    sortOrder: 'count_desc',
    onSortOrderChange: vi.fn(),
    showSummaryRow: true,
    onShowSummaryRowChange: vi.fn(),
    showRowN: true,
    onShowRowNChange: vi.fn(),
    formatting: DEFAULT_FORMATTING,
    onFormattingChange: vi.fn(),
    customOrder: [],
    onCustomOrderChange: vi.fn(),
    axisEntities: [{ id: 1, name: 'Access' }, { id: 2, name: 'Cost' }],
    categoryMode: false,
    orientation: 'sources-rows',
    onOrientationChange: vi.fn(),
    title: '',
    subtitle: '',
    footnote: '',
    onTitleChange: vi.fn(),
    onSubtitleChange: vi.fn(),
    onFootnoteChange: vi.fn(),
    showChartN: false,
    onShowChartNChange: vi.fn(),
    drawnAxis: { codes: 2, sources: 2 },
    ...over,
  }
  return render(<QualChartOptionsPanel {...props} />)
}

const open = (section: RegExp) => fireEvent.click(screen.getByRole('button', { name: section }))

describe('AL-6 — Sort with nothing to reorder', () => {
  it('a bar chart of one code: a sentence, and no control', () => {
    renderPanel({ chartType: 'bar', drawnAxis: { codes: 1, sources: 5 } })
    expect(screen.getByText('Nothing to reorder — select two or more codes')).toBeInTheDocument()
    expect(screen.queryByRole('combobox', { name: 'Sort' })).not.toBeInTheDocument()
  })

  it('a heatmap of one code and one source names both axes; under categories, categories', () => {
    renderPanel({ chartType: 'heatmap', drawnAxis: { codes: 1, sources: 1 }, categoryMode: true })
    expect(screen.getByText('Nothing to reorder — select two or more categories or sources')).toBeInTheDocument()
  })

  it('positive control: a heatmap of one code over several sources orders its sources', () => {
    renderPanel({ chartType: 'heatmap', drawnAxis: { codes: 1, sources: 3 } })
    expect(screen.getByRole('combobox', { name: 'Sort' })).toBeInTheDocument()
  })

  it('positive control: before the figure answers, nothing is withheld', () => {
    renderPanel({ chartType: 'bar', drawnAxis: undefined })
    expect(screen.getByRole('combobox', { name: 'Sort' })).toBeInTheDocument()
  })
})

describe('AL-9 / AL-11 — annotations the chart never draws', () => {
  it('the Summary Table always draws its totals, so no box', () => {
    renderPanel({ chartType: 'summary' })
    open(/annotations/i)
    expect(screen.queryByRole('checkbox', { name: /Totals row/ })).not.toBeInTheDocument()
    cleanup()
    renderPanel({ chartType: 'heatmap' })
    open(/annotations/i)
    expect(screen.getByRole('checkbox', { name: /Totals row/ })).toBeInTheDocument()
  })

  it('the Timeline is given no N, so no Chart N — and no empty Annotations section', () => {
    renderPanel({ chartType: 'timeline' })
    expect(screen.queryByRole('button', { name: /annotations/i })).not.toBeInTheDocument()
    cleanup()
    renderPanel({ chartType: 'saturation' })
    open(/annotations/i)
    expect(screen.getByRole('checkbox', { name: /Chart N/ })).toBeInTheDocument()
  })
})

describe('AL-10 — the fonts a chart reads', () => {
  it('Data: not on the Summary Table, nor on a bar with its labels off', () => {
    renderPanel({ chartType: 'summary', title: 'T' })
    open(/appearance/i)
    expect(screen.queryByRole('combobox', { name: 'Data' })).not.toBeInTheDocument()
    expect(screen.getByRole('combobox', { name: 'Label' })).toBeInTheDocument()
    cleanup()
    renderPanel({ chartType: 'stacked_bar', formatting: { ...DEFAULT_FORMATTING, dataLabels: 'none' } })
    open(/appearance/i)
    expect(screen.queryByRole('combobox', { name: 'Data' })).not.toBeInTheDocument()
    cleanup()
    renderPanel({ chartType: 'stacked_bar', formatting: { ...DEFAULT_FORMATTING, dataLabels: 'inside' } })
    open(/appearance/i)
    expect(screen.getByRole('combobox', { name: 'Data' })).toBeInTheDocument()
  })

  it('Title: once a title or subtitle is typed', () => {
    renderPanel({ chartType: 'heatmap' })
    open(/appearance/i)
    expect(screen.queryByRole('combobox', { name: 'Title' })).not.toBeInTheDocument()
    cleanup()
    renderPanel({ chartType: 'heatmap', subtitle: 'by source' })
    open(/appearance/i)
    expect(screen.getByRole('combobox', { name: 'Title' })).toBeInTheDocument()
  })
})
