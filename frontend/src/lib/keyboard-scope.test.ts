import { describe, it, expect, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { stripComments } from './strip-comments'
import { join } from 'node:path'
import { focusedElementOwnsKey, focusIsOnAnotherControl, isBareKey, keepKeyInOverlay, overlayKeyDown, ACTIVATION_KEYS } from './keyboard-scope'
import { sourceFiles, srcRel, SOURCE_SCAN_TIMEOUT_MS } from '@/test-support/source-tree'

/**
 * #784 — a global keyboard layer must not claim a key the focused control owns.
 *
 * The defect this pins: `useCodeChordShortcuts` listens on `window` and calls
 * `preventDefault()` when a workbench `extraKeys` handler claims a key. Space was
 * claimed whenever the workbench believed its list panel was "focused" — app state that
 * stays true while DOM focus sits on a toolbar button. Measured in Chrome before the
 * fix: `Fit` focused, Space pressed → **zero clicks**, and the video started playing.
 * Every plain button on the Observations workbench was inoperable by Space, and on a
 * conversation with no recording Space was swallowed to no effect at all.
 *
 * ⚠️ The assertions below are written as a POPULATION over `ACTIVATION_KEYS` × the
 * owning roles, not as a list of the two cases that were reported. The per-case form is
 * what let #771's rule ship partial three times.
 */

describe('focusedElementOwnsKey', () => {
  const el = (html: string): Element => {
    const host = document.createElement('div')
    host.innerHTML = html
    return host.firstElementChild!
  }

  /** Every role whose control performs its own action on Space. */
  const SPACE_OWNERS = [
    'button', 'checkbox', 'radio', 'switch', 'tab',
    'menuitem', 'menuitemcheckbox', 'menuitemradio',
  ]

  describe('population: every activation key stands down on every owning role', () => {
    for (const key of ACTIVATION_KEYS) {
      for (const role of SPACE_OWNERS) {
        it(`${JSON.stringify(key)} on role="${role}"`, () => {
          expect(focusedElementOwnsKey(key, el(`<div role="${role}"></div>`))).toBe(true)
        })
      }
    }
  })

  it('reads a real <button> with no explicit role', () => {
    for (const key of ACTIVATION_KEYS) {
      expect(focusedElementOwnsKey(key, el('<button>Fit</button>'))).toBe(true)
    }
  })

  it('treats <summary> as activating — it toggles its <details> on both keys', () => {
    for (const key of ACTIVATION_KEYS) {
      expect(focusedElementOwnsKey(key, el('<summary>More</summary>'))).toBe(true)
    }
  })

  it('a link activates on Enter but NOT on Space', () => {
    const link = el('<a href="/x">go</a>')
    expect(focusedElementOwnsKey('Enter', link)).toBe(true)
    expect(focusedElementOwnsKey(' ', link)).toBe(false)
  })

  it('an anchor with no href is not a link and owns nothing', () => {
    expect(focusedElementOwnsKey('Enter', el('<a>go</a>'))).toBe(false)
  })

  it('input types that activate are covered even though the hook refuses them earlier', () => {
    expect(focusedElementOwnsKey(' ', el('<input type="checkbox" />'))).toBe(true)
    expect(focusedElementOwnsKey(' ', el('<input type="submit" />'))).toBe(true)
    expect(focusedElementOwnsKey(' ', el('<input type="text" />'))).toBe(false)
  })

  /**
   * ⚠️ The whole point of the fix is that the chord layer stays global. If this ever
   * goes green for a letter or a digit, pressing `c` with a toolbar button focused
   * would stop creating a code and nobody would notice until a user did.
   */
  it('claims NOTHING for non-activation keys, whatever has focus', () => {
    for (const key of ['c', 'n', 's', 'j', '3', 'Escape', 'ArrowDown', 'F2']) {
      expect(focusedElementOwnsKey(key, el('<button>Fit</button>'))).toBe(false)
    }
  })

  it('is safe on a null focus and on an element that owns nothing', () => {
    expect(focusedElementOwnsKey(' ', null)).toBe(false)
    expect(focusedElementOwnsKey(' ', el('<div role="listbox"></div>'))).toBe(false)
    expect(focusedElementOwnsKey(' ', el('<div></div>'))).toBe(false)
  })

  /**
   * ⚠️ `option` and `treeitem` are deliberately absent from the owning set — the clip
   * and transcript lists put focus on the CONTAINER (`aria-activedescendant`), so Space
   * with a list focused must still reach the workbench and toggle playback. This
   * asserts the exclusion so a future "completeness" edit has to argue with it.
   */
  it('does NOT treat option/treeitem as owners — the lists are activedescendant-driven', () => {
    expect(focusedElementOwnsKey(' ', el('<div role="option"></div>'))).toBe(false)
    expect(focusedElementOwnsKey(' ', el('<div role="treeitem"></div>'))).toBe(false)
  })
})

/**
 * Parity scan — the two workbenches that claim Space must gate it the same way.
 *
 * ⚠️ This exists because the divergence is what the pre-implementation review found:
 * Observations checked `hasPlayableMedia` and CodingWorkbench returned `true`
 * unconditionally, so Space died on a media-less transcript. Both were written from the
 * same documented "sibling workbenches' Space pattern" and only one of them followed it.
 * A behavioural test covers today's two; this fails the day a THIRD surface claims Space
 * without the gate.
 */
describe('#784 parity — every Space claim is gated on playable media', () => {
  const SRC = join(__dirname, '..')
  const read = (rel: string) => readFileSync(join(SRC, rel), 'utf8')

  const SPACE_CLAIMING_WORKBENCHES = [
    'pages/ObservationWorkbench.tsx',
    'pages/CodingWorkbench.tsx',
  ] as const

  it.each(SPACE_CLAIMING_WORKBENCHES)('%s gates its Space handler', (rel) => {
    const src = stripComments(read(rel))
    const start = src.indexOf("' ': ()")
    expect(start, `no Space extraKey found in ${rel} — did the key move?`).toBeGreaterThan(-1)
    const body = src.slice(start, start + 400)
    expect(body).toContain('hasPlayableMedia')
  })

  it('finds every workbench that claims Space — the scan list cannot go stale silently', () => {
    const consumers = [
      'pages/ObservationWorkbench.tsx',
      'pages/CodingWorkbench.tsx',
      'pages/TextCodingView.tsx',
      'pages/DocumentCodingWorkbench.tsx',
    ]
    const claiming = consumers.filter(rel => stripComments(read(rel)).includes("' ': ()"))
    expect(claiming.sort()).toEqual([...SPACE_CLAIMING_WORKBENCHES].sort())
  })
})

/**
 * #789 — the arrow keys must ask where focus IS, not which panel is "active".
 *
 * ⚠️ This predicate is deliberately the INVERSE of the obvious one, and both reasons
 * were MEASURED rather than reasoned. "Focus must be inside the list container" fails
 * twice: on a fresh load `document.activeElement` is `BODY` and ArrowDown must still
 * select the first clip (the page's primary entry path), and panel navigation focuses a
 * plain container `<div>` from which ArrowLeft must still reach the hook to get back.
 */
describe('focusIsOnAnotherControl', () => {
  const el = (html: string): Element => {
    const host = document.createElement('div')
    host.innerHTML = html
    return host.firstElementChild!
  }

  const CONTROLS = [
    '<button>Fit</button>',
    '<a href="/x">go</a>',
    '<input type="text" />',
    '<select></select>',
    '<textarea></textarea>',
    '<summary>x</summary>',
    '<div role="button"></div>',
    '<div role="checkbox"></div>',
    '<div role="switch"></div>',
    '<div role="tab"></div>',
    '<div role="menuitem"></div>',
    '<div role="menuitemcheckbox"></div>',
    '<div role="combobox"></div>',
    '<div role="slider"></div>',
  ]

  describe('population: every control shape takes the arrows', () => {
    for (const html of CONTROLS) {
      it(html, () => expect(focusIsOnAnotherControl(el(html))).toBe(true))
    }
  })

  /**
   * ⚠️ Each of these is a way the arrows must KEEP working. A regression here does not
   * look like a bug — it looks like the keyboard quietly not working, which is how the
   * defect this fixes survived in the first place.
   */
  describe('population: the surface and "nowhere" keep the arrows', () => {
    it('body — the primary entry path, MEASURED as the on-load focus', () => {
      expect(focusIsOnAnotherControl(document.body)).toBe(false)
    })
    it('null focus', () => {
      expect(focusIsOnAnotherControl(null)).toBe(false)
    })
    it('the list container itself', () => {
      expect(focusIsOnAnotherControl(el('<div role="listbox" tabindex="0"></div>'))).toBe(false)
    })
    it('a plain container div — what panel focus actually lands on', () => {
      expect(focusIsOnAnotherControl(el('<div tabindex="0" class="h-full flex flex-col"></div>'))).toBe(false)
    })
    it('other composite containers', () => {
      for (const r of ['grid', 'tree', 'table', 'application', 'group']) {
        expect(focusIsOnAnotherControl(el(`<div role="${r}"></div>`))).toBe(false)
      }
    })
    it('an anchor with no href is not a link', () => {
      expect(focusIsOnAnotherControl(el('<a>x</a>'))).toBe(false)
    })
    it('rows are never controls — the lists are activedescendant-driven', () => {
      expect(focusIsOnAnotherControl(el('<div role="option"></div>'))).toBe(false)
      expect(focusIsOnAnotherControl(el('<div role="treeitem"></div>'))).toBe(false)
    })
  })

  it('an explicit role wins over the tag in BOTH directions', () => {
    // a focusable container that happens to be a <button> is still a control…
    expect(focusIsOnAnotherControl(el('<button role="button"></button>'))).toBe(true)
    // …and a listbox built on a <button> tag is the surface, not a control.
    expect(focusIsOnAnotherControl(el('<button role="listbox"></button>'))).toBe(false)
  })
})

/**
 * #1940 — a one-key shortcut acts on a BARE key.
 *
 * The defect this pins, MEASURED on a scratch install before the fix (2026-12-10h): with
 * a passage selected, Ctrl+C, Cmd+C and Alt+C each opened *Create code* and no copy ran;
 * Ctrl+S quoted the passage; Ctrl+N opened *Create note*; Ctrl+J jumped to the next
 * uncoded passage; and on the observation page Ctrl+P cut a new clip. The letter verbs
 * compared `e.key` and asked nothing about the modifiers, while the digits beside them
 * always had.
 *
 * ⚠️ Written as POPULATIONS over the keys the coding pages bind × the modifiers, not as
 * the two presses that were reported (#771's lesson: the per-case form ships partial).
 */
describe('isBareKey (#1940)', () => {
  type Mods = Partial<Record<'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey', boolean>>
  const ev = (key: string, mods: Mods = {}) =>
    ({ key, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, ...mods })

  /** What the coding pages, the Codebook page and the reconciliation grid bind today. */
  const LETTERS = ['c', 's', 'n', 'j', 'g', 'r', 'i', 'o', 'p', 'u', 'k', 'l', 'm', 'M', 'G', 'J', 'K']
  const DIGITS = ['0', '1', '5', '9']
  const NAMED = ['F2', ' ', 'Enter', 'Delete', 'Backspace']
  const SYMBOLS = ['[', ']', ',', '.', '<', '>']
  const EVERY_KEY = [...LETTERS, ...DIGITS, ...NAMED, ...SYMBOLS]

  it('a key pressed with no Ctrl, Cmd or Alt is bare', () => {
    for (const key of EVERY_KEY) expect(isBareKey(ev(key)), key).toBe(true)
  })

  it('Shift is not a command — it is part of how `G`, `<` and `M` are typed', () => {
    for (const key of ['G', 'M', '<', '>', 'F2', ' ']) {
      expect(isBareKey(ev(key, { shiftKey: true })), key).toBe(true)
    }
  })

  describe('population: Ctrl or Cmd makes EVERY key a command', () => {
    for (const mod of ['ctrlKey', 'metaKey'] as const) {
      it(`${mod} — ${EVERY_KEY.length} keys`, () => {
        for (const key of EVERY_KEY) expect(isBareKey(ev(key, { [mod]: true })), key).toBe(false)
      })
    }
  })

  it('population: Alt makes a letter, a digit or a named key a command', () => {
    for (const key of [...LETTERS, ...DIGITS, ...NAMED]) {
      expect(isBareKey(ev(key, { altKey: true })), key).toBe(false)
    }
  })

  // `[` is Option+5 on a German Mac keyboard and AltGr+8 on a German Windows one, and
  // Windows may report AltGr as Ctrl+Alt. Refusing every Alt would take Text Coding's
  // `[` / `]` away from those keyboards — the fix must not cost a shortcut that works.
  it('Alt with a SYMBOL is that symbol — some keyboards type it no other way', () => {
    for (const key of SYMBOLS) {
      expect(isBareKey(ev(key, { altKey: true })), `Alt+${key}`).toBe(true)
      expect(isBareKey(ev(key, { altKey: true, ctrlKey: true })), `AltGr as Ctrl+Alt+${key}`).toBe(true)
    }
  })

  it('…but Cmd with it, or Ctrl alone, is still a command', () => {
    for (const key of SYMBOLS) {
      expect(isBareKey(ev(key, { altKey: true, metaKey: true })), `Cmd+Alt+${key}`).toBe(false)
      expect(isBareKey(ev(key, { ctrlKey: true })), `Ctrl+${key}`).toBe(false)
    }
  })

  it('a LETTER typed through Option or AltGr is still a letter, and a dead key is no key', () => {
    // Option+s on a US Mac keyboard, AltGr+c / AltGr+n on a Polish one, Option+n (a dead key).
    for (const key of ['ß', 'ć', 'ń', 'é', 'Dead']) {
      expect(isBareKey(ev(key, { altKey: true })), key).toBe(false)
    }
    // …and Ctrl+Alt+letter (no layout types `s` that way) stays a command.
    expect(isBareKey(ev('s', { altKey: true, ctrlKey: true }))).toBe(false)
  })
})

/**
 * #1940 — every handler that compares a key with ONE LETTER decides about the modifiers.
 *
 * The fix went into five listeners (the coding pages' shortcut layer, Text Coding's `n`,
 * the Codebook page's M / G, the reconciliation grid's J / K and the rating strip's
 * digits) because each had been written separately and each compared `e.key` alone. A
 * sixth written tomorrow would do the same; this fails until it either asks `isBareKey`
 * or names the modifier on the line that matches the letter (Ctrl+Z, Cmd+K).
 *
 * ⚠️ RESIDUAL, stated: the scan knows two spellings — `.key === 'x'` and `case 'x':`
 * under a `switch (e.key)`. A key map (`extraKeys: { g: … }`) is covered at its ONE
 * dispatcher, the hook; a handler spelled another way is not seen here.
 */
describe('#1940 population — a letter-key handler asks isBareKey or names its modifier', () => {
  const LETTER_COMPARE = /\.key(?:\.toLowerCase\(\))?\s*===\s*'[A-Za-z]'/
  const LETTER_CASE = /case\s+'[A-Za-z]'\s*:/
  const KEY_SWITCH = /switch\s*\(\s*(?:e|event|ev)\.key\s*\)/
  const NAMES_MODIFIER = /\b(?:ctrlKey|metaKey)\b/

  /** The offending lines of one source text: a letter match with no decision about Ctrl/Cmd. */
  function offences(src: string): string[] {
    if (src.includes('isBareKey(')) return []
    const keySwitch = KEY_SWITCH.test(src)
    return src.split('\n').filter((line, i, lines) => {
      const matches = LETTER_COMPARE.test(line) || (keySwitch && LETTER_CASE.test(line))
      if (!matches) return false
      // The modifier may sit on the line itself or open the block the line is in
      // (`if (e.ctrlKey || e.metaKey) {` one or two lines above — CanvasView's undo).
      return !NAMES_MODIFIER.test([lines[i - 2] ?? '', lines[i - 1] ?? '', line].join('\n'))
    }).map(l => l.trim())
  }

  it('the predicate sees the shapes that shipped, and not the ones that are fine', () => {
    // FALSIFIERS — the three shapes #1940 fixed, as they stood:
    expect(offences(`if (e.key === 's') { e.preventDefault(); quote() }`)).toHaveLength(1)
    expect(offences(`switch (e.key) {\n  case 'j': case 'J': next(); break\n}`)).toHaveLength(1)
    expect(offences(`if (e.key === 'm' || e.key === 'M') {\n  move()\n}`)).toHaveLength(1)
    // …and what must NOT be flagged:
    expect(offences(`if ((e.ctrlKey || e.metaKey) && e.key === 'z') undo()`)).toEqual([])
    expect(offences(`if (e.ctrlKey || e.metaKey) {\n  if (e.key === 'z') undo()\n}`)).toEqual([])
    expect(offences(`if (!isBareKey(e)) return\nif (e.key === 's') quote()`)).toEqual([])
    // a `case 'p':` in a switch over something that is not a key (a sort column)
    expect(offences(`switch (sortKey) {\n  case 'p': return 1\n}`)).toEqual([])
  })

  it('no source file matches a letter key without deciding', () => {
    const files = sourceFiles({
      ext: 'both',
      floor: 400,
      sentinels: ['hooks/useCodeChordShortcuts.ts', 'components/TextCodePanel.tsx', 'pages/CodebookView.tsx'],
    })
    const seen: string[] = []
    const failing: string[] = []
    for (const abs of files) {
      const src = stripComments(readFileSync(abs, 'utf8'))
      const hasLetter = src.split('\n').some(l => LETTER_COMPARE.test(l))
        || (KEY_SWITCH.test(src) && src.split('\n').some(l => LETTER_CASE.test(l)))
      if (!hasLetter) continue
      seen.push(srcRel(abs))
      for (const line of offences(src)) failing.push(`${srcRel(abs)}: ${line}`)
    }
    // SELF-CHECK: the scan can still SEE its population — the five #1940 touched are in it.
    expect(seen).toEqual(expect.arrayContaining([
      'hooks/useCodeChordShortcuts.ts',
      'components/TextCodePanel.tsx',
      'pages/CodebookView.tsx',
      'components/qualitative-analysis/ReconciliationGrid.tsx',
    ]))
    expect(failing).toEqual([])
  }, SOURCE_SCAN_TIMEOUT_MS)

  // The Codebook page's listener cannot be rendered into a multi-selection in jsdom, so
  // its guard is pinned by POSITION — and was driven in Chrome (2026-12-10h, two
  // categories selected: with the guard off, Ctrl+G, Cmd+G and Alt+G each opened *Merge 2
  // categories* and Ctrl+M started a move; with it on, none did and bare G and M still do).
  // `m` can MOVE the selected codes with no dialog, so the guard must come before it.
  it('the Codebook page asks before its first letter, and after its selection check', () => {
    const src = stripComments(readFileSync(join(__dirname, '..', 'pages/CodebookView.tsx'), 'utf8'))
    const gate = src.indexOf('if (multiSelect.size === 0) return')
    const guard = src.indexOf('if (!isBareKey(e)) return')
    const firstLetter = src.indexOf("e.key === 'm'")
    expect(gate, 'the multi-select gate moved').toBeGreaterThan(-1)
    expect(firstLetter, "the `m` shortcut moved").toBeGreaterThan(-1)
    expect(guard).toBeGreaterThan(gate)
    expect(guard).toBeLessThan(firstLetter)
  })
})

describe('keepKeyInOverlay — a bare key pressed in an overlay stays in it (#2016)', () => {
  const press = (key: string, mods: { ctrlKey?: boolean; metaKey?: boolean; altKey?: boolean; shiftKey?: boolean } = {}) => {
    const stopPropagation = vi.fn()
    keepKeyInOverlay({ key, ctrlKey: false, metaKey: false, altKey: false, ...mods, stopPropagation })
    return stopPropagation.mock.calls.length > 0
  }

  it('stops every bare key a page listener acts on: digits, letters, symbols, arrows, Tab, Enter, Space, F2', () => {
    for (const key of ['0', '1', '9', 'c', 'j', 'n', 's', 'm', 'g', '?', '[', ']', 'ArrowDown', 'ArrowLeft', 'Home', 'Tab', 'Enter', ' ', 'F2', 'Delete']) {
      expect(press(key), key).toBe(true)
    }
    // Shift is how a key is typed, never a command.
    expect(press('G', { shiftKey: true })).toBe(true)
    // A symbol typed with Alt is the character (isBareKey's AltGr rule).
    expect(press('[', { altKey: true })).toBe(true)
  })

  it('lets Escape leave — Radix closes the overlay with it, and the page stands down on defaultPrevented', () => {
    expect(press('Escape')).toBe(false)
  })

  it('lets a command leave: Ctrl, Cmd, or Alt with a letter or digit', () => {
    expect(press('z', { ctrlKey: true })).toBe(false)
    expect(press('k', { metaKey: true })).toBe(false)
    expect(press('c', { altKey: true })).toBe(false)
    expect(press('1', { altKey: true })).toBe(false)
  })

  it('overlayKeyDown runs the caller\'s handler first, then the stop — with no caller too', () => {
    const order: string[] = []
    const e = { key: '1', ctrlKey: false, metaKey: false, altKey: false, stopPropagation: () => order.push('stop') }
    overlayKeyDown<typeof e>(ev => order.push('own ' + ev.key))(e)
    expect(order).toEqual(['own 1', 'stop'])
    order.length = 0
    overlayKeyDown<typeof e>()(e)
    expect(order).toEqual(['stop'])
  })
})
