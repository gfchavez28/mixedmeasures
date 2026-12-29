import { describe, it, expect, vi } from 'vitest'
import type { QueryClient } from '@tanstack/react-query'
import { readFileSync } from 'node:fs'
import { stripComments } from '@/lib/strip-comments'
import { SOURCE_SCAN_TIMEOUT_MS, sourceFiles } from '@/test-support/source-tree'
import {
  invalidateAfterCodeVariables, invalidateAfterParticipantTableRefresh, invalidateColumnDictionary,
} from './dataset-cache'

function makeQc() {
  const invalidateQueries = vi.fn()
  return { qc: { invalidateQueries } as unknown as QueryClient, invalidateQueries }
}

describe('invalidateColumnDictionary (#608)', () => {
  it('invalidates the full column-dictionary reader set', () => {
    const { qc, invalidateQueries } = makeQc()
    invalidateColumnDictionary(qc, 7, 3)

    const keys = invalidateQueries.mock.calls.map(
      (c) => (c[0] as { queryKey: unknown[] }).queryKey[0] as string,
    )
    // Every reader of value labels / declared missing / scale metadata / the
    // primary recode (the confirmed #608 gap matrix + the six families the
    // scope added). `data-quality` must NOT reappear — it matches nothing;
    // the real DQ keys are dq-summary / dq-patterns.
    expect(keys).toEqual([
      'dataset-data',
      'dataset-columns',
      'column-frequencies',
      'recode-definitions',
      'project-columns',
      'analysis-columns',
      'metrics',
      'domain-scores',
      'group-comparison',
      'analysis-cross-tab',
      'correlation-matrix',
      'scatter-matrix',
      'statistical-tests',
      'dq-summary',
      'dq-patterns',
    ])
    expect(keys).not.toContain('data-quality')
  })

  it('dataset-scoped keys carry (projectId, datasetId); project keys carry projectId', () => {
    const { qc, invalidateQueries } = makeQc()
    invalidateColumnDictionary(qc, 42, 9)
    const byRoot = new Map<string, unknown[]>(
      invalidateQueries.mock.calls.map((c) => {
        const k = (c[0] as { queryKey: unknown[] }).queryKey
        return [k[0] as string, k]
      }),
    )
    expect(byRoot.get('dataset-data')).toEqual(['dataset-data', 42, 9])
    expect(byRoot.get('column-frequencies')).toEqual(['column-frequencies', 42, 9])
    expect(byRoot.get('dq-summary')).toEqual(['dq-summary', 42])
    for (const k of byRoot.values()) expect(k[1]).toBe(42)
  })
})

describe('row 62 — new or changed code variables', () => {
  it('refresh a comparison grouped by one, on the page and in a Canvas', () => {
    const { qc, invalidateQueries } = makeQc()
    invalidateAfterCodeVariables(qc, 7)
    const keys = invalidateQueries.mock.calls.map(c => (c[0] as { queryKey: unknown[] }).queryKey)
    expect(keys).toContainEqual(['group-comparison', 7])
    expect(keys).toContainEqual(['canvas-comparison', 7])
    // 3c-2: and a chart on a Canvas, and the saved metrics and tests the server marked.
    for (const root of ['canvas-chart', 'metrics', 'statistical-tests']) expect(keys).toContainEqual([root, 7])
  })

  it('and so does refreshing the participant table, wherever it is asked for', () => {
    // #2036: the refresh moved into a hook (`.ts`), so both kinds of file are read.
    const doors = [...sourceFiles({ ext: 'tsx', floor: 250 }), ...sourceFiles({ ext: 'ts', floor: 250 })]
      .map(file => stripComments(readFileSync(file, 'utf8'), file))
      .filter(src => src.includes('.refreshParticipantsDataset('))
    expect(doors.length).toBeGreaterThan(0)
    for (const src of doors) {
      expect(['invalidateResultsByPerson(', 'invalidateAfterParticipantTableRefresh(']
        .some(call => src.includes(call))).toBe(true)
    }
  }, SOURCE_SCAN_TIMEOUT_MS)

  it('#2036: a refresh asks again every result that reads the table, the Canvas’s included', () => {
    const { qc, invalidateQueries } = makeQc()
    invalidateAfterParticipantTableRefresh(qc, 7)
    const keys = invalidateQueries.mock.calls.map(c => (c[0] as { queryKey: unknown[] }).queryKey)
    for (const root of [
      'datasets', 'dataset-data', 'group-comparison', 'correlation-matrix', 'scatter-matrix',
      'analysis-cross-tab', 'qual-demographic-comparison',
      'canvas-comparison', 'canvas-chart', 'canvas-cross-tab', 'canvas-qual-comparison',
    ]) expect(keys).toContainEqual([root, 7])
  })
})
