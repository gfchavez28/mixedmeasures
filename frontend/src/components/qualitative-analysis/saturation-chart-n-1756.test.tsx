/**
 * #1756 — Qualitative Saturation's *Chart N* states the saturation curve's own N.
 *
 * The page's `descriptivesN` comes from the source-frequencies query, which is
 * DISABLED for Saturation and keyed without the chart type — and a disabled
 * query still returns whatever another chart cached under its key. So reached
 * from the Summary Table with Chart N on, Saturation printed "N = 33" (the
 * table's passage total) under a caption reading 17 sources; loaded fresh it
 * printed nothing. The curve's unit is the source it walks, so its N is
 * `total_sources`, from its own answer.
 *
 * The wrapper is mocked to print exactly what it is handed, so the assertion is
 * about the N this panel CHOOSES, not about how the wrapper draws it.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import '@testing-library/jest-dom/vitest'
import { cleanup, render, screen } from '@testing-library/react'
import type { ReactNode } from 'react'

vi.mock('@/components/qualitative-analysis/SaturationCurve', () => ({ default: () => <div>saturation curve</div> }))
vi.mock('@/components/qualitative-analysis/TimedAnalytics', () => ({ default: () => <div>timeline</div> }))
vi.mock('@/components/qualitative-analysis/QualChartTypeToolbar', () => ({ default: () => null }))
vi.mock('@/components/qualitative-analysis/QualChartOptionsPanel', () => ({ default: () => null }))
vi.mock('@/components/charts/ChartExportWrapper', () => ({
  default: ({ children, chartN, showChartN }: { children: ReactNode; chartN?: number; showChartN?: boolean }) => (
    <div>
      <p data-testid="chart-n">{showChartN && chartN != null ? `N = ${chartN}` : ''}</p>
      {children}
    </div>
  ),
}))

import { DescriptivesContent, type DescriptivesContentProps } from './DescriptivesPanel'

afterEach(cleanup)

function descriptives(
  chartType: string,
  { descriptivesN, saturationData, saturationLoading = false }: {
    descriptivesN: number | null
    saturationData?: { total_sources: number } | undefined
    saturationLoading?: boolean
  },
) {
  const qa = {
    chartType, participantIds: [],
    valueMode: 'count', denominatorMode: 'coded', source: 'all', excludeFacilitator: true,
    selectedCodeIds: new Set<number>(), codeMode: 'codes', layerScope: 'human',
    selectedTextColumnIds: new Set<number>(),
    formatting: { labelFontSize: 12, dataLabelFontSize: 11, heatmapPreset: 'default', dataLabels: false },
    descTitle: '', descSubtitle: '', descFootnote: '', showChartN: true,
    timelineTableMode: false, setTimelineTableMode: () => {},
  } as unknown as DescriptivesContentProps['qa']
  const props: DescriptivesContentProps = {
    qa, codes: [{ id: 601, is_active: true }],
    hasQualSelection: true, hasCodeSelection: true, hasSourceSelection: true, selectAllSources: null,
    conversationSourceCount: 2, descriptivesN,
    sourceFreqData: undefined, sourceFreqLoading: false,
    saturationData: saturationData === undefined ? undefined : ({
      points: [], total_unique_codes: 3, category_level: false, ordering: 'import_date', ...saturationData,
    } as unknown as DescriptivesContentProps['saturationData']),
    saturationLoading,
    onChartTypeChange: () => {},
    projectId: 1, timedObservations: [], observationsLoad: { status: 'ready', retry: () => {}, retrying: false } as unknown as DescriptivesContentProps['observationsLoad'],
    timedCodes: [], timedCategories: [],
    timedLens: { include: null, machineCoderIds: new Set(), layer: 'human' } as unknown as DescriptivesContentProps['timedLens'],
    multiCoder: false, coderMap: new Map(),
  }
  return render(<DescriptivesContent {...props} />)
}

describe('#1756 — Saturation states its own N', () => {
  it('🔴 a stale passage count from the previous chart is not Saturation\'s N: it is the sources walked', () => {
    // descriptivesN 33 is what the disabled source-frequencies query still holds
    // from the Summary Table; the curve walked 17 sources.
    descriptives('saturation', { descriptivesN: 33, saturationData: { total_sources: 17 } })
    expect(screen.getByText('saturation curve')).toBeInTheDocument()
    expect(screen.getByTestId('chart-n')).toHaveTextContent('N = 17')
    expect(screen.getByTestId('chart-n')).not.toHaveTextContent('33')
  })

  it('loaded fresh (nothing cached) the N is still stated', () => {
    descriptives('saturation', { descriptivesN: null, saturationData: { total_sources: 17 } })
    expect(screen.getByTestId('chart-n')).toHaveTextContent('N = 17')
  })

  it('while the curve has not answered, no N — never the cached one', () => {
    descriptives('saturation', { descriptivesN: 33, saturationData: undefined, saturationLoading: true })
    expect(screen.getByText('Loading saturation data...')).toBeInTheDocument()
    expect(screen.getByTestId('chart-n')).toHaveTextContent('')
  })

  it('POSITIVE CONTROL: a passage chart still states the passage count', () => {
    descriptives('bar', { descriptivesN: 33, saturationData: { total_sources: 17 } })
    expect(screen.getByTestId('chart-n')).toHaveTextContent('N = 33')
  })
})
