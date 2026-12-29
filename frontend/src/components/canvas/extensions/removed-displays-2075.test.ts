/**
 * #2075 — a joint display taken off a Canvas is said, and can be put back.
 *
 * A headless Tiptap editor with the canvas's real display node (its view stripped). Its words and
 * the bin's focus are `JointDisplayView.removal-2075.test.tsx`'s; this holds the watcher: every way
 * out is seen, and a move, an undo and a redo are not taken for one.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Editor, type AnyExtension, type JSONContent } from '@tiptap/core'
import StarterKit from '@tiptap/starter-kit'
import { NodeSelection, TextSelection } from '@tiptap/pm/state'
import { ChartEmbed, JointDisplay } from './index'
import { rekeyArrivingDisplays } from './joint-display'

const onRemoved = vi.fn()
const onSettled = vi.fn()
let editor: Editor | null = null
afterEach(() => { editor?.destroy(); editor = null; vi.clearAllMocks() })

const p = (text: string): JSONContent => ({ type: 'paragraph', content: [{ type: 'text', text }] })
const display = (key: string, title = 'Training'): JSONContent =>
  ({ type: 'joint-display', attrs: { displayKey: key, display: { title, rows: [{ construct: title, implication: 'Written here' }] } } })
const chart: JSONContent = { type: 'chart-embed', attrs: { materialId: 1, title: 'Chart' } }

function make(...content: JSONContent[]): Editor {
  const bare = (ext: unknown) => (ext as AnyExtension).extend({ addNodeView: () => null })
  editor = new Editor({
    element: document.createElement('div'),
    extensions: [
      StarterKit.configure({ heading: false, codeBlock: false, code: false, link: false, trailingNode: false }),
      bare(ChartEmbed), bare(JointDisplay.configure({ removal: { onRemoved, onSettled } })),
    ],
    content: { type: 'doc', content },
  })
  return editor
}

const at = (ed: Editor, key: string) => {
  let pos = -1
  ed.state.doc.descendants((n, here) => { if (n.attrs.displayKey === key) pos = here })
  return pos
}
const select = (ed: Editor, key: string) => ed.view.dispatch(ed.state.tr.setSelection(NodeSelection.create(ed.state.doc, at(ed, key))))
const shape = (ed: Editor) => {
  const out: string[] = []
  ed.state.doc.forEach(n => { out.push(n.type.name === 'paragraph' ? n.textContent : n.attrs.displayKey ?? n.type.name) })
  return out
}
const removedKeys = () => onRemoved.mock.calls.map(([r]) => r.key)
const undoLast = () => (onRemoved.mock.calls[onRemoved.mock.calls.length - 1][1] as () => void)()

describe('#2075 — every way a display leaves is seen', () => {
  it.each<[string, (ed: Editor) => void]>([
    ['the selected display deleted', ed => { select(ed, 'a'); ed.commands.deleteSelection() }],
    ['a selection that spans it typed over', ed => {
      ed.view.dispatch(ed.state.tr.setSelection(TextSelection.create(ed.state.doc, 3, ed.state.doc.content.size - 2)))
      ed.view.dispatch(ed.state.tr.insertText('X'))
    }],
    ['the whole section replaced', ed => { ed.commands.selectAll(); ed.commands.deleteSelection() }],
  ])('%s: said once, and undone whole', (_how, remove) => {
    const ed = make(p('Before'), display('a'), p('After'))
    const whole = ed.getJSON().content!.find(n => n.type === 'joint-display')
    remove(ed)
    expect(at(ed, 'a')).toBe(-1)
    expect(removedKeys()).toEqual(['a'])
    undoLast()
    expect(ed.getJSON().content!.find(n => n.type === 'joint-display')).toEqual(whole)
    expect(onSettled).toHaveBeenCalledExactlyOnceWith('a')
  })

  it('two at once are two messages', () => {
    const ed = make(display('a', 'One'), display('b', 'Two'), p('After'))
    ed.commands.selectAll(); ed.commands.deleteSelection()
    expect(removedKeys().sort()).toEqual(['a', 'b'])
  })
})

describe('Undo', () => {
  it('puts it where it was after more has been written, and keeps what was written', () => {
    const ed = make(p('Before'), display('a'), p('After'))
    select(ed, 'a'); ed.commands.deleteSelection()
    ed.view.dispatch(ed.state.tr.insertText('Longer. ', 1))
    undoLast()
    expect(shape(ed)).toEqual(['Longer. Before', 'a', 'After'])
  })

  it('does nothing once the editor’s own undo has brought it back', () => {
    const ed = make(p('Before'), display('a'), p('After'))
    select(ed, 'a'); ed.commands.deleteSelection()
    ed.commands.undo()
    expect(onSettled).toHaveBeenCalledExactlyOnceWith('a')
    undoLast()
    expect(shape(ed)).toEqual(['Before', 'a', 'After'])
  })
})

describe('what is no removal', () => {
  it('a move within the section, which arrives under a new key', () => {
    const ed = make(p('Before'), display('a'), p('After'))
    const from = at(ed, 'a'), { nodeSize } = ed.state.doc.nodeAt(from)!
    const slice = rekeyArrivingDisplays(ed.state.doc.slice(from, from + nodeSize), () => 'moved')
    ed.view.dispatch(ed.state.tr.delete(from, from + nodeSize).insert(0, slice.content))
    expect(shape(ed)).toEqual(['moved', 'Before', 'After'])
    expect(onRemoved).not.toHaveBeenCalled()
  })

  it('the editor’s undo of adding one, an edit to one, and a chart removed', () => {
    const ed = make(p('Before'), chart)
    ed.commands.insertContentAt(0, display('a'))
    ed.commands.updateAttributes('joint-display', { display: { title: 'Changed', rows: [] } })
    ed.commands.undo()
    expect(at(ed, 'a')).toBe(-1)
    ed.commands.selectAll(); ed.commands.deleteSelection()
    expect(onRemoved).not.toHaveBeenCalled()
  })
})

it('closing the editor takes the message away: its Undo could reach nothing', () => {
  const ed = make(p('Before'), display('a'))
  select(ed, 'a'); ed.commands.deleteSelection()
  ed.destroy()
  expect(onSettled).toHaveBeenCalledExactlyOnceWith('a')
  expect(undoLast).not.toThrow()
})
