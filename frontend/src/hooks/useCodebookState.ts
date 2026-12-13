import { useMemo, useCallback, useReducer, useState } from 'react'
import { useLocation } from 'react-router'
import { useComposableSearchParams } from '@/hooks/useComposableSearchParams'

// ── Types ────────────────────────────────────────────────────────────────────

export type CodebookMode = 'tree' | 'overview'
export type CodebookSizing = 'uniform' | 'seg' | 'src'
export type CodebookFormat = 'compact' | 'full'

// ── Helpers ──────────────────────────────────────────────────────────────────

function getDefaultForKey(key: string): string {
  switch (key) {
    case 'mode': return 'tree'
    case 'catFmt': return 'full'
    case 'codeFmt': return 'full'
    case 'sizing': return 'uniform'
    case 'minSeg': return '0'
    case 'inactive': return ''
    default: return ''
  }
}

function parseIds(raw: string): Set<number> {
  if (!raw) return new Set()
  return new Set(raw.split(',').map(Number).filter(n => !isNaN(n) && n > 0))
}

function serializeIds(ids: Set<number>): string {
  return Array.from(ids).sort((a, b) => a - b).join(',')
}

/**
 * #1891 — the filter box's own text, and what it wrote that the URL has not yet shown.
 *
 * `typed`: the box shows the value at once and records the write. `location` (a location
 * committed whose `search` is `urlSearch`): in step — the URL shows the box's text — nothing
 * is pending; one of the box's OWN writes still catching up (a transition React committed on
 * its own, or another control's write made while a keystroke's was in flight, which carries
 * that keystroke's text) — the box keeps what was typed since; anything else came from
 * outside the box (a link, Back) — the box shows it. Pure, so the in-flight case, which a
 * jsdom router never commits separately, is pinned directly; an unchanged state is returned
 * as itself, so a location that changes nothing re-renders nothing.
 */
export interface SearchBox { text: string; writes: readonly string[] }
export type SearchBoxEvent = { type: 'typed'; value: string } | { type: 'location'; urlSearch: string }

export function searchBoxReducer(box: SearchBox, event: SearchBoxEvent): SearchBox {
  if (event.type === 'typed') return { text: event.value, writes: [...box.writes, event.value] }
  const { urlSearch } = event
  if (urlSearch === box.text) return box.writes.length > 0 ? { text: box.text, writes: [] } : box
  if (box.writes.includes(urlSearch)) return box
  return { text: urlSearch, writes: [] }
}

// ── Hook ─────────────────────────────────────────────────────────────────────

export function useCodebookState() {
  // #1147 — composable (`url-state.md`). With React Router's own setter, *Reset
  // filter*'s two writes in one click kept only the second (`?minSeg=3` stayed), and
  // a hide toast's *Undo* — a setter captured by the render that made the toast —
  // wrote that render's URL back, clearing a search typed since and un-hiding a
  // second code.
  const [searchParams, setSearchParams] = useComposableSearchParams()

  // ── Read URL params ──────────────────────────────────────────────────

  // Whitelist the mode so stale links (e.g. the retired `?mode=network`) fall
  // back to the tree instead of rendering a blank pane.
  const mode: CodebookMode = searchParams.get('mode') === 'overview' ? 'overview' : 'tree'
  const catFormat = (searchParams.get('catFmt') || 'full') as CodebookFormat
  const codeFormat = (searchParams.get('codeFmt') || 'full') as CodebookFormat
  const sizing = (searchParams.get('sizing') || 'uniform') as CodebookSizing
  const selection = searchParams.get('sel') || null
  const search = searchParams.get('search') || ''
  const inactive = searchParams.get('inactive') === '1'
  const minSeg = Number(searchParams.get('minSeg') ?? '0')
  const maxSeg = useMemo(() => {
    const raw = searchParams.get('maxSeg')
    return raw !== null ? Number(raw) : null
  }, [searchParams])

  const hideCodesRaw = searchParams.get('hideCodes') ?? ''
  const hideConvsRaw = searchParams.get('hideConvs') ?? ''
  const hideColsRaw = searchParams.get('hideCols') ?? ''
  const hiddenCodeIds = useMemo(() => parseIds(hideCodesRaw), [hideCodesRaw])
  const hiddenConvIds = useMemo(() => parseIds(hideConvsRaw), [hideConvsRaw])
  const hiddenColIds = useMemo(() => parseIds(hideColsRaw), [hideColsRaw])

  // ── Generic setter ────────────────────────────────────────────────────

  const setUrlParam = useCallback((key: string, value: string) => {
    setSearchParams(prev => {
      const next = new URLSearchParams(prev)
      if (!value || value === getDefaultForKey(key)) {
        next.delete(key)
      } else {
        next.set(key, value)
      }
      return next
    }, { replace: true })
  }, [setSearchParams])

  // ── The filter box's own text (#1891) ─────────────────────────────────
  //
  // `search` (the URL) is the APPLIED filter; `searchText` is what the box shows. The box
  // read the URL straight, and a URL write renders a transition LATER (`url-state.md` §2), so
  // until it committed the box was held at the old value and the next keystroke landed on
  // it: *fidelity* typed fast left `?search=y`. Every keystroke still writes the URL, as
  // before; the box no longer waits for it. The URL is read INTO the box only when a
  // location commits that this box did not make (a link, Back) — §2's one sanctioned
  // comparison — and `searchWrites` (what the box wrote that the URL has not yet caught up
  // to) tells the two apart: another control's write, made while a keystroke's is still in
  // flight, carries that keystroke's text, so it never resets the box (`searchBoxReducer`).
  // State, not refs, so the check reads nothing a render may not; adjusted while rendering.
  const location = useLocation()
  const [searchBox, dispatchSearchBox] = useReducer(searchBoxReducer, { text: search, writes: [] })
  const [searchSeenAt, setSearchSeenAt] = useState(location.key)
  if (location.key !== searchSeenAt) {
    setSearchSeenAt(location.key)
    dispatchSearchBox({ type: 'location', urlSearch: search })
  }
  const searchText = searchBox.text

  // ── Individual setters ────────────────────────────────────────────────

  const setMode = useCallback((v: CodebookMode) => setUrlParam('mode', v), [setUrlParam])
  const setCatFormat = useCallback((v: CodebookFormat) => setUrlParam('catFmt', v), [setUrlParam])
  const setCodeFormat = useCallback((v: CodebookFormat) => setUrlParam('codeFmt', v), [setUrlParam])
  const setSizing = useCallback((v: CodebookSizing) => setUrlParam('sizing', v), [setUrlParam])
  const setSelection = useCallback((v: string | null) => setUrlParam('sel', v || ''), [setUrlParam])
  // The box's one writer (typing and Clear): its text at once, the URL behind it.
  const setSearch = useCallback((v: string) => {
    dispatchSearchBox({ type: 'typed', value: v })
    setUrlParam('search', v)
  }, [setUrlParam])
  const setInactive = useCallback((v: boolean) => setUrlParam('inactive', v ? '1' : ''), [setUrlParam])
  const setMinSeg = useCallback((v: number) => setUrlParam('minSeg', String(v)), [setUrlParam])
  const setMaxSeg = useCallback((v: number | null) => setUrlParam('maxSeg', v !== null ? String(v) : ''), [setUrlParam])

  const setHiddenCodeIds = useCallback((ids: Set<number>) => {
    setUrlParam('hideCodes', serializeIds(ids))
  }, [setUrlParam])

  const setHiddenConvIds = useCallback((ids: Set<number>) => {
    setUrlParam('hideConvs', serializeIds(ids))
  }, [setUrlParam])

  const setHiddenColIds = useCallback((ids: Set<number>) => {
    setUrlParam('hideCols', serializeIds(ids))
  }, [setUrlParam])

  // Remove specific code IDs from the hidden set. `prev` is the URL as it is NOW —
  // the composable setter reads it from a ref, so an *Undo* made by an older render
  // undoes only its own ids (#1147; this comment claimed that before it was true).
  const removeHiddenCodeIds = useCallback((idsToRemove: number[]) => {
    setSearchParams(prev => {
      const current = parseIds(prev.get('hideCodes') ?? '')
      for (const id of idsToRemove) current.delete(id)
      const next = new URLSearchParams(prev)
      const serialized = serializeIds(current)
      if (!serialized) next.delete('hideCodes')
      else next.set('hideCodes', serialized)
      return next
    }, { replace: true })
  }, [setSearchParams])

  const clearAllHidden = useCallback(() => {
    setSearchParams(prev => {
      const next = new URLSearchParams(prev)
      next.delete('hideCodes')
      next.delete('hideConvs')
      next.delete('hideCols')
      return next
    }, { replace: true })
  }, [setSearchParams])

  return {
    // State — `search` is the applied filter (the URL); `searchText` the filter box's own (#1891)
    mode, catFormat, codeFormat, sizing, selection, search, searchText, inactive,
    minSeg, maxSeg, hiddenCodeIds, hiddenConvIds, hiddenColIds,
    // Setters
    setMode, setCatFormat, setCodeFormat, setSizing, setSelection, setSearch,
    setInactive, setMinSeg, setMaxSeg,
    setHiddenCodeIds, setHiddenConvIds, setHiddenColIds,
    removeHiddenCodeIds, clearAllHidden,
    // Generic
    setUrlParam,
  }
}

export type CodebookState = ReturnType<typeof useCodebookState>
