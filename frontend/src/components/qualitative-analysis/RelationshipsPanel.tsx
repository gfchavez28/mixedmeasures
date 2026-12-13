import { useState, useCallback } from 'react'
import { useNavigate } from 'react-router'
import {
  Download,
  ChevronDown,
  Layers,
  Palette,
  Grid3x3,
  SlidersHorizontal,
  TableProperties,
  Type,
  ALargeSmall,
  Users,
} from 'lucide-react'
import {
  type CodeAnalysisFilterParams,
  type CooccurrenceMatrixResponse,
  type DemographicFilter,
  type DemographicComparisonResponse,
  exportApi,
} from '@/lib/api'
import { HEATMAP_LABELS, PALETTE_LABELS, COLOR_PALETTES } from '@/lib/chart-data'
import { comparisonScopeSentence } from '@/lib/comparison-basis'
import {
  COOCCURRENCE_ONE_CODE_TICKED, COOCCURRENCE_TOO_FEW_CODES, activeTickedCount, comparisonSourceParams,
  comparisonSources, cooccurrenceNeedsAnotherCode, type QualCsvParams,
} from '@/lib/qual-comparison'
import type { QualRelView, QualComparisonChartMode } from '@/lib/qual-analysis-types'
import type { QualitativeAnalysisState, QualitativeAnalysisActions } from '@/hooks/useQualitativeAnalysis'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Checkbox } from '@/components/ui/checkbox'
import SegmentedControl from '@/components/ui/segmented-control'
import { OptionsAccordion, AccordionSection, useAccordionState } from '@/components/analysis/OptionsAccordion'
import OptionRow from '@/components/analysis/OptionRow'
import { PatternsSelect } from '@/components/charts/PatternsSelect'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import ChartExportWrapper from '@/components/charts/ChartExportWrapper'
import QualCooccurrence from '@/components/qualitative-analysis/QualCooccurrence'
import QualComparisonTable from '@/components/qualitative-analysis/QualComparisonTable'
import QualComparisonBar from '@/components/qualitative-analysis/QualComparisonBar'

// ── Sidebar ──────────────────────────────────────────────────────────────────

export interface RelationshipsSidebarProps {
  qa: QualitativeAnalysisState & QualitativeAnalysisActions
  demoFilters: DemographicFilter[]
  setSrAnnouncement: (msg: string) => void
}

export function RelationshipsSidebar({ qa, demoFilters, setSrAnnouncement }: RelationshipsSidebarProps) {
  const [chartOptionsRelOpen, setChartOptionsRelOpen] = useState(false)
  const relAccordion = useAccordionState('data')

  return (
    <>
      {/* Sub-view toggle */}
      <div className="border-t px-3 py-3 shrink-0">
        <SegmentedControl
          options={[
            { value: 'cooccurrence' as QualRelView, label: 'Co-occurrence' },
            { value: 'comparisons' as QualRelView, label: 'Comparisons' },
          ]}
          value={qa.relView}
          onChange={(v) => {
            qa.setRelView(v)
            setSrAnnouncement(`${v === 'cooccurrence' ? 'Co-occurrence' : 'Comparisons'} selected`)
          }}
          ariaLabel="Relationships view"
          idPrefix="relview"
        />
      </div>

      {/* Chart Options for Relationships */}
      <div className={`border-t ${!chartOptionsRelOpen ? 'shrink-0' : 'flex-1 min-h-0 flex flex-col'}`}>
        <button
          className="w-full flex items-center gap-1.5 px-3 py-2 bg-mm-bg hover:bg-mm-surface-hover border-b text-sm font-medium text-mm-text transition-colors shrink-0"
          onClick={() => setChartOptionsRelOpen(prev => !prev)}
          aria-expanded={chartOptionsRelOpen}
        >
          <ChevronDown className={`w-4 h-4 text-mm-text-muted transition-transform ${!chartOptionsRelOpen ? '-rotate-90' : ''}`} aria-hidden="true" />
          <SlidersHorizontal className="w-4 h-4 text-mm-text-muted" />
          Chart Options
        </button>
        {chartOptionsRelOpen && (
          <div className="flex-1 min-h-0 overflow-y-auto">
            {qa.relView === 'cooccurrence' ? (
              <OptionsAccordion>
                <AccordionSection
                  name="data"
                  label="Data"
                  expanded={relAccordion.expanded}
                  onToggle={relAccordion.toggle}
                  idPrefix="rel-options"
                >
                  <OptionRow icon={Layers} label="Level" fullWidth>
                    <SegmentedControl
                      options={[
                        { value: 'segment', label: 'Segment' },
                        { value: 'source', label: 'Source' },
                      ]}
                      value={qa.cooccurrenceLevel}
                      onChange={(v) => {
                        qa.setCooccurrenceLevel(v)
                        setSrAnnouncement(`Showing ${v}-level co-occurrence`)
                      }}
                      ariaLabel="Co-occurrence level"
                      idPrefix="co-level"
                    />
                  </OptionRow>
                </AccordionSection>
                <AccordionSection
                  name="appearance"
                  label="Appearance"
                  expanded={relAccordion.expanded}
                  onToggle={relAccordion.toggle}
                  idPrefix="rel-options"
                >
                  <div className="space-y-1.5">
                    <div className="flex items-center gap-1.5 text-xs text-mm-text-secondary">
                      <Type className="w-3.5 h-3.5 text-mm-text-faint shrink-0" />
                      Text
                    </div>
                    <Input
                      value={qa.relTitle}
                      onChange={e => qa.setRelTitle(e.target.value)}
                      placeholder="Title..."
                      className="h-7 text-xs"
                    />
                    <Input
                      value={qa.relSubtitle}
                      onChange={e => qa.setRelSubtitle(e.target.value)}
                      placeholder="Subtitle..."
                      className="h-7 text-xs"
                    />
                    <Input
                      value={qa.relFootnote}
                      onChange={e => qa.setRelFootnote(e.target.value)}
                      placeholder="Footnote..."
                      className="h-7 text-xs"
                    />
                  </div>
                  <OptionRow icon={Palette} label="Matrix Colors">
                    <Select
                      value={qa.cooccurrencePreset}
                      onValueChange={v => qa.setCooccurrencePreset(v)}
                    >
                      <SelectTrigger className="h-7 text-xs">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {Object.entries(HEATMAP_LABELS)
                          .filter(([k]) => k !== 'diverging_blue_red')
                          .map(([k, label]) => (
                            <SelectItem key={k} value={k}>{label}</SelectItem>
                          ))}
                      </SelectContent>
                    </Select>
                  </OptionRow>
                  <OptionRow icon={ALargeSmall} label="Font Size">
                    <Select
                      value={String(qa.formatting.labelFontSize)}
                      onValueChange={v => qa.onFormattingChange({ labelFontSize: Number(v) })}
                    >
                      <SelectTrigger className="h-7 text-xs">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="11">Small (11px)</SelectItem>
                        <SelectItem value="12">Medium (12px)</SelectItem>
                        <SelectItem value="14">Large (14px)</SelectItem>
                      </SelectContent>
                    </Select>
                  </OptionRow>
                </AccordionSection>
                <AccordionSection
                  name="annotations"
                  label="Annotations"
                  expanded={relAccordion.expanded}
                  onToggle={relAccordion.toggle}
                  idPrefix="rel-options"
                >
                  <label className="flex items-center gap-2 text-xs text-mm-text-secondary cursor-pointer">
                    <Checkbox
                      checked={qa.showChartN}
                      onCheckedChange={v => qa.setShowChartN(v === true)}
                    />
                    Chart N
                  </label>
                  <label className="flex items-center gap-2 text-xs text-mm-text-secondary cursor-pointer">
                    <Checkbox
                      checked={qa.showProportion}
                      onCheckedChange={v => qa.setShowProportion(v === true)}
                    />
                    Show proportions
                  </label>
                </AccordionSection>
              </OptionsAccordion>
            ) : (
              <OptionsAccordion>
                <AccordionSection
                  name="data"
                  label="Data"
                  expanded={relAccordion.expanded}
                  onToggle={relAccordion.toggle}
                  idPrefix="rel-options"
                >
                  <OptionRow icon={Users} label="Compare By">
                    <Select
                      value={qa.groupBy ?? '_none'}
                      onValueChange={v => qa.setGroupBy(v === '_none' ? null : v)}
                    >
                      <SelectTrigger className="h-7 text-xs">
                        <SelectValue placeholder="Select variable..." />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="_none">None</SelectItem>
                        {demoFilters.map(f => (
                          <SelectItem key={f.subtype} value={f.subtype}>
                            {f.label} ({f.values.length})
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </OptionRow>
                  <OptionRow icon={TableProperties} label="Chart Mode" fullWidth>
                    <SegmentedControl
                      options={[
                        { value: 'table' as QualComparisonChartMode, label: 'Table' },
                        { value: 'bar' as QualComparisonChartMode, label: 'Bar Chart' },
                      ]}
                      value={qa.comparisonChartMode}
                      onChange={(v) => qa.setComparisonChartMode(v)}
                      ariaLabel="Comparison chart mode"
                      idPrefix="comp-mode"
                    />
                  </OptionRow>
                </AccordionSection>
                <AccordionSection
                  name="appearance"
                  label="Appearance"
                  expanded={relAccordion.expanded}
                  onToggle={relAccordion.toggle}
                  idPrefix="rel-comp"
                >
                  <div className="space-y-1.5">
                    <div className="flex items-center gap-1.5 text-xs text-mm-text-secondary">
                      <Type className="w-3.5 h-3.5 text-mm-text-faint shrink-0" />
                      Text
                    </div>
                    <Input
                      value={qa.relTitle}
                      onChange={e => qa.setRelTitle(e.target.value)}
                      placeholder="Title..."
                      className="h-7 text-xs"
                    />
                    <Input
                      value={qa.relSubtitle}
                      onChange={e => qa.setRelSubtitle(e.target.value)}
                      placeholder="Subtitle..."
                      className="h-7 text-xs"
                    />
                    <Input
                      value={qa.relFootnote}
                      onChange={e => qa.setRelFootnote(e.target.value)}
                      placeholder="Footnote..."
                      className="h-7 text-xs"
                    />
                  </div>
                  {/* #1757 AL-13: only the Bar Chart is drawn in a palette. */}
                  {qa.comparisonChartMode === 'bar' && (
                  <OptionRow icon={Palette} label="Color Palette">
                    <Select
                      value={qa.comparisonPalette}
                      onValueChange={v => qa.setComparisonPalette(v)}
                    >
                      <SelectTrigger className="h-7 text-xs">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {Object.keys(COLOR_PALETTES).map(k => (
                          <SelectItem key={k} value={k}>{PALETTE_LABELS[k] || k}</SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </OptionRow>
                  )}
                  {/* The *Patterns* option (2026-12-08), beside the palette it patterns. */}
                  {qa.comparisonChartMode === 'bar' && (
                  <OptionRow icon={Grid3x3} label="Patterns">
                    <PatternsSelect value={qa.comparisonPatterns} onChange={qa.setComparisonPatterns} />
                  </OptionRow>
                  )}
                </AccordionSection>
                <AccordionSection
                  name="annotations"
                  label="Annotations"
                  expanded={relAccordion.expanded}
                  onToggle={relAccordion.toggle}
                  idPrefix="rel-comp"
                >
                  <label className="flex items-center gap-2 text-xs text-mm-text-secondary cursor-pointer">
                    <Checkbox
                      checked={qa.showChartN}
                      onCheckedChange={v => qa.setShowChartN(v === true)}
                    />
                    Chart N
                  </label>
                  {/* #1757 AL-14: only the Table shows the effect size. */}
                  {qa.comparisonChartMode === 'table' && (
                  <label className="flex items-center gap-2 text-xs text-mm-text-secondary cursor-pointer">
                    <Checkbox
                      checked={qa.showEffectSize}
                      onCheckedChange={v => qa.setShowEffectSize(v === true)}
                    />
                    Effect Size
                  </label>
                  )}
                </AccordionSection>
              </OptionsAccordion>
            )}
          </div>
        )}
      </div>
    </>
  )
}

// ── Content ──────────────────────────────────────────────────────────────────

/** What the comparison counts, before a result says it in numbers (#1297/#1298,
 *  1.5.9): every source kind that reaches a person. Once a result arrives, its
 *  `scope` block is rendered instead (`comparisonScopeSentence`) — the server's
 *  account of what it counted and left out, never this client's guess. */
export const COMPARISON_SCOPE_SENTENCE =
  'Counts participants through their conversation turns, the documents linked to them and their open-text answers. ' +
  'Observations have no participant link and are not included.'

export interface RelationshipsContentProps {
  pid: number
  qa: QualitativeAnalysisState & QualitativeAnalysisActions
  codes: { id: number; is_active: boolean }[]
  filterParams: CodeAnalysisFilterParams
  /**
   * #1527 D84 — the co-occurrence figure's request: `filterParams` with the source lists
   * read EXACTLY (`lib/qual-comparison.ts::cooccurrenceFilterParams`). Required, so a
   * mount cannot hand the figure the page's "absent = all" params by default.
   */
  cooccurrenceParams: CodeAnalysisFilterParams
  demoFilters: DemographicFilter[]
  /** #1545 — the page's description of the chosen filter values (`participantFilterFileScope`),
   *  for the Comparison CSV's scope line. Required: a mount decides it. */
  participantFilterLabel: string | undefined
  /** #1615 — the page's `withholding`: while blind, the Comparison CSV asks the server to refuse
   *  a grouping worked out from participant scores (`ratings_follow_coder_ids`), exactly as the
   *  page's own copy of this export does. Required: a mount decides it. */
  ratingsFollowCoderIds: boolean
  cooccurrenceN: number | null
  comparisonData: DemographicComparisonResponse | undefined
  comparisonLoading: boolean
  comparisonN: number | null
  onCooccurrenceDataLoad: (data: CooccurrenceMatrixResponse) => void
}

export function RelationshipsContent(props: RelationshipsContentProps) {
  const {
    pid, qa, codes, filterParams, cooccurrenceParams, demoFilters, participantFilterLabel,
    ratingsFollowCoderIds, cooccurrenceN, comparisonData, comparisonLoading, comparisonN,
    onCooccurrenceDataLoad,
  } = props

  const navigate = useNavigate()

  const handleComparisonExport = useCallback(() => {
    if (!qa.groupBy) return
    const params: QualCsvParams = { group_by_subtype: qa.groupBy }
    if (qa.selectedCodeIds.size > 0) params.code_ids = Array.from(qa.selectedCodeIds).join(',')
    Object.assign(params, comparisonSourceParams(comparisonSources({
      conversations: qa.selectedConversationIds, textColumns: qa.selectedTextColumnIds,
      documents: qa.selectedDocumentIds, observations: qa.selectedObservationIds,
    })))
    // Always sent — the endpoint defaults to `true`, so omitting it when the
    // researcher INCLUDED facilitator turns exported different numbers (#1323's review).
    params.exclude_facilitator = String(qa.excludeFacilitator)
    if (qa.participantIds.length > 0) {
      params.participant_ids = qa.participantIds.join(',')
      // #1545: the file names the chosen values on its scope line.
      if (participantFilterLabel) params.participant_filter_label = participantFilterLabel
    }
    // #499: carry the EFFECTIVE coder/layer scope (blind-forced — filterParams
    // already holds it) so the CSV matches the on-screen numbers.
    if (filterParams.coder_ids) params.coder_ids = filterParams.coder_ids
    if (filterParams.layer_scope) params.layer_scope = filterParams.layer_scope
    if (ratingsFollowCoderIds) params.ratings_follow_coder_ids = 'true'  // #1615, as the page's copy
    exportApi.demographicComparisonCsv(pid, params)
  }, [pid, qa.groupBy, qa.selectedCodeIds, qa.selectedConversationIds, qa.selectedTextColumnIds, qa.selectedDocumentIds, qa.selectedObservationIds, qa.excludeFacilitator, qa.participantIds, filterParams.coder_ids, filterParams.layer_scope, participantFilterLabel, ratingsFollowCoderIds])

  return (
    <div>
      {/* Co-occurrence sub-view. #1758 (AL-4): the matrix counts the Lens's ticked codes (none
          ticked = every code), so each empty state names what it rests on — the codebook, or
          the ticks — where one sentence named a selection the matrix never read. */}
      {qa.relView === 'cooccurrence' && (
        codes.filter(c => c.is_active).length < 2 ? (
          <div className="text-center py-16 text-mm-text-muted">
            <p>{COOCCURRENCE_TOO_FEW_CODES}</p>
          </div>
        ) : cooccurrenceNeedsAnotherCode(activeTickedCount(qa.selectedCodeIds, codes)) ? (
          <div className="text-center py-16 text-mm-text-muted">
            <p>{COOCCURRENCE_ONE_CODE_TICKED}</p>
          </div>
        ) : (
          <div className="rounded-lg border overflow-hidden">
            <ChartExportWrapper
              formatting={qa.formatting}
              filename="qual-cooccurrence"
              supportsSvg={false}
              title={qa.relTitle}
              subtitle={qa.relSubtitle}
              footnote={qa.relFootnote}
              chartN={cooccurrenceN ?? undefined}
              showChartN={qa.showChartN}
            >
              <QualCooccurrence
                projectId={pid}
                filterParams={cooccurrenceParams}
                cooccurrenceLevel={qa.cooccurrenceLevel}
                showProportion={qa.showProportion}
                colorPreset={qa.cooccurrencePreset}
                labelFontSize={qa.formatting.labelFontSize}
                onDataLoad={onCooccurrenceDataLoad}
              />
            </ChartExportWrapper>
          </div>
        )
      )}

      {/* Comparisons sub-view */}
      {qa.relView === 'comparisons' && (
        demoFilters.length === 0 ? (
          <div className="text-center py-16 text-mm-text-muted">
            <p>Link participants to demographic data to enable group comparisons.</p>
            <Button
              variant="outline"
              size="sm"
              className="mt-3"
              onClick={() => navigate(`/projects/${pid}/participants`)}
            >
              Go to Participants
            </Button>
          </div>
        ) : (
          <div>
            <p className="text-xs text-mm-text-muted mb-3">
              {(comparisonData && comparisonScopeSentence(comparisonData)) ?? COMPARISON_SCOPE_SENTENCE}
            </p>
            {qa.groupBy && comparisonData && (
              <div className="flex items-center justify-end mb-4">
                {/* #1758 (AL-16): named for its file, beside the header's *Frequencies CSV*. */}
                <Button variant="outline" size="sm" onClick={handleComparisonExport} className="h-7 text-xs">
                  <Download className="w-3 h-3 mr-1" />
                  Comparison CSV
                </Button>
              </div>
            )}

            {/* Comparison content */}
            {!qa.groupBy ? (
              <div className="text-center py-16 text-mm-text-muted">
                <p>Select a demographic variable to compare code frequencies across groups.</p>
              </div>
            ) : comparisonLoading ? (
              <div className="text-center py-8 text-mm-text-muted">Loading comparison data...</div>
            ) : comparisonData ? (
              <div className="rounded-lg border overflow-hidden">
                <ChartExportWrapper
                  formatting={qa.formatting}
                  filename={`qual-comparison-${qa.comparisonChartMode}`}
                  supportsSvg={qa.comparisonChartMode === 'bar'}
                  title={qa.relTitle}
                  subtitle={qa.relSubtitle}
                  footnote={qa.relFootnote}
                  chartN={comparisonN ?? undefined}
                  showChartN={qa.showChartN}
                >
                  {qa.comparisonChartMode === 'table' ? (
                    <QualComparisonTable
                      data={comparisonData}
                      showEffectSize={qa.showEffectSize}
                      onCodeClick={qa.viewCodeInContent}
                    />
                  ) : (
                    <QualComparisonBar
                      data={comparisonData}
                      colorPalette={qa.comparisonPalette}
                      patterns={qa.comparisonPatterns}
                      onCodeClick={qa.viewCodeInContent}
                    />
                  )}
                </ChartExportWrapper>
              </div>
            ) : null}
          </div>
        )
      )}
    </div>
  )
}
