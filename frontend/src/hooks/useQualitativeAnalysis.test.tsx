/**
 * Track J · J2-5 — the `layerScope` URL-state slice of useQualitativeAnalysis.
 * Mirrors the existing `coderIds` plumbing: default 'human', URL param 'layer'
 * dropped at the default, round-trips through buildCurrentConfig / loadMaterial.
 */
import { describe, it, expect, afterEach } from 'vitest'
import { renderHook, act, cleanup } from '@testing-library/react'
import { MemoryRouter, useNavigate } from 'react-router'
import type { ReactNode } from 'react'
import type { MaterialResponse } from '@/lib/api'
import { useQualitativeAnalysis } from './useQualitativeAnalysis'
import { buildQualCooccurrenceParams, extractQualComputeParams } from '@/components/canvas/inline-chart-params'

afterEach(cleanup)

const wrapper = (initial: string) =>
  ({ children }: { children: ReactNode }) => (
    <MemoryRouter initialEntries={[initial]}>{children}</MemoryRouter>
  )

describe('useQualitativeAnalysis — the comparison’s *Patterns* option (2026-12-08)', () => {
  it('reads ?compPatterns, anything unknown as Off', () => {
    expect(renderHook(() => useQualitativeAnalysis(), { wrapper: wrapper('/?compPatterns=bw') }).result.current.comparisonPatterns).toBe('bw')
    cleanup()
    expect(renderHook(() => useQualitativeAnalysis(), { wrapper: wrapper('/?compPatterns=stripes') }).result.current.comparisonPatterns).toBe('off')
  })

  it('saves it as `comparison_patterns` only when on, and a saved chart restores it — and a chart saved Off clears it', () => {
    const { result } = renderHook(() => useQualitativeAnalysis(), { wrapper: wrapper('/') })
    // As the server stores it (JSON drops an undefined member).
    const stored = (c: Record<string, unknown>) => JSON.parse(JSON.stringify(c)) as Record<string, unknown>
    expect('comparison_patterns' in stored(result.current.buildCurrentConfig([]))).toBe(false)
    act(() => result.current.setComparisonPatterns('color'))
    expect(result.current.buildCurrentConfig([]).comparison_patterns).toBe('color')
    act(() => result.current.loadMaterial({ id: 1, config: { comparison_patterns: 'bw' } } as unknown as MaterialResponse))
    expect(result.current.comparisonPatterns).toBe('bw')
    act(() => result.current.loadMaterial({ id: 2, config: {} } as unknown as MaterialResponse))
    expect(result.current.comparisonPatterns).toBe('off')
  })

  it('the Canvas reads the saved key the page wrote', () => {
    const { result } = renderHook(() => useQualitativeAnalysis(), { wrapper: wrapper('/?compPatterns=bw') })
    expect(extractQualComputeParams(result.current.buildCurrentConfig([])).comparisonPatterns).toBe('bw')
  })
})

describe('useQualitativeAnalysis — the grouping (#1357 LIVE-07)', () => {
  const stored = (c: Record<string, unknown>) => JSON.parse(JSON.stringify(c)) as Record<string, unknown>

  it('reads an attribute from ?groupBy and a column from ?groupCol; a column wins over both', () => {
    const read = (url: string) => {
      const g = renderHook(() => useQualitativeAnalysis(), { wrapper: wrapper(url) }).result.current.grouping
      cleanup()
      return g
    }
    expect(read('/?groupBy=role')).toEqual({ kind: 'attribute', subtype: 'role' })
    expect(read('/?groupCol=91')).toEqual({ kind: 'column', columnId: 91 })
    expect(read('/?groupBy=role&groupCol=91')).toEqual({ kind: 'column', columnId: 91 })
    expect(read('/?groupCol=abc')).toBeNull()
    expect(read('/')).toBeNull()
  })

  it('setGrouping writes both params in ONE write, so the two are never both set', () => {
    const { result } = renderHook(() => ({ qa: useQualitativeAnalysis(), nav: useNavigate() }), { wrapper: wrapper('/?groupBy=role') })
    act(() => result.current.qa.setGrouping({ kind: 'column', columnId: 7 }))
    expect(result.current.qa.grouping).toEqual({ kind: 'column', columnId: 7 })
    const saved = stored(result.current.qa.buildCurrentConfig([]))
    expect([saved.group_by, saved.group_by_column_id]).toEqual([null, 7])
    act(() => result.current.qa.setGrouping({ kind: 'attribute', subtype: 'gender' }))
    expect(result.current.qa.grouping).toEqual({ kind: 'attribute', subtype: 'gender' })
    act(() => result.current.qa.setGrouping(null))
    expect(result.current.qa.grouping).toBeNull()
  })

  it('saves a column as `group_by_column_id` and an attribute as `group_by` — the attribute chart byte for byte as before', () => {
    const { result } = renderHook(() => useQualitativeAnalysis(), { wrapper: wrapper('/?groupBy=role') })
    const attribute = stored(result.current.buildCurrentConfig([]))
    expect(attribute.group_by).toBe('role')
    expect('group_by_column_id' in attribute).toBe(false)
    act(() => result.current.setGrouping({ kind: 'column', columnId: 91 }))
    expect(stored(result.current.buildCurrentConfig([])).group_by_column_id).toBe(91)
  })

  it('a saved chart restores its grouping, either kind, and a chart saved ungrouped clears it', () => {
    const { result } = renderHook(() => useQualitativeAnalysis(), { wrapper: wrapper('/?groupBy=role') })
    act(() => result.current.loadMaterial({ id: 1, config: { group_by: null, group_by_column_id: 91 } } as unknown as MaterialResponse))
    expect(result.current.grouping).toEqual({ kind: 'column', columnId: 91 })
    act(() => result.current.loadMaterial({ id: 2, config: { group_by: 'gender' } } as unknown as MaterialResponse))
    expect(result.current.grouping).toEqual({ kind: 'attribute', subtype: 'gender' })
    act(() => result.current.loadMaterial({ id: 3, config: {} } as unknown as MaterialResponse))
    expect(result.current.grouping).toBeNull()
  })

  it('the Canvas reads the grouping the page saved', () => {
    const { result } = renderHook(() => useQualitativeAnalysis(), { wrapper: wrapper('/?groupCol=91') })
    expect(extractQualComputeParams(result.current.buildCurrentConfig([])).grouping).toEqual({ kind: 'column', columnId: 91 })
  })
})

describe('useQualitativeAnalysis — layerScope', () => {
  it('defaults to human when there is no ?layer param', () => {
    const { result } = renderHook(() => useQualitativeAnalysis(), { wrapper: wrapper('/') })
    expect(result.current.layerScope).toBe('human')
  })

  it('reads ?layer=consensus from the URL', () => {
    const { result } = renderHook(() => useQualitativeAnalysis(), { wrapper: wrapper('/?layer=consensus') })
    expect(result.current.layerScope).toBe('consensus')
  })

  it('coerces an unknown ?layer value to human', () => {
    const { result } = renderHook(() => useQualitativeAnalysis(), { wrapper: wrapper('/?layer=bogus') })
    expect(result.current.layerScope).toBe('human')
  })

  it('setLayerScope round-trips and drops the param at the human default', () => {
    const { result } = renderHook(() => useQualitativeAnalysis(), { wrapper: wrapper('/') })
    act(() => result.current.setLayerScope('consensus'))
    expect(result.current.layerScope).toBe('consensus')
    act(() => result.current.setLayerScope('human'))
    expect(result.current.layerScope).toBe('human')
  })

  it('buildCurrentConfig carries layer_scope', () => {
    const { result } = renderHook(() => useQualitativeAnalysis(), { wrapper: wrapper('/?layer=consensus') })
    expect(result.current.buildCurrentConfig([]).layer_scope).toBe('consensus')
  })

  it('#1098: loadMaterial restores layer_scope=MACHINE — it only ever restored consensus', () => {
    const { result } = renderHook(() => useQualitativeAnalysis(), { wrapper: wrapper('/') })
    act(() => result.current.loadMaterial({ id: 1, config: { layer_scope: 'machine' } } as unknown as MaterialResponse))
    expect(result.current.layerScope).toBe('machine')
  })

  it('#1098: loadMaterial of a Coders-layer material LEAVES a machine layer in the URL', () => {
    const { result } = renderHook(() => useQualitativeAnalysis(), { wrapper: wrapper('/?layer=machine') })
    act(() => result.current.loadMaterial({ id: 1, config: { layer_scope: 'human' } } as unknown as MaterialResponse))
    expect(result.current.layerScope).toBe('human')
  })

  it('loadMaterial restores layer_scope=consensus into the URL state', () => {
    const { result } = renderHook(() => useQualitativeAnalysis(), { wrapper: wrapper('/') })
    act(() => result.current.loadMaterial({ id: 1, config: { layer_scope: 'consensus' } } as unknown as MaterialResponse))
    expect(result.current.layerScope).toBe('consensus')
  })
})

/**
 * #1758 (AL-4) — a co-occurrence saved from this build counts its ticked codes on the Canvas,
 * as on the page; one saved before it has no marker and keeps drawing every code.
 */
describe('useQualitativeAnalysis — #1758 a saved co-occurrence follows its codes', () => {
  it('the saved config carries the marker, and the Canvas builder then sends the codes', () => {
    const { result } = renderHook(() => useQualitativeAnalysis(), {
      wrapper: wrapper('/?tab=relationships&codes=5,6'),
    })
    const config = result.current.buildCurrentConfig([])
    expect(config.cooccurrence_follows_codes).toBe(true)
    const params = extractQualComputeParams(config)
    expect(params.cooccurrenceFollowsCodes).toBe(true)
    expect(buildQualCooccurrenceParams(params).code_ids?.split(',').sort()).toEqual(['5', '6'])
  })

  // The review's point: reopening a saved chart must draw what was saved.
  const load = (config: Record<string, unknown>) => {
    const { result } = renderHook(() => useQualitativeAnalysis(), { wrapper: wrapper('/') })
    act(() => result.current.loadMaterial({ id: 1, config } as unknown as MaterialResponse))
    return [...result.current.selectedCodeIds].sort()
  }

  it('reopening a co-occurrence saved BEFORE #1758 ticks no code — it drew every code', () => {
    expect(load({ tab: 'relationships', rel_view: 'cooccurrence', code_ids: [5] })).toEqual([])
  })

  it('reopening one saved since restores its ticks', () => {
    expect(load({ tab: 'relationships', rel_view: 'cooccurrence', code_ids: [5, 6], cooccurrence_follows_codes: true }))
      .toEqual([5, 6])
  })

  it('control: any other chart restores its ticks as before', () => {
    expect(load({ tab: 'descriptives', chart_type: 'heatmap', code_ids: [5, 6] })).toEqual([5, 6])
    expect(load({ tab: 'relationships', rel_view: 'comparisons', code_ids: [5] })).toEqual([5])
  })
})

/**
 * #683 — the coder scope a material persists.
 *
 * `buildCurrentConfig` takes the EFFECTIVE (blind-forced) scope as a REQUIRED
 * argument. The requirement is the fix: the hook cannot see blind mode, so an
 * optional override would leave the old `[]` = "no filter" behaviour one
 * forgotten call site away — and that is precisely how a material saved while
 * blind came to replay more than the researcher saw.
 */
describe('useQualitativeAnalysis — #683 effective coder scope', () => {
  it('persists the scope it is GIVEN, not the raw ?coders filter', () => {
    const { result } = renderHook(() => useQualitativeAnalysis(), { wrapper: wrapper('/?coders=') })
    // Raw filter empty (what a blind view shows), effective scope = just me.
    expect(result.current.buildCurrentConfig([7]).coder_ids).toEqual([7])
  })

  it('an empty effective scope still means "no filter"', () => {
    const { result } = renderHook(() => useQualitativeAnalysis(), { wrapper: wrapper('/') })
    expect(result.current.buildCurrentConfig([]).coder_ids).toEqual([])
  })

  it('does not silently fall back to the raw filter', () => {
    const { result } = renderHook(() => useQualitativeAnalysis(), { wrapper: wrapper('/?coders=3,4') })
    // The raw filter is 3,4; the effective scope passed in wins.
    expect(result.current.buildCurrentConfig([9]).coder_ids).toEqual([9])
  })
})

/**
 * #685 — the Timeline's table breakdown is a per-CHART property.
 *
 * Mirrors the layerScope slice above: default 'code', URL param 'timedMode'
 * dropped at the default, round-trips through buildCurrentConfig / loadMaterial.
 */
describe('useQualitativeAnalysis — #685 timelineTableMode', () => {
  it('defaults to code when there is no ?timedMode param', () => {
    const { result } = renderHook(() => useQualitativeAnalysis(), { wrapper: wrapper('/') })
    expect(result.current.timelineTableMode).toBe('code')
  })

  it('reads ?timedMode=coder from the URL', () => {
    const { result } = renderHook(() => useQualitativeAnalysis(), { wrapper: wrapper('/?timedMode=coder') })
    expect(result.current.timelineTableMode).toBe('coder')
  })

  it('coerces an unknown ?timedMode value to code', () => {
    const { result } = renderHook(() => useQualitativeAnalysis(), { wrapper: wrapper('/?timedMode=bogus') })
    expect(result.current.timelineTableMode).toBe('code')
  })

  it('setTimelineTableMode round-trips', () => {
    const { result } = renderHook(() => useQualitativeAnalysis(), { wrapper: wrapper('/') })
    act(() => result.current.setTimelineTableMode('coder'))
    expect(result.current.timelineTableMode).toBe('coder')
    act(() => result.current.setTimelineTableMode('code'))
    expect(result.current.timelineTableMode).toBe('code')
  })

  it('buildCurrentConfig carries timeline_table_mode', () => {
    const { result } = renderHook(() => useQualitativeAnalysis(), { wrapper: wrapper('/?timedMode=coder') })
    expect(result.current.buildCurrentConfig([]).timeline_table_mode).toBe('coder')
  })

  it('loadMaterial restores timeline_table_mode=coder into the URL state', () => {
    const { result } = renderHook(() => useQualitativeAnalysis(), { wrapper: wrapper('/') })
    act(() => result.current.loadMaterial({ id: 1, config: { timeline_table_mode: 'coder' } } as unknown as MaterialResponse))
    expect(result.current.timelineTableMode).toBe('coder')
  })

  it('loadMaterial on a PRE-#685 material (no key) falls back to code', () => {
    const { result } = renderHook(() => useQualitativeAnalysis(), { wrapper: wrapper('/?timedMode=coder') })
    act(() => result.current.loadMaterial({ id: 1, config: {} } as unknown as MaterialResponse))
    expect(result.current.timelineTableMode).toBe('code')
  })
})

/**
 * #1129 — two writes in one tick must both land.
 *
 * React Router hands a functional `setSearchParams(prev => …)` the params of the
 * last RENDER, so every write before the next render started from the same URL
 * and the last one won. Entering the Content tab fills five selections in one
 * effect run, and only the observations survived: the codes, conversations and
 * documents were dropped, and the tab showed observation clips alone.
 */
describe('useQualitativeAnalysis — #1129 writes in one tick compose', () => {
  it('keeps every selection written in one act (the Content tab auto-select)', () => {
    const { result } = renderHook(() => useQualitativeAnalysis(), { wrapper: wrapper('/?tab=content') })
    act(() => {
      result.current.setSelectedCodeIds(new Set([6]))
      result.current.setSelectedConversationIds(new Set([1, 2]))
      result.current.setSelectedDocumentIds(new Set([3]))
      result.current.setSelectedObservationIds(new Set([4]))
    })
    expect([...result.current.selectedCodeIds]).toEqual([6])
    expect([...result.current.selectedConversationIds]).toEqual([1, 2])
    expect([...result.current.selectedDocumentIds]).toEqual([3])
    expect([...result.current.selectedObservationIds]).toEqual([4])
    expect(result.current.tab).toBe('content')
  })

  it('clearing a deleted material clears it — the second write no longer restores it', () => {
    const { result } = renderHook(() => useQualitativeAnalysis(), { wrapper: wrapper('/?material=12') })
    expect(result.current.activeMaterialId).toBe(12)
    act(() => {
      result.current.setUrlParam('material', '')
      result.current.setUrlParam('element', '')
    })
    expect(result.current.activeMaterialId).toBeNull()
  })

  it('a write after the URL has moved on starts from the NEW URL', () => {
    const { result } = renderHook(() => useQualitativeAnalysis(), { wrapper: wrapper('/') })
    act(() => result.current.setSelectedCodeIds(new Set([1])))
    act(() => result.current.setSelectedCodeIds(new Set()))
    act(() => result.current.setSelectedDocumentIds(new Set([5])))
    expect([...result.current.selectedCodeIds]).toEqual([])
    expect([...result.current.selectedDocumentIds]).toEqual([5])
  })

  it('a URL change made ELSEWHERE (Back, a link) is not overwritten by a stale pending write', () => {
    const { result } = renderHook(
      () => ({ qa: useQualitativeAnalysis(), navigate: useNavigate() }),
      { wrapper: wrapper('/') },
    )
    act(() => result.current.qa.setSelectedCodeIds(new Set([1])))
    act(() => result.current.navigate('/?tab=quotes&codes=9'))
    act(() => result.current.qa.setSelectedDocumentIds(new Set([5])))
    expect(result.current.qa.tab).toBe('quotes')
    expect([...result.current.qa.selectedCodeIds]).toEqual([9])
    expect([...result.current.qa.selectedDocumentIds]).toEqual([5])
  })
})
