/**
 * #2128, #2133 — an open section takes its quotes from the server: what they say, and the line
 * that says where they are from.
 *
 * Both are the server's to say (`backend/app/services/canvas_quote_sources.py`): the words follow a
 * corrected turn, passage, clip label or answer, and the line follows the name of the conversation,
 * document, observation or dataset. An editor reads its content once, when it opens, so a change
 * made since would stay off the screen until the page is opened again. When the Canvas is read
 * again, this puts the changes in, and nothing else: what is being typed, the selection and Ctrl+Z
 * are left alone, and it is no change to save.
 */
import type { EditorState, Transaction } from '@tiptap/pm/state'

type Attrs = Record<string, unknown>
interface Said { displayText: unknown; sourceContext: unknown }

const EXCERPT_EMBED = 'excerpt-embed'
const JOINT_DISPLAY = 'joint-display'

/** The same quote in two copies of a section. */
const whichQuote = (a: Attrs): string =>
  JSON.stringify([a.excerptId, a.displayText ?? '', a.conversationId ?? null, a.observationId ?? null])

const isObject = (value: unknown): value is Attrs =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
const objects = (value: unknown): Attrs[] => (Array.isArray(value) ? value.filter(isObject) : [])

/** What the server's copy of a section says of its quotes, a joint display's pins too. */
class ServerQuotes {
  private exact = new Map<string, Said>()
  private byId = new Map<number, Said[]>()

  constructor(content: unknown) {
    this.walk(content)
  }

  get size() { return this.exact.size }

  private walk(node: unknown) {
    if (!isObject(node)) return
    const attrs = isObject(node.attrs) ? node.attrs : {}
    if (node.type === EXCERPT_EMBED) this.note(attrs)
    if (node.type === JOINT_DISPLAY && isObject(attrs.display)) {
      objects(attrs.display.rows).forEach(row => objects(row.pins).forEach(pin => this.note(pin)))
    }
    if (Array.isArray(node.content)) node.content.forEach(child => this.walk(child))
  }

  private note(quote: Attrs) {
    // One whose quote a withdrawal removed has no id, and two of them look the same.
    if (typeof quote.excerptId !== 'number') return
    const said = { displayText: quote.displayText, sourceContext: quote.sourceContext }
    const key = whichQuote(quote)
    if (this.exact.has(key)) return
    this.exact.set(key, said)
    this.byId.set(quote.excerptId, [...(this.byId.get(quote.excerptId) ?? []), said])
  }

  /** The quote as the server has it, or the same object when there is nothing to change. */
  take<T extends Attrs>(quote: T): T {
    if (typeof quote.excerptId !== 'number') return quote
    // Its words changed since: then the server has one wording of it, and not this one. With two,
    // one of them is from before its id was another quote's, and nothing says which this is.
    const others = this.byId.get(quote.excerptId) ?? []
    const said = this.exact.get(whichQuote(quote)) ?? (others.length === 1 ? others[0] : undefined)
    if (!said || (said.displayText === quote.displayText && said.sourceContext === quote.sourceContext)) return quote
    return { ...quote, ...said }
  }
}

function displayWith(display: Attrs, server: ServerQuotes): Attrs {
  let changed = false
  const rows = (Array.isArray(display.rows) ? display.rows : []).map((row: unknown) => {
    if (!isObject(row) || !Array.isArray(row.pins)) return row
    const pins = row.pins.map((pin: unknown) => (isObject(pin) ? server.take(pin) : pin))
    if (pins.every((pin, i) => pin === (row.pins as unknown[])[i])) return row
    changed = true
    return { ...row, pins }
  })
  return changed ? { ...display, rows } : display
}

/** The change that brings an open section's quotes up to `content`, or null for none. */
export function takeQuotes(state: EditorState, content: unknown): Transaction | null {
  const server = new ServerQuotes(content)
  if (server.size === 0) return null
  const tr = state.tr
  state.doc.descendants((node, pos) => {
    if (node.type.name === EXCERPT_EMBED) {
      const taken = server.take(node.attrs)
      for (const attr of ['displayText', 'sourceContext']) {
        if (taken[attr] !== node.attrs[attr]) tr.setNodeAttribute(pos, attr, taken[attr])
      }
    } else if (node.type.name === JOINT_DISPLAY && isObject(node.attrs.display)) {
      const display = displayWith(node.attrs.display, server)
      if (display !== node.attrs.display) tr.setNodeAttribute(pos, 'display', display)
    }
  })
  if (!tr.docChanged) return null
  // Tiptap's own mark for "no update to report", so no save waits on it.
  return tr.setMeta('addToHistory', false).setMeta('preventUpdate', true)
}
