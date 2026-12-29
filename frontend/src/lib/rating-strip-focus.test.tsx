/**
 * #2224 — a scale opened from a row's menu has the keyboard once the menu has gone.
 *
 * Driven in Chrome before the fix, on all four coding pages: right-click › *Rate “Ten”…* opened the scale,
 * Radix gave the keyboard back to the list a moment later, and 7 went to the page (1 applied code 1). The
 * same from *Apply Code* with a code that has a scale. The first case below is the falsifier: without the
 * helper real Radix does take the keyboard away here too, so the second is not passing on its own.
 */
import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { readFileSync } from 'node:fs'
import { useState } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import MagnitudeStrip from '@/components/MagnitudeStrip'
import { useRowMenuKeyboard } from '@/hooks/useRowMenuKeyboard'
import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuTrigger } from '@/components/ui/context-menu'
import { sourceFiles, srcRel } from '@/test-support/source-tree'
import { stripComments } from './strip-comments'
import { keyboardToOpenScale } from './rating-strip-focus'

afterEach(cleanup)

/** A coding page's shape: a list that has the keyboard, a row with a menu, the scale below. */
function Page({ handBack, openAtFirst = false, max = 10 }: { handBack?: (e: Event) => void; openAtFirst?: boolean; max?: number }) {
  const [open, setOpen] = useState(openAtFirst)
  return (
    <>
      <div role="listbox" tabIndex={0} aria-label="Transcript">
        <ContextMenu>
          <ContextMenuTrigger><div role="option" aria-selected>A turn</div></ContextMenuTrigger>
          <ContextMenuContent onCloseAutoFocus={handBack}>
            <ContextMenuItem onClick={() => setOpen(true)}>Rate “Ten”…</ContextMenuItem>
            <ContextMenuItem>Copy Text</ContextMenuItem>
          </ContextMenuContent>
        </ContextMenu>
      </div>
      {open && <MagnitudeStrip codeName="Ten" scale={{ min: 0, max, step: 1, anchors: [] }} value={null} onCommit={vi.fn()} onSkip={vi.fn()} />}
    </>
  )
}
/** Opens the row's menu as a right-click does (the list takes the keyboard first), chooses, waits for it to go. */
async function choose(item: string | null) {
  screen.getByRole('listbox').focus()
  fireEvent.contextMenu(screen.getByText('A turn'))
  const menu = await screen.findByRole('menu')
  if (item) fireEvent.click(screen.getByRole('menuitem', { name: item }))
  else fireEvent.keyDown(menu, { key: 'Escape' })
  await waitFor(() => expect(screen.queryByRole('menu')).toBeNull())
  await new Promise(r => setTimeout(r, 20))   // Radix hands the keyboard back a tick after the menu has gone
}

describe('#2224 — the keyboard after a row’s menu closes', () => {
  it('FALSIFIER — left to Radix, the scale opens and the list has the keyboard', async () => {
    render(<Page />)
    await choose('Rate “Ten”…')
    expect(screen.getByTestId('magnitude-strip')).toBeInTheDocument()
    expect(screen.getByRole('listbox')).toHaveFocus()
  })

  it('🔴 the scale has it: its row of numbers, or its box on a fine scale', async () => {
    render(<Page handBack={keyboardToOpenScale} />)
    await choose('Rate “Ten”…')
    expect(screen.getByRole('radiogroup')).toHaveFocus()
    cleanup()
    render(<Page handBack={keyboardToOpenScale} max={500} />)
    await choose('Rate “Ten”…')
    expect(screen.getByRole('spinbutton')).toHaveFocus()
  })

  it('a scale that was open already gets it back from any other item, and from Escape', async () => {
    for (const item of ['Copy Text', null]) {
      render(<Page handBack={keyboardToOpenScale} openAtFirst />)
      await choose(item)
      expect(screen.getByRole('radiogroup'), item ?? 'Escape').toHaveFocus()
      cleanup()
    }
  })

  it('with no scale open the list gets it, as before', async () => {
    render(<Page handBack={keyboardToOpenScale} />)
    await choose('Copy Text')
    expect(screen.getByRole('listbox')).toHaveFocus()
  })
})

/**
 * #2257, found driving #2224: an item that opens an editor IN the row lost the keyboard to the closing menu. A
 * document's box saves as it is left, so it shut at once; and with a scale open the hand-over above would have
 * sent the next digit of the new words to the scale. `whenClosed` runs the item's act once the menu has let go.
 */
describe('#2257 — an editor opened from a row’s menu has the keyboard (useRowMenuKeyboard)', () => {
  function Row({ wait, scaleOpen }: { wait: boolean; scaleOpen: boolean }) {
    const [editing, setEditing] = useState(false)
    const { whenClosed, onCloseAutoFocus } = useRowMenuKeyboard()
    const start = () => setEditing(true)
    return (
      <>
        <div role="listbox" tabIndex={0} aria-label="Transcript">
          <ContextMenu>
            <ContextMenuTrigger>
              <div role="option" aria-selected>{editing ? <input autoFocus aria-label="Words" onBlur={() => setEditing(false)} /> : 'A turn'}</div>
            </ContextMenuTrigger>
            <ContextMenuContent onCloseAutoFocus={onCloseAutoFocus}>
              <ContextMenuItem onClick={wait ? () => whenClosed(start) : start}>Edit Text</ContextMenuItem>
              <ContextMenuItem>Copy Text</ContextMenuItem>
            </ContextMenuContent>
          </ContextMenu>
        </div>
        {scaleOpen && <MagnitudeStrip codeName="Ten" scale={{ min: 0, max: 10, step: 1, anchors: [] }} value={null} onCommit={vi.fn()} onSkip={vi.fn()} />}
      </>
    )
  }

  it('FALSIFIER — started on the click, the box is shut again', async () => {
    render(<Row wait={false} scaleOpen={false} />)
    await choose('Edit Text')
    expect(screen.queryByLabelText('Words')).toBeNull()
  })

  it('🔴 started when the menu has gone, it is open and has the keyboard, a scale open or not', async () => {
    for (const scaleOpen of [false, true]) {
      render(<Row wait scaleOpen={scaleOpen} />)
      await choose('Edit Text')
      expect(screen.getByLabelText('Words')).toHaveFocus()
      cleanup()
    }
  })

  it('it runs once: the next item chosen hands the keyboard to the scale', async () => {
    render(<Row wait scaleOpen />)
    await choose('Edit Text')
    fireEvent.blur(screen.getByLabelText('Words'))
    await choose('Copy Text')
    expect(screen.queryByLabelText('Words')).toBeNull()
    expect(screen.getByRole('radiogroup')).toHaveFocus()
  })
})

describe('#2224 — every row menu that shares a page with the scale hands over', () => {
  it('each ContextMenuContent in the four coding pages’ menus', () => {
    const files = sourceFiles({ ext: 'tsx', floor: 300 })
    const pages = files.filter(f => readFileSync(f, 'utf8').includes('const [ratingTarget, setRatingTarget]'))
    expect(pages.map(srcRel).sort()).toEqual(['pages/CodingWorkbench.tsx', 'pages/DocumentCodingWorkbench.tsx',
      'pages/ObservationWorkbench.tsx', 'pages/TextCodingView.tsx'])
    // The menu is in the page, or in a component that is handed the page's `onRateCode`.
    const menus = files.filter(f => {
      const raw = readFileSync(f, 'utf8')
      return raw.includes('<ContextMenuContent') && (pages.includes(f) || raw.includes('onRateCode'))
    })
    const counts: Record<string, number> = {}
    for (const f of menus) {
      const tags = [...stripComments(readFileSync(f, 'utf8'), f).matchAll(/<ContextMenuContent\b[^>]*>/g)].map(m => m[0])
      counts[srcRel(f)] = tags.length
      for (const tag of tags) expect(tag, srcRel(f)).toMatch(/onCloseAutoFocus=\{(keyboardToOpenScale|menuKeyboard\.onCloseAutoFocus)\}/)
    }
    // The document's second menu is a picture's.
    expect(counts).toEqual({ 'components/SegmentRow.tsx': 1, 'components/TextCodingContextMenu.tsx': 1,
      'pages/DocumentCodingWorkbench.tsx': 2, 'pages/ObservationWorkbench.tsx': 1 })
  })
})
