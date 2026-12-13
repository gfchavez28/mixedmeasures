/**
 * The dumbbell's group markers — moved out of `DumbbellChart.tsx` (Phase 3, 2026-12-07e) so
 * its lanes (`DumbbellLanes.tsx`) draw the same shapes. Group `i` takes shape `i` for 0–3
 * (circle, diamond, square, triangle) and a circle after; every shape fits the square of
 * side `2r` centred on the dot (`lib/dumbbell-labels.ts::dotMarks` relies on it).
 */
function Diamond({ cx, cy, r, fill }: { cx: number; cy: number; r: number; fill: string }) {
  const points = `${cx},${cy - r} ${cx + r},${cy} ${cx},${cy + r} ${cx - r},${cy}`
  return <polygon points={points} fill={fill} />
}

export function DotShape({ shape, cx, cy, r, fill }: { shape: number; cx: number; cy: number; r: number; fill: string }) {
  if (shape === 1) return <Diamond cx={cx} cy={cy} r={r} fill={fill} />
  if (shape === 2) return <rect x={cx - r} y={cy - r} width={r * 2} height={r * 2} fill={fill} />
  if (shape === 3) {
    // Triangle
    const points = `${cx},${cy - r} ${cx + r},${cy + r} ${cx - r},${cy + r}`
    return <polygon points={points} fill={fill} />
  }
  return <circle cx={cx} cy={cy} r={r} fill={fill} />
}
