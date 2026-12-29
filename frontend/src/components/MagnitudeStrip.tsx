import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import {
  anchorLabelFor,
  anchorLayout,
  describeMagnitude,
  formatMagnitude,

  isUnrated,
  readTypedRating,
  scaleRange,
  tickValues,
  typedRatingWords,
  type Magnitude,
  type MagnitudeScale,
} from '@/lib/magnitude'
import { SELECTION_TEXT_FLOOR } from '@/lib/selection'
import { isBareKey } from '@/lib/keyboard-scope'

/**
 * The rating control for magnitude coding — variant A's "rate at apply" strip (#35).
 *
 * Renders the DECLARED INSTRUMENT (range + anchor labels) at the moment of
 * judgement, which is the one thing that makes ratings reproducible across coders.
 * A number entered against an unseen scale is MAXQDA's "fuzzy variable"; a number
 * entered under its anchors is an instrument reading.
 *
 * ## 🔴 Why this is a focusable CONTROL, and why that is the whole design
 *
 * The filed plan was to extend the coding chord to a third keystroke
 * (`category → code → magnitude`). **Reading `useCodeChordShortcuts` refuted it:**
 * `onToggleCode` is a TOGGLE returning `void`, so by the second keystroke the action
 * has committed and the pending prefix is cleared — a third digit starts a NEW
 * chord — and a toggle can REMOVE, in which case there is nothing to rate.
 *
 * Making the strip a focusable control instead needs **zero changes to that hook**,
 * which all four workbenches share: it already bails entirely on `INPUT`/`TEXTAREA`/
 * `contenteditable`, on `isEditing`, and on `e.defaultPrevented`. That is the same
 * escape hatch its own docs name for the inline-edit layer.
 *
 * 🔴 **But the stand-down covers only keys the strip MARKS (#870 a).** The tick arm
 * is a `div role="radiogroup"` — none of the hook's input-guard tags — and
 * `focusedElementOwnsKey` covers activation keys only. So a digit that is not a
 * value on this scale (`7` on 0–5), or a letter verb (`n`, `c`, `s`), used to fall
 * through to the WINDOW handler with the segment still selected: `7` ARMED A CHORD
 * and the next digit applied a code from category 7; `n` opened a note. Every
 * printable key the focused strip receives is `preventDefault`ed now, matched or
 * not — the hook checks `defaultPrevented` first. Modifier chords (Ctrl+Z) are
 * deliberately NOT claimed: undo stays global while a rating is pending.
 *
 * 🔴 **Escape MUST be `preventDefault`ed here.** The hook's input guard has a
 * carve-out that still calls `onEscapeFallback()` for Escape inside a field, so an
 * un-prevented press would skip the rating AND dismiss a side panel — two layers
 * for one keystroke. Marking the event is what makes the hook's stand-down fire.
 *
 * 🔴 **The arrow cursor is announced through `aria-activedescendant` (#870 b).**
 * Focus stays on the container and the ticks are `tabIndex=-1` radios, so without
 * it the cursor was invisible to a screen reader — the live region speaks only the
 * COMMITTED value. The DOM holds the whole tick set, so there is deliberately no
 * `aria-setsize`/`aria-posinset` (#758/#772's boundary).
 *
 * ⚠️ **Mount it with a `key` on the target AND the scale**
 * (`${segmentId}-${codeId}-${scaleSignature(scale)}`, #870 c / #1112): the
 * cursor and the focus effect initialise once, so a target swap — or a new step
 * saved while the strip is open — on a live mount would keep the old cursor.
 * Pass the LIVE code's scale (`liveRatingCode`), never a copy taken at open.
 */

export interface MagnitudeStripProps {
  codeName: string
  scale: MagnitudeScale
  /** Current rating, or null when unrated. */
  value: Magnitude
  /** Commit a rating. */
  onCommit: (value: number) => void
  /** Leave it as it is and dismiss (the explicit skip — Esc). */
  onSkip: () => void
  /**
   * What Esc keeps, where `value` cannot say it: a group holding two different ratings has no one
   * `value`, and Esc keeps both (#2113). Left out, Esc is described by `value`.
   */
  escKeeps?: string
  /**
   * #2221 — the passage the scale is for, in words (`lib/rating-targets.ts::ratedPassageWords`), given
   * only while it is NOT the one selected: a playing recording moved on, a filter hid the passage, or
   * the code came from another row's `+`. It takes the place of *how much?* on the one header line (the
   * height is budgeted), and is the scale's DESCRIPTION, never part of its name: a name that changes
   * while the scale has the keyboard is read out again (#770).
   */
  passage?: string
  /**
   * #2270 — the id of the passage's words where the page already shows them (the Ratings page). They become
   * part of the scale's description and nothing is drawn, so the header's budgeted line stays as it is.
   */
  passageElementId?: string
  /**
   * Take focus on mount. Default true: variant A opens this as the active surface. A function is
   * asked AS the strip mounts, for a page where the researcher may be typing elsewhere by then
   * (#1949). ⚠️ Pass a stable one: a new function is a new question.
   */
  autoFocus?: boolean | (() => boolean)
  /**
   * Park the arrow cursor mid-scale when the value is unrated. Default TRUE,
   * which is variant A's behaviour and stays that way.
   *
   * 🔴 **The sweep (variant B) passes `false`, and the reason is the feature's
   * founding rule.** With a cursor parked mid-scale, `Enter` commits the
   * midpoint — right on the workbench, where the coder has just deliberately
   * applied this code to this passage and is answering "how much?". In a
   * SWEEP of many unrated applications the same keystroke becomes a one-key
   * path to stamping the midpoint on everything, which is MAXQDA's
   * default-stamping mistake arriving through the interface instead of through
   * a column default — the exact failure `null`-is-not-zero exists to prevent,
   * and the reason variant C was rejected.
   *
   * With it off there is no cursor until an arrow or a digit places one, and
   * `Enter` says so rather than committing.
   */
  preselectMidpoint?: boolean
}

/** No tick is under the cursor. Not an index — never pass it to `ticks[]`. */
const NO_CURSOR = -1

export default function MagnitudeStrip({
  codeName, scale, value, onCommit, onSkip, escKeeps, passage, passageElementId, autoFocus = true,
  preselectMidpoint = true,
}: MagnitudeStripProps) {
  // #2113 — Esc writes nothing, so over a stored rating it KEEPS one. It said "leave unrated" there.
  const kept = escKeeps ?? (isUnrated(value) ? null : formatMagnitude(value as number))
  const ticks = useMemo(() => tickValues(scale), [scale])
  const tickable = ticks.length > 0
  const containerRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)

  // The cursor is where the user is LOOKING; the committed value is what is saved.
  // They part while arrowing, which is why this is not derived from `value`.
  const initialIndex = useMemo(() => {
    // An EXISTING rating always takes the cursor, whichever mode: re-rating
    // starts from what is there, and there is nothing to stamp accidentally.
    if (!isUnrated(value)) {
      const found = ticks.indexOf(value as number)
      if (found >= 0) return found
    }
    return preselectMidpoint ? Math.floor(ticks.length / 2) : NO_CURSOR
  }, [value, ticks, preselectMidpoint])
  const [cursor, setCursor] = useState(initialIndex)
  // Stable per-mount ids for `aria-activedescendant` (#870 b) and the input hint.
  const domId = useId()
  const tickDomId = useCallback((i: number) => `${domId}-tick-${i}`, [domId])
  const hintId = `${domId}-hint`
  const passageId = `${domId}-passage`
  /** Both arms are described by the passage, wherever its words stand; the number box by its error too. */
  const describedBy = (...more: (string | false)[]) =>
    [passageElementId, passage && passageId, ...more].filter(Boolean).join(' ') || undefined
  // The number-input arm's out-of-range message. Enter with a value outside the
  // scale used to be a silent no-op — the strip looked like it had refused to
  // save and said nothing about why.
  const [hint, setHint] = useState<string | null>(null)
  // #2168 — keys that begin a longer number wait here (the 1 of 10) and save nothing; `refused` is the
  // longer one just typed that the scale does not hold. It goes with the mount, so with the passage.
  const [typed, setTyped] = useState('')
  const [refused, setRefused] = useState<string | null>(null)

  useEffect(() => {
    if (typeof autoFocus === 'function' ? !autoFocus() : !autoFocus) return
    // Focusing is what stands the window-level chord layer down (see the header).
    if (tickable) containerRef.current?.focus()
    else inputRef.current?.focus()
  }, [autoFocus, tickable])

  const commitAt = useCallback((index: number) => {
    const v = ticks[index]
    if (v !== undefined) onCommit(v)
  }, [ticks, onCommit])

  // Any cursor movement answers the "choose a value first" hint, so it must
  // not linger over a state it no longer describes. Nor may a digit still waiting (#2168).
  const setCursorAt = useCallback((next: number | ((c: number) => number), waiting = '') => {
    setHint(null)
    setTyped(waiting)
    setRefused(null)
    setCursor(next)
  }, [])

  const onKeyDown = useCallback((e: React.KeyboardEvent) => {
    // 🔴 Escape first, and always prevented — see the header note.
    if (e.key === 'Escape') {
      e.preventDefault()
      e.stopPropagation()
      onSkip()
      return
    }
    if (!tickable) return

    if (e.key === 'ArrowRight' || e.key === 'ArrowDown') {
      e.preventDefault()
      // From NO_CURSOR the first forward arrow lands on the FIRST tick, which
      // is what a radiogroup with nothing selected does. `-1 + 1 === 0` gets
      // that for free; the clamp is what keeps it honest at the far end.
      setCursorAt(c => Math.min(ticks.length - 1, c + 1))
      return
    }
    if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') {
      e.preventDefault()
      // ...and the first backward arrow lands on the LAST tick, rather than
      // being swallowed by a clamp to zero that would silently select the
      // minimum — a rating nobody chose, which is this mode's whole point.
      setCursorAt(c => (c === NO_CURSOR ? ticks.length - 1 : Math.max(0, c - 1)))
      return
    }
    if (e.key === 'Home') { e.preventDefault(); setCursorAt(0); return }
    if (e.key === 'End') { e.preventDefault(); setCursorAt(ticks.length - 1); return }
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault()
      if (cursor === NO_CURSOR && typed !== '') {
        // The 1 of 10 on a scale by tens: not a point itself, and no reason to save another.
        if (typed !== '-') setRefused(typed)
        return
      }
      if (cursor === NO_CURSOR) {
        // Say why nothing happened. A silent no-op on Enter reads as a broken
        // save — the same reason the number arm explains an out-of-range value.
        setHint(kept === null
          ? `Choose a value first, or press Esc to leave “${codeName}” unrated.`
          : `Choose a value first, or press Esc to keep ${kept}.`)
        return
      }
      setCursorAt(cursor)
      commitAt(cursor)
      return
    }
    if (e.key === 'Backspace' && typed !== '') {
      e.preventDefault()
      // #2226 — a refused digit was never held (1, then 7: the 1 waits), so the first Backspace takes the
      // refusal back and nothing else. It took the 1, and the 0 of a 10 then rated 0. (Enter can refuse
      // what IS held, the 1 of 10 by tens: `refused` is then `typed`, and Backspace takes it.)
      if (refused !== null && refused !== typed) { setRefused(null); return }
      const left = typed.slice(0, -1)
      setCursorAt(left === '' ? initialIndex : readTypedRating(left, ticks).index, left)
      return
    }
    // The fast path, and the reason variant A is viable at 264 applications: a
    // digit is the VALUE, committed in one press.
    //
    // 🔴 Unless it begins a longer number on this scale (#2168): 10 is two keys, and the 1 was saved
    // at once, then the 0 rated the NEXT passage, or applied code 0 on a coding page. Such a digit
    // waits for Enter or for the rest (the developer's decision, 2026-12-25; a timer was refused: a
    // slow typist would still meet the fault). A digit that cannot go on is refused, saving nothing.
    //
    // ⚠️ Mapped to the value, never to the tick INDEX. On a 0–10 scale index 8 is
    // value 7, and a coder typing "7" means seven.
    //
    // ⚠️ A BARE digit only (#1940), as the coding pages' own digits are: Ctrl+0 and
    // Cmd+0 are the app's zoom reset (`lib/zoom.ts`), and the same press ALSO committed
    // a rating of 0 here. A modified digit falls to the last line, which leaves modifier
    // chords alone.
    //
    // ⚠️ A key HELD down is typed once: its repeats made 11 of a 1.
    if (isBareKey(e) && !e.repeat && (/^\d$/.test(e.key) || (e.key === '-' && typed === ''))) {
      const next = typed + e.key
      const { index, longer } = readTypedRating(next, ticks)
      if (longer.length > 0) {
        e.preventDefault()
        // No point yet (the 1 of 10 on a scale by tens): no cursor, so Enter cannot save another.
        setCursorAt(index < 0 ? NO_CURSOR : index, next)
        return
      }
      if (index >= 0) {
        e.preventDefault()
        setCursorAt(index)
        commitAt(index)
        return
      }
      if (typed !== '') setRefused(next)
      // An unmatched digit falls through to the claim below: it is NOT a value
      // here, and it must not become a chord prefix at the window either.
    }
    // 🔴 #870 (a): every printable key the focused strip receives is CLAIMED, so
    // the window-level chord layer stands down on `defaultPrevented`. Without
    // this, `7` on a 0–5 scale armed chord 7 and `n` opened a note. Modifier
    // chords pass through on purpose — Ctrl+Z is still undo.
    //
    // ⚠️ **This is why a host surface cannot navigate with a letter.** Any
    // single-character verb (`n` for next, `j`/`k`) is swallowed while the
    // strip has focus, and the arrows are the tick cursor. The sweep advances
    // on commit and on Esc, and offers Tab-reachable buttons for the pointer —
    // it does NOT add a letter the strip would eat.
    if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) e.preventDefault()
  }, [tickable, ticks, cursor, initialIndex, typed, refused, commitAt, onSkip, codeName, kept, setCursorAt])

  // #1520 (d) / #1985: the ONE range format — `−2 to 2` once a bound is below
  // zero (`−2–2` read as two dashes, here and in the radiogroup's name).
  const rangeLabel = scaleRange(scale)
  // #1113: EVERY anchor, each under its own point — the line printed only the
  // two ends, so a middle anchor was declared, saved and never shown.
  const anchors = useMemo(() => anchorLayout(scale, ticks.length), [scale, ticks.length])
  // #1112: a rating given before the step changed can fall BETWEEN the points
  // now (3 on a step-2 scale). No tick is selected then, and without a word the
  // strip reads as unrated — the header says what is stored instead.
  const offScaleRating = tickable && !isUnrated(value) && ticks.indexOf(value as number) < 0
  const waiting = typed === '' ? null : typedRatingWords(typed, ticks, refused)

  return (
    <div
      // Padding is budgeted, not styled: at 640×360 the column has 85px for this
      // control, and py-2 here plus py-2 on the mount's wrapper put the anchors
      // line under the status bar. Measured after the trim: 84px, all three
      // lines visible. Widen either and re-measure at that viewport.
      // `relative` (#1955): the `sr-only` live region below is absolutely
      // positioned, and without a positioned ancestor it was placed against the
      // PAGE — in a scrolled column it lay below the window and lengthened the
      // document, a second scrollbar (measured: 66 px at 1280×720). #878's rule:
      // a component that owns an absolute child is its containing block.
      className={`relative rounded-lg border border-mm-blue/50 bg-mm-bg px-2.5 py-1.5 ${SELECTION_TEXT_FLOOR}`}
      data-testid="magnitude-strip"
    >
      {/*
        ONE header line: the question, then the range and the named skip. The
        skip used to be its own line under the anchors — MEASURED at 640×360
        (a 1280×720 window at 200% zoom, #717) on the document workbench: the
        page chrome leaves the column 85px, the four-line strip needed 119px,
        and its last line sat under the status bar. Three lines fit above it.
        The skip is NAMED, not implied: variant A exists to avoid missing data,
        but a coder who cannot judge this segment must have an honest way out —
        and an unrated application stays a first-class state (null, never 0).
      */}
      <div className="flex items-baseline justify-between gap-3 mb-1">
        <span className="text-[11px] text-mm-text-secondary min-w-0 truncate">
          {/* With a passage beside it a long code name is cut at half the line, or it would hide the passage. */}
          <span className={`font-semibold text-mm-text ${passage ? 'inline-block max-w-[50%] truncate align-bottom' : ''}`}>{codeName}</span>
          {offScaleRating
            ? ` — rated ${formatMagnitude(value as number)}, not a point on this scale`
            : passage ? '' : ' — how much?'}
          {passage && (
            <>{' — for '}<span id={passageId} title={passage} className="text-mm-text" data-testid="magnitude-passage">{passage}</span></>
          )}
        </span>
        <span className="text-[10px] text-mm-text-muted shrink-0 whitespace-nowrap">
          <span className="font-mono">{rangeLabel}</span>
          {' · '}
          <kbd className="font-mono">Esc</kbd> {kept === null ? 'leave unrated' : `keep ${kept}`}
        </span>
      </div>

      {tickable ? (
        <div
          ref={containerRef}
          role="radiogroup"
          tabIndex={0}
          aria-label={`Rate ${codeName}, ${rangeLabel}`}
          // The cursor tick is the active descendant: a reader following the
          // group hears each tick as the arrows move (#870 b). No setsize /
          // posinset — the DOM holds the whole set.
          //
          // ⚠️ OMITTED entirely while there is no cursor. Pointing it at a
          // non-existent id is an ARIA dangling reference: the group claims an
          // active descendant a reader cannot resolve, which is worse than
          // claiming none.
          aria-activedescendant={cursor === NO_CURSOR ? undefined : tickDomId(cursor)}
          aria-describedby={describedBy()}
          onKeyDown={onKeyDown}
          className="flex gap-0.5 outline-none focus-visible:ring-2 focus-visible:ring-mm-green rounded"
        >
          {ticks.map((tick, i) => {
            const selected = !isUnrated(value) && value === tick
            const isCursor = i === cursor
            const anchor = anchorLabelFor(tick, scale)
            return (
              <button
                key={tick}
                id={tickDomId(i)}
                type="button"
                role="radio"
                aria-checked={selected}
                // One tab stop for the group: the container holds it, the ticks
                // are reached with arrows (#701b's roving pattern).
                tabIndex={-1}
                aria-label={anchor ? `${formatMagnitude(tick)}, ${anchor}` : formatMagnitude(tick)}
                onClick={() => { setCursorAt(i); onCommit(tick) }}
                className={`flex-1 h-[18px] rounded-[3px] font-mono text-[9px] leading-[18px] text-center transition-colors ${
                  selected
                    ? 'bg-mm-blue-fill text-mm-on-fill'
                    : 'bg-mm-surface-hover text-mm-text-muted hover:bg-mm-blue/30'
                } ${isCursor ? 'outline outline-1 outline-offset-1 outline-mm-green' : ''}`}
              >
                {formatMagnitude(tick)}
              </button>
            )
          })}
        </div>
      ) : (
        // A scale too fine to tick (0–100 by 1 is 101 targets, unhittable at
        // 640×360) gets a number input instead of a control nobody can use.
        <input
          ref={inputRef}
          type="number"
          inputMode="decimal"
          min={scale.min}
          max={scale.max}
          step={scale.step || 1}
          defaultValue={isUnrated(value) ? '' : String(value)}
          aria-label={`Rate ${codeName}, ${rangeLabel}`}
          aria-invalid={hint != null || undefined}
          aria-describedby={describedBy(hint != null && hintId)}
          onChange={() => { if (hint != null) setHint(null) }}
          onKeyDown={(e) => {
            if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); onSkip(); return }
            if (e.key === 'Enter') {
              e.preventDefault()
              // 🔴 #2167 — an EMPTY box is not a number, and `Number('')` is 0: a rating nobody gave. A
              // box the browser cannot read ("1e") hands over '' as well. A 0 that was typed is a rating.
              const text = (e.target as HTMLInputElement).value.trim()
              const n = Number(text)
              if (text !== '' && Number.isFinite(n) && n >= scale.min && n <= scale.max) onCommit(n)
              // Say so, rather than refusing silently: the coder pressed Enter
              // and nothing happened, which reads as a broken save.
              else setHint(`Enter a value between ${formatMagnitude(scale.min)} and ${formatMagnitude(scale.max)}.`)
            }
          }}
          className="w-full h-7 rounded border border-border bg-mm-surface px-2 text-[12px] font-mono"
        />
      )}
      {hint != null && (
        <p id={hintId} role="alert" className="mt-1 text-[10px] text-red-600 dark:text-red-400">
          {hint}
        </p>
      )}

      {/*
        ONE line, as §11's height budget requires (84px at 640×360) — every
        anchor shares it, each in a box that stops halfway to its neighbours so
        no two can overlap (`lib/magnitude.ts::anchorLayout`). A label too long
        for its box truncates; the full text is its `title`, and every anchor on
        a tick is also in that tick's accessible name. `h-[1.5em]` holds the
        one line the absolute boxes cannot give the row themselves.

        While a typed digit waits (#2168) its sentence STANDS IN THAT LINE, at the
        same height: a line of its own would pass the budget. The live region
        below speaks it.
      */}
      {waiting !== null && (
        <p aria-hidden="true" data-testid="magnitude-waiting" className="mt-0.5 text-[11px] leading-[14.25px] text-mm-text">
          {waiting}
        </p>
      )}
      {waiting === null && anchors.length > 0 && (
        <div className="relative mt-0.5 h-[1.5em] text-[9.5px] text-mm-text-muted" data-testid="magnitude-anchors">
          {anchors.map(a => (
            <span
              key={a.value}
              title={a.text}
              className={`absolute top-0 truncate ${
                a.align === 'left' ? 'text-left' : a.align === 'right' ? 'text-right' : 'text-center'
              }`}
              style={{ left: `${a.left}%`, width: `${a.width}%` }}
            >
              {a.text}
            </span>
          ))}
        </div>
      )}

      {/* The live region announces the COMMITTED state, or a digit that is waiting
          (#2168). The cursor is announced by `aria-activedescendant` on the group
          (#870 b) — before that this comment claimed a reader "hears each tick as
          it is focused", which described focus movement that never happened. */}
      <span className="sr-only" aria-live="polite">
        {waiting ?? (escKeeps === undefined ? describeMagnitude(value, scale) : `rated ${escKeeps}`)}
      </span>
    </div>
  )
}
