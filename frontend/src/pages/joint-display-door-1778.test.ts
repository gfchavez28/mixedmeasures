/**
 * #1778 (CB-4) — a joint display can be added from a button, not only by typing `/joint`.
 *
 * The audit's walkthrough found the builder thorough and hard to find: its one door was the
 * slash command on a new line. The toolbar now opens the SAME builder (`openJointDisplayBuilder`,
 * which inserts at the caret of the theme last focused, as a Materials insert does).
 * `CanvasView` mounts no harness in jsdom (Tiptap, the editors, the drawers), so this reads the
 * source — comment-stripped — and the live drive checked the press, the builder and the insert.
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { stripComments } from '@/lib/strip-comments'

const path = join(__dirname, 'CanvasView.tsx')
const src = stripComments(readFileSync(path, 'utf8'), path)

/** Every `<button …>…</button>` that opens the builder (directly, or through `modeDisabledProps`). */
const doors = [...src.matchAll(/<button\b(?:(?!<\/button>)[\s\S])*?<\/button>/g)]
  .map(m => m[0])
  .filter(b => /openJointDisplayBuilder/.test(b))

describe('#1778 — the joint display has a visible door', () => {
  it('read the page (self-check)', () => {
    expect(src.length).toBeGreaterThan(20_000)
    expect(src).toContain('const openJointDisplayBuilder = useCallback(')
  })

  it('the slash command still opens the builder (the first door, kept)', () => {
    expect(src).toMatch(/onOpenJointDisplayBuilder=\{openJointDisplayBuilder\}/)
  })

  it('a toolbar button opens the same builder, named "Joint display" at every width', () => {
    expect(doors).toHaveLength(1)
    const door = doors[0]
    expect(door).toContain('type="button"')
    // The Spatial view mounts no editor: there the button is MODE-disabled (#754), names
    // the way out, and its press does nothing (the #1778 review's find: a stale insert
    // handle would have taken the built display into a destroyed editor).
    expect(door).toMatch(/modeDisabledProps<HTMLButtonElement>\(\{\s*label: 'Joint display',\s*blockedReason: view === 'writing' \? null : 'available in the Writing view',\s*onActivate: \(\) => openJointDisplayBuilder\(\),/)
    expect(door).toContain('MODE_DISABLED_CLASS')
    // The label collapses with sr-only, never `hidden` (#717): the name survives narrow windows.
    expect(door).toMatch(/<span className="sr-only lg:not-sr-only">Joint display<\/span>/)
    expect(door).not.toMatch(/className="[^"]*(?<![-:])\bhidden\b/)
    expect(door).toMatch(/aria-hidden="true"/)   // the icon
  })
})
