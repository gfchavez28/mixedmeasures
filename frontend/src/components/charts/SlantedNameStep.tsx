/**
 * How many of a category axis's slanted names fit: a child of the recharts chart that reads the
 * axis's own pitch and reports `slantedTickStep`'s answer — name every k-th category, the first
 * always — for a chart whose values are not drawn by `BarLabelLayer` (which reports the same step
 * for the vertical bars). It draws nothing.
 *
 * #1927 (the saturation curve, 130 sources: 257 overlapping name pairs at 928 px, 882 at 368) and
 * #1929 (the line chart's long wrapped names in a 640 window): both named every category at a
 * slant whatever the width. The rule is the vertical bars' (D1, the developer's decision,
 * 2026-12-07d): the unnamed categories keep their tick and their point; the tooltip names each.
 *
 * ⚠️ **What it cannot see:** the real font (widths are the module's measured estimate). The real-
 * browser check (`npm run test:charts`) reads the drawn names.
 */
import { useEffect } from 'react'
import { useXAxisScale } from 'recharts'
import { categoryPitch, slantedTickStep } from '@/lib/chart-bar-geometry'

export interface SlantedNameStepProps {
  /** The category axis's categories, in order (its `dataKey` values). */
  categories: readonly string[]
  /** Each category's longest line, in px. */
  widths: readonly number[]
  /** A name block's thickness across its lines, in px. */
  depth: number
  angleDeg: number
  onStep: (step: number) => void
}

export function SlantedNameStep({ categories, widths, depth, angleDeg, onStep }: SlantedNameStepProps) {
  const xScale = useXAxisScale()
  const pitch = xScale == null ? undefined : categoryPitch(categories, xScale)
  const step = pitch == null ? 1 : slantedTickStep({ widths, depth, pitch, angleDeg })
  useEffect(() => { onStep(step) }, [step, onStep])
  return null
}
