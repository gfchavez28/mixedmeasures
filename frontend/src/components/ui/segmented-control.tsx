import { useCallback, useEffect, useRef, type KeyboardEvent, type ReactNode, type Ref } from 'react'
import { SELECTED_TINT, SELECTED_TEXT, SELECTED_RING } from '@/lib/selection'

export interface SegmentedOption<T extends string> {
  value: T
  label: string
  /** Drawn before the label. Decorative: the label names the tab, so pass an
   *  `aria-hidden` icon (#1892: Text Coding's *Cross-Analysis* tab). */
  icon?: ReactNode
  /** How many this tab holds, dimmer than its label and read out after it (#1949). `hidden` keeps the number's
   *  room and says nothing: a row that shrank would move the search box beside it while it is typed in. */
  count?: { text: string; hidden?: boolean }
  /** The id of the tabpanel this tab shows, set as `aria-controls` on the SELECTED
   *  tab only — a page that mounts one panel at a time would otherwise leave the
   *  other tabs pointing at an element that is not there (#1892: name-sweep run 20
   *  read `cv-panel-analysis` dangling on Text Coding's unselected tab). */
  panelId?: string
}

interface SegmentedControlProps<T extends string> {
  options: SegmentedOption<T>[]
  value: T
  onChange: (value: T) => void
  ariaLabel: string
  /** Optional id prefix for tab buttons */
  idPrefix?: string
  /** A ref to the SELECTED tab — the tablist's one Tab stop — for a page that lands
   *  focus here, as Text Coding's Retry does when its notice unmounts (#1892). */
  selectedTabRef?: Ref<HTMLButtonElement>
  /**
   * `equal` (the default): every tab as wide as the widest, under one sliding tint.
   * `content`: each tab as wide as its own label (and 2 px less padding a side), the
   * selected one painted with the same tint and ring (no slide — the indicator's
   * arithmetic assumes equal tabs). For a WRAPPING toolbar, where width is lines: Text
   * Coding's two lists at equal width cost its toolbar a fourth line at the 640-px
   * minimum window (175 px against 135) and a third from 916 to 992 px, on the page #880
   * says has no room left. As `content`, measured 2026-12-11c against the hand-built lists
   * they replaced at every toolbar width from 560 to 1400 px, in both view modes: never
   * taller. At `px-3` they still were, in two 6-px bands: each list measured 3 px wider than
   * the hand-built one (its border and every label's medium weight, by reading the classes).
   */
  tabWidth?: 'equal' | 'content'
}

/**
 * The house tablist (#1838, #1883, #1892): one Tab stop (roving `tabIndex`), the arrow
 * keys and Home / End change the choice, and focus follows it. A hand-built
 * `role="tablist"` elsewhere in `src/` fails `tablist-population.test.ts` until it is
 * rendered with this or listed there with the reason it is not.
 */
export default function SegmentedControl<T extends string>({
  options,
  value,
  onChange,
  ariaLabel,
  idPrefix = 'seg',
  selectedTabRef,
  tabWidth = 'equal',
}: SegmentedControlProps<T>) {
  const activeIndex = options.findIndex(o => o.value === value)
  const fitContent = tabWidth === 'content'
  const listRef = useRef<HTMLDivElement>(null)

  // #1838 — focus follows the SELECTED tab, moved in an effect after the commit. The key
  // handler used to focus the new tab in a frame that read the event's `currentTarget`, which
  // React has set to null by then: the frame threw and focus stayed on the tab you left.
  // Keyed on `value`, so focus moves only once the parent has accepted the change (a refused
  // change leaves focus where it is), and only while focus is already inside this tablist, so
  // a change made from elsewhere never pulls focus here.
  useEffect(() => {
    const list = listRef.current
    if (!list || !list.contains(document.activeElement)) return
    const selected = Array.from(list.querySelectorAll<HTMLButtonElement>('[role="tab"]'))
      .find(btn => btn.dataset.seg === value)
    if (selected && selected !== document.activeElement) selected.focus()
  }, [value])

  const handleKeyDown = useCallback((e: KeyboardEvent) => {
    const idx = options.findIndex(o => o.value === value)
    let next: number | undefined
    if (e.key === 'ArrowRight') {
      next = (idx + 1) % options.length
    } else if (e.key === 'ArrowLeft') {
      next = (idx - 1 + options.length) % options.length
    } else if (e.key === 'Home') {
      next = 0
    } else if (e.key === 'End') {
      next = options.length - 1
    }
    if (next != null) {
      e.preventDefault()
      onChange(options[next].value)
    }
  }, [options, value, onChange])

  return (
    <div
      ref={listRef}
      className="inline-flex rounded-md border bg-mm-bg p-0.5 relative"
      role="tablist"
      aria-label={ariaLabel}
      onKeyDown={handleKeyDown}
      style={{ display: 'inline-grid', gridTemplateColumns: `repeat(${options.length}, ${fitContent ? 'auto' : '1fr'})` }}
    >
      {/* Sliding indicator — #480 §9a: blue tint (was a grey bg-mm-surface slide). */}
      {!fitContent && (
        <div
          data-seg-indicator
          className={`absolute top-0.5 bottom-0.5 rounded-[calc(var(--radius)-2px)] ${SELECTED_TINT} ${SELECTED_RING} shadow-xs transition-transform duration-200 ease-[cubic-bezier(0.4,0,0.2,1)]`}
          style={{
            width: `calc((100% - 4px) / ${options.length})`,
            left: '2px',
            transform: `translateX(${activeIndex * 100}%)`,
          }}
        />
      )}
      {options.map(opt => {
        const isActive = opt.value === value
        return (
          <button
            key={opt.value}
            ref={isActive ? selectedTabRef : undefined}
            role="tab"
            id={`${idPrefix}-${opt.value}`}
            data-seg={opt.value}
            aria-selected={isActive}
            aria-controls={isActive ? opt.panelId : undefined}
            tabIndex={isActive ? 0 : -1}
            className={`relative z-[1] ${fitContent ? 'px-2.5' : 'px-3'} py-1 text-xs font-medium rounded-[calc(var(--radius)-2px)] transition-colors whitespace-nowrap ${
              opt.icon ? 'inline-flex items-center justify-center gap-1 ' : ''
            }${
              isActive
                ? `${SELECTED_TEXT}${fitContent ? ` ${SELECTED_TINT} ${SELECTED_RING} shadow-xs` : ''}`
                : 'text-mm-text-muted hover:text-mm-text-secondary'
            }`}
            onClick={() => onChange(opt.value)}
          >
            {opt.icon}
            {opt.label}
            {/* The space is the button's own child: inside the span, name computation trims it (#908). */}
            {opt.count && <>{' '}<span className={`font-normal ${opt.count.hidden ? 'invisible' : ''}`} aria-hidden={opt.count.hidden || undefined}>{opt.count.text}</span></>}
          </button>
        )
      })}
    </div>
  )
}
