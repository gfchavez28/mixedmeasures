/**
 * #2234 — a menu is never taller than the room it has, and scrolls.
 *
 * Measured at 640×360: a clip's menu ran from 0 to 476 px, its last four items below the window (*Delete Clip*
 * among them), a heading's from 169 to 389. The limit is in the two shared parts, for the menu and its sub-menu,
 * where only the conversation's own menu had it. jsdom computes no layout, so this holds the TECHNIQUE: what
 * each content element carries once its classes are merged, and that no caller takes it away. Re-drive at
 * 640×360 after touching either part.
 */
import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { readFileSync } from 'node:fs'
import { afterEach, describe, expect, it } from 'vitest'
import { sourceFiles, srcRel } from '@/test-support/source-tree'
import { stripComments } from '@/lib/strip-comments'
import * as Context from './context-menu'
import * as Dropdown from './dropdown-menu'

afterEach(cleanup)

const holds = (menu: Element, kind: 'context' | 'dropdown') => {
  expect(menu).toHaveClass(`max-h-[var(--radix-${kind}-menu-content-available-height)]`, 'overflow-y-auto', 'overflow-x-hidden')
  expect(menu).not.toHaveClass('overflow-hidden')
}

describe('#2234 — a menu fits the window', () => {
  it('a right-click menu and its sub-menu', async () => {
    render(
      <Context.ContextMenu>
        <Context.ContextMenuTrigger>Row</Context.ContextMenuTrigger>
        <Context.ContextMenuContent className="w-60">
          <Context.ContextMenuSub open>
            <Context.ContextMenuSubTrigger>More</Context.ContextMenuSubTrigger>
            <Context.ContextMenuSubContent className="p-2"><Context.ContextMenuItem>Deep</Context.ContextMenuItem></Context.ContextMenuSubContent>
          </Context.ContextMenuSub>
        </Context.ContextMenuContent>
      </Context.ContextMenu>,
    )
    fireEvent.contextMenu(screen.getByText('Row'))
    const menus = await screen.findAllByRole('menu')
    expect(menus).toHaveLength(2)
    for (const menu of menus) holds(menu, 'context')
  })

  it('a button’s menu and its sub-menu', async () => {
    render(
      <Dropdown.DropdownMenu open>
        <Dropdown.DropdownMenuTrigger>Open</Dropdown.DropdownMenuTrigger>
        <Dropdown.DropdownMenuContent align="end">
          <Dropdown.DropdownMenuSub open>
            <Dropdown.DropdownMenuSubTrigger>More</Dropdown.DropdownMenuSubTrigger>
            <Dropdown.DropdownMenuSubContent><Dropdown.DropdownMenuItem>Deep</Dropdown.DropdownMenuItem></Dropdown.DropdownMenuSubContent>
          </Dropdown.DropdownMenuSub>
        </Dropdown.DropdownMenuContent>
      </Dropdown.DropdownMenu>,
    )
    const menus = await screen.findAllByRole('menu')
    expect(menus).toHaveLength(2)
    for (const menu of menus) holds(menu, 'dropdown')
  })

  it('a caller may make a menu shorter, never without a scroll, and never unlimited', () => {
    const seen: string[] = []
    for (const f of sourceFiles({ ext: 'tsx', floor: 300 })) {
      const raw = readFileSync(f, 'utf8')
      if (!/<(Context|Dropdown)Menu(Sub)?Content/.test(raw) || srcRel(f).startsWith('components/ui/')) continue
      for (const [, classes] of stripComments(raw, f).matchAll(/<(?:Context|Dropdown)Menu(?:Sub)?Content\b[^>]*?className="([^"]*)"/g)) {
        seen.push(classes)
        expect(classes, srcRel(f)).not.toMatch(/\bmax-h-(none|full|screen)\b|\boverflow-(y-)?(hidden|visible)\b/)
      }
    }
    expect(seen.length, 'the scan sees the callers that pass classes').toBeGreaterThanOrEqual(8)
  })
})
