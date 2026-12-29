/**
 * The rating-scales batch for 1.9.0 (decided 2026-12-11d): a scale is declared
 * where codes are defined (#1946 (a)), and every list of codes marks a code
 * that carries one (#1947, look (ii): the gauge and the range).
 *
 * Before: the one door was a coding page's Codes-panel Options menu, invisible
 * until its row was hovered (`grep -rn MagnitudeScaleDialog` found one mount),
 * and no list of codes read `magnitude_scale` at all — only a chip on a turn
 * showed that a code was rated.
 *
 * Every negative case has its positive twin: a door that passed by never
 * rendering, or a marker that passed by never drawing, would pass the rest.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import type { ReactElement } from 'react'
import type { Code, CodebookTreeResponse } from '@/lib/api'
import type { ListLoad } from '@/lib/list-status'
import type { MagnitudeScale } from '@/lib/magnitude'

const listCodes = vi.fn()
const listCategories = vi.fn()
const setMagnitudeScale = vi.fn()

vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>()
  return {
    ...actual,
    codesApi: {
      list: (...a: unknown[]) => listCodes(...a), create: vi.fn(), update: vi.fn(), reorderInCategory: vi.fn(),
      setMagnitudeScale: (...a: unknown[]) => setMagnitudeScale(...a),
    },
    categoriesApi: { list: (...a: unknown[]) => listCategories(...a), create: vi.fn(), update: vi.fn(), delete: vi.fn(), reorder: vi.fn() },
    projectsApi: { get: vi.fn().mockResolvedValue({ id: 1, name: 'P', codebook_frozen_at: null }), setCodebookFreeze: vi.fn() },
    codeAnalysisApi: { segmentsWithContext: vi.fn().mockResolvedValue({ conversations: [] }) },
    memosApi: { list: vi.fn().mockResolvedValue({ memos: [] }) },
  }
})
vi.mock('@/hooks/useBlindMode', () => ({
  useBlindMode: () => ({ blind: false, withholding: false, settled: true, blindLens: new Set<number>(), toggleReveal: () => {} }),
}))
vi.mock('@/lib/auth-context', () => ({ useAuth: () => ({ user: { id: 1, username: 'R' } }) }))
vi.mock('@/layouts/ProjectLayout', () => ({ useProjectLayout: () => ({ openMemos: vi.fn(), openCodebook: vi.fn() }) }))
vi.mock('sonner', () => ({ toast: Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn() }) }))

import MagnitudeScaleMarker from './MagnitudeScaleMarker'
import CodePanel from './CodePanel'
import TextCodePanel from './TextCodePanel'
import CodebookSlideOut from './CodebookSlideOut'
import CodebookPeekPanel from './codebook/CodebookPeekPanel'
import { offersScaleDoor, scaleDoorProps, SCALE_DOOR_INACTIVE_REASON } from '@/lib/rating-scale-door'

afterEach(() => { cleanup(); vi.clearAllMocks() })
beforeAll(() => { Element.prototype.scrollIntoView = vi.fn() })
beforeEach(() => { listCategories.mockResolvedValue({ categories: [] }) })

const ONE_TO_THREE: MagnitudeScale = { min: 1, max: 3, step: 1, anchors: [{ value: 1, label: 'Well short' }, { value: 3, label: 'Met' }] }
const BIPOLAR: MagnitudeScale = { min: -1, max: 1, step: 0.5, anchors: [] }

const code = (id: number, name: string, over: Partial<Code> = {}): Code => ({
  id, project_id: 1, numeric_id: id + 1, name, description: null, color: null,
  is_universal: false, is_active: true, created_at: '', updated_at: '',
  usage_count: 0, category_id: null, category_name: null, category_color: null, category_order: null,
  magnitude_scale: null, ...over,
})
const SCALED = code(10, 'Training adequacy', { magnitude_scale: ONE_TO_THREE })
const PLAIN = code(11, 'Pacing')
const UNIVERSAL = code(1, 'Unclear', { is_universal: true })
const INACTIVE = code(12, 'Retired idea', { is_active: false })
const READY: ListLoad = { status: 'ready', error: null, retry: vi.fn(), retrying: false }

function wrap(ui: ReactElement) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })
  return render(<QueryClientProvider client={qc}><MemoryRouter>{ui}</MemoryRouter></QueryClientProvider>)
}

// ── The marker (#1947) ───────────────────────────────────────────────────────

describe('MagnitudeScaleMarker (#1947)', () => {
  it('draws the range, hides the drawing, and SAYS the scale in words', () => {
    render(<button type="button"><span>Training adequacy</span><MagnitudeScaleMarker scale={ONE_TO_THREE} /></button>)
    const marker = document.querySelector('[data-scale-marker]')!
    const drawing = marker.querySelector('[aria-hidden="true"]')!
    expect(drawing).toHaveTextContent('1–3')
    expect(drawing.querySelector('svg')).not.toBeNull()
    // The space before the words is a sibling, not inside the hidden span (#1130),
    // so the name keeps it.
    expect(screen.getByRole('button')).toHaveAccessibleName('Training adequacy rating scale 1 to 3,')
  })

  it('a bipolar scale is spoken with the minus sign the chip uses', () => {
    render(<button type="button">X<MagnitudeScaleMarker scale={BIPOLAR} /></button>)
    expect(screen.getByRole('button')).toHaveAccessibleName('X rating scale −1 to 1,')
  })

  it('#1985 — a scale below zero is DRAWN "−2 to 2", never "−2–2"', () => {
    render(<button type="button">X<MagnitudeScaleMarker scale={{ min: -2, max: 2, step: 1, anchors: [] }} /></button>)
    const drawing = document.querySelector('[data-scale-marker] [aria-hidden="true"]')!
    expect(drawing).toHaveTextContent(/^−2 to 2$/)
  })

  it('announce={false} draws without words — for a row named by its own label', () => {
    render(<button type="button" aria-label="named elsewhere">X<MagnitudeScaleMarker scale={ONE_TO_THREE} announce={false} /></button>)
    expect(document.querySelector('[data-scale-marker]')).toHaveTextContent('1–3')
    expect(document.querySelector('[data-scale-marker] .sr-only')).toBeNull()
  })

  it('renders nothing for a code with no scale (and for an unknown one)', () => {
    const { container } = render(<div><MagnitudeScaleMarker scale={null} /><MagnitudeScaleMarker scale={undefined} /></div>)
    expect(container.querySelector('[data-scale-marker]')).toBeNull()
  })

  it('every list of codes mounts it (a population pin over the four list files)', () => {
    // The Codes panel, Text Coding's panel, the Codebook slide-out and the
    // Codebook page's code panel — the surfaces #1947 named. A new list that
    // shows code names is added here when it is decided.
    for (const file of ['CodePanel.tsx', 'TextCodePanel.tsx', 'CodebookSlideOut.tsx', 'codebook/CodebookPeekPanel.tsx']) {
      const src = readFileSync(resolve(__dirname, file), 'utf8')
      expect(src, file).toMatch(/<MagnitudeScaleMarker\b[^>]*scale=\{code\.magnitude_scale\}/)
    }
  })
})

describe('the Codes panel row (#1947)', () => {
  it('a scaled code\'s row carries the marker; an unscaled one carries none', () => {
    wrap(
      <CodePanel
        codes={[SCALED, PLAIN]} codesLoad={READY} projectId={1} selectedCodesMap={new Map()}
        onCodeToggle={vi.fn()} onCreateCode={vi.fn()} disabled={false}
      />,
    )
    const rowOf = (name: string) => screen.getByText(name).closest('[data-code-item]') as HTMLElement
    expect(within(rowOf('Training adequacy')).getByText('rating scale 1 to 3,')).toBeInTheDocument()
    expect(rowOf('Training adequacy').querySelector('[data-scale-marker]')).toHaveTextContent('1–3')
    expect(rowOf('Pacing').querySelector('[data-scale-marker]')).toBeNull()
  })
})

describe('Text Coding\'s code panel (#1947)', () => {
  it('the option NAMES the scale (its label replaces its content), and draws the range once', () => {
    wrap(
      <TextCodePanel
        codes={[SCALED, PLAIN]} codesLoad={READY} categories={[]} projectId={1}
        appliedCodeIds={[]} onToggleCode={vi.fn()} onCreateCode={vi.fn()}
        selectedCount={1} isFocused={false} onFocusChange={vi.fn()}
      />,
    )
    const scaled = screen.getByRole('option', { name: /^Training adequacy/ })
    expect(scaled).toHaveAccessibleName(expect.stringContaining(', rating scale 1 to 3'))
    expect(scaled.querySelector('[data-scale-marker]')).toHaveTextContent(/^1–3$/)
    expect(screen.getByRole('option', { name: /^Pacing/ })).not.toHaveAccessibleName(expect.stringContaining('rating scale'))
  })
})

// ── The door (#1946 (a)) ─────────────────────────────────────────────────────

describe('lib/rating-scale-door — the server\'s two refusals, two arms', () => {
  it('a universal code is offered no door; every other code is', () => {
    expect(offersScaleDoor(UNIVERSAL)).toBe(false)
    expect(offersScaleDoor(PLAIN)).toBe(true)
    expect(offersScaleDoor(INACTIVE)).toBe(true)
  })

  it('an active code opens the dialog, named Add or Edit by whether it has a scale', () => {
    const onOpen = vi.fn()
    const add = scaleDoorProps(PLAIN, onOpen)
    expect(add['aria-label']).toBe('Add rating scale for Pacing')
    expect(add['aria-disabled']).toBeUndefined()
    add.onClick({ preventDefault: vi.fn(), stopPropagation: vi.fn() } as never)
    expect(onOpen).toHaveBeenCalledTimes(1)
    expect(scaleDoorProps(SCALED, onOpen)['aria-label']).toBe('Edit rating scale for Training adequacy')
  })

  it('an inactive code\'s door stays focusable, says the remedy, and opens nothing', () => {
    const onOpen = vi.fn()
    const door = scaleDoorProps(INACTIVE, onOpen)
    expect(door['aria-label']).toBe(`Add rating scale for Retired idea — ${SCALE_DOOR_INACTIVE_REASON}`)
    expect(door['aria-disabled']).toBe(true)
    expect(door.disabled).toBe(false)
    door.onClick({ preventDefault: vi.fn(), stopPropagation: vi.fn() } as never)
    expect(onOpen).not.toHaveBeenCalled()
  })
})

describe('the Codebook slide-out (#1946 (a), #1947)', () => {
  async function renderSlideOut(codes: Code[]) {
    listCodes.mockResolvedValue({ codes, total: codes.length })
    wrap(<CodebookSlideOut projectId={1} onClose={vi.fn()} />)
    await screen.findByText(`${codes.length} codes`, { exact: false })
  }

  it('each code row has a rating-scale door, a universal one none, and the scaled row its marker', async () => {
    await renderSlideOut([SCALED, PLAIN, UNIVERSAL])
    expect(await screen.findByRole('button', { name: 'Edit rating scale for Training adequacy' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Add rating scale for Pacing' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /rating scale for Unclear/ })).toBeNull()
    expect(screen.getAllByText('rating scale 1 to 3,')).toHaveLength(1)
  })

  it('the door opens the scale dialog for THAT code', async () => {
    await renderSlideOut([SCALED, PLAIN])
    fireEvent.click(await screen.findByRole('button', { name: 'Add rating scale for Pacing' }))
    expect(await screen.findByRole('dialog', { name: 'Rating scale — Pacing' })).toBeInTheDocument()
  })

  it('an inactive code\'s door is announced unavailable with its remedy, and opens nothing', async () => {
    await renderSlideOut([INACTIVE, PLAIN])
    const door = await screen.findByRole('button', { name: `Add rating scale for Retired idea — ${SCALE_DOOR_INACTIVE_REASON}` })
    expect(door).toHaveAttribute('aria-disabled', 'true')
    fireEvent.click(door)
    await Promise.resolve()
    expect(screen.queryByRole('dialog')).toBeNull()
  })
})

describe('the Codebook page\'s code panel (#1946 (a))', () => {
  const node = (c: Code) => ({
    id: c.id, numeric_id: c.numeric_id, name: c.name, description: null, color: null,
    is_active: c.is_active, is_universal: c.is_universal, segment_count: 3, source_count: 2,
    excerpt_count: 0, category_id: null, magnitude_scale: c.magnitude_scale ?? null,
  })
  function renderPeek(c: Code) {
    const tree = {
      universal_codes: c.is_universal ? [node(c)] : [], tree: [],
      uncategorized_codes: c.is_universal ? [] : [node(c)],
    } as unknown as CodebookTreeResponse
    wrap(<CodebookPeekPanel projectId={1} selection={`code:${c.id}`} treeData={tree} onSelect={() => {}} onClose={() => {}}
          onCompareScores={() => {}} compareHidden={false} onEditCode={() => {}} descriptionDrafts={new Map()} />)
  }

  it('shows the scale — range, step, anchors — with an Edit door that opens the dialog', async () => {
    renderPeek(SCALED)
    expect(screen.getByText('Rating scale')).toBeInTheDocument()
    expect(screen.getByText('1–3')).toBeInTheDocument()
    expect(screen.getByText(/Met$/)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Edit rating scale for Training adequacy' }))
    expect(await screen.findByRole('dialog', { name: 'Rating scale — Training adequacy' })).toBeInTheDocument()
  })

  it('a code with no scale says so, and offers Add', () => {
    renderPeek(PLAIN)
    expect(screen.getByText(/None — coders apply this code without rating it/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Add rating scale for Pacing' })).toHaveTextContent('Add rating scale…')
  })

  it('a universal code has no rating-scale section at all', () => {
    renderPeek(UNIVERSAL)
    expect(screen.getByRole('heading', { name: 'Unclear' })).toBeInTheDocument()
    expect(screen.queryByText('Rating scale')).toBeNull()
    expect(screen.queryByRole('button', { name: /rating scale/ })).toBeNull()
  })

  it('an inactive code\'s door says the remedy and opens nothing', async () => {
    renderPeek(INACTIVE)
    const door = screen.getByRole('button', { name: `Add rating scale for Retired idea — ${SCALE_DOOR_INACTIVE_REASON}` })
    fireEvent.click(door)
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  })
})
