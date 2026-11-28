/**
 * #1758 (AL-3) — the saturation curve counts every code, so it draws without a ticked code and
 * says that the Lens's ticks do not narrow it.
 *
 * Driven in the 2026-11-22 controls round (P1): the curve refused to draw until a code was
 * ticked (*"No codes or sources selected."*), then read "14 sources analyzed. 4 unique codes
 * found." with one code ticked or all 32 — the codes never reach its request, and the route takes
 * none (`code_analysis.py`'s `/saturation`). Decided 2026-11-24: keep it counting every code
 * (that is what the curve measures), draw once sources are chosen, and say so.
 * Harness: the #1767 empty-state test's.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import '@testing-library/jest-dom/vitest'
import { cleanup, render, screen } from '@testing-library/react'

vi.mock('@/components/qualitative-analysis/SaturationCurve', () => ({ default: () => null }))
vi.mock('@/components/qualitative-analysis/TimedAnalytics', () => ({ default: () => null }))
vi.mock('@/components/qualitative-analysis/QualChartTypeToolbar', () => ({ default: () => null }))
vi.mock('@/components/qualitative-analysis/QualChartOptionsPanel', () => ({ default: () => null }))
vi.mock('@/components/charts/ChartExportWrapper', () => ({ default: () => <div>chart</div> }))

import { DescriptivesContent, type DescriptivesContentProps } from './DescriptivesPanel'

afterEach(cleanup)

const ACTIVE = [{ id: 1, is_active: true }, { id: 2, is_active: true }, { id: 3, is_active: true }]

function renderChart(
  { chartType = 'saturation', ticked = [] as number[], hasSourceSelection = true, codeMode = 'codes' } = {},
) {
  const hasCodeSelection = ticked.length > 0
  const qa = {
    chartType, participantIds: [],
    valueMode: 'count', denominatorMode: 'coded', source: 'all', excludeFacilitator: true,
    selectedCodeIds: new Set<number>(ticked), codeMode, layerScope: 'human',
    selectedTextColumnIds: new Set<number>(),
    formatting: { labelFontSize: 12, dataLabelFontSize: 11, heatmapPreset: 'default', dataLabels: false },
    descTitle: '', descSubtitle: '', descFootnote: '', showChartN: false,
  } as unknown as DescriptivesContentProps['qa']
  const props: DescriptivesContentProps = {
    qa, codes: ACTIVE,
    hasQualSelection: hasCodeSelection && hasSourceSelection, hasCodeSelection, hasSourceSelection,
    selectAllSources: null,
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

const NOTE = /The saturation curve counts every code\. The codes ticked in the Lens do not narrow it\./

describe('#1758 — Saturation draws without a ticked code', () => {
  it('draws once sources are chosen, with no code ticked', () => {
    renderChart({ ticked: [] })
    expect(screen.getByText('chart')).toBeInTheDocument()
    expect(screen.queryByText(/No codes/)).not.toBeInTheDocument()
  })

  it('with no source it asks for sources only', () => {
    renderChart({ ticked: [], hasSourceSelection: false })
    expect(screen.getByText('No sources selected.')).toBeInTheDocument()
    expect(screen.getByText('Select sources from the sidebar to visualize.')).toBeInTheDocument()
  })

  it('control: every other chart still needs a ticked code', () => {
    renderChart({ chartType: 'summary', ticked: [] })
    expect(screen.getByText('No codes selected.')).toBeInTheDocument()
    expect(screen.queryByText('chart')).not.toBeInTheDocument()
  })
})

describe('#1758 — it says the ticks do not narrow it', () => {
  it('while the Lens holds fewer codes than it offers', () => {
    renderChart({ ticked: [2] })
    expect(screen.getByTestId('codes-not-applied')).toHaveTextContent(NOTE)
  })

  it('not with nothing ticked, nor with every code ticked — nothing to mislead', () => {
    renderChart({ ticked: [] })
    expect(screen.getByText('chart')).toBeInTheDocument()   // positive control: the chart drew
    expect(screen.queryByTestId('codes-not-applied')).not.toBeInTheDocument()
    cleanup()
    renderChart({ ticked: [1, 2, 3] })
    expect(screen.getByText('chart')).toBeInTheDocument()
    expect(screen.queryByTestId('codes-not-applied')).not.toBeInTheDocument()
  })

  it('in the categories mode it counts categories', () => {
    renderChart({ ticked: [2], codeMode: 'categories' })
    expect(screen.getByTestId('codes-not-applied')).toHaveTextContent(/counts every category/)
  })

  it('control: no such line on another chart', () => {
    renderChart({ chartType: 'heatmap', ticked: [2] })
    expect(screen.queryByTestId('codes-not-applied')).not.toBeInTheDocument()
  })
})
