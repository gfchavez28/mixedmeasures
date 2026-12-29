/**
 * #2075 — the bin on a joint display, in the real theme editor: the message with its Undo, and the
 * caret in the theme's text, where Ctrl+Z works. The watcher's own cases are in
 * `removed-displays-2075.test.ts`.
 */
import '@testing-library/jest-dom/vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, expect, it, vi } from 'vitest'

const toast = vi.hoisted(() => Object.assign(vi.fn(), { dismiss: vi.fn(), error: vi.fn() }))
vi.mock('sonner', () => ({ toast }))
vi.mock('@/layouts/ProjectLayout', () => ({ useProjectLayout: () => ({ projectId: '1', project: null, isCompact: false }) }))
vi.mock('@/lib/auth-context', () => ({ useAuth: () => ({ user: { id: 1, username: 'Ana' } }) }))
vi.mock('@/hooks/useCoders', () => ({ useCoders: () => ({ coderMap: new Map() }), useMachineCoderIds: () => new Set() }))
vi.mock('@/hooks/useBlindMode', () => ({ useBlindMode: () => ({ blind: false, withholding: false, settled: true }) }))

import ThemeEditor from '../ThemeEditor'

const rect = { x: 0, y: 0, top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0, toJSON() {} }
for (const P of [Range.prototype, Element.prototype] as unknown as Record<string, unknown>[]) {
  if (!P.getClientRects) P.getClientRects = () => [] as unknown as DOMRectList
  if (!P.getBoundingClientRect) P.getBoundingClientRect = () => rect
}
if (!document.elementFromPoint) (document as unknown as Record<string, unknown>).elementFromPoint = () => null

afterEach(() => { cleanup(); vi.clearAllMocks() })

const settle = () => act(async () => { await new Promise(r => setTimeout(r, 60)) })
const figure = () => screen.queryByRole('figure', { name: /^Joint display/ })

it.each([['Training by group', 'Removed the joint display “Training by group”.'], ['', 'Removed the joint display.']])(
  'titled “%s”: says it went, that its contents were only here, and puts it back', async (title, said) => {
    const onUpdate = vi.fn()
    render(
      <QueryClientProvider client={new QueryClient()}>
        <ThemeEditor onUpdate={onUpdate} onSlashCommand={() => {}} content={{ type: 'doc', content: [
          { type: 'paragraph', content: [{ type: 'text', text: 'Prose.' }] },
          { type: 'joint-display', attrs: { displayKey: 'k1', display: { title, rows: [] } } },
        ] }} />
      </QueryClientProvider>,
    )
    await settle()
    const bin = screen.getByRole('button', { name: `Remove from canvas, Joint display: ${title || 'Joint display'}` })
    bin.focus()
    fireEvent.click(bin)
    await settle()
    expect(figure()).toBeNull()
    expect(toast).toHaveBeenCalledTimes(1)
    const [message, options] = toast.mock.calls[0]
    expect(message).toBe(said)
    expect(options.description).toBe('What was written in it was kept only here.')
    expect(options.action.label).toBe('Undo')
    expect(document.activeElement).toHaveClass('ProseMirror')

    // Saved at once, not after the usual 3 s: a window closed in between lost what was given back.
    onUpdate.mockClear()
    act(() => { options.action.onClick() })
    expect(onUpdate).toHaveBeenCalledTimes(1)
    expect(JSON.stringify(onUpdate.mock.calls[0][0])).toContain('"joint-display"')
    await settle()
    expect(figure()).toBeInTheDocument()
    expect(toast.dismiss).toHaveBeenCalledWith(options.id)
  },
)
