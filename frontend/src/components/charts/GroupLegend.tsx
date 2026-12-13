/**
 * A chart's group legend, drawn in HTML: each group's swatch and name, WRAPPING onto as many rows
 * as it needs (#1889 (d)). Two of these legends did not wrap: at 368 px five of nine schools ran
 * past the chart's edge, and on a Canvas (618 px) *Washington* was cut off on screen and dropped
 * from the Word image. One component now draws every grouped chart's legend, so a new chart
 * cannot bring the non-wrapping row back.
 *
 * The swatch is passed in — a bar's `FillSwatch`, a line's `LineSwatch` — so the legend draws
 * whatever its chart draws.
 */
import type { CSSProperties, ReactNode } from 'react'

export interface GroupLegendItem {
  key: string
  swatch: ReactNode
  label: ReactNode
  /** The name's colour (a group's AA-safe shade); the legend's colour otherwise. */
  textColor?: string
  /** Drawn after the name (an `(n=…)`). */
  after?: ReactNode
}

export function GroupLegend({
  items,
  align = 'center',
  fontSize,
  color,
  className,
  style,
}: {
  items: readonly GroupLegendItem[]
  align?: 'start' | 'center'
  fontSize?: number
  color?: string
  className?: string
  style?: CSSProperties
}) {
  return (
    <div
      data-group-legend=""
      className={className}
      style={{
        display: 'flex',
        flexWrap: 'wrap',
        justifyContent: align === 'center' ? 'center' : 'flex-start',
        alignItems: 'center',
        columnGap: 12,
        rowGap: 4,
        fontSize,
        color,
        ...style,
      }}
    >
      {items.map(item => (
        <span key={item.key} style={{ display: 'inline-flex', alignItems: 'center', gap: 5, minWidth: 0 }}>
          {item.swatch}
          <span style={item.textColor ? { color: item.textColor } : undefined}>{item.label}</span>
          {item.after}
        </span>
      ))}
    </div>
  )
}
