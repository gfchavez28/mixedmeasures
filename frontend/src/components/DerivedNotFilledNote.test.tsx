/**
 * #1732 (audit CB-2) — the append Results step names the variables made from a
 * recode that it left empty, and links each one's SOURCE, where the rule lives.
 */
import { describe, it, expect, afterEach } from 'vitest'
import { render, screen, cleanup } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import { MemoryRouter } from 'react-router'
import type { DerivedNotFilled } from '@/lib/api'
import { DerivedNotFilledNote } from './DerivedNotFilledNote'

afterEach(cleanup)

const CLEAN: DerivedNotFilled = {
  column: { id: 9, column_name: null, column_text: 'Gender (clean)', column_code: 'D001' },
  // A short name wins over the text, as on every other surface (columnDisplayLabel).
  source: { id: 4, column_name: 'gender', column_text: 'Gender of respondent', column_code: 'Q2' },
  rule_name: 'Clean gender',
}
const BINARY: DerivedNotFilled = {
  column: { id: 11, column_name: null, column_text: 'Gender (binary)', column_code: 'D002' },
  source: { id: 9, column_name: null, column_text: 'Gender (clean)', column_code: 'D001' },
  rule_name: null,
}

function show(items: DerivedNotFilled[] | undefined, recordCount = 3) {
  return render(
    <MemoryRouter>
      <DerivedNotFilledNote items={items} recordCount={recordCount} projectId={1} datasetId={2} />
    </MemoryRouter>,
  )
}

describe('#1732 — DerivedNotFilledNote', () => {
  it('names the variable, its source and the rule, and links the source', () => {
    show([CLEAN])
    const note = screen.getByRole('note')
    expect(note).toHaveTextContent(
      'A variable made from a recode has no value for the 3 records just added:',
    )
    expect(note).toHaveTextContent('“Gender (clean)”, made from “gender” using “Clean gender”')
    expect(note).toHaveTextContent(
      'It holds a copy of its rule’s output, not a formula. To fill the new records, create it again from the rule.',
    )
    expect(screen.getByRole('link', { name: '“gender”' }))
      .toHaveAttribute('href', '/projects/1/datasets/2/variables?column=4')
  })

  it('counts several variables and one record in the plural and singular', () => {
    show([CLEAN, BINARY], 1)
    const note = screen.getByRole('note')
    expect(note).toHaveTextContent(
      '2 variables made from a recode have no value for the record just added:',
    )
    expect(screen.getAllByRole('listitem')).toHaveLength(2)
    // No rule name recorded: the clause is left out rather than printed empty.
    expect(screen.getAllByRole('listitem')[1]).toHaveTextContent(/^“Gender \(binary\)”, made from “Gender \(clean\)”$/)
    expect(note).toHaveTextContent('Each holds a copy of its own rule’s output')
  })

  it('says nothing when the append left no derived variable empty', () => {
    show([])
    expect(screen.queryByRole('note')).not.toBeInTheDocument()
    cleanup()
    show(undefined)
    expect(screen.queryByRole('note')).not.toBeInTheDocument()
  })
})
