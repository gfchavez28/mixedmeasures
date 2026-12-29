import type { DatasetColumn, DatasetDataResponse, DatasetDataRow } from '@/lib/api'
import { columnDisplayLabel } from '@/lib/dataset-column-label'

/**
 * #2225 — what the Data grid says when a cell's save fails. The old value goes back in the cell, and
 * Enter has already opened the next one, so the message is the only place the typed words still are.
 */

/** A record as the grid names it: its ID, or its number in the dataset's own order (#1627). */
export function recordLabel(row: Pick<DatasetDataRow, 'row_identifier' | 'record_number'>): string {
  return row.row_identifier || `R${row.record_number}`
}

export interface CellBefore {
  row: DatasetDataRow
  column: DatasetColumn | undefined
  text: string | null
}

/** The cell an answer id stands for, as the page held it before the save. */
export function cellOf(data: DatasetDataResponse | undefined, answerId: number): CellBefore | null {
  for (const row of data?.rows ?? []) {
    const found = Object.entries(row.values).find(([, cell]) => cell.id === answerId)
    if (found) {
      return { row, column: data?.columns.find(c => c.id === Number(found[0])), text: found[1].value_text }
    }
  }
  return null
}

/** The editor saves on the way out, a cell left as it was included. Blank and null are one. */
export function cellChanged(cell: CellBefore | null, valueText: string | null): boolean {
  return !cell || (cell.text || null) !== (valueText || null)
}

/** How much of a long answer the message shows. *Try again* sends all of it. */
const LETTERS_SHOWN = 80

/** The start of a long answer, cut after a whole word, and never through an emoji. */
function startOf(text: string): string {
  const letters = [...text]
  if (letters.length <= LETTERS_SHOWN) return text
  const start = letters.slice(0, LETTERS_SHOWN).join('')
  const lastSpace = start.search(/\s\S*$/)
  return `${start.slice(0, lastSpace > 0 ? lastSpace : undefined)}…`
}

/** *You entered “77” for Score, record A.* */
export function whatWasEntered(cell: CellBefore | null, valueText: string | null): string {
  const words = startOf(valueText ?? '')
  const place = cell
    ? [cell.column && columnDisplayLabel(cell.column), `record ${recordLabel(cell.row)}`].filter(Boolean).join(', ')
    : null
  if (!words) return place ? `You cleared ${place}.` : 'You cleared a value.'
  return place ? `You entered “${words}” for ${place}.` : `You entered “${words}”.`
}
