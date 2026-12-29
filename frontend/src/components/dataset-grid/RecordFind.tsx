/**
 * The Data grid's find box and its *Filter* button (#1627, D440, D443): the box in the toolbar where there
 * is room for it, and otherwise inside the filter's panel, so one button holds both and no row is added
 * at 640×360. One text, two places to type it.
 *
 * 🔴 **It keeps its own text (`url-state.md` §2), and here, not in the page:** a keystroke redraws the
 * box, where in the page it would redraw up to 200 records of every variable.
 *
 * 🔴 **Its keys never act on what the search brings up.** It stops none of them here: the page's own
 * listener stands down while the keyboard is in a field (`DatasetView`).
 */
import { useImperativeHandle, useRef, type ReactNode, type Ref } from 'react'
import { Filter, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { usePausedText } from '@/components/dataset-grid/usePausedText'
import { SELECTED_SEGMENT } from '@/lib/selection'

const NAME = 'Find in these records'

export interface RecordFindHandle {
  /** Puts the keyboard where the words are typed, in whichever of the two is on screen. */
  focus: () => void
}

function FindBox({ inputRef, text, onText, onNow, className }: {
  inputRef: Ref<HTMLInputElement>
  text: string
  onText: (text: string) => void
  /** Enter, or the keyboard leaving: the pause is over. */
  onNow: () => void
  className: string
}) {
  return (
    <div className={`relative ${className}`}>
      <Input
        ref={inputRef}
        value={text}
        onChange={e => onText(e.target.value)}
        onBlur={onNow}
        onKeyDown={e => {
          if (e.key !== 'Enter' || e.nativeEvent.isComposing) return
          e.preventDefault()
          onNow()
        }}
        placeholder={`${NAME}…`}
        aria-label={NAME}
        className="h-8 bg-mm-surface pr-8 text-xs"
      />
      {text !== '' && (
        <button
          type="button"
          aria-label="Clear the search"
          title="Clear the search"
          onClick={e => { onText(''); e.currentTarget.parentElement?.querySelector('input')?.focus() }}
          className="absolute right-1 top-1 flex h-6 w-6 items-center justify-center rounded text-mm-text-muted hover:text-mm-text focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <X className="w-3.5 h-3.5" aria-hidden="true" />
        </button>
      )}
    </div>
  )
}

export default function RecordFind({ ref, find, onFind, active, filters, open, onOpenChange, openedFrom, children }: {
  ref?: Ref<RecordFindHandle>
  /** The words in the address. */
  find: string
  onFind: (words: string) => void
  /** A search is narrowing the grid now. */
  active: boolean
  /** How many columns it is filtered by now. */
  filters: number
  /** The panel, which a heading opens too: then the keyboard goes back to that heading's arrow. */
  open: boolean
  onOpenChange: (open: boolean) => void
  openedFrom: HTMLElement | null
  children: ReactNode
}) {
  const { text, onText, now } = usePausedText(find, onFind)
  const inputRef = useRef<HTMLInputElement>(null)
  const buttonRef = useRef<HTMLButtonElement>(null)
  const panelRef = useRef<HTMLDivElement>(null)
  const pressedElsewhere = useRef(false)
  useImperativeHandle(ref, () => ({
    focus: () => {
      // Only the one that is drawn has boxes; the other is `display: none`.
      const shown = [inputRef.current, buttonRef.current].find(el => el && el.getClientRects().length > 0)
      shown?.focus()
    },
  }), [])
  /** In a narrow window the button speaks for the search too, which is behind it. */
  const both = filters + (active ? 1 : 0)

  return (
    <>
      <FindBox inputRef={inputRef} text={text} onText={onText} onNow={now} className="hidden lg:block w-48" />
      <Popover open={open} onOpenChange={onOpenChange}>
        <PopoverTrigger asChild>
          <Button
            ref={buttonRef}
            variant="outline"
            size="sm"
            title={active ? `Showing the records with “${find.trim()}”` : 'Find and filter'}
            className={`relative px-2 text-sm lg:px-3 ${filters > 0 ? SELECTED_SEGMENT : ''}`}
          >
            {active && filters === 0 && (
              <span aria-hidden="true" className={`lg:hidden absolute inset-0 rounded-md ${SELECTED_SEGMENT}`} />
            )}
            <Filter className="relative w-4 h-4 lg:mr-1" aria-hidden="true" />
            <span className="sr-only lg:hidden">Find and filter</span>
            <span className="hidden lg:inline">Filter</span>
            {both > 0 && <span className="relative ml-1 font-mono tabular-nums lg:hidden">{both}</span>}
            {filters > 0 && <span className="ml-1 hidden font-mono tabular-nums lg:inline">{filters}</span>}
          </Button>
        </PopoverTrigger>
        <PopoverContent
          ref={panelRef}
          align="end"
          collisionPadding={8}
          aria-label="Find and filter"
          className="w-72 max-h-[var(--radix-popover-content-available-height)] overflow-y-auto p-0"
          onOpenAutoFocus={e => {
            if (!openedFrom) return
            e.preventDefault()
            panelRef.current?.querySelector<HTMLElement>('[data-filter-heading][aria-expanded="true"]')?.focus()
          }}
          onInteractOutside={() => { pressedElsewhere.current = true }}
          onCloseAutoFocus={e => {
            if (openedFrom && !pressedElsewhere.current) {
              e.preventDefault()
              openedFrom.focus()
            }
            pressedElsewhere.current = false
          }}
        >
          <div className="border-b p-2 lg:hidden">
            <FindBox inputRef={null} text={text} onText={onText} onNow={now} className="" />
          </div>
          {children}
        </PopoverContent>
      </Popover>
    </>
  )
}
