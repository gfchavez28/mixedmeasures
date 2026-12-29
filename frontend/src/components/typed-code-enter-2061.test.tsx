/**
 * #2061 — Enter in a search-or-add box applies the match that is listed, and makes a new code
 * only when there is none; and a new code on a frozen codebook is asked about first.
 *
 * Before: *Skept* typed with *Skepticism* listed, Enter → a new code *Skept*, applied to
 * nothing. The entry named two boxes and said the third (a turn's own *Add code*) already
 * picked the match; it did not. So the three are ONE table here, each driven the same way.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import '@testing-library/jest-dom/vitest'
import { cleanup, createEvent, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router'
import type { ReactElement } from 'react'
import type { Code } from '@/lib/api'
import type { ListLoad } from '@/lib/list-status'

const createCode = vi.fn()
const applyCode = vi.fn()
vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>()
  return {
    ...actual,
    codesApi: { list: vi.fn().mockResolvedValue({ codes: [], total: 0 }), create: (...a: unknown[]) => createCode(...a), update: vi.fn(), delete: vi.fn() },
    codeSetsApi: { list: vi.fn().mockResolvedValue({ sets: [] }) },
    codingApi: { applyCode: (...a: unknown[]) => applyCode(...a), removeCode: vi.fn() },
  }
})

import CodebookGuardProvider from './codebook/CodebookGuardProvider'
import CodePanel from './CodePanel'
import FloatingCreateCode from './FloatingCreateCode'
import TextCodePanel from './TextCodePanel'
import InlineCodeActions from './qualitative-analysis/InlineCodeActions'
import { typedCodeMatch } from '@/lib/typed-code'

const code = (id: number, name: string): Code => ({
  id, project_id: 1, numeric_id: id, name, description: null, color: null,
  is_universal: false, is_active: true, created_at: '', updated_at: '',
  usage_count: 0, category_id: null, category_name: null, category_color: null, category_order: null,
})
// *Distrust* is listed before *Trust*, so "the first one listed" and "that name" disagree.
const CODES = [code(10, 'Distrust'), code(11, 'Trust'), code(12, 'Skepticism')]
const READY: ListLoad = { status: 'ready', error: null, retry: vi.fn(), retrying: false }

const applied = vi.fn()
const created = vi.fn()

interface Setup { on?: number[]; nothingSelected?: boolean }
const SURFACES: Record<string, { ui: (s: Setup) => ReactElement; box: () => HTMLElement }> = {
  CodePanel: {
    ui: ({ on = [], nothingSelected = false }) => (
      <CodePanel codes={CODES} codesLoad={READY} projectId={1} disabled={nothingSelected}
        selectedCodesMap={new Map(on.map(id => [id, 'all' as const]))}
        onCodeToggle={(c) => applied(c.id)} onCreateCode={created} />
    ),
    box: () => screen.getByRole('textbox', { name: 'Search or add codes' }),
  },
  TextCodePanel: {
    ui: ({ on = [], nothingSelected = false }) => (
      <TextCodePanel codes={CODES} codesLoad={READY} categories={[]} projectId={1} appliedCodeIds={on}
        onToggleCode={applied} onCreateCode={created} selectedCount={nothingSelected ? 0 : 1}
        isFocused={false} onFocusChange={vi.fn()} />
    ),
    box: () => screen.getByRole('textbox', { name: 'Search or add codes' }),
  },
  InlineCodeActions: {
    ui: ({ on = [] }) => (
      <InlineCodeActions projectId={1} itemType="segment" itemId={5} appliedCodeIds={on}
        appliedCodeDetails={on.map(id => ({ code_id: id, user_id: 1, magnitude: null, magnitude_conflict: null }))}
        codeMap={new Map(CODES.map(c => [c.id, c]))} allCodes={CODES} codesStatus="ready"
        viewer={{ coderId: 1 }} onCodeChange={vi.fn()} onApplyCode={applied} />
    ),
    box: () => {
      fireEvent.click(screen.getByRole('button', { name: 'Add code' }))
      return screen.getByPlaceholderText('Search or create code…')
    },
  },
}

function open(surface: string, setup: Setup = {}, frozen = false) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={qc}><MemoryRouter>
      <CodebookGuardProvider frozen={frozen}>{SURFACES[surface].ui(setup)}</CodebookGuardProvider>
    </MemoryRouter></QueryClientProvider>,
  )
  return SURFACES[surface].box() as HTMLInputElement
}
const type = (box: HTMLElement, value: string) => fireEvent.change(box, { target: { value } })
const enter = (box: HTMLElement, init = {}) => fireEvent.keyDown(box, { key: 'Enter', ...init })
/** The name asked for, by whichever route the surface creates through. */
const createdName = () => created.mock.calls[0]?.[0] ?? createCode.mock.calls[0]?.[1].name
const nothingCreated = () => { expect(created).not.toHaveBeenCalled(); expect(createCode).not.toHaveBeenCalled() }

beforeEach(() => {
  createCode.mockResolvedValue({ id: 99, name: 'x' })
  applyCode.mockResolvedValue({})
  Element.prototype.scrollIntoView = vi.fn()
})
afterEach(() => { cleanup(); vi.clearAllMocks() })

describe('typedCodeMatch', () => {
  it('the code of that name wherever it is listed, else the first, else none', () => {
    expect(typedCodeMatch(CODES, ' trust ')?.id).toBe(11)
    expect(typedCodeMatch([CODES[2]], 'Skept')?.id).toBe(12)
    expect(typedCodeMatch([], 'Skept')).toBeUndefined()
    // Everything is listed while nothing is typed, and Enter then means nothing.
    expect(typedCodeMatch(CODES, '  ')).toBeUndefined()
  })
})

describe.each(Object.keys(SURFACES))('%s', (surface) => {
  it('Enter applies the match and creates nothing', () => {
    const box = open(surface)
    type(box, 'Skept')
    enter(box)
    expect(applied).toHaveBeenCalledExactlyOnceWith(12)
    nothingCreated()
  })

  it('an exact name wins over one listed before it', () => {
    const box = open(surface)
    type(box, 'trust')
    enter(box)
    expect(applied).toHaveBeenCalledExactlyOnceWith(11)
  })

  it('a match that is already applied is left on, and nothing is created', () => {
    const box = open(surface, { on: [12] })
    type(box, 'Skept')
    enter(box)
    expect(applied).not.toHaveBeenCalled()
    nothingCreated()
  })

  it('a name no code matches is created by Enter', async () => {
    const box = open(surface)
    type(box, ' Fidelity ')
    enter(box)
    await waitFor(() => expect(createdName()).toBe('Fidelity'))
    expect(applied).not.toHaveBeenCalled()
  })

  it('beside a match, a new code is one press on Create', async () => {
    const box = open(surface)
    type(box, 'Skept')
    fireEvent.click(screen.getByRole('button', { name: 'Create “Skept”' }))
    await waitFor(() => expect(createdName()).toBe('Skept'))
    expect(applied).not.toHaveBeenCalled()
  })

  it('the Enter that ends a composed character is not ours', () => {
    const box = open(surface)
    type(box, 'Skept')
    enter(box, { isComposing: true })
    expect(applied).not.toHaveBeenCalled()
    nothingCreated()
  })

  it('on a frozen codebook, creating asks first: Cancel keeps the name, Proceed creates', async () => {
    const box = open(surface, {}, true)
    type(box, 'Fidelity')
    enter(box)
    expect(screen.getByRole('alertdialog')).toHaveTextContent('Your codebook is frozen')
    nothingCreated()
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(box).toBeInTheDocument()
    expect(box).toHaveValue('Fidelity')
    nothingCreated()
    enter(box)
    fireEvent.click(screen.getByRole('button', { name: 'Proceed anyway' }))
    await waitFor(() => expect(createdName()).toBe('Fidelity'))
  })

  it('…and applying a code that exists asks nothing', () => {
    const box = open(surface, {}, true)
    type(box, 'Skept')
    enter(box)
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
    expect(applied).toHaveBeenCalledWith(12)
  })
})

describe.each(['CodePanel', 'TextCodePanel'])('%s, the line under the box', (surface) => {
  const line = (box: HTMLElement) => box.closest('[class*="flex"]')!.ownerDocument.body.textContent

  it('says what Enter will do', () => {
    const box = open(surface)
    type(box, 'Skept')
    expect(line(box)).toContain('Enter to apply “Skepticism”')
    type(box, 'Fidelity')
    expect(line(box)).toContain('Enter to create “Fidelity”')
    // …so no second button for the same act.
    expect(screen.queryByRole('button', { name: /^Create/ })).not.toBeInTheDocument()
    type(box, 'Trust')
    expect(screen.queryByRole('button', { name: /^Create/ })).not.toBeInTheDocument()
  })

  it('says when the match is on already', () => {
    const box = open(surface, { on: [12] })
    type(box, 'Skept')
    expect(line(box)).toContain('“Skepticism” is already applied')
  })

  it('with nothing selected, Enter on a match does nothing and promises nothing', () => {
    const box = open(surface, { nothingSelected: true })
    type(box, 'Skept')
    expect(line(box)).not.toContain('Enter to')
    enter(box)
    expect(applied).not.toHaveBeenCalled()
    nothingCreated()
    expect(screen.getByRole('button', { name: 'Create “Skept”' })).toBeInTheDocument()
  })

  it('applying empties the box for the next name', () => {
    const box = open(surface)
    type(box, 'Skept')
    enter(box)
    expect(box).toHaveValue('')
  })

  it('Tab is ordinary movement, also for a new name', () => {
    const box = open(surface)
    type(box, 'Fidelity')
    const tab = createEvent.keyDown(box, { key: 'Tab' })
    fireEvent(box, tab)
    expect(tab.defaultPrevented).toBe(false)
    nothingCreated()
  })
})

describe('the floating Create code box on a frozen codebook', () => {
  function openBox() {
    const onClose = vi.fn()
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(
      <QueryClientProvider client={qc}>
        <CodebookGuardProvider frozen>
          <FloatingCreateCode position={{ x: 0, y: 0 } as never} projectId={1} categories={[]}
            categoriesLoad={READY} onCreated={vi.fn()} onClose={onClose} initialName="Fidelity" />
        </CodebookGuardProvider>
      </QueryClientProvider>,
    )
    return onClose
  }

  it('asks first, and answering the warning does not close the box under it', async () => {
    const onClose = openBox()
    await new Promise(r => setTimeout(r, 0))   // its outside-press listener starts a tick later
    fireEvent.click(screen.getByRole('button', { name: 'Create' }))
    nothingCreated()
    const cancel = screen.getByRole('button', { name: 'Cancel' })
    fireEvent.mouseDown(cancel)
    fireEvent.click(cancel)
    expect(onClose).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole('button', { name: 'Create' }))
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
    expect(onClose).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole('button', { name: 'Create' }))
    fireEvent.click(screen.getByRole('button', { name: 'Proceed anyway' }))
    await waitFor(() => expect(createdName()).toBe('Fidelity'))
  })

  it('control: with no warning up, a press outside and Escape still close it', async () => {
    const onClose = openBox()
    await new Promise(r => setTimeout(r, 0))
    fireEvent.mouseDown(document.body)
    expect(onClose).toHaveBeenCalledTimes(1)
    fireEvent.keyDown(document.body, { key: 'Escape' })
    expect(onClose).toHaveBeenCalledTimes(2)
  })
})
