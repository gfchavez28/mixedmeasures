/**
 * #1607 session E — the two sentences the note gained: the groups left out by choice (about THIS
 * result, so in every picture with the basis) and the visit's groupings (said once, with the rest).
 */
import { describe, it, expect } from 'vitest'
import { render, screen } from '@testing-library/react'
import ComparisonMethodNote from './ComparisonMethodNote'

const comparison = {
  correction: 'holm', family_size: 2, left_out: null,
  rows: [{ test: { p: 0.01, p_adjusted: 0.02 } }, { test: { p: 0.2, p_adjusted: 0.2 } }],
} as never
const TRIED = 'In this visit you have compared 2 variables by 2 groupings: Role; School (shown here).'

describe('ComparisonMethodNote — session E', () => {
  it.each([
    ['all', true, true],
    ['basis', true, false],
    ['rest', false, true],
  ] as const)('part %s: left out by choice %s, the visit %s', (part, excluded, tried) => {
    render(<ComparisonMethodNote comparison={comparison} part={part === 'all' ? undefined : part} excluded={['Frankin']} tried={TRIED} />)
    expect(screen.queryByTestId('groups-left-out')?.textContent ?? null).toBe(excluded ? 'Group left out by choice: Frankin.' : null)
    expect(screen.queryByTestId('groupings-tried')?.textContent ?? null).toBe(tried ? TRIED : null)
  })

  it('says the visit even where this picture has no test to explain', () => {
    render(<ComparisonMethodNote comparison={comparison} tested={false} tried={TRIED} />)
    expect(screen.getByTestId('groupings-tried').textContent).toBe(TRIED)
    expect(screen.queryByTestId('comparison-method-note')).toBeNull()
  })

  it('says nothing new when nothing was excluded and nothing tried', () => {
    render(<ComparisonMethodNote comparison={comparison} excluded={[]} tried={null} />)
    expect(screen.queryByTestId('groups-left-out')).toBeNull()
    expect(screen.queryByTestId('groupings-tried')).toBeNull()
  })
})
