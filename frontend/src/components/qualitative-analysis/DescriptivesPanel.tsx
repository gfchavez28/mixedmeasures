import { useState } from 'react'
import {
  ChevronDown,
  SlidersHorizontal,
} from 'lucide-react'
import type {
  DemographicFilter,
  SourceFrequenciesResponse,
  SaturationResponse,
} from '@/lib/api'
import type { QualitativeAnalysisState, QualitativeAnalysisActions } from '@/hooks/useQualitativeAnalysis'
import type { GroupingVariables } from '@/hooks/useGroupingVariables'
import ChartExportWrapper from '@/components/charts/ChartExportWrapper'
import GroupingVariableSelect from '@/components/qualitative-analysis/GroupingVariableSelect'
import QualChartTypeToolbar from '@/components/qualitative-analysis/QualChartTypeToolbar'
import QualChartOptionsPanel from '@/components/qualitative-analysis/QualChartOptionsPanel'
import QualHeatmap from '@/components/qualitative-analysis/QualHeatmap'
import QualBarChart from '@/components/qualitative-analysis/QualBarChart'
import QualSummaryTable from '@/components/qualitative-analysis/QualSummaryTable'
import QualStackedBar from '@/components/qualitative-analysis/QualStackedBar'
import SaturationCurve from '@/components/qualitative-analysis/SaturationCurve'
import TimedAnalytics, {
  type TimedCodeLite, type TimedCoderLite, type TimedObservationLite,
} from '@/components/qualitative-analysis/TimedAnalytics'
import type { TimedLens } from '@/lib/timed-analytics'
import type { ListLoad } from '@/lib/list-status'
import { Button } from '@/components/ui/button'
import type { QualValueMode, QualDenominatorMode } from '@/lib/qual-analysis-types'
import { filterNotAppliedNote } from '@/lib/participant-filter'
import { activeTickedCount, chartNeedsCodeSelection, saturationCodesNote } from '@/lib/qual-comparison'
import { qualBarGroupsSaid } from '@/lib/qual-chart-groups'

function getMetricDescription(
  valueMode: QualValueMode,
  denominatorMode: QualDenominatorMode,
  source: 'all' | 'conversations' | 'text',
  excludeFacilitator: boolean,
): string {
  let desc: string
  switch (valueMode) {
    case 'count':
      desc = source === 'text' ? 'Text count per source'
        : source === 'conversations' ? 'Segment count per source'
        : 'Segment + text count per source'
      break
    case 'segment_proportion':
      desc = denominatorMode === 'coded'
        ? 'Proportion of coded segments' : 'Proportion of all segments'
      break
    case 'text_coverage':
      desc = 'Word coverage per source'
      break
  }
  if (excludeFacilitator && source !== 'text') {
    desc += ' · Facilitator excluded'
  }
  return desc
}

// ── Sidebar ──────────────────────────────────────────────────────────────────

export interface DescriptivesSidebarProps {
  qa: QualitativeAnalysisState & QualitativeAnalysisActions
  /**
   * The entities on the chart's CODE AXIS — categories under
   * `codeMode === 'categories'`, active codes otherwise (#675). Decided by the
   * view, which is the one place that knows the mode.
   */
  axisEntities: { id: number; name: string }[]
  pid: number
  demoFilters: DemographicFilter[]
  /** #1357 LIVE-07 — the columns the bar chart's *Group by* offers beside the attributes. */
  groupingVariables: GroupingVariables
  onValueModeChange: (mode: QualitativeAnalysisState['valueMode']) => void
  onOrientationChange: (orient: QualitativeAnalysisState['orientation']) => void
  /**
   * #1757 AL-6 — the codes (or categories) and sources the figure draws, from its own
   * answer; `undefined` while it is outstanding. REQUIRED, so the mount decides.
   */
  drawnAxis: { codes: number; sources: number } | undefined
}

export function DescriptivesSidebar({ qa, axisEntities, pid, demoFilters, groupingVariables, onValueModeChange, onOrientationChange, drawnAxis }: DescriptivesSidebarProps) {
  const [chartOptionsOpen, setChartOptionsOpen] = useState(false)
  // The row is offered once there is something to group by, or a grouping is held (the saved
  // or linked chart's — never hidden while it is in force).
  const offerGroupBy = demoFilters.length > 0 || groupingVariables.datasets.length > 0 || qa.grouping != null

  return (
    <div className={`border-t ${!chartOptionsOpen ? 'shrink-0' : 'flex-1 min-h-0 flex flex-col'}`}>
      <button
        className="w-full flex items-center gap-1.5 px-3 py-2 bg-mm-bg hover:bg-mm-surface-hover border-b text-sm font-medium text-mm-text transition-colors shrink-0"
        onClick={() => setChartOptionsOpen(prev => !prev)}
        aria-expanded={chartOptionsOpen}
      >
        <ChevronDown className={`w-4 h-4 text-mm-text-muted transition-transform ${!chartOptionsOpen ? '-rotate-90' : ''}`} aria-hidden="true" />
        <SlidersHorizontal className="w-4 h-4 text-mm-text-muted" />
        Chart Options
      </button>
      {chartOptionsOpen && (
        <div className="flex-1 min-h-0 overflow-y-auto">
          <QualChartOptionsPanel
            chartType={qa.chartType}
            valueMode={qa.valueMode}
            onValueModeChange={onValueModeChange}
            denominatorMode={qa.denominatorMode}
            onDenominatorModeChange={qa.setDenominatorMode}
            sortOrder={qa.sortOrder}
            onSortOrderChange={qa.setSortOrder}
            showSummaryRow={qa.showSummaryRow}
            onShowSummaryRowChange={qa.setShowSummaryRow}
            showRowN={qa.showRowN}
            onShowRowNChange={qa.setShowRowN}
            formatting={qa.formatting}
            onFormattingChange={qa.onFormattingChange}
            customOrder={qa.customOrder}
            onCustomOrderChange={qa.setCustomOrder}
            axisEntities={axisEntities}
            categoryMode={qa.codeMode === 'categories'}
            groupByControl={offerGroupBy ? (
              <GroupingVariableSelect
                projectId={pid}
                name="Group by"
                attributes={demoFilters}
                variables={groupingVariables}
                value={qa.grouping}
                onChange={qa.setGrouping}
              />
            ) : undefined}
            orientation={qa.orientation}
            onOrientationChange={onOrientationChange}
            title={qa.descTitle}
            subtitle={qa.descSubtitle}
            footnote={qa.descFootnote}
            onTitleChange={qa.setDescTitle}
            onSubtitleChange={qa.setDescSubtitle}
            onFootnoteChange={qa.setDescFootnote}
            showChartN={qa.showChartN}
            onShowChartNChange={qa.setShowChartN}
            drawnAxis={drawnAxis}
          />
        </div>
      )}
    </div>
  )
}

// ── Content ──────────────────────────────────────────────────────────────────

export interface DescriptivesContentProps {
  qa: QualitativeAnalysisState & QualitativeAnalysisActions
  codes: { id: number; is_active: boolean }[]
  hasQualSelection: boolean
  hasCodeSelection: boolean
  hasSourceSelection: boolean
  /**
   * #1767 (F-5) — the one action that fills an empty source selection: every
   * source the sidebar's mode lists, and the Sources panel opened so the ticks
   * show. `null` while the source lists are unanswered or the mode lists none
   * (list-load-state §3: no act on a list before it answers). REQUIRED, so a new
   * mount decides it.
   */
  selectAllSources: { count: number; select: () => void } | null
  conversationSourceCount: number
  descriptivesN: number | null
  sourceFreqData: SourceFrequenciesResponse | undefined
  sourceFreqLoading: boolean
  saturationData: SaturationResponse | undefined
  saturationLoading: boolean
  onChartTypeChange: (type: QualitativeAnalysisState['chartType']) => void
  // ── Timeline chart type (slab 6c, §8q) ──
  projectId: number
  timedObservations: TimedObservationLite[]
  /** #963 — whether `timedObservations` rests on an ANSWERED list. */
  observationsLoad: ListLoad
  timedCodes: TimedCodeLite[]
  timedCategories: { id: number; name: string }[]
  /** #1077 (b) — the timeline's lens: layer, machine coders, effective include. */
  timedLens: TimedLens
  multiCoder: boolean
  coderMap: ReadonlyMap<number, TimedCoderLite>
}

export function DescriptivesContent(props: DescriptivesContentProps) {
  const {
    qa, codes,
    hasQualSelection, hasCodeSelection, hasSourceSelection, selectAllSources,
    conversationSourceCount, descriptivesN,
    sourceFreqData, sourceFreqLoading,
    saturationData, saturationLoading,
    onChartTypeChange,
    projectId, timedObservations, observationsLoad, timedCodes, timedCategories,
    timedLens, multiCoder, coderMap,
  } = props
  const notApplied = filterNotAppliedNote(qa.chartType, qa.participantIds.length > 0)
  // #1758 (AL-3): Saturation counts every code, so it draws once sources are chosen and says
  // so while the Lens holds fewer codes than it offers; every other chart needs both.
  const needsCodes = chartNeedsCodeSelection(qa.chartType)
  const ready = needsCodes ? hasQualSelection : hasSourceSelection
  const codesMissing = needsCodes && !hasCodeSelection
  const codesNote = saturationCodesNote(
    qa.chartType, activeTickedCount(qa.selectedCodeIds, codes), codes.filter(c => c.is_active).length,
    qa.codeMode === 'categories',
  )
  // #2169: what the grouped bars are of, what is in no group, and their N. With nothing in a group
  // the reason stands where the chart was, with no title, N or image buttons around it (#2030).
  const groups = qualBarGroupsSaid(sourceFreqData, qa.chartType === 'bar' && qa.grouping != null)
  const bars = qa.chartType === 'bar' && sourceFreqData && (
    <QualBarChart
      data={sourceFreqData}
      valueMode={qa.valueMode}
      denominatorMode={qa.denominatorMode}
      sortOrder={qa.sortOrder}
      customOrder={qa.customOrder}
      grouped={qa.grouping != null}
      labelFontSize={qa.formatting.labelFontSize}
      dataFontSize={qa.formatting.dataLabelFontSize}
      dataLabels={qa.formatting.dataLabels}
      onCodeClick={qa.viewCodeInContent}
    />
  )

  return (
    <div className="space-y-3">
      <QualChartTypeToolbar
        chartType={qa.chartType}
        onChartTypeChange={onChartTypeChange}
        selectedCodeCount={qa.selectedCodeIds.size > 0 ? qa.selectedCodeIds.size : codes.filter(c => c.is_active).length}
        conversationSourceCount={conversationSourceCount}
        observationSourceCount={timedObservations.length}
        consensusLayer={qa.layerScope === 'consensus'}
        categoryMode={qa.codeMode === 'categories'}
      />

      {/* Metric context line — timeline states its own denominators per block */}
      {hasQualSelection && qa.chartType !== 'saturation' && qa.chartType !== 'timeline' && (
        <p className="text-xs text-mm-text-muted px-1">
          {getMetricDescription(qa.valueMode, qa.denominatorMode, qa.source, qa.excludeFacilitator)}
        </p>
      )}

      {!ready ? (
        <div className="text-center py-16">
          <p className="text-mm-text-muted">
            {codesMissing && !hasSourceSelection
              ? 'No codes or sources selected.'
              : codesMissing
                ? 'No codes selected.'
                : 'No sources selected.'}
          </p>
          {/* #1767 (F-5): the Sources panel starts collapsed at the foot of the
              sidebar, so "select … from the sidebar" sent a first-time user looking
              for it. A missing SOURCE selection gets the act itself; the codes are
              the panel the page opens with, so they keep the sentence. */}
          {!hasSourceSelection && selectAllSources ? (
            <div className="mt-3 flex flex-col items-center gap-1.5">
              <Button size="sm" onClick={selectAllSources.select}>
                {selectAllSources.count === 1 ? 'Select the 1 source' : `Select all ${selectAllSources.count} sources`}
              </Button>
              <p className="text-xs text-mm-text-faint">
                {/* Drove it with no codes chosen either: the line spoke of sources only. */}
                {codesMissing ? 'Choose codes in the Lens, and sources under ' : 'Or choose some under '}
                <span className="font-medium">Sources</span>, at the bottom of the sidebar.
              </p>
            </div>
          ) : (
            <p className="text-sm text-mm-text-faint mt-1">
              {needsCodes
                ? 'Select codes and sources from the sidebar to visualize.'
                : 'Select sources from the sidebar to visualize.'}
            </p>
          )}
        </div>
      ) : (
      <>
      <div>
        <div className="rounded-lg border overflow-hidden">
        {groups.unavailable && !sourceFreqLoading ? bars : (
        <ChartExportWrapper
          groupedBy={groups.by}
          groupNotes={groups.notes}
          formatting={qa.formatting}
          filename={`qual-${qa.chartType}`}
          supportsSvg={qa.chartType !== 'heatmap' && qa.chartType !== 'summary' && qa.chartType !== 'timeline'}
          title={qa.descTitle}
          subtitle={qa.descSubtitle}
          footnote={qa.descFootnote}
          // The descriptives N counts segments/texts — not the timeline's unit.
          // #1756: nor Saturation's, whose unit is the source it walks — and
          // `descriptivesN` comes from the source-frequencies query, which is
          // disabled for Saturation and keyed without the chart type, so there
          // it is the PREVIOUS chart's cached passage count. Saturation states
          // its own, from its own answer (none while that is outstanding).
          chartN={qa.chartType === 'timeline' ? undefined
            : qa.chartType === 'saturation' ? saturationData?.total_sources
            // #2169: grouped bars draw their groups only, so the N is theirs, never everyone's.
            : groups.n ?? descriptivesN ?? undefined}
          showChartN={qa.showChartN}
        >
        {qa.chartType === 'timeline' ? (
          <TimedAnalytics
            projectId={projectId}
            observations={timedObservations}
            observationsLoad={observationsLoad}
            codes={timedCodes}
            categories={timedCategories}
            lens={timedLens}
            multiCoder={multiCoder}
            coderMap={coderMap}
            consensusScope={qa.layerScope === 'consensus'}
            labelFontSize={qa.formatting.labelFontSize}
            tableMode={qa.timelineTableMode}
            onTableModeChange={qa.setTimelineTableMode}
          />
        ) : qa.chartType === 'saturation' ? (
          saturationLoading ? (
            <div className="text-center py-8 text-mm-text-muted">Loading saturation data...</div>
          ) : saturationData ? (
            <SaturationCurve data={saturationData} answersSelected={qa.selectedTextColumnIds.size > 0} />
          ) : null
        ) : sourceFreqLoading ? (
          <div className="text-center py-8 text-mm-text-muted">Loading data...</div>
        ) : sourceFreqData ? (
          <>
            {qa.chartType === 'heatmap' && (
              <QualHeatmap
                data={sourceFreqData}
                valueMode={qa.valueMode}
                denominatorMode={qa.denominatorMode}
                orientation={qa.orientation}
                sortOrder={qa.sortOrder}
                customOrder={qa.customOrder}
                showSummaryRow={qa.showSummaryRow}
                showRowN={qa.showRowN}
                heatmapPreset={qa.formatting.heatmapPreset}
                labelFontSize={qa.formatting.labelFontSize}
                dataFontSize={qa.formatting.dataLabelFontSize}
                onCellClick={(rowId, colId) => {
                  const codeId = qa.orientation === 'codes-rows' ? rowId : colId
                  qa.viewCodeInContent(codeId)
                }}
              />
            )}
            {bars}
            {qa.chartType === 'stacked_bar' && (
              <QualStackedBar
                data={sourceFreqData}
                orientation={qa.orientation}
                sortOrder={qa.sortOrder}
                customOrder={qa.customOrder}
                valueMode={qa.valueMode}
                denominatorMode={qa.denominatorMode}
                labelFontSize={qa.formatting.labelFontSize}
                dataFontSize={qa.formatting.dataLabelFontSize}
                dataLabels={qa.formatting.dataLabels}
                onBarClick={qa.viewCodeInContent}
              />
            )}
            {/* #749: one payload. The per-kind columns used to arrive from
                `freqData` (code-frequencies), which reads an unselected kind as
                ALL of that kind — so the table mixed two scopes. */}
            {qa.chartType === 'summary' && (
              <QualSummaryTable
                data={sourceFreqData}
                onCodeClick={qa.viewCodeInContent}
                categoryMode={qa.codeMode === 'categories'}
              />
            )}
          </>
        ) : null}
        </ChartExportWrapper>
        )}
        </div>
        {/* #1536 (D120): the two charts the participant filter does not reach say so — outside
            the export wrapper, because the figure itself is true of every source. */}
        {notApplied && (
          <p className="text-xs text-mm-text-muted px-1 mt-2" data-testid="filter-not-applied">
            {notApplied}
          </p>
        )}
        {/* #1758 (AL-3): the Lens's codes do not narrow the curve — said, beside the filter's line. */}
        {codesNote && (
          <p className="text-xs text-mm-text-muted px-1 mt-2" data-testid="codes-not-applied">
            {codesNote}
          </p>
        )}
      </div>
      </>
      )}
    </div>
  )
}
