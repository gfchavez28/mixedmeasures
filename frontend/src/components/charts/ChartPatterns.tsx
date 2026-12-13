/**
 * The ONE drawing of every chart pattern and line marker (D3, 2026-12-08 — `lib/chart-fills.ts`
 * says which group takes which). Bars reference a `<PatternTile>` placed in their own chart's
 * `<defs>` (`usePatternPaint`); a legend swatch draws the SAME `<PatternTile>` in its own small
 * `<svg>`. Both read this file, so a swatch cannot show a different pattern from its bars — drawn
 * twice (a CSS gradient for the swatch), Franklin's swatch showed Washington's diagonal.
 *
 * Each `<svg>` carries its own `<defs>` (a swatch is an HTML legend's child, outside the chart's
 * svg), so the page's PNG / SVG export and the Canvas capture (html-to-image clones the nodes)
 * keep every reference inside the svg that uses it.
 */
import { useId } from 'react'
import { safeId, type LineMarker, type PatternKind, type SeriesFill } from '@/lib/chart-fills'

/**
 * A tile's side in px. Marks are white over the group's colour, as the approved pictures drew them
 * — or, in black and white, the fill's own `mark` (ink) at full strength on paper.
 */
const TILE = 6
const MARK = '#ffffff'
const MARK_OPACITY = 0.8
const MARK_WIDTH = 1.6

const ROTATED: ReadonlySet<PatternKind> = new Set(['diagonal', 'backDiagonal', 'crosshatch'])

function Marks({ kind, mark, opacity }: { kind: PatternKind; mark: string; opacity: number }) {
  const line = (x1: number, y1: number, x2: number, y2: number) => (
    <line x1={x1} y1={y1} x2={x2} y2={y2} stroke={mark} strokeOpacity={opacity} strokeWidth={MARK_WIDTH} />
  )
  switch (kind) {
    // Turned 45° by the tile: a vertical mark reads "/", a horizontal one "\".
    case 'diagonal': return line(1, 0, 1, TILE)
    case 'backDiagonal': return line(0, 1, TILE, 1)
    case 'crosshatch':
    case 'grid': return <>{line(1, 0, 1, TILE)}{line(0, 1, TILE, 1)}</>
    case 'vertical': return line(1, 0, 1, TILE)
    case 'horizontal': return line(0, 1, TILE, 1)
    case 'dots': return <circle cx={TILE / 2} cy={TILE / 2} r={1.25} fill={mark} fillOpacity={opacity} />
  }
}

/** One pattern: the group's colour with the kind's marks over it. Place inside a `<defs>`. */
export function PatternTile({ id, fill }: { id: string; fill: SeriesFill & { pattern: PatternKind } }) {
  return (
    <pattern
      id={id}
      data-pattern={fill.pattern}
      patternUnits="userSpaceOnUse"
      width={TILE}
      height={TILE}
      patternTransform={ROTATED.has(fill.pattern) ? 'rotate(45)' : undefined}
    >
      <rect width={TILE} height={TILE} fill={fill.color} />
      <Marks kind={fill.pattern} mark={fill.mark ?? MARK} opacity={fill.markOpacity ?? MARK_OPACITY} />
    </pattern>
  )
}

/**
 * A legend's swatch for a fill: a rounded square of its colour, with its pattern when it has one,
 * and its outline when it has one (black and white — a paper swatch is otherwise invisible).
 */
export function FillSwatch({ fill, size = 10 }: { fill: SeriesFill; size?: number }) {
  const id = `mm-swatch-${safeId(useId())}`
  // The outline is drawn inside the square, so the swatch keeps its size.
  const inset = fill.outline ? 0.5 : 0
  return (
    <svg width={size} height={size} aria-hidden="true" focusable="false" style={{ flexShrink: 0 }} data-fill-swatch={fill.pattern ?? 'solid'}>
      {fill.pattern && <defs><PatternTile id={id} fill={{ ...fill, pattern: fill.pattern }} /></defs>}
      <rect
        x={inset} y={inset} width={size - 2 * inset} height={size - 2 * inset} rx={2}
        fill={fill.pattern ? `url(#${id})` : fill.color}
        stroke={fill.outline} strokeWidth={fill.outline ? 1 : undefined}
      />
    </svg>
  )
}

/**
 * A tooltip's swatch for a bar, from the bar's own `fill` — a colour, or a pattern's `url(#…)`,
 * which a CSS background cannot draw (it drew nothing) but an `<svg>` on the same page resolves
 * against the chart's `<defs>`. Tooltips are never captured into an export.
 */
export function PaintSwatch({ paint, size = 8 }: { paint: string | undefined; size?: number }) {
  return (
    <svg width={size} height={size} aria-hidden="true" focusable="false" style={{ flexShrink: 0 }}>
      <rect width={size} height={size} rx={1.5} fill={paint || 'currentColor'} />
    </svg>
  )
}

/** A line chart's marker, centred on (cx, cy); every shape fits the square of side 2r. */
export function MarkerShape({ marker, cx, cy, r, fill }: { marker: LineMarker; cx: number; cy: number; r: number; fill: string }) {
  switch (marker) {
    case 'square':
      return <rect x={cx - r} y={cy - r} width={r * 2} height={r * 2} fill={fill} />
    case 'diamond':
      return <polygon points={`${cx},${cy - r} ${cx + r},${cy} ${cx},${cy + r} ${cx - r},${cy}`} fill={fill} />
    case 'triangle':
      return <polygon points={`${cx},${cy - r} ${cx + r},${cy + r} ${cx - r},${cy + r}`} fill={fill} />
    case 'triangleDown':
      return <polygon points={`${cx},${cy + r} ${cx + r},${cy - r} ${cx - r},${cy - r}`} fill={fill} />
    default:
      return <circle cx={cx} cy={cy} r={r} fill={fill} />
  }
}

/**
 * A line chart's legend swatch: a stretch of the group's line, in its dash, with its marker on it
 * (#1434 — the swatch was a bare marker outside any `<svg>`, which React refuses to draw, beside a
 * solid bar whatever the line's dash).
 */
export function LineSwatch({ color, marker, dash, line = true }: { color: string; marker: LineMarker; dash: string | undefined; line?: boolean }) {
  return (
    <svg width={28} height={12} aria-hidden="true" focusable="false" style={{ flexShrink: 0 }} data-line-swatch={marker} data-dash={line ? (dash ?? 'solid') : 'none'}>
      {/* *Markers only* draws no line, so neither does its swatch. */}
      {line && <line x1={1} y1={6} x2={27} y2={6} stroke={color} strokeWidth={2} strokeDasharray={dash} />}
      <MarkerShape marker={marker} cx={14} cy={6} r={4} fill={color} />
    </svg>
  )
}
