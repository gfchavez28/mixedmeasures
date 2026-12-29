/**
 * Every door that adds, renames or deletes a code asks the frozen-codebook warning first
 * (`lib/codebook-guard.ts`). Found by what a file CALLS, because the last list of them was
 * short: the warning was wired in two places, and four coding pages, a row's *Add code*, the
 * floating box and *Import codebook* (#1213) changed a frozen codebook without a word.
 */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { SOURCE_SCAN_TIMEOUT_MS, sourceFiles, srcRel } from '@/test-support/source-tree'
import { stripComments } from './strip-comments'

const CHANGES_THE_CODES = /\bcodesApi\s*\.\s*(create|delete)\s*\(|\bprojectPortabilityApi\s*\.\s*importCodebook\s*\(|\bcodesApi\s*\.\s*update\s*\([^)]*\{\s*name\b/
const ASKS = /\buseCodebookGuard\s*\(/

/** A file that makes the change after another has asked, and who asks. */
const ASKED_BY: Record<string, { why: string; askers: string[] }> = {
  'pages/CodingWorkbench.tsx': { why: 'its one create is the Codes panel’s `onCreateCode`', askers: ['components/CodePanel.tsx'] },
  'pages/DocumentCodingWorkbench.tsx': { why: 'as above', askers: ['components/CodePanel.tsx'] },
  'pages/ObservationWorkbench.tsx': { why: 'as above', askers: ['components/CodePanel.tsx'] },
  'pages/TextCodingView.tsx': { why: 'as above', askers: ['components/TextCodePanel.tsx'] },
  'components/codebook/CreateCodePanel.tsx': { why: 'opened by the page after it has asked', askers: ['pages/CodebookView.tsx'] },
  'components/codebook/RenameCodeDialog.tsx': {
    why: 'opened by its doors after they have asked',
    askers: ['components/CodePanel.tsx', 'components/CodebookSlideOut.tsx', 'pages/CodebookView.tsx'],
  },
  'components/codebook/DeleteCodeDialog.tsx': {
    why: 'as above',
    askers: ['components/CodePanel.tsx', 'components/CodebookSlideOut.tsx', 'pages/CodebookView.tsx'],
  },
}

const sources = new Map(sourceFiles({ ext: 'both', floor: 300 }).map(
  abs => [srcRel(abs), stripComments(readFileSync(abs, 'utf8'), abs)]))
const doors = [...sources].filter(([, src]) => CHANGES_THE_CODES.test(src)).map(([rel]) => rel)

describe('a door that changes the codes asks first', () => {
  it('the scan sees the doors there are', () => {
    expect(doors.length).toBeGreaterThanOrEqual(10)
    expect(doors).toContain('components/FloatingCreateCode.tsx')
    expect(CHANGES_THE_CODES.test('codesApi.update(pid, id, { name: next })')).toBe(true)
    expect(CHANGES_THE_CODES.test('codesApi.update(pid, id, { color })')).toBe(false)
  }, SOURCE_SCAN_TIMEOUT_MS)

  it.each(doors)('%s', (rel) => {
    const src = sources.get(rel)!
    if (ASKS.test(src)) return
    const listed = ASKED_BY[rel]
    expect(listed, `${rel} changes which codes there are: call useCodebookGuard() first, or list who asks`).toBeDefined()
    for (const asker of listed.askers) expect(ASKS.test(sources.get(asker) ?? ''), asker).toBe(true)
    // A page's create is reached from the panel's prop and from nowhere else in the page.
    if (rel.startsWith('pages/')) {
      const calls = src.match(/createCodeMutation\.mutate\(/g) ?? []
      expect(calls).toHaveLength(1)
      expect(src).toMatch(/onCreateCode=\{\(name\) => createCodeMutation\.mutate\(name\)\}/)
    }
  })

  it('the list names no file that has stopped being one', () => {
    expect(Object.keys(ASKED_BY).filter(rel => !doors.includes(rel) || ASKS.test(sources.get(rel)!))).toEqual([])
  })

  it('every importer of the two dialogs asks', () => {
    const openers = [...sources].filter(([, src]) => /<(Rename|Delete)CodeDialog\b/.test(src)).map(([rel]) => rel)
    expect(openers.length).toBeGreaterThanOrEqual(3)
    expect(openers.filter(rel => !ASKS.test(sources.get(rel)!))).toEqual([])
  })

  it('the warning is mounted once, by the project layout', () => {
    const mounts = [...sources].filter(([, src]) => /<CodebookGuardProvider\b/.test(src)).map(([rel]) => rel)
    expect(mounts).toEqual(['layouts/ProjectLayout.tsx'])
  })
})
