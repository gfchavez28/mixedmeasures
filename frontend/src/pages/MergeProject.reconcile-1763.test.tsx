/**
 * #1763 IW-15 / IW-16 — the Reconcile step's bulk buttons.
 *
 * Driven by the controls round: *Add all as new* did nothing on arrival (every row
 * already is); *Link close matches* silently replaced an earlier *Collapse exact
 * matches*; and the button called a 95% match "exact" while the row said "Exact"
 * only from 99%, "Close name match" below it.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { useState } from 'react'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import type { CodeMappingDecision, MergeCodeCandidate, MergeCodePreview } from '@/lib/api'
import { applyBulkCode, defaultCodeDecisions } from '@/lib/merge-code-mapping'
import { ReconcileStep } from './MergeProject'

afterEach(cleanup)

const cand = (code_id: number, name: string, similarity: number): MergeCodeCandidate => ({
  code_id, name, description: null, usage: 3, similarity, confident: similarity >= 0.7, magnitude_scale: null,
})
const code = (uuid: string, name: string, candidates: MergeCodeCandidate[]): MergeCodePreview => ({
  uuid, name, description: null, color: '#7c3aed', category_name: null, file_app_count: 4,
  candidates, magnitude_scale: null,
})

const PREVIEWS = [
  code('a', 'Theme A', [cand(1, 'Theme A', 1.0)]),
  code('b', 'Theme Bee', [cand(2, 'Theme B', 0.96)]),
  code('c', 'Empathic', [cand(3, 'Empathy', 0.8)]),
  code('z', 'Zebra crossing', [cand(4, 'Role', 0.2)]),
]
const LOCAL = [
  { id: 1, name: 'Theme A', color: null }, { id: 2, name: 'Theme B', color: null },
  { id: 3, name: 'Empathy', color: null }, { id: 4, name: 'Role', color: null },
]
const NAMES = Object.fromEntries(LOCAL.map(c => [c.id, c.name]))

function Harness() {
  const [decisions, setDecisions] = useState<Record<string, CodeMappingDecision>>(
    () => defaultCodeDecisions(PREVIEWS),
  )
  return (
    <ReconcileStep
      previews={PREVIEWS}
      localCodes={LOCAL}
      decisions={decisions}
      onSetDecision={(uuid, d) => setDecisions(prev => ({ ...prev, [uuid]: d }))}
      onBulk={action => setDecisions(prev => applyBulkCode(action, PREVIEWS, prev, NAMES))}
      onBack={() => {}}
      onContinue={() => {}}
    />
  )
}

const tally = () => screen.getByText(/\d+ new · \d+ collapsed · \d+ linked/)

describe('#1763 IW-15 — a bulk button with nothing to change says so', () => {
  it('on arrival "Add all as new" is unavailable, says why, stays focusable and does nothing', () => {
    render(<Harness />)
    const addAll = screen.getByRole('button', { name: 'Add all as new — every code is already set to Add as new' })
    expect(addAll).toHaveAttribute('aria-disabled', 'true')
    expect(addAll).not.toBeDisabled()
    fireEvent.click(addAll)
    expect(tally()).toHaveTextContent('4 new · 0 collapsed · 0 linked')
  })

  it('after a collapse it acts again, and resets every code', () => {
    render(<Harness />)
    fireEvent.click(screen.getByRole('button', { name: 'Collapse near-exact matches' }))
    const addAll = screen.getByRole('button', { name: 'Add all as new' })
    expect(addAll).not.toHaveAttribute('aria-disabled')
    fireEvent.click(addAll)
    expect(tally()).toHaveTextContent('4 new · 0 collapsed · 0 linked')
  })
})

describe('#1763 IW-16 — collapse and link fill in, never replace', () => {
  it('collapse takes the exact AND near-exact rows; link then takes only the close one', () => {
    render(<Harness />)
    const collapse = screen.getByRole('button', { name: 'Collapse near-exact matches' })
    collapse.focus()
    fireEvent.click(collapse)
    expect(tally()).toHaveTextContent('2 new · 2 collapsed · 0 linked')
    // Its own press emptied its targets: it says so, and stays a real (focusable)
    // button — Chrome blurs a focused button that becomes natively disabled (#1407).
    // jsdom keeps focus on a disabled button, so the pin is `not.toBeDisabled()`;
    // focus staying put was DRIVEN (2026-11-24b), not asserted here.
    expect(collapse).toHaveAccessibleName(
      'Collapse near-exact matches — no code still set to Add as new has a near-exact name match',
    )
    expect(collapse).not.toBeDisabled()
    // A sighted user reads the reason on hover — on the hidden text, not the button.
    expect(collapse.querySelector('[aria-hidden="true"]')).toHaveAttribute(
      'title', 'No code still set to Add as new has a near-exact name match.',
    )
    expect(collapse).not.toHaveAttribute('title')

    fireEvent.click(screen.getByRole('button', { name: 'Link close matches' }))
    // The two collapses stay; only Empathic links. Before, it read 1 new · 0 · 3.
    expect(tally()).toHaveTextContent('1 new · 2 collapsed · 1 linked')
    expect(screen.getByRole('button', { name: /^Link close matches — / })).toHaveAttribute('aria-disabled', 'true')
  })

  it('the row note uses the buttons’ words: a 96% match is near-exact, not "close"', () => {
    render(<Harness />)
    expect(screen.getByText('Exact name match')).toBeInTheDocument()
    expect(screen.getByText('Near-exact name match')).toBeInTheDocument()
    expect(screen.getByText('Close name match')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Collapse exact matches/ })).not.toBeInTheDocument()
  })
})
