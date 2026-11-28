/**
 * #1762 (DW-7) — *Flip Values* acts where it is offered, through the real editor.
 *
 * `lib/recode-utils.ts::flipBlockedReason` decides; this pins the WIRING: the button takes the
 * mode-disabled arm with the reason in its name, a press then calls nothing, and with two
 * different values it flips. The review's companion find: a value that is not a number made
 * every flipped value NaN — it now keeps its value, as an excluded response does.
 */
import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, cleanup, fireEvent } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import { ScaleMapEditor } from './RecodeWorkbench'

afterEach(cleanup)

function mount(mapping: Record<string, number | string>, excludeValues: string[] = []) {
  const onChange = vi.fn()
  render(
    <ScaleMapEditor
      mapping={mapping}
      excludeValues={excludeValues}
      onChange={onChange}
      rangeRows={[]}
      onRangesChange={vi.fn()}
      ownerLabel="Gender"
    />,
  )
  return { onChange, flip: screen.getByRole('button', { name: /^Flip Values/ }) }
}

describe('#1762 (DW-7) — Flip Values in the editor', () => {
  it('a constant mapping: the button says why, and a press flips nothing', () => {
    const { onChange, flip } = mount({ Female: 1, Male: 1 })
    expect(flip).toHaveAccessibleName('Flip Values — needs at least two responses with different values')
    expect(flip).toHaveAttribute('aria-disabled', 'true')
    expect(flip).not.toHaveAttribute('title')
    fireEvent.click(flip)
    expect(onChange).not.toHaveBeenCalled()
  })

  it('positive: two different values — it flips about the ends', () => {
    const { onChange, flip } = mount({ Low: 1, Mid: 2, High: 5 })
    expect(flip).toHaveAccessibleName('Flip Values')
    fireEvent.click(flip)
    expect(onChange).toHaveBeenCalledWith({ Low: 5, Mid: 4, High: 1 }, [])
  })

  it('a value that is not a number keeps its value, and the numbers still flip (no NaN)', () => {
    const { onChange, flip } = mount({ Low: 1, High: 5, Legacy: 'x' })
    fireEvent.click(flip)
    expect(onChange).toHaveBeenCalledWith({ Low: 5, High: 1, Legacy: 'x' }, [])
  })
})
