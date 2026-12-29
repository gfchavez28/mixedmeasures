/**
 * #2272 (b) — in the group comparison and the code summary a ROW opened its code on a click, and nothing in
 * it took the keyboard. The code's name is a button now, in the one table as in the other.
 */
import { describe, it, expect, vi, afterEach } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import type { ReactElement } from 'react'
import { TooltipProvider } from '@/components/ui/tooltip'
import type { DemographicComparisonResponse, SourceFrequenciesResponse } from '@/lib/api'
import QualComparisonTable from './QualComparisonTable'
import QualSummaryTable from './QualSummaryTable'

afterEach(cleanup)

const CODES = [{ id: 7, name: 'Pacing' }, { id: 9, name: 'Trust' }]
const comparison = {
  groups: ['A', 'B'], group_totals: { A: { total_segments: 10, total_participants: 5 }, B: { total_segments: 10, total_participants: 5 } },
  codes: CODES.map(c => ({
    code_id: c.id, code_name: c.name, category_name: null, delta_proportion: null, test: null,
    by_group: { A: { count: 2, proportion: 0.2 }, B: { count: 1, proportion: 0.1 } },
  })),
} as unknown as DemographicComparisonResponse
const summary = {
  codes: CODES.map((c, i) => ({
    ...c, color: '#888', category_id: null, category_name: null, category_color: null, is_universal: false,
    numeric_id: i + 1, participant_count: 0, record_count: 0,
  })),
  sources: [{
    source_id: 1, source_type: 'document', source_label: 'Plan', total_segments: 10, coded_segments: 4, total_word_count: 100,
    code_counts: { 7: { count: 3, word_count: 30 }, 9: { count: 1, word_count: 10 } }, groups: null,
  }],
  totals: { total_segments: 10, total_word_count: 100, coded_segments: 4, total_sources: 1, total_documents: 1, coded_transcript_segments: 4 },
} as unknown as SourceFrequenciesResponse

const TABLES: [string, (onCodeClick?: (id: number) => void) => ReactElement][] = [
  ['the group comparison', open => <QualComparisonTable data={comparison} onCodeClick={open} />],
  ['the code summary', open => <QualSummaryTable data={summary} onCodeClick={open} />],
]
const show = (table: ReactElement) => render(<TooltipProvider>{table}</TooltipProvider>)

describe.each(TABLES)('%s', (_name, table) => {
  it('🔴 each code is a button, and one press opens it once; the rest of its row still does', () => {
    const open = vi.fn()
    show(table(open))
    fireEvent.click(screen.getByRole('button', { name: 'Trust' }))
    expect(open.mock.calls).toEqual([[9]])
    fireEvent.click(screen.getByRole('button', { name: 'Pacing' }).closest('tr')!.cells[2])
    expect(open.mock.calls).toEqual([[9], [7]])
  })

  it('with nothing to open (a Canvas) there is no button, and the row does not look as if it had one', () => {
    show(table())
    expect(screen.queryByRole('button', { name: 'Trust' })).toBeNull()
    expect(screen.getByText('Trust').closest('tr')).not.toHaveClass('cursor-pointer')
  })
})

it('under *Per Category* a row is a category, which no button offers to open as a code', () => {
  show(<QualSummaryTable data={summary} onCodeClick={vi.fn()} categoryMode />)
  expect(screen.getByText('Trust')).toBeInTheDocument()
  expect(screen.queryByRole('button', { name: 'Trust' })).toBeNull()
})
