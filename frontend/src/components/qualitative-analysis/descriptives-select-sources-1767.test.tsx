/**
 * #1767 (the 2026-11-20 audit's F-5) — qualitative Descriptives with codes chosen
 * and no source said only "No sources selected." and "Select codes and sources
 * from the sidebar", while the Sources panel sat collapsed at the sidebar's foot
 * (confirmed live 2026-11-20: three actions to a first chart). The empty state now
 * offers the act: *Select all N sources* — every source the sidebar lists under
 * its mode, the same set as the panel's own *Select all sources* row
 * (`sourcesTheModeOffers`, which the panel's lists now come from).
 *
 * #749 is untouched: the summary stays SELECTION-scoped. Nothing is selected
 * until the researcher presses the button.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'

vi.mock('@/components/qualitative-analysis/SaturationCurve', () => ({ default: () => null }))
vi.mock('@/components/qualitative-analysis/TimedAnalytics', () => ({ default: () => null }))
vi.mock('@/components/qualitative-analysis/QualChartTypeToolbar', () => ({ default: () => null }))
vi.mock('@/components/qualitative-analysis/QualChartOptionsPanel', () => ({ default: () => null }))
vi.mock('@/components/charts/ChartExportWrapper', () => ({ default: () => <div>chart</div> }))

import { DescriptivesContent, type DescriptivesContentProps } from './DescriptivesPanel'
import { sourcesTheModeOffers } from '@/lib/qual-comparison'

afterEach(cleanup)

function emptyState(
  { hasCodeSelection = true, hasSourceSelection = false, selectAllSources }: {
    hasCodeSelection?: boolean
    hasSourceSelection?: boolean
    selectAllSources: DescriptivesContentProps['selectAllSources']
  },
) {
  const qa = {
    chartType: 'summary', participantIds: [],
    valueMode: 'count', denominatorMode: 'coded', source: 'all', excludeFacilitator: true,
    selectedCodeIds: new Set<number>([1]), codeMode: 'codes', layerScope: 'human',
    selectedTextColumnIds: new Set<number>(),
    formatting: { labelFontSize: 12, dataLabelFontSize: 11, heatmapPreset: 'default', dataLabels: false },
    descTitle: '', descSubtitle: '', descFootnote: '', showChartN: false,
  } as unknown as DescriptivesContentProps['qa']
  const props: DescriptivesContentProps = {
    qa, codes: [{ id: 1, is_active: true }],
    hasQualSelection: hasCodeSelection && hasSourceSelection, hasCodeSelection, hasSourceSelection,
    selectAllSources,
    conversationSourceCount: 0, descriptivesN: null,
    sourceFreqData: undefined, sourceFreqLoading: false,
    saturationData: undefined, saturationLoading: false,
    onChartTypeChange: () => {},
    projectId: 1, timedObservations: [],
    observationsLoad: { status: 'ready', retry: () => {}, retrying: false } as unknown as DescriptivesContentProps['observationsLoad'],
    timedCodes: [], timedCategories: [],
    timedLens: { include: null, machineCoderIds: new Set(), layer: 'human' } as unknown as DescriptivesContentProps['timedLens'],
    multiCoder: false, coderMap: new Map(),
  }
  return render(<DescriptivesContent {...props} />)
}

describe('#1767 — an empty source selection offers the act, not a direction', () => {
  it('🔴 codes chosen, no source: the button names the count and selects', () => {
    const select = vi.fn()
    emptyState({ selectAllSources: { count: 16, select } })
    expect(screen.getByText('No sources selected.')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Select all 16 sources' }))
    expect(select).toHaveBeenCalledTimes(1)
    // the old direction is replaced, not repeated beside the act
    expect(screen.queryByText(/Select codes and sources from the sidebar/)).toBeNull()
    expect(screen.getByText(/at the bottom of the sidebar/)).toBeInTheDocument()
  })

  it('one source reads as one', () => {
    emptyState({ selectAllSources: { count: 1, select: () => {} } })
    expect(screen.getByRole('button', { name: 'Select the 1 source' })).toBeInTheDocument()
  })

  it('no codes and no sources: the button still fills the half it can', () => {
    emptyState({ hasCodeSelection: false, selectAllSources: { count: 3, select: () => {} } })
    expect(screen.getByText('No codes or sources selected.')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Select all 3 sources' })).toBeInTheDocument()
    // …and the codes half is still said (found by driving it)
    expect(screen.getByText(/Choose codes in the Lens, and sources under/)).toBeInTheDocument()
  })

  it('sources chosen, no codes: no source button — the codes panel is the one already open', () => {
    emptyState({ hasCodeSelection: false, hasSourceSelection: true, selectAllSources: { count: 3, select: () => {} } })
    expect(screen.getByText('No codes selected.')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /sources?$/ })).toBeNull()
    expect(screen.getByText(/Select codes and sources from the sidebar/)).toBeInTheDocument()
  })

  it('🔴 no act while the source lists are unanswered or the mode lists none (null)', () => {
    emptyState({ selectAllSources: null })
    expect(screen.getByText('No sources selected.')).toBeInTheDocument()
    expect(screen.queryByRole('button')).toBeNull()
    expect(screen.getByText(/Select codes and sources from the sidebar/)).toBeInTheDocument()
  })
})

describe('#1767 — sourcesTheModeOffers is the Sources panel\'s mode rule', () => {
  const lists = {
    conversations: [{ id: 11 }], textColumns: [{ column_id: 21 }],
    documents: [{ id: 31 }], observations: [{ id: 41 }],
  }
  it('All lists every kind', () => {
    expect(sourcesTheModeOffers('all', lists)).toEqual(lists)
  })
  it('Conv. + Docs leaves out the open-text questions only', () => {
    expect(sourcesTheModeOffers('conversations', lists)).toEqual({ ...lists, textColumns: [] })
  })
  it('Texts lists the open-text questions only', () => {
    expect(sourcesTheModeOffers('text', lists)).toEqual({
      conversations: [], textColumns: lists.textColumns, documents: [], observations: [],
    })
  })
})
