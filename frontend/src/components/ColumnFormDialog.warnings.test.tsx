/**
 * #1368 — the formula preview shows the server's warning SENTENCES.
 *
 * It rendered "(1 warning)" and nothing else, so every warning the validator
 * writes — an ordered comparison on text, arithmetic on a category, a quoted
 * answer the column does not have — told the researcher something was wrong
 * and never what. The sentences are inside `#formula-status`, which describes
 * the formula box, so they are announced and reachable.
 */
import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react'
import { ColumnFormDialog } from './ColumnFormDialog'
import { datasetsApi } from '@/lib/api'

// #1615 — the preview reads the blind scope; not blind here.
vi.mock('@/hooks/useBlindScope', () => ({ useBlindScope: () => ({ coderScope: undefined, scopeReady: true }) }))
vi.mock('@/lib/api', () => ({
  datasetsApi: { previewComputedColumn: vi.fn() },
}))

afterEach(cleanup)

const WARNING = '"Agre" is not an answer in column \'Q1\' (its answers are "Agree"), so this comparison never matches.'

describe('the formula preview', () => {
  it('shows each warning sentence, inside the status that describes the formula box', async () => {
    vi.mocked(datasetsApi.previewComputedColumn).mockResolvedValue({
      valid: true, error: null, warnings: [WARNING], preview_rows: [], r_expression: null,
    } as never)
    render(
      <ColumnFormDialog
        open onOpenChange={() => {}} onSubmit={() => {}} isSubmitting={false}
        submitError={null} title="Computed" mode="computed" projectId={1} datasetId={2}
      />,
    )
    fireEvent.change(screen.getByLabelText('Formula'), { target: { value: '[Q1] == "Agre"' } })
    await waitFor(() => expect(screen.getByText(WARNING)).toBeTruthy(), { timeout: 2000 })
    const status = document.getElementById('formula-status')!
    expect(status.contains(screen.getByText(WARNING))).toBe(true)
    expect(screen.getByLabelText('Formula').getAttribute('aria-describedby')).toBe('formula-status')
  })

  it('shows no warning list when there is none (control)', async () => {
    vi.mocked(datasetsApi.previewComputedColumn).mockResolvedValue({
      valid: true, error: null, warnings: [], preview_rows: [], r_expression: null,
    } as never)
    render(
      <ColumnFormDialog
        open onOpenChange={() => {}} onSubmit={() => {}} isSubmitting={false}
        submitError={null} title="Computed" mode="computed" projectId={1} datasetId={2}
      />,
    )
    fireEvent.change(screen.getByLabelText('Formula'), { target: { value: '[Q1] == 4' } })
    await waitFor(() => expect(screen.getByText('Valid')).toBeTruthy(), { timeout: 2000 })
    expect(screen.queryByTestId('formula-warnings')).toBeNull()
  })

  // #1781 (CB-9): `[School] + 1` showed a green "Valid" above "could not be
  // evaluated" — two answers at once, and the save then refused.
  it('a formula that cannot RUN says why in the status, and never "Valid"', async () => {
    const CANNOT_RUN = 'The formula is written correctly but cannot run on the first rows: '
      + '+ needs a number on each side, and one side here is not a number.'
    vi.mocked(datasetsApi.previewComputedColumn).mockResolvedValue({
      valid: true, error: null, evaluation_error: CANNOT_RUN, warnings: [], preview_rows: [], r_expression: null,
    } as never)
    render(
      <ColumnFormDialog
        open onOpenChange={() => {}} onSubmit={() => {}} isSubmitting={false}
        submitError={null} title="Computed" mode="computed" projectId={1} datasetId={2}
      />,
    )
    fireEvent.change(screen.getByLabelText('Formula'), { target: { value: '[School] + 1' } })
    await waitFor(() => expect(screen.getByText(CANNOT_RUN)).toBeTruthy(), { timeout: 2000 })
    expect(document.getElementById('formula-status')!.contains(screen.getByText(CANNOT_RUN))).toBe(true)
    expect(screen.queryByText('Valid')).toBeNull()
  })
})
