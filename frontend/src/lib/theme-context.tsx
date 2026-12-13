import { createContext, useContext, useState, useEffect, useLayoutEffect, useCallback, startTransition, useRef } from 'react'
import { flushSync } from 'react-dom'
import { CHART_COLORS, CHART_COLORS_DARK } from './chart-data'
import type { ChartColorPalette } from './chart-data'

export type ThemeMode = 'light' | 'dark' | 'system'

interface ThemeContextValue {
  isDark: boolean
  mode: ThemeMode
  toggleTheme: () => void
  setTheme: (mode: ThemeMode) => void
}

const ThemeContext = createContext<ThemeContextValue | undefined>(undefined)

function getStoredMode(): ThemeMode {
  const stored = localStorage.getItem('mm-theme')
  if (stored === 'dark' || stored === 'light' || stored === 'system') return stored
  return 'system'
}

function resolveIsDark(mode: ThemeMode): boolean {
  if (mode === 'dark') return true
  if (mode === 'light') return false
  return window.matchMedia('(prefers-color-scheme: dark)').matches
}

/**
 * 🔴 #1899 — run `fn` with the app drawn in the LIGHT palette, then put the theme back. The
 * Canvas export captures its charts inside it (`canvas-export.ts::captureCanvasChartPngs`), so an
 * export made while dark carries light-palette images: on the white page every format sets them
 * on, dark mode's pale text read as nothing. The mounted `ThemeProvider` registers the runner;
 * with none mounted (a unit test, a script) `fn` just runs.
 * ⚠️ It never touches the saved choice (`mm-theme`) or `mode`: it is a hold, counted, so two
 * overlapping captures put the theme back only once both are done. The whole window is drawn
 * light while it holds — the cost decided with it, for the second or two a capture takes.
 */
let lightPaletteRunner: (<T>(fn: () => Promise<T>) => Promise<T>) | null = null

// eslint-disable-next-line react-refresh/only-export-components
export function inLightPalette<T>(fn: () => Promise<T>): Promise<T> {
  return lightPaletteRunner ? lightPaletteRunner(fn) : fn()
}

/** Two frames: React has committed the light render and the browser has painted it. */
const afterNextPaint = () => new Promise<void>(resolve =>
  requestAnimationFrame(() => requestAnimationFrame(() => resolve())))

export function ThemeProvider({ children }: { children: React.ReactNode }) {
  const [mode, setModeState] = useState<ThemeMode>(getStoredMode)
  const [chosenIsDark, setIsDark] = useState(() => resolveIsDark(getStoredMode()))
  // #1899 — the number of captures holding the light palette; while > 0 the app is drawn light.
  const [lightHolds, setLightHolds] = useState(0)
  const isDark = chosenIsDark && lightHolds === 0
  const modeRef = useRef(mode)
  useEffect(() => { modeRef.current = mode }, [mode])
  // The CHOSEN theme, never the drawn one: a capture arriving while another holds the light
  // palette must take its own hold, or the first one's end would put dark back under it.
  const chosenIsDarkRef = useRef(chosenIsDark)
  useEffect(() => { chosenIsDarkRef.current = chosenIsDark }, [chosenIsDark])

  useEffect(() => {
    const runner = async <T,>(fn: () => Promise<T>): Promise<T> => {
      if (!chosenIsDarkRef.current) return fn()
      // Rendered NOW (`flushSync`), class and palette in the same commit (the class is a layout
      // effect), so the frames waited for are frames of the light page — never left to when React
      // next renders (in jsdom an update outside `act` was never rendered at all).
      flushSync(() => setLightHolds(n => n + 1))
      await afterNextPaint()
      try {
        return await fn()
      } finally {
        flushSync(() => setLightHolds(n => n - 1))
      }
    }
    lightPaletteRunner = runner
    return () => { if (lightPaletteRunner === runner) lightPaletteRunner = null }
  }, [])

  // A layout effect since #1899: a capture's light hold reads the page right after its commit.
  useLayoutEffect(() => {
    const root = document.documentElement
    if (isDark) {
      root.classList.add('dark')
    } else {
      root.classList.remove('dark')
    }
  }, [isDark])

  // Listen for OS preference changes when in system mode
  useEffect(() => {
    if (mode !== 'system') return
    const mq = window.matchMedia('(prefers-color-scheme: dark)')
    const handler = (e: MediaQueryListEvent) => {
      if (modeRef.current === 'system') {
        setIsDark(e.matches)
      }
    }
    mq.addEventListener('change', handler)
    return () => mq.removeEventListener('change', handler)
  }, [mode])

  const setTheme = useCallback((newMode: ThemeMode) => {
    startTransition(() => {
      setModeState(newMode)
      localStorage.setItem('mm-theme', newMode)
      setIsDark(resolveIsDark(newMode))
    })
  }, [])

  const toggleTheme = useCallback(() => {
    const cur = modeRef.current
    // Cycle: system → light → dark → system, but skip if the next mode
    // resolves to the same visual state (e.g. system=light → light is redundant)
    const order: ThemeMode[] = ['system', 'light', 'dark']
    const curIndex = order.indexOf(cur)
    const curIsDark = resolveIsDark(cur)
    for (let i = 1; i <= order.length; i++) {
      const next = order[(curIndex + i) % order.length]
      if (resolveIsDark(next) !== curIsDark) {
        setTheme(next)
        return
      }
    }
    // Fallback (all modes resolve the same — shouldn't happen)
    setTheme(order[(curIndex + 1) % order.length])
  }, [setTheme])

  return (
    <ThemeContext.Provider value={{ isDark, mode, toggleTheme, setTheme }}>
      {children}
    </ThemeContext.Provider>
  )
}

// eslint-disable-next-line react-refresh/only-export-components
export function useTheme(): ThemeContextValue {
  const ctx = useContext(ThemeContext)
  if (!ctx) throw new Error('useTheme must be used within ThemeProvider')
  return ctx
}

/** Returns the correct chart color palette for the current theme. */
// eslint-disable-next-line react-refresh/only-export-components
export function useChartColors(): ChartColorPalette {
  const { isDark } = useTheme()
  return isDark ? CHART_COLORS_DARK : CHART_COLORS
}
