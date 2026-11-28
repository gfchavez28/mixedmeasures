/**
 * #1759 (AQ-28) — the Spatial view's *Previews* toggle.
 *
 * It was named *Materials* on screen (beside the page toolbar's *Materials*, the drawer) and
 * announced "Toggle material previews"; with no card holding a material it changed nothing.
 * Now its name is its visible word, and with nothing to preview it says why and does not toggle.
 * The page toolbar's colour-bar and outline toggles in Spatial are driven live (CanvasView has
 * no jsdom harness).
 */
import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, cleanup, fireEvent } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import type { CanvasTheme } from '@/lib/api'
import SpatialCanvas from './SpatialCanvas'

const theme = (id: number, content: unknown = null): CanvasTheme => ({
  id, canvas_id: 1, name: `Theme ${id}`, color: null, section_type: 'theme', parent_theme_id: null,
  doc_order: id, viz_x: 100 * id, viz_y: 80, content, searchable_text: '', referenced_source_ids: [],
  relationships_out: [], relationships_in: [], created_at: '', updated_at: '',
} as unknown as CanvasTheme)

const withExcerpt = {
  type: 'doc',
  content: [{ type: 'excerpt-embed', attrs: { excerptId: 1, displayText: 'A quoted turn', sourceContext: 'Interview 1' } }],
}

function renderSpatial(themes: CanvasTheme[]) {
  return render(
    <SpatialCanvas
      onUpdateTheme={vi.fn()} onCreateTheme={vi.fn()} onDeleteTheme={vi.fn()} onSetView={vi.fn()}
      onFocusTheme={vi.fn()} onCreateRelationship={vi.fn()} onUpdateRelationship={vi.fn()}
      onDeleteRelationship={vi.fn()} allThemes={themes}
    />,
  )
}

afterEach(cleanup)

describe('#1759 (AQ-28) — Previews acts only where a card has a preview', () => {
  it('is named by its visible word, never "Materials"', () => {
    renderSpatial([theme(1, withExcerpt)])
    const previews = screen.getByRole('button', { name: /^Previews/ })
    expect(previews).toHaveTextContent('Previews')
    expect(screen.queryByRole('button', { name: /Toggle material previews/ })).toBeNull()
  })

  it('a callout-only card adds a material and NO preview: the toggle still has nothing to act on', () => {
    const calloutOnly = { type: 'doc', content: [{ type: 'callout-stat', attrs: { label: 'n', value: '12' } }] }
    renderSpatial([theme(1, calloutOnly)])
    expect(screen.getByRole('button', { name: /^Previews — no section has a material to preview yet$/ }))
      .toHaveAttribute('aria-disabled', 'true')
  })

  it('a NESTED section has the preview and nesting is hidden: says to turn nesting on', () => {
    const child = { ...theme(2, withExcerpt), parent_theme_id: 1 } as CanvasTheme
    renderSpatial([theme(1), child])
    // Nesting is shown by default, so the child's preview draws inside its parent's card.
    expect(screen.getByRole('button', { name: 'Previews' })).not.toHaveAttribute('aria-disabled')
    fireEvent.click(screen.getByRole('button', { name: /Nested Themes|nested themes/ }))
    expect(screen.getByRole('button', { name: /^Previews — the sections with previews are nested/ }))
      .toHaveAttribute('aria-disabled', 'true')
  })

  it('no card holds a material: says why, and a press toggles nothing', () => {
    renderSpatial([theme(1), theme(2)])
    const previews = screen.getByRole('button', { name: /^Previews — no section has a material to preview yet$/ })
    expect(previews).toHaveAttribute('aria-disabled', 'true')
    expect(previews).not.toHaveAttribute('aria-pressed')
    fireEvent.click(previews)
    expect(previews).toHaveAttribute('aria-disabled', 'true')
    expect(previews).not.toHaveAttribute('aria-pressed')
  })

  it('positive: a card with a material — the toggle hides and shows its preview', () => {
    renderSpatial([theme(1, withExcerpt), theme(2)])
    const previews = screen.getByRole('button', { name: 'Previews' })
    expect(previews).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByText(/A quoted turn/)).toBeInTheDocument()
    fireEvent.click(previews)
    expect(previews).toHaveAttribute('aria-pressed', 'false')
    expect(screen.queryByText(/A quoted turn/)).toBeNull()
  })
})
