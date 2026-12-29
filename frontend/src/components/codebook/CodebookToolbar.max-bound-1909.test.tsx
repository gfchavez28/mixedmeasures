import { describe, it, expect, afterEach } from 'vitest'
import { render, cleanup, fireEvent, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { TooltipProvider } from '@/components/ui/tooltip'
import { useCodebookState } from '@/hooks/useCodebookState'
import CodebookToolbar from './CodebookToolbar'

/**
 * #1909 (c) — *Segments ▸ Max* has the upper bound its siblings have.
 *
 * With 9 typed into it Chrome exposed `spinbutton "Maximum segments" value="9" valuemax="0"
 * valuemin="0"` while *Minimum segments* and both sliders read `valuemax="17"`: Max had
 * `min={0}` and no `max` (name-sweep run 20). Both boxes now take `sliderMax` — the data's
 * largest count, a typed Max above it, or 10. The real toolbar and the real hook, in a router
 * (the reset test's harness).
 */

afterEach(cleanup)

function Harness({ dataSegMax }: { dataSegMax: number }) {
  const cb = useCodebookState()
  const noop = () => {}
  return (
    <CodebookToolbar
      cb={cb} searchMatchCount={0} diagnostics={{} as never} totalCodes={1} totalCategories={0}
      treeData={undefined} isEmpty={false} hidePanelOpen={false} onToggleHidePanel={noop}
      hiddenCount={0} hiddenTooltip="" projectId={1} onCreateCode={noop} onCreateCategory={noop}
      onManageCodeSets={noop} onTreeExport={noop} onOverviewExport={noop} dataSegMax={dataSegMax} blindToggle={null}
    />
  )
}

function openAt(search: string, dataSegMax: number) {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <TooltipProvider>
        <MemoryRouter initialEntries={[`/projects/1/analysis/codebook${search}`]}>
          <Harness dataSegMax={dataSegMax} />
        </MemoryRouter>
      </TooltipProvider>
    </QueryClientProvider>,
  )
  fireEvent.click(screen.getByTitle('Filter codes by segment count'))
  return {
    min: screen.getByRole('spinbutton', { name: 'Minimum segments' }),
    max: screen.getByRole('spinbutton', { name: 'Maximum segments' }),
  }
}

describe('Codebook toolbar — the two segment-count boxes share one range', () => {
  it('Max carries the same bounds as Min (the data’s largest count)', () => {
    const { min, max } = openAt('?maxSeg=9', 17)
    expect((max as HTMLInputElement).value).toBe('9')
    expect(max.getAttribute('max')).toBe('17')
    expect(max.getAttribute('max')).toBe(min.getAttribute('max'))
    expect(max.getAttribute('min')).toBe('0')
  })

  it('a Max typed above the data’s largest count stays inside the range', () => {
    const { max } = openAt('?maxSeg=40', 17)
    expect(max.getAttribute('max')).toBe('40')
  })

  it('empty Max (no upper limit) still states the range', () => {
    const { max } = openAt('', 17)
    expect((max as HTMLInputElement).value).toBe('')
    expect(max.getAttribute('max')).toBe('17')
  })
})
