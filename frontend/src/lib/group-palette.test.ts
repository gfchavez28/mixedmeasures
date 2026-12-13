/**
 * The group palette passes the checks it was chosen by (D3, decided 2026-12-08) — so a later
 * edit to `GROUP_COMPARISON_COLORS` or its name shades must still pass them.
 *
 * The checks are the `dataviz` skill's palette validator (`validate_palette.js`), ported:
 *  - **adjacent pairs, colour-blind**: OKLab ΔE×100 between neighbouring colours under simulated
 *    protanopia and deuteranopia (Machado, Oliveira & Fernandes 2009, severity 1.0, in linear RGB —
 *    the thresholds are calibrated to that model) ≥ 8;
 *  - **adjacent pairs, full colour vision** ≥ 15;
 *  - **each fill ≥ 3:1 on the light chart surface** (`--mm-surface`, read from `index.css`), so
 *    every bar shows up on white;
 *  - **each name shade ≥ 4.5:1 on its theme's chart surface** (AA text) — the dark shades exist
 *    because the light ones measured 2.00:1 on the dark surface.
 *
 * Adjacent, not all pairs: neighbours are what a bar cluster and a line chart's legend put side
 * by side. No eight colours pass all pairs under colour-blindness; past the fourth group a reader
 * also has the legend order, the value labels and the table. A falsifier proves each check can fail.
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { contrast, readToken, type Rgb } from './contrast'
import { GROUP_COMPARISON_COLORS, GROUP_TEXT_COLORS, GROUP_TEXT_COLORS_DARK } from './chart-data'

const CSS = readFileSync(join(__dirname, '..', 'index.css'), 'utf-8')
const LIGHT_SURFACE = readToken(CSS, 'light', 'mm-surface')
const DARK_SURFACE = readToken(CSS, 'dark', 'mm-surface')

const MACHADO: Record<'protan' | 'deutan', number[][]> = {
  protan: [[0.152286, 1.052583, -0.204868], [0.114503, 0.786281, 0.099216], [-0.003882, -0.048116, 1.051998]],
  deutan: [[0.367322, 0.860646, -0.227968], [0.280085, 0.672501, 0.047413], [-0.011820, 0.042940, 0.968881]],
}
/** sRGB in 0..1 — the scale `contrast()` takes (0..255 made every ratio pass; the falsifier caught it). */
const hexToRgb = (h: string): Rgb => [0, 2, 4].map(i => parseInt(h.slice(1 + i, 3 + i), 16) / 255) as Rgb
const s2lin = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)
const lin = (h: string) => hexToRgb(h).map(s2lin)
function oklab([r, g, b]: number[]): number[] {
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b)
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b)
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b)
  return [
    0.2104542553 * l + 0.7936177850 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.4285922050 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.8086757660 * s,
  ]
}
function simulate(h: string, kind: 'protan' | 'deutan'): number[] {
  const [r, g, b] = lin(h)
  return MACHADO[kind].map(row => Math.max(0, Math.min(1, row[0] * r + row[1] * g + row[2] * b)))
}
/** OKLab ΔE×100; with `kind`, under that simulation. */
function deltaE(a: string, b: string, kind?: 'protan' | 'deutan'): number {
  const p = oklab(kind ? simulate(a, kind) : lin(a))
  const q = oklab(kind ? simulate(b, kind) : lin(b))
  return 100 * Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2])
}
const worstAdjacentCvd = (p: readonly string[]) =>
  Math.min(...p.slice(1).flatMap((c, i) => [deltaE(p[i], c, 'protan'), deltaE(p[i], c, 'deutan')]))
const worstAdjacentNormal = (p: readonly string[]) => Math.min(...p.slice(1).map((c, i) => deltaE(p[i], c)))

describe('the group palette (D3)', () => {
  it('reproduces the validator’s numbers for the chosen palette (8.8 colour-blind, 30.8 full colour)', () => {
    // The values the dataviz validator printed on 2026-12-08 — the port must agree with it.
    expect(worstAdjacentCvd(GROUP_COMPARISON_COLORS)).toBeCloseTo(8.8, 1)
    expect(worstAdjacentNormal(GROUP_COMPARISON_COLORS)).toBeCloseTo(30.8, 1)
  })

  it('keeps neighbours apart under simulated protanopia and deuteranopia (ΔE ≥ 8)', () => {
    expect(worstAdjacentCvd(GROUP_COMPARISON_COLORS)).toBeGreaterThanOrEqual(8)
  })

  it('keeps neighbours apart for full colour vision (ΔE ≥ 15)', () => {
    expect(worstAdjacentNormal(GROUP_COMPARISON_COLORS)).toBeGreaterThanOrEqual(15)
  })

  it('draws every bar at 3:1 or more on the light chart surface', () => {
    for (const c of GROUP_COMPARISON_COLORS) expect(contrast(hexToRgb(c), LIGHT_SURFACE)).toBeGreaterThanOrEqual(3)
  })

  it('draws every group name at 4.5:1 or more on its own theme’s chart surface', () => {
    for (const c of GROUP_TEXT_COLORS) expect(contrast(hexToRgb(c), LIGHT_SURFACE)).toBeGreaterThanOrEqual(4.5)
    for (const c of GROUP_TEXT_COLORS_DARK) expect(contrast(hexToRgb(c), DARK_SURFACE)).toBeGreaterThanOrEqual(4.5)
  })

  it('falsifiers: each check fails a palette that breaks it', () => {
    // Green beside red is the classic deuteranopia collapse.
    expect(worstAdjacentCvd(['#16a34a', '#dc2626'])).toBeLessThan(8)
    // Two blues a step apart: hard to tell apart even with full colour vision.
    expect(worstAdjacentNormal(['#2563eb', '#1d4ed8'])).toBeLessThan(15)
    // Today's light name shades on the dark surface — why the dark shades exist.
    expect(contrast(hexToRgb('#9f1239'), DARK_SURFACE)).toBeLessThan(4.5)
    // A pale yellow bar on the light surface.
    expect(contrast(hexToRgb('#f0e442'), LIGHT_SURFACE)).toBeLessThan(3)
  })
})
