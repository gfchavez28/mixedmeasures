/**
 * #2016 — a key pressed INSIDE an overlay is not one for the page behind it.
 *
 * The coding pages' shortcuts listen on `window`, and a digit CODES the selected passage. Before
 * this, a `0` pressed in a popover, the keyboard-shortcuts dialog or a turn's right-click menu
 * wrote a coding to the turn behind it (driven on the bundled example, 2026-12-18c). Every
 * overlay's content now goes through `lib/keyboard-scope.ts::overlayKeyDown` in its
 * `components/ui` wrapper.
 *
 * Two halves, because the property has two halves:
 * - WHAT the wiring does, through real Radix for each of the six wrappers: a bare key reaches
 *   neither a `window` listener nor a React ancestor (React bubbles a portal's events through its
 *   React parents — `CodePanel`'s container, #1041); the caller's own `onKeyDown` still runs;
 *   nothing is cancelled; Escape and a key with Ctrl still leave; a key on the page still arrives.
 * - THAT every overlay is wired: a scan of `components/ui` fails a Radix `Content` that does not
 *   route through `overlayKeyDown`, unless it is listed below with the reason it takes no key.
 */
import '@testing-library/jest-dom/vitest'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { readFileSync } from 'node:fs'
import type { KeyboardEvent as ReactKeyboardEvent, ReactNode } from 'react'
import { sourceFiles, srcRel } from '@/test-support/source-tree'
import { stripComments } from '@/lib/strip-comments'
import { Popover, PopoverContent, PopoverTrigger } from './popover'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from './dialog'
import { AlertDialog, AlertDialogContent, AlertDialogDescription, AlertDialogTitle } from './alert-dialog'
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSub, DropdownMenuSubContent,
  DropdownMenuSubTrigger, DropdownMenuTrigger,
} from './dropdown-menu'
import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuTrigger } from './context-menu'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from './select'

type Own = (e: ReactKeyboardEvent) => void

/** Each overlay, open, with one control inside named "Inside"; `own` is the caller's handler. */
const OVERLAYS: Record<string, (own: Own) => ReactNode> = {
  popover: own => (
    <Popover open>
      <PopoverTrigger>Open</PopoverTrigger>
      <PopoverContent aria-label="A popover" onKeyDown={own}><button>Inside</button></PopoverContent>
    </Popover>
  ),
  dialog: own => (
    <Dialog open>
      <DialogContent onKeyDown={own}>
        <DialogTitle>A dialog</DialogTitle>
        <DialogDescription>Words.</DialogDescription>
        <button>Inside</button>
      </DialogContent>
    </Dialog>
  ),
  'alert dialog': own => (
    <AlertDialog open>
      <AlertDialogContent onKeyDown={own}>
        <AlertDialogTitle>An alert</AlertDialogTitle>
        <AlertDialogDescription>Words.</AlertDialogDescription>
        <button>Inside</button>
      </AlertDialogContent>
    </AlertDialog>
  ),
  'dropdown menu': own => (
    <DropdownMenu open modal={false}>
      <DropdownMenuTrigger>Open</DropdownMenuTrigger>
      <DropdownMenuContent onKeyDown={own}><DropdownMenuItem>Inside</DropdownMenuItem></DropdownMenuContent>
    </DropdownMenu>
  ),
  'select': own => (
    // The trigger shows the chosen value's words, so "Inside" must not be the one chosen.
    <Select open value="b">
      <SelectTrigger aria-label="A select"><SelectValue /></SelectTrigger>
      <SelectContent onKeyDown={own}>
        <SelectItem value="a">Inside</SelectItem>
        <SelectItem value="b">Another</SelectItem>
      </SelectContent>
    </Select>
  ),
}

/** The keys a page listener acts on: digits code, letters are verbs, arrows move a list. */
const BARE_KEYS = ['0', '1', '9', 'c', 'j', 's', 'n', '?', 'ArrowDown', 'ArrowRight', 'Tab']

const page = vi.fn()
const ancestor = vi.fn()
const onWindow = (e: KeyboardEvent) => page(e.key)

beforeAll(() => {
  // jsdom lacks what Radix Select calls on open.
  Element.prototype.scrollIntoView ??= () => {}
  Element.prototype.hasPointerCapture ??= () => false
  Element.prototype.releasePointerCapture ??= () => {}
})
afterEach(() => {
  cleanup()
  window.removeEventListener('keydown', onWindow)
  page.mockReset()
  ancestor.mockReset()
})

/** Render `overlay` under a React ancestor that listens, beside a control on the page. */
function show(overlay: ReactNode) {
  window.addEventListener('keydown', onWindow)
  render(
    <div onKeyDown={e => ancestor(e.key)}>
      <button>Page</button>
      {overlay}
    </div>,
  )
}

/** The element a key is pressed on: the focusable that holds the text "Inside". */
async function inside(): Promise<HTMLElement> {
  const text = await screen.findByText('Inside')
  return (text.closest('button, [role="menuitem"], [role="option"]') as HTMLElement | null) ?? text
}

describe('#2016 — a bare key pressed in an overlay stays in it', () => {
  for (const [name, overlay] of Object.entries(OVERLAYS)) {
    describe(name, () => {
      it('reaches neither the page’s window listener nor a React ancestor, and is not cancelled', async () => {
        const own = vi.fn()
        show(overlay(e => own(e.key)))
        const el = await inside()
        for (const key of BARE_KEYS) fireEvent.keyDown(el, { key })
        expect(page).not.toHaveBeenCalled()
        expect(ancestor).not.toHaveBeenCalled()
        // The caller's own handler still runs, for every key, before the stop.
        expect(own.mock.calls.map(c => c[0])).toEqual(BARE_KEYS)
        // Stopped, never cancelled: typing, scrolling and a menu's type-ahead keep working.
        expect(fireEvent.keyDown(el, { key: '0' })).toBe(true)
        expect(fireEvent.keyDown(el, { key: 'c' })).toBe(true)
      })

      it('a command still leaves (Ctrl, Cmd, Alt with a letter), and so does Escape', async () => {
        show(overlay(() => {}))
        const el = await inside()
        fireEvent.keyDown(el, { key: 'z', ctrlKey: true })
        fireEvent.keyDown(el, { key: 'k', metaKey: true })
        fireEvent.keyDown(el, { key: 'c', altKey: true })
        fireEvent.keyDown(el, { key: 'Escape' })
        expect(page.mock.calls.map(c => c[0])).toEqual(['z', 'k', 'c', 'Escape'])
      })

      it('POSITIVE CONTROL — the same key pressed on the page arrives', async () => {
        show(overlay(() => {}))
        await inside()
        fireEvent.keyDown(screen.getByText('Page'), { key: '0' })
        expect(page).toHaveBeenCalledWith('0')
        expect(ancestor).toHaveBeenCalledWith('0')
      })
    })
  }

  it('a right-click menu, opened as a person opens it', async () => {
    const own = vi.fn()
    show(
      <ContextMenu>
        <ContextMenuTrigger>A turn</ContextMenuTrigger>
        <ContextMenuContent onKeyDown={e => own(e.key)}><ContextMenuItem>Inside</ContextMenuItem></ContextMenuContent>
      </ContextMenu>,
    )
    fireEvent.contextMenu(screen.getByText('A turn'))
    const el = await inside()
    for (const key of BARE_KEYS) fireEvent.keyDown(el, { key })
    expect(page).not.toHaveBeenCalled()
    expect(ancestor).not.toHaveBeenCalled()
    expect(own).toHaveBeenCalledTimes(BARE_KEYS.length)
    fireEvent.keyDown(el, { key: 'z', ctrlKey: true })
    expect(page).toHaveBeenCalledWith('z')
  })

  it('a sub-menu is covered by its menu, whose React child it always is', async () => {
    show(
      <DropdownMenu open modal={false}>
        <DropdownMenuTrigger>Open</DropdownMenuTrigger>
        <DropdownMenuContent>
          <DropdownMenuSub open>
            <DropdownMenuSubTrigger>More</DropdownMenuSubTrigger>
            <DropdownMenuSubContent><DropdownMenuItem>Inside</DropdownMenuItem></DropdownMenuSubContent>
          </DropdownMenuSub>
        </DropdownMenuContent>
      </DropdownMenu>,
    )
    const el = await inside()
    for (const key of ['0', 'c']) fireEvent.keyDown(el, { key })
    expect(page).not.toHaveBeenCalled()
    expect(ancestor).not.toHaveBeenCalled()
  })
})

// ── Every overlay is wired ────────────────────────────────────────────────────────────────

/** A Radix `Content` in `components/ui` that takes no key, and so needs no wiring. */
const TAKES_NO_KEY: Record<string, string> = {
  TooltipPrimitive: 'a tooltip never holds focus',
  TabsPrimitive: 'a tab panel is part of the page, not an overlay over it',
}
const CONTENT_TAG = /<(\w+Primitive)\.Content\b/g
const WIRED = /\bonKeyDown=\{overlayKeyDown\(onKeyDown\)\}/
/** Where an opening tag ends: the first `>` outside `{…}` (an arrow function holds one). */
function openTagEnd(src: string, start: number): number {
  let depth = 0
  for (let i = start; i < src.length; i++) {
    const c = src[i]
    if (c === '{') depth++
    else if (c === '}') depth--
    else if (c === '>' && depth === 0) return i
  }
  return -1
}
function contentTags(src: string): { primitive: string; tag: string }[] {
  return [...src.matchAll(CONTENT_TAG)].map(m => ({ primitive: m[1], tag: src.slice(m.index, openTagEnd(src, m.index) + 1) }))
}

const WRAPPERS = ['popover', 'dialog', 'alert-dialog', 'dropdown-menu', 'context-menu', 'select']
  .map(n => `components/ui/${n}.tsx`)

describe('#2016 — every overlay in components/ui is wired', () => {
  it('each Radix Content routes its keys through overlayKeyDown, or is listed as taking none', () => {
    const files = sourceFiles({ ext: 'tsx', floor: 10, root: 'components/ui', sentinels: WRAPPERS })
    const wired: string[] = []
    const unwired: string[] = []
    for (const f of files) {
      for (const { primitive, tag } of contentTags(stripComments(readFileSync(f, 'utf8'), f))) {
        if (primitive in TAKES_NO_KEY) continue
        ;(WIRED.test(tag) ? wired : unwired).push(`${srcRel(f)} ${primitive}.Content`)
      }
    }
    expect(unwired).toEqual([])
    // Population self-check: the scan must SEE the six it exists for.
    expect(wired.map(w => w.split(' ')[0]).sort()).toEqual([...WRAPPERS].sort())
  })

  it('predicate falsifier — an unwired tag, and one whose arrow function holds a `>`', () => {
    const [plain] = contentTags('<PopoverPrimitive.Content ref={ref} {...props} />')
    expect(WIRED.test(plain.tag)).toBe(false)
    const [arrow] = contentTags('<DialogPrimitive.Content onClick={e => e.stopPropagation()} onKeyDown={overlayKeyDown(onKeyDown)}>')
    expect(WIRED.test(arrow.tag)).toBe(true)
  })
})
