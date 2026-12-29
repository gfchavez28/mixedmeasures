/**
 * #1357 LIVE-07 — the Qualitative page's grouping picker: participant attributes as before, then
 * each dataset's ordinal, nominal and binary columns, a search once the list is long, and a door
 * (not a cut) for a continuous variable.
 */
import { describe, it, expect, afterEach, vi } from 'vitest'
import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import type { DemographicFilter } from '@/lib/api'
import type { QualGrouping } from '@/lib/qual-grouping'
import { WITHHELD_OPTION_NOTE } from '@/lib/analysis-scope'
import { groupingColumn, groupingVariables } from '@/test-support/grouping-variables'
import GroupingVariableSelect from './GroupingVariableSelect'
import { GROUPING_SEARCH_AT, filterGroupingOptions } from '@/lib/grouped-options'
import { BAND_DOOR_LIMIT, groupingOptions } from './grouping-options'

afterEach(cleanup)

const ROLE = { subtype: 'role', label: 'Role', values: [{ value: 'Teacher' }, { value: 'Principal' }] } as unknown as DemographicFilter
const WAVE1 = { id: 1, name: 'Wave 1' }
const WAVE2 = { id: 2, name: 'Wave 2' }
const VARS = groupingVariables([
  { ...WAVE1, columns: [groupingColumn(11, 'Track', WAVE1), groupingColumn(12, 'Region', WAVE1, 'ordinal')] },
  { ...WAVE2, columns: [groupingColumn(21, 'Track', WAVE2), groupingColumn(22, 'Score band', WAVE2, 'nominal', { withheld_while_blind: true })] },
], 'ready', [{ ...WAVE1, columns: [groupingColumn(13, 'Hours', WAVE1, 'numeric')] }])

function renderPicker(value: QualGrouping | null, variables = VARS, attributes: DemographicFilter[] = [ROLE]) {
  const onChange = vi.fn()
  render(
    <MemoryRouter>
      <GroupingVariableSelect projectId={5} name="Compare By" attributes={attributes} variables={variables} value={value} onChange={onChange} />
    </MemoryRouter>,
  )
  return { onChange, select: screen.getByRole('combobox', { name: 'Compare By' }) as HTMLSelectElement }
}

describe('what it offers', () => {
  it('the participant attributes, then each dataset’s columns under its name', () => {
    const { select } = renderPicker(null)
    const groups = [...select.querySelectorAll('optgroup')].map(g => g.label)
    expect(groups).toEqual(['Participants', 'Wave 1', 'Wave 2'])
    expect(within(select.querySelector('optgroup[label="Participants"]') as HTMLElement).getByRole('option', { name: 'Role (2)' })).toBeInTheDocument()
    expect(screen.getByRole('option', { name: 'Region' })).toBeInTheDocument()
  })

  it('a label two datasets share names its dataset (the closed select shows the option alone, #1777)', () => {
    renderPicker(null)
    expect(screen.getByRole('option', { name: 'Track — Wave 1' })).toBeInTheDocument()
    expect(screen.getByRole('option', { name: 'Track — Wave 2' })).toBeInTheDocument()
    expect(screen.queryByRole('option', { name: 'Region — Wave 1' })).not.toBeInTheDocument()
  })

  it('a rating score hidden while blind is shown disabled with the reason (#1615 D279)', () => {
    renderPicker(null)
    const option = screen.getByRole('option', { name: `Score band — ${WITHHELD_OPTION_NOTE}` }) as HTMLOptionElement
    expect(option.disabled).toBe(true)
  })

  it('a continuous column is not a grouping option — no cut is made here', () => {
    renderPicker(null)
    expect(screen.queryByRole('option', { name: /Hours/ })).not.toBeInTheDocument()
  })
})

describe('choosing', () => {
  it('a column names it by id; an attribute by its subtype; None clears it', () => {
    const { onChange, select } = renderPicker(null)
    fireEvent.change(select, { target: { value: 'c:21' } })
    expect(onChange).toHaveBeenLastCalledWith({ kind: 'column', columnId: 21 })
    fireEvent.change(select, { target: { value: 'a:role' } })
    expect(onChange).toHaveBeenLastCalledWith({ kind: 'attribute', subtype: 'role' })
    fireEvent.change(select, { target: { value: '' } })
    expect(onChange).toHaveBeenLastCalledWith(null)
  })

  it('shows the chosen column as chosen', () => {
    const { select } = renderPicker({ kind: 'column', columnId: 12 })
    expect(select.value).toBe('c:12')
    expect((select.selectedOptions[0]).textContent).toBe('Region')
  })
})

describe('a held choice the lists do not offer is NAMED — never shown as "None"', () => {
  it.each([
    ['a column no longer in the project', { kind: 'column', columnId: 99 } as QualGrouping, VARS, 'A variable no longer in this project'],
    ['a column while the list loads', { kind: 'column', columnId: 99 } as QualGrouping, groupingVariables([], 'loading'), 'Loading variables…'],
    ['an attribute not offered now', { kind: 'attribute', subtype: 'gender' } as QualGrouping, VARS, 'gender'],
  ])('%s', (_what, value, variables, label) => {
    const { select } = renderPicker(value, variables)
    expect(select.value).not.toBe('')
    expect(select.selectedOptions[0].textContent).toBe(label)
    expect((select.selectedOptions[0] as HTMLOptionElement).disabled).toBe(true)
  })

  it('a column it knows but cannot offer (retyped continuous) says so', () => {
    const { select } = renderPicker({ kind: 'column', columnId: 13 })
    expect(select.selectedOptions[0].textContent).toBe('Hours — Wave 1 (cannot form groups)')
  })

  it('a categorical column of a dataset no participant is linked to says THAT (it is not offered)', () => {
    const STUDENTS = { id: 9, name: 'Students' }
    const withUnlinked = {
      ...VARS,
      columnsById: new Map([...VARS.columnsById, [91, groupingColumn(91, 'School', STUDENTS)]]),
    }
    const { select } = renderPicker({ kind: 'column', columnId: 91 }, withUnlinked)
    expect(select.selectedOptions[0].textContent).toBe('School — Students (no records linked to participants)')
  })
})

describe('search', () => {
  const many = (n: number) => groupingVariables([{ ...WAVE1, columns: Array.from({ length: n }, (_, i) => groupingColumn(100 + i, `Item ${i}`, WAVE1)) }])

  it(`appears once more than ${GROUPING_SEARCH_AT} variables are offered`, () => {
    renderPicker(null, many(GROUPING_SEARCH_AT - 1))
    expect(screen.queryByRole('searchbox', { name: 'Find a variable' })).not.toBeInTheDocument()
    cleanup()
    renderPicker(null, many(GROUPING_SEARCH_AT + 1))
    expect(screen.getByRole('searchbox', { name: 'Find a variable' })).toBeInTheDocument()
  })

  it('narrows the options, keeps the chosen one whatever it is called, and says when nothing matches', () => {
    renderPicker({ kind: 'column', columnId: 100 }, many(20), [])
    const box = screen.getByRole('searchbox', { name: 'Find a variable' })
    fireEvent.change(box, { target: { value: 'Item 12' } })
    expect(screen.getByRole('option', { name: 'Item 12' })).toBeInTheDocument()
    expect(screen.getByRole('option', { name: 'Item 0' })).toBeInTheDocument()   // the chosen one stays
    expect(screen.queryByRole('option', { name: 'Item 5' })).not.toBeInTheDocument()
    fireEvent.change(box, { target: { value: 'zzz' } })
    expect(screen.getByText('No grouping variable matches “zzz”.')).toBeInTheDocument()
    expect(box).toHaveAccessibleDescription('No grouping variable matches “zzz”.')
  })

  it('matches a dataset’s name too', () => {
    const groups = groupingOptions([], VARS, null).groups
    expect(filterGroupingOptions(groups, 'wave 2', '').flatMap(g => g.options.map(o => o.token))).toEqual(['c:21', 'c:22'])
  })
})

describe('the band door', () => {
  it('lists each continuous variable as a link to its Variables view, opened on demand', () => {
    renderPicker(null)
    expect(screen.queryByRole('link', { name: /Hours/ })).not.toBeInTheDocument()
    const door = screen.getByRole('button', { name: 'Band a continuous variable…' })
    expect(door).toHaveAttribute('aria-expanded', 'false')
    fireEvent.click(door)
    expect(door).toHaveAttribute('aria-expanded', 'true')
    const link = screen.getByRole('link', { name: 'Hours (Wave 1)' })
    expect(link).toHaveAttribute('href', '/projects/5/datasets/1/variables?column=13')
  })

  it('each entry reads as a link by more than colour — always underlined, with an arrow (WCAG 1.4.1)', () => {
    // The first build underlined on hover only, in the muted link colour: the developer read the
    // list as plain text and did not see it could be clicked.
    renderPicker(null)
    fireEvent.click(screen.getByRole('button', { name: 'Band a continuous variable…' }))
    const link = screen.getByRole('link', { name: 'Hours (Wave 1)' })
    expect(link).toHaveClass('underline')
    expect(link.className).not.toMatch(/(^|\s)hover:underline(\s|$)/)
    expect(link.querySelector('svg[aria-hidden="true"]')).not.toBeNull()
    expect(screen.getByText(/^Open a variable to band it into groups/)).toBeInTheDocument()
  })

  it('is absent when there is no continuous variable', () => {
    renderPicker(null, groupingVariables(VARS.datasets))
    expect(screen.queryByRole('button', { name: 'Band a continuous variable…' })).not.toBeInTheDocument()
  })

  it(`shows at most ${BAND_DOOR_LIMIT} and counts the rest`, () => {
    const lots = groupingVariables([], 'ready', [{ ...WAVE1, columns: Array.from({ length: BAND_DOOR_LIMIT + 5 }, (_, i) => groupingColumn(200 + i, `N${i}`, WAVE1, 'numeric')) }])
    renderPicker(null, lots, [])
    fireEvent.click(screen.getByRole('button', { name: 'Band a continuous variable…' }))
    expect(screen.getAllByRole('link')).toHaveLength(BAND_DOOR_LIMIT)
    expect(screen.getByText(`${BAND_DOOR_LIMIT} of ${BAND_DOOR_LIMIT + 5} shown; type above to narrow.`)).toBeInTheDocument()
  })
})
