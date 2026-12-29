/**
 * BulkAssignPickerDialog — locks in the placement-radio removal from
 * commit 4 of the drag-first redesign. The dialog now always uses
 * `row_per_column` (the only mode left under Path A's unified row model)
 * and exposes onConfirm(bracketId) — no second placement argument.
 */

import { describe, it, expect, vi, afterEach } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import { BulkAssignPickerDialog } from './BulkAssignPickerDialog'
import type { BracketData } from './crosswalk-types'

afterEach(() => cleanup())

function bracket(overrides: Partial<BracketData> = {}): BracketData {
  return {
    domain_id: 50,
    name: 'Leadership',
    description: null,
    color: null,
    sequence_order: 0,
    is_cross_dataset: false,
    dataset_count: 1,
    scale_score_metric_id: null,
    scale_score_metric_state: 'missing',
    rows: [],
    ...overrides,
  }
}

describe('BulkAssignPickerDialog', () => {
  it('renders the bracket list and Add button', () => {
    render(
      <BulkAssignPickerDialog
        open
        onOpenChange={vi.fn()}
        brackets={[bracket()]}
        columnIds={[1, 2]}
        onConfirm={vi.fn()}
        onCreateGroup={vi.fn()}
      />,
    )
    expect(screen.getByRole('radio', { name: /Leadership/ })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Add 2/ })).toBeInTheDocument()
  })

  it('placement radios are gone (row_per_column / as_additional)', () => {
    render(
      <BulkAssignPickerDialog
        open
        onOpenChange={vi.fn()}
        brackets={[bracket()]}
        columnIds={[1]}
        onConfirm={vi.fn()}
        onCreateGroup={vi.fn()}
      />,
    )
    // Only one radio group should exist — the bracket list. The placement
    // group ('row_per_column' / 'as_additional') was removed in commit 4.
    expect(screen.queryByRole('radio', { name: /Create equivalence row for each/i })).toBeNull()
    expect(screen.queryByRole('radio', { name: /Add as additional members/i })).toBeNull()
  })

  it('onConfirm receives only the bracketId (no placement)', () => {
    const onConfirm = vi.fn()
    render(
      <BulkAssignPickerDialog
        open
        onOpenChange={vi.fn()}
        brackets={[bracket({ domain_id: 50, name: 'Leadership' })]}
        columnIds={[1, 2, 3]}
        onConfirm={onConfirm}
        onCreateGroup={vi.fn()}
      />,
    )
    // #823(i): the group must be CHOSEN. This clicked straight through to Add
    // and passed on the auto-preselect — i.e. it was pinning the defect.
    fireEvent.click(screen.getByRole('radio', { name: /Leadership/ }))
    fireEvent.click(screen.getByRole('button', { name: /Add 3/ }))
    expect(onConfirm).toHaveBeenCalledTimes(1)
    expect(onConfirm).toHaveBeenCalledWith(50)
  })

  it('🔴 #823(i) — no group is preselected, so nothing can be extended silently', () => {
    // It seeded the FIRST bracket, so adding a second scale's items quietly
    // extended the first: a dialog that already had an answer, and the answer
    // was whichever group sorted first.
    const onConfirm = vi.fn()
    render(
      <BulkAssignPickerDialog
        open
        onOpenChange={vi.fn()}
        brackets={[
          bracket({ domain_id: 50, name: 'Leadership' }),
          bracket({ domain_id: 51, name: 'Trust' }),
        ]}
        columnIds={[1, 2, 3]}
        onConfirm={onConfirm}
        onCreateGroup={vi.fn()}
      />,
    )

    for (const name of [/Leadership/, /Trust/]) {
      expect(screen.getByRole('radio', { name })).not.toBeChecked()
    }
    expect(screen.getByRole('button', { name: /Add 3/ })).toBeDisabled()
  })

  it('a chosen group still confirms — the guard is a default, not a lockout', () => {
    // The discrimination assertion: a dialog whose Add never enables would pass
    // the test above and be useless.
    const onConfirm = vi.fn()
    render(
      <BulkAssignPickerDialog
        open
        onOpenChange={vi.fn()}
        brackets={[
          bracket({ domain_id: 50, name: 'Leadership' }),
          bracket({ domain_id: 51, name: 'Trust' }),
        ]}
        columnIds={[1, 2, 3]}
        onConfirm={onConfirm}
        onCreateGroup={vi.fn()}
      />,
    )
    fireEvent.click(screen.getByRole('radio', { name: /Trust/ }))
    fireEvent.click(screen.getByRole('button', { name: /Add 3/ }))
    expect(onConfirm).toHaveBeenCalledWith(51)
  })

  it('preselectedBracketId selects that bracket on open', () => {
    render(
      <BulkAssignPickerDialog
        open
        onOpenChange={vi.fn()}
        brackets={[
          bracket({ domain_id: 50, name: 'Leadership', sequence_order: 0 }),
          bracket({ domain_id: 60, name: 'Communication', sequence_order: 1 }),
        ]}
        columnIds={[1]}
        onConfirm={vi.fn()}
        onCreateGroup={vi.fn()}
        preselectedBracketId={60}
      />,
    )
    const comm = screen.getByRole('radio', { name: /Communication/ })
    expect(comm).toBeChecked()
  })

  it('🔴 #2147 — with no group to pick, it offers to make one instead of a dead Add', () => {
    const onCreateGroup = vi.fn()
    render(
      <BulkAssignPickerDialog
        open
        onOpenChange={vi.fn()}
        brackets={[]}
        columnIds={[1, 2]}
        onConfirm={vi.fn()}
        onCreateGroup={onCreateGroup}
      />,
    )
    expect(screen.queryByRole('button', { name: /^Add/ })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'New variable group…' }))
    expect(onCreateGroup).toHaveBeenCalledTimes(1)
  })

  it('cross-dataset chip still renders for cross-dataset brackets', () => {
    render(
      <BulkAssignPickerDialog
        open
        onOpenChange={vi.fn()}
        brackets={[
          bracket({ is_cross_dataset: true, dataset_count: 2 }),
        ]}
        columnIds={[1]}
        onConfirm={vi.fn()}
        onCreateGroup={vi.fn()}
      />,
    )
    expect(screen.getByText('cross-dataset')).toBeInTheDocument()
  })
})
