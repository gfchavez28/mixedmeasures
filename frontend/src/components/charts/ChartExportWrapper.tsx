import { useRef, useCallback, useState } from 'react'
import { Download, Image, CircleAlert } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { exportAsSvg, exportAsPng } from '@/lib/chart-export'
import { mergeFormatting, type ChartFormatting } from '@/lib/chart-data'
import { chartNText } from '@/lib/aggregate-basis'
import { ChartGroupedBy, ChartGroupNotes } from '@/components/charts/ChartGroupLines'

interface ChartExportWrapperProps {
  title?: string
  subtitle?: string
  footnote?: string
  supportsSvg?: boolean
  filename?: string
  chartN?: number
  /** Where `chartN` counts a variable group's pooled answers, the records behind them. */
  chartNRecords?: number | null
  showChartN?: boolean
  hasVaryingN?: boolean
  autoFootnote?: string
  /** *Grouped by …* (`lib/chart-groups.ts::groupedByLine`). */
  groupedBy?: string | null
  /** Who is in no group, and what is not drawn (`chartGroupNotes`). */
  groupNotes?: readonly string[]
  formatting?: Partial<ChartFormatting>
  fillHeight?: boolean
  children: React.ReactNode
}

export default function ChartExportWrapper({
  title,
  subtitle,
  footnote,
  supportsSvg = true,
  filename = 'chart',
  chartN,
  chartNRecords,
  showChartN,
  hasVaryingN,
  autoFootnote,
  groupedBy,
  groupNotes,
  fillHeight = false,
  formatting: fmtProp,
  children,
}: ChartExportWrapperProps) {
  const fmt = mergeFormatting(fmtProp)
  const chartRef = useRef<HTMLDivElement>(null)
  const [exportError, setExportError] = useState<string | null>(null)
  const nText = showChartN && chartN != null ? chartNText(chartN, chartNRecords) : null

  const handleSvgExport = useCallback(() => {
    if (chartRef.current) exportAsSvg(chartRef.current, filename)
  }, [filename])

  const handlePngExport = useCallback(async () => {
    setExportError(null)
    try {
      if (chartRef.current) await exportAsPng(chartRef.current, filename)
    } catch (err) {
      setExportError(err instanceof Error ? err.message : 'PNG export failed')
    }
  }, [filename])

  return (
    <div className={`flex flex-col${fillHeight ? ' h-full' : ''}`}>
      {/* Toolbar — excluded from export */}
      <div className="flex items-center justify-end mb-2" data-exclude-export="">
        <div className="flex items-center gap-1">
          {supportsSvg && (
            <Button variant="ghost" size="sm" onClick={handleSvgExport} className="h-7 px-2 text-xs">
              <Download className="w-3 h-3 mr-1" />
              SVG
            </Button>
          )}
          <Button variant="ghost" size="sm" onClick={handlePngExport} className="h-7 px-2 text-xs">
            <Image className="w-3 h-3 mr-1" />
            PNG
          </Button>
        </div>
      </div>

      {/* Canvas-blocked warning banner */}
      {exportError && (
        <div className="mb-2 p-3 bg-amber-50 dark:bg-amber-950/40 text-amber-700 dark:text-amber-400 rounded text-sm flex items-start gap-2">
          <CircleAlert className="w-4 h-4 flex-shrink-0 mt-0.5" />
          <span>{exportError}</span>
        </div>
      )}

      {/* Chart container — this is what gets exported */}
      <div
        ref={chartRef}
        role="figure"
        aria-label={
          (title || 'Chart') + (nText != null ? `, N = ${nText}` : '')
        }
        className={`bg-mm-surface p-4${fillHeight ? ' flex-1 min-h-0' : ''}`}
      >
        {title && (
          <div className="mb-1 text-mm-text" style={{ fontSize: fmt.titleFontSize, fontWeight: 700 }}>
            {title}
          </div>
        )}
        {subtitle && (
          <div className="text-mm-text-secondary" style={{ fontSize: fmt.titleFontSize - 3, fontWeight: 400 }}>
            {subtitle}
          </div>
        )}
        {nText != null && (
          <div className="text-mm-text-secondary" style={{ fontSize: fmt.labelFontSize, fontWeight: 500 }}>
            N = {nText}{hasVaryingN ? ' *' : ''}
          </div>
        )}
        <ChartGroupedBy line={groupedBy} fontSize={fmt.labelFontSize} />
        {(subtitle || nText != null || groupedBy) && <div className="mb-3" />}
        {children}
        <ChartGroupNotes notes={groupNotes} />
        {footnote && (
          <div className="mt-3 text-mm-text-muted" style={{ fontSize: 11, fontStyle: 'italic' }}>
            {footnote}
          </div>
        )}
        {autoFootnote && (
          <div className="mt-1 text-mm-text-faint" style={{ fontSize: 11, fontStyle: 'italic' }}>
            {autoFootnote}
          </div>
        )}
      </div>
    </div>
  )
}
