/**
 * #2075 — a joint display taken off a Canvas is work lost: its constructs, quotes, fits and
 * conclusions exist only in the theme that held it (a chart or a quote is still in the project).
 * So the editor says when one has gone, and can put it back.
 *
 * It watches the DOCUMENT, not the bin: *Remove from canvas*, Backspace or Delete on a selected
 * display, a cut, typing over a selection that spans one — each is a transaction whose result
 * lacks a display its start had, and a new way to remove one is covered without being listed.
 *
 * Not a removal:
 * - a drag to another place in the section, which arrives re-keyed (#1670) in the same
 *   transaction with the same contents;
 * - the editor's own undo and redo, which are the researcher going back and forth on purpose.
 *
 * An Undo afterwards was chosen over a question first (the developer, 2026-12-22): a question
 * would cover the bin alone.
 *
 * - *Undo* puts the node back at its place, moved along with later edits. Never `editor.undo()`,
 *   which would take back whatever was typed since.
 * - The message goes when the editor closes: its *Undo* could reach nothing.
 * - The bin leaves the caret in the theme's text (`JointDisplayView.tsx`), where Ctrl+Z works.
 * - ⚠️ A new embed that holds work of its own takes this watcher too.
 */
import { Plugin, PluginKey, type EditorState, type Transaction } from '@tiptap/pm/state'
import { insertPoint } from '@tiptap/pm/transform'
import type { Node as PMNode } from '@tiptap/pm/model'
import type { EditorView } from '@tiptap/pm/view'

export interface RemovedDisplay {
  key: string
  node: PMNode
  /** Where it was, moved along with every edit made since. */
  pos: number
}

export interface DisplayRemovalHandlers {
  /** `undo` puts it back where it was; it does nothing once the display is there again. */
  onRemoved: (removed: RemovedDisplay, undo: () => void) => void
  /** It is back (undone here, or by the editor's own undo), or the editor has closed. */
  onSettled: (key: string) => void
}

/**
 * Set on the transaction that puts one back: the editor saves it AT ONCE. Pressing *Undo* blurs the
 * editor, and a blur saves the text WITHOUT the display; the usual 3 s wait after that is long
 * enough to close the window in, and what was just given back was gone for good (driven).
 */
export const DISPLAY_PUT_BACK = 'joint-display-put-back'

const pluginKey = new PluginKey<RemovedDisplay[]>('joint-display-removed')

function displaysIn(doc: PMNode, typeName: string): Map<string, { node: PMNode; pos: number }> {
  const found = new Map<string, { node: PMNode; pos: number }>()
  doc.descendants((node, pos) => {
    if (node.type.name === typeName && node.attrs.displayKey) found.set(node.attrs.displayKey as string, { node, pos })
  })
  return found
}

/** The displays this transaction took away for good. */
export function displaysRemovedBy(tr: Transaction, typeName: string): RemovedDisplay[] {
  if (!tr.docChanged || tr.getMeta('history$')) return []
  const before = displaysIn(tr.before, typeName)
  if (before.size === 0) return []
  const after = displaysIn(tr.doc, typeName)
  const contents = (node: PMNode) => JSON.stringify(node.attrs.display)
  const arrived = [...after].filter(([key]) => !before.has(key)).map(([, { node }]) => contents(node))
  return [...before]
    .filter(([key, { node }]) => !after.has(key) && !arrived.includes(contents(node)))
    .map(([key, { node, pos }]) => ({ key, node, pos: tr.mapping.map(pos) }))
}

/** Put it back at the nearest place a block may go. */
export function restoreDisplay(state: EditorState, key: string): Transaction | null {
  const removed = pluginKey.getState(state)?.find(r => r.key === key)
  if (!removed) return null
  const at = insertPoint(state.doc, Math.min(removed.pos, state.doc.content.size), removed.node.type)
  return state.tr.insert(at ?? state.doc.content.size, removed.node).setMeta(DISPLAY_PUT_BACK, true)
}

export function removedDisplaysPlugin(typeName: string, handlers: DisplayRemovalHandlers): Plugin<RemovedDisplay[]> {
  const undo = (view: EditorView, key: string) => () => {
    if (view.isDestroyed) return
    const tr = restoreDisplay(view.state, key)
    if (tr) view.dispatch(tr.scrollIntoView())
  }
  return new Plugin<RemovedDisplay[]>({
    key: pluginKey,
    state: {
      init: () => [],
      apply(tr, removed) {
        if (!tr.docChanged) return removed
        const gone = displaysRemovedBy(tr, typeName)
        if (removed.length === 0) return gone
        const present = displaysIn(tr.doc, typeName)
        return [...removed.filter(r => !present.has(r.key)).map(r => ({ ...r, pos: tr.mapping.map(r.pos) })), ...gone]
      },
    },
    view: view => ({
      update(_view, prev) {
        const was = pluginKey.getState(prev) ?? []
        const now = pluginKey.getState(view.state) ?? []
        if (was === now) return
        for (const r of was) if (!now.some(n => n.key === r.key)) handlers.onSettled(r.key)
        for (const r of now) if (!was.some(w => w.key === r.key)) handlers.onRemoved(r, undo(view, r.key))
      },
      destroy() {
        for (const r of pluginKey.getState(view.state) ?? []) handlers.onSettled(r.key)
      },
    }),
  })
}
