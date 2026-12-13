import { Link } from 'react-router'
import { Button } from '@/components/ui/button'
import { PAGE_PADDING } from '@/components/LoadStatus'
import { notFoundSentence, notFoundWayBack, type NotFoundKind, type NotFoundReason } from '@/lib/not-found'

/**
 * #1906 — what a page says when its address names nothing. ONE component for the
 * project layout and the six pages that read a record id from the address (the
 * conversation, document and observation workbenches, and a dataset's Data,
 * Variables and Append pages). Before it, `/datasets/12abc` opened dataset 12, the
 * Variables view drew links to `/datasets/NaN` around an empty list, the observation
 * page was blank, and a missing project's message sat inside a rail whose tabs
 * pointed into it.
 *
 * A 404 gets no Retry: asking again cannot change the answer, so the way on is the
 * list the record would be in (`lib/not-found.ts`).
 *
 * ⚠️ It does not take focus. A page reached by an address or a link is an ARRIVAL,
 * and arrivals keep *Skip to main content* as the first stop (`useStepFocus`'s
 * rule). A Retry that turns into a 404 is covered where it starts:
 * `LoadFailedNotice` lands the pressed button's focus on its `landingRef` when it
 * unmounts.
 */
export function NotFoundState({
  kind,
  reason,
  projectId = null,
}: {
  kind: NotFoundKind
  reason: NotFoundReason
  /** The project the record's list is in; not needed for `kind="project"`. */
  projectId?: number | null
}) {
  const back = notFoundWayBack(kind, projectId)
  return (
    <div className={`flex flex-col items-center gap-3 px-4 ${PAGE_PADDING} text-center`}>
      <p role="alert" className="text-mm-text max-w-prose">
        {notFoundSentence(kind, reason)}
      </p>
      <Button asChild variant="outline" size="sm">
        <Link to={back.to}>{back.label}</Link>
      </Button>
    </div>
  )
}
