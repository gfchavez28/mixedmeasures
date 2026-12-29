/**
 * #1509 (c) — the Analysis page has a card for every destination of the top bar's Analysis menu.
 * Ratings and Import codings were in the menu alone, each since the day it was built, so this holds
 * the two lists together rather than naming the two that were missing.
 */
import { afterEach, expect, it, vi } from 'vitest'
import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter, useLocation } from 'react-router'

const api = vi.hoisted(() => ({ summary: vi.fn() }))
vi.mock('@/lib/api', async () => {
  const actual = await vi.importActual<typeof import('@/lib/api')>('@/lib/api')
  return { ...actual, projectsApi: { ...actual.projectsApi, summary: api.summary } }
})
vi.mock('@/layouts/ProjectLayout', () => ({ useProjectLayout: () => ({ projectId: 7 }) }))

import { AnalysisDropdown } from '@/components/TopRail'
import AnalysisHubPage from './AnalysisHubPage'

afterEach(() => { cleanup(); localStorage.clear(); api.summary.mockReset() })

const Where = () => <output data-testid="where">{useLocation().pathname}</output>
function renderHub() {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={['/projects/7/analysis']}><AnalysisHubPage /><Where /></MemoryRouter>
    </QueryClientProvider>,
  )
}

/** `[label, path]` for each item of the menu, by pressing it. */
function menuDestinations(): [string, string][] {
  const go = vi.fn()
  render(<AnalysisDropdown projectBase="/projects/7" go={go} />)
  const found = screen.getAllByRole('menuitem').map((item): [string, string] => {
    fireEvent.click(item)
    return [(item.textContent ?? '').trim().replace(/…$/, ''), go.mock.lastCall![0]]
  })
  cleanup()
  return found
}

it('🔴 one card for each item of the Analysis menu, in its order, opening the same page', () => {
  api.summary.mockReturnValue(new Promise(() => {}))
  const menu = menuDestinations()
  expect(menu.length).toBeGreaterThanOrEqual(6)
  renderHub()
  const cards = screen.getAllByRole('button').map((card): [string, string] => {
    fireEvent.click(card)
    return [card.querySelector('.font-semibold')!.textContent!, screen.getByTestId('where').textContent!]
  })
  expect(cards).toEqual(menu)
})

it('a card shows its counts once they are known, and which page was open last', async () => {
  localStorage.setItem('mm-last-analysis-7', 'ratings')
  api.summary.mockResolvedValue({
    coded_segments: 12, codes: 4, materials: 3, statistical_tests: 2, categories: 1, canvas_count: 1,
  })
  renderHub()
  await waitFor(() => expect(screen.getByRole('button', { name: /^Canvas/ })).toHaveTextContent('1 canvas'))
  expect(screen.getByRole('button', { name: /^Qualitative/ })).toHaveTextContent('12 participant coded segments · 4 codes')
  expect(screen.getByRole('button', { name: /^Ratings/ })).toHaveTextContent('Last viewed')
  expect(screen.getAllByText('Last viewed')).toHaveLength(1)
})
