/**
 * #1918's palette half (option (i), decided 2026-12-11b) — a grouped heatmap row draws its group's
 * NAME in the name colour and its DOT in the dot colour, so under a chosen palette the name can be
 * in the text colour while the dot keeps the palette's colour. (The stacked bar draws the same pair
 * on its axis, which jsdom does not draw — `AnalysisChartRenderer.group-names-dark-1918.test.tsx`
 * pins the colours it is handed.)
 */
import { describe, it, expect, afterEach, vi } from 'vitest'
import { render, cleanup, screen } from '@testing-library/react'

vi.mock('@/lib/theme-context', async () => {
  const { CHART_COLORS } = await import('@/lib/chart-data')
  return { useChartColors: () => CHART_COLORS, useTheme: () => ({ isDark: false }) }
})

import HeatmapTable from './HeatmapTable'
import type { HeatmapData } from '@/lib/chart-data'

afterEach(cleanup)

const rgb = (hex: string) => `rgb(${[1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16)).join(', ')})`

function data(dot: string | undefined): HeatmapData {
  return {
    columnLabels: ['1', '2'],
    rows: [{
      label: 'Q1 (Brookside)', fullLabel: 'Q1 (Brookside)', metricLabel: 'Q1', metricId: 1,
      groupLabel: 'Brookside', groupColor: '#374151', groupDotColor: dot, totalN: 10, isGroupEnd: true,
      cells: [{ count: 5, percentage: 50 }, { count: 5, percentage: 50 }],
    }],
  } as HeatmapData
}

/** The group line under the row's name: its own colour, and its dot's. */
function groupLine() {
  const name = screen.getByText('Brookside')
  const line = name.parentElement as HTMLElement
  const dot = line.firstElementChild as HTMLElement
  return { lineColor: line.style.color, dotColor: dot.style.backgroundColor }
}

describe('#1918 — a heatmap group row’s name and dot', () => {
  it('the dot takes the dot colour, the name the name colour', () => {
    render(<HeatmapTable data={data('#facc15')} />)
    expect(groupLine()).toEqual({ lineColor: rgb('#374151'), dotColor: rgb('#facc15') })
  })

  it('with no dot colour the dot takes the name’s (Default, as before)', () => {
    render(<HeatmapTable data={data(undefined)} />)
    expect(groupLine()).toEqual({ lineColor: rgb('#374151'), dotColor: rgb('#374151') })
  })
})
