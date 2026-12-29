import { useEffect, useRef, useCallback, type KeyboardEvent as ReactKeyboardEvent } from 'react'
import {
  TriangleAlert,
  Download,
  FlaskConical,
  Network,
  ScatterChart,
  Table,
  GitCompareArrows,
  BarChart3,
  BoxSelect,
  Spline,
} from 'lucide-react'
import { toast } from 'sonner'
import { correlationsApi, comparisonsApi, downloadBlob } from '@/lib/api'
import type {
  CorrelationMatrixResponse,
  ScatterMatrixResponse,
  GroupComparisonResponse,
} from '@/lib/api'
import {
  shapeComparisonDumbbell,
  shapeComparisonGroupedBars,
  type ChartFormatting,
} from '@/lib/chart-data'
import { comparisonCorrection, type ListCorrection } from '@/lib/list-correction'
import { isNotCompared } from '@/lib/untested-groups'
import ChartExportWrapper from '@/components/charts/ChartExportWrapper'
import CorrelationMatrixTable from '@/components/charts/CorrelationMatrixTable'
import ScatterMatrix from '@/components/charts/ScatterMatrix'
import GroupComparisonTable from '@/components/charts/GroupComparisonTable'
import DumbbellChart from '@/components/charts/DumbbellChart'
import BoxPlotChart from '@/components/charts/BoxPlotChart'
import QQPlotChart from '@/components/charts/QQPlotChart'
import GroupedScalarBarChart from '@/components/charts/GroupedScalarBarChart'
import ComparisonMethodNote from '@/components/analysis/ComparisonMethodNote'
import ComparisonTestStrip from '@/components/analysis/ComparisonTestStrip'
import {
  COMPARISON_CHART_TYPES,
  COMPARISON_CHART_LABELS,
  type ComparisonChartType,
} from '@/lib/comparison-chart-types'
import { useAnalysisScope } from '@/hooks/useAnalysisScope'
import ComparisonUnavailable from '@/components/analysis/ComparisonUnavailable'
import StaleScaleScoresNotice from '@/components/analysis/StaleScaleScoresNotice'
import ParticipantTableOutOfDateNotice from '@/components/analysis/ParticipantTableOutOfDateNotice'
import ScoreChooser from '@/components/analysis/ScoreChooser'

/**
 * ⚠️ `satisfies Record<ComparisonChartType, …>` so a new output type is a
 * COMPILE error here until it has an icon — the point of single-sourcing the
 * vocabulary (#525b). Icons stay in the component because they are a UI import.
 */
const COMPARISON_CHART_ICONS = {
  comparison_table: Table,
  comparison_dumbbell: GitCompareArrows,
  comparison_grouped_bar: BarChart3,
  comparison_box: BoxSelect,
  comparison_qq: Spline,
} satisfies Record<ComparisonChartType, typeof Table>

// ── Props ────────────────────────────────────────────────────────────────────

export interface CorrelationsComparisonsContentProps {
  pid: number
  rcView: 'correlations' | 'comparisons'
  // Correlation state
  hasRcSelection: boolean
  rcColumnIds: number[]
  rcDomainIds: number[]
  corrType: 'pearson' | 'spearman'
  corrMatrixData: CorrelationMatrixResponse | undefined
  isCorrFetching: boolean
  showScatter: boolean
  scatterMatrixData: ScatterMatrixResponse | undefined
  isScatterFetching: boolean
  showRegLine: boolean
  showJitter: boolean
  corrCellFormat: 'r_stars' | 'r_p' | 'r_only'
  corrColors: string
  sigLevels: { show_05: boolean; show_01: boolean; show_001: boolean }
  /** #1859 — how either view allows for the number of tests it runs. */
  correction: ListCorrection
  // Comparison state
  hasComparisonSelection: boolean
  compareBy: number | null
  compareBy2: number | null
  testType: 'auto' | 't_test' | 'anova'
  nonparametric: boolean
  rcChartType: ComparisonChartType
  comparisonData: GroupComparisonResponse | undefined
  isComparisonFetching: boolean
  excludeGroups: string[]
  rcFormatting: Partial<ChartFormatting>
  postHocExpanded: boolean
  onPostHocToggle: () => void
  /** The page's variable-group list — names for the out-of-date notice
   *  (#1168 R7). REQUIRED, `undefined` while it loads. */
  domains: readonly { id: number; name: string }[] | undefined
  // Callbacks
  setUrlParam: (key: string, value: string) => void
  onChooseScore: (columnId: number) => void
  /** #1607 session E (D416) — "In this visit you have compared …", worded by the page's owner. */
  groupingsTriedLine?: string | null
  /** #1607 E-2 — the same visit for the CSV (`lib/groupings-tried.ts::triedFileParam`). */
  groupingsTriedFile?: string
}

/** The ids the ACTIVE result's payloads name, once each. */
function uniqueIds(...lists: (readonly number[] | undefined)[]): number[] {
  return [...new Set(lists.flatMap(l => l ?? []))]
}

// ── Component ────────────────────────────────────────────────────────────────

export default function CorrelationsComparisonsContent(props: CorrelationsComparisonsContentProps) {
  const {
    pid,
    rcView,
    hasRcSelection, rcColumnIds, rcDomainIds,
    corrType, corrMatrixData, isCorrFetching,
    showScatter, scatterMatrixData, isScatterFetching,
    showRegLine, showJitter, corrCellFormat, corrColors,
    sigLevels, correction,
    hasComparisonSelection, compareBy, compareBy2, testType, nonparametric,
    rcChartType, comparisonData, isComparisonFetching,
    excludeGroups, rcFormatting, postHocExpanded, onPostHocToggle,
    domains, setUrlParam, onChooseScore, groupingsTriedLine = null, groupingsTriedFile,
  } = props
  // #1615 — the CSVs follow the screen: the viewer alone while blind (the server leaves
  // rating scores out of the file and says so); nothing is sent before the scope is known.
  const { coderScope, scopeReady } = useAnalysisScope(pid)

  // #1168 R7 — the groups whose stored scale scores the SHOWN result read out
  // of date. Only beside a result on screen: while a view refetches it shows
  // "Computing…" instead, and the empty-comparison state has its own compute
  // button (`ComparisonUnavailable`), so neither gets a second one. The scatter
  // matrix reads the same selection's scores, so its ids join the matrix's.
  const corrStaleIds = hasRcSelection && !isCorrFetching && corrMatrixData
    ? uniqueIds(
        corrMatrixData.stale_domain_ids,
        showScatter && !isScatterFetching ? scatterMatrixData?.stale_domain_ids : undefined,
      )
    : []
  const comparisonStaleIds = hasComparisonSelection && !isComparisonFetching
    && comparisonData && comparisonData.rows.length > 0
    ? comparisonData.stale_domain_ids
    : []
  // #2036 — the participant table those results read is out of date. Beside the shown result
  // only, as above; an EMPTY comparison says it too, since a code chosen since the last refresh
  // has nobody in a group yet and the refresh is exactly what fills it.
  const corrTableOutOfDate = hasRcSelection && !isCorrFetching && !!corrMatrixData && (
    !!corrMatrixData.participant_table_out_of_date
    || (showScatter && !isScatterFetching && !!scatterMatrixData?.participant_table_out_of_date))
  const comparisonTableOutOfDate = hasComparisonSelection && !isComparisonFetching
    && !!comparisonData?.participant_table_out_of_date

  const corrToolbarRef = useRef<HTMLDivElement>(null)
  const compToolbarRef = useRef<HTMLDivElement>(null)
  // Choosing a score takes the chooser away with the button pressed, so the keyboard lands on
  // what took its place: the toolbar over the result.
  const landOnToolbar = useRef(false)
  useEffect(() => {
    if (!hasComparisonSelection || !landOnToolbar.current) return
    landOnToolbar.current = false
    compToolbarRef.current?.querySelector<HTMLElement>('[aria-pressed="true"]')?.focus()
  }, [hasComparisonSelection])

  const handleToolbarKeyDown = useCallback((e: ReactKeyboardEvent<HTMLDivElement>) => {
    const buttons = e.currentTarget.querySelectorAll<HTMLButtonElement>('button:not([disabled])')
    if (!buttons || buttons.length === 0) return
    const current = document.activeElement as HTMLButtonElement
    const idx = Array.from(buttons).indexOf(current)
    if (idx < 0) return
    if (e.key === 'ArrowRight') { e.preventDefault(); buttons[(idx + 1) % buttons.length].focus() }
    else if (e.key === 'ArrowLeft') { e.preventDefault(); buttons[(idx - 1 + buttons.length) % buttons.length].focus() }
    else if (e.key === 'Home') { e.preventDefault(); buttons[0].focus() }
    else if (e.key === 'End') { e.preventDefault(); buttons[buttons.length - 1].focus() }
  }, [])

  const handleExportCorrelationCsv = useCallback(async () => {
    if (!scopeReady) return
    try {
      const { blob, filename } = await correlationsApi.correlationMatrixCsv(pid, {
        column_ids: rcColumnIds,
        domain_ids: rcDomainIds,
        correlation_type: corrType,
        correction,
        coderScope,
      })
      downloadBlob(blob, filename)
    } catch {
      toast.error('Failed to export correlation matrix')
    }
  }, [pid, rcColumnIds, rcDomainIds, corrType, correction, coderScope, scopeReady])

  const handleExportScatterCsv = useCallback(async () => {
    if (!scopeReady) return
    try {
      const { blob, filename } = await correlationsApi.scatterDataCsv(pid, {
        column_ids: rcColumnIds,
        domain_ids: rcDomainIds,
        id_type: rcColumnIds.length > 0 ? 'column' : 'domain',
        coderScope,
      })
      downloadBlob(blob, filename)
    } catch {
      toast.error('Failed to export scatter data')
    }
  }, [pid, rcColumnIds, rcDomainIds, coderScope, scopeReady])

  const handleExportComparisonCsv = useCallback(async () => {
    if (!compareBy || !scopeReady) return
    try {
      // #743: the server names this after the GROUPING column; inventing a
      // constant here made every export overwrite the last one.
      const { blob, filename } = await comparisonsApi.groupComparisonCsv(pid, {
        column_ids: rcColumnIds,
        domain_ids: rcDomainIds,
        grouping_column_id: compareBy,
        grouping_column_id_2: compareBy2,
        test_type: testType,
        exclude_groups: excludeGroups.length > 0 ? excludeGroups : undefined,
        nonparametric: nonparametric || undefined,
        correction: comparisonCorrection(correction),
        coderScope,
        groupingsTried: groupingsTriedFile,  // #1607 E-2: the file says what the page says
      })
      downloadBlob(blob, filename)
    } catch {
      toast.error('Failed to export group comparison')
    }
  }, [pid, rcColumnIds, rcDomainIds, compareBy, compareBy2, testType, excludeGroups, nonparametric, correction, coderScope, scopeReady, groupingsTriedFile])

  return (
    <div className="space-y-6" role="tabpanel" id="tabpanel-rc" aria-labelledby="tab-rc">
      {/* #394: the correlations/comparisons toggle is a <select>, not a tablist —
          so no tab button with id "rctab-*" exists. A tabpanel role +
          aria-labelledby pointing at a missing id is an invalid-aria-value
          failure, so the two inner regions below are plain divs (not tabpanels). */}
      {rcView === 'correlations' ? (
        <div id="rctabpanel-correlations">
          {/* Output type toolbar */}
          {hasRcSelection && (
            <div className="flex items-center gap-3" data-exclude-export="">
              <div
                ref={corrToolbarRef}
                role="toolbar"
                aria-label="Correlation output types"
                className="flex items-center gap-0.5 p-1 bg-mm-bg rounded-lg border"
                onKeyDown={handleToolbarKeyDown}
              >
                <button
                  className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md text-xs font-medium bg-mm-blue/12 text-mm-blue-text transition-colors"
                  aria-pressed="true"
                  tabIndex={0}
                  title="Correlation Matrix"
                >
                  <Network className="w-3.5 h-3.5" />
                  Matrix
                </button>
                <button
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md text-xs transition-colors ${
                    showScatter
                      ? 'bg-mm-blue/12 text-mm-blue-text font-medium'
                      : 'text-mm-text-muted hover:bg-mm-surface-hover hover:text-mm-text-secondary'
                  }`}
                  onClick={() => setUrlParam('showScatter', showScatter ? '' : '1')}
                  aria-pressed={showScatter}
                  tabIndex={showScatter ? 0 : -1}
                  title="Scatter Matrix"
                >
                  <ScatterChart className="w-3.5 h-3.5" />
                  Scatter
                </button>
              </div>
              <div className="ml-auto flex items-center gap-1">
                <button
                  className="inline-flex items-center gap-1.5 px-2 py-1.5 rounded-md text-xs text-mm-text-muted border border-mm-surface-border hover:text-mm-text hover:border-mm-text-faint transition-colors"
                  onClick={handleExportCorrelationCsv}
                  title="Export correlation matrix as CSV"
                >
                  <Download className="w-3.5 h-3.5" />
                  CSV
                </button>
                {showScatter && (
                  <button
                    className="inline-flex items-center gap-1.5 px-2 py-1.5 rounded-md text-xs text-mm-text-muted border border-mm-surface-border hover:text-mm-text hover:border-mm-text-faint transition-colors"
                    onClick={handleExportScatterCsv}
                    title="Export scatter data as CSV"
                  >
                    <Download className="w-3.5 h-3.5" />
                    Scatter CSV
                  </button>
                )}
              </div>
            </div>
          )}

          <StaleScaleScoresNotice pid={pid} staleDomainIds={corrStaleIds} domains={domains} />
          <ParticipantTableOutOfDateNotice pid={pid} outOfDate={corrTableOutOfDate} />

          {/* Correlation matrix */}
          {!hasRcSelection ? (
            <div className="flex flex-col items-center justify-center py-20 text-mm-text-faint">
              <Network className="w-10 h-10 mb-3 opacity-40" />
              <p className="text-base font-medium text-mm-text-secondary mb-1">Correlation Matrix</p>
              <p className="text-sm">Select 2 or more variables in the sidebar to compute correlations.</p>
            </div>
          ) : isCorrFetching ? (
            <div className="flex items-center justify-center py-16 text-mm-text-faint text-sm gap-2">
              <div className="animate-spin w-4 h-4 border-2 border-mm-text-muted border-t-transparent rounded-full" />
              Computing {corrType === 'pearson' ? 'Pearson' : 'Spearman'} correlations...
            </div>
          ) : corrMatrixData ? (
            <ChartExportWrapper
              title={`${corrType === 'pearson' ? 'Pearson' : 'Spearman'} Correlation Matrix`}
              supportsSvg={false}
              filename={`correlation-matrix-${corrType}`}
            >
              <CorrelationMatrixTable
                labels={corrMatrixData.labels}
                fullLabels={corrMatrixData.full_labels}
                matrix={corrMatrixData.matrix}
                sigLevels={sigLevels}
                basis={corrMatrixData}
                cellFormat={corrCellFormat}
                heatmapPreset={corrColors}
              />
            </ChartExportWrapper>
          ) : null}

          {/* Scatter matrix */}
          {showScatter && hasRcSelection && (
            <>
              {(rcColumnIds.length > 10 || rcDomainIds.length > 10) && (
                <div className="flex items-center gap-2 px-3 py-2 rounded-md bg-mm-blue/12 border border-mm-blue/30 text-mm-blue-text text-xs">
                  <TriangleAlert className="w-3.5 h-3.5 flex-shrink-0" />
                  Scatter matrix limited to 10 variables. The correlation matrix above shows all.
                </div>
              )}
              <ChartExportWrapper
                title="Scatter Matrix"
                supportsSvg={false}
                filename="scatter-matrix"
              >
                <ScatterMatrix
                  labels={scatterMatrixData?.labels ?? []}
                  fullLabels={scatterMatrixData?.full_labels ?? []}
                  pairs={scatterMatrixData?.pairs ?? []}
                  correlationMatrix={corrMatrixData?.matrix}
                  correlationBasis={corrMatrixData}
                  showRegLine={showRegLine}
                  showJitter={showJitter}
                  isLoading={isScatterFetching}
                />
              </ChartExportWrapper>
            </>
          )}
        </div>
      ) : (
        <div id="rctabpanel-comparisons">
          {/* Comparison output toolbar */}
          {hasComparisonSelection && (
            <div className="flex items-center gap-3" data-exclude-export="">
              <div
                ref={compToolbarRef}
                role="toolbar"
                aria-label="Comparison output types"
                className="flex items-center gap-0.5 p-1 bg-mm-bg rounded-lg border flex-wrap"
                onKeyDown={handleToolbarKeyDown}
              >
                {COMPARISON_CHART_TYPES.map(type => {
                  const Icon = COMPARISON_CHART_ICONS[type]
                  const label = COMPARISON_CHART_LABELS[type]
                  return (
                  <button
                    key={type}
                    className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md text-xs transition-colors ${
                      rcChartType === type
                        ? 'bg-mm-blue/12 text-mm-blue-text font-medium'
                        : 'text-mm-text-muted hover:bg-mm-surface-hover hover:text-mm-text-secondary'
                    }`}
                    onClick={() => setUrlParam('rcChartType', type)}
                    aria-pressed={rcChartType === type}
                    tabIndex={rcChartType === type ? 0 : -1}
                    title={label}
                  >
                    <Icon className="w-3.5 h-3.5" />
                    {label}
                  </button>
                  )
                })}
              </div>
              <div className="ml-auto">
                <button
                  className="inline-flex items-center gap-1.5 px-2 py-1.5 rounded-md text-xs text-mm-text-muted border border-mm-surface-border hover:text-mm-text hover:border-mm-text-faint transition-colors"
                  onClick={handleExportComparisonCsv}
                  title="Export comparison as CSV"
                >
                  <Download className="w-3.5 h-3.5" />
                  CSV
                </button>
              </div>
            </div>
          )}

          <StaleScaleScoresNotice pid={pid} staleDomainIds={comparisonStaleIds} domains={domains} />
          <ParticipantTableOutOfDateNotice pid={pid} outOfDate={comparisonTableOutOfDate} />

          {/* Comparison content */}
          {!compareBy ? (
            <div className="flex flex-col items-center justify-center py-20 text-mm-text-faint">
              <FlaskConical className="w-10 h-10 mb-3 opacity-40" />
              <p className="text-base font-medium text-mm-text-secondary mb-1">Group Comparisons</p>
              <p className="text-sm">Select a grouping column in the sidebar to compare groups.</p>
            </div>
          ) : !hasComparisonSelection ? (
            <ScoreChooser
              pid={pid} compareBy={compareBy} compareBy2={compareBy2}
              onChoose={id => { landOnToolbar.current = true; onChooseScore(id) }}
            />
          ) : isComparisonFetching ? (
            <div className="flex items-center justify-center py-16 text-mm-text-faint text-sm gap-2">
              <div className="animate-spin w-4 h-4 border-2 border-mm-text-muted border-t-transparent rounded-full" />
              Computing group comparisons...
            </div>
          ) : comparisonData && comparisonData.rows.length > 0 ? (
            <>
              {rcChartType === 'comparison_table' && (
                <ChartExportWrapper
                  title={`Group Comparison: ${comparisonData.group_column_label}`}
                  supportsSvg={false}
                  filename={`comparison-${comparisonData.group_column_label}`}
                >
                  <GroupComparisonTable
                    groups={comparisonData.groups}
                    rows={comparisonData.rows}
                    sigLevels={sigLevels}
                    basis={comparisonData}
                    nonparametric={nonparametric}
                    postHocExpanded={postHocExpanded}
                    onPostHocToggle={onPostHocToggle}
                    excluded={excludeGroups}
                    tried={groupingsTriedLine}
                  />
                </ChartExportWrapper>
              )}

              {rcChartType === 'comparison_dumbbell' && (
                <ChartExportWrapper
                  title={`Group Comparison: ${comparisonData.group_column_label}`}
                  supportsSvg={false}
                  filename={`comparison-dumbbell-${comparisonData.group_column_label}`}
                >
                  <DumbbellChart
                    data={shapeComparisonDumbbell(comparisonData.rows, comparisonData.groups)}
                    showCI
                    metricType="mean"
                    formatting={rcFormatting}
                  />
                  <ComparisonTestStrip rows={comparisonData.rows} sigLevels={sigLevels} basis={comparisonData} />
                  <ComparisonMethodNote comparison={comparisonData} excluded={excludeGroups} tried={groupingsTriedLine} />
                </ChartExportWrapper>
              )}

              {/* #522b — one box per group, per comparison ROW. A box plot is a
                  single variable's distribution across groups, so several
                  selected variables draw several charts rather than one crowded
                  one; `rows` is already per-variable. */}
              {rcChartType === 'comparison_box' && comparisonData.rows.map(row => (
                <ChartExportWrapper
                  key={row.source_id}
                  title={`${row.full_label} by ${comparisonData.group_column_label}`}
                  supportsSvg={false}
                  filename={`comparison-box-${row.label}`}
                >
                  {!isNotCompared(row) && (
                    <BoxPlotChart
                      groups={row.group_stats}
                      formatting={rcFormatting}
                      valueLabel={row.full_label}
                    />
                  )}
                  <ComparisonTestStrip rows={[row]} sigLevels={sigLevels} basis={comparisonData} />
                  <ComparisonMethodNote comparison={comparisonData} part="basis" tested={row.test != null} excluded={excludeGroups} />
                </ChartExportWrapper>
              ))}

              {/* #525b — one Q–Q panel per comparison ROW, not per group:
                  normality is a property of the model's RESIDUALS, which is
                  also why Levene already rides the row. Per-group panels would
                  multiply without bound (nine groups × five variables = 45). */}
              {rcChartType === 'comparison_qq' && comparisonData.rows.map(row => (
                <ChartExportWrapper
                  key={row.source_id}
                  title={`${row.full_label} by ${comparisonData.group_column_label} — normal Q–Q`}
                  supportsSvg={false}
                  filename={`comparison-qq-${row.label}`}
                >
                  {!isNotCompared(row) && (
                    <QQPlotChart
                      qq={row.qq}
                      formatting={rcFormatting}
                      valueLabel={row.full_label}
                    />
                  )}
                  <ComparisonTestStrip rows={[row]} sigLevels={sigLevels} basis={comparisonData} />
                  <ComparisonMethodNote comparison={comparisonData} part="basis" tested={row.test != null} excluded={excludeGroups} />
                </ChartExportWrapper>
              ))}

              {/* #1859: each panel above is a picture of its own and says what its star read
                  (one with no test has none); what is true of the whole list is said once, here. */}
              {(rcChartType === 'comparison_box' || rcChartType === 'comparison_qq') && (
                <ComparisonMethodNote comparison={comparisonData} part="rest" tried={groupingsTriedLine} />
              )}

              {rcChartType === 'comparison_grouped_bar' && (
                <ChartExportWrapper
                  title={`Group Comparison: ${comparisonData.group_column_label}`}
                  supportsSvg={false}
                  filename={`comparison-grouped-bar-${comparisonData.group_column_label}`}
                >
                  <GroupedScalarBarChart
                    sections={shapeComparisonGroupedBars(comparisonData.rows, comparisonData.groups)}
                    groupValues={comparisonData.groups}
                    showCI
                    metricType="mean"
                    formatting={rcFormatting}
                  />
                  <ComparisonTestStrip rows={comparisonData.rows} sigLevels={sigLevels} basis={comparisonData} />
                  <ComparisonMethodNote comparison={comparisonData} excluded={excludeGroups} tried={groupingsTriedLine} />
                </ChartExportWrapper>
              )}
            </>
          ) : comparisonData ? (
            <ComparisonUnavailable
              pid={pid}
              reason={comparisonData.unavailable_reason}
              leftOut={comparisonData.left_out}
              domainIds={rcDomainIds}
            />
          ) : null}
        </div>
      )}
    </div>
  )
}
