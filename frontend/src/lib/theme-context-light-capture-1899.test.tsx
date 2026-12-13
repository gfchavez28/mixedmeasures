/**
 * #1899 — `inLightPalette`: the Canvas export captures its charts with the app drawn light, so a
 * Word/HTML/PDF export made while dark carries readable images (dark mode's pale text on the
 * forced white background read as nothing — pictures in the internal design notes).
 * The hold never touches the saved choice, and overlapping holds put the theme back once.
 */
import { describe, expect, it, beforeEach, afterEach } from 'vitest'
import { render, act, cleanup } from '@testing-library/react'
import { CHART_COLORS } from './chart-data'
import { inLightPalette, ThemeProvider, useChartColors } from './theme-context'

function Probe() {
  return <span data-testid="palette">{useChartColors() === CHART_COLORS ? 'light' : 'dark'}</span>
}

let store: Record<string, string> = {}
beforeEach(() => {
  store = { 'mm-theme': 'dark' }
  Object.defineProperty(window, 'localStorage', {
    configurable: true,
    value: {
      getItem: (k: string) => (k in store ? store[k] : null),
      setItem: (k: string, v: string) => { store[k] = String(v) },
      removeItem: (k: string) => { delete store[k] },
      clear: () => { store = {} },
    },
  })
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    value: (query: string) => ({
      matches: false, media: query, onchange: null,
      addEventListener: () => {}, removeEventListener: () => {},
      addListener: () => {}, removeListener: () => {}, dispatchEvent: () => false,
    }),
  })
})
afterEach(() => { cleanup(); document.documentElement.classList.remove('dark') })

const drawn = () => ({
  classDark: document.documentElement.classList.contains('dark'),
  palette: document.querySelector('[data-testid="palette"]')?.textContent,
})

function mount() {
  return render(<ThemeProvider><Probe /></ThemeProvider>)
}

describe('#1899 — inLightPalette', () => {
  it('with no provider mounted, it just runs the capture', async () => {
    expect(await inLightPalette(async () => 42)).toBe(42)
  })

  it('🔴 dark: the capture runs with the app drawn light, then dark comes back — the saved choice untouched', async () => {
    mount()
    expect(drawn()).toEqual({ classDark: true, palette: 'dark' })
    let during: ReturnType<typeof drawn> | null = null
    // Started OUTSIDE `act`, which would hold React's render until its block ends: in the app the
    // light render lands before the two frames the hold waits for, and this reads that.
    const run = inLightPalette(async () => { during = drawn() })
    await act(async () => { await run })
    expect(during).toEqual({ classDark: false, palette: 'light' })
    expect(drawn()).toEqual({ classDark: true, palette: 'dark' })
    expect(store['mm-theme']).toBe('dark')
  })

  it('light already: nothing flips', async () => {
    store['mm-theme'] = 'light'
    mount()
    let during: ReturnType<typeof drawn> | null = null
    await act(async () => { await inLightPalette(async () => { during = drawn() }) })
    expect(during).toEqual({ classDark: false, palette: 'light' })
    expect(drawn()).toEqual({ classDark: false, palette: 'light' })
    expect(store['mm-theme']).toBe('light')
  })

  it('🔴 two overlapping captures: dark comes back only after BOTH are done', async () => {
    mount()
    let releaseFirst: () => void = () => {}
    let releaseSecond: () => void = () => {}
    let first!: Promise<void>
    let second!: Promise<void>
    await act(async () => {
      first = inLightPalette(() => new Promise<void>(r => { releaseFirst = r }))
      await new Promise(r => setTimeout(r, 50))
      second = inLightPalette(() => new Promise<void>(r => { releaseSecond = r }))
      await new Promise(r => setTimeout(r, 50))
    })
    await act(async () => { releaseFirst(); await first })
    expect(drawn(), 'the second still holds').toEqual({ classDark: false, palette: 'light' })
    await act(async () => { releaseSecond(); await second })
    expect(drawn()).toEqual({ classDark: true, palette: 'dark' })
  })

  it('a capture that fails still puts the theme back, and its failure reaches the caller', async () => {
    mount()
    const boom = new Error('capture failed')
    let caught: unknown = null
    await act(async () => { await inLightPalette(async () => { throw boom }).catch(e => { caught = e }) })
    expect(caught).toBe(boom)
    expect(drawn()).toEqual({ classDark: true, palette: 'dark' })
  })
})
