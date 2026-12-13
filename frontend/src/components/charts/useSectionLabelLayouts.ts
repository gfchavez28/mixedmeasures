import { useCallback, useMemo, useState } from 'react'
import { sameBarLabelLayout, type BarLabelLayout } from '@/lib/bar-label-layout'

/**
 * A figure drawn as several sections — one recharts chart, and one `BarLabelLayer`, per
 * variable (the frequency bars, the grouped scalar bars) — says ONCE, under all of them, how
 * many values it shows (Phase 3 step 3, 2026-12-08c). Each section reports to its own
 * reporter; the counts are summed over the sections the figure draws NOW, so a section that
 * left keeps no count.
 *
 * ⚠️ "Left" has two arms (#1963). A section whose key leaves `keys` is dropped by the sum below;
 * a section that stops DRAWING while its key stays (every answer hidden, every group hidden —
 * the section renders nothing) is dropped because its label layer withdraws its report when it
 * unmounts (`lib/bar-label-layout.ts::useWithdrawLayoutOnLeave`). Before that, the figure's line
 * went on counting it.
 */
export function useSectionLabelLayouts(keys: readonly string[]): {
  reporters: Record<string, (layout: BarLabelLayout) => void>
  shown: number
  total: number
} {
  const [layouts, setLayouts] = useState<Record<string, BarLabelLayout>>({})
  const report = useCallback((key: string, next: BarLabelLayout) => {
    setLayouts(prev => (sameBarLabelLayout(prev[key] ?? null, next) ? prev : { ...prev, [key]: next }))
  }, [])
  const keyList = keys.join('\u0000')
  const reporters = useMemo(
    () => Object.fromEntries(keyList.split('\u0000').map(k => [k, (l: BarLabelLayout) => report(k, l)])),
    [keyList, report],
  )
  let shown = 0
  let total = 0
  for (const k of keys) {
    const l = layouts[k]
    if (l) { shown += l.shown; total += l.total }
  }
  return { reporters, shown, total }
}
