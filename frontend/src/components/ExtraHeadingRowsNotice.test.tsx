/** #1235 — what the two import pages say about a survey export's extra heading rows. */
import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, cleanup, fireEvent, waitFor, act } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import type { ExtraHeadingRows } from '@/lib/api'
import { ExtraHeadingRowsNotice } from './ExtraHeadingRowsNotice'

afterEach(cleanup)

const QUALTRICS: ExtraHeadingRows = {
  source: 'qualtrics', count: 2, left_out: true, sample: ['Start Date', 'What is your age?'], names_columns: true,
}
const SURVEYMONKEY: ExtraHeadingRows = {
  source: 'surveymonkey', count: 1, left_out: true, sample: ['Response', 'Email'], names_columns: true,
}

function show(rows: ExtraHeadingRows | null | undefined, props: Partial<Parameters<typeof ExtraHeadingRowsNotice>[0]> = {}) {
  return render(<ExtraHeadingRowsNotice rows={rows} act="import" busy={false} onKeep={async () => {}} {...props} />)
}
const said = () => screen.getByRole('note').textContent!.replace(/\s+/g, ' ')

describe('ExtraHeadingRowsNotice', () => {
  it.each([null, undefined])('says nothing for an ordinary file', (rows) => {
    show(rows)
    expect(screen.queryByRole('note')).toBeNull()
  })

  it('names the rows, whose they are, and a few of their words', () => {
    show(QUALTRICS)
    expect(said()).toBe(
      'Rows 2 and 3 are Qualtrics headings, not answers, so they are left out. The question wording is in the column names.'
      + 'Row 2: Start Date · What is your age? …Import these rows as records')
    expect(screen.getByRole('checkbox', { name: 'Import these rows as records' })).not.toBeChecked()
  })

  it('one row', () => {
    show(SURVEYMONKEY)
    expect(said()).toBe(
      'Row 2 is a SurveyMonkey heading, not an answer, so it is left out. The answer options are in the column names.'
      + 'Row 2: Response · Email …Import this row as a record')
  })

  it('claims no names when the row gave none, and never on an append', () => {
    show({ ...SURVEYMONKEY, names_columns: false })
    expect(said()).not.toMatch(/column names/)
    cleanup()
    show(QUALTRICS, { act: 'append' })
    expect(said()).toBe(
      'Rows 2 and 3 are Qualtrics headings, not answers, so they are left out.'
      + 'Row 2: Start Date · What is your age? …Append these rows as records')
  })

  it('kept: says what they become, and the box is ticked', () => {
    show({ ...QUALTRICS, left_out: false, names_columns: false })
    expect(said()).toMatch(/^Rows 2 and 3 are Qualtrics headings, and will be imported as 2 records\./)
    expect(screen.getByRole('checkbox')).toBeChecked()
  })

  it('shows the tick at once, and takes it back if the file could not be read again', async () => {
    let finish = () => {}
    const onKeep = vi.fn(() => new Promise<void>((resolve) => { finish = resolve }))
    show(QUALTRICS, { onKeep })
    fireEvent.click(screen.getByRole('checkbox'))
    expect(onKeep).toHaveBeenCalledWith(true)
    await waitFor(() => expect(screen.getByRole('checkbox')).toBeChecked())
    // The read failed: `rows` did not change.
    await act(async () => finish())
    expect(screen.getByRole('checkbox')).not.toBeChecked()
  })

  it('while the file is read, the box keeps its focus and does nothing', () => {
    const onKeep = vi.fn(async () => {})
    show(QUALTRICS, { busy: true, onKeep })
    const box = screen.getByRole('checkbox')
    box.focus()
    fireEvent.click(box)
    expect(onKeep).not.toHaveBeenCalled()
    expect(box).toHaveFocus()
    expect(box).toHaveAttribute('aria-disabled', 'true')
  })
})
