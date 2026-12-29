/**
 * #2128 — a source renamed while its Canvas is open: the line under its quotes takes the new name,
 * and nothing the researcher is doing is touched.
 *
 * Mounted with the REAL editor (Tiptap in jsdom), as #1815's test is. The server's half, which
 * decides the line, is `backend/tests/test_canvas_quote_sources_2128.py`.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import '@testing-library/jest-dom/vitest'
import { act, render, screen } from '@testing-library/react'
import { createRef, type MutableRefObject } from 'react'
import { MemoryRouter } from 'react-router'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { Editor } from '@tiptap/core'
import ThemeEditor, { type InsertNodeHandle } from './ThemeEditor'

vi.mock('@/layouts/ProjectLayout', () => ({
  useProjectLayout: () => ({ projectId: '1', project: null, isCompact: false }),
}))
// The display's own view asks the server for its numbers; only its node matters here.
vi.mock('./extensions/JointDisplayView', async () => {
  const { NodeViewWrapper } = await import('@tiptap/react')
  return { default: () => <NodeViewWrapper>display</NodeViewWrapper> }
})

// ProseMirror measures the DOM; jsdom has none of these.
const rect = { x: 0, y: 0, top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0, toJSON() {} }
for (const P of [Range.prototype, Element.prototype] as unknown as Record<string, unknown>[]) {
  if (!(P as { getClientRects?: unknown }).getClientRects) P.getClientRects = () => [] as unknown as DOMRectList
  if (!(P as { getBoundingClientRect?: unknown }).getBoundingClientRect) P.getBoundingClientRect = () => rect
}
if (!document.elementFromPoint) (document as unknown as Record<string, unknown>).elementFromPoint = () => null

const OLD = 'Exit - Zelenka', NEW = 'Exit - E201'
const quote = (line: string, over: Record<string, unknown> = {}) => ({
  excerptId: 7, displayText: 'They pay me little.', sourceContext: line, conversationId: 3,
  observationId: null, materialTag: null, tagNote: null, ...over,
})
const section = (line: string) => ({
  type: 'doc',
  content: [
    { type: 'paragraph', content: [{ type: 'text', text: 'Prose.' }] },
    { type: 'excerpt-embed', attrs: quote(line) },
    { type: 'joint-display', attrs: { displayKey: 'k', figureEpoch: 3, display: {
      title: 'Pay', rows: [{ key: 'a', pins: [] }, { key: 'b', pins: [quote(line, { group: 'All' })] }] } } },
    { type: 'paragraph' },
  ],
})

async function open(content = section(OLD)) {
  const onUpdate = vi.fn<(json: Record<string, unknown>) => void>()
  const onContentChange = vi.fn()
  const ref = createRef<InsertNodeHandle | null>() as MutableRefObject<InsertNodeHandle | null>
  const client = new QueryClient()
  const draw = (c: ReturnType<typeof section>) => (
    <MemoryRouter>
      <QueryClientProvider client={client}>
        <ThemeEditor content={c} onUpdate={onUpdate} onSlashCommand={() => {}} insertNodeRef={ref}
          onContentChange={onContentChange} />
      </QueryClientProvider>
    </MemoryRouter>
  )
  const view = render(draw(content))
  await act(async () => { await new Promise(r => setTimeout(r, 50)) })
  const editor = (document.querySelector('.ProseMirror') as unknown as { editor: Editor }).editor
  vi.useFakeTimers()
  onUpdate.mockClear()
  onContentChange.mockClear()
  return { editor, onUpdate, onContentChange, readAgain: (c: ReturnType<typeof section>) => act(() => { view.rerender(draw(c)) }) }
}

const linesOf = (editor: Editor) => {
  const [, embed, display] = editor.getJSON().content as { attrs: Record<string, unknown> }[]
  return [embed.attrs.sourceContext,
    (display.attrs.display as { rows: { pins: { sourceContext: string }[] }[] }).rows[1].pins[0].sourceContext]
}

afterEach(() => { vi.useRealTimers() })

describe('#2128 — an open section takes a renamed source', () => {
  it('in a quote and in a joint display, on the screen, with nothing to save', async () => {
    const { editor, onUpdate, onContentChange, readAgain } = await open()
    expect(linesOf(editor)).toEqual([OLD, OLD])
    expect(screen.getByText(OLD)).toBeInTheDocument()
    await readAgain(section(NEW))
    expect(linesOf(editor)).toEqual([NEW, NEW])
    expect(screen.getByText(NEW)).toBeInTheDocument()
    expect(screen.queryByText(OLD)).toBeNull()
    act(() => { vi.advanceTimersByTime(60_000) })
    expect(onUpdate).not.toHaveBeenCalled()
    expect(onContentChange).not.toHaveBeenCalled()
  })

  it('what is being typed stays, with its waiting save, the caret and Ctrl+Z', async () => {
    const { editor, onUpdate, readAgain } = await open()
    act(() => { editor.chain().setTextSelection(1).insertContent('New ').run() })
    const caret = editor.state.selection.from
    await readAgain(section(NEW))
    expect(editor.getText()).toContain('New Prose.')
    expect(editor.state.selection.from).toBe(caret)
    act(() => { vi.advanceTimersByTime(60_000) })
    expect(onUpdate).toHaveBeenCalledTimes(1)
    expect(JSON.stringify(onUpdate.mock.calls[0][0])).not.toContain(OLD)
    act(() => { editor.commands.undo() })
    expect(editor.getText()).not.toContain('New Prose.')
    expect(linesOf(editor)).toEqual([NEW, NEW])      // Ctrl+Z takes back the typing alone
  })

  it('a selected quote stays selected', async () => {
    const { editor, readAgain } = await open()
    act(() => { editor.commands.setNodeSelection(8) })
    expect(editor.isActive('excerpt-embed')).toBe(true)      // the control
    await readAgain(section(NEW))
    expect(editor.isActive('excerpt-embed')).toBe(true)
  })

  it('takes the line alone, and only for the same quote', async () => {
    const { editor, readAgain } = await open()
    const other = section(NEW)
    other.content[0] = { type: 'paragraph', content: [{ type: 'text', text: 'Written elsewhere.' }] }
    other.content[1] = { type: 'excerpt-embed', attrs: quote(NEW, { excerptId: 8 }) }
    await readAgain(other)
    expect(editor.getText()).toContain('Prose.')
    expect(editor.getText()).not.toContain('Written elsewhere.')
    expect(linesOf(editor)[1]).toBe(NEW)             // the pin is quote 7: its line reaches both
    const none = section(NEW)
    none.content.splice(1, 2, { type: 'excerpt-embed', attrs: quote('Another', { excerptId: 8 }) })
    await readAgain(none as ReturnType<typeof section>)
    expect(linesOf(editor)).toEqual([NEW, NEW])
  })

  it('#2133 — a corrected line, in a quote and in a joint display, with nothing to save', async () => {
    const corrected = (text: string) => {
      const s = section(OLD)
      s.content[1] = { type: 'excerpt-embed', attrs: quote(OLD, { displayText: text }) }
      s.content[2] = { type: 'joint-display', attrs: { displayKey: 'k', figureEpoch: 3, display: {
        title: 'Pay', rows: [{ key: 'a', pins: [] }, { key: 'b', pins: [quote(OLD, { displayText: text })] }] } } }
      return s
    }
    const { editor, onUpdate, readAgain } = await open()
    await readAgain(corrected('They pay me eighteen dollars.'))
    expect(screen.getByText('They pay me eighteen dollars.')).toBeInTheDocument()
    expect(JSON.stringify(editor.getJSON())).not.toContain('They pay me little.')
    act(() => { vi.advanceTimersByTime(60_000) })
    expect(onUpdate).not.toHaveBeenCalled()
  })

  it('#2133 — with two wordings under one id, nothing says which one a third is', async () => {
    const { editor, readAgain } = await open()
    const two = section(NEW)
    two.content[1] = { type: 'excerpt-embed', attrs: quote(NEW, { displayText: 'One.' }) }
    two.content[2] = { type: 'excerpt-embed', attrs: quote(NEW, { displayText: 'Two.' }) }
    await readAgain(two)
    expect(JSON.stringify(editor.getJSON())).toContain('They pay me little.')
    expect(linesOf(editor)).toEqual([OLD, OLD])
  })

  it('a quote with no id is left alone: a withdrawal blanked it, and two look the same', async () => {
    const blank = (line: string) => {
      const s = section(OLD)
      s.content[1] = { type: 'excerpt-embed', attrs: quote(line, { excerptId: null }) }
      return s
    }
    const { editor, readAgain } = await open(blank('A'))
    await readAgain(blank('B'))
    expect(linesOf(editor)[0]).toBe('A')
  })
})
