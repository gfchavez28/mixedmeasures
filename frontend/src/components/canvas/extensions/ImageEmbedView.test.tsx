/**
 * #2209 — the name of a Canvas picture goes into an address, so it is checked first.
 *
 * It is whatever the section or a project file says. `../export-project` made the page ask for a whole
 * project export as if it were a picture, and the audit trail said that somebody had exported the project.
 * The Word export's half is `backend/tests/test_canvas_image_name_2194.py`.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import type { NodeViewProps } from '@tiptap/core'

vi.mock('@tiptap/react', () => ({
  NodeViewWrapper: ({ children, ...rest }: { children?: React.ReactNode }) => <div {...rest}>{children}</div>,
}))
vi.mock('@/layouts/ProjectLayout', () => ({ useProjectLayout: () => ({ projectId: 1 }) }))

import ImageEmbedView from './ImageEmbedView'

function show(imageId: unknown) {
  const props = {
    node: { attrs: { imageId, alt: '', width: 100, materialTag: null, tagNote: null } },
    updateAttributes: vi.fn(), deleteNode: vi.fn(), selected: false, editor: { isEditable: true },
  } as unknown as NodeViewProps
  return render(<ImageEmbedView {...props} />)
}

describe('ImageEmbedView: the picture it asks for', () => {
  afterEach(cleanup)

  it.each(['3f2a9c1e-7b1d-4a53-9f0e-2c64d1a0b7aa.png', 'x_1.jpeg'])('asks for its own: %s', (name) => {
    const { container } = show(name)
    expect(container.querySelector('img')).toHaveAttribute('src', `/api/projects/1/canvas-images/${name}`)
    expect(screen.queryByText('Image unavailable')).not.toBeInTheDocument()
  })

  it.each([
    '../export-project', '..%2Fexport-project', '../../2/canvas-images/x.png', 'x.png?a=b', 'x.png#a', 'a/b.png',
    '//computer/share/x.png', '\\\\computer\\share\\x.png', 'x.png\n', '', null, 7, { a: 1 },
  ])('asks for nothing, and says so: %j', (name) => {
    const { container } = show(name)
    expect(container.querySelector('img')).toBeNull()
    expect(screen.getByText('Image unavailable')).toBeInTheDocument()
  })
})
