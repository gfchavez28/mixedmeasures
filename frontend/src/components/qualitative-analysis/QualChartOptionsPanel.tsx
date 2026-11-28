import { useCallback, useId, useMemo } from 'react'
import {
  GripVertical,
  ArrowUpDown,
  Percent,
  Hash,
  Palette,
  Users,
  ArrowLeftRight,
  Type,
  ALargeSmall,
} from 'lucide-react'
import {
  DndContext,
  PointerSensor,
  useSensor,
  useSensors,
  closestCenter,
  type DragEndEvent,
} from '@dnd-kit/core'
import {
  SortableContext,
  verticalListSortingStrategy,
  useSortable,
  arrayMove,
} from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Input } from '@/components/ui/input'
import { Checkbox } from '@/components/ui/checkbox'
import OptionRow from '@/components/analysis/OptionRow'
import OptionUnavailable from '@/components/analysis/OptionUnavailable'
import { OptionsAccordion, AccordionSection, useAccordionState } from '@/components/analysis/OptionsAccordion'
import { type ChartFormatting, type DataLabelPosition } from '@/lib/chart-data'
import { QUAL_HEATMAP_LABELS, applyCustomOrder } from './qual-chart-data'
import type {
  QualChartType,
  QualValueMode,
  QualDenominatorMode,
  QualSortOrder,
} from '@/lib/qual-analysis-types'

interface QualChartOptionsPanelProps {
  chartType: QualChartType
  valueMode: QualValueMode
  onValueModeChange: (v: QualValueMode) => void
  denominatorMode: QualDenominatorMode
  onDenominatorModeChange: (v: QualDenominatorMode) => void
  sortOrder: QualSortOrder
  onSortOrderChange: (v: QualSortOrder) => void
  showSummaryRow: boolean
  onShowSummaryRowChange: (v: boolean) => void
  showRowN: boolean
  onShowRowNChange: (v: boolean) => void
  formatting: ChartFormatting
  onFormattingChange: (patch: Partial<ChartFormatting>) => void
  customOrder: number[]
  onCustomOrderChange: (ids: number[]) => void
  /**
   * The entities ON THE CODE AXIS — codes, or CATEGORIES under
   * `codeMode === 'categories'` (#675).
   *
   * ⚠️ This used to be the project's active codes unconditionally, while the
   * chart's axis switches to categories with the mode. Code ids and category ids
   * are independent sequences, so a custom order authored against one silently
   * addressed rows in the other wherever the numbers happened to coincide — the
   * #749 defect, one screen over. The panel now labels and orders exactly what
   * the chart draws.
   */
  axisEntities: { id: number; name: string }[]
  categoryMode: boolean
  groupBy?: string | null
  onGroupByChange?: (v: string | null) => void
  demoFilters?: { subtype: string; label: string; values: { value: string }[] }[]
  orientation: 'sources-rows' | 'codes-rows'
  onOrientationChange: (v: 'sources-rows' | 'codes-rows') => void
  title: string
  subtitle: string
  footnote: string
  onTitleChange: (v: string) => void
  onSubtitleChange: (v: string) => void
  onFootnoteChange: (v: string) => void
  showChartN: boolean
  onShowChartNChange: (v: boolean) => void
  /**
   * #1757 AL-6 — how many codes (or categories) and sources the figure DRAWS, from
   * its own answer. `undefined` while that is outstanding: nothing is withheld then.
   */
  drawnAxis?: { codes: number; sources: number }
}

/** #1757 AL-10 — the Fonts row's grid, by how many size pickers it shows (whole class names for Tailwind). */
const FONT_GRID_COLS: Record<number, string> = { 1: 'grid-cols-1', 2: 'grid-cols-2', 3: 'grid-cols-3' }

const VALUE_MODE_OPTIONS: { value: QualValueMode; label: string; description: string }[] = [
  { value: 'count', label: 'Count', description: 'Coded segments per source' },
  { value: 'segment_proportion', label: 'Proportion', description: 'Fraction of segments with code' },
  { value: 'text_coverage', label: 'Word Coverage', description: 'Fraction of text in coded segments' },
]

const DENOMINATOR_OPTIONS: { value: QualDenominatorMode; label: string; description: string }[] = [
  { value: 'total', label: 'All segments', description: 'Divide by total segments in source' },
  // #1529 D92: "with any code" was false — the base is the coded segments (invariant J-A), which
  // leaves out one marked only with a universal code; such codes are then left off the chart.
  { value: 'coded', label: 'Coded only', description: 'Divide by coded segments — one marked only with a universal code (such as Unclear) is not coded' },
]

/**
 * #1561 — what a CLOSED picker shows: the chosen option's LABEL, never its description.
 * `components/ui/select.tsx`'s `SelectItem` wraps every child in Radix's `ItemText`, and
 * an empty `<SelectValue />` mirrors the selected item's whole `ItemText` into the
 * 28 px trigger — label AND description. #1529 lengthened *Coded only*'s description to
 * ~95 characters, which then ran to five lines and painted over *Value display* and
 * *Sort*. Passing the label as `SelectValue`'s children stops the mirror (Radix 2.x:
 * `valueNodeHasChildren`); the open menu still shows both lines.
 */
function optionLabel(options: { value: string; label: string }[], value: string): string | undefined {
  return options.find(o => o.value === value)?.label
}

const SORT_OPTIONS: { value: QualSortOrder; label: string }[] = [
  { value: 'import', label: 'Import order' },
  { value: 'alpha', label: 'Alphabetical' },
  { value: 'count_desc', label: 'Count (high to low)' },
  { value: 'count_asc', label: 'Count (low to high)' },
  { value: 'custom', label: 'Custom' },
]

const FONT_SIZE_OPTIONS = [
  { value: '10', label: '10' },
  { value: '11', label: '11' },
  { value: '12', label: '12' },
  { value: '14', label: '14' },
  { value: '16', label: '16' },
  { value: '18', label: '18' },
]

export default function QualChartOptionsPanel({
  chartType,
  valueMode,
  onValueModeChange,
  denominatorMode,
  onDenominatorModeChange,
  sortOrder,
  onSortOrderChange,
  showSummaryRow,
  onShowSummaryRowChange,
  showRowN,
  onShowRowNChange,
  formatting,
  onFormattingChange,
  customOrder,
  onCustomOrderChange,
  axisEntities,
  categoryMode,
  groupBy,
  onGroupByChange,
  demoFilters,
  orientation,
  onOrientationChange,
  title,
  subtitle,
  footnote,
  onTitleChange,
  onSubtitleChange,
  onFootnoteChange,
  showChartN,
  onShowChartNChange,
  drawnAxis,
}: QualChartOptionsPanelProps) {
  // #900: `OptionRow fullWidth` names the GROUP; each size picker still has to
  // name itself. Pairing the visible caption via <label htmlFor> keeps the
  // accessible name identical to the visible text (WCAG 2.5.3).
  const fontId = useId()
  const showValueMode = chartType === 'heatmap' || chartType === 'bar' || chartType === 'stacked_bar'
  const showDenominator = showValueMode && valueMode === 'segment_proportion'
  // #675: the three charts whose shaping consumes `sortOrder`. It used to be
  // "not saturation and not summary", which also offered Sort on the Timeline —
  // `TimedAnalytics` takes no sortOrder prop, so that dropdown moved nothing.
  const showSort = chartType === 'heatmap' || chartType === 'bar' || chartType === 'stacked_bar'
  const showGroupBy = chartType === 'bar'
  const showOrientation = chartType === 'heatmap' || chartType === 'stacked_bar'
  const showHeatmapAppearance = chartType === 'heatmap'
  // #1757 AL-9: the Summary Table always draws its totals row (as its Frequencies CSV
  // writes it, #1528) — the box did nothing there.
  const showTotalsRow = chartType === 'heatmap'
  // #1757 AL-11: the Timeline is given no N — *Chart N* did nothing there.
  const showChartNBox = chartType !== 'timeline'
  // #1757 AL-10: the Summary Table reads no data font; a bar or stacked bar reads it only
  // while its data labels are drawn (the stacked bar opens with them off). The Title
  // font sizes the export wrapper's title and subtitle, so it waits for one.
  const showDataFont = chartType === 'heatmap'
    || ((chartType === 'bar' || chartType === 'stacked_bar') && formatting.dataLabels !== 'none')
  const showTitleFont = title.trim() !== '' || subtitle.trim() !== ''

  const { expanded, toggle } = useAccordionState('data')

  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 5 } }))
  const axisLabels = new Map(axisEntities.map(e => [e.id, e.name]))
  const axisNoun = categoryMode ? 'categories' : 'codes'
  // #1757 AL-6: Sort reorders the code axis — and on the heatmap and the stacked bar the
  // source axis too — so with one of each there is nothing to move. Said, never a
  // control that does nothing (`OptionUnavailable`).
  const sortsSources = chartType === 'heatmap' || chartType === 'stacked_bar'
  const sortNote = drawnAxis && drawnAxis.codes < 2 && !(sortsSources && drawnAxis.sources >= 2)
    ? `Nothing to reorder — select two or more ${axisNoun}${sortsSources ? ' or sources' : ''}`
    : null

  /**
   * What the list SHOWS — and it is `applyCustomOrder`'s rule, so the list and
   * the chart cannot disagree: saved ids first, anything not in the saved order
   * appended.
   *
   * Deriving it also retires the old seed-on-select step. An entity added since
   * the order was authored now appears at the end instead of being absent, and a
   * deleted one stops rendering as `Code 17` — both of which the seed could only
   * fix by being re-run, which nothing did.
   */
  const displayOrder = useMemo(
    () => applyCustomOrder(axisEntities, customOrder, e => e.id).map(e => e.id),
    [axisEntities, customOrder],
  )

  const handleDragEnd = useCallback((event: DragEndEvent) => {
    const { active, over } = event
    if (!over || active.id === over.id) return
    const oldIndex = displayOrder.indexOf(Number(active.id))
    const newIndex = displayOrder.indexOf(Number(over.id))
    if (oldIndex === -1 || newIndex === -1) return
    // Written back in full, so the persisted order always covers every entity on
    // the axis — a partial order is what let the two lists drift.
    onCustomOrderChange(arrayMove(displayOrder, oldIndex, newIndex))
  }, [displayOrder, onCustomOrderChange])

  const hasAnyData = showValueMode || showSort || showGroupBy || showOrientation

  return (
    <OptionsAccordion>
      {/* Data section */}
      {hasAnyData && (
        <AccordionSection name="data" label="Data" expanded={expanded} onToggle={toggle} idPrefix="qual-chart-options">
          {showValueMode && (
            <OptionRow icon={Percent} label="Value display">
              <Select value={valueMode} onValueChange={v => onValueModeChange(v as QualValueMode)}>
                <SelectTrigger className="h-7 text-xs">
                  <SelectValue>{optionLabel(VALUE_MODE_OPTIONS, valueMode)}</SelectValue>
                </SelectTrigger>
                <SelectContent>
                  {VALUE_MODE_OPTIONS.map(opt => (
                    <SelectItem key={opt.value} value={opt.value}>
                      <span>{opt.label}</span>
                      <span className="block text-[10px] text-mm-text-faint font-normal">{opt.description}</span>
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </OptionRow>
          )}

          {showDenominator && (
            <OptionRow icon={Percent} label="Denominator">
              <Select value={denominatorMode} onValueChange={v => onDenominatorModeChange(v as QualDenominatorMode)}>
                <SelectTrigger className="h-7 text-xs">
                  <SelectValue>{optionLabel(DENOMINATOR_OPTIONS, denominatorMode)}</SelectValue>
                </SelectTrigger>
                <SelectContent>
                  {DENOMINATOR_OPTIONS.map(opt => (
                    <SelectItem key={opt.value} value={opt.value}>
                      <span>{opt.label}</span>
                      <span className="block text-[10px] text-mm-text-faint font-normal">{opt.description}</span>
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </OptionRow>
          )}

          {showSort && sortNote && (
            <OptionUnavailable icon={ArrowUpDown} label="Sort" reason={sortNote} />
          )}
          {showSort && !sortNote && (
            <OptionRow icon={ArrowUpDown} label="Sort">
              <Select value={sortOrder} onValueChange={v => onSortOrderChange(v as QualSortOrder)}>
                <SelectTrigger className="h-7 text-xs">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {SORT_OPTIONS.map(opt => (
                    <SelectItem key={opt.value} value={opt.value}>{opt.label}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </OptionRow>
          )}

          {showSort && !sortNote && sortOrder === 'custom' && displayOrder.length > 0 && (
            <div className="pl-5 space-y-1">
              <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={handleDragEnd}>
                <SortableContext items={displayOrder} strategy={verticalListSortingStrategy}>
                  {displayOrder.map((id, index) => (
                    <SortableCodeItem
                      key={id}
                      id={id}
                      label={axisLabels.get(id) ?? `#${id}`}
                      position={index + 1}
                      total={displayOrder.length}
                      noun={categoryMode ? 'category' : 'code'}
                    />
                  ))}
                </SortableContext>
              </DndContext>
              <p className="text-[11px] text-mm-text-faint pl-5 mt-1">Drag to reorder {axisNoun}</p>
            </div>
          )}

          {showOrientation && (
            <OptionRow icon={ArrowLeftRight} label="Orientation">
              <Select value={orientation} onValueChange={v => onOrientationChange(v as 'sources-rows' | 'codes-rows')}>
                <SelectTrigger className="h-7 text-xs">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="sources-rows">Sources as rows</SelectItem>
                  <SelectItem value="codes-rows">Codes as rows</SelectItem>
                </SelectContent>
              </Select>
            </OptionRow>
          )}

          {showGroupBy && demoFilters && demoFilters.length > 0 && onGroupByChange && (
            <OptionRow icon={Users} label="Group by">
              <Select value={groupBy ?? '_none'} onValueChange={v => onGroupByChange(v === '_none' ? null : v)}>
                <SelectTrigger className="h-7 text-xs">
                  <SelectValue />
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
          )}
        </AccordionSection>
      )}

      {/* Appearance section */}
      <AccordionSection name="appearance" label="Appearance" expanded={expanded} onToggle={toggle} idPrefix="qual-chart-options">
        <div className="space-y-1.5">
          <div className="flex items-center gap-1.5 text-xs text-mm-text-secondary">
            <Type className="w-3.5 h-3.5 text-mm-text-faint shrink-0" />
            Text
          </div>
          <Input
            value={title}
            onChange={e => onTitleChange(e.target.value)}
            placeholder="Title..."
            className="h-7 text-xs"
          />
          <Input
            value={subtitle}
            onChange={e => onSubtitleChange(e.target.value)}
            placeholder="Subtitle..."
            className="h-7 text-xs"
          />
          <Input
            value={footnote}
            onChange={e => onFootnoteChange(e.target.value)}
            placeholder="Footnote..."
            className="h-7 text-xs"
          />
        </div>

        {(chartType === 'heatmap' || chartType === 'bar' || chartType === 'stacked_bar' || chartType === 'summary') && (
          <div className="border-t border-mm-border-subtle pt-2">
            <OptionRow icon={ALargeSmall} label="Fonts" fullWidth>
              <div className={`grid ${FONT_GRID_COLS[1 + (showDataFont ? 1 : 0) + (showTitleFont ? 1 : 0)]} gap-1`}>
                <div>
                  <Select
                    value={String(formatting.labelFontSize)}
                    onValueChange={v => onFormattingChange({ labelFontSize: Number(v) })}
                  >
                    <SelectTrigger id={`${fontId}-label`} className="h-7 text-xs px-1.5">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {FONT_SIZE_OPTIONS.map(o => (
                        <SelectItem key={o.value} value={o.value}>{o.label}px</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <label htmlFor={`${fontId}-label`} className="text-[11px] text-mm-text-faint mt-0.5 block text-center cursor-pointer">Label</label>
                </div>
                {showDataFont && (
                <div>
                  <Select
                    value={String(formatting.dataLabelFontSize)}
                    onValueChange={v => onFormattingChange({ dataLabelFontSize: Number(v) })}
                  >
                    <SelectTrigger id={`${fontId}-data`} className="h-7 text-xs px-1.5">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {FONT_SIZE_OPTIONS.map(o => (
                        <SelectItem key={o.value} value={o.value}>{o.label}px</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <label htmlFor={`${fontId}-data`} className="text-[11px] text-mm-text-faint mt-0.5 block text-center cursor-pointer">Data</label>
                </div>
                )}
                {showTitleFont && (
                <div>
                  <Select
                    value={String(formatting.titleFontSize)}
                    onValueChange={v => onFormattingChange({ titleFontSize: Number(v) })}
                  >
                    <SelectTrigger id={`${fontId}-title`} className="h-7 text-xs px-1.5">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {FONT_SIZE_OPTIONS.map(o => (
                        <SelectItem key={o.value} value={o.value}>{o.label}px</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <label htmlFor={`${fontId}-title`} className="text-[11px] text-mm-text-faint mt-0.5 block text-center cursor-pointer">Title</label>
                </div>
                )}
              </div>
            </OptionRow>
          </div>
        )}

        {(chartType === 'bar' || chartType === 'stacked_bar') && (
          <OptionRow icon={Hash} label="Data labels">
            <Select
              value={formatting.dataLabels}
              onValueChange={v => onFormattingChange({ dataLabels: v as DataLabelPosition })}
            >
              <SelectTrigger className="h-7 text-xs">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {chartType === 'bar' && <SelectItem value="outside">Outside</SelectItem>}
                <SelectItem value="inside">Inside</SelectItem>
                <SelectItem value="none">None</SelectItem>
              </SelectContent>
            </Select>
          </OptionRow>
        )}

        {showHeatmapAppearance && (
          <OptionRow icon={Palette} label="Heatmap color">
            <Select value={formatting.heatmapPreset} onValueChange={v => onFormattingChange({ heatmapPreset: v })}>
              <SelectTrigger className="h-7 text-xs">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {Object.entries(QUAL_HEATMAP_LABELS).map(([value, label]) => (
                  <SelectItem key={value} value={value}>{label}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </OptionRow>
        )}
      </AccordionSection>

      {/* Annotations section */}
      {/* On the Timeline every annotation is gone (AL-11), and an empty section is not offered. */}
      {(showChartNBox || showHeatmapAppearance || showTotalsRow) && (
      <AccordionSection name="annotations" label="Annotations" expanded={expanded} onToggle={toggle} idPrefix="qual-chart-options">
        {showChartNBox && (
        <label className="flex items-center gap-1.5 text-xs text-mm-text-secondary cursor-pointer">
          <Checkbox
            checked={showChartN}
            onCheckedChange={v => onShowChartNChange(v === true)}
          />
          <Hash className="w-3.5 h-3.5 text-mm-text-faint" aria-hidden="true" />
          Chart N
        </label>
        )}

        {showHeatmapAppearance && (
          <label className="flex items-center gap-1.5 text-xs text-mm-text-secondary cursor-pointer">
            <Checkbox
              checked={showRowN}
              onCheckedChange={v => onShowRowNChange(v === true)}
            />
            <Hash className="w-3.5 h-3.5 text-mm-text-faint" aria-hidden="true" />
            Row N
          </label>
        )}

        {showTotalsRow && (
          <label className="flex items-center gap-1.5 text-xs text-mm-text-secondary cursor-pointer">
            <Checkbox
              checked={showSummaryRow}
              onCheckedChange={v => onShowSummaryRowChange(v === true)}
            />
            <Hash className="w-3.5 h-3.5 text-mm-text-faint" aria-hidden="true" />
            Totals row
          </label>
        )}
      </AccordionSection>
      )}
    </OptionsAccordion>
  )
}

function SortableCodeItem({ id, label, position, total, noun }: {
  id: number
  label: string
  position: number
  total: number
  noun: string
}) {
  const {
    attributes,
    listeners,
    setNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({ id })

  const style = {
    transform: CSS.Transform.toString(transform),
    transition,
    opacity: isDragging ? 0.5 : 1,
  }

  return (
    <div
      ref={setNodeRef}
      style={style}
      className="flex items-center gap-1 px-1.5 py-1 rounded border bg-mm-surface text-xs text-mm-text select-none"
    >
      <button
        className="cursor-grab text-mm-text-faint hover:text-mm-text-secondary touch-none"
        {...attributes}
        {...listeners}
        aria-label={`Drag to reorder ${noun} ${label}, ${position} of ${total}`}
      >
        <GripVertical aria-hidden className="w-3 h-3" />
      </button>
      <span className="truncate flex-1" title={label}>{label}</span>
    </div>
  )
}
