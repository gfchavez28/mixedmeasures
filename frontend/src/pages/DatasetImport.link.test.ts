/**
 * #414 slab 4 — the wizard's participant-link column derivation.
 *
 * `effectiveLinkColumnIndex` decides what rides `import_config.
 * participant_link_column_index`. The falsy-zero case (identifier at
 * column_index 0) is the documented trap — pin it.
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { identifierColumns, effectiveLinkColumnIndex, valueLabelsOffered, type FileConfig } from './DatasetImport'
import type { DatasetColumnPreview } from '@/lib/api'
import { stripComments } from '@/lib/strip-comments'

function col(index: number, suggested: string): DatasetColumnPreview {
  return {
    column_index: index,
    suggested_type: suggested,
    suggested_column_text: `col${index}`,
  } as DatasetColumnPreview
}

function config(overrides: Partial<FileConfig> = {}): FileConfig {
  return {
    preview: null,
    previewColumns: [],
    skippedIndices: new Set<number>(),
    typeOverrides: {},
    subtypeOverrides: {},
    datasetName: 'ds',
    datasetDescription: '',
    datasetSource: '',
    previewError: null,
    columnChoice: null,
    sourceColumnIndices: null,
    sheetName: null,
    linkParticipants: true,
    linkFileColumn: null,
    labelsByFileColumn: {},
    ...overrides,
  }
}

describe('identifierColumns', () => {
  it('honors type overrides and skips', () => {
    const c = config({
      previewColumns: [col(0, 'open_text'), col(1, 'numeric'), col(2, 'identifier')],
      typeOverrides: { 0: 'identifier' },   // user retyped col 0
      skippedIndices: new Set([2]),          // user skipped the detected one
    })
    expect(identifierColumns(c).map(x => x.column_index)).toEqual([0])
  })
})

describe('effectiveLinkColumnIndex', () => {
  it('returns index 0 when the identifier is the first column (falsy-zero)', () => {
    const c = config({ previewColumns: [col(0, 'identifier'), col(1, 'numeric')] })
    expect(effectiveLinkColumnIndex(c)).toBe(0)
  })

  it('returns null when linking is opted out or no identifier exists', () => {
    const withId = config({ previewColumns: [col(0, 'identifier')], linkParticipants: false })
    expect(effectiveLinkColumnIndex(withId)).toBeNull()
    const withoutId = config({ previewColumns: [col(0, 'numeric')] })
    expect(effectiveLinkColumnIndex(withoutId)).toBeNull()
  })

  it('honors the user pick among several, and falls back when the pick went stale', () => {
    const c = config({
      previewColumns: [col(0, 'identifier'), col(1, 'identifier')],
      linkFileColumn: 1,
    })
    expect(effectiveLinkColumnIndex(c)).toBe(1)
    // The picked column was retyped away → fall back to the first identifier
    const stale = config({
      previewColumns: [col(0, 'identifier'), col(1, 'identifier')],
      typeOverrides: { 1: 'nominal' },
      linkFileColumn: 1,
    })
    expect(effectiveLinkColumnIndex(stale)).toBe(0)
  })

  it('follows the picked column to its new place among other chosen columns (#2228)', () => {
    const previewColumns = [col(0, 'identifier'), col(1, 'identifier')]
    // File column 4 picked. It stood second; with column 2 left out it stands first; then it goes.
    const at = (sourceColumnIndices: number[]) =>
      effectiveLinkColumnIndex(config({ previewColumns, linkFileColumn: 4, sourceColumnIndices }))
    expect(at([2, 4])).toBe(1)
    expect(at([4, 7])).toBe(0)
    expect(at([2, 7])).toBe(0)
  })
})

/**
 * #1753 — *Add value labels…* was offered on every numbers-only column. Labels take
 * over the column's type (Ordinal/Nominal), so on the Identifier column the import
 * was asked to link by they retyped it, and the import failed with a generic sentence.
 * Elsewhere an Identifier (and free text) can never carry labels.
 */
describe('valueLabelsOffered (#1753)', () => {
  const numeric = (index: number, suggested: string) =>
    ({ ...col(index, suggested), all_numeric: true }) as DatasetColumnPreview

  it('is NOT offered on a numbers-only Identifier column — detected or chosen', () => {
    expect(valueLabelsOffered(config(), numeric(0, 'identifier'))).toBe(false)
    expect(valueLabelsOffered(config({ typeOverrides: { 0: 'identifier' } }), numeric(0, 'numeric'))).toBe(false)
    expect(valueLabelsOffered(config(), numeric(0, 'open_text'))).toBe(false)
  })

  it('is offered on a numbers-only measurement column (the positive control)', () => {
    expect(valueLabelsOffered(config(), numeric(1, 'numeric'))).toBe(true)
    expect(valueLabelsOffered(config(), numeric(1, 'ordinal'))).toBe(true)
    // An identifier the researcher retyped to a measurement can be labelled.
    expect(valueLabelsOffered(config({ typeOverrides: { 1: 'nominal' } }), numeric(1, 'identifier'))).toBe(true)
  })

  it('is not offered on a skipped or non-numeric column (unchanged)', () => {
    expect(valueLabelsOffered(config({ skippedIndices: new Set([1]) }), numeric(1, 'numeric'))).toBe(false)
    expect(valueLabelsOffered(config(), col(1, 'numeric'))).toBe(false)
  })

  it('the configure step asks the helper — not its own condition', () => {
    const src = stripComments(readFileSync(join(__dirname, 'DatasetImport.tsx'), 'utf8'), 'DatasetImport.tsx')
    expect(src).toMatch(/valueLabelsOffered\(config, col\)\s*&&\s*\(\s*<ColumnValueLabelsControl/)
    expect(src).not.toMatch(/col\.all_numeric\s*&&\s*!isSkipped\s*&&/)
  })
})
