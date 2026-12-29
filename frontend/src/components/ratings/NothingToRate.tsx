import type { ReactNode, Ref } from 'react'
import { Link } from 'react-router'
import { NOTHING_TO_RATE_SENTENCE, type NothingToRateReason } from '@/lib/rating-queue-empty'
import { SELECTION_TEXT_FLOOR } from '@/lib/selection'

export const LINK = 'text-mm-blue-text underline underline-offset-2'

/**
 * The ground of the entry being rated: `SELECTED_TINT` drawn over the page's own colour, so it is OPAQUE. The
 * scale sticks to the foot of the window and a long entry's words pass under it (#2116).
 */
export const RATING_GROUND = `bg-mm-bg bg-linear-to-b from-mm-blue/20 to-mm-blue/20 dark:from-mm-blue/30 dark:to-mm-blue/30 ${SELECTION_TEXT_FLOOR}`

/** The box that stands where a list or the walk would, with what is true instead. */
export function EmptyBox({ children, id, sentence, sentenceRef }: {
  sentence: ReactNode
  children?: ReactNode
  id?: string
  /** For a surface that lands focus here when its last control goes. */
  sentenceRef?: Ref<HTMLParagraphElement>
}) {
  return (
    <div className="rounded-lg border border-mm-surface-border bg-mm-surface p-6 text-center text-sm text-mm-text">
      <p id={id} ref={sentenceRef} tabIndex={-1} className="outline-none">{sentence}</p>
      {children}
    </div>
  )
}

/**
 * The coder has coded nothing with a scale. It names the precondition, because it is set on another
 * screen (#1946 (c)): the Codebook page's code panel, or a code's Options menu on a coding page.
 */
export function NothingToRate({ reason, codebookHref }: { reason: NothingToRateReason; codebookHref: string }) {
  return (
    <EmptyBox sentence={NOTHING_TO_RATE_SENTENCE[reason]}>
      <p className="mt-1.5 text-xs text-mm-text-secondary">
        What you code appears here once the code has a rating scale. Set one on the{' '}
        <Link to={codebookHref} className={LINK}>Codebook page</Link>
        {' '}(select the code), or from a code’s Options menu on a coding page.
      </p>
    </EmptyBox>
  )
}
