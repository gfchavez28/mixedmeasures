import OutOfDateLine from '@/components/analysis/OutOfDateLine'
import { useRecomputeScaleScores } from '@/hooks/useRecomputeScaleScores'
import { staleScaleScoresSentence } from '@/lib/stale-scale-scores'

interface StaleScaleScoresNoticeProps {
  pid: number
  /** The ACTIVE view's `stale_domain_ids`, as the server sent them. */
  staleDomainIds: readonly number[]
  /** The page's variable-group list, for names. */
  domains: readonly { id: number; name: string }[] | undefined
}

/**
 * #1168 R7 — a Relationships & Comparisons result built from scale scores that
 * predate a change to their members' cells.
 *
 * The comparison and correlation endpoints READ the stored per-record scores
 * and never recompute inside a GET (DEC-C), so after an edit they served the
 * old numbers and said nothing. The server now names the groups; this says so
 * above the result and offers the recompute (`useRecomputeScaleScores`, shared
 * with `ComparisonUnavailable`).
 *
 * Absent when nothing is out of date — absence is no claim here, because the
 * caller renders this only beside a result the server has answered.
 */
export default function StaleScaleScoresNotice(props: StaleScaleScoresNoticeProps) {
  if (props.staleDomainIds.length === 0) return null
  return <NoticeBody {...props} />
}

/** Its own component so the recompute's hook lives only while the line does; the line's look and
 *  where focus goes when it unmounts are `OutOfDateLine`'s. */
function NoticeBody({ pid, staleDomainIds, domains }: StaleScaleScoresNoticeProps) {
  const recompute = useRecomputeScaleScores(pid)
  return (
    <OutOfDateLine
      sentence={staleScaleScoresSentence(staleDomainIds, domains)}
      action="Recompute scale scores"
      busyAction="Recomputing…"
      busy={recompute.isPending}
      onAction={() => recompute.mutate(staleDomainIds)}
    />
  )
}
