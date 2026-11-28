/**
 * #1764 OT-17 — the Export dialog was reachable only from the FULL rail. The compact
 * rail every workbench, Text Coding, the Codebook page and the Canvas render had no
 * Export button and no shortcut opened the dialog (driven 2026-11-22 on conversation 30).
 *
 * A source check, for the reason the rail's other guards give (`responsive-chrome.test.ts`):
 * rendering `TopRail` needs every coder hook it reads, and the property here is which
 * branch holds the control. Both branches must open the dialog through the layout's
 * `onExportOpen`. The compact rail's fit at 640×360 was DRIVEN at the build; jsdom
 * computes no layout.
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { stripComments } from '@/lib/strip-comments'
import { SRC_DIR } from '@/test-support/source-tree'

const SRC = stripComments(readFileSync(join(SRC_DIR, 'components/TopRail.tsx'), 'utf8'), 'TopRail.tsx')

/** The two branches of the rail's render: `if (isCompact) { return (…) }` and the rest. */
function branches(): { compact: string; full: string } {
  const start = SRC.indexOf('if (isCompact) {')
  const fullStart = SRC.indexOf('return (', SRC.indexOf('</nav>', start))
  const fullEnd = SRC.indexOf('</nav>', fullStart)
  expect(start, 'the compact branch').toBeGreaterThan(0)
  expect(fullStart, 'the full branch').toBeGreaterThan(start)
  return { compact: SRC.slice(start, fullStart), full: SRC.slice(fullStart, fullEnd) }
}

/** Every `<button …>` opening tag in a slice that opens the Export dialog. */
const exportButtons = (slice: string) =>
  [...slice.matchAll(/<button\b[^>]*?onClick=\{onExportOpen\}[^>]*?>/gs)].map(m => m[0])

describe('#1764 OT-17 — Export is on both rails', () => {
  it('self-check: the slices hold the rail\'s other controls', () => {
    const { compact, full } = branches()
    expect(compact).toContain('aria-label="Memos"')
    expect(full).toContain('aria-label="Memos"')
  })

  it('🔴 the compact rail has an Export button, named, that opens the dialog', () => {
    const [button] = exportButtons(branches().compact)
    expect(button, 'no Export button on the compact rail').toBeDefined()
    expect(button).toContain('aria-label={EXPORT_PROJECT_DATA}')
    expect(button).toContain('title={EXPORT_PROJECT_DATA}')
  })

  it('positive control: the full rail still has its own, under the same name', () => {
    const buttons = exportButtons(branches().full)
    expect(buttons).toHaveLength(1)
    expect(buttons[0]).toContain('aria-label={EXPORT_PROJECT_DATA}')
  })

  it('the name is the dialog\'s, never a bare "Export" — pages on these routes have their own Export', () => {
    // The review: Text Coding's *Export* (that view's CSV) and the Canvas's *Export* menu.
    expect(SRC).toMatch(/const EXPORT_PROJECT_DATA = 'Export project data'/)
    expect(SRC).not.toMatch(/aria-label="Export"/)
  })
})
