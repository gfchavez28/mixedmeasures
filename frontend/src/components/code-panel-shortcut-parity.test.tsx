/**
 * #824 — the two code panels advertise the SAME keys, and they are the
 * resolver's keys.
 *
 * **The defect this exists to catch.** `TextCodePanel` derived its chord
 * numbers from a map `TextCodingView` built out of EVERY category returned by
 * the categories endpoint, sorted by `display_order`. The chord RESOLVER
 * (`useCodeChordShortcuts`) derives from `buildShortcutCategories(codes)` —
 * only categories that HAVE codes, in first-appearance order. Those two agree
 * until an EMPTY category sorts before a populated one, and then the panel
 * prints a key that applies a DIFFERENT code, silently, on the surface where
 * coding happens. Measured on real data: one of five advertised prefixes was
 * right, by coincidence.
 *
 * ⚠️ **The fixture is the whole test.** A single-category project passes while
 * broken; so does a project with no empty categories. It needs an empty
 * category ordered FIRST plus at least two populated ones — which is why the
 * shape is asserted before anything is rendered.
 *
 * ⚠️ **It is a PARITY test on purpose** (`feedback_parity_by_enumeration`): the
 * conversation/document panel was correct the whole time, so diffing the two
 * siblings against one fixture is the diagnostic that would have found this
 * without anyone suspecting it. Both are then checked against
 * `buildShortcutCategories`, so "they agree with each other and are both wrong"
 * cannot pass.
 */
import { describe, it, expect, afterEach, vi } from 'vitest'
import '@testing-library/jest-dom/vitest'
import { render, screen, cleanup } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { ReactElement } from 'react'
import { buildShortcutCategories } from '@/lib/codeShortcuts'
import TextCodePanel from './TextCodePanel'
import CodePanel from './CodePanel'

afterEach(cleanup)

vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>()
  return { ...actual, codesApi: { update: vi.fn(), list: vi.fn() } }
})

type TestCode = {
  id: number
  name: string
  numeric_id: number | null
  is_universal: boolean
  is_active: boolean
  category_id: number | null
  category_name?: string | null
  category_order?: number
  color: string | null
  description?: string | null
}

/** id 90 is EMPTY and sorts FIRST by display_order — the whole point. */
const CATEGORIES = [
  { id: 90, name: 'Empty first', display_order: 1, parent_id: null, color: null },
  { id: 91, name: 'Implementation', display_order: 5, parent_id: null, color: null },
  { id: 92, name: 'Attitudes', display_order: 7, parent_id: null, color: null },
]

const CODES: TestCode[] = [
  { id: 1, name: 'Unsubstantive', numeric_id: 0, is_universal: true, is_active: true, category_id: null, color: null },
  { id: 2, name: 'Unclear', numeric_id: 1, is_universal: true, is_active: true, category_id: null, color: null },
  { id: 10, name: 'Pacing', numeric_id: 10, is_universal: false, is_active: true, category_id: 91, category_name: 'Implementation', category_order: 0, color: null },
  { id: 11, name: 'Materials use', numeric_id: 11, is_universal: false, is_active: true, category_id: 91, category_name: 'Implementation', category_order: 1, color: null },
  { id: 20, name: 'Enthusiasm', numeric_id: 20, is_universal: false, is_active: true, category_id: 92, category_name: 'Attitudes', category_order: 0, color: null },
  // Uncategorized with a two-digit id: the #664 rider. No key can reach it
  // (the chord machine only accumulates digits behind a category prefix), so
  // neither panel may print one.
  { id: 27, name: 'Loose code', numeric_id: 27, is_universal: false, is_active: true, category_id: null, color: null },
]

function wrap(ui: ReactElement) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(<QueryClientProvider client={qc}>{ui}</QueryClientProvider>)
}

/** The row a code's name sits in, as flat text (name + whatever key is shown). */
function rowText(codeName: string): string {
  const nameEl = screen.getByText(codeName)
  const row = nameEl.closest('button') ?? nameEl.parentElement
  return row?.textContent ?? ''
}

/** #961 — both panels take whether their code list has answered; here it has. */
const READY = { status: 'ready', error: null, retry: () => {}, retrying: false } as const

function renderTextPanel() {
  return wrap(
    <TextCodePanel
      codes={CODES as never}
      codesLoad={READY}
      categories={CATEGORIES as never}
      projectId={1}
      appliedCodeIds={[]}
      onToggleCode={() => {}}
      selectedCount={1}
      isFocused={false}
      onFocusChange={() => {}}
    />,
  )
}

function renderCodePanel() {
  return wrap(
    <CodePanel
      codes={CODES as never}
      codesLoad={READY}
      projectId={1}
      selectedCodesMap={new Map()}
      onCodeToggle={() => {}}
      onCreateCode={() => {}}
      disabled={false}
      categories={CATEGORIES as never}
    />,
  )
}

describe('#824 — the advertised key is the key that fires', () => {
  it('the fixture can tell a correct panel from the broken one', () => {
    // The DISCRIMINATION assertion. `display_order` ordering and chord-space
    // ordering must disagree here, or every assertion below passes under the
    // defect. Category 90 is empty, so it takes a `display_order` slot and NO
    // chord prefix — which shifts everything after it by one.
    const chordOrder = buildShortcutCategories(CODES).map(c => c.categoryId)
    expect(chordOrder).toEqual([91, 92])
    const displayOrder = [...CATEGORIES].sort((a, b) => a.display_order - b.display_order).map(c => c.id)
    expect(displayOrder.indexOf(91) + 2).not.toBe(chordOrder.indexOf(91) + 2)
  })

  it('TextCodePanel prints the resolver’s chords, not display_order positions', () => {
    renderTextPanel()
    // Implementation is the FIRST populated category → prefix 2.
    expect(rowText('Pacing')).toContain('2.1')
    expect(rowText('Materials use')).toContain('2.2')
    // Attitudes is second → prefix 3. Pre-fix this printed `4.1` (its
    // display_order index+2), which fires nothing at all.
    expect(rowText('Enthusiasm')).toContain('3.1')
    expect(rowText('Enthusiasm')).not.toContain('4.1')
  })

  it('CodePanel prints the same keys for the same codes', () => {
    renderCodePanel()
    expect(rowText('Pacing')).toContain('2.1')
    expect(rowText('Materials use')).toContain('2.2')
    expect(rowText('Enthusiasm')).toContain('3.1')
  })

  it('a category header marks the prefix that actually reaches it', () => {
    renderTextPanel()
    expect(screen.getByText('[2]')).toBeInTheDocument()
    expect(screen.getByText('[3]')).toBeInTheDocument()
    // The empty category has no codes, so it occupies no chord digit — and it
    // renders no header at all, since the panel groups by code.
    expect(screen.queryByText('[4]')).not.toBeInTheDocument()
  })

  it('neither panel advertises a key that cannot be typed (#664)', () => {
    const { unmount } = renderTextPanel()
    expect(rowText('Loose code')).toBe('Loose code')
    unmount()
    renderCodePanel()
    expect(rowText('Loose code')).toBe('Loose code')
  })

  it('the universal row keeps its single digits', () => {
    renderTextPanel()
    expect(rowText('Unsubstantive')).toContain('0')
    expect(rowText('Unclear')).toContain('1')
  })
})

/**
 * #1904 (b) — Text Coding's panel draws `CodePanel`'s group headers (decided on pictures,
 * the internal design notes): a *Universal Codes* band, each
 * category a band with its colour as a left rule, *Uncategorized* a band — and the empty prompt
 * in the others' words. It had small inline headers and none over the universal codes.
 */
describe('#1904 (b) — the two panels draw the same group headers', () => {
  // Each panel reads a category's colour from its own payload — Text Coding the category list,
  // `CodePanel` the codes' `category_color` — so the fixture holds it in both.
  const COLOURED = CATEGORIES.map(c => (c.id === 91 ? { ...c, color: '#2563eb' } : c))
  const COLOURED_CODES = CODES.map(c => (c.category_id === 91 ? { ...c, category_color: '#2563eb' } : c))
  /** The band a header's words sit in: the nearest ancestor drawn as one. */
  const band = (words: string) => screen.getByText(words).closest('.py-1\\.5') as HTMLElement | null
  function headers() {
    const universal = band('Universal Codes')
    const category = band('Implementation')
    const loose = band('Uncategorized')
    return {
      universal: universal?.className, category: category?.className, loose: loose?.className,
      rule: category?.style.borderLeft,
    }
  }

  it('TextCodePanel’s headers are CodePanel’s, class for class, the colour rule included', () => {
    const text = wrap(
      <TextCodePanel
        codes={COLOURED_CODES as never} codesLoad={READY} categories={COLOURED as never} projectId={1}
        appliedCodeIds={[]} onToggleCode={() => {}} selectedCount={1} isFocused={false} onFocusChange={() => {}}
      />,
    )
    const fromText = headers()
    text.unmount()
    wrap(
      <CodePanel
        codes={COLOURED_CODES as never} codesLoad={READY} projectId={1} selectedCodesMap={new Map()}
        onCodeToggle={() => {}} onCreateCode={() => {}} disabled={false} categories={COLOURED as never}
      />,
    )
    const fromCode = headers()
    expect(fromText.universal, 'Text Coding has a Universal Codes band').toBeTruthy()
    expect(fromText).toEqual(fromCode)
    expect(fromText.rule).toMatch(/3px solid/)
  })

  it('with nothing selected it says what to do, in the others’ words', () => {
    wrap(
      <TextCodePanel
        codes={CODES as never} codesLoad={READY} categories={CATEGORIES as never} projectId={1}
        appliedCodeIds={[]} onToggleCode={() => {}} selectedCount={0} isFocused={false} onFocusChange={() => {}}
      />,
    )
    expect(screen.getByText('Select a text to apply codes.')).toBeInTheDocument()
  })
})
