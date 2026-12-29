/**
 * #1859 / #2018 (c) — the correlation matrix's stars allow for every pair tested. The p a
 * star reads is the server's `p_adjusted`; the pair's own p is in the cell's description.
 * Until 2026-12-16 the stars read each pair's own p unless a box was ticked, and with it
 * ticked the page printed an "adjusted α" beside p-values already multiplied.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'

vi.mock('@/lib/theme-context', async (orig) => ({
  ...(await orig<typeof import('@/lib/theme-context')>()),
  useTheme: () => ({ isDark: false, theme: 'light', setTheme: () => {} }),
}))

import CorrelationMatrixTable from './CorrelationMatrixTable'
import ScatterMatrix from './ScatterMatrix'
import type { CorrelationCell } from '@/lib/api'

afterEach(cleanup)

const cell = (over: Partial<CorrelationCell>): CorrelationCell =>
  ({ r: 0.4, p: 0.02, p_adjusted: 0.06, n: 30, undefined_reason: null, ...over })
const own = cell({ r: 1, p: 0, p_adjusted: null })
/** Trust × Efficacy loses its star to the correction; Burnout × Trust keeps two of three;
 *  Burnout × Efficacy was never tested. */
const TE = cell({})
const BT = cell({ r: -0.6, p: 0.0009, p_adjusted: 0.0018 })
const BE = cell({ r: null, p: null, p_adjusted: null, n: 2, undefined_reason: 'insufficient_n' })
const MATRIX = [[own, TE, BT], [TE, own, BE], [BT, BE, own]]
const LABELS = ['Trust', 'Efficacy', 'Burnout']
const HOLM = { correction: 'holm', family_size: 2 }
const LEVELS = { show_05: true, show_01: true, show_001: true }

const table = (over: Partial<React.ComponentProps<typeof CorrelationMatrixTable>> = {}) =>
  render(<CorrelationMatrixTable labels={LABELS} fullLabels={LABELS} matrix={MATRIX}
    sigLevels={LEVELS} basis={HOLM} cellFormat="r_stars" {...over} />)
const at = (name: RegExp) => screen.getByRole('cell', { name })

describe('the table', () => {
  it('stars the adjusted p', () => {
    table()
    expect(at(/^Efficacy and Trust/)).toHaveTextContent(/^\.40$/)          // p .020: starred until #1859
    expect(at(/^Burnout and Trust/)).toHaveTextContent(/^-\.60\*\*$/)      // own p earns three
  })

  it('gives both p-values in the cell’s title and name', () => {
    table()
    const both = 'r = 0.40, p = .020, adjusted p = .060, n = 30'
    expect(at(/^Efficacy and Trust/)).toHaveAttribute('title', both)
    expect(at(/^Efficacy and Trust/)).toHaveAccessibleName(`Efficacy and Trust: ${both}`)
  })

  it('prints the adjusted p in the r (p) format, and its note says so', () => {
    table({ cellFormat: 'r_p' })
    expect(at(/^Efficacy and Trust/)).toHaveTextContent('.40 (.060)')
    expect(screen.getByText(/the p in brackets is the adjusted one/)).toBeInTheDocument()
    expect(screen.queryByText(/^\* /)).toBeNull()                          // no key to stars nobody sees
  })

  it('names the method, the count and what was left out', () => {
    table()
    expect(screen.getByText(/^p is adjusted across the 2 pairs tested \(Holm\); the stars read the adjusted p\. 1 more could not be tested/)).toBeInTheDocument()
    expect(screen.getByText('* adjusted p < .05')).toBeInTheDocument()
    expect(screen.queryByText(/α|alpha/i)).toBeNull()
  })

  it('with no correction: one p, the plain key, and a line that says so', () => {
    const raw = (c: CorrelationCell) => ({ ...c, p_adjusted: c.p })
    table({ matrix: MATRIX.map(r => r.map(raw)), basis: { correction: 'none', family_size: 2 } })
    expect(at(/^Efficacy and Trust/)).toHaveTextContent(/^\.40\*$/)
    expect(at(/^Efficacy and Trust/)).toHaveAttribute('title', 'r = 0.40, p = .020, n = 30')
    expect(screen.getByText('* p < .05')).toBeInTheDocument()
    expect(screen.getByText(/^p is not corrected for the 2 pairs tested/)).toBeInTheDocument()
  })

  it('draws no star, and no p of its own, when the server sent no adjusted value', () => {
    const old = MATRIX.map(r => r.map(c => ({ ...c, p_adjusted: undefined as unknown as null })))
    table({ matrix: old })
    expect(at(/^Burnout and Trust/)).toHaveTextContent(/^-\.60$/)
    cleanup()
    table({ matrix: old, cellFormat: 'r_p' })
    expect(at(/^Burnout and Trust/)).toHaveTextContent('-.60 (—)')
  })
})

describe('the scatter view’s upper cells', () => {
  const scatter = (correlationBasis?: typeof HOLM) =>
    render(<ScatterMatrix labels={LABELS} fullLabels={LABELS} pairs={[]} correlationMatrix={MATRIX}
      correlationBasis={correlationBasis} showRegLine={false} showJitter={false} />)

  it('say the same in the title and the spoken name', () => {
    scatter(HOLM)
    const both = 'r = 0.40, p = .020, adjusted p = .060, n = 30'
    expect(screen.getByTitle(both)).toBeInTheDocument()
    expect(screen.getByRole('gridcell', { name: `Trust and Efficacy: ${both}` })).toBeInTheDocument()
    expect(screen.getByRole('gridcell', { name: /^Efficacy and Burnout: Too few values/ })).toBeInTheDocument()
  })

  it('give no p without knowing how it was corrected', () => {
    scatter()
    expect(screen.getByTitle('r = 0.40, n = 30')).toBeInTheDocument()
  })
})
