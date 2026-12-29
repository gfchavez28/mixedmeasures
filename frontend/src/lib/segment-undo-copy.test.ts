/**
 * #1370 — *Unmerge* and *Rejoin* say one thing on a transcript and on a document.
 *
 * Each page had its own copy of both windows, and both copies were wrong the same way. What the words say is
 * held to what the server does by `backend/tests/test_segment_undo_copy_1370.py`; this holds the pages to the words.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { stripComments } from './strip-comments'

const ROWS = ['components/SegmentRow.tsx', 'pages/DocumentCodingWorkbench.tsx']

describe('#1370 — the windows before an Unmerge and a Rejoin', () => {
  it.each(ROWS)('%s says both halves of both, and nothing of its own', file => {
    const source = stripComments(readFileSync(join(__dirname, '..', file), 'utf8'))
    for (const [title, words] of [['Unmerge Segment', 'UNMERGE_SAYS'], ['Rejoin Segment', 'REJOIN_SAYS']]) {
      const from = source.indexOf(`<AlertDialogTitle>${title}</AlertDialogTitle>`)
      expect(from, title).toBeGreaterThan(-1)
      const described = source.slice(from, source.indexOf('</AlertDialogDescription>', from))
      const paragraphs = [...described.matchAll(/<p\b[^>]*>([\s\S]*?)<\/p>/g)].map(m => m[1].trim())
      expect(paragraphs, title).toEqual([`{${words}.keeps}`, `{${words}.removes}`])
    }
  })
})
